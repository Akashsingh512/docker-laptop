"""Waking the screen, "Screen off" without locking, brightness, closing the window in front."""
from .windows import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


def wake_screen():
    ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED = 0x80000000, 0x2, 0x1
    ctypes.windll.kernel32.SetThreadExecutionState(ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED)
    mouse_move(1, 1)
    time.sleep(0.05)
    mouse_move(-1, -1)


# ---------- "Screen off" without locking ----------
# This laptop uses Modern Standby: turning the display off makes Windows sleep and ask for the PIN.
# So instead we dim the backlight to 0 and cover the screen with a black window while keeping
# Windows awake. "Wake screen" (or any key / click on the laptop) brings it straight back.
_black = {'on': False, 'close': False, 'prev': None}


def _ps(cmd, timeout=8):
    r = subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd],
                       capture_output=True, text=True, timeout=timeout, creationflags=0x08000000)
    return r.stdout.strip()


class _PSWorker:
    """One PowerShell (psworker.ps1) kept open: brightness and the app list answer in ~0.1 s instead of ~1 s.
    It only knows a few fixed commands; nothing from the phone is passed as code."""

    def __init__(self, script):
        self.script = script
        self.proc = None
        self.lines = None
        self.lock = threading.Lock()

    def _start(self):
        import queue
        self.proc = subprocess.Popen(
            ['powershell', '-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File', self.script],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, creationflags=0x08000000)
        self.lines = q = queue.Queue()
        out = self.proc.stdout

        def pump():
            for raw in iter(out.readline, b''):
                q.put(raw.decode('utf-8', 'replace').rstrip('\r\n').lstrip('\ufeff'))
            q.put(None)
        threading.Thread(target=pump, daemon=True).start()

    def call(self, cmd, timeout=10):
        import queue
        with self.lock:
            if not self.proc or self.proc.poll() is not None:
                self._start()
            self.proc.stdin.write((cmd + '\n').encode('utf-8'))
            self.proc.stdin.flush()
            got, end = [], time.time() + timeout
            while True:
                try:
                    line = self.lines.get(timeout=max(0.05, end - time.time()))
                except queue.Empty:
                    self.proc.kill()          # stuck: start a fresh one next time
                    self.proc = None
                    raise TimeoutError('The laptop took too long to answer')
                if line is None:
                    self.proc = None
                    raise RuntimeError('PowerShell helper stopped')
                if line == '<<END>>':
                    break
                got.append(line)
            text = '\n'.join(got).strip()
            if text.startswith('ERR '):
                raise RuntimeError(text[4:])
            return text


PSW = _PSWorker(os.path.join(HERE, 'psworker.ps1'))
NO_BRIGHTNESS = "Brightness can't be changed on this screen (an external monitor uses its own buttons)"


def _get_brightness():
    try:
        v = PSW.call('bri-get', 8)
        return int(v) if v.isdigit() else None
    except Exception:
        return None


def _set_brightness(v):
    try:
        PSW.call(f'bri-set {max(0, min(100, int(v)))}', 8)
    except Exception:
        pass


def brightness(level=None):
    """Read or set the laptop screen brightness (0-100)."""
    try:
        if level is None:
            v = PSW.call('bri-get', 8)
        else:
            v = PSW.call(f'bri-set {max(0, min(100, int(level)))}', 8)
    except TimeoutError:
        raise
    except Exception as e:
        log.info('brightness: %s', e)
        raise RuntimeError(NO_BRIGHTNESS)
    if not v.isdigit():
        raise RuntimeError(NO_BRIGHTNESS)
    return {'level': int(v)}


def _keep_awake(on):
    ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED = 0x80000000, 0x2, 0x1
    flags = ES_CONTINUOUS | (ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED if on else 0)
    ctypes.windll.kernel32.SetThreadExecutionState(ctypes.c_uint(flags))


def _blackout_thread():
    import tkinter as tk
    _keep_awake(True)  # this thread lives as long as the black screen, so the flag holds
    root = tk.Tk()
    root.title('Mini Gadget screen off')
    root.configure(bg='black', cursor='none')
    # cover every monitor (virtual screen)
    gsm = user32.GetSystemMetrics
    x, y, w, h = gsm(76), gsm(77), gsm(78), gsm(79)
    root.overrideredirect(True)
    root.geometry(f'{w}x{h}+{x}+{y}')
    root.attributes('-topmost', True)
    started = time.time()

    def close(_e=None):
        if time.time() - started > 1.5:  # ignore the click/keys that started it
            _black['close'] = True

    root.bind('<Key>', close)
    root.bind('<Button>', close)
    root.bind('<Motion>', lambda e: close() if time.time() - started > 3 else None)

    def poll():
        if _black['close']:
            root.destroy()
            return
        root.attributes('-topmost', True)
        root.after(300, poll)
    root.after(300, poll)
    try:
        root.focus_force()
        root.mainloop()
    finally:
        _keep_awake(False)
        _black['on'] = False
        if _black['prev'] is not None:
            _set_brightness(_black['prev'])


def blackout_on():
    if _black['on']:
        return
    _black.update(on=True, close=False, prev=_get_brightness())
    threading.Thread(target=_blackout_thread, daemon=True).start()
    threading.Thread(target=_set_brightness, args=(0,), daemon=True).start()


def blackout_off():
    if _black['on']:
        _black['close'] = True
    wake_screen()


def close_front_window():
    """Close the app window in front, like clicking its X. Never touches the desktop or taskbar
    (Alt+F4 there would open the Shut down box)."""
    h = user32.GetForegroundWindow()
    if not h:
        return 'No window is in front'
    root = user32.GetAncestor(h, 3) or h  # GA_ROOTOWNER: the real app window, not a popup inside it
    cls = _class_name(root)
    if cls in SHELL_CLASSES or _class_name(h) in SHELL_CLASSES:
        return 'Nothing to close — the desktop is in front'
    if _black['on']:
        return 'The screen is off — tap Wake screen first'
    if _is_elevated(root) and not _me_elevated():
        raise RuntimeError(f'"{_window_title(root) or "That window"}" is running as administrator, so Windows '
                           'won\'t let the helper close it. Close it on the laptop.')
    title = _window_title(root)
    user32.PostMessageW(root, 0x0112, 0xF060, 0)  # WM_SYSCOMMAND / SC_CLOSE = the X button
    time.sleep(0.6)
    if user32.IsWindow(root) and user32.IsWindowVisible(root) and user32.GetForegroundWindow() == root:
        # some apps ignore SC_CLOSE; fall back to a plain close request, then the real Alt+F4
        user32.PostMessageW(root, 0x0010, 0, 0)    # WM_CLOSE
        time.sleep(0.5)
        if user32.IsWindow(root) and user32.IsWindowVisible(root) and user32.GetForegroundWindow() == root:
            press_combo([KEYS['alt'], KEYS['f4']])
            time.sleep(0.4)
    if user32.IsWindow(root) and user32.IsWindowVisible(root):
        return f'Asked "{title[:40]}" to close — it may be asking to save'
    return f'Closed {title[:40]}' if title else 'Closed'


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
