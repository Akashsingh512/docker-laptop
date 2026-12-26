"""Install (start with Windows), uninstall, and running the server."""
from .server import *  # noqa: F401,F403 - the parts form one program, each sees everything above it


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
    me = os.path.join(HERE, 'helper.py')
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
            try:
                drop_idle()            # phones unused for 9 hours must pair again
            except Exception:
                log.exception('idle sessions')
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
    print(f'Laptop address: {local_ips()[0]}   Pairing code: {show_code(pair["pin"])}')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    srv.server_close()


def main(args=None):
    args = sys.argv[1:] if args is None else args
    if '--install' in args:
        install()
    elif '--uninstall' in args:
        uninstall()
    else:
        h = args[args.index('--host') + 1] if '--host' in args else '0.0.0.0'
        p = int(args[args.index('--port') + 1]) if '--port' in args else PORT
        serve(h, p)

from . import link as _link  # noqa: E402 - every part can now call every other part
_link()


__all__ = [n for n in dict(globals()) if not n.startswith('__')]   # pass everything on to the next part
