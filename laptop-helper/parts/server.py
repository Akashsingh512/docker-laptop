"""The web server the phone talks to: pairing page, phone data copy, all /api routes."""
from .actions import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


# ---------- Wi-Fi changes: show the new address + scan-to-connect code ----------
net = {'ip': None, 'changedAt': 0}


def _ip_watcher():
    net['ip'] = local_ips()[0]
    while True:
        time.sleep(8)
        try:
            ip = local_ips()[0]
        except Exception:
            continue
        if ip == net['ip'] or ip.startswith('127.'):
            if ip.startswith('127.'):
                net['ip'] = ip  # offline for now; the next real address counts as a change
            continue
        old, net['ip'] = net['ip'], ip
        net['changedAt'] = time.time()
        log.info('Network address changed %s -> %s', old, ip)
        if conf['tokens'] and old and not old.startswith('127.'):
            try:
                webbrowser.open(f'http://127.0.0.1:{PORT}/?changed=1')  # default browser, on this laptop only
            except Exception:
                pass


def phone_link(ip):
    return f'http://{ip}:{PORT}/app/?pair={pair["pin"]}#laptop'


# ---------- phone data copy (so data follows the phone to a new address) ----------
SYNC_FILE = os.path.join(CONF_DIR, 'phone-data.json')
MAX_SYNC = 5_000_000


def safe_name(name):
    name = os.path.basename(str(name).replace('\\', '/'))
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', name).strip(' .') or 'file'
    return name[:150]


def unique_path(folder, name):
    base, ext = os.path.splitext(name)
    path = os.path.join(folder, name)
    k = 1
    while os.path.exists(path):
        path = os.path.join(folder, f'{base} ({k}){ext}')
        k += 1
    return path


