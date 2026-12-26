"""Starts a second copy of the helper on a spare port, with its own empty settings and home folder, then
talks to it like a phone does: refused without pairing, pairs (SPAKE2) with the code from the pairing
page, then sends encrypted requests and checks the encrypted answers. Also: a repeated or changed request
is refused, and a wrong code makes a new code and pauses pairing for 30 seconds.
Runs on GitHub's Windows machine. On your own laptop it is skipped unless you set MG_SERVER_TEST=1
(it starts the helper's background watchers while it runs)."""
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

ROOT = os.path.join(os.path.dirname(__file__), '..', '..', 'laptop-helper')
PORT = 18771
BASE = f'http://127.0.0.1:{PORT}'
RUN = sys.platform == 'win32' and (os.environ.get('CI') or os.environ.get('MG_SERVER_TEST'))

if RUN:
    sys.path.insert(0, ROOT)
    import parts.run  # noqa: F401,E402
    from parts import secure as S  # noqa: E402
    from tests.helper.test_secure import phone_pair, request_header  # noqa: E402


def raw_call(path, data=None, headers=None, method=None):
    r = urllib.request.Request(BASE + path, data=data, method=method or ('GET' if data is None else 'POST'), headers=headers or {})
    try:
        with urllib.request.urlopen(r, timeout=20) as f:
            return f.status, dict(f.headers), f.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


def call(path, body=None, headers=None):
    """A plain request (pairing, the pairing page, the app's files)."""
    h = {'Content-Type': 'application/json', **(headers or {})}
    code, hd, raw = raw_call(path, None if body is None else json.dumps(body).encode(), h)
    return code, (json.loads(raw) if 'json' in hd.get('Content-Type', '') else raw.decode('utf-8', 'replace'))


class Phone:
    """The phone's side of the encrypted link (what js/secure.js does)."""
    def __init__(self, sid, key):
        self.sid, self.key = sid, key

    def seal(self, method, path, data=None):
        p, _, query = path.partition('?')
        h, encq, nonce = request_header(self.key, self.sid, method, p, query)
        headers = {'X-MG': h}
        if encq:
            headers['X-MG-Q'] = encq
        body = None
        if data is not None or method == 'POST':
            data = data if isinstance(data, bytes) else json.dumps(data).encode() if data is not None else b''
            body = b''.join(S.seal_frames(self.key, b'q', nonce, [data], len(data)))
            headers['Content-Type'] = 'application/octet-stream'
        return p, headers, body, nonce

    def open(self, code, hd, raw, nonce):
        if code == 401 and 'X-MG' not in hd:
            return code, json.loads(raw), None
        nh, th = hd['X-MG'].split('.')
        ctype = hd.get('X-MG-CT', '')
        want = S.kdf(32, 'mg-res', self.key, nonce, bytes.fromhex(nh), str(code), ctype)
        assert want.hex() == th, 'the answer is signed for this request'
        assert hd.get('Content-Type') == 'application/octet-stream'
        data = b''.join(S.open_frames(self.key, b'r', bytes.fromhex(nh), io.BytesIO(raw).read, len(raw), 10 ** 9))
        return code, (json.loads(data) if 'json' in ctype else data), ctype

    def call(self, method, path, data=None):
        p, headers, body, nonce = self.seal(method, path, data)
        return self.open(*raw_call(p, body, headers, method), nonce)


