"""Opening links, Google accounts in the browser, and YouTube in a browser tab."""
from .stats import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


# ---------------------------------------------------------------- actions
def browser_path():
    b = str(conf.get('browser') or ('brave' if BRAVE else 'default')).strip()
    if b.lower() == 'brave':
        return BRAVE
    if b.lower() in ('default', ''):
        return None
    return b if os.path.isfile(b) else None


def open_url(url):
    path = browser_path()
    if path:
        subprocess.Popen([path, url], close_fds=True)
    else:
        webbrowser.open(url)


# ---------- Google accounts signed in to the browser links open in (for Quick create on the phone) ----------
# Brave turns Google sign-in off, so the browser keeps no list of accounts. But every Gmail tab is titled
# "Inbox - you@example.com - Gmail", so the browser's own history on this laptop names each account you
# use there. Only those Gmail page titles are read (nothing is decrypted), and only the email addresses
# and when each was last used are sent to your paired phone.
_gacc = {'t': 0, 'v': None}
_BROWSER_DIRS = {'brave': (r'BraveSoftware\Brave-Browser', 'Brave'), 'chrome': (r'Google\Chrome', 'Chrome'),
                 'edge': (r'Microsoft\Edge', 'Edge')}


def _link_browser():
    path = (browser_path() or '').lower()
    if 'brave' in path:
        return 'brave'
    if 'chrome' in path:
        return 'chrome'
    if 'msedge' in path:
        return 'edge'
    if not path:  # the Windows default browser
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice') as k:
                pid = str(winreg.QueryValueEx(k, 'ProgId')[0]).lower()
            for key, word in (('brave', 'brave'), ('chrome', 'chrome'), ('edge', 'msedge')):
                if word in pid:
                    return key
        except OSError:
            pass
    return None


def google_accounts():
    if _gacc['v'] is not None and time.time() - _gacc['t'] < 30:
        return _gacc['v']
    import sqlite3
    import tempfile
    out = {'browser': None, 'accounts': []}
    key = _link_browser()
    if key:
        sub, out['browser'] = _BROWSER_DIRS[key]
        root = os.path.join(os.environ.get('LOCALAPPDATA', ''), sub, 'User Data')
        try:
            with open(os.path.join(root, 'Local State'), encoding='utf-8') as f:
                prof = (json.load(f).get('profile') or {}).get('last_used') or 'Default'
        except (OSError, ValueError):
            prof = 'Default'
        hist = os.path.join(root, prof, 'History')
        if os.path.isfile(hist):
            fd, tmp = tempfile.mkstemp(suffix='.db')
            os.close(fd)
            try:
                shutil.copyfile(hist, tmp)  # the browser keeps the file open: read a copy
                con = sqlite3.connect(tmp)
                try:
                    rows = con.execute("select title, last_visit_time from urls where url like 'https://mail.google.com/%' "
                                       "order by last_visit_time desc limit 3000").fetchall()
                finally:
                    con.close()
                seen = {}
                for title, t in rows:
                    m = re.search(r' - ([\w.+-]+@[\w-]+(?:\.[\w-]+)+) - [^@]*$', title or '')
                    if m:
                        e = m.group(1).lower()
                        if e not in seen:
                            seen[e] = int(t / 1e6 - 11644473600) if t else 0
                out['accounts'] = [{'email': e, 'used': u} for e, u in list(seen.items())[:12]]
            except Exception:
                log.exception('google accounts')
            finally:
                try:
                    os.remove(tmp)
                except OSError:
                    pass
    _gacc.update(t=time.time(), v=out)
    return out


def open_target(target):
    if target.startswith('url:'):
        open_url(target[4:])
        return
    if re.match(r'^[a-z][a-z0-9+.-]*:(?!\\)', target, re.I) and not re.match(r'^[a-z]:', target, re.I):
        os.startfile(target)  # URI like ms-settings:
        return
    if os.path.isdir(target) or os.path.isfile(target):
        os.startfile(target)
        return
    # 'start' finds programs through App Paths and PATH (chrome, code, notepad …)
    subprocess.Popen(['cmd', '/c', 'start', '', target], creationflags=0x08000000, close_fds=True)


def app_table():
    t = dict(DEFAULT_APPS)
    for k, v in (conf.get('apps') or {}).items():
        t[str(k).lower()] = str(v)
    return t


def _later(fn, delay=0.8):
    threading.Timer(delay, fn).start()


