"""Battery, CPU and memory, and the laptop's addresses on every Wi-Fi it has used."""
from .inputs import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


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


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
