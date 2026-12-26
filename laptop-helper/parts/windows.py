"""Open windows: which app is in front, focusing, closing apps, small previews."""
from .media import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


# ---------- close the window in front ----------
user32.GetAncestor.restype = wintypes.HWND
user32.GetAncestor.argtypes = (wintypes.HWND, wintypes.UINT)
user32.GetClassNameW.argtypes = (wintypes.HWND, wintypes.LPWSTR, ctypes.c_int)
user32.GetWindowThreadProcessId.argtypes = (wintypes.HWND, ctypes.POINTER(wintypes.DWORD))
user32.IsWindow.argtypes = (wintypes.HWND,)
user32.PostMessageW.argtypes = (wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)
SHELL_CLASSES = {'Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'Windows.UI.Core.CoreWindow',
                 'NotifyIconOverflowWindow', 'TopLevelWindowForOverflowXamlIsland', 'XamlExplorerHostIslandWindow'}


def _class_name(h):
    b = ctypes.create_unicode_buffer(256)
    user32.GetClassNameW(h, b, 256)
    return b.value


def _is_elevated(h):
    """True when the window belongs to an 'administrator' app (Task Manager, installers...)."""
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(h, ctypes.byref(pid))
    k32 = ctypes.windll.kernel32
    hp = k32.OpenProcess(0x1000, False, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not hp:
        return True  # can't even look at it: treat as protected
    try:
        tok = wintypes.HANDLE()
        if not ctypes.windll.advapi32.OpenProcessToken(hp, 0x0008, ctypes.byref(tok)):
            return True
        try:
            elev = wintypes.DWORD()
            n = wintypes.DWORD()
            ctypes.windll.advapi32.GetTokenInformation(tok, 20, ctypes.byref(elev), 4, ctypes.byref(n))  # TokenElevation
            return bool(elev.value)
        finally:
            k32.CloseHandle(tok)
    finally:
        k32.CloseHandle(hp)


def _me_elevated():
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


# ---------- which app is in front (the phone shows buttons made for it) ----------
user32.EnumChildWindows.argtypes = (wintypes.HWND, _WNDENUMPROC, wintypes.LPARAM)
user32.IsZoomed.argtypes = (wintypes.HWND,)


def _proc_exe(pid, full=False):
    k32 = ctypes.windll.kernel32
    hp = k32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not hp:
        return ''
    try:
        buf = ctypes.create_unicode_buffer(520)
        n = wintypes.DWORD(520)
        if k32.QueryFullProcessImageNameW(hp, 0, buf, ctypes.byref(n)):
            return buf.value if full else os.path.basename(buf.value)
        return ''
    finally:
        k32.CloseHandle(hp)


def _window_exe(root):
    """exe name of a top-level window; Store apps (Camera, Photos...) are looked up inside their frame window."""
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(root, ctypes.byref(pid))
    exe = _proc_exe(pid.value)
    if exe.lower() == 'applicationframehost.exe':
        inner = []

        def cb(c, _):
            p = wintypes.DWORD()
            user32.GetWindowThreadProcessId(c, ctypes.byref(p))
            if p.value and p.value != pid.value:
                inner.append(p.value)
                return False
            return True
        user32.EnumChildWindows(root, _WNDENUMPROC(cb), 0)
        if inner:
            exe = _proc_exe(inner[0]) or exe
    return exe


user32.GetWindow.argtypes = (wintypes.HWND, wintypes.UINT)
user32.GetWindow.restype = wintypes.HWND
user32.GetWindowLongPtrW.argtypes = (wintypes.HWND, ctypes.c_int)
user32.GetWindowLongPtrW.restype = ctypes.c_ssize_t
HIDDEN_EXES = {'textinputhost.exe', 'shellexperiencehost.exe', 'searchhost.exe', 'startmenuexperiencehost.exe',
               'lockapp.exe', 'applicationframehost.exe', 'systemsettingsbroker.exe', 'pythonw.exe', 'python.exe'}
_win_seen = {}   # hwnd -> first time seen, so the phone's pages keep a steady order


def _cloaked(h):
    v = wintypes.DWORD()
    try:
        ctypes.windll.dwmapi.DwmGetWindowAttribute(h, 14, ctypes.byref(v), 4)   # DWMWA_CLOAKED
    except Exception:
        return False
    return bool(v.value)


def open_windows(limit=16):
    """App windows you could Alt+Tab to: [{'id', 'exe', 'title'}], oldest first."""
    found = []

    def cb(h, _):
        try:
            if not user32.IsWindowVisible(h) or user32.GetWindow(h, 4):       # hidden / owned by another window
                return True
            ex = user32.GetWindowLongPtrW(h, -20)
            if ex & 0x80 and not ex & 0x40000:                                 # tool window (our hidden player too)
                return True
            title = _window_title(h)
            if not title or _class_name(h) in SHELL_CLASSES or _cloaked(h):
                return True
            exe = _window_exe(h)
            if not exe or exe.lower() in HIDDEN_EXES:
                return True
            found.append({'id': int(h), 'exe': exe, 'title': title[:120], 'min': bool(user32.IsIconic(h))})
        except Exception:
            pass
        return True
    user32.EnumWindows(_WNDENUMPROC(cb), 0)
    now = time.time()
    for w in found:
        _win_seen.setdefault(w['id'], now)
    for h in [h for h in _win_seen if h not in {w['id'] for w in found}]:
        _win_seen.pop(h, None)
    found.sort(key=lambda w: _win_seen[w['id']])
    for w in found:
        a = _ai.get(w['id'])
        if a and a.get('state'):
            w['ai'] = a['state']
        if w['id'] in _wait:
            w['ai'] = 'wait'                   # an AI app asking for you beats working / done
    return found[:limit]


def _app_wins(exe):
    exe = str(exe or '').strip().lower()
    if not exe:
        raise ValueError('No app given')
    if not exe.endswith('.exe'):
        exe += '.exe'
    return exe, [w for w in open_windows(64) if w['exe'].lower() == exe]


def close_app(exe):
    """Close every window of one app, like clicking each X (a shortcut step)."""
    exe, ws = _app_wins(exe)
    name = exe[:-4]
    if not ws:
        return f'{name} is not open'
    for w in ws:
        if _is_elevated(w['id']) and not _me_elevated():
            continue
        user32.PostMessageW(w['id'], 0x0112, 0xF060, 0)   # WM_SYSCOMMAND / SC_CLOSE
    log.info('Closed %d window(s) of %s', len(ws), exe)
    return f'Closed {name}' if len(ws) == 1 else f'Closed {len(ws)} {name} windows'


def show_app(exe):
    """Bring the newest window of one app to the front (a shortcut step)."""
    exe, ws = _app_wins(exe)
    if not ws:
        raise ValueError(f'{exe[:-4]} is not open')
    focus_window(ws[-1]['id'])
    return 'ok'


_focus_lock = threading.Lock()


def focus_window(hwnd):
    """Bring one of the listed app windows to the front (the phone picked it). Quick repeated taps take
    turns: two switches at once would undo each other's Alt key and focus hand-over."""
    with _focus_lock:
        return _focus_window(hwnd)


def _focus_window(hwnd):
    if not any(w['id'] == hwnd for w in open_windows(40)):
        raise ValueError('That window is no longer open')
    h = int(hwnd)
    if user32.IsIconic(h):
        user32.ShowWindow(h, 9)        # SW_RESTORE
    if not _focus(h):
        if _locked():
            raise RuntimeError('The laptop is locked. Unlock it to switch windows')
        raise RuntimeError("Windows didn't let the app come to the front. Try again")
    _front['t'] = 0
    return 'ok'


# ---------- small live previews of open windows (for the phone's window switcher) ----------
gdi32 = ctypes.windll.gdi32
for _n, _a, _r in (('CreateCompatibleDC', (wintypes.HDC,), wintypes.HDC),
                   ('CreateCompatibleBitmap', (wintypes.HDC, ctypes.c_int, ctypes.c_int), wintypes.HBITMAP),
                   ('SelectObject', (wintypes.HDC, wintypes.HGDIOBJ), wintypes.HGDIOBJ),
                   ('DeleteObject', (wintypes.HGDIOBJ,), wintypes.BOOL),
                   ('DeleteDC', (wintypes.HDC,), wintypes.BOOL),
                   ('SetStretchBltMode', (wintypes.HDC, ctypes.c_int), ctypes.c_int),
                   ('SetBrushOrgEx', (wintypes.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_void_p), wintypes.BOOL),
                   ('StretchBlt', (wintypes.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.HDC,
                                   ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.DWORD), wintypes.BOOL),
                   ('CreateDIBSection', (wintypes.HDC, ctypes.c_void_p, wintypes.UINT, ctypes.POINTER(ctypes.c_void_p),
                                         wintypes.HANDLE, wintypes.DWORD), wintypes.HBITMAP)):
    getattr(gdi32, _n).argtypes, getattr(gdi32, _n).restype = _a, _r
user32.GetDC.argtypes, user32.GetDC.restype = (wintypes.HWND,), wintypes.HDC
user32.ReleaseDC.argtypes = (wintypes.HWND, wintypes.HDC)
user32.PrintWindow.argtypes, user32.PrintWindow.restype = (wintypes.HWND, wintypes.HDC, wintypes.UINT), wintypes.BOOL
user32.GetWindowRect.argtypes = (wintypes.HWND, ctypes.POINTER(wintypes.RECT))
try:
    user32.SetThreadDpiAwarenessContext.argtypes, user32.SetThreadDpiAwarenessContext.restype = (ctypes.c_void_p,), ctypes.c_void_p
except AttributeError:
    pass


class _BMIH(ctypes.Structure):
    _fields_ = [('biSize', wintypes.DWORD), ('biWidth', ctypes.c_long), ('biHeight', ctypes.c_long),
                ('biPlanes', wintypes.WORD), ('biBitCount', wintypes.WORD), ('biCompression', wintypes.DWORD),
                ('biSizeImage', wintypes.DWORD), ('biXPelsPerMeter', ctypes.c_long), ('biYPelsPerMeter', ctypes.c_long),
                ('biClrUsed', wintypes.DWORD), ('biClrImportant', wintypes.DWORD)]


def _png(w, h, bgra):
    import struct
    import zlib
    rgb = bytearray(w * h * 3)
    rgb[0::3], rgb[1::3], rgb[2::3] = bgra[2::4], bgra[1::4], bgra[0::4]
    st = w * 3
    raw = b''.join(b'\x00' + bytes(rgb[y * st:(y + 1) * st]) for y in range(h))

    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b''))


