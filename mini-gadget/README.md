# Mini Gadget: setup guide

Everything inside this `mini-gadget` folder is the app. No server code, no login, no paid services.

## 1. Put it online with HTTPS (free, about 10 minutes)

The phone needs an **https://** address. Without it, Chrome won't install the app, keep the screen on, read the tilt sensor or work offline.

### Option A: Netlify Drop (easiest)
1. On your PC, go to **https://app.netlify.com/drop** and sign up free (Google login is fine).
2. Drag the whole **`mini-gadget`** folder onto the page.
3. After a few seconds you get a link like `https://something-123.netlify.app`. That's your app.
4. Optional: Site settings → Change site name → for example `my-mini-gadget`.
5. **To update later:** open the site in Netlify → Deploys → drag the folder in again.

### Option B: GitHub Pages
1. Create a free account at **github.com** → **New repository** → name it `mini-gadget` → Public → Create.
2. Click **"uploading an existing file"** and drag in everything *inside* the `mini-gadget` folder (index.html, sw.js, the css/js/icons folders and the rest) → **Commit**.
3. Repository **Settings → Pages** → Source: *Deploy from a branch* → Branch: `main`, folder `/ (root)` → Save.
4. Wait 1–2 minutes. Your link: `https://YOUR-USERNAME.github.io/mini-gadget/`

## 2. Install it on the Lava Z3
1. Open the link in **Chrome** on the phone.
2. Tap **⋮** (top right) → **Install app** (or **Add to Home screen**) → **Install**.
3. Open **Mini Gadget** from the home screen. It opens **full screen** with no address bar and no status bar.
4. Once it has opened one time with internet, it also opens without internet.

**Tip for the stand:** Android Settings → Display → Screen timeout can stay as it is, because the app keeps the screen on by itself (the ☀️ Awake tile). Keep the charger connected.

## 3. Updating the app later
Upload the new files the same way. Next time the app opens it shows **"A new version is ready → Update"**. If it doesn't, close the app fully and open it again.
(Developers: change the `CACHE` name at the top of `sw.js` whenever you change files.)

## 4. Backup
Settings → **Export backup** saves a `.json` file to your Downloads folder. Keep a copy somewhere safe. **Import backup** restores it, even on a new phone.
Your data lives only inside Chrome on this phone. If you uninstall the app or clear Chrome's data, it's gone unless you have a backup.

## Laptop control (Laptop tile)

The phone becomes a control deck for your Windows laptop: media and volume, lock, sleep, apps, your own shortcut buttons, a touchpad and keyboard, a slides remote, live battery/CPU/RAM status, and sending text, links and files.

**One-time setup on the laptop**
1. Keep the `laptop-helper` folder next to the `mini-gadget` folder (as it is now).
2. Double-click **`laptop-helper\Setup (run once).bat`** and click **Yes** on the admin prompt. Admin is needed once, to let your phone through Windows Firewall.
3. A page opens with your **laptop address** and a **6-digit pairing code**. Later you can reopen it from the desktop icon **"Mini Gadget - Pair phone"**.
4. The helper now starts by itself every time you log in to Windows.

**On the phone:** Laptop tile → type the address and code → **Connect**. Phone and laptop must be on the **same Wi-Fi**.

**If the phone can't connect**
- Chrome may ask *"wants to connect to devices on your local network"* — tap **Allow**.
- If it still fails, tap **Open control page ↗**. That opens the same Laptop screen directly from the laptop. It works the same; it just opens in Chrome instead of inside the app.
- If the laptop's address changes (after a router restart), open the pairing page on the laptop and use **Status → Change address** on the phone.

**Safety:** only phones on your Wi-Fi that entered the code can control the laptop. They can only use the fixed buttons; they can't run programs you haven't allowed. Remove a phone, or stop the helper, from the pairing page. `Uninstall.bat` removes everything.

**Add your own apps:** edit `%APPDATA%\MiniGadgetHelper\config.json` on the laptop and add, for example, `"apps": {"spotify": "spotify:", "word": "winword"}`. Then use an "Open app" button with that name.

## What a browser app can't do (please read)

| Thing | Works? | Details |
|---|---|---|
| Reminders when the app is **closed** | ❌ No | Browsers can't reliably wake a closed web app at a set time. Reminders will pop up while the app is open on the stand. For must-not-miss alarms, also use the phone's Clock or Google Calendar. |
| Focus-timer sound if you switch to another app | ⚠ Partly | Chrome slows timers in the background. The timer still knows the correct end time, but the alarm sound plays when you come back to the app. With the app open on the stand, it works normally. |
| Keep screen on | ✅ While the app is on screen | Released when you leave the app; switched back on when you return. |
| Full screen | ✅ When installed | In a normal Chrome tab, the first tap makes it full screen. |
| Tilt / shake for the pet | ✅ On HTTPS | Doesn't work on a plain `http://` address. |
| Weather offline | ✅ Shows last saved data | Live data needs internet. |
| Music: your own songs | ✅ | Pick songs with **＋**. They're copied into the app so they stay after a restart (turn off "Save songs in the app" to save space). The app can't scan your whole music library by itself. Songs are **not** in the backup file because they're too big; keep your original files. |
| Music: lock-screen controls | ✅ | Play/pause/next appear on the lock screen and notification bar. |
| Music: YouTube Music / Spotify | ✅ Plays inside the app | Paste a link, tap a saved link, or use Share → Mini Gadget, and it plays right inside Mini Gadget. YouTube plays full songs, but a few owners block this (you'll get an "Open app" button for those). YouTube stops if you switch to another app or turn the screen off. Spotify plays full songs only if you're logged in at open.spotify.com in Chrome; otherwise you get 30-second previews. Search runs through the laptop helper: YouTube search needs nothing, Spotify search needs a free Spotify developer key (entered once in the app). |
| Music: "Share → Mini Gadget" | ✅ After installing | Works only once the app is installed from Chrome. If it doesn't appear in the share list, restart the phone once. |
| Camera and voice notes | ✅ On HTTPS only | Chrome allows the camera and microphone only on `https://` (Netlify) or localhost — **not** on `http://192.168.x.x:8770`. Fix for the local address: chrome://flags/#unsafely-treat-insecure-origin-as-secure → add the address → Enabled → relaunch. |
| Camera photos | ✅ | Photos download to the **Downloads** folder (Gallery shows them under "Downloads"), not to the Camera folder. |
| Laptop control | ✅ Same Wi-Fi only | Needs the helper running on the laptop. Doesn't work over mobile data or from outside home. Locked laptop: only status works; keys and mouse are blocked by Windows until you unlock. |
| Vibration | ✅ | Works on Android Chrome after you have tapped the app at least once. |

## Testing on a PC (optional)
In this folder run `python -m http.server 8080`, then open `http://localhost:8080` in Chrome. The pet follows your mouse when there's no tilt sensor.
