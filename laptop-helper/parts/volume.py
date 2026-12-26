"""Exact volume and microphone mute (Windows Core Audio)."""
from .screen import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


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


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