# ---------------------------------------------------------------- HTTP server
def _ago(t):
    m = int((time.time() - t) // 60)
    return 'just now' if m < 1 else f'{m} min ago' if m < 60 else f'{m // 60} h {m % 60} min ago'


def pair_state(known=''):
    """What the pairing page shows; it asks every second, so a new code appears at once."""
    drop_idle()
    ips = local_ips()
    link = phone_link(ips[0])
    out = {'code': show_code(pair['pin']), 'wait': pair_wait_left(), 'link': link, 'ip': ips[0], 'ips': ips[1:],
           'phones': [{'id': t['id'][:8], 'device': t.get('device') or 'Phone', 'used': _ago(t.get('used', t.get('added', 0))),
                       'left': max(0, int((IDLE_LIMIT - (time.time() - t.get('used', t.get('added', 0)))) // 60))} for t in sessions()]}
    if known != pair['pin'] + link:
        out['svg'], out['key'] = qr.svg(link, scale=6), pair['pin'] + link
    return out


def pairing_page(changed=False):
    return f'''<!DOCTYPE html><html><head><meta charset="utf-8"><title>Mini Gadget Helper</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{{font-family:system-ui,Segoe UI,sans-serif;background:#0a0a0b;color:#ededef;margin:0;padding:32px;max-width:720px}}
.box{{background:#131315;border-radius:18px;padding:22px;margin:16px 0}}.big{{font-size:44px;font-weight:600;letter-spacing:2px}}
.pin{{font-size:56px;font-weight:600;letter-spacing:6px;color:#ededef;font-family:ui-monospace,Consolas,monospace}}.warn{{border:1px solid #e8b86a;color:#e8b86a}}
.qr{{display:flex;gap:22px;align-items:center;flex-wrap:wrap}}.qrimg svg{{display:block;border-radius:10px}}.lnk{{font-family:monospace;font-size:13px;color:#9db1ff;word-break:break-all}}small{{color:#8a93a6}}li{{margin:8px 0}}
button{{background:#2a3142;color:#fff;border:0;border-radius:10px;padding:8px 14px;cursor:pointer;margin-left:8px}}ol li{{margin:6px 0}}
.paused{{color:#e8b86a;font-weight:600}}.paused:empty{{display:none}}.locked .qrimg,.locked .pin{{opacity:.35}}</style></head><body>
<h1>Mini Gadget Helper <small>v{VERSION} · running</small></h1>
{'<div class="box warn"><b>Wi-Fi changed.</b> The laptop has a new address. Scan the code below with the phone to reconnect.</div>' if changed else ''}
<div id="pairing">
<div class="box qr"><div class="qrimg" id="qr"></div><div><b>Scan to connect</b><br><small>In the Mini Gadget app open <b>Laptop → Scan QR code</b> and point it here. Phone and laptop must be on the same Wi-Fi.</small>
<p class="lnk" id="lnk"></p></div></div>
<div class="box"><small>Pairing code</small><div class="pin" id="pin"></div><p class="paused" id="paused"></p>
<small>A new code after each pairing, after every wrong try (then pairing pauses for 30 seconds) and each time the helper starts.
The code is never sent over the Wi-Fi: the phone uses it to prove it is talking to this laptop, and everything after that is encrypted.</small></div>
</div>
<div class="box"><small>Laptop address</small><div class="big" id="ip"></div><small id="ips"></small></div>
<div class="box"><b>On your phone:</b><ol><li>Open Mini Gadget → <b>Laptop</b></li><li>Tap <b>Scan QR code</b> and point at the code above, or type the address and code → <b>Connect</b></li>
<li>Phone and laptop must be on the <b>same Wi-Fi</b>.</li><li>A phone that doesn't use the app for 9 hours has to scan again.</li></ol></div>
<div class="box"><b>Paired phones</b><ul id="phones"></ul>
<button onclick="post('/local/newpin')">New pairing code</button><button onclick="if(confirm('Remove every phone? Each will need to scan the code again.'))post('/local/unpairall')">Remove all phones</button><button onclick="if(confirm('Stop the helper?'))post('/local/quit')">Stop helper</button></div>
<script>let key='';const $=id=>document.getElementById(id);const esc=t=>String(t).replace(/[&<>"]/g,c=>({{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}})[c]);
function post(u,b){{return fetch(u,{{method:'POST',headers:{{'X-Local':'1','Content-Type':'application/json'}},body:JSON.stringify(b||{{}})}}).then(tick)}}
function unpair(p){{if(confirm('Remove this phone? It will need to scan the code again.'))post('/local/unpair',{{prefix:p}})}}
async function tick(){{try{{const r=await (await fetch('/local/pairstate?known='+encodeURIComponent(key),{{headers:{{'X-Local':'1'}}}})).json();
if(r.svg){{$('qr').innerHTML=r.svg;key=r.key}}$('pin').textContent=r.code;$('lnk').textContent=r.link;$('ip').textContent=r.ip;$('ips').textContent=r.ips.length?'Other addresses: '+r.ips.join(', '):'';
$('paused').textContent=r.wait?'A wrong code was tried. Pairing is paused for '+r.wait+' s; then use the new code.':'';$('pairing').classList.toggle('locked',!!r.wait);
$('phones').innerHTML=r.phones.length?r.phones.map(p=>'<li>'+esc(p.device)+' <small>used '+esc(p.used)+' · '+(p.left>=60?Math.floor(p.left/60)+' h ':'')+(p.left%60)+' min until it must scan again</small> <button onclick="unpair(\\''+esc(p.id)+'\\')">Remove</button></li>').join(''):'<li>No phone paired yet</li>';}}catch(e){{}}}}
tick();setInterval(tick,1000);</script></body></html>'''


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'MiniGadgetHelper/' + VERSION

    def log_message(self, fmt, *args):
        pass

    # --- helpers
    def _ip(self):
        ip = ipaddress.ip_address(self.client_address[0])
        if getattr(ip, 'ipv4_mapped', None):
            ip = ip.ipv4_mapped
        return ip

    def client_ok(self):
        ip = self._ip()
        return ip.is_private or ip.is_loopback or ip.is_link_local

    def is_local(self):
        host = (self.headers.get('Host') or '').split(':')[0].lower()
        return self._ip().is_loopback and host in ('localhost', '127.0.0.1')  # Host check blocks DNS-rebinding

    def cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-MG, X-MG-Q')
        self.send_header('Access-Control-Expose-Headers', 'X-MG, X-MG-CT, Content-Length')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Access-Control-Allow-Local-Network', 'true')
        self.send_header('Access-Control-Max-Age', '600')

    def _reset(self):
        self.sess, self.q, self.auth_err = None, '', None

    def send_json(self, code, obj, cors=True):
        body = json.dumps(obj).encode()
        if self.sess:
            return self.send_sealed(code, [body], len(body), 'application/json')
        self.send_response(code)
        if cors:
            self.cors()
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def send_html(self, text, code=200):
        body = text.encode()
        self.send_response(code)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def send_sealed(self, code, chunks, total, ctype, cache='no-store'):
        """An encrypted answer (see secure.py): frames, with X-MG tying it to the request."""
        nonce = secrets.token_bytes(16)
        self.send_response(code)
        self.cors()
        self.send_header('Content-Type', 'application/octet-stream')
        self.send_header('X-MG', reply_header(self.sess, nonce, code, ctype))
        self.send_header('X-MG-CT', ctype)
        self.send_header('Content-Length', str(sealed_size(total)))
        self.send_header('Cache-Control', cache)
        self.end_headers()
        for part in seal_frames(self.sess.key, b'r', nonce, chunks, total):
            self.wfile.write(part)

    def send_data(self, data, ctype, cache='no-store'):
        return self.send_sealed(200, [data], len(data), ctype, cache)

    def send_path(self, fp, ctype):
        size = os.path.getsize(fp)

        def chunks():
            with open(fp, 'rb') as fh:
                while True:
                    c = fh.read(256 * 1024)
                    if not c:
                        return
                    yield c
        return self.send_sealed(200, chunks(), size, ctype)

    def body_bytes(self, limit):
        n = int(self.headers.get('Content-Length') or 0)
        if self.sess:
            if self.command == 'POST' and n < FRAME_EXTRA:
                raise ValueError('Bad message')
            if n > sealed_size(limit):
                raise ValueError('Request too big')
            return b''.join(open_frames(self.sess.key, b'q', self.sess.nonce, self.rfile.read, n, limit)) if n else b''
        if n > limit:
            raise ValueError('Request too big')
        return self.rfile.read(n) if n else b''

    def body_json(self, limit=1_000_000):
        return json.loads(self.body_bytes(limit).decode('utf-8') or '{}')

    def qs(self):
        return parse_qs(self.q) if self.sess else {}

    def authed(self):
        """A request from a paired phone: checks the X-MG signature, time, repeats and the 9-hour limit."""
        if self.sess:
            return True
        h = self.headers.get('X-MG')
        if not h:
            self.auth_err = AuthError('This laptop now uses secure pairing. Scan its code again' if self.headers.get('X-Token') else 'Not paired')
            return False
        try:
            self.sess, self.q = open_request(h, self.command, urlparse(self.path).path, self.headers.get('X-MG-Q') or '')
        except AuthError as e:
            self.auth_err = e
            return False
        return True

    def deny(self):
        e = self.auth_err or AuthError('Not paired')
        return self.send_json(401, {'error': str(e), 'repair': e.repair, 'expired': e.expired, 'now': int(time.time() * 1000)})

    def drain(self):
        n = int(self.headers.get('Content-Length') or 0)
        while n > 0:
            chunk = self.rfile.read(min(n, 65536))
            if not chunk:
                break
            n -= len(chunk)

    # --- routes
    def do_OPTIONS(self):
        self._reset()
        if not self.client_ok() or self.path.startswith('/local/'):
            self.send_response(403)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        self.send_response(204)
        self.cors()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self):
        self._reset()
        if not self.client_ok():
            return self.send_json(403, {'error': 'Not on your local network'})
        path = urlparse(self.path).path
        try:
            if path == '/api/ping':
                return self.send_json(200, {'app': 'mini-gadget-helper', 'name': socket.gethostname(), 'version': VERSION, 'id': laptop_id(),
                                            'secure': 1, 'now': int(time.time() * 1000)})
            if path == '/api/stats':
                if not self.authed():
                    return self.deny()
                return self.send_json(200, {**get_stats(), 'browser': 'Brave' if browser_path() == BRAVE and BRAVE else 'default browser',
                                            'id': laptop_id(), 'addrs': address_list(), 'net': _net['name'], 'nets': wifi_list()})
            if path == '/api/media':
                if not self.authed():
                    return self.deny()
                m = get_media()
                try:
                    m = {**m, 'volume': get_volume()}
                except Exception:
                    pass
                fa = front_app()
                m['front'] = {'exe': fa['exe'], 'title': fa['title'], 'id': fa['hwnd']} if fa else None
                try:
                    m['windows'] = open_windows()
                except Exception:
                    m['windows'] = []
                if fa and fa['exe'].lower() in CAMERA_EXES:
                    m['front']['cam'] = camera_status()
                try:
                    m['events'] = events_status()
                except Exception:
                    log.exception('events')
                return self.send_json(200, m)
            if path == '/api/apps':
                if not self.authed():
                    return self.deny()
                force = (self.qs().get('refresh') or [''])[0] == '1'
                return self.send_json(200, {'apps': installed_apps(force)})
            if path == '/api/appicons':
                if not self.authed():
                    return self.deny()
                return self.send_json(200, app_icons())
            if path == '/api/quick':
                if not self.authed():
                    return self.deny()
                return self.send_json(200, quick_settings())
            if path == '/api/gaccounts':
                if not self.authed():
                    return self.deny()
                return self.send_json(200, google_accounts())
            if path == '/api/aiaccounts':
                if not self.authed():
                    return self.deny()
                return self.send_json(200, ai_accounts_info())
            if path == '/api/notebackup':
                if not self.authed():
                    return self.deny()
                return self.send_json(200, note_backup_info())
            if path == '/api/notebackup/audio':
                if not self.authed():
                    return self.deny()
                try:
                    data, mime = note_backup_audio((self.qs().get('id') or [''])[0])
                except ValueError as e:
                    return self.send_json(400, {'error': str(e)})
                if not data:
                    return self.send_json(404, {'error': 'No recording for this note on the laptop'})
                return self.send_data(data, mime)
            if path == '/api/camera/list':
                if not self.authed():
                    return self.deny()
                return self.send_json(200, {'items': camera_list(), 'folders': len(camera_dirs())})
            if path == '/api/camera/file':
                if not self.authed():
                    return self.deny()
                tok = (self.qs().get('f') or [''])[0]
                fp = camera_file(tok) if tok else None
                if not fp or not os.path.isfile(fp):
                    return self.send_json(404, {'error': 'Photo not found'})
                return self.send_path(fp, PHOTO_EXT.get(os.path.splitext(fp)[1].lower(), 'application/octet-stream'))
            if path == '/api/winicon':
                if not self.authed():
                    return self.deny()
                try:
                    hid = int(self.qs().get('id', ['0'])[0])
                except ValueError:
                    hid = 0
                try:
                    img = window_icon(hid) if hid else None
                except Exception:
                    log.exception('window icon')
                    img = None
                if not img:
                    return self.send_json(404, {'error': 'No icon'})
                return self.send_data(img, 'image/png')
            if path == '/api/winthumb':
                if not self.authed():
                    return self.deny()
                try:
                    hid = int(self.qs().get('id', ['0'])[0])
                except ValueError:
                    hid = 0
                img = window_thumb(hid) if hid else None
                if not img:
                    return self.send_json(404, {'error': 'No preview'})
                return self.send_data(img, 'image/png')
            if path == '/api/media/thumb':
                if not self.authed():
                    return self.deny()
                with media['lock']:
                    img, ctype = media['thumb'], media['thumbType']
                if not img:
                    return self.send_json(404, {'error': 'No picture'})
                return self.send_data(img, ctype)
            if path == '/api/search':
                if not self.authed():
                    return self.deny()
                qs = self.qs()
                q = (qs.get('q') or [''])[0].strip()[:120]
                src = (qs.get('src') or ['yt'])[0]
                if not q:
                    return self.send_json(400, {'error': 'Type something to search'})
                try:
                    if src == 'sp':
                        res = search_spotify(q)
                        if res is None:
                            return self.send_json(200, {'needsSetup': True, 'items': []})
                    else:
                        res = search_youtube(q)
                except ValueError as e:
                    return self.send_json(502, {'error': str(e)})
                except Exception:
                    log.exception('search')
                    return self.send_json(502, {'error': 'Search failed. Is the laptop online?'})
                return self.send_json(200, {'items': res})
            if path == '/api/spotify-keys':
                if not self.authed():
                    return self.deny()
                return self.send_json(200, {'set': bool(conf.get('spotifyId') and conf.get('spotifySecret'))})
            if path == '/api/sync':
                if not self.authed():
                    return self.deny()
                try:
                    with open(SYNC_FILE, encoding='utf-8') as f:
                        return self.send_json(200, json.load(f))
                except FileNotFoundError:
                    return self.send_json(200, {'at': 0, 'data': {}})
            if path == '/api/clipboard':
                if not self.authed():
                    return self.deny()
                return self.send_json(200, {'text': get_clipboard()[:200000]})
            if path == '/local/pairstate':
                if not self.is_local() or self.headers.get('X-Local') != '1':
                    return self.send_json(403, {'error': 'Only from this laptop'}, cors=False)
                return self.send_json(200, pair_state((parse_qs(urlparse(self.path).query).get('known') or [''])[0]), cors=False)
            if path == '/':
                if self.is_local():
                    return self.send_html(pairing_page('changed=1' in (urlparse(self.path).query or '')))
                self.send_response(302)
                self.send_header('Location', '/app/#laptop')
                self.send_header('Content-Length', '0')
                self.end_headers()
                return
            if path == '/app':
                self.send_response(301)
                self.send_header('Location', '/app/')
                self.send_header('Content-Length', '0')
                self.end_headers()
                return
            if path.startswith('/app/'):
                return self.serve_static(unquote(path[5:]) or 'index.html')
            return self.send_json(404, {'error': 'Not found'})
        except Exception as e:
            log.exception('GET %s', path)
            return self.send_json(500, {'error': str(e)})

    def do_POST(self):
        self._reset()
        if not self.client_ok():
            self.drain()
            return self.send_json(403, {'error': 'Not on your local network'})
        path = urlparse(self.path).path
        try:
            if path.startswith('/local/'):
                if not self.is_local() or self.headers.get('X-Local') != '1':
                    self.drain()
                    return self.send_json(403, {'error': 'Only from this laptop'}, cors=False)
                d = self.body_json()
                if path == '/local/newpin':
                    new_pin()
                elif path == '/local/unpair':
                    pre = str(d.get('prefix', ''))
                    conf['tokens'] = [t for t in conf['tokens'] if not (pre and (t.get('id') or t.get('token', '')).startswith(pre))]
                    save_conf()
                elif path == '/local/unpairall':
                    conf['tokens'] = []
                    save_conf()
                elif path == '/local/quit':
                    self.send_json(200, {'ok': True}, cors=False)
                    log.info('Stopped from pairing page')
                    threading.Thread(target=self.server.shutdown, daemon=True).start()
                    return
                return self.send_json(200, {'ok': True}, cors=False)

            if path == '/api/pair':          # the old 6-digit pairing (apps before 2.35)
                self.drain()
                return self.send_json(410, {'error': 'This laptop now uses secure pairing. Close the Mini Gadget app fully '
                                                     'and open it again (it updates itself), then scan the code.'})

            if path in ('/api/pair/start', '/api/pair/finish'):
                d = self.body_json(10_000)
                try:
                    if path == '/api/pair/start':
                        return self.send_json(200, pair_start(d.get('T', '')))
                    r = pair_finish(d.get('id', ''), d.get('proof', ''), d.get('device'))
                except PairWait as e:
                    return self.send_json(429, {'error': str(e), 'wait': e.seconds})
                log.info('Paired %s from %s', d.get('device'), self.client_address[0])
                return self.send_json(200, {**r, 'name': socket.gethostname(), 'version': VERSION, 'lid': laptop_id()})

            if not self.authed():
                self.drain()
                return self.deny()

            if path == '/api/sync':
                d = self.body_json(MAX_SYNC)
                data = d.get('data')
                if not isinstance(data, dict):
                    return self.send_json(400, {'error': 'Bad data'})
                data = {k: v for k, v in data.items() if isinstance(k, str) and k.startswith('mg:') and isinstance(v, str)}
                os.makedirs(CONF_DIR, exist_ok=True)
                tmp = SYNC_FILE + '.tmp'
                with open(tmp, 'w', encoding='utf-8') as f:
                    json.dump({'at': int(d.get('at') or time.time() * 1000), 'data': data}, f)
                os.replace(tmp, SYNC_FILE)
                return self.send_json(200, {'ok': True})

            if path == '/api/spotify-keys':
                d = self.body_json(10_000)
                cid = re.sub(r'[^A-Za-z0-9]', '', str(d.get('id', '')))[:64]
                sec = re.sub(r'[^A-Za-z0-9]', '', str(d.get('secret', '')))[:64]
                if not cid and not sec:
                    conf.pop('spotifyId', None); conf.pop('spotifySecret', None); save_conf()
                    _sp_tok.update(token=None, exp=0)
                    return self.send_json(200, {'ok': True, 'set': False})
                try:
                    _sp_tok.update(token=None, exp=0)
                    spotify_token(cid, sec)
                except ValueError as e:
                    return self.send_json(400, {'error': str(e)})
                except Exception:
                    return self.send_json(502, {'error': 'Could not reach Spotify. Is the laptop online?'})
                conf['spotifyId'], conf['spotifySecret'] = cid, sec
                save_conf()
                return self.send_json(200, {'ok': True, 'set': True})

            if path == '/api/do':
                d = self.body_json()
                msg = do_action(d)
                return self.send_json(200, {'ok': True, 'msg': msg})

            if path == '/api/notebackup':      # a note (and its recording) copied into Documents\Mini Gadget Notes
                return self.send_json(200, {'ok': True, **note_backup(self.body_json(limit=80_000_000))})

            if path == '/api/ainote':      # a voice note with its recording (WAV, base64): ChatGPT writes it down
                d = self.body_json(limit=48_000_000)
                audio = base64.b64decode(d['audio']) if d.get('audio') else None
                if audio and (len(audio) > 34_000_000 or audio[:4] != b'RIFF'):
                    raise ValueError('The recording must be a WAV file under 32 MB')
                return self.send_json(200, {'ok': True, 'msg': ai_tidy(d.get('text', ''), str(d.get('lang', 'en')), audio, d.get('account'))})

            if path == '/api/upload':
                n = int(self.headers.get('Content-Length') or 0)
                if n <= FRAME_EXTRA:
                    self.close_connection = True
                    return self.send_json(400, {'error': 'Empty file'})
                if n > sealed_size(MAX_UPLOAD):
                    self.drain()
                    return self.send_json(413, {'error': 'File too big (max 500 MB)'})
                os.makedirs(DROP_DIR, exist_ok=True)
                name = safe_name((self.qs().get('name') or ['file'])[0])
                dest = unique_path(DROP_DIR, name)
                size = 0
                try:
                    with open(dest + '.part', 'wb') as f:
                        for chunk in open_frames(self.sess.key, b'q', self.sess.nonce, self.rfile.read, n, MAX_UPLOAD):
                            f.write(chunk)
                            size += len(chunk)
                except Exception:
                    os.remove(dest + '.part')
                    self.close_connection = True
                    raise
                os.replace(dest + '.part', dest)
                log.info('Received %s (%d bytes)', dest, size)
                return self.send_json(200, {'ok': True, 'saved': os.path.basename(dest), 'folder': DROP_DIR})

            return self.send_json(404, {'error': 'Not found'})
        except AuthError as e:
            self.close_connection = True
            self.sess = None
            return self.send_json(400, {'error': str(e)})
        except (ValueError, KeyError) as e:
            self.close_connection = True       # part of an encrypted body may still be unread
            return self.send_json(400, {'error': str(e)})
        except Exception as e:
            log.exception('POST %s', path)
            self.close_connection = True
            return self.send_json(500, {'error': str(e)})

    def serve_static(self, rel):
        full = os.path.realpath(os.path.join(APP_DIR, rel))
        if not (full == APP_DIR or full.startswith(APP_DIR + os.sep)) or not os.path.isfile(full):
            return self.send_json(404, {'error': 'Not found'})
        ctype = mimetypes.guess_type(full)[0] or 'application/octet-stream'
        size = os.path.getsize(full)
        self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(size))
        self.send_header('Cache-Control', 'no-cache')
        self.end_headers()
        with open(full, 'rb') as f:
            shutil.copyfileobj(f, self.wfile)


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
