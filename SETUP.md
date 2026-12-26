# Mini Gadget: setup guide

Turn an Android phone on a desk stand into a clock, notes and to-do gadget that also controls your
Windows laptop: music, volume, brightness, apps, shortcuts and more. It takes about 10 minutes.

## What you need

- An **Android phone** with Chrome. An old phone on a stand is ideal.
- A **Windows 10 or 11 laptop**. (Mac is not supported.)
- The phone and the laptop on the **same Wi-Fi**.
- Optional, for voice notes: a **ChatGPT account** (the free one works) and **Brave, Chrome or Edge** on the laptop.

There are no sign-ups and no paid services.

## 1. Install the app on the phone

1. Open **https://akashsingh512.github.io/docker-laptop/** in Chrome on the phone.
2. Chrome menu **⋮** → **Add to Home screen** → **Install**.
3. Open **Mini Gadget** from the home screen. It runs full screen.

## 2. Install the helper on the laptop

1. On the laptop, open the **Start** menu, type **PowerShell** and open it.
2. Paste this line and press Enter:

   ```powershell
   irm https://akashsingh512.github.io/docker-laptop/install.ps1 | iex
   ```

3. Windows asks once for permission to let the phone through the firewall. Choose **Yes**.

The helper installs Python if needed, starts with Windows from now on, and opens a page with a
**QR code** and a **6-digit pairing code**. You can open that page again any time from the desktop
icon **Mini Gadget - Pair phone**.

## 3. Pair the phone

On the phone: **Laptop** card → **Scan QR code** → point it at the laptop screen.
(Or type the laptop address and the 6-digit code shown on the page.)

That's it. The Laptop card now controls the laptop.

## Using it

- **Dock mode:** turn the phone sideways on its stand. You get a big clock, music controls and laptop
  shortcuts. Keep **Auto-rotate** on in the phone's quick settings.
- **Voice notes:** Notes → **Voice note**. The first time, tap the account chip in the recorder →
  **Sign in or switch login**, and sign in to ChatGPT in the window that opens on the laptop.
  ChatGPT then writes up each recording, and to-dos and reminders are added for you. Anything that
  doesn't match your exact words is marked ⚠ for you to check.
- **Updates** arrive by themselves. The new version starts the next time the app is fully closed
  (swiped away from recent apps, or the phone restarts).

## If something doesn't work

| Problem | Fix |
| --- | --- |
| The phone can't find the laptop | Check both are on the same Wi-Fi. Many office and guest Wi-Fi networks block devices from seeing each other; try a different network or a phone hotspot. |
| It worked, then stopped after changing Wi-Fi | Open the pairing page on the laptop (desktop icon) and scan the QR code again. |
| The firewall question was missed | Run the PowerShell line again and choose **Yes**. |
| Dock mode doesn't appear | Turn on Auto-rotate, and check Settings → **Dock mode when turned sideways**. |
| Voice notes say "Sign in" | Open the recorder's account chip → **Sign in or switch login**, and sign in on the laptop. |

## Privacy and safety

- The phone controls the laptop only over your own Wi-Fi, and only after pairing with the laptop's code.
  The code changes each time it is used.
- The phone can only press the helper's fixed buttons. It cannot run other programs or commands.
- Voice note recordings go to **your own** ChatGPT account, in a temporary chat that is deleted afterwards.
  Weather, lyrics and music search use the internet. Nothing else leaves your Wi-Fi.
- On a shared office Wi-Fi, other people on that network could in principle see the traffic.
  Use it on networks you trust.

## Remove it

On the laptop, run **Uninstall.bat** from `%LOCALAPPDATA%\MiniGadget\laptop-helper`. On the phone,
long-press the app icon → **Uninstall**.
