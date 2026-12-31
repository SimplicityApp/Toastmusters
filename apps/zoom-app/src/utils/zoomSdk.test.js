import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { saveOverlayMode } from '@toastmaster-timer/shared';
// The module's own source, so the API list can be checked against the calls it
// actually makes rather than against a second hand-kept list.
import zoomSdkSource from './zoomSdk.js?raw';

// The Zoom Apps SDK touches browser globals at import time and deadlocks under
// vitest + jsdom, so stub it out. hoisted() keeps the fake reachable from the
// hoisted vi.mock factory.
const { sdkMock } = vi.hoisted(() => ({
  sdkMock: {
    config: vi.fn(),
    // The generic dispatcher, which the real SDK does define. It is how the
    // module reaches the virtual-background getters that have no wrapper method,
    // so leaving it off would make every one of them read as ungranted.
    callZoomApi: vi.fn(),
    setVideoFilter: vi.fn(),
    deleteVideoFilter: vi.fn(),
    setVirtualBackground: vi.fn(),
    removeVirtualBackground: vi.fn(),
    setVirtualForeground: vi.fn(),
    removeVirtualForeground: vi.fn(),
    shareApp: vi.fn(),
    appPopout: vi.fn(),
    onAppPopout: vi.fn(),
    onShareScreen: vi.fn(),
    getMeetingView: vi.fn(),
    onMeetingViewChange: vi.fn(),
  },
}));

vi.mock('@zoom/appssdk', () => ({ default: sdkMock }));

// jsdom has neither IndexedDB nor object URLs, so the Blob the picker would
// have stored cannot be minted into a URL here. Only that one function is stood
// in for: hasOwnBackground stays real, because it is localStorage-backed and
// behaves under jsdom exactly as it does in the client — so a test sets the
// feature the same way the picker does, by writing the flag.
vi.mock('@toastmaster-timer/shared', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    getOwnBackgroundUrl: () => (actual.hasOwnBackground() ? 'blob:own-background' : null),
  };
});

/**
 * jsdom has no real 2D canvas, so route createElement('canvas') to a fake whose
 * context records every operation performed on it.
 */
function stubCanvas() {
  const operations = [];
  const ctx = {
    scale: (...args) => operations.push(['scale', ...args]),
    drawImage: (...args) => operations.push(['drawImage', ...args.slice(1)]),
    putImageData: () => operations.push(['putImageData']),
    strokeText: (text, x, y) => operations.push(['strokeText', text, x, y]),
    fillText: (text, x, y) => operations.push(['fillText', text, x, y]),
    // The band over a video background is four fillRects; the color is read off
    // fillStyle at the moment of the call, as a real 2D context would.
    fillRect: (x, y, w, h) => operations.push(['fillRect', x, y, w, h, ctx.fillStyle]),
    // The club badge draws a rounded pill as an explicit path rather than
    // calling roundRect, which an older Zoom webview may not have.
    save: () => operations.push(['save']),
    restore: () => operations.push(['restore']),
    beginPath: () => operations.push(['beginPath']),
    closePath: () => operations.push(['closePath']),
    moveTo: (...args) => operations.push(['moveTo', ...args]),
    lineTo: (...args) => operations.push(['lineTo', ...args]),
    quadraticCurveTo: (...args) => operations.push(['quadraticCurveTo', ...args]),
    fill: () => operations.push(['fill', ctx.fillStyle]),
    measureText: (text) => ({ width: String(text).length * 40 }),
    getImageData: (x, y, w, h) => ({
      width: w,
      height: h,
      // Opaque, so sampleCardBandColor has something to average. A fully
      // transparent buffer would make every card sample as "no color".
      data: new Uint8ClampedArray(w * h * 4).fill(255),
    }),
  };
  const fakeCanvas = { width: 0, height: 0, getContext: () => ctx };
  vi.spyOn(document, 'createElement').mockImplementation((tag) => {
    if (tag === 'canvas') return fakeCanvas;
    throw new Error(`Unexpected createElement('${tag}')`);
  });
  return { operations, fakeCanvas };
}

/** The time readouts drawn onto frames, in the order they were rendered. */
function renderedLabels(operations) {
  return operations.filter(([op]) => op === 'fillText').map(([, text]) => text);
}

/**
 * How the SDK itself fails a call Zoom has not answered: a plain Error with no
 * code. Zoom may still have a prompt open for it.
 */
function sdkTimedOut(apiName) {
  return new Error(`${apiName} took longer than 10000ms to respond.\n requestId: abc`);
}

/** Whether a color band was drawn onto the frame. */
function drewBand(operations) {
  return operations.some(([op]) => op === 'fillRect');
}

/**
 * Replace global Image with a stub that reports a fixed natural size and fires
 * onload asynchronously. Returns the list of src values that were requested.
 */
function stubImage(naturalWidth = 2560, naturalHeight = 1440) {
  const loads = [];
  class FakeImage {
    constructor() {
      this.naturalWidth = naturalWidth;
      this.naturalHeight = naturalHeight;
      this.complete = true;
    }
    set src(value) {
      loads.push(value);
      setTimeout(() => this.onload && this.onload(), 0);
    }
  }
  vi.stubGlobal('Image', FakeImage);
  return loads;
}

/** Minimal PNG-shaped buffer: signature plus an IHDR carrying width/height. */
function fakePngBuffer(width, height) {
  const bytes = new Uint8Array(32);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes.buffer;
}

/**
 * Stub fetch + createImageBitmap so decoding takes the target-size path.
 * Returns the recorded createImageBitmap options.
 */
function stubTargetSizeDecode(buffer = fakePngBuffer(1280, 720)) {
  const calls = [];
  const closed = [];
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    arrayBuffer: () => Promise.resolve(buffer),
  }));
  vi.stubGlobal('createImageBitmap', vi.fn(async (_blob, options) => {
    calls.push(options);
    return {
      width: options.resizeWidth,
      height: options.resizeHeight,
      close: () => closed.push(true),
    };
  }));
  return { calls, closed };
}

/** Fresh module instance, so module-level caches and queues do not leak. */
async function loadModule() {
  vi.resetModules();
  return import('./zoomSdk');
}

// The module reads its "a background of ours is applied" flag from localStorage
// at import time, so a leftover value would follow the next loadModule().
beforeEach(() => {
  localStorage.clear();
  // Most of this suite predates Timer + Camera becoming the default and
  // exercises the card pipeline's mechanics, so start in card mode explicitly.
  // Tests about the persisted mode or the default save their own mode after
  // this, or clear storage again.
  saveOverlayMode('card');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  sdkMock.config.mockReset();
  sdkMock.callZoomApi.mockReset();
  sdkMock.setVideoFilter.mockReset();
  sdkMock.deleteVideoFilter.mockReset();
  sdkMock.setVirtualBackground.mockReset();
  sdkMock.removeVirtualBackground.mockReset();
  sdkMock.setVirtualForeground.mockReset();
  sdkMock.removeVirtualForeground.mockReset();
  sdkMock.shareApp.mockReset();
  sdkMock.appPopout.mockReset();
  sdkMock.onAppPopout.mockReset();
  sdkMock.onShareScreen.mockReset();
  sdkMock.getMeetingView.mockReset();
  sdkMock.onMeetingViewChange.mockReset();
});

describe('getBackgroundUrl', () => {
  it('places backgrounds under the app base path, not the origin root', async () => {
    const { getBackgroundUrl, getBasePath } = await loadModule();

    const url = getBackgroundUrl('blue');

    // The app is built with Vite base '/zoom/' in production. Requesting
    // origin + '/backgrounds/...' instead hits the SPA catch-all rewrite and
    // returns index.html, which fails to decode as an image and leaves the
    // meeting with no background at all.
    // Version-agnostic: BACKGROUND_VERSION is bumped whenever the assets change.
    expect(url).toMatch(
      new RegExp(
        `^${window.location.origin}${getBasePath()}backgrounds/timer-blue-background\\.png\\?v=\\d+$`
      )
    );
  });

  it('falls back to the blue background for an unknown color', async () => {
    const { getBackgroundUrl } = await loadModule();
    expect(getBackgroundUrl('chartreuse')).toContain('timer-blue-background.png');
  });

  it('normalizes a base path that is missing its trailing slash', async () => {
    const { getBasePath } = await loadModule();
    vi.stubEnv('BASE_URL', '/zoom');
    // Vite normally guarantees the trailing slash; do not depend on it, since a
    // missing one silently yields '/zoombackgrounds/...'.
    expect(getBasePath()).toBe('/zoom/');
  });
});

describe('getOverlayDimensions', () => {
  it('scales an oversized background down to the default budget', async () => {
    const { getOverlayDimensions } = await loadModule();
    // 2560x1440 is 14.7 MB of ImageData across the Zoom bridge, against a
    // documented 15 MB limit; 640x360 is 0.9 MB for the same visible result.
    expect(getOverlayDimensions(2560, 1440)).toEqual({ width: 640, height: 360 });
  });

  it('never upscales a source that already fits', async () => {
    const { getOverlayDimensions } = await loadModule();
    expect(getOverlayDimensions(640, 360)).toEqual({ width: 640, height: 360 });
  });

  it('preserves aspect ratio for non-16:9 sources', async () => {
    const { getOverlayDimensions } = await loadModule();
    // Height is the binding constraint here, so width scales by the same factor.
    expect(getOverlayDimensions(2000, 2000)).toEqual({ width: 360, height: 360 });
  });

  it('honours a caller-supplied budget', async () => {
    const { getOverlayDimensions } = await loadModule();
    expect(getOverlayDimensions(1280, 720, { width: 480, height: 270 })).toEqual({
      width: 480,
      height: 270,
    });
  });

  it('clamps a budget larger than the ceiling', async () => {
    const { getOverlayDimensions } = await loadModule();
    // A camera reporting 4K must not produce a 33 MB push that Zoom would reject.
    expect(getOverlayDimensions(3840, 2160, { width: 3840, height: 2160 })).toEqual({
      width: 640,
      height: 360,
    });
  });

  it('defaults to the 640x360 ceiling when no camera has reported', async () => {
    const { getOverlayBudget } = await loadModule();
    expect(getOverlayBudget()).toEqual({ width: 640, height: 360 });
  });
});

describe('imageToImageData', () => {
  it('does not horizontally mirror the source image', async () => {
    // Zoom only mirrors video in the local self-view; mirroring the background
    // here would make the Toastmasters logo appear backwards to every other
    // participant.
    const { imageToImageData } = await loadModule();
    const { operations } = stubCanvas();

    imageToImageData({ naturalWidth: 4, naturalHeight: 1 }, 4, 1);

    const horizontalFlips = operations.filter(
      ([op, sx, sy]) => op === 'scale' && sx === -1 && sy === 1
    );
    expect(horizontalFlips).toHaveLength(0);
  });

  it('draws at the requested size so oversized sources scale instead of cropping', async () => {
    const { imageToImageData } = await loadModule();
    const { operations, fakeCanvas } = stubCanvas();

    const result = imageToImageData({ naturalWidth: 2560, naturalHeight: 1440 }, 1280, 720);

    // Destination width/height must be passed; without them drawImage renders at
    // natural size and getImageData returns the top-left crop.
    expect(operations.filter(([op]) => op === 'drawImage')).toEqual([
      ['drawImage', 0, 0, 1280, 720],
    ]);
    expect(fakeCanvas).toMatchObject({ width: 1280, height: 720 });
    expect(result).toMatchObject({ width: 1280, height: 720 });
  });
});

describe('loadImageAsImageData', () => {
  beforeEach(() => {
    stubCanvas();
  });

  it('shares one download and decode between concurrent callers', async () => {
    const { loadImageAsImageData } = await loadModule();
    const loads = stubImage();

    const [first, second] = await Promise.all([
      loadImageAsImageData('/backgrounds/blue.png'),
      loadImageAsImageData('/backgrounds/blue.png'),
    ]);

    // A preload and a concurrent apply must not each decode 2560x1440.
    expect(loads).toEqual(['/backgrounds/blue.png']);
    expect(second).toBe(first);
  });

  it('reuses the resolved ImageData on later calls', async () => {
    const { loadImageAsImageData } = await loadModule();
    const loads = stubImage();

    const first = await loadImageAsImageData('/backgrounds/blue.png');
    const second = await loadImageAsImageData('/backgrounds/blue.png');

    expect(loads).toHaveLength(1);
    expect(second).toBe(first);
  });

  it('does not cache a failed load, so a later attempt can retry', async () => {
    const { loadImageAsImageData } = await loadModule();
    const loads = [];
    class FailingImage {
      set src(value) {
        loads.push(value);
        setTimeout(() => this.onerror && this.onerror({ type: 'error' }), 0);
      }
    }
    vi.stubGlobal('Image', FailingImage);

    await expect(loadImageAsImageData('/backgrounds/blue.png')).rejects.toThrow();
    await expect(loadImageAsImageData('/backgrounds/blue.png')).rejects.toThrow();

    expect(loads).toHaveLength(2);
  });
});

describe('applyOverlay', () => {
  beforeEach(() => {
    stubCanvas();
    stubImage();
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
    sdkMock.deleteVideoFilter.mockResolvedValue({});
  });

  it('skips a push when the same overlay is already showing', async () => {
    const { initializeZoomSdk, applyOverlay, isOverlayActive } = await loadModule();
    await initializeZoomSdk();

    await applyOverlay('/backgrounds/blue.png');
    await applyOverlay('/backgrounds/blue.png');

    // resetTimer runs on every speaker/role change; re-pushing an identical
    // background costs seconds on a slow client for no visible change.
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);
    expect(isOverlayActive()).toBe(true);
  });

  it('pushes again after the overlay has been removed', async () => {
    const { initializeZoomSdk, applyOverlay, removeOverlay, isOverlayActive } = await loadModule();
    await initializeZoomSdk();

    await applyOverlay('/backgrounds/blue.png');
    await removeOverlay();
    expect(isOverlayActive()).toBe(false);

    await applyOverlay('/backgrounds/blue.png');
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
  });

  it('collapses queued color changes to the newest one', async () => {
    const { initializeZoomSdk, applyOverlay } = await loadModule();
    await initializeZoomSdk();

    // Fired without awaiting, the way the rAF timer tick does on a fast
    // green -> yellow -> red run.
    const pushes = [
      applyOverlay('/backgrounds/green.png'),
      applyOverlay('/backgrounds/yellow.png'),
      applyOverlay('/backgrounds/red.png'),
    ];
    await Promise.all(pushes);

    // Superseded colors are dropped rather than pushed late and out of order.
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);
  });

  it('sends imageData in card mode, since setVideoFilter has no fileUrl option', async () => {
    const { initializeZoomSdk, applyOverlay, getOverlayDimensions } = await loadModule();
    await initializeZoomSdk();

    await applyOverlay('/backgrounds/blue.png');

    const [options] = sdkMock.setVideoFilter.mock.calls[0];
    // Sized by the overlay budget, not the 2560x1440 the stub image reports.
    expect(options.imageData).toMatchObject(getOverlayDimensions(2560, 1440));
    expect(options.fileUrl).toBeUndefined();
  });

  it('keeps working after a failed push', async () => {
    const { initializeZoomSdk, applyOverlay } = await loadModule();
    await initializeZoomSdk();

    sdkMock.setVideoFilter.mockRejectedValueOnce(new Error('bridge error'));
    await applyOverlay('/backgrounds/green.png');

    sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
    await applyOverlay('/backgrounds/red.png');

    // A rejected op must not leave the shared queue in a rejected state.
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
  });
});

describe('readPngSize', () => {
  it('reads dimensions from the IHDR chunk', async () => {
    const { readPngSize } = await loadModule();
    expect(readPngSize(fakePngBuffer(2560, 1440))).toEqual({ width: 2560, height: 1440 });
  });

  it('returns null for bytes that are not a PNG', async () => {
    const { readPngSize } = await loadModule();
    const notPng = new Uint8Array(32);
    notPng.set([0xff, 0xd8, 0xff, 0xe0], 0); // JPEG
    expect(readPngSize(notPng.buffer)).toBeNull();
  });

  it('returns null for a buffer too short to hold an IHDR', async () => {
    const { readPngSize } = await loadModule();
    expect(readPngSize(new Uint8Array(8).buffer)).toBeNull();
  });
});

describe('decoding at target size', () => {
  beforeEach(() => {
    stubCanvas();
  });

  it('decodes straight to the budget size instead of full resolution', async () => {
    const { loadImageAsImageData } = await loadModule();
    const { calls } = stubTargetSizeDecode(fakePngBuffer(1280, 720));
    const loads = stubImage();

    const imageData = await loadImageAsImageData('/backgrounds/blue.png');

    // 1280x720 source fitted into the 640x360 default budget, decoded once at
    // that size rather than decoded large and resampled.
    expect(calls).toEqual([{ resizeWidth: 640, resizeHeight: 360, resizeQuality: 'high' }]);
    expect(imageData).toMatchObject({ width: 640, height: 360 });
    expect(loads).toEqual([]); // the Image() path was not used
  });

  it('keeps the asset aspect ratio when the camera reports a different one', async () => {
    const { loadImageAsImageData, handleMyMediaChange } = await loadModule();
    const { calls } = stubTargetSizeDecode(fakePngBuffer(1280, 720));

    // 4:3 camera against a 16:9 asset. Naively resizing to 480x360 would stretch
    // the logo; the fit must stay 16:9.
    handleMyMediaChange({ media: { video: { width: 480, height: 360 } }, timestamp: 1 });
    await loadImageAsImageData('/backgrounds/blue.png');

    expect(calls[0]).toMatchObject({ resizeWidth: 480, resizeHeight: 270 });
  });

  it('releases the native bitmap after reading the pixels', async () => {
    const { loadImageAsImageData } = await loadModule();
    const { closed } = stubTargetSizeDecode();

    await loadImageAsImageData('/backgrounds/blue.png');

    expect(closed).toEqual([true]);
  });

  it.each([
    ['fetch rejects', () => vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))],
    [
      'the response is not ok',
      () => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503, arrayBuffer: () => Promise.resolve(new ArrayBuffer(32)) })),
    ],
    [
      'the response is not a PNG',
      () => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(new ArrayBuffer(32)) })),
    ],
    [
      'createImageBitmap throws',
      () => vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('decode failed'))),
    ],
  ])('falls back to the Image() path when %s', async (_label, breakIt) => {
    const { loadImageAsImageData } = await loadModule();
    stubTargetSizeDecode();
    breakIt();
    const loads = stubImage(1280, 720);

    const imageData = await loadImageAsImageData('/backgrounds/blue.png');

    // A direct Image() load has historically behaved better inside the Zoom
    // client, so it must remain a working escape hatch.
    expect(loads).toEqual(['/backgrounds/blue.png']);
    expect(imageData).toMatchObject({ width: 640, height: 360 });
  });

  it('uses the Image() path when the environment lacks createImageBitmap', async () => {
    const { loadImageAsImageData } = await loadModule();
    vi.stubGlobal('createImageBitmap', undefined);
    const loads = stubImage(1280, 720);

    const imageData = await loadImageAsImageData('/backgrounds/blue.png');

    expect(loads).toEqual(['/backgrounds/blue.png']);
    expect(imageData).toMatchObject({ width: 640, height: 360 });
  });
});

describe('camera resolution tracking', () => {
  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
    sdkMock.deleteVideoFilter.mockResolvedValue({});
  });

  it('subscribes to onMyMediaChange and requests it as a capability', async () => {
    const { initializeZoomSdk } = await loadModule();
    sdkMock.onMyMediaChange = vi.fn();

    await initializeZoomSdk();

    expect(sdkMock.config.mock.calls[0][0].capabilities).toContain('onMyMediaChange');
    expect(sdkMock.onMyMediaChange).toHaveBeenCalledWith(expect.any(Function));
    delete sdkMock.onMyMediaChange;
  });

  it('still initializes when the client rejects the optional capability', async () => {
    const { initializeZoomSdk, isSdkAvailable } = await loadModule();
    sdkMock.config.mockRejectedValueOnce(new Error('unsupported capability'));

    await initializeZoomSdk();

    // Losing config() entirely would disable every overlay, so the retry drops
    // the optional capability rather than the whole SDK.
    expect(isSdkAvailable()).toBe(true);
    expect(sdkMock.config.mock.calls[1][0].capabilities).not.toContain('onMyMediaChange');
    // The filter pipeline is what the retry has to preserve: every video mode
    // degrades to it, including the Timer + Camera default.
    expect(sdkMock.config.mock.calls[1][0].capabilities).toContain('setVideoFilter');
    expect(sdkMock.config.mock.calls[1][0].capabilities).toContain('deleteVideoFilter');
  });

  it('treats a capability the retry never asked for as refused', async () => {
    const { initializeZoomSdk, isApiAvailable } = await loadModule();
    // The required-only retry resolves clean: config() only reports refusals
    // among what it was asked for, and it was not asked for the optional set.
    sdkMock.config.mockRejectedValueOnce(new Error('unsupported capability'));
    sdkMock.config.mockResolvedValueOnce({ unsupportedApis: [] });

    await initializeZoomSdk();

    // Reading that empty list on its own would mark every optional API
    // available on the one client that just refused the whole optional set,
    // so every graceful-degradation branch would be skipped and the calls
    // would reject at the bridge instead.
    expect(isApiAvailable('setVirtualBackground')).toBe(false);
    expect(isApiAvailable('getUserContext')).toBe(false);
    expect(isApiAvailable('openUrl')).toBe(false);
    // What the retry did ask for stays available.
    expect(isApiAvailable('setVideoFilter')).toBe(true);
    expect(isApiAvailable('deleteVideoFilter')).toBe(true);
  });

  it('sizes the overlay to the reported camera resolution', async () => {
    const { handleMyMediaChange, getOverlayBudget, getOverlayDimensions } = await loadModule();

    handleMyMediaChange({ media: { video: { width: 480, height: 270 } }, timestamp: 1 });

    expect(getOverlayBudget()).toEqual({ width: 480, height: 270 });
    // Below the ceiling, so the camera resolution binds: 0.5 MB instead of 0.9 MB.
    expect(getOverlayDimensions(1280, 720)).toEqual({ width: 480, height: 270 });
  });

  it.each([
    ['720p', 1280, 720],
    ['1080p', 1920, 1080],
    ['4K', 3840, 2160],
  ])('treats a %s camera as an upper bound, not a target', async (_label, width, height) => {
    const { handleMyMediaChange, getOverlayBudget, getOverlayDimensions } = await loadModule();

    handleMyMediaChange({ media: { video: { width, height } }, timestamp: 1 });

    // Matching the camera would make a 720p webcam cost 3.7 MB per push, worse
    // than sending nothing camera-shaped at all. The content sets the ceiling.
    expect(getOverlayBudget()).toEqual({ width: 640, height: 360 });
    expect(getOverlayDimensions(1280, 720)).toEqual({ width: 640, height: 360 });
  });

  it.each([
    ['video with only a state flag', { media: { video: { state: false } }, timestamp: 1 }],
    ['an audio-only payload', { media: { audio: { state: true } }, timestamp: 1 }],
    ['a zero dimension', { media: { video: { width: 0, height: 0 } }, timestamp: 1 }],
    ['a missing media key', { timestamp: 1 }],
    ['no event at all', undefined],
  ])('ignores %s', async (_label, event) => {
    const { handleMyMediaChange, getOverlayBudget, getCameraResolution } = await loadModule();

    expect(() => handleMyMediaChange(event)).not.toThrow();

    expect(getCameraResolution()).toBeNull();
    expect(getOverlayBudget()).toEqual({ width: 640, height: 360 });
  });

  it('re-pushes the visible overlay when the resolution changes', async () => {
    const { initializeZoomSdk, applyOverlay, handleMyMediaChange } = await loadModule();
    await initializeZoomSdk();
    stubImage();

    await applyOverlay('/backgrounds/blue.png');
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);

    // Below the ceiling, so this genuinely changes the effective budget.
    handleMyMediaChange({ media: { video: { width: 480, height: 270 } }, timestamp: 2 });
    await applyOverlay('/backgrounds/blue.png'); // drains the queue

    // Same URL, so this only happens because the guard compares the budget the
    // pixels were rendered for. The new push must carry the new size.
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
    const [options] = sdkMock.setVideoFilter.mock.calls[1];
    expect(options.imageData).toMatchObject({ width: 480, height: 270 });
  });

  it('does not push anything when no overlay is showing', async () => {
    const { initializeZoomSdk, handleMyMediaChange } = await loadModule();
    await initializeZoomSdk();
    stubImage();

    handleMyMediaChange({ media: { video: { width: 480, height: 270 } }, timestamp: 2 });
    await Promise.resolve();

    expect(sdkMock.setVideoFilter).not.toHaveBeenCalled();
  });

  it('ignores a repeat of the resolution it already has', async () => {
    const { initializeZoomSdk, applyOverlay, handleMyMediaChange } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    await applyOverlay('/backgrounds/blue.png');

    const event = { media: { video: { width: 480, height: 270 } }, timestamp: 2 };
    handleMyMediaChange(event);
    handleMyMediaChange(event);
    await applyOverlay('/backgrounds/blue.png');

    // Two pushes: the original and one re-push. Not three.
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
  });
});

describe('applyOverlay in camera mode', () => {
  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
  });

  it('passes a fileUrl and never downloads or decodes the image', async () => {
    const { initializeZoomSdk, setOverlayMode, applyOverlay, OVERLAY_MODE_CAMERA } = await loadModule();
    await initializeZoomSdk();
    const loads = stubImage();
    await setOverlayMode(OVERLAY_MODE_CAMERA, null);

    await applyOverlay('https://zoom.example/backgrounds/blue.png');

    // The Zoom client fetches the image itself, so no pixels cross the bridge.
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({
      fileUrl: 'https://zoom.example/backgrounds/blue.png',
    });
    expect(loads).toEqual([]);
  });

  it('falls back to imageData when the client cannot fetch the fileUrl', async () => {
    const { initializeZoomSdk, setOverlayMode, applyOverlay, getOverlayDimensions, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    const loads = stubImage();
    await setOverlayMode(OVERLAY_MODE_CAMERA, null);

    // A restricted network or proxy can stop the native client reaching the URL.
    sdkMock.setVirtualBackground.mockRejectedValueOnce(new Error('fetch failed'));

    await applyOverlay('https://zoom.example/backgrounds/blue.png');

    expect(loads).toEqual(['https://zoom.example/backgrounds/blue.png']);
    const [options] = sdkMock.setVirtualBackground.mock.calls[1];
    expect(options.imageData).toMatchObject(getOverlayDimensions(2560, 1440));
  });

  it('does not re-push on a resolution change, since a fileUrl carries no pixels', async () => {
    const { initializeZoomSdk, setOverlayMode, applyOverlay, handleMyMediaChange, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_CAMERA, null);
    await applyOverlay('https://zoom.example/backgrounds/blue.png');
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);

    handleMyMediaChange({ media: { video: { width: 480, height: 270 } }, timestamp: 2 });
    // The re-push, if there were one, is queued rather than awaited.
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Zoom scales the file itself, so resolution has no bearing on this push.
    // Checked on the resolution event alone: camera mode deliberately no longer
    // dedupes an explicit apply, since the user may have changed the background
    // in Zoom without telling us.
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
  });

  it('marks the overlay active after a fileUrl push, so removal still works', async () => {
    const { initializeZoomSdk, setOverlayMode, applyOverlay, removeOverlay, isOverlayActive, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_CAMERA, null);

    await applyOverlay('https://zoom.example/backgrounds/blue.png');
    expect(isOverlayActive()).toBe(true);

    await removeOverlay();
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
    expect(isOverlayActive()).toBe(false);
  });
});