@unittest.skipUnless(RUN, 'set MG_SERVER_TEST=1 to start a test helper on this laptop')
class Server(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        env = {**os.environ, 'APPDATA': cls.tmp.name, 'USERPROFILE': cls.tmp.name}
        cls.proc = subprocess.Popen([sys.executable, os.path.abspath(os.path.join(ROOT, 'helper.py')), '--port', str(PORT)],
                                    env=env, cwd=cls.tmp.name, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        for _ in range(60):
            try:
                if call('/api/ping')[0] == 200:
                    return
            except OSError:
                pass
            if cls.proc.poll() is not None:
                break
            time.sleep(0.5)
        out = cls.proc.stdout.read().decode('utf-8', 'replace') if cls.proc.poll() is not None else ''
        cls.tearDownClass()
        raise RuntimeError('the helper did not start\n' + out)

    @classmethod
    def tearDownClass(cls):
        try:
            call('/local/quit', {}, headers={'X-Local': '1'})
        except OSError:
            pass
        try:
            cls.proc.wait(10)
        except subprocess.TimeoutExpired:
            cls.proc.kill()
        cls.proc.stdout.close()
        cls.tmp.cleanup()

    def state(self):
        code, st = call('/local/pairstate', headers={'X-Local': '1'})
        self.assertEqual(code, 200)
        return st

    def test_phone_flow(self):
        code, ping = call('/api/ping')
        self.assertEqual(code, 200)
        self.assertEqual(ping['app'], 'mini-gadget-helper')
        self.assertEqual(ping['secure'], 1)
        with open(os.path.join(ROOT, 'parts', 'base.py'), encoding='utf-8') as f:
            self.assertEqual(ping['version'], re.search(r"VERSION = '([\d.]+)'", f.read()).group(1))

        code, err = call('/api/stats')
        self.assertEqual(code, 401, 'stats must need pairing')
        self.assertTrue(err['repair'])
        self.assertEqual(call('/api/stats', headers={'X-Token': 'an-old-plain-token'})[0], 401, 'old plain tokens are refused')
        self.assertEqual(call('/api/pair', {'pin': '123456'})[0], 410, 'the old 6-digit pairing is gone')
        self.assertEqual(call('/local/pairstate')[0], 403, 'the pairing page data is for this laptop only')
        code, page = call('/')
        self.assertEqual(code, 200)
        script = re.search(r'<script>(.*?)</script>', page, re.S).group(1)
        if shutil.which('node'):                       # the pairing page's own script must run
            with tempfile.NamedTemporaryFile('w', suffix='.js', delete=False, encoding='utf-8') as f:
                f.write(script)
            try:
                chk = subprocess.run(['node', '--check', f.name], capture_output=True, text=True)
                self.assertEqual(chk.returncode, 0, chk.stderr)
            finally:
                os.remove(f.name)

        # --- pair with the code shown on the laptop
        st = self.state()
        self.assertRegex(st['code'], r'^[A-Z2-9]{5}-[A-Z2-9]{5}$')
        self.assertEqual(st['wait'], 0)
        first = st['code'].replace('-', '')
        T, finish = phone_pair(first)
        code, started = call('/api/pair/start', {'T': T})
        self.assertEqual(code, 200, started)
        self.assertLess(abs(started['now'] - time.time() * 1000), 60_000)
        proof, laptop_proof, key = finish(started['S'])
        code, paired = call('/api/pair/finish', {'id': started['id'], 'proof': proof, 'device': 'Test phone'})
        self.assertEqual(code, 200, paired)
        self.assertEqual(paired['proof'], laptop_proof, 'the laptop proved it knows the code')
        self.assertNotEqual(self.state()['code'].replace('-', ''), first, 'a used code is replaced')
        self.assertEqual([p['device'] for p in self.state()['phones']], ['Test phone'])
        phone = Phone(paired['id'], key)

        # --- encrypted requests and answers
        code, stats, ctype = phone.call('GET', '/api/stats')
        self.assertEqual((code, ctype), (200, 'application/json'))
        for k in ('cpu', 'ram', 'battery', 'version'):
            self.assertIn(k, stats)
        code, err, _ = phone.call('POST', '/api/do', {'type': 'no-such-button'})
        self.assertEqual(code, 400)
        self.assertIn('error', err)
        code, err, _ = phone.call('GET', '/api/search?src=yt&q=')
        self.assertEqual((code, err.get('error')), (400, 'Type something to search'))
        payload = os.urandom(S.FRAME + 5000)           # two frames; the name travels in the encrypted query
        code, up, _ = phone.call('POST', '/api/upload?name=' + urllib.request.quote('mg test file.bin'), payload)
        self.assertEqual(code, 200, up)
        with open(os.path.join(self.tmp.name, 'Downloads', 'From Phone', up['saved']), 'rb') as f:
            self.assertEqual(f.read(), payload)

        # --- a copied request, a changed body, a plain request
        p, headers, body, nonce = phone.seal('POST', '/api/do', {'type': 'no-such-button'})
        self.assertEqual(phone.open(*raw_call(p, body, headers), nonce)[0], 400)
        code, again, _ = phone.open(*raw_call(p, body, headers), nonce)
        self.assertEqual(code, 401, 'a repeated request is refused')
        self.assertFalse(again['repair'], '... without dropping the pairing')
        p, headers, body, nonce = phone.seal('POST', '/api/do', {'type': 'key', 'key': 'x'})
        body = body[:10] + bytes([body[10] ^ 1]) + body[11:]
        code, hd, raw = raw_call(p, body, headers)
        self.assertEqual(code, 400, 'a changed body is refused')
        self.assertNotIn('X-MG', hd)
        self.assertEqual(call('/api/stats')[0], 401)
        self.assertEqual(phone.call('GET', '/api/stats')[0], 200, 'still paired after all that')

        code, app = call('/app/')
        self.assertEqual(code, 200)
        self.assertIn('Mini Gadget', app)
        self.assertEqual(call('/app/js/secure.js')[0], 200)

        # --- a wrong code: new code at once, pairing paused for 30 s
        before = self.state()['code'].replace('-', '')
        wrong = ('B' if before[0] != 'B' else 'C') + before[1:]
        T, finish = phone_pair(wrong)
        code, started = call('/api/pair/start', {'T': T})
        self.assertEqual(code, 200)
        code, err = call('/api/pair/finish', {'id': started['id'], 'proof': finish(started['S'])[0], 'device': 'Guess'})
        self.assertEqual(code, 429)
        self.assertEqual(err['wait'], 30)
        st = self.state()
        self.assertNotEqual(st['code'].replace('-', ''), before, 'a wrong try makes a new code')
        self.assertGreaterEqual(st['wait'], 28)
        code, err = call('/api/pair/start', {'T': phone_pair(st['code'].replace('-', ''))[0]})
        self.assertEqual(code, 429, 'even the right code waits out the pause')
        self.assertEqual([p['device'] for p in st['phones']], ['Test phone'], 'the wrong try added no phone')

        # --- removing the phone on the laptop
        self.assertEqual(call('/local/unpair', {'prefix': paired['id'][:8]}, headers={'X-Local': '1'})[0], 200)
        code, err, _ = phone.call('GET', '/api/stats')
        self.assertEqual(code, 401)
        self.assertTrue(err['repair'])


if __name__ == '__main__':
    unittest.main()
