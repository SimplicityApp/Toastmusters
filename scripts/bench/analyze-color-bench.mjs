#!/usr/bin/env node
// node scripts/bench/analyze-color-bench.mjs <capture.jsonl> [--records <bench.json>] [--title "…"] [--out <report.md>]
//
// Turns a colour benchmark capture (bench-capture.mjs on the Mac, b.sh burst on
// machine B) into delays: how long each colour change and readout update took
// to show on the video. --records adds the app's own numbers per change, from
// the bench panel (window.__colorBench, or color_bench_run's properties), and
// times the delays from the app's send instead of the panel's swatch.
// Writes <capture>.analysis.json and prints (or --out writes) a markdown report.
import { readFileSync, writeFileSync } from 'node:fs';
import { analyzeCapture, formatAnalysis, parseCapture } from './colorBenchAnalysis.mjs';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const file = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!file) {
  console.error('usage: analyze-color-bench.mjs <capture.jsonl> [--records bench.json] [--title text] [--out report.md]');
  process.exit(1);
}

const { meta, frames } = parseCapture(readFileSync(file, 'utf8'));
let records = null;
if (opt('records')) {
  const raw = JSON.parse(readFileSync(opt('records'), 'utf8'));
  records = Array.isArray(raw) ? raw : raw.records ?? raw.properties?.records ?? null;
}
const analysis = analyzeCapture(frames, { records });
writeFileSync(file.replace(/\.jsonl?$/, '') + '.analysis.json', `${JSON.stringify({ meta, ...analysis }, null, 2)}\n`);
const report = formatAnalysis(analysis, { title: opt('title') ?? `Colour benchmark (${meta?.source ?? 'capture'})`, records });
if (opt('out')) writeFileSync(opt('out'), `${report}\n`);
console.log(report);