describe('stage modes (share and popout)', () => {
  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
    sdkMock.shareApp.mockResolvedValue({});
    sdkMock.appPopout.mockResolvedValue({});
  });

  // Added per-test rather than to the shared mock, which stays a picture of what
  // the SDK itself defines — getUserContext reaches the client through its proxy.
  const withUserContext = (context) => {
    sdkMock.getUserContext = vi.fn().mockResolvedValue(context);
  };

  afterEach(() => {
    delete sdkMock.getUserContext;
  });

  it('starts nothing on its own when the stage opens', async () => {
    const { initializeZoomSdk, setOverlayMode, isAppShareActive, isAppPoppedOut, OVERLAY_MODE_STAGE } =
      await loadModule();
    await initializeZoomSdk();

    await setOverlayMode(OVERLAY_MODE_STAGE, 'https://zoom.example/backgrounds/blue.png');

    // Opening a view must never broadcast anything. Sharing and popping out are
    // buttons on the stage, so a screen share is always something the organizer
    // pressed rather than a consequence of picking a mode.
    expect(sdkMock.shareApp).not.toHaveBeenCalled();
    expect(sdkMock.appPopout).not.toHaveBeenCalled();
    expect(isAppShareActive()).toBe(false);
    expect(isAppPoppedOut()).toBe(false);
    // And the camera is left alone, which is the whole point of the stage.
    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
    expect(sdkMock.setVideoFilter).not.toHaveBeenCalled();
  });

  it('shares the stage without touching the camera', async () => {
    const { initializeZoomSdk, setOverlayMode, setAppShare, isAppShareActive, OVERLAY_MODE_STAGE } =
      await loadModule();
    await initializeZoomSdk();
    await setOverlayMode(OVERLAY_MODE_STAGE, null);

    expect(await setAppShare(true)).toBe(true);

    expect(sdkMock.shareApp).toHaveBeenCalledWith({ action: 'start', withSound: false });
    expect(isAppShareActive()).toBe(true);
    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
    expect(sdkMock.setVideoFilter).not.toHaveBeenCalled();
  });

  it('keeps the share when a popout is refused mid-share', async () => {
    const { initializeZoomSdk, setOverlayMode, setAppShare, setAppPopout, isAppShareActive, isAppPoppedOut, OVERLAY_MODE_STAGE } =
      await loadModule();
    await initializeZoomSdk();
    await setOverlayMode(OVERLAY_MODE_STAGE, null);
    await setAppShare(true);
    // Zoom will not undock an app that is being shared. The stage hides the
    // button while sharing for that reason; this covers the request arriving
    // anyway, and the share surviving it.
    sdkMock.appPopout.mockRejectedValueOnce(Object.assign(new Error('cannot popout'), { code: 10247 }));

    expect(await setAppPopout(true)).toBe(false);

    expect(isAppPoppedOut()).toBe(false);
    expect(isAppShareActive()).toBe(true);
  });

  it('pushes no pixels while the stage is up, whoever asks', async () => {
    const { initializeZoomSdk, setOverlayMode, applyOverlay, OVERLAY_MODE_STAGE } = await loadModule();
    await initializeZoomSdk();
    const loads = stubImage();
    await setOverlayMode(OVERLAY_MODE_STAGE, null);

    // TimerContext calls applyOverlay on every status change regardless of mode.
    await applyOverlay('https://zoom.example/backgrounds/red.png');

    expect(sdkMock.setVideoFilter).not.toHaveBeenCalled();
    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
    expect(loads).toEqual([]);
  });

  it('stops a share and docks the window when the stage closes', async () => {
    const { initializeZoomSdk, setOverlayMode, setAppShare, setAppPopout, isAppShareActive, isAppPoppedOut, OVERLAY_MODE_STAGE, OVERLAY_MODE_CARD } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_STAGE, null);
    await setAppShare(true);
    await setAppPopout(true);

    await setOverlayMode(OVERLAY_MODE_CARD, null);

    // Neither should outlive the view that offered it — least of all the share,
    // which would leave the meeting watching a stage that is no longer there.
    expect(sdkMock.shareApp).toHaveBeenLastCalledWith({ action: 'stop' });
    expect(sdkMock.appPopout).toHaveBeenLastCalledWith({ action: 'dock' });
    expect(isAppShareActive()).toBe(false);
    expect(isAppPoppedOut()).toBe(false);
  });

  it('reports a refused popout rather than claiming the window opened', async () => {
    const { initializeZoomSdk, setAppPopout, isAppPoppedOut } = await loadModule();
    await initializeZoomSdk();
    // 10247: the running context cannot pop out. Mobile clients also reject the
    // capability outright at config() time.
    sdkMock.appPopout.mockRejectedValueOnce(Object.assign(new Error('cannot popout'), { code: 10247 }));

    expect(await setAppPopout(true)).toBe(false);
    expect(isAppPoppedOut()).toBe(false);
  });

  it('does not dock a window the client already docked itself', async () => {
    const { initializeZoomSdk, setOverlayMode, setAppPopout, handleAppPopout, isAppPoppedOut, OVERLAY_MODE_STAGE, OVERLAY_MODE_CARD } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_STAGE, null);
    await setAppPopout(true);

    // The user merged the window back from Zoom's own ellipsis menu.
    handleAppPopout({ action: 'dock', timestamp: 1 });
    expect(isAppPoppedOut()).toBe(false);
    sdkMock.appPopout.mockClear();

    await setOverlayMode(OVERLAY_MODE_CARD, null);

    expect(sdkMock.appPopout).not.toHaveBeenCalled();
  });

  it('follows a share stopped from Zoom\'s own toolbar', async () => {
    const { initializeZoomSdk, setAppShare, setShareChangeCallback, handleShareApp, isAppShareActive } =
      await loadModule();
    await initializeZoomSdk();
    const seen = [];
    setShareChangeCallback((sharing) => seen.push(sharing));
    await setAppShare(true);

    // Zoom's sharing toolbar never goes near our button, so without the event the
    // stage would keep offering "Stop sharing" for a share that already ended.
    handleShareApp('stop');
    expect(isAppShareActive()).toBe(false);

    handleShareApp('stop'); // duplicate, no second call
    handleShareApp({ action: 'start' }); // object form, seen on some clients
    handleShareApp('nonsense'); // malformed payload

    expect(seen).toEqual([false, true]);
  });

  it('follows Zoom\'s own Stop Share through onShareScreen', async () => {
    const { initializeZoomSdk, setAppShare, setShareChangeCallback, handleShareScreen, isAppShareActive } =
      await loadModule();
    // An app share is a screen share as far as the meeting is concerned, and this
    // event reaches clients that deliver neither onShareApp nor the meeting view.
    // It is what lets the stage follow Zoom's toolbar without polling for it.
    withUserContext({ participantUUID: 'me', screenName: 'Priya', role: 'host' });
    await initializeZoomSdk();
    const seen = [];
    setShareChangeCallback((sharing) => seen.push(sharing));
    await setAppShare(true);

    handleShareScreen({ participantUUID: 'me', action: 'stop', withSound: false, timestamp: 1 });

    expect(isAppShareActive()).toBe(false);
    expect(seen).toEqual([false]);
  });

  it('ignores a share of someone else\'s that stopped', async () => {
    const { initializeZoomSdk, setAppShare, handleShareScreen, isAppShareActive } = await loadModule();
    withUserContext({ participantUUID: 'me', screenName: 'Priya', role: 'host' });
    await initializeZoomSdk();
    await setAppShare(true);

    // The event is meeting-wide: it fires for everybody. Reading someone else's
    // share ending as ours would offer "Screenshare" over a stage the meeting is
    // still watching, and pressing it would ask Zoom for a second share.
    handleShareScreen({ participantUUID: 'someone-else', action: 'stop', timestamp: 1 });
    handleShareScreen({ participantUUID: 'me', action: 'start', timestamp: 2 });

    expect(isAppShareActive()).toBe(true);
  });

  it('leaves the share alone when it cannot tell whose it is', async () => {
    const { initializeZoomSdk, setAppShare, handleShareScreen, isAppShareActive } = await loadModule();
    // getUserContext refused — not defined on this client at all — so there is no
    // UUID to match against. Guessing is worse than the stale label: the other two
    // events and the check made before each stop still cover this client.
    await initializeZoomSdk();
    await setAppShare(true);

    handleShareScreen({ participantUUID: 'me', action: 'stop', timestamp: 1 });

    expect(isAppShareActive()).toBe(true);
  });

  it('follows a share stopped from Zoom\'s own toolbar through the meeting view', async () => {
    const { initializeZoomSdk, setAppShare, setShareChangeCallback, handleMeetingViewChange, isAppShareActive } =
      await loadModule();
    await initializeZoomSdk();
    const seen = [];
    setShareChangeCallback((sharing) => seen.push(sharing));
    await setAppShare(true);

    // onShareApp is the event for this, but it is not delivered by every client.
    handleMeetingViewChange({ presenting: false, timestamp: 1 });

    expect(isAppShareActive()).toBe(false);
    expect(seen).toEqual([false]);
  });

  it('reads nothing into a presenting flag that is on or absent', async () => {
    const { initializeZoomSdk, setAppShare, handleMeetingViewChange, isAppShareActive } = await loadModule();
    await initializeZoomSdk();
    await setAppShare(true);

    // Only the parameters that changed are present, so an event about the view
    // switching to gallery says nothing about sharing. And `presenting: true`
    // covers any share, ours or the user's own screen — never a reason to claim
    // the app is the thing on screen.
    handleMeetingViewChange({ view: 'gallery', timestamp: 1 });
    handleMeetingViewChange({ presenting: true, timestamp: 2 });

    expect(isAppShareActive()).toBe(true);
  });

  it('treats stopping an already-ended share as done, not as a failure', async () => {
    const { initializeZoomSdk, setAppShare, setShareChangeCallback, isAppShareActive } = await loadModule();
    await initializeZoomSdk();
    const seen = [];
    setShareChangeCallback((sharing) => seen.push(sharing));
    await setAppShare(true);
    sdkMock.shareApp.mockClear();
    // The organizer pressed Zoom's own Stop Share, and this client reported it
    // through neither onShareApp nor onMeetingViewChange. Whatever code the
    // refusal carries — clients word this differently — it is not a failure.
    sdkMock.getMeetingView.mockResolvedValue({ view: 'speaker', presenting: false });
    sdkMock.shareApp.mockRejectedValueOnce(Object.assign(new Error('failed to share'), { code: 10018 }));

    // The share they wanted gone is gone, so the button must not report failure.
    expect(await setAppShare(false)).toBe(true);
    expect(isAppShareActive()).toBe(false);
    expect(seen).toEqual([false]);
  });

  it('still asks Zoom to stop, in case the read had gone stale', async () => {
    const { initializeZoomSdk, setAppShare, isAppShareActive } = await loadModule();
    await initializeZoomSdk();
    await setAppShare(true);
    sdkMock.shareApp.mockClear();
    // A "nobody is presenting" read is never grounds for skipping the stop: if it
    // is wrong, skipping leaves the meeting watching a share we declared over.
    sdkMock.getMeetingView.mockResolvedValue({ view: 'speaker', presenting: false });

    expect(await setAppShare(false)).toBe(true);

    expect(sdkMock.shareApp).toHaveBeenCalledWith({ action: 'stop' });
    expect(isAppShareActive()).toBe(false);
  });

  it('accepts Zoom saying there was no share to stop', async () => {
    const { initializeZoomSdk, setAppShare, isAppShareActive } = await loadModule();
    await initializeZoomSdk();
    await setAppShare(true);
    // A client that cannot answer getMeetingView, so the truth only arrives as a
    // rejection from the stop itself. 10189: no ongoing screen share by this user.
    sdkMock.getMeetingView.mockRejectedValue(Object.assign(new Error('unsupported'), { code: 10116 }));
    sdkMock.shareApp.mockRejectedValueOnce(Object.assign(new Error('no share'), { code: 10189 }));

    expect(await setAppShare(false)).toBe(true);
    expect(isAppShareActive()).toBe(false);
  });

  it('still reports a stop the client genuinely refused', async () => {
    const { initializeZoomSdk, setAppShare } = await loadModule();
    await initializeZoomSdk();
    await setAppShare(true);
    sdkMock.getMeetingView.mockResolvedValue({ view: 'standard', presenting: true });
    sdkMock.shareApp.mockRejectedValueOnce(Object.assign(new Error('failed'), { code: 10018 }));

    // A share that is up and would not come down is exactly what the toast is
    // for; swallowing it would leave the meeting watching the stage.
    expect(await setAppShare(false)).toBe(false);
  });

  it('reconciles the share when the app comes back to the front', async () => {
    const { initializeZoomSdk, setAppShare, handleAppVisibilityChange, syncAppShareState, isAppShareActive } =
      await loadModule();
    await initializeZoomSdk();
    await setAppShare(true);
    sdkMock.getMeetingView.mockResolvedValue({ view: 'speaker', presenting: false });
    // Well past the settle window below, so this is the steady-state answer.
    vi.spyOn(performance, 'now').mockReturnValue(60_000);

    handleAppVisibilityChange({ visible: true, timestamp: 1 });
    // The handler cannot await; the state settles on the same check.
    await syncAppShareState();

    expect(isAppShareActive()).toBe(false);
  });

  it('ignores a poll that lands in the moments just after a share starts', async () => {
    const { initializeZoomSdk, setAppShare, syncAppShareState, isAppShareActive } = await loadModule();
    await initializeZoomSdk();
    await setAppShare(true);
    // The client's view state does not update in the same instant the share
    // begins. Believing this read would flip the button back to "Screenshare"
    // mid-share, and pressing it would then ask Zoom to start a second one.
    sdkMock.getMeetingView.mockResolvedValue({ view: 'speaker', presenting: false });

    expect(await syncAppShareState()).toBe(true);
    expect(sdkMock.getMeetingView).not.toHaveBeenCalled();
    expect(isAppShareActive()).toBe(true);
  });

  it('notifies the popout callback when the client docks the window', async () => {
    const { initializeZoomSdk, setPopoutChangeCallback, handleAppPopout } = await loadModule();
    await initializeZoomSdk();
    const seen = [];
    setPopoutChangeCallback((popped) => seen.push(popped));

    handleAppPopout({ action: 'undock', timestamp: 1 });
    handleAppPopout({ action: 'undock', timestamp: 2 }); // duplicate, no second call
    handleAppPopout({ action: 'dock', timestamp: 3 });
    handleAppPopout({ timestamp: 4 }); // malformed payload

    expect(seen).toEqual([true, false]);
  });

  it('restores the video overlay when returning from the stage', async () => {
    const { initializeZoomSdk, setOverlayMode, OVERLAY_MODE_STAGE, OVERLAY_MODE_CAMERA } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_STAGE, null);

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');

    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({
      fileUrl: 'https://zoom.example/backgrounds/green.png',
    });
  });
});

describe('getZoomParticipants', () => {
  it('returns an empty list without logging a bogus error when the SDK is unavailable', async () => {
    // A fresh module has sdkAvailable === false, which is also what every
    // dev-server page load sees (SpeakerInput calls this on mount). The
    // unavailable branch used to log a variable that was not bound in its
    // scope, so the call threw a ReferenceError that the outer catch swallowed
    // and relogged as 'Failed to get Zoom participants: ReferenceError'.
    const { getZoomParticipants } = await loadModule();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(getZoomParticipants()).resolves.toEqual({
      participants: [],
      role: '',
      restricted: false,
    });

    expect(errorSpy).not.toHaveBeenCalled();
  });

  // getUserContext is grantable in the Marketplace but reaches the client
  // through the SDK's proxy, so it is added to the mock per-test rather than to
  // the shared one — which stays a picture of what the SDK itself defines.
  function withUserContext(context) {
    sdkMock.getUserContext = vi.fn().mockResolvedValue(context);
    return sdkMock.getUserContext;
  }

  async function initialized() {
    sdkMock.config.mockResolvedValue({});
    const module = await loadModule();
    await module.initializeZoomSdk();
    return module;
  }

  afterEach(() => {
    delete sdkMock.getUserContext;
    delete sdkMock.getMeetingParticipants;
  });

  it('puts the organizer in their own speaker list', async () => {
    // getMeetingParticipants returns everybody except the caller, so on its own
    // it never offers the organizer the one name they most often have to time.
    withUserContext({ screenName: 'Priya', role: 'host', participantUUID: 'me' });
    sdkMock.getMeetingParticipants = vi.fn().mockResolvedValue({
      participants: [{ screenName: 'Sam', participantUUID: 'p2' }],
    });
    const { getZoomParticipants } = await initialized();

    const result = await getZoomParticipants();

    // Self leads: it is the name most likely to be wanted.
    expect(result.participants).toEqual([
      { id: 'me', name: 'Priya' },
      { id: 'p2', name: 'Sam' },
    ]);
    expect(result.restricted).toBe(false);
  });

  it('does not list the organizer twice if the client already included them', async () => {
    withUserContext({ screenName: 'Priya', role: 'coHost', participantUUID: 'me' });
    sdkMock.getMeetingParticipants = vi.fn().mockResolvedValue({
      participants: [
        { screenName: 'Priya', participantUUID: 'me' },
        { screenName: 'Sam', participantUUID: 'p2' },
      ],
    });
    const { getZoomParticipants } = await initialized();

    expect((await getZoomParticipants()).participants).toEqual([
      { id: 'me', name: 'Priya' },
      { id: 'p2', name: 'Sam' },
    ]);
  });

  it('still offers the organizer their own name when they are not hosting', async () => {
    // getMeetingParticipants is host and co-host only. An attendee running the
    // timer used to get an empty list and no reason for it.
    withUserContext({ screenName: 'Priya', role: 'attendee', participantUUID: 'me' });
    sdkMock.getMeetingParticipants = vi.fn().mockRejectedValue(
      Object.assign(new Error('not allowed'), { code: 10102 })
    );
    const { getZoomParticipants } = await initialized();

    const result = await getZoomParticipants();

    expect(result.participants).toEqual([{ id: 'me', name: 'Priya' }]);
    // The one cause the organizer can act on, and the only one worth telling
    // them about.
    expect(result.restricted).toBe(true);
  });

  it('does not blame the role when a host\'s list fails for another reason', async () => {
    withUserContext({ screenName: 'Priya', role: 'host', participantUUID: 'me' });
    sdkMock.getMeetingParticipants = vi.fn().mockRejectedValue(new Error('bridge timeout'));
    const { getZoomParticipants } = await initialized();

    const result = await getZoomParticipants();

    // Telling a host to ask for co-host would be nonsense advice.
    expect(result.restricted).toBe(false);
    expect(result.participants).toEqual([{ id: 'me', name: 'Priya' }]);
  });
});

describe('leaving a stage mode is never dropped by the overlay queue', () => {
  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
    sdkMock.shareApp.mockResolvedValue({});
    sdkMock.appPopout.mockResolvedValue({});
  });

  it('stops the share even when a newer overlay push supersedes the teardown', async () => {
    const { initializeZoomSdk, setOverlayMode, setAppShare, applyOverlay, isAppShareActive, OVERLAY_MODE_STAGE, OVERLAY_MODE_CARD } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_STAGE, null);
    await setAppShare(true);
    expect(isAppShareActive()).toBe(true);

    // Exactly what the UI does on exit: React flips the mode, whose effect fires
    // an applyOverlay for the incoming card mode while the teardown is in flight.
    // Routed through the queue, that push would bump the request id and the
    // teardown would be skipped, leaving the meeting shared with no stage on
    // screen and no way back to it.
    const exiting = setOverlayMode(OVERLAY_MODE_CARD, 'https://zoom.example/backgrounds/blue.png');
    applyOverlay('https://zoom.example/backgrounds/blue.png');
    await exiting;

    expect(sdkMock.shareApp).toHaveBeenCalledWith({ action: 'stop' });
    expect(isAppShareActive()).toBe(false);
  });

  it('does not stop a share the client already ended', async () => {
    const { initializeZoomSdk, setOverlayMode, setAppShare, handleShareApp, OVERLAY_MODE_STAGE, OVERLAY_MODE_CARD } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_STAGE, null);
    await setAppShare(true);

    // onShareApp reports a stop from Zoom's own toolbar, so the flag is
    // trustworthy now and a redundant stop is not needed to cover for it.
    handleShareApp('stop');
    sdkMock.shareApp.mockClear();

    await setOverlayMode(OVERLAY_MODE_CARD, null);

    expect(sdkMock.shareApp).not.toHaveBeenCalled();
  });
});

describe('entering a stage mode leaves the camera untouched', () => {
  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
    sdkMock.shareApp.mockResolvedValue({});
    sdkMock.appPopout.mockResolvedValue({});
  });

  it('clears the virtual background when switching from camera mode to the stage', async () => {
    const { initializeZoomSdk, setOverlayMode, OVERLAY_MODE_CAMERA, OVERLAY_MODE_STAGE } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    sdkMock.removeVirtualBackground.mockClear();

    await setOverlayMode(OVERLAY_MODE_STAGE, null);

    // Otherwise the color stays behind the user's face while the stage is shared.
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
  });

  it('touches neither pipeline when nothing of ours is applied', async () => {
    const { initializeZoomSdk, setOverlayMode, OVERLAY_MODE_STAGE } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    // Card mode from the start and no speech yet, so nothing was ever pushed.
    await setOverlayMode(OVERLAY_MODE_STAGE, null);

    // Neither removal is free. The background one raises a confirmation dialog
    // every single time. deleteVideoFilter looked free, but Zoom documents it as
    // deleting filters set by other apps and setting the user's Video Filters
    // setting to None — so calling it on the way to the stage turned off a
    // filter the organizer had chosen for themselves.
    expect(sdkMock.deleteVideoFilter).not.toHaveBeenCalled();
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
  });

  it('takes down the card mode filter it did apply', async () => {
    const { initializeZoomSdk, applyOverlay, setOverlayMode, OVERLAY_MODE_STAGE } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    await applyOverlay('https://zoom.example/backgrounds/blue.png');

    await setOverlayMode(OVERLAY_MODE_STAGE, null);

    expect(sdkMock.deleteVideoFilter).toHaveBeenCalled();
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
  });

  it('stops prompting once the virtual background has been removed', async () => {
    const { initializeZoomSdk, setOverlayMode, OVERLAY_MODE_CAMERA, OVERLAY_MODE_STAGE, OVERLAY_MODE_CARD } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    await setOverlayMode(OVERLAY_MODE_STAGE, null);
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalledTimes(1);
    sdkMock.removeVirtualBackground.mockClear();

    // Returning to the stage must not re-prompt: it is already gone.
    await setOverlayMode(OVERLAY_MODE_CARD, null);
    await setOverlayMode(OVERLAY_MODE_STAGE, null);

    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
  });

  it('still clears the camera when a newer overlay push supersedes the switch', async () => {
    const { initializeZoomSdk, setOverlayMode, applyOverlay, OVERLAY_MODE_CAMERA, OVERLAY_MODE_STAGE } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    sdkMock.removeVirtualBackground.mockClear();

    const switching = setOverlayMode(OVERLAY_MODE_STAGE, null);
    applyOverlay('https://zoom.example/backgrounds/red.png');
    await switching;

    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
  });

  it('carries on when the client reports there was nothing to clear', async () => {
    const { initializeZoomSdk, setOverlayMode, getOverlayMode, OVERLAY_MODE_STAGE } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    // 10195: no overlay exists to remove. Expected, not a reason to abort.
    sdkMock.deleteVideoFilter.mockRejectedValueOnce(Object.assign(new Error('none'), { code: 10195 }));
    sdkMock.removeVirtualBackground.mockRejectedValueOnce(Object.assign(new Error('none'), { code: 10195 }));

    await setOverlayMode(OVERLAY_MODE_STAGE, null);

    expect(getOverlayMode()).toBe(OVERLAY_MODE_STAGE);
  });
});

describe('the debug panel reports on every API the app uses', () => {
  it('covers every zoomSdk call in the module', async () => {
    const called = new Set([
      ...[...zoomSdkSource.matchAll(/zoomSdk\.([a-zA-Z]+)\s*(?:\(|\?\.\()/g)].map(([, name]) => name),
      // Reached by name through callSdkApi rather than as a property, because the
      // npm SDK defines no wrapper for them. Invisible to the pattern above, and
      // just as much a call the debug panel has to report on.
      ...[...zoomSdkSource.matchAll(/callSdkApi\(\s*'([a-zA-Z]+)'/g)].map(([, name]) => name),
      // Reached through the dispatcher directly when the wrapper's fixed 10 s
      // timeout is too short (the invitation waits on Zoom's Allow prompt).
      ...[...zoomSdkSource.matchAll(/callZoomApi\(\s*'([a-zA-Z]+)'/g)].map(([, name]) => name),
    ]);
    const { USED_SDK_APIS } = await loadModule();
    const declared = new Set(USED_SDK_APIS.map((api) => api.name));

    // A method called but not declared is one the panel stays silent about, so a
    // client missing it reads as all-green. Add it to USED_SDK_APIS.
    expect([...called].filter((name) => !declared.has(name))).toEqual([]);
    // And the reverse, so the list does not accumulate APIs we stopped calling.
    expect([...declared].filter((name) => !called.has(name))).toEqual([]);
  });

  // Grantable in the Marketplace, absent from the npm typings — checked against
  // @zoom/appssdk 0.16.36, 0.16.40, 0.16.41 (latest) and the CDN bundle in
  // August 2026. Requesting them is what makes the grant arrive on a client that
  // has them, so the app asks ahead of the SDK on purpose; config() lists any
  // refusal in unsupportedApis and isApiAvailable keeps every call site honest.
  // Delete an entry once the typings catch up — the assertion below covers it
  // again from that moment.
  const AHEAD_OF_SDK_CAPABILITIES = [
    'getCurrentVirtualBackground',
    'getVirtualBackgrounds',
    'getVirtualBackgroundData',
  ];

  it('requests capabilities the SDK actually defines', async () => {
    // A capability is the exact API or event name. "videoFilter" and
    // "virtualBackground" look like they cover a family of calls but are not
    // capabilities at all, so requesting them granted nothing — and
    // removeVirtualBackground, never requested, came back refused.
    const typings = await import('@zoom/appssdk/dist/sdk.d.ts?raw').then((m) => m.default);
    const known = new Set(
      typings
        .match(/declare type Apis = ([^;]+);/)[1]
        .split('|')
        .map((name) => name.trim().replace(/'/g, ''))
    );
    const { USED_SDK_APIS } = await loadModule();

    const requested = USED_SDK_APIS
      .map((api) => api.capability)
      .filter(Boolean)
      .filter((name) => !AHEAD_OF_SDK_CAPABILITIES.includes(name));
    expect(requested.filter((name) => !known.has(name))).toEqual([]);
    // Guard the allowance itself: an entry that the SDK has since defined is
    // stale and should go back under the assertion above.
    expect(AHEAD_OF_SDK_CAPABILITIES.filter((name) => known.has(name))).toEqual([]);
    // And the method we call has to be the one we asked for.
    USED_SDK_APIS.filter((api) => api.capability).forEach((api) => {
      expect(api.capability).toBe(api.name);
    });
  });

  it('reports what a bare-bones client is missing, with a reason', async () => {
    const { getMissingSdkApis, USED_SDK_APIS } = await loadModule();
    // Nothing configured yet: every API reads as missing, each with its purpose.
    const missing = getMissingSdkApis();
    expect(missing.length).toBeGreaterThan(0);
    missing.forEach((api) => {
      expect(api.purpose).toBeTruthy();
      expect(typeof api.required).toBe('boolean');
    });
    expect(missing.length).toBeLessThanOrEqual(USED_SDK_APIS.length);
  });

  it('lists nothing once the client offers everything', async () => {
    const { getMissingSdkApis, USED_SDK_APIS } = await loadModule();
    // Added for this test only: sdkMock is shared, and leaving methods on it
    // would quietly change what every later test's client appears to support.
    const added = USED_SDK_APIS.map((api) => api.name).filter(
      (name) => typeof sdkMock[name] !== 'function'
    );
    added.forEach((name) => { sdkMock[name] = vi.fn(); });

    try {
      expect(getMissingSdkApis()).toEqual([]);
    } finally {
      added.forEach((name) => { delete sdkMock[name]; });
    }
  });
});

describe('guest mode: re-approving the app from inside Zoom', () => {
  // promptAuthorize and onMyUserContextChange are grantable in the Marketplace
  // but reach the client through the SDK's proxy, so they are added to the mock
  // per-test — the shared mock stays a picture of what the SDK itself defines.
  afterEach(() => {
    delete sdkMock.promptAuthorize;
    delete sdkMock.onMyUserContextChange;
    delete sdkMock.getUserContext;
  });

  it('asks Zoom to prompt the user, and says the request was taken', async () => {
    sdkMock.config.mockResolvedValue({});
    sdkMock.promptAuthorize = vi.fn().mockResolvedValue({ message: 'Success' });
    sdkMock.onMyUserContextChange = vi.fn();
    const { promptZoomAuthorize } = await loadModule();

    await expect(promptZoomAuthorize()).resolves.toEqual({ prompted: true, listening: true });
    expect(sdkMock.promptAuthorize).toHaveBeenCalledTimes(1);
  });

  // Without the context event the page cannot hear the approval, so a prompt
  // that seems to go nowhere may simply have gone unheard (#247).
  it('says when the page cannot hear the approval', async () => {
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['onMyUserContextChange'] });
    sdkMock.promptAuthorize = vi.fn().mockResolvedValue({ message: 'Success' });
    sdkMock.onMyUserContextChange = vi.fn();
    const { promptZoomAuthorize } = await loadModule();

    await expect(promptZoomAuthorize()).resolves.toEqual({ prompted: true, listening: false });
  });

  // Refused means the caller should fall back to the browser install flow; a
  // rejection at the bridge means the same thing. Neither may throw into the UI,
  // and each says why, for the funnel.
  it('reports not_supported when the client refused promptAuthorize, without calling it', async () => {
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['promptAuthorize'] });
    sdkMock.promptAuthorize = vi.fn();
    const { promptZoomAuthorize } = await loadModule();

    await expect(promptZoomAuthorize()).resolves.toEqual({ prompted: false, reason: 'not_supported' });
    expect(sdkMock.promptAuthorize).not.toHaveBeenCalled();
  });

  it('reports prompt_failed with Zoom\'s code when promptAuthorize rejects', async () => {
    sdkMock.config.mockResolvedValue({});
    sdkMock.promptAuthorize = vi.fn().mockRejectedValue(Object.assign(new Error('not now'), { code: 10024 }));
    const { promptZoomAuthorize } = await loadModule();

    await expect(promptZoomAuthorize()).resolves.toEqual({
      prompted: false,
      reason: 'prompt_failed',
      errorCode: '10024',
    });
  });

  // An error message can carry a URL or a name; only a plain code may leave.
  it.each([
    ['no code', undefined],
    ['a message in the code field', 'see https://zoom.us/oauth?user=ana'],
    ['an overlong code', 'X'.repeat(41)],
  ])('leaves the code out when the rejection has %s', async (_case, code) => {
    sdkMock.config.mockResolvedValue({});
    sdkMock.promptAuthorize = vi.fn().mockRejectedValue(Object.assign(new Error('https://zoom.us/x'), { code }));
    const { promptZoomAuthorize } = await loadModule();

    await expect(promptZoomAuthorize()).resolves.toEqual({ prompted: false, reason: 'prompt_failed' });
  });

  it('reports sdk_unavailable outside Zoom', async () => {
    sdkMock.config.mockRejectedValue(new Error('not in zoom'));
    const { promptZoomAuthorize } = await loadModule();

    await expect(promptZoomAuthorize()).resolves.toEqual({ prompted: false, reason: 'sdk_unavailable' });
  });

  it('subscribes to user-context changes when the client offers the event', async () => {
    sdkMock.config.mockResolvedValue({});
    sdkMock.onMyUserContextChange = vi.fn();
    const { initializeZoomSdk } = await loadModule();

    await initializeZoomSdk();

    expect(sdkMock.onMyUserContextChange).toHaveBeenCalledWith(expect.any(Function));
  });

  it('does not subscribe when the client refused the event', async () => {
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['onMyUserContextChange'] });
    sdkMock.onMyUserContextChange = vi.fn();
    const { initializeZoomSdk } = await loadModule();

    await initializeZoomSdk();

    expect(sdkMock.onMyUserContextChange).not.toHaveBeenCalled();
  });

  // The SDK's contract: a status change requires config() to run again, and a
  // user who just added the app is granted what a guest was refused. Every
  // isApiAvailable check reads off that second answer, so it has to happen
  // before anyone is told the status changed.
  it('re-runs config on a context change, then reports the new status', async () => {
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['setVirtualBackground'] });
    sdkMock.getUserContext = vi.fn().mockResolvedValue({ status: 'authenticated' });
    const { initializeZoomSdk, handleMyUserContextChange, setUserStatusChangeCallback, isApiAvailable } =
      await loadModule();
    await initializeZoomSdk();
    expect(isApiAvailable('setVirtualBackground')).toBe(false);

    // The user adds the app: the client now grants everything and calls them authorized.
    sdkMock.config.mockResolvedValue({ unsupportedApis: [] });
    sdkMock.getUserContext.mockResolvedValue({ status: 'authorized' });
    const seen = [];
    setUserStatusChangeCallback((status) => seen.push({ status, granted: isApiAvailable('setVirtualBackground') }));

    await handleMyUserContextChange({ role: 'host', screenName: 'Priya', timestamp: 1 });

    expect(sdkMock.config).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([{ status: 'authorized', granted: true }]);
  });

  it('still reports the status when the re-configuration fails', async () => {
    sdkMock.config.mockResolvedValue({});
    sdkMock.getUserContext = vi.fn().mockResolvedValue({ status: 'authorized' });
    const { initializeZoomSdk, handleMyUserContextChange, setUserStatusChangeCallback } = await loadModule();
    await initializeZoomSdk();
    sdkMock.config.mockRejectedValue(new Error('client busy'));
    const seen = [];
    setUserStatusChangeCallback((status) => seen.push(status));

    await expect(handleMyUserContextChange({})).resolves.toBeUndefined();

    expect(seen).toEqual(['authorized']);
  });

  it('is a no-op before the SDK is up', async () => {
    const { handleMyUserContextChange, setUserStatusChangeCallback } = await loadModule();
    const callback = vi.fn();
    setUserStatusChangeCallback(callback);

    await handleMyUserContextChange({});

    expect(sdkMock.config).not.toHaveBeenCalled();
    expect(callback).not.toHaveBeenCalled();
  });
});

