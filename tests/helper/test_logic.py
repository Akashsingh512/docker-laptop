"""Pieces of the helper that work without touching the laptop: reading ChatGPT's reply, cutting a
recording into parts, file names, the prompt. Windows only (the helper loads Windows libraries)."""
import io
import os
import struct
import sys
import tempfile
import unittest
import wave

ROOT = os.path.join(os.path.dirname(__file__), '..', '..', 'laptop-helper')

if sys.platform == 'win32':
    sys.path.insert(0, ROOT)
    import parts.run as H  # noqa: E402
else:
    H = None


def wav(seconds, rate=16000):
    b = io.BytesIO()
    with wave.open(b, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(struct.pack('<h', 0) * int(seconds * rate))
    return b.getvalue()


def secs(b):
    with wave.open(io.BytesIO(b)) as w:
        return w.getnframes() / w.getframerate()


@unittest.skipIf(H is None, 'the helper runs on Windows')
class Logic(unittest.TestCase):
    def test_reply_with_reminder_quotes(self):
        m = H._ai_parse('TITLE: Shopping\nSUMMARY:\n- [ ] Buy milk\n- Budget is small\n'
                        'REMINDERS:\n- 2026-12-27 17:00 | Call the plumber | "call the plumber at five"\n'
                        'TRANSCRIPT:\ntomorrow buy milk and call the plumber at five')
        self.assertEqual(m['title'], 'Shopping')
        self.assertIn('- [ ] Buy milk', m['summary'])
        self.assertEqual(m['reminders'], [{'at': '2026-12-27 17:00', 'text': 'Call the plumber', 'quote': 'call the plumber at five'}])
        self.assertEqual(m['transcript'], 'tomorrow buy milk and call the plumber at five')

    def test_reply_without_reminders(self):
        m = H._ai_parse('TITLE: Idea\nSUMMARY:\n- A thought\nREMINDERS:\n- none\nTRANSCRIPT:\njust a thought')
        self.assertEqual(m['reminders'], [])
        self.assertEqual(m['title'], 'Idea')

    def test_prompt_asks_for_quotes(self):
        p = H._ai_prompt('call mum at six', 'en-IN', False)
        self.assertIn('REMINDERS', p)
        self.assertIn('exact words', p)
        self.assertIn('call mum at six', p)

    def test_long_recording_is_cut_into_parts(self):
        parts = H._wav_parts(wav(400), 150)
        self.assertEqual(len(parts), 3)
        self.assertAlmostEqual(sum(secs(p[0] if isinstance(p, tuple) else p) for p in parts), 400, delta=1)

    def test_short_recording_stays_whole(self):
        self.assertEqual(len(H._wav_parts(wav(9), 150)), 1)

    def test_note_ids_and_file_names(self):
        self.assertEqual(H._note_id('ab-12/../x'), 'ab-12x')
        with self.assertRaises(ValueError):
            H._note_id('../')
        self.assertEqual(H.safe_name('..\\evil/<name>?.txt'), '_name__.txt')
        with tempfile.TemporaryDirectory() as d:
            open(os.path.join(d, 'a.txt'), 'w').close()
            self.assertEqual(os.path.basename(H.unique_path(d, 'a.txt')), 'a (1).txt')

    def test_paths(self):
        self.assertTrue(os.path.isfile(os.path.join(H.HERE, 'helper.py')))
        self.assertTrue(os.path.isfile(os.path.join(H.APP_DIR, 'index.html')))


if __name__ == '__main__':
    unittest.main()
