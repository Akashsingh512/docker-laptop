"""The hidden background music player, what's playing (Windows media session) and its cover picture."""
from .browser import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


def _player_browser():
    for exe in (browser_path(), BRAVE,
                os.path.join(os.environ.get('ProgramFiles', ''), r'Google\Chrome\Application\chrome.exe'),
                os.path.join(os.environ.get('ProgramFiles(x86)', ''), r'Microsoft\Edge\Application\msedge.exe')):
        if exe and os.path.isfile(exe):
            return exe
    return None


PLAYER = player.Player(_player_browser(), os.path.join(CONF_DIR, 'player'), log=log)


# ---------------------------------------------------------------- now playing (Windows media session)
MEDIA_PS1 = os.path.join(HERE, 'media.ps1')
media = {'state': {'none': True}, 'thumb': b'', 'thumbType': 'image/png', 'thumbId': 0,
         'proc': None, 'lastAsk': 0.0, 'lock': threading.Lock(), 'fails': 0}
APP_NAMES = [('spotify', 'Spotify'), ('brave', 'Brave'), ('chrome', 'Chrome'), ('msedge', 'Edge'), ('firefox', 'Firefox'),
             ('308046b0af4a39cb', 'Firefox'), ('vlc', 'VLC'), ('zunemusic', 'Media Player'), ('zunevideo', 'Movies & TV'),
             ('youtube', 'YouTube'), ('applemusic', 'Apple Music'), ('amazonmusic', 'Amazon Music'), ('wynk', 'Wynk'), ('jiosaavn', 'JioSaavn')]


def app_name(aumid):
    a = (aumid or '').lower()
    for k, v in APP_NAMES:
        if k in a:
            return v
    base = re.split(r'[!\\/]', aumid or '')[-1]
    return re.sub(r'\.exe$', '', base, flags=re.I) or 'Laptop'


def _media_reader():
    while True:
        if time.time() - media['lastAsk'] > 120:  # nobody is looking: pause to save battery
            p = media['proc']
            if p and p.poll() is None:
                p.terminate()
            media['proc'] = None
            time.sleep(1)
            continue
        try:
            p = subprocess.Popen(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', MEDIA_PS1],
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                                 creationflags=0x08000000, text=True, encoding='utf-8', errors='replace')
            media['proc'] = p
            started = time.time()
            for line in p.stdout:
                if time.time() - media['lastAsk'] > 120:
                    break
                try:
                    d = json.loads(line)
                except ValueError:
                    continue
                with media['lock']:
                    if 'thumb' in d:
                        raw = d.pop('thumb') or ''
                        try:
                            media['thumb'] = base64.b64decode(raw) if raw else b''
                        except ValueError:
                            media['thumb'] = b''
                        media['thumbType'] = d.pop('thumbType', None) or 'image/png'
                        media['thumbId'] += 1
                    d['at'] = int(time.time() * 1000)
                    media['state'] = d
                media['fails'] = 0
            if p.poll() is None:
                p.terminate()
            if time.time() - started < 10:
                media['fails'] += 1
        except Exception:
            log.exception('media reader')
            media['fails'] += 1
        media['state'] = {'none': True, 'unavailable': media['fails'] >= 3}
        time.sleep(min(60, 3 * max(1, media['fails'])))


def get_media():
    first = media['lastAsk'] == 0
    media['lastAsk'] = time.time()
    if first:
        threading.Thread(target=_media_reader, daemon=True).start()
    with media['lock']:
        d = dict(media['state'])
        if not d.get('none') and not d.get('error'):
            d['appName'] = app_name(d.get('app'))
            d['thumbId'] = media['thumbId'] if media['thumb'] else 0
        d['now'] = int(time.time() * 1000)
    if not d.get('none') and not d.get('error'):
        art = _art_for(d)
        if art:
            d['art'] = art
        # Windows calls our hidden player "Brave", but the user's own Brave shows nothing: say what it is
        if d.get('title') and _from_player(d['title']):
            d['appName'] = 'Background player'
            d['bg'] = True
            d['bgShown'] = bool(PLAYER.shown)
    return d


