"""Pairing and the encrypted link between the phone and this laptop.

Pairing
  * The phone and the laptop agree on a secret key with SPAKE2 (a Diffie-Hellman exchange in the
    2048-bit group from RFC 3526, with the pairing code mixed into each half). Someone listening on
    the Wi-Fi sees the exchange but cannot work out the key or the code.
  * The code is never sent. Each side proves it knows the code, so a device in the middle cannot
    pretend to be the laptop or the phone, and it gets one guess per try, not an offline search.
  * A wrong code makes a new code at once and pauses pairing for 30 seconds.

After pairing
  * Every request and every answer is encrypted and signed with the session key: SHAKE-256 makes the
    keystream and the signature (Python's hashlib; the phone has the same code in js/secure.js).
  * Each request carries the time and a random number. Old or repeated requests are refused.
  * A phone that has not used the app for 9 hours has to pair again.

Message layout: the body is a run of frames, each  [4-byte length][encrypted bytes][32-byte tag],
at most 1 MB of data per frame. The tag covers the frame number and whether it is the last one, so
frames cannot be moved, cut off or swapped between messages.
"""
from .base import *  # noqa: F401,F403 - the parts form one program, each sees everything above it
import hashlib


WAIT_AFTER_WRONG = 30          # seconds pairing pauses after a wrong code
IDLE_LIMIT = 9 * 3600          # a phone that has not used the app for this long must pair again
CLOCK_SLACK = 300              # seconds a request's time may differ from the laptop's
FRAME = 1 << 20                # bytes of data per frame
FRAME_EXTRA = 4 + 32           # length + tag around each frame
PAIR_TTL = 120                 # seconds a started pairing waits for the phone's proof

DH_P = int(
    'FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD'
    'EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED'
    'EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F'
    '83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B'
    'E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA0510'
    '15728E5A8AACAA68FFFFFFFFFFFFFFFF', 16)
DH_G = 2
DH_BYTES = 256


class PairWait(Exception):
    """Pairing is paused after a wrong code."""
    def __init__(self, seconds):
        super().__init__(f'Wait {seconds} s, then try the new code on the laptop')
        self.seconds = seconds


class AuthError(Exception):
    def __init__(self, msg, expired=False, repair=True):
        super().__init__(msg)
        self.expired = expired
        self.repair = repair          # False: the pairing is fine (clock or repeat); the phone may retry


def kdf(n, *parts):
    """SHAKE-256 over the parts, each with its length in front (so parts can't run into each other)."""
    h = hashlib.shake_256()
    for p in parts:
        if isinstance(p, str):
            p = p.encode()
        h.update(len(p).to_bytes(4, 'big') + p)
    return h.digest(n)


def xor(a, b):
    return (int.from_bytes(a, 'little') ^ int.from_bytes(b, 'little')).to_bytes(len(a), 'little')


def _i4(i):
    return i.to_bytes(4, 'big')


# ---------- pairing ----------
_pairing = {}                    # id -> {'b', 'A', 'B', 'Z', 'at'}
_pair_lock = threading.Lock()


def pair_wait_left():
    return max(0, int(pair['wait_until'] - time.time() + 0.999))


def _dh_peer(hex_value):
    try:
        v = int(str(hex_value), 16)
    except ValueError:
        raise ValueError('Bad pairing message')
    if not 1 < v < DH_P - 1:
        raise ValueError('Bad pairing message')
    return v


def _group_point(label):
    """A fixed number in the group whose logarithm nobody knows (SPAKE2's M and N)."""
    return pow(int.from_bytes(kdf(DH_BYTES + 16, label), 'big') % DH_P, 2, DH_P)


DH_Q = (DH_P - 1) // 2
SPAKE_M = _group_point('mg-spake-M')     # mixed into the phone's half
SPAKE_N = _group_point('mg-spake-N')     # mixed into the laptop's half


def code_number(code):
    return int.from_bytes(kdf(32, 'mg-w', code), 'big')


