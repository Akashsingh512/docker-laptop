"""Voice notes: ChatGPT (in its own hidden Brave) writes the note."""
from .apps import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


# ---------- voice notes: ChatGPT writes the note ----------
# A hidden Brave, separate from the music player, opens ChatGPT in a Temporary Chat, uploads the voice
# note's recording (when you are signed in; ChatGPT only takes files from an account) with the phone's
# rough transcript, reads back a title, summary and transcript, and closes again. Temporary chats are
# not kept in your ChatGPT history; if a chat ever does get saved, it is deleted through ChatGPT's own
# delete. Every ChatGPT account you add gets its own Brave profile (sign in once in each).
AI_PAGE = 'https://chatgpt.com/?temporary-chat=true'
_ai_lock = threading.Lock()
_AI_PLAYERS = {}


def _ai_accounts():
    accs = conf.get('ai_accounts')
    if not isinstance(accs, list) or not accs:
        accs = conf['ai_accounts'] = [{'id': 'main', 'name': 'My ChatGPT', 'who': '', 'port': 29231}]
    if conf.get('ai_account') not in [x['id'] for x in accs]:
        conf['ai_account'] = accs[0]['id']
    return accs


def _ai_acc(aid=None):
    accs = _ai_accounts()
    aid = aid or conf.get('ai_account')
    return next((x for x in accs if x['id'] == aid), accs[0])


def _ai_dir(acc):
    return os.path.join(CONF_DIR, 'ai' if acc['id'] == 'main' else 'ai-' + acc['id'])


def _ai_player(acc, only=True):
    """The hidden Brave of one ChatGPT account. Only one runs at a time."""
    p = _AI_PLAYERS.get(acc['id'])
    if not p:
        p = _AI_PLAYERS[acc['id']] = player.Player(_player_browser(), _ai_dir(acc), port=int(acc.get('port') or 29231), log=log)
    if only:
        for x in _ai_accounts():
            o = _AI_PLAYERS.get(x['id'])
            if o and o is not p and o.running():
                o.quit()
    return p


def ai_accounts_info():
    accs = _ai_accounts()
    return {'accounts': [{'id': x['id'], 'name': x['name'], 'who': x.get('who', '')} for x in accs], 'current': conf['ai_account']}


def ai_account(d):
    op = str(d.get('op', ''))
    accs = _ai_accounts()
    if op == 'add':
        name = re.sub(r'\s+', ' ', str(d.get('name') or '')).strip()[:40] or f'ChatGPT {len(accs) + 1}'
        port = max([int(x.get('port') or 29231) for x in accs] + [29240]) + 1
        acc = {'id': secrets.token_hex(4), 'name': name, 'who': '', 'port': port}
        accs.append(acc)
        conf['ai_account'] = acc['id']
        save_conf()
        ai_open(acc['id'])
        return {**ai_accounts_info(), 'msg': f'Sign in to ChatGPT in the window on the laptop for "{name}", then tap Done.'}
    acc = next((x for x in accs if x['id'] == d.get('id')), None)
    if not acc:
        raise ValueError('No such ChatGPT account')
    if op == 'use':
        conf['ai_account'] = acc['id']
    elif op == 'rename':
        acc['name'] = re.sub(r'\s+', ' ', str(d.get('name') or '')).strip()[:40] or acc['name']
    elif op == 'remove':
        if len(accs) < 2:
            raise ValueError('Keep at least one account. Sign out of ChatGPT in its window instead.')
        p = _ai_player(acc, only=False)
        if p.running():
            p.quit()
        accs.remove(acc)
        _AI_PLAYERS.pop(acc['id'], None)
        if conf['ai_account'] == acc['id']:
            conf['ai_account'] = accs[0]['id']

        def wipe(path=_ai_dir(acc)):
            time.sleep(4)        # Brave lets go of its files
            shutil.rmtree(path, ignore_errors=True)
        threading.Thread(target=wipe, daemon=True).start()
    else:
        raise ValueError('Unknown account action')
    save_conf()
    return ai_accounts_info()


