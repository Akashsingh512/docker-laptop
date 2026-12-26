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
def pairing_page(changed=False):
    ips = local_ips()
    link = phone_link(ips[0])
    code_svg = qr.svg(link, scale=6)
    devices = ''.join(
        f'<li>{html.escape(t.get("device") or "Phone")} <small>paired {time.strftime("%d %b %Y", time.localtime(t.get("added", 0)))}</small>'
        f' <button onclick="unpair(\'{html.escape(t["token"][:8])}\')">Remove</button></li>' for t in conf['tokens']) or '<li>No phone paired yet</li>'
    return f'''<!DOCTYPE html><html><head><meta charset="utf-8"><title>Mini Gadget Helper</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="20">
<style>body{{font-family:system-ui,Segoe UI,sans-serif;background:#0a0a0b;color:#ededef;margin:0;padding:32px;max-width:720px}}
.box{{background:#131315;border-radius:18px;padding:22px;margin:16px 0}}.big{{font-size:44px;font-weight:600;letter-spacing:2px}}
.pin{{font-size:64px;font-weight:600;letter-spacing:10px;color:#ededef}}.warn{{border:1px solid #e8b86a;color:#e8b86a}}
.qr{{display:flex;gap:22px;align-items:center;flex-wrap:wrap}}.qrimg svg{{display:block;border-radius:10px}}.lnk{{font-family:monospace;font-size:13px;color:#9db1ff;word-break:break-all}}small{{color:#8a93a6}}li{{margin:8px 0}}
button{{background:#2a3142;color:#fff;border:0;border-radius:10px;padding:8px 14px;cursor:pointer;margin-left:8px}}ol li{{margin:6px 0}}</style></head><body>
<h1>Mini Gadget Helper <small>v{VERSION} · running</small></h1>
{'<div class="box warn"><b>Wi-Fi changed.</b> The laptop has a new address. Scan the code below with the phone to reconnect — your pairing and data come along.</div>' if changed else ''}
<div class="box qr"><div class="qrimg">{code_svg}</div><div><b>Scan to connect</b><br><small>In the Mini Gadget app open <b>Laptop → Scan QR code</b> and point it here — it connects by itself. Or scan with the phone's camera app to open the app from this laptop. Phone must be on the same Wi-Fi.</small>
<p class="lnk">{html.escape(link)}</p></div></div>
<div class="box"><small>Laptop address</small><div class="big">{html.escape(ips[0])}</div>
{('<small>Other addresses: ' + html.escape(', '.join(ips[1:])) + '</small>') if len(ips) > 1 else ''}</div>
<div class="box"><small>Pairing code</small><div class="pin">{pair["pin"]}</div><small>Changes after each pairing and each time the helper starts.</small></div>
<div class="box"><b>On your phone:</b><ol><li>Open Mini Gadget → <b>Laptop</b></li><li>Tap <b>Scan QR code</b> and point at the code above, or type the address and code → <b>Connect</b></li>
<li>Phone and laptop must be on the <b>same Wi-Fi</b>.</li></ol></div>
<div class="box"><b>Paired phones</b><ul>{devices}</ul>
<button onclick="post('/local/newpin')">New pairing code</button><button onclick="if(confirm('Stop the helper?'))post('/local/quit')">Stop helper</button></div>
<script>function post(u,b){{return fetch(u,{{method:'POST',headers:{{'X-Local':'1','Content-Type':'application/json'}},body:JSON.stringify(b||{{}})}}).then(()=>setTimeout(()=>location.reload(),300))}}
function unpair(p){{if(confirm('Remove this phone? It will need the code again.'))post('/local/unpair',{{prefix:p}})}}</script></body></html>'''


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
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Token, X-Filename')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Access-Control-Allow-Local-Network', 'true')
        self.send_header('Access-Control-Max-Age', '600')

    def send_json(self, code, obj, cors=True):
        body = json.dumps(obj).encode()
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

    def body_json(self, limit=1_000_000):
        n = int(self.headers.get('Content-Length') or 0)
        if n > limit:
            raise ValueError('Request too big')
        raw = self.rfile.read(n) if n else b'{}'
        return json.loads(raw.decode('utf-8') or '{}')

    def authed(self):
        tok = self.headers.get('X-Token') or ''
        return bool(tok) and any(hmac.compare_digest(tok, t['token']) for t in conf['tokens'])

    def drain(self):
        n = int(self.headers.get('Content-Length') or 0)
        while n > 0:
            chunk = self.rfile.read(min(n, 65536))
            if not chunk:
                break
            n -= len(chunk)

    # --- routes
    def do_OPTIONS(self):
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
        if not self.client_ok():
            return self.send_json(403, {'error': 'Not on your local network'})
        path = urlparse(self.path).path
        try:
            if path == '/api/ping':
                return self.send_json(200, {'app': 'mini-gadget-helper', 'name': socket.gethostname(), 'version': VERSION, 'id': laptop_id()})
            if path == '/api/stats':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                return self.send_json(200, {**get_stats(), 'browser': 'Brave' if browser_path() == BRAVE and BRAVE else 'default browser',
                                            'id': laptop_id(), 'addrs': address_list(), 'net': _net['name'], 'nets': wifi_list()})
            if path == '/api/media':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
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
                    return self.send_json(401, {'error': 'Not paired'})
                force = 'refresh=1' in (urlparse(self.path).query or '')
                return self.send_json(200, {'apps': installed_apps(force)})
            if path == '/api/appicons':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                return self.send_json(200, app_icons())
            if path == '/api/quick':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                return self.send_json(200, quick_settings())
            if path == '/api/gaccounts':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                return self.send_json(200, google_accounts())
            if path == '/api/aiaccounts':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                return self.send_json(200, ai_accounts_info())
            if path == '/api/notebackup':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                return self.send_json(200, note_backup_info())
            if path == '/api/notebackup/audio':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                try:
                    data, mime = note_backup_audio((parse_qs(urlparse(self.path).query).get('id') or [''])[0])
                except ValueError as e:
                    return self.send_json(400, {'error': str(e)})
                if not data:
                    return self.send_json(404, {'error': 'No recording for this note on the laptop'})
                self.send_response(200)
                self.send_header('Content-Type', mime)
                self.send_header('Content-Length', str(len(data)))
                self.send_header('Cache-Control', 'no-store')
                self.cors()
                self.end_headers()
                self.wfile.write(data)
                return
            if path == '/api/camera/list':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                return self.send_json(200, {'items': camera_list(), 'folders': len(camera_dirs())})
            if path == '/api/camera/file':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                tok = (parse_qs(urlparse(self.path).query).get('f') or [''])[0]
                fp = camera_file(tok) if tok else None
                if not fp or not os.path.isfile(fp):
                    return self.send_json(404, {'error': 'Photo not found'})
                size = os.path.getsize(fp)
                self.send_response(200)
                self.cors()
                self.send_header('Content-Type', PHOTO_EXT.get(os.path.splitext(fp)[1].lower(), 'application/octet-stream'))
                self.send_header('Content-Length', str(size))
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                with open(fp, 'rb') as fh:
                    while True:
                        chunk = fh.read(256 * 1024)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                return
            if path == '/api/winicon':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                try:
                    hid = int(parse_qs(urlparse(self.path).query).get('id', ['0'])[0])
                except ValueError:
                    hid = 0
                try:
                    img = window_icon(hid) if hid else None
                except Exception:
                    log.exception('window icon')
                    img = None
                if not img:
                    return self.send_json(404, {'error': 'No icon'})
                self.send_response(200)
                self.cors()
                self.send_header('Content-Type', 'image/png')
                self.send_header('Content-Length', str(len(img)))
                self.send_header('Cache-Control', 'private, max-age=86400')
                self.end_headers()
                self.wfile.write(img)
                return
            if path == '/api/winthumb':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                try:
                    hid = int(parse_qs(urlparse(self.path).query).get('id', ['0'])[0])
                except ValueError:
                    hid = 0
                img = window_thumb(hid) if hid else None
                if not img:
                    return self.send_json(404, {'error': 'No preview'})
                self.send_response(200)
                self.cors()
                self.send_header('Content-Type', 'image/png')
                self.send_header('Content-Length', str(len(img)))
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(img)
                return
            if path == '/api/media/thumb':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                with media['lock']:
                    img, ctype = media['thumb'], media['thumbType']
                if not img:
                    return self.send_json(404, {'error': 'No picture'})
                self.send_response(200)
                self.cors()
                self.send_header('Content-Type', ctype)
                self.send_header('Content-Length', str(len(img)))
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(img)
                return
            if path == '/api/search':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                qs = parse_qs(urlparse(self.path).query)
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
                    return self.send_json(401, {'error': 'Not paired'})
                return self.send_json(200, {'set': bool(conf.get('spotifyId') and conf.get('spotifySecret'))})
            if path == '/api/sync':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                try:
                    with open(SYNC_FILE, encoding='utf-8') as f:
                        return self.send_json(200, json.load(f))
                except FileNotFoundError:
                    return self.send_json(200, {'at': 0, 'data': {}})
            if path == '/api/clipboard':
                if not self.authed():
                    return self.send_json(401, {'error': 'Not paired'})
                return self.send_json(200, {'text': get_clipboard()[:200000]})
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
                    conf['tokens'] = [t for t in conf['tokens'] if not (pre and t['token'].startswith(pre))]
                    save_conf()
                elif path == '/local/quit':
                    self.send_json(200, {'ok': True}, cors=False)
                    log.info('Stopped from pairing page')
                    threading.Thread(target=self.server.shutdown, daemon=True).start()
                    return
                return self.send_json(200, {'ok': True}, cors=False)

            if path == '/api/pair':
                d = self.body_json(10_000)
                pin = re.sub(r'\D', '', str(d.get('pin', '')))
                if not hmac.compare_digest(pin, pair['pin']):
                    pair['fails'] += 1
                    if pair['fails'] >= 5:
                        new_pin()
                        return self.send_json(403, {'error': 'Too many wrong codes. A new code is shown on the laptop.'})
                    return self.send_json(403, {'error': 'Wrong code'})
                token = secrets.token_hex(24)
                conf['tokens'].append({'token': token, 'device': str(d.get('device', 'Phone'))[:60], 'added': int(time.time())})
                conf['tokens'] = conf['tokens'][-10:]
                save_conf()
                new_pin()
                log.info('Paired device %s from %s', d.get('device'), self.client_address[0])
                return self.send_json(200, {'token': token, 'name': socket.gethostname(), 'version': VERSION})

            if not self.authed():
                self.drain()
                return self.send_json(401, {'error': 'Not paired'})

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
                if n <= 0:
                    return self.send_json(400, {'error': 'Empty file'})
                if n > MAX_UPLOAD:
                    self.drain()
                    return self.send_json(413, {'error': 'File too big (max 500 MB)'})
                os.makedirs(DROP_DIR, exist_ok=True)
                name = safe_name(unquote(self.headers.get('X-Filename') or 'file'))
                dest = unique_path(DROP_DIR, name)
                left = n
                with open(dest + '.part', 'wb') as f:
                    while left > 0:
                        chunk = self.rfile.read(min(left, 1 << 20))
                        if not chunk:
                            break
                        f.write(chunk)
                        left -= len(chunk)
                if left:
                    os.remove(dest + '.part')
                    return self.send_json(400, {'error': 'Upload interrupted'})
                os.replace(dest + '.part', dest)
                log.info('Received %s (%d bytes)', dest, n)
                return self.send_json(200, {'ok': True, 'saved': os.path.basename(dest), 'folder': DROP_DIR})

            return self.send_json(404, {'error': 'Not found'})
        except (ValueError, KeyError) as e:
            return self.send_json(400, {'error': str(e)})
        except Exception as e:
            log.exception('POST %s', path)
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