describe('asking Zoom for an authorization code (in-client OAuth)', () => {
  // Like promptAuthorize: added per test, so the shared mock stays a picture
  // of what the SDK defines without the Marketplace granting anything.
  afterEach(() => {
    delete sdkMock.authorize;
    delete sdkMock.onAuthorized;
  });

  /** A client that grants both, and whose user answers with `answer(state)`. */
  function grantingClient(answer) {
    sdkMock.config.mockResolvedValue({});
    sdkMock.onAuthorized = vi.fn();
    sdkMock.authorize = vi.fn(async ({ state }) => {
      const handler = sdkMock.onAuthorized.mock.calls[0][0];
      if (answer) setTimeout(() => answer(handler, state), 0);
      return { message: 'Success' };
    });
  }

  it('waits two minutes by default before calling it skipped', async () => {
    const { AUTHORIZE_CODE_TIMEOUT_MS } = await loadModule();
    expect(AUTHORIZE_CODE_TIMEOUT_MS).toBe(2 * 60 * 1000);
  });

  it('returns the code and the verifier Zoom answered our state with', async () => {
    grantingClient((handler, state) => handler({ code: 'the-code', state, result: true, redirectUri: 'https://zoom.example.test' }));
    const { requestZoomAuthorizeCode, PKCE_METHOD, challengeFor } = await loadModule();

    const result = await requestZoomAuthorizeCode();

    // Zoom's own echo of the redirect URI travels with the code, for the Worker's exchange.
    expect(result).toEqual({ status: 'code', code: 'the-code', codeVerifier: expect.any(String), redirectUri: 'https://zoom.example.test' });
    expect(result.codeVerifier).toMatch(/^[A-Za-z0-9\-._~]{43,128}$/);
    const [{ codeChallenge, state }] = sdkMock.authorize.mock.calls[0];
    expect(typeof state).toBe('string');
    expect(state.length).toBeGreaterThan(0);
    expect(codeChallenge).toBe(await challengeFor(result.codeVerifier, PKCE_METHOD));
    expect(sdkMock.onAuthorized).toHaveBeenCalledTimes(1);
  });

  it('is unavailable, and asks nothing, when the client refused authorize or onAuthorized', async () => {
    for (const refused of ['authorize', 'onAuthorized']) {
      grantingClient();
      sdkMock.config.mockResolvedValue({ unsupportedApis: [refused] });
      const { requestZoomAuthorizeCode } = await loadModule();

      await expect(requestZoomAuthorizeCode()).resolves.toEqual({ status: 'unavailable' });
      expect(sdkMock.authorize).not.toHaveBeenCalled();
    }
  });

  it('is unavailable outside Zoom', async () => {
    sdkMock.config.mockRejectedValue(new Error('not in zoom'));
    sdkMock.authorize = vi.fn();
    sdkMock.onAuthorized = vi.fn();
    const { requestZoomAuthorizeCode } = await loadModule();

    await expect(requestZoomAuthorizeCode()).resolves.toEqual({ status: 'unavailable' });
    expect(sdkMock.authorize).not.toHaveBeenCalled();
  });

  it('is skipped when authorize rejects', async () => {
    grantingClient();
    sdkMock.authorize.mockRejectedValue(new Error('user closed it'));
    const { requestZoomAuthorizeCode } = await loadModule();

    await expect(requestZoomAuthorizeCode()).resolves.toEqual({ status: 'skipped' });
  });

  it('is skipped when the user declines on Zoom\'s screen', async () => {
    grantingClient((handler, state) => handler({ code: '', state, result: false }));
    const { requestZoomAuthorizeCode } = await loadModule();

    await expect(requestZoomAuthorizeCode()).resolves.toEqual({ status: 'skipped' });
  });

  it('is skipped when no code arrives in time', async () => {
    grantingClient();
    const { requestZoomAuthorizeCode } = await loadModule();

    await expect(requestZoomAuthorizeCode({ timeoutMs: 5 })).resolves.toEqual({ status: 'skipped' });
  });

  it('ignores an event carrying someone else\'s state', async () => {
    grantingClient((handler, state) => {
      handler({ code: 'foreign-code', state: 'not-ours', result: true });
      handler({ code: 'no-state-code', result: true });
      handler({ code: 'our-code', state, result: true });
    });
    const { requestZoomAuthorizeCode } = await loadModule();

    await expect(requestZoomAuthorizeCode()).resolves.toMatchObject({ status: 'code', code: 'our-code' });
  });

  // A user who took longer than the timeout to approve has still approved.
  it('still hands over a code that arrives after the timeout', async () => {
    let answerLate;
    grantingClient((handler, state) => { answerLate = () => handler({ code: 'late-code', state, result: true }); });
    const { requestZoomAuthorizeCode } = await loadModule();
    const onLateCode = vi.fn();

    const result = await requestZoomAuthorizeCode({ timeoutMs: 5, onLateCode });
    expect(result).toEqual({ status: 'skipped' });

    answerLate();
    expect(onLateCode).toHaveBeenCalledWith({
      code: 'late-code',
      codeVerifier: expect.stringMatching(/^[A-Za-z0-9\-._~]{43,128}$/),
      redirectUri: window.location.href,
    });
    // Delivered once: the request is spent.
    answerLate();
    expect(onLateCode).toHaveBeenCalledTimes(1);
  });

  // On 2026-12-10 the dev client refused the bare origin. Zoom's sample sends
  // the page address, so that is what goes when Zoom sends no echo.
  it('sends this page\'s address as the redirect URI when Zoom\'s event carries none', async () => {
    grantingClient((handler, state) => handler({ code: 'c', state, result: true }));
    const { requestZoomAuthorizeCode } = await loadModule();

    await expect(requestZoomAuthorizeCode()).resolves.toMatchObject({ status: 'code', redirectUri: window.location.href });
  });

  it('subscribes to onAuthorized once, however many times it asks', async () => {
    grantingClient((handler, state) => handler({ code: 'c', state, result: true }));
    const { requestZoomAuthorizeCode } = await loadModule();

    await requestZoomAuthorizeCode();
    await requestZoomAuthorizeCode();

    expect(sdkMock.authorize).toHaveBeenCalledTimes(2);
    expect(sdkMock.onAuthorized).toHaveBeenCalledTimes(1);
  });

  it('builds a plain challenge as the verifier itself, and an S256 one per RFC 7636', async () => {
    const { challengeFor } = await loadModule();
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';

    expect(await challengeFor(verifier, 'plain')).toBe(verifier);
    expect(await challengeFor(verifier, 'S256')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
});

describe('the client owns the background, so our record of it goes stale', () => {
  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
  });

  it('re-applies the branded background after the user swaps it in Zoom', async () => {
    const { initializeZoomSdk, setOverlayMode, applyOverlay, OVERLAY_MODE_CAMERA } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    expect(sdkMock.setVirtualBackground).toHaveBeenCalled();
    sdkMock.setVirtualBackground.mockClear();

    // The organizer opens Zoom's own Background & Effects panel and picks
    // something else, or clears it. Nothing reports that to the app, so our
    // record still claims green is up — and skipping the push on the strength of
    // that record leaves the branded image gone for the rest of the meeting.
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    expect(sdkMock.setVirtualBackground).toHaveBeenCalled();
  });

  it('forgets what it believed once the app is brought back to the front', async () => {
    const { initializeZoomSdk, applyOverlay, isOverlayActive, handleAppVisibilityChange } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    await applyOverlay('https://zoom.example/backgrounds/blue.png');
    expect(isOverlayActive()).toBe(true);
    sdkMock.setVideoFilter.mockClear();

    // Away and back: time enough to have changed anything in Zoom's own settings.
    handleAppVisibilityChange({ visible: false });
    handleAppVisibilityChange({ visible: true });

    await applyOverlay('https://zoom.example/backgrounds/blue.png');
    expect(sdkMock.setVideoFilter).toHaveBeenCalled();
  });

  it('knows a background of ours is up even after the webview was re-created', async () => {
    // Camera mode, branded background applied, then the organizer closes and
    // reopens the app panel. Zoom re-creates the webview, so the in-memory record
    // is gone while the background is still on their face. Callers ask
    // isOverlayActive() before paying for a removal dialog, so a false here is
    // what left the branded image up whether or not the timer was running.
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    const { initializeZoomSdk, setOverlayMode, isOverlayActive, removeOverlay, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    await setOverlayMode(OVERLAY_MODE_CAMERA, null);

    expect(isOverlayActive()).toBe(true);

    await removeOverlay();
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
    expect(isOverlayActive()).toBe(false);
  });

  it.each([
    // What Zoom for Windows sends (2026-12-23): the documented code, as a string.
    ['as a string', '10195'],
    ['as a number, as documented', 10195],
  ])('stops believing in a background the user has already cleared themselves (code %s)', async (_name, code) => {
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    const { initializeZoomSdk, setOverlayMode, isOverlayActive, removeOverlay, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    await setOverlayMode(OVERLAY_MODE_CAMERA, null);
    // 10195: there was nothing to remove, because they cleared it in Zoom.
    sdkMock.removeVirtualBackground.mockRejectedValueOnce(
      Object.assign(new Error('none'), { code })
    );

    await removeOverlay();

    // isOverlayActive is the gate callers check before paying for a removal.
    // Left true, every idle moment from here on would ask Zoom to remove a
    // background that is not there, prompting the organizer each time.
    expect(isOverlayActive()).toBe(false);
  });

  it('still collapses the duplicate push two call sites make for one change', async () => {
    const { initializeZoomSdk, applyOverlay } = await loadModule();
    await initializeZoomSdk();
    stubImage();

    // TimerContext and LiveTab both react to the same status change. The queue
    // drops the superseded request, so this must stay one push.
    await Promise.all([
      applyOverlay('https://zoom.example/backgrounds/red.png'),
      applyOverlay('https://zoom.example/backgrounds/red.png'),
    ]);

    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);
  });
});

describe('clearing the video on request', () => {
  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
  });

  it('removes only the pipeline that is actually holding our card', async () => {
    const { initializeZoomSdk, applyOverlay, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    // Card mode: a filter of ours, and no background at any point.
    await applyOverlay('https://zoom.example/backgrounds/blue.png');

    const result = await clearVideoPipelines();

    expect(sdkMock.deleteVideoFilter).toHaveBeenCalled();
    // Asking to remove a background that was never applied costs the user a
    // confirmation dialog and then fails.
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, declined: false, unanswered: false, ungranted: [], lostBackground: false });
  });

  it('touches neither pipeline when the video is already the user\'s own', async () => {
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();

    const result = await clearVideoPipelines();

    // Pressing the eraser on an untouched video must be a no-op, not a pair of
    // removals aimed at empty pipelines — deleteVideoFilter would take the
    // organizer's own filter down with it.
    expect(sdkMock.deleteVideoFilter).not.toHaveBeenCalled();
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, declined: false, unanswered: false, ungranted: [], lostBackground: false });
  });

  it('does not ask about a virtual background in camera mode when none is ours', async () => {
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    await setOverlayMode(OVERLAY_MODE_CAMERA, null);
    sdkMock.removeVirtualBackground.mockClear();

    const result = await clearVideoPipelines();

    // Being in camera mode is not evidence that a background is applied. Zoom
    // offers no way to ask, so the record is all there is — and asking anyway
    // puts a "remove your virtual background?" dialog in front of someone who
    // does not have one.
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, declined: false, unanswered: false, ungranted: [], lostBackground: false });
  });

  it('reports success when a pipeline we never touched refuses to clear', async () => {
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    // Whatever the client calls it, "nothing was there" is the expected answer,
    // not a failure the organizer should see a red toast about.
    sdkMock.deleteVideoFilter.mockRejectedValueOnce(
      Object.assign(new Error('no filter'), { code: 99999 })
    );

    expect(await clearVideoPipelines()).toEqual({ ok: true, declined: false, unanswered: false, ungranted: [], lostBackground: false });
  });

  it('reports failure when something we did apply will not come off', async () => {
    const { initializeZoomSdk, applyOverlay, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    await applyOverlay('https://zoom.example/backgrounds/green.png');
    sdkMock.deleteVideoFilter.mockRejectedValueOnce(
      Object.assign(new Error('busy'), { code: 99999 })
    );

    expect(await clearVideoPipelines()).toEqual({ ok: false, declined: false, unanswered: false, ungranted: [], lostBackground: false });
  });

  it('removes a background applied in camera mode, and only asks once', async () => {
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    sdkMock.removeVirtualBackground.mockClear();

    expect(await clearVideoPipelines()).toEqual({ ok: true, declined: false, unanswered: false, ungranted: [], lostBackground: false });
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalledTimes(1);

    // Already gone: clearing again must not re-prompt.
    sdkMock.removeVirtualBackground.mockClear();
    await clearVideoPipelines();
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
  });

  it.each([
    // What Zoom sends on Mac and Windows (2026-12-23): the documented code, as a string.
    ['as a string', '10017'],
    ['as a number, as documented', 10017],
  ])('reports a declined confirmation as declined, not as a failure (code %s)', async (_name, code) => {
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    // 10017: the user dismissed Zoom's "remove background?" dialog.
    sdkMock.removeVirtualBackground.mockRejectedValueOnce(
      Object.assign(new Error('declined'), { code })
    );

    expect(await clearVideoPipelines()).toEqual({ ok: true, declined: true, unanswered: false, ungranted: [], lostBackground: false });

    // Still up, so a second press must try again rather than assume it is gone.
    sdkMock.removeVirtualBackground.mockClear();
    await clearVideoPipelines();
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
  });

  it.each([
    // What Zoom for Windows sends (2026-12-23): the documented code, as a string.
    ['as a string', '10195'],
    ['as a number, as documented', 10195],
  ])('counts a filter that is already gone as cleared (code %s)', async (_name, code) => {
    localStorage.setItem('toastmaster_zoom_video_filter_applied', 'true');
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    sdkMock.deleteVideoFilter.mockRejectedValueOnce(
      Object.assign(new Error('No video filter exists.'), { code })
    );

    expect(await clearVideoPipelines()).toEqual({ ok: true, declined: false, unanswered: false, ungranted: [], lostBackground: false });

    expect(sdkMock.deleteVideoFilter).toHaveBeenCalledTimes(1);

    // Forgotten, so the next press does not ask for it, and fail, again.
    sdkMock.deleteVideoFilter.mockClear();
    await clearVideoPipelines();
    expect(sdkMock.deleteVideoFilter).not.toHaveBeenCalled();
  });

  it('reports a prompt nobody answered in time as unanswered, neither refused nor failed', async () => {
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    sdkMock.removeVirtualBackground.mockRejectedValueOnce(sdkTimedOut('removeVirtualBackground'));

    expect(await clearVideoPipelines()).toEqual({ ok: true, declined: false, unanswered: true, ungranted: [], lostBackground: false });

    // Zoom's prompt is still open and the card still up: the next press asks again.
    sdkMock.removeVirtualBackground.mockClear();
    await clearVideoPipelines();
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
  });

  it('calls a count-up that times out a failure, since Zoom asks nothing before removing it', async () => {
    localStorage.setItem('toastmaster_zoom_virtual_foreground_applied', 'true');
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    sdkMock.removeVirtualForeground.mockRejectedValueOnce(sdkTimedOut('removeVirtualForeground'));

    expect(await clearVideoPipelines()).toMatchObject({ ok: false, unanswered: false });
  });

  it.each([
    ['as a string', '10195'],
    ['as a number, as documented', 10195],
  ])('forgets a count-up that is already gone on a mode switch (code %s)', async (_name, code) => {
    localStorage.setItem('toastmaster_zoom_virtual_foreground_applied', 'true');
    const { initializeZoomSdk, setOverlayMode, OVERLAY_MODE_STAGE } = await loadModule();
    await initializeZoomSdk();
    sdkMock.removeVirtualForeground.mockRejectedValueOnce(
      Object.assign(new Error('nothing applied'), { code })
    );

    await setOverlayMode(OVERLAY_MODE_STAGE, null);

    expect(sdkMock.removeVirtualForeground).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('toastmaster_zoom_virtual_foreground_applied')).toBeNull();
  });

  it('still finds a background left behind by an earlier session', async () => {
    // Zoom reloads the webview whenever the panel is reopened, which is exactly
    // when an organizer reaches for this button. An in-memory flag would be false
    // here and the stuck background would survive the clear.
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();

    expect(await clearVideoPipelines()).toEqual({ ok: true, declined: false, unanswered: false, ungranted: [], lostBackground: false });
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
    expect(localStorage.getItem('toastmaster_zoom_virtual_background_applied')).toBeNull();
  });

  it('still finds a filter left behind by an earlier session', async () => {
    // Same reload, the other pipeline. Reading activeOverlay for this made a
    // failed delete look like "there was nothing there", so the button reported
    // success over a card that was still on the tile.
    localStorage.setItem('toastmaster_zoom_video_filter_applied', 'true');
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    sdkMock.deleteVideoFilter.mockRejectedValueOnce(
      Object.assign(new Error('busy'), { code: 99999 })
    );

    expect(await clearVideoPipelines()).toEqual({ ok: false, declined: false, unanswered: false, ungranted: [], lostBackground: false });
    // Still up, so the record must survive for the next attempt.
    expect(localStorage.getItem('toastmaster_zoom_video_filter_applied')).toBe('true');
  });

  it('names a pipeline the client refuses to let the app touch', async () => {
    // config() resolves even when a capability is refused; the refusal arrives
    // in unsupportedApis. Calling the API anyway rejects at the bridge, which
    // read as an ordinary failure and sent the organizer to check settings that
    // were never the problem.
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['removeVirtualBackground'] });
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();

    expect(await clearVideoPipelines()).toEqual({
      ok: true,
      declined: false,
      unanswered: false,
      ungranted: ['virtual background'],
      lostBackground: false,
    });
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    // Nothing was removed, so the record must not claim otherwise.
    expect(localStorage.getItem('toastmaster_zoom_virtual_background_applied')).toBe('true');
  });

  it('says nothing about a refused pipeline that was holding nothing', async () => {
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['deleteVideoFilter', 'setVideoFilter'] });
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();

    // No filter of ours is up, so a missing removal API costs the organizer
    // nothing and is not worth a red toast.
    expect(await clearVideoPipelines()).toEqual({ ok: true, declined: false, unanswered: false, ungranted: [], lostBackground: false });
  });

  it('falls back to setVideoFilter(null) when only the deleter is refused', async () => {
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['deleteVideoFilter'] });
    localStorage.setItem('toastmaster_zoom_video_filter_applied', 'true');
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();

    expect(await clearVideoPipelines()).toEqual({ ok: true, declined: false, unanswered: false, ungranted: [], lostBackground: false });
    expect(sdkMock.deleteVideoFilter).not.toHaveBeenCalled();
    expect(sdkMock.setVideoFilter).toHaveBeenCalledWith({ fileUrl: null });
  });
});

describe('capability reporting', () => {
  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
  });

  it('reports a refused API as missing, not as present', async () => {
    // The npm SDK defines every documented method on its prototype whether or
    // not the client granted it, so a typeof check reported a limited client as
    // all-green. unsupportedApis is the only truthful signal.
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['setVirtualBackground'] });
    const { initializeZoomSdk, getMissingSdkApis, isApiAvailable } = await loadModule();
    await initializeZoomSdk();

    expect(isApiAvailable('setVirtualBackground')).toBe(false);
    expect(isApiAvailable('setVideoFilter')).toBe(true);
    expect(getMissingSdkApis().map((api) => api.name)).toContain('setVirtualBackground');
  });
});

describe('putting the user back on their own background', () => {
  // getCurrentVirtualBackground is grantable in the Marketplace but absent from
  // the shipped SDK, so it is added to the mock here rather than to the shared
  // one — the module reaches it through isApiAvailable either way, and the
  // shared mock stays an honest picture of what a real client offers today.
  function withBackgroundReader(current) {
    sdkMock.getCurrentVirtualBackground = vi.fn().mockResolvedValue(current);
    return sdkMock.getCurrentVirtualBackground;
  }

  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
  });

  afterEach(() => {
    delete sdkMock.getCurrentVirtualBackground;
    delete sdkMock.getVirtualBackgrounds;
  });

  it('restores the blur the user arrived with instead of stripping them bare', async () => {
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    const read = withBackgroundReader({ id: 'Blur' });

    // Snapshot happens on the first push, while their blur is still up.
    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    expect(read).toHaveBeenCalled();

    // Ours is up now, so the read reports something that is not their blur.
    read.mockResolvedValue({ id: 'timer-green' });
    const result = await clearVideoPipelines();

    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ blur: true });
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    expect(result.ok).toBe(true);
    expect(result.lostBackground).toBe(false);
  });

  /** An ImageData-shaped payload, as getVirtualBackgroundData returns. */
  function fakePixels(width = 1920, height = 1080) {
    return { width, height, data: new Uint8ClampedArray(4) };
  }

  it('puts the user back on their own background image', async () => {
    // The report that prompted this: someone joins on a bookshelf, times a
    // speech, and the last color hands them back their bare office.
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    const read = withBackgroundReader({ id: 'vb-77', name: 'bookshelf.png' });
    const pixels = fakePixels();
    sdkMock.callZoomApi.mockResolvedValue({ imageData: pixels });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    read.mockResolvedValue({ id: 'timer-green' });
    const result = await clearVideoPipelines();

    // getVirtualBackgroundData turns the snapshotted id into pixels, which is the
    // only input setVirtualBackground accepts for an image.
    expect(sdkMock.callZoomApi).toHaveBeenCalledWith('getVirtualBackgroundData', { backgroundId: 'vb-77' }, expect.any(Number));
    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ imageData: pixels });
    // Removal is what used to strip them bare, and it is also the one call here
    // that costs a confirmation dialog.
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, lostBackground: false });
  });

  it('accepts a bare ImageData response, not only a wrapped one', async () => {
    // An ImageData has a `data` property of its own, so unwrapping by key order
    // would reach past the ImageData to its byte array and then reject that as
    // unusable — dropping the background for a response that was perfectly good.
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    const read = withBackgroundReader({ id: 'vb-77', name: 'bookshelf.png' });
    const pixels = fakePixels();
    sdkMock.callZoomApi.mockResolvedValue(pixels);

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    read.mockResolvedValue({ id: 'timer-green' });
    const result = await clearVideoPipelines();

    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ imageData: pixels });
    expect(result).toMatchObject({ ok: true, lostBackground: false });
  });

  it('restores from the stored id after the webview reloads', async () => {
    // Zoom reloads the app whenever the panel is reopened, which drops the pixel
    // cache. The id is persisted precisely so the pixels can be fetched again.
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    localStorage.setItem(
      'toastmaster_zoom_previous_background',
      JSON.stringify({ type: 'image', id: 'vb-77', name: 'bookshelf.png' })
    );
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    withBackgroundReader({ id: 'timer-red' });
    const pixels = fakePixels();
    sdkMock.callZoomApi.mockResolvedValue({ imageData: pixels });

    const result = await clearVideoPipelines();

    expect(sdkMock.callZoomApi).toHaveBeenCalledWith('getVirtualBackgroundData', { backgroundId: 'vb-77' }, expect.any(Number));
    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ imageData: pixels });
    expect(result).toMatchObject({ ok: true, lostBackground: false });
  });

  it('removes and says so when Zoom will not hand the pixels over', async () => {
    // A stock background the client declines, or an id it no longer knows. The
    // color still has to come off, so removal stays the fallback — and the
    // organizer is told rather than left to notice on their own tile.
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    const read = withBackgroundReader({ id: 'vb-77', name: 'beach.png' });
    sdkMock.callZoomApi.mockRejectedValue(new Error('not available'));

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    read.mockResolvedValue({ id: 'timer-green' });
    const result = await clearVideoPipelines();

    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, lostBackground: true });
  });

  it('removes rather than restoring a response it cannot read as pixels', async () => {
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    const read = withBackgroundReader({ id: 'vb-77', name: 'beach.png' });
    // Neither an ImageData nor anything wrapping one. Guessing here would push
    // rubbish onto the user's video.
    sdkMock.callZoomApi.mockResolvedValue({ status: 'ok' });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    read.mockResolvedValue({ id: 'timer-green' });
    const result = await clearVideoPipelines();

    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalledWith(
      expect.objectContaining({ imageData: expect.anything() })
    );
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, lostBackground: true });
  });

  /** How many times the pixels were asked for, across every id. */
  function pixelFetches() {
    return sdkMock.callZoomApi.mock.calls.filter(([api]) => api === 'getVirtualBackgroundData').length;
  }

  it('keeps the record so a later speech restores even after the read stops working', async () => {
    // The record used to be cleared once spent, on the grounds that the next
    // speech could always re-read it. It cannot: the read needs a getter not
    // every client grants, and one failure then dropped the organizer to a bare
    // camera for the rest of the meeting.
    const { initializeZoomSdk, setOverlayMode, applyOverlay, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    const read = withBackgroundReader({ id: 'vb-77', name: 'bookshelf.png' });
    const pixels = fakePixels();
    sdkMock.callZoomApi.mockResolvedValue({ imageData: pixels });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    read.mockResolvedValue({ id: 'timer-green' });
    await clearVideoPipelines();
    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ imageData: pixels });

    // Second speaker, with the client no longer answering at all. Pushed through
    // applyOverlay rather than setOverlayMode, which returns early once the mode
    // is already camera and would leave this asserting on the first speech.
    read.mockRejectedValue(new Error('not supported'));
    sdkMock.setVirtualBackground.mockClear();
    await applyOverlay('https://zoom.example/backgrounds/red.png');
    const result = await clearVideoPipelines();

    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ imageData: pixels });
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, lostBackground: false });
  });

  it('does not re-fetch the pixels for a background that has not changed', async () => {
    // The organizer keeps one background all meeting, so the re-read before every
    // push finds the same one. Dropping the cache on each would ship megabytes
    // across the bridge once per speaker for no gain.
    const { initializeZoomSdk, setOverlayMode, applyOverlay, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    const bookshelf = { id: 'vb-77', name: 'bookshelf.png' };
    const read = withBackgroundReader(bookshelf);
    const pixels = fakePixels();
    sdkMock.callZoomApi.mockResolvedValue({ imageData: pixels });

    // The reader has to move with the video, or the second clear correctly
    // decides the background is already theirs and skips — which is what made an
    // earlier version of this test pass while proving nothing.
    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    read.mockResolvedValue({ id: 'timer-green' });
    await clearVideoPipelines();

    // Second speaker, back on the same bookshelf the restore just put up.
    read.mockResolvedValue(bookshelf);
    await applyOverlay('https://zoom.example/backgrounds/red.png');
    read.mockResolvedValue({ id: 'timer-red' });
    await clearVideoPipelines();

    // Both speeches genuinely restored, so the single fetch is a cache hit and
    // not a clear that quietly did nothing.
    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ imageData: pixels });
    expect(pixelFetches()).toBe(1);
  });

  it('re-fetches once the user picks a different background themselves', async () => {
    const { initializeZoomSdk, setOverlayMode, applyOverlay, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    const read = withBackgroundReader({ id: 'vb-77', name: 'bookshelf.png' });
    const kitchen = fakePixels(1280, 720);
    sdkMock.callZoomApi.mockResolvedValue({ imageData: fakePixels() });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    read.mockResolvedValue({ id: 'timer-green' });
    await clearVideoPipelines();

    // They visited Background & Effects between speakers. Nothing reports that,
    // so the next snapshot is the only thing that can notice.
    read.mockResolvedValue({ id: 'vb-99', name: 'kitchen.png' });
    sdkMock.callZoomApi.mockResolvedValue({ imageData: kitchen });
    await applyOverlay('https://zoom.example/backgrounds/red.png');
    read.mockResolvedValue({ id: 'timer-red' });
    await clearVideoPipelines();

    // The kitchen goes back, not the cached bookshelf.
    expect(sdkMock.callZoomApi).toHaveBeenLastCalledWith('getVirtualBackgroundData', { backgroundId: 'vb-99' }, expect.any(Number));
    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ imageData: kitchen });
    expect(pixelFetches()).toBe(2);
  });

  it('restores an image on a client that granted the setter but not the remover', async () => {
    // The two capabilities are granted independently, and putting an image back
    // is a set. Gating it on the remover reported the pipeline ungranted and left
    // the last speech color on the tile.
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    localStorage.setItem(
      'toastmaster_zoom_previous_background',
      JSON.stringify({ type: 'image', id: 'vb-77', name: 'bookshelf.png' })
    );
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['removeVirtualBackground'] });
    await initializeZoomSdk();
    withBackgroundReader({ id: 'timer-red' });
    const pixels = fakePixels();
    sdkMock.callZoomApi.mockResolvedValue({ imageData: pixels });

    const result = await clearVideoPipelines();

    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({ imageData: pixels });
    expect(result).toMatchObject({ ok: true, ungranted: [], lostBackground: false });
  });

  it('records a bare camera as theirs, so a later clear aims at bare rather than nothing', async () => {
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    withBackgroundReader({ id: 'None' });

    await clearVideoPipelines();

    expect(JSON.parse(localStorage.getItem('toastmaster_zoom_previous_background'))).toEqual({
      type: 'none',
    });
  });

  it('bounds the pixel fetch well under the SDK default, so FINISH cannot stall on it', async () => {
    // A client that takes the call and never answers is what an apiName it does
    // not recognise looks like from here. callZoomApi gives up on its own after
    // 10s, which would freeze the handover between pressing FINISH and the video
    // coming back, then remove anyway.
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    localStorage.setItem(
      'toastmaster_zoom_previous_background',
      JSON.stringify({ type: 'image', id: 'vb-77', name: 'bookshelf.png' })
    );
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    withBackgroundReader({ id: 'timer-red' });
    sdkMock.callZoomApi.mockResolvedValue({ imageData: fakePixels() });

    await clearVideoPipelines();

    const [, , timeout] = sdkMock.callZoomApi.mock.calls.find(
      ([api]) => api === 'getVirtualBackgroundData'
    );
    expect(timeout).toBeGreaterThan(0);
    expect(timeout).toBeLessThan(10000);
  });

  /** Reject like a client that dislikes the payload, not the id. */
  function validationError() {
    return Object.assign(new Error('Validation error, please check API parameters.'), { code: -1 });
  }

  it('decodes the base64 JPEG a real client returns, not a bare ImageData', async () => {
    // What a 7.1.5 desktop client sends is { imageData: { data: "/9j/4AAQ…" } } —
    // a base64 JPEG, despite the field being called imageData. Reading it as the
    // ImageData that setVirtualBackground takes is what turned a call that had
    // genuinely succeeded into "returned no usable pixels".
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    // 2560x1440 source, so the 1920x1080 ceiling is exercised: an ImageData that
    // large would pass setVirtualBackground's documented 15MB limit.
    stubImage(2560, 1440);
    const read = withBackgroundReader({
      currentBackground: { id: 'AD3E044A', name: 'San Francisco' },
      currentBackgroundSetting: 'background',
    });
    sdkMock.callZoomApi.mockResolvedValue({ imageData: { data: '/9j/4AAQSkZJRgABAQAASABIAAD' } });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    read.mockResolvedValue({ currentBackground: { id: 'timer-green' }, currentBackgroundSetting: 'background' });
    const result = await clearVideoPipelines();

    const [applied] = sdkMock.setVirtualBackground.mock.lastCall;
    expect(applied.imageData).toMatchObject({ width: 1920, height: 1080 });
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, lostBackground: false });
  });

  it('does not shrink a restored background to the overlay ceiling', async () => {
    // The overlay path clamps to 640x360, which is right for a card overwritten
    // every second and wrong for handing someone their own background back.
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage(1280, 720);
    const read = withBackgroundReader({
      currentBackground: { id: 'AD3E044A', name: 'San Francisco' },
      currentBackgroundSetting: 'background',
    });
    sdkMock.callZoomApi.mockResolvedValue({ imageData: { data: '/9j/4AAQSkZJRg' } });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    read.mockResolvedValue({ currentBackground: { id: 'timer-green' }, currentBackgroundSetting: 'background' });
    await clearVideoPipelines();

    // Under the ceiling, so it comes back at its own size rather than upscaled.
    const [applied] = sdkMock.setVirtualBackground.mock.lastCall;
    expect(applied.imageData).toMatchObject({ width: 1280, height: 720 });
  });

  it('reads the id from the saved-list response, which names it differently', async () => {
    // getVirtualBackgrounds answers { backgrounds, currentBackgroundId,
    // currentBackgroundSetting } — no applied-background object at all. A client
    // granting only this getter used to read as "did not say".
    const { normalizeVirtualBackground } = await loadModule();

    expect(
      normalizeVirtualBackground({
        backgrounds: [
          { id: '732EE50D', name: 'Golden Gate' },
          { id: 'AD3E044A', name: 'San Francisco' },
        ],
        currentBackgroundId: 'AD3E044A',
        currentBackgroundSetting: 'background',
      })
    ).toEqual({ type: 'image', id: 'AD3E044A', name: 'San Francisco' });

    // 'background' is the client's word for "an image is up", and it must not be
    // mistaken for none or blur.
    expect(
      normalizeVirtualBackground({ currentBackgroundId: 'AD3E044A', currentBackgroundSetting: 'background' })
    ).toEqual({ type: 'image', id: 'AD3E044A' });
  });

  it('names the payload it sent when the client rejects it', async () => {
    // "Validation error, please check API parameters" with no record of what was
    // sent leaves nothing to act on. The log has to decompose the call.
    const { initializeZoomSdk, setLogCallback, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    const lines = [];
    setLogCallback((message) => lines.push(message));
    await initializeZoomSdk();
    stubImage();
    withBackgroundReader({
      currentBackground: { id: 'vb-77', name: 'San Francisco' },
      currentBackgroundSetting: 'image',
    });
    sdkMock.callZoomApi.mockRejectedValue(validationError());

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    await clearVideoPipelines();

    expect(lines.some((line) => line.includes('getVirtualBackgroundData({ id: "vb-77" }) failed'))).toBe(true);
  });

  it('tries other payload spellings before giving up', async () => {
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    const read = withBackgroundReader({
      currentBackground: { id: 'vb-77', name: 'San Francisco' },
      currentBackgroundSetting: 'image',
    });
    const pixels = fakePixels();
    // This client wants virtualBackgroundId, not id.
    sdkMock.callZoomApi.mockImplementation((api, payload) => {
      if (api !== 'getVirtualBackgroundData') return Promise.resolve({});
      if (payload?.virtualBackgroundId === 'vb-77') return Promise.resolve({ imageData: pixels });
      return Promise.reject(validationError());
    });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    read.mockResolvedValue({ currentBackground: { id: 'timer-green' }, currentBackgroundSetting: 'image' });
    const result = await clearVideoPipelines();

    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ imageData: pixels });
    expect(result).toMatchObject({ ok: true, lostBackground: false });
  });

  it('falls back to the id the saved list uses for the same background', async () => {
    // The docs say ids for getVirtualBackgroundData come from getVirtualBackgrounds,
    // not from getCurrentVirtualBackground. The two need not agree, and a stock
    // background is where they would not.
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    const read = withBackgroundReader({
      currentBackground: { id: 'current-77', name: 'San Francisco' },
      currentBackgroundSetting: 'image',
    });
    const pixels = fakePixels();
    sdkMock.callZoomApi.mockImplementation((api, payload) => {
      if (api === 'getVirtualBackgrounds') {
        return Promise.resolve({
          virtualBackgrounds: [
            { id: 'list-99', name: 'San Francisco' },
            { id: 'list-11', name: 'Golden Gate' },
          ],
        });
      }
      if (payload?.backgroundId === 'list-99') return Promise.resolve({ imageData: pixels });
      return Promise.reject(validationError());
    });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    read.mockResolvedValue({ currentBackground: { id: 'timer-green' }, currentBackgroundSetting: 'image' });
    const result = await clearVideoPipelines();

    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ imageData: pixels });
    // Only the entry that matches by name. Feeding every saved background to the
    // getter in turn would be a lot of calls to land on one the user never had up.
    expect(sdkMock.callZoomApi).not.toHaveBeenCalledWith(
      'getVirtualBackgroundData',
      { backgroundId: 'list-11' },
      expect.any(Number)
    );
    expect(result).toMatchObject({ ok: true, lostBackground: false });
  });

  it('does not repeat a failed run of calls while the organizer waits', async () => {
    // The prefetch at speech start has already established the answer. Repeating
    // it on the restore path stalls the handover to learn nothing new.
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    const read = withBackgroundReader({
      currentBackground: { id: 'vb-77', name: 'San Francisco' },
      currentBackgroundSetting: 'image',
    });
    sdkMock.callZoomApi.mockRejectedValue(validationError());

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    const afterPrefetch = pixelFetches();
    expect(afterPrefetch).toBeGreaterThan(0);

    read.mockResolvedValue({ currentBackground: { id: 'timer-green' }, currentBackgroundSetting: 'image' });
    const result = await clearVideoPipelines();

    expect(pixelFetches()).toBe(afterPrefetch);
    // Still removes, so the speech color cannot outlive the speech.
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, lostBackground: true });
  });

  it('reaches the getters that have no wrapper method through the bridge', async () => {
    // The bug this whole path had: isApiAvailable demanded typeof
    // zoomSdk[name] === 'function', which no client can satisfy for an API the
    // npm SDK never defines. Every read below was dead code as a result.
    const { initializeZoomSdk, isApiAvailable } = await loadModule();
    await initializeZoomSdk();

    expect(typeof sdkMock.getVirtualBackgroundData).not.toBe('function');
    expect(isApiAvailable('getVirtualBackgroundData')).toBe(true);
    expect(isApiAvailable('getVirtualBackgrounds')).toBe(true);
  });

  it('treats a refused getter as refused even though it has no wrapper', async () => {
    const { initializeZoomSdk, isApiAvailable } = await loadModule();
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['getVirtualBackgroundData'] });
    await initializeZoomSdk();

    expect(isApiAvailable('getVirtualBackgroundData')).toBe(false);
    expect(isApiAvailable('getVirtualBackgrounds')).toBe(true);
  });

  it('leaves a background that is no longer ours completely alone', async () => {
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    const read = withBackgroundReader({ id: 'vb-77', name: 'beach.png' });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    sdkMock.removeVirtualBackground.mockClear();
    sdkMock.setVirtualBackground.mockClear();
    // The user went to Background & Effects and put their own back. Nothing
    // reports that, so the record still says one of ours is up.
    read.mockResolvedValue({ id: 'vb-77', name: 'beach.png' });

    const result = await clearVideoPipelines();

    // Removing here would raise a confirmation dialog over a video that is
    // already exactly how they want it.
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, declined: false });
  });

  it('leaves a bare camera alone rather than removing nothing', async () => {
    // Set before the module loads: it reads the record at import time, so a
    // later write would leave the flag false and the test would pass for the
    // wrong reason.
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    withBackgroundReader({ id: 'None' });

    const result = await clearVideoPipelines();

    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true });
    expect(localStorage.getItem('toastmaster_zoom_virtual_background_applied')).toBeNull();
  });

  it('falls back to the old removal when the client cannot report the background', async () => {
    // No reader granted: exactly today's clients. The record stays in charge.
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();

    expect(await clearVideoPipelines()).toMatchObject({ ok: true });
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
  });

  it('names the nested keys of a shape it cannot read, without dumping the pixels', async () => {
    // Top-level keys alone cost a round-trip: they said "currentBackground,
    // currentBackgroundSetting" without saying what was inside, which is the part
    // that fixes the parser. An ImageData's byte array must stay out of it — the
    // panel would be unreadable and the real answer buried.
    const { initializeZoomSdk, setLogCallback, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    const lines = [];
    setLogCallback((message) => lines.push(message));
    await initializeZoomSdk();
    stubImage();
    withBackgroundReader({
      unexpected: { deeper: 'value' },
      pixels: { width: 4, height: 4, data: new Uint8ClampedArray(64) },
    });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    await clearVideoPipelines();

    const complaint = lines.find((line) => line.includes('does not recognise'));
    expect(complaint).toContain('unexpected: { deeper: "value" }');
    expect(complaint).toContain('Uint8ClampedArray(64)');
    expect(complaint).not.toMatch(/0, 0, 0/);
  });

  it('reads the shape a real client actually sends', async () => {
    // Observed on a 5.17 desktop client, from the debug log of a restore that
    // failed: getCurrentVirtualBackground answers with two fields, not one. The
    // parser read only the object and called a perfectly good answer
    // unrecognisable, so the clear removed the organizer's background instead of
    // putting it back.
    const { normalizeVirtualBackground } = await loadModule();

    expect(
      normalizeVirtualBackground({
        currentBackground: { id: 'vb-77', name: 'bookshelf.png' },
        currentBackgroundSetting: 'image',
      })
    ).toEqual({ type: 'image', id: 'vb-77', name: 'bookshelf.png' });

    // The setting is the only field that separates "none" from "did not say".
    expect(
      normalizeVirtualBackground({ currentBackground: null, currentBackgroundSetting: 'none' })
    ).toEqual({ type: 'none' });
    expect(
      normalizeVirtualBackground({ currentBackground: null, currentBackgroundSetting: 'blur' })
    ).toEqual({ type: 'blur' });
    // Case and padding are the client's business, not ours.
    expect(
      normalizeVirtualBackground({ currentBackground: null, currentBackgroundSetting: ' Blur ' })
    ).toEqual({ type: 'blur' });
    // It wins over an image left in the object, since it says what is applied.
    expect(
      normalizeVirtualBackground({
        currentBackground: { id: 'vb-77', name: 'bookshelf.png' },
        currentBackgroundSetting: 'None',
      })
    ).toEqual({ type: 'none' });
  });

  it('restores end to end from the real client shape', async () => {
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    const read = withBackgroundReader({
      currentBackground: { id: 'vb-77', name: 'bookshelf.png' },
      currentBackgroundSetting: 'image',
    });
    const pixels = fakePixels();
    sdkMock.callZoomApi.mockResolvedValue({ imageData: pixels });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    read.mockResolvedValue({
      currentBackground: { id: 'timer-green' },
      currentBackgroundSetting: 'image',
    });
    const result = await clearVideoPipelines();

    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ imageData: pixels });
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, lostBackground: false });
  });

  it('gives up rather than guessing at a response it does not recognise', async () => {
    // The response shape cannot be pinned down while the API is absent from the
    // SDK, so anything unfamiliar has to mean "the client did not say" — never
    // an answer that decides whether the user gets a dialog.
    const { normalizeVirtualBackground } = await loadModule();

    expect(normalizeVirtualBackground({ id: 'None' })).toEqual({ type: 'none' });
    expect(normalizeVirtualBackground({ type: 'blur' })).toEqual({ type: 'blur' });
    expect(normalizeVirtualBackground({ currentVirtualBackground: { id: 'Blur' } })).toEqual({ type: 'blur' });
    expect(normalizeVirtualBackground({ id: 'vb-1', name: 'beach.png' })).toEqual({
      type: 'image', id: 'vb-1', name: 'beach.png',
    });
    expect(normalizeVirtualBackground(undefined)).toBeNull();
    expect(normalizeVirtualBackground({})).toBeNull();
    expect(normalizeVirtualBackground({ somethingElse: 42 })).toBeNull();
  });
});