_AI_WHO = r"""(async()=>{ try { const s = await (await fetch('/api/auth/session', { credentials: 'include' })).json();
  return s && s.user ? (s.user.email || s.user.name || 'signed in') : ''; } catch (e) { return null; } })()"""


def ai_check(aid=None):
    """After signing in: see which account the ChatGPT window is signed in to, then close it."""
    acc = _ai_acc(aid)
    p = _ai_player(acc)
    if not p.running():
        p.ensure()
        p._http('/json/new?https://chatgpt.com/', method='PUT')
        time.sleep(6)
    who = None
    try:
        tabs = [t for t in p._http('/json/list') if t.get('type') == 'page' and 'chatgpt.com' in t.get('url', '')]
        if not tabs:
            p._http('/json/new?https://chatgpt.com/', method='PUT')
            time.sleep(6)
            tabs = [t for t in p._http('/json/list') if t.get('type') == 'page' and 'chatgpt.com' in t.get('url', '')]
        for attempt in range(2):        # signing in reloads the page: try again on a fresh look at the tabs
            if attempt:
                time.sleep(2)
                tabs = [t for t in p._http('/json/list') if t.get('type') == 'page' and 'chatgpt.com' in t.get('url', '')]
            if not tabs:
                break
            try:
                tab = _CdpTab(tabs[0]['webSocketDebuggerUrl'])
                try:
                    who = tab.js(_AI_WHO, timeout=15)
                finally:
                    tab.close()
                break
            except (ConnectionError, OSError, ValueError):
                continue
    finally:
        p.quit()
        p.shown = False
    if who is None:
        raise RuntimeError("Couldn't reach ChatGPT on the laptop")
    acc['who'] = who or ''
    save_conf()
    return {**ai_accounts_info(), 'who': acc['who']}


class _CdpTab:
    """One DevTools session on one tab."""

    def __init__(self, ws_url):
        self.ws = player._WS(ws_url)
        self.n = 0

    def call(self, method, params=None, timeout=20):
        self.n += 1
        self.ws.s.settimeout(timeout)
        self.ws.send(json.dumps({'id': self.n, 'method': method, 'params': params or {}}))
        while True:
            m = json.loads(self.ws.recv())
            if m.get('method') == 'Page.javascriptDialogOpening':
                self.ws.send(json.dumps({'id': 800000 + self.n, 'method': 'Page.handleJavaScriptDialog', 'params': {'accept': True}}))
            if m.get('id') == self.n:
                return m

    def js(self, expr, timeout=20):
        r = self.call('Runtime.evaluate', {'expression': expr, 'returnByValue': True, 'awaitPromise': True}, timeout)
        return ((r.get('result') or {}).get('result') or {}).get('value')

    def close(self):
        self.ws.close()


_AI_COMPOSER = ('#prompt-textarea, #mobile-composer-prompt, textarea[name="prompt-textarea"], '
                '[contenteditable="true"][role="textbox"], form textarea')