def _capture(h, max_w=320):
    """A small PNG of window h, drawn by the window itself (works when it is covered by other windows)."""
    g = _grab(h, max_w)
    if not g:
        return None
    tw, th, data = g
    if max(data[0::4 * 37]) < 10 and max(data[1::4 * 37]) < 10:   # all black: the app didn't draw itself
        return None
    return _png(tw, th, data)


def _grab(h, max_w):
    """(width, height, BGRA bytes) of window h scaled down to max_w wide, or None."""
    old_ctx = None
    try:
        old_ctx = user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))   # real pixels, not scaled ones
    except Exception:
        pass
    try:
        r = wintypes.RECT()
        if not user32.GetWindowRect(h, ctypes.byref(r)):
            return None
        fr = wintypes.RECT()   # the visible frame, without the invisible resize border
        if ctypes.windll.dwmapi.DwmGetWindowAttribute(wintypes.HWND(h), 9, ctypes.byref(fr), ctypes.sizeof(fr)) != 0:
            fr = r
        W, H = r.right - r.left, r.bottom - r.top
        ox, oy = max(0, fr.left - r.left), max(0, fr.top - r.top)
        sw, sh = min(W - ox, fr.right - fr.left), min(H - oy, fr.bottom - fr.top)
        if sw < 40 or sh < 40:
            return None
        tw = min(max_w, sw)
        th = max(1, round(sh * tw / sw))
        scr = user32.GetDC(None)
        big = gdi32.CreateCompatibleDC(scr)
        bmp = gdi32.CreateCompatibleBitmap(scr, W, H)
        o1 = gdi32.SelectObject(big, bmp)
        small = gdi32.CreateCompatibleDC(scr)
        bi = _BMIH(biSize=ctypes.sizeof(_BMIH), biWidth=tw, biHeight=-th, biPlanes=1, biBitCount=32, biCompression=0)
        bits = ctypes.c_void_p()
        dib = gdi32.CreateDIBSection(small, ctypes.byref(bi), 0, ctypes.byref(bits), None, 0)
        o2 = gdi32.SelectObject(small, dib)
        try:
            if not user32.PrintWindow(h, big, 2):          # PW_RENDERFULLCONTENT: browsers and modern apps too
                return None
            gdi32.SetStretchBltMode(small, 4)              # HALFTONE: smooth downscale
            gdi32.SetBrushOrgEx(small, 0, 0, None)
            gdi32.StretchBlt(small, 0, 0, tw, th, big, ox, oy, sw, sh, 0x00CC0020)
            data = ctypes.string_at(bits, tw * th * 4)
        finally:
            gdi32.SelectObject(small, o2); gdi32.DeleteObject(dib); gdi32.DeleteDC(small)
            gdi32.SelectObject(big, o1); gdi32.DeleteObject(bmp); gdi32.DeleteDC(big)
            user32.ReleaseDC(None, scr)
        return tw, th, data
    finally:
        if old_ctx:
            try:
                user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(old_ctx))
            except Exception:
                pass


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