// The organizer's own background is a looping video. Zoom will hand one back
// through no API at all — setVirtualBackground takes imageData, a fileUrl or
// blur, and none of those is a video — so replacing it means losing it. The
// reported bug: a speech ended and their beach was gone, replaced by None,
// recoverable only from Zoom's own Background & Effects panel.
describe('an organizer whose own background is a video', () => {
  function withBackgroundReader(current) {
    sdkMock.getCurrentVirtualBackground = vi.fn().mockResolvedValue(current);
    return sdkMock.getCurrentVirtualBackground;
  }

  beforeEach(() => {
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({});
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualForeground.mockResolvedValue({});
  });

  afterEach(() => {
    delete sdkMock.getCurrentVirtualBackground;
    delete sdkMock.getVirtualBackgrounds;
  });

  it('recognises a video background rather than calling it an image', async () => {
    const { normalizeVirtualBackground } = await loadModule();

    // However the client says it: an explicit setting...
    expect(
      normalizeVirtualBackground({
        currentBackground: { id: 'vb-9', name: 'Waves' },
        currentBackgroundSetting: 'video',
      })
    ).toEqual({ type: 'video', id: 'vb-9', name: 'Waves' });
    // ...a flag on the entry...
    expect(
      normalizeVirtualBackground({
        currentBackground: { id: 'vb-9', name: 'Waves', isVideo: true },
        currentBackgroundSetting: 'background',
      })
    ).toEqual({ type: 'video', id: 'vb-9', name: 'Waves' });
    // ...or nothing but the file name, which is all some clients give.
    expect(
      normalizeVirtualBackground({
        currentBackground: { id: 'vb-9', name: 'beach-loop.mp4' },
        currentBackgroundSetting: 'background',
      })
    ).toEqual({ type: 'video', id: 'vb-9', name: 'beach-loop.mp4' });

    // A still is still a still, and must keep going down the replace-and-restore
    // path that every other organizer gets.
    expect(
      normalizeVirtualBackground({
        currentBackground: { id: 'vb-9', name: 'beach.png' },
        currentBackgroundSetting: 'background',
      })
    ).toEqual({ type: 'image', id: 'vb-9', name: 'beach.png' });
  });

  it('never replaces it, banding the card color over the video instead', async () => {
    const { operations } = stubCanvas();
    const { initializeZoomSdk, setOverlayMode, applyOverlay, OVERLAY_MODE_CAMERA } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    withBackgroundReader({
      currentBackground: { id: 'vb-9', name: 'beach-loop.mp4' },
      currentBackgroundSetting: 'video',
    });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    await applyOverlay('https://zoom.example/backgrounds/red.png');

    // Not once, across two colors. This is the whole fix: what is never taken
    // away cannot fail to come back.
    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
    expect(sdkMock.setVirtualForeground).toHaveBeenCalledWith({
      imageData: expect.anything(),
      persistence: 'meeting',
    });
    expect(drewBand(operations)).toBe(true);
  });

  it('leaves the video playing when the speech ends', async () => {
    // The report, exactly: finish or clear, and the beach was replaced by None.
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubCanvas();
    stubImage();
    withBackgroundReader({
      currentBackground: { id: 'vb-9', name: 'beach-loop.mp4' },
      currentBackgroundSetting: 'video',
    });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    const result = await clearVideoPipelines();

    // Only our own band comes off. The background is never addressed, so it
    // cannot be reset to None — and the organizer is never asked to confirm a
    // removal either, since that dialog belongs to removeVirtualBackground.
    expect(sdkMock.removeVirtualForeground).toHaveBeenCalled();
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, lostBackground: false });
  });

  it('keeps the band up while the organizer has the clock hidden', async () => {
    // Over a video the band is the entire timing signal, where normally the
    // card behind them is. Hiding the readout must not take the color with it.
    const { operations } = stubCanvas();
    const { initializeZoomSdk, setOverlayMode, setOverlayTimeLabel, setOverlayTimeVisible, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    withBackgroundReader({
      currentBackground: { id: 'vb-9', name: 'beach-loop.mp4' },
      currentBackgroundSetting: 'video',
    });
    setOverlayTimeLabel('00:05');
    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');

    setOverlayTimeVisible(false);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sdkMock.removeVirtualForeground).not.toHaveBeenCalled();
    expect(drewBand(operations)).toBe(true);
  });

  it('still finds the band after a webview reload, so the eraser can clear it', async () => {
    // Over a video there is no card and no filter: the foreground flag is the
    // only trace of us, and Zoom wipes the in-memory record on every reopen.
    localStorage.setItem('toastmaster_zoom_virtual_foreground_applied', 'true');
    const { initializeZoomSdk, isOverlayActive } = await loadModule();
    await initializeZoomSdk();

    expect(isOverlayActive()).toBe(true);
  });

  it('declines the setter and says why for a video an older build displaced', async () => {
    // Reachable only from a record written before camera mode stopped replacing
    // one. There is no call that puts a video back, so the branded background
    // still has to come off — but the organizer is told, not left to notice.
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    localStorage.setItem(
      'toastmaster_zoom_previous_background',
      JSON.stringify({ type: 'video', id: 'vb-9', name: 'beach-loop.mp4' })
    );
    const { initializeZoomSdk, setLogCallback, clearVideoPipelines } = await loadModule();
    const lines = [];
    setLogCallback((message) => lines.push(message));
    await initializeZoomSdk();
    stubCanvas();
    withBackgroundReader({ id: 'timer-green' });

    const result = await clearVideoPipelines();

    // Never handed to the setter: every spelling of it would fail. And never
    // even asked for as pixels — a video has none this API can return.
    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
    expect(sdkMock.callZoomApi).not.toHaveBeenCalledWith(
      'getVirtualBackgroundData',
      expect.anything(),
      expect.anything()
    );
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, lostBackground: true });
    expect(lines.some((line) => line.includes('video background'))).toBe(true);
  });

  it('still replaces a still image outright, which is what the room expects', async () => {
    // The guard on the fix. Only a video takes the band; every other organizer
    // keeps the full timing card behind their face, and keeps the restore.
    const { initializeZoomSdk, setOverlayMode, OVERLAY_MODE_CAMERA } = await loadModule();
    await initializeZoomSdk();
    stubCanvas();
    stubImage();
    withBackgroundReader({
      currentBackground: { id: 'vb-77', name: 'bookshelf.png' },
      currentBackgroundSetting: 'background',
    });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');

    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({
      fileUrl: 'https://zoom.example/backgrounds/green.png',
    });
  });

  it('samples the band color from the card edge, not the wordmark in the middle', async () => {
    const { sampleCardBandColor } = await loadModule();
    // A 8x8 card: red edge, grey block in the middle where the logo sits.
    const width = 8;
    const height = 8;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4;
        const middle = x > 1 && x < 6 && y > 1 && y < 6;
        data[i] = middle ? 128 : 215;
        data[i + 1] = middle ? 128 : 8;
        data[i + 2] = middle ? 128 : 6;
        data[i + 3] = 255;
      }
    }

    expect(sampleCardBandColor({ width, height, data })).toBe('rgb(215, 8, 6)');
    // Nothing opaque to average is an honest "no color", not black.
    expect(
      sampleCardBandColor({ width: 2, height: 2, data: new Uint8ClampedArray(16) })
    ).toBeNull();
  });
});

// Reported from production: an organizer on his own custom image background
// finished a speech with "show my own background" on, and was handed somebody
// else's custom background — then, later, None. One defect produces both, and
// which one he saw depended only on whether the background it picked at random
// happened to answer.
describe('restoring a background the client named but did not describe', () => {
  function withBackgroundReader(current) {
    sdkMock.getCurrentVirtualBackground = vi.fn().mockResolvedValue(current);
    return sdkMock.getCurrentVirtualBackground;
  }

  /** The state a build that replaced the background left behind. */
  function seedReplacedBackground(previous) {
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    localStorage.setItem('toastmaster_zoom_previous_background', JSON.stringify(previous));
  }

  function fakePixels(width = 1920, height = 1080) {
    return { width, height, data: new Uint8ClampedArray(4) };
  }

  // The organizer's own background, reported by id with no name — which is all
  // some clients give — plus a saved list that does not carry that id.
  const SAVED_LIST = {
    virtualBackgrounds: [
      { id: 'someone-elses-beach', name: 'Beach' },
      { id: 'someone-elses-office', name: 'Office' },
    ],
  };

  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({});
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
  });

  afterEach(() => {
    delete sdkMock.getCurrentVirtualBackground;
    delete sdkMock.getVirtualBackgrounds;
  });

  it('never applies a saved background it cannot tie to the one it is restoring', async () => {
    // The bug: the name filter read `!name || <matches>`, so no name kept every
    // entry. The first that answered went onto his video — a stranger's beach.
    seedReplacedBackground({ type: 'image', id: 'his-own-photo' });
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    withBackgroundReader({ id: 'timer-green' });
    sdkMock.callZoomApi.mockImplementation((api, payload) => {
      if (api === 'getVirtualBackgrounds') return Promise.resolve(SAVED_LIST);
      // His own id is refused, which is the documented normal case; every other
      // id in the list would answer perfectly well.
      if (payload?.backgroundId === 'his-own-photo' || payload?.id === 'his-own-photo'
          || payload?.virtualBackgroundId === 'his-own-photo') {
        return Promise.reject(Object.assign(new Error('Validation error'), { code: -1 }));
      }
      return Promise.resolve({ imageData: fakePixels() });
    });

    const result = await clearVideoPipelines();

    // Not one unrelated background was fetched, let alone applied.
    for (const id of ['someone-elses-beach', 'someone-elses-office']) {
      expect(sdkMock.callZoomApi).not.toHaveBeenCalledWith(
        'getVirtualBackgroundData', expect.objectContaining({ backgroundId: id }), expect.anything()
      );
    }
    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
    // Honest outcome: it could not be put back, and that is reported rather
    // than papered over with someone else's picture.
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, lostBackground: true });
  });

  it('still follows the saved list when the entry carries the id it tried', async () => {
    // The case the fallback exists for, and the one worth keeping: the list
    // knows this exact background under a second spelling.
    seedReplacedBackground({ type: 'image', id: 'current-77' });
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    withBackgroundReader({ id: 'timer-green' });
    const pixels = fakePixels();
    sdkMock.callZoomApi.mockImplementation((api, payload) => {
      if (api === 'getVirtualBackgrounds') {
        return Promise.resolve({
          virtualBackgrounds: [
            { id: 'current-77', backgroundId: 'list-99', name: 'Bookshelf' },
            { id: 'someone-elses-office', name: 'Office' },
          ],
        });
      }
      if (payload?.backgroundId === 'list-99') return Promise.resolve({ imageData: pixels });
      return Promise.reject(Object.assign(new Error('Validation error'), { code: -1 }));
    });

    const result = await clearVideoPipelines();

    // Same background, spelled the way getVirtualBackgroundData wants it — and
    // no name was needed to establish that.
    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ imageData: pixels });
    expect(result).toMatchObject({ ok: true, lostBackground: false });
  });

  it('says in the log why it would not guess, so this is diagnosable next time', async () => {
    seedReplacedBackground({ type: 'image', id: 'his-own-photo' });
    const { initializeZoomSdk, setLogCallback, clearVideoPipelines } = await loadModule();
    const lines = [];
    setLogCallback((message) => lines.push(message));
    await initializeZoomSdk();
    withBackgroundReader({ id: 'timer-green' });
    sdkMock.callZoomApi.mockImplementation((api) =>
      api === 'getVirtualBackgrounds'
        ? Promise.resolve(SAVED_LIST)
        : Promise.reject(Object.assign(new Error('Validation error'), { code: -1 }))
    );

    await clearVideoPipelines();

    expect(lines.some((line) => line.includes('not guessing'))).toBe(true);
  });
});

// clearVideoPipelines used to bypass the overlay queue while removeOverlay ran
// on it, so the two could interleave over the same records.
describe('a clear and a teardown asked for at the same moment', () => {
  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({});
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualForeground.mockResolvedValue({});
  });

  afterEach(() => {
    delete sdkMock.getCurrentVirtualBackground;
  });

  it('restores once, however many teardowns are in flight', async () => {
    // Both used to read virtualBackgroundApplied before either cleared it, so
    // both set out to restore. The second then met a background it did not
    // recognise — the first had already handed his own back — decided ours must
    // still be up, and went over the top of a video that was already correct.
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    localStorage.setItem(
      'toastmaster_zoom_previous_background',
      JSON.stringify({ type: 'image', id: 'vb-77', name: 'bookshelf.png' })
    );
    const { initializeZoomSdk, clearVideoPipelines, removeOverlay } = await loadModule();
    await initializeZoomSdk();
    stubImage();

    const own = { currentBackground: { id: 'vb-77', name: 'bookshelf.png' }, currentBackgroundSetting: 'image' };
    const ours = { currentBackground: { id: 'timer-green' }, currentBackgroundSetting: 'image' };
    let applied = ours;
    sdkMock.getCurrentVirtualBackground = vi.fn(() => Promise.resolve(applied));
    sdkMock.callZoomApi.mockResolvedValue({ imageData: { width: 1920, height: 1080, data: new Uint8ClampedArray(4) } });
    // Putting his background back is what the client would then report.
    sdkMock.setVirtualBackground.mockImplementation(() => {
      applied = own;
      return Promise.resolve({});
    });

    // Fired together, the way a finished speech and its reveal effect do.
    await Promise.all([clearVideoPipelines(), removeOverlay()]);

    // One restore, and no removal chasing it.
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
  });
});

// The organizer hands the app the background they want to end on, so the
// restore has nothing left to get wrong. Everything the guessing path could
// fail at — an id the pixel call refuses, a client that grants none of the
// getters, a name it never reported — stops applying the moment one is set.
describe('an own background the organizer set in the app', () => {
  function withBackgroundReader(current) {
    sdkMock.getCurrentVirtualBackground = vi.fn().mockResolvedValue(current);
    return sdkMock.getCurrentVirtualBackground;
  }

  /** Set one, the way OwnBackgroundPicker does. */
  function setOwnBackground() {
    localStorage.setItem('toastmaster_own_background', '1');
  }

  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({});
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualForeground.mockResolvedValue({});
  });

  afterEach(() => {
    delete sdkMock.getCurrentVirtualBackground;
    delete sdkMock.getVirtualBackgrounds;
  });

  it('restores it without asking Zoom anything at all', async () => {
    setOwnBackground();
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    const read = withBackgroundReader({ id: 'timer-green' });

    const result = await clearVideoPipelines();

    // Their image goes back...
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({ imageData: expect.anything() });
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    // ...and none of the three fragile getters was consulted to do it. This is
    // the point: they are absent from the shipped SDK typing and a client may
    // grant none of them, and every reported failure ran through one.
    expect(read).not.toHaveBeenCalled();
    expect(sdkMock.callZoomApi).not.toHaveBeenCalledWith(
      'getVirtualBackgroundData', expect.anything(), expect.anything()
    );
    expect(result).toMatchObject({ ok: true, lostBackground: false });
  });

  it('outranks a snapshot that says the organizer had something else', async () => {
    // The record says bookshelf; they told the app to end on their upload. The
    // upload wins, and the pixels for the bookshelf are never even fetched.
    setOwnBackground();
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    localStorage.setItem(
      'toastmaster_zoom_previous_background',
      JSON.stringify({ type: 'image', id: 'vb-77', name: 'bookshelf.png' })
    );
    const bookshelf = { width: 1920, height: 1080, data: new Uint8ClampedArray(4) };
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    withBackgroundReader({ id: 'timer-green' });
    sdkMock.callZoomApi.mockResolvedValue({ imageData: bookshelf });

    await clearVideoPipelines();

    const [applied] = sdkMock.setVirtualBackground.mock.lastCall;
    expect(applied.imageData).not.toBe(bookshelf);
  });

  it('outranks a blur, which the guessing path would have restored exactly', async () => {
    setOwnBackground();
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    localStorage.setItem('toastmaster_zoom_previous_background', JSON.stringify({ type: 'blur' }));
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    withBackgroundReader({ id: 'timer-green' });

    await clearVideoPipelines();

    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalledWith({ blur: true });
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({ imageData: expect.anything() });
  });

  it('replaces a video background too, since they said where to land', async () => {
    // The one case where setting this changes what kind of background they run
    // on. Without it a video is left alone, because nothing can put one back;
    // with it there is somewhere to land, so the card replaces it like any
    // other and the speech ends on the still they chose.
    setOwnBackground();
    const { initializeZoomSdk, setOverlayMode, clearVideoPipelines, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    withBackgroundReader({
      currentBackground: { id: 'vb-9', name: 'beach-loop.mp4' },
      currentBackgroundSetting: 'video',
    });

    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    // The card replaces it, rather than banding over the top.
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({
      fileUrl: 'https://zoom.example/backgrounds/green.png',
    });

    sdkMock.setVirtualBackground.mockClear();
    const result = await clearVideoPipelines();

    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({ imageData: expect.anything() });
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, lostBackground: false });
  });

  it('falls back to the old path when the image will not decode', async () => {
    // The flag promises pixels; a browser that cannot hand them over must not
    // turn that into a background that never comes off.
    setOwnBackground();
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    localStorage.setItem(
      'toastmaster_zoom_previous_background',
      JSON.stringify({ type: 'image', id: 'vb-77', name: 'bookshelf.png' })
    );
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    // No Image stub, so every decode rejects.
    withBackgroundReader({ id: 'timer-green' });
    const pixels = { width: 1920, height: 1080, data: new Uint8ClampedArray(4) };
    sdkMock.callZoomApi.mockResolvedValue({ imageData: pixels });

    const result = await clearVideoPipelines();

    // Back to asking Zoom, exactly as before the setting existed.
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({ imageData: pixels });
    expect(result).toMatchObject({ ok: true, lostBackground: false });
  });

  it('goes onto the video the moment it is set', async () => {
    // Picking a background and seeing nothing happen reads as a setting that
    // did not take. This is the one moment the organizer is looking at it.
    setOwnBackground();
    const { initializeZoomSdk, applyOwnBackground } = await loadModule();
    await initializeZoomSdk();
    stubImage();

    expect(await applyOwnBackground()).toBe('applied');
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({ imageData: expect.anything() });
  });

  it('is not recorded as ours, so a later teardown cannot take it off', async () => {
    setOwnBackground();
    const { initializeZoomSdk, applyOwnBackground, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    await applyOwnBackground();
    sdkMock.setVirtualBackground.mockClear();

    // Their own background is on the video and nothing of ours is; clearing
    // must leave it exactly where it is.
    const result = await clearVideoPipelines();

    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true });
  });

  it('declines while a timing card is on the video rather than replacing it', async () => {
    // Mid-speech the card is the whole reason the app is on screen. Showing the
    // organizer a preview by taking the color away from the room is a bad
    // trade, and the setting applies when the card comes off anyway.
    setOwnBackground();
    const { initializeZoomSdk, setOverlayMode, applyOwnBackground, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    sdkMock.setVirtualBackground.mockClear();

    expect(await applyOwnBackground()).toBe('busy');
    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
  });

  it('says so rather than claiming success when the client will not take it', async () => {
    setOwnBackground();
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['setVirtualBackground'] });
    const { initializeZoomSdk, applyOwnBackground } = await loadModule();
    await initializeZoomSdk();
    stubImage();

    expect(await applyOwnBackground()).toBe('unavailable');
    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
  });

  it('comes off the video when the organizer clears the setting', async () => {
    // The mirror of setting one. A setting that put an image on their video
    // should take it off again, rather than leaving it there with nothing left
    // that will ever remove it.
    const { initializeZoomSdk, removeOwnBackground } = await loadModule();
    await initializeZoomSdk();
    stubImage();

    expect(await removeOwnBackground()).toBe('removed');
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
  });

  it.each([
    ['a refusal, coded as a string', () => Object.assign(new Error('declined'), { code: '10017' }), 'declined'],
    ['a refusal, coded as a number', () => Object.assign(new Error('declined'), { code: 10017 }), 'declined'],
    ['no answer within 10 s', () => sdkTimedOut('removeVirtualBackground'), 'unanswered'],
  ])('tells the answer to Zoom\'s prompt apart from a failure: %s', async (_name, error, outcome) => {
    // Zoom always asks before removing a background. Saying no leaves the
    // video alone, which is a normal outcome — the setting is gone either way.
    const { initializeZoomSdk, removeOwnBackground } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    sdkMock.removeVirtualBackground.mockRejectedValueOnce(error());

    expect(await removeOwnBackground()).toBe(outcome);
  });

  it.each([
    ['as a string', '10195'],
    ['as a number, as documented', 10195],
  ])('treats an already-bare camera as removed, since that is the state asked for (code %s)', async (_name, code) => {
    const { initializeZoomSdk, removeOwnBackground } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    sdkMock.removeVirtualBackground.mockRejectedValueOnce(
      Object.assign(new Error('nothing applied'), { code })
    );

    expect(await removeOwnBackground()).toBe('removed');
  });

  it('declines to strip the video while a timing card is on it', async () => {
    // Same guard as applying: mid-speech the card owns the video, and the
    // background underneath is not what anyone is looking at.
    const { initializeZoomSdk, setOverlayMode, removeOwnBackground, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    stubImage();
    setOwnBackground();
    await setOverlayMode(OVERLAY_MODE_CAMERA, 'https://zoom.example/backgrounds/green.png');
    sdkMock.removeVirtualBackground.mockClear();

    expect(await removeOwnBackground()).toBe('busy');
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
  });

  it('does nothing differently while none is set', async () => {
    // The guard on the whole feature: an organizer who never opens the modal
    // keeps the behaviour they have today.
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    const { initializeZoomSdk, clearVideoPipelines } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    const read = withBackgroundReader({ id: 'timer-green' });

    await clearVideoPipelines();

    expect(read).toHaveBeenCalled();
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
  });
});

describe('handing the video back while the timer is idle', () => {
  // "Show your own background" is a promise about the organizer's face. Which of
  // the two pipelines happens to be holding the card is an implementation detail
  // they neither see nor care about, so the idle path has to take off whichever
  // one is up rather than whichever one the current mode would use.
  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
  });

  it('takes off a filter left over from card mode', async () => {
    const { initializeZoomSdk, applyOverlay, removeOverlay, isOverlayActive } = await loadModule();
    await initializeZoomSdk();
    stubImage();
    await applyOverlay('https://zoom.example/backgrounds/green.png');
    expect(isOverlayActive()).toBe(true);

    await removeOverlay();

    expect(sdkMock.deleteVideoFilter).toHaveBeenCalled();
    expect(isOverlayActive()).toBe(false);
  });

  it('takes off a background even when the mode has since moved to card', async () => {
    // Camera mode earlier in the meeting, then a reload that lands in card mode
    // with the branded background still on their face. Dispatching on the
    // current mode alone left it there for the rest of the meeting.
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    const { initializeZoomSdk, removeOverlay, isOverlayActive, getOverlayMode, OVERLAY_MODE_CARD } =
      await loadModule();
    await initializeZoomSdk();
    expect(getOverlayMode()).toBe(OVERLAY_MODE_CARD);

    await removeOverlay();

    expect(sdkMock.removeVirtualBackground).toHaveBeenCalled();
    expect(isOverlayActive()).toBe(false);
  });

  it('does nothing at all when nothing of ours is up', async () => {
    // resetTimer runs on every speaker and role change, so this is the common
    // case, not the edge one.
    const { initializeZoomSdk, removeOverlay } = await loadModule();
    await initializeZoomSdk();

    await removeOverlay();

    expect(sdkMock.deleteVideoFilter).not.toHaveBeenCalled();
    expect(sdkMock.removeVirtualBackground).not.toHaveBeenCalled();
  });
});

describe('asking the SDK for something before init has finished', () => {
  it('waits for the in-flight init instead of reporting the SDK unavailable', async () => {
    // main.jsx renders the app and *then* starts init, on purpose, so every
    // mount effect runs inside that gap. SpeakerInput fetches participants from
    // one, once — so landing in the gap left the suggestions empty for the whole
    // meeting, whatever the caller's role or capabilities.
    let resolveConfig;
    sdkMock.config.mockReturnValue(new Promise((resolve) => { resolveConfig = resolve; }));
    sdkMock.getUserContext = vi.fn().mockResolvedValue({
      screenName: 'Priya', role: 'host', participantUUID: 'me',
    });
    sdkMock.getMeetingParticipants = vi.fn().mockResolvedValue({
      participants: [{ screenName: 'Sam', participantUUID: 'p2' }],
    });

    const { initializeZoomSdk, getZoomParticipants } = await loadModule();

    // Init started but not settled — exactly where the mount effect lands.
    const initializing = initializeZoomSdk();
    const fetching = getZoomParticipants();

    resolveConfig({});
    await initializing;

    expect((await fetching).participants).toEqual([
      { id: 'me', name: 'Priya' },
      { id: 'p2', name: 'Sam' },
    ]);

    delete sdkMock.getUserContext;
    delete sdkMock.getMeetingParticipants;
  });

  it('runs config once however many callers arrive at the same time', async () => {
    sdkMock.config.mockResolvedValue({});
    const { initializeZoomSdk } = await loadModule();

    await Promise.all([initializeZoomSdk(), initializeZoomSdk(), initializeZoomSdk()]);

    expect(sdkMock.config).toHaveBeenCalledTimes(1);
  });
});

describe('the overlay mode survives a webview reload', () => {
  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
  });

  it('pushes through the pipeline of the persisted mode, not the default', async () => {
    // Zoom re-creates the app webview every time the panel is closed and
    // reopened. The Live tab restores the organizer's saved mode into its menu,
    // but this module used to wake up in the default mode regardless — so with
    // Timer + Camera saved, the menu said "Timer + Camera" while every push
    // went through setVideoFilter, covering the organizer's face with the full
    // card. The clear button could not help: the running timer re-pushed the
    // filter on the next status change. Only RESET recovered, because it stops
    // the speech before clearing.
    saveOverlayMode('camera');
    const { initializeZoomSdk, applyOverlay, getOverlayMode, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();

    expect(getOverlayMode()).toBe(OVERLAY_MODE_CAMERA);
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({
      fileUrl: 'https://zoom.example/backgrounds/green.png',
    });
    expect(sdkMock.setVideoFilter).not.toHaveBeenCalled();
  });

  it('migrates the legacy popout mode to the stage', async () => {
    saveOverlayMode('popout');
    const { getOverlayMode, OVERLAY_MODE_STAGE } = await loadModule();
    expect(getOverlayMode()).toBe(OVERLAY_MODE_STAGE);
  });

  it('falls back to the default for a mode no build ever saved', async () => {
    // 'share' was a mode once; a saved preference must never start a share, so
    // it maps to the default rather than to anything outward-facing.
    saveOverlayMode('share');
    const { getOverlayMode, DEFAULT_OVERLAY_MODE } = await loadModule();
    expect(getOverlayMode()).toBe(DEFAULT_OVERLAY_MODE);
  });

  it('starts a fresh install in Timer + Camera', async () => {
    // The default keeps the organizer's face on screen: color behind them, not
    // over them.
    localStorage.clear();
    const { getOverlayMode, DEFAULT_OVERLAY_MODE, OVERLAY_MODE_CAMERA } = await loadModule();
    expect(DEFAULT_OVERLAY_MODE).toBe(OVERLAY_MODE_CAMERA);
    expect(getOverlayMode()).toBe(OVERLAY_MODE_CAMERA);
  });

  it('degrades Timer + Camera to the card pipeline when the client refused setVirtualBackground', async () => {
    // Camera is the default now, so a client without setVirtualBackground must
    // still show the color signal — as a plain card — rather than nothing.
    localStorage.clear();
    stubImage();
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['setVirtualBackground'] });
    const { initializeZoomSdk, applyOverlay } = await loadModule();
    await initializeZoomSdk();

    await applyOverlay('https://zoom.example/backgrounds/green.png');

    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
    expect(sdkMock.setVideoFilter).toHaveBeenCalledWith({ imageData: expect.anything() });
  });
});

