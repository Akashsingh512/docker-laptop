#!/usr/bin/env python3
"""
Mini Gadget - Laptop Helper (Windows)

Lets the Mini Gadget app on your phone control this laptop over your home Wi-Fi:
media keys, volume, lock, apps, touchpad, keyboard, slides, clipboard, file transfer
and live battery / CPU / RAM status.

Security:
  * Only devices on your local network (private IP addresses) can connect.
  * A phone must be paired with a 6-digit code shown on http://localhost:8770 (this laptop only).
  * The phone can only trigger the fixed actions in this file. It cannot run arbitrary commands.

Uses only the Python standard library. Run:  python helper.py
"""
import base64
import ctypes
import hmac
import html
import ipaddress
import json
import logging
import mimetypes
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
import winreg
from ctypes import wintypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, unquote, parse_qs

import qr  # local file: QR code for scan-to-connect
import player  # local file: hidden background music player

VERSION = '2.16.0'
PORT = 8770
HERE = os.path.dirname(os.path.abspath(__file__))
APP_DIR = os.path.realpath(os.path.join(HERE, '..', 'mini-gadget'))
CONF_DIR = os.path.join(os.environ.get('APPDATA') or HERE, 'MiniGadgetHelper')
CONF_FILE = os.path.join(CONF_DIR, 'config.json')
LOG_FILE = os.path.join(CONF_DIR, 'helper.log')
DROP_DIR = os.path.join(os.path.expanduser('~'), 'Downloads', 'From Phone')
MAX_UPLOAD = 500 * 1024 * 1024
STARTUP_LNK = os.path.join(os.environ.get('APPDATA', ''), r'Microsoft\Windows\Start Menu\Programs\Startup', 'Mini Gadget Helper.lnk')

os.makedirs(CONF_DIR, exist_ok=True)
for _s in (sys.stdout, sys.stderr):
    if _s and hasattr(_s, 'reconfigure'):
        _s.reconfigure(errors='replace')
logging.basicConfig(filename=LOG_FILE, level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
log = logging.getLogger('helper')
mimetypes.add_type('application/manifest+json', '.webmanifest')
mimetypes.add_type('text/javascript', '.js')

def find_brave():
    for p in (os.path.join(os.environ.get('ProgramFiles', ''), r'BraveSoftware\Brave-Browser\Application\brave.exe'),
              os.path.join(os.environ.get('ProgramFiles(x86)', ''), r'BraveSoftware\Brave-Browser\Application\brave.exe'),
              os.path.join(os.environ.get('LOCALAPPDATA', ''), r'BraveSoftware\Brave-Browser\Application\brave.exe')):
        if p and os.path.isfile(p):
            return p
    for root in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            with winreg.OpenKey(root, r'SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\brave.exe') as k:
                p = winreg.QueryValue(k, None)
                if p and os.path.isfile(p.strip('"')):
                    return p.strip('"')
        except OSError:
            pass
    return None


BRAVE = find_brave()

# Apps the phone may open. You can add your own in config.json -> "apps": {"Name": "program or URI"}
# "url:..." entries open in your chosen browser (Brave if installed — see "browser" in config.json).
DEFAULT_APPS = {
    'brave': BRAVE or 'url:https://search.brave.com',
    'youtube': 'url:https://www.youtube.com',
    'ytmusic': 'url:https://music.youtube.com',
    'spotify': 'spotify:',
    'chrome': 'chrome',
    'explorer': 'explorer',
    'vscode': 'code',
    'notepad': 'notepad',
    'calculator': 'calc',
    'settings': 'ms-settings:',
    'taskmgr': 'taskmgr',
    'downloads': os.path.join(os.path.expanduser('~'), 'Downloads'),
}

# ---------------------------------------------------------------- config
_conf_lock = threading.Lock()


def load_conf():
    try:
        with open(CONF_FILE, encoding='utf-8') as f:
            c = json.load(f)
    except Exception:
        c = {}
    c.setdefault('tokens', [])
    c.setdefault('apps', {})
    return c


def save_conf():
    with _conf_lock:
        tmp = CONF_FILE + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(conf, f, indent=2)
        os.replace(tmp, CONF_FILE)


conf = load_conf()
pair = {'pin': f'{secrets.randbelow(10**6):06d}', 'fails': 0}


def new_pin():
    pair['pin'] = f'{secrets.randbelow(10**6):06d}'
    pair['fails'] = 0


# ---------------------------------------------------------------- Windows input (SendInput)
user32 = ctypes.WinDLL('user32', use_last_error=True)
kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
ULONG_PTR = ctypes.c_size_t

INPUT_MOUSE, INPUT_KEYBOARD = 0, 1
KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE = 0x1, 0x2, 0x4
MOUSEEVENTF_MOVE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP = 0x1, 0x2, 0x4
MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP = 0x8, 0x10
MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP = 0x20, 0x40
MOUSEEVENTF_WHEEL, MOUSEEVENTF_HWHEEL = 0x800, 0x1000


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [('dx', wintypes.LONG), ('dy', wintypes.LONG), ('mouseData', wintypes.DWORD),
                ('dwFlags', wintypes.DWORD), ('time', wintypes.DWORD), ('dwExtraInfo', ULONG_PTR)]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [('wVk', wintypes.WORD), ('wScan', wintypes.WORD), ('dwFlags', wintypes.DWORD),
                ('time', wintypes.DWORD), ('dwExtraInfo', ULONG_PTR)]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [('uMsg', wintypes.DWORD), ('wParamL', wintypes.WORD), ('wParamH', wintypes.WORD)]


class _INPUTUNION(ctypes.Union):
    _fields_ = [('mi', MOUSEINPUT), ('ki', KEYBDINPUT), ('hi', HARDWAREINPUT)]


class INPUT(ctypes.Structure):
    _anonymous_ = ('u',)
    _fields_ = [('type', wintypes.DWORD), ('u', _INPUTUNION)]


user32.SendInput.argtypes = (wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int)
user32.SendInput.restype = wintypes.UINT

EXTENDED = {0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5B, 0x5C, 0x6F, 0x90,
            0xA3, 0xA5, *range(0xA6, 0xB8)}

KEYS = {
    'ctrl': 0x11, 'control': 0x11, 'shift': 0x10, 'alt': 0x12, 'win': 0x5B, 'windows': 0x5B, 'cmd': 0x5B,
    'enter': 0x0D, 'return': 0x0D, 'esc': 0x1B, 'escape': 0x1B, 'tab': 0x09, 'space': 0x20,
    'backspace': 0x08, 'delete': 0x2E, 'del': 0x2E, 'insert': 0x2D, 'home': 0x24, 'end': 0x23,
    'pageup': 0x21, 'pgup': 0x21, 'pagedown': 0x22, 'pgdn': 0x22,
    'left': 0x25, 'up': 0x26, 'right': 0x27, 'down': 0x28,
    'printscreen': 0x2C, 'prtsc': 0x2C, 'capslock': 0x14, 'menu': 0x5D,
    'playpause': 0xB3, 'next': 0xB0, 'prev': 0xB1, 'previous': 0xB1, 'stop': 0xB2,
    'volup': 0xAF, 'voldown': 0xAE, 'mute': 0xAD,
    ',': 0xBC, '.': 0xBE, '-': 0xBD, '=': 0xBB, '/': 0xBF, ';': 0xBA, "'": 0xDE,
    '[': 0xDB, ']': 0xDD, '\\': 0xDC, '`': 0xC0, 'plus': 0xBB, 'minus': 0xBD,
}
for _c in 'abcdefghijklmnopqrstuvwxyz0123456789':
    KEYS[_c] = ord(_c.upper())
for _i in range(1, 25):
    KEYS[f'f{_i}'] = 0x6F + _i


def _key_input(vk, up=False):
    flags = (KEYEVENTF_KEYUP if up else 0) | (KEYEVENTF_EXTENDEDKEY if vk in EXTENDED else 0)
    i = INPUT(type=INPUT_KEYBOARD)
    i.ki = KEYBDINPUT(wVk=vk, wScan=0, dwFlags=flags, time=0, dwExtraInfo=0)
    return i


def _send(inputs):
    if not inputs:
        return
    arr = (INPUT * len(inputs))(*inputs)
    sent = user32.SendInput(len(inputs), arr, ctypes.sizeof(INPUT))
    if sent != len(inputs):
        raise RuntimeError('Windows blocked the input (is the laptop locked, or an admin window in front?)')


def parse_combo(text):
    parts = [p.strip().lower() for p in re.split(r'\s*\+\s*(?=.)', str(text).strip()) if p.strip()]
    if not parts or len(parts) > 5:
        raise ValueError('Shortcut should look like ctrl+shift+t')
    vks = []
    for p in parts:
        if p not in KEYS:
            raise ValueError(f'Unknown key "{p}"')
        vks.append(KEYS[p])
    return vks


def press_combo(vks):
    _send([_key_input(v) for v in vks] + [_key_input(v, True) for v in reversed(vks)])


def type_text(text):
    inputs = []
    for ch in text.replace('\r\n', '\n'):
        if ch == '\n':
            inputs += [_key_input(0x0D), _key_input(0x0D, True)]
            continue
        if ch == '\t':
            inputs += [_key_input(0x09), _key_input(0x09, True)]
            continue
        if ch == '\b':                                   # backspace (voice typing's "Undo last")
            inputs += [_key_input(0x08), _key_input(0x08, True)]
            continue
        data = ch.encode('utf-16-le')
        for k in range(0, len(data), 2):
            unit = int.from_bytes(data[k:k + 2], 'little')
            for up in (False, True):
                i = INPUT(type=INPUT_KEYBOARD)
                i.ki = KEYBDINPUT(wVk=0, wScan=unit, dwFlags=KEYEVENTF_UNICODE | (KEYEVENTF_KEYUP if up else 0), time=0, dwExtraInfo=0)
                inputs.append(i)
    for k in range(0, len(inputs), 200):  # chunks so long text doesn't stall
        _send(inputs[k:k + 200])


def _mouse(flags, dx=0, dy=0, data=0):
    i = INPUT(type=INPUT_MOUSE)
    i.mi = MOUSEINPUT(dx=dx, dy=dy, mouseData=data & 0xFFFFFFFF, dwFlags=flags, time=0, dwExtraInfo=0)
    return i


def mouse_move(dx, dy):
    _send([_mouse(MOUSEEVENTF_MOVE, dx, dy)])


def mouse_click(button='left', double=False):
    down, up = {'left': (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
                'right': (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
                'middle': (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP)}[button]
    seq = [_mouse(down), _mouse(up)]
    _send(seq * (2 if double else 1))


def mouse_button(button, pressed):
    down, up = {'left': (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)}[button]
    _send([_mouse(down if pressed else up)])


def mouse_scroll(dy=0, dx=0):
    seq = []
    if dy:
        seq.append(_mouse(MOUSEEVENTF_WHEEL, data=int(dy)))
    if dx:
        seq.append(_mouse(MOUSEEVENTF_HWHEEL, data=int(dx)))
    _send(seq)


# ---------------------------------------------------------------- clipboard
CF_UNICODETEXT, GMEM_MOVEABLE = 13, 0x2
kernel32.GlobalAlloc.argtypes = (wintypes.UINT, ctypes.c_size_t)
kernel32.GlobalAlloc.restype = wintypes.HGLOBAL
kernel32.GlobalLock.argtypes = (wintypes.HGLOBAL,)
kernel32.GlobalLock.restype = wintypes.LPVOID
kernel32.GlobalUnlock.argtypes = (wintypes.HGLOBAL,)
kernel32.GlobalFree.argtypes = (wintypes.HGLOBAL,)
user32.OpenClipboard.argtypes = (wintypes.HWND,)
user32.GetClipboardData.argtypes = (wintypes.UINT,)
user32.GetClipboardData.restype = wintypes.HANDLE
user32.SetClipboardData.argtypes = (wintypes.UINT, wintypes.HANDLE)
user32.SetClipboardData.restype = wintypes.HANDLE
_clip_lock = threading.Lock()


def _open_clipboard():
    for _ in range(20):
        if user32.OpenClipboard(None):
            return True
        time.sleep(0.05)
    return False


def get_clipboard():
    with _clip_lock:
        if not _open_clipboard():
            raise RuntimeError('Clipboard is busy, try again')
        try:
            h = user32.GetClipboardData(CF_UNICODETEXT)
            if not h:
                return ''
            p = kernel32.GlobalLock(h)
            try:
                return ctypes.wstring_at(p) if p else ''
            finally:
                kernel32.GlobalUnlock(h)
        finally:
            user32.CloseClipboard()


def set_clipboard(text):
    data = text.encode('utf-16-le') + b'\x00\x00'
    with _clip_lock:
        if not _open_clipboard():
            raise RuntimeError('Clipboard is busy, try again')
        try:
            user32.EmptyClipboard()
            h = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(data))
            p = kernel32.GlobalLock(h)
            ctypes.memmove(p, data, len(data))
            kernel32.GlobalUnlock(h)
            if not user32.SetClipboardData(CF_UNICODETEXT, h):
                kernel32.GlobalFree(h)
                raise RuntimeError('Could not set clipboard')
        finally:
            user32.CloseClipboard()


# ---------------------------------------------------------------- stats
class FILETIME(ctypes.Structure):
    _fields_ = [('lo', wintypes.DWORD), ('hi', wintypes.DWORD)]


class MEMORYSTATUSEX(ctypes.Structure):
    _fields_ = [('dwLength', wintypes.DWORD), ('dwMemoryLoad', wintypes.DWORD),
                ('ullTotalPhys', ctypes.c_ulonglong), ('ullAvailPhys', ctypes.c_ulonglong),
                ('ullTotalPageFile', ctypes.c_ulonglong), ('ullAvailPageFile', ctypes.c_ulonglong),
                ('ullTotalVirtual', ctypes.c_ulonglong), ('ullAvailVirtual', ctypes.c_ulonglong),
                ('ullAvailExtendedVirtual', ctypes.c_ulonglong)]


class SYSTEM_POWER_STATUS(ctypes.Structure):
    _fields_ = [('ACLineStatus', ctypes.c_ubyte), ('BatteryFlag', ctypes.c_ubyte),
                ('BatteryLifePercent', ctypes.c_ubyte), ('SystemStatusFlag', ctypes.c_ubyte),
                ('BatteryLifeTime', wintypes.DWORD), ('BatteryFullLifeTime', wintypes.DWORD)]


kernel32.GetTickCount64.restype = ctypes.c_ulonglong
_cpu = {'pct': 0.0, 'prev': None}


def _ft(f):
    return (f.hi << 32) | f.lo


def _cpu_sampler():
    while True:
        try:
            idle, kern, usr = FILETIME(), FILETIME(), FILETIME()
            kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kern), ctypes.byref(usr))
            cur = (_ft(idle), _ft(kern), _ft(usr))
            prev = _cpu['prev']
            if prev:
                di, dk, du = cur[0] - prev[0], cur[1] - prev[1], cur[2] - prev[2]
                total = dk + du
                if total > 0:
                    _cpu['pct'] = max(0.0, min(100.0, (total - di) * 100.0 / total))
            _cpu['prev'] = cur
        except Exception:
            pass
        time.sleep(2)


def local_ips():
    ips = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(('10.255.255.255', 1))  # no packet is sent; just picks the Wi-Fi address
        ips.append(s.getsockname()[0])
        s.close()
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip not in ips and ipaddress.ip_address(ip).is_private and not ip.startswith('169.254'):
                ips.append(ip)
    except Exception:
        pass
    return [ip for ip in ips if not ip.startswith('127.')] or ['127.0.0.1']


