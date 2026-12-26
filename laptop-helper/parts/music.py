"""Playing in the background player, skipping songs, and music search."""
from .camera import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


def play_background(url):
    """Play a song in the helper's own hidden player: nothing comes to the front, no keys are typed."""
    with media['lock']:
        st = dict(media['state'])
    if st.get('status') == 'Playing' and not PLAYER.is_playing():
        press_combo([KEYS['playpause']])   # pause what's playing elsewhere (your Brave tab, Spotify…)
        time.sleep(0.25)
    t0 = time.time()
    ok = PLAYER.play(url)
    log.info('Background play %s in %.1fs (%s)', url[-11:], time.time() - t0, 'playing' if ok else 'still loading')
    return 'Playing on the laptop' if ok else 'Starting on the laptop…'


def _media_pos(st):
    pos = st.get('pos')
    if pos is None:
        return None
    if st.get('status') == 'Playing' and st.get('at'):
        pos += max(0, time.time() * 1000 - st['at']) / 1000
    return pos


def _yt_vid_now(st):
    """The YouTube video id of what is playing: from the cover-art lookup if it found one, else a search by title."""
    title = (st.get('title') or '').strip()
    if not title:
        return None
    if _art.get('key') and _art['key'][0] == title:
        m = re.search(r'/vi(?:_webp)?/([\w-]{11})/', _art.get('url') or '')
        if m:
            return m.group(1)
    res = search_youtube(title)
    for r in res:
        if _same(r['title'], title):
            return r['id']
    return res[0]['id'] if res else None


def _yt_up_next(vid):
    """The song YouTube would autoplay after this video (read from its public watch page)."""
    page = _get(f'https://www.youtube.com/watch?v={vid}', headers={'Cookie': 'CONSENT=YES+1; SOCS=CAI'}, timeout=8)
    m = re.search(r'"autoplayVideo":\{.{0,600}?"videoId":"([\w-]{11})"', page, re.S)
    if m and m.group(1) != vid:
        return m.group(1)
    for m in re.finditer(r'"(?:videoId|contentId)":"([\w-]{11})"', page):
        if m.group(1) != vid:
            return m.group(1)
    return None


def browser_skip_quietly(direction, st):
    """A YouTube video in your own browser (often in a tab that isn't even showing) has no next button
    Windows can reach without bringing the browser up. So the music moves to the hidden player instead:
    next = YouTube's up-next song, previous = this song from the start. Both play as a YouTube Music radio,
    so every later next / previous happens in the hidden player too (YouTube Music queues similar songs). No window opens, no keys are typed."""
    vid = _yt_vid_now(st)
    if not vid:
        return None
    if direction == 'next':
        nxt = _yt_up_next(vid)
        if not nxt:
            return None
        vid = nxt
    play_background(f'https://music.youtube.com/watch?v={vid}')   # YouTube Music builds the up-next queue itself
    return 'Next song' if direction == 'next' else 'Back to the start of the song'


def media_skip(direction):
    """Next / previous without bringing any window to the front."""
    with media['lock']:
        cur = str(media['state'].get('title') or '')
    # the hidden player only when it is what you hear (or Windows shows its song)
    if (PLAYER.is_playing() or (cur and _from_player(cur))) and PLAYER.skip(direction):
        log.info('skip %s: background player', direction)
        return 'ok'
    with media['lock']:
        st = dict(media['state'])
    app = str(st.get('app') or '').lower()
    supported = st.get('canNext' if direction == 'next' else 'canPrev')
    if not st.get('none') and supported is False and any(b in app for b in BROWSER_APPS):
        try:
            r = browser_skip_quietly(direction, st)
            log.info('skip %s: browser song moved to the hidden player -> %s', direction, r)
            if r:
                return r
        except Exception:
            log.exception('quiet skip')
        return "Couldn't find the next song - try again"
    log.info('skip %s: media key (app=%s, supported=%s)', direction, app, supported)
    press_combo([KEYS[direction]])
    return 'ok'