describe('the count-up on the pushed card', () => {
  beforeEach(() => {
    stubImage();
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
    sdkMock.setVirtualBackground.mockResolvedValue({});
  });

  it('bakes the elapsed time into card-mode frames', async () => {
    const { operations } = stubCanvas();
    const { initializeZoomSdk, setOverlayTimeLabel, applyOverlay } = await loadModule();
    await initializeZoomSdk();

    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    // Participants watching the card see the time, not just the color.
    expect(renderedLabels(operations)).toContain('00:05');
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);
  });

  it('re-pushes the frame each time the readout advances', async () => {
    const { operations } = stubCanvas();
    const { initializeZoomSdk, setOverlayTimeLabel, applyOverlay } = await loadModule();
    await initializeZoomSdk();
    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    setOverlayTimeLabel('00:06');
    // The setter re-pushes through the queue; let it drain.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(renderedLabels(operations)).toContain('00:06');
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
  });

  it('does not re-push just because the readout was cleared', async () => {
    stubCanvas();
    const { initializeZoomSdk, setOverlayTimeLabel, applyOverlay } = await loadModule();
    await initializeZoomSdk();
    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    // Null means the speech is over; the teardown that follows owns the tile,
    // and a repaint here would race it.
    setOverlayTimeLabel(null);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);
  });

  it('rides the Timer + Camera readout on a foreground layer, never a baked background', async () => {
    const { operations } = stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, setOverlayTimeLabel, applyOverlay } = await loadModule();
    await initializeZoomSdk();

    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    // The Zoom client saves every image handed to setVirtualBackground to the
    // user's disk, so a running speech must not turn the background into a
    // new image every second. The color stays a fixed file the client fetches
    // itself; the time crosses as a transparent foreground layer.
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({
      fileUrl: 'https://zoom.example/backgrounds/green.png',
    });
    expect(sdkMock.setVirtualForeground).toHaveBeenCalledWith({
      imageData: expect.anything(),
      // Zoom takes the layer down itself when the meeting ends, so a crashed
      // app strands nothing on the user's video.
      persistence: 'meeting',
    });
    expect(renderedLabels(operations)).toContain('00:05');
    expect(sdkMock.setVideoFilter).not.toHaveBeenCalled();
  });

  it('advances the camera-mode readout without pushing a single new background', async () => {
    const { operations } = stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, setOverlayTimeLabel, applyOverlay } = await loadModule();
    await initializeZoomSdk();
    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    setOverlayTimeLabel('00:06');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(renderedLabels(operations)).toContain('00:06');
    expect(sdkMock.setVirtualForeground).toHaveBeenCalledTimes(2);
    // One push per color, however long the speech: each background the client
    // is handed becomes a file saved on the user's machine.
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
  });

  it('shows the color alone when the client refuses the foreground layer', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['setVirtualForeground'] });
    const { initializeZoomSdk, setOverlayTimeLabel, applyOverlay } = await loadModule();
    await initializeZoomSdk();

    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');
    setOverlayTimeLabel('00:06');
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Degrading to per-second background pushes is exactly the disk pollution
    // the foreground exists to avoid, so the count-up is simply not shown.
    expect(sdkMock.setVirtualForeground).not.toHaveBeenCalled();
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({
      fileUrl: 'https://zoom.example/backgrounds/green.png',
    });
  });

  it('takes the readout layer down with the camera overlay', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    const { initializeZoomSdk, setOverlayTimeLabel, applyOverlay, removeOverlay } = await loadModule();
    await initializeZoomSdk();
    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    setOverlayTimeLabel(null);
    await removeOverlay();

    expect(sdkMock.removeVirtualForeground).toHaveBeenCalled();
    // The layer belongs to the speech, and it comes off before the background
    // goes back to its owner.
    expect(sdkMock.removeVirtualForeground.mock.invocationCallOrder[0]).toBeLessThan(
      sdkMock.removeVirtualBackground.mock.invocationCallOrder[0]
    );
  });

  it('sizes the readout layer to the camera stream, not the background budget', async () => {
    const { operations } = stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, setOverlayTimeLabel, setOverlayTimePosition, applyOverlay, handleMyMediaChange } =
      await loadModule();
    await initializeZoomSdk();
    handleMyMediaChange({ media: { video: { width: 1280, height: 720 } }, timestamp: 1 });

    setOverlayTimePosition({ x: 1, y: 1 });
    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    // The client composites the foreground onto the video 1:1 from the
    // top-left. At the 640x360 background budget on a 720p stream, the layer
    // covered only the top-left quadrant and the readout could never move
    // past the video's center. Dragged to the bottom-right, the digits land in
    // the bottom-right of the 720p video, and the (cropped) layer reaches them.
    const [x, y] = operations.filter(([op]) => op === 'fillText').at(-1).slice(2);
    expect(x).toBeGreaterThan(640);
    expect(y).toBeGreaterThan(360);
    const [options] = sdkMock.setVirtualForeground.mock.calls.at(-1);
    expect(options.imageData.width).toBe(1280);
    expect(options.imageData.height).toBeGreaterThan(y);
    expect(options.imageData.height).toBeLessThanOrEqual(720);
  });

  it('assumes a 720p stream until the camera reports its resolution', async () => {
    const { operations } = stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, setOverlayTimeLabel, applyOverlay } = await loadModule();
    await initializeZoomSdk();

    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    // Drawn in 720p coordinates — at the default spot, 18% across and 30% down
    // a 1280x720 frame — and cropped to the corner that holds it.
    expect(operations.filter(([op]) => op === 'fillText').at(-1)).toEqual(['fillText', '00:05', 230, 216]);
    const [options] = sdkMock.setVirtualForeground.mock.calls.at(-1);
    expect(options.imageData).toMatchObject({ width: 384, height: 320 });
  });

  it('remembers the camera resolution across a webview reload', async () => {
    const { operations } = stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    // The first webview hears the report...
    const first = await loadModule();
    first.handleMyMediaChange({ media: { video: { width: 640, height: 360 } }, timestamp: 1 });

    // ...then Zoom re-creates the webview (panel closed and reopened), and no
    // new onMyMediaChange arrives — it only fires on changes. Rendered at the
    // 720p fallback, the frame would be twice the 360p stream: composited 1:1,
    // the readout's reachable area would be the video's top-left quadrant and
    // anything past it invisible.
    const second = await loadModule();
    expect(second.getCameraResolution()).toEqual({ width: 640, height: 360 });
    await second.initializeZoomSdk();
    second.setOverlayTimeLabel('00:05');
    await second.applyOverlay('https://zoom.example/backgrounds/green.png');

    // Drawn in 360p coordinates (18% across, 30% down 640x360), not the 720p
    // fallback's (230, 216), and cropped inside the 360p frame.
    expect(operations.filter(([op]) => op === 'fillText').at(-1)).toEqual(['fillText', '00:05', 115, 108]);
    const [options] = sdkMock.setVirtualForeground.mock.calls.at(-1);
    expect(options.imageData.width).toBeLessThanOrEqual(640);
    expect(options.imageData.height).toBeLessThanOrEqual(360);
  });

  it.each([
    ['corrupt JSON', '{not json'],
    ['non-numeric dimensions', '{"width":"wide","height":"tall"}'],
    ['a zero dimension', '{"width":0,"height":720}'],
  ])('ignores a persisted camera resolution holding %s', async (_label, stored) => {
    localStorage.setItem('toastmaster_zoom_camera_resolution', stored);
    const { getCameraResolution } = await loadModule();
    expect(getCameraResolution()).toBeNull();
  });

  // Zoom answers config() with the size of the user's video, on every load. The
  // saved size is only what an earlier webview heard, and the video may have
  // changed while the panel was closed (#346).
  it.each([
    ['a saved size that is too big', { width: 1280, height: 720 }, { width: 640, height: 360 }, [115, 108]],
    ['a saved size that is too small', { width: 640, height: 360 }, { width: 1280, height: 720 }, [230, 216]],
    ['no saved size and a camera that is not 720p', null, { width: 640, height: 360 }, [115, 108]],
  ])('draws the first count-up at the size config() reports, with %s', async (_label, saved, reported, [x, y]) => {
    const { operations } = stubCanvas();
    saveOverlayMode('camera');
    if (saved) localStorage.setItem('toastmaster_zoom_camera_resolution', JSON.stringify(saved));
    sdkMock.config.mockResolvedValue({ media: { video: { state: true, ...reported } } });
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, setOverlayTimeLabel, applyOverlay, getCameraResolution } = await loadModule();
    await initializeZoomSdk();

    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    // 18% across and 30% down the reported frame, from the first push on: no
    // onMyMediaChange has fired.
    expect(getCameraResolution()).toEqual(reported);
    expect(operations.filter(([op]) => op === 'fillText')).toEqual([['fillText', '00:05', x, y]]);
    expect(JSON.parse(localStorage.getItem('toastmaster_zoom_camera_resolution'))).toEqual(reported);
  });

  it('keeps the saved size when config() has none to give, as with the video off', async () => {
    localStorage.setItem('toastmaster_zoom_camera_resolution', '{"width":640,"height":360}');
    sdkMock.config.mockResolvedValue({ media: { video: { state: false } } });
    const { initializeZoomSdk, getCameraResolution, getSdkStatus } = await loadModule();
    await initializeZoomSdk();

    expect(getCameraResolution()).toEqual({ width: 640, height: 360 });
    expect(getSdkStatus().cameraSizeSource).toBe('saved');
  });

  it('re-renders the readout layer when a later config() reports another size', async () => {
    const { operations } = stubCanvas();
    saveOverlayMode('camera');
    sdkMock.config.mockResolvedValue({ media: { video: { state: true, width: 1280, height: 720 } } });
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, handleMyUserContextChange, setOverlayTimeLabel, applyOverlay } = await loadModule();
    await initializeZoomSdk();
    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    sdkMock.config.mockResolvedValue({ media: { video: { state: true, width: 640, height: 360 } } });
    await handleMyUserContextChange({});
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(operations.filter(([op]) => op === 'fillText').at(-1)).toEqual(['fillText', '00:05', 115, 108]);
  });

  it('re-renders the readout layer when the camera resolution changes', async () => {
    const { operations } = stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, setOverlayTimeLabel, applyOverlay, handleMyMediaChange } =
      await loadModule();
    await initializeZoomSdk();
    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    handleMyMediaChange({ media: { video: { width: 1920, height: 1080 } }, timestamp: 2 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Composited 1:1, a layer drawn for the wrong size puts the readout in the
    // wrong place — but the fileUrl background still needs no re-push.
    expect(sdkMock.setVirtualForeground).toHaveBeenCalledTimes(2);
    expect(operations.filter(([op]) => op === 'fillText').at(-1)).toEqual(['fillText', '00:05', 346, 324]);
    const [before] = sdkMock.setVirtualForeground.mock.calls[0];
    const [after] = sdkMock.setVirtualForeground.mock.calls.at(-1);
    expect(after.imageData.width).toBeGreaterThan(before.imageData.width);
    expect(after.imageData.height).toBeGreaterThan(before.imageData.height);
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
  });

  it('still repaints the readout after a webview reload wiped the in-memory record', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    // A background of ours is on the video from before the panel was closed;
    // only the persisted flag knows it.
    localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, setOverlayTimeLabel, setOverlayTimePosition } = await loadModule();
    await initializeZoomSdk();

    setOverlayTimeLabel('00:07');
    setOverlayTimePosition({ x: 0.9, y: 0.9 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The drag reaches the video without waiting for a color change to
    // rebuild the record — and without pushing any background at all.
    expect(sdkMock.setVirtualForeground).toHaveBeenCalled();
    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
  });

  it('removes the readout on a mode switch even while the label is still ticking', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    const { initializeZoomSdk, setOverlayTimeLabel, applyOverlay, setOverlayMode, OVERLAY_MODE_CARD } =
      await loadModule();
    await initializeZoomSdk();
    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    // Mid-speech switch to card mode: the teardown must win over the label
    // heuristic, or the layer floats over the filter card forever.
    await setOverlayMode(OVERLAY_MODE_CARD, 'https://zoom.example/backgrounds/green.png');

    expect(sdkMock.removeVirtualForeground).toHaveBeenCalled();
  });

  it('hiding the readout removes the layer instead of re-pushing the background', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, setOverlayTimeLabel, setOverlayTimeVisible, applyOverlay } =
      await loadModule();
    await initializeZoomSdk();
    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    setOverlayTimeVisible(false);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sdkMock.removeVirtualForeground).toHaveBeenCalledTimes(1);
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
  });

  it('keeps the cheap fileUrl push while camera mode is idle', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    const { initializeZoomSdk, applyOverlay } = await loadModule();
    await initializeZoomSdk();

    // No speech, no readout — the Zoom client fetches the image itself.
    await applyOverlay('https://zoom.example/backgrounds/blue.png');

    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({
      fileUrl: 'https://zoom.example/backgrounds/blue.png',
    });
  });

  it('moves the readout where the organizer dragged it, and remembers it', async () => {
    const { operations } = stubCanvas();
    const { initializeZoomSdk, setOverlayTimeLabel, setOverlayTimePosition, applyOverlay } =
      await loadModule();
    await initializeZoomSdk();
    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');
    const firstX = operations.find(([op]) => op === 'fillText')[2];

    setOverlayTimePosition({ x: 0.85, y: 0.85 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const laterX = operations.filter(([op]) => op === 'fillText').at(-1)[2];
    expect(laterX).toBeGreaterThan(firstX);
    // Persisted: where the organizer's face is does not change between
    // meetings, so neither should where the readout dodges it to.
    const { loadOverlayTimeReadout } = await import('@toastmaster-timer/shared');
    expect(loadOverlayTimeReadout()).toMatchObject({ x: 0.85, y: 0.85 });
  });

  it('resizes the readout from the +/- controls, clamped and remembered', async () => {
    stubCanvas();
    const {
      initializeZoomSdk, setOverlayTimeLabel, setOverlayTimeScale, applyOverlay,
      OVERLAY_TIME_SCALE_MAX,
    } = await loadModule();
    await initializeZoomSdk();
    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    // Absurd values stop at the bound rather than filling the frame.
    const applied = setOverlayTimeScale(5);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(applied).toBe(OVERLAY_TIME_SCALE_MAX);
    // The size change repaints the frame participants are watching.
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
    const { loadOverlayTimeReadout } = await import('@toastmaster-timer/shared');
    expect(loadOverlayTimeReadout()).toMatchObject({ scale: OVERLAY_TIME_SCALE_MAX });
  });

  it('hides the readout on request, and stops repainting while hidden', async () => {
    const { operations } = stubCanvas();
    const { initializeZoomSdk, setOverlayTimeLabel, setOverlayTimeVisible, applyOverlay } =
      await loadModule();
    await initializeZoomSdk();
    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    // Hiding must push a plain frame — the readout is up and has to come off.
    setOverlayTimeVisible(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
    const labelsBefore = renderedLabels(operations).length;

    // While hidden, the ticking clock repaints nothing: every frame it would
    // push is identical to the one already showing.
    setOverlayTimeLabel('00:06');
    setOverlayTimeLabel('00:07');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
    expect(renderedLabels(operations)).toHaveLength(labelsBefore);

    // Showing again brings the current time back, not the one from before.
    setOverlayTimeVisible(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(3);
    expect(renderedLabels(operations)).toContain('00:07');
  });

  it('clamps the readout inside the frame however far it is dragged', async () => {
    const { operations } = stubCanvas();
    const { renderTimeOnFrame } = await loadModule();
    const base = { width: 640, height: 360, data: new Uint8ClampedArray(640 * 360 * 4) };

    renderTimeOnFrame(base, '00:05', { x: 0, y: 0 });

    const [, , x, y] = operations.find(([op]) => op === 'fillText');
    // measureText stubs '00:05' at 200px wide; pad is 4% of height. Dragged to
    // the corner, the text center still keeps the whole readout on the frame.
    expect(x).toBeGreaterThanOrEqual(100);
    expect(y).toBeGreaterThanOrEqual(Math.round(360 * 0.18) / 2);
  });

  it('still pushes the plain card when text rendering fails', async () => {
    // The readout is a bonus; the color signal must survive a broken canvas.
    const { operations } = stubCanvas();
    const { initializeZoomSdk, setOverlayTimeLabel, applyOverlay, isOverlayActive } = await loadModule();
    await initializeZoomSdk();
    const brokenCtx = document.createElement('canvas').getContext('2d');
    brokenCtx.putImageData = () => { throw new Error('no canvas here'); };

    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    expect(renderedLabels(operations)).not.toContain('00:05');
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);
    expect(isOverlayActive()).toBe(true);
  });
});

// 2026-12-23, Zoom for Windows: it asks before the app deletes its own video
// filter. After Don't Allow the card stayed on the video with the time standing
// still at 00:04 until the next color, because the eraser had already forgotten
// the card each second's time is drawn on.
describe("the count-up on a Timer Only card after the eraser's prompt", () => {
  const BLUE = 'https://zoom.example/backgrounds/blue.png';
  const GREEN = 'https://zoom.example/backgrounds/green.png';
  const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

  let operations;
  let loads;
  beforeEach(() => {
    loads = stubImage();
    ({ operations } = stubCanvas());
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
  });

  /**
   * A Timer Only speech at 00:04 on blue, the eraser pressed, and Zoom's prompt
   * open. answer() settles the prompt: 'allow', 'deny', 'timeout' (nobody
   * answered, so the prompt is still open) or 'error'.
   */
  async function eraserPressed({ before } = {}) {
    const mod = await loadModule();
    await mod.initializeZoomSdk();
    mod.setOverlayTimeLabel('00:04');
    await mod.applyOverlay(BLUE);
    await before?.(mod);
    let settle;
    sdkMock.deleteVideoFilter.mockImplementationOnce(
      () => new Promise((resolve, reject) => {
        settle = {
          allow: () => resolve({}),
          deny: () => reject(Object.assign(new Error('declined'), { code: '10017' })),
          timeout: () => reject(sdkTimedOut('deleteVideoFilter')),
          error: () => reject(Object.assign(new Error('nope'), { code: '10055' })),
        };
      })
    );
    const cleared = mod.clearVideoPipelines({ trigger: 'clear' });
    await drain();
    const answer = async (how) => {
      settle[how]();
      const outcome = await cleared;
      await drain();
      return outcome;
    };
    return { mod, answer };
  }

  it("moves on again as soon as the organizer presses Don't Allow, and keeps going", async () => {
    const { mod, answer } = await eraserPressed();
    mod.setOverlayTimeLabel('00:05');
    mod.setOverlayTimeLabel('00:06');
    await drain();
    // Nothing goes up behind the open prompt: Allow would then not clear it.
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);

    expect(await answer('deny')).toMatchObject({ ok: true, declined: true });

    // The seconds that passed meanwhile, at once: a speech paused behind the
    // prompt has no next tick to bring them.
    expect(renderedLabels(operations)).toEqual(['00:04', '00:06']);
    mod.setOverlayTimeLabel('00:07');
    await drain();
    expect(renderedLabels(operations).at(-1)).toBe('00:07');
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(3);
  });

  it('moves on when Zoom fails to take the card off', async () => {
    const { mod, answer } = await eraserPressed();
    expect(await answer('error')).toMatchObject({ ok: false, declined: false });
    mod.setOverlayTimeLabel('00:05');
    await drain();
    expect(renderedLabels(operations).at(-1)).toBe('00:05');
  });

  it.each([
    ['the organizer allowed it', 'allow'],
    // The SDK gave up, but Zoom's prompt still works: a time drawn now would
    // put the card back right after a late Allow took it off.
    ['nobody has answered yet', 'timeout'],
  ])('draws no time while %s, until the next color', async (_name, how) => {
    const { mod, answer } = await eraserPressed();
    await answer(how);
    mod.setOverlayTimeLabel('00:29');
    await drain();
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);

    mod.setOverlayTimeLabel('00:30');
    await mod.applyOverlay(GREEN);
    mod.setOverlayTimeLabel('00:31');
    await drain();
    expect(loads).toEqual([BLUE, GREEN]);
    expect(renderedLabels(operations)).toEqual(['00:04', '00:30', '00:31']);
  });

  it('never puts the refused card back over a color that came due during the prompt', async () => {
    const { mod, answer } = await eraserPressed();
    mod.setOverlayTimeLabel('00:30');
    mod.applyOverlay(GREEN);
    await drain();
    // Green is slow to go up, and the clock ticks meanwhile.
    let greenUp;
    sdkMock.setVideoFilter.mockImplementationOnce(() => new Promise((resolve) => { greenUp = resolve; }));
    await answer('deny');
    mod.setOverlayTimeLabel('00:31');
    await drain();
    greenUp({ status: 'ok' });
    await drain();
    mod.setOverlayTimeLabel('00:32');
    await drain();

    // Blue once, before the press. Green, and its time, from then on.
    expect(loads).toEqual([BLUE, GREEN]);
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(3);
    expect(renderedLabels(operations)).toEqual(['00:04', '00:30', '00:32']);
  });

  it('goes on with the color that was still on its way at the press', async () => {
    let greenUp;
    const { mod, answer } = await eraserPressed({
      before: async (m) => {
        sdkMock.setVideoFilter.mockImplementationOnce(() => new Promise((resolve) => { greenUp = resolve; }));
        m.setOverlayTimeLabel('00:30');
        m.applyOverlay(GREEN);
        await drain();
      },
    });
    greenUp({ status: 'ok' });
    await drain();
    await answer('deny');
    mod.setOverlayTimeLabel('00:31');
    await drain();
    expect(loads).toEqual([BLUE, GREEN]);
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(3);
    expect(renderedLabels(operations)).toEqual(['00:04', '00:30', '00:31']);
  });

  it('draws nothing when the speech ended during the prompt', async () => {
    const { mod, answer } = await eraserPressed();
    mod.setOverlayTimeLabel(null);
    await answer('deny');
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);
  });

  it('leaves the time hidden when it is hidden, and shows the current one when asked', async () => {
    const { mod, answer } = await eraserPressed();
    mod.setOverlayTimeVisible(false);
    mod.setOverlayTimeLabel('00:05');
    await answer('deny');
    // The card still carries the time from before the press: it comes off.
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
    expect(renderedLabels(operations)).toEqual(['00:04']);

    mod.setOverlayTimeVisible(true);
    await drain();
    expect(renderedLabels(operations)).toEqual(['00:04', '00:05']);
  });

  it('does not bring the card into another mode asked for during the prompt', async () => {
    const { mod, answer } = await eraserPressed();
    const switched = mod.setOverlayMode('camera', null);
    mod.setOverlayTimeLabel('00:05');
    await answer('deny');
    await switched;
    await drain();
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);
    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
  });
});

// Coming back into view, the app stops trusting its record of the video: the
// organizer may have changed it in Zoom meanwhile. It dropped the record outright,
// and the time on a Timer Only card is only redrawn with a card on record, so it
// stood still until the next color.
describe('the count-up on a Timer Only card after the app was hidden and shown again', () => {
  const BLUE = 'https://zoom.example/backgrounds/blue.png';
  const GREEN = 'https://zoom.example/backgrounds/green.png';
  // Long enough for a card's image to load again, which a new camera size asks for.
  const drain = () => new Promise((resolve) => setTimeout(resolve, 10));

  let operations;
  let loads;
  beforeEach(() => {
    loads = stubImage();
    ({ operations } = stubCanvas());
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
  });

  async function speechOnBlue() {
    const mod = await loadModule();
    await mod.initializeZoomSdk();
    mod.setOverlayTimeLabel('00:04');
    await mod.applyOverlay(BLUE);
    expect(renderedLabels(operations)).toEqual(['00:04']);
    return mod;
  }

  /** Another Zoom panel in front of the app, then the app again. */
  async function awayAndBack(mod) {
    mod.handleAppVisibilityChange({ visible: false });
    mod.handleAppVisibilityChange({ visible: true });
    await drain();
  }

  async function tick(mod, time) {
    mod.setOverlayTimeLabel(time);
    await drain();
  }

  it('goes on with the next second, on the same card', async () => {
    const mod = await speechOnBlue();
    await awayAndBack(mod);
    await tick(mod, '00:05');
    await tick(mod, '00:06');

    expect(renderedLabels(operations)).toEqual(['00:04', '00:05', '00:06']);
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(3);
    expect(loads).toEqual([BLUE]);
  });

  it('goes on in Timer + Camera on a client that shows it as a plain card', async () => {
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['setVirtualBackground'] });
    const mod = await loadModule();
    await mod.initializeZoomSdk();
    await mod.setOverlayMode('camera', null);
    mod.setOverlayTimeLabel('00:04');
    await mod.applyOverlay(BLUE);
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);

    await awayAndBack(mod);
    await tick(mod, '00:05');
    expect(renderedLabels(operations)).toEqual(['00:04', '00:05']);
  });

  it('goes on with a color that was still on its way', async () => {
    const mod = await speechOnBlue();
    let greenUp;
    sdkMock.setVideoFilter.mockImplementationOnce(() => new Promise((resolve) => { greenUp = resolve; }));
    mod.setOverlayTimeLabel('00:30');
    mod.applyOverlay(GREEN);
    await drain();
    await awayAndBack(mod);
    await tick(mod, '00:31');
    greenUp({ status: 'ok' });
    await drain();
    await tick(mod, '00:32');

    expect(loads).toEqual([BLUE, GREEN]);
    expect(renderedLabels(operations)).toEqual(['00:04', '00:30', '00:31', '00:32']);
  });

  it('puts the card up again for a paused speech, though nothing on it changed', async () => {
    // The organizer may have taken it off in Zoom's own settings meanwhile.
    const mod = await speechOnBlue();
    await awayAndBack(mod);
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);
    await mod.applyOverlay(BLUE);
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
    // Up for certain now, so the next one is redundant again.
    await mod.applyOverlay(BLUE);
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
  });

  it('does not bring back a card the eraser took off', async () => {
    const mod = await speechOnBlue();
    await mod.clearVideoPipelines({ trigger: 'clear' });
    await awayAndBack(mod);
    await tick(mod, '00:05');
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);

    mod.setOverlayTimeLabel('00:30');
    await mod.applyOverlay(GREEN);
    await tick(mod, '00:31');
    expect(renderedLabels(operations)).toEqual(['00:04', '00:30', '00:31']);
  });

  it.each([
    ['is answered in time', () => Object.assign(new Error('declined'), { code: '10017' }), ['00:04', '00:06', '00:07']],
    // A time drawn now would put the card back after a late Allow.
    ['is still open when the SDK gives up', () => sdkTimedOut('deleteVideoFilter'), ['00:04']],
  ])("draws nothing behind Zoom's prompt, which %s", async (_name, reason, drawn) => {
    const mod = await speechOnBlue();
    let refuse;
    sdkMock.deleteVideoFilter.mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject; }));
    const cleared = mod.clearVideoPipelines({ trigger: 'clear' });
    await drain();
    await tick(mod, '00:05');
    await awayAndBack(mod);
    await tick(mod, '00:06');
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);

    refuse(reason());
    await cleared;
    await awayAndBack(mod);
    await tick(mod, '00:07');
    expect(renderedLabels(operations)).toEqual(drawn);
  });

  // A new camera size sends a card known to be up again. After a while away the
  // organizer may have taken it off, so nothing goes up unasked.
  const smallerCamera = { media: { video: { width: 480, height: 270 } }, timestamp: 1 };

  it('leaves the video alone between speeches', async () => {
    const mod = await speechOnBlue();
    mod.setOverlayTimeLabel(null);
    await mod.applyOverlay(BLUE);
    sdkMock.setVideoFilter.mockClear();
    await awayAndBack(mod);
    mod.handleMyMediaChange(smallerCamera);
    await drain();
    expect(sdkMock.setVideoFilter).not.toHaveBeenCalled();
  });

  it('leaves the background of Timer + Camera alone, where the time never stopped', async () => {
    const mod = await loadModule();
    await mod.initializeZoomSdk();
    await mod.setOverlayMode('camera', null);
    mod.setOverlayTimeLabel('00:04');
    // A club's own card goes up as pixels, sized for the camera.
    await mod.applyOverlay('data:image/png;base64,AAAA');
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
    await awayAndBack(mod);
    mod.handleMyMediaChange(smallerCamera);
    await drain();
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
  });
});

// The tick redraws the time on a Timer Only card once a second. It drew on the
// card last seen on the video, so when a new color took longer than that second
// to go up, the redraw put the old color back over it, or took its place in the
// queue and the new color never went up at all.
describe('a color that takes more than a second to reach the video, in Timer Only', () => {
  const BLUE = 'https://zoom.example/backgrounds/blue.png';
  const GREEN = 'https://zoom.example/backgrounds/green.png';
  const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

  /** Every frame handed to Zoom, in order, as 'card time'. */
  let frames;
  /** While true, a push waits for answer() instead of settling at once. */
  let slow;
  let waiting;

  beforeEach(() => {
    frames = [];
    slow = false;
    waiting = [];
    // Pixels that remember which card they came from and the time drawn on them.
    vi.stubGlobal('Image', class {
      naturalWidth = 640;
      naturalHeight = 360;
      set src(value) {
        this.card = value.match(/(\w+)\.png$/)[1];
        queueMicrotask(() => this.onload?.());
      }
    });
    let drawn = {};
    const ctx = new Proxy({
      drawImage: (image) => { drawn = { card: image.card }; },
      putImageData: ({ card }) => { drawn = { card }; },
      fillText: (time) => { drawn.time = time; },
      measureText: () => ({ width: 40 }),
      getImageData: (x, y, width, height) => ({ width, height, data: new Uint8ClampedArray(4), ...drawn }),
    }, { get: (target, key) => target[key] ?? (() => {}), set: () => true });
    vi.spyOn(document, 'createElement').mockImplementation(() => ({ width: 0, height: 0, getContext: () => ctx }));

    sdkMock.config.mockResolvedValue({});
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.setVideoFilter.mockImplementation(({ imageData }) => {
      frames.push([imageData.card, imageData.time].filter(Boolean).join(' '));
      if (!slow) return Promise.resolve({ status: 'ok' });
      return new Promise((resolve, reject) => {
        waiting.push({ ok: () => resolve({ status: 'ok' }), fail: reject });
      });
    });
  });

  /** Settle the push Zoom has had the longest. */
  async function answer(error) {
    const push = waiting.shift();
    if (error) push.fail(error);
    else push.ok();
    await drain();
  }

  async function speechOnBlue() {
    const mod = await loadModule();
    await mod.initializeZoomSdk();
    mod.setOverlayTimeLabel('00:29');
    await mod.applyOverlay(BLUE);
    expect(frames).toEqual(['blue 00:29']);
    slow = true;
    return mod;
  }

  /** One second of the timer: the time first, then the color if one is due. */
  async function tick(mod, time, card, meta) {
    mod.setOverlayTimeLabel(time);
    if (card) mod.applyOverlay(card, meta);
    await drain();
  }

  it('stays on the new color when the clock ticks while it is going up', async () => {
    const mod = await speechOnBlue();
    await tick(mod, '00:30', GREEN);
    await tick(mod, '00:31');
    await tick(mod, '00:32');
    await answer();
    await answer();
    await tick(mod, '00:33');

    expect(frames).toEqual(['blue 00:29', 'green 00:30', 'green 00:32', 'green 00:33']);
  });

  it('still sends a color that waited behind a slow redraw of the time', async () => {
    const mod = await speechOnBlue();
    const reporter = vi.fn();
    mod.setOverlayTimingReporter(reporter);
    await tick(mod, '00:29.5');
    await tick(mod, '00:30', GREEN, { trigger: 'threshold', status: 'green', detectLagMs: 0, detectedAt: 0 });
    await tick(mod, '00:31');
    await answer();
    await answer();
    await tick(mod, '00:32');

    expect(frames).toEqual(['blue 00:29', 'blue 00:29.5', 'green 00:31', 'green 00:32']);
    expect(reporter.mock.calls.filter(([name]) => name === 'card_color_applied')).toHaveLength(1);
  });

  it('stays on the new color when the camera changes size while it is going up', async () => {
    const mod = await speechOnBlue();
    await tick(mod, '00:30', GREEN);
    mod.handleMyMediaChange({ media: { video: { width: 480, height: 270 } }, timestamp: 1 });
    await drain();
    await answer();
    await answer();

    expect(frames).toEqual(['blue 00:29', 'green 00:30', 'green 00:30']);
  });

  it('tries a color Zoom failed to show again with the next second', async () => {
    const mod = await speechOnBlue();
    await tick(mod, '00:30', GREEN);
    await answer(new Error('nope'));
    await tick(mod, '00:31');

    expect(frames).toEqual(['blue 00:29', 'green 00:30', 'green 00:31']);
  });

  it("goes to the color dropped by the eraser when Zoom's prompt is refused", async () => {
    const mod = await speechOnBlue();
    sdkMock.deleteVideoFilter.mockRejectedValueOnce(Object.assign(new Error('declined'), { code: '10017' }));
    await tick(mod, '00:29.5');
    // Green waits behind that redraw when the eraser is pressed.
    await tick(mod, '00:30', GREEN);
    slow = false;
    const cleared = mod.clearVideoPipelines({ trigger: 'clear' });
    await drain();
    await answer();
    expect(await cleared).toMatchObject({ declined: true });
    await drain();

    expect(frames).toEqual(['blue 00:29', 'blue 00:29.5', 'green 00:30']);
  });

  it('adds no redraws while Zoom has never answered with a card up', async () => {
    // Zoom on an Android phone did not answer a single push of a whole meeting
    // (2026-12-10). Each one holds the queue for ten seconds, so a redraw every
    // second would make the next color wait behind it.
    const mod = await loadModule();
    await mod.initializeZoomSdk();
    slow = true;
    await tick(mod, '00:01', BLUE);
    await tick(mod, '00:02');
    await answer(sdkTimedOut('setVideoFilter'));
    await tick(mod, '00:12');

    expect(frames).toEqual(['blue 00:01']);
  });
});

describe('switching video modes never drops the teardown', () => {
  it('still deletes the filter when a newer push supersedes the queued teardown', async () => {
    // Switching card -> camera queues the filter teardown. A status push
    // landing right behind it used to supersede it, so the full card stayed
    // over the organizer's face while the camera-mode background went up
    // underneath — with per-second count-up pushes, a routine race.
    stubCanvas();
    stubImage();
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
    sdkMock.deleteVideoFilter.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
    const { initializeZoomSdk, applyOverlay, setOverlayMode, OVERLAY_MODE_CAMERA } =
      await loadModule();
    await initializeZoomSdk();
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    const switching = setOverlayMode(OVERLAY_MODE_CAMERA, null);
    // Enqueued before the teardown has run, so it holds the newest request id.
    const newerPush = applyOverlay('https://zoom.example/backgrounds/yellow.png');
    await Promise.all([switching, newerPush]);

    expect(sdkMock.deleteVideoFilter).toHaveBeenCalled();
  });
});

describe('reading who Zoom says this is', () => {
  beforeEach(() => {
    sdkMock.config.mockResolvedValue({});
  });

  afterEach(() => {
    delete sdkMock.getAppContext;
    delete sdkMock.getUserContext;
  });

  it('hands back the signed app context', async () => {
    sdkMock.getAppContext = vi.fn().mockResolvedValue({ context: 'encrypted-blob' });
    const { readAppContext } = await loadModule();

    expect(await readAppContext()).toBe('encrypted-blob');
  });

  // config() resolves whether or not a capability was granted, listing refusals
  // in unsupportedApis. Identity is optional, so a refusal is anonymity, not an
  // error — and the call must not be attempted anyway.
  it('stays anonymous when the client refuses getAppContext', async () => {
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['getAppContext'] });
    sdkMock.getAppContext = vi.fn().mockResolvedValue({ context: 'never-read' });
    const { readAppContext } = await loadModule();

    expect(await readAppContext()).toBeNull();
    expect(sdkMock.getAppContext).not.toHaveBeenCalled();
  });

  it('stays anonymous when the SDK is not there at all', async () => {
    sdkMock.config.mockRejectedValue(new Error('not in Zoom'));
    const { readAppContext, readZoomUserStatus } = await loadModule();

    expect(await readAppContext()).toBeNull();
    expect(await readZoomUserStatus()).toBeNull();
  });

  it('stays anonymous when getAppContext throws or returns nothing usable', async () => {
    sdkMock.getAppContext = vi.fn().mockRejectedValue(new Error('10118'));
    const { readAppContext } = await loadModule();
    expect(await readAppContext()).toBeNull();

    sdkMock.getAppContext = vi.fn().mockResolvedValue({});
    const again = await loadModule();
    expect(await again.readAppContext()).toBeNull();
  });

  it('reports the Zoom sign-in status, which is what tells a guest apart', async () => {
    sdkMock.getUserContext = vi.fn().mockResolvedValue({
      screenName: 'Someone',
      status: 'authorized',
    });
    const { readZoomUserStatus } = await loadModule();

    expect(await readZoomUserStatus()).toBe('authorized');
  });

  it('reports no status rather than guessing when getUserContext fails', async () => {
    sdkMock.getUserContext = vi.fn().mockRejectedValue(new Error('refused'));
    const { readZoomUserStatus, readZoomUserSummary } = await loadModule();

    expect(await readZoomUserStatus()).toBeNull();
    expect(await readZoomUserSummary()).toEqual({ status: null, role: null });
  });

  // Role and status come from the same getUserContext answer.
  it('reports the meeting role next to the status, and null when it is missing', async () => {
    sdkMock.getUserContext = vi.fn().mockResolvedValue({
      screenName: 'Someone',
      status: 'authorized',
      role: 'host',
    });
    const { readZoomUserSummary } = await loadModule();
    expect(await readZoomUserSummary()).toEqual({ status: 'authorized', role: 'host' });

    sdkMock.getUserContext = vi.fn().mockResolvedValue({ status: 'authenticated' });
    const again = await loadModule();
    expect(await again.readZoomUserSummary()).toEqual({ status: 'authenticated', role: null });
  });
});