# ---------- the laptop's addresses on every Wi-Fi it has used (so the phone can find it after a Wi-Fi change) ----------
def _wifi_name():
    try:
        out = subprocess.run(['netsh', 'wlan', 'show', 'interfaces'], capture_output=True, text=True, timeout=5,
                             creationflags=0x08000000).stdout
        m = re.search(r'^\s*SSID\s*:\s*(.+)$', out, re.M)
        return m.group(1).strip() if m else ''
    except Exception:
        return ''


def _main_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(('10.255.255.255', 1))
        ip = s.getsockname()[0]
        s.close()
        return ip if not ip.startswith(('127.', '169.254')) else None
    except Exception:
        return None


_net = {'ip': None, 'name': '', 't': 0.0, 'nt': 0.0}
MAX_NETS = 20


def _register_net(name, ip, now):
    """One entry per Wi-Fi the laptop has joined (its latest address there). Returns True for a new Wi-Fi."""
    nets = conf.get('nets')
    if nets is None:                       # first run of this version: build the list from the address history
        nets, seen = [], set()
        for a in conf.get('addrs', []):
            if a.get('net') and a['net'] not in seen:
                seen.add(a['net'])
                nets.append({'net': a['net'], 'ip': a['ip'], 'seen': a.get('seen', now), 'first': a.get('seen', now)})
    old = next((n for n in nets if n['net'] == name), None)
    entry = {'net': name, 'ip': ip, 'seen': now, 'first': old['first'] if old else now}
    conf['nets'] = ([entry] + [n for n in nets if n['net'] != name])[:MAX_NETS]
    return old is None


def note_address(force=False):
    """Remember the address this laptop has now and the Wi-Fi it is on, so the phone can find it on any Wi-Fi."""
    if not force and time.time() - _net['t'] < 30:
        return
    ip, _net['t'] = _main_ip(), time.time()
    if not ip:
        return
    # two Wi-Fis can hand out the same address, so look at the Wi-Fi name every minute too
    if ip != _net['ip'] or force or not _net['name'] or time.time() - _net['nt'] > 55:
        _net['name'], _net['nt'] = _wifi_name(), time.time()
    moved = ip != _net['ip'] or _net['name'] != _net.get('lastName')
    _net['ip'], _net['lastName'] = ip, _net['name']
    now = int(time.time())
    hist = [a for a in conf.get('addrs', []) if a.get('ip') != ip]
    first = not hist or conf.get('addrs', [{}])[0].get('ip') != ip
    conf['addrs'] = ([{'ip': ip, 'net': _net['name'], 'seen': now}] + hist)[:12]
    new_net = _register_net(_net['name'], ip, now) if _net['name'] else False
    if new_net:
        log.info('New Wi-Fi registered: %s (laptop address %s)', _net['name'], ip)
    elif first or moved:
        log.info('Laptop address %s on %s', ip, _net['name'] or 'a wired / unknown network')
    if new_net or first or moved or 'nets' not in conf:
        conf['addrsSaved'] = now
        save_conf()
    elif now - conf.get('addrsSaved', 0) > 6 * 3600:
        conf['addrsSaved'] = now
        save_conf()


def wifi_list():
    """The Wi-Fis this laptop has used, newest first, for the phone's list."""
    note_address()
    return [{'net': n['net'], 'ip': n['ip'], 'seen': n['seen'], 'first': n.get('first', n['seen']),
             'now': n['net'] == _net['name'] and n['ip'] == _net['ip']} for n in conf.get('nets', [])]


def forget_wifi(name):
    if not name:
        raise ValueError('No Wi-Fi given')
    if name == _net['name']:
        raise ValueError("The laptop is on this Wi-Fi right now, so it can't be forgotten")
    conf['nets'] = [n for n in conf.get('nets', []) if n['net'] != name]
    conf['addrs'] = [a for a in conf.get('addrs', []) if a.get('net') != name]
    save_conf()
    log.info('Forgot Wi-Fi %s', name)
    return f'Forgot "{name}"'


def laptop_id():
    if not conf.get('lid'):
        conf['lid'] = secrets.token_hex(8)
        save_conf()
    return conf['lid']


def address_list():
    note_address()
    ips = [a['ip'] for a in conf.get('addrs', [])]
    for ip in local_ips():        # also any other network this laptop is on right now (cable, Tailscale)
        if ip not in ips and not ip.startswith('172.'):
            ips.append(ip)
    for n in conf.get('nets', []):  # and its address on every registered Wi-Fi
        if n['ip'] not in ips:
            ips.append(n['ip'])
    return ips[:24]


def get_stats():
    m = MEMORYSTATUSEX()
    m.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
    kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
    p = SYSTEM_POWER_STATUS()
    kernel32.GetSystemPowerStatus(ctypes.byref(p))
    has_batt = not (p.BatteryFlag & 128) and p.BatteryFlag != 255
    drive = (os.environ.get('SystemDrive') or 'C:') + '\\'
    du = shutil.disk_usage(drive)
    return {
        'name': socket.gethostname(),
        'ips': local_ips(),
        'version': VERSION,
        'cpu': round(_cpu['pct'], 1),
        'ram': {'total': m.ullTotalPhys, 'used': m.ullTotalPhys - m.ullAvailPhys, 'percent': m.dwMemoryLoad},
        'disk': {'drive': drive[:2], 'total': du.total, 'free': du.free, 'percent': round(du.used * 100 / du.total, 1)},
        'battery': {
            'present': has_batt,
            'percent': None if p.BatteryLifePercent == 255 else p.BatteryLifePercent,
            'plugged': p.ACLineStatus == 1,
            'charging': bool(p.BatteryFlag & 8),
            'secsLeft': None if p.BatteryLifeTime == 0xFFFFFFFF else p.BatteryLifeTime,
            'saver': bool(p.SystemStatusFlag & 1),
        },
        'uptime': kernel32.GetTickCount64() // 1000,
        'time': int(time.time()),
    }


# ---------------------------------------------------------------- now playing (Windows media session)
MEDIA_PS1 = os.path.join(HERE, 'media.ps1')
media = {'state': {'none': True}, 'thumb': b'', 'thumbType': 'image/png', 'thumbId': 0,
         'proc': None, 'lastAsk': 0.0, 'lock': threading.Lock(), 'fails': 0}
APP_NAMES = [('spotify', 'Spotify'), ('brave', 'Brave'), ('chrome', 'Chrome'), ('msedge', 'Edge'), ('firefox', 'Firefox'),
             ('308046b0af4a39cb', 'Firefox'), ('vlc', 'VLC'), ('zunemusic', 'Media Player'), ('zunevideo', 'Movies & TV'),
             ('youtube', 'YouTube'), ('applemusic', 'Apple Music'), ('amazonmusic', 'Amazon Music'), ('wynk', 'Wynk'), ('jiosaavn', 'JioSaavn')]


def app_name(aumid):
    a = (aumid or '').lower()
    for k, v in APP_NAMES:
        if k in a:
            return v
    base = re.split(r'[!\\/]', aumid or '')[-1]
    return re.sub(r'\.exe$', '', base, flags=re.I) or 'Laptop'


def _media_reader():
    while True:
        if time.time() - media['lastAsk'] > 120:  # nobody is looking: pause to save battery
            p = media['proc']
            if p and p.poll() is None:
                p.terminate()
            media['proc'] = None
            time.sleep(1)
            continue
        try:
            p = subprocess.Popen(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', MEDIA_PS1],
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                                 creationflags=0x08000000, text=True, encoding='utf-8', errors='replace')
            media['proc'] = p
            started = time.time()
            for line in p.stdout:
                if time.time() - media['lastAsk'] > 120:
                    break
                try:
                    d = json.loads(line)
                except ValueError:
                    continue
                with media['lock']:
                    if 'thumb' in d:
                        raw = d.pop('thumb') or ''
                        try:
                            media['thumb'] = base64.b64decode(raw) if raw else b''
                        except ValueError:
                            media['thumb'] = b''
                        media['thumbType'] = d.pop('thumbType', None) or 'image/png'
                        media['thumbId'] += 1
                    d['at'] = int(time.time() * 1000)
                    media['state'] = d
                media['fails'] = 0
            if p.poll() is None:
                p.terminate()
            if time.time() - started < 10:
                media['fails'] += 1
        except Exception:
            log.exception('media reader')
            media['fails'] += 1
        media['state'] = {'none': True, 'unavailable': media['fails'] >= 3}
        time.sleep(min(60, 3 * max(1, media['fails'])))


def get_media():
    first = media['lastAsk'] == 0
    media['lastAsk'] = time.time()
    if first:
        threading.Thread(target=_media_reader, daemon=True).start()
    with media['lock']:
        d = dict(media['state'])
        if not d.get('none') and not d.get('error'):
            d['appName'] = app_name(d.get('app'))
            d['thumbId'] = media['thumbId'] if media['thumb'] else 0
        d['now'] = int(time.time() * 1000)
    if not d.get('none') and not d.get('error'):
        art = _art_for(d)
        if art:
            d['art'] = art
        # Windows calls our hidden player "Brave", but the user's own Brave shows nothing: say what it is
        if d.get('title') and _from_player(d['title']):
            d['appName'] = 'Background player'
            d['bg'] = True
            d['bgShown'] = bool(PLAYER.shown)
    return d


_bg = {'t': 0.0, 'title': None, 'res': False}


def _from_player(title):
    """True when the song Windows reports is the one in our hidden background player (checked every few seconds)."""
    now = time.time()
    if _bg['title'] == title and now - _bg['t'] < 6:
        return _bg['res']
    res = False
    try:
        if PLAYER.running():
            t = PLAYER._eval("(()=>{const m=navigator.mediaSession&&navigator.mediaSession.metadata;return (m&&m.title)||document.title})()")
            res = _same(t, title)
    except Exception:
        pass
    _bg.update(t=now, title=title, res=res)
    return res


# ---------------------------------------------------------------- sharp cover picture
# Windows hands over only a tiny thumbnail (YouTube in a browser: 150x84), which looks blurry on the
# phone's big screens. Find a sharp copy once per song, in the background, and send its address.
_art = {'key': None, 'url': '', 'busy': False}


def _norm(s):
    return re.sub(r'[^a-z0-9]+', '', (s or '').lower())


def _same(a, b):
    a, b = _norm(a), _norm(b)
    return bool(a and b) and (a in b or b in a)


def _head_ok(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url, method='HEAD', headers={'User-Agent': UA}), timeout=6) as r:
            return r.status == 200
    except Exception:
        return False


def _yt_best(vid):
    """Largest 16:9 thumbnail without black bars that the video has."""
    for name in ('maxresdefault', 'hq720'):
        u = f'https://i.ytimg.com/vi/{vid}/{name}.jpg'
        if _head_ok(u):
            return u
    return f'https://i.ytimg.com/vi/{vid}/mqdefault.jpg'


def _player_art(title):
    """When our background player is the one playing this song, ask its page for the cover."""
    try:
        if not PLAYER.running():
            return ''
        r = PLAYER._eval("(()=>{const m=navigator.mediaSession&&navigator.mediaSession.metadata;"
                         "const a=m?[...(m.artwork||[])].sort((x,y)=>(parseInt(y.sizes)||0)-(parseInt(x.sizes)||0)):[];"
                         "return JSON.stringify({t:(m&&m.title)||document.title,src:a.length?a[0].src:'',href:location.href})})()")
        d = json.loads(r) if isinstance(r, str) else None
        if not d or not _same(d.get('t'), title):
            return ''
        href, src = d.get('href') or '', d.get('src') or ''
        m = re.search(r'i\.ytimg\.com/vi(?:_webp)?/([\w-]{11})/', src)
        if m:                                    # a video: its own thumbnails go up to 1280x720
            return _yt_best(m.group(1))
        if 'googleusercontent.com' in src:       # YouTube Music album art: ask for a bigger square
            return re.sub(r'=w\d+-h\d+', '=w800-h800', src)
        m = re.search(r'[?&]v=([\w-]{11})', href)
        if m and not src:
            return _yt_best(m.group(1))
        return src
    except Exception:
        return ''


def _find_art(title, artist, app):
    url = _player_art(title)
    if url:
        return url
    q = title if not artist or _norm(artist) in _norm(title) else f'{title} {artist}'
    if 'spotify' in (app or '').lower():
        try:
            tracks = [r for r in (search_spotify(q) or []) if r['kind'] == 'track' and r['img']]
            if tracks:
                return tracks[0]['img']
        except Exception:
            pass
    try:
        res = search_youtube(q)
        if res:
            return _yt_best(res[0]['id'])
    except Exception as e:
        log.info('Cover picture lookup failed: %s', e)
    return ''


def _art_for(d):
    title = (d.get('title') or '').strip()
    if not title:
        return ''
    key = (title, d.get('artist') or '')
    if _art['key'] != key and not _art['busy']:
        _art['busy'] = True

        def run():
            try:
                url = _find_art(title, key[1], d.get('app') or '')
            except Exception:
                url = ''
            _art.update(key=key, url=url, busy=False)
        threading.Thread(target=run, daemon=True).start()
    return _art['url'] if _art['key'] == key else ''


# ---------------------------------------------------------------- actions
def browser_path():
    b = str(conf.get('browser') or ('brave' if BRAVE else 'default')).strip()
    if b.lower() == 'brave':
        return BRAVE
    if b.lower() in ('default', ''):
        return None
    return b if os.path.isfile(b) else None


def open_url(url):
    path = browser_path()
    if path:
        subprocess.Popen([path, url], close_fds=True)
    else:
        webbrowser.open(url)


# ---------- Google accounts signed in to the browser links open in (for Quick create on the phone) ----------
# Brave turns Google sign-in off, so the browser keeps no list of accounts. But every Gmail tab is titled
# "Inbox - you@example.com - Gmail", so the browser's own history on this laptop names each account you
# use there. Only those Gmail page titles are read (nothing is decrypted), and only the email addresses
# and when each was last used are sent to your paired phone.
_gacc = {'t': 0, 'v': None}
_BROWSER_DIRS = {'brave': (r'BraveSoftware\Brave-Browser', 'Brave'), 'chrome': (r'Google\Chrome', 'Chrome'),
                 'edge': (r'Microsoft\Edge', 'Edge')}


def _link_browser():
    path = (browser_path() or '').lower()
    if 'brave' in path:
        return 'brave'
    if 'chrome' in path:
        return 'chrome'
    if 'msedge' in path:
        return 'edge'
    if not path:  # the Windows default browser
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice') as k:
                pid = str(winreg.QueryValueEx(k, 'ProgId')[0]).lower()
            for key, word in (('brave', 'brave'), ('chrome', 'chrome'), ('edge', 'msedge')):
                if word in pid:
                    return key
        except OSError:
            pass
    return None


def google_accounts():
    if _gacc['v'] is not None and time.time() - _gacc['t'] < 30:
        return _gacc['v']
    import sqlite3
    import tempfile
    out = {'browser': None, 'accounts': []}
    key = _link_browser()
    if key:
        sub, out['browser'] = _BROWSER_DIRS[key]
        root = os.path.join(os.environ.get('LOCALAPPDATA', ''), sub, 'User Data')
        try:
            with open(os.path.join(root, 'Local State'), encoding='utf-8') as f:
                prof = (json.load(f).get('profile') or {}).get('last_used') or 'Default'
        except (OSError, ValueError):
            prof = 'Default'
        hist = os.path.join(root, prof, 'History')
        if os.path.isfile(hist):
            fd, tmp = tempfile.mkstemp(suffix='.db')
            os.close(fd)
            try:
                shutil.copyfile(hist, tmp)  # the browser keeps the file open: read a copy
                con = sqlite3.connect(tmp)
                try:
                    rows = con.execute("select title, last_visit_time from urls where url like 'https://mail.google.com/%' "
                                       "order by last_visit_time desc limit 3000").fetchall()
                finally:
                    con.close()
                seen = {}
                for title, t in rows:
                    m = re.search(r' - ([\w.+-]+@[\w-]+(?:\.[\w-]+)+) - [^@]*$', title or '')
                    if m:
                        e = m.group(1).lower()
                        if e not in seen:
                            seen[e] = int(t / 1e6 - 11644473600) if t else 0
                out['accounts'] = [{'email': e, 'used': u} for e, u in list(seen.items())[:12]]
            except Exception:
                log.exception('google accounts')
            finally:
                try:
                    os.remove(tmp)
                except OSError:
                    pass
    _gacc.update(t=time.time(), v=out)
    return out


