"""do_action: every button the phone can press, in one place."""
from .quick import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


def do_action(d):
    t = d.get('type')
    tgt = d.get('target')
    if tgt is not None and t in ('combo', 'camera', 'window', 'key', 'click', 'type'):
        focus_window(int(tgt))         # a control for an app that is behind: bring it to the front first
        time.sleep(0.15)
        if t == 'window' and d.get('op') == 'focus':
            return 'ok'
    if t == 'key':
        name = str(d.get('key', '')).lower()
        if name not in ('playpause', 'next', 'prev', 'stop', 'volup', 'voldown', 'mute'):
            raise ValueError('Unknown key action')
        if name in ('next', 'prev'):
            return media_skip(name)
        n = max(1, min(10, int(d.get('times', 1))))
        for _ in range(n):
            press_combo([KEYS[name]])
        return 'ok'
    if t == 'volume':
        lvl = d.get('level')
        mu = d.get('muted')
        if lvl is None and mu is None:
            return get_volume()
        return set_volume(None if lvl is None else max(0, min(100, int(lvl))), None if mu is None else bool(mu))
    if t == 'brightness':
        lvl = d.get('level')
        return brightness(None if lvl is None else int(lvl))
    if t == 'download':
        op = d.get('op')
        if op not in ('open', 'folder', 'dismiss'):
            raise ValueError('Unknown download action')
        return download_action(op, int(d.get('id', 0)))
    if t == 'wifi':
        if d.get('op') != 'forget':
            raise ValueError('Unknown Wi-Fi action')
        return forget_wifi(str(d.get('net') or ''))
    if t == 'qs':
        name = d.get('name')
        if name not in ('wifi', 'bluetooth', 'hotspot', 'mute', 'mic', 'dark', 'awake'):
            raise ValueError('Unknown setting')
        return {'qs': set_quick(name, bool(d.get('on')))}
    if t == 'camera':
        act = d.get('act')
        if act not in ('open', 'shot', 'stop', 'switch', 'photo', 'video'):
            raise ValueError('Unknown camera action')
        return camera_action(act)
    if t == 'meet':
        return meet_action(d.get('op'), tgt)
    if t == 'window':
        op = d.get('op')
        if op not in ('min', 'max', 'left', 'right', 'close', 'focus'):
            raise ValueError('Unknown window action')
        return window_action(op)
    if t == 'launch':
        return launch_app(d.get('id'))
    if t == 'appclose':
        return close_app(d.get('exe'))
    if t == 'appfocus':
        return show_app(d.get('exe'))
    if t == 'combo':
        vks = parse_combo(d.get('keys', ''))
        if sorted(vks) == sorted([KEYS['alt'], KEYS['f4']]):
            return close_front_window()
        press_combo(vks)
        return 'ok'
    if t == 'type':
        text = str(d.get('text', ''))[:10000]
        type_text(text)
        return f'Typed {len(text)} characters'
    if t == 'mouse':
        dx = max(-2000, min(2000, int(d.get('dx', 0))))
        dy = max(-2000, min(2000, int(d.get('dy', 0))))
        mouse_move(dx, dy)
        return 'ok'
    if t == 'click':
        btn = d.get('button', 'left')
        if btn not in ('left', 'right', 'middle'):
            raise ValueError('Unknown button')
        mouse_click(btn, bool(d.get('double')))
        return 'ok'
    if t == 'drag':
        mouse_button('left', bool(d.get('down')))
        return 'ok'
    if t == 'scroll':
        mouse_scroll(max(-3000, min(3000, int(d.get('dy', 0)))), max(-3000, min(3000, int(d.get('dx', 0)))))
        return 'ok'
    if t == 'sys':
        a = d.get('action')
        if a == 'lock':
            user32.LockWorkStation()
            return 'Laptop locked'
        if a == 'sleep':
            _later(lambda: ctypes.WinDLL('powrprof').SetSuspendState(False, True, False), 1.5)
            return 'Laptop is going to sleep'
        if a == 'screenshot':
            press_combo([0x5B, 0x2C])
            return 'Screenshot saved in Pictures › Screenshots'
        if a == 'desktop':
            press_combo([0x5B, 0x44])
            return 'ok'
        if a == 'switch':
            press_combo([0x12, 0x09])
            return 'ok'
        if a in ('shutdown', 'restart'):
            flag = '/s' if a == 'shutdown' else '/r'
            subprocess.run(['shutdown', flag, '/t', '30', '/c', f'Mini Gadget: {a} in 30 seconds (cancel from the phone)'],
                           creationflags=0x08000000, timeout=10)
            log.info('%s requested from the phone', a)
            return f'Laptop will {"shut down" if a == "shutdown" else "restart"} in 30 seconds'
        if a == 'cancel_shutdown':
            r = subprocess.run(['shutdown', '/a'], creationflags=0x08000000, timeout=10, capture_output=True)
            return 'Cancelled — the laptop stays on' if r.returncode == 0 else 'Nothing to cancel'
        if a == 'player_show':
            PLAYER.show()
            return 'Player window is open on the laptop — sign in to YouTube there if you like. It hides again when the next song plays.'
        if a == 'player_hide':
            PLAYER.hide()
            return 'Player window hidden'
        if a == 'close_window':
            return close_front_window()
        if a == 'wake':
            blackout_off()
            return 'Screen on'
        if a == 'monitor_off':
            blackout_on()
            return 'Screen off — tap Wake screen to turn it back on'
        raise ValueError('Unknown system action')
    if t == 'app':
        name = str(d.get('app', '')).lower()
        table = app_table()
        if name not in table:
            raise ValueError(f'App "{name}" is not allowed. Add it in config.json on the laptop.')
        open_target(table[name])
        return 'Opening…'
    if t == 'play':
        url = str(d.get('url', '')).strip()
        if not re.match(r'^https://(music|www)\.youtube\.com/watch\?v=[A-Za-z0-9_-]{6,20}$', url):
            raise ValueError('Only YouTube links can be played this way')
        try:
            return play_background(url)
        except Exception:
            log.exception('background player')
            return play_in_same_tab(url, str(d.get('title', ''))[:200], str(d.get('artist', ''))[:100])
    if t == 'aitidy':
        return ai_tidy(d.get('text', ''), str(d.get('lang', 'en')), account=d.get('account'))
    if t == 'aiopen':
        return ai_open(d.get('account'))
    if t == 'aicheck':
        return ai_check(d.get('account'))
    if t == 'aiaccount':
        return ai_account(d)
    if t == 'notesfolder':        # you asked from the phone: show the backup folder
        os.makedirs(notes_dir(), exist_ok=True)
        os.startfile(notes_dir())
        return 'The notes folder is open on the laptop'
    if t == 'url':
        url = str(d.get('url', '')).strip()
        if not re.match(r'^https?://\S+$', url, re.I) or len(url) > 4000:
            raise ValueError('Only http/https links can be opened')
        open_url(url)
        return 'Opened on laptop'
    if t == 'spotify':
        uri = str(d.get('uri', '')).strip()
        if not re.match(r'^spotify:(track|album|playlist|artist):[A-Za-z0-9]{10,40}$', uri):
            raise ValueError('Not a Spotify link')
        os.startfile(uri)
        return 'Opened in Spotify on laptop'
    if t == 'clip':
        set_clipboard(str(d.get('text', ''))[:200000])
        return 'Copied to laptop clipboard'
    if t == 'folder':
        os.makedirs(DROP_DIR, exist_ok=True)
        os.startfile(DROP_DIR)
        return 'Folder opened on laptop'
    raise ValueError('Unknown action')


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
