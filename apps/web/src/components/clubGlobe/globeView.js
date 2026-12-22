/**
 * The moving half of the club globe: paints it, turns it, and answers the
 * pointer. It owns the frame loop, which runs only while something moves and
 * the globe is on screen, so a paused globe costs nothing.
 *
 * ClubGlobe.jsx owns the labels' content and says what is open; this moves the
 * label elements every frame without a React render.
 */
import { LABEL_POP, busiestLongitude, countTurns, landVectors, markerAt, markersIn, placeLabels, rotation, smoothstep, turn } from './globe.js';
import { LAND_BITS } from './landDots.js';

/** The globe's radius as a part of the square stage it sits in. */
export const RADIUS = 0.42;

const TILT = 16;
const START_LON = 15; // West Africa, with the Americas next.
const SPEED = 8; // degrees a second: a full turn in 45 s
const FRAME_MS = 1000 / 30; // when it turns by itself: a pixel or so a frame
const MAX_FLICK = 140;
const RESUME_AFTER_MS = 2500;
const DRAG_PX = 6;
// Fingers get 28 px around a marker, a target of 56; a mouse gets 22.
const REACH = { mouse: 22, touch: 28 };
const LAND_SHADES = 5;

const INK = '87, 83, 78';
const PIN = '#059669';
const GROUP = '#047857';

const wrap = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

/**
 * @param {Object} parts
 * @param {HTMLElement} parts.stage - the square that takes the pointer
 * @param {HTMLCanvasElement} parts.canvas
 * @param {(id: string) => HTMLElement|undefined} parts.labelOf
 * @param {(open: {id: string, by: 'hover'|'tap'}|null) => void} parts.onOpen
 * @param {(action: string) => void} parts.onInteract
 * @param {(clubs: Object[]) => void} parts.onShown - clubs named on screen just now
 * @returns {{update: (state: Object) => void, destroy: () => void}|null} null
 *   when this browser can't draw on a canvas
 */
