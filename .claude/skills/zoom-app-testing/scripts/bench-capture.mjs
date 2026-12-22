#!/usr/bin/env node
// bench-capture.mjs --swatch x,y,w,h --video x,y,w,h [--label x,y,w,h --readout x,y,w,h]
//                   --secs N [--fps 30] --out <capture.jsonl>
//
// Records the colour benchmark from the Mac's screen (references/bench.md).
// Regions are in screen points, as to-pt.sh gives them:
//   swatch  - the bench panel's colour swatch
//   video   - a patch of card background on the self-view (no person in it)
//   label   - the bench panel's readout digits
//   readout - the readout digits on the video
// Writes one JSON line per frame: {t, swatch:[r,g,b], video:[r,g,b], ld, rd},
// t from the capture clock (ms), ld/rd how much the two readouts' digits changed
// since the previous frame: the mean change in "whiteness", max(0, min(r,g,b) -
// 160), which the white digits have and no card colour reaches, so a card
// change behind the readout doesn't count as a readout update. Analyse with scripts/bench/analyze-color-bench.mjs.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const region = (name) => {
  const v = opt(name);
  if (!v) return null;
  const [x, y, w, h] = v.split(',').map(Number);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) throw new Error(`--${name} wants x,y,w,h in points`);
  return { x, y, w, h };
};

const regions = { swatch: region('swatch'), video: region('video'), label: region('label'), readout: region('readout') };
const secs = Number(opt('secs', '60'));
const fps = Number(opt('fps', '30'));
const out = opt('out');
if (!regions.swatch || !regions.video || !out) {
  console.error('usage: bench-capture.mjs --swatch x,y,w,h --video x,y,w,h [--label x,y,w,h --readout x,y,w,h] --secs N [--fps 30] --out file.jsonl');
  process.exit(1);
}
if (!!regions.label !== !!regions.readout) {
  console.error('--label and --readout go together');
  process.exit(1);
}

// ffmpeg's own stderr, whatever its exit code (-list_devices always "fails").
const ffmpegStderr = (argv) => String(spawnSync('ffmpeg', argv, { encoding: 'utf8' }).stderr ?? '');

// AVFoundation lists the screens after the cameras; take "Capture screen 0".
function screenDevice() {
  const listing = ffmpegStderr(['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', '']);
  const m = listing.match(/\[(\d+)\] Capture screen 0/);
  if (!m) throw new Error('no "Capture screen 0" in ffmpeg -list_devices; Screen Recording permission?');
  return m[1];
}

// Pixels per point: the capture is in pixels, the regions in points.
function screenScale(device) {
  const probe = ffmpegStderr(['-hide_banner', '-f', 'avfoundation', '-capture_cursor', '0', '-i', `${device}:none`, '-frames:v', '1', '-f', 'null', '-']);
  const px = probe.match(/Video: .*?, (\d{3,5})x(\d{3,5})/);
  const bounds = execFileSync('osascript', ['-e', 'tell application "Finder" to get bounds of window of desktop'], { encoding: 'utf8' })
    .split(',').map((v) => Number(v.trim()));
  if (!px || !(bounds[2] > 0)) throw new Error(`could not read the screen size: ${probe.slice(-300)}`);
  return { scale: Number(px[1]) / bounds[2], width: Number(px[1]), height: Number(px[2]) };
}

const even = (v) => Math.max(0, Math.round(v / 2) * 2);
const device = screenDevice();
const screen = screenScale(device);

// Each region becomes a small tile, side by side in one frame: colour regions
// 8 wide (only their mean matters), readouts 96x32 whiteness signatures, fine
// enough that thin digits stay white after the shrink.
const TILE_H = 32;
const tiles = [
  ['swatch', 8], ['video', 8],
  ...(regions.label ? [['label', 96], ['readout', 96]] : []),
];
const totalW = tiles.reduce((sum, [, w]) => sum + w, 0);
const parts = [`[0:v]split=${tiles.length}${tiles.map((_, i) => `[s${i}]`).join('')}`];
tiles.forEach(([name, w], i) => {
  const r = regions[name];
  const cw = Math.min(even(r.w * screen.scale), screen.width);
  const ch = Math.min(even(r.h * screen.scale), screen.height);
  parts.push(`[s${i}]crop=${cw}:${ch}:${even(r.x * screen.scale)}:${even(r.y * screen.scale)},scale=${w}:${TILE_H}:flags=area[t${i}]`);
});
parts.push(`${tiles.map((_, i) => `[t${i}]`).join('')}hstack=inputs=${tiles.length},format=rgb24,showinfo[out]`);