# ---------- YouTube in a browser: next / previous fallback ----------
# YouTube (not YouTube Music) often tells Windows it has no next/previous track, so the media keys
# do nothing. Then we briefly focus the browser's YouTube window, send YouTube's own shortcut
# (Shift+N = next video, Alt+Left = back to the previous video) and give focus back.
BROWSER_APPS = ('brave', 'chrome', 'msedge', 'edge', 'firefox', 'opera', 'vivaldi', 'dia', 'arc', 'comet')
_WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
user32.EnumWindows.argtypes = (_WNDENUMPROC, wintypes.LPARAM)
user32.GetWindowTextLengthW.argtypes = (wintypes.HWND,)
user32.GetWindowTextW.argtypes = (wintypes.HWND, wintypes.LPWSTR, ctypes.c_int)
user32.IsWindowVisible.argtypes = (wintypes.HWND,)
user32.IsIconic.argtypes = (wintypes.HWND,)
user32.SetForegroundWindow.argtypes = (wintypes.HWND,)
user32.ShowWindow.argtypes = (wintypes.HWND, ctypes.c_int)
user32.GetForegroundWindow.restype = wintypes.HWND


def _window_title(h):
    n = user32.GetWindowTextLengthW(h)
    if n <= 0:
        return ''
    buf = ctypes.create_unicode_buffer(n + 1)
    user32.GetWindowTextW(h, buf, n + 1)
    return buf.value


def _find_youtube_window(title_hint=''):
    found = []

    def cb(h, _):
        if user32.IsWindowVisible(h):
            t = _window_title(h)
            if 'YouTube' in t and 'YouTube Music' not in t:
                found.append((h, t))
        return True
    user32.EnumWindows(_WNDENUMPROC(cb), 0)
    if not found:
        return None
    hint = (title_hint or '')[:30]
    for h, t in found:  # prefer the window that is showing the playing video
        if hint and hint in t:
            return h
    return found[0][0]


user32.AttachThreadInput.argtypes = (wintypes.DWORD, wintypes.DWORD, wintypes.BOOL)
user32.BringWindowToTop.argtypes = (wintypes.HWND,)


def _hv(h):
    """Window handles arrive as ints or ctypes HWND objects; compare them as plain ints."""
    return int(getattr(h, 'value', h) or 0)


def _pid_of(h):
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(_hv(h), ctypes.byref(pid))
    return pid.value


def _is_front(h):
    """True when window h (or a popup or other window of the same app) is the one receiving key presses."""
    h = _hv(h)
    fg = user32.GetForegroundWindow()
    if not fg or not h:
        return False
    if fg == h:
        return True
    try:
        if user32.GetAncestor(fg, 3) == h or user32.GetWindow(fg, 4) == h:   # root owner / owner
            return True
        # a menu, dropdown or side panel of the same app took the focus straight after: that app is in front
        return _pid_of(fg) == _pid_of(h) and _class_name(fg) not in SHELL_CLASSES
    except Exception:
        return False


user32.SwitchToThisWindow.argtypes = (wintypes.HWND, wintypes.BOOL)


def _locked():
    """The lock screen is up (or the screen is on the secure desktop): no window can come forward."""
    fg = user32.GetForegroundWindow()
    if fg and _window_exe(fg).lower() == 'lockapp.exe':
        return True
    d = user32.OpenInputDesktop(0, False, 0x0100)   # DESKTOP_SWITCHDESKTOP
    if not d:
        return True
    user32.CloseDesktop(d)
    return False