export function createGlobeView({ stage, canvas, labelOf, onOpen, onInteract, onShown }) {
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return null;

  const land = landVectors(LAND_BITS);
  const dots = new Float32Array(land.length);
  // What React decides: { size, clusters, open, held, still }.
  let state = { size: 0, clusters: [], open: null, held: false, still: false };
  let density = 0;
  let sizes = new Map();
  let markers = [];
  let placed = new Map();
  const had = new Map(); // seconds each label has been on screen
  let lon = START_LON;
  let speed = 0; // degrees a second, eastwards like the Earth: places move right
  let frame = 0;
  let last = 0;
  let onScreen = false;
  let over = false;
  let drag = null;
  let resumeAt = 0;
  let resumeTimer;

  const turning = (now) => !state.held && !state.still && !over && !drag && !state.open && now >= resumeAt;

  function wake() {
    if (!frame && onScreen && !document.hidden && state.size) frame = requestAnimationFrame(tick);
  }

  function tick(now) {
    frame = 0;
    // A slow turn looks the same at half the frames. A hand on it gets them all.
    if (last && turning(now) && Math.abs(speed) <= SPEED && now - last < FRAME_MS - 3) {
      wake();
      return;
    }
    const dt = last ? Math.min(now - last, 64) / 1000 : 0;
    const goal = turning(now) ? SPEED : 0;
    if (!drag) {
      const ease = Math.abs(speed) > SPEED * 1.5 ? 0.5 : 0.2;
      speed += (goal - speed) * (1 - Math.exp(-dt / ease));
      if (!goal && Math.abs(speed) < 0.2) speed = 0;
      lon = wrap(lon - speed * dt);
    }
    paint();
    countTurns(had, markers, placed, dt);
    if (goal || (speed && !drag)) {
      last = now;
      wake();
    } else {
      last = 0;
    }
  }

  function paint() {
    const { size, clusters, open } = state;
    const center = size / 2;
    const radius = size * RADIUS;
    const view = { lon, tilt: TILT };
    ctx.clearRect(0, 0, size, size);
    paintLand(rotation(view), center, radius);
    markers = markersIn(clusters, view, { radius, center });
    // The nearest to the viewer goes on top.
    for (const marker of [...markers].sort((a, b) => a.z - b.z)) if (marker.z > 0) paintMarker(marker, marker.cluster.id === open?.id);
    ctx.globalAlpha = 1;
    paintLabels(size, open?.id ?? null);
  }

  function paintLand(spin, center, radius) {
    for (let i = 0; i < land.length; i += 3) {
      const [x, y, z] = turn([land[i], land[i + 1], land[i + 2]], spin);
      dots[i] = center + x * radius;
      dots[i + 1] = center - y * radius;
      dots[i + 2] = z;
    }
    // Squares: at this size they read as dots, and cost a phone a third less
    // than circles. Shade by shade, because changing the colour costs too.
    for (let shade = 0; shade < LAND_SHADES; shade += 1) {
      const from = shade / LAND_SHADES;
      ctx.fillStyle = `rgba(${INK}, ${0.18 + 0.13 * shade})`;
      for (let i = 0; i < dots.length; i += 3) {
        const z = dots[i + 2];
        if (z <= from || z > from + 1 / LAND_SHADES || z <= 0.02) continue;
        const side = radius * 0.0115 * (0.55 + 0.45 * z);
        ctx.fillRect(dots[i] - side / 2, dots[i + 1] - side / 2, side, side);
      }
    }
  }

  function paintMarker({ cluster, x, y, z, pop, footX, footY }, isOpen) {
    const count = cluster.clubs.length;
    const grown = isOpen ? 1 : pop;
    const r = count > 1 ? 8 + 4 * grown : 3 + 4 * grown;
    ctx.globalAlpha = smoothstep(0, 0.3, z);
    if (grown > 0.05) {
      ctx.beginPath();
      ctx.moveTo(footX, footY);
      ctx.lineTo(x, y);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = GROUP;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(x, y, r + 5 * grown, 0, Math.PI * 2);
    ctx.fillStyle = isOpen ? 'rgba(16, 185, 129, 0.35)' : 'rgba(16, 185, 129, 0.2)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = count > 1 ? GROUP : PIN;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    if (count > 1) {
      ctx.fillStyle = '#fff';
      ctx.font = `600 ${Math.round(r * 1.15)}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(count), x, y + 0.5);
    }
  }

  function paintLabels(size, openId) {
    placed = placeLabels(markers, {
      width: size,
      limit: size < 440 ? 2 : 3,
      sizeOf: (id) => sizes.get(id) ?? { width: 0, height: 0 },
      openId,
      shown: placed,
      had,
    });
    for (const { cluster, x, y, pop } of markers) {
      const label = labelOf(cluster.id);
      if (!label) continue;
      const spot = placed.get(cluster.id);
      label.style.opacity = spot ? '1' : '0';
      if (!spot) continue;
      const scale = cluster.id === openId || state.still ? 1 : 0.8 + 0.2 * smoothstep(LABEL_POP, 0.9, pop);
      label.style.transformOrigin = `${x - spot.left}px ${y - spot.top}px`;
      label.style.transform = `translate(${spot.left}px, ${spot.top}px) scale(${scale})`;
      label.style.zIndex = cluster.id === openId ? '1' : '';
      // A closed group's label counts its clubs but names none of them.
      if (cluster.clubs.length === 1 || cluster.id === openId) onShown(cluster.clubs);
    }
  }

  const pointAt = (event) => {
    const box = stage.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };

  const inOpenLabel = (x, y) => {
    const spot = state.open && placed.get(state.open.id);
    const size = spot && sizes.get(state.open.id);
    return Boolean(size) && x >= spot.left && x <= spot.left + size.width && y >= spot.top && y <= spot.top + size.height;
  };

  function onDown(event) {
    if (!event.isPrimary || event.button !== 0) return;
    // From here on, so letting go outside the globe is heard too.
    stage.setPointerCapture?.(event.pointerId);
    drag = { startX: event.clientX, startY: event.clientY, x: event.clientX, at: event.timeStamp, speed: 0, moved: false };
  }

  function onMove(event) {
    if (!event.isPrimary) return;
    if (drag) onDrag(event);
    else if (event.pointerType === 'mouse') onHover(event);
  }

  function onDrag(event) {
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_PX) return;
      drag.moved = true;
      drag.x = event.clientX;
      drag.at = event.timeStamp;
      speed = 0;
      onOpen(null);
      onInteract('drag');
    }
    const degrees = ((event.clientX - drag.x) / (state.size * RADIUS)) * (180 / Math.PI);
    const seconds = Math.max(event.timeStamp - drag.at, 8) / 1000;
    drag.speed = drag.speed * 0.4 + (degrees / seconds) * 0.6;
    drag.x = event.clientX;
    drag.at = event.timeStamp;
    lon = wrap(lon - degrees);
    wake();
  }

  function onHover(event) {
    over = true;
    const [x, y] = pointAt(event);
    const id = markerAt(markers, x, y, REACH.mouse)?.cluster.id ?? null;
    if (id && id !== state.open?.id) {
      onOpen({ id, by: 'hover' });
      onInteract('marker_hover');
    } else if (!id && state.open?.by === 'hover' && !inOpenLabel(x, y)) {
      onOpen(null);
    }
  }

  function onUp(event) {
    if (!event.isPrimary || !drag) return;
    const { moved, speed: flick, at } = drag;
    drag = null;
    if (moved) {
      // Let go while still moving, and the globe keeps some of it.
      const kept = !state.still && event.timeStamp - at < 60;
      speed = kept ? Math.min(Math.max(flick, -MAX_FLICK), MAX_FLICK) : 0;
      rest();
      return;
    }
    const [x, y] = pointAt(event);
    if (inOpenLabel(x, y)) return;
    const marker = markerAt(markers, x, y, event.pointerType === 'mouse' ? REACH.mouse : REACH.touch);
    const again = marker && state.open?.by === 'tap' && state.open.id === marker.cluster.id;
    onOpen(marker && !again ? { id: marker.cluster.id, by: 'tap' } : null);
    if (marker && !again) onInteract(marker.cluster.clubs.length > 1 ? 'cluster_expand' : 'marker_tap');
    rest();
  }

  // The browser took the gesture (a finger scrolling the page), so it was no drag.
  function onCancel() {
    if (!drag) return;
    drag = null;
    rest();
  }

  function onLeave(event) {
    if (event.pointerType !== 'mouse') return;
    over = false;
    if (state.open?.by === 'hover') onOpen(null);
    wake();
  }

  /** Stay still for a moment after a hand on the globe, then turn again. */
  function rest() {
    resumeAt = performance.now() + RESUME_AFTER_MS;
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(wake, RESUME_AFTER_MS + 20);
    wake();
  }

  /** Give the canvas a pixel for each of the screen's, up to two each way. */
  function sharpen() {
    const wanted = Math.min(window.devicePixelRatio || 1, 2);
    const pixels = Math.round(state.size * wanted);
    if (wanted === density && canvas.width === pixels) return;
    density = wanted;
    canvas.width = pixels;
    canvas.height = pixels;
    ctx.setTransform(density, 0, 0, density, 0, 0);
    wake();
  }

  const listeners = { pointerdown: onDown, pointermove: onMove, pointerup: onUp, pointercancel: onCancel, pointerleave: onLeave };
  for (const [type, listener] of Object.entries(listeners)) stage.addEventListener(type, listener);
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('resize', sharpen); // zooming the page fires it too
  const watcher = new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    // Coming back to a globe that is still held open by a tap would look stuck.
    if (!onScreen && state.open) onOpen(null);
    wake();
  });
  watcher.observe(stage);

  return {
    update(next) {
      const stilled = next.still && !state.still;
      state = next;
      sharpen();
      if (stilled) {
        lon = busiestLongitude(next.clusters, TILT);
        speed = 0;
      }
      sizes = new Map(
        next.clusters.map(({ id }) => {
          const label = labelOf(id);
          return [id, { width: label?.offsetWidth ?? 0, height: label?.offsetHeight ?? 0 }];
        }),
      );
      wake();
    },
    destroy() {
      cancelAnimationFrame(frame);
      clearTimeout(resumeTimer);
      watcher.disconnect();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('resize', sharpen);
      for (const [type, listener] of Object.entries(listeners)) stage.removeEventListener(type, listener);
    },
  };
}