def open_target(target):
    if target.startswith('url:'):
        open_url(target[4:])
        return
    if re.match(r'^[a-z][a-z0-9+.-]*:(?!\\)', target, re.I) and not re.match(r'^[a-z]:', target, re.I):
        os.startfile(target)  # URI like ms-settings:
        return
    if os.path.isdir(target) or os.path.isfile(target):
        os.startfile(target)
        return
    # 'start' finds programs through App Paths and PATH (chrome, code, notepad …)
    subprocess.Popen(['cmd', '/c', 'start', '', target], creationflags=0x08000000, close_fds=True)


def app_table():
    t = dict(DEFAULT_APPS)
    for k, v in (conf.get('apps') or {}).items():
        t[str(k).lower()] = str(v)
    return t


def _later(fn, delay=0.8):
    threading.Timer(delay, fn).start()


# ---------- YouTube in a browser: next / previous fallback ----------
# YouTube (not YouTube Music) often tells Windows it has no next/previous track, so the media keys
# do nothing. Then we briefly focus the browser's YouTube window, send YouTube's own shortcut
# (Shift+N = next video, Alt+Left = back to the previous video) and give focus back.
BROWSER_APPS = ('brave', 'chrome', 'msedge', 'edge', 'firefox', 'opera', 'vivaldi', 'dia', 'arc', 'comet')
_WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
user32.EnumWindows.argtypes = (_WNDENUMPROC, wintypes.LPARAM)
user32.GetWindowTextLengthW.argtypes = (wintypes.HWND,)
user32.GetWindowTextW.argtypes = (wintypes.HWND, wintypes.LPWSTR, ctypes.c_int)
user32.IsWindowVisible.argtypes = (wintypes.HWND,)
user32.IsIconic.argtypes = (wintypes.HWND,)
user32.SetForegroundWindow.argtypes = (wintypes.HWND,)
user32.ShowWindow.argtypes = (wintypes.HWND, ctypes.c_int)
user32.GetForegroundWindow.restype = wintypes.HWND


def _window_title(h):
    n = user32.GetWindowTextLengthW(h)
    if n <= 0:
        return ''
    buf = ctypes.create_unicode_buffer(n + 1)
    user32.GetWindowTextW(h, buf, n + 1)
    return buf.value


def _find_youtube_window(title_hint=''):
    found = []

    def cb(h, _):
        if user32.IsWindowVisible(h):
            t = _window_title(h)
            if 'YouTube' in t and 'YouTube Music' not in t:
                found.append((h, t))
        return True
    user32.EnumWindows(_WNDENUMPROC(cb), 0)
    if not found:
        return None
    hint = (title_hint or '')[:30]
    for h, t in found:  # prefer the window that is showing the playing video
        if hint and hint in t:
            return h
    return found[0][0]


user32.AttachThreadInput.argtypes = (wintypes.DWORD, wintypes.DWORD, wintypes.BOOL)
user32.BringWindowToTop.argtypes = (wintypes.HWND,)


def _hv(h):
    """Window handles arrive as ints or ctypes HWND objects; compare them as plain ints."""
    return int(getattr(h, 'value', h) or 0)


def _pid_of(h):
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(_hv(h), ctypes.byref(pid))
    return pid.value


def _is_front(h):
    """True when window h (or a popup or other window of the same app) is the one receiving key presses."""
    h = _hv(h)
    fg = user32.GetForegroundWindow()
    if not fg or not h:
        return False
    if fg == h:
        return True
    try:
        if user32.GetAncestor(fg, 3) == h or user32.GetWindow(fg, 4) == h:   # root owner / owner
            return True
        # a menu, dropdown or side panel of the same app took the focus straight after: that app is in front
        return _pid_of(fg) == _pid_of(h) and _class_name(fg) not in SHELL_CLASSES
    except Exception:
        return False


user32.SwitchToThisWindow.argtypes = (wintypes.HWND, wintypes.BOOL)


def _locked():
    """The lock screen is up (or the screen is on the secure desktop): no window can come forward."""
    fg = user32.GetForegroundWindow()
    if fg and _window_exe(fg).lower() == 'lockapp.exe':
        return True
    d = user32.OpenInputDesktop(0, False, 0x0100)   # DESKTOP_SWITCHDESKTOP
    if not d:
        return True
    user32.CloseDesktop(d)
    return False


def _focus(h):
    """Bring window h to the front. Returns True only if it really is in front, so callers never
    type into some other app by mistake."""
    h = _hv(h)
    if not h or not user32.IsWindow(h):
        return False
    for attempt in range(3):
        # Windows only lets the foreground app hand over focus; Alt held down while switching unlocks it
        # (an unused key, 0xE8, goes in between so the Alt never opens an app's menu)
        alt = False
        try:
            _send([_key_input(0x12)])
            alt = True
        except RuntimeError:
            pass                               # input blocked (admin window / lock screen): try the other ways
        user32.SetForegroundWindow(h)
        if alt:
            try:
                _send([_key_input(0xE8), _key_input(0xE8, True), _key_input(0x12, True)])
            except RuntimeError:
                try:
                    _send([_key_input(0x12, True)])   # never leave Alt held down
                except RuntimeError:
                    pass
        time.sleep(0.08)
        if _is_front(h):
            return True
        # the way Alt+Tab does it
        user32.SwitchToThisWindow(h, True)
        time.sleep(0.15)
        if _is_front(h):
            return True
        # stronger: join the input queue of the window that has focus now, then hand it over
        fg = user32.GetForegroundWindow()
        me = ctypes.windll.kernel32.GetCurrentThreadId()
        other = user32.GetWindowThreadProcessId(fg, None) if fg else 0
        if other and other != me:
            user32.AttachThreadInput(me, other, True)
            try:
                user32.BringWindowToTop(h)
                user32.SetForegroundWindow(h)
            finally:
                user32.AttachThreadInput(me, other, False)
        time.sleep(0.12)
        if _is_front(h):
            return True
        if attempt == 1:
            # last resort Windows always allows: minimize it and restore it, which brings it up active
            user32.ShowWindow(h, 6)    # SW_MINIMIZE
            time.sleep(0.05)
            user32.ShowWindow(h, 9)    # SW_RESTORE
            time.sleep(0.25)
            if _is_front(h):
                return True
    fg = user32.GetForegroundWindow()
    log.warning('Could not bring window "%s" to the front; not sending keys (in front: %s "%s" %s, locked=%s)',
                _window_title(h)[:50], _window_exe(fg) if fg else '-', _window_title(fg)[:40] if fg else '',
                _class_name(fg) if fg else '', _locked())
    return False


def _keys_to(h, fn):
    """Run fn (which sends key presses) only while h is in front."""
    if not _is_front(h) and not _focus(h):
        return False
    fn()
    return True


def _web_focus(h):
    """If the typing cursor is in the browser's address bar or a search box, put focus back on the page."""
    try:
        out = PSW.call(f'web-focus {int(h)}', 5)
    except Exception as e:
        out = f'ERR {e}'
    if not out.startswith('ok'):
        log.info('skip: page focus %s', out[:120])


def youtube_skip(direction, title='', pos=None):
    """Next: YouTube's Shift+N. Previous: restart the song when it is past 5 s (like any music player),
    otherwise go back to the video before it."""
    h = _find_youtube_window(title)
    if not h:
        return False
    prev_fg = user32.GetForegroundWindow()
    was_min = bool(user32.IsIconic(h))
    if was_min:
        user32.ShowWindow(h, 9)  # SW_RESTORE
    if not _focus(h):
        if was_min:
            user32.ShowWindow(h, 6)
        return False
    time.sleep(0.25)
    _web_focus(h)
    restart = direction != 'next' and pos is not None and pos > 5
    if direction == 'next':
        keys = [KEYS['shift'], KEYS['n']]
    elif restart:
        keys = [KEYS['0']]               # YouTube: 0 jumps to the start of the video
    else:
        keys = [KEYS['alt'], KEYS['left']]
    _keys_to(h, lambda: press_combo(keys))
    time.sleep(0.3)
    if was_min:
        user32.ShowWindow(h, 6)  # SW_MINIMIZE again
    elif prev_fg and prev_fg != h:
        _focus(prev_fg)
    return 'restart' if restart else True


def _find_player_tab_window(title_hint=''):
    """A browser window whose active tab is YouTube / YouTube Music (where music already plays)."""
    found = []

    def cb(h, _):
        if user32.IsWindowVisible(h):
            t = _window_title(h)
            if 'YouTube' in t:
                found.append((h, t))
        return True
    user32.EnumWindows(_WNDENUMPROC(cb), 0)
    if not found:
        return None
    hint = (title_hint or '')[:30]
    for h, t in found:
        if hint and hint in t:
            return h
    for h, t in found:
        if 'YouTube Music' in t:
            return h
    return found[0][0]


user32.GetWindow.restype = wintypes.HWND
user32.GetWindow.argtypes = (wintypes.HWND, wintypes.UINT)


def _leave_dialog(owner):
    """The open 'Leave site?' / 'Reload site?' box of this browser window, if any."""
    found = []

    def cb(h, _):
        if user32.IsWindowVisible(h) and _window_title(h) in ('Leave site?', 'Reload site?') \
                and user32.GetWindow(h, 4) == owner:  # GW_OWNER
            found.append(h)
        return True
    user32.EnumWindows(_WNDENUMPROC(cb), 0)
    return found[0] if found else None


def accept_leave_dialog(owner, wait=2.5):
    """YouTube sometimes asks 'Leave site? Changes you made may not be saved.' when the tab moves to
    a new page. Leave is the box's default button, so focus the box and press Enter."""
    end = time.time() + wait
    while time.time() < end:
        d = _leave_dialog(owner)
        if d:
            if _focus(d):
                time.sleep(0.12)
                if _keys_to(d, lambda: press_combo([KEYS['enter']])):
                    log.info('Answered "Leave site?" for the music tab')
                    return True
            time.sleep(0.2)
            continue
        time.sleep(0.12)
    return False


def _norm_words(t):
    t = re.sub(r'[\(\[][^\)\]]*[\)\]]', ' ', str(t or '').lower())
    return [w for w in re.split(r'[^\w]+', t) if w and w not in ('youtube', 'music', 'brave', 'official', 'video', 'audio', 'lyrics', 'lyrical')]


def _wait_tab_changed(h, before, title, wait=12.0):
    """True once the music tab shows a new page (its window title changes to a real page title),
    or already shows the song that was asked for."""
    want = _norm_words(_song_short(title))
    end = time.time() + wait
    while time.time() < end:
        if not user32.IsWindow(h):
            return False
        if _leave_dialog(h):              # asked again (or late): answer it
            accept_leave_dialog(h, wait=0.5)
        t = _window_title(h)
        if want and all(w in _norm_words(t) for w in want):
            return True                   # the song is showing (also when it was picked again)
        page = re.sub(r'\s+-\s+(Brave|Google Chrome|Microsoft\u200b? Edge|Opera|Vivaldi)$', '', t)
        if page and t != before and not re.match(r'(?i)^(youtube music|youtube|music\.youtube\.com|www\.youtube\.com|new tab|loading)', page):
            return True
        time.sleep(0.25)
    return False


def _song_short(title):
    t = re.sub(r'[\(\[][^\)\]]*[\)\]]', ' ', str(title or ''))
    t = re.split(r'\s*[|•]\s*', t)[0]
    return re.sub(r'\s+', ' ', t).strip(' -–—:')


def play_in_same_tab(url, title='', artist=''):
    """Play the exact YouTube / YouTube Music link in the tab that is already playing music.
    1. type the link into that tab's address bar (the song you picked, never a look-alike);
    2. if YouTube asks "Leave site?", press Leave;
    3. if the tab still didn't move to the new song, close that tab and open the song in a new one,
       so two songs never play at the same time."""
    with media['lock']:
        st = dict(media['state'])
    h = _find_player_tab_window(st.get('title', ''))
    if h:
        prev_fg = user32.GetForegroundWindow()
        was_min = bool(user32.IsIconic(h))
        if was_min:
            user32.ShowWindow(h, 9)
        before = _window_title(h)
        if not _focus(h):
            # can't safely type into the browser: pause the old song, open the new one in a new tab
            if was_min:
                user32.ShowWindow(h, 6)
            if st.get('status') == 'Playing':
                press_combo([KEYS['playpause']])
                time.sleep(0.2)
            open_url(url)
            return 'Opened on laptop (old song paused)'
        time.sleep(0.25)

        def go():
            press_combo([KEYS['ctrl'], KEYS['l']])      # address bar of the active tab
            time.sleep(0.15)
            if not _is_front(h):
                raise RuntimeError('focus moved')
            type_text(url)
            press_combo([KEYS['delete']])               # drop any inline autocomplete
            press_combo([KEYS['enter']])
        try:
            typed = _keys_to(h, go)
        except RuntimeError:
            typed = False
        if typed:
            accept_leave_dialog(h)
        how = 'Playing in the same YouTube tab'
        if not typed or not _wait_tab_changed(h, before, title):
            log.info('Music tab did not change song; closing it and opening a new tab')
            if _leave_dialog(h):
                accept_leave_dialog(h, wait=1)
            closed = _keys_to(h, lambda: (press_combo([KEYS['esc']]), press_combo([KEYS['ctrl'], KEYS['w']])))
            if closed:
                accept_leave_dialog(h, wait=2.5)
                time.sleep(0.6)
            elif st.get('status') == 'Playing':
                press_combo([KEYS['playpause']])         # couldn't close it: at least stop it
            open_url(url)
            how = 'Closed the old tab and opened the song in a new one' if closed else 'Opened on laptop (old song paused)'
            was_min = False
            prev_fg = None
        time.sleep(0.3)
        if was_min:
            user32.ShowWindow(h, 6)
        elif prev_fg and prev_fg != h:
            _focus(prev_fg)
        return how
    # music playing in a browser tab we can't see (not the active tab): pause it so two songs don't overlap
    app = str(st.get('app') or '').lower()
    if st.get('status') == 'Playing' and any(b in app for b in BROWSER_APPS):
        press_combo([KEYS['playpause']])
        time.sleep(0.2)
    open_url(url)
    return 'Opened on laptop'


# ---------- close the window in front ----------
user32.GetAncestor.restype = wintypes.HWND
user32.GetAncestor.argtypes = (wintypes.HWND, wintypes.UINT)
user32.GetClassNameW.argtypes = (wintypes.HWND, wintypes.LPWSTR, ctypes.c_int)
user32.GetWindowThreadProcessId.argtypes = (wintypes.HWND, ctypes.POINTER(wintypes.DWORD))
user32.IsWindow.argtypes = (wintypes.HWND,)
user32.PostMessageW.argtypes = (wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)
SHELL_CLASSES = {'Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'Windows.UI.Core.CoreWindow',
                 'NotifyIconOverflowWindow', 'TopLevelWindowForOverflowXamlIsland', 'XamlExplorerHostIslandWindow'}


def _class_name(h):
    b = ctypes.create_unicode_buffer(256)
    user32.GetClassNameW(h, b, 256)
    return b.value


