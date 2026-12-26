"""The encrypted link and pairing rules, tested inside this process (never writes the real settings):
  * the helper still makes the fixed examples the phone's code is checked against (secure_vectors.json)
  * the code is 10 characters; a wrong code makes a new code and pauses pairing for 30 seconds
  * a phone that has not used the app for 9 hours must pair again
  * changed, repeated, old or cut-off messages are refused
Windows only (the helper loads Windows libraries)."""
import io
import json
import os
import sys
import time
import unittest
from unittest import mock

HERE = os.path.dirname(__file__)
if sys.platform == 'win32':
    sys.path.insert(0, os.path.join(HERE, '..', '..', 'laptop-helper'))
    import parts.run  # noqa: F401,E402
    from parts import secure as S  # noqa: E402
    from tests.helper import vectors  # noqa: E402
else:
    S = None


def phone_pair(code, x=b'\x42' * 32):
    """What the phone does (js/secure.js), written out here: returns (T hex, finish(S hex))."""
    xi = int.from_bytes(x, 'big') | (1 << 255)
    w = S.code_number(code)
    T = pow(S.DH_G, xi, S.DH_P) * pow(S.SPAKE_M, w, S.DH_P) % S.DH_P

    def finish(s_hex):
        Sv = int(s_hex, 16)
        Z = pow(Sv * pow(pow(S.SPAKE_N, w, S.DH_P), -1, S.DH_P) % S.DH_P, xi, S.DH_P)
        K = S.kdf(64, 'mg-pair', Z.to_bytes(256, 'big'), T.to_bytes(256, 'big'), Sv.to_bytes(256, 'big'), code)
        return S.kdf(32, 'mg-phone', K).hex(), S.kdf(32, 'mg-laptop', K).hex(), S.kdf(32, 'mg-session', K)
    return format(T, 'x'), finish


def request_header(key, sid, method, path, query='', ts=None, nonce=None):
    nonce = nonce or os.urandom(16)
    ts = int(time.time() * 1000) if ts is None else ts
    q = query.encode()
    encq = S.xor(q, S.kdf(len(q), 'mg-q', key, nonce)) if q else b''
    tag = S.kdf(32, 'mg-req', key, sid, str(ts), nonce, method, path, encq)
    return f'{sid}.{ts}.{nonce.hex()}.{tag.hex()}', encq.hex(), nonce