_AI_PROBE = r"""(()=>{ const COMPOSER = '""" + _AI_COMPOSER.replace("'", "\\'") + r"""';
  const t = document.title + ' ' + (document.body ? document.body.innerText.slice(0, 400) : '');
  if (document.querySelector('#challenge-form, iframe[src*="challenges.cloudflare"]') || /just a moment|verify you are human/i.test(t)) return 'challenge';
  const stay = [...document.querySelectorAll('a, button')].find(b => /^\s*stay logged out\s*$/i.test(b.textContent || ''));
  if (stay) stay.click();
  if (/^\/auth\/(login|log-in)/.test(location.pathname)) return 'login';
  if (document.querySelector(COMPOSER)) return 'ready';
  return 'loading';
})()"""
_AI_SEND = r"""(()=>{
  const b = document.querySelector('[data-testid="send-button"], #composer-submit-button, button[aria-label="Send prompt"], button[aria-label="Send message"], form button[aria-label="Send"], form button[aria-label^="Send"]');
  if (b && !b.disabled) { b.click(); return true; }
  return false;
})()"""
_AI_READ = r"""(()=>{
  const busy = !!document.querySelector('[data-testid="stop-button"], button[aria-label="Stop streaming"], button[aria-label^="Stop"]');
  const ms = [...document.querySelectorAll('[data-chatgpt-assistant-response], [data-message-author-role="assistant"], [data-message-role="assistant"], [data-conversation-role="assistant"], [data-assistant-markdown-root]')]
    .filter(e => !/^H[1-6]$/.test(e.tagName) && (e.textContent || '').trim());     // not the hidden "ChatGPT said:" heading
  const m = ms[ms.length - 1];
  if (!m) return { busy, text: '' };
  const code = m.querySelector('pre code') || m.querySelector('pre');
  const t = (code ? code.textContent : m.innerText) || '';
  return { busy, text: t.split('\n').filter(l => !/^\s*(ChatGPT said:?|ChatGPT|Plain text|Copy( code)?)\s*$/i.test(l)).join('\n').trim() };
})()"""
_AI_DELETE = r"""(async()=>{
  const m = location.pathname.match(/\/c\/([\w-]+)/);
  const temp = /temporary-chat=true/.test(location.search) || !!document.querySelector('[data-testid*="temporary"]');
  if (!m) return temp ? 'temporary' : /^\/uc\//.test(location.pathname) ? 'signed out' : 'not saved';
  try {
    const s = await (await fetch('/api/auth/session', { credentials: 'include' })).json();
    if (!s || !s.accessToken) return 'not saved (signed out)';
    const r = await fetch('/backend-api/conversation/' + m[1], { method: 'PATCH', credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + s.accessToken }, body: JSON.stringify({ is_visible: false }) });
    return r.ok ? 'deleted' : (temp && r.status === 404 ? 'temporary' : 'delete failed ' + r.status);
  } catch (e) { return 'delete failed'; }
})()"""


# The recording is played into ChatGPT's own Dictate button: the hidden Brave starts with the WAV file as
# its microphone. (Uploading the file instead does not work: ChatGPT cannot listen to audio files and
# makes a transcript up.) Dictate only writes the words into the box; nothing is sent until the summary.
_AI_DICTATE = r"""(()=>{ const b = document.querySelector('button[aria-label="Dictate"], button[aria-label^="Dictat"], button[aria-label="Start dictation"]');
  if (b && !b.disabled) { b.click(); return true; } return false; })()"""
_AI_DICTATING = r"""!![...document.querySelectorAll('button[aria-label]')].find(b => b.offsetParent && /^(stop dictation|stop recording)/i.test(b.getAttribute('aria-label')))"""
_AI_STOP_DICTATION = r"""(()=>{ const b = [...document.querySelectorAll('button[aria-label]')].find(b => b.offsetParent && /^(stop dictation|stop recording)/i.test(b.getAttribute('aria-label')));
  if (b) { b.click(); return true; } return false; })()"""
_AI_COMPOSER_TEXT = r"""(()=>{ const c = document.querySelector('""" + _AI_COMPOSER.replace("'", "\\'") + r"""'); return c ? (c.value != null ? c.value : c.innerText) : ''; })()"""
AI_CHUNK = 150      # seconds of recording per dictation


