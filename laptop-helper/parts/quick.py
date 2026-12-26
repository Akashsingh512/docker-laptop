"""Laptop quick settings (Wi-Fi, Bluetooth, dark mode, keep awake...)."""
from .notes import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


# ---------------------------------------------------------------- laptop quick settings
# Wi-Fi, Bluetooth and Mobile hotspot go through Windows' own radio / tethering APIs (psworker.ps1);
# dark mode, keep-awake, sound and mic mute are done here.
_awake = {'on': False}
_qs_cache = {'t': 0.0, 'v': None}


def _dark_mode(on=None):
    import winreg
    key = r'Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
    if on is not None:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key, 0, winreg.KEY_SET_VALUE) as k:
            for name in ('AppsUseLightTheme', 'SystemUsesLightTheme'):
                winreg.SetValueEx(k, name, 0, winreg.REG_DWORD, 0 if on else 1)
        # tell open apps the theme changed (the text goes as a pointer: this function takes numbers only)
        res, what = ctypes.c_size_t(), ctypes.create_unicode_buffer('ImmersiveColorSet')
        user32.SendMessageTimeoutW(0xFFFF, 0x001A, 0, ctypes.addressof(what), 0x2, 3000, ctypes.byref(res))
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as k:
            return winreg.QueryValueEx(k, 'AppsUseLightTheme')[0] == 0
    except OSError:
        return False


def _set_awake(on):
    _awake['on'] = bool(on)
    # ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED; held by a thread that lives while it is on
    if on and not _awake.get('thread'):
        def hold():
            while _awake['on']:
                ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x1 | 0x2)
                time.sleep(30)
            ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)
            _awake['thread'] = None
        _awake['thread'] = threading.Thread(target=hold, daemon=True)
        _awake['thread'].start()


def quick_settings(fresh=False):
    if not fresh and _qs_cache['v'] and time.time() - _qs_cache['t'] < 4:
        return _qs_cache['v']
    out = {}
    try:
        for line in PSW.call('qs-get', 20).splitlines():
            p = line.split('\t')
            if len(p) >= 2:
                out[p[0]] = {'state': p[1]}
                if p[0] == 'hotspot' and len(p) >= 4:
                    out[p[0]].update(ssid=p[2], clients=int(p[3]) if p[3].isdigit() else 0)
    except Exception as e:
        log.info('Quick settings: %s', e)
    try:
        out['mute'] = {'state': 'on' if get_volume()['muted'] else 'off'}
    except Exception:
        pass
    try:
        out['mic'] = {'state': 'on' if mic_muted() else 'off'}
    except Exception:
        out['mic'] = {'state': 'none'}
    out['dark'] = {'state': 'on' if _dark_mode() else 'off'}
    out['awake'] = {'state': 'on' if _awake['on'] else 'off'}
    _qs_cache.update(t=time.time(), v=out)
    return out


def set_quick(name, on):
    if name in ('wifi', 'bluetooth', 'hotspot'):
        r = PSW.call(f'qs-set {name} {"on" if on else "off"}', 30)
        if r and r != 'ok':
            raise ValueError(r)
    elif name == 'mute':
        set_volume(muted=on)
    elif name == 'mic':
        mic_muted(on)
    elif name == 'dark':
        _dark_mode(on)
    elif name == 'awake':
        _set_awake(on)
    else:
        raise ValueError('Unknown setting')
    log.info('Quick setting %s -> %s', name, 'on' if on else 'off')
    return quick_settings(fresh=True)


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