def pair_start(t_hex):
    """Step 1 (SPAKE2): the phone sends its half, already mixed with the code; the laptop answers with
    its own half. Someone in the middle learns nothing that lets them test codes offline: each try of
    a code costs a real attempt, and a wrong one makes a new code."""
    if pair_wait_left():
        raise PairWait(pair_wait_left())
    T = _dh_peer(t_hex)
    if pow(T, DH_Q, DH_P) != 1:
        raise ValueError('Bad pairing message')
    code = pair['pin']
    w = code_number(code)
    y = secrets.randbits(256) | (1 << 255)
    S = pow(DH_G, y, DH_P) * pow(SPAKE_N, w, DH_P) % DH_P
    Z = pow(T * pow(pow(SPAKE_M, w, DH_P), -1, DH_P) % DH_P, y, DH_P)
    pid = secrets.token_hex(8)
    with _pair_lock:
        now = time.time()
        for k in [k for k, v in _pairing.items() if now - v['at'] > PAIR_TTL]:
            del _pairing[k]
        while len(_pairing) >= 8:
            del _pairing[next(iter(_pairing))]
        _pairing[pid] = {'T': T.to_bytes(DH_BYTES, 'big'), 'S': S.to_bytes(DH_BYTES, 'big'),
                         'Z': Z.to_bytes(DH_BYTES, 'big'), 'code': code, 'at': now}
    return {'id': pid, 'S': format(S, 'x'), 'now': int(time.time() * 1000)}


def _pair_keys(p):
    k = kdf(64, 'mg-pair', p['Z'], p['T'], p['S'], p['code'])
    return kdf(32, 'mg-phone', k), kdf(32, 'mg-laptop', k), kdf(32, 'mg-session', k)


def pair_finish(pid, proof_hex, device):
    """Step 2: the phone proves it knows the code. Wrong: new code and a 30-second pause."""
    if pair_wait_left():
        raise PairWait(pair_wait_left())
    with _pair_lock:
        p = _pairing.pop(str(pid), None)
    if not p or time.time() - p['at'] > PAIR_TTL or p['code'] != pair['pin']:
        raise ValueError('Pairing took too long or the code changed. Scan the code again')
    phone, laptop, session = _pair_keys(p)
    try:
        ok = hmac.compare_digest(bytes.fromhex(str(proof_hex)), phone)
    except ValueError:
        ok = False
    if not ok:
        with _pair_lock:
            _pairing.clear()
        new_pin()
        pair['wait_until'] = time.time() + WAIT_AFTER_WRONG
        log.warning('Wrong pairing code; new code, pairing paused %s s', WAIT_AFTER_WRONG)
        raise PairWait(WAIT_AFTER_WRONG)
    sid = secrets.token_hex(8)
    now = int(time.time())
    conf['tokens'] = [t for t in conf['tokens'] if t.get('key')][-9:] + [
        {'id': sid, 'key': session.hex(), 'device': str(device or 'Phone')[:60], 'added': now, 'used': now}]
    save_conf()
    new_pin()
    with _pair_lock:
        _pairing.clear()
    return {'id': sid, 'proof': laptop.hex()}


# ---------- sessions ----------
_seen = {}                       # (session id, nonce) -> time, to refuse repeats
_seen_lock = threading.Lock()


def sessions():
    """Paired phones that can still connect (older plain-token phones must pair again)."""
    return [t for t in conf['tokens'] if t.get('key')]


def drop_idle():
    """Forget phones that have not used the app for 9 hours."""
    now = time.time()
    keep = [t for t in conf['tokens'] if t.get('key') and now - t.get('used', t.get('added', 0)) <= IDLE_LIMIT]
    if len(keep) != len(conf['tokens']):
        conf['tokens'] = keep
        save_conf()


class Session:
    def __init__(self, entry, nonce):
        self.entry, self.id, self.key, self.nonce = entry, entry['id'], bytes.fromhex(entry['key']), nonce


