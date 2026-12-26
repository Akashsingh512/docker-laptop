"""Keyboard, mouse and clipboard (Windows SendInput)."""
from .secure import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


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


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
