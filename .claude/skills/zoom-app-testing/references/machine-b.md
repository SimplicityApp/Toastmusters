# Machine B: a Windows PC as the second Zoom account

Steps that need a second participant (account B) run on a Windows PC that the Mac's run
drives over SSH. One run, one log: the Mac session does A's steps itself and B's steps through
`scripts/b.sh`. There is no second Claude session and nothing to coordinate between two agents.

```
Mac (this repo, the run)                      Windows PC (Zoom signed in as B)
  b.sh ──ssh tunnel──► 127.0.0.1:8765  agent.py (runs in B's desktop session)
                                         screenshots, clicks, typing, Zoom start/join/quit
  b.sh js ──tunnel──►  127.0.0.1:<port> Zoom's webviews (DevTools: Home, and apps in a meeting)
```

The agent has to run inside the signed-in desktop session: a program started straight from
SSH on Windows runs where there is no screen, so its screenshots are black and its clicks go
nowhere. `install-agent.ps1` registers it as a task that starts at sign-in, and `b.sh` only
talks to it through the tunnel.

## 1. Set up the PC (the user, once)

### 1a. A second Zoom account
Account B: any Zoom account other than A, the free plan is fine. If A hosts the test meeting on
the free plan, Zoom ends a meeting with two people after 40 minutes.

### 1b. SSH, the Mac's key and Python
Open PowerShell **as administrator** (Start, type PowerShell, Run as administrator) with the
account you normally sign in to the PC with. Paste the lines **one at a time** and wait for
each: a long paste into Windows PowerShell can run only its first line and drop the rest
(seen 2026-12-03). Running a line twice does no harm.

```powershell
# 1. OpenSSH server (downloads from Windows Update: "Operation Running" for 2-10 minutes is normal)
Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
# 2. Start it now and at every boot; expect "Running  sshd"
Set-Service sshd -StartupType Automatic; Start-Service sshd; Get-Service sshd
# 3. Allow SSH from the home network only. Windows' own OpenSSH rule covers Private networks
#    only, and Wi-Fi is often marked Public (it was on the test PC); expect "TT-SSH-LAN True"
New-NetFirewallRule -Name TT-SSH-LAN -DisplayName 'SSH from home network (Toastmusters tests)' -Direction Inbound -Protocol TCP -LocalPort 22 -Action Allow -Profile Any -RemoteAddress LocalSubnet | Select-Object Name, Enabled
# 4. The Mac's key, for administrator accounts; expect "Successfully processed 1 files"
$key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKqwuOQ+YKVYb3CKoHw1/8QB4kzh43Bxv7Uh/r1Ar8u6 tt-machine-b (Mac -> Windows Zoom test PC)'; Add-Content "$env:ProgramData\ssh\administrators_authorized_keys" $key -Encoding ascii; icacls.exe "$env:ProgramData\ssh\administrators_authorized_keys" /inheritance:r /grant '*S-1-5-32-544:F' /grant 'SYSTEM:F'
# 5. The same key for other accounts (same window, after 4); expect "key added"
New-Item -ItemType Directory -Force "$env:USERPROFILE\.ssh" | Out-Null; Add-Content "$env:USERPROFILE\.ssh\authorized_keys" $key -Encoding ascii; "key added"
# 6. Python: the agent uses only the standard library, so nothing else to install
winget install -e --id Python.Python.3.12 --scope user --accept-source-agreements --accept-package-agreements
# 7. What the Mac needs: the user name and the PC's address (ignore 169.254.* and 172.*)
whoami; (Get-NetIPAddress -AddressFamily IPv4).IPAddress
```

No `winget` (older Windows 10): install Python 3.12 from python.org instead. If line 1 stays
stuck past 15 minutes, Ctrl+C and install it from Settings → System → Optional features →
View features → OpenSSH Server.

If the Mac gets `Permission denied (publickey…)`, the PC's SSH log says why:
`Get-WinEvent -LogName OpenSSH/Operational -MaxEvents 5 | Format-List TimeCreated, Message`.

The key is the public half of `~/.ssh/tt_machine_b` on the Mac, made for this PC only. To
revoke it, delete that line from both files.

Keep the PC's address stable: reserve it in the router (DHCP reservation). If the Mac and the
PC are not always on the same network, put both on Tailscale and use the PC's Tailscale name.

