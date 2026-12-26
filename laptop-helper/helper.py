#!/usr/bin/env python3
"""
Mini Gadget - Laptop Helper (Windows)

Lets the Mini Gadget app on your phone control this laptop over your home Wi-Fi:
media keys, volume, lock, apps, touchpad, keyboard, slides, clipboard, file transfer
and live battery / CPU / RAM status.

Security:
  * Only devices on your local network (private IP addresses) can connect.
  * A phone must be paired with the 10-character code shown on http://localhost:8770 (this laptop
    only). A wrong code makes a new code and pauses pairing for 30 seconds.
  * Everything between phone and laptop is encrypted and signed (parts/secure.py). A phone that has
    not used the app for 9 hours must pair again.
  * The phone can only trigger the fixed actions in parts/actions.py. It cannot run arbitrary commands.

Uses only the Python standard library. Run:  python helper.py

The program itself is in parts/, one file per topic (music, windows, voice notes, server...).
Each part builds on the one before it; the order is in parts/__init__.py.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from parts.run import main  # noqa: E402

if __name__ == '__main__':
    main()