// ---------------------------------------------------------------------------

/**
 * The club's badge on the pushed frame.
 *
 * The constraint the whole design bends around is the fast path: built-in cards
 * go over as `setVirtualBackground({ fileUrl })` with no pixels crossing the
 * bridge, which is what holds card switching inside the warm budget in
 * e2e/zoom.card-switch-perf.spec.js. The badge must therefore never reach the
 * background — it rides the same layer the readout already rides.
 */
describe("the club's badge", () => {
  const CLUB = {
    uid: 'u-1',
    ver: 2,
    club: { id: 'club-1', name: 'Downtown Speakers' },
    kit: {
      name: 'Downtown Speakers',
      logoUrl: null,
      primaryColor: '#772432',
      showOnCards: true,
      showOnReports: true,
    },
    badge: { x: 0.8, y: 0.12, scale: 0.12 },
    entitled: true,
    plan: 'pro',
    lastRefreshAt: Date.now(),
  };

  /**
   * Seed the club the way an activation would, then hand back a fresh module.
   *
   * The club cache is read once and memoized in packages/shared, and
   * vi.resetModules() does not clear the mock registry — so the shared module
   * instance outlives loadModule() and has to be told to re-read.
   */
  async function loadWithClub(over = {}) {
    if (over) localStorage.setItem('toastmaster_club', JSON.stringify({ ...CLUB, ...over }));
    const loaded = await loadModule();
    const shared = await import('@toastmaster-timer/shared');
    shared.resetClubForTests();
    // The badge is a club feature, drawn only once Pro is released.
    shared.setFlags({ pro: true });
    return loaded;
  }

  /**
   * How many times the club's name was drawn onto a frame.
   *
   * Matched on its opening rather than in full: the stub measures every glyph
   * at 40px, so the name is past the badge's 44%-of-frame ceiling and comes out
   * ellipsized — which is itself the behaviour clubBadge.test.js pins down.
   */
  const badgeNames = (operations) =>
    operations.filter(([op, text]) => op === 'fillText' && String(text).startsWith('Down')).length;

  it('still pushes built-in cards by fileUrl with a club active', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, applyOverlay } = await loadWithClub();
    await initializeZoomSdk();

    await applyOverlay('https://zoom.example/backgrounds/green.png');

    // Zero pixels across the bridge for the card itself. If the badge had been
    // composited into the background instead, every colour change would ship a
    // megabyte and the warm budget would be gone.
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({
      fileUrl: 'https://zoom.example/backgrounds/green.png',
    });
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
  });

  it('draws the badge on the foreground layer, not the background', async () => {
    const { operations } = stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, applyOverlay } = await loadWithClub();
    await initializeZoomSdk();

    await applyOverlay('https://zoom.example/backgrounds/green.png');

    expect(sdkMock.setVirtualForeground).toHaveBeenCalledWith({
      imageData: expect.anything(),
      persistence: 'meeting',
    });
    expect(badgeNames(operations)).toBeGreaterThan(0);
  });

  it('repaints when the badge alone moves', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, applyOverlay, setClubBadgePlacement } = await loadWithClub();
    await initializeZoomSdk();
    await applyOverlay('https://zoom.example/backgrounds/green.png');
    const before = sdkMock.setVirtualForeground.mock.calls.length;

    setClubBadgePlacement({ x: 0.2, y: 0.8 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The dirty-check compares only the readout's own fields, so without the
    // badge in it a drag would look right on the preview tile and do nothing at
    // all in the meeting.
    expect(sdkMock.setVirtualForeground.mock.calls.length).toBeGreaterThan(before);
  });

  it('skips the push when nothing about the badge changed', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, applyOverlay, setClubBadgePlacement, getClubBadgePlacement } =
      await loadModule();
    await initializeZoomSdk();
    await applyOverlay('https://zoom.example/backgrounds/green.png');
    const before = sdkMock.setVirtualForeground.mock.calls.length;

    setClubBadgePlacement({ x: getClubBadgePlacement().x });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sdkMock.setVirtualForeground.mock.calls.length).toBe(before);
  });

  it('keeps the badge up when the organizer hides the clock', async () => {
    const { operations } = stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, applyOverlay, setOverlayTimeLabel, setOverlayTimeVisible } =
      await loadModule();
    await initializeZoomSdk();
    setOverlayTimeLabel('00:05');
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    setOverlayTimeVisible(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const drawnAfterHiding = operations.length;
    setOverlayTimeLabel('00:06');
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Hiding the clock is not a request to take the club's name off the card,
    // so the layer stays up rather than being removed.
    expect(sdkMock.removeVirtualForeground).not.toHaveBeenCalled();
    expect(badgeNames(operations)).toBeGreaterThan(0);
    // ...and the hidden clock still repaints nothing, exactly as before.
    expect(operations.length).toBe(drawnAfterHiding);
  });

  it("draws nothing when the club turned 'Show on cards' off", async () => {
    const { operations } = stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, applyOverlay } = await loadWithClub({ kit: { ...CLUB.kit, showOnCards: false } });
    await initializeZoomSdk();

    await applyOverlay('https://zoom.example/backgrounds/green.png');

    expect(badgeNames(operations)).toBe(0);
    // Nothing to draw at all, so the layer is not pushed either: the frame is
    // what it was before any of this existed.
    expect(sdkMock.setVirtualForeground).not.toHaveBeenCalled();
  });

  it('bakes the badge into the card-mode filter frame instead', async () => {
    const { operations } = stubCanvas();
    stubImage();
    saveOverlayMode('card');
    sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
    const { initializeZoomSdk, applyOverlay } = await loadWithClub();
    await initializeZoomSdk();

    // No speech running: card mode used to composite only when there was a
    // readout to bake, so the badge needs its own reason to render.
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    expect(badgeNames(operations)).toBeGreaterThan(0);
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);
  });

  it('re-pushes the card-mode frame when the badge moves', async () => {
    stubCanvas();
    stubImage();
    saveOverlayMode('card');
    sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
    const { initializeZoomSdk, applyOverlay, setClubBadgePlacement } = await loadWithClub();
    await initializeZoomSdk();
    await applyOverlay('https://zoom.example/backgrounds/green.png');

    setClubBadgePlacement({ x: 0.2, y: 0.85 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // A frame carrying the badge somewhere else is a different frame, the same
    // way a frame carrying a different readout is.
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
  });

  it('puts the badge back where the club placed it', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, setClubBadgePlacement, resetClubBadgePlacement, getClubBadgePlacement, isClubBadgeMoved } =
      await loadWithClub();
    await initializeZoomSdk();

    setClubBadgePlacement({ x: 0.1, y: 0.9 });
    expect(isClubBadgeMoved()).toBe(true);

    resetClubBadgePlacement();

    expect(isClubBadgeMoved()).toBe(false);
    expect(getClubBadgePlacement()).toEqual({ x: 0.8, y: 0.12, scale: 0.12, visible: true });
  });

  it('leaves the frame alone for a device with no club', async () => {
    const { operations } = stubCanvas();
    saveOverlayMode('camera');
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const { initializeZoomSdk, applyOverlay, hasClubBadge } = await loadWithClub(null);
    await initializeZoomSdk();

    await applyOverlay('https://zoom.example/backgrounds/green.png');

    expect(hasClubBadge()).toBe(false);
    expect(operations.filter(([op]) => op === 'fillText')).toHaveLength(0);
    expect(sdkMock.setVirtualForeground).not.toHaveBeenCalled();
  });

  /**
   * 2026-12-10, after ⋯ → Refresh app: the card was back on the video without
   * the badge, and stayed that way, while the preview tile had it. The load-time
   * push goes out before the `pro` flag and the club are known, and the logo
   * decodes after both, so the badge changes under a card already pushed.
   * repaintClubBadge is what useLiveTimer calls when it does.
   */
  describe('when the badge changes under a card already pushed', () => {
    const GREEN = 'https://zoom.example/backgrounds/green.png';
    const YELLOW = 'https://zoom.example/backgrounds/yellow.png';
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    // The shared module outlives loadModule(), so a club (and its logo) cached
    // here would put a badge on every frame the suites below render.
    afterEach(async () => {
      const shared = await import('@toastmaster-timer/shared');
      localStorage.clear();
      shared.resetClubForTests();
    });

    /** A cold load: the club is cached, the flags have not arrived yet. */
    async function loadBeforeFlags(over = {}) {
      localStorage.setItem('toastmaster_club', JSON.stringify({ ...CLUB, ...over }));
      const loaded = await loadModule();
      const shared = await import('@toastmaster-timer/shared');
      shared.resetClubForTests();
      shared.resetFlagsForTests();
      return { ...loaded, shared };
    }

    /** The club names drawn by each setVideoFilter frame, in push order. */
    function namesPerFilterPush(operations) {
      const perPush = [];
      let drawn = 0;
      sdkMock.setVideoFilter.mockImplementation(async () => {
        perPush.push(badgeNames(operations) - drawn);
        drawn = badgeNames(operations);
        return { status: 'ok' };
      });
      return perPush;
    }

    it('puts the badge on the card once the club is known (card mode)', async () => {
      const { operations } = stubCanvas();
      stubImage();
      const perPush = namesPerFilterPush(operations);
      const { initializeZoomSdk, applyOverlay, repaintClubBadge, shared } = await loadBeforeFlags();
      await initializeZoomSdk();
      await applyOverlay(GREEN);
      expect(perPush).toEqual([0]);

      shared.setFlags({ pro: true });
      await repaintClubBadge();
      await flush();

      expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
      expect(perPush[1]).toBeGreaterThan(0);
    });

    it('adds the logo once it decodes', async () => {
      const { operations } = stubCanvas();
      stubImage();
      sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
      const { initializeZoomSdk, applyOverlay, repaintClubBadge, shared } = await loadBeforeFlags({
        kit: { ...CLUB.kit, logoUrl: '/api/club/logo/club-1' },
      });
      shared.setFlags({ pro: true });
      await initializeZoomSdk();
      await applyOverlay(GREEN);
      const logosDrawn = () => operations.filter(([op]) => op === 'drawImage').length;
      const before = logosDrawn();

      await shared.warmClubLogo({ loadImage: async () => ({ width: 64, height: 64 }) });
      await repaintClubBadge();
      await flush();

      // The first frame went out name-only; the second carries the logo.
      expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
      expect(logosDrawn()).toBeGreaterThan(before);
    });

    it('waits for a push still running, then adds the badge it missed', async () => {
      const { operations } = stubCanvas();
      stubImage();
      let finishFirst;
      sdkMock.setVideoFilter
        .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = () => resolve({ status: 'ok' }); }))
        .mockResolvedValue({ status: 'ok' });
      const { initializeZoomSdk, applyOverlay, repaintClubBadge, shared } = await loadBeforeFlags();
      await initializeZoomSdk();
      const first = applyOverlay(GREEN);
      await vi.waitFor(() => expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1));
      // The first frame is already rendered, without the badge.
      expect(badgeNames(operations)).toBe(0);

      shared.setFlags({ pro: true });
      const repainted = repaintClubBadge();
      // Nothing is pushed over the top of a push still in flight.
      expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);
      finishFirst();
      await first;
      await repainted;
      await flush();

      expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
      expect(badgeNames(operations)).toBeGreaterThan(0);
    });

    it.each([
      ['the card first, as useLiveTimer asks', true],
      ['the badge first', false],
    ])('leaves it to a card change asked for in the same breath (%s): one push, the new card with the badge', async (_, cardFirst) => {
      const { operations } = stubCanvas();
      const loads = stubImage();
      const perPush = namesPerFilterPush(operations);
      const { initializeZoomSdk, applyOverlay, repaintClubBadge, shared } = await loadBeforeFlags();
      await initializeZoomSdk();
      await applyOverlay(GREEN);

      // The flags land and the load-time hold lets go of the card together.
      shared.setFlags({ pro: true });
      const asked = cardFirst
        ? [applyOverlay(YELLOW), repaintClubBadge()]
        : [repaintClubBadge(), applyOverlay(YELLOW)];
      await Promise.all(asked);
      await flush();

      // Not green with the badge and then yellow, nor green with the badge in
      // place of yellow: yellow, carrying it, in the one push.
      expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(2);
      expect(loads.at(-1)).toBe(YELLOW);
      expect(perPush[1]).toBeGreaterThan(0);
    });

    it('pushes nothing when the video already shows this badge', async () => {
      stubCanvas();
      stubImage();
      sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
      const { initializeZoomSdk, applyOverlay, repaintClubBadge } = await loadWithClub();
      await initializeZoomSdk();
      await applyOverlay(GREEN);

      await repaintClubBadge();
      await flush();

      expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);
    });

    it('takes the badge off the card when the club goes', async () => {
      const { operations } = stubCanvas();
      stubImage();
      const perPush = namesPerFilterPush(operations);
      const { initializeZoomSdk, applyOverlay, repaintClubBadge } = await loadWithClub();
      await initializeZoomSdk();
      await applyOverlay(GREEN);
      const shared = await import('@toastmaster-timer/shared');

      shared.forgetClub();
      await repaintClubBadge();
      await flush();

      expect(perPush.length).toBe(2);
      expect(perPush[0]).toBeGreaterThan(0);
      expect(perPush[1]).toBe(0);
    });

    it('puts nothing on a video that has nothing of ours', async () => {
      stubCanvas();
      stubImage();
      const { initializeZoomSdk, repaintClubBadge } = await loadWithClub();
      await initializeZoomSdk();

      await repaintClubBadge();
      await flush();

      expect(sdkMock.setVideoFilter).not.toHaveBeenCalled();
      expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
      expect(sdkMock.setVirtualForeground).not.toHaveBeenCalled();
    });

    it('repaints only the foreground layer in camera mode', async () => {
      const { operations } = stubCanvas();
      saveOverlayMode('camera');
      sdkMock.setVirtualForeground.mockResolvedValue({});
      const { initializeZoomSdk, applyOverlay, repaintClubBadge, shared } = await loadBeforeFlags();
      await initializeZoomSdk();
      await applyOverlay(GREEN);
      // No readout and no badge yet: nothing to put on the foreground.
      expect(sdkMock.setVirtualForeground).not.toHaveBeenCalled();

      shared.setFlags({ pro: true });
      await repaintClubBadge();
      await flush();

      expect(sdkMock.setVirtualForeground).toHaveBeenCalledTimes(1);
      expect(badgeNames(operations)).toBeGreaterThan(0);
      // The background carries no badge, so it is not pushed again.
      expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
    });
  });
});

// Issue #79: on slow machines the card reached the video seconds late, and
// nothing said where the time went. Each threshold color change reports one
// event, timed from the moment the tick noticed it to Zoom's last reply.
describe('built-in cards as pixels on a computer (#266)', () => {
  // What Zoom's embedded browser calls itself on each kind of device.
  const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0 ZoomApps/1.0';
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) ZoomWebKit/605.1.15 ZoomApps/1.0';
  const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ZoomApps/1.0';
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ZoomApps/1.0';
  const ANDROID = 'Mozilla/5.0 (Linux; Android 16; SM-A175F; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36 ZoomApps/1.0';

  const card = (color) => `https://zoom.example/backgrounds/${color}.png`;
  const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

  /** Timer + Camera on the device given, with a 1280x720 card behind every address. */
  async function loadOn(userAgent = WINDOWS, maxTouchPoints = 0) {
    stubCanvas();
    const loads = stubImage(1280, 720);
    vi.stubGlobal('navigator', Object.create(navigator, { userAgent: { value: userAgent }, maxTouchPoints: { value: maxTouchPoints } }));
    saveOverlayMode('camera');
    const mod = await loadModule();
    await mod.initializeZoomSdk();
    return { ...mod, loads };
  }

  beforeEach(() => {
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualForeground.mockResolvedValue({});
  });

  it.each([['Windows', WINDOWS, 10], ['Mac', MAC, 0]])('sends the card itself at 640x360, never its address, on %s', async (_, agent, touch) => {
    const { applyOverlay } = await loadOn(agent, touch);
    await applyOverlay(card('green'));

    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
    const [options] = sdkMock.setVirtualBackground.mock.calls[0];
    expect(options.imageData).toMatchObject({ width: 640, height: 360 });
    expect(options).not.toHaveProperty('fileUrl');
  });

  it.each([
    ['an iPad', IPAD, 5],
    ['an iPad that calls itself a Mac', MAC, 5],
    ['an iPhone', IPHONE, 5],
    ['Android', ANDROID, 5],
    ['a client that names no system', 'Mozilla/5.0 ZoomWebKit/537.36 (KHTML, like Gecko) ZoomApps/1.0', 0],
  ])('sends the address on %s, where pixels time out or were never measured', async (_, agent, touch) => {
    const { applyOverlay, loads } = await loadOn(agent, touch);
    await applyOverlay(card('green'));

    expect(sdkMock.setVirtualBackground.mock.calls).toEqual([[{ fileUrl: card('green') }]]);
    expect(loads).toEqual([]);
  });

  it('falls back to the address when Zoom refuses the pixels', async () => {
    const { applyOverlay, isOverlayActive } = await loadOn();
    sdkMock.setVirtualBackground.mockRejectedValueOnce(new Error('too large'));
    await applyOverlay(card('green'));

    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(2);
    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ fileUrl: card('green') });
    expect(isOverlayActive()).toBe(true);
  });

  it('falls back to the address when the app cannot load the card', async () => {
    const { applyOverlay } = await loadOn();
    vi.stubGlobal('Image', class { set src(_) { setTimeout(() => this.onerror?.(new Error('offline')), 0); } });
    await applyOverlay(card('green'));

    expect(sdkMock.setVirtualBackground.mock.calls).toEqual([[{ fileUrl: card('green') }]]);
  });

  it('never hands Zoom the address of a custom card, which is no file', async () => {
    const { applyOverlay } = await loadOn();
    sdkMock.setVirtualBackground.mockRejectedValue(new Error('refused'));
    await applyOverlay('blob:https://zoom.example/custom').catch(() => {});

    for (const [options] of sdkMock.setVirtualBackground.mock.calls) expect(options).not.toHaveProperty('fileUrl');
  });

  it('sends the same four pictures however long the speech and however often they come back', async () => {
    const { applyOverlay, setOverlayTimeLabel } = await loadOn();
    for (let round = 0; round < 3; round += 1) {
      for (const color of ['blue', 'green', 'yellow', 'red']) {
        setOverlayTimeLabel(`0${round}:0${['blue', 'green', 'yellow', 'red'].indexOf(color)}`);
        await applyOverlay(card(color));
      }
    }

    // Zoom keeps every new picture it is handed on the user's disk, so a
    // speech must never draw a new one.
    const pictures = sdkMock.setVirtualBackground.mock.calls.map(([options]) => options.imageData);
    expect(pictures).toHaveLength(12);
    expect(new Set(pictures).size).toBe(4);
  });

  it('keeps the cards ready, and sends nothing again, when the camera reports a size over the cap', async () => {
    const { applyOverlay, handleMyMediaChange, setOverlayTimeLabel, loads } = await loadOn();
    setOverlayTimeLabel('00:05');
    await applyOverlay(card('green'));
    const readouts = sdkMock.setVirtualForeground.mock.calls.length;

    handleMyMediaChange({ media: { video: { width: 1920, height: 1080 } }, timestamp: 2 });
    await drain();
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
    // The count-up is drawn at the camera's own size, so it does go again.
    expect(sdkMock.setVirtualForeground.mock.calls.length).toBe(readouts + 1);

    await applyOverlay(card('green'));
    expect(loads).toEqual([card('green')]);
  });

  it('sends the card again at the size of a smaller camera', async () => {
    const { applyOverlay, handleMyMediaChange } = await loadOn();
    await applyOverlay(card('green'));
    handleMyMediaChange({ media: { video: { width: 480, height: 270 } }, timestamp: 2 });
    await drain();
    await drain();

    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(2);
    expect(sdkMock.setVirtualBackground.mock.calls[1][0].imageData).toMatchObject({ width: 480, height: 270 });
  });

  it.each([[WINDOWS, 'background_imagedata'], [IPAD, 'background_fileurl']])(
    'reports the way the card went (%s)',
    async (agent, pipeline) => {
      const { applyOverlay, setOverlayTimingReporter } = await loadOn(agent);
      const reporter = vi.fn();
      setOverlayTimingReporter(reporter);
      await applyOverlay(card('red'), { trigger: 'threshold', status: 'red', detectLagMs: 3, detectedAt: 1 });
      await drain();

      expect(reporter).toHaveBeenCalledWith('card_color_applied', expect.objectContaining({ pipeline }));
    }
  );
});

describe('card_color_applied', () => {
  const GREEN = 'https://zoom.example/backgrounds/green.png';
  const YELLOW = 'https://zoom.example/backgrounds/yellow.png';
  const thresholdMeta = (status) => ({
    trigger: 'threshold',
    status,
    detectLagMs: 12.4,
    detectedAt: 1_700_000_000_000,
  });
  /** Let the overlay queue drain and the deferred report go out. */
  const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    stubImage();
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualForeground.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
  });

  /**
   * A camera-mode speech already showing green, with the next per-second
   * readout push held in flight — the slow machine's normal state.
   */
  async function speechWithReadoutInFlight() {
    stubCanvas();
    saveOverlayMode('camera');
    const reporter = vi.fn();
    const mod = await loadModule();
    await mod.initializeZoomSdk();
    mod.setOverlayTimingReporter(reporter);
    mod.setOverlayTimeLabel('00:05');
    await mod.applyOverlay(GREEN);

    let release;
    sdkMock.setVirtualForeground.mockImplementationOnce(
      () => new Promise((resolve) => { release = resolve; })
    );
    mod.setOverlayTimeLabel('00:59');
    await drain();
    expect(release).toBeTypeOf('function');
    return { mod, reporter, release: () => release({}) };
  }

  it('reports what the color change waited behind, and how long each call took', async () => {
    const { mod, reporter, release } = await speechWithReadoutInFlight();

    // The threshold tick: the label first, then the color, in one frame.
    mod.setOverlayTimeLabel('01:00');
    const applied = mod.applyOverlay(YELLOW, thresholdMeta('yellow'));
    release();
    await applied;
    await drain();

    expect(reporter).toHaveBeenCalledTimes(1);
    const [name, properties] = reporter.mock.calls[0];
    expect(name).toBe('card_color_applied');
    expect(properties).toMatchObject({
      status: 'yellow',
      overlay_mode: 'camera',
      pipeline: 'background_fileurl',
      detect_lag_ms: 12,
      busy_with: 'readout',
      readout_visible: true,
      // The readout layer is cropped to its corner of the 720p fallback (no
      // camera reported), not the whole camera frame.
      frame_width: 384,
      frame_height: 320,
      camera_width: null,
      camera_height: null,
      camera_size_source: 'guessed',
      // The held 00:59 push, which finished before the event went out.
      readout_count: 1,
      detected_at: 1_700_000_000_000,
    });
    for (const key of [
      'queue_wait_ms', 'encode_ms', 'zoom_reply_ms', 'total_ms',
      'bg_encode_ms', 'bg_reply_ms', 'fg_encode_ms', 'fg_reply_ms',
      'readout_ms_p50', 'readout_ms_max',
    ]) {
      expect(Number.isInteger(properties[key]), key).toBe(true);
      expect(properties[key], key).toBeGreaterThanOrEqual(0);
    }
    expect(properties.total_ms).toBeGreaterThanOrEqual(properties.queue_wait_ms);
  });

  it.each([
    ['guessed', null, {}, null],
    ['saved', { width: 640, height: 360 }, {}, null],
    // A report equal to the saved size changes nothing on the video, but it is
    // still the client confirming it.
    ['reported', { width: 640, height: 360 }, { width: 640, height: 360 }, null],
    ['reported', null, {}, { width: 640, height: 360 }],
  ])('says the camera size was %s (saved %j, config %j, event %j)', async (source, saved, fromConfig, fromEvent) => {
    stubCanvas();
    saveOverlayMode('camera');
    if (saved) localStorage.setItem('toastmaster_zoom_camera_resolution', JSON.stringify(saved));
    sdkMock.config.mockResolvedValue({ media: { video: { state: true, ...fromConfig } } });
    const reporter = vi.fn();
    const mod = await loadModule();
    await mod.initializeZoomSdk();
    if (fromEvent) mod.handleMyMediaChange({ media: { video: fromEvent }, timestamp: 1 });
    mod.setOverlayTimingReporter(reporter);
    mod.setOverlayTimeLabel('00:05');

    await mod.applyOverlay(YELLOW, thresholdMeta('yellow'));
    await drain();

    expect(reporter.mock.calls[0][1]).toMatchObject({
      camera_size_source: source,
      camera_width: source === 'guessed' ? null : 640,
      camera_height: source === 'guessed' ? null : 360,
    });
  });

  it('reports once when the Live tab push of the same card joins the queued tick', async () => {
    // On a slow machine the tick's apply is still queued when the Live tab
    // pushes the same color again. The two are one push, and one event.
    const { mod, reporter, release } = await speechWithReadoutInFlight();

    mod.setOverlayTimeLabel('01:00');
    const tickPush = mod.applyOverlay(YELLOW, thresholdMeta('yellow'));
    const liveTabPush = mod.applyOverlay(YELLOW);
    expect(liveTabPush).toBe(tickPush);
    release();
    await liveTabPush;
    await drain();

    expect(reporter).toHaveBeenCalledTimes(1);
    expect(reporter.mock.calls[0][1]).toMatchObject({ status: 'yellow', busy_with: 'readout' });
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(2); // green, then yellow once
    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ fileUrl: YELLOW });
  });

  it('reports once when the Live tab push joins the tick push already under way', async () => {
    // The common case on an idle queue: the tick's apply has started before
    // React even renders, so the Live tab's push arrives mid-flight.
    stubCanvas();
    saveOverlayMode('camera');
    const reporter = vi.fn();
    const mod = await loadModule();
    await mod.initializeZoomSdk();
    mod.setOverlayTimingReporter(reporter);
    mod.setOverlayTimeLabel('00:59');
    await mod.applyOverlay(GREEN);

    let release;
    sdkMock.setVirtualBackground.mockImplementationOnce(
      () => new Promise((resolve) => { release = resolve; })
    );
    mod.setOverlayTimeLabel('01:00');
    const tickPush = mod.applyOverlay(YELLOW, thresholdMeta('yellow'));
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const liveTabPush = mod.applyOverlay(YELLOW);
    release({});
    await Promise.all([tickPush, liveTabPush]);
    await drain();

    expect(reporter).toHaveBeenCalledTimes(1);
    expect(reporter.mock.calls[0][1]).toMatchObject({ status: 'yellow', busy_with: 'none' });
    expect(sdkMock.setVirtualBackground.mock.calls).toEqual([
      [{ fileUrl: GREEN }],
      [{ fileUrl: YELLOW }],
    ]);
  });

  it('reports a threshold that joins a push of the same card already under way', async () => {
    // Whatever pushed the card first, the threshold rides it: the event goes
    // out once, and nothing was waited for.
    stubCanvas();
    saveOverlayMode('camera');
    const reporter = vi.fn();
    const mod = await loadModule();
    await mod.initializeZoomSdk();
    mod.setOverlayTimingReporter(reporter);

    let release;
    sdkMock.setVirtualBackground.mockImplementationOnce(
      () => new Promise((resolve) => { release = resolve; })
    );
    const firstPush = mod.applyOverlay(YELLOW);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const thresholdPush = mod.applyOverlay(YELLOW, thresholdMeta('yellow'));
    expect(thresholdPush).toBe(firstPush);
    release({});
    await thresholdPush;
    await drain();

    expect(reporter).toHaveBeenCalledTimes(1);
    expect(reporter.mock.calls[0][1]).toMatchObject({
      status: 'yellow',
      busy_with: 'color',
      queue_wait_ms: 0,
    });
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
  });

  it('hands the threshold to a later push of the same card when a readout tick supersedes it', async () => {
    // The tick's apply is queued behind a slow readout push; the next second's
    // readout supersedes it before it starts, and the Live tab's push of the
    // same card is the one that reaches the video. It reports the threshold.
    const { mod, reporter, release } = await speechWithReadoutInFlight();

    mod.setOverlayTimeLabel('01:00');
    mod.applyOverlay(YELLOW, thresholdMeta('yellow'));
    mod.setOverlayTimeLabel('01:01');
    const liveTabPush = mod.applyOverlay(YELLOW);
    release();
    await liveTabPush;
    await drain();

    expect(reporter).toHaveBeenCalledTimes(1);
    expect(reporter.mock.calls[0][1]).toMatchObject({ status: 'yellow', busy_with: 'readout' });
    expect(sdkMock.setVirtualBackground.mock.calls).toEqual([
      [{ fileUrl: GREEN }],
      [{ fileUrl: YELLOW }],
    ]);
  });

  it('sends nothing for applies that are not a threshold change', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    const reporter = vi.fn();
    const { initializeZoomSdk, setOverlayTimingReporter, setOverlayTimeLabel, applyOverlay } = await loadModule();
    await initializeZoomSdk();
    setOverlayTimingReporter(reporter);

    // START, a restore, a reset to blue, the Live tab's own push.
    setOverlayTimeLabel('00:00');
    await applyOverlay(GREEN);
    await applyOverlay(YELLOW);
    await drain();

    expect(reporter).not.toHaveBeenCalled();
  });

  it('sends nothing when a reset overtakes the threshold before it reaches the video', async () => {
    const { mod, reporter, release } = await speechWithReadoutInFlight();
    sdkMock.removeVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});

    mod.setOverlayTimeLabel('01:00');
    mod.applyOverlay(YELLOW, thresholdMeta('yellow'));
    // RESET in the same breath: blue replaces yellow before yellow ever ran.
    mod.setOverlayTimeLabel(null);
    const reset = mod.applyOverlay('https://zoom.example/backgrounds/blue.png');
    release();
    await reset;
    await drain();

    expect(reporter).not.toHaveBeenCalled();
  });

  it('sends nothing when a removal overtakes the threshold, even if the card goes back up', async () => {
    const { mod, reporter, release } = await speechWithReadoutInFlight();
    sdkMock.removeVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});

    mod.setOverlayTimeLabel('01:00');
    mod.applyOverlay(YELLOW, thresholdMeta('yellow'));
    // The video is taken down before yellow ever ran; a later push of the
    // same card is a fresh push, not the threshold's delivery.
    mod.removeOverlay();
    const pushedAgain = mod.applyOverlay(YELLOW);
    release();
    await pushedAgain;
    await drain();

    expect(reporter).not.toHaveBeenCalled();
  });

  it('times the baked card in Timer Only', async () => {
    stubCanvas();
    const reporter = vi.fn();
    const { initializeZoomSdk, setOverlayTimingReporter, setOverlayTimeLabel, applyOverlay } = await loadModule();
    await initializeZoomSdk();
    setOverlayTimingReporter(reporter);

    setOverlayTimeLabel('01:00');
    await applyOverlay(YELLOW, thresholdMeta('yellow'));
    await drain();

    expect(reporter).toHaveBeenCalledTimes(1);
    const properties = reporter.mock.calls[0][1];
    expect(properties).toMatchObject({
      overlay_mode: 'card',
      pipeline: 'filter',
      busy_with: 'none',
      frame_width: 640,
      frame_height: 360,
      readout_count: 0,
      readout_ms_p50: null,
    });
    expect(Number.isInteger(properties.filter_encode_ms)).toBe(true);
    expect(properties).not.toHaveProperty('bg_encode_ms');
  });

  it('keeps the queue running when the reporter throws', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    const reporter = vi.fn(() => {
      throw new Error('analytics down');
    });
    const { initializeZoomSdk, setOverlayTimingReporter, applyOverlay } = await loadModule();
    await initializeZoomSdk();
    setOverlayTimingReporter(reporter);

    await expect(applyOverlay(GREEN, thresholdMeta('green'))).resolves.toBeUndefined();
    await drain();
    await applyOverlay(YELLOW, thresholdMeta('yellow'));
    await drain();

    expect(reporter).toHaveBeenCalledTimes(2);
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(2);
  });

  it('sends nothing without a reporter, and nothing in a stage mode', async () => {
    stubCanvas();
    saveOverlayMode('stage');
    const reporter = vi.fn();
    const { initializeZoomSdk, setOverlayTimingReporter, applyOverlay } = await loadModule();
    await initializeZoomSdk();
    await applyOverlay(GREEN, thresholdMeta('green'));

    // The stage draws the color itself: no delivery to time.
    setOverlayTimingReporter(reporter);
    await applyOverlay(YELLOW, thresholdMeta('yellow'));
    await drain();

    expect(reporter).not.toHaveBeenCalled();
  });
});

