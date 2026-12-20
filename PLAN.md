# Parents' Tablet: Plan

**Source of truth.** Changes need Tom's agreement.

## What it is
A Samsung Galaxy Tab A11+ for **Gene and Peggy** that shows:
1. **Family photos**, as a slideshow.
2. **Today's medications**, a separate list for each of them, with big check boxes and alarms.
3. **Call Tom** buttons that open Google Meet.

Tom gets an **email** when meds are added, changed or deleted, and when a dose hasn't been ticked off in time.

> This is a reminder aid, not a medical device. The pharmacy label and the doctor's instructions always come first.

## How it works
- **Google Apps Script** is free Google code that runs inside the parents' Google account. It acts as the "brain": it serves the screen, stores the meds and sends emails. There's no server to rent and no monthly fee.
- **Storage** uses Apps Script's built-in storage space (PropertiesService), so there's no spreadsheet. It holds the med schedule, the tick-off log and the change history. Anything older than **90 days** is cleared automatically, because the space is small (about 500 KB).
- **One web page** works on both the tablet and Tom's phone.
- **Photos** come from a **Google Drive folder** that Tom adds to from his phone. (Google Photos stopped letting apps read albums in 2025. Drive still works.)
- **Code** lives in this GitHub repository. It's sent to Apps Script with **clasp**, Google's free upload tool that runs on Node.js, which Tom already has. That way GitHub always holds the real copy.

