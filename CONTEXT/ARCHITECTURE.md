# Architecture & decisions

## Stack
- Frontend: vanilla HTML/CSS/JS (ES modules), no build step, no npm. Mobile-first, light/dark via prefers-color-scheme.
- Hosting: GitHub Pages (repo root). Static only.
- Data: Firebase Firestore (free Spark plan) + Firebase Auth email/password with ONE shared family account.
  Firebase JS SDK is loaded from the gstatic CDN (v10.12.2) only when firebase-config.js is filled in.
- Fallback: if firebase-config.js is empty the app runs in LOCAL mode (localStorage, this browser only) so it can be tested immediately.

## Why Firestore (decision 2026-11-15, Claude)
- GitHub Pages is read-only; writing a JSON file in the repo would need a GitHub token in the browser (unsafe).
- Supabase free projects pause after ~1 week of inactivity (bad for a log used irregularly).
- Firestore: no card needed, no pausing, ~1 GiB, ~20k writes/day free, live sync between family phones.
  A refill log is tiny. Thermostat logging at 1/min = 1440 writes/day, still fine; downsample if needed.

## Security model
- "Shared password": Firebase Auth email/password, fixed email in firebase-config.js (FAMILY_EMAIL), password typed by the user.
  The user creates that single user manually in the Firebase console.
- IMPORTANT: also DISABLE sign-up in Firebase Auth settings AND use rules that check the email
  (firestore.rules) - otherwise anyone with the public apiKey could create their own account and pass `request.auth != null`.

## Data model (Firestore collection `entries`)
`{ ts: number (ms epoch), bags: int >= 0, cleaned: bool, restarted: bool, note: string }`
- One document = one line of the paper diary. bags = 0 is allowed for "only cleaned / only restarted" entries.
- Settings: shared ones (horizon, capacity, levelAfter, kgPerBag, defaultBags, skipRestarts) are synced in Firestore doc `meta/settings`
  (and cached in localStorage `pellet.settings`); language is per-device only.
- PWA: manifest.webmanifest + icon.svg + sw.js (network-first, cache fallback) so it can be installed to the phone home screen.
  Bump CACHE name in sw.js and add new files to SHELL when adding files.

## Stats (stats.js, pure functions, no DOM)
- Refill intervals: for consecutive refills (bags > 0) i and i+1, bags_i were consumed during dt_i days
  (assumes the user refills with roughly the same leftover each time).
