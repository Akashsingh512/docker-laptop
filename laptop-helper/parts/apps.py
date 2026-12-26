"""Installed apps (like Start > All apps), their icons, and launching them."""
from .music import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


# ---------- installed apps (Start menu list, like "All apps") ----------
_apps = {'list': None, 'at': 0.0}
_APP_SKIP = re.compile(r'\b(uninstall|uninstaller|readme|read me|release notes|documentation|help|manual|license|website|support)\b', re.I)


def installed_apps(force=False):
    if not force and _apps['list'] is not None and time.time() - _apps['at'] < 120:
        return _apps['list']
    raw = PSW.call('apps', 30)
    seen, out = set(), []
    for line in raw.splitlines():
        name, _, aid = line.partition('\t')
        name, aid = name.strip(), aid.strip()
        if not name or not aid or _APP_SKIP.search(name) or re.match(r'^https?:', aid, re.I):
            continue
        key = name.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append({'name': name, 'id': aid})
    out.sort(key=lambda a: a['name'].lower())
    _apps.update(list=out, at=time.time())
    return out


# real app icons (the same ones Start shows), saved once as small PNGs in %APPDATA%\MiniGadgetHelper\icons
ICON_DIR = os.path.join(CONF_DIR, 'icons')
PSW_ICONS = _PSWorker(os.path.join(HERE, 'psworker.ps1'))   # separate, so brightness never waits for icons
_icons = {'busy': False, 'done_for': None}


def _icon_path(app_id):
    import hashlib
    return os.path.join(ICON_DIR, hashlib.sha1(app_id.encode('utf-8')).hexdigest()[:16] + '.png')


def build_icons(apps):
    """Save icons for every app that doesn't have one yet (runs in the background, ~5-15 s the first time)."""
    if _icons['busy']:
        return
    _icons['busy'] = True
    try:
        os.makedirs(ICON_DIR, exist_ok=True)
        with open(os.path.join(ICON_DIR, 'list.txt'), 'w', encoding='utf-8') as f:
            for a in apps:
                if '\t' not in a['id'] and '\n' not in a['id']:
                    f.write(f"{a['id']}\t{_icon_path(a['id'])}\n")
        t0 = time.time()
        res = PSW_ICONS.call('icons', 180)
        log.info('App icons ready (%s ok/failed) in %.1fs', res, time.time() - t0)
        _icons['done_for'] = len(apps)
    except Exception:
        log.exception('app icons')
    finally:
        _icons['busy'] = False


def app_icons():
    apps = installed_apps()
    out = {}
    for a in apps:
        p = _icon_path(a['id'])
        try:
            with open(p, 'rb') as f:
                out[a['id']] = 'data:image/png;base64,' + base64.b64encode(f.read()).decode()
        except OSError:
            pass
    if len(out) < len(apps) and not _icons['busy'] and _icons['done_for'] != len(apps):
        threading.Thread(target=build_icons, args=(apps,), daemon=True).start()
    return {'icons': out, 'ready': not _icons['busy'] and (len(out) >= len(apps) or _icons['done_for'] == len(apps))}


def launch_app(app_id):
    app_id = str(app_id or '').strip()
    match = next((a for a in installed_apps() if a['id'] == app_id), None)
    if not match:
        match = next((a for a in installed_apps(force=True) if a['id'] == app_id), None)
    if not match:
        raise ValueError('That app is not installed on this laptop any more')
    subprocess.Popen(['explorer.exe', 'shell:AppsFolder\\' + match['id']], close_fds=True)
    log.info('Launching %s from the phone', match['name'])
    return f"Opening {match['name']}"


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
