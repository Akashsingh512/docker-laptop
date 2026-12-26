"""Notes backup: a readable copy of every note in Documents > Mini Gadget Notes."""
from .voicenotes import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


# ---------- notes backup: a readable copy of every note (and its recording) on the laptop ----------
_AUDIO_EXT = {'audio/webm': '.webm', 'audio/mp4': '.m4a', 'audio/ogg': '.ogg', 'audio/wav': '.wav', 'audio/mpeg': '.mp3'}
_backup_lock = threading.Lock()


def notes_dir():
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders') as k:
            docs = os.path.expandvars(winreg.QueryValueEx(k, 'Personal')[0])
    except OSError:
        docs = os.path.join(os.path.expanduser('~'), 'Documents')
    return os.path.join(docs, 'Mini Gadget Notes')


def _note_id(v):
    nid = re.sub(r'[^\w-]', '', str(v or ''))[:40]
    if not nid:
        raise ValueError('No note id')
    return nid


def _note_files(nid):
    d = notes_dir()
    tag = f'[{nid}]'
    return [f for f in os.listdir(d) if tag in f] if os.path.isdir(d) else []


def note_backup(d):
    n = d.get('note') or {}
    nid = _note_id(n.get('id'))
    text = str(n.get('text') or '')[:300000]
    raw = str(n.get('raw') or '')[:300000]
    lines = [ln.strip() for ln in text.split('\n') if ln.strip()]
    title = re.sub(r'\s+', ' ', lines[0] if lines else 'Note')[:60]
    folder = notes_dir()
    with _backup_lock:
        os.makedirs(folder, exist_ok=True)
        old = _note_files(nid)
        stamp = old[0][:15] if old and re.match(r'^\d{4}-\d{2}-\d{2} \d{4}', old[0]) else \
            time.strftime('%Y-%m-%d %H%M', time.localtime((n.get('created') or n.get('updated') or time.time() * 1000) / 1000))
        base = safe_name(f'{stamp} {title}')[:110].rstrip(' .') + f' [{nid}]'
        for f in old:          # the title changed: rename what is there
            stem, ext = os.path.splitext(f)
            if stem != base:
                try:
                    os.replace(os.path.join(folder, f), os.path.join(folder, base + ext))
                except OSError:
                    pass
        when = time.strftime('%d %b %Y, %I:%M %p', time.localtime((n.get('updated') or time.time() * 1000) / 1000))
        meta = ['Voice note' + (f" ({int(n['secs']) // 60}:{int(n['secs']) % 60:02d})" if n.get('secs') else '') if n.get('voice') else 'Note',
                'written up by ChatGPT' if n.get('ai') == 'done' else '']
        md = [f'# {title}', '', f"_{when} · {' · '.join(x for x in meta if x)}_", '', '\n'.join(text.split('\n')[1:]).strip() if lines else '']
        if raw and raw.strip() != text.strip():
            md += ['', '---', '', '**What I said:**', '', raw]
        with open(os.path.join(folder, base + '.md'), 'w', encoding='utf-8') as f:
            f.write('\n'.join(md).rstrip() + '\n')
        if d.get('audio'):
            audio = base64.b64decode(d['audio'])
            if len(audio) > 60_000_000:
                raise ValueError('Recording too big')
            ext = _AUDIO_EXT.get(str(d.get('mime') or '').split(';')[0], '.webm')
            for f in _note_files(nid):
                if os.path.splitext(f)[1] in _AUDIO_EXT.values() and f != base + ext:
                    os.remove(os.path.join(folder, f))
            with open(os.path.join(folder, base + ext), 'wb') as f:
                f.write(audio)
    return {'saved': base, 'folder': folder}


def note_backup_audio(nid):
    nid = _note_id(nid)
    for f in _note_files(nid):
        ext = os.path.splitext(f)[1]
        mime = next((m for m, e in _AUDIO_EXT.items() if e == ext), None)
        if mime:
            with open(os.path.join(notes_dir(), f), 'rb') as fh:
                return fh.read(), mime
    return None, None


def note_backup_info():
    d = notes_dir()
    n = len([f for f in os.listdir(d) if f.endswith('.md')]) if os.path.isdir(d) else 0
    return {'folder': d, 'count': n}


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