describe('the timings behind the performance dashboard', () => {
  const GREEN = 'https://zoom.example/backgrounds/green.png';
  const YELLOW = 'https://zoom.example/backgrounds/yellow.png';
  const BLUE = 'https://zoom.example/backgrounds/blue.png';
  const thresholdMeta = (status) => ({
    trigger: 'threshold',
    status,
    detectLagMs: 0,
    detectedAt: 1_700_000_000_000,
  });
  /** Let the overlay queue drain and the deferred report go out. */
  const drain = () => new Promise((resolve) => setTimeout(resolve, 0));
  /** The properties of every event sent under `name`, in order. */
  const sent = (reporter, name) =>
    reporter.mock.calls.filter(([event]) => event === name).map(([, properties]) => properties);

  let clock;
  beforeEach(() => {
    stubImage();
    stubCanvas();
    // The module times everything with performance.now; a hand-moved clock
    // makes the durations exact.
    clock = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    sdkMock.config.mockResolvedValue({ clientVersion: '6.3.5.12345' });
    sdkMock.setVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
    sdkMock.deleteVideoFilter.mockResolvedValue({});
  });

  async function start(mode) {
    saveOverlayMode(mode);
    const reporter = vi.fn();
    const mod = await loadModule();
    await mod.initializeZoomSdk();
    mod.setOverlayTimingReporter(reporter);
    return { mod, reporter };
  }

  describe('the Zoom client version', () => {
    it('is read from config() and sent on every timing event', async () => {
      const { mod, reporter } = await start('card');
      expect(mod.getZoomClientVersion()).toBe('6.3.5.12345');

      await mod.applyOverlay(GREEN, thresholdMeta('green'));
      await drain();

      expect(sent(reporter, 'card_color_applied')[0].zoom_client_version).toBe('6.3.5.12345');
    });

    it('is null when the client does not say', async () => {
      sdkMock.config.mockResolvedValue({});
      const { mod, reporter } = await start('card');
      expect(mod.getZoomClientVersion()).toBeNull();

      await mod.applyOverlay(GREEN, thresholdMeta('green'));
      await drain();

      expect(sent(reporter, 'card_color_applied')[0].zoom_client_version).toBeNull();
    });
  });

  describe('how far the time on the video falls behind (#266)', () => {
    it('counts the wait behind a slow card push, which the push time alone misses', async () => {
      const { mod, reporter } = await start('camera');
      mod.setOverlayTimeLabel('00:59');
      await mod.applyOverlay(GREEN);

      // Zoom for Windows: the yellow background takes 2.5 s to come back.
      let release;
      sdkMock.setVirtualBackground.mockImplementationOnce(
        () => new Promise((resolve) => { release = resolve; })
      );
      clock = 2000;
      mod.setOverlayTimeLabel('01:00');
      const applied = mod.applyOverlay(YELLOW, thresholdMeta('yellow'));
      await vi.waitFor(() => expect(release).toBeTypeOf('function'));
      // The next second's readout queues behind the card.
      clock = 3000;
      mod.setOverlayTimeLabel('01:01');
      clock = 4500;
      release({});
      await applied;
      await drain();

      const [properties] = sent(reporter, 'card_color_applied');
      // From 01:00 being due (2000) until a readout reached Zoom (4500).
      expect(properties).toMatchObject({
        readout_lag_ms_max: 2500,
        readout_lag_ms_p50: 2500,
        readout_lag_count: 1,
      });
      // The readout the card change pushed carried the newest label, so the
      // queued 01:01 push had nothing left to do.
      expect(sdkMock.setVirtualForeground).toHaveBeenCalledTimes(2);
    });

    it('records one lag per readout that reaches the video, and starts afresh after each event', async () => {
      const { mod, reporter } = await start('camera');
      mod.setOverlayTimeLabel('00:58');
      await mod.applyOverlay(GREEN);

      for (const [at, label] of [[2000, '00:59'], [3000, '01:00']]) {
        clock = at;
        mod.setOverlayTimeLabel(label);
        clock = at + 40;
        await drain();
      }
      clock = 3100;
      await mod.applyOverlay(YELLOW, thresholdMeta('yellow'));
      await drain();
      const [first] = sent(reporter, 'card_color_applied');
      expect(first).toMatchObject({ readout_lag_ms_max: 40, readout_lag_count: 2 });

      clock = 4000;
      await mod.applyOverlay(GREEN, thresholdMeta('green'));
      await drain();
      expect(sent(reporter, 'card_color_applied')[1]).toMatchObject({
        readout_lag_count: 0,
        readout_lag_ms_max: null,
      });
    });

    it('counts nothing while no card of ours is up to carry the time', async () => {
      const { mod, reporter } = await start('card');
      mod.setOverlayTimeLabel('00:10');
      await mod.applyOverlay(GREEN);
      // The eraser mid-speech: the clock runs on with nowhere to show it.
      await mod.clearVideoPipelines();
      clock = 9000;
      mod.setOverlayTimeLabel('00:18');

      clock = 9500;
      await mod.applyOverlay(YELLOW, thresholdMeta('yellow'));
      await drain();

      expect(sent(reporter, 'card_color_applied')[0]).toMatchObject({ readout_lag_count: 0 });
    });

    it('times the baked readout in Timer Only the same way', async () => {
      const { mod, reporter } = await start('card');
      mod.setOverlayTimeLabel('00:59');
      await mod.applyOverlay(GREEN);

      let release;
      sdkMock.setVideoFilter.mockImplementationOnce(
        () => new Promise((resolve) => { release = resolve; })
      );
      clock = 2000;
      mod.setOverlayTimeLabel('01:00');
      const applied = mod.applyOverlay(YELLOW, thresholdMeta('yellow'));
      await vi.waitFor(() => expect(release).toBeTypeOf('function'));
      clock = 2300;
      release({ status: 'ok' });
      await applied;
      await drain();

      expect(sent(reporter, 'card_color_applied')[0]).toMatchObject({
        pipeline: 'filter',
        readout_lag_ms_max: 300,
        readout_lag_count: 1,
      });
    });
  });

  describe('a call Zoom never answers', () => {
    it('is reported as a timeout, as the SDK words it', async () => {
      const { mod, reporter } = await start('card');
      sdkMock.setVideoFilter.mockRejectedValueOnce(
        new Error('setVideoFilter took longer than 10000ms to respond.\n requestId: abc')
      );

      await mod.applyOverlay(GREEN, thresholdMeta('green'));
      await drain();

      expect(sent(reporter, 'card_color_applied')[0]).toMatchObject({
        pipeline: 'filter',
        filter_error: 'timeout',
      });
    });

    it('is reported by Zoom\'s code otherwise, never by its message', async () => {
      const { mod, reporter } = await start('card');
      sdkMock.setVideoFilter.mockRejectedValueOnce(
        Object.assign(new Error('failed for https://zoom.example/private'), { code: 10247 })
      );

      await mod.applyOverlay(GREEN, thresholdMeta('green'));
      await drain();

      const [properties] = sent(reporter, 'card_color_applied');
      expect(properties.filter_error).toBe('10247');
      expect(JSON.stringify(properties)).not.toContain('zoom.example/private');
    });

    it('leaves no error on a call that worked', async () => {
      const { mod, reporter } = await start('camera');
      await mod.applyOverlay(GREEN, thresholdMeta('green'));
      await drain();

      const [properties] = sent(reporter, 'card_color_applied');
      expect(properties).not.toHaveProperty('bg_error');
      expect(properties).not.toHaveProperty('fg_error');
    });
  });

  describe('where the card image came from, and how long it took', () => {
    /** The browser's own record of the last download of a URL. */
    function stubResourceTiming(entry) {
      vi.spyOn(performance, 'getEntriesByName').mockImplementation(() => (entry ? [entry] : []));
    }

    it('reads a download from the network, with Cloudflare\'s cache answer', async () => {
      const { mod, reporter } = await start('card');
      stubTargetSizeDecode();
      fetch.mockResolvedValue({
        ok: true,
        status: 200,
        url: GREEN,
        headers: new Headers({ 'cf-cache-status': 'HIT' }),
        arrayBuffer: async () => {
          clock += 80; // the download
          return fakePngBuffer(1280, 720);
        },
      });
      stubResourceTiming({ startTime: 0, responseEnd: 80, transferSize: 168_000 });

      await mod.applyOverlay(GREEN, thresholdMeta('green'));
      await drain();

      expect(sent(reporter, 'card_color_applied')[0]).toMatchObject({
        image_source: 'network',
        image_ms: 80,
        image_fetch_ms: 80,
        image_bytes: 168_000,
        image_cdn: 'hit',
      });
    });

    it('tells the browser\'s own cache apart from the network', async () => {
      const { mod, reporter } = await start('card');
      stubTargetSizeDecode();
      stubResourceTiming({ startTime: 0, responseEnd: 3, transferSize: 0 });

      await mod.applyOverlay(GREEN, thresholdMeta('green'));
      await drain();

      expect(sent(reporter, 'card_color_applied')[0]).toMatchObject({
        image_source: 'browser_cache',
        image_bytes: 0,
      });
    });

    it('costs nothing once the image is decoded, and says so', async () => {
      const { mod, reporter } = await start('card');
      await mod.loadImageAsImageData(GREEN);

      await mod.applyOverlay(GREEN, thresholdMeta('green'));
      await drain();

      expect(sent(reporter, 'card_color_applied')[0]).toMatchObject({
        image_source: 'memory',
        image_ms: 0,
        image_fetch_ms: null,
        image_decode_ms: null,
      });
    });

    it('reports a wait on the startup decode still under way', async () => {
      // The image element fires onload only when this test says so.
      let loaded;
      class HeldImage {
        constructor() {
          this.naturalWidth = 1280;
          this.naturalHeight = 720;
        }
        set src(value) {
          loaded = () => this.onload && this.onload();
        }
      }
      vi.stubGlobal('Image', HeldImage);
      const { mod, reporter } = await start('card');
      mod.loadImageAsImageData(GREEN); // the preload, not awaited

      const applied = mod.applyOverlay(GREEN, thresholdMeta('green'));
      // Let the push reach the image and start waiting on the preload.
      await drain();
      expect(loaded).toBeTypeOf('function');
      clock += 250;
      loaded();
      await applied;
      await drain();

      expect(sent(reporter, 'card_color_applied')[0]).toMatchObject({
        image_source: 'preload',
        image_ms: 250,
      });
    });

    it('marks a custom card read from this device', async () => {
      const { mod, reporter } = await start('card');

      await mod.applyOverlay('data:image/jpeg;base64,AAAA', thresholdMeta('green'));
      await drain();

      expect(sent(reporter, 'card_color_applied')[0]).toMatchObject({ image_source: 'device' });
    });

    it('says Zoom fetched it when the card went over as a link', async () => {
      const { mod, reporter } = await start('camera');

      await mod.applyOverlay(GREEN, thresholdMeta('green'));
      await drain();

      const [properties] = sent(reporter, 'card_color_applied');
      expect(properties).toMatchObject({ pipeline: 'background_fileurl', image_source: 'zoom' });
      expect(properties).not.toHaveProperty('image_ms');
    });

    it('times reading what the organizer had before the first card, apart from the calls', async () => {
      sdkMock.getCurrentVirtualBackground = vi.fn(async () => {
        clock += 40;
        return { type: 'none' };
      });
      try {
        const { mod, reporter } = await start('camera');

        await mod.applyOverlay(GREEN, thresholdMeta('green'));
        await drain();

        expect(sent(reporter, 'card_color_applied')[0]).toMatchObject({ snapshot_ms: 40 });
      } finally {
        delete sdkMock.getCurrentVirtualBackground;
      }
    });
  });

  describe('card_reset_applied: FINISH, RESET and the eraser', () => {
    it('times FINISH handing the organizer their video back in Timer + Camera', async () => {
      const { mod, reporter } = await start('camera');
      mod.setOverlayTimeLabel('05:00');
      await mod.applyOverlay(GREEN);

      clock = 5000;
      mod.setOverlayTimeLabel(null);
      await mod.removeOverlay({ trigger: 'finish' });
      await drain();

      const [properties] = sent(reporter, 'card_reset_applied');
      expect(properties).toMatchObject({
        trigger: 'finish',
        action: 'remove',
        overlay_mode: 'camera',
        busy_with: 'none',
        queue_wait_ms: 0,
        // Nothing of theirs was known, so the background came off through
        // Zoom's confirmation dialog.
        bg_via: 'remove',
        zoom_client_version: '6.3.5.12345',
      });
      // check_ms: asking Zoom whether the background is still ours first.
      for (const key of ['fg_ms', 'bg_ms', 'check_ms', 'total_ms']) {
        expect(Number.isInteger(properties[key]), key).toBe(true);
      }
      expect(properties).not.toHaveProperty('image_source');
      expect(sent(reporter, 'card_color_applied')).toEqual([]);
    });

    it('times reading the organizer\'s own image back, inside the background step', async () => {
      localStorage.setItem('toastmaster_own_background', '1');
      localStorage.setItem('toastmaster_zoom_virtual_background_applied', 'true');
      const { mod, reporter } = await start('camera');

      await mod.clearVideoPipelines({ trigger: 'reset' });
      await drain();

      const [properties] = sent(reporter, 'card_reset_applied');
      expect(properties).toMatchObject({ trigger: 'reset', bg_via: 'own' });
      expect(Number.isInteger(properties.bg_read_ms)).toBe(true);
      expect(properties.bg_ms).toBeGreaterThanOrEqual(properties.bg_read_ms);
      // An own background is put back without asking Zoom what is up.
      expect(properties).not.toHaveProperty('check_ms');
    });

    it('times the eraser and RESET through the same clear', async () => {
      const { mod, reporter } = await start('card');
      await mod.applyOverlay(GREEN);

      await mod.clearVideoPipelines({ trigger: 'clear' });
      await mod.applyOverlay(GREEN);
      await mod.clearVideoPipelines({ trigger: 'reset' });
      await drain();

      const events = sent(reporter, 'card_reset_applied');
      expect(events.map((e) => [e.trigger, e.action])).toEqual([
        ['clear', 'remove'],
        ['reset', 'remove'],
      ]);
      expect(Number.isInteger(events[0].filter_ms)).toBe(true);
      expect(events[0]).not.toHaveProperty('bg_ms');
    });

    it('times the card going back to blue when reveals are off', async () => {
      const { mod, reporter } = await start('card');
      await mod.applyOverlay(GREEN);

      await mod.applyOverlay(BLUE, { trigger: 'reset' });
      await drain();

      expect(sent(reporter, 'card_reset_applied')).toEqual([
        expect.objectContaining({ trigger: 'reset', action: 'blue', pipeline: 'filter' }),
      ]);
      expect(sent(reporter, 'card_color_applied')).toEqual([]);
    });

    it('records the error when the removal fails, and still reports it', async () => {
      const { mod, reporter } = await start('card');
      await mod.applyOverlay(GREEN);
      sdkMock.deleteVideoFilter.mockRejectedValueOnce(Object.assign(new Error('nope'), { code: 10018 }));

      await mod.removeOverlay({ trigger: 'finish' });
      await drain();

      expect(sent(reporter, 'card_reset_applied')[0]).toMatchObject({
        trigger: 'finish',
        filter_error: '10018',
      });
    });

    it('sends nothing for a removal no button asked for, or when nothing of ours was up', async () => {
      const { mod, reporter } = await start('card');
      // A speaker change runs resetTimer too, with nothing on the video.
      await mod.removeOverlay({ trigger: 'finish' });
      await mod.clearVideoPipelines({ trigger: 'clear' });
      // The idle effect's own removal, after a push.
      await mod.applyOverlay(GREEN);
      await mod.removeOverlay();
      await drain();

      expect(sent(reporter, 'card_reset_applied')).toEqual([]);
    });
  });
});

// Issue #79: the tick and the Live tab both push each new color. In camera mode
// the Live tab's push used to land behind the tick's running one as a second
// full setVirtualBackground. applyOverlay now joins a same-card push onto the
// last apply while it is queued or running, and never adds a push.
describe('one card push per color change', () => {
  const card = (color) => `https://zoom.example/backgrounds/${color}.png`;
  const CARDS = ['blue', 'green', 'yellow', 'red'].map(card);
  const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    stubImage();
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualForeground.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
  });

  /** Hold the next call of an SDK mock in flight until release() is called. */
  function holdNext(mock) {
    const held = { release: null };
    mock.mockImplementationOnce(() => new Promise((resolve) => { held.release = () => resolve({}); }));
    return held;
  }

  it('makes one setVirtualBackground when a second push of the card arrives mid-flight', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    const { initializeZoomSdk, applyOverlay } = await loadModule();
    await initializeZoomSdk();

    const held = holdNext(sdkMock.setVirtualBackground);
    const first = applyOverlay(card('green'));
    await vi.waitFor(() => expect(held.release).toBeTypeOf('function'));
    const second = applyOverlay(card('green'));
    held.release();
    await Promise.all([first, second]);

    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
  });

  it('runs both pushes when a readout op is queued between them', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    const { initializeZoomSdk, applyOverlay, setOverlayTimeLabel, resetClubBadgePlacement } = await loadModule();
    await initializeZoomSdk();
    setOverlayTimeLabel('00:05');
    await applyOverlay(card('green'));
    const readoutPushes = sdkMock.setVirtualForeground.mock.calls.length;

    const held = holdNext(sdkMock.setVirtualBackground);
    const first = applyOverlay(card('green'));
    await vi.waitFor(() => expect(held.release).toBeTypeOf('function'));
    // A repaint of the readout layer that changes nothing the push draws: only
    // the queue position says the two pushes are no longer the same push.
    resetClubBadgePlacement();
    const second = applyOverlay(card('green'));
    expect(second).not.toBe(first);
    held.release();
    await Promise.all([first, second]);

    // Something else was queued in between, so this is a push of its own:
    // camera mode still never trusts a record of what is on screen.
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(3);
    expect(sdkMock.setVirtualForeground.mock.calls.length).toBe(readoutPushes);
  });

  it('pushes again once the earlier push has settled', async () => {
    stubCanvas();
    saveOverlayMode('camera');
    const { initializeZoomSdk, applyOverlay } = await loadModule();
    await initializeZoomSdk();

    await applyOverlay(card('green'));
    await applyOverlay(card('green'));

    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(2);
  });

  it('never swallows a Timer Only readout tick behind the frame still being pushed', async () => {
    // Card mode's readout repaints through applyOverlay with the same card, so
    // joining a running push whose frame carries the previous second would
    // drop a second from the readout.
    const { operations } = stubCanvas();
    const { initializeZoomSdk, applyOverlay, setOverlayTimeLabel } = await loadModule();
    await initializeZoomSdk();
    setOverlayTimeLabel('00:05');
    await applyOverlay(card('green'));

    const held = holdNext(sdkMock.setVideoFilter);
    setOverlayTimeLabel('00:06');
    await vi.waitFor(() => expect(held.release).toBeTypeOf('function'));
    setOverlayTimeLabel('00:07');
    held.release();
    await vi.waitFor(() => expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(3));
    await drain();

    expect(renderedLabels(operations)).toEqual(['00:05', '00:06', '00:07']);
  });

  describe('across a whole speech', () => {
    const CLUB = {
      uid: 'u-1',
      ver: 2,
      club: { id: 'club-1', name: 'Downtown Speakers' },
      kit: {
        name: 'Downtown Speakers',
        logoUrl: null,
        primaryColor: '#772432',
        showOnCards: true,
        showOnReports: true,
      },
      badge: { x: 0.8, y: 0.12, scale: 0.12 },
      entitled: true,
      plan: 'pro',
      lastRefreshAt: Date.now(),
    };

    afterEach(async () => {
      // The shared package memoizes the club across loadModule().
      localStorage.clear();
      (await import('@toastmaster-timer/shared')).resetClubForTests();
    });

    // The saved-background guardrail. The Zoom client saves every image handed
    // to setVirtualBackground to the user's disk as a custom background, so a
    // speech must hand it each of the four fixed cards at most once per color
    // change, and nothing at all on a readout tick, a drag or a badge change.
    it('pushes the background once per color, and only the four card files', async () => {
      stubCanvas();
      saveOverlayMode('camera');
      localStorage.setItem('toastmaster_club', JSON.stringify(CLUB));
      const mod = await loadModule();
      const shared = await import('@toastmaster-timer/shared');
      shared.resetClubForTests();
      shared.setFlags({ pro: true });
      await mod.initializeZoomSdk();

      const label = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
      const backgroundCalls = () => sdkMock.setVirtualBackground.mock.calls.length;

      /**
       * A status change as the app makes it: the tick pushes the label and the
       * color in one frame, its push starts at once, and the Live tab's effect
       * pushes the same color again while it is still in flight.
       */
      async function colorChange(color, seconds) {
        const held = holdNext(sdkMock.setVirtualBackground);
        mod.setOverlayTimeLabel(label(seconds));
        const tickPush = mod.applyOverlay(card(color), { trigger: 'threshold', status: color });
        await vi.waitFor(() => expect(held.release).toBeTypeOf('function'));
        const liveTabPush = mod.applyOverlay(card(color));
        held.release();
        await Promise.all([tickPush, liveTabPush]);
      }

      /** Readout ticks, once a second; none may touch the background. */
      async function tickThrough(from, to) {
        const before = backgroundCalls();
        for (let s = from; s <= to; s += 1) {
          mod.setOverlayTimeLabel(label(s));
          await drain();
        }
        expect(backgroundCalls()).toBe(before);
      }

      // START: the tick's own push of blue, and the Live tab's.
      await colorChange('blue', 0);
      await tickThrough(1, 29);
      await colorChange('green', 30);
      await tickThrough(31, 37);

      // Mid-speech, the organizer drags and resizes the readout and moves the
      // badge: each repaints the foreground layer, never the background.
      const beforeEdits = backgroundCalls();
      const foregroundBeforeEdits = sdkMock.setVirtualForeground.mock.calls.length;
      mod.setOverlayTimePosition({ x: 0.7, y: 0.75 });
      await drain();
      mod.setOverlayTimeScale(0.25);
      await drain();
      mod.setClubBadgePlacement({ x: 0.2, y: 0.85 });
      await drain();
      expect(backgroundCalls()).toBe(beforeEdits);
      expect(sdkMock.setVirtualForeground.mock.calls.length).toBe(foregroundBeforeEdits + 3);

      await tickThrough(38, 44);
      await colorChange('yellow', 45);
      await tickThrough(46, 59);
      await colorChange('red', 60);
      await tickThrough(61, 65);

      expect(sdkMock.setVirtualBackground.mock.calls).toEqual(
        ['blue', 'green', 'yellow', 'red'].map((color) => [{ fileUrl: card(color) }])
      );
      for (const [options] of sdkMock.setVirtualBackground.mock.calls) {
        expect(CARDS).toContain(options.fileUrl);
        expect(options).not.toHaveProperty('imageData');
      }
      // The readout really did tick on the foreground layer all along.
      expect(sdkMock.setVirtualForeground.mock.calls.length).toBeGreaterThan(60);
      for (const [options] of sdkMock.setVirtualForeground.mock.calls) {
        expect(options.persistence).toBe('meeting');
      }
    });
  });
});