def _is_elevated(h):
    """True when the window belongs to an 'administrator' app (Task Manager, installers...)."""
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(h, ctypes.byref(pid))
    k32 = ctypes.windll.kernel32
    hp = k32.OpenProcess(0x1000, False, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not hp:
        return True  # can't even look at it: treat as protected
    try:
        tok = wintypes.HANDLE()
        if not ctypes.windll.advapi32.OpenProcessToken(hp, 0x0008, ctypes.byref(tok)):
            return True
        try:
            elev = wintypes.DWORD()
            n = wintypes.DWORD()
            ctypes.windll.advapi32.GetTokenInformation(tok, 20, ctypes.byref(elev), 4, ctypes.byref(n))  # TokenElevation
            return bool(elev.value)
        finally:
            k32.CloseHandle(tok)
    finally:
        k32.CloseHandle(hp)


def _me_elevated():
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


# ---------- which app is in front (the phone shows buttons made for it) ----------
user32.EnumChildWindows.argtypes = (wintypes.HWND, _WNDENUMPROC, wintypes.LPARAM)
user32.IsZoomed.argtypes = (wintypes.HWND,)


def _proc_exe(pid, full=False):
    k32 = ctypes.windll.kernel32
    hp = k32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not hp:
        return ''
    try:
        buf = ctypes.create_unicode_buffer(520)
        n = wintypes.DWORD(520)
        if k32.QueryFullProcessImageNameW(hp, 0, buf, ctypes.byref(n)):
            return buf.value if full else os.path.basename(buf.value)
        return ''
    finally:
        k32.CloseHandle(hp)


def _window_exe(root):
    """exe name of a top-level window; Store apps (Camera, Photos...) are looked up inside their frame window."""
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(root, ctypes.byref(pid))
    exe = _proc_exe(pid.value)
    if exe.lower() == 'applicationframehost.exe':
        inner = []

        def cb(c, _):
            p = wintypes.DWORD()
            user32.GetWindowThreadProcessId(c, ctypes.byref(p))
            if p.value and p.value != pid.value:
                inner.append(p.value)
                return False
            return True
        user32.EnumChildWindows(root, _WNDENUMPROC(cb), 0)
        if inner:
            exe = _proc_exe(inner[0]) or exe
    return exe


user32.GetWindow.argtypes = (wintypes.HWND, wintypes.UINT)
user32.GetWindow.restype = wintypes.HWND
user32.GetWindowLongPtrW.argtypes = (wintypes.HWND, ctypes.c_int)
user32.GetWindowLongPtrW.restype = ctypes.c_ssize_t
HIDDEN_EXES = {'textinputhost.exe', 'shellexperiencehost.exe', 'searchhost.exe', 'startmenuexperiencehost.exe',
               'lockapp.exe', 'applicationframehost.exe', 'systemsettingsbroker.exe', 'pythonw.exe', 'python.exe'}
_win_seen = {}   # hwnd -> first time seen, so the phone's pages keep a steady order


def _cloaked(h):
    v = wintypes.DWORD()
    try:
        ctypes.windll.dwmapi.DwmGetWindowAttribute(h, 14, ctypes.byref(v), 4)   # DWMWA_CLOAKED
    except Exception:
        return False
    return bool(v.value)


def open_windows(limit=16):
    """App windows you could Alt+Tab to: [{'id', 'exe', 'title'}], oldest first."""
    found = []

    def cb(h, _):
        try:
            if not user32.IsWindowVisible(h) or user32.GetWindow(h, 4):       # hidden / owned by another window
                return True
            ex = user32.GetWindowLongPtrW(h, -20)
            if ex & 0x80 and not ex & 0x40000:                                 # tool window (our hidden player too)
                return True
            title = _window_title(h)
            if not title or _class_name(h) in SHELL_CLASSES or _cloaked(h):
                return True
            exe = _window_exe(h)
            if not exe or exe.lower() in HIDDEN_EXES:
                return True
            found.append({'id': int(h), 'exe': exe, 'title': title[:120], 'min': bool(user32.IsIconic(h))})
        except Exception:
            pass
        return True
    user32.EnumWindows(_WNDENUMPROC(cb), 0)
    now = time.time()
    for w in found:
        _win_seen.setdefault(w['id'], now)
    for h in [h for h in _win_seen if h not in {w['id'] for w in found}]:
        _win_seen.pop(h, None)
    found.sort(key=lambda w: _win_seen[w['id']])
    for w in found:
        a = _ai.get(w['id'])
        if a and a.get('state'):
            w['ai'] = a['state']
        if w['id'] in _wait:
            w['ai'] = 'wait'                   # an AI app asking for you beats working / done
    return found[:limit]


def _app_wins(exe):
    exe = str(exe or '').strip().lower()
    if not exe:
        raise ValueError('No app given')
    if not exe.endswith('.exe'):
        exe += '.exe'
    return exe, [w for w in open_windows(64) if w['exe'].lower() == exe]


def close_app(exe):
    """Close every window of one app, like clicking each X (a shortcut step)."""
    exe, ws = _app_wins(exe)
    name = exe[:-4]
    if not ws:
        return f'{name} is not open'
    for w in ws:
        if _is_elevated(w['id']) and not _me_elevated():
            continue
        user32.PostMessageW(w['id'], 0x0112, 0xF060, 0)   # WM_SYSCOMMAND / SC_CLOSE
    log.info('Closed %d window(s) of %s', len(ws), exe)
    return f'Closed {name}' if len(ws) == 1 else f'Closed {len(ws)} {name} windows'


def show_app(exe):
    """Bring the newest window of one app to the front (a shortcut step)."""
    exe, ws = _app_wins(exe)
    if not ws:
        raise ValueError(f'{exe[:-4]} is not open')
    focus_window(ws[-1]['id'])
    return 'ok'


_focus_lock = threading.Lock()


def focus_window(hwnd):
    """Bring one of the listed app windows to the front (the phone picked it). Quick repeated taps take
    turns: two switches at once would undo each other's Alt key and focus hand-over."""
    with _focus_lock:
        return _focus_window(hwnd)


def _focus_window(hwnd):
    if not any(w['id'] == hwnd for w in open_windows(40)):
        raise ValueError('That window is no longer open')
    h = int(hwnd)
    if user32.IsIconic(h):
        user32.ShowWindow(h, 9)        # SW_RESTORE
    if not _focus(h):
        if _locked():
            raise RuntimeError('The laptop is locked. Unlock it to switch windows')
        raise RuntimeError("Windows didn't let the app come to the front. Try again")
    _front['t'] = 0
    return 'ok'


# ---------- small live previews of open windows (for the phone's window switcher) ----------
gdi32 = ctypes.windll.gdi32
for _n, _a, _r in (('CreateCompatibleDC', (wintypes.HDC,), wintypes.HDC),
                   ('CreateCompatibleBitmap', (wintypes.HDC, ctypes.c_int, ctypes.c_int), wintypes.HBITMAP),
                   ('SelectObject', (wintypes.HDC, wintypes.HGDIOBJ), wintypes.HGDIOBJ),
                   ('DeleteObject', (wintypes.HGDIOBJ,), wintypes.BOOL),
                   ('DeleteDC', (wintypes.HDC,), wintypes.BOOL),
                   ('SetStretchBltMode', (wintypes.HDC, ctypes.c_int), ctypes.c_int),
                   ('SetBrushOrgEx', (wintypes.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_void_p), wintypes.BOOL),
                   ('StretchBlt', (wintypes.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.HDC,
                                   ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.DWORD), wintypes.BOOL),
                   ('CreateDIBSection', (wintypes.HDC, ctypes.c_void_p, wintypes.UINT, ctypes.POINTER(ctypes.c_void_p),
                                         wintypes.HANDLE, wintypes.DWORD), wintypes.HBITMAP)):
    getattr(gdi32, _n).argtypes, getattr(gdi32, _n).restype = _a, _r
user32.GetDC.argtypes, user32.GetDC.restype = (wintypes.HWND,), wintypes.HDC
user32.ReleaseDC.argtypes = (wintypes.HWND, wintypes.HDC)
user32.PrintWindow.argtypes, user32.PrintWindow.restype = (wintypes.HWND, wintypes.HDC, wintypes.UINT), wintypes.BOOL
user32.GetWindowRect.argtypes = (wintypes.HWND, ctypes.POINTER(wintypes.RECT))
try:
    user32.SetThreadDpiAwarenessContext.argtypes, user32.SetThreadDpiAwarenessContext.restype = (ctypes.c_void_p,), ctypes.c_void_p
except AttributeError:
    pass


class _BMIH(ctypes.Structure):
    _fields_ = [('biSize', wintypes.DWORD), ('biWidth', ctypes.c_long), ('biHeight', ctypes.c_long),
                ('biPlanes', wintypes.WORD), ('biBitCount', wintypes.WORD), ('biCompression', wintypes.DWORD),
                ('biSizeImage', wintypes.DWORD), ('biXPelsPerMeter', ctypes.c_long), ('biYPelsPerMeter', ctypes.c_long),
                ('biClrUsed', wintypes.DWORD), ('biClrImportant', wintypes.DWORD)]


def _png(w, h, bgra):
    import struct
    import zlib
    rgb = bytearray(w * h * 3)
    rgb[0::3], rgb[1::3], rgb[2::3] = bgra[2::4], bgra[1::4], bgra[0::4]
    st = w * 3
    raw = b''.join(b'\x00' + bytes(rgb[y * st:(y + 1) * st]) for y in range(h))

    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b''))


def _capture(h, max_w=320):
    """A small PNG of window h, drawn by the window itself (works when it is covered by other windows)."""
    g = _grab(h, max_w)
    if not g:
        return None
    tw, th, data = g
    if max(data[0::4 * 37]) < 10 and max(data[1::4 * 37]) < 10:   # all black: the app didn't draw itself
        return None
    return _png(tw, th, data)


def _grab(h, max_w):
    """(width, height, BGRA bytes) of window h scaled down to max_w wide, or None."""
    old_ctx = None
    try:
        old_ctx = user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))   # real pixels, not scaled ones
    except Exception:
        pass
    try:
        r = wintypes.RECT()
        if not user32.GetWindowRect(h, ctypes.byref(r)):
            return None
        fr = wintypes.RECT()   # the visible frame, without the invisible resize border
        if ctypes.windll.dwmapi.DwmGetWindowAttribute(wintypes.HWND(h), 9, ctypes.byref(fr), ctypes.sizeof(fr)) != 0:
            fr = r
        W, H = r.right - r.left, r.bottom - r.top
        ox, oy = max(0, fr.left - r.left), max(0, fr.top - r.top)
        sw, sh = min(W - ox, fr.right - fr.left), min(H - oy, fr.bottom - fr.top)
        if sw < 40 or sh < 40:
            return None
        tw = min(max_w, sw)
        th = max(1, round(sh * tw / sw))
        scr = user32.GetDC(None)
        big = gdi32.CreateCompatibleDC(scr)
        bmp = gdi32.CreateCompatibleBitmap(scr, W, H)
        o1 = gdi32.SelectObject(big, bmp)
        small = gdi32.CreateCompatibleDC(scr)
        bi = _BMIH(biSize=ctypes.sizeof(_BMIH), biWidth=tw, biHeight=-th, biPlanes=1, biBitCount=32, biCompression=0)
        bits = ctypes.c_void_p()
        dib = gdi32.CreateDIBSection(small, ctypes.byref(bi), 0, ctypes.byref(bits), None, 0)
        o2 = gdi32.SelectObject(small, dib)
        try:
            if not user32.PrintWindow(h, big, 2):          # PW_RENDERFULLCONTENT: browsers and modern apps too
                return None
            gdi32.SetStretchBltMode(small, 4)              # HALFTONE: smooth downscale
            gdi32.SetBrushOrgEx(small, 0, 0, None)
            gdi32.StretchBlt(small, 0, 0, tw, th, big, ox, oy, sw, sh, 0x00CC0020)
            data = ctypes.string_at(bits, tw * th * 4)
        finally:
            gdi32.SelectObject(small, o2); gdi32.DeleteObject(dib); gdi32.DeleteDC(small)
            gdi32.SelectObject(big, o1); gdi32.DeleteObject(bmp); gdi32.DeleteDC(big)
            user32.ReleaseDC(None, scr)
        return tw, th, data
    finally:
        if old_ctx:
            try:
                user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(old_ctx))
            except Exception:
                pass


# ---------- "AI is done" light ----------
# No AI app tells Windows when its answer is finished, but its window shows it: while it writes, the
# window keeps changing; when it is done, it goes still. Every few seconds (only while a phone is
# watching) each AI window is drawn tiny and compared with the last picture.
AI_EXES = ('claude.exe', 'chatgpt.exe', 'cursor.exe', 'windsurf.exe', 'perplexity.exe', 'copilot.exe', 'kiro.exe', 'trae.exe')
AI_TITLE = re.compile(r'ChatGPT|Claude|Gemini|Copilot|Perplexity|DeepSeek|Grok|NotebookLM|Meta AI|Mistral|Le Chat|Antigravity', re.I)
_ai = {}


def _is_ai(w):
    exe = w['exe'].lower()
    if exe in AI_EXES or exe.startswith('antigravity'):
        return True
    return exe.replace('.exe', '') in BROWSER_APPS and bool(AI_TITLE.search(w['title']))


def _user_busy(seconds=4):
    class LII(ctypes.Structure):
        _fields_ = [('cbSize', wintypes.UINT), ('dwTime', wintypes.DWORD)]
    li = LII(ctypes.sizeof(LII), 0)
    if not user32.GetLastInputInfo(ctypes.byref(li)):
        return False
    return (ctypes.windll.kernel32.GetTickCount() - li.dwTime) / 1000 < seconds


def _ai_watcher():
    last_front = None
    while True:
        time.sleep(2.5)
        try:
            if time.time() - media['lastAsk'] > 90:   # nobody is looking: rest
                continue
            wins = [w for w in open_windows(40) if _is_ai(w)]
            live = {w['id'] for w in wins}
            for k in [k for k in _ai if k not in live]:
                _ai.pop(k, None)
            fg = user32.GetForegroundWindow() or 0
            busy = _user_busy()
            now = time.time()
            for w in wins:
                h = w['id']
                a = _ai.setdefault(h, {'prev': None, 'hist': [], 'state': None, 'work': 0.0, 'done': 0.0})
                if a['state'] == 'done' and ((h == fg and last_front != h) or now - a['done'] > 1200):
                    a['state'] = None                  # you went and looked at it (or it's been 20 min)
                if w.get('min'):
                    continue                           # minimized windows don't draw
                g = _grab(h, 64)
                if not g:
                    continue
                tw, th, data = g
                gray = bytes((data[i] + 2 * data[i + 1] + data[i + 2]) >> 2 for i in range(0, len(data), 4))
                prev, a['prev'] = a['prev'], gray
                if not prev or len(prev) != len(gray):
                    continue
                diff = sum(1 for x, y in zip(prev, gray) if abs(x - y) > 20)
                changed = diff > max(6, len(gray) * 0.003)
                if h == fg and busy:
                    changed = False                    # that's you working in it, not the AI
                a['hist'] = (a['hist'] + [changed])[-4:]
                recent = a['hist'][-3:]
                if a['state'] != 'working' and len(recent) == 3 and sum(recent) >= 2:
                    a['state'], a['work'] = 'working', now
                elif a['state'] == 'working' and len(recent) == 3 and not any(recent):
                    if now - a['work'] >= 8:
                        a['state'], a['done'] = 'done', now
                        log.info('AI done: %s', w['title'][:60])
                    else:
                        a['state'] = None
            last_front = fg
        except Exception:
            log.exception('ai watcher')
            time.sleep(10)