## Medications
- Each person has **time slots**, for example *Wake up*, *Morning*, *With dinner* and *Bedtime*. Each slot has an alarm time and an optional note.
- Each medication has: name (brand name in brackets), strength, how many to take ("4 tablets = 1000 mg"), an optional note ("take after food"), a slot, and whether it's **daily** or **weekly** (with the day for weekly ones).
- **Warning notes** stand out in red, for example a hazardous-handling warning.
- **Wait timers:** a slot can say "nothing else for 2 hours". After it's ticked, the next slot shows *"Next meds at 9:12"*.
- **Check boxes:** tapping one marks a dose as taken and records the time. Tapping again undoes it.
- **Edit Meds:** a large button opens a simple form with name, dose, person, and slot or time picked with big tap buttons.
  - **No PIN** (Tom's decision, 22 Nov). Anyone using the tablet can edit; every change still emails Tom and has Undo.
  - Deleting asks "Are you sure?" first.
  - Every add, edit and delete emails Tom and is saved in **change history**, with an **Undo** button.
- **Med lists are never stored in GitHub.** They live only in the parents' Google account. Tom (or Claude, from a list Tom gives) enters them through the Edit Meds form.

## Alarms and alerts
- At each slot time, the tablet plays a chime and shows a big banner ("Gene: Morning meds") until the doses are ticked.
- If a slot isn't fully ticked **30 minutes** after its time, Apps Script emails Tom ("Gene hasn't ticked Morning meds"). Gmail on Tom's phone shows it as a notification.
- The tablet stays plugged in with the screen always on, and the app is pinned to the screen so it can't be closed by accident. These are free, built-in Android settings.

## Calling
- **"Call Tom"** buttons show Tom's photo and open Google Meet.
- Tom calls them from his own Meet app as normal, and it rings on the tablet.
- Before building this, Claude will research the most reliable way to make one tap ring Tom's phone (see Open decisions).

## Removing bloatware and spyware
- A step-by-step guide for Tom's PC using **ADB**, Google's free tool for controlling an Android device over USB.
- Unwanted Samsung, Microsoft and carrier apps are switched off. Nothing is "rooted" (hacked open), so security updates keep coming and anything can be switched back on.
- Turn off ad tracking, diagnostics and "Customization Service" in Settings.

## Roadmap (one step at a time, each its own pull request)
Order changed 2026-11-22: step 2 first, then step 1, then 3 to 6.

- [x] **0. Plan agreed** (merged 2026-11-22)
- [x] **2. Meds screen**
  - [x] Home screen mockups made (`docs/mockups/`). Tom chose **C+A**: photos full screen most of the day, and the screen switches to the meds lists by itself when meds are due, then back to photos once everything is ticked. **No chime** on the switch unless it's part of the normal alarm.
  - [x] Build (4 small PRs, in order; plan agreed by Tom 2026-11-22):
    - [x] **2a. Setup:** Apps Script project in the tablet's Google account, linked to this repo with clasp. Tom: make the tablet Google account and run one clasp login on his PC (Claude walks him through it).
    - [x] **2b. Data and screens:** med storage, today's lists with check boxes, wait timers, C+A home screen.
    - [x] **2c. Edit Meds (no PIN):** list, form, editable slot times, delete check, email to Tom on every change.
    - [x] **2d. History and cleanup:** history with Undo, 90-day cleanup.
  - Gene's and Peggy's real med lists are entered through the Edit Meds form (or local-only loader). They never go in GitHub.
- [x] **1. Tablet cleanup guide:** debloated Galaxy Tab A11+ with ADB and set privacy settings (`docs/TABLET-CLEANUP.md`)
- [x] **3. Alarms and missed-dose emails:** gentle chime (1 repeat), Snooze + Dismiss-for-today banner, per-person blue/purple due-slot outlines on white, quiet hours 9pm–8am, missed-dose email after 2h, 9pm daily summary, configurable Settings
- [x] **4. Photo slideshow & Family Videos:**
  - **Pictures:** Drive folder slideshow (all 1,890+ Drive photos randomly shuffled via fast Drive REST API v3, cookie-free `lh3` URLs + server-side fallback), configurable **Picture Cycle Time** in Settings (default 6s), **`◀ Back` / `⏸ Pause` / `Next ▶`** controls (kept unobstructed via a compact bottom-left **`💊 Meds due · View →`** notification pill), left-side vertical subfolder album buttons (`All`, `Boys`, etc.), + email-to-Drive auto-import — verified live on tablet
  - **Special Day Greetings & Ravens Game Days:** Option A Greeting Card Popup (with optional Google Drive picture) + All-Day Festive Strip (`Open Card`), managed in **`⚙️ Settings`** (sharded in `pt_greetings_v1`), auto-calculating yearly floating dates (Mother's Day, Father's Day, Thanksgiving, Easter) + fixed birthdays/holidays, and auto-syncing the **2026 & 2027+ Baltimore Ravens football schedule** (opponent, kickoff time ET & TV network) from ESPN
  - **Videos (`▶️ Videos` tab + `🎥 New Family Video` banner):** 629 family videos extracted into `Parent Tablet Videos`; scrollable 4×5 preview thumbnail grid sorted by **`Upload Date`** or **`Most Recently Viewed`**, 1-click **`✓ Mark All Seen`** watermark, auto-marked watched on open, enlarged full-brightness native `<video>` player with loading spinner/countdown, top-right red `✕`, and **`⏪ -10s` · `⏸ Pause / ▶ Play` · `⏩ +10s` · `🔉 Vol −` · `🔊 Vol +`** controls below
  - **Family Tree (`🌳 Family Tree` tab):** Loads `.html` family tree files directly from a Google Drive folder (`treeFolderId` in `⚙️ Settings`, keeping private genealogy data out of GitHub), with **`🔍 − Zoom Out` · `🔍 + Zoom In` · `⛶ Whole Tree`** top toolbar, second-row green-outlined / green-filled page buttons for all indexed `.html` pages, 1-finger drag pan + 2-finger pinch zoom, tap-person popout detail cards (`🔠 Larger Text`, `Hide/Show Ancestors`), and top-right red **`✕ Close`** button
- [x] **5. Call & To Do:** Call page with server-side Drive avatar thumbnails, Google Voice (`tel:`) + Google Meet app (`intent:` + Gmail auto-copy per contact) — 1-time Meet calls completed — plus `New` Phone dialpad / Video email modal; To Do List with `🎤 Voice` verified working on tablet + spaced `✎ Edit` / `✕ Delete` buttons
- [x] **6. Tablet setup, 3-pass code scrub, and handover:**
  - Three-pass full code scrub completed (`@65`, 12/12 unit tests passing): sharded `PropertiesService` keys under 9 KB limit, 24/7 midnight rollover, 5-min kiosk idle auto-return, 5-min remote auto-reload (`APP_BUILD_VERSION`), sequential dose queue, offline retry recovery
  - Fully Kiosk Browser PLUS running banner-free **2B GitHub Pages** frontend (`docs/app/index.html`), `Regain Focus Timer = 1800` (30m), Samsung Assistant Menu floating Home circle (rounded square inside clear circle), `📶 Wi-Fi Networks` + `🔊 Sound & Volume` buttons in Settings, Lock screen = **Swipe**, One UI updated, `Auto download over Wi-Fi` OFF, both parents' home Wi-Fi networks pre-loaded, and 1-page printable cheat sheet ready (`docs/cheat-sheet.html`, `docs/HANDOVER.md`)

## Next steps (where to pick up)
1. **Remote screen control (next in-person visit with tablet):** Set up remote screen viewing/control on the Galaxy Tab A11+ (e.g., unattended RustDesk, TeamViewer Host, or Fully Cloud remote admin) so Tom can remotely view and control the physical tablet screen when needed.
2. **Link Family Tree Drive folder:** Paste `Parent Tablet Family Trees` folder URL into **`⚙️ Settings → Family Tree Drive Folder URL / ID (.html files)`** and verify `.html` pages appear as green buttons under the zoom bar on **`🌳 Family Tree`**.
3. **Waiting on / optional:** Add Doctor phone number in **⚙️ Settings** once received, and optionally add `Matt and Katie` / `Laura and Tom` photo subfolders in Drive.

## Alarm options: discuss with Tom before step 3
Every option must be easy for older adults. Pick the simplest defaults and keep any controls large and obvious.
- **Type:** gentle chime, louder bell, or a spoken message ("Gene, time for your morning pills")?
- **Duration:** ring once, repeat every few minutes until ticked, or stop after a set time?
- **Volume:** fixed loud volume set by the app, or follow the tablet's volume? Should it get louder if ignored?
- **Mute / snooze:** a big "Snooze 10 min" button? A quiet-hours time (for example overnight)? Who can turn it off?
- The switch to the meds screen itself is silent (Tom, 2026-11-22).

## Notes for building step 2
- Tablet: Galaxy Tab A11+ (**Model `SM-X230`, Gray, 128 GB, SKU `SM-X230NZAYXAR`**; hardware Serial No stored locally in gitignored `TABLET-PRIVATE-NOTES.md`), 1920x1200 screen, about **1280x800 in web page units**. Mockups are drawn at that size.
- Gene's med list came from Tom as a PDF (13 Sept 2026). It is **not** in the repo (health data). Ask Tom to re-share it when entering meds. What it needs from the app:
  - four daily slots (Wake up, Morning, With dinner, After 8 pm / bedtime)
  - a **2-hour "nothing else" wait** after the Wake up dose
  - a **red hazardous-handling warning** on one med
  - notes like "empty stomach", "after food", "may take with snack"
  - doses shown as "4 tablets = 1000 mg"
  - one **weekly injection** on **Saturday** (not in the pill box)
- Peggy's med list came from Tom as photos (23 Nov 2026). It is **not** in the repo (health data). What it needs from the app:
  - two daily slots (Morning, Bedtime)
  - an **As Needed** section shown on screen
  - one **2x/week** med (**Monday and Thursday**)
  - a **red pre-dose warning** ("Check HR + BP before taking; hold for HR < 60 BPM")
  - notes like "take before meals", "do not crush, chew, or split"
  - (Tom confirmed: 40 mg on evening cholesterol med; Morning for Baby Aspirin.)
- The mockup files use example names only. Regenerate the pictures with `node docs/mockups/shot.js`.
- Apps Script pages run inside a frame. Browsers only play sound after one tap, so the tablet will need a one-time "Tap to start" after it restarts.
- Fonts must be bundled with the app (Inter is the mockup font; it's free to use).

## Costs
Everything used is **free** except **Fully Kiosk Browser PLUS** (~US$9 one-time, approved and installed 2026-11-26).

## Open decisions / extras
- **Reconsider later:** Web App access is currently set to **Anyone** (so it opens cleanly on tablet + phone); revisit locking down to **Only myself** later.
- **Tablet Android OS auto-updates (disabled 2026-11-27):** Installed pending One UI update, then turned OFF `Settings → Software update → Auto download over Wi-Fi` on the Galaxy Tab A11+ (Wi-Fi-only tablet) so overnight reboots don't interrupt kiosk mode. **Reminder:** OS updates cannot be run remotely — if app/WebView/tablet issues appear later, check & install Android OS updates manually in person on the tablet.
- **Settings links remaining:** Add Doctor phone number in **⚙️ Settings** when received.
