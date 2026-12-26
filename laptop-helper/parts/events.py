"""Lights for the phone: AI done, downloads, notifications, calls; app icons of open windows."""
from .volume import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


# ---------- "AI is done" light ----------
# No AI app tells Windows when its answer is finished, but its window shows it: while it writes, the
# window keeps changing; when it is done, it goes still. Every few seconds (only while a phone is
# watching) each AI window is drawn tiny and compared with the last picture.
AI_EXES = ('claude.exe', 'chatgpt.exe', 'cursor.exe', 'windsurf.exe', 'perplexity.exe', 'copilot.exe', 'kiro.exe', 'trae.exe')
AI_TITLE = re.compile(r'ChatGPT|Claude|Gemini|Copilot|Perplexity|DeepSeek|Grok|NotebookLM|Meta AI|Mistral|Le Chat|Antigravity', re.I)
_ai = {}


def _is_ai(w):
    exe = w['exe'].lower()
    if exe in AI_EXES or exe.startswith('antigravity'):
        return True
    return exe.replace('.exe', '') in BROWSER_APPS and bool(AI_TITLE.search(w['title']))


def _user_busy(seconds=4):
    class LII(ctypes.Structure):
        _fields_ = [('cbSize', wintypes.UINT), ('dwTime', wintypes.DWORD)]
    li = LII(ctypes.sizeof(LII), 0)
    if not user32.GetLastInputInfo(ctypes.byref(li)):
        return False
    return (ctypes.windll.kernel32.GetTickCount() - li.dwTime) / 1000 < seconds


def _ai_watcher():
    last_front = None
    while True:
        time.sleep(2.5)
        try:
            if time.time() - media['lastAsk'] > 90:   # nobody is looking: rest
                continue
            wins = [w for w in open_windows(40) if _is_ai(w)]
            live = {w['id'] for w in wins}
            for k in [k for k in _ai if k not in live]:
                _ai.pop(k, None)
            fg = user32.GetForegroundWindow() or 0
            busy = _user_busy()
            now = time.time()
            for w in wins:
                h = w['id']
                a = _ai.setdefault(h, {'prev': None, 'hist': [], 'state': None, 'work': 0.0, 'done': 0.0})
                if a['state'] == 'done' and ((h == fg and last_front != h) or now - a['done'] > 1200):
                    a['state'] = None                  # you went and looked at it (or it's been 20 min)
                if w.get('min'):
                    continue                           # minimized windows don't draw
                g = _grab(h, 64)
                if not g:
                    continue
                tw, th, data = g
                gray = bytes((data[i] + 2 * data[i + 1] + data[i + 2]) >> 2 for i in range(0, len(data), 4))
                prev, a['prev'] = a['prev'], gray
                if not prev or len(prev) != len(gray):
                    continue
                diff = sum(1 for x, y in zip(prev, gray) if abs(x - y) > 20)
                changed = diff > max(6, len(gray) * 0.003)
                if h == fg and busy:
                    changed = False                    # that's you working in it, not the AI
                a['hist'] = (a['hist'] + [changed])[-4:]
                recent = a['hist'][-3:]
                if a['state'] != 'working' and len(recent) == 3 and sum(recent) >= 2:
                    a['state'], a['work'] = 'working', now
                elif a['state'] == 'working' and len(recent) == 3 and not any(recent):
                    if now - a['work'] >= 8:
                        a['state'], a['done'] = 'done', now
                        log.info('AI done: %s', w['title'][:60])
                    else:
                        a['state'] = None
            last_front = fg
        except Exception:
            log.exception('ai watcher')
            time.sleep(10)


# ---------- events for the phone: downloads, notifications, calls, "needs you" ----------
_wait = {}                 # window id -> time an AI app started waiting for you
_flash = {}                # window id -> time it flashed its taskbar button
NEED_RE = re.compile(r'permission|approve|approval|allow|confirm|waiting for (you|your)|needs? (your|you)|input (needed|required)|'
                     r'requires? (your )?(attention|input)|action required|your turn|review', re.I)