# ---------- events for the phone: downloads, notifications, calls, "needs you" ----------
_wait = {}                 # window id -> time an AI app started waiting for you
_flash = {}                # window id -> time it flashed its taskbar button
NEED_RE = re.compile(r'permission|approve|approval|allow|confirm|waiting for (you|your)|needs? (your|you)|input (needed|required)|'
                     r'requires? (your )?(attention|input)|action required|your turn|review', re.I)


def _shell_hook():
    """Windows tells this hidden window when an app flashes its taskbar button (it wants you) and when
    a window is activated (you looked at it)."""
    WNDPROC = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)

    class WNDCLASSW(ctypes.Structure):
        _fields_ = [('style', wintypes.UINT), ('lpfnWndProc', WNDPROC), ('cbClsExtra', ctypes.c_int), ('cbWndExtra', ctypes.c_int),
                    ('hInstance', wintypes.HINSTANCE), ('hIcon', wintypes.HICON), ('hCursor', wintypes.HANDLE),
                    ('hbrBackground', wintypes.HBRUSH), ('lpszMenuName', wintypes.LPCWSTR), ('lpszClassName', wintypes.LPCWSTR)]
    user32.DefWindowProcW.argtypes = (wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)
    user32.DefWindowProcW.restype = ctypes.c_ssize_t
    user32.CreateWindowExW.argtypes = (wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD, ctypes.c_int, ctypes.c_int,
                                       ctypes.c_int, ctypes.c_int, wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, wintypes.LPVOID)
    user32.CreateWindowExW.restype = wintypes.HWND
    user32.RegisterShellHookWindow.argtypes = (wintypes.HWND,)
    msg_id = user32.RegisterWindowMessageW('SHELLHOOK')

    def proc(h, m, wp, lp):
        if m == msg_id:
            if wp == 0x8006 and lp:            # HSHELL_FLASH
                _flash[int(lp)] = time.time()
            elif wp in (4, 0x8004) and lp:     # HSHELL_WINDOWACTIVATED / RUDEAPPACTIVATED
                _flash.pop(int(lp), None)
                _wait.pop(int(lp), None)
            return 0
        return user32.DefWindowProcW(h, m, wp, lp)
    cb = WNDPROC(proc)
    _shell_hook.cb = cb                        # keep it alive
    hinst = ctypes.windll.kernel32.GetModuleHandleW(None)
    wc = WNDCLASSW(lpfnWndProc=cb, hInstance=hinst, lpszClassName='MiniGadgetShellHook')
    user32.RegisterClassW(ctypes.byref(wc))
    hwnd = user32.CreateWindowExW(0, 'MiniGadgetShellHook', 'Mini Gadget', 0, 0, 0, 0, 0, None, None, hinst, None)
    if not hwnd or not user32.RegisterShellHookWindow(hwnd):
        log.warning('Shell hook not available (taskbar flashes will not be seen)')
        return
    msg = wintypes.MSG()
    while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
        user32.TranslateMessage(ctypes.byref(msg))
        user32.DispatchMessageW(ctypes.byref(msg))


# notifications: Windows keeps every toast in a small database we can read
NOTIF_DB = os.path.expandvars(r'%LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db')
NOTIF_APPS = {'whatsapp': 'WhatsApp', 'teams': 'Teams', 'outlook': 'Outlook', 'olk': 'Outlook', 'yourphone': 'Phone Link',
             'screensketch': 'Snipping Tool', 'brave': 'Brave', 'chrome': 'Chrome', 'msedge': 'Edge', 'edge': 'Edge',
             'firefox': 'Firefox', 'slack': 'Slack', 'discord': 'Discord', 'telegram': 'Telegram', 'spotify': 'Spotify',
             'antigravity': 'Antigravity', 'claude': 'Claude', 'chatgpt': 'ChatGPT', 'zoom': 'Zoom', 'dia': 'Dia',
             'windowsstore': 'Microsoft Store', 'securitycenter': 'Windows Security', 'explorer': 'Windows'}
_notifs = {'last': None, 'items': []}


def _app_label(primary):
    low = primary.lower()
    for k, v in NOTIF_APPS.items():
        if k in low:
            return v, k
    base = re.sub(r'_[a-z0-9]{10,}$', '', primary.split('!')[0])
    base = base.split('.')[-1] if '.' in base else base
    return (base[:24] or 'App'), base.lower()


def _poll_notifs():
    import sqlite3
    import xml.etree.ElementTree as ET
    if not os.path.exists(NOTIF_DB):
        return
    con = sqlite3.connect(f'file:{NOTIF_DB}?mode=ro', uri=True, timeout=2)
    try:
        if _notifs['last'] is None:            # start from now: no backlog of old notifications
            _notifs['last'] = con.execute('select coalesce(max(Id), 0) from Notification').fetchone()[0]
            return
        rows = con.execute("select n.Id, n.ArrivalTime, h.PrimaryId, n.Payload from Notification n join NotificationHandler h "
                           "on h.RecordId = n.HandlerId where n.Type = 'toast' and n.Id > ? order by n.Id", (_notifs['last'],)).fetchall()
    finally:
        con.close()
    for nid, at, primary, payload in rows:
        _notifs['last'] = max(_notifs['last'], nid)
        try:
            xml = payload.decode('utf-8', 'replace') if isinstance(payload, bytes) else str(payload)
            root = ET.fromstring(xml)
            texts = [t.text.strip() for t in root.iter('text') if t.text and t.text.strip() and t.get('placement') != 'attribution']
            site = next((t.text.strip() for t in root.iter('text') if t.get('placement') == 'attribution' and t.text), '')
        except Exception:
            continue
        if not texts:
            continue
        app, key = _app_label(primary)
        item = {'id': nid, 'app': app, 'key': key, 'site': site[:60], 'title': texts[0][:120], 'body': ' '.join(texts[1:3])[:240],
                't': int(at / 10000 - 11644473600000) if at else int(time.time() * 1000)}
        _notifs['items'] = (_notifs['items'] + [item])[-30:]
        # an AI app asking for something: amber "needs you" light on its windows
        if NEED_RE.search(item['title'] + ' ' + item['body']):
            for w in open_windows(40):
                if _is_ai(w) and (key in w['exe'].lower() or w['exe'].lower().split('.')[0].split(' ')[0] in primary.lower()):
                    _wait[w['id']] = time.time()


# downloads: a new file that stopped growing in the Downloads folder
_dl = {'dir': None, 'seen': None, 'pending': {}, 'items': [], 'n': 0}
TEMP_EXT = ('.crdownload', '.part', '.partial', '.tmp', '.opdownload', '.download', '.!ut')


def _poll_downloads():
    if not _dl['dir']:
        _dl['dir'] = _known_folder('374DE290-123F-4565-9164-39C4925E467B') or os.path.join(os.path.expanduser('~'), 'Downloads')
    try:
        files = {e.name: e.stat().st_size for e in os.scandir(_dl['dir']) if e.is_file()}
    except OSError:
        return
    if _dl['seen'] is None:
        _dl['seen'] = set(files)
        return
    _dl['seen'] &= set(files)
    for name, size in files.items():
        if name in _dl['seen'] or name.lower().endswith(TEMP_EXT) or name.startswith(('~$', '.')) or name.lower() == 'desktop.ini':
            continue
        if size > 0 and _dl['pending'].get(name) == size:      # same size twice in a row: finished
            _dl['seen'].add(name)
            _dl['pending'].pop(name, None)
            _dl['n'] += 1
            _dl['items'] = (_dl['items'] + [{'id': _dl['n'], 'name': name, 'size': size, 't': int(time.time() * 1000)}])[-10:]
            log.info('Download finished: %s', name[:60])
        else:
            _dl['pending'][name] = size


def download_action(op, did):
    it = next((x for x in _dl['items'] if x['id'] == did), None)
    if not it:
        raise ValueError('That download is no longer listed')
    path = os.path.join(_dl['dir'], it['name'])
    if op == 'dismiss':
        _dl['items'] = [x for x in _dl['items'] if x['id'] != did]
        return 'ok'
    if not os.path.isfile(path):
        raise ValueError('The file has been moved or deleted')
    risky = it['name'].lower().endswith(('.exe', '.msi', '.bat', '.cmd', '.ps1', '.vbs', '.js', '.jse', '.wsf', '.scr', '.com', '.lnk', '.reg'))
    if op == 'folder' or risky:                # programs are never started from the phone: show them instead
        subprocess.Popen(['explorer.exe', '/select,', path])
        return 'Shown in its folder' if risky and op != 'folder' else 'ok'
    os.startfile(path)
    return 'Opened on the laptop'


# calls: which apps are using the microphone / camera right now (Windows records it for the privacy icon)
def _devices_in_use(cap):
    base = rf'Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\{cap}'
    live = []
    for sub in ('', '\\NonPackaged'):
        try:
            k = winreg.OpenKey(winreg.HKEY_CURRENT_USER, base + sub)
        except OSError:
            continue
        i = 0
        while True:
            try:
                name = winreg.EnumKey(k, i)
            except OSError:
                break
            i += 1
            if name == 'NonPackaged':
                continue
            try:
                stop, _ = winreg.QueryValueEx(winreg.OpenKey(k, name), 'LastUsedTimeStop')
            except OSError:
                continue
            if stop == 0:
                live.append(name.split('#')[-1].lower())
    return live


MEET_KINDS = (('meet', None, re.compile(r'\bMeet\b|Google Meet')), ('zoom', 'zoom', re.compile(r'Zoom|Meeting', re.I)),
              ('teams', 'teams', re.compile(r'Teams', re.I)))
_call = {'v': None, 't': 0.0}


def call_status():
    if time.time() - _call['t'] < 2:
        return _call['v']
    mic, cam = _devices_in_use('microphone'), _devices_in_use('webcam')
    v = None
    if mic or cam:
        wins = open_windows(40)
        win, kind = None, 'other'
        for k, exe_key, title_re in MEET_KINDS:
            for w in wins:
                exe = w['exe'].lower()
                if (exe_key and exe_key in exe) or (not exe_key and exe.replace('.exe', '') in BROWSER_APPS and title_re.search(w['title'])):
                    win, kind = w, k
                    break
            if win:
                break
        if not win:   # some other app on the mic: the window of that app, if it has one
            for w in wins:
                if any(w['exe'].lower() in a or a.startswith(w['exe'].lower().replace('.exe', '')) for a in mic + cam):
                    win = w
                    break
        try:
            muted = mic_muted()
        except Exception:
            muted = None
        v = {'on': True, 'kind': kind, 'win': win['id'] if win else None, 'title': (win['title'] if win else '')[:80],
             'mic': bool(mic), 'cam': bool(cam), 'micMuted': muted}
    _call.update(v=v, t=time.time())
    return v


def events_status():
    now = int(time.time() * 1000)
    return {'downloads': [d for d in _dl['items'] if now - d['t'] < 30 * 60e3],
            'notifs': [n for n in _notifs['items'] if now - n['t'] < 60 * 60e3][-12:],
            'call': call_status()}


def _events_watcher():
    while True:
        time.sleep(3)
        if time.time() - media['lastAsk'] > 90:   # nobody is looking
            continue
        for fn in (_poll_downloads, _poll_notifs):
            try:
                fn()
            except Exception:
                log.exception('events: %s', fn.__name__)
        # a taskbar flash from an AI window = it wants you; flashes and waits fade after 20 minutes
        try:
            now = time.time()
            for h, t in list(_flash.items()):
                if now - t > 1200:
                    _flash.pop(h, None)
                elif h not in _wait and any(w['id'] == h and _is_ai(w) for w in open_windows(40)):
                    _wait[h] = t
            fg = user32.GetForegroundWindow() or 0
            for h, t in list(_wait.items()):
                if h == fg and now - t > 3 or now - t > 1200:
                    _wait.pop(h, None)
                    _flash.pop(h, None)
        except Exception:
            log.exception('events: waits')


_thumbs = {}
_thumb_lock = threading.Lock()


def window_thumb(hwnd):
    """Preview of one listed window. Minimized windows can't draw themselves, so they show the last
    preview taken while they were open (None if there never was one)."""
    if not any(w['id'] == hwnd for w in open_windows(40)):
        return None
    with _thumb_lock:
        old = _thumbs.get(hwnd)
        if user32.IsIconic(hwnd) or (old and time.time() - old[0] < 3):
            return old[1] if old else None
        try:
            png = _capture(hwnd)
        except Exception:
            log.exception('window preview')
            png = None
        if png:
            _thumbs[hwnd] = (time.time(), png)
            if len(_thumbs) > 40:
                live = {w['id'] for w in open_windows(40)}
                for k in [k for k in _thumbs if k not in live]:
                    _thumbs.pop(k, None)
            return png
        return old[1] if old else None


# ---------- app icons of open windows (the phone's chips and switcher) ----------
user32.PrivateExtractIconsW.argtypes = (wintypes.LPCWSTR, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                                         ctypes.POINTER(wintypes.HICON), ctypes.POINTER(wintypes.UINT), wintypes.UINT, wintypes.UINT)
user32.DrawIconEx.argtypes = (wintypes.HDC, ctypes.c_int, ctypes.c_int, wintypes.HICON, ctypes.c_int, ctypes.c_int,
                              wintypes.UINT, wintypes.HBRUSH, wintypes.UINT)
user32.DestroyIcon.argtypes = (wintypes.HICON,)
user32.SendMessageTimeoutW.argtypes = (wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM, wintypes.UINT,
                                       wintypes.UINT, ctypes.POINTER(ctypes.c_size_t))
user32.GetClassLongPtrW.argtypes, user32.GetClassLongPtrW.restype = (wintypes.HWND, ctypes.c_int), ctypes.c_size_t


def _png_rgba(w, h, bgra):
    import struct
    import zlib
    px = bytearray(bgra)
    if not any(px[3::4]):                      # an old icon without transparency: the drawn pixels are solid
        px[3::4] = bytes(255 if (px[i] | px[i + 1] | px[i + 2]) else 0 for i in range(0, len(px), 4))
    out = bytearray(len(px))
    for i in range(0, len(px), 4):             # Windows gives premultiplied colour; PNG wants it straight
        a = px[i + 3]
        if a:
            k = 255 / a
            out[i], out[i + 1], out[i + 2] = min(255, round(px[i + 2] * k)), min(255, round(px[i + 1] * k)), min(255, round(px[i] * k))
        out[i + 3] = a
    st = w * 4
    raw = b''.join(b'\x00' + bytes(out[y * st:(y + 1) * st]) for y in range(h))

    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


def _icon_png(hicon, size):
    scr = user32.GetDC(None)
    dc = gdi32.CreateCompatibleDC(scr)
    bi = _BMIH(biSize=ctypes.sizeof(_BMIH), biWidth=size, biHeight=-size, biPlanes=1, biBitCount=32, biCompression=0)
    bits = ctypes.c_void_p()
    dib = gdi32.CreateDIBSection(dc, ctypes.byref(bi), 0, ctypes.byref(bits), None, 0)
    old = gdi32.SelectObject(dc, dib)
    try:
        ctypes.memset(bits, 0, size * size * 4)
        user32.DrawIconEx(dc, 0, 0, hicon, size, size, 0, None, 3)   # DI_NORMAL
        data = ctypes.string_at(bits, size * size * 4)
    finally:
        gdi32.SelectObject(dc, old); gdi32.DeleteObject(dib); gdi32.DeleteDC(dc); user32.ReleaseDC(None, scr)
    return _png_rgba(size, size, data) if any(data) else None


_win_icons = {}


