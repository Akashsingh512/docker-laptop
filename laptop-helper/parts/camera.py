"""The Windows Camera app: pressing its buttons and handing photos to the phone."""
from .events import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


# ---------- Camera app: press its buttons, and hand the photos to the phone ----------
CAMERA_EXES = ('windowscamera.exe',)
PHOTO_EXT = {'.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.mp4': 'video/mp4', '.mov': 'video/quicktime'}


class _KFGUID(ctypes.Structure):
    _fields_ = [('a', wintypes.DWORD), ('b', wintypes.WORD), ('c', wintypes.WORD), ('d', ctypes.c_ubyte * 8)]


def _known_folder(guid):
    import uuid
    g = _KFGUID()
    ctypes.memmove(ctypes.byref(g), uuid.UUID(guid).bytes_le, 16)
    p = ctypes.c_wchar_p()
    try:
        if ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(g), 0, None, ctypes.byref(p)) == 0:
            return p.value
    finally:
        if p:
            ctypes.windll.ole32.CoTaskMemFree(p)
    return None


def camera_dirs():
    home = os.path.expanduser('~')
    cands = [_known_folder('AB5FB87B-7CE2-4F83-915D-550846C9537B'),   # FOLDERID_CameraRoll
             os.path.join(home, 'Pictures', 'Camera Roll'), os.path.join(home, 'OneDrive', 'Pictures', 'Camera Roll')]
    out = []
    for d in cands:
        if d and os.path.isdir(d) and os.path.normcase(os.path.realpath(d)) not in [os.path.normcase(os.path.realpath(x)) for x in out]:
            out.append(d)
    return out


def camera_list(limit=40):
    """Newest photos and videos in the Camera Roll folder(s). 'f' is the id the phone asks for them by."""
    items = []
    for i, d in enumerate(camera_dirs()):
        for root, subs, files in os.walk(d):
            if os.path.relpath(root, d).count(os.sep) >= 1:   # the folder and one level below is enough
                subs[:] = []
            for name in files:
                ext = os.path.splitext(name)[1].lower()
                if ext not in PHOTO_EXT:
                    continue
                p = os.path.join(root, name)
                try:
                    st = os.stat(p)
                except OSError:
                    continue
                rel = os.path.relpath(p, d).replace(os.sep, '/')
                items.append({'f': f'{i}/{rel}', 'name': name, 'time': int(st.st_mtime * 1000), 'size': st.st_size,
                              'video': PHOTO_EXT[ext].startswith('video')})
    items.sort(key=lambda x: -x['time'])
    return items[:limit]


def camera_file(token):
    """Path of a Camera Roll file, only if it really is one of the listed ones (no other files)."""
    if not any(it['f'] == token for it in camera_list(400)):
        return None
    i, rel = token.split('/', 1)
    base = camera_dirs()[int(i)]
    p = os.path.realpath(os.path.join(base, rel.replace('/', os.sep)))
    if not os.path.normcase(p).startswith(os.path.normcase(os.path.realpath(base)) + os.sep):
        return None
    return p


_cam = {'rec': False, 'since': 0.0, 'watch': None}


def _cam_path(token):
    i, rel = token.split('/', 1)
    return os.path.join(camera_dirs()[int(i)], rel.replace('/', os.sep))


def _wait_saved(token, max_wait):
    """Wait until Camera has finished writing a file (its size stops changing)."""
    end, last, same_since = time.time() + max_wait, -1, None
    while time.time() < end:
        try:
            size = os.path.getsize(_cam_path(token))
        except (OSError, IndexError, ValueError):
            size = -1
        if size > 0 and size == last:
            same_since = same_since or time.time()
            if time.time() - same_since >= 1.2:
                return True
        else:
            same_since, last = None, size
        time.sleep(0.3)
    return False


def _cam_item(token):
    return next((it for it in camera_list(60) if it['f'] == token), None)


def _cam_click(act, hwnd):
    try:
        out = PSW.call(f'uia-cam {act} {hwnd}', 12)
    except Exception as e:
        out = f'ERR {e}'
    if out.startswith('clicked'):
        return out[8:]
    log.info('Camera button "%s" not found (%s)', act, out[:300])
    return None


def _rec_start():
    _cam.update(rec=True, since=time.time())
    if _cam['watch'] and _cam['watch'].is_alive():
        return

    def watch():   # notices when recording is stopped on the laptop itself (or Camera is closed)
        idle = 0
        while _cam['rec']:
            time.sleep(3)
            f = front_app(fresh=True)
            if not f or f['exe'].lower() not in CAMERA_EXES:
                continue          # Camera is behind another window: keep the state as it was
            try:
                idle = idle + 1 if PSW.call(f'uia-cam state {f["hwnd"]}', 12) == 'idle' else 0
                if idle >= 2:
                    _cam['rec'] = False
            except Exception:
                pass
    _cam['watch'] = threading.Thread(target=watch, daemon=True)
    _cam['watch'].start()


def _rec_finish(before):
    """After a recording stops: wait for the video file to be complete, then hand it over."""
    since = _cam['since']
    _cam['rec'] = False
    end = time.time() + 25
    while time.time() < end:
        vids = [it for it in camera_list(10) if it['video'] and (it['time'] > before or (since and it['time'] >= since * 1000 - 1000))]
        if vids:
            _wait_saved(vids[0]['f'], 20)
            return {'text': 'Video saved', 'file': _cam_item(vids[0]['f']) or vids[0]}
        time.sleep(0.5)
    return {'text': 'Recording stopped — the video should appear in Photos in a moment'}


def camera_status():
    return {'rec': int(time.time() - _cam['since']) if _cam['rec'] else 0}


def camera_action(act):
    if act == 'open':
        subprocess.Popen(['explorer.exe', 'microsoft.windows.camera:'], creationflags=0x08000000)
        return {'text': 'Opening Camera on the laptop…'}
    f = front_app(fresh=True)
    if not f or f['exe'].lower() not in CAMERA_EXES:
        raise ValueError('Open the Camera app on the laptop first — it has to be the window in front')
    newest = (camera_list(1) or [{'time': 0}])[0]['time']
    if act == 'stop':
        if not _cam_click('stop', f['hwnd']):
            press_combo([KEYS['space']])
        return _rec_finish(newest)
    name = _cam_click(act, f['hwnd'])
    if act != 'shot':
        if name is None:
            raise ValueError("Couldn't find that button in the Camera app")
        return {'text': 'ok'}
    if name is None:
        press_combo([KEYS['space']])   # the shutter has focus when Camera opens
    low = (name or '').lower()
    if 'stop' in low:                  # it was recording: this press stopped it
        return _rec_finish(newest)
    if 'video' in low:                 # video mode: this press started a recording
        _rec_start()
        return {'text': 'Recording video…', 'recording': True}
    end = time.time() + 7
    while time.time() < end:           # a photo: wait until it is saved, then tell the phone which file
        time.sleep(0.4)
        top = camera_list(1)
        if top and top[0]['time'] > newest:
            if top[0]['video']:        # unknown button name, but a video file started growing
                _rec_start()
                return {'text': 'Recording video…', 'recording': True}
            _wait_saved(top[0]['f'], 5)
            return {'text': 'Photo taken', 'file': _cam_item(top[0]['f']) or top[0]}
    return {'text': 'Shutter pressed'}


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
