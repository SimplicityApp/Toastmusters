#!/usr/bin/env python3
"""Machine-B agent for the Toastmusters Zoom tests (see ../references/machine-b.md).

Runs on the Windows PC that is signed in to Zoom as account B, inside the signed-in desktop
session (the "TT Zoom Agent" task starts it at sign-in), and answers scripts/b.sh on the Mac
through an SSH tunnel. It listens on 127.0.0.1 only, answers only requests whose Host is
127.0.0.1/localhost (no DNS rebinding) and that carry the token kept next to it.

Standard library only. `--fake` swaps the Windows calls for a stand-in, so b.sh can be tested
on any machine: `python3 agent.py --fake --port 18765 --home /tmp/agent-home`.
"""
import argparse
import ctypes
import glob
import hmac
import json
import logging
import os
import re
import secrets
import socket
import struct
import subprocess
import sys
import threading
import time
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

VERSION = "3"
HUMAN_QUIET_S = 20       # refuse input if the user touched the PC this recently


def port_open(port):
    try:
        socket.create_connection(("127.0.0.1", port), 0.3).close()
        return True
    except OSError:
        return False
log = logging.getLogger("tt-zoom-agent")


class Refused(Exception):
    """The PC is not ours to drive right now (locked, in use, wrong app in front)."""

    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code


def png_encode(rgb, w, h):
    """8-bit RGB rows → PNG bytes."""
    stride = w * 3
    raw = b"".join(b"\x00" + bytes(rgb[i * stride:(i + 1) * stride]) for i in range(h))

    def chunk(kind, data):
        return (struct.pack(">I", len(data)) + kind + data
                + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF))

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 4)) + chunk(b"IEND", b""))


# ---------------------------------------------------------------- shared guard and helpers
class Base:
    def __init__(self):
        self.awake_until = 0.0

    def clamp(self, q):
        sx, sy, sw, sh = self.screen()
        if not q.get("w"):
            return sx, sy, sw, sh
        x, y, w, h = (int(q[k]) for k in ("x", "y", "w", "h"))
        x0, y0 = max(x, sx), max(y, sy)
        x1, y1 = min(x + w, sx + sw), min(y + h, sy + sh)
        if x1 <= x0 or y1 <= y0:
            raise ValueError(f"region {x},{y},{w},{h} is off the screen {sx},{sy},{sw},{sh}")
        return x0, y0, x1 - x0, y1 - y0

    def guard(self, app=None):
        if self.locked():
            raise Refused(423, "the PC is locked or on the sign-in screen: someone has to sign in at it")
        idle = self.human_idle_s()
        if idle < HUMAN_QUIET_S:
            raise Refused(409, f"someone used the PC {idle:.0f} s ago: wait until they hand it back")
        if app:
            exe, title = self.foreground()
            if exe.lower() != app.lower():
                raise Refused(409, f"frontmost app is '{exe}' ({title!r}), expected '{app}': run b.sh front")

    def ping(self):
        x, y, w, h = self.screen()
        exe, title = self.foreground()
        cdp = [c["port"] for c in self.cdp_ports()]
        idle = self.human_idle_s()
        return {
            "version": VERSION, "fake": isinstance(self, Fake), "locked": self.locked(),
            "foreground": {"exe": exe, "title": title},
            "screen": {"x": x, "y": y, "w": w, "h": h},
            "human_idle_s": None if idle >= 1e8 else round(idle),
            "zoom": {"running": self.zoom_running(), "path": self.zoom_path()},
            "cdp": cdp, "awake_until": time.strftime("%H:%M", time.localtime(self.awake_until))
            if self.awake_until > time.time() else None,
        }

    # -- colour benchmark (../references/bench.md): sample a few screen regions fast.
    # Each region is shrunk to a small tile by the system (grab_tiles), so this
    # loop only ever touches a few hundred pixels a frame. Same rows as the Mac's
    # bench-capture.mjs: {t, swatch, video, ld, rd}.
    BENCH_TILES = {"swatch": 8, "video": 8, "label": 96, "readout": 96}
    BENCH_TILE_H = 32

    def bench_start(self, regions, secs, fps):
        cur = getattr(self, "_bench", None)
        if cur and cur["state"] == "running":
            raise Refused(409, "a bench sample is already running: b.sh bench-result, or b.sh bench-stop")
        for name in regions:
            if name not in self.BENCH_TILES:
                raise ValueError(f"unknown region {name!r}")
        if "swatch" not in regions or "video" not in regions:
            raise ValueError("regions swatch and video are required")
        if ("label" in regions) != ("readout" in regions):
            raise ValueError("label and readout go together")
        secs, fps = max(1.0, min(900.0, float(secs))), max(1.0, min(60.0, float(fps)))
        bench = {"state": "running", "frames": [], "started": time.time(), "error": None, "stop": False}
        self._bench = bench

        def tile_mean(rgb, npx):
            return [round(sum(rgb[0::3]) / npx), round(sum(rgb[1::3]) / npx), round(sum(rgb[2::3]) / npx)]

        def run():
            prev, n, period = {}, 0, 1.0 / fps
            t0 = time.perf_counter()
            try:
                while not bench["stop"]:
                    at = time.perf_counter()
                    if at - t0 >= secs:
                        break
                    row = {"t": round((at - t0) * 1000, 2)}
                    for name, (w, h, rgb) in self.grab_tiles(regions).items():
                        if name in ("swatch", "video"):
                            row[name] = tile_mean(rgb, w * h)
                            continue
                        # Whiteness: the readout's white digits have it, no card colour does,
                        # so a card change behind the digits is not a readout update.
                        grey = [max(0, min(rgb[i], rgb[i + 1], rgb[i + 2]) - 160) for i in range(0, len(rgb), 3)]
                        before = prev.get(name)
                        prev[name] = grey
                        row["ld" if name == "label" else "rd"] = (
                            None if before is None else round(sum(abs(a - b) for a, b in zip(grey, before)) / len(grey), 2))
                    bench["frames"].append(row)
                    n += 1
                    wait = t0 + n * period - time.perf_counter()
                    if wait > 0:
                        time.sleep(wait)
                bench["state"] = "done"
            except Exception as e:  # noqa: BLE001 — reported by bench_result
                log.exception("bench sample failed")
                bench["state"], bench["error"] = "error", repr(e)

        threading.Thread(target=run, daemon=True).start()
        return {"ok": True, "secs": secs, "fps": fps}

    def bench_stop(self):
        cur = getattr(self, "_bench", None)
        if cur:
            cur["stop"] = True
        return {"ok": True}

    def bench_result(self):
        cur = getattr(self, "_bench", None)
        if not cur:
            return {"state": "none"}
        if cur["state"] == "running":
            return {"state": "running", "frames": len(cur["frames"])}
        return {"state": cur["state"], "error": cur["error"], "started": cur["started"], "frames": cur["frames"]}

    def pick_window(self, exe, title):
        wins = [w for w in self.windows(exe) if not title or title.lower() in w["title"].lower()]
        if not wins:
            raise Refused(404, f"no visible {exe} window" + (f" titled like {title!r}" if title else ""))
        meeting = [w for w in wins if w["title"].startswith("Zoom Meeting")]
        return (meeting or sorted(wins, key=lambda w: -w["w"] * w["h"]))[0]