def _focus(h):
    """Bring window h to the front. Returns True only if it really is in front, so callers never
    type into some other app by mistake."""
    h = _hv(h)
    if not h or not user32.IsWindow(h):
        return False
    for attempt in range(3):
        # Windows only lets the foreground app hand over focus; Alt held down while switching unlocks it
        # (an unused key, 0xE8, goes in between so the Alt never opens an app's menu)
        alt = False
        try:
            _send([_key_input(0x12)])
            alt = True
        except RuntimeError:
            pass                               # input blocked (admin window / lock screen): try the other ways
        user32.SetForegroundWindow(h)
        if alt:
            try:
                _send([_key_input(0xE8), _key_input(0xE8, True), _key_input(0x12, True)])
            except RuntimeError:
                try:
                    _send([_key_input(0x12, True)])   # never leave Alt held down
                except RuntimeError:
                    pass
        time.sleep(0.08)
        if _is_front(h):
            return True
        # the way Alt+Tab does it
        user32.SwitchToThisWindow(h, True)
        time.sleep(0.15)
        if _is_front(h):
            return True
        # stronger: join the input queue of the window that has focus now, then hand it over
        fg = user32.GetForegroundWindow()
        me = ctypes.windll.kernel32.GetCurrentThreadId()
        other = user32.GetWindowThreadProcessId(fg, None) if fg else 0
        if other and other != me:
            user32.AttachThreadInput(me, other, True)
            try:
                user32.BringWindowToTop(h)
                user32.SetForegroundWindow(h)
            finally:
                user32.AttachThreadInput(me, other, False)
        time.sleep(0.12)
        if _is_front(h):
            return True
        if attempt == 1:
            # last resort Windows always allows: minimize it and restore it, which brings it up active
            user32.ShowWindow(h, 6)    # SW_MINIMIZE
            time.sleep(0.05)
            user32.ShowWindow(h, 9)    # SW_RESTORE
            time.sleep(0.25)
            if _is_front(h):
                return True
    fg = user32.GetForegroundWindow()
    log.warning('Could not bring window "%s" to the front; not sending keys (in front: %s "%s" %s, locked=%s)',
                _window_title(h)[:50], _window_exe(fg) if fg else '-', _window_title(fg)[:40] if fg else '',
                _class_name(fg) if fg else '', _locked())
    return False


def _keys_to(h, fn):
    """Run fn (which sends key presses) only while h is in front."""
    if not _is_front(h) and not _focus(h):
        return False
    fn()
    return True


def _web_focus(h):
    """If the typing cursor is in the browser's address bar or a search box, put focus back on the page."""
    try:
        out = PSW.call(f'web-focus {int(h)}', 5)
    except Exception as e:
        out = f'ERR {e}'
    if not out.startswith('ok'):
        log.info('skip: page focus %s', out[:120])


def youtube_skip(direction, title='', pos=None):
    """Next: YouTube's Shift+N. Previous: restart the song when it is past 5 s (like any music player),
    otherwise go back to the video before it."""
    h = _find_youtube_window(title)
    if not h:
        return False
    prev_fg = user32.GetForegroundWindow()
    was_min = bool(user32.IsIconic(h))
    if was_min:
        user32.ShowWindow(h, 9)  # SW_RESTORE
    if not _focus(h):
        if was_min:
            user32.ShowWindow(h, 6)
        return False
    time.sleep(0.25)
    _web_focus(h)
    restart = direction != 'next' and pos is not None and pos > 5
    if direction == 'next':
        keys = [KEYS['shift'], KEYS['n']]
    elif restart:
        keys = [KEYS['0']]               # YouTube: 0 jumps to the start of the video
    else:
        keys = [KEYS['alt'], KEYS['left']]
    _keys_to(h, lambda: press_combo(keys))
    time.sleep(0.3)
    if was_min:
        user32.ShowWindow(h, 6)  # SW_MINIMIZE again
    elif prev_fg and prev_fg != h:
        _focus(prev_fg)
    return 'restart' if restart else True


def _find_player_tab_window(title_hint=''):
    """A browser window whose active tab is YouTube / YouTube Music (where music already plays)."""
    found = []

    def cb(h, _):
        if user32.IsWindowVisible(h):
            t = _window_title(h)
            if 'YouTube' in t:
                found.append((h, t))
        return True
    user32.EnumWindows(_WNDENUMPROC(cb), 0)
    if not found:
        return None
    hint = (title_hint or '')[:30]
    for h, t in found:
        if hint and hint in t:
            return h
    for h, t in found:
        if 'YouTube Music' in t:
            return h
    return found[0][0]


user32.GetWindow.restype = wintypes.HWND
user32.GetWindow.argtypes = (wintypes.HWND, wintypes.UINT)


def _leave_dialog(owner):
    """The open 'Leave site?' / 'Reload site?' box of this browser window, if any."""
    found = []

    def cb(h, _):
        if user32.IsWindowVisible(h) and _window_title(h) in ('Leave site?', 'Reload site?') \
                and user32.GetWindow(h, 4) == owner:  # GW_OWNER
            found.append(h)
        return True
    user32.EnumWindows(_WNDENUMPROC(cb), 0)
    return found[0] if found else None


def accept_leave_dialog(owner, wait=2.5):
    """YouTube sometimes asks 'Leave site? Changes you made may not be saved.' when the tab moves to
    a new page. Leave is the box's default button, so focus the box and press Enter."""
    end = time.time() + wait
    while time.time() < end:
        d = _leave_dialog(owner)
        if d:
            if _focus(d):
                time.sleep(0.12)
                if _keys_to(d, lambda: press_combo([KEYS['enter']])):
                    log.info('Answered "Leave site?" for the music tab')
                    return True
            time.sleep(0.2)
            continue
        time.sleep(0.12)
    return False


