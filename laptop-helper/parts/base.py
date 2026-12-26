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

VERSION = '2.18.1'
PORT = 8770
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # the laptop-helper folder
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

# The pairing code: 10 characters from letters and digits that can't be mixed up (no 0/O, no 1/I),
# about a million billion possible codes. It changes after every pairing, after every wrong try,
# and each time the helper starts. It is never sent over the network (see secure.py).
PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
PAIR_LEN = 10


def _new_code():
    return ''.join(secrets.choice(PAIR_ALPHABET) for _ in range(PAIR_LEN))


pair = {'pin': _new_code(), 'wait_until': 0.0, 'changed': time.time()}


def new_pin():
    pair['pin'] = _new_code()
    pair['changed'] = time.time()


def show_code(code):
    return code[:5] + '-' + code[5:]


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