describe('the cropped count-up layer', () => {
  const GREEN = 'https://zoom.example/backgrounds/green.png';
  const YELLOW = 'https://zoom.example/backgrounds/yellow.png';
  const CAMERA = { width: 1280, height: 720 };
  const BADGE = {
    kit: { name: 'Downtown Speakers', logo: null, primaryColor: '#772432', showOnCards: true },
    placement: { x: 0.8, y: 0.12, scale: 0.12, visible: true },
  };
  const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

  /**
   * A fake canvas whose digits are not all the same width, the way a real
   * proportional font's are not: a crop measured off the label itself would
   * change size between 00:09 and 10:00. Measured at a 100px font, then scaled
   * to whatever font is set, so a bigger readout measures wider.
   */
  function stubProportionalCanvas() {
    const stub = stubCanvas();
    const ctx = stub.fakeCanvas.getContext('2d');
    ctx.font = '100px sans-serif';
    ctx.measureText = (text) => {
      const px = Number(/(\d+)px/.exec(ctx.font)?.[1] ?? 100);
      const at100 = [...String(text)].reduce((sum, char) => sum + (char === '1' ? 20 : char === ':' ? 16 : 40), 0);
      return { width: (at100 * px) / 100 };
    };
    return stub;
  }

  /** A camera-mode module with a speech already showing green. */
  async function cameraSpeech() {
    saveOverlayMode('camera');
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualForeground.mockResolvedValue({});
    const mod = await loadModule();
    await mod.initializeZoomSdk();
    mod.handleMyMediaChange({ media: { video: { ...CAMERA } }, timestamp: 1 });
    mod.setOverlayTimeLabel('00:05');
    await mod.applyOverlay(GREEN);
    return mod;
  }

  const lastForegroundSize = () => {
    const { width, height } = sdkMock.setVirtualForeground.mock.calls.at(-1)[0].imageData;
    return { width, height };
  };

  it('pushes the same size at 00:09, 00:10 and 10:00', async () => {
    stubProportionalCanvas();
    const mod = await cameraSpeech();

    const sizes = [];
    for (const label of ['00:09', '00:10', '10:00', '11:11']) {
      mod.setOverlayTimeLabel(label);
      await drain();
      sizes.push(lastForegroundSize());
    }

    // One push per second, every one of them a fraction of the 720p frame.
    expect(sdkMock.setVirtualForeground.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(new Set(sizes.map(({ width, height }) => `${width}x${height}`)).size).toBe(1);
    expect(sizes[0].width).toBeLessThan(CAMERA.width);
    expect(sizes[0].height).toBeLessThan(CAMERA.height);
    // Rounded to whole 64-pixel steps, so measuring noise cannot resize it.
    expect(sizes[0].width % 64).toBe(0);
    expect(sizes[0].height % 64).toBe(0);
  });

  it('grows when the readout is dragged to the bottom-right', async () => {
    const { operations } = stubCanvas();
    const mod = await cameraSpeech();
    const before = lastForegroundSize();

    mod.setOverlayTimePosition({ x: 1, y: 1 });
    await drain();

    const after = lastForegroundSize();
    expect(after.width).toBe(CAMERA.width);
    expect(after.height).toBeGreaterThan(before.height);
    expect(after.height).toBeLessThanOrEqual(CAMERA.height);
    // Still drawn in camera coordinates: the digits sit inside the crop.
    const [x, y] = operations.filter(([op]) => op === 'fillText').at(-1).slice(2);
    expect(x).toBeLessThan(after.width);
    expect(y).toBeLessThan(after.height);
  });

  it('grows when the readout is scaled up', async () => {
    stubProportionalCanvas();
    const mod = await cameraSpeech();
    const before = lastForegroundSize();

    mod.setOverlayTimeScale(0.33);
    await drain();

    const after = lastForegroundSize();
    expect(after.width).toBeGreaterThan(before.width);
    expect(after.height).toBeGreaterThan(before.height);
  });

  it('never crops away any part of the readout, wherever it is put', async () => {
    const { croppedForegroundSize } = await loadModule();
    stubProportionalCanvas();
    const ctx = document.createElement('canvas').getContext('2d');

    for (const position of [{ x: 0, y: 0 }, { x: 0.18, y: 0.3 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }]) {
      for (const scale of [0.06, 0.18, 0.33]) {
        const frame = croppedForegroundSize(ctx, CAMERA, position, scale, null, '00:00');
        // The text box at its widest, with the keyline outside it.
        const fontSize = Math.round(CAMERA.height * scale);
        const textWidth = ((4 * 40 + 16) * fontSize) / 100;
        const pad = Math.round(CAMERA.height * 0.04);
        const x = Math.min(Math.max(position.x * CAMERA.width, pad + textWidth / 2), CAMERA.width - pad - textWidth / 2);
        const y = Math.min(Math.max(position.y * CAMERA.height, pad + fontSize / 2), CAMERA.height - pad - fontSize / 2);
        const keyline = Math.max(2, Math.round(fontSize / 12)) / 2;
        expect(frame.width).toBeGreaterThanOrEqual(Math.min(CAMERA.width, x + textWidth / 2 + keyline));
        expect(frame.height).toBeGreaterThanOrEqual(Math.min(CAMERA.height, y + fontSize / 2 + keyline));
        expect(frame.width).toBeLessThanOrEqual(CAMERA.width);
        expect(frame.height).toBeLessThanOrEqual(CAMERA.height);
      }
    }
  });

  it('holds the badge as well as the readout', async () => {
    const { renderTimeForeground } = await loadModule();
    stubCanvas();

    const readoutOnly = renderTimeForeground(null, '00:05', CAMERA, { x: 0.18, y: 0.3 }, 0.18, null);
    const withBadge = renderTimeForeground(null, '00:05', CAMERA, { x: 0.18, y: 0.3 }, 0.18, BADGE);
    const badgeOnly = renderTimeForeground(null, null, CAMERA, { x: 0.18, y: 0.3 }, 0.18, BADGE);

    // The badge sits top-right by default, so holding it takes the full width
    // but none of the extra height.
    expect(withBadge.width).toBeGreaterThan(readoutOnly.width);
    expect(withBadge.height).toBe(readoutOnly.height);
    // With the clock hidden, only the badge's own band of the frame is sent.
    expect(badgeOnly.height).toBeLessThan(readoutOnly.height);
  });

  it('keeps band frames at camera size', async () => {
    const { renderTimeForeground } = await loadModule();
    const { operations } = stubCanvas();

    const frame = renderTimeForeground('rgb(255, 0, 0)', '00:05', CAMERA, { x: 0.18, y: 0.3 }, 0.18, BADGE);

    // The band frames the whole video, so the whole frame has to go.
    expect(frame).toMatchObject(CAMERA);
    expect(drewBand(operations)).toBe(true);
  });

  it('reports the cropped frame on card_color_applied, even when the color change pushed no readout', async () => {
    stubCanvas();
    const mod = await cameraSpeech();
    const reporter = vi.fn();
    mod.setOverlayTimingReporter(reporter);
    const pushes = sdkMock.setVirtualForeground.mock.calls.length;

    // Same label, same spot: the readout layer already up is identical, so the
    // color change pushes only the background.
    await mod.applyOverlay(YELLOW, { trigger: 'threshold', status: 'yellow', detectLagMs: 0, detectedAt: 1 });
    await drain();

    expect(sdkMock.setVirtualForeground).toHaveBeenCalledTimes(pushes);
    expect(reporter).toHaveBeenCalledTimes(1);
    expect(reporter.mock.calls[0][1]).toMatchObject({
      pipeline: 'background_fileurl',
      camera_width: CAMERA.width,
      camera_height: CAMERA.height,
    });
    const { frame_width: width, frame_height: height } = reporter.mock.calls[0][1];
    expect({ width, height }).toEqual(lastForegroundSize());
    expect(width).toBeLessThan(CAMERA.width);
  });

  it('never changes what goes to setVirtualBackground', async () => {
    stubCanvas();
    const mod = await cameraSpeech();

    mod.setOverlayTimePosition({ x: 1, y: 1 });
    mod.setOverlayTimeScale(0.3);
    mod.setOverlayTimeLabel('00:06');
    await drain();

    // The crop lives entirely in the foreground renderer: the background is
    // still the one label-free card, pushed by URL, once.
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledWith({ fileUrl: GREEN });
  });
});

// Meeting polls (#80, AC-12, AC-15): posting the voting link to chat,
// inviting everyone into the app, and the meeting number the native poll is
// created on. All optional: a client that refuses them still runs the timer,
// and the poll falls back to Copy link.
describe('the SDK APIs meeting polls use', () => {
  it('declares sendMessageToChat, sendAppInvitationToAllParticipants and getMeetingContext as optional capabilities', async () => {
    const { USED_SDK_APIS } = await loadModule();
    for (const name of ['sendMessageToChat', 'sendAppInvitationToAllParticipants', 'getMeetingContext']) {
      const api = USED_SDK_APIS.find((entry) => entry.name === name);
      expect(api, `${name} is in USED_SDK_APIS`).toBeDefined();
      expect(api.capability).toBe(name);
      expect(api.required).toBe(false);
    }
  });
});

// The Marketplace allow list names toastmusters.com, not www.toastmusters.com,
// and matches hosts exactly: in production every www link stopped at Zoom's
// "Accessing Untrusted Web Site" page (2026-12-07). So the SDK is handed the
// apex, which the Worker 301s back to www.
describe('openExternalUrl', () => {
  beforeEach(() => {
    sdkMock.config.mockResolvedValue({ unsupportedApis: [] });
    sdkMock.openUrl = vi.fn().mockResolvedValue({});
  });

  afterEach(() => {
    delete sdkMock.openUrl;
  });

  it.each([
    ['https://www.toastmusters.com/coffee', 'https://toastmusters.com/coffee'],
    ['https://www.toastmusters.com/tutorials', 'https://toastmusters.com/tutorials'],
    ['https://www.toastmusters.com/timer/app', 'https://toastmusters.com/timer/app'],
  ])('hands the SDK the allow-listed apex for %s', async (url, expected) => {
    const { initializeZoomSdk, openExternalUrl } = await loadModule();
    await initializeZoomSdk();

    await expect(openExternalUrl(url)).resolves.toBe(true);
    expect(sdkMock.openUrl).toHaveBeenCalledWith({ url: expected });
  });

  it('passes any other host through unchanged', async () => {
    const { initializeZoomSdk, openExternalUrl } = await loadModule();
    await initializeZoomSdk();

    await openExternalUrl('https://checkout.stripe.com/c/pay/cs_test_123');
    expect(sdkMock.openUrl).toHaveBeenCalledWith({ url: 'https://checkout.stripe.com/c/pay/cs_test_123' });
  });

  it('keeps the www link for window.open outside Zoom, where no allow list applies', async () => {
    const { openExternalUrl } = await loadModule();
    const open = vi.fn(() => ({}));
    vi.stubGlobal('open', open);

    await expect(openExternalUrl('https://www.toastmusters.com/coffee')).resolves.toBe(true);
    expect(sdkMock.openUrl).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith('https://www.toastmusters.com/coffee', '_blank', 'noopener,noreferrer');
  });
});

// #266: Zoom for Windows takes about 2 s to apply each card background, and the
// per-second readout waited behind it in the one overlay queue, so the time on
// the video froze at every green, yellow and red. With readout_lane on, the
// readout has a lane of its own; anything that takes the card down still waits
// for it, so nothing is left on the video.
describe("the readout's own lane (#266)", () => {
  const GREEN = 'https://zoom.example/backgrounds/green.png';
  const YELLOW = 'https://zoom.example/backgrounds/yellow.png';
  const RED = 'https://zoom.example/backgrounds/red.png';
  const thresholdMeta = (status) => ({
    trigger: 'threshold',
    status,
    detectLagMs: 0,
    detectedAt: 1_700_000_000_000,
  });
  /** Let the overlay queue and the lane drain, and deferred reports go out. */
  const drain = () => new Promise((resolve) => setTimeout(resolve, 0));
  /** The properties of every event sent under `name`, in order. */
  const sent = (reporter, name) =>
    reporter.mock.calls.filter(([event]) => event === name).map(([, properties]) => properties);
  /** When a mock was last called, on vitest's global call counter. */
  const lastCall = (fn) => Math.max(...fn.mock.invocationCallOrder);

  let clock;
  let operations;
  beforeEach(() => {
    stubImage();
    ({ operations } = stubCanvas());
    clock = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    sdkMock.config.mockResolvedValue({});
    sdkMock.setVirtualBackground.mockResolvedValue({});
    sdkMock.setVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualForeground.mockResolvedValue({});
    sdkMock.removeVirtualBackground.mockResolvedValue({});
    sdkMock.setVideoFilter.mockResolvedValue({ status: 'ok' });
    sdkMock.deleteVideoFilter.mockResolvedValue({});
  });

  afterEach(async () => {
    delete sdkMock.getCurrentVirtualBackground;
    // The mocked shared module outlives resetModules, flags and all.
    (await import('@toastmaster-timer/shared')).resetFlagsForTests();
  });

  /** A Timer + Camera speech showing green at 00:59, with the flag as given. */
  async function speech({ lane = true, before } = {}) {
    saveOverlayMode('camera');
    const reporter = vi.fn();
    const mod = await loadModule();
    const shared = await import('@toastmaster-timer/shared');
    shared.setFlags(lane ? { readout_lane: true } : {});
    await mod.initializeZoomSdk();
    before?.();
    mod.setOverlayTimingReporter(reporter);
    mod.setOverlayTimeLabel('00:59');
    await mod.applyOverlay(GREEN);
    await drain();
    return { mod, reporter };
  }

  /** Hold the next call to `fn` until release(), as a slow Zoom would. */
  function hold(fn) {
    const held = { started: false, release: null };
    fn.mockImplementationOnce(() => {
      held.started = true;
      return new Promise((resolve) => {
        held.release = () => resolve({});
      });
    });
    return held;
  }

  /** The timer's tick: a second on, the label, and at a threshold the card. */
  function tick(mod, label, card) {
    clock += 1000;
    mod.setOverlayTimeLabel(label);
    return card ? mod.applyOverlay(card.url, thresholdMeta(card.status)) : undefined;
  }

  it('keeps the time on the video moving while Zoom applies the card', async () => {
    const { mod, reporter } = await speech();
    const pushedBefore = renderedLabels(operations).length;
    const yellow = hold(sdkMock.setVirtualBackground);

    const card = tick(mod, '01:00', { url: YELLOW, status: 'yellow' });
    // The Live tab pushes the same color a moment later; it joins.
    mod.applyOverlay(YELLOW);
    await drain();
    expect(yellow.started).toBe(true);
    tick(mod, '01:01');
    await drain();
    tick(mod, '01:02');
    await drain();

    // Every second reached Zoom while the card was still on its way (AC-1).
    expect(renderedLabels(operations).slice(pushedBefore)).toEqual(['01:00', '01:01', '01:02']);

    yellow.release();
    await card;
    await drain();

    // The card went up once per color (AC-4), and nothing was pushed twice.
    expect(sdkMock.setVirtualBackground.mock.calls).toEqual([[{ fileUrl: GREEN }], [{ fileUrl: YELLOW }]]);
    expect(renderedLabels(operations).slice(pushedBefore)).toEqual(['01:00', '01:01', '01:02']);
    const [event] = sent(reporter, 'card_color_applied');
    expect(event).toMatchObject({ status: 'yellow', readout_lane: true, readout_lag_ms_max: 0 });
  });

  it("sends the threshold second's readout before the card, not after it", async () => {
    const { mod } = await speech();
    const yellow = hold(sdkMock.setVirtualBackground);

    tick(mod, '01:00', { url: YELLOW, status: 'yellow' });
    await drain();

    // AC-2: the 01:00 readout did not wait for the card change to finish.
    expect(yellow.started).toBe(true);
    expect(renderedLabels(operations).at(-1)).toBe('01:00');
    expect(lastCall(sdkMock.setVirtualForeground)).toBeLessThan(lastCall(sdkMock.setVirtualBackground));
    yellow.release();
  });

  it('with the flag off, still waits behind the card as before', async () => {
    const { mod, reporter } = await speech({ lane: false });
    const pushedBefore = renderedLabels(operations).length;
    const yellow = hold(sdkMock.setVirtualBackground);

    const card = tick(mod, '01:00', { url: YELLOW, status: 'yellow' });
    await drain();
    tick(mod, '01:01');
    await drain();
    tick(mod, '01:02');
    await drain();
    expect(renderedLabels(operations).slice(pushedBefore)).toEqual([]);

    yellow.release();
    await card;
    await drain();

    // The time on the video stood at 00:59 from 01:00 until the card landed.
    expect(renderedLabels(operations).slice(pushedBefore)).toEqual(['01:02']);
    const [event] = sent(reporter, 'card_color_applied');
    expect(event).toMatchObject({ status: 'yellow', readout_lane: false, readout_lag_ms_max: 2000 });
  });

  it.each([['on', true], ['off', false]])('never drops a card change that is waiting behind a slow one (lane %s)', async (_name, lane) => {
    // Two thresholds inside one slow background push: the second card waits
    // its turn, and the ticks in between must not push it out of the queue.
    const { mod, reporter } = await speech({ lane });
    const yellow = hold(sdkMock.setVirtualBackground);

    const toYellow = tick(mod, '01:00', { url: YELLOW, status: 'yellow' });
    await drain();
    const toRed = tick(mod, '01:01', { url: RED, status: 'red' });
    tick(mod, '01:02');
    await drain();
    yellow.release();
    await Promise.all([toYellow, toRed]);
    await drain();

    expect(sdkMock.setVirtualBackground.mock.calls).toEqual([
      [{ fileUrl: GREEN }],
      [{ fileUrl: YELLOW }],
      [{ fileUrl: RED }],
    ]);
    expect(sent(reporter, 'card_color_applied').map((event) => event.status)).toEqual(['yellow', 'red']);
  });

  it('takes the readout down only after a push already on its way has landed', async () => {
    const { mod, reporter } = await speech();
    const push = hold(sdkMock.setVirtualForeground);
    tick(mod, '01:00');
    await drain();
    expect(push.started).toBe(true);

    // FINISH: the label goes, then the card comes off.
    mod.setOverlayTimeLabel(null);
    const finish = mod.removeOverlay({ trigger: 'finish' });
    await drain();
    // AC-3: the removal must not overtake the push, or the push would land on
    // a video that has just been handed back.
    expect(sdkMock.removeVirtualForeground).not.toHaveBeenCalled();

    clock += 300;
    push.release();
    await finish;
    await drain();

    expect(sdkMock.removeVirtualForeground).toHaveBeenCalledTimes(1);
    expect(lastCall(sdkMock.removeVirtualForeground)).toBeGreaterThan(lastCall(sdkMock.setVirtualForeground));
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalledTimes(1);
    expect(mod.isOverlayActive()).toBe(false);
    const [reset] = sent(reporter, 'card_reset_applied');
    expect(reset).toMatchObject({ trigger: 'finish', action: 'remove', fg_wait_ms: 300 });
  });

  it('pushes no readout while the card is coming off, though the clock keeps running', async () => {
    const { mod } = await speech();
    // The eraser mid-speech, with Zoom's removal dialog still open.
    const dialog = hold(sdkMock.removeVirtualBackground);
    const cleared = mod.clearVideoPipelines({ trigger: 'clear' });
    await drain();
    expect(dialog.started).toBe(true);
    const pushes = sdkMock.setVirtualForeground.mock.calls.length;

    tick(mod, '01:00');
    await drain();
    tick(mod, '01:01');
    await drain();
    expect(sdkMock.setVirtualForeground.mock.calls.length).toBe(pushes);

    dialog.release();
    await cleared;
    await drain();

    // The ticks held back go out as one push that finds nothing of ours on
    // the video, so nothing is put back up.
    expect(sdkMock.setVirtualForeground.mock.calls.length).toBe(pushes);
    expect(mod.isOverlayActive()).toBe(false);
  });

  it('brings the time back at once when the organizer declines the removal', async () => {
    const { mod } = await speech();
    let decline;
    sdkMock.removeVirtualBackground.mockImplementationOnce(
      () => new Promise((resolve, reject) => {
        decline = () => reject(Object.assign(new Error('declined'), { code: 10017 }));
      })
    );
    const cleared = mod.clearVideoPipelines({ trigger: 'clear' });
    await drain();
    tick(mod, '01:00');
    await drain();
    const pushes = sdkMock.setVirtualForeground.mock.calls.length;

    decline();
    await cleared;
    await drain();

    // The card stayed, so the readout the dialog held back goes out now,
    // not a second later: the same push the shared queue made after it.
    expect(sdkMock.setVirtualForeground.mock.calls.length).toBe(pushes + 1);
    expect(renderedLabels(operations).at(-1)).toBe('01:00');
  });

  it('leaves no readout or background behind when the mode changes mid-change', async () => {
    const { mod } = await speech();
    const yellow = hold(sdkMock.setVirtualBackground);
    const card = tick(mod, '01:00', { url: YELLOW, status: 'yellow' });
    await drain();

    // Timer Only, while yellow is still on its way.
    const switched = mod.setOverlayMode('card', YELLOW);
    tick(mod, '01:01');
    await drain();
    yellow.release();
    await card;
    await switched;
    await drain();
    tick(mod, '01:02');
    await drain();

    expect(sdkMock.removeVirtualForeground).toHaveBeenCalledTimes(1);
    expect(lastCall(sdkMock.removeVirtualForeground)).toBeGreaterThan(lastCall(sdkMock.setVirtualForeground));
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalledTimes(1);
    // The time now rides the card itself.
    expect(sdkMock.setVideoFilter).toHaveBeenCalled();
    expect(renderedLabels(operations).at(-1)).toBe('01:02');
  });

  it.each([
    ['Timer Only', 'card', true],
    ['the stage', 'stage', true],
    ['Timer Only, flag off', 'card', false],
    ['the stage, flag off', 'stage', false],
  ])('leaves no frozen time behind when the removal is declined on a switch to %s', async (_name, mode, lane) => {
    const { mod } = await speech({ lane });
    let decline;
    sdkMock.removeVirtualBackground.mockImplementationOnce(
      () => new Promise((resolve, reject) => {
        decline = () => reject(Object.assign(new Error('declined'), { code: 10017 }));
      })
    );
    const switched = mod.setOverlayMode(mode, null);
    await drain();
    // The clock keeps running behind Zoom's dialog.
    tick(mod, '01:00');
    await drain();
    decline();
    await switched;
    await drain();

    // The card stayed, but the new mode draws no count-up on this layer: one
    // pushed now would stand still over the video, with nothing to take it off.
    expect(sdkMock.removeVirtualForeground).toHaveBeenCalled();
    expect(lastCall(sdkMock.removeVirtualForeground)).toBeGreaterThan(lastCall(sdkMock.setVirtualForeground));
  });

  /**
   * Hold the next background removal at Zoom's prompt. Resolves the removal on
   * 'allow' and refuses it as Zoom does ('10017') on 'deny'. 'timeout' is nobody
   * answering: the prompt stays open, but the SDK fails the call after 10 s.
   */
  function holdPrompt() {
    const prompt = {};
    sdkMock.removeVirtualBackground.mockImplementationOnce(
      () => new Promise((resolve, reject) => {
        prompt.answer = (answer) => {
          if (answer === 'allow') return resolve({});
          return reject(
            answer === 'timeout'
              ? sdkTimedOut('removeVirtualBackground')
              : Object.assign(new Error('declined'), { code: '10017' })
          );
        };
      })
    );
    return prompt;
  }

  const LANES_AND_ANSWERS = [
    ['Allow, lane on', 'allow', true],
    ["Don't Allow, lane on", 'deny', true],
    ['Allow, lane off', 'allow', false],
    ["Don't Allow, lane off", 'deny', false],
    ['no answer within 10 s, lane on', 'timeout', true],
    ['no answer within 10 s, lane off', 'timeout', false],
  ];

  // 2026-12-23, Zoom for Mac: green came due while Zoom's prompt for a mode
  // switch was open. The switch then put back the card picked at the press, and
  // the video stood on blue until yellow.
  it.each(LANES_AND_ANSWERS)('shows the color that came due during the prompt of a mode switch (%s)', async (_name, answer, lane) => {
    const { mod, reporter } = await speech({ lane });
    const loads = stubImage();
    const prompt = holdPrompt();
    let due = GREEN;
    const cardDue = vi.fn(() => due);
    const switched = mod.setOverlayMode('card', cardDue);
    await drain();

    due = YELLOW;
    tick(mod, '01:00', { url: YELLOW, status: 'yellow' });
    // The Live tab pushes the same color a moment later.
    mod.applyOverlay(YELLOW);
    await drain();
    tick(mod, '01:01');
    await drain();
    // Not asked before the answer: whatever it said would be stale by then.
    expect(cardDue).not.toHaveBeenCalled();

    prompt.answer(answer);
    await switched;
    await drain();

    // Yellow alone, once: no flash of the card that was up at the press.
    expect(loads).toEqual([YELLOW]);
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(1);
    expect(renderedLabels(operations).at(-1)).toBe('01:01');
    expect(sent(reporter, 'card_color_applied')).toEqual([
      expect.objectContaining({ status: 'yellow', overlay_mode: 'card' }),
    ]);
  });

  it.each(LANES_AND_ANSWERS)('brings no card back when the speech ends during the prompt of a mode switch (%s)', async (_name, answer, lane) => {
    const { mod } = await speech({ lane });
    const backgrounds = sdkMock.setVirtualBackground.mock.calls.length;
    const prompt = holdPrompt();
    let due = GREEN;
    const switched = mod.setOverlayMode('card', () => due);
    await drain();

    // FINISH: the label goes, then the card comes off.
    due = null;
    mod.setOverlayTimeLabel(null);
    const finished = mod.removeOverlay({ trigger: 'finish' });
    await drain();
    prompt.answer(answer);
    await Promise.all([switched, finished]);
    await drain();

    expect(sdkMock.setVideoFilter).not.toHaveBeenCalled();
    expect(sdkMock.setVirtualBackground.mock.calls.length).toBe(backgrounds);
    expect(mod.isOverlayActive()).toBe(false);
  });

  // The eraser mid-speech. A color that comes due after the press goes up once
  // the prompt is out of the way, whatever the answer. With the lane off, each
  // second's readout used to push the waiting card out of the queue, and the
  // old card stood until the next color.
  it.each(LANES_AND_ANSWERS)('shows the color that came due during the prompt of the eraser (%s)', async (_name, answer, lane) => {
    const { mod, reporter } = await speech({ lane });
    const prompt = holdPrompt();
    const cleared = mod.clearVideoPipelines({ trigger: 'clear' });
    await drain();
    const card = tick(mod, '01:00', { url: YELLOW, status: 'yellow' });
    // The Live tab pushes the same color a moment later.
    mod.applyOverlay(YELLOW);
    await drain();
    tick(mod, '01:01');
    await drain();
    tick(mod, '01:02');
    await drain();
    expect(sdkMock.setVirtualBackground.mock.calls).toEqual([[{ fileUrl: GREEN }]]);

    prompt.answer(answer);
    await Promise.all([cleared, card]);
    await drain();

    // Yellow, once, with the time as it stands now.
    expect(sdkMock.setVirtualBackground.mock.calls).toEqual([[{ fileUrl: GREEN }], [{ fileUrl: YELLOW }]]);
    expect(renderedLabels(operations).at(-1)).toBe('01:02');
    expect(sent(reporter, 'card_color_applied')).toEqual([
      expect.objectContaining({ status: 'yellow', overlay_mode: 'camera', busy_with: 'removal' }),
    ]);

    // And the count-up goes on from there.
    tick(mod, '01:03');
    await drain();
    expect(renderedLabels(operations).at(-1)).toBe('01:03');
  });

  it.each(LANES_AND_ANSWERS)('puts no card up after the eraser when no color came due (%s)', async (_name, answer, lane) => {
    const { mod } = await speech({ lane });
    const prompt = holdPrompt();
    const cleared = mod.clearVideoPipelines({ trigger: 'clear' });
    await drain();
    tick(mod, '01:00');
    await drain();
    prompt.answer(answer);
    await cleared;
    await drain();

    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
    // Refused or unanswered, the old card is still there, and so is its time.
    expect(mod.isOverlayActive()).toBe(answer !== 'allow');
    if (answer !== 'allow') expect(renderedLabels(operations).at(-1)).toBe('01:00');
  });

  it.each(LANES_AND_ANSWERS)('shows no color that came due after the eraser once the speech is over (%s)', async (_name, answer, lane) => {
    const { mod } = await speech({ lane });
    const prompt = holdPrompt();
    const cleared = mod.clearVideoPipelines({ trigger: 'clear' });
    await drain();
    tick(mod, '01:00', { url: YELLOW, status: 'yellow' });
    tick(mod, '01:01');
    await drain();
    mod.setOverlayTimeLabel(null);
    const finished = mod.removeOverlay({ trigger: 'finish' });
    prompt.answer(answer);
    await Promise.all([cleared, finished]);
    await drain();

    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
    expect(mod.isOverlayActive()).toBe(false);
  });

  it.each([['on', true], ['off', false]])('keeps a readout hidden that was hidden while a card waited (lane %s)', async (_name, lane) => {
    const { mod } = await speech({ lane });
    const prompt = holdPrompt();
    const cleared = mod.clearVideoPipelines({ trigger: 'clear' });
    await drain();
    tick(mod, '01:00', { url: YELLOW, status: 'yellow' });
    mod.setOverlayTimeVisible(false);
    await drain();
    const pushes = sdkMock.setVirtualForeground.mock.calls.length;
    prompt.answer('deny');
    await cleared;
    await drain();
    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ fileUrl: YELLOW });
    expect(sdkMock.setVirtualForeground.mock.calls.length).toBe(pushes);

    mod.setOverlayTimeVisible(true);
    await drain();
    expect(renderedLabels(operations).at(-1)).toBe('01:00');
  });

  it('never drops a card change that is waiting behind a slow readout with the lane off', async () => {
    const { mod } = await speech({ lane: false });
    const readout = hold(sdkMock.setVirtualForeground);
    tick(mod, '01:00');
    await drain();
    expect(readout.started).toBe(true);
    const toYellow = tick(mod, '01:01', { url: YELLOW, status: 'yellow' });
    await drain();
    tick(mod, '01:02');
    await drain();
    readout.release();
    await toYellow;
    await drain();

    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ fileUrl: YELLOW });
    expect(renderedLabels(operations).at(-1)).toBe('01:02');
  });

  // Pressed away and straight back while Zoom's prompt is open. The way back
  // used to be ignored, because the old mode was still the current one, and the
  // first press then won: the video in Timer Only, the panel on Timer + Camera.
  const AWAY_AND_BACK = ['card', 'stage'].flatMap((mode) =>
    LANES_AND_ANSWERS.map(([name, answer, lane]) => [`${mode}, ${name}`, mode, answer, lane])
  );

  it.each(AWAY_AND_BACK)('stays in Timer + Camera when the mode is switched away and back during the prompt (%s)', async (_name, away, answer, lane) => {
    const { mod, reporter } = await speech({ lane });
    const prompt = holdPrompt();
    let due = GREEN;
    const cardDue = () => due;
    const left = mod.setOverlayMode(away, cardDue);
    // The Live tab pushes the color again whenever the mode changes.
    if (away === 'card') mod.applyOverlay(due);
    await drain();
    tick(mod, '01:00');
    const back = mod.setOverlayMode('camera', cardDue);
    mod.applyOverlay(due);
    await drain();
    due = YELLOW;
    const card = tick(mod, '01:01', { url: YELLOW, status: 'yellow' });
    mod.applyOverlay(YELLOW);
    await drain();
    tick(mod, '01:02');
    await drain();

    prompt.answer(answer);
    await Promise.all([left, back, card]);
    await drain();

    expect(mod.getOverlayMode()).toBe('camera');
    expect(sdkMock.removeVirtualBackground).toHaveBeenCalledTimes(1);
    // Never the other mode's card, not even for a moment.
    expect(sdkMock.setVideoFilter).not.toHaveBeenCalled();
    expect(sdkMock.setVirtualBackground.mock.calls).toEqual([[{ fileUrl: GREEN }], [{ fileUrl: YELLOW }]]);
    expect(renderedLabels(operations).at(-1)).toBe('01:02');
    expect(sent(reporter, 'card_color_applied')).toEqual([
      expect.objectContaining({ status: 'yellow', overlay_mode: 'camera' }),
    ]);

    await tick(mod, '01:03', { url: RED, status: 'red' });
    await drain();
    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ fileUrl: RED });
    expect(renderedLabels(operations).at(-1)).toBe('01:03');
  });

  it.each(AWAY_AND_BACK)('has the same card up after away and back when no color came due (%s)', async (_name, away, answer, lane) => {
    const { mod } = await speech({ lane });
    const prompt = holdPrompt();
    const left = mod.setOverlayMode(away, () => GREEN);
    await drain();
    const back = mod.setOverlayMode('camera', () => GREEN);
    tick(mod, '01:00');
    await drain();
    prompt.answer(answer);
    await Promise.all([left, back]);
    await drain();

    expect(mod.getOverlayMode()).toBe('camera');
    expect(sdkMock.setVideoFilter).not.toHaveBeenCalled();
    expect(sdkMock.setVirtualBackground).toHaveBeenLastCalledWith({ fileUrl: GREEN });
    expect(lastCall(sdkMock.setVirtualBackground)).toBeGreaterThan(lastCall(sdkMock.removeVirtualBackground));
    expect(renderedLabels(operations).at(-1)).toBe('01:00');
  });

  it.each(AWAY_AND_BACK)('brings no card back when the speech ends after away and back (%s)', async (_name, away, answer, lane) => {
    const { mod } = await speech({ lane });
    const prompt = holdPrompt();
    let due = GREEN;
    const left = mod.setOverlayMode(away, () => due);
    await drain();
    const back = mod.setOverlayMode('camera', () => due);
    await drain();
    due = null;
    mod.setOverlayTimeLabel(null);
    const finished = mod.removeOverlay({ trigger: 'finish' });
    prompt.answer(answer);
    await Promise.all([left, back, finished]);
    await drain();

    expect(mod.getOverlayMode()).toBe('camera');
    expect(sdkMock.setVideoFilter).not.toHaveBeenCalled();
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
    expect(mod.isOverlayActive()).toBe(false);
  });

  it.each(LANES_AND_ANSWERS)('ends in the mode pressed last: away, back and away again (%s)', async (_name, answer, lane) => {
    const { mod } = await speech({ lane });
    const prompt = holdPrompt();
    const presses = [];
    for (const mode of ['card', 'camera', 'card']) {
      presses.push(mod.setOverlayMode(mode, () => GREEN));
      await drain();
    }
    prompt.answer(answer);
    await Promise.all(presses);
    await drain();
    tick(mod, '01:00');
    await drain();

    expect(mod.getOverlayMode()).toBe('card');
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
    expect(sdkMock.setVideoFilter).toHaveBeenCalled();
    expect(renderedLabels(operations).at(-1)).toBe('01:00');
  });

  it.each(LANES_AND_ANSWERS)('ends on the stage when it was pressed after Timer Only (%s)', async (_name, answer, lane) => {
    const { mod } = await speech({ lane });
    const prompt = holdPrompt();
    const toCard = mod.setOverlayMode('card', () => GREEN);
    await drain();
    const toStage = mod.setOverlayMode('stage', () => GREEN);
    await drain();
    prompt.answer(answer);
    await Promise.all([toCard, toStage]);
    await drain();

    expect(mod.getOverlayMode()).toBe('stage');
    expect(sdkMock.setVideoFilter).not.toHaveBeenCalled();
    expect(sdkMock.setVirtualBackground).toHaveBeenCalledTimes(1);
  });

  it.each([['on', true], ['off', false]])('stays on the stage when it is left and entered again while its share stops (lane %s)', async (_name, lane) => {
    sdkMock.shareApp.mockResolvedValue({});
    const { mod } = await speech({ lane });
    await mod.setOverlayMode('stage', null);
    await mod.setAppShare(true);
    const stop = hold(sdkMock.shareApp);
    const left = mod.setOverlayMode('card', () => GREEN);
    await drain();
    expect(stop.started).toBe(true);
    const back = mod.setOverlayMode('stage', () => GREEN);
    await drain();
    stop.release();
    await Promise.all([left, back]);
    await drain();

    expect(mod.getOverlayMode()).toBe('stage');
    expect(sdkMock.setVideoFilter).not.toHaveBeenCalled();
  });

  it.each([['on', true], ['off', false]])('ends the share of a stage left again during its prompt (lane %s)', async (_name, lane) => {
    sdkMock.shareApp.mockResolvedValue({});
    const { mod } = await speech({ lane });
    const prompt = holdPrompt();
    const toStage = mod.setOverlayMode('stage', null);
    await drain();
    // The stage is on screen while the prompt is open, Share button and all.
    await mod.setAppShare(true);
    const back = mod.setOverlayMode('camera', () => GREEN);
    await drain();
    prompt.answer('allow');
    await Promise.all([toStage, back]);
    await drain();

    expect(mod.isAppShareActive()).toBe(false);
    expect(mod.getOverlayMode()).toBe('camera');
  });

  it.each([
    ['the color due by then, lane on', YELLOW, true],
    ['the color due by then, lane off', YELLOW, false],
    ['nothing once the speech is over, lane on', null, true],
    ['nothing once the speech is over, lane off', null, false],
  ])('leaves the stage for %s', async (_name, dueAfter, lane) => {
    sdkMock.shareApp.mockResolvedValue({});
    const { mod } = await speech({ lane });
    await mod.setOverlayMode('stage', null);
    await mod.setAppShare(true);
    const loads = stubImage();
    const stop = hold(sdkMock.shareApp);
    let due = GREEN;
    const switched = mod.setOverlayMode('card', () => due);
    await drain();
    expect(stop.started).toBe(true);

    // The stage draws its own color, so a push while the share is stopping
    // reaches no video: only the switch itself can bring the card up.
    due = dueAfter;
    if (dueAfter) tick(mod, '01:00', { url: YELLOW, status: 'yellow' });
    else mod.setOverlayTimeLabel(null);
    await drain();
    stop.release();
    await switched;
    await drain();

    expect(loads).toEqual(dueAfter ? [YELLOW] : []);
    expect(sdkMock.setVideoFilter).toHaveBeenCalledTimes(dueAfter ? 1 : 0);
  });

  it('lands a band color after the readout push already on its way', async () => {
    // Over a video background the foreground carries the color band itself,
    // so the two foreground pushes must not overtake each other.
    const { mod, reporter } = await speech({
      before: () => {
        sdkMock.getCurrentVirtualBackground = vi.fn().mockResolvedValue({
          currentBackground: { id: 'vb-9', name: 'beach-loop.mp4' },
          currentBackgroundSetting: 'video',
        });
      },
    });
    expect(sdkMock.setVirtualBackground).not.toHaveBeenCalled();
    const push = hold(sdkMock.setVirtualForeground);
    tick(mod, '01:00');
    await drain();
    expect(push.started).toBe(true);

    const card = mod.applyOverlay(YELLOW, thresholdMeta('yellow'));
    // Long enough for the card image to load and the band to be ready.
    await drain();
    await drain();
    const pushes = sdkMock.setVirtualForeground.mock.calls.length;
    clock += 250;
    push.release();
    await card;
    await drain();

    expect(sdkMock.setVirtualForeground.mock.calls.length).toBe(pushes + 1);
    expect(sent(reporter, 'card_color_applied')[0]).toMatchObject({ pipeline: 'band', fg_wait_ms: 250 });
  });

  it('moves the readout for a new camera size on the lane too', async () => {
    const { mod } = await speech();
    const yellow = hold(sdkMock.setVirtualBackground);
    tick(mod, '01:00', { url: YELLOW, status: 'yellow' });
    await drain();
    const pushes = sdkMock.setVirtualForeground.mock.calls.length;

    mod.handleMyMediaChange({ media: { video: { width: 1920, height: 1080 } } });
    await drain();

    expect(sdkMock.setVirtualForeground.mock.calls.length).toBe(pushes + 1);
    yellow.release();
  });

  // The colour benchmark (utils/colorBench.js) compares the lane on and off in
  // one session, and reads each change's timings as it settles.
  it("runs with the lane on or off whatever the flag says while the bench overrides it", async () => {
    const { mod, reporter } = await speech({ lane: false });
    mod.setReadoutLaneOverride(true);
    const pushedBefore = renderedLabels(operations).length;
    const yellow = hold(sdkMock.setVirtualBackground);

    const card = tick(mod, '01:00', { url: YELLOW, status: 'yellow' });
    await drain();
    tick(mod, '01:01');
    await drain();
    // On its own lane, as with the flag on.
    expect(renderedLabels(operations).slice(pushedBefore)).toEqual(['01:00', '01:01']);
    yellow.release();
    await card;
    await drain();

    mod.setReadoutLaneOverride(null);
    await tick(mod, '01:02', { url: RED, status: 'red' });
    await drain();
    expect(sent(reporter, 'card_color_applied').map((e) => e.readout_lane)).toEqual([true, false]);
  });

  it('tells a timing listener what it tells the reporter, until it stops listening', async () => {
    const { mod, reporter } = await speech();
    const listener = vi.fn();
    const stop = mod.addOverlayTimingListener(listener);

    await tick(mod, '01:00', { url: YELLOW, status: 'yellow' });
    await drain();
    expect(listener).toHaveBeenCalledWith('card_color_applied', expect.objectContaining({ status: 'yellow' }));
    expect(listener.mock.calls[0][1]).toBe(sent(reporter, 'card_color_applied')[0]);

    // With no reporter wired, the listener still hears it.
    mod.setOverlayTimingReporter(null);
    await tick(mod, '01:01', { url: RED, status: 'red' });
    await drain();
    expect(listener.mock.calls.map(([, p]) => p.status)).toEqual(['yellow', 'red']);

    stop();
    await tick(mod, '01:02', { url: GREEN, status: 'green' });
    await drain();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('inviting everyone into the app (#197)', () => {
  // The client's error for an answered call: what @zoom/appssdk's ZoomApiError carries.
  const zoomError = (code, message = 'The user denied the request') =>
    Object.assign(new Error(message), { code, requestId: 'js-call-7' });
  // What the SDK rejects with when its own timer runs out: a plain Error.
  const sdkTimeout = () => new Error('sendAppInvitationToAllParticipants took longer than 120000ms to respond.\n requestId: js-call-7');
  const inviteCalls = () => sdkMock.callZoomApi.mock.calls.filter(([api]) => api === 'sendAppInvitationToAllParticipants');

  beforeEach(() => {
    stubCanvas();
    sdkMock.config.mockResolvedValue({});
    // The real SDK defines the wrapper; its presence is what isApiAvailable reads.
    sdkMock.sendAppInvitationToAllParticipants = vi.fn(async () => ({ invitationUUID: 'wrapper' }));
  });

  afterEach(() => {
    delete sdkMock.sendAppInvitationToAllParticipants;
  });

  it('gives Zoom two minutes to answer, not the wrapper\'s 10 s, and reports it sent', async () => {
    sdkMock.callZoomApi.mockResolvedValue({ invitationUUID: 'inv-1' });
    const { inviteAllParticipants, INVITE_TIMEOUT_MS } = await loadModule();

    expect(await inviteAllParticipants()).toEqual({ status: 'sent' });

    expect(INVITE_TIMEOUT_MS).toBe(120_000);
    expect(inviteCalls()).toEqual([['sendAppInvitationToAllParticipants', undefined, INVITE_TIMEOUT_MS]]);
    // The wrapper would give up after 10 s and drop a later Allow.
    expect(sdkMock.sendAppInvitationToAllParticipants).not.toHaveBeenCalled();
  });

  it('reports Zoom\'s error code, never its message, when Zoom answers with an error', async () => {
    sdkMock.callZoomApi.mockRejectedValue(zoomError(10233));
    const { inviteAllParticipants } = await loadModule();

    expect(await inviteAllParticipants()).toEqual({ status: 'failed', code: '10233' });
  });

  it('says "none" for an error with no code, and "other" for a code that is not a short token', async () => {
    const { inviteAllParticipants } = await loadModule();

    sdkMock.callZoomApi.mockRejectedValueOnce(zoomError(undefined));
    expect(await inviteAllParticipants()).toEqual({ status: 'failed', code: 'none' });

    sdkMock.callZoomApi.mockRejectedValueOnce(zoomError('see https://zoom.us/x?user=someone@example.com'));
    expect(await inviteAllParticipants()).toEqual({ status: 'failed', code: 'other' });

    sdkMock.callZoomApi.mockRejectedValueOnce(new Error('bridge gone'));
    expect(await inviteAllParticipants()).toEqual({ status: 'failed', code: 'none' });
  });

  it('tells a timeout apart from a refusal', async () => {
    sdkMock.callZoomApi.mockRejectedValue(sdkTimeout());
    const { inviteAllParticipants } = await loadModule();

    expect(await inviteAllParticipants()).toEqual({ status: 'timeout' });
  });

  it('is unavailable, without asking Zoom, when the client did not grant it', async () => {
    sdkMock.config.mockResolvedValue({ unsupportedApis: ['sendAppInvitationToAllParticipants'] });
    const { inviteAllParticipants } = await loadModule();

    expect(await inviteAllParticipants()).toEqual({ status: 'unavailable' });
    expect(inviteCalls()).toEqual([]);
  });
});