# ---------------------------------------------------------------- Windows
class Win(Base):
    def __init__(self):
        super().__init__()
        from ctypes import wintypes as W
        self.W = W
        u = self.u = ctypes.WinDLL("user32", use_last_error=True)
        g = self.g = ctypes.WinDLL("gdi32", use_last_error=True)
        k = self.k = ctypes.WinDLL("kernel32", use_last_error=True)
        d = self.d = ctypes.WinDLL("dwmapi")

        def fn(dll, name, res, *args):
            f = getattr(dll, name)
            f.restype, f.argtypes = res, list(args)

        # Physical pixels everywhere: a screenshot pixel is then a click coordinate.
        try:
            fn(u, "SetProcessDpiAwarenessContext", W.BOOL, W.HANDLE)
            ok = u.SetProcessDpiAwarenessContext(W.HANDLE(-4))  # PER_MONITOR_AWARE_V2
        except AttributeError:
            ok = False
        if not ok:
            try:
                ctypes.windll.shcore.SetProcessDpiAwareness(2)
            except Exception:
                u.SetProcessDPIAware()

        class RECT(ctypes.Structure):
            _fields_ = [("left", W.LONG), ("top", W.LONG), ("right", W.LONG), ("bottom", W.LONG)]

        class BIH(ctypes.Structure):
            _fields_ = [("biSize", W.DWORD), ("biWidth", W.LONG), ("biHeight", W.LONG),
                        ("biPlanes", W.WORD), ("biBitCount", W.WORD), ("biCompression", W.DWORD),
                        ("biSizeImage", W.DWORD), ("biXPelsPerMeter", W.LONG),
                        ("biYPelsPerMeter", W.LONG), ("biClrUsed", W.DWORD), ("biClrImportant", W.DWORD)]

        class BMI(ctypes.Structure):
            _fields_ = [("bmiHeader", BIH), ("bmiColors", W.DWORD * 3)]

        ULONG_PTR = ctypes.c_size_t

        class MOUSEINPUT(ctypes.Structure):
            _fields_ = [("dx", W.LONG), ("dy", W.LONG), ("mouseData", W.DWORD), ("dwFlags", W.DWORD),
                        ("time", W.DWORD), ("dwExtraInfo", ULONG_PTR)]

        class KEYBDINPUT(ctypes.Structure):
            _fields_ = [("wVk", W.WORD), ("wScan", W.WORD), ("dwFlags", W.DWORD), ("time", W.DWORD),
                        ("dwExtraInfo", ULONG_PTR)]

        class HARDWAREINPUT(ctypes.Structure):
            _fields_ = [("uMsg", W.DWORD), ("wParamL", W.WORD), ("wParamH", W.WORD)]

        class _U(ctypes.Union):
            _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]

        class INPUT(ctypes.Structure):
            _anonymous_ = ("u",)
            _fields_ = [("type", W.DWORD), ("u", _U)]

        class LASTINPUTINFO(ctypes.Structure):
            _fields_ = [("cbSize", W.UINT), ("dwTime", W.DWORD)]

        self.RECT, self.BMI, self.INPUT, self.LII = RECT, BMI, INPUT, LASTINPUTINFO
        self.MOUSEINPUT, self.KEYBDINPUT = MOUSEINPUT, KEYBDINPUT
        self.ENUMPROC = ctypes.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)
        P = ctypes.POINTER

        fn(u, "GetDC", W.HDC, W.HWND)
        fn(u, "ReleaseDC", ctypes.c_int, W.HWND, W.HDC)
        fn(u, "GetSystemMetrics", ctypes.c_int, ctypes.c_int)
        fn(u, "SetCursorPos", W.BOOL, ctypes.c_int, ctypes.c_int)
        fn(u, "SendInput", W.UINT, W.UINT, P(INPUT), ctypes.c_int)
        fn(u, "MapVirtualKeyW", W.UINT, W.UINT, W.UINT)
        fn(u, "GetForegroundWindow", W.HWND)
        fn(u, "GetWindowThreadProcessId", W.DWORD, W.HWND, P(W.DWORD))
        fn(u, "GetWindowTextLengthW", ctypes.c_int, W.HWND)
        fn(u, "GetWindowTextW", ctypes.c_int, W.HWND, W.LPWSTR, ctypes.c_int)
        fn(u, "IsWindowVisible", W.BOOL, W.HWND)
        fn(u, "IsIconic", W.BOOL, W.HWND)
        fn(u, "EnumWindows", W.BOOL, self.ENUMPROC, W.LPARAM)
        fn(u, "GetWindowRect", W.BOOL, W.HWND, P(RECT))
        fn(u, "ShowWindow", W.BOOL, W.HWND, ctypes.c_int)
        fn(u, "SetForegroundWindow", W.BOOL, W.HWND)
        fn(u, "BringWindowToTop", W.BOOL, W.HWND)
        fn(u, "AttachThreadInput", W.BOOL, W.DWORD, W.DWORD, W.BOOL)
        fn(u, "GetLastInputInfo", W.BOOL, P(LASTINPUTINFO))
        fn(u, "OpenInputDesktop", W.HANDLE, W.DWORD, W.BOOL, W.DWORD)
        fn(u, "CloseDesktop", W.BOOL, W.HANDLE)
        fn(g, "CreateCompatibleDC", W.HDC, W.HDC)
        fn(g, "CreateCompatibleBitmap", W.HBITMAP, W.HDC, ctypes.c_int, ctypes.c_int)
        fn(g, "SelectObject", W.HGDIOBJ, W.HDC, W.HGDIOBJ)
        fn(g, "BitBlt", W.BOOL, W.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
           W.HDC, ctypes.c_int, ctypes.c_int, W.DWORD)
        fn(g, "GetDIBits", ctypes.c_int, W.HDC, W.HBITMAP, W.UINT, W.UINT, W.LPVOID, P(BMI), W.UINT)
        fn(g, "StretchBlt", W.BOOL, W.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
           W.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, W.DWORD)
        fn(g, "SetStretchBltMode", ctypes.c_int, W.HDC, ctypes.c_int)
        fn(g, "SetBrushOrgEx", W.BOOL, W.HDC, ctypes.c_int, ctypes.c_int, W.LPVOID)
        fn(g, "DeleteObject", W.BOOL, W.HGDIOBJ)
        fn(g, "DeleteDC", W.BOOL, W.HDC)
        fn(k, "OpenProcess", W.HANDLE, W.DWORD, W.BOOL, W.DWORD)
        fn(k, "QueryFullProcessImageNameW", W.BOOL, W.HANDLE, W.DWORD, W.LPWSTR, P(W.DWORD))
        fn(k, "CloseHandle", W.BOOL, W.HANDLE)
        fn(k, "GetTickCount", W.DWORD)
        fn(k, "GetCurrentThreadId", W.DWORD)
        fn(k, "SetThreadExecutionState", W.ULONG, W.ULONG)
        fn(d, "DwmGetWindowAttribute", ctypes.c_long, W.HWND, W.DWORD, W.LPVOID, W.DWORD)

        self.our_last = None     # GetLastInputInfo time right after our own last input
        self.human_tick = None   # last input we know was not ours
        threading.Thread(target=self._awake_loop, daemon=True).start()

    # -- state
    def screen(self):
        m = self.u.GetSystemMetrics
        return m(76), m(77), m(78), m(79)

    def _exe(self, hwnd):
        pid = self.W.DWORD()
        self.u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        h = self.k.OpenProcess(0x1000, False, pid.value)  # QUERY_LIMITED_INFORMATION
        if not h:
            return ""
        buf, n = ctypes.create_unicode_buffer(1024), self.W.DWORD(1024)
        ok = self.k.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(n))
        self.k.CloseHandle(h)
        return os.path.basename(buf.value) if ok else ""

    def _title(self, hwnd):
        n = self.u.GetWindowTextLengthW(hwnd)
        buf = ctypes.create_unicode_buffer(n + 1)
        self.u.GetWindowTextW(hwnd, buf, n + 1)
        return buf.value

    def foreground(self):
        h = self.u.GetForegroundWindow()
        return (self._exe(h), self._title(h)) if h else ("", "")

    def locked(self):
        h = self.u.OpenInputDesktop(0, False, 0x0100)  # DESKTOP_SWITCHDESKTOP; NULL on the secure desktop
        if not h:
            return True
        self.u.CloseDesktop(h)
        return self.foreground()[0].lower() == "lockapp.exe"

    def _last_input(self):
        li = self.LII(cbSize=ctypes.sizeof(self.LII))
        self.u.GetLastInputInfo(ctypes.byref(li))
        return li.dwTime

    def human_idle_s(self):
        last = self._last_input()
        if last != self.our_last:          # input since ours (or before we ever sent any): a person
            self.human_tick = last
        if self.human_tick is None:
            return 1e9
        return ((self.k.GetTickCount() - self.human_tick) & 0xFFFFFFFF) / 1000.0

    def _send(self, *inputs):
        arr = (self.INPUT * len(inputs))(*inputs)
        self.u.SendInput(len(inputs), arr, ctypes.sizeof(self.INPUT))
        self.our_last = self._last_input()

    # -- windows
    def windows(self, exe=None):
        out = []

        def cb(hwnd, _):
            if not self.u.IsWindowVisible(hwnd):
                return True
            cloaked = self.W.DWORD()
            self.d.DwmGetWindowAttribute(hwnd, 14, ctypes.byref(cloaked), 4)  # DWMWA_CLOAKED
            title = self._title(hwnd)
            if cloaked.value or not title:
                return True
            name = self._exe(hwnd)
            if exe and name.lower() != exe.lower():
                return True
            r = self.RECT()
            if self.d.DwmGetWindowAttribute(hwnd, 9, ctypes.byref(r), ctypes.sizeof(r)) != 0:
                self.u.GetWindowRect(hwnd, ctypes.byref(r))   # 9 = EXTENDED_FRAME_BOUNDS
            out.append({"hwnd": hwnd, "exe": name, "title": title, "x": r.left, "y": r.top,
                        "w": r.right - r.left, "h": r.bottom - r.top,
                        "minimized": bool(self.u.IsIconic(hwnd))})
            return True

        proc = self.ENUMPROC(cb)
        self.u.EnumWindows(proc, 0)
        return out

    def front(self, exe, title=None):
        w = self.pick_window(exe, title)
        hwnd = w["hwnd"]
        if self.u.IsIconic(hwnd):
            self.u.ShowWindow(hwnd, 9)  # SW_RESTORE
        fg = self.u.GetForegroundWindow()
        if fg != hwnd:
            me, other = self.k.GetCurrentThreadId(), self.u.GetWindowThreadProcessId(fg, None) if fg else 0
            attached = bool(other) and other != me and self.u.AttachThreadInput(me, other, True)
            self.u.BringWindowToTop(hwnd)
            self.u.SetForegroundWindow(hwnd)
            if attached:
                self.u.AttachThreadInput(me, other, False)
            time.sleep(0.3)
            if self.u.GetForegroundWindow() != hwnd:   # foreground lock: a tap of Alt lifts it
                self._send(self._key(0x12, False), self._key(0x12, True))
                self.u.SetForegroundWindow(hwnd)
                time.sleep(0.3)
        w = self.pick_window(exe, title)
        w["front"] = self.u.GetForegroundWindow() == hwnd
        return w

    # -- screen
    def snap(self, x, y, w, h):
        hs = self.u.GetDC(None)
        hm = self.g.CreateCompatibleDC(hs)
        hb = self.g.CreateCompatibleBitmap(hs, w, h)
        old = self.g.SelectObject(hm, hb)
        try:
            self.g.BitBlt(hm, 0, 0, w, h, hs, x, y, 0x00CC0020 | 0x40000000)  # SRCCOPY | CAPTUREBLT
            bmi = self.BMI()
            bmi.bmiHeader.biSize = ctypes.sizeof(bmi.bmiHeader)
            bmi.bmiHeader.biWidth, bmi.bmiHeader.biHeight = w, -h   # top-down rows
            bmi.bmiHeader.biPlanes, bmi.bmiHeader.biBitCount = 1, 32
            buf = ctypes.create_string_buffer(w * h * 4)
            if not self.g.GetDIBits(hm, hb, 0, h, buf, ctypes.byref(bmi), 0):
                raise OSError("GetDIBits failed")
        finally:
            self.g.SelectObject(hm, old)
            self.g.DeleteObject(hb)
            self.g.DeleteDC(hm)
            self.u.ReleaseDC(None, hs)
        bgra = buf.raw
        rgb = bytearray(w * h * 3)
        rgb[0::3], rgb[1::3], rgb[2::3] = bgra[2::4], bgra[1::4], bgra[0::4]
        return png_encode(rgb, w, h)

    def grab_tiles(self, regions):
        """Each region shrunk to its bench tile by GDI (HALFTONE averages): name -> (w, h, rgb)."""
        hs = self.u.GetDC(None)
        out = {}
        try:
            for name, (x, y, w, h) in regions.items():
                tw, th = self.BENCH_TILES[name], self.BENCH_TILE_H
                hm = self.g.CreateCompatibleDC(hs)
                hb = self.g.CreateCompatibleBitmap(hs, tw, th)
                old = self.g.SelectObject(hm, hb)
                try:
                    self.g.SetStretchBltMode(hm, 4)  # HALFTONE
                    self.g.SetBrushOrgEx(hm, 0, 0, None)
                    self.g.StretchBlt(hm, 0, 0, tw, th, hs, x, y, w, h, 0x00CC0020 | 0x40000000)
                    bmi = self.BMI()
                    bmi.bmiHeader.biSize = ctypes.sizeof(bmi.bmiHeader)
                    bmi.bmiHeader.biWidth, bmi.bmiHeader.biHeight = tw, -th
                    bmi.bmiHeader.biPlanes, bmi.bmiHeader.biBitCount = 1, 32
                    buf = ctypes.create_string_buffer(tw * th * 4)
                    if not self.g.GetDIBits(hm, hb, 0, th, buf, ctypes.byref(bmi), 0):
                        raise OSError("GetDIBits failed")
                finally:
                    self.g.SelectObject(hm, old)
                    self.g.DeleteObject(hb)
                    self.g.DeleteDC(hm)
                bgra = buf.raw
                rgb = bytearray(tw * th * 3)
                rgb[0::3], rgb[1::3], rgb[2::3] = bgra[2::4], bgra[1::4], bgra[0::4]
                out[name] = (tw, th, rgb)
        finally:
            self.u.ReleaseDC(None, hs)
        return out

    # -- input
    def _mouse(self, flags, data=0, dx=0, dy=0):
        i = self.INPUT(type=0)
        i.mi = self.MOUSEINPUT(dx, dy, data & 0xFFFFFFFF, flags, 0, 0)
        return i

    def _key(self, vk, up, unicode_unit=None):
        i = self.INPUT(type=1)
        if unicode_unit is not None:
            i.ki = self.KEYBDINPUT(0, unicode_unit, 0x0004 | (0x0002 if up else 0), 0, 0)
        else:
            ext = 0x0001 if vk in (0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5B) else 0
            i.ki = self.KEYBDINPUT(vk, self.u.MapVirtualKeyW(vk, 0), ext | (0x0002 if up else 0), 0, 0)
        return i

    def click(self, x, y, double=False, button="left"):
        down, up = (0x0002, 0x0004) if button == "left" else (0x0008, 0x0010)
        self.u.SetCursorPos(x, y)
        time.sleep(0.05)
        for n in range(2 if double else 1):
            self._send(self._mouse(down))
            time.sleep(0.04)
            self._send(self._mouse(up))
            if double and n == 0:
                time.sleep(0.08)

    def type_text(self, text):
        for ch in text:
            if ch == "\n":
                self._send(self._key(0x0D, False), self._key(0x0D, True))
            elif ch == "\t":
                self._send(self._key(0x09, False), self._key(0x09, True))
            else:
                b = ch.encode("utf-16-le")
                for (unit,) in struct.iter_unpack("<H", b):
                    self._send(self._key(0, False, unit), self._key(0, True, unit))
            time.sleep(0.01)

    def key(self, vk, mods, count):
        for _ in range(count):
            seq = [self._key(m, False) for m in mods] + [self._key(vk, False), self._key(vk, True)]
            seq += [self._key(m, True) for m in reversed(mods)]
            self._send(*seq)
            time.sleep(0.05)

    def scroll(self, x, y, lines):
        self.u.SetCursorPos(x, y)
        time.sleep(0.05)
        self._send(self._mouse(0x0800, lines * 120))   # MOUSEEVENTF_WHEEL; + = up

    def wake(self, hours):
        self.awake_until = time.time() + hours * 3600
        self.k.SetThreadExecutionState(0x00000001 | 0x00000002)  # SYSTEM | DISPLAY required
        self._send(self._mouse(0x0001, dx=1), self._mouse(0x0001, dx=-1))  # turns the screen on

    def _awake_loop(self):
        while True:
            if time.time() < self.awake_until:
                self.k.SetThreadExecutionState(0x00000001 | 0x00000002)
            time.sleep(30)

    # -- Zoom
    def zoom_path(self):
        for p in (r"%APPDATA%\Zoom\bin\Zoom.exe", r"%ProgramFiles%\Zoom\bin\Zoom.exe",
                  r"%ProgramFiles(x86)%\Zoom\bin\Zoom.exe"):
            p = os.path.expandvars(p)
            if os.path.isfile(p):
                return p
        return None

    def zoom_running(self):
        out = subprocess.run(["tasklist", "/FI", "IMAGENAME eq Zoom.exe", "/NH", "/FO", "CSV"],
                             capture_output=True, text=True, creationflags=0x08000000).stdout
        return '"zoom.exe"' in out.lower()

    def cdp_ports(self):
        """The DevTools port of each of Zoom's WebView2 browsers. Zoom runs one for its own pages
        and another (under zWebview2Agent, profile '…_ipcmt') for apps in a meeting; with a fixed
        port only the first got it (2026-12-03), so each picks its own (port 0) and writes it to
        DevToolsActivePort in its profile."""
        out = []
        base = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Zoom", "data")
        for f in sorted(glob.glob(os.path.join(base, "WebviewCache*", "*", "EBWebView", "DevToolsActivePort"))):
            try:
                with open(f) as fh:
                    port = int(fh.readline().strip())
            except (OSError, ValueError):
                continue
            if port_open(port):   # the file outlives the browser
                out.append({"port": port, "profile": os.path.basename(os.path.dirname(os.path.dirname(f)))})
        return out

    def zoom_start(self, url=None):
        p = self.zoom_path()
        if not p:
            raise Refused(404, "Zoom is not installed on the PC")
        env = dict(os.environ)
        # Chromium reports navigator.webdriver = true under --remote-debugging-port=0, and
        # posthog-js then takes the page for a bot and drops every event (#195: B's Timer looked
        # silent in PostHog for a reason no real user has). The second switch turns that off.
        env["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = (
            "--remote-debugging-port=0 --disable-blink-features=AutomationControlled")
        subprocess.Popen([p] + ([f"--url={url}"] if url else []), env=env, close_fds=True,
                         creationflags=0x00000008 | 0x00000200)  # DETACHED, NEW_PROCESS_GROUP

    def zoom_open(self, url):
        os.startfile(url)

    def zoom_quit(self):
        subprocess.run(["taskkill", "/IM", "Zoom.exe", "/F", "/T"], capture_output=True,
                       creationflags=0x08000000)