@unittest.skipUnless(S, 'Windows only')
class Secure(unittest.TestCase):
    def setUp(self):
        self.q = vectors.quiet_conf(S)
        self.q.__enter__()
        S.conf['tokens'] = []
        S.pair['wait_until'] = 0
        S.new_pin()

    def tearDown(self):
        S.pair['wait_until'] = 0
        self.q.__exit__(None, None, None)

    def pair_ok(self):
        T, finish = phone_pair(S.pair['pin'])
        st = S.pair_start(T)
        phone, laptop, key = finish(st['S'])
        r = S.pair_finish(st['id'], phone, 'Test phone')
        self.assertEqual(r['proof'], laptop, 'the laptop proves it knows the code too')
        return r['id'], key

    def test_vectors_unchanged(self):
        with open(vectors.FILE, encoding='utf-8') as f:
            saved = json.load(f)
        self.assertEqual(json.loads(json.dumps(vectors.build())), saved, 'the helper changed how it encrypts: phone and laptop would no longer match')

    def test_code_looks_right(self):
        code = S.pair['pin']
        self.assertEqual(len(code), 10)
        self.assertTrue(set(code) <= set(S.PAIR_ALPHABET))
        self.assertEqual(S.show_code(code), code[:5] + '-' + code[5:])
        self.assertFalse(set('01IO') & set(S.PAIR_ALPHABET), 'no characters that look alike')

    def test_pairing_works_and_makes_a_new_code(self):
        before = S.pair['pin']
        sid, key = self.pair_ok()
        self.assertNotEqual(S.pair['pin'], before, 'a used code is never valid again')
        self.assertEqual([t['id'] for t in S.sessions()], [sid])
        self.assertEqual(bytes.fromhex(S.sessions()[0]['key']), key)

    def test_wrong_code_resets_and_pauses(self):
        before = S.pair['pin']
        wrong = ('B' if before[0] != 'B' else 'C') + before[1:]
        T, finish = phone_pair(wrong)
        st = S.pair_start(T)
        with self.assertRaises(S.PairWait) as e:
            S.pair_finish(st['id'], finish(st['S'])[0], 'Bad phone')
        self.assertEqual(e.exception.seconds, 30)
        self.assertNotEqual(S.pair['pin'], before, 'a wrong try makes a new code')
        self.assertEqual(S.sessions(), [])
        self.assertGreaterEqual(S.pair_wait_left(), 29)
        T2, _ = phone_pair(S.pair['pin'])
        with self.assertRaises(S.PairWait):
            S.pair_start(T2)                     # even the right code waits out the 30 seconds
        S.pair['wait_until'] = time.time() - 1
        self.pair_ok()

    def test_a_started_pairing_dies_when_the_code_changes(self):
        T, finish = phone_pair(S.pair['pin'])
        st = S.pair_start(T)
        S.new_pin()
        with self.assertRaises(ValueError):
            S.pair_finish(st['id'], finish(st['S'])[0], 'Late phone')

    def test_bad_pairing_messages(self):
        for bad in ('', 'zz', '1', format(S.DH_P - 1, 'x'), format(S.DH_P + 5, 'x')):
            with self.assertRaises(ValueError, msg=bad):
                S.pair_start(bad)
        with self.assertRaises(ValueError):          # not in the right group (its order is 2q, not q)
            S.pair_start(format(S.DH_P - 2, 'x'))

    def test_requests(self):
        sid, key = self.pair_ok()
        h, q, _ = request_header(key, sid, 'GET', '/api/search', 'q=hi%20there&src=yt')
        sess, query = S.open_request(h, 'GET', '/api/search', q)
        self.assertEqual(query, 'q=hi%20there&src=yt')
        with self.assertRaises(S.AuthError) as e:
            S.open_request(h, 'GET', '/api/search', q)
        self.assertFalse(e.exception.repair, 'a repeat is refused but the pairing stays')
        for args in (('POST', '/api/search', q), ('GET', '/api/stats', q), ('GET', '/api/search', '00' + q[2:])):
            with self.assertRaises(S.AuthError):
                S.open_request(request_header(key, sid, 'GET', '/api/search', 'q=hi%20there&src=yt')[0], *args)
        old, _, _ = request_header(key, sid, 'GET', '/api/stats', ts=int(time.time() * 1000) - 400_000)
        with self.assertRaises(S.AuthError) as e:
            S.open_request(old, 'GET', '/api/stats', '')
        self.assertFalse(e.exception.repair)
        with self.assertRaises(S.AuthError) as e:
            S.open_request(request_header(os.urandom(32), sid, 'GET', '/api/stats')[0], 'GET', '/api/stats', '')
        self.assertTrue(e.exception.repair)

    def test_nine_hours_without_use(self):
        sid, key = self.pair_ok()
        S.sessions()[0]['used'] = time.time() - 8.9 * 3600
        S.open_request(request_header(key, sid, 'GET', '/api/stats')[0], 'GET', '/api/stats', '')
        self.assertGreater(S.sessions()[0]['used'], time.time() - 5, 'using the app starts the 9 hours again')
        S.sessions()[0]['used'] = time.time() - 9 * 3600 - 5
        with self.assertRaises(S.AuthError) as e:
            S.open_request(request_header(key, sid, 'GET', '/api/stats')[0], 'GET', '/api/stats', '')
        self.assertTrue(e.exception.expired)
        self.assertEqual(S.sessions(), [], 'the session is gone')
        sid2, _ = self.pair_ok()
        S.sessions()[0]['used'] = time.time() - 10 * 3600
        S.drop_idle()
        self.assertEqual(S.sessions(), [], 'the minute check removes it too')

    def test_frames(self):
        key, nonce = os.urandom(32), os.urandom(16)
        data = os.urandom(S.FRAME * 2 + 123)

        def sealed(d):
            return b''.join(S.seal_frames(key, b'q', nonce, [d], len(d)))

        def opened(blob, limit=10 ** 9):
            return b''.join(S.open_frames(key, b'q', nonce, io.BytesIO(blob).read, len(blob), limit))
        blob = sealed(data)
        self.assertEqual(len(blob), S.sealed_size(len(data)))
        self.assertEqual(opened(blob), data)
        self.assertEqual(opened(sealed(b'')), b'')
        changed = bytearray(blob)
        changed[S.FRAME + 100] ^= 1
        with self.assertRaises(S.AuthError):
            opened(bytes(changed))
        with self.assertRaises(S.AuthError):          # cut after a whole frame: the last-frame mark catches it
            opened(blob[:S.FRAME + S.FRAME_EXTRA])
        with self.assertRaises(ValueError):
            opened(blob[:-1])
        with self.assertRaises(ValueError):
            opened(blob, limit=S.FRAME)
        with self.assertRaises(S.AuthError):          # a request body can't be passed off as an answer
            b''.join(S.open_frames(key, b'r', nonce, io.BytesIO(blob).read, len(blob), 10 ** 9))


if __name__ == '__main__':
    unittest.main()