_bg = {'t': 0.0, 'title': None, 'res': False}


def _from_player(title):
    """True when the song Windows reports is the one in our hidden background player (checked every few seconds)."""
    now = time.time()
    if _bg['title'] == title and now - _bg['t'] < 6:
        return _bg['res']
    res = False
    try:
        if PLAYER.running():
            t = PLAYER._eval("(()=>{const m=navigator.mediaSession&&navigator.mediaSession.metadata;return (m&&m.title)||document.title})()")
            res = _same(t, title)
    except Exception:
        pass
    _bg.update(t=now, title=title, res=res)
    return res


# ---------------------------------------------------------------- sharp cover picture
# Windows hands over only a tiny thumbnail (YouTube in a browser: 150x84), which looks blurry on the
# phone's big screens. Find a sharp copy once per song, in the background, and send its address.
_art = {'key': None, 'url': '', 'busy': False}


def _norm(s):
    return re.sub(r'[^a-z0-9]+', '', (s or '').lower())


def _same(a, b):
    a, b = _norm(a), _norm(b)
    return bool(a and b) and (a in b or b in a)


def _head_ok(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, method='HEAD', headers={'User-Agent': UA}), timeout=6) as r:
            return r.status == 200
    except Exception:
        return False


def _yt_best(vid):
    """Largest 16:9 thumbnail without black bars that the video has."""
    for name in ('maxresdefault', 'hq720'):
        u = f'https://i.ytimg.com/vi/{vid}/{name}.jpg'
        if _head_ok(u):
            return u
    return f'https://i.ytimg.com/vi/{vid}/mqdefault.jpg'


def _player_art(title):
    """When our background player is the one playing this song, ask its page for the cover."""
    try:
        if not PLAYER.running():
            return ''
        r = PLAYER._eval("(()=>{const m=navigator.mediaSession&&navigator.mediaSession.metadata;"
                         "const a=m?[...(m.artwork||[])].sort((x,y)=>(parseInt(y.sizes)||0)-(parseInt(x.sizes)||0)):[];"
                         "return JSON.stringify({t:(m&&m.title)||document.title,src:a.length?a[0].src:'',href:location.href})})()")
        d = json.loads(r) if isinstance(r, str) else None
        if not d or not _same(d.get('t'), title):
            return ''
        href, src = d.get('href') or '', d.get('src') or ''
        m = re.search(r'i\.ytimg\.com/vi(?:_webp)?/([\w-]{11})/', src)
        if m:                                    # a video: its own thumbnails go up to 1280x720
            return _yt_best(m.group(1))
        if 'googleusercontent.com' in src:       # YouTube Music album art: ask for a bigger square
            return re.sub(r'=w\d+-h\d+', '=w800-h800', src)
        m = re.search(r'[?&]v=([\w-]{11})', href)
        if m and not src:
            return _yt_best(m.group(1))
        return src
    except Exception:
        return ''


def _find_art(title, artist, app):
    url = _player_art(title)
    if url:
        return url
    q = title if not artist or _norm(artist) in _norm(title) else f'{title} {artist}'
    if 'spotify' in (app or '').lower():
        try:
            tracks = [r for r in (search_spotify(q) or []) if r['kind'] == 'track' and r['img']]
            if tracks:
                return tracks[0]['img']
        except Exception:
            pass
    try:
        res = search_youtube(q)
        if res:
            return _yt_best(res[0]['id'])
    except Exception as e:
        log.info('Cover picture lookup failed: %s', e)
    return ''


def _art_for(d):
    title = (d.get('title') or '').strip()
    if not title:
        return ''
    key = (title, d.get('artist') or '')
    if _art['key'] != key and not _art['busy']:
        _art['busy'] = True

        def run():
            try:
                url = _find_art(title, key[1], d.get('app') or '')
            except Exception:
                url = ''
            _art.update(key=key, url=url, busy=False)
        threading.Thread(target=run, daemon=True).start()
    return _art['url'] if _art['key'] == key else ''


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