def open_request(header, method, path, enc_query):
    """Check the X-MG header of a request: 'id.time.nonce.tag'. Returns (Session, query text)."""
    try:
        sid, ts, nonce_hex, tag_hex = str(header).split('.')
        ts, nonce, tag = int(ts), bytes.fromhex(nonce_hex), bytes.fromhex(tag_hex)
        encq = bytes.fromhex(enc_query) if enc_query else b''
    except ValueError:
        raise AuthError('Not paired')
    if len(nonce) != 16:
        raise AuthError('Not paired')
    entry = next((t for t in sessions() if t['id'] == sid), None)
    if not entry:
        raise AuthError('Not paired')
    now = time.time()
    key = bytes.fromhex(entry['key'])
    good = kdf(32, 'mg-req', key, sid, str(ts), nonce, method, path, encq)
    if not hmac.compare_digest(tag, good):
        raise AuthError('Not paired')
    if now - entry.get('used', entry.get('added', 0)) > IDLE_LIMIT:
        conf['tokens'] = [t for t in conf['tokens'] if t is not entry]
        save_conf()
        log.info('Session %s ended after 9 hours without use', sid)
        raise AuthError('The app was not used for 9 hours. Scan the laptop\'s code to connect again', expired=True)
    if abs(now * 1000 - ts) > CLOCK_SLACK * 1000:
        raise AuthError('The phone\'s clock and the laptop\'s clock differ. Check the time on both', repair=False)
    with _seen_lock:
        for k in [k for k, v in _seen.items() if now - v > 2 * CLOCK_SLACK]:
            del _seen[k]
        if (sid, nonce) in _seen:
            raise AuthError('Repeated request refused', repair=False)
        _seen[(sid, nonce)] = now
    if now - entry.get('used', 0) > 60:
        entry['used'] = int(now)
        if now - entry.get('saved', 0) > 300:          # keep "last used" on disk, but not every second
            entry['saved'] = int(now)
            save_conf()
    query = xor(encq, kdf(len(encq), 'mg-q', key, nonce)).decode('utf-8') if encq else ''
    return Session(entry, nonce), query


# ---------- frames ----------
def _frame_key(key, way, nonce, i, n):
    return kdf(n, 'mg-ks', key, way, nonce, _i4(i))


def _frame_tag(key, way, nonce, i, last, ct):
    return kdf(32, 'mg-tag', key, way, nonce, _i4(i), b'\1' if last else b'\0', ct)


def sealed_size(n):
    return n + FRAME_EXTRA * max(1, -(-n // FRAME))


def seal_frames(key, way, nonce, chunks, total):
    """Encrypt data (given as chunks, total bytes long) into frames; yields bytes to send."""
    buf, i, sent = b'', 0, 0
    for c in chunks:
        buf += c
        while len(buf) >= FRAME and sent + FRAME < total:
            yield _one_frame(key, way, nonce, i, buf[:FRAME], False)
            buf, i, sent = buf[FRAME:], i + 1, sent + FRAME
    if sent + len(buf) != total:
        raise ValueError('Size changed while sending')
    yield _one_frame(key, way, nonce, i, buf, True)


def _one_frame(key, way, nonce, i, data, last):
    ct = xor(data, _frame_key(key, way, nonce, i, len(data)))
    return len(ct).to_bytes(4, 'big') + ct + _frame_tag(key, way, nonce, i, last, ct)


def open_frames(key, way, nonce, read, total, limit):
    """Read frames from read(n) (total bytes on the wire) and yield the plain data, checking each tag."""
    left, i, got = total, 0, 0
    while True:
        if left < FRAME_EXTRA:
            raise ValueError('Message cut short')
        n = int.from_bytes(_read_exact(read, 4), 'big')
        if n > FRAME or n + FRAME_EXTRA > left:
            raise ValueError('Bad message')
        ct = _read_exact(read, n)
        tag = _read_exact(read, 32)
        left -= n + FRAME_EXTRA
        last = left == 0
        if not hmac.compare_digest(tag, _frame_tag(key, way, nonce, i, last, ct)):
            raise AuthError('Message was changed on the way')
        got += n
        if got > limit:
            raise ValueError('Request too big')
        yield xor(ct, _frame_key(key, way, nonce, i, n))
        if last:
            return
        i += 1


def _read_exact(read, n):
    out = b''
    while len(out) < n:
        c = read(n - len(out))
        if not c:
            raise ValueError('Message cut short')
        out += c
    return out


def reply_header(sess, nonce, status, ctype):
    """X-MG on an answer: 'nonce.tag'; the tag ties the answer to the request it answers."""
    tag = kdf(32, 'mg-res', sess.key, sess.nonce, nonce, str(status), ctype)
    return nonce.hex() + '.' + tag.hex()


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
