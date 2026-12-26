"""Starts a second copy of the helper on a spare port with its own empty settings folder, then talks to
it like a phone does: refused without pairing, pairs with the code from the pairing page, then reads
stats and the app. Runs on GitHub's Windows machine. On your own laptop it is skipped unless you set
MG_SERVER_TEST=1 (it starts the helper's background watchers while it runs)."""
import json
import os
import re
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


def call(path, body=None, token=None, headers=None):
    h = {'Content-Type': 'application/json', **(headers or {})}
    if token:
        h['X-Token'] = token
    r = urllib.request.Request(BASE + path, data=None if body is None else json.dumps(body).encode(),
                               method='GET' if body is None else 'POST', headers=h)
    try:
        with urllib.request.urlopen(r, timeout=20) as f:
            raw, ct, code = f.read(), f.headers.get('Content-Type', ''), f.status
    except urllib.error.HTTPError as e:
        raw, ct, code = e.read(), e.headers.get('Content-Type', ''), e.code
    return code, (json.loads(raw) if 'json' in ct else raw.decode('utf-8', 'replace'))


@unittest.skipUnless(RUN, 'set MG_SERVER_TEST=1 to start a test helper on this laptop')
class Server(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        env = {**os.environ, 'APPDATA': cls.tmp.name}
        cls.proc = subprocess.Popen([sys.executable, os.path.join(ROOT, 'helper.py'), '--port', str(PORT)],
                                    env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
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

    def test_phone_flow(self):
        code, ping = call('/api/ping')
        self.assertEqual(code, 200)
        self.assertEqual(ping['app'], 'mini-gadget-helper')
        with open(os.path.join(ROOT, 'parts', 'base.py'), encoding='utf-8') as f:
            base = f.read()
        self.assertEqual(ping['version'], re.search(r"VERSION = '([\d.]+)'", base).group(1))

        self.assertEqual(call('/api/stats')[0], 401, 'stats must need pairing')
        code, page = call('/')
        self.assertEqual(code, 200)
        pin = re.search(r'class="pin">(\d{6})<', page).group(1)
        self.assertEqual(call('/api/pair', {'pin': f'{(int(pin) + 1) % 10**6:06d}'})[0], 403, 'a wrong code must be refused')
        code, paired = call('/api/pair', {'pin': pin, 'device': 'Test phone'})
        self.assertEqual(code, 200, paired)
        token = paired['token']

        code, stats = call('/api/stats', token=token)
        self.assertEqual(code, 200)
        for k in ('cpu', 'ram', 'battery', 'version'):
            self.assertIn(k, stats)

        code, app = call('/app/', token=token)
        self.assertEqual(code, 200)
        self.assertIn('Mini Gadget', app)

        code, err = call('/api/do', {'type': 'no-such-button'}, token=token)
        self.assertEqual(code, 400)
        self.assertIn('error', err)

        self.assertEqual(call('/api/stats', token='not-a-real-token')[0], 401)


if __name__ == '__main__':
    unittest.main()