def window_icon(hwnd, size=48):
    """The app icon of one listed window as a PNG (from its exe, else from the window), cached per app."""
    if not any(w['id'] == hwnd for w in open_windows(40)):
        return None
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    path = _proc_exe(pid.value, full=True)
    key = path.lower() or f'hwnd:{hwnd}'
    if key in _win_icons:
        return _win_icons[key]
    png = None
    if path and not path.lower().endswith('applicationframehost.exe'):
        hi, iid = wintypes.HICON(), wintypes.UINT()
        if user32.PrivateExtractIconsW(path, 0, size, size, ctypes.byref(hi), ctypes.byref(iid), 1, 0) == 1 and hi:
            try:
                png = _icon_png(hi, size)
            finally:
                user32.DestroyIcon(hi)
    if not png:   # Store apps and the like: ask the window itself (borrowed handle, not destroyed)
        res = ctypes.c_size_t()
        for wp in (1, 2, 0):                   # ICON_BIG, ICON_SMALL2, ICON_SMALL
            if user32.SendMessageTimeoutW(hwnd, 0x7F, wp, 0, 0x2, 300, ctypes.byref(res)) and res.value:
                break
        h = res.value or user32.GetClassLongPtrW(hwnd, -14) or user32.GetClassLongPtrW(hwnd, -34)
        if h:
            png = _icon_png(wintypes.HICON(h), size)
    _win_icons[key] = png
    return png


_front = {'t': 0.0, 'v': None}


def front_app(fresh=False):
    """The app window in front: {'exe', 'title', 'hwnd'}; None for the desktop / taskbar / screen off."""
    if not fresh and time.time() - _front['t'] < 0.8:
        return _front['v']
    v = None
    try:
        h = user32.GetForegroundWindow()
        root = (user32.GetAncestor(h, 2) or h) if h else None   # GA_ROOT
        if root and _class_name(root) not in SHELL_CLASSES and not _black['on']:
            exe = _window_exe(root)
            if exe:
                v = {'exe': exe, 'title': _window_title(root)[:120], 'hwnd': int(root)}
    except Exception:
        log.debug('front app', exc_info=True)
    _front.update(t=time.time(), v=v)
    return v


def window_action(op):
    f = front_app(fresh=True)
    if not f:
        return 'No app window is in front'
    h = wintypes.HWND(f['hwnd'])
    if op == 'focus':
        return 'ok'
    if op == 'close':
        return close_front_window()
    if op == 'min':
        user32.ShowWindow(h, 6)       # SW_MINIMIZE
        return f'Minimised {f["title"][:40]}'
    if op == 'max':
        user32.ShowWindow(h, 9 if user32.IsZoomed(h) else 3)   # restore / maximise
        return 'ok'
    if op in ('left', 'right'):
        press_combo([KEYS['win'], KEYS[op]])
        return 'ok'
    raise ValueError('Unknown window action')


# ---------- Camera app: press its buttons, and hand the photos to the phone ----------
CAMERA_EXES = ('windowscamera.exe',)
PHOTO_EXT = {'.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.mp4': 'video/mp4', '.mov': 'video/quicktime'}


class _KFGUID(ctypes.Structure):
    _fields_ = [('a', wintypes.DWORD), ('b', wintypes.WORD), ('c', wintypes.WORD), ('d', ctypes.c_ubyte * 8)]


def _known_folder(guid):
    import uuid
    g = _KFGUID()
    ctypes.memmove(ctypes.byref(g), uuid.UUID(guid).bytes_le, 16)
    p = ctypes.c_wchar_p()
    try:
        if ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(g), 0, None, ctypes.byref(p)) == 0:
            return p.value
    finally:
        if p:
            ctypes.windll.ole32.CoTaskMemFree(p)
    return None


def camera_dirs():
    home = os.path.expanduser('~')
    cands = [_known_folder('AB5FB87B-7CE2-4F83-915D-550846C9537B'),   # FOLDERID_CameraRoll
             os.path.join(home, 'Pictures', 'Camera Roll'), os.path.join(home, 'OneDrive', 'Pictures', 'Camera Roll')]
    out = []
    for d in cands:
        if d and os.path.isdir(d) and os.path.normcase(os.path.realpath(d)) not in [os.path.normcase(os.path.realpath(x)) for x in out]:
            out.append(d)
    return out


def camera_list(limit=40):
    """Newest photos and videos in the Camera Roll folder(s). 'f' is the id the phone asks for them by."""
    items = []
    for i, d in enumerate(camera_dirs()):
        for root, subs, files in os.walk(d):
            if os.path.relpath(root, d).count(os.sep) >= 1:   # the folder and one level below is enough
                subs[:] = []
            for name in files:
                ext = os.path.splitext(name)[1].lower()
                if ext not in PHOTO_EXT:
                    continue
                p = os.path.join(root, name)
                try:
                    st = os.stat(p)
                except OSError:
                    continue
                rel = os.path.relpath(p, d).replace(os.sep, '/')
                items.append({'f': f'{i}/{rel}', 'name': name, 'time': int(st.st_mtime * 1000), 'size': st.st_size,
                              'video': PHOTO_EXT[ext].startswith('video')})
    items.sort(key=lambda x: -x['time'])
    return items[:limit]


def camera_file(token):
    """Path of a Camera Roll file, only if it really is one of the listed ones (no other files)."""
    if not any(it['f'] == token for it in camera_list(400)):
        return None
    i, rel = token.split('/', 1)
    base = camera_dirs()[int(i)]
    p = os.path.realpath(os.path.join(base, rel.replace('/', os.sep)))
    if not os.path.normcase(p).startswith(os.path.normcase(os.path.realpath(base)) + os.sep):
        return None
    return p


_cam = {'rec': False, 'since': 0.0, 'watch': None}


def _cam_path(token):
    i, rel = token.split('/', 1)
    return os.path.join(camera_dirs()[int(i)], rel.replace('/', os.sep))


def _wait_saved(token, max_wait):
    """Wait until Camera has finished writing a file (its size stops changing)."""
    end, last, same_since = time.time() + max_wait, -1, None
    while time.time() < end:
        try:
            size = os.path.getsize(_cam_path(token))
        except (OSError, IndexError, ValueError):
            size = -1
        if size > 0 and size == last:
            same_since = same_since or time.time()
            if time.time() - same_since >= 1.2:
                return True
        else:
            same_since, last = None, size
        time.sleep(0.3)
    return False


def _cam_item(token):
    return next((it for it in camera_list(60) if it['f'] == token), None)


def _cam_click(act, hwnd):
    try:
        out = PSW.call(f'uia-cam {act} {hwnd}', 12)
    except Exception as e:
        out = f'ERR {e}'
    if out.startswith('clicked'):
        return out[8:]
    log.info('Camera button "%s" not found (%s)', act, out[:300])
    return None


def _rec_start():
    _cam.update(rec=True, since=time.time())
    if _cam['watch'] and _cam['watch'].is_alive():
        return

    def watch():   # notices when recording is stopped on the laptop itself (or Camera is closed)
        idle = 0
        while _cam['rec']:
            time.sleep(3)
            f = front_app(fresh=True)
            if not f or f['exe'].lower() not in CAMERA_EXES:
                continue          # Camera is behind another window: keep the state as it was
            try:
                idle = idle + 1 if PSW.call(f'uia-cam state {f["hwnd"]}', 12) == 'idle' else 0
                if idle >= 2:
                    _cam['rec'] = False
            except Exception:
                pass
    _cam['watch'] = threading.Thread(target=watch, daemon=True)
    _cam['watch'].start()


def _rec_finish(before):
    """After a recording stops: wait for the video file to be complete, then hand it over."""
    since = _cam['since']
    _cam['rec'] = False
    end = time.time() + 25
    while time.time() < end:
        vids = [it for it in camera_list(10) if it['video'] and (it['time'] > before or (since and it['time'] >= since * 1000 - 1000))]
        if vids:
            _wait_saved(vids[0]['f'], 20)
            return {'text': 'Video saved', 'file': _cam_item(vids[0]['f']) or vids[0]}
        time.sleep(0.5)
    return {'text': 'Recording stopped — the video should appear in Photos in a moment'}


def camera_status():
    return {'rec': int(time.time() - _cam['since']) if _cam['rec'] else 0}


def camera_action(act):
    if act == 'open':
        subprocess.Popen(['explorer.exe', 'microsoft.windows.camera:'], creationflags=0x08000000)
        return {'text': 'Opening Camera on the laptop…'}
    f = front_app(fresh=True)
    if not f or f['exe'].lower() not in CAMERA_EXES:
        raise ValueError('Open the Camera app on the laptop first — it has to be the window in front')
    newest = (camera_list(1) or [{'time': 0}])[0]['time']
    if act == 'stop':
        if not _cam_click('stop', f['hwnd']):
            press_combo([KEYS['space']])
        return _rec_finish(newest)
    name = _cam_click(act, f['hwnd'])
    if act != 'shot':
        if name is None:
            raise ValueError("Couldn't find that button in the Camera app")
        return {'text': 'ok'}
    if name is None:
        press_combo([KEYS['space']])   # the shutter has focus when Camera opens
    low = (name or '').lower()
    if 'stop' in low:                  # it was recording: this press stopped it
        return _rec_finish(newest)
    if 'video' in low:                 # video mode: this press started a recording
        _rec_start()
        return {'text': 'Recording video…', 'recording': True}
    end = time.time() + 7
    while time.time() < end:           # a photo: wait until it is saved, then tell the phone which file
        time.sleep(0.4)
        top = camera_list(1)
        if top and top[0]['time'] > newest:
            if top[0]['video']:        # unknown button name, but a video file started growing
                _rec_start()
                return {'text': 'Recording video…', 'recording': True}
            _wait_saved(top[0]['f'], 5)
            return {'text': 'Photo taken', 'file': _cam_item(top[0]['f']) or top[0]}
    return {'text': 'Shutter pressed'}


def close_front_window():
    """Close the app window in front, like clicking its X. Never touches the desktop or taskbar
    (Alt+F4 there would open the Shut down box)."""
    h = user32.GetForegroundWindow()
    if not h:
        return 'No window is in front'
    root = user32.GetAncestor(h, 3) or h  # GA_ROOTOWNER: the real app window, not a popup inside it
    cls = _class_name(root)
    if cls in SHELL_CLASSES or _class_name(h) in SHELL_CLASSES:
        return 'Nothing to close — the desktop is in front'
    if _black['on']:
        return 'The screen is off — tap Wake screen first'
    if _is_elevated(root) and not _me_elevated():
        raise RuntimeError(f'"{_window_title(root) or "That window"}" is running as administrator, so Windows '
                           'won\'t let the helper close it. Close it on the laptop.')
    title = _window_title(root)
    user32.PostMessageW(root, 0x0112, 0xF060, 0)  # WM_SYSCOMMAND / SC_CLOSE = the X button
    time.sleep(0.6)
    if user32.IsWindow(root) and user32.IsWindowVisible(root) and user32.GetForegroundWindow() == root:
        # some apps ignore SC_CLOSE; fall back to a plain close request, then the real Alt+F4
        user32.PostMessageW(root, 0x0010, 0, 0)    # WM_CLOSE
        time.sleep(0.5)
        if user32.IsWindow(root) and user32.IsWindowVisible(root) and user32.GetForegroundWindow() == root:
            press_combo([KEYS['alt'], KEYS['f4']])
            time.sleep(0.4)
    if user32.IsWindow(root) and user32.IsWindowVisible(root):
        return f'Asked "{title[:40]}" to close — it may be asking to save'
    return f'Closed {title[:40]}' if title else 'Closed'


def _player_browser():
    for exe in (browser_path(), BRAVE,
                os.path.join(os.environ.get('ProgramFiles', ''), r'Google\Chrome\Application\chrome.exe'),
                os.path.join(os.environ.get('ProgramFiles(x86)', ''), r'Microsoft\Edge\Application\msedge.exe')):
        if exe and os.path.isfile(exe):
            return exe
    return None


PLAYER = player.Player(_player_browser(), os.path.join(CONF_DIR, 'player'), log=log)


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


def play_background(url):
    """Play a song in the helper's own hidden player: nothing comes to the front, no keys are typed."""
    with media['lock']:
        st = dict(media['state'])
    if st.get('status') == 'Playing' and not PLAYER.is_playing():
        press_combo([KEYS['playpause']])   # pause what's playing elsewhere (your Brave tab, Spotify…)
        time.sleep(0.25)
    t0 = time.time()
    ok = PLAYER.play(url)
    log.info('Background play %s in %.1fs (%s)', url[-11:], time.time() - t0, 'playing' if ok else 'still loading')
    return 'Playing on the laptop' if ok else 'Starting on the laptop…'


def wake_screen():
    ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED = 0x80000000, 0x2, 0x1
    ctypes.windll.kernel32.SetThreadExecutionState(ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED)
    mouse_move(1, 1)
    time.sleep(0.05)
    mouse_move(-1, -1)


# ---------- "Screen off" without locking ----------
# This laptop uses Modern Standby: turning the display off makes Windows sleep and ask for the PIN.
# So instead we dim the backlight to 0 and cover the screen with a black window while keeping
# Windows awake. "Wake screen" (or any key / click on the laptop) brings it straight back.
_black = {'on': False, 'close': False, 'prev': None}


def _ps(cmd, timeout=8):
    r = subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd],
                       capture_output=True, text=True, timeout=timeout, creationflags=0x08000000)
    return r.stdout.strip()


class _PSWorker:
    """One PowerShell (psworker.ps1) kept open: brightness and the app list answer in ~0.1 s instead of ~1 s.
    It only knows a few fixed commands; nothing from the phone is passed as code."""

    def __init__(self, script):
        self.script = script
        self.proc = None
        self.lines = None
        self.lock = threading.Lock()

    def _start(self):
        import queue
        self.proc = subprocess.Popen(
            ['powershell', '-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File', self.script],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, creationflags=0x08000000)
        self.lines = q = queue.Queue()
        out = self.proc.stdout

        def pump():
            for raw in iter(out.readline, b''):
                q.put(raw.decode('utf-8', 'replace').rstrip('\r\n').lstrip('\ufeff'))
            q.put(None)
        threading.Thread(target=pump, daemon=True).start()

    def call(self, cmd, timeout=10):
        import queue
        with self.lock:
            if not self.proc or self.proc.poll() is not None:
                self._start()
            self.proc.stdin.write((cmd + '\n').encode('utf-8'))
            self.proc.stdin.flush()
            got, end = [], time.time() + timeout
            while True:
                try:
                    line = self.lines.get(timeout=max(0.05, end - time.time()))
                except queue.Empty:
                    self.proc.kill()          # stuck: start a fresh one next time
                    self.proc = None
                    raise TimeoutError('The laptop took too long to answer')
                if line is None:
                    self.proc = None
                    raise RuntimeError('PowerShell helper stopped')
                if line == '<<END>>':
                    break
                got.append(line)
            text = '\n'.join(got).strip()
            if text.startswith('ERR '):
                raise RuntimeError(text[4:])
            return text


PSW = _PSWorker(os.path.join(HERE, 'psworker.ps1'))
NO_BRIGHTNESS = "Brightness can't be changed on this screen (an external monitor uses its own buttons)"


def _get_brightness():
    try:
        v = PSW.call('bri-get', 8)
        return int(v) if v.isdigit() else None
    except Exception:
        return None


def _set_brightness(v):
    try:
        PSW.call(f'bri-set {max(0, min(100, int(v)))}', 8)
    except Exception:
        pass


def brightness(level=None):
    """Read or set the laptop screen brightness (0-100)."""
    try:
        if level is None:
            v = PSW.call('bri-get', 8)
        else:
            v = PSW.call(f'bri-set {max(0, min(100, int(level)))}', 8)
    except TimeoutError:
        raise
    except Exception as e:
        log.info('brightness: %s', e)
        raise RuntimeError(NO_BRIGHTNESS)
    if not v.isdigit():
        raise RuntimeError(NO_BRIGHTNESS)
    return {'level': int(v)}


