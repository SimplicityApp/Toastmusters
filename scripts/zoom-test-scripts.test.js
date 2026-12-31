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
const runnable = have('zsh') && have('jq');

const WINDOW = { id: 7, x: 100, y: 50, width: 800, height: 600, title: 'Zoom Meeting', isMinimized: false, isOffscreen: false };

// Fake orca: FAKE_ORCA_CLICK picks the reply to `orca computer click`; each call is logged.
const FAKE_ORCA = `#!/bin/sh
echo "orca $*" >> "$FAKE_LOG"
case "$2" in
  capabilities) echo "click background=true";;
  list-windows) echo '{"result":{"windows":[${JSON.stringify(WINDOW)}]}}';;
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
    env: { HOME: process.env.HOME, PATH: `${bin}:/usr/bin:/bin`, FAKE_LOG: log, ZT_BACKEND: 'orca', ZT_ORCA_TIMEOUT: '1', ...env },
    encoding: 'utf8',
    timeout: 20000,
  });
  return { code: r.status, out: r.stdout, err: r.stderr, calls: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}
const clicks = (c) => c.filter((l) => l.startsWith('orca computer click'));
const cliclicks = (c) => c.filter((l) => l.startsWith('cliclick'));

describe.skipIf(!runnable)('zoom-app-testing shell scripts', () => {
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
});
