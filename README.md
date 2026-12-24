# Docker Laptop — Mini Gadget

Turn an old Android phone on a desk stand into a smart desk gadget that also controls your Windows laptop.

**Open the app:** https://akashsingh512.github.io/docker-laptop/

## What's inside

| Folder | What it is |
| --- | --- |
| [`mini-gadget/`](mini-gadget/) | The phone app (an installable PWA): clock, pet, weather, to-do, reminders, focus timer, water, notes, calculator, music, camera, screensaver and a sideways **Dock mode**. Works offline. |
| [`laptop-helper/`](laptop-helper/) | A small Python program for the Windows laptop. It lets the phone control the laptop: media and volume, brightness, apps, shortcuts, touchpad, slides, screen off, shutdown, and a hidden background music player. |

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

It installs Python if needed, puts the helper in `%LOCALAPPDATA%\MiniGadget`, allows the phone through the firewall (one permission prompt), starts it with Windows and opens a page with a QR code and a 6-digit pairing code. In the phone app open **Laptop** and scan the QR code.

**From this repo instead:**

1. Install [Python 3](https://www.python.org/downloads/) (tick "Add Python to PATH").
2. Download this repo (Code → Download ZIP) and unzip it.
3. Open `laptop-helper` and double-click **`Setup (run once).bat`**.
4. In the phone app open **Laptop**, scan the QR code or type the laptop address and the 6-digit code.

Each laptop shows its own pairing code; a phone paired with it controls only that laptop.

Phone and laptop must be on the same Wi-Fi. Nothing goes through the internet; there are no accounts and no paid services.

To remove it, run `laptop-helper/Uninstall.bat`.

## Updating the hosted app

Every push to `main` that changes `mini-gadget/` republishes the site automatically (GitHub Actions → GitHub Pages). On the phone, reopen the app and tap **Update** when it offers.