# ---------- installed apps (Start menu list, like "All apps") ----------
_apps = {'list': None, 'at': 0.0}
_APP_SKIP = re.compile(r'\b(uninstall|uninstaller|readme|read me|release notes|documentation|help|manual|license|website|support)\b', re.I)


def installed_apps(force=False):
    if not force and _apps['list'] is not None and time.time() - _apps['at'] < 120:
        return _apps['list']
    raw = PSW.call('apps', 30)
    seen, out = set(), []
    for line in raw.splitlines():
        name, _, aid = line.partition('\t')
        name, aid = name.strip(), aid.strip()
        if not name or not aid or _APP_SKIP.search(name) or re.match(r'^https?:', aid, re.I):
            continue
        key = name.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append({'name': name, 'id': aid})
    out.sort(key=lambda a: a['name'].lower())
    _apps.update(list=out, at=time.time())
    return out


# real app icons (the same ones Start shows), saved once as small PNGs in %APPDATA%\MiniGadgetHelper\icons
ICON_DIR = os.path.join(CONF_DIR, 'icons')
PSW_ICONS = _PSWorker(os.path.join(HERE, 'psworker.ps1'))   # separate, so brightness never waits for icons
_icons = {'busy': False, 'done_for': None}


def _icon_path(app_id):
    import hashlib
    return os.path.join(ICON_DIR, hashlib.sha1(app_id.encode('utf-8')).hexdigest()[:16] + '.png')


def build_icons(apps):
    """Save icons for every app that doesn't have one yet (runs in the background, ~5-15 s the first time)."""
    if _icons['busy']:
        return
    _icons['busy'] = True
    try:
        os.makedirs(ICON_DIR, exist_ok=True)
        with open(os.path.join(ICON_DIR, 'list.txt'), 'w', encoding='utf-8') as f:
            for a in apps:
                if '\t' not in a['id'] and '\n' not in a['id']:
                    f.write(f"{a['id']}\t{_icon_path(a['id'])}\n")
        t0 = time.time()
        res = PSW_ICONS.call('icons', 180)
        log.info('App icons ready (%s ok/failed) in %.1fs', res, time.time() - t0)
        _icons['done_for'] = len(apps)
    except Exception:
        log.exception('app icons')
    finally:
        _icons['busy'] = False


def app_icons():
    apps = installed_apps()
    out = {}
    for a in apps:
        p = _icon_path(a['id'])
        try:
            with open(p, 'rb') as f:
                out[a['id']] = 'data:image/png;base64,' + base64.b64encode(f.read()).decode()
        except OSError:
            pass
    if len(out) < len(apps) and not _icons['busy'] and _icons['done_for'] != len(apps):
        threading.Thread(target=build_icons, args=(apps,), daemon=True).start()
    return {'icons': out, 'ready': not _icons['busy'] and (len(out) >= len(apps) or _icons['done_for'] == len(apps))}


def launch_app(app_id):
    app_id = str(app_id or '').strip()
    match = next((a for a in installed_apps() if a['id'] == app_id), None)
    if not match:
        match = next((a for a in installed_apps(force=True) if a['id'] == app_id), None)
    if not match:
        raise ValueError('That app is not installed on this laptop any more')
    subprocess.Popen(['explorer.exe', 'shell:AppsFolder\\' + match['id']], close_fds=True)
    log.info('Launching %s from the phone', match['name'])
    return f"Opening {match['name']}"


def _keep_awake(on):
    ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED = 0x80000000, 0x2, 0x1
    flags = ES_CONTINUOUS | (ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED if on else 0)
    ctypes.windll.kernel32.SetThreadExecutionState(ctypes.c_uint(flags))


def _blackout_thread():
    import tkinter as tk
    _keep_awake(True)  # this thread lives as long as the black screen, so the flag holds
    root = tk.Tk()
    root.title('Mini Gadget screen off')
    root.configure(bg='black', cursor='none')
    # cover every monitor (virtual screen)
    gsm = user32.GetSystemMetrics
    x, y, w, h = gsm(76), gsm(77), gsm(78), gsm(79)
    root.overrideredirect(True)
    root.geometry(f'{w}x{h}+{x}+{y}')
    root.attributes('-topmost', True)
    started = time.time()

    def close(_e=None):
        if time.time() - started > 1.5:  # ignore the click/keys that started it
            _black['close'] = True

    root.bind('<Key>', close)
    root.bind('<Button>', close)
    root.bind('<Motion>', lambda e: close() if time.time() - started > 3 else None)

    def poll():
        if _black['close']:
            root.destroy()
            return
        root.attributes('-topmost', True)
        root.after(300, poll)
    root.after(300, poll)
    try:
        root.focus_force()
        root.mainloop()
    finally:
        _keep_awake(False)
        _black['on'] = False
        if _black['prev'] is not None:
            _set_brightness(_black['prev'])


def blackout_on():
    if _black['on']:
        return
    _black.update(on=True, close=False, prev=_get_brightness())
    threading.Thread(target=_blackout_thread, daemon=True).start()
    threading.Thread(target=_set_brightness, args=(0,), daemon=True).start()


def blackout_off():
    if _black['on']:
        _black['close'] = True
    wake_screen()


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


def _media_pos(st):
    pos = st.get('pos')
    if pos is None:
        return None
    if st.get('status') == 'Playing' and st.get('at'):
        pos += max(0, time.time() * 1000 - st['at']) / 1000
    return pos


def _yt_vid_now(st):
    """The YouTube video id of what is playing: from the cover-art lookup if it found one, else a search by title."""
    title = (st.get('title') or '').strip()
    if not title:
        return None
    if _art.get('key') and _art['key'][0] == title:
        m = re.search(r'/vi(?:_webp)?/([\w-]{11})/', _art.get('url') or '')
        if m:
            return m.group(1)
    res = search_youtube(title)
    for r in res:
        if _same(r['title'], title):
            return r['id']
    return res[0]['id'] if res else None


def _yt_up_next(vid):
    """The song YouTube would autoplay after this video (read from its public watch page)."""
    page = _get(f'https://www.youtube.com/watch?v={vid}', headers={'Cookie': 'CONSENT=YES+1; SOCS=CAI'}, timeout=8)
    m = re.search(r'"autoplayVideo":\{.{0,600}?"videoId":"([\w-]{11})"', page, re.S)
    if m and m.group(1) != vid:
        return m.group(1)
    for m in re.finditer(r'"(?:videoId|contentId)":"([\w-]{11})"', page):
        if m.group(1) != vid:
            return m.group(1)
    return None


def browser_skip_quietly(direction, st):
    """A YouTube video in your own browser (often in a tab that isn't even showing) has no next button
    Windows can reach without bringing the browser up. So the music moves to the hidden player instead:
    next = YouTube's up-next song, previous = this song from the start. Both play as a YouTube Music radio,
    so every later next / previous happens in the hidden player too (YouTube Music queues similar songs). No window opens, no keys are typed."""
    vid = _yt_vid_now(st)
    if not vid:
        return None
    if direction == 'next':
        nxt = _yt_up_next(vid)
        if not nxt:
            return None
        vid = nxt
    play_background(f'https://music.youtube.com/watch?v={vid}')   # YouTube Music builds the up-next queue itself
    return 'Next song' if direction == 'next' else 'Back to the start of the song'


def media_skip(direction):
    """Next / previous without bringing any window to the front."""
    with media['lock']:
        cur = str(media['state'].get('title') or '')
    # the hidden player only when it is what you hear (or Windows shows its song)
    if (PLAYER.is_playing() or (cur and _from_player(cur))) and PLAYER.skip(direction):
        log.info('skip %s: background player', direction)
        return 'ok'
    with media['lock']:
        st = dict(media['state'])
    app = str(st.get('app') or '').lower()
    supported = st.get('canNext' if direction == 'next' else 'canPrev')
    if not st.get('none') and supported is False and any(b in app for b in BROWSER_APPS):
        try:
            r = browser_skip_quietly(direction, st)
            log.info('skip %s: browser song moved to the hidden player -> %s', direction, r)
            if r:
                return r
        except Exception:
            log.exception('quiet skip')
        return "Couldn't find the next song - try again"
    log.info('skip %s: media key (app=%s, supported=%s)', direction, app, supported)
    press_combo([KEYS[direction]])
    return 'ok'


# ---------- exact volume (Windows Core Audio through plain ctypes COM) ----------
class _GUID(ctypes.Structure):
    _fields_ = [('d1', ctypes.c_uint32), ('d2', ctypes.c_uint16), ('d3', ctypes.c_uint16), ('d4', ctypes.c_ubyte * 8)]

    def __init__(self, s):
        super().__init__()
        h = s.replace('-', '')
        self.d1, self.d2, self.d3 = int(h[0:8], 16), int(h[8:12], 16), int(h[12:16], 16)
        for i in range(8):
            self.d4[i] = int(h[16 + i * 2:18 + i * 2], 16)


_CLSID_MMDeviceEnumerator = _GUID('BCDE0395-E52F-467C-8E3D-C4579291692E')
_IID_IMMDeviceEnumerator = _GUID('A95664D2-9614-4F35-A746-DE8DB63617E6')
_IID_IAudioEndpointVolume = _GUID('5CDF2C82-841E-4546-9722-0CF74078229A')
_ole32 = ctypes.OleDLL('ole32')
_vol_lock = threading.Lock()


def _com_call(obj, index, restype, *args):
    """Call method number `index` of a COM interface pointer."""
    vtbl = ctypes.cast(obj, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
    fn = ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *[a[0] for a in args])(vtbl[index])
    return fn(obj, *[a[1] for a in args])


def _release(obj):
    if obj:
        _com_call(obj, 2, ctypes.c_ulong)


def _with_endpoint(fn, flow=0):
    with _vol_lock:
        try:
            _ole32.CoInitializeEx(None, 0)  # COINIT_MULTITHREADED; fine if already done
        except OSError:
            pass
        enum = ctypes.c_void_p()
        dev = ctypes.c_void_p()
        vol = ctypes.c_void_p()
        try:
            _ole32.CoCreateInstance(ctypes.byref(_CLSID_MMDeviceEnumerator), None, 23,
                                    ctypes.byref(_IID_IMMDeviceEnumerator), ctypes.byref(enum))
            hr = _com_call(enum, 4, ctypes.HRESULT, (ctypes.c_int, flow), (ctypes.c_int, 1 if flow == 0 else 0),
                           (ctypes.POINTER(ctypes.c_void_p), ctypes.byref(dev)))  # GetDefaultAudioEndpoint(render/capture, role)
            hr = _com_call(dev, 3, ctypes.HRESULT, (ctypes.POINTER(_GUID), ctypes.byref(_IID_IAudioEndpointVolume)),
                           (ctypes.c_uint32, 23), (ctypes.c_void_p, None),
                           (ctypes.POINTER(ctypes.c_void_p), ctypes.byref(vol)))   # Activate
            return fn(vol)
        finally:
            _release(vol)
            _release(dev)
            _release(enum)


def get_volume():
    def read(vol):
        level = ctypes.c_float()
        muted = wintypes.BOOL()
        _com_call(vol, 9, ctypes.HRESULT, (ctypes.POINTER(ctypes.c_float), ctypes.byref(level)))   # GetMasterVolumeLevelScalar
        _com_call(vol, 15, ctypes.HRESULT, (ctypes.POINTER(wintypes.BOOL), ctypes.byref(muted)))  # GetMute
        return {'level': round(level.value * 100), 'muted': bool(muted.value)}
    return _with_endpoint(read)


def set_volume(level=None, muted=None):
    def write(vol):
        if level is not None:
            v = max(0.0, min(1.0, float(level) / 100))
            _com_call(vol, 7, ctypes.HRESULT, (ctypes.c_float, v), (ctypes.c_void_p, None))       # SetMasterVolumeLevelScalar
            if v > 0 and muted is None:
                _com_call(vol, 14, ctypes.HRESULT, (wintypes.BOOL, 0), (ctypes.c_void_p, None))   # turning it up unmutes
        if muted is not None:
            _com_call(vol, 14, ctypes.HRESULT, (wintypes.BOOL, 1 if muted else 0), (ctypes.c_void_p, None))
    _with_endpoint(write)
    return get_volume()


def mic_muted(muted=None):
    """Default microphone: read, or set, its mute."""
    def go(vol):
        if muted is not None:
            _com_call(vol, 14, ctypes.HRESULT, (wintypes.BOOL, 1 if muted else 0), (ctypes.c_void_p, None))   # SetMute
        m = wintypes.BOOL()
        _com_call(vol, 15, ctypes.HRESULT, (ctypes.POINTER(wintypes.BOOL), ctypes.byref(m)))                   # GetMute
        return bool(m.value)
    return _with_endpoint(go, flow=1)


# ---------------------------------------------------------------- laptop quick settings
# Wi-Fi, Bluetooth and Mobile hotspot go through Windows' own radio / tethering APIs (psworker.ps1);
# dark mode, keep-awake, sound and mic mute are done here.
_awake = {'on': False}
_qs_cache = {'t': 0.0, 'v': None}


def _dark_mode(on=None):
    import winreg
    key = r'Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
    if on is not None:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key, 0, winreg.KEY_SET_VALUE) as k:
            for name in ('AppsUseLightTheme', 'SystemUsesLightTheme'):
                winreg.SetValueEx(k, name, 0, winreg.REG_DWORD, 0 if on else 1)
        # tell open apps the theme changed (the text goes as a pointer: this function takes numbers only)
        res, what = ctypes.c_size_t(), ctypes.create_unicode_buffer('ImmersiveColorSet')
        user32.SendMessageTimeoutW(0xFFFF, 0x001A, 0, ctypes.addressof(what), 0x2, 3000, ctypes.byref(res))
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as k:
            return winreg.QueryValueEx(k, 'AppsUseLightTheme')[0] == 0
    except OSError:
        return False


def _set_awake(on):
    _awake['on'] = bool(on)
    # ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED; held by a thread that lives while it is on
    if on and not _awake.get('thread'):
        def hold():
            while _awake['on']:
                ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x1 | 0x2)
                time.sleep(30)
            ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)
            _awake['thread'] = None
        _awake['thread'] = threading.Thread(target=hold, daemon=True)
        _awake['thread'].start()


def quick_settings(fresh=False):
    if not fresh and _qs_cache['v'] and time.time() - _qs_cache['t'] < 4:
        return _qs_cache['v']
    out = {}
    try:
        for line in PSW.call('qs-get', 20).splitlines():
            p = line.split('\t')
            if len(p) >= 2:
                out[p[0]] = {'state': p[1]}
                if p[0] == 'hotspot' and len(p) >= 4:
                    out[p[0]].update(ssid=p[2], clients=int(p[3]) if p[3].isdigit() else 0)
    except Exception as e:
        log.info('Quick settings: %s', e)
    try:
        out['mute'] = {'state': 'on' if get_volume()['muted'] else 'off'}
    except Exception:
        pass
    try:
        out['mic'] = {'state': 'on' if mic_muted() else 'off'}
    except Exception:
        out['mic'] = {'state': 'none'}
    out['dark'] = {'state': 'on' if _dark_mode() else 'off'}
    out['awake'] = {'state': 'on' if _awake['on'] else 'off'}
    _qs_cache.update(t=time.time(), v=out)
    return out


def set_quick(name, on):
    if name in ('wifi', 'bluetooth', 'hotspot'):
        r = PSW.call(f'qs-set {name} {"on" if on else "off"}', 30)
        if r and r != 'ok':
            raise ValueError(r)
    elif name == 'mute':
        set_volume(muted=on)
    elif name == 'mic':
        mic_muted(on)
    elif name == 'dark':
        _dark_mode(on)
    elif name == 'awake':
        _set_awake(on)
    else:
        raise ValueError('Unknown setting')
    log.info('Quick setting %s -> %s', name, 'on' if on else 'off')
    return quick_settings(fresh=True)