def _wav_parts(b, max_secs=AI_CHUNK):
    """Split a PCM WAV into pieces of at most max_secs; returns [(wav_bytes, seconds)]."""
    if b[:4] != b'RIFF' or b[8:12] != b'WAVE':
        raise ValueError('Not a WAV file')
    fmt = b.find(b'fmt ')
    data = b.find(b'data')
    if fmt < 0 or data < 0:
        raise ValueError('Broken WAV file')
    rate = int.from_bytes(b[fmt + 16:fmt + 20], 'little')        # bytes per second
    align = int.from_bytes(b[fmt + 20:fmt + 22], 'little') or 2
    pcm = b[data + 8:data + 8 + int.from_bytes(b[data + 4:data + 8], 'little')]
    head = b[:data]
    step = max(align, (rate * max_secs) // align * align)
    out = []
    for i in range(0, len(pcm), step):
        part = pcm[i:i + step]
        h = bytearray(head)
        h[4:8] = (len(head) + 8 + len(part) - 8).to_bytes(4, 'little')
        out.append((bytes(h) + b'data' + len(part).to_bytes(4, 'little') + part, len(part) / max(1, rate)))
    return out


def _ai_dictate(acc, P, audio):
    """Write a recording down with ChatGPT's Dictate. Returns the words."""
    if P.visible():
        raise RuntimeError('Close the ChatGPT window on the laptop first, then try again.')
    tmpdir = os.path.join(CONF_DIR, 'ai-tmp')
    os.makedirs(tmpdir, exist_ok=True)
    words = []
    for k, (part, secs) in enumerate(_wav_parts(audio)):
        if secs < 0.4:
            continue
        tmp = os.path.join(tmpdir, f'voice-note-{int(time.time())}-{k}.wav')
        with open(tmp, 'wb') as f:
            f.write(part)
        tab = target = None
        try:
            if P.running():
                P.quit()
                end = time.time() + 5
                while time.time() < end and P.running():
                    time.sleep(0.2)
            P.extra_args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
                            f'--use-file-for-fake-audio-capture={tmp}%noloop']
            P.shown = False
            P.ensure()
            target = P._http('/json/new?' + urllib.parse.quote(AI_PAGE, safe=':/'), method='PUT')
            for _ in range(10):
                P.hide()
                time.sleep(0.05)
            tab = _CdpTab(target['webSocketDebuggerUrl'])
            tab.call('Runtime.enable')
            state, end = 'loading', time.time() + 45
            while time.time() < end:
                state = tab.js(_AI_PROBE) or 'loading'
                if state in ('ready', 'login'):
                    break
                time.sleep(0.7)
            if state == 'login':
                acc['who'] = ''
                save_conf()
                raise RuntimeError('Sign in to ChatGPT on the laptop to send recordings (Notes › Voice note › ChatGPT account).')
            if state != 'ready':
                raise RuntimeError("ChatGPT didn't open on the laptop (no internet?)")
            time.sleep(1.5)
            if not tab.js(_AI_DICTATE):
                raise RuntimeError("ChatGPT's Dictate button isn't there")
            end = time.time() + 10
            while time.time() < end and not tab.js(_AI_DICTATING):
                time.sleep(0.3)
            if not tab.js(_AI_DICTATING):
                raise RuntimeError("ChatGPT's Dictate didn't start")
            t0 = time.time()
            while time.time() - t0 < secs + 1.5:          # the recording plays into ChatGPT in real time
                time.sleep(1)
                if not tab.js(_AI_DICTATING):
                    log.warning('ChatGPT stopped dictation after %.0fs of %.0fs', time.time() - t0, secs)
                    break
            tab.js(_AI_STOP_DICTATION)
            last, txt, end = '', '', time.time() + 40 + secs / 2
            while time.time() < end:
                time.sleep(1)
                txt = (tab.js(_AI_COMPOSER_TEXT) or '').strip()
                if txt and txt == last and not tab.js(_AI_DICTATING):
                    break
                last = txt
            if txt:
                words.append(txt)
        finally:
            P.extra_args = []
            if tab:
                tab.close()
            P.quit()
            end = time.time() + 5
            while time.time() < end and P.running():
                time.sleep(0.2)
            try:
                os.remove(tmp)
            except OSError:
                pass
    text = re.sub(r'\s+', ' ', ' '.join(words)).strip()
    if not text:
        raise RuntimeError("ChatGPT's Dictate heard nothing in the recording")
    return text


