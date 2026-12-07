#!/usr/bin/env node
// b-cdp.mjs <port[,port…]> targets | eval <expression> [--match <text in the page URL>]
// Zoom's webviews on machine B over the tunnelled DevTools ports (b.sh targets / b.sh js):
// Zoom runs one WebView2 browser for its own pages and one for apps in a meeting.
// Evaluates in the first page or frame whose URL contains --match (default "zoom.timer", the
// Zoom host of dev and prod) and prints the value (JSON for objects). Exit 4: no port answers.
const [portArg, cmd, ...rest] = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = rest.indexOf(name);
  return i >= 0 ? rest.splice(i, 2)[1] : fallback;
};
const match = opt('--match', 'zoom.timer');

const list = [];
const failed = [];
for (const port of String(portArg).split(',').filter(Boolean)) {
  try {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
    for (const t of targets) list.push({ ...t, port });
  } catch (e) {
    failed.push(`${port} (${e.cause?.code || e.message})`);
  }
}
if (!list.length && failed.length) {
  console.error(`DevTools not answering on ${failed.join(', ')}. ` +
    'Zoom must be started by the agent (b.sh quit, then b.sh zoom-start or b.sh join).');
  process.exit(4);
}
if (cmd === 'targets') {
  for (const t of list) console.log([t.port, t.type, t.title, t.url].join('\t'));
  process.exit(0);
}
if (cmd !== 'eval' || !rest.length) {
  console.error('usage: b-cdp.mjs <port> targets | eval <expression> [--match text]');
  process.exit(1);
}
const t = list.find((x) => ['page', 'iframe', 'webview', 'other'].includes(x.type) && x.url.includes(match));
if (!t) {
  console.error(`no DevTools target whose URL has "${match}". Targets:\n` +
    list.map((x) => `  ${x.type}  ${x.url}`).join('\n'));
  process.exit(1);
}
// The PC's DevTools names its own host and port; the tunnel's end on this Mac is what answers.
const wsUrl = (t.webSocketDebuggerUrl || `ws://x/devtools/page/${t.id}`).replace(/^ws:\/\/[^/]+/, `ws://127.0.0.1:${t.port}`);
const ws = new WebSocket(wsUrl);
const timer = setTimeout(() => { console.error('DevTools eval timed out after 20 s'); process.exit(1); }, 20000);
ws.onerror = (e) => { console.error(`DevTools socket error: ${e.message || e.type}`); process.exit(1); };
ws.onopen = () => ws.send(JSON.stringify({
  id: 1,
  method: 'Runtime.evaluate',
  params: { expression: rest.join(' '), returnByValue: true, awaitPromise: true, userGesture: true },
}));
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id !== 1) return;
  clearTimeout(timer);
  ws.close();
  if (m.error) { console.error(`DevTools: ${m.error.message}`); process.exit(1); }
  const { result, exceptionDetails } = m.result;
  if (exceptionDetails) {
    console.error(`threw: ${exceptionDetails.exception?.description || exceptionDetails.text}`);
    process.exit(1);
  }
  const v = result.value;
  console.log(v === undefined ? `(${result.subtype || result.type})` : typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  process.exit(0);
};