def _shell_hook():
    """Windows tells this hidden window when an app flashes its taskbar button (it wants you) and when
    a window is activated (you looked at it)."""
    WNDPROC = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)

    class WNDCLASSW(ctypes.Structure):
        _fields_ = [('style', wintypes.UINT), ('lpfnWndProc', WNDPROC), ('cbClsExtra', ctypes.c_int), ('cbWndExtra', ctypes.c_int),
                    ('hInstance', wintypes.HINSTANCE), ('hIcon', wintypes.HICON), ('hCursor', wintypes.HANDLE),
                    ('hbrBackground', wintypes.HBRUSH), ('lpszMenuName', wintypes.LPCWSTR), ('lpszClassName', wintypes.LPCWSTR)]
    user32.DefWindowProcW.argtypes = (wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)
    user32.DefWindowProcW.restype = ctypes.c_ssize_t
    user32.CreateWindowExW.argtypes = (wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD, ctypes.c_int, ctypes.c_int,
                                       ctypes.c_int, ctypes.c_int, wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, wintypes.LPVOID)
    user32.CreateWindowExW.restype = wintypes.HWND
    user32.RegisterShellHookWindow.argtypes = (wintypes.HWND,)
    msg_id = user32.RegisterWindowMessageW('SHELLHOOK')

    def proc(h, m, wp, lp):
        if m == msg_id:
            if wp == 0x8006 and lp:            # HSHELL_FLASH
                _flash[int(lp)] = time.time()
            elif wp in (4, 0x8004) and lp:     # HSHELL_WINDOWACTIVATED / RUDEAPPACTIVATED
                _flash.pop(int(lp), None)
                _wait.pop(int(lp), None)
            return 0
        return user32.DefWindowProcW(h, m, wp, lp)
    cb = WNDPROC(proc)
    _shell_hook.cb = cb                        # keep it alive
    hinst = ctypes.windll.kernel32.GetModuleHandleW(None)
    wc = WNDCLASSW(lpfnWndProc=cb, hInstance=hinst, lpszClassName='MiniGadgetShellHook')
    user32.RegisterClassW(ctypes.byref(wc))
    hwnd = user32.CreateWindowExW(0, 'MiniGadgetShellHook', 'Mini Gadget', 0, 0, 0, 0, 0, None, None, hinst, None)
    if not hwnd or not user32.RegisterShellHookWindow(hwnd):
        log.warning('Shell hook not available (taskbar flashes will not be seen)')
        return
    msg = wintypes.MSG()
    while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
        user32.TranslateMessage(ctypes.byref(msg))
        user32.DispatchMessageW(ctypes.byref(msg))


# notifications: Windows keeps every toast in a small database we can read
NOTIF_DB = os.path.expandvars(r'%LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db')
NOTIF_APPS = {'whatsapp': 'WhatsApp', 'teams': 'Teams', 'outlook': 'Outlook', 'olk': 'Outlook', 'yourphone': 'Phone Link',
             'screensketch': 'Snipping Tool', 'brave': 'Brave', 'chrome': 'Chrome', 'msedge': 'Edge', 'edge': 'Edge',
             'firefox': 'Firefox', 'slack': 'Slack', 'discord': 'Discord', 'telegram': 'Telegram', 'spotify': 'Spotify',
             'antigravity': 'Antigravity', 'claude': 'Claude', 'chatgpt': 'ChatGPT', 'zoom': 'Zoom', 'dia': 'Dia',
             'windowsstore': 'Microsoft Store', 'securitycenter': 'Windows Security', 'explorer': 'Windows'}
_notifs = {'last': None, 'items': []}


def _app_label(primary):
    low = primary.lower()
    for k, v in NOTIF_APPS.items():
        if k in low:
            return v, k
    base = re.sub(r'_[a-z0-9]{10,}$', '', primary.split('!')[0])
    base = base.split('.')[-1] if '.' in base else base
    return (base[:24] or 'App'), base.lower()