def _norm_words(t):
    t = re.sub(r'[\(\[][^\)\]]*[\)\]]', ' ', str(t or '').lower())
    return [w for w in re.split(r'[^\w]+', t) if w and w not in ('youtube', 'music', 'brave', 'official', 'video', 'audio', 'lyrics', 'lyrical')]


def _wait_tab_changed(h, before, title, wait=12.0):
    """True once the music tab shows a new page (its window title changes to a real page title),
    or already shows the song that was asked for."""
    want = _norm_words(_song_short(title))
    end = time.time() + wait
    while time.time() < end:
        if not user32.IsWindow(h):
            return False
        if _leave_dialog(h):              # asked again (or late): answer it
            accept_leave_dialog(h, wait=0.5)
        t = _window_title(h)
        if want and all(w in _norm_words(t) for w in want):
            return True                   # the song is showing (also when it was picked again)
        page = re.sub(r'\s+-\s+(Brave|Google Chrome|Microsoft\u200b? Edge|Opera|Vivaldi)$', '', t)
        if page and t != before and not re.match(r'(?i)^(youtube music|youtube|music\.youtube\.com|www\.youtube\.com|new tab|loading)', page):
            return True
        time.sleep(0.25)
    return False


def _song_short(title):
    t = re.sub(r'[\(\[][^\)\]]*[\)\]]', ' ', str(title or ''))
    t = re.split(r'\s*[|•]\s*', t)[0]
    return re.sub(r'\s+', ' ', t).strip(' -–—:')


def play_in_same_tab(url, title='', artist=''):
    """Play the exact YouTube / YouTube Music link in the tab that is already playing music.
    1. type the link into that tab's address bar (the song you picked, never a look-alike);
    2. if YouTube asks "Leave site?", press Leave;
    3. if the tab still didn't move to the new song, close that tab and open the song in a new one,
       so two songs never play at the same time."""
    with media['lock']:
        st = dict(media['state'])
    h = _find_player_tab_window(st.get('title', ''))
    if h:
        prev_fg = user32.GetForegroundWindow()
        was_min = bool(user32.IsIconic(h))
        if was_min:
            user32.ShowWindow(h, 9)
        before = _window_title(h)
        if not _focus(h):
            # can't safely type into the browser: pause the old song, open the new one in a new tab
            if was_min:
                user32.ShowWindow(h, 6)
            if st.get('status') == 'Playing':
                press_combo([KEYS['playpause']])
                time.sleep(0.2)
            open_url(url)
            return 'Opened on laptop (old song paused)'
        time.sleep(0.25)

        def go():
            press_combo([KEYS['ctrl'], KEYS['l']])      # address bar of the active tab
            time.sleep(0.15)
            if not _is_front(h):
                raise RuntimeError('focus moved')
            type_text(url)
            press_combo([KEYS['delete']])               # drop any inline autocomplete
            press_combo([KEYS['enter']])
        try:
            typed = _keys_to(h, go)
        except RuntimeError:
            typed = False
        if typed:
            accept_leave_dialog(h)
        how = 'Playing in the same YouTube tab'
        if not typed or not _wait_tab_changed(h, before, title):
            log.info('Music tab did not change song; closing it and opening a new tab')
            if _leave_dialog(h):
                accept_leave_dialog(h, wait=1)
            closed = _keys_to(h, lambda: (press_combo([KEYS['esc']]), press_combo([KEYS['ctrl'], KEYS['w']])))
            if closed:
                accept_leave_dialog(h, wait=2.5)
                time.sleep(0.6)
            elif st.get('status') == 'Playing':
                press_combo([KEYS['playpause']])         # couldn't close it: at least stop it
            open_url(url)
            how = 'Closed the old tab and opened the song in a new one' if closed else 'Opened on laptop (old song paused)'
            was_min = False
            prev_fg = None
        time.sleep(0.3)
        if was_min:
            user32.ShowWindow(h, 6)
        elif prev_fg and prev_fg != h:
            _focus(prev_fg)
        return how
    # music playing in a browser tab we can't see (not the active tab): pause it so two songs don't overlap
    app = str(st.get('app') or '').lower()
    if st.get('status') == 'Playing' and any(b in app for b in BROWSER_APPS):
        press_combo([KEYS['playpause']])
        time.sleep(0.2)
    open_url(url)
    return 'Opened on laptop'


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
