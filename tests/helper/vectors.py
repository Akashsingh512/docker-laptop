"""Fixed examples of the encrypted link (pairing, a request, an answer), made by the helper's own code.
The JavaScript tests (tests/app/unit.test.mjs) must get the same bytes from mini-gadget/js/secure.js,
so phone and laptop can't drift apart. test_secure.py checks the helper still makes them.

Write them again after a deliberate change:  python -m tests.helper.vectors   (Windows)"""
import hashlib
import json
import os
import sys
from contextlib import contextmanager
from unittest import mock

ROOT = os.path.join(os.path.dirname(__file__), '..', '..', 'laptop-helper')
FILE = os.path.join(os.path.dirname(__file__), '..', 'secure_vectors.json')
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)


@contextmanager
def quiet_conf(S):
    """Never touch the real settings file; put the paired-phone list back afterwards."""
    saved = list(S.conf['tokens'])
    with mock.patch.object(S, 'save_conf', lambda: None):
        try:
            yield
        finally:
            S.conf['tokens'] = saved


def big_data(n=2_300_000):
    return bytes(i % 251 for i in range(n))


def build():
    import parts.run  # noqa: F401  (loads every part in order, like the helper does)
    from parts import secure as S

    v = {}
    # --- the hash
    kdf_cases = [
        (64, [('s', 'mg-test'), ('h', '0001')]),
        (32, []),
        (300, [('h', bytes(range(256)).hex() * 4)]),
        (136, [('s', 'h\u00e9llo \u2713')]),
        (137, [('s', 'x' * 135)]),
    ]
    v['kdf'] = [{'n': n, 'parts': parts,
                 'out': S.kdf(n, *[p if t == 's' else bytes.fromhex(p) for t, p in parts]).hex()} for n, parts in kdf_cases]

    # --- pairing (the phone's side done here by hand, the laptop's side by the helper)
    code = 'ABCDEFGH23'
    x = bytes.fromhex('11' * 32)
    xi = int.from_bytes(x, 'big') | (1 << 255)
    w = S.code_number(code)
    T = pow(S.DH_G, xi, S.DH_P) * pow(S.SPAKE_M, w, S.DH_P) % S.DH_P
    with quiet_conf(S), mock.patch.object(S.secrets, 'randbits', return_value=int('22' * 32, 16)), \
            mock.patch.object(S.secrets, 'token_hex', side_effect=['feedfacecafebeef', '0123456789abcdef']):
        S.pair.update(pin=code, wait_until=0)
        st = S.pair_start(format(T, 'x'))
        Sv = int(st['S'], 16)
        Z = pow(Sv * pow(pow(S.SPAKE_N, w, S.DH_P), -1, S.DH_P) % S.DH_P, xi, S.DH_P)
        K = S.kdf(64, 'mg-pair', Z.to_bytes(256, 'big'), T.to_bytes(256, 'big'), Sv.to_bytes(256, 'big'), code)
        phone = S.kdf(32, 'mg-phone', K)
        fin = S.pair_finish(st['id'], phone.hex(), 'Vector phone')
        key = bytes.fromhex(S.conf['tokens'][-1]['key'])
    v['pair'] = {'code': 'abcde-fgh23', 'x': x.hex(), 'T': format(T, 'x'), 'S': st['S'], 'phone_proof': phone.hex(),
                 'laptop_proof': fin['proof'], 'sid': fin['id'], 'key': key.hex()}
    assert key == S.kdf(32, 'mg-session', K)

    # --- a request, as the phone seals it (checked against the helper's open_request in test_secure.py)
    key, sid, ts, nonce = bytes(range(32)), '0123456789abcdef', 1767000000000, bytes(range(16, 32))
    query = 'q=hi%20there&src=yt'
    encq = S.xor(query.encode(), S.kdf(len(query), 'mg-q', key, nonce))
    tag = S.kdf(32, 'mg-req', key, sid, str(ts), nonce, 'GET', '/api/search', encq)
    body = b'{"type":"key","key":"x"}'
    v['request'] = {'key': key.hex(), 'sid': sid, 'ts': ts, 'nonce': nonce.hex(), 'method': 'GET',
                    'path': '/api/search?' + query, 'x_mg': f'{sid}.{ts}.{nonce.hex()}.{tag.hex()}', 'x_mg_q': encq.hex()}
    post_tag = S.kdf(32, 'mg-req', key, sid, str(ts), nonce, 'POST', '/api/do', b'')
    v['post'] = {'path': '/api/do', 'data': body.decode(), 'x_mg': f'{sid}.{ts}.{nonce.hex()}.{post_tag.hex()}',
                 'body': b''.join(S.seal_frames(key, b'q', nonce, [body], len(body))).hex()}
    v['post_empty'] = {'body': b''.join(S.seal_frames(key, b'q', nonce, [b''], 0)).hex()}

    # --- an answer, sealed by the helper
    sess = S.Session({'id': sid, 'key': key.hex()}, nonce)
    res_nonce = bytes(range(100, 116))
    answer = json.dumps({'ok': True, 'msg': 'caf\u00e9'}).encode()
    v['answer'] = {'status': 200, 'ctype': 'application/json', 'x_mg': S.reply_header(sess, res_nonce, 200, 'application/json'),
                   'body': b''.join(S.seal_frames(key, b'r', res_nonce, [answer], len(answer))).hex(), 'plain': answer.decode()}

    # --- a body bigger than one frame: only its fingerprint is kept
    data = big_data()
    sealed = b''.join(S.seal_frames(key, b'q', nonce, [data[i:i + 300_000] for i in range(0, len(data), 300_000)], len(data)))
    v['big'] = {'n': len(data), 'sealed_len': len(sealed), 'sha256': hashlib.sha256(sealed).hexdigest()}
    assert len(sealed) == S.sealed_size(len(data))
    return v


if __name__ == '__main__':
    with open(FILE, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(build(), f, indent=1)
        f.write('\n')
    print('wrote', os.path.normpath(FILE))
