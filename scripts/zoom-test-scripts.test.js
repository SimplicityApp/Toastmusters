// Shell tests for .claude/skills/zoom-app-testing/scripts: click.sh, scroll.sh, act.sh, claim-mac.sh.
// Every external command (orca, cliclick, osascript, lsappinfo, ioreg, snap/log helpers) is a fake
// on PATH in a temp copy of the scripts: nothing here touches Zoom, the pointer or a live orca.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SRC = join(__dirname, '..', '.claude/skills/zoom-app-testing/scripts');
const have = (c) => spawnSync('sh', ['-c', `command -v ${c}`]).status === 0;
const missing = ['zsh', 'jq'].filter((c) => !have(c));
// A computer without them skips these tests. CI must run them, so there a missing one fails the file.
if (process.env.CI && missing.length) {
  throw new Error(`These tests must run in CI and need ${missing.join(' and ')}: sudo apt-get install -y ${missing.join(' ')}`);
}

const WINDOW = { id: 7, x: 100, y: 50, width: 800, height: 600, title: 'Zoom Meeting', isMinimized: false, isOffscreen: false };

// Fake orca: FAKE_ORCA_CLICK picks the reply to `orca computer click`; each call is logged.
const FAKE_ORCA = `#!/bin/sh
echo "orca $*" >> "$FAKE_LOG"
case "$2" in
  capabilities) echo "click background=true";;
  list-windows) printf '{"result":{"windows":%s}}\\n' "$FAKE_WINDOWS";;
  get-app-state)
    sel=""; prev=""
    for a in "$@"; do
      [ "$prev" = --window-index ] && sel="$a"; [ "$prev" = --window-id ] && sel=id; prev=$a
    done
    case "$sel" in
      id) w="$FAKE_ID_WINDOW";;
      0) w="$FAKE_SNAP_0";; 1) w="$FAKE_SNAP_1";; 2) w="$FAKE_SNAP_2";;
      3) w="$FAKE_SNAP_3";; 4) w="$FAKE_SNAP_4";; 5) w="$FAKE_SNAP_5";;
      *) w="$FAKE_SNAP_DEFAULT";;
    esac
    if [ -z "$w" ]; then echo '{"ok":false,"error":{"code":"window_not_found"}}'; exit 1; fi
    printf '{"ok":true,"result":{"snapshot":{"window":%s,"treeText":"%s"}}}\\n' "$w" "$FAKE_TREE";;
  wait) exit 0;;
  click)
    n=$(grep -c '^orca computer click' "$FAKE_LOG")
    mode="$FAKE_ORCA_CLICK"; [ "$n" -ge 2 ] && [ -n "$FAKE_ORCA_CLICK2" ] && mode="$FAKE_ORCA_CLICK2"
    case "$mode" in
      ok) echo '{"ok":true}';;
      err:*) printf '{"id":"x","ok":false,"error":{"code":"%s","message":"m","data":{}}}\n' "\${mode#err:}";;
      bare) echo '{"ok":false}';;
      hang) sleep 30;;
      empty) exit 1;;
      garbage) echo 'not json at all';;
    esac;;
esac
`;

