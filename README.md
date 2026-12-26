# Docker Laptop — Mini Gadget

Turn an old Android phone on a desk stand into a smart desk gadget that also controls your Windows laptop.

**Open the app:** https://akashsingh512.github.io/docker-laptop/

**Setting it up for someone else?** Give them [SETUP.md](SETUP.md): a one-page guide from install to pairing.

## What's inside

| Folder | What it is |
| --- | --- |
| [`mini-gadget/`](mini-gadget/) | The phone app (an installable PWA): clock and weather, pet, to-do, reminders, notes with voice notes, calculator, laptop controls, screensaver and a sideways **Dock mode**. Works offline. |
| [`laptop-helper/`](laptop-helper/) | A small Python program for the Windows laptop. It lets the phone control the laptop: media and volume, brightness, apps, shortcuts, touchpad, slides, screen off, shutdown, a hidden background music player, and ChatGPT write-ups of voice notes. `helper.py` starts it; the code is in [`parts/`](laptop-helper/parts/), one file per topic. |
| [`tests/`](tests/) | Automatic checks for both (see below). |

## Install on the phone

1. Open https://akashsingh512.github.io/docker-laptop/ in Chrome on the phone.
2. Chrome menu (⋮) → **Add to Home screen** → **Install**.
3. Open it from the home screen. It runs full screen and works offline.

Turn the phone sideways for **Dock mode** (clock, quick-access apps, music controls). Keep Auto-rotate on.

## Set up the laptop helper (Windows)

**Easiest:** on the Windows laptop open https://akashsingh512.github.io/docker-laptop/setup, or paste this into PowerShell:

```powershell
irm https://akashsingh512.github.io/docker-laptop/install.ps1 | iex
```

It installs Python if needed, puts the helper in `%LOCALAPPDATA%\MiniGadget`, allows the phone through the firewall (one permission prompt), starts it with Windows and opens a page with a QR code and a 10-character pairing code. In the phone app open **Laptop** and scan the QR code.

**From this repo instead:**

1. Install [Python 3](https://www.python.org/downloads/) (tick "Add Python to PATH").
2. Download this repo (Code → Download ZIP) and unzip it.
3. Open `laptop-helper` and double-click **`Setup (run once).bat`**.
4. In the phone app open **Laptop**, scan the QR code or type the laptop address and the 10-character code.

Each laptop shows its own pairing code; a phone paired with it controls only that laptop.

**Security.** Pairing uses SPAKE2 (a key exchange with the code mixed in), so the code never crosses the Wi-Fi and a device in the middle gets one guess per try. After that every request and answer is encrypted and signed with the session key (SHAKE-256; `laptop-helper/parts/secure.py` and `mini-gadget/js/secure.js`), and old or repeated requests are refused. A wrong code makes a new code and pauses pairing for 30 seconds; a phone that hasn't used the app for 9 hours must scan again.

Phone and laptop must be on the same Wi-Fi; the phone controls the laptop only over it. There are no accounts and no paid services. Voice notes go to your own ChatGPT account (a temporary chat, deleted afterwards); weather, lyrics and music search use the internet.

To remove it, run `laptop-helper/Uninstall.bat`.

## Tests

Every push to `main` runs the tests first (GitHub Actions). The update goes live only if they all pass.

- `tests/app/`: the phone app in headless Chrome at the phone's screen size, with a fake laptop:
  - every page opens without errors;
  - the dock fits without overlaps, and the pet never covers it;
  - voice notes add only items that match what was said;
  - notes search works;
  - versions and offline files are consistent;
  - pairing, a wrong code, refused unsigned answers and the 9-hour expiry;
  - the phone's encryption gives exactly the helper's bytes (`tests/secure_vectors.json`).
- `tests/helper/`:
  - the helper's parts fit together;
  - its logic (reading ChatGPT's reply, cutting recordings into parts);
  - pairing rules, expiry and refusing changed, repeated or old messages;
  - a real test copy of the server: pairing, encrypted requests, a wrong code, removing a phone.

Run them yourself:

```
node --test --test-concurrency=1 "tests/app/*.test.mjs"     # needs Node 22+ and Chrome or Brave
python -m unittest discover -s tests/helper -t . -v          # set MG_SERVER_TEST=1 to include the server test
```

## Updating the hosted app

Every push to `main` that changes `mini-gadget/` or `laptop-helper/` runs the tests and then republishes the site (GitHub Actions → GitHub Pages). Phones pick up the new version by themselves; it starts the next time the app is fully closed. When you change the app, bump `MG.version` in `mini-gadget/js/app.js` and `CACHE` in `mini-gadget/sw.js` together (a test checks this).
