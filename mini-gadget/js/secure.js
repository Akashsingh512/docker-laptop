'use strict';
/* The encrypted link to the laptop helper: the same scheme as laptop-helper/parts/secure.py.
   Written in plain JavaScript, because the browser's own crypto is missing on the plain-http copy
   of the app (the one the laptop serves).

   - SHAKE-256 (Keccak) for keys, keystreams and signatures; kdf() puts each part's length in front.
   - Pairing: SPAKE2 in the 2048-bit RFC 3526 group, with the pairing code mixed in; each side proves it
     knows the code, so a device in the middle gets one guess per try, never an offline search.
   - Each request: X-MG = "sid.time.nonce.tag", the query encrypted in X-MG-Q, the body in frames
     [4-byte length][encrypted bytes][32-byte tag], 1 MB of data per frame.
   - Each answer: X-MG = "nonce.tag" tying it to the request, the real type in X-MG-CT, the body in frames. */
(() => {
  const te = new TextEncoder(), td = new TextDecoder();
  const FRAME = 1 << 20, FRAME_EXTRA = 36;

  // ---------- Keccak-f[1600]: 64-bit lanes as low/high 32-bit halves ----------
  // The permutation below is written out in full (no loops over lanes): about ten times faster on
  // a phone than the loop version. tests/app/unit.test.mjs checks it against Node's SHAKE-256.
  const RC = new Int32Array(48);
  (() => {
    let lfsr = 1;
    for (let r = 0; r < 24; r++) {
      for (let j = 0; j < 7; j++) {
        const bit = lfsr & 1;
        lfsr = (lfsr & 0x80) ? ((lfsr << 1) ^ 0x71) & 0xff : (lfsr << 1) & 0xff;
        if (bit) { const pos = (1 << j) - 1; RC[2 * r + (pos < 32 ? 0 : 1)] |= 1 << (pos % 32); }
      }
    }
  })();
  function permute(s) {          // s: Int32Array(50), lane i = s[2i] (low half), s[2i+1] (high half)
    let a0l = s[0], a0h = s[1], a1l = s[2], a1h = s[3], a2l = s[4], a2h = s[5], a3l = s[6], a3h = s[7], a4l = s[8], a4h = s[9], a5l = s[10], a5h = s[11], a6l = s[12], a6h = s[13], a7l = s[14], a7h = s[15], a8l = s[16], a8h = s[17], a9l = s[18], a9h = s[19], a10l = s[20], a10h = s[21], a11l = s[22], a11h = s[23], a12l = s[24], a12h = s[25], a13l = s[26], a13h = s[27], a14l = s[28], a14h = s[29], a15l = s[30], a15h = s[31], a16l = s[32], a16h = s[33], a17l = s[34], a17h = s[35], a18l = s[36], a18h = s[37], a19l = s[38], a19h = s[39], a20l = s[40], a20h = s[41], a21l = s[42], a21h = s[43], a22l = s[44], a22h = s[45], a23l = s[46], a23h = s[47], a24l = s[48], a24h = s[49];
    let b0l, b0h, b1l, b1h, b2l, b2h, b3l, b3h, b4l, b4h, b5l, b5h, b6l, b6h, b7l, b7h, b8l, b8h, b9l, b9h, b10l, b10h, b11l, b11h, b12l, b12h, b13l, b13h, b14l, b14h, b15l, b15h, b16l, b16h, b17l, b17h, b18l, b18h, b19l, b19h, b20l, b20h, b21l, b21h, b22l, b22h, b23l, b23h, b24l, b24h, c0l, c0h, c1l, c1h, c2l, c2h, c3l, c3h, c4l, c4h, dl, dh;
    for (let r = 0; r < 48; r += 2) {
      c0l = a0l ^ a5l ^ a10l ^ a15l ^ a20l; c0h = a0h ^ a5h ^ a10h ^ a15h ^ a20h;
      c1l = a1l ^ a6l ^ a11l ^ a16l ^ a21l; c1h = a1h ^ a6h ^ a11h ^ a16h ^ a21h;
      c2l = a2l ^ a7l ^ a12l ^ a17l ^ a22l; c2h = a2h ^ a7h ^ a12h ^ a17h ^ a22h;
      c3l = a3l ^ a8l ^ a13l ^ a18l ^ a23l; c3h = a3h ^ a8h ^ a13h ^ a18h ^ a23h;
      c4l = a4l ^ a9l ^ a14l ^ a19l ^ a24l; c4h = a4h ^ a9h ^ a14h ^ a19h ^ a24h;
      dl = c4l ^ ((c1l << 1) | (c1h >>> 31)); dh = c4h ^ ((c1h << 1) | (c1l >>> 31));
      a0l ^= dl; a0h ^= dh; a5l ^= dl; a5h ^= dh; a10l ^= dl; a10h ^= dh; a15l ^= dl; a15h ^= dh; a20l ^= dl; a20h ^= dh;
      dl = c0l ^ ((c2l << 1) | (c2h >>> 31)); dh = c0h ^ ((c2h << 1) | (c2l >>> 31));
      a1l ^= dl; a1h ^= dh; a6l ^= dl; a6h ^= dh; a11l ^= dl; a11h ^= dh; a16l ^= dl; a16h ^= dh; a21l ^= dl; a21h ^= dh;
      dl = c1l ^ ((c3l << 1) | (c3h >>> 31)); dh = c1h ^ ((c3h << 1) | (c3l >>> 31));
      a2l ^= dl; a2h ^= dh; a7l ^= dl; a7h ^= dh; a12l ^= dl; a12h ^= dh; a17l ^= dl; a17h ^= dh; a22l ^= dl; a22h ^= dh;
      dl = c2l ^ ((c4l << 1) | (c4h >>> 31)); dh = c2h ^ ((c4h << 1) | (c4l >>> 31));
      a3l ^= dl; a3h ^= dh; a8l ^= dl; a8h ^= dh; a13l ^= dl; a13h ^= dh; a18l ^= dl; a18h ^= dh; a23l ^= dl; a23h ^= dh;
      dl = c3l ^ ((c0l << 1) | (c0h >>> 31)); dh = c3h ^ ((c0h << 1) | (c0l >>> 31));
      a4l ^= dl; a4h ^= dh; a9l ^= dl; a9h ^= dh; a14l ^= dl; a14h ^= dh; a19l ^= dl; a19h ^= dh; a24l ^= dl; a24h ^= dh;
      b0l = a0l; b0h = a0h;
      b10l = (a1l << 1) | (a1h >>> 31); b10h = (a1h << 1) | (a1l >>> 31);
      b20l = (a2h << 30) | (a2l >>> 2); b20h = (a2l << 30) | (a2h >>> 2);
      b5l = (a3l << 28) | (a3h >>> 4); b5h = (a3h << 28) | (a3l >>> 4);
      b15l = (a4l << 27) | (a4h >>> 5); b15h = (a4h << 27) | (a4l >>> 5);
      b16l = (a5h << 4) | (a5l >>> 28); b16h = (a5l << 4) | (a5h >>> 28);
      b1l = (a6h << 12) | (a6l >>> 20); b1h = (a6l << 12) | (a6h >>> 20);
      b11l = (a7l << 6) | (a7h >>> 26); b11h = (a7h << 6) | (a7l >>> 26);
      b21l = (a8h << 23) | (a8l >>> 9); b21h = (a8l << 23) | (a8h >>> 9);
      b6l = (a9l << 20) | (a9h >>> 12); b6h = (a9h << 20) | (a9l >>> 12);
      b7l = (a10l << 3) | (a10h >>> 29); b7h = (a10h << 3) | (a10l >>> 29);
      b17l = (a11l << 10) | (a11h >>> 22); b17h = (a11h << 10) | (a11l >>> 22);
      b2l = (a12h << 11) | (a12l >>> 21); b2h = (a12l << 11) | (a12h >>> 21);
      b12l = (a13l << 25) | (a13h >>> 7); b12h = (a13h << 25) | (a13l >>> 7);
      b22l = (a14h << 7) | (a14l >>> 25); b22h = (a14l << 7) | (a14h >>> 25);
      b23l = (a15h << 9) | (a15l >>> 23); b23h = (a15l << 9) | (a15h >>> 23);
      b8l = (a16h << 13) | (a16l >>> 19); b8h = (a16l << 13) | (a16h >>> 19);
      b18l = (a17l << 15) | (a17h >>> 17); b18h = (a17h << 15) | (a17l >>> 17);
      b3l = (a18l << 21) | (a18h >>> 11); b3h = (a18h << 21) | (a18l >>> 11);
      b13l = (a19l << 8) | (a19h >>> 24); b13h = (a19h << 8) | (a19l >>> 24);
      b14l = (a20l << 18) | (a20h >>> 14); b14h = (a20h << 18) | (a20l >>> 14);
      b24l = (a21l << 2) | (a21h >>> 30); b24h = (a21h << 2) | (a21l >>> 30);
      b9l = (a22h << 29) | (a22l >>> 3); b9h = (a22l << 29) | (a22h >>> 3);
      b19l = (a23h << 24) | (a23l >>> 8); b19h = (a23l << 24) | (a23h >>> 8);
      b4l = (a24l << 14) | (a24h >>> 18); b4h = (a24h << 14) | (a24l >>> 18);
      a0l = b0l ^ (~b1l & b2l); a0h = b0h ^ (~b1h & b2h);
      a1l = b1l ^ (~b2l & b3l); a1h = b1h ^ (~b2h & b3h);
      a2l = b2l ^ (~b3l & b4l); a2h = b2h ^ (~b3h & b4h);
      a3l = b3l ^ (~b4l & b0l); a3h = b3h ^ (~b4h & b0h);
      a4l = b4l ^ (~b0l & b1l); a4h = b4h ^ (~b0h & b1h);
      a5l = b5l ^ (~b6l & b7l); a5h = b5h ^ (~b6h & b7h);
      a6l = b6l ^ (~b7l & b8l); a6h = b6h ^ (~b7h & b8h);
      a7l = b7l ^ (~b8l & b9l); a7h = b7h ^ (~b8h & b9h);
      a8l = b8l ^ (~b9l & b5l); a8h = b8h ^ (~b9h & b5h);
      a9l = b9l ^ (~b5l & b6l); a9h = b9h ^ (~b5h & b6h);
      a10l = b10l ^ (~b11l & b12l); a10h = b10h ^ (~b11h & b12h);
      a11l = b11l ^ (~b12l & b13l); a11h = b11h ^ (~b12h & b13h);
      a12l = b12l ^ (~b13l & b14l); a12h = b12h ^ (~b13h & b14h);
      a13l = b13l ^ (~b14l & b10l); a13h = b13h ^ (~b14h & b10h);
      a14l = b14l ^ (~b10l & b11l); a14h = b14h ^ (~b10h & b11h);
      a15l = b15l ^ (~b16l & b17l); a15h = b15h ^ (~b16h & b17h);
      a16l = b16l ^ (~b17l & b18l); a16h = b16h ^ (~b17h & b18h);
      a17l = b17l ^ (~b18l & b19l); a17h = b17h ^ (~b18h & b19h);
      a18l = b18l ^ (~b19l & b15l); a18h = b18h ^ (~b19h & b15h);
      a19l = b19l ^ (~b15l & b16l); a19h = b19h ^ (~b15h & b16h);
      a20l = b20l ^ (~b21l & b22l); a20h = b20h ^ (~b21h & b22h);
      a21l = b21l ^ (~b22l & b23l); a21h = b21h ^ (~b22h & b23h);
      a22l = b22l ^ (~b23l & b24l); a22h = b22h ^ (~b23h & b24h);
      a23l = b23l ^ (~b24l & b20l); a23h = b23h ^ (~b24h & b20h);
      a24l = b24l ^ (~b20l & b21l); a24h = b24h ^ (~b20h & b21h);
      a0l ^= RC[r]; a0h ^= RC[r + 1];
    }
    s[0] = a0l; s[1] = a0h; s[2] = a1l; s[3] = a1h; s[4] = a2l; s[5] = a2h; s[6] = a3l; s[7] = a3h; s[8] = a4l; s[9] = a4h; s[10] = a5l; s[11] = a5h; s[12] = a6l; s[13] = a6h; s[14] = a7l; s[15] = a7h; s[16] = a8l; s[17] = a8h; s[18] = a9l; s[19] = a9h; s[20] = a10l; s[21] = a10h; s[22] = a11l; s[23] = a11h; s[24] = a12l; s[25] = a12h; s[26] = a13l; s[27] = a13h; s[28] = a14l; s[29] = a14h; s[30] = a15l; s[31] = a15h; s[32] = a16l; s[33] = a16h; s[34] = a17l; s[35] = a17h; s[36] = a18l; s[37] = a18h; s[38] = a19l; s[39] = a19h; s[40] = a20l; s[41] = a20h; s[42] = a21l; s[43] = a21h; s[44] = a22l; s[45] = a22h; s[46] = a23l; s[47] = a23h; s[48] = a24l; s[49] = a24h;
  }
  const RATE = 136;
  class Shake256 {
    constructor() { this.s = new Int32Array(50); this.buf = new Uint8Array(RATE); this.pos = 0; }
    _absorb(b, o) {            // xor one 136-byte block (b from offset o) into the state and mix
      const s = this.s;
      for (let i = 0; i < 34; i++, o += 4) s[i] ^= b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
      permute(s);
    }
    update(data) {
      let off = 0;
      if (this.pos) {
        const n = Math.min(RATE - this.pos, data.length);
        this.buf.set(data.subarray(0, n), this.pos); this.pos += n; off = n;
        if (this.pos < RATE) return this;
        this._absorb(this.buf, 0); this.pos = 0;
      }
      for (; off + RATE <= data.length; off += RATE) this._absorb(data, off);
      if (off < data.length) { this.buf.set(data.subarray(off), 0); this.pos = data.length - off; }
      return this;
    }
    digest(n) {
      const b = this.buf;
      b.fill(0, this.pos); b[this.pos] ^= 0x1f; b[RATE - 1] ^= 0x80;
      this._absorb(b, 0);
      const out = new Uint8Array(n), s = this.s;
      for (let off = 0; ; ) {
        for (let i = 0; i < 34 && off < n; i++) {
          const w = s[i];
          out[off++] = w & 255;
          if (off < n) out[off++] = (w >>> 8) & 255;
          if (off < n) out[off++] = (w >>> 16) & 255;
          if (off < n) out[off++] = (w >>> 24) & 255;
        }
        if (off >= n) return out;
        permute(s);
      }
    }
  }
  const bytes = p => (typeof p === 'string' ? te.encode(p) : p);
  const be4 = n => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  function kdf(n, ...parts) {
    const h = new Shake256();
    for (const p of parts) { const b = bytes(p); h.update(be4(b.length)); h.update(b); }
    return h.digest(n);
  }
  const hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  function unhex(s) {
    s = String(s || '');
    if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('bad hex');
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
    return out;
  }
  function xor(a, b) { const out = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i]; return out; }
  function same(a, b) { if (!a || !b || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; }
  const rand = n => crypto.getRandomValues(new Uint8Array(n));
  const concat = parts => { const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

  // ---------- SPAKE2 pairing ----------
  const P = BigInt('0x' +
    'FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD' +
    'EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED' +
    'EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F' +
    '83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B' +
    'E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA0510' +
    '15728E5A8AACAA68FFFFFFFFFFFFFFFF');
  const Q = (P - 1n) / 2n, G = 2n, NB = 256;
  function modpow(b, e, m) { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = r * b % m; e >>= 1n; b = b * b % m; } return r; }
  function modinv(a, m) {
    let [r0, r1, s0, s1] = [a % m, m, 1n, 0n];
    while (r1) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; }
    return ((s0 % m) + m) % m;
  }
  const big = b => BigInt('0x' + (hex(b) || '0'));
  const fixed = v => unhex(v.toString(16).padStart(NB * 2, '0'));
  let MN = null;
  const points = () => MN || (MN = ['mg-spake-M', 'mg-spake-N'].map(l => modpow(big(kdf(NB + 16, l)) % P, 2n, P)));
  const normCode = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  /* Step 1: the phone's half (send T); then finish(S) gives the proof to send, the proof the laptop
     must answer with, and the session key. */
  function pairBegin(code, xBytes) {
    code = normCode(code);
    const [M, N] = points();
    const w = big(kdf(32, 'mg-w', code));
    const x = big(xBytes || rand(32)) | (1n << 255n);
    const T = modpow(G, x, P) * modpow(M, w, P) % P;
    return {
      T: T.toString(16),
      finish(sHex) {
        if (!/^[0-9a-f]+$/i.test(String(sHex || ''))) throw new Error('Bad answer from the laptop');
        const S = BigInt('0x' + sHex);
        if (!(S > 1n && S < P - 1n) || modpow(S, Q, P) !== 1n) throw new Error('Bad answer from the laptop');
        const Z = modpow(S * modinv(modpow(N, w, P), P) % P, x, P);
        const K = kdf(64, 'mg-pair', fixed(Z), fixed(T), fixed(S), code);
        return { proof: hex(kdf(32, 'mg-phone', K)), laptop: kdf(32, 'mg-laptop', K), key: kdf(32, 'mg-session', K) };
      }
    };
  }

  // ---------- frames ----------
  const WAY = { q: te.encode('q'), r: te.encode('r') };
  const frameKey = (key, way, nonce, i, n) => kdf(n, 'mg-ks', key, WAY[way], nonce, be4(i));
  const frameTag = (key, way, nonce, i, last, ct) => kdf(32, 'mg-tag', key, WAY[way], nonce, be4(i), new Uint8Array([last ? 1 : 0]), ct);
  function oneFrame(key, way, nonce, i, data, last) {
    const ct = xor(data, frameKey(key, way, nonce, i, data.length));
    return concat([be4(ct.length), ct, frameTag(key, way, nonce, i, last, ct)]);
  }
  const sealedSize = n => n + FRAME_EXTRA * Math.max(1, Math.ceil(n / FRAME));
  // data: Uint8Array or Blob; returns the frames (array of Uint8Array)
  async function sealFrames(key, way, nonce, data) {
    const view = ArrayBuffer.isView(data), n = view ? data.length : data.size;
    const count = Math.max(1, Math.ceil(n / FRAME)), out = [];
    for (let i = 0; i < count; i++) {
      const a = i * FRAME, b = Math.min(n, a + FRAME);
      const chunk = view ? data.subarray(a, b) : new Uint8Array(await data.slice(a, b).arrayBuffer());
      out.push(oneFrame(key, way, nonce, i, chunk, i === count - 1));
      if (count > 1) await new Promise(r => setTimeout(r, 0));     // let the screen update during a big file
    }
    return out;
  }
  async function openFrames(key, way, nonce, buf) {
    const out = [];
    for (let off = 0, i = 0; ; i++) {
      if (buf.length - off < FRAME_EXTRA) throw new Error('Message cut short');
      const n = ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
      if (n > FRAME || off + n + FRAME_EXTRA > buf.length) throw new Error('Bad message');
      const ct = buf.subarray(off + 4, off + 4 + n), tag = buf.subarray(off + 4 + n, off + n + FRAME_EXTRA);
      off += n + FRAME_EXTRA;
      const last = off === buf.length;
      if (!same(tag, frameTag(key, way, nonce, i, last, ct))) throw new Error('Message was changed on the way');
      out.push(xor(ct, frameKey(key, way, nonce, i, n)));
      if (last) return out;
      await new Promise(r => setTimeout(r, 0));                   // keep the screen alive during a big file
    }
  }

  // ---------- requests and answers ----------
  const S = {
    offset: 0,          // laptop clock minus phone clock, in ms (set from the laptop's answers)
    FRAME, sealedSize, kdf, hex, unhex, same, normCode, pairBegin, Shake256,
    /* sess: {sid, key: Uint8Array}. path may hold a query: it is sent encrypted in X-MG-Q.
       data: undefined (no body), a string, a Uint8Array or a Blob. */
    async seal(sess, method, path, data, test) {
      const qi = path.indexOf('?');
      const p = qi < 0 ? path : path.slice(0, qi), query = qi < 0 ? '' : path.slice(qi + 1);
      const nonce = (test && test.nonce) || rand(16);
      const ts = (test && test.ts) || Math.round(Date.now() + S.offset);
      const q = te.encode(query);
      const encq = q.length ? xor(q, kdf(q.length, 'mg-q', sess.key, nonce)) : new Uint8Array(0);
      const tag = kdf(32, 'mg-req', sess.key, sess.sid, String(ts), nonce, method, p, encq);
      const headers = { 'X-MG': `${sess.sid}.${ts}.${hex(nonce)}.${hex(tag)}` };
      if (encq.length) headers['X-MG-Q'] = hex(encq);
      let body;
      if (data !== undefined || method === 'POST') {
        const frames = await sealFrames(sess.key, 'q', nonce, typeof data === 'string' ? te.encode(data) : (data || new Uint8Array(0)));
        body = frames.length === 1 ? frames[0] : new Blob(frames);
        headers['Content-Type'] = 'application/octet-stream';
      }
      return { path: p, headers, body, nonce };
    },
    /* Check and decrypt an answer to the request sealed with reqNonce. Returns {ctype, bytes}. */
    async open(sess, reqNonce, res, onProgress) {
      const h = res.headers.get('X-MG'), ctype = res.headers.get('X-MG-CT') || '';
      const [nh, th] = String(h || '').split('.');
      let resNonce, tag;
      try { resNonce = unhex(nh); tag = unhex(th); } catch (e) { throw new Error('The answer was not from your laptop'); }
      if (!same(tag, kdf(32, 'mg-res', sess.key, reqNonce, resNonce, String(res.status), ctype))) throw new Error('The answer was not from your laptop');
      let buf;
      const total = +res.headers.get('Content-Length') || 0;
      if (onProgress && res.body && total) {
        const reader = res.body.getReader(), parts = [];
        let got = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value); got += value.length;
          onProgress(Math.min(1, got / total));
        }
        buf = concat(parts);
      } else buf = new Uint8Array(await res.arrayBuffer());
      return { ctype, bytes: concat(await openFrames(sess.key, 'r', resNonce, buf)) };
    },
    text: b => td.decode(b),
    // for tests: seal an answer the way the laptop does
    _sealFrames: sealFrames, _openFrames: openFrames
  };
  MG.secure = S;
})();
