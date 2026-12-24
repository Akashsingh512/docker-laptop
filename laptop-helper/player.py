"""Background music player for Mini Gadget Helper.

A separate, hidden Brave (or Chrome/Edge) window that only the helper uses. The helper drives it
through the browser's DevTools protocol on 127.0.0.1, so changing songs never needs the window in
front, never sends key presses, and never steals focus. Standard library only.
"""
import base64
import ctypes
import json
import os
import socket
import struct
import subprocess
import threading
import time
import urllib.request
from ctypes import wintypes

user32 = ctypes.windll.user32
user32.GetWindowLongPtrW.restype = ctypes.c_ssize_t
user32.GetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int]
user32.SetWindowLongPtrW.restype = ctypes.c_ssize_t
user32.SetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_ssize_t]
_GWL_EXSTYLE, _WS_EX_TOOLWINDOW, _WS_EX_APPWINDOW, _WS_EX_LAYERED = -20, 0x80, 0x40000, 0x80000
_EnumProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)


class _WS:
    """Tiny WebSocket client (text frames only), enough for DevTools."""

    def __init__(self, url, timeout=10):
        assert url.startswith('ws://')
        hostport, path = url[5:].split('/', 1)
        host, port = hostport.split(':')
        if host not in ('127.0.0.1', 'localhost'):
            raise ValueError('DevTools must be local')
        self.s = socket.create_connection((host, int(port)), timeout=timeout)
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall((f'GET /{path} HTTP/1.1\r\nHost: {hostport}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
                        f'Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n').encode())
        resp = b''
        while b'\r\n\r\n' not in resp:
            chunk = self.s.recv(4096)
            if not chunk:
                raise ConnectionError('DevTools closed the connection')
            resp += chunk
        head, self.buf = resp.split(b'\r\n\r\n', 1)
        if b' 101 ' not in head.split(b'\r\n')[0]:
            raise ConnectionError('DevTools refused: ' + head.split(b'\r\n')[0].decode(errors='replace'))

    def send(self, text):
        data = text.encode()
        mask = os.urandom(4)
        n = len(data)
        hdr = bytes([0x81]) + (bytes([0x80 | n]) if n < 126 else
                               bytes([0x80 | 126]) + struct.pack('>H', n) if n < 65536 else
                               bytes([0x80 | 127]) + struct.pack('>Q', n))
        self.s.sendall(hdr + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def _read(self, n):
        while len(self.buf) < n:
            chunk = self.s.recv(65536)
            if not chunk:
                raise ConnectionError('DevTools closed the connection')
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def recv(self):
        parts = []
        while True:
            b1, b2 = self._read(2)
            n = b2 & 0x7F
            if n == 126:
                n = struct.unpack('>H', self._read(2))[0]
            elif n == 127:
                n = struct.unpack('>Q', self._read(8))[0]
            payload = self._read(n)
            op = b1 & 0x0F
            if op == 8:
                raise ConnectionError('DevTools closed the connection')
            if op in (1, 0, 2):
                parts.append(payload)
                if b1 & 0x80:
                    return b''.join(parts).decode(errors='replace')

    def close(self):
        try:
            self.s.close()
        except OSError:
            pass


class Player:
    def __init__(self, browser_exe, data_dir, port=29229, log=None):
        self.exe = browser_exe
        self.dir = data_dir
        self.port = port
        self.log = log
        self.lock = threading.RLock()
        self.pid_file = os.path.join(data_dir, 'player.pid')
        self.extra_args = []      # tests add --mute-audio here
        self.shown = False
        self._kick_id = 0

    # ---------- browser process ----------
    def _http(self, path, method='GET', timeout=3):
        req = urllib.request.Request(f'http://127.0.0.1:{self.port}{path}', method=method)
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode() or 'null')

    def running(self):
        try:
            self._http('/json/version', timeout=1.5)
            return True
        except Exception:
            return False

    def _pid(self):
        try:
            return int(open(self.pid_file).read().strip())
        except Exception:
            return 0

    def windows(self):
        """Top-level windows of the player's browser process."""
        pid = self._pid()
        found = []
        if not pid:
            return found

        def cb(h, _):
            p = wintypes.DWORD()
            user32.GetWindowThreadProcessId(h, ctypes.byref(p))
            if p.value == pid:
                b = ctypes.create_unicode_buffer(64)
                user32.GetClassNameW(h, b, 64)
                if b.value == 'Chrome_WidgetWin_1' and user32.GetWindowTextLengthW(h) > 0:
                    found.append(h)
            return True
        user32.EnumWindows(_EnumProc(cb), 0)
        return found

    # A window hidden with SW_HIDE stops drawing frames, and YouTube's player then never starts
    # (stuck at 0:00). So the window stays "shown" for Windows, but fully transparent, off-screen,
    # out of the taskbar and Alt+Tab, and never activated.
    def _cloaked(self, h):
        ex = user32.GetWindowLongPtrW(h, _GWL_EXSTYLE)
        r = wintypes.RECT()
        user32.GetWindowRect(h, ctypes.byref(r))
        return bool(user32.IsWindowVisible(h)) and ex & _WS_EX_LAYERED and ex & _WS_EX_TOOLWINDOW and r.left <= -20000

    def hide(self):
        for h in self.windows():
            if self._cloaked(h):
                continue
            user32.ShowWindow(h, 0)   # hide first so the taskbar drops its button
            ex = user32.GetWindowLongPtrW(h, _GWL_EXSTYLE)
            user32.SetWindowLongPtrW(h, _GWL_EXSTYLE, (ex | _WS_EX_TOOLWINDOW | _WS_EX_LAYERED) & ~_WS_EX_APPWINDOW)
            user32.SetLayeredWindowAttributes(h, 0, 0, 2)          # LWA_ALPHA 0: invisible
            # SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW
            user32.SetWindowPos(h, 0, -32000, -32000, 0, 0, 0x1 | 0x4 | 0x10 | 0x40)
        self.shown = False

    def show(self):
        """Bring the player window up (to sign in to YouTube once, for example)."""
        self.ensure()
        for h in self.windows():
            user32.ShowWindow(h, 0)
            ex = user32.GetWindowLongPtrW(h, _GWL_EXSTYLE)
            user32.SetWindowLongPtrW(h, _GWL_EXSTYLE, (ex | _WS_EX_APPWINDOW) & ~(_WS_EX_TOOLWINDOW | _WS_EX_LAYERED))
            user32.ShowWindow(h, 9)
            user32.MoveWindow(h, 80, 60, 1200, 800, True)
            user32.SetForegroundWindow(h)
        self.shown = bool(self.windows())
        return self.shown

    def visible(self):
        return self.shown and any(user32.IsWindowVisible(h) for h in self.windows())

    def ensure(self):
        with self.lock:
            if self.running():
                return
            if not self.exe or not os.path.isfile(self.exe):
                raise RuntimeError('Brave / Chrome not found for the background player')
            os.makedirs(self.dir, exist_ok=True)
            fg = user32.GetForegroundWindow()
            args = [self.exe, f'--user-data-dir={self.dir}', f'--remote-debugging-port={self.port}',
                    '--remote-debugging-address=127.0.0.1', '--no-first-run', '--no-default-browser-check',
                    '--autoplay-policy=no-user-gesture-required', '--hide-crash-restore-bubble',
                    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
                    '--disable-backgrounding-occluded-windows', '--window-position=-32000,-32000',
                    '--window-size=1200,800', *self.extra_args, 'about:blank']
            p = subprocess.Popen(args, close_fds=True)
            with open(self.pid_file, 'w') as f:
                f.write(str(p.pid))
            end = time.time() + 15
            while time.time() < end:
                self.hide()
                if self.running():
                    break
                time.sleep(0.1)
            for _ in range(20):   # the window can appear a moment after DevTools is up
                self.hide()
                time.sleep(0.1)
            if fg and user32.GetForegroundWindow() != fg:
                user32.SetForegroundWindow(fg)
            if not self.running():
                raise RuntimeError('The background player did not start')
            if self.log:
                self.log.info('Background player started (pid %s)', p.pid)

    # ---------- page control ----------
    def _page(self):
        """The player's one tab. Any other tab is closed: a second tab in front (Brave sometimes restores
        the old tab next to a new blank one after a restart) leaves the song's tab undrawn in the
        background, and YouTube then sits at 0:00 forever."""
        pages = [t for t in self._http('/json/list') if t.get('type') == 'page']
        if not pages:
            return self._http('/json/new?about:blank', method='PUT')
        music = [t for t in pages if 'youtube.com' in t.get('url', '')]
        keep = (music or pages)[0]
        extra = [t for t in pages if t.get('id') != keep.get('id')]
        for t in extra:
            try:
                self._http(f"/json/close/{t['id']}")
            except Exception:
                pass
        if extra:
            if self.log:
                self.log.info('Background player: closed %d extra tab(s)', len(extra))
            try:
                self._cdp_raw(keep, [('Page.bringToFront', {})])
            except Exception:
                pass
        return keep

    def _cdp(self, steps, wait_events=0.0):
        """Run DevTools commands on the player page. Any 'Leave site?' box is accepted automatically."""
        return self._cdp_raw(self._page(), steps, wait_events)

    def _cdp_raw(self, page, steps, wait_events=0.0):
        ws = _WS(page['webSocketDebuggerUrl'])
        results = []
        try:
            ws.s.settimeout(10)
            msg_id = 0

            def call(method, params=None):
                nonlocal msg_id
                msg_id += 1
                ws.send(json.dumps({'id': msg_id, 'method': method, 'params': params or {}}))
                while True:
                    m = json.loads(ws.recv())
                    if m.get('method') == 'Page.javascriptDialogOpening':
                        ws.send(json.dumps({'id': 900000 + msg_id, 'method': 'Page.handleJavaScriptDialog', 'params': {'accept': True}}))
                    if m.get('id') == msg_id:
                        return m
            call('Page.enable')
            for method, params in steps:
                results.append(call(method, params))
            end = time.time() + wait_events
            ws.s.settimeout(0.3)
            while time.time() < end:
                try:
                    m = json.loads(ws.recv())
                except (socket.timeout, TimeoutError):
                    continue
                if m.get('method') == 'Page.javascriptDialogOpening':
                    ws.send(json.dumps({'id': 999999, 'method': 'Page.handleJavaScriptDialog', 'params': {'accept': True}}))
        finally:
            ws.close()
        return results

    def _eval(self, js):
        r = self._cdp([('Runtime.evaluate', {'expression': js, 'returnByValue': True, 'awaitPromise': True})])
        return ((r[0].get('result') or {}).get('result') or {}).get('value')

    _STATE_JS = ("(()=>{const v=document.querySelector('video');if(!v)return 'none';"
                 "if(v.paused&&v.readyState>1){v.play().catch(()=>{});return 'started'}"
                 "return (!v.paused&&v.readyState>2&&v.currentTime>0)?'playing':'wait'})()")

    def _state(self):
        try:
            return self._eval(self._STATE_JS)
        except Exception:
            return None

    def _restart(self, url):
        """Last resort for a song that won't start: a fresh player, then the song again."""
        if self.log:
            self.log.info('Background player: still stuck, restarting the player')
        with self.lock:
            self.quit()
            for _ in range(30):
                if not self.running():
                    break
                time.sleep(0.2)
            self.ensure()
            self.hide()
            self._cdp([('Page.navigate', {'url': url})], wait_events=0.8)

    def play(self, url, wait=3.0):
        """Open the song and return quickly (the phone is waiting). True if it is already playing;
        otherwise a background thread keeps nudging it for up to 25 s."""
        with self.lock:
            self.ensure()
            self.hide()
            self._cdp([('Page.navigate', {'url': url})], wait_events=0.8)
            self._kick_id += 1
            kid = self._kick_id
        end = time.time() + wait
        while time.time() < end:
            time.sleep(0.4)
            if self._state() in ('playing', 'started'):
                return True
        threading.Thread(target=self._kick, args=(kid,), kwargs={'url': url}, daemon=True).start()
        return False

    def _kick(self, kid, seconds=40, url=None):
        start = time.time()
        end = start + seconds
        reloaded = restarted = False
        while time.time() < end and kid == self._kick_id:
            self.hide()
            st = self._state()
            if st == 'playing':
                return
            if not reloaded and time.time() - start > 10:
                # stuck loading (spinner forever): a fresh load of the same song usually fixes it
                reloaded = True
                if self.log:
                    self.log.info('Background player: song stuck loading, reloading it')
                try:
                    with self.lock:
                        self._cdp([('Page.reload', {'ignoreCache': True})], wait_events=0.8)
                except Exception:
                    pass
            if url and not restarted and time.time() - start > 22:
                restarted = True
                try:
                    self._restart(url)
                except Exception:
                    if self.log:
                        self.log.exception('Background player restart')
            time.sleep(0.5)
        if kid == self._kick_id and self.log:
            self.log.warning('Background player: song did not start within %ss', seconds)

    def is_playing(self):
        if not self.running():
            return False
        try:
            # really playing: not paused, has data and is moving (a song stuck loading doesn't count)
            return self._eval("(()=>{const v=document.querySelector('video');return !!(v&&!v.paused&&v.readyState>2&&v.currentTime>0)})()") is True
        except Exception:
            return False

    def skip(self, direction):
        """Next / previous on the player's YouTube Music page."""
        sel = '.next-button' if direction == 'next' else '.previous-button'
        js = (f"(()=>{{const b=document.querySelector('ytmusic-player-bar {sel}');if(b){{b.click();return true}}"
              "const v=document.querySelector('video');"
              + ("const n=document.querySelector('.ytp-next-button');if(n){n.click();return true}" if direction == 'next' else
                 "if(v){v.currentTime=0;return true}") + "return false})()")
        try:
            return self._eval(js) is True
        except Exception:
            return False

    def quit(self):
        try:
            page = self._http('/json/version')
            ws = _WS(page['webSocketDebuggerUrl'])
            ws.send(json.dumps({'id': 1, 'method': 'Browser.close'}))
            ws.close()
        except Exception:
            pass