def _poll_notifs():
    import sqlite3
    import xml.etree.ElementTree as ET
    if not os.path.exists(NOTIF_DB):
        return
    con = sqlite3.connect(f'file:{NOTIF_DB}?mode=ro', uri=True, timeout=2)
    try:
        if _notifs['last'] is None:            # start from now: no backlog of old notifications
            _notifs['last'] = con.execute('select coalesce(max(Id), 0) from Notification').fetchone()[0]
            return
        rows = con.execute("select n.Id, n.ArrivalTime, h.PrimaryId, n.Payload from Notification n join NotificationHandler h "
                           "on h.RecordId = n.HandlerId where n.Type = 'toast' and n.Id > ? order by n.Id", (_notifs['last'],)).fetchall()
    finally:
        con.close()
    for nid, at, primary, payload in rows:
        _notifs['last'] = max(_notifs['last'], nid)
        try:
            xml = payload.decode('utf-8', 'replace') if isinstance(payload, bytes) else str(payload)
            root = ET.fromstring(xml)
            texts = [t.text.strip() for t in root.iter('text') if t.text and t.text.strip() and t.get('placement') != 'attribution']
            site = next((t.text.strip() for t in root.iter('text') if t.get('placement') == 'attribution' and t.text), '')
        except Exception:
            continue
        if not texts:
            continue
        app, key = _app_label(primary)
        item = {'id': nid, 'app': app, 'key': key, 'site': site[:60], 'title': texts[0][:120], 'body': ' '.join(texts[1:3])[:240],
                't': int(at / 10000 - 11644473600000) if at else int(time.time() * 1000)}
        _notifs['items'] = (_notifs['items'] + [item])[-30:]
        # an AI app asking for something: amber "needs you" light on its windows
        if NEED_RE.search(item['title'] + ' ' + item['body']):
            for w in open_windows(40):
                if _is_ai(w) and (key in w['exe'].lower() or w['exe'].lower().split('.')[0].split(' ')[0] in primary.lower()):
                    _wait[w['id']] = time.time()


# downloads: a new file that stopped growing in the Downloads folder
_dl = {'dir': None, 'seen': None, 'pending': {}, 'items': [], 'n': 0}
TEMP_EXT = ('.crdownload', '.part', '.partial', '.tmp', '.opdownload', '.download', '.!ut')


def _poll_downloads():
    if not _dl['dir']:
        _dl['dir'] = _known_folder('374DE290-123F-4565-9164-39C4925E467B') or os.path.join(os.path.expanduser('~'), 'Downloads')
    try:
        files = {e.name: e.stat().st_size for e in os.scandir(_dl['dir']) if e.is_file()}
    except OSError:
        return
    if _dl['seen'] is None:
        _dl['seen'] = set(files)
        return
    _dl['seen'] &= set(files)
    for name, size in files.items():
        if name in _dl['seen'] or name.lower().endswith(TEMP_EXT) or name.startswith(('~$', '.')) or name.lower() == 'desktop.ini':
            continue
        if size > 0 and _dl['pending'].get(name) == size:      # same size twice in a row: finished
            _dl['seen'].add(name)
            _dl['pending'].pop(name, None)
            _dl['n'] += 1
            _dl['items'] = (_dl['items'] + [{'id': _dl['n'], 'name': name, 'size': size, 't': int(time.time() * 1000)}])[-10:]
            log.info('Download finished: %s', name[:60])
        else:
            _dl['pending'][name] = size


def download_action(op, did):
    it = next((x for x in _dl['items'] if x['id'] == did), None)
    if not it:
        raise ValueError('That download is no longer listed')
    path = os.path.join(_dl['dir'], it['name'])
    if op == 'dismiss':
        _dl['items'] = [x for x in _dl['items'] if x['id'] != did]
        return 'ok'
    if not os.path.isfile(path):
        raise ValueError('The file has been moved or deleted')
    risky = it['name'].lower().endswith(('.exe', '.msi', '.bat', '.cmd', '.ps1', '.vbs', '.js', '.jse', '.wsf', '.scr', '.com', '.lnk', '.reg'))
    if op == 'folder' or risky:                # programs are never started from the phone: show them instead
        subprocess.Popen(['explorer.exe', '/select,', path])
        return 'Shown in its folder' if risky and op != 'folder' else 'ok'
    os.startfile(path)
    return 'Opened on the laptop'


# calls: which apps are using the microphone / camera right now (Windows records it for the privacy icon)
def _devices_in_use(cap):
    base = rf'Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\{cap}'
    live = []
    for sub in ('', '\\NonPackaged'):
        try:
            k = winreg.OpenKey(winreg.HKEY_CURRENT_USER, base + sub)
        except OSError:
            continue
        i = 0
        while True:
            try:
                name = winreg.EnumKey(k, i)
            except OSError:
                break
            i += 1
            if name == 'NonPackaged':
                continue
            try:
                stop, _ = winreg.QueryValueEx(winreg.OpenKey(k, name), 'LastUsedTimeStop')
            except OSError:
                continue
            if stop == 0:
                live.append(name.split('#')[-1].lower())
    return live


