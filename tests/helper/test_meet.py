"""Google Meet's "Raise hand" (Ctrl+Alt+H) and leave, in a real browser window of its own with a temporary
profile. Checks that the page really gets Ctrl+Alt+H, also on keyboard layouts where those keys type a letter.
The window opens for a few seconds and gets the keys, so it only runs with MG_SERVER_TEST=1."""
import os
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

RUN = sys.platform == 'win32' and os.environ.get('MG_SERVER_TEST')
BROWSERS = [r'C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe', r'C:\Program Files\Google\Chrome\Application\chrome.exe']
PAGE = '''<!doctype html><meta charset="utf-8"><title>Meet - mg-test-page</title><body tabindex="0">
<script>addEventListener('keydown',e=>{if(e.key.length<3||e.key==='AltGraph')document.title='Meet - mg-test-page '+(e.ctrlKey?'C':'')+(e.altKey?'A':'')+' '+escape(e.key)});</script>'''

if RUN:
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'laptop-helper'))
    import parts.run  # noqa: F401,E402
    from parts import events as E  # noqa: E402
exe = next((b for b in BROWSERS if os.path.exists(b)), None)


@unittest.skipUnless(RUN and exe, 'set MG_SERVER_TEST=1 to open a test browser window')
class Meet(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='mg-test-', ignore_cleanup_errors=True)
        page = os.path.join(self.tmp.name, 'meet.html')
        with open(page, 'w', encoding='utf-8') as f:
            f.write(PAGE)
        si = subprocess.STARTUPINFO(dwFlags=subprocess.STARTF_USESHOWWINDOW, wShowWindow=4)      # show without taking focus
        self.proc = subprocess.Popen([exe, f'--user-data-dir={self.tmp.name}\\p', '--no-first-run', '--no-default-browser-check',
                                      '--window-position=80,80', '--window-size=520,360', '--app=file:///' + page.replace('\\', '/')], startupinfo=si)
        self.win = self.wait(lambda t: 'mg-test-page' in t)
        time.sleep(1.5)                    # the page must be listening before keys arrive

    def tearDown(self):
        # the browser may hand over to another process: close every one that uses this test's own profile
        subprocess.run(['powershell', '-NoProfile', '-Command', "Get-CimInstance Win32_Process | ? { $_.Name -match 'brave|chrome' -and $_.CommandLine -like '*"
                        + os.path.basename(self.tmp.name) + "*' } | % { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"], capture_output=True)

    def mine(self):
        found = []                         # not open_windows(): it leaves out windows that are off the screen

        def cb(h, _):
            t = E._window_title(h)
            if 'mg-test-page' in t and E.user32.IsWindowVisible(h):
                found.append({'id': int(h), 'exe': os.path.basename(exe), 'title': t})
            return True
        E.user32.EnumWindows(E._WNDENUMPROC(cb), 0)
        return found[0] if found else None

    def wait(self, ok, secs=12):
        end = time.time() + secs
        while time.time() < end:
            w = self.mine()
            if w and ok(w['title']):
                return w
            time.sleep(0.2)
        raise AssertionError(f'the page did not change: {self.mine()}')

    def test_keys(self):
        h = self.win['id']
        layout = E._layout_of(h)
        with mock.patch.object(E, 'open_windows', lambda n=40: [self.win]), mock.patch.object(E, 'focus_window', self.front):   # never your own meeting
            E.meet_action('hand', h)
            self.assertTrue(self.wait(lambda t: t != self.win['title'])['title'].endswith(' CA h'), self.mine())
            self.assertEqual(E._layout_of(h), layout, 'the keyboard layout is put back')
            self.assertEqual(E.meet_action('leave', h), 'Left the call')
        end = time.time() + 5
        while self.mine() and time.time() < end:
            time.sleep(0.2)
        self.assertIsNone(self.mine(), 'the Meet tab closed')

    def front(self, h):
        if not E._focus(h):
            self.skipTest('Windows kept another window in front')
        time.sleep(0.5)

    def test_no_meeting(self):
        with mock.patch.object(E, 'open_windows', lambda n=40: [{**self.win, 'title': 'Inbox - Brave'}]):
            with self.assertRaises(ValueError):
                E.meet_action('hand')
        with self.assertRaises(ValueError):
            E.meet_action('mute-everyone')


if __name__ == '__main__':
    unittest.main()