def _ai_prompt(text, lang, dictated):
    hint = ' It is mostly Hindi.' if str(lang).startswith('hi') else ''
    src = ('Below is the transcript of a voice note I recorded, written down by speech recognition.'
           if dictated else
           "Below is a voice note I dictated. My phone's speech recognition wrote it, so it may have wrong words, missing "
           'punctuation or repeats.')
    return ('You are my note-taking assistant. ' + src + ' Keep every fact, name, number, date and to-do, fix obvious '
            'recognition mistakes, drop filler words and repeats, and add nothing I did not say. Keep my language: Hindi stays '
            'in Devanagari, Hinglish stays Hinglish in Latin letters, English stays English.' + hint +
            ' Right now it is ' + time.strftime('%A %d %B %Y, %H:%M') + ' my time.'
            ' Reply with only one plain-text code block, in exactly this layout:\n'
            'TITLE: a short title, at most 8 words\n'
            'SUMMARY:\n- short points, and "[ ] " in front of to-dos\n'
            'REMINDERS:\n- YYYY-MM-DD HH:MM | what to do | "the exact words from the transcript it comes from", one line for each thing I '
            'said should happen at a certain time or on a certain day (work out the real date and 24-hour time from now; a day without a '
            'time is 09:00). Copy the quote exactly from the transcript. Write "none" if there are none.\n'
            'TRANSCRIPT:\nwhat I said, cleaned up, in short paragraphs\n'
            'Transcript: """' + text + '"""')


def _ai_parse(raw):
    t = re.sub(r'^\s*```[\w-]*\s*\n?|\n?```\s*$', '', str(raw or '').strip()).replace('\r', '')
    if not t.strip():
        raise RuntimeError('ChatGPT sent back an empty note')
    m = {k: re.search(rf'(?im)^\s*\**{k}\**\s*:\s*', t) for k in ('AUDIO', 'TITLE', 'SUMMARY', 'REMINDERS', 'TRANSCRIPT')}
    if m['TITLE'] and (m['SUMMARY'] or m['TRANSCRIPT']):
        def part(k):
            st = m[k].end()
            nxt = [x.start() for x in m.values() if x and x.start() > m[k].start()]
            return t[st:min(nxt) if nxt else len(t)].strip()
        title = part('TITLE').split('\n')[0].strip('*# ').strip()[:80]
        heard = bool(m['AUDIO']) and part('AUDIO').lower().startswith('yes')
        rems = []
        for ln in (part('REMINDERS') if m['REMINDERS'] else '').split('\n'):
            r = re.match(r'^\s*[-*\u2022]?\s*(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2})\s*[|\-\u2013:]\s*(.+)$', ln)
            if r:
                what, _, quote = r.group(3).partition('|')
                rems.append({'at': f'{r.group(1)} {r.group(2).zfill(5)}', 'text': what.strip()[:200],
                             'quote': quote.strip().strip('"\u201c\u201d\'').strip()[:300]})
        return {'title': title, 'summary': part('SUMMARY') if m['SUMMARY'] else '', 'reminders': rems[:20],
                'transcript': part('TRANSCRIPT') if m['TRANSCRIPT'] else '', 'heard': heard}
    lines = [ln.rstrip() for ln in t.split('\n')]       # older layout: title line, then the note
    while lines and not lines[0].strip():
        lines.pop(0)
    title = re.sub(r'^(#+\s*|title:\s*)', '', lines[0].strip(), flags=re.I).strip('*').strip()[:80]
    return {'title': title, 'summary': '\n'.join(lines[1:]).strip(), 'transcript': '', 'heard': False}