# ---------------------------------------------------------------- stand-in for tests
class Fake(Base):
    def __init__(self):
        super().__init__()
        self.actions, self.front_exe, self.human_at, self.is_locked, self.zoom = [], "Zoom.exe", 0.0, False, False
        self.cdp = []

    def cdp_ports(self):
        return [{"port": p, "profile": f"fake{i}"} for i, p in enumerate(self.cdp) if port_open(p)]

    def screen(self):
        return 0, 0, 1600, 900

    def foreground(self):
        return self.front_exe, "Zoom Meeting" if self.front_exe == "Zoom.exe" else "Something else"

    def locked(self):
        return self.is_locked

    def human_idle_s(self):
        return time.time() - self.human_at if self.human_at else 1e9

    def windows(self, exe=None):
        w = [{"hwnd": 1, "exe": "Zoom.exe", "title": "Zoom Meeting", "x": 100, "y": 50, "w": 1200,
              "h": 800, "minimized": False}] if self.zoom else []
        return [x for x in w if not exe or x["exe"].lower() == exe.lower()]

    def front(self, exe, title=None):
        w = self.pick_window(exe, title)
        self.front_exe = w["exe"]
        self.actions.append(["front", exe])
        return dict(w, front=True)

    def snap(self, x, y, w, h):
        rows = b"".join(bytes(((y + r) * 255 // 900, 90, 200)) * w for r in range(h))
        return png_encode(rows, w, h)

    def grab_tiles(self, regions):
        # A green swatch and card, and readouts whose digits change every second.
        tick = int(time.time()) % 2
        colors = {"swatch": (22, 163, 74), "video": (45, 142, 83)}
        out = {}
        for name in regions:
            tw, th = self.BENCH_TILES[name], self.BENCH_TILE_H
            c = colors.get(name, (200 * tick, 200 * tick, 200 * tick))
            out[name] = (tw, th, bytearray(bytes(c) * (tw * th)))
        return out

    def click(self, x, y, double=False, button="left"):
        self.actions.append(["click", x, y, double, button])

    def type_text(self, text):
        self.actions.append(["type", text])

    def key(self, vk, mods, count):
        self.actions.append(["key", vk, mods, count])

    def scroll(self, x, y, lines):
        self.actions.append(["scroll", x, y, lines])

    def wake(self, hours):
        self.awake_until = time.time() + hours * 3600
        self.actions.append(["wake", hours])

    def zoom_path(self):
        return r"C:\fake\Zoom.exe"

    def zoom_running(self):
        return self.zoom

    def zoom_start(self, url=None):
        self.zoom = True
        self.actions.append(["zoom_start", url])

    def zoom_open(self, url):
        self.actions.append(["zoom_open", url])

    def zoom_quit(self):
        self.zoom = False
        self.actions.append(["zoom_quit"])


# ---------------------------------------------------------------- HTTP
VK = {"enter": 0x0D, "return": 0x0D, "tab": 0x09, "esc": 0x1B, "escape": 0x1B, "backspace": 0x08,
      "delete": 0x2E, "del": 0x2E, "space": 0x20, "left": 0x25, "up": 0x26, "right": 0x27,
      "down": 0x28, "home": 0x24, "end": 0x23, "pgup": 0x21, "pageup": 0x21, "pgdn": 0x22,
      "pagedown": 0x22, "insert": 0x2D, **{f"f{i}": 0x6F + i for i in range(1, 13)}}
MODS = {"ctrl": 0x11, "control": 0x11, "shift": 0x10, "alt": 0x12, "win": 0x5B}


def vk_of(name):
    n = name.lower()
    if n in VK:
        return VK[n]
    if len(n) == 1 and n.isalnum():
        return ord(n.upper())
    raise ValueError(f"unknown key {name!r}")


def make_routes(B):
    def xy(q):
        return int(q["x"]), int(q["y"])

    def app(q):
        return q.get("app", "Zoom.exe")

    def ping(q, _):
        return B.ping()

    def snap(q, _):
        x, y, w, h = B.clamp(q)
        return B.snap(x, y, w, h), "image/png", {"X-Region": f"{x},{y},{w},{h}"}

    def windows(q, _):
        return [{k: v for k, v in w.items() if k != "hwnd"} for w in B.windows(q.get("exe") or None)]

    def front(q, _):
        B.guard()
        w = B.front(q.get("exe", "Zoom.exe"), q.get("title"))
        return {k: v for k, v in w.items() if k != "hwnd"}

    def click(q, _):
        B.guard(app(q))
        B.click(*xy(q), double=q.get("double") == "1", button=q.get("button", "left"))
        return {"ok": True}

    def type_(q, body):
        B.guard(app(q))
        B.type_text(body.decode("utf-8"))
        return {"ok": True, "chars": len(body.decode("utf-8"))}

    def key(q, _):
        B.guard(app(q))
        mods = [MODS[m.lower()] for m in q.get("mods", "").split(",") if m]
        B.key(vk_of(q["name"]), mods, max(1, min(100, int(q.get("count", "1")))))
        return {"ok": True}

    def scroll(q, _):
        B.guard(app(q))
        B.scroll(*xy(q), int(q["lines"]))
        return {"ok": True}

    def awake(q, _):
        B.wake(float(q.get("hours", "4")))
        return {"ok": True, "until": time.strftime("%H:%M", time.localtime(B.awake_until))}

    def zoom_start(q, _):
        B.guard()
        if B.zoom_running():
            return {"ok": True, "how": "already running", "cdp_note": "restart Zoom for the DevTools ports"}
        B.zoom_start()
        return {"ok": True, "how": "started"}

    def zoom_join(q, _):
        B.guard()
        confno, pwd = q["confno"], q.get("pwd", "")
        if not re.fullmatch(r"\d{9,12}", confno):
            raise ValueError("confno must be 9-12 digits")
        if pwd and not re.fullmatch(r"[A-Za-z0-9._-]{1,64}", pwd):
            raise ValueError("unexpected characters in pwd")
        url = f"zoommtg://zoom.us/join?action=join&confno={confno}" + (f"&pwd={pwd}" if pwd else "")
        if B.zoom_running():
            B.zoom_open(url)
            return {"ok": True, "how": "url"}
        B.zoom_start(url)
        return {"ok": True, "how": "started"}

    def zoom_quit(q, _):
        B.zoom_quit()
        return {"ok": True}

    def bench_start(q, body):
        req = json.loads(body.decode("utf-8") or "{}")
        regions = {}
        for name, r in (req.get("regions") or {}).items():
            x, y, w, h = B.clamp({"x": r[0], "y": r[1], "w": r[2], "h": r[3]})
            regions[name] = (x, y, w, h)
        return B.bench_start(regions, req.get("secs", 60), req.get("fps", 30))

    routes = {
        ("POST", "/bench/start"): bench_start, ("POST", "/bench/stop"): lambda q, _: B.bench_stop(),
        ("GET", "/bench/result"): lambda q, _: B.bench_result(),
        ("GET", "/ping"): ping, ("GET", "/snap"): snap, ("GET", "/windows"): windows,
        ("GET", "/cdp"): lambda q, _: B.cdp_ports(),
        ("POST", "/front"): front, ("POST", "/click"): click, ("POST", "/type"): type_,
        ("POST", "/key"): key, ("POST", "/scroll"): scroll, ("POST", "/awake"): awake,
        ("POST", "/zoom/start"): zoom_start, ("POST", "/zoom/join"): zoom_join,
        ("POST", "/zoom/quit"): zoom_quit,
    }
    if isinstance(B, Fake):
        def fake_set(q, _):
            if "front" in q:
                B.front_exe = q["front"]
            if "human" in q:
                B.human_at = time.time() if q["human"] == "1" else 0.0
            if "locked" in q:
                B.is_locked = q["locked"] == "1"
            if "zoom" in q:
                B.zoom = q["zoom"] == "1"
            if "cdp" in q:
                B.cdp = [int(p) for p in q["cdp"].split(",") if p]
            return {"ok": True}

        routes[("POST", "/fake/set")] = fake_set
        routes[("GET", "/fake/actions")] = lambda q, _: B.actions
    return routes


def serve(B, port, token):
    routes, lock = make_routes(B), threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        server_version = "tt-zoom-agent/" + VERSION

        def log_message(self, fmt, *args):
            log.info(fmt, *args)

        def _reply(self, code, body, ctype="application/json", headers=None):
            if not isinstance(body, (bytes, bytearray)):
                body = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _handle(self, method):
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]").lower()
            if host not in ("127.0.0.1", "localhost"):
                return self._reply(403, {"error": "Host must be 127.0.0.1 or localhost"})
            if not hmac.compare_digest(self.headers.get("X-Agent-Token", ""), token):
                return self._reply(401, {"error": "bad or missing X-Agent-Token"})
            u = urlparse(self.path)
            fn = routes.get((method, u.path))
            if not fn:
                return self._reply(404, {"error": f"no route {method} {u.path}"})
            q = {k: v[-1] for k, v in parse_qs(u.query, keep_blank_values=True).items()}
            n = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(n) if n else b""
            try:
                with lock:
                    res = fn(q, body)
            except Refused as e:
                log.info("refused %s: %s", u.path, e)
                return self._reply(e.code, {"error": str(e), "refused": True})
            except (ValueError, KeyError) as e:
                return self._reply(400, {"error": f"bad request: {e}"})
            except Exception as e:  # noqa: BLE001 — report, keep serving
                log.exception("%s failed", u.path)
                return self._reply(500, {"error": repr(e)})
            if isinstance(res, tuple):
                return self._reply(200, *res)
            return self._reply(200, res)

        def do_GET(self):
            self._handle("GET")

        def do_POST(self):
            self._handle("POST")

    class Server(ThreadingHTTPServer):
        # Unix: rebind straight after a restart. Windows: SO_REUSEADDR would let a second agent
        # share the port, and without it Windows rebinds past TIME_WAIT anyway.
        allow_reuse_address = os.name != "nt"
        daemon_threads = True

    srv = Server(("127.0.0.1", port), Handler)
    log.info("listening on 127.0.0.1:%d (%s)", port, type(B).__name__)
    srv.serve_forever()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--home", default=os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"),
                                                   "tt-zoom-agent"))
    ap.add_argument("--fake", action="store_true")
    a = ap.parse_args()
    os.makedirs(a.home, exist_ok=True)
    logfile = os.path.join(a.home, "agent.log")
    if os.path.exists(logfile) and os.path.getsize(logfile) > 2_000_000:
        os.replace(logfile, logfile + ".1")
    if sys.stderr is None:  # pythonw: no console
        sys.stdout = sys.stderr = open(logfile, "a", buffering=1, encoding="utf-8")
    logging.basicConfig(filename=logfile, level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    tok_path = os.path.join(a.home, "token")
    if not os.path.exists(tok_path):
        with open(tok_path, "w") as f:
            f.write(secrets.token_urlsafe(24))
    with open(tok_path) as f:
        token = f.read().strip()
    B = Fake() if a.fake else Win()
    try:
        serve(B, a.port, token)
    except OSError as e:
        log.error("cannot listen on %d (another agent running?): %s", a.port, e)
        sys.exit(1)


if __name__ == "__main__":
    main()