MEET_KINDS = (('meet', None, re.compile(r'\bMeet\b|Google Meet')), ('zoom', 'zoom', re.compile(r'Zoom|Meeting', re.I)),
              ('teams', 'teams', re.compile(r'Teams', re.I)))
_call = {'v': None, 't': 0.0}


def call_status():
    if time.time() - _call['t'] < 2:
        return _call['v']
    mic, cam = _devices_in_use('microphone'), _devices_in_use('webcam')
    v = None
    if mic or cam:
        wins = open_windows(40)
        win, kind = None, 'other'
        for k, exe_key, title_re in MEET_KINDS:
            for w in wins:
                exe = w['exe'].lower()
                if (exe_key and exe_key in exe) or (not exe_key and exe.replace('.exe', '') in BROWSER_APPS and title_re.search(w['title'])):
                    win, kind = w, k
                    break
            if win:
                break
        if not win:   # some other app on the mic: the window of that app, if it has one
            for w in wins:
                if any(w['exe'].lower() in a or a.startswith(w['exe'].lower().replace('.exe', '')) for a in mic + cam):
                    win = w
                    break
        try:
            muted = mic_muted()
        except Exception:
            muted = None
        v = {'on': True, 'kind': kind, 'win': win['id'] if win else None, 'title': (win['title'] if win else '')[:80],
             'mic': bool(mic), 'cam': bool(cam), 'micMuted': muted}
    _call.update(v=v, t=time.time())
    return v



user32.LoadKeyboardLayoutW.argtypes, user32.LoadKeyboardLayoutW.restype = (wintypes.LPCWSTR, wintypes.UINT), ctypes.c_void_p
user32.UnloadKeyboardLayout.argtypes = (ctypes.c_void_p,)
user32.GetKeyboardLayout.argtypes, user32.GetKeyboardLayout.restype = (wintypes.DWORD,), ctypes.c_void_p
user32.GetKeyboardLayoutList.argtypes = (ctypes.c_int, ctypes.POINTER(ctypes.c_void_p))


def _layout_of(h):
    return user32.GetKeyboardLayout(user32.GetWindowThreadProcessId(h, None))


def _set_layout(h, hkl):
    user32.PostMessageW(h, 0x50, 0, hkl)              # WM_INPUTLANGCHANGEREQUEST
    for _ in range(20):
        if _layout_of(h) == hkl:
            return True
        time.sleep(0.02)
    return False


def press_us(h, keys):
    """Press a shortcut in window h as on a US keyboard, then put the window's own layout back. On layouts
    with AltGr (English India and many others) Ctrl+Alt+H types a letter, so Meet never sees its shortcut."""
    old = _layout_of(h)
    n = user32.GetKeyboardLayoutList(0, None)
    have = (ctypes.c_void_p * max(1, n))()
    user32.GetKeyboardLayoutList(n, have)
    us = user32.LoadKeyboardLayoutW('00000409', 0x80)      # KLF_NOTELLSHELL
    try:
        if us and us != old and not _set_layout(h, us):
            log.info('Could not switch the keyboard layout for %s', keys)
        if user32.GetForegroundWindow() != h:
            raise RuntimeError('Another window came to the front. Try again')
        press_combo(parse_combo(keys))
        time.sleep(0.15)                                 # let the window read the keys before the layout goes back
    finally:
        if us and us != old:
            _set_layout(h, old)
            if us not in list(have):
                user32.UnloadKeyboardLayout(us)