def do_action(d):
    t = d.get('type')
    tgt = d.get('target')
    if tgt is not None and t in ('combo', 'camera', 'window', 'key', 'click', 'type'):
        focus_window(int(tgt))         # a control for an app that is behind: bring it to the front first
        time.sleep(0.15)
        if t == 'window' and d.get('op') == 'focus':
            return 'ok'
    if t == 'key':
        name = str(d.get('key', '')).lower()
        if name not in ('playpause', 'next', 'prev', 'stop', 'volup', 'voldown', 'mute'):
            raise ValueError('Unknown key action')
        if name in ('next', 'prev'):
            return media_skip(name)
        n = max(1, min(10, int(d.get('times', 1))))
        for _ in range(n):
            press_combo([KEYS[name]])
        return 'ok'
    if t == 'volume':
        lvl = d.get('level')
        mu = d.get('muted')
        if lvl is None and mu is None:
            return get_volume()
        return set_volume(None if lvl is None else max(0, min(100, int(lvl))), None if mu is None else bool(mu))
    if t == 'brightness':
        lvl = d.get('level')
        return brightness(None if lvl is None else int(lvl))
    if t == 'download':
        op = d.get('op')
        if op not in ('open', 'folder', 'dismiss'):
            raise ValueError('Unknown download action')
        return download_action(op, int(d.get('id', 0)))
    if t == 'wifi':
        if d.get('op') != 'forget':
            raise ValueError('Unknown Wi-Fi action')
        return forget_wifi(str(d.get('net') or ''))
    if t == 'qs':
        name = d.get('name')
        if name not in ('wifi', 'bluetooth', 'hotspot', 'mute', 'mic', 'dark', 'awake'):
            raise ValueError('Unknown setting')
        return {'qs': set_quick(name, bool(d.get('on')))}
    if t == 'camera':
        act = d.get('act')
        if act not in ('open', 'shot', 'stop', 'switch', 'photo', 'video'):
            raise ValueError('Unknown camera action')
        return camera_action(act)
    if t == 'window':
        op = d.get('op')
        if op not in ('min', 'max', 'left', 'right', 'close', 'focus'):
            raise ValueError('Unknown window action')
        return window_action(op)
    if t == 'launch':
        return launch_app(d.get('id'))
    if t == 'appclose':
        return close_app(d.get('exe'))
    if t == 'appfocus':
        return show_app(d.get('exe'))
    if t == 'combo':
        vks = parse_combo(d.get('keys', ''))
        if sorted(vks) == sorted([KEYS['alt'], KEYS['f4']]):
            return close_front_window()
        press_combo(vks)
        return 'ok'
    if t == 'type':
        text = str(d.get('text', ''))[:10000]
        type_text(text)
        return f'Typed {len(text)} characters'
    if t == 'mouse':
        dx = max(-2000, min(2000, int(d.get('dx', 0))))
        dy = max(-2000, min(2000, int(d.get('dy', 0))))
        mouse_move(dx, dy)
        return 'ok'
    if t == 'click':
        btn = d.get('button', 'left')
        if btn not in ('left', 'right', 'middle'):
            raise ValueError('Unknown button')
        mouse_click(btn, bool(d.get('double')))
        return 'ok'
    if t == 'drag':
        mouse_button('left', bool(d.get('down')))
        return 'ok'
    if t == 'scroll':
        mouse_scroll(max(-3000, min(3000, int(d.get('dy', 0)))), max(-3000, min(3000, int(d.get('dx', 0)))))
        return 'ok'
    if t == 'sys':
        a = d.get('action')
        if a == 'lock':
            user32.LockWorkStation()
            return 'Laptop locked'
        if a == 'sleep':
            _later(lambda: ctypes.WinDLL('powrprof').SetSuspendState(False, True, False), 1.5)
            return 'Laptop is going to sleep'
        if a == 'screenshot':
            press_combo([0x5B, 0x2C])
            return 'Screenshot saved in Pictures › Screenshots'
        if a == 'desktop':
            press_combo([0x5B, 0x44])
            return 'ok'
        if a == 'switch':
            press_combo([0x12, 0x09])
            return 'ok'
        if a in ('shutdown', 'restart'):
            flag = '/s' if a == 'shutdown' else '/r'
            subprocess.run(['shutdown', flag, '/t', '30', '/c', f'Mini Gadget: {a} in 30 seconds (cancel from the phone)'],
                           creationflags=0x08000000, timeout=10)
            log.info('%s requested from the phone', a)
            return f'Laptop will {"shut down" if a == "shutdown" else "restart"} in 30 seconds'
        if a == 'cancel_shutdown':
            r = subprocess.run(['shutdown', '/a'], creationflags=0x08000000, timeout=10, capture_output=True)
            return 'Cancelled — the laptop stays on' if r.returncode == 0 else 'Nothing to cancel'
        if a == 'player_show':
            PLAYER.show()
            return 'Player window is open on the laptop — sign in to YouTube there if you like. It hides again when the next song plays.'
        if a == 'player_hide':
            PLAYER.hide()
            return 'Player window hidden'
        if a == 'close_window':
            return close_front_window()
        if a == 'wake':
            blackout_off()
            return 'Screen on'
        if a == 'monitor_off':
            blackout_on()
            return 'Screen off — tap Wake screen to turn it back on'
        raise ValueError('Unknown system action')
    if t == 'app':
        name = str(d.get('app', '')).lower()
        table = app_table()
        if name not in table:
            raise ValueError(f'App "{name}" is not allowed. Add it in config.json on the laptop.')
        open_target(table[name])
        return 'Opening…'
    if t == 'play':
        url = str(d.get('url', '')).strip()
        if not re.match(r'^https://(music|www)\.youtube\.com/watch\?v=[A-Za-z0-9_-]{6,20}$', url):
            raise ValueError('Only YouTube links can be played this way')
        try:
            return play_background(url)
        except Exception:
            log.exception('background player')
            return play_in_same_tab(url, str(d.get('title', ''))[:200], str(d.get('artist', ''))[:100])
    if t == 'aitidy':
        return ai_tidy(d.get('text', ''), str(d.get('lang', 'en')), account=d.get('account'))
    if t == 'aiopen':
        return ai_open(d.get('account'))
    if t == 'aicheck':
        return ai_check(d.get('account'))
    if t == 'aiaccount':
        return ai_account(d)
    if t == 'notesfolder':        # you asked from the phone: show the backup folder
        os.makedirs(notes_dir(), exist_ok=True)
        os.startfile(notes_dir())
        return 'The notes folder is open on the laptop'
    if t == 'url':
        url = str(d.get('url', '')).strip()
        if not re.match(r'^https?://\S+$', url, re.I) or len(url) > 4000:
            raise ValueError('Only http/https links can be opened')
        open_url(url)
        return 'Opened on laptop'
    if t == 'spotify':
        uri = str(d.get('uri', '')).strip()
        if not re.match(r'^spotify:(track|album|playlist|artist):[A-Za-z0-9]{10,40}$', uri):
            raise ValueError('Not a Spotify link')
        os.startfile(uri)
        return 'Opened in Spotify on laptop'
    if t == 'clip':
        set_clipboard(str(d.get('text', ''))[:200000])
        return 'Copied to laptop clipboard'
    if t == 'folder':
        os.makedirs(DROP_DIR, exist_ok=True)
        os.startfile(DROP_DIR)
        return 'Folder opened on laptop'
    raise ValueError('Unknown action')


# ---------- music search (YouTube: no key; Spotify: free Client ID + secret, optional) ----------
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
_sp_tok = {'token': None, 'exp': 0}
_sp_lock = threading.Lock()


def _get(url, headers=None, data=None, timeout=10):
    req = urllib.request.Request(url, data=data, headers={'User-Agent': UA, 'Accept-Language': 'en-IN,en;q=0.9', **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode('utf-8', 'replace')


def _txt(o):
    if not isinstance(o, dict):
        return ''
    if 'simpleText' in o:
        return o['simpleText']
    return ''.join(r.get('text', '') for r in o.get('runs', []))


def search_youtube(q):
    from urllib.parse import quote_plus
    page = _get('https://www.youtube.com/results?search_query=' + quote_plus(q) + '&sp=EgIQAQ%253D%253D',
                headers={'Cookie': 'CONSENT=YES+1; SOCS=CAI'})
    m = re.search(r'ytInitialData\s*=\s*(\{.*?\});\s*</script>', page, re.S)
    if not m:
        raise ValueError('YouTube search is not available right now')
    data = json.loads(m.group(1))
    out, seen = [], set()

    def walk(o):
        if len(out) >= 15:
            return
        if isinstance(o, dict):
            v = o.get('videoRenderer')
            if isinstance(v, dict) and v.get('videoId') and v['videoId'] not in seen:
                seen.add(v['videoId'])
                out.append({'id': v['videoId'], 'kind': 'video', 'title': _txt(v.get('title')), 'channel': _txt(v.get('ownerText')),
                            'sub': ' · '.join(x for x in (_txt(v.get('ownerText')), _txt(v.get('lengthText'))) if x),
                            'img': f"https://i.ytimg.com/vi/{v['videoId']}/mqdefault.jpg"})
                return
            for x in o.values():
                walk(x)
        elif isinstance(o, list):
            for x in o:
                walk(x)
    walk(data)
    return out


def spotify_token(cid=None, secret=None):
    cid = cid or conf.get('spotifyId')
    secret = secret or conf.get('spotifySecret')
    if not cid or not secret:
        return None
    with _sp_lock:
        if _sp_tok['token'] and time.time() < _sp_tok['exp'] and cid == conf.get('spotifyId'):
            return _sp_tok['token']
        auth = base64.b64encode(f'{cid}:{secret}'.encode()).decode()
        try:
            r = json.loads(_get('https://accounts.spotify.com/api/token', data=b'grant_type=client_credentials',
                                headers={'Authorization': 'Basic ' + auth, 'Content-Type': 'application/x-www-form-urlencoded'}))
        except urllib.error.HTTPError as e:
            raise ValueError('Spotify did not accept the Client ID / secret') from e
        _sp_tok.update(token=r['access_token'], exp=time.time() + int(r.get('expires_in', 3600)) - 60)
        return _sp_tok['token']


def search_spotify(q):
    from urllib.parse import quote_plus
    tok = spotify_token()
    if not tok:
        return None
    d = json.loads(_get('https://api.spotify.com/v1/search?type=track,album,playlist&limit=8&market=IN&q=' + quote_plus(q),
                        headers={'Authorization': 'Bearer ' + tok}))
    out = []

    def img(it):
        ims = (it.get('images') or (it.get('album') or {}).get('images') or [])
        return ims[-2]['url'] if len(ims) > 1 else (ims[0]['url'] if ims else '')
    for it in (d.get('tracks') or {}).get('items') or []:
        if it:
            out.append({'id': it['id'], 'kind': 'track', 'title': it['name'],
                        'sub': ', '.join(a['name'] for a in it.get('artists', [])), 'img': img(it)})
    for key, kind in (('albums', 'album'), ('playlists', 'playlist')):
        for it in (d.get(key) or {}).get('items') or []:
            if it:
                who = ', '.join(a['name'] for a in it.get('artists', [])) if kind == 'album' else (it.get('owner') or {}).get('display_name', '')
                out.append({'id': it['id'], 'kind': kind, 'title': it['name'], 'sub': f'{kind.title()} · {who}', 'img': img(it)})
    return out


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


# ---------------------------------------------------------------- install / run
def ping_local(port=PORT):
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/api/ping', timeout=1.5) as r:
            return json.load(r).get('app') == 'mini-gadget-helper'
    except Exception:
        return False


def _ps_setup(cmd):
    return subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd],
                          capture_output=True, text=True, creationflags=0x08000000).stdout.strip()


def install():
    q = lambda s: s.replace("'", "''")
    pyw = os.path.join(os.path.dirname(sys.executable), 'pythonw.exe')
    if not os.path.exists(pyw):
        pyw = sys.executable
    me = os.path.abspath(__file__)
    os.makedirs(os.path.dirname(STARTUP_LNK), exist_ok=True)
    _ps_setup(f"$s=(New-Object -ComObject WScript.Shell).CreateShortcut('{q(STARTUP_LNK)}');"
        f"$s.TargetPath='{q(pyw)}';$s.Arguments='\"{q(me)}\"';$s.WorkingDirectory='{q(HERE)}';"
        f"$s.WindowStyle=7;$s.Description='Mini Gadget laptop helper';$s.Save()")
    desktop = _ps_setup("[Environment]::GetFolderPath('Desktop')")
    if desktop and os.path.isdir(desktop):
        with open(os.path.join(desktop, 'Mini Gadget - Pair phone.url'), 'w') as f:
            f.write(f'[InternetShortcut]\nURL=http://localhost:{PORT}/\n')
    print('✔ Helper will start automatically when you log in to Windows')
    if not ping_local():
        # started through Explorer so it runs as you (not as admin)
        subprocess.Popen(['explorer.exe', STARTUP_LNK])
        for _ in range(20):
            time.sleep(0.5)
            if ping_local():
                break
    if ping_local():
        print('✔ Helper is running')
        webbrowser.open(f'http://localhost:{PORT}/')
    else:
        print('✖ Helper did not start. See log:', LOG_FILE)


def uninstall():
    try:
        req = urllib.request.Request(f'http://127.0.0.1:{PORT}/local/quit', data=b'{}', method='POST',
                                     headers={'X-Local': '1', 'Content-Type': 'application/json'})
        urllib.request.urlopen(req, timeout=2)
    except Exception:
        pass
    for p in (STARTUP_LNK, os.path.join(_ps_setup("[Environment]::GetFolderPath('Desktop')"), 'Mini Gadget - Pair phone.url')):
        try:
            os.remove(p)
        except OSError:
            pass
    print('✔ Helper stopped and removed from startup')


def serve(host='0.0.0.0', port=PORT):
    threading.Thread(target=_cpu_sampler, daemon=True).start()
    threading.Thread(target=_ai_watcher, daemon=True).start()
    threading.Thread(target=_events_watcher, daemon=True).start()

    def _addr_watcher():   # keep the list of the laptop's addresses current, even when no phone is looking
        while True:
            try:
                note_address()
            except Exception:
                log.exception('address watcher')
            time.sleep(60)
    threading.Thread(target=_addr_watcher, daemon=True).start()
    threading.Thread(target=_shell_hook, daemon=True).start()
    threading.Thread(target=_ip_watcher, daemon=True).start()
    try:
        srv = ThreadingHTTPServer((host, port), Handler)
    except OSError:
        print(f'Port {port} is busy — the helper is probably already running. Open http://localhost:{port}/')
        log.warning('Port %s busy, exiting', port)
        return
    srv.daemon_threads = True

    def _warm():   # start PowerShell now so the first brightness / app list tap is quick
        try:
            _get_brightness()
            build_icons(installed_apps())
        except Exception:
            log.exception('warm-up')
    threading.Thread(target=_warm, daemon=True).start()
    log.info('Helper %s listening on %s:%s, app dir %s', VERSION, host, port, APP_DIR)
    print(f'Mini Gadget Helper running. Pairing page: http://localhost:{port}/   (Ctrl+C to stop)')
    print(f'Laptop address: {local_ips()[0]}   Pairing code: {pair["pin"]}')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    srv.server_close()


if __name__ == '__main__':
    args = sys.argv[1:]
    if '--install' in args:
        install()
    elif '--uninstall' in args:
        uninstall()
    else:
        h = args[args.index('--host') + 1] if '--host' in args else '0.0.0.0'
        p = int(args[args.index('--port') + 1]) if '--port' in args else PORT
        serve(h, p)