const ff = spawn('ffmpeg', [
  '-hide_banner', '-loglevel', 'info',
  '-f', 'avfoundation', '-capture_cursor', '0', '-framerate', String(fps), '-i', `${device}:none`,
  '-t', String(secs),
  '-filter_complex', parts.join(';'),
  '-map', '[out]', '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1',
], { stdio: ['pipe', 'pipe', 'pipe'] });

const sink = createWriteStream(out);
sink.write(`${JSON.stringify({ meta: { source: 'mac', regions, scale: screen.scale, fps, secs, startedAt: Date.now() } })}\n`);

const frameBytes = totalW * TILE_H * 3;
const times = new Map();
const pendingFrames = new Map();
let nextFrame = 0;
let nextWrite = 0;
let carry = Buffer.alloc(0);
let prevGrey = {};
let written = 0;

function tileStats(frame, offset, w) {
  let r = 0, g = 0, b = 0;
  const grey = new Float32Array(w * TILE_H);
  for (let y = 0; y < TILE_H; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * totalW + offset + x) * 3;
      r += frame[i]; g += frame[i + 1]; b += frame[i + 2];
      grey[y * w + x] = Math.max(0, Math.min(frame[i], frame[i + 1], frame[i + 2]) - 160);
    }
  }
  const n = w * TILE_H;
  return { mean: [Math.round(r / n), Math.round(g / n), Math.round(b / n)], grey };
}

function diff(name, grey) {
  const prev = prevGrey[name];
  prevGrey[name] = grey;
  if (!prev) return null;
  let sum = 0;
  for (let i = 0; i < grey.length; i += 1) sum += Math.abs(grey[i] - prev[i]);
  return Math.round((sum / grey.length) * 100) / 100;
}

function flush() {
  while (pendingFrames.has(nextWrite) && times.has(nextWrite)) {
    const frame = pendingFrames.get(nextWrite);
    const row = { t: Math.round(times.get(nextWrite) * 100000) / 100 };
    let offset = 0;
    for (const [name, w] of tiles) {
      const s = tileStats(frame, offset, w);
      if (name === 'swatch' || name === 'video') row[name] = s.mean;
      else row[name === 'label' ? 'ld' : 'rd'] = diff(name, s.grey);
      offset += w;
    }
    sink.write(`${JSON.stringify(row)}\n`);
    pendingFrames.delete(nextWrite);
    times.delete(nextWrite);
    nextWrite += 1;
    written += 1;
  }
}

ff.stdout.on('data', (chunk) => {
  carry = carry.length ? Buffer.concat([carry, chunk]) : chunk;
  while (carry.length >= frameBytes) {
    pendingFrames.set(nextFrame, carry.subarray(0, frameBytes));
    carry = carry.subarray(frameBytes);
    nextFrame += 1;
  }
  flush();
});

let errTail = '';
ff.stderr.setEncoding('utf8');
ff.stderr.on('data', (text) => {
  errTail = (errTail + text).slice(-4000);
  for (const m of text.matchAll(/n:\s*(\d+)\s+pts:\s*\d+\s+pts_time:([\d.]+)/g)) times.set(Number(m[1]), Number(m[2]));
  flush();
});

const stop = () => ff.stdin.write('q');
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

ff.on('close', (code) => {
  flush();
  sink.end(() => {
    console.log(`captured ${written} frames in ${secs} s to ${out}${code ? ` (ffmpeg exit ${code})` : ''}`);
    if (code && written === 0) console.error(errTail);
    process.exit(code && written === 0 ? 1 : 0);
  });
});