- Plain average (range) = sum(bags_i) / sum(dt_i) over intervals fully inside the range.
- Weighted average = sum(w_i * bags_i) / sum(w_i * dt_i), w_i = max(0.05, 1 - age_i / horizonDays), age_i = days since interval midpoint.
  Linear fade of old data (user's CPU-burst-estimate idea). Horizon default 14 days, configurable.
- Prediction: rate = weighted rate over ALL entries.
  - If user set "bags in hopper right after a refill" (L): next refill ~ lastRefill + L / rate days.
  - Else assume the usual leftover: next refill ~ lastRefill + lastBags / rate days.
  - Suggested bags = max(1, round(rate * typical gap)), typical gap = mean of the last 5 intervals.
- Outage handling: setting `skipRestarts` (default on) drops intervals that END with a restarted refill from the averages/prediction
  (hopper ran empty, rate would be biased). Chart still shows them in blue.

## Future: thermostat logging (not started)
- No always-on device at home, and the Computherm wireless thermostat has no known API. Options to evaluate with the user:
  1. Check the exact Computherm model (Q-series Wi-Fi models have a cloud app; this "wireless thermo control system" with a relay module probably does not).
  2. Cheap ESP32 (Wi-Fi) near the boiler wiring the receiver's relay/LED to a pin to log heating on/off and post to Firestore (REST) - needs a few euros of hardware.
  3. ESP32 + temperature sensor (DS18B20) for real current temp.
  4. Notifications: free push via ntfy.sh or a Telegram bot, triggered by the ESP32 or a scheduled GitHub Action reading Firestore.
- Failure detection idea: heating requested (set temp > current) for N hours with no temperature rise, or no heating cycles for a long time -> alert.

## Outside-temperature model (added 2026-11-15, weather.js)
- Idea (from the user): winter uses way more pellets, so estimate refills from outside temperature instead of a flat average.
- Data: Open-Meteo (free, no API key, CORS ok). Archive API for old days (`archive-api.open-meteo.com/v1/archive`), forecast API with
  past_days=8 + forecast_days=16 for recent days and the forecast. Hourly `temperature_2m`, `timezone=auto`. Geocoding API for the town search.
  Assumes the browser timezone = the boiler's timezone (times are parsed as local time).
- Storage: observed (past) hours only, in Firestore collection `weather`, ONE DOC PER MONTH (`2026-11`) with fields `d01`..`d31` = array of 24 hourly temps
  (null if missing). Local mode: localStorage `pellet.weather` as { 'YYYY-MM-DD': [24] }. Forecast hours are kept in memory only (forecastMap).
- Sync (user decision 2026-11-15: NOT on every page load / not a main-screen button):
  - Automatic + quiet every time an entry is saved (app.js onSubmit -> syncTemps({quiet:true, extraTs})): fetches only days from the first entry up to
    today that are missing (<20 valid hours) via ONE archive request for the missing range, plus ONE forecast request (last 8 days + 16 forecast days).
  - Settings dialog has "Sync temperatures" (first time after setting location / after importing old entries; same incremental logic) and
    "Re-download all" (force = ignore stored data). A single request covers the whole span, it is not one call per day.
  - On every page load only `loadLive()` runs: ONE cheap forecast request, kept in memory (`liveMap`, no DB writes), so "outside now", the forecast and
    the days since the last stored sync are available to the model/prediction. `getT` layers: weatherMap (stored) then liveMap.
- Location: Settings -> town search (Open-Meteo geocoding) or device GPS; shared settings keys `place`, `lat`, `lon`. Changing location does NOT purge old
  stored temperatures (known limitation).
- Model: for each refill interval, bags/day = k * HDD/day + b, where HDD/day = mean over the interval of max(0, base - T) (hourly resolution).
  Weighted least squares (weight = interval length), k >= 0, b >= 0. `base` (heating limit, 10..20 °C) is chosen by best fit.
  Needs >= 6 usable intervals (<= 20% missing temp hours) and R² >= 0.15, otherwise the app falls back to the old average-based estimate.
  b = baseline use (hot water etc.), k = extra use per degree below base.
- Prediction (`predictWithModel`): walk hour by hour from the last refill (real temps so far, forecast afterwards, recent 7-day mean when the forecast runs out)
  until expected use = bags added (or the "bags in hopper after refill" setting). Suggested bags = expected use over the typical gap (mean of last 5 intervals) after that time.
- Tested in Node with synthetic data (known k, b, base): prediction within ~15 min of truth; base/b trade off a bit, prediction stays accurate.
- UI: "Outside now" + expected use at that temperature, "Temperature model" row (R², intervals, base), scatter chart (use vs mean temp per interval + fitted curve).
- TODO ideas: cost tracking, more weather variables (wind, cloud), per-month residual chart, forecast-based "run out before weekend" warning.

## UI structure (2026-12-06)
- index.html has three `.page` sections (log, stats, settings) switched by `route()` in app.js from location.hash (`#log`, `#stats`, `#settings`, `#log/<entryId>` scrolls to and highlights that entry).
- Icons: inline SVG sprite (`<symbol id="i-...">`) in index.html, used with `<use href="#i-name">`.
- Charts are SVG built in app.js; taps are mapped to the nearest bar/dot (thin shapes are hard to hit on a phone). Selecting one opens `#detailDlg` (bottom sheet).
- Refill merging: stats.js `refillsOf` joins logs with bags > 0 that are within `mergeHours` (shared setting, default 12) of the previous one. Reason: a top-up shortly after a
  refill made the previous refill look used up in hours (28 bags/day spike). Intervals run from the last log of a refill to the first log of the next one and keep their source logs (`from`, `to`).
- Updates: sw.js is network-first with cache 'no-cache'. A running installed app does not reload by itself, so app.js compares ETag/Last-Modified of WATCHED files (HEAD) against the load-time values
  on resume and every 20 min and shows an update banner. When adding a new JS/CSS file, add it to WATCHED in app.js and SHELL in sw.js.