Optional hardening: with the key in place, the PC no longer needs SSH password logins. Set
`PasswordAuthentication no` in `C:\ProgramData\ssh\sshd_config` and `Restart-Service sshd`.

### 1c. Awake and unlocked at test time
The agent can only see and click while someone is signed in and the screen is not locked.
- Settings → System → Power: when plugged in, **sleep: Never**. The screen may turn off; the
  agent wakes it and keeps it on during a run.
- Settings → Accounts → Sign-in options: "If you've been away, when should Windows require you
  to sign in again?" **Never**; Dynamic lock off; no screen saver that locks.
- Don't connect to the PC with Remote Desktop: when an RDP session ends, the desktop is
  locked and the agent sees black until someone signs in at the PC.
- After a restart, someone signs in at the PC once (the agent then starts by itself).

### 1d. Zoom as account B
- Install Zoom Workplace for Windows (zoom.us/download, or `winget install -e --id Zoom.Zoom`).
- Sign in as **account B**, with "Keep me signed in" ticked.
- Zoom Settings → Audio: tick "Automatically join audio by computer when joining a meeting".
  Zoom Settings → Video: untick "Always show video preview dialog when joining a video meeting".
- Add the **dev** Toastmasters Timer app to account B and approve it. If Zoom says B can't add
  it (an unpublished app may be limited to the developer's own Zoom account), stop there and
  say so: the fix is in the Marketplace app's settings.
- Quit Zoom when done. The agent starts it for each run.

Then send the Mac session the `whoami` line and the address.

## 2. Connect and install the agent (Claude, from the Mac)

```bash
S=.claude/skills/zoom-app-testing/scripts
$S/b.sh config <user> <address>     # the whoami line as printed; writes machine-b.local (gitignored)
$S/b.sh install                     # copies agent.py, registers the sign-in task, starts it
$S/b.sh ping                        # JSON: locked?, foreground app, screen, Zoom, DevTools port
```

`install` is safe to repeat: it replaces the agent and restarts the task. Reinstall after
changing `machine-b/agent.py`.

## 3. Using it in a run

Every command needs an active run (`new-run.sh`), like `snap.sh`. Screenshots go to
`$RUN/shots/<time>-B-<name>.png` and are linked in `run.md`.

| Command | Does |
|---|---|
| `b.sh ping` | state of the PC; run it in preflight. Unreachable → B's steps are ⏭ "machine B offline", not ❌ |
| `b.sh awake [hours]` | turns the screen on and keeps the PC awake (default 4 h, like `caffeinate`) |
| `b.sh zoom-start` / `b.sh join` | start Zoom with the DevTools port on / join the test meeting from `meeting.local` |
| `b.sh windows` | visible windows with their bounds (find the meeting window and the Apps panel) |
| `b.sh front` | bring the Zoom meeting window to the front |
| `b.sh snap <name> [x y w h]` | screenshot (whole desktop, or a region in screen pixels); prints the `.view.png` to Read |
| `to-pt.sh <view.png> vx vy` | the same helper as on the Mac: a spot on the view image → screen pixels |
| `b.sh click X,Y [--double] [--app Zoom.exe]` | click, refused unless that app is in front and nobody touched the PC in the last 20 s |
| `b.sh type "text"` / `b.sh key enter [--mods ctrl] [--count n]` | typing and keys, same guard |
| `b.sh scroll X,Y lines` | wheel; negative = down, as `scroll.sh` |
| `b.sh targets` / `b.sh js '<expression>'` | DevTools pages of both Zoom webview browsers / evaluate in the Timer page (localStorage, DOM) |
| `b.sh quit` | quit Zoom on the PC (end of every run) |
| `b.sh down` | close the tunnel |

Exit codes: 0 done; 3 refused (locked, someone on the PC, wrong app in front: wait, as with
`click.sh`); 4 machine B unreachable (⏭ "machine B offline"); 1 anything else.

Screen pixels on Windows are physical pixels: the agent is DPI-aware, so a screenshot pixel
is a click coordinate and only the `.view.png` downscale needs `to-pt.sh`.

Prefer `b.sh js` over pixels when the DevTools port is up: reading `localStorage` or a
button's text is proof that doesn't depend on reading a screenshot. A step still has to be
done the way a person does it (a click, not a script calling the app's functions) unless the
spec says otherwise.

### Taking the PC
Before the first click on machine B in a run, say once in chat that you're taking the Windows
PC too. The agent refuses input while the user is on the PC (any mouse or key input of theirs
in the last 20 s) and while Zoom is not in front: stop and wait, as with `click.sh` on the Mac.
At the end of the run, `b.sh quit` with `zoom-down.sh`, and say both machines are free.

## 4. Changing the agent or b.sh
Test on the Mac with the agent's stand-in (it records actions instead of clicking):

```bash
python3 machine-b/agent.py --fake --port 18799 --home "$TMP/agent-home" &
export B_DIRECT=1 B_LOCAL_PORT=18799 B_TOKEN=$(cat "$TMP/agent-home/token") B_RUN="$TMP/run"
$S/b.sh ping; $S/b.sh snap x; $S/b.sh click 10,10
curl -s -X POST -H "X-Agent-Token: $B_TOKEN" "127.0.0.1:18799/fake/set?front=chrome.exe&human=1&locked=0&zoom=1"
curl -s -H "X-Agent-Token: $B_TOKEN" 127.0.0.1:18799/fake/actions
```

Always set `B_RUN` to a scratch run (a folder with `shots/` and `run.md`): without it, `snap`
writes into the repo's current run. For `b.sh js`, point `B_LOCAL_CDP` at any Chromium started
with `--remote-debugging-port` on a page whose URL contains `zoom.timer`. The Windows half
(`Win` in agent.py, install-agent.ps1) only runs on the PC: after changing it, `b.sh install`
and `b.sh ping` there.

## 5. Limits
- Human-only steps stay human: Zoom sign-in and app approval as B, and messages (meeting
  chat, invitations) unless the user has approved them for the test meeting.
- DevTools ports: Zoom honours `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` (2026-12-03, Zoom
  Workplace on Windows 11, WebView2 = Edge 133). It runs **two** WebView2 browsers: one for
  its own pages (Home) and one for apps in a meeting (under `zWebview2Agent`, profile
  `…_ipcmt`). A fixed port reached only the first, so the agent starts Zoom with port 0 and
  reads each browser's `DevToolsActivePort`; `b.sh targets` / `js` forward them all and look in
  each. Proven: `b.sh js` read B's dev Timer at `https://zoom.timer-dev.simple-tech.app/`
  (localStorage, the Approve modal). The ports listen on the PC's 127.0.0.1 only. Zoom
  started any other way (at sign-in, by the user) has none: `b.sh quit`, then `b.sh join`.
  Port 0 alone turns `navigator.webdriver` on, so the agent also passes
  `--disable-blink-features=AutomationControlled` (2026-12-11): B's pages look like a real
  user's to scripts that check it, posthog-js among them.
- B's production Timer window cannot be pointed at another host over DevTools: Zoom answers
  the navigation with `403 Blocked` (tried with both dev hosts, 2026-12-11).
- The agent's screenshots and clicks need someone signed in at the PC: the install prints the
  agent's session (5 on the test PC; 0 would mean no screen).
- Sound (TS-07) is not captured yet.

## 6. B is a guest of the dev app
**Changed by 2026-12-17:** B has the dev app now. Its Marketplace → My library lists
"Toastmasters Timer (Development)", subscribed 2026-12-17, so B opens it as `authorized`: no
banner, no Allow prompts. Check before a guest step with `b.sh js
'zoomSdk.getUserContext().then(c=>c.status)'` (the page exposes `zoomSdk`). To make B a guest
again, remove the app from B: Zoom → 更多 → 市场 → My library → the dev row's ⋯ → Remove →
Remove. That deletes B's dev data through the deauthorization webhook, so ask the owner first.
Then open it from A's share; the invitation now carries Zoom's guest-mode note. To make B
approved again, use Approve in Zoom → 添加 on Zoom's toast → Allow on the consent page, all in
the panel (`test-runs/2026-12-21-247-reauth-funnel/run.md`). The rest of this section describes
the state before that change.

The dev app is unpublished, and an unpublished Zoom app can only be added (authorized) by the
Zoom account that created it. Account B can't add it, so on dev **B is always a guest**: it
opens the app from A's invitation and never approves it. The owner accepted this on
2026-12-03: most second-account steps run with B as a guest. Proven the same day
(`test-runs/2026-12-03-machine-b-app-invite/run.md`):
1. Once per PC, with Zoom quit: `enableGuestModeTesting=true` under `[ZoomChat]` in
   `%APPDATA%\Zoom\data\Zoom.us.ini` (the Windows form of the Mac's `defaults write ZoomChat
   enableGuestModeTesting true`). Without it, opening the app answers "You are not allowed to
   use this Zoom App in guest mode" (in Chinese on the test PC: 你未获准在访客模式下使用此Zoom App).
2. A and B in one meeting. A opens the dev Timer → Zoom's **Share** at the top of the app →
   Share app → pick B (or All participants: both accounts are named "Shuhao Zhang") → Share.
3. On B: the invitation (邀请你使用Zoom App, From: Zoom App, BETA) → 打开 (Open). Zoom then asks
   to update the virtual background (不允许 keeps the PC's own) and to read the saved ones
   (允许). The first click on each dialog only focuses it.
4. B's Timer opens as a guest with the "Approve Toastmasters Timer in Zoom" modal. Close the
   modal (×), not Approve: on dev, Approve in Zoom → 添加 only opens `toastmusters.com`
   (production) in the browser, and B's Apps panel never lists the dev Timer.

What a guest is, in the code: the session has no `entitlement` (no Pro, no club,
`zoomIdentity.js`); joining a club needs an account that approved the app (#167,
`pendingClubCode.js`); a poll vote takes the `guest` path (a device token), not the `zoom`
path by uid (`worker/polls.js`); and Zoom asks B to confirm every `setVirtualBackground`, so
every card change on B's video opens an Allow dialog to answer (`zoomSdk.js`).

### Which second-account steps machine B can run on dev
| Step | On dev with B as guest |
|---|---|
| timer-core: a participant joins after the app opened; stage-club-badge: another participant sees A's video | ✅ B only needs to be in the meeting |
| MP-15 B gets "Vote now" from Invite everyone; MP-17 a guest votes; MP-20 B's half; MP-21, MP-22 what a voter sees | ✅ as a guest voter (`path: "guest"`). Invite everyone sends an invitation: the user approves that per run |
| connection-notice: the guest banner and the Approve modal at open | ✅ seen 2026-12-03 |
| CM-10: guest mode refuses a typed code (`approve_required`) | ✅ the half before approving; the half after is ❌ |
| CM-09: signed out of Zoom, nothing is sent | ⚠️ B can join signed out, but signing B back in is the user's |
| TS-07: B hears the chimes through Share sound | ⚠️ B is there; hearing it needs a person or audio capture (not built) |
| MP-16 one vote per account (`path: "zoom"`); CC-03, CC-04, CC-06, CC-07, CC-08 (B in the club); CM-15 (B blocked, then rejoins); RL-04 (where a guest lands after approving) | ❌ need B to approve the app: production only, or an account B inside the developer's Zoom account |

Run on 2026-12-06 (`test-runs/2026-12-06-machine-b-guest-steps/run.md`):
- B joins A's instant meeting with its number and passcode: on the Mac, Zoom's menu bar
  Meeting → Copy invite link puts `…/j/<number>?pwd=<passcode>` on the clipboard (save and
  restore the user's clipboard around it), then `b.sh join <number> <passcode>`.
- Invite everyone (MP-15) opens Zoom's "Toastmasters Timer wants to send an invitation to all
  meeting participants" in the middle of A's window; snap the whole screen after the click.
  Until it is answered, another click fails with the app's own warning.
- Every Timer change on B that touches the video (opening the app, switching to LIVE or Timer)
  asks 想要更新你的虚拟背景: answer 不允许 (two clicks).
- B's Timer sent no PostHog events at all (no `$pageview` from Windows). Two causes, found
  2026-12-11 (#195). Zoom for Windows answers a page request to any host that is not on the
  app's Domain Allow List with its own `403 Blocked`, and the analytics host was not on it:
  fixed by sending analytics through the app's own host (`/api/relay`). And the agent's
  `--remote-debugging-port=0` made `navigator.webdriver` true, at which posthog-js drops every
  event: the agent now adds `--disable-blink-features=AutomationControlled`. Before trusting
  PostHog silence from B, read `navigator.webdriver` with `b.sh js`: it must be `false`.

A meeting with two people on B's free plan ends at 40 minutes; when B is host and its Zoom
is quit, A becomes host and the meeting goes on. `zoom-up.sh` does not recognise the pre-join
preview of another host's meeting with a non-English topic: click Join on the snap.