def meet_action(op, target=None):
    """Google Meet in the browser: raise/lower the hand, or leave (closes the Meet tab)."""
    if op not in ('hand', 'leave'):
        raise ValueError('Unknown Meet action')
    is_meet = MEET_KINDS[0][2].search
    wins = [w for w in open_windows(40) if w['exe'].lower().replace('.exe', '') in BROWSER_APPS and is_meet(w['title'])]
    win = next((w for w in wins if target is not None and w['id'] == int(target)), wins[0] if wins else None)
    if not win:
        raise ValueError('No Google Meet tab is showing on the laptop. Open its tab first')
    h = int(win['id'])
    focus_window(h)
    time.sleep(0.2)
    _call['t'] = 0
    if op == 'hand':
        press_us(h, 'ctrl+alt+h')
        return 'Raise hand pressed'
    if user32.GetForegroundWindow() != h or not is_meet(_window_title(h)):     # never close some other tab
        raise RuntimeError('Meet is not in front. Try again')
    press_combo(parse_combo('ctrl+w'))
    return 'Left the call'


def events_status():
    now = int(time.time() * 1000)
    return {'downloads': [d for d in _dl['items'] if now - d['t'] < 30 * 60e3],
            'notifs': [n for n in _notifs['items'] if now - n['t'] < 60 * 60e3][-12:],
            'call': call_status()}


def _events_watcher():
    while True:
        time.sleep(3)
        if time.time() - media['lastAsk'] > 90:   # nobody is looking
            continue
        for fn in (_poll_downloads, _poll_notifs):
            try:
                fn()
            except Exception:
                log.exception('events: %s', fn.__name__)
        # a taskbar flash from an AI window = it wants you; flashes and waits fade after 20 minutes
        try:
            now = time.time()
            for h, t in list(_flash.items()):
                if now - t > 1200:
                    _flash.pop(h, None)
                elif h not in _wait and any(w['id'] == h and _is_ai(w) for w in open_windows(40)):
                    _wait[h] = t
            fg = user32.GetForegroundWindow() or 0
            for h, t in list(_wait.items()):
                if h == fg and now - t > 3 or now - t > 1200:
                    _wait.pop(h, None)
                    _flash.pop(h, None)
        except Exception:
            log.exception('events: waits')


_thumbs = {}
_thumb_lock = threading.Lock()


def window_thumb(hwnd):
    """Preview of one listed window. Minimized windows can't draw themselves, so they show the last
    preview taken while they were open (None if there never was one)."""
    if not any(w['id'] == hwnd for w in open_windows(40)):
        return None
    with _thumb_lock:
        old = _thumbs.get(hwnd)
        if user32.IsIconic(hwnd) or (old and time.time() - old[0] < 3):
            return old[1] if old else None
        try:
            png = _capture(hwnd)
        except Exception:
            log.exception('window preview')
            png = None
        if png:
            _thumbs[hwnd] = (time.time(), png)
            if len(_thumbs) > 40:
                live = {w['id'] for w in open_windows(40)}
                for k in [k for k in _thumbs if k not in live]:
                    _thumbs.pop(k, None)
            return png
        return old[1] if old else None


# ---------- app icons of open windows (the phone's chips and switcher) ----------
user32.PrivateExtractIconsW.argtypes = (wintypes.LPCWSTR, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                                         ctypes.POINTER(wintypes.HICON), ctypes.POINTER(wintypes.UINT), wintypes.UINT, wintypes.UINT)
user32.DrawIconEx.argtypes = (wintypes.HDC, ctypes.c_int, ctypes.c_int, wintypes.HICON, ctypes.c_int, ctypes.c_int,
                              wintypes.UINT, wintypes.HBRUSH, wintypes.UINT)
user32.DestroyIcon.argtypes = (wintypes.HICON,)
user32.SendMessageTimeoutW.argtypes = (wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM, wintypes.UINT,
                                       wintypes.UINT, ctypes.POINTER(ctypes.c_size_t))
user32.GetClassLongPtrW.argtypes, user32.GetClassLongPtrW.restype = (wintypes.HWND, ctypes.c_int), ctypes.c_size_t


def _png_rgba(w, h, bgra):
    import struct
    import zlib
    px = bytearray(bgra)
    if not any(px[3::4]):                      # an old icon without transparency: the drawn pixels are solid
        px[3::4] = bytes(255 if (px[i] | px[i + 1] | px[i + 2]) else 0 for i in range(0, len(px), 4))
    out = bytearray(len(px))
    for i in range(0, len(px), 4):             # Windows gives premultiplied colour; PNG wants it straight
        a = px[i + 3]
        if a:
            k = 255 / a
            out[i], out[i + 1], out[i + 2] = min(255, round(px[i + 2] * k)), min(255, round(px[i + 1] * k)), min(255, round(px[i] * k))
        out[i + 3] = a
    st = w * 4
    raw = b''.join(b'\x00' + bytes(out[y * st:(y + 1) * st]) for y in range(h))

    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