# ---------- music search (YouTube: no key; Spotify: free Client ID + secret, optional) ----------
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
_sp_tok = {'token': None, 'exp': 0}
_sp_lock = threading.Lock()


def _get(url, headers=None, data=None, timeout=10):
    req = urllib.request.Request(url, data=data, headers={'User-Agent': UA, 'Accept-Language': 'en-IN,en;q=0.9', **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode('utf-8', 'replace')


def _txt(o):
    if not isinstance(o, dict):
        return ''
    if 'simpleText' in o:
        return o['simpleText']
    return ''.join(r.get('text', '') for r in o.get('runs', []))


def search_youtube(q):
    from urllib.parse import quote_plus
    page = _get('https://www.youtube.com/results?search_query=' + quote_plus(q) + '&sp=EgIQAQ%253D%253D',
                headers={'Cookie': 'CONSENT=YES+1; SOCS=CAI'})
    m = re.search(r'ytInitialData\s*=\s*(\{.*?\});\s*</script>', page, re.S)
    if not m:
        raise ValueError('YouTube search is not available right now')
    data = json.loads(m.group(1))
    out, seen = [], set()

    def walk(o):
        if len(out) >= 15:
            return
        if isinstance(o, dict):
            v = o.get('videoRenderer')
            if isinstance(v, dict) and v.get('videoId') and v['videoId'] not in seen:
                seen.add(v['videoId'])
                out.append({'id': v['videoId'], 'kind': 'video', 'title': _txt(v.get('title')), 'channel': _txt(v.get('ownerText')),
                            'sub': ' · '.join(x for x in (_txt(v.get('ownerText')), _txt(v.get('lengthText'))) if x),
                            'img': f"https://i.ytimg.com/vi/{v['videoId']}/mqdefault.jpg"})
                return
            for x in o.values():
                walk(x)
        elif isinstance(o, list):
            for x in o:
                walk(x)
    walk(data)
    return out


def spotify_token(cid=None, secret=None):
    cid = cid or conf.get('spotifyId')
    secret = secret or conf.get('spotifySecret')
    if not cid or not secret:
        return None
    with _sp_lock:
        if _sp_tok['token'] and time.time() < _sp_tok['exp'] and cid == conf.get('spotifyId'):
            return _sp_tok['token']
        auth = base64.b64encode(f'{cid}:{secret}'.encode()).decode()
        try:
            r = json.loads(_get('https://accounts.spotify.com/api/token', data=b'grant_type=client_credentials',
                                headers={'Authorization': 'Basic ' + auth, 'Content-Type': 'application/x-www-form-urlencoded'}))
        except urllib.error.HTTPError as e:
            raise ValueError('Spotify did not accept the Client ID / secret') from e
        _sp_tok.update(token=r['access_token'], exp=time.time() + int(r.get('expires_in', 3600)) - 60)
        return _sp_tok['token']


def search_spotify(q):
    from urllib.parse import quote_plus
    tok = spotify_token()
    if not tok:
        return None
    d = json.loads(_get('https://api.spotify.com/v1/search?type=track,album,playlist&limit=8&market=IN&q=' + quote_plus(q),
                        headers={'Authorization': 'Bearer ' + tok}))
    out = []

    def img(it):
        ims = (it.get('images') or (it.get('album') or {}).get('images') or [])
        return ims[-2]['url'] if len(ims) > 1 else (ims[0]['url'] if ims else '')
    for it in (d.get('tracks') or {}).get('items') or []:
        if it:
            out.append({'id': it['id'], 'kind': 'track', 'title': it['name'],
                        'sub': ', '.join(a['name'] for a in it.get('artists', [])), 'img': img(it)})
    for key, kind in (('albums', 'album'), ('playlists', 'playlist')):
        for it in (d.get(key) or {}).get('items') or []:
            if it:
                who = ', '.join(a['name'] for a in it.get('artists', [])) if kind == 'album' else (it.get('owner') or {}).get('display_name', '')
                out.append({'id': it['id'], 'kind': kind, 'title': it['name'], 'sub': f'{kind.title()} · {who}', 'img': img(it)})
    return out


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