let dir, bin, log;
function setup() {
  dir = mkdtempSync(join(tmpdir(), 'zt-'));
  const scripts = join(dir, '.claude/skills/zoom-app-testing/scripts');
  mkdirSync(join(dir, '.claude/skills/zoom-app-testing'), { recursive: true });
  cpSync(SRC, scripts, { recursive: true });
  bin = join(dir, 'fakebin');
  mkdirSync(bin);
  mkdirSync(join(dir, 'test-runs/.bin'), { recursive: true });
  log = join(dir, 'calls.log');
  writeFileSync(log, '');
  const fake = (name, body) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  writeFileSync(join(bin, 'orca'), FAKE_ORCA); chmodSync(join(bin, 'orca'), 0o755);
  fake('cliclick', 'echo "cliclick $*" >> "$FAKE_LOG"');
  fake('osascript', 'echo "${FAKE_FRONT:-zoom.us}"');
  fake('lsappinfo', 'case "$1" in front) echo 1;; info) echo "\\"LSDisplayName\\"=\\"${FAKE_FRONT:-zoom.us}\\"";; esac');
  fake('ioreg', 'echo "    | \\"HIDIdleTime\\" = $(( ${FAKE_IDLE:-0} * 1000000000 ))"');
  fake('sleep', 'exec /bin/sleep "$@"');
  // a compiled scroll helper stand-in, so scroll.sh never calls swiftc
  fake('../test-runs/.bin/scroll', 'echo "scroll $*" >> "$FAKE_LOG"');
  return scripts;
}
function sh(script, args = [], env = {}) {
  const r = spawnSync('zsh', [join(dir, '.claude/skills/zoom-app-testing/scripts', script), ...args], {
    env: { HOME: process.env.HOME, FAKE_WINDOWS: JSON.stringify([WINDOW]), FAKE_ID_WINDOW: JSON.stringify(WINDOW), FAKE_TREE: '12 button Start', PATH: `${bin}:/usr/bin:/bin`, FAKE_LOG: log, ZT_BACKEND: 'orca', ZT_ORCA_TIMEOUT: '1', ...env },
    encoding: 'utf8',
    timeout: 20000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr, calls: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}
const clicks = (c) => c.filter((l) => l.startsWith('orca computer click'));
const cliclicks = (c) => c.filter((l) => l.startsWith('cliclick'));

// The default 5 s is too short on a busy computer: some tests start two or three scripts.
describe.skipIf(missing.length > 0)('zoom-app-testing shell scripts', { timeout: 30000 }, () => {
  beforeEach(() => { setup(); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  describe('click.sh on the orca backend', () => {
    it('clicks once in the window and never touches cliclick', () => {
      const r = sh('click.sh', ['300,200'], { FAKE_ORCA_CLICK: 'ok' });
      expect(r.code).toBe(0);
      expect(clicks(r.calls)).toHaveLength(1);
      expect(clicks(r.calls)[0]).toContain('--x 200 --y 150');
      expect(cliclicks(r.calls)).toHaveLength(0);
    });

    it.each(['hang', 'empty', 'garbage'])('exits 4 and does not fall back when orca answers unclearly (%s)', (mode) => {
      const r = sh('click.sh', ['300,200'], { FAKE_ORCA_CLICK: mode, CLAIM_AWAY: '1' });
      expect(r.code).toBe(4);
      expect(r.err).toMatch(/UNCLEAR/);
      expect(cliclicks(r.calls)).toHaveLength(0);
      expect(clicks(r.calls)).toHaveLength(1);
    });

    it.each(['action_timeout', 'accessibility_error', 'window_not_focused', 'element_not_found', 'some_new_code', 'bare'])(
      'exits 4 with no cliclick and no second click on orca error %s (the click may have landed)',
      (code) => {
        const r = sh('click.sh', ['300,200'], { FAKE_ORCA_CLICK: code === 'bare' ? 'bare' : `err:${code}`, CLAIM_AWAY: '1' });
        expect(r.code).toBe(4);
        expect(r.err).toMatch(/UNCLEAR/);
        expect(clicks(r.calls)).toHaveLength(1);
        expect(cliclicks(r.calls)).toHaveLength(0);
      },
    );

    it.each(['window_stale', 'window_not_found'])('exits 3 with no cliclick on orca error %s and drops the cached window', (code) => {
      writeFileSync(join(dir, 'test-runs/.bin/lastwin.json'), JSON.stringify(WINDOW));
      const r = sh('click.sh', ['300,200'], { FAKE_ORCA_CLICK: `err:${code}`, CLAIM_AWAY: '1' });
      expect(r.code).toBe(3);
      expect(r.err).toMatch(/new snapshot/);
      expect(cliclicks(r.calls)).toHaveLength(0);
      expect(existsSync(join(dir, 'test-runs/.bin/lastwin.json'))).toBe(false);
    });

    it('falls back to cliclick only on background_unavailable (nothing sent), with Zoom frontmost and the notice given', () => {
      const r = sh('click.sh', ['300,200'], { FAKE_ORCA_CLICK: 'err:background_unavailable', CLAIM_AWAY: '1' });
      expect(r.code).toBe(0);
      expect(cliclicks(r.calls)).toEqual(['cliclick c:300,200']);
    });

    it('refuses the cliclick fallback while the user has been at the Mac inside the last 60 s', () => {
      const r = sh('click.sh', ['300,200'], { FAKE_ORCA_CLICK: 'err:background_unavailable', FAKE_IDLE: '5' });
      expect(r.code).toBe(3);
      expect(r.err).toMatch(/60 s notice/);
      expect(cliclicks(r.calls)).toHaveLength(0);
    });

    it('allows the fallback on an idle Mac (60 s or more)', () => {
      const r = sh('click.sh', ['300,200'], { FAKE_ORCA_CLICK: 'err:background_unavailable', FAKE_IDLE: '75' });
      expect(r.code).toBe(0);
      expect(cliclicks(r.calls)).toHaveLength(1);
    });

    it('refuses the fallback when Zoom is not frontmost', () => {
      const r = sh('click.sh', ['300,200'], { FAKE_ORCA_CLICK: 'err:background_unavailable', CLAIM_AWAY: '1', FAKE_FRONT: 'Safari' });
      expect(r.code).toBe(3);
      expect(r.err).toMatch(/frontmost app is 'Safari'/);
      expect(cliclicks(r.calls)).toHaveLength(0);
    });

    it('--activate: two orca clicks, and a failed second click exits 4 with no fallback and no third click', () => {
      const r = sh('click.sh', ['300,200', '--activate'], { FAKE_ORCA_CLICK: 'ok', FAKE_ORCA_CLICK2: 'err:background_unavailable', CLAIM_AWAY: '1' });
      expect(r.code).toBe(4);
      expect(clicks(r.calls)).toHaveLength(2);
      expect(cliclicks(r.calls)).toHaveLength(0);
    });

    it('--activate: an unclear second click also exits 4', () => {
      const r = sh('click.sh', ['300,200', '--activate'], { FAKE_ORCA_CLICK: 'ok', FAKE_ORCA_CLICK2: 'hang', CLAIM_AWAY: '1' });
      expect(r.code).toBe(4);
      expect(cliclicks(r.calls)).toHaveLength(0);
    });

    it('--activate: both clicks landing is success', () => {
      const r = sh('click.sh', ['300,200', '--activate'], { FAKE_ORCA_CLICK: 'ok' });
      expect(r.code).toBe(0);
      expect(clicks(r.calls)).toHaveLength(2);
    });

    it.each(['50,200', '300,20', '901,200', '300,651'])('refuses the point %s outside the window, with no click at all', (pt) => {
      const r = sh('click.sh', [pt], { FAKE_ORCA_CLICK: 'ok', CLAIM_AWAY: '1' });
      expect(r.code).toBe(3);
      expect(r.err).toMatch(/outside/);
      expect(clicks(r.calls)).toHaveLength(0);
      expect(cliclicks(r.calls)).toHaveLength(0);
    });
  });

  describe('click.sh on the cliclick backend', () => {
    it('refuses without the notice, clicks after claim-mac.sh stamped the run', () => {
      const env = { ZT_BACKEND: 'cliclick', FAKE_IDLE: '5' };
      expect(sh('click.sh', ['10,10'], env).code).toBe(3);
      const claim = sh('claim-mac.sh', [], { ...env, CLAIM_AWAY: '1' });
      expect(claim.code).toBe(0);
      expect(existsSync(join(dir, 'test-runs/.bin/claimed-pointer'))).toBe(true);
      const r = sh('click.sh', ['10,10'], env);
      expect(r.code).toBe(0);
      expect(cliclicks(r.calls)).toEqual(['cliclick c:10,10']);
    });

    it('claim-mac.sh on the orca backend stamps nothing', () => {
      sh('claim-mac.sh', [], { ZT_BACKEND: 'orca', FAKE_IDLE: '5' });
      expect(existsSync(join(dir, 'test-runs/.bin/claimed-pointer'))).toBe(false);
    });
  });

  describe('scroll.sh', () => {
    it('refuses when Zoom is not frontmost, without posting a wheel event', () => {
      const r = sh('scroll.sh', ['300,200', '-10'], { FAKE_FRONT: 'Safari', CLAIM_AWAY: '1' });
      expect(r.code).toBe(3);
      expect(r.calls.filter((l) => l.startsWith('scroll'))).toHaveLength(0);
    });

    it('refuses without the notice', () => {
      const r = sh('scroll.sh', ['300,200', '-10'], { FAKE_IDLE: '3' });
      expect(r.code).toBe(3);
      expect(r.err).toMatch(/60 s notice/);
      expect(r.calls.filter((l) => l.startsWith('scroll'))).toHaveLength(0);
    });

    it('refuses a point outside the window', () => {
      const r = sh('scroll.sh', ['20,20', '-10'], { CLAIM_AWAY: '1' });
      expect(r.code).toBe(3);
      expect(r.calls.filter((l) => l.startsWith('scroll'))).toHaveLength(0);
    });

    it('scrolls with Zoom frontmost, the notice given and the point inside', () => {
      const r = sh('scroll.sh', ['300,200', '-10'], { CLAIM_AWAY: '1' });
      expect(r.code).toBe(0);
      expect(r.calls.filter((l) => l.startsWith('scroll'))).toEqual(['scroll 300 200 -10']);
    });
  });

  describe('option parsing', () => {
    // fake run folder so need_run passes; the helpers act.sh calls are fakes
    function withRun() {
      const run = join(dir, 'test-runs/2026-12-31-t');
      mkdirSync(join(run, 'shots'), { recursive: true });
      writeFileSync(join(dir, 'test-runs/.current'), run + '\n');
      const s = join(dir, '.claude/skills/zoom-app-testing/scripts');
      const stub = (n, body) => { writeFileSync(join(s, n), `#!/bin/zsh\n${body}\n`); chmodSync(join(s, n), 0o755); };
      stub('to-pt.sh', 'echo 300,200');
      return { run, stub };
    }

    it.each([
      ['act.sh', ['v.png', '1', '2', 'step', '--settle']],
      ['act.sh', ['v.png', '1', '2', 'step', '--wait-req']],
      ['act.sh', ['v.png', '1', '2', 'step', '--region', '1', '2', '3']],
      ['act.sh', ['v.png', '1', '2', 'step', '--log']],
      ['click.sh', ['300,200', '--app']],
      ['scroll.sh', ['300,200', '-5', '--app']],
      ['waitfor.sh', ['req', 'x', '--timeout']],
      ['preflight.sh', ['--kv']],
      ['start-run.sh', ['n', 'ctx', '--kv']],
    ])('%s %j with a missing value exits 1 with a message instead of looping', (script, args) => {
      withRun();
      const r = sh(script, args, { FAKE_ORCA_CLICK: 'ok' });
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/needs a value/);
    });
  });

  describe('act.sh logging', () => {
    it('logs the click even when the screenshot afterwards fails', () => {
      const run = join(dir, 'test-runs/2026-12-31-t');
      mkdirSync(join(run, 'shots'), { recursive: true });
      writeFileSync(join(dir, 'test-runs/.current'), run + '\n');
      const s = join(dir, '.claude/skills/zoom-app-testing/scripts');
      const stub = (n, body) => { writeFileSync(join(s, n), `#!/bin/zsh\n${body}\n`); chmodSync(join(s, n), 0o755); };
      stub('to-pt.sh', 'echo 300,200');
      stub('snap.sh', 'echo "snap broke" >&2; exit 1');
      stub('log.sh', 'echo "$*" >> "$FAKE_RUNLOG"');
      const runlog = join(dir, 'run.log');
      const r = sh('act.sh', ['v.png', '1', '2', 'step', '--settle', '0'], { FAKE_ORCA_CLICK: 'ok', FAKE_RUNLOG: runlog });
      expect(r.code).toBe(1);
      const logged = readFileSync(runlog, 'utf8');
      expect(logged).toMatch(/step — clicked 300,200/);
      expect(logged).toMatch(/snapshot failed/);
    });

    it('passes the click exit code on and logs it when the click was unclear', () => {
      const run = join(dir, 'test-runs/2026-12-31-t');
      mkdirSync(join(run, 'shots'), { recursive: true });
      writeFileSync(join(dir, 'test-runs/.current'), run + '\n');
      const s = join(dir, '.claude/skills/zoom-app-testing/scripts');
      writeFileSync(join(s, 'to-pt.sh'), '#!/bin/zsh\necho 300,200\n'); chmodSync(join(s, 'to-pt.sh'), 0o755);
      writeFileSync(join(s, 'log.sh'), '#!/bin/zsh\necho "$*" >> "$FAKE_RUNLOG"\n'); chmodSync(join(s, 'log.sh'), 0o755);
      const runlog = join(dir, 'run.log');
      const r = sh('act.sh', ['v.png', '1', '2', 'step'], { FAKE_ORCA_CLICK: 'garbage', FAKE_RUNLOG: runlog });
      expect(r.code).toBe(4);
      expect(readFileSync(runlog, 'utf8')).toMatch(/exit 4/);
    });
  });

  describe('ZT_ORCA_APP', () => {
    const orcaCalls = (c, verb) => c.filter((l) => l.startsWith(`orca computer ${verb}`));
    const setRun = () => {
      const run = join(dir, 'test-runs/2026-12-31-t');
      mkdirSync(join(run, 'shots'), { recursive: true });
      writeFileSync(join(dir, 'test-runs/.current'), run + '\n');
    };
    // click (cached window -> no lookup), list-windows + get-app-state (window lookup), wait (waitfor.sh)
    const drive = (env) => {
      setRun();
      const all = [];
      const take = (r) => { all.push(...r.calls); writeFileSync(log, ''); return r; };
      take(sh('click.sh', ['300,200'], { FAKE_ORCA_CLICK: 'ok', ...env }));
      take(sh('ax.sh', ['tree'], { FAKE_WINDOWS: '[]', FAKE_SNAP_DEFAULT: JSON.stringify(WINDOW), ...env }));
      take(sh('waitfor.sh', ['text', 'Start', '--timeout', '1'], env));
      take(sh('waitfor.sh', ['window', 'Zoom Meeting', '--timeout', '1'], env));
      return all.filter((l) => !l.startsWith('orca computer capabilities'));
    };

    it('defaults to the bundle id us.zoom.xos on click, list-windows, get-app-state and wait', () => {
      const calls = drive({});
      for (const verb of ['click', 'list-windows', 'get-app-state', 'wait']) {
        const v = calls.filter((l) => l.startsWith(`orca computer ${verb}`));
        expect(v.length, verb).toBeGreaterThan(0);
        for (const l of v) expect(l, l).toContain('--app us.zoom.xos ');
      }
      expect(calls.some((l) => l.includes('--app zoom.us'))).toBe(false);
    });

    it('passes a ZT_ORCA_APP override to every orca call', () => {
      const calls = drive({ ZT_ORCA_APP: 'com.example.other' });
      for (const verb of ['click', 'list-windows', 'get-app-state', 'wait']) {
        const v = calls.filter((l) => l.startsWith(`orca computer ${verb}`));
        expect(v.length, verb).toBeGreaterThan(0);
        for (const l of v) expect(l, l).toContain('--app com.example.other ');
      }
      expect(calls.some((l) => l.includes('us.zoom.xos'))).toBe(false);
    });
  });

  describe('zt_orca_window', () => {
    const MEETING = { ...WINDOW, id: 9, title: 'Zoom Meeting' };
    const HOME = { ...WINDOW, id: 3, title: 'Zoom Workplace', x: 10, y: 10 };
    const j = (o) => JSON.stringify(o);
    // runs the function itself, so stdout and stderr are the function's own
    const win = (env = {}) => {
      const r = spawnSync('zsh', ['-c', `source ${join(dir, '.claude/skills/zoom-app-testing/scripts/_env.sh')}; zt_orca_window`], {
        env: { HOME: process.env.HOME, FAKE_WINDOWS: '[]', PATH: `${bin}:/usr/bin:/bin`, FAKE_LOG: log, ZT_BACKEND: 'orca', ...env },
        encoding: 'utf8',
      });
      return { code: r.status, out: r.stdout.trim(), err: r.stderr, calls: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
    };

    it('list-windows answers: prefers the meeting window, no get-app-state needed', () => {
      const r = win({ FAKE_WINDOWS: j([HOME, MEETING]) });
      expect(JSON.parse(r.out).id).toBe(9);
      expect(r.calls.filter((l) => l.includes('get-app-state'))).toHaveLength(0);
    });

    it('empty list-windows, then the snapshot window', () => {
      const r = win({ FAKE_SNAP_DEFAULT: j(MEETING) });
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out)).toMatchObject({ id: 9, x: 100, y: 50, width: 800, height: 600, title: 'Zoom Meeting' });
      expect(r.err).toBe('');
      expect(existsSync(join(dir, 'test-runs/.bin/lastwin.json'))).toBe(true);
    });

    it('home window first, meeting window second: finds the meeting window by --window-index', () => {
      const r = win({ FAKE_SNAP_DEFAULT: j(HOME), FAKE_SNAP_0: j(HOME), FAKE_SNAP_1: j(MEETING) });
      expect(JSON.parse(r.out).id).toBe(9);
      expect(r.err).toBe('');
      expect(r.calls.filter((l) => l.includes('--window-index'))).not.toHaveLength(0);
    });

    it('no meeting window anywhere: keeps the first usable window, names it on stderr, stdout stays JSON', () => {
      const r = win({ FAKE_SNAP_DEFAULT: j(HOME), FAKE_SNAP_0: j(HOME) });
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out).id).toBe(3);
      expect(r.err).toMatch(/Zoom Workplace/);
      expect(r.err).toMatch(/Zoom Meeting/);
    });

    it('honours ZT_WINDOW as the wanted title', () => {
      const r = win({ ZT_WINDOW: 'Zoom Workplace', FAKE_SNAP_DEFAULT: j(MEETING), FAKE_SNAP_1: j(HOME) });
      expect(JSON.parse(r.out).id).toBe(3);
      expect(r.err).toBe('');
    });

    it('skips an offscreen or minimized default window and uses the next usable one', () => {
      for (const bad of [{ isOffscreen: true }, { isMinimized: true }]) {
        const r = win({ FAKE_SNAP_DEFAULT: j({ ...MEETING, ...bad }), FAKE_SNAP_2: j({ ...MEETING, id: 11 }) });
        expect(JSON.parse(r.out).id).toBe(11);
      }
    });

    it('an offscreen or minimized window alone is no window', () => {
      for (const bad of [{ isOffscreen: true }, { isMinimized: true }]) {
        const r = win({ FAKE_SNAP_DEFAULT: j({ ...MEETING, ...bad }) });
        expect(r.code).toBe(1);
        expect(r.out).toBe('');
      }
    });

    it.each([['"none"', 'none'], ['empty', ''], ['missing', undefined]])('a snapshot window with id %s is no window', (_n, id) => {
      const w = { ...MEETING };
      if (id === undefined) delete w.id; else w.id = id;
      const r = win({ FAKE_SNAP_DEFAULT: j(w) });
      expect(r.code).toBe(1);
      expect(r.out).toBe('');
    });

    it('no window at all returns 1 and writes nothing', () => {
      const r = win();
      expect(r.code).toBe(1);
      expect(existsSync(join(dir, 'test-runs/.bin/lastwin.json'))).toBe(false);
    });

    it('click.sh with no window at all still falls back to cliclick, behind its guards', () => {
      const ok = sh('click.sh', ['300,200'], { FAKE_WINDOWS: '[]', CLAIM_AWAY: '1' });
      expect(ok.code).toBe(0);
      expect(clicks(ok.calls)).toHaveLength(0);
      expect(cliclicks(ok.calls)).toEqual(['cliclick c:300,200']);
      writeFileSync(log, '');
      const busy = sh('click.sh', ['300,200'], { FAKE_WINDOWS: '[]', FAKE_IDLE: '3' });
      expect(busy.code).toBe(3);
      expect(cliclicks(busy.calls)).toHaveLength(0);
    });
  });

  describe('ax.sh click', () => {
    const ax = (env = {}, extra = []) => sh('ax.sh', ['click', 'Start', ...extra], { FAKE_TREE: '12 button Start', ...env });

    it('clicks the element once and exits 0', () => {
      const r = ax({ FAKE_ORCA_CLICK: 'ok' });
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/clicked: /);
      expect(clicks(r.calls)).toHaveLength(1);
      expect(clicks(r.calls)[0]).toContain('--element-index 12');
    });

    it.each(['hang', 'empty', 'garbage', 'bare', 'err:action_timeout', 'err:accessibility_error', 'err:window_not_focused', 'err:odd_code'])(
      'exits 4 with one click and no "clicked" on an unclear reply (%s)',
      (mode) => {
        const r = ax({ FAKE_ORCA_CLICK: mode }, ['--activate']);
        expect(r.code).toBe(4);
        expect(r.err).toMatch(/UNCLEAR/);
        expect(r.out).not.toMatch(/clicked/);
        expect(clicks(r.calls)).toHaveLength(1);
      },
    );

    it.each(['window_stale', 'window_not_found'])('exits 3 and drops the cached window on %s', (code) => {
      const r = ax({ FAKE_ORCA_CLICK: `err:${code}` });
      expect(r.code).toBe(3);
      expect(r.err).toMatch(/new look/);
      expect(clicks(r.calls)).toHaveLength(1);
      expect(existsSync(join(dir, 'test-runs/.bin/lastwin.json'))).toBe(false);
    });

    it('exits 3 on background_unavailable and never calls cliclick', () => {
      const r = ax({ FAKE_ORCA_CLICK: 'err:background_unavailable', CLAIM_AWAY: '1' });
      expect(r.code).toBe(3);
      expect(r.err).toMatch(/act\.sh/);
      expect(clicks(r.calls)).toHaveLength(1);
      expect(cliclicks(r.calls)).toHaveLength(0);
    });

    it('--activate: two clicks when both land', () => {
      const r = ax({ FAKE_ORCA_CLICK: 'ok' }, ['--activate']);
      expect(r.code).toBe(0);
      expect(clicks(r.calls)).toHaveLength(2);
    });

    it.each(['err:action_timeout', 'err:window_stale', 'err:background_unavailable', 'hang'])(
      '--activate: a second click answering %s exits 4, says the first landed, and prints no "clicked"',
      (mode) => {
        const r = ax({ FAKE_ORCA_CLICK: 'ok', FAKE_ORCA_CLICK2: mode }, ['--activate']);
        expect(r.code).toBe(4);
        expect(r.err).toMatch(/first click .* landed/);
        expect(r.out).not.toMatch(/clicked/);
        expect(clicks(r.calls)).toHaveLength(2);
        expect(cliclicks(r.calls)).toHaveLength(0);
      },
    );

    it('uses exit 5, not 4, for "no tree on the cliclick backend"', () => {
      const r = sh('ax.sh', ['tree'], { ZT_BACKEND: 'cliclick' });
      expect(r.code).toBe(5);
    });
  });
});
