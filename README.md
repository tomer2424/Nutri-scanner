# Nutri Scanner

A prototype: scan a food product's barcode, then enter how many grams you're eating and get the nutrition values scaled to that weight. Data comes from [Open Food Facts](https://world.openfoodfacts.org/).

Plain HTML, CSS and vanilla JS. No build step, no dependencies to install — the repo root *is* the site.

**Live:** https://tomer2424.github.io/Nutri-scanner/

## Running it locally

```bash
python -m http.server 8000
# then open http://localhost:8000
```

`localhost` counts as a secure context, so the camera works there. Opening the same server over your LAN address (`http://192.168.x.x:8000`) will **not** work — see below.

## Tests

```bash
node test/run.mjs             # 446 checks, including the live API contract
node test/run.mjs --offline   # 442 checks, no network needed
```

No dependencies and no test framework — just Node. `app.js` exports nothing and touches the DOM at load, so [test/harness.mjs](test/harness.mjs) stubs the handful of browser APIs it uses, imports **the real file**, fires the listeners it registered, and reads back what it rendered. Nothing in the suite reimplements the app's logic, so a check passing means the shipped code works.

Two deliberate choices worth knowing before you extend it:

- **Arithmetic runs against a recorded fixture**, not the live database. Open Food Facts is crowd-sourced and editable; if someone corrects Nutella's entry, asserting `270 kcal` against the live API would fail for reasons that have nothing to do with our code. The live API is still checked, but for its *contract* — that `status: 1` still comes back and all eight nutriment keys `app.js` reads are still present and numeric. That's the thing that would otherwise break silently.
- **The harness loads `app.js` as a copied `.mjs`.** This isn't incidental. The repo has no `package.json`, so Node treats a bare `.js` as CommonJS, and the CJS cache keys on filename alone — `?v=` cache-busting is silently ignored, the module never re-executes, and a "reload" test passes by reading stale text. That exact false pass hid a real bug during development. For the same reason, any check that reads rendered text after a reload should scribble a sentinel over it first, so "unchanged" can't masquerade as "correctly re-rendered".

The suite covers the scan-first flow end to end (a stubbed camera and `BarcodeDetector` walk it through home → scanning → loading → results → credited), the tab bar and options menu (including leaving mid-scan, mid-lookup and mid-permission-prompt), where each element lives in the markup, weight validation on the results screen, scaling, kJ→kcal conversion, UPC-A/EAN-13 normalisation in both directions, the daily counter, the daily log (logging from both add routes, delete-decrements-total, zero clamping, and the counter-equals-log-sum invariant), saved quick-add meals (including id collisions under a frozen clock, malformed stored rows, and untrusted product names), teaching the app a product (validation, the network being skipped, UPC-A/EAN-13 matching, fixing one, corrupt and hostile storage), correcting a database product (the toggle keeping the weight, offline and delisted fallbacks, UPC-A/EAN-13 matching), editing a log entry's weight (exact rescaling, no drift over many edits, entries that can't be edited, and an editor left open across the reset time), Insights (archiving a finished day on both resets, one row per date, body-weight logging and validation, the data handed to each chart via a recording fake, and the message when Chart.js can't load), persistence (corrupt storage, a throwing `setItem`), reset, and every error path.

## The HTTPS requirement

Both iOS Safari and Android Chrome expose `navigator.mediaDevices` only in a secure context. A plain `http://` address — including a LAN IP — gives the browser no camera access at all, and the failure is quiet. That's why the app is deployed to GitHub Pages rather than served off a laptop.

If you see *"Camera needs a secure (HTTPS) connection"*, this is why.

## Deploying

Pushing to `main` triggers [.github/workflows/deploy.yml](.github/workflows/deploy.yml), which runs the tests and then publishes to GitHub Pages.

**One-time setup:** repo **Settings → Pages → Source → GitHub Actions**. The first workflow run fails without it.

Three jobs:

| Job | Gates the deploy? | What it runs |
| --- | --- | --- |
| `test` | **yes** | `node test/run.mjs --offline` |
| `contract` | no | `node test/run.mjs` (live API) |
| `deploy` | — | stages the site and publishes it |

The gate is the **offline** suite on purpose. It's fixture-backed and deterministic, so a red build always means our code broke — never that Open Food Facts had a blip. The live contract check still runs on every push, but as a non-blocking job, because a third party's uptime shouldn't be able to veto a deploy. If `contract` goes red while `test` stays green, the API changed shape and the fixture needs re-recording.

### Asset versioning (don't remove this)

`index.html` references `app.js?v=dev` and `styles.css?v=dev`; CI rewrites `?v=dev` to the commit SHA when publishing, and fails the build if the rewrite doesn't land.

This is load-bearing. GitHub Pages serves every file with `Cache-Control: max-age=600` and caches each one independently, so without it a deploy can leave a browser holding a **fresh `index.html` and a ten-minute-old `app.js`** — new markup renders, the code wiring it up is missing, and nothing logs an error. New buttons just silently do nothing. Versioning means fresh HTML always requests a URL no cache has seen, while stale HTML keeps requesting the matching stale JS. Consistent either way; mixed state was the bug.

**A service worker cannot do this job** — worth recording, because it's the obvious first attempt. Instrumenting the worker showed it *does* receive the `script /app.js` fetch event on a cold load, and its `cache: "reload"` fetch never fails. But on a later load Chrome serves cached scripts and stylesheets **without dispatching a fetch event at all**; the navigation, manifest and icons still reach the worker, scripts don't. [sw.js](sw.js) now force-revalidates the same-origin requests it does see, which keeps `index.html` itself fresh so a new version stamp takes effect on the next load — but the stamp is what fixes it.

**`test/` is not published.** The deploy stages an allowlist by extension (`*.html *.js *.css *.webmanifest *.png`, top-level only), so test files and `.github/` are excluded by construction rather than by an exclude list that drifts. An unmatched glob or a missing `index.html` fails the step loudly. The consequence: if you add an asset in a *subdirectory*, add it to the staging step or it won't ship.

## How the scanner picks an engine

Barcode decoding is the fragile part of this prototype, and the two target phones fail in different ways:

- **iOS Safari has no `BarcodeDetector` at all** — it's disabled by default through Safari 26.6, and every iOS browser is WebKit underneath.
- **Android Chrome has one, but it delegates to Google Play Services.** When Play Services is missing — China-ROM or de-Googled Xiaomi devices — the spec requires `getSupportedFormats()` to resolve to an *empty array* and `detect()` to reject. The API is present but dead.

So the app doesn't check whether `BarcodeDetector` exists. It probes `getSupportedFormats()` for `ean_13`, and falls back to a WebAssembly decoder ([`barcode-detector`](https://github.com/Sec-ant/barcode-detector), which wraps `zxing-wasm`) when native isn't usable. It can also demote from native to wasm mid-scan, covering the case where Play Services reports formats before its barcode module has finished downloading.

The line at the bottom of the screen shows which engine is live:

| Reading | Meaning |
| --- | --- |
| `engine: native` | Platform decoder (expected on a Redmi with Play Services) |
| `engine: wasm` | WebAssembly decoder (expected on any iPhone) |
| `engine: wasm (demoted from native)` | Native claimed support, then failed — fallback worked |
| `engine: unavailable` | Neither could load; manual entry still works |

The wasm decoder is fetched from jsDelivr on first load (~1 MB) and warmed up before the camera opens.

## Layout and navigation

A fixed top bar carries the app name and, on the Home screen, a **⋮** options menu (**Edit Goals**, **Set Reset Time**, **Reset Counter**); a click anywhere outside the menu closes it. A fixed bottom nav switches between three tabs:

- **Home** — the macro cards you've picked (Calories and Protein by default), then **Scan Barcode**, **Enter Barcode Manually** and **Add Custom Item**. Nothing else.
- **Log** — Saved Meals (quick-adds) on top, Today's Log below.
- **Insights** — body-weight logging, then charts of today's macros, the week's calories and your weight trend. See [Insights](#insights).

Both bars sit outside every view, so they stay put whatever screen you're on. The scan flow (scanning, loading, results, errors) belongs to Home, so that tab stays lit through it.

Tabs are declared once in a `TABS` list in [app.js](app.js). Adding another: an entry there, a `<button id="tab-NAME">` in the nav, and a `<section id="view-NAME">`. The tabs share the bar's width equally, so no CSS changes.

Some behaviour to know before you change it:

- **Leaving the scan flow through the nav cancels it.** Every tab switch goes through `reset()`, which stops the camera and bumps a `flow` counter. A camera start or a lookup that's still awaiting checks the counter when it resumes and drops its result. Without that, a lookup answering after you'd moved to Log would yank you back to results, and a camera permission granted after you left would start scanning behind the Log screen with the camera light on. Tests cover both.
- **Re-tapping the tab you're on does nothing**, so it can't wipe a half-filled custom-item form.
- **The ⋮ menu is only on the Home screen.** Everything in it acts on Home, so the button hides on Log, Insights and the scan screens, and an open menu closes as you leave. Edit Goals and Set Reset Time open their forms there, beside the cards they change; only one of the two is open at a time.
- **Taking a macro off Home only hides its card.** All four are always credited, stored, logged and targeted; the hidden cards are still built and kept current, so ticking one back on shows the right number immediately. The results screen, custom-item form and goals form always show all four. Which cards show is picked in Edit Goals (see below); the `onHome` flags in `MACROS` are only the defaults.

## Daily counter and goals

The home screen shows running totals against daily targets, with a progress bar underneath. **Edit Goals** in the ⋮ menu opens an inline form to set your own targets; they're stored in `nutri-scanner-targets` and default to 2000 kcal / 150 g / 250 g / 70 g. Targets are settings, not daily data, so Reset Counter leaves them alone.

The same form has a checkbox beside each macro choosing whether its card shows on Home: Calories and Protein by default, so ticking Carbs and unticking Protein swaps those two cards. The choice is saved with the goals, under `nutri-scanner-home`, and Cancel discards it like it discards goal edits. At least one must stay ticked, since Home with no cards at all is more likely a mis-tap than a wish. Unticked macros keep being tracked, so their goals are still validated on save. A stored list that's corrupt, empty or full of unknown keys falls back to the defaults, and cards always appear in the usual Calories → Protein → Carbs → Fat order.

Bars cap at 100% so an overshoot can't paint outside the track — the card still shows the real number (`30.9 / 30 g`), and a filled bar is outlined to mark the goal as met.

The four metrics are declared once in a `MACROS` list in [app.js](app.js), and totals, saved meals, log entries, targets and the cards all iterate it. That's deliberate: with four metrics hand-written in five places, crediting one and forgetting another is the obvious bug, and this makes it unexpressible.

Scanning starts straight from the home screen; the weight is entered on the results screen once the product is identified. It defaults to **100 g** — the label basis, so the first numbers you see match the pack — and every figure recalculates as you type, from the cached product with no refetch. The first tap into the field selects the whole number, so typing replaces it instead of adding to it; a second tap places the cursor as usual, for changing one digit. The log's weight editor opens with its number selected too. An empty, zero, negative or over-10 000 g value shows an inline error, blanks the figures to `—`, and disables Add and Save; the handlers check too, so the disabled state isn't the only guard.

On a results screen, **Add to Daily Total** adds the current item at the entered weight and returns you home with the totals updated. Totals are kept in `localStorage`, so they survive refreshes and relaunching the installed app.

**Legacy data is read, not discarded.** Totals saved before carbs and fat existed used `{ kcal, protein }`; those calories are carried across rather than silently zeroing a counter mid-day, and saved meals or log entries missing carbs/fat read as 0 instead of `NaN`.

The goals form carries `novalidate` on purpose. The app does its own validation with specific inline messages; without it the browser's native constraint check fires first on `min` violations and suppresses ours, which also made the browser and the test suite exercise different paths.

Totals clear by themselves at the start of each logical day (see [Automatic daily reset](#automatic-daily-reset)), or whenever you press **Reset Counter**, which asks for confirmation first.

A mis-tap is undone by removing that entry from Today's Log, and a wrong weight is fixed by tapping the entry (see [Editing a log entry](#editing-a-log-entry)). The Add button returns straight home, so a double-tap can't land twice.

Two details worth knowing:

- **Totals add the rounded numbers you saw, not full precision.** 50 g of Nutella is 269.5 kcal, displayed as `270`. Add it twice and you get `540`, not `539`. Totalling the exact values would be marginally more accurate but would contradict arithmetic you can do in your head, which reads as a bug. The cost is at most 0.5 kcal per item — noise next to crowd-sourced data and an eyeballed weight.
- **A missing nutrient contributes 0.** If a product has no protein figure, the results screen shows `—` and adding it contributes 0 g of protein rather than breaking the total.

In iOS Safari Private Browsing, `localStorage` writes throw. The counter still works for the session; it just won't persist.

## Today's log

Every item credited to the counter — from a scan, a quick-add or a custom item — is logged under **Today's Log** on the Log tab, newest first. The `✕` beside an entry removes it *and* subtracts all four of its macros back out of the counter.

The log is written inside `creditTotals()`, the single function both add routes call, so an item cannot be credited without being logged. That's what makes the two reconcilable, and a test asserts the counter always equals the sum of the log — including after a delete.

- **"Today" means the current logical day**, same as the counter: it clears automatically at the reset time (see below), or whenever you use Reset Counter. Both clear the totals and the log together.
- **Subtraction clamps at zero.** The counter is a running sum of rounded values, so a long sequence of adds and deletes shouldn't be able to leave a stray `-0.1` on screen.
- **The list isn't capped.** It used to scroll inside a ~210px box so it couldn't push the scan button off-screen. Now that it has its own tab, the page just scrolls.

Stored under `nutri-scanner-history`, with the same validation and iOS Private Browsing guards as the other two keys.

Each entry gets its own id when it's logged. A quick-add used to pass the saved meal's id straight through, so two adds of one meal shared a log id, and deleting the newer row actually removed the older one. That went unnoticed while the rows were identical; editing would have exposed it.

## Editing a log entry

Tap an entry in Today's Log to change its weight. The row turns into a small inline form, *Edit Weight for Nutella*, with the current weight filled in. **Save** rescales the entry and moves the totals by the difference; **Cancel** leaves everything as it was. Only one entry is open at a time, and switching tabs closes it.

- **Exact, not approximate.** Entries now store `per100`: the unrounded per-100 g values for all four macros, as read from the product. The new figures are `displayed(scale(per100, weight))`, the same arithmetic a fresh scan at that weight uses. So editing to 100 g gives exactly what scanning 100 g would, and a test checks that.
- **The counter stays equal to the log.** The totals change by the new value minus the old one, through `displayed()` and clamped at zero, the same way deleting works. A test runs 25 edits through awkward weights and lands back on the original 50 g figures exactly.
- **Weight rules are the results screen's.** `validWeight()` is shared, so the same inputs are rejected with the same messages.
- **Not every entry can be edited.** Custom items have no weight to rescale. Entries and quick-adds saved before `per100` existed would have to be worked back from rounded numbers, so they stay read-only; such entries leave the log at the next daily reset anyway. These rows render as plain text, without the ✎.
- **An editor left open across the reset time does nothing.** Saving checks the day first; if yesterday's log has just been cleared, the editor closes rather than reviving a deleted entry.

## Automatic daily reset

The totals and Today's Log clear by themselves when a new **logical day** begins. That's midnight by default; **⋮ → Set Reset Time** changes it (e.g. `04:00` for someone who stays up late, so 01:00 still counts as the day before). Saved meals, goals and the Home macro choice are never touched.

- **When it checks:** on page load, whenever the app comes back to the foreground (`visibilitychange`), and at the top of `creditTotals()`, just before any item is added. That last one is for a tab left open on screen across the reset time, which never fires `visibilitychange`; without it, the first item of the new day would land in yesterday's totals. Scan, quick-add and custom item all pass through `creditTotals()`, so one check covers all three, and a test drives each.
- **Stored** as `nutri-scanner-reset-time` (`"HH:MM"`) and `nutri-scanner-logical-day` (`"YYYY-MM-DD"`). A bad stored time falls back to `00:00`.
- **Local dates, not UTC.** The day is built from `getFullYear()`/`getMonth()`/`getDate()`. `toISOString()` would name the wrong day for the first two or three hours after midnight in Israel.
- **Only a later day clears.** Three cases deliberately don't:
  - *No stored day*, which is the first load after this feature shipped. It records today instead of wiping a counter mid-day.
  - *A day earlier than the stored one*, from a clock moved back or the reset time moved later. Clearing would throw away what's logged today, so the earlier day is recorded and the next boundary clears as usual. Moving 00:00 → 04:00 at 02:00 keeps the counter and clears it at 04:00.
  - *A corrupt stored day*, which is treated as missing.
- **Moving the reset time earlier can clear at once, so it asks first.** At 02:00 with a 04:00 reset, today is still yesterday; saving 01:00 starts the new day. If anything is logged, a `confirm()` warns that saving will clear it; cancelling closes the form and discards the new time. With nothing logged there's nothing to lose, so it saves without asking. Moving the time later never asks, since it never clears.
- **Held in memory like the totals**, so in iOS Private Browsing, where writes throw, the day still rolls over within a session.

The test harness swaps the global `Date` for one with a settable clock (`setTime()`), and `returnToApp()` fires the `visibilitychange` listener, so the suite can step across a boundary without waiting for one.

## Saved quick-add meals

**Save as Quick Add** on a results screen stores the product and that portion weight as a one-tap button at the top of the Log tab — `Nutella — 50g (270 kcal, 3.1g)`. Tapping it adds those values to the daily total without rescanning; the `✕` beside it deletes that meal immediately, with no confirmation.

A quick-add runs through the same `creditTotals()` call as the Add button, and the saved figures were produced by the same `displayed()` rounding, so adding a saved meal lands on exactly the same total as scanning the item and adding it live. A test asserts that.

Two notes:

- **The list renders from memory, not from storage on every visit.** The addendum specified re-reading storage on each return to the list. That would lose data in iOS Private Browsing, where writes throw: the meal you just saved would vanish the moment you opened the Log tab to use it. The array is loaded once at startup and written on every change, so a saved meal survives the session even when storage is unavailable — like the daily totals already do.
- **Stored under `nutri-scanner-meals`**, not a bare `savedMeals`. Every GitHub Pages project on `tomer2424.github.io` shares one origin and therefore one `localStorage`, so an unnamespaced key would be a live collision risk with any other app published there.

Product names come from Open Food Facts, which anyone can edit, and they're persisted and re-rendered on every visit to the Log tab. Everything goes in via `textContent` and names are capped at 60 characters; a test saves a name containing `<img onerror=...>` and asserts it renders as inert literal text.

## Custom manual entry

**Add Custom Item** on the home screen logs something with no barcode and no API lookup: an optional name plus calories, protein, carbs and fat. Blank macro fields count as 0; negative or non-numeric values are rejected inline, and an entirely blank submission is refused rather than adding a meaningless `0 kcal` row. A checkbox optionally saves the item as a Quick Add at the same time.

It calls the same `creditTotals()` as a scan, so the totals, the progress bars and Today's Log all update through one path with no separate bookkeeping.

Custom items have no portion weight, so row labels omit it — `Homemade Soup (250 kcal, 20g)` rather than `— 0g`, which would read as a measurement instead of an absence. `itemLabel()` is shared by log rows and saved meals, so both render consistently.

The name is untrusted input and goes in via `textContent`, capped at 60 characters. A browser test logs a name containing an `onerror` payload and asserts the row has zero child elements and the handler never fired.

## Teaching the app a product

Open Food Facts often lacks local and store-brand products. When a lookup comes back **not found**, or **found with no nutrition data**, the error screen offers **Add Product Details**. Type the name and the per-100 g values from the label, and the app saves them on the phone under that barcode and goes straight to the results screen at 100 g. From then on, scanning that barcode is answered locally, with no network request at all.

- **Stored** under `nutri-scanner-custom-products` as `{ "<barcode>": { name, calories_100g, protein_100g, carbs_100g, fat_100g } }`, loaded once and written on every change. Like saved meals, it still works within a session in iOS Private Browsing.
- **Same path as any product.** A taught entry is translated into the shape an Open Food Facts product has (via each macro's `nutriment` field in `MACROS`), so results, Add, Save as Quick Add, the log and editing all work unchanged.
- **Checked before the network, in every barcode form.** A product taught from a 12-digit UPC-A is found when the decoder reports the 13-digit EAN, and the other way round.
- **Offered on the error screen only for data gaps.** A network error or a camera fault doesn't show the button. Teaching a product wouldn't fix those.
- **Validation:** the name and calories are required (`0` kcal is accepted, for water and diet drinks); protein, carbs and fat default to 0. Anything over 1000 kcal or 100 g per 100 g is treated as a typo. For a product found without nutrition data, the form starts with its Open Food Facts name filled in.
- **Fix Product Details.** Since a taught product never goes back to Open Food Facts, a typo in it would otherwise be permanent. The results screen for a taught product has a **Fix Product Details** link, right under the figures, that reopens the form with the saved values filled in and saves over the same entry. Cancel returns to the results.
- **Untrusted storage.** Malformed entries are dropped one by one, and only all-digit barcodes are accepted as keys, so a stored `__proto__` can't become the object's prototype. Names go in via `textContent`, capped at 60 characters.

### Correcting a product Open Food Facts has wrong

A product can be in the database with the wrong figures. Every results screen for an Open Food Facts product has **Values wrong? Enter your own** under the figures. It opens the same form, titled **Enter Your Own Values**, prefilled with the product's name and its per-100 g figures, so fixing one wrong number means changing one field. Saving stores the entry like a taught product, with `fromOff: true`, and switches the screen to it at once.

A correction is laid over the database's product rather than replacing the lookup:

- **Scanning it again still asks Open Food Facts**, then shows your values by default, with a **My values | Open Food Facts** toggle above the weight. The toggle keeps the weight you've typed, and Add, Save as Quick Add and the log follow whichever side is chosen.
- **Only the name and the four macros are yours.** The picture, brand and the secondary rows (sugars, saturated fat, fiber, salt) still come from the database: they're shown, never credited.
- **Fix Product Details edits your values from either side of the toggle**, and saving keeps the entry a correction.
- **No network, or the product gone from the database:** your values answer on their own, as for a taught product, with no toggle since there's nothing to toggle to.
- **A product found with no nutrition data** is still taught from the error screen, without `fromOff`, and answered locally from then on as before. There's no database side to toggle to.

There's no delete: choose Open Food Facts on the toggle to ignore your values.

## Insights

The third tab. A **Log Weight Today** form at the top, then three charts:

- **Today's Macros** — a donut of protein, carbs and fat as shares of their energy (×4, ×4 and ×9 kcal per gram), labelled with percentages; the tooltip gives grams and kcal.
- **Calories This Week** — the seven logical days ending today: bars for what you ate, a dashed line for the goal. Each past day is measured against the goal it had *that* day, so changing your goals doesn't rewrite history. Today is the live running total.
- **Weight Trend** — every body-weight reading, oldest first.

Each chart shows a short message instead when it has nothing to draw, and each canvas carries an `aria-label` summarising its data, since a canvas is invisible to screen readers.

### Where the data comes from

- **`nutri-scanner-historical-totals`** — one row per finished day: `{ date, calories, protein, carbs, fat, targetCalories, targetProtein, targetCarbs, targetFat }`. `archiveDay()` writes it at the top of `clearDay()`, the one function both the automatic reset and Reset Counter go through, so neither can skip it. The date is the **logical** day, so with a 04:00 reset a 01:00 snack is filed under the evening before.
- **`nutri-scanner-body-weight`** — `{ date, weight }` in kg, one per logical day. Logging again the same day replaces that day's reading, and the form says so. 20–400 kg is accepted; anything else is treated as a typo.

Both are loaded once, validated row by row (a bad row is dropped on its own), kept sorted by date, and written on change, with the same iOS Private Browsing behaviour as the other keys.

### Choices that differ from the PRD

- **Chart.js is loaded when Insights first opens**, as an ES module from jsDelivr (`chart.js@4.4.1/auto/+esm`), not with a `<script>` tag in `index.html`. A tag would make every launch wait on ~200 KB, even for a quick scan. If the import fails (offline), each chart with data says "Charts couldn't load", the weight form still works, and the next visit retries.
- **One history row per date.** Reset Counter at lunchtime and the automatic reset that night would otherwise leave two rows for one day, and the week chart would count it twice. A later archive of the same date replaces the earlier one.
- **Days with nothing logged aren't archived.** Zero means "didn't track", not "ate nothing", so the week chart shows those days as gaps rather than zero bars.
- **Kilograms only.** There's no units preference yet; adding pounds means storing in one unit and converting for display.

### Rendering

Every visit to the tab rebuilds all three charts from fresh data, destroying the previous instances first (Chart.js refuses to draw twice on one canvas). Logging a weight rebuilds them too. A render bumps a counter, so a slow library load can't paint a render that's already been superseded, or paint after you've left the tab. Colours come from CSS custom properties (`--chart-protein`, `--chart-carbs`, `--chart-fat`, plus `--accent` and `--muted`), with dark-mode variants, read through `getComputedStyle`. Each canvas sits in a fixed-height `.chart-box` with `maintainAspectRatio: false`, so the charts fit a 375 px screen without sideways scrolling.

**Testing:** the loader uses `globalThis.Chart` when one exists. The app never defines it; the test suite installs a fake that records each chart's config, so the checks assert on exactly the data the shipped code hands Chart.js.

## Manual barcode entry

The home screen has an **Enter Barcode Manually** button. It's there on purpose, not as a nicety: it drives the exact same lookup and calculation path with the camera out of the loop, so when something breaks you can tell which half is at fault. It also rescues barcodes the decoder simply won't read.

## Testing checklist

On desktop:

1. Manual entry `3017620422003` → "Nutella", thumbnail loads, grams default to 100 → ~539 kcal.
2. Change grams to 50 → ~270 kcal, updating as you type, with no network request.
3. Weight validation on the results screen — empty, `0`, `-5`, `99999` each show an inline error, grey out Add and Save, and blank the figures to `—`.
4. Manual entry `0000000000000` → "Product not found in database."
5. DevTools → Offline → any lookup → "Network error, please try again."
6. Deny camera permission → a real message, not a dead screen.
7. In the console, run `BarcodeDetector.getSupportedFormats = async () => []` **before** the page finishes loading to simulate a Play-Services-less Redmi. The diagnostics line should read `engine: wasm` and scanning should still work. Worth doing deliberately — it's the one failure mode you can't reproduce on a phone that happens to have Play Services.
8. Add `3017620422003` at 50 g twice → totals read `540 kcal` / `6.2 g`, matching the `270` / `3.1` shown each time.
9. Refresh the page → totals are still there. ⋮ → Reset Counter → cancel leaves them alone, confirm zeroes them.
10. Home shows only the Calories and Protein cards and the three buttons. ⋮ → Edit Goals, tick Carbs and untick Protein, Save → Home shows Calories and Carbs, and still does after a refresh. The Log tab shows Saved Meals above Today's Log. The top bar and bottom nav stay fixed while the page scrolls, and nothing sits hidden underneath either one.
11. Start a scan, then tap **Log** → the camera light goes off and you stay on Log. Do the same during "Looking up…" → you aren't pulled back to the result.
12. Open ⋮ and tap elsewhere on the page → the menu closes.
13. Log something, then ⋮ → Set Reset Time to a minute or two from now. Background the app, wait past that time, come back → totals and the log are cleared, and saved meals and goals are still there. Set it back to `00:00` afterwards.
14. Manual entry `0000000000000` → **Add Product Details** → fill it in and save → results at 100 g. Look it up again with DevTools → Network open: no request. **Fix Product Details** → change calories → the results update.
15. Log Nutella at 50 g, open the Log tab, tap the row → change it to 100 g → Save. The row reads `100g (539 kcal, 6.3g)` and the Home totals moved by the difference. A custom item's row has no ✎ and does nothing when tapped.
16. Log something, open **Insights** → the donut and today's bar show it. Log a weight, then a different one → the status shows the second and the trend has one point for today. Turn on dark mode → the charts change colour with the page. At phone width nothing scrolls sideways.
17. Set the reset time a minute ahead, wait past it with something logged, return to the app → that day appears as a bar in the week chart.
18. Manual entry `3017620422003` → **Values wrong? Enter your own** → the form shows Nutella and `539 / 6.3 / 57.5 / 30.9`. Change calories to `500`, save → 500 kcal and a **My values | Open Food Facts** toggle. Look it up again → My values is chosen; type 50 g, tap Open Food Facts → 270 kcal at the same 50 g.

On both phones:

| | iPhone (Safari) | Redmi (Chrome) |
| --- | --- | --- |
| Engine | expect `wasm` | expect `native` |
| Scan 3–4 real products | note time-to-decode and failures | same — compare against the iPhone |
| Permissions | Safari's prompt | Chrome's prompt **and** MIUI's own permission manager |
| Install | Add to Home Screen | Chrome should offer "Install app" |
| Counter persists | add two items, force-quit, reopen from the icon | same |

Do the scanning tests in normal indoor light. There's no torch button, so what you get is the honest baseline.

## Known limitations

- **1D decode accuracy is the weak link.** Open-source decoders read EAN-13 at roughly 78% *per frame* and degrade sharply on blur. Scanning continuously hides much of that, but a crumpled or dimly-lit barcode may never read.
- **Open Food Facts is crowd-sourced.** Israeli and store-brand products are patchily covered. A missing product is a data gap, not a bug — the app says so explicitly, and distinguishes it from a product that exists but has no nutrition facts filled in.
- **Values are per 100 g.** Drinks are per 100 ml; the app flags this but treats grams and millilitres as equivalent.
- The service worker caches nothing. It exists only so Chrome will offer to install the app.