def ai_tidy(text, lang='en', audio=None, account=None):
    text = re.sub(r'\s+', ' ', str(text or '')).strip()[:8000]
    if not text and not audio:
        raise ValueError('Nothing to tidy')
    if not _ai_lock.acquire(timeout=3):
        raise RuntimeError('ChatGPT is busy with another note. Try again in a minute.')
    acc = _ai_acc(account)
    P = _ai_player(acc)
    tab = target = None
    sent_audio, dictated = 'none', ''
    try:
        if audio:
            if acc.get('who'):
                try:
                    dictated = _ai_dictate(acc, P, audio)
                    sent_audio = 'sent'
                    text = dictated[:12000]
                except Exception as e:
                    log.warning('Voice note dictation failed: %s', e)
                    if not text:
                        raise
                    sent_audio = 'dictation failed'
            else:
                sent_audio = 'signed out'
                if not text:
                    raise RuntimeError('Sign in to ChatGPT on the laptop to send recordings (Notes › Voice note › ChatGPT account).')
        if not P.running():
            P.shown = False      # you closed the sign-in window: start hidden again
        P.ensure()
        start = conf.get('ai_url') or (AI_PAGE if acc.get('who') else 'https://chatgpt.com/')
        target = P._http('/json/new?' + urllib.parse.quote(start, safe=':/'), method='PUT')
        for _ in range(10):      # a new tab can bring the window back: keep it off-screen
            P.hide()
            time.sleep(0.05)
        tab = _CdpTab(target['webSocketDebuggerUrl'])
        tab.call('Runtime.enable')
        state, end = 'loading', time.time() + 45
        while time.time() < end:
            state = tab.js(_AI_PROBE) or 'loading'
            if state == 'ready':
                break
            time.sleep(0.7)
        if state == 'login':      # signed out since: use ChatGPT signed out (saved to no account)
            acc['who'] = ''
            save_conf()
            tab.call('Page.navigate', {'url': 'https://chatgpt.com/'})
            state, end = 'loading', time.time() + 40
            while time.time() < end:
                time.sleep(0.7)
                state = tab.js(_AI_PROBE) or 'loading'
                if state == 'ready':
                    break
        if state != 'ready':
            raise RuntimeError('ChatGPT wants a quick check on the laptop. In Notes, tap the ChatGPT account and Sign in.'
                               if state == 'challenge' else "ChatGPT didn't open on the laptop (no internet?)")
        who = tab.js(_AI_WHO, timeout=15)
        if who is not None and (who or '') != acc.get('who', ''):
            acc['who'] = who or ''
            save_conf()
        tab.js("document.querySelector('" + _AI_COMPOSER.replace("'", "\\'") + "').focus()")
        tab.call('Input.insertText', {'text': _ai_prompt(text, lang, bool(dictated))})
        sent = False
        for _ in range(40):
            time.sleep(0.25)
            if tab.js(_AI_SEND):
                sent = True
                break
        if not sent:
            raise RuntimeError("Couldn't send the note to ChatGPT")
        last, stable, end = '', 0, time.time() + 240
        while time.time() < end:
            time.sleep(1)
            r = tab.js(_AI_READ) or {}
            txt = r.get('text') or ''
            if txt and not r.get('busy'):
                stable = stable + 1 if txt == last else 0
                if stable >= 1:
                    break
            last = txt or last
        else:
            raise RuntimeError('ChatGPT took too long')
        chat = tab.js(_AI_DELETE, timeout=20) or 'unknown'
        out = _ai_parse(last)
        out['heard'] = bool(dictated)
        out['clean'] = out['transcript']          # ChatGPT's tidied version, kept aside
        out['transcript'] = dictated or text      # the note shows exactly the words that were heard
        log.info('Voice note written by ChatGPT (%d chars, recording: %s, chat: %s)', len(text), sent_audio, chat)
        return {**out, 'body': out['summary'], 'chat': chat, 'audio': sent_audio, 'account': acc['name'], 'dictated': dictated}
    finally:
        if tab:
            tab.close()
        if target:
            try:
                P._http(f"/json/close/{target['id']}")
            except Exception:
                pass
        if not P.visible():
            P.quit()          # nothing of ChatGPT stays open
            end = time.time() + 5
            while time.time() < end and P.running():      # let it close before the next note starts it again
                time.sleep(0.2)
        _ai_lock.release()


def ai_open(aid=None):
    """Show ChatGPT in an account's own Brave window, to sign in or pass a check once."""
    acc = _ai_acc(aid)
    P = _ai_player(acc)
    P.ensure()
    P._http('/json/new?https://chatgpt.com/', method='PUT')
    P.show()
    return f'ChatGPT ({acc["name"]}) is open on the laptop. Sign in there, then tap Done on the phone.'


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