def _icon_png(hicon, size):
    scr = user32.GetDC(None)
    dc = gdi32.CreateCompatibleDC(scr)
    bi = _BMIH(biSize=ctypes.sizeof(_BMIH), biWidth=size, biHeight=-size, biPlanes=1, biBitCount=32, biCompression=0)
    bits = ctypes.c_void_p()
    dib = gdi32.CreateDIBSection(dc, ctypes.byref(bi), 0, ctypes.byref(bits), None, 0)
    old = gdi32.SelectObject(dc, dib)
    try:
        ctypes.memset(bits, 0, size * size * 4)
        user32.DrawIconEx(dc, 0, 0, hicon, size, size, 0, None, 3)   # DI_NORMAL
        data = ctypes.string_at(bits, size * size * 4)
    finally:
        gdi32.SelectObject(dc, old); gdi32.DeleteObject(dib); gdi32.DeleteDC(dc); user32.ReleaseDC(None, scr)
    return _png_rgba(size, size, data) if any(data) else None


_win_icons = {}


def window_icon(hwnd, size=48):
    """The app icon of one listed window as a PNG (from its exe, else from the window), cached per app."""
    if not any(w['id'] == hwnd for w in open_windows(40)):
        return None
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    path = _proc_exe(pid.value, full=True)
    key = path.lower() or f'hwnd:{hwnd}'
    if key in _win_icons:
        return _win_icons[key]
    png = None
    if path and not path.lower().endswith('applicationframehost.exe'):
        hi, iid = wintypes.HICON(), wintypes.UINT()
        if user32.PrivateExtractIconsW(path, 0, size, size, ctypes.byref(hi), ctypes.byref(iid), 1, 0) == 1 and hi:
            try:
                png = _icon_png(hi, size)
            finally:
                user32.DestroyIcon(hi)
    if not png:   # Store apps and the like: ask the window itself (borrowed handle, not destroyed)
        res = ctypes.c_size_t()
        for wp in (1, 2, 0):                   # ICON_BIG, ICON_SMALL2, ICON_SMALL
            if user32.SendMessageTimeoutW(hwnd, 0x7F, wp, 0, 0x2, 300, ctypes.byref(res)) and res.value:
                break
        h = res.value or user32.GetClassLongPtrW(hwnd, -14) or user32.GetClassLongPtrW(hwnd, -34)
        if h:
            png = _icon_png(wintypes.HICON(h), size)
    _win_icons[key] = png
    return png


_front = {'t': 0.0, 'v': None}


def front_app(fresh=False):
    """The app window in front: {'exe', 'title', 'hwnd'}; None for the desktop / taskbar / screen off."""
    if not fresh and time.time() - _front['t'] < 0.8:
        return _front['v']
    v = None
    try:
        h = user32.GetForegroundWindow()
        root = (user32.GetAncestor(h, 2) or h) if h else None   # GA_ROOT
        if root and _class_name(root) not in SHELL_CLASSES and not _black['on']:
            exe = _window_exe(root)
            if exe:
                v = {'exe': exe, 'title': _window_title(root)[:120], 'hwnd': int(root)}
    except Exception:
        log.debug('front app', exc_info=True)
    _front.update(t=time.time(), v=v)
    return v


def window_action(op):
    f = front_app(fresh=True)
    if not f:
        return 'No app window is in front'
    h = wintypes.HWND(f['hwnd'])
    if op == 'focus':
        return 'ok'
    if op == 'close':
        return close_front_window()
    if op == 'min':
        user32.ShowWindow(h, 6)       # SW_MINIMIZE
        return f'Minimised {f["title"][:40]}'
    if op == 'max':
        user32.ShowWindow(h, 9 if user32.IsZoomed(h) else 3)   # restore / maximise
        return 'ok'
    if op in ('left', 'right'):
        press_combo([KEYS['win'], KEYS[op]])
        return 'ok'
    raise ValueError('Unknown window action')


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
