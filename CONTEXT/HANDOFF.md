# Handoff log (newest first). Every agent: add an entry at the TOP after each work session.

## 2026-12-06 - Claude (UI update)
- Big UI update: 3 pages with a bottom tab bar (Log = new entry + history, Statistics, Settings), hash routing (#log, #stats, #settings, #log/<entryId>).
  Settings is now a page that saves on change (no dialog). Export/import, install and logout moved into Settings.
- SVG icon sprite in index.html (no emojis), toast + button pop + row highlight after saving, custom delete confirm, "Cleaned (soot)" -> "Cleaned", shorter mobile layout.
- Statistics: tapping a bar (use per interval) or a dot (use vs temperature) opens a bottom sheet with the interval, its logs and a "Show in history" button per log.
- The huge bags/day spike came from two refills a few hours apart (2026-12-01 13:16 and 15:50): the first 3 bags were divided by 2.6 h = 28 bags/day. Fix: stats.js
  refillsOf() merges refills closer than `mergeHours` (setting, default 12) into one refill; intervals start at the last log of a refill.
- Update prompt: app.js compares ETag/Last-Modified of the app files (HEAD, no-store) with the values from load time on resume and every 20 min; if they differ a banner
  offers "Update" (clears caches, reloads). sw.js now fetches with cache 'no-cache' (CACHE bumped to pellet-v4).
- Tested in headless Firefox with the real CSV data (screenshots of all pages + the detail sheet); cloud login, history jump scrolling and the update banner were not exercised.

## 2026-11-15 (fifth session) - Claude
- User feedback on the weather feature: temperature sync must NOT be a routine button press. It should add the missing days' temps automatically
  whenever an entry is logged; the button is only for the first-time full sync (or a manual re-sync) and belongs in Settings (big history pull since the
  first refill was around June/July).
- Done: sync button moved to Settings (+ "Re-download all" = force); automatic quiet incremental sync after every saved entry; page load only does one
  light forecast request in memory (liveMap), no DB writes; removed the per-page-load auto sync. Details in ARCHITECTURE.md.
- Order for the user: import old book -> set location in Settings -> press "Sync temperatures" once. After that everything is automatic.


## 2026-11-15 (fourth session) - Claude
- Filled firebase-config.js with the user's web config (project pellet-tracker-fbf32); user created the shared-password account.
- Created GitHub repo albertUnc/pellet-tracker (public: required for free Pages), pushed, enabled Pages via `gh api`.
  Live URL: https://albertunc.github.io/pellet-tracker/ . gh CLI is logged in on the user's PC. Commit and push after every change.
- Repo is public, so CONTEXT/ is public too: do not put secrets or personal data in it (the Firebase web config is not secret).


## 2026-11-15 (third session) - Claude
- User said: trust the code, no need to come back for testing; leave ALL thermostat stuff out for now and come back when everything else is done.
- Added: skipRestarts setting (stats.js intervalsOf/plainRate/weightedRate take a skipRestarts flag), overdue-refill warning, blue bars for restart
  intervals, shared settings via Firestore meta/settings (store.js subscribeSettings/saveSettings), PWA files (manifest, icon.svg, sw.js).
- Everything non-thermostat is now done in code. Remaining steps need the user (Firebase project, GitHub Pages) - see PROGRESS.md.
- Do NOT start thermostat work until the user asks.


## 2026-11-15 (later) - Claude
- User tested local mode: UI and buttons fine. Asked me to continue.
- Added "since last cleaning" stat (stats.js sinceClean) and an SVG bar chart of bags/day per refill interval (app.js renderChart). Untested in browser.
- Cloud (Firebase) mode is still untested: needs the user to create the Firebase project (README steps).
- Next for whoever continues: help user with Firebase + GitHub Pages deploy, then sync settings via Firestore, then Phase 3 questions.

## 2026-11-15 - Claude (chat, Desktop Commander file access)
- Interviewed the user, recorded answers in REQUIREMENTS.md.
- Chose Firebase Firestore + shared-password auth (reasons in ARCHITECTURE.md).
- Wrote the whole Phase 1 app (vanilla JS modules). I could NOT run it, so expect small bugs: please run
  `python3 -m http.server 8000` in the project folder and test in a browser first.
- Things to double check: datetime-local handling, Firestore `setDoc` replacing whole docs on edit,
  `dialog` close -> settings save, Hungarian wording (written by an AI, user may want to fix).
- Next: see PROGRESS.md "Next". Do not start Phase 3 before asking the user about thermostat hardware.
