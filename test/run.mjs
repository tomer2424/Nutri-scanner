// Checks for app.js. Run with:  node test/run.mjs   (add --offline to skip the
// live Open Food Facts contract checks).
//
// Everything except the final section is deterministic and network-free: it
// answers app.js's lookups from test/fixtures/nutella.json. Open Food Facts is
// crowd-sourced and editable, so asserting exact kcal against the live entry
// would make this suite fail for reasons that have nothing to do with our code.
// The live API is still checked — but for its *contract*, not its values.

import { readFileSync } from "node:fs";
import { install, wait, stubFetch, check, section, finish, textOf } from "./harness.mjs";

const NUTELLA = JSON.parse(readFileSync(new URL("./fixtures/nutella.json", import.meta.url)));
const NUTELLA_BARCODE = "3017620422003";
const LIVE = !process.argv.includes("--offline");

// Answers only the barcodes a test puts in `routes`; anything else 404s.
let routes = new Map();
const realFetch = globalThis.fetch;
const serveFixtures = () =>
  stubFetch((url) => {
    const match = url.match(/product\/(\d+)\.json/);
    return match ? routes.get(match[1]) : undefined;
  });

const app = install();
serveFixtures();
routes.set(NUTELLA_BARCODE, NUTELLA);
// Before the first load: the detector is built as the module loads.
const camera = app.stubCamera();
await app.loadApp();

const setGrams = (value) => {
  app.el("weight-results").value = value;
  app.el("weight-results").listeners.input();
};
const stored = (key) => JSON.parse(app.store.get(key) || "null");

// ─────────────────────────── scan-first flow ──────────────────────────
// home → scanning → loading → results → (enter grams) → credited, through the
// real camera path rather than manual entry.

section("scan-first flow");

check("starts on the home screen", app.visible().join() === "home", app.visible().join());

// Hold the lookup open so the loading state can be observed, not just inferred.
let releaseFetch;
const fetchGate = new Promise((resolve) => { releaseFetch = resolve; });
const ungated = globalThis.fetch;
globalThis.fetch = async (...args) => { await fetchGate; return ungated(...args); };

app.click("btn-scan");
await wait(50);
check("Scan opens the camera straight away, with no weight asked for",
      app.visible().join() === "scanning", app.visible().join());

camera.showBarcode(NUTELLA_BARCODE);
await wait(300);
check("a decoded barcode moves to loading", app.visible().join() === "loading", app.visible().join());

releaseFetch();
await wait(100);
globalThis.fetch = ungated;
check("the lookup lands on results", app.visible().join() === "results", app.visible().join());
check("grams default to 100", app.el("weight-results").value === "100", app.el("weight-results").value);
check("the 100 g baseline is shown (539 kcal)", /^539 kcal/.test(app.headline()[0]), app.headline()[0]);
check("Add and Save are ready at the default",
      !app.el("btn-add-total").disabled && !app.el("btn-save-meal").disabled);

setGrams("50");
check("entering grams recalculates live (270 kcal)", /^270 kcal/.test(app.headline()[0]), app.headline()[0]);

app.click("btn-add-total");
check("Add credits the grams entered on results", app.totals() === "270 / 3.1", app.totals());
check("and logs that weight",
      stored("nutri-scanner-history")?.length === 1 && stored("nutri-scanner-history")[0].weight === 50,
      app.store.get("nutri-scanner-history"));
await wait(1200);
check("then returns home", app.visible().join() === "home", app.visible().join());

app.store.clear();
await app.loadApp();

// ─────────────────────── navigation and layout ────────────────────────

section("navigation and layout");

const showing = () => app.visible().join();
const menuOpen = () => app.el("options-menu").hidden === false;

check("Home is the active tab at start", app.activeTab() === "home", app.activeTab());

const shownCards = app.homeCards();
check("Home shows only the Calories and Protein cards",
      shownCards.length === 2 && shownCards[0].endsWith("Calories") && shownCards[1].endsWith("Protein"),
      shownCards.join(" | "));
check("the carbs and fat cards still exist, just hidden", app.cards().length === 4, String(app.cards().length));

// Where things live is a property of the markup, so read the markup. The stub
// DOM has no parent links, so this can't be asked of the elements themselves.
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const sectionOf = (name) => {
  const start = html.indexOf(`id="view-${name}"`);
  return html.slice(start, html.indexOf("</section>", start));
};
const homeHtml = sectionOf("home");
const logHtml = sectionOf("log");
const order = ["totals-grid", "btn-scan", "btn-manual-toggle", "btn-custom-toggle"].map((id) => homeHtml.indexOf(`id="${id}"`));
check("Home holds the cards, Scan, Manual Entry and Custom Item, in that order",
      order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), order.join(", "));
check("Saved Meals and Today's Log are on the Log tab, not Home",
      !homeHtml.includes('id="meals-list"') && !homeHtml.includes('id="log-list"')
      && logHtml.indexOf('id="meals-list"') >= 0 && logHtml.indexOf('id="meals-list"') < logHtml.indexOf('id="log-list"'));
check("Edit Goals and Reset Counter live only in the options menu",
      !homeHtml.includes('id="btn-edit-goals"') && !homeHtml.includes('id="btn-reset-counter"')
      && /id="options-menu"[\s\S]*id="btn-edit-goals"[\s\S]*id="btn-reset-counter"/.test(html));
check("the top bar and bottom nav sit outside every view",
      ["home", "log", "scanning", "loading", "results", "error"]
        .every((name) => !/id="(btn-options|tab-home|tab-log)"/.test(sectionOf(name))));

// ── switching tabs ──

app.click("tab-log");
check("tapping Log shows only the Log view", showing() === "log", showing());
check("and marks Log as the active tab", app.activeTab() === "log", app.activeTab());
app.click("tab-home");
check("tapping Home goes back", showing() === "home" && app.activeTab() === "home", `${showing()} / ${app.activeTab()}`);

app.click("btn-custom-toggle");
app.click("tab-home");
check("re-tapping the current tab leaves an open form alone", app.el("custom-form").hidden === false);
app.click("tab-log");
app.click("tab-home");
check("switching away and back closes it", app.el("custom-form").hidden === true);

// ── the nav during the scan flow ──

app.click("btn-scan");
await wait(50);
check("scanning keeps Home as the active tab", showing() === "scanning" && app.activeTab() === "home",
      `${showing()} / ${app.activeTab()}`);
app.click("tab-log");
camera.showBarcode(NUTELLA_BARCODE);
await wait(300);
check("leaving mid-scan stops the scanner: a barcode in view afterwards is ignored",
      showing() === "log", showing());
camera.showBarcode(null);

// The camera prompt can still be up when the user leaves. Granting it later
// must not start a scan behind the screen they went to.
let stoppedTracks = 0;
let grantCamera;
const instantCamera = navigator.mediaDevices.getUserMedia;
navigator.mediaDevices.getUserMedia = () => new Promise((resolve) => {
  grantCamera = () => resolve({ getTracks: () => [{ stop() { stoppedTracks++; } }] });
});
app.click("tab-home");
app.click("btn-scan");
await wait(20);
app.click("tab-log");
grantCamera();
await wait(50);
check("leaving during the camera prompt releases the camera once it's granted",
      stoppedTracks === 1 && showing() === "log", `${stoppedTracks} stopped, on ${showing()}`);
navigator.mediaDevices.getUserMedia = instantCamera;

// A lookup that answers after the user has left must not drag them back.
let releaseLookup;
const lookupGate = new Promise((resolve) => { releaseLookup = resolve; });
const ungatedLookup = globalThis.fetch;
globalThis.fetch = async (...args) => { await lookupGate; return ungatedLookup(...args); };
app.click("tab-home");
app.el("manual-barcode").value = NUTELLA_BARCODE;
app.el("manual-form").listeners.submit({ preventDefault() {} });
check("a manual lookup shows loading", showing() === "loading", showing());
app.click("tab-log");
releaseLookup();
await wait(100);
globalThis.fetch = ungatedLookup;
check("a lookup that lands after you left doesn't pull you back to results", showing() === "log", showing());

await app.lookup(NUTELLA_BARCODE);
check("results keep Home as the active tab", showing() === "results" && app.activeTab() === "home",
      `${showing()} / ${app.activeTab()}`);
app.click("tab-log");
check("leaving results through the nav credits nothing",
      app.totals() === "0 / 0" && stored("nutri-scanner-history") === null, app.totals());

// ── options menu ──

check("the ⋮ button is hidden on the Log tab", app.el("btn-options").hidden === true);
app.click("tab-insights");
check("and on Insights", app.el("btn-options").hidden === true);
await app.lookup(NUTELLA_BARCODE);
check("and on the results screen", showing() === "results" && app.el("btn-options").hidden === true, showing());
app.click("btn-reset");
check("it shows on Home", showing() === "home" && app.el("btn-options").hidden === false, showing());

app.click("btn-options");
app.click("tab-log");
check("leaving Home with the menu open closes it", !menuOpen() && app.el("btn-options").attrs["aria-expanded"] === "false");
app.click("tab-home");
check("so it doesn't come back open", !menuOpen() && app.el("btn-options").hidden === false);

check("the options menu starts closed", !menuOpen());
// A real tap reaches the button's listener, then bubbles to the document's.
app.click("btn-options");
app.clickDocument("btn-options");
check("⋮ opens it", menuOpen() && app.el("btn-options").attrs["aria-expanded"] === "true");
app.clickDocument("view-log");
check("a click outside closes it", !menuOpen() && app.el("btn-options").attrs["aria-expanded"] === "false");
app.click("btn-options");
app.click("btn-options");
check("⋮ a second time closes it too", !menuOpen());

app.click("btn-options");
app.click("btn-edit-goals");
app.clickDocument("btn-edit-goals");
check("Edit Goals closes the menu", !menuOpen());
check("and opens the goals form on Home",
      showing() === "home" && app.activeTab() === "home" && app.el("targets-form").hidden === false,
      `${showing()} / form hidden: ${app.el("targets-form").hidden}`);
app.click("btn-goals-cancel");
check("Cancel closes the goals form", app.el("targets-form").hidden === true);

let resetAsked = 0;
globalThis.confirm = () => { resetAsked++; return false; };
app.click("btn-options");
app.click("btn-reset-counter");
check("Reset Counter closes the menu and asks first", !menuOpen() && resetAsked === 1, `${resetAsked} confirms`);
globalThis.confirm = () => true;

app.store.clear();
await app.loadApp();

// ──────────────────────────── manual entry ────────────────────────────

section("manual entry");

let manualFetches = 0;
const beforeManual = globalThis.fetch;
globalThis.fetch = (...args) => { manualFetches++; return beforeManual(...args); };
app.el("manual-barcode").value = "1234";
app.el("manual-form").listeners.submit({ preventDefault() {} });
check("too few digits shows an inline error", !app.el("manual-error").hidden, app.el("manual-error").textContent);
check("and looks nothing up", manualFetches === 0 && app.visible().join() === "home", `${manualFetches} requests`);
globalThis.fetch = beforeManual;

await app.lookup(NUTELLA_BARCODE);
check("a barcode alone reaches results", app.visible().join() === "results", app.visible().join());
check("the earlier error is gone", app.el("manual-error").hidden === true);

// ───────────────────── weight validation on results ───────────────────

section("results weight validation");

for (const bad of ["", "0", "-5", "abc", "99999"]) {
  setGrams(bad);
  check(`grams ${JSON.stringify(bad)}: error shown, Add and Save disabled, figures blanked`,
        !app.el("weight-error").hidden
        && app.el("btn-add-total").disabled && app.el("btn-save-meal").disabled
        && app.headline().every((text) => text.startsWith("—")),
        `${app.el("weight-error").textContent} | ${app.headline().join(" | ")}`);

  // The harness fires listeners directly, past the disabled state — which is
  // the point: the guard has to hold in the handlers, not just in the markup.
  app.click("btn-add-total");
  app.click("btn-save-meal");
  check(`grams ${JSON.stringify(bad)}: forcing Add and Save credits and saves nothing`,
        app.totals() === "0 / 0" && stored("nutri-scanner-history") === null && stored("nutri-scanner-meals") === null,
        `${app.totals()} | ${app.store.get("nutri-scanner-history")} | ${app.store.get("nutri-scanner-meals")}`);
}

setGrams("50");
check("a valid weight clears the error and re-enables both buttons",
      app.el("weight-error").hidden && !app.el("btn-add-total").disabled && !app.el("btn-save-meal").disabled,
      app.el("weight-error").textContent);
check("and the figures come back", /^270 kcal/.test(app.headline()[0]), app.headline()[0]);

// Save captures whatever the field holds at the moment it's pressed.
app.click("btn-save-meal");
check("save confirms", app.el("btn-save-meal").textContent === "Saved! ✓" && app.el("btn-save-meal").disabled);
setGrams("75");
check("editing grams after a save offers Save again",
      app.el("btn-save-meal").textContent === "Save as Quick Add" && !app.el("btn-save-meal").disabled,
      app.el("btn-save-meal").textContent);
app.click("btn-save-meal");
check("the second save stores the new weight",
      stored("nutri-scanner-meals").map((meal) => meal.weight).join() === "50,75",
      app.store.get("nutri-scanner-meals"));

// Typing during the "Added! ✓" hand-off must not unlock a second add.
setGrams("50");
app.click("btn-add-total");
setGrams("60");
check("editing grams during the Added feedback keeps Add locked",
      app.el("btn-add-total").disabled && app.el("btn-add-total").textContent === "Added! ✓",
      app.el("btn-add-total").textContent);
await wait(1200);
check("exactly one item was credited", stored("nutri-scanner-history").length === 1, app.store.get("nutri-scanner-history"));

await app.lookup(NUTELLA_BARCODE);
check("the next product starts back at 100 g", app.el("weight-results").value === "100", app.el("weight-results").value);
check("with Add usable again", !app.el("btn-add-total").disabled);

app.click("btn-reset");
app.store.clear();
await app.loadApp();

// ──────────────────────────── calculation ─────────────────────────────

section("scaling");

await app.lookup(NUTELLA_BARCODE, 50);
check("results view shown", app.visible().join() === "results", app.visible().join());
check("50 g of Nutella = 270 kcal", /^270 kcal/.test(app.headline()[0]), app.headline()[0]);
check("50 g of Nutella = 3.1 g protein", /^3\.1 g/.test(app.headline()[1]), app.headline()[1]);
check("carbs and fat scale too",
      /^28\.8 g/.test(app.headline()[2]) && /^15\.4 g/.test(app.headline()[3]),
      app.headline().slice(2).join(" | "));
check("secondary nutrients render", app.secondary().join(" | ").includes("28.1"), app.secondary().join(" | "));
check("no NaN anywhere", !app.headline().concat(app.secondary()).some((t) => /NaN/.test(t)));

let fetchCalls = 0;
const counting = globalThis.fetch;
globalThis.fetch = (...args) => { fetchCalls++; return counting(...args); };
app.el("weight-results").value = "200";
app.el("weight-results").listeners.input();
check("editing weight recalculates to 1078 kcal", /^1078 kcal/.test(app.headline()[0]), app.headline()[0]);
check("editing weight makes no network request", fetchCalls === 0, `${fetchCalls} requests`);
globalThis.fetch = counting;

// kJ-only entries must still produce a calorie figure rather than a blank.
routes.set("1111111111111", {
  status: 1,
  product: {
    product_name: "kJ Only",
    nutriments: { energy_100g: 2252, energy_unit: "kJ", proteins_100g: 10 },
  },
});
await app.lookup("1111111111111", 100);
check("kJ-only entry converts to kcal (2252 kJ -> 538 kcal)", /^538 kcal/.test(app.headline()[0]), app.headline()[0]);

// ──────────────────────── barcode normalisation ───────────────────────

section("barcode normalisation");

// A 12-digit UPC-A must be retried as a zero-padded 13-digit EAN...
routes.set("0123456789012", { status: 1, product: { product_name: "Padded Match", nutriments: { "energy-kcal_100g": 100 } } });
await app.lookup("123456789012", 100);
check("12-digit UPC-A retried with a leading zero",
      app.el("product-name").textContent === "Padded Match", app.el("product-name").textContent);

// ...and a 13-digit EAN beginning with 0 retried with it stripped.
routes.set("987654321098", { status: 1, product: { product_name: "Stripped Match", nutriments: { "energy-kcal_100g": 100 } } });
await app.lookup("0987654321098", 100);
check("13-digit EAN retried with the leading zero stripped",
      app.el("product-name").textContent === "Stripped Match", app.el("product-name").textContent);

// ───────────────────────────── daily counter ──────────────────────────

section("daily counter");

check("cold start totals are 0 / 0", app.totals() === "0 / 0", app.totals());

await app.lookup(NUTELLA_BARCODE, 50);
const shownKcal = app.headline()[0].match(/^(\d+) kcal/)[1];
const shownProtein = app.headline()[1].match(/^([\d.]+) g/)[1];
app.click("btn-add-total");

check("button confirms the add", app.el("btn-add-total").textContent === "Added! ✓", app.el("btn-add-total").textContent);

// The invariant the whole rounding design exists to protect: a single add from
// zero must equal the numbers that were on screen. Derived from the rendered
// text, not hardcoded, so it keeps holding as the data changes.
check("totals equal the values displayed (no rounding drift)",
      app.totals() === `${shownKcal} / ${shownProtein}`,
      `${app.totals()} vs displayed ${shownKcal} / ${shownProtein}`);

await wait(1200);
check("returns home after the feedback delay", app.visible().join() === "home", app.visible().join());
check("add button is reusable again",
      app.el("btn-add-total").textContent === "Add to Daily Total" && !app.el("btn-add-total").disabled);

await app.lookup(NUTELLA_BARCODE, 50);
app.click("btn-add-total");
check("the same item twice totals 540 / 6.2", app.totals() === "540 / 6.2", app.totals());
await wait(1200);

// ───────────────────────────── persistence ────────────────────────────

section("persistence");

check("totals are written to localStorage",
      app.store.get("nutri-scanner-totals") === JSON.stringify({ calories: 540, protein: 6.2, carbs: 57.6, fat: 30.8 }),
      app.store.get("nutri-scanner-totals"));

// Scribbling over the rendered text first: without this, "stale text that was
// never re-rendered" is indistinguishable from "reloaded and rendered the same
// value", and the check passes for the wrong reason.
app.el("total-calories").textContent = "STALE";
app.el("total-protein").textContent = "STALE";
await app.loadApp();
check("totals survive a reload", app.totals() === "540 / 6.2", app.totals());

app.store.set("nutri-scanner-totals", '{"kcal":"abc","protein":null}');
await app.loadApp();
check("corrupt storage loads as 0 / 0, never NaN", app.totals() === "0 / 0", app.totals());

app.store.set("nutri-scanner-totals", "not json at all");
await app.loadApp();
check("unparseable storage loads as 0 / 0", app.totals() === "0 / 0", app.totals());

// iOS Safari in Private Browsing throws on every write. Unguarded, this would
// break the add button outright on one of the two target phones.
const workingSetItem = globalThis.localStorage.setItem;
globalThis.localStorage.setItem = () => { throw new DOMException("quota", "QuotaExceededError"); };
await app.lookup(NUTELLA_BARCODE, 50);
let thrown = null;
try { app.click("btn-add-total"); } catch (err) { thrown = err; }
check("a throwing setItem doesn't break the add", thrown === null, thrown && thrown.message);
check("totals still update on screen without storage", app.totals() === "270 / 3.1", app.totals());
globalThis.localStorage.setItem = workingSetItem;
await wait(1200);

// ─────────────────────────────── reset ────────────────────────────────

section("reset");

globalThis.confirm = () => false;
app.click("btn-reset-counter");
check("cancelling the confirm leaves totals alone", app.totals() === "270 / 3.1", app.totals());

globalThis.confirm = () => true;
app.click("btn-reset-counter");
check("confirming zeroes the totals", app.totals() === "0 / 0", app.totals());
check("reset clears storage",
      app.store.get("nutri-scanner-totals") === JSON.stringify({ calories: 0, protein: 0, carbs: 0, fat: 0 }),
      app.store.get("nutri-scanner-totals"));

// ────────────────────────────── edge cases ────────────────────────────

section("missing and bad data");

routes.set("2222222222222", {
  status: 1,
  product: {
    product_name: "No Protein Listed",
    nutriments: { "energy-kcal_100g": 200, carbohydrates_100g: 10, fat_100g: 5 },
  },
});
await app.lookup("2222222222222", 100);
check("a missing nutrient renders as —", /^— g/.test(app.headline()[1]), app.headline()[1]);
app.click("btn-add-total");
check("missing protein contributes 0, not NaN", app.totals() === "200 / 0", app.totals());
await wait(1200);

// Found, but nobody has filled in the nutrition facts — distinct from missing.
routes.set("3333333333333", { status: 1, product: { product_name: "Empty Entry", nutriments: {} } });
await app.lookup("3333333333333", 100);
check("product with no nutrition data gets its own message",
      app.visible().join() === "error" && /no nutrition data/i.test(app.el("error-message").textContent),
      app.el("error-message").textContent);

routes = new Map();
await app.lookup("9999999999999", 100);
check("unknown barcode says not found",
      app.el("error-message").textContent === "Product not found in database.",
      app.el("error-message").textContent);

globalThis.fetch = () => Promise.reject(new TypeError("offline"));
await app.lookup(NUTELLA_BARCODE, 100);
check("network failure says network error",
      app.el("error-message").textContent === "Network error, please try again.",
      app.el("error-message").textContent);
serveFixtures();

// ──────────────────────────── saved meals ─────────────────────────────

section("saved meals");

const MEALS_KEY = "nutri-scanner-meals";
const mealRows = () => app.el("meals-list").children;
const mealLabels = () => mealRows().map((row) => row.children[0].textContent);
const tapMeal = (i) => mealRows()[i].children[0].listeners.click();
const tapDelete = (i) => mealRows()[i].children[1].listeners.click();
const storedMeals = () => JSON.parse(app.store.get(MEALS_KEY) || "[]");

// The not-found checks above reset `routes`, so re-register the fixture.
routes.set(NUTELLA_BARCODE, NUTELLA);

app.store.delete(MEALS_KEY);
app.store.delete("nutri-scanner-totals");
await app.loadApp();
check("with nothing saved, the section is hidden", app.el("meals-section").hidden === true);

await app.lookup(NUTELLA_BARCODE, 50);
app.click("btn-save-meal");
check("save button confirms and disables",
      app.el("btn-save-meal").textContent === "Saved! ✓" && app.el("btn-save-meal").disabled);
check("meal stored with the values that were displayed",
      storedMeals().length === 1 && storedMeals()[0].name === "Nutella"
      && storedMeals()[0].weight === 50 && storedMeals()[0].calories === 270
      && storedMeals()[0].protein === 3.1, JSON.stringify(storedMeals()[0]));

app.click("btn-reset");
app.click("tab-log");
check("section appears on the Log tab once something is saved", app.el("meals-section").hidden === false);
check("label matches the addendum's format",
      mealLabels()[0] === "Nutella — 50g (270 kcal, 3.1g)", mealLabels()[0]);
check("save button is usable again after reset",
      app.el("btn-save-meal").textContent === "Save as Quick Add" && !app.el("btn-save-meal").disabled);

check("totals start at 0 / 0", app.totals() === "0 / 0", app.totals());
tapMeal(0);
const viaQuickAdd = app.totals();
check("tapping a saved meal credits the totals", viaQuickAdd === "270 / 3.1", viaQuickAdd);

// Both paths run through creditTotals(), and the saved figures came from
// displayed() — so a quick-add must land on exactly the same total as scanning
// the item and pressing Add. This is the invariant that keeps them in step.
globalThis.confirm = () => true;
app.click("btn-reset-counter");
await app.lookup(NUTELLA_BARCODE, 50);
app.click("btn-add-total");
await wait(1200);
check("a quick-add equals adding the same item live",
      app.totals() === viaQuickAdd, `live ${app.totals()} vs quick-add ${viaQuickAdd}`);
app.click("btn-reset-counter");

// Delete targets by id, so ids must stay distinct even when the clock doesn't move.
app.store.delete(MEALS_KEY);
await app.loadApp();
const realNow = Date.now;
Date.now = () => 1700000000000;
await app.lookup(NUTELLA_BARCODE, 50);
app.click("btn-save-meal");
app.click("btn-reset");
await app.lookup(NUTELLA_BARCODE, 100);
app.click("btn-save-meal");
app.click("btn-reset");
app.click("tab-log");
Date.now = realNow;

const bothMeals = storedMeals();
check("two saves in the same millisecond still get distinct ids",
      bothMeals.length === 2 && bothMeals[0].id !== bothMeals[1].id,
      bothMeals.map((meal) => meal.id).join(", "));
check("both meals are listed", mealRows().length === 2, mealLabels().join(" | "));

tapDelete(0);
check("delete removes only that row",
      mealRows().length === 1 && mealLabels()[0].includes("100g"), mealLabels().join(" | "));
check("delete is persisted",
      storedMeals().length === 1 && storedMeals()[0].id === bothMeals[1].id,
      JSON.stringify(storedMeals()));

// ── storage robustness ──

app.store.set(MEALS_KEY, '{"not":"an array"}');
await app.loadApp();
check("non-array meals storage loads as an empty list",
      mealRows().length === 0 && app.el("meals-section").hidden === true);

app.store.set(MEALS_KEY, "garbage");
await app.loadApp();
check("unparseable meals storage loads as an empty list", mealRows().length === 0);

app.store.set(MEALS_KEY, JSON.stringify([
  { id: 1, name: "Good Row", weight: 50, calories: 100, protein: 5 },
  { id: 2, name: "Bad Weight", weight: "abc", calories: 100, protein: 5 },
  { id: 3, name: "Null Calories", weight: 50, calories: null, protein: 5 },
  { name: "No Id", weight: 50, calories: 100, protein: 5 },
  null,
]));
await app.loadApp();
check("malformed rows are dropped and the good one kept",
      mealRows().length === 1 && mealLabels()[0].startsWith("Good Row"), mealLabels().join(" | "));
check("no NaN reaches the rendered list", !mealLabels().some((label) => /NaN/.test(label)));

// ── iOS Private Browsing ──
// The addendum says to re-read storage on every idle transition. Done literally
// that fails here: the write throws, so the meal just saved would vanish the
// moment the app returned home. Rendering from memory is why this passes.

app.store.delete(MEALS_KEY);
await app.loadApp();
const realSetItem = globalThis.localStorage.setItem;
globalThis.localStorage.setItem = () => { throw new DOMException("quota", "QuotaExceededError"); };

await app.lookup(NUTELLA_BARCODE, 50);
let saveThrew = null;
try { app.click("btn-save-meal"); } catch (err) { saveThrew = err; }
check("saving survives a throwing setItem", saveThrew === null, saveThrew && saveThrew.message);

app.click("btn-reset");
app.click("tab-log");
check("the meal still lists for the session when storage is unavailable",
      mealRows().length === 1, mealLabels().join(" | "));
tapMeal(0);
check("and it still credits the totals", app.totals() === "270 / 3.1", app.totals());
globalThis.localStorage.setItem = realSetItem;

// ── untrusted product names ──
// Open Food Facts is editable by anyone, and these names are persisted and
// re-rendered on every idle transition.

const NASTY_NAME = '<img src=x onerror="alert(1)">';
routes.set("4444444444444", {
  status: 1,
  product: {
    product_name: NASTY_NAME + "A".repeat(200),
    nutriments: { "energy-kcal_100g": 100, proteins_100g: 2 },
  },
});

app.store.delete(MEALS_KEY);
await app.loadApp();
await app.lookup("4444444444444", 100);
app.click("btn-save-meal");
app.click("btn-reset");
app.click("tab-log");

const nastyButton = mealRows()[0].children[0];
check("an untrusted product name renders as inert literal text",
      nastyButton.textContent.includes(NASTY_NAME) && nastyButton.children.length === 0,
      nastyButton.textContent.slice(0, 40));
check("absurdly long names are capped",
      storedMeals()[0].name.length === 60, `${storedMeals()[0].name.length} chars`);

app.store.delete(MEALS_KEY);
app.store.delete("nutri-scanner-totals");

// ──────────────────────────── today's log ─────────────────────────────

section("today's log");

const HISTORY_KEY = "nutri-scanner-history";
const TOTALS_KEY = "nutri-scanner-totals";
const logRows = () => app.el("log-list").children;
const logLabels = () => logRows().map((row) => row.children[0].textContent);
const tapLogDelete = (i) => logRows()[i].children[1].listeners.click();
const storedHistory = () => JSON.parse(app.store.get(HISTORY_KEY) || "[]");
const emptyStateShown = () => !app.el("log-empty").hidden;
const sumOf = (field, decimals) =>
  Number(storedHistory().reduce((total, entry) => total + entry[field], 0).toFixed(decimals));

const clearAll = async () => {
  app.store.delete(HISTORY_KEY);
  app.store.delete(MEALS_KEY);
  app.store.delete(TOTALS_KEY);
  await app.loadApp();
};

routes.set(NUTELLA_BARCODE, NUTELLA);
await clearAll();

check("an empty log shows the empty-state message",
      emptyStateShown() && logRows().length === 0);

// ── logged from a scan ──

await app.lookup(NUTELLA_BARCODE, 50);
app.click("btn-add-total");
await wait(1200);

check("adding from a scan writes a log entry", storedHistory().length === 1, JSON.stringify(storedHistory()));
const logged = storedHistory()[0];
check("the entry carries the whole schema",
      logged.id !== undefined && logged.name === "Nutella" && logged.weight === 50
      && logged.calories === 270 && logged.protein === 3.1 && Number.isFinite(logged.timestamp),
      JSON.stringify(logged));
check("the empty-state message hides once something is logged", !emptyStateShown());
check("the row renders in the specified format",
      logLabels()[0] === "Nutella — 50g (270 kcal, 3.1g)", logLabels()[0]);
check("totals agree with the log", app.totals() === "270 / 3.1", app.totals());

// ── logged from a quick-add ──

await app.lookup(NUTELLA_BARCODE, 100);
app.click("btn-save-meal");
app.click("btn-reset");
app.click("tab-log");
tapMeal(0);
await wait(1200);

check("adding from a quick-add also writes a log entry", storedHistory().length === 2, JSON.stringify(storedHistory()));
check("the log renders newest first",
      logLabels()[0].includes("100g") && logLabels()[1].includes("50g"), logLabels().join(" | "));
check("totals cover both routes", app.totals() === "809 / 9.4", app.totals());

// ── deleting an entry ──

tapLogDelete(0);
check("deleting removes just that entry", storedHistory().length === 1, JSON.stringify(storedHistory()));
check("deleting decrements the totals exactly", app.totals() === "270 / 3.1", app.totals());
check("the remaining entry is untouched",
      logRows().length === 1 && logLabels()[0].includes("50g"), logLabels().join(" | "));

// Totals and log can only disagree if storage was tampered with, but the
// subtraction must never leave a negative counter on screen.
app.store.set(TOTALS_KEY, JSON.stringify({ kcal: 10, protein: 0.5 }));
await app.loadApp();
tapLogDelete(0);
check("totals clamp at zero instead of going negative", app.totals() === "0 / 0", app.totals());

// ── reset clears the log too ──

await clearAll();
await app.lookup(NUTELLA_BARCODE, 50);
app.click("btn-add-total");
await wait(1200);
check("something is logged before the reset", storedHistory().length === 1);

globalThis.confirm = () => false;
app.click("btn-reset-counter");
check("a cancelled reset leaves the log alone", storedHistory().length === 1, JSON.stringify(storedHistory()));

globalThis.confirm = () => true;
app.click("btn-reset-counter");
check("reset clears the log", storedHistory().length === 0 && logRows().length === 0, JSON.stringify(storedHistory()));
check("reset brings the empty state back", emptyStateShown());
check("reset zeroes the totals", app.totals() === "0 / 0", app.totals());

// ── storage robustness ──

app.store.set(HISTORY_KEY, "not json at all");
await app.loadApp();
check("unparseable history loads as an empty log", logRows().length === 0 && emptyStateShown());

app.store.set(HISTORY_KEY, '{"not":"an array"}');
await app.loadApp();
check("non-array history loads as an empty log", logRows().length === 0);

app.store.set(HISTORY_KEY, JSON.stringify([
  { id: 1, name: "Good Entry", weight: 50, calories: 100, protein: 5, timestamp: 1 },
  { id: 2, name: "No Timestamp", weight: 50, calories: 100, protein: 5 },
  { id: 3, name: "Bad Calories", weight: 50, calories: "abc", protein: 5, timestamp: 2 },
  null,
]));
await app.loadApp();
check("malformed log entries are dropped and the good one kept",
      logRows().length === 1 && logLabels()[0].startsWith("Good Entry"), logLabels().join(" | "));
check("no NaN reaches the log", !logLabels().some((label) => /NaN/.test(label)));

// ── iOS Private Browsing ──

await clearAll();
const logSetItem = globalThis.localStorage.setItem;
globalThis.localStorage.setItem = () => { throw new DOMException("quota", "QuotaExceededError"); };

await app.lookup(NUTELLA_BARCODE, 50);
let logThrew = null;
try { app.click("btn-add-total"); } catch (err) { logThrew = err; }
await wait(1200);
check("logging survives a throwing setItem", logThrew === null, logThrew && logThrew.message);
check("the entry still lists for the session without storage",
      logRows().length === 1, logLabels().join(" | "));
globalThis.localStorage.setItem = logSetItem;

// ── untrusted names reach the log too ──

routes.set("5555555555555", {
  status: 1,
  product: { product_name: NASTY_NAME, nutriments: { "energy-kcal_100g": 100, proteins_100g: 2 } },
});
await clearAll();
await app.lookup("5555555555555", 100);
app.click("btn-add-total");
await wait(1200);
const nastyLogLabel = logRows()[0].children[0];
check("an untrusted name in the log renders as inert text",
      nastyLogLabel.textContent.includes(NASTY_NAME) && nastyLogLabel.children.length === 0,
      nastyLogLabel.textContent.slice(0, 40));

// ── the invariant: the counter is the log's sum ──

await clearAll();
for (const grams of [50, 100, 25]) {
  await app.lookup(NUTELLA_BARCODE, grams);
  app.click("btn-add-total");
  await wait(1200);
}
check("totals equal the sum of the log",
      app.totals() === `${sumOf("calories", 0)} / ${sumOf("protein", 1)}`,
      `${app.totals()} vs log sum ${sumOf("calories", 0)} / ${sumOf("protein", 1)}`);

tapLogDelete(1);   // remove the middle entry
check("totals still equal the sum after a delete",
      app.totals() === `${sumOf("calories", 0)} / ${sumOf("protein", 1)}`,
      `${app.totals()} vs log sum ${sumOf("calories", 0)} / ${sumOf("protein", 1)}`);

await clearAll();

// ───────────────────── four macros and daily targets ──────────────────

section("four macros");

const TARGETS_KEY = "nutri-scanner-targets";
const storedTargets = () => JSON.parse(app.store.get(TARGETS_KEY) || "null");
const setTarget = (key, value) => { app.el(`target-${key}`).value = String(value); };
const submitTargets = () => app.el("targets-form").listeners.submit({ preventDefault() {} });

app.store.delete(TARGETS_KEY);
await clearAll();

check("all four counter cards are built", app.cards().length === 4, String(app.cards().length));
check("cards show current against the default target",
      app.cards()[0].startsWith("0 / 2000 kcal") && app.cards()[2].startsWith("0 / 250 g"),
      app.cards().join(" | "));
check("all four macros start at zero", app.macros() === "0 / 0 / 0 / 0", app.macros());

// ── crediting all four ──

await app.lookup(NUTELLA_BARCODE, 50);
app.click("btn-add-total");
await wait(1200);

// 50 g of Nutella: 539/2 kcal, 6.3/2 protein, 57.5/2 carbs, 30.9/2 fat.
check("a scan credits all four macros", app.macros() === "270 / 3.1 / 28.8 / 15.4", app.macros());
check("the log entry stores all four",
      storedHistory()[0].carbs === 28.8 && storedHistory()[0].fat === 15.4,
      JSON.stringify(storedHistory()[0]));
check("progress bar reflects calories against target (270/2000)",
      app.meter("calories") === `${(270 / 2000) * 100}%`, app.meter("calories"));

// ── quick-add carries all four too ──

await app.lookup(NUTELLA_BARCODE, 100);
app.click("btn-save-meal");
check("a saved meal stores all four",
      storedMeals()[0].carbs === 57.5 && storedMeals()[0].fat === 30.9,
      JSON.stringify(storedMeals()[0]));
app.click("btn-reset");
app.click("tab-log");
tapMeal(0);
await wait(1200);
check("a quick-add credits all four", app.macros() === "809 / 9.4 / 86.3 / 46.3", app.macros());

// ── deleting decrements all four ──

tapLogDelete(0);
check("deleting decrements all four", app.macros() === "270 / 3.1 / 28.8 / 15.4", app.macros());

app.store.set(TOTALS_KEY, JSON.stringify({ calories: 5, protein: 0.1, carbs: 1, fat: 0.2 }));
await app.loadApp();
tapLogDelete(0);
check("every macro clamps at zero", app.macros() === "0 / 0 / 0 / 0", app.macros());

// ── targets: edit, validate, persist ──

await clearAll();
check("goals form starts hidden", app.el("targets-form").hidden === true);

app.click("btn-edit-goals");
check("Edit Goals opens the form", app.el("targets-form").hidden === false);
check("the form opens pre-filled with the saved targets",
      app.el("target-calories").value === "2000" && app.el("target-fat").value === "70",
      `${app.el("target-calories").value} / ${app.el("target-fat").value}`);

for (const [key, bad, why] of [
  ["calories", "", "empty"], ["protein", "0", "zero"],
  ["carbs", "-5", "negative"], ["fat", "abc", "not a number"],
]) {
  for (const macro of ["calories", "protein", "carbs", "fat"]) setTarget(macro, 100);
  setTarget(key, bad);
  app.el("targets-error").hidden = true;
  submitTargets();
  check(`a ${why} ${key} target is rejected`,
        !app.el("targets-error").hidden && app.el("targets-form").hidden === false,
        app.el("targets-error").textContent);
  check(`a rejected save commits nothing`, storedTargets() === null, JSON.stringify(storedTargets()));
}

setTarget("calories", 1500);
setTarget("protein", 120);
setTarget("carbs", 180);
setTarget("fat", 50);
submitTargets();

check("valid goals are saved",
      JSON.stringify(storedTargets()) === JSON.stringify({ calories: 1500, protein: 120, carbs: 180, fat: 50 }),
      JSON.stringify(storedTargets()));
check("saving closes the form", app.el("targets-form").hidden === true);
check("cards update to the new targets immediately",
      app.cards()[0].startsWith("0 / 1500 kcal"), app.cards()[0]);

await app.loadApp();
check("targets survive a reload", app.cards()[0].startsWith("0 / 1500 kcal"), app.cards()[0]);
check("a reset leaves targets alone", (() => {
  globalThis.confirm = () => true;
  app.click("btn-reset-counter");
  return app.cards()[0].startsWith("0 / 1500 kcal");
})(), app.cards()[0]);

// ── choosing which macros show on Home ──

const HOME_KEY = "nutri-scanner-home";
const storedShown = () => JSON.parse(app.store.get(HOME_KEY) || "null");
const ticked = () => ["calories", "protein", "carbs", "fat"].filter((k) => app.el(`show-${k}`).checked);
const cardLabels = () => app.homeCards().map((text) => text.replace(/^.*(kcal|g)/, ""));

app.click("btn-edit-goals");
check("the form ticks the macros currently on Home", ticked().join() === "calories,protein", ticked().join());

app.el("show-carbs").checked = true;
app.el("show-protein").checked = false;
submitTargets();
check("ticking Carbs and unticking Protein swaps their Home cards",
      cardLabels().join() === "Calories,Carbs", cardLabels().join());
check("the choice is stored", JSON.stringify(storedShown()) === '["calories","carbs"]', JSON.stringify(storedShown()));
check("the goals saved alongside it are untouched",
      JSON.stringify(storedTargets()) === JSON.stringify({ calories: 1500, protein: 120, carbs: 180, fat: 50 }),
      JSON.stringify(storedTargets()));

await app.lookup(NUTELLA_BARCODE, 50);
app.click("btn-add-total");
await wait(1200);
check("a macro taken off Home is still credited", app.macros() === "270 / 3.1 / 28.8 / 15.4", app.macros());

app.click("btn-edit-goals");
app.el("show-protein").checked = true;
app.click("btn-goals-cancel");
check("Cancel discards checkbox changes", cardLabels().join() === "Calories,Carbs", cardLabels().join());

await app.loadApp();
check("the Home choice survives a reload", cardLabels().join() === "Calories,Carbs", cardLabels().join());

app.click("btn-edit-goals");
check("and the form reopens showing it", ticked().join() === "calories,carbs", ticked().join());
for (const key of ["calories", "protein", "carbs", "fat"]) app.el(`show-${key}`).checked = false;
app.el("targets-error").hidden = true;
submitTargets();
check("unticking everything is rejected",
      !app.el("targets-error").hidden && app.el("targets-form").hidden === false,
      app.el("targets-error").textContent);
check("and commits nothing", JSON.stringify(storedShown()) === '["calories","carbs"]', JSON.stringify(storedShown()));
app.click("btn-goals-cancel");

for (const [bad, why] of [['"protein"', "not a list"], ["[]", "an empty list"], ['["sugar"]', "unknown keys"], ["not json", "unparseable"]]) {
  app.store.set(HOME_KEY, bad);
  await app.loadApp();
  check(`a stored Home choice that is ${why} falls back to the defaults`,
        cardLabels().join() === "Calories,Protein", cardLabels().join());
}

app.store.set(HOME_KEY, JSON.stringify(["fat", "sugar", "calories"]));
await app.loadApp();
check("unknown keys are dropped and the cards keep their usual order",
      cardLabels().join() === "Calories,Fat", cardLabels().join());

app.store.delete(HOME_KEY);
await clearAll();

// ── progress bar capping ──

app.store.set(TARGETS_KEY, JSON.stringify({ calories: 100, protein: 1, carbs: 1, fat: 1 }));
await clearAll();   // clearAll deliberately leaves targets in place
await app.lookup(NUTELLA_BARCODE, 50);
app.click("btn-add-total");
await wait(1200);
check("an overshooting bar caps at 100%", app.meter("calories") === "100%", app.meter("calories"));
check("the card still shows the real total, not the capped one",
      app.cards()[0].startsWith("270 / 100 kcal"), app.cards()[0]);

// ── legacy stored shapes ──

app.store.delete(TARGETS_KEY);
app.store.set(TOTALS_KEY, JSON.stringify({ kcal: 540, protein: 6.2 }));   // pre-carbs/fat
app.store.set(MEALS_KEY, JSON.stringify([
  { id: 1, name: "Legacy Meal", weight: 50, calories: 270, protein: 3.1 },
]));
app.store.set(HISTORY_KEY, JSON.stringify([
  { id: 2, name: "Legacy Entry", weight: 50, calories: 270, protein: 3.1, timestamp: 1 },
]));
await app.loadApp();

check("legacy totals keep their calories and default the rest to zero",
      app.macros() === "540 / 6.2 / 0 / 0", app.macros());
check("legacy meal still lists", mealLabels().length === 1 && mealLabels()[0].startsWith("Legacy Meal"), mealLabels().join(" | "));
check("legacy log entry still lists", logLabels().length === 1 && logLabels()[0].startsWith("Legacy Entry"), logLabels().join(" | "));
check("no NaN anywhere from the legacy shapes",
      !/NaN/.test(app.macros() + app.cards().join("") + mealLabels().join("") + logLabels().join("")),
      app.macros());

tapMeal(0);
await wait(1200);
check("adding a legacy meal treats its missing macros as zero",
      app.macros() === "810 / 9.3 / 0 / 0", app.macros());

tapLogDelete(0);
check("deleting a legacy log entry decrements without NaN",
      !/NaN/.test(app.macros()), app.macros());

await clearAll();
app.store.delete(TARGETS_KEY);

// ── corrupt targets ──

app.store.set(TARGETS_KEY, JSON.stringify({ calories: "abc", protein: -5, carbs: 180 }));
await app.loadApp();
check("bad target fields fall back individually, keeping the good one",
      app.cards()[0].startsWith("0 / 2000 kcal") && app.cards()[2].startsWith("0 / 180 g"),
      app.cards().join(" | "));

app.store.set(TARGETS_KEY, "not json");
await app.loadApp();
check("unparseable targets fall back to the defaults",
      app.cards()[0].startsWith("0 / 2000 kcal"), app.cards()[0]);

app.store.delete(TARGETS_KEY);
await clearAll();

// ───────────────────── automatic daily reset ──────────────────────────

section("automatic daily reset");

const RESET_TIME_KEY = "nutri-scanner-reset-time";
const DAY_KEY = "nutri-scanner-logical-day";
const storedDay = () => stored(DAY_KEY);

// Seeding storage rather than scanning: what's under test is the clearing, and
// a day's worth of data is the same to it however it got there.
const seedDay = (logicalDay) => {
  app.store.set(TOTALS_KEY, JSON.stringify({ calories: 270, protein: 3.1, carbs: 28.8, fat: 15.4 }));
  app.store.set(HISTORY_KEY, JSON.stringify([
    { id: 1, name: "Nutella", weight: 50, calories: 270, protein: 3.1, carbs: 28.8, fat: 15.4, timestamp: 1 },
  ]));
  if (logicalDay) app.store.set(DAY_KEY, JSON.stringify(logicalDay));
  else app.store.delete(DAY_KEY);
};
const kept = () => app.macros() === "270 / 3.1 / 28.8 / 15.4" && storedHistory().length === 1 && logLabels().length === 1;
const cleared = () => app.macros() === "0 / 0 / 0 / 0" && storedHistory().length === 0 && logLabels().length === 0
  && stored(TOTALS_KEY)?.calories === 0;
const dayState = () => `${app.macros()}, ${storedHistory().length} logged, day ${storedDay()}`;

app.store.set(MEALS_KEY, JSON.stringify([{ id: 9, name: "Kept Meal", weight: 50, calories: 270, protein: 3.1, carbs: 28.8, fat: 15.4 }]));
app.store.set(TARGETS_KEY, JSON.stringify({ calories: 1800, protein: 140, carbs: 200, fat: 60 }));
const settings = () => [MEALS_KEY, TARGETS_KEY].map((key) => app.store.get(key)).join();
const settingsBefore = settings();

// ── default: midnight ──

app.setTime("2026-10-28T10:00");
seedDay(null);
await app.loadApp();
check("the first load with no stored day keeps the counter", kept(), dayState());
check("and records today as the logical day", storedDay() === "2026-10-28", storedDay());

app.setTime("2026-10-28T23:59");
app.returnToApp();
check("23:59 is still the same day", kept(), dayState());

app.setTime("2026-10-29T00:00");
app.returnToApp();
check("returning to the app after midnight clears the totals and the log", cleared(), dayState());
check("and moves the logical day on", storedDay() === "2026-10-29", storedDay());
check("saved meals and targets survive the auto-reset", settings() === settingsBefore, settings());
check("the cards show the cleared totals against the kept targets",
      app.cards()[0].startsWith("0 / 1800 kcal"), app.cards()[0]);

seedDay("2026-10-29");
app.setTime("2026-10-30T08:00");
await app.loadApp();
check("opening the app the next morning clears too", cleared(), dayState());

seedDay("2026-10-30");
app.setTime("2026-10-29T12:00");
await app.loadApp();
check("a clock that has gone backwards doesn't clear", kept(), dayState());
check("it restamps the earlier day instead", storedDay() === "2026-10-29", storedDay());

// ── a custom reset time ──

app.store.set(RESET_TIME_KEY, JSON.stringify("04:00"));
seedDay("2026-10-28");
app.setTime("2026-10-29T03:59");
await app.loadApp();
check("with 04:00 set, 03:59 still belongs to the previous day", kept(), dayState());
check("so the logical day is unchanged", storedDay() === "2026-10-28", storedDay());

app.setTime("2026-10-29T04:00");
app.returnToApp();
check("04:00 clears the counter", cleared(), dayState());
check("and starts the new logical day", storedDay() === "2026-10-29", storedDay());
check("saved meals and targets survive a custom-time reset too", settings() === settingsBefore, settings());

seedDay("2026-12-31");
app.setTime("2027-01-01T02:00");
await app.loadApp();
check("before the reset time on New Year's Day, the day is still December 31", kept() && storedDay() === "2026-12-31", dayState());

// ── changing the reset time ──

seedDay("2026-10-28");
app.setTime("2026-10-29T02:00");   // reset time still 04:00, so still the 28th
await app.loadApp();
check("Set Reset Time starts with the menu closed", app.el("reset-time-form").hidden === true);
app.click("btn-options");
app.click("btn-reset-time");
app.clickDocument("btn-reset-time");
check("Set Reset Time closes the menu", app.el("options-menu").hidden === true);
check("and opens the form pre-filled with the saved time",
      app.el("reset-time-form").hidden === false && app.el("reset-time").value === "04:00",
      app.el("reset-time").value);

app.el("reset-time").value = "";
app.el("reset-time-form").listeners.submit({ preventDefault() {} });
check("an empty time is rejected", !app.el("reset-time-error").hidden && app.el("reset-time-form").hidden === false,
      app.el("reset-time-error").textContent);
check("and changes nothing", stored(RESET_TIME_KEY) === "04:00" && kept(), dayState());

app.el("reset-time").value = "01:00";
app.click("btn-reset-time-cancel");
check("Cancel closes the form and saves nothing", app.el("reset-time-form").hidden === true
      && stored(RESET_TIME_KEY) === "04:00" && kept(), dayState());

let confirms = [];
const answerConfirm = (answer) => {
  confirms = [];
  globalThis.confirm = (message) => { confirms.push(message); return answer; };
};
const submitResetTime = (value) => {
  app.click("btn-reset-time");
  app.el("reset-time").value = value;
  app.el("reset-time-form").listeners.submit({ preventDefault() {} });
};

answerConfirm(false);
submitResetTime("01:00");
check("a reset time that would clear now asks first",
      confirms.length === 1 && /clear today's totals and log/.test(confirms[0]), confirms.join(" | "));
check("cancelling keeps the counter, the old time and the day",
      kept() && stored(RESET_TIME_KEY) === "04:00" && storedDay() === "2026-10-28",
      `${dayState()}, time ${stored(RESET_TIME_KEY)}`);
check("and closes the form", app.el("reset-time-form").hidden === true);
app.click("btn-reset-time");
check("reopening shows the saved time, not the discarded one", app.el("reset-time").value === "04:00",
      app.el("reset-time").value);
app.click("btn-reset-time-cancel");

answerConfirm(true);
submitResetTime("01:00");
check("confirming clears at once", confirms.length === 1 && cleared(), dayState());
check("and stores the new time and day", stored(RESET_TIME_KEY) === "01:00" && storedDay() === "2026-10-29",
      `${stored(RESET_TIME_KEY)}, ${storedDay()}`);
check("saving closes the form", app.el("reset-time-form").hidden === true);

seedDay("2026-10-29");
await app.loadApp();
answerConfirm(true);
submitResetTime("04:00:00");   // some browsers include seconds
check("moving the reset time later doesn't ask", confirms.length === 0, confirms.join(" | "));
check("moving the reset time later doesn't clear what's already logged", kept(), dayState());
check("it steps the logical day back instead", stored(RESET_TIME_KEY) === "04:00" && storedDay() === "2026-10-28",
      `${stored(RESET_TIME_KEY)}, ${storedDay()}`);
app.setTime("2026-10-29T04:00");
app.returnToApp();
check("so the new reset time is the next boundary", cleared(), dayState());

app.setTime("2026-10-30T02:00");   // still the 29th with 04:00, and nothing logged
answerConfirm(true);
submitResetTime("01:00");
check("starting a new day with nothing logged doesn't ask", confirms.length === 0, confirms.join(" | "));
check("but still moves the day on", storedDay() === "2026-10-30", storedDay());
globalThis.confirm = () => true;

// ── a tab left open across the reset time ──
// No returnToApp() here: a tab left on screen never fires visibilitychange, so
// each add route has to notice the new day itself.

seedDay("2026-10-30");
app.setTime("2026-10-30T12:00");
await app.loadApp();
app.setTime("2026-10-31T01:00");
await app.lookup(NUTELLA_BARCODE, 100);
app.click("btn-add-total");
check("a scan added after the reset time starts the new day",
      app.macros() === "539 / 6.3 / 57.5 / 30.9" && storedHistory().length === 1 && storedDay() === "2026-10-31",
      dayState());
await wait(1200);

seedDay("2026-10-31");
app.setTime("2026-10-31T12:00");
await app.loadApp();
app.setTime("2026-11-01T01:30");
app.click("tab-log");
tapMeal(0);
check("so does a quick-add",
      storedHistory().length === 1 && storedHistory()[0].name === "Kept Meal" && storedDay() === "2026-11-01",
      dayState());
await wait(1200);

seedDay("2026-11-01");
app.setTime("2026-11-01T12:00");
await app.loadApp();
app.setTime("2026-11-02T01:30");
app.click("btn-custom-toggle");
app.el("custom-name").value = "Soup";
app.el("custom-calories").value = "100";
app.el("custom-form").listeners.submit({ preventDefault() {} });
check("and so does a custom item",
      app.macros() === "100 / 0 / 0 / 0" && storedHistory().length === 1 && storedDay() === "2026-11-02",
      dayState());
await wait(1200);

seedDay("2026-11-02");
app.setTime("2026-11-02T12:00");
await app.loadApp();
await app.lookup(NUTELLA_BARCODE, 100);
app.click("btn-add-total");
check("an add on the same day still accumulates",
      app.macros() === "809 / 9.4 / 86.3 / 46.3" && storedHistory().length === 2, dayState());
await wait(1200);

// ── the two settings forms ──

app.click("btn-reset-time");
app.click("btn-edit-goals");
check("opening Edit Goals closes the reset time form",
      app.el("reset-time-form").hidden === true && app.el("targets-form").hidden === false);
app.click("btn-reset-time");
check("and the reverse", app.el("reset-time-form").hidden === false && app.el("targets-form").hidden === true);
app.click("tab-log");
check("leaving Home closes it", app.el("reset-time-form").hidden === true);
app.click("btn-reset-time");
check("and it opens on Home from any tab", app.visible().join() === "home" && app.el("reset-time-form").hidden === false,
      app.visible().join());
app.click("btn-reset-time-cancel");

// ── corrupt stored values ──

for (const [bad, why] of [['"25:00"', "an impossible time"], ["4", "a number"], ["not json", "unparseable"]]) {
  app.store.set(RESET_TIME_KEY, bad);
  await app.loadApp();
  app.click("btn-reset-time");
  check(`a stored reset time that is ${why} falls back to midnight`, app.el("reset-time").value === "00:00",
        app.el("reset-time").value);
  app.click("btn-reset-time-cancel");
}

seedDay(null);
app.store.set(DAY_KEY, JSON.stringify("yesterday"));
await app.loadApp();
check("a corrupt stored day is treated as missing, so nothing is cleared", kept(), dayState());

app.setTime(null);
for (const key of [RESET_TIME_KEY, DAY_KEY, MEALS_KEY, TARGETS_KEY]) app.store.delete(key);
await clearAll();

// ───────────────────── custom manual entry ────────────────────────────

section("custom manual entry");

const setCustom = (key, value) => { app.el(`custom-${key}`).value = String(value); };
const fireCustom = () => app.el("custom-form").listeners.submit({ preventDefault() {} });
const customError = () => (app.el("custom-error").hidden ? null : app.el("custom-error").textContent);
const clearCustomFields = () => {
  app.el("custom-name").value = "";
  for (const key of ["calories", "protein", "carbs", "fat"]) setCustom(key, "");
  app.el("custom-save-meal").checked = false;
};

await clearAll();

check("the custom form starts hidden", app.el("custom-form").hidden === true);
app.click("btn-custom-toggle");
check("the toggle opens it", app.el("custom-form").hidden === false);

// ── validation ──

for (const [key, bad, why] of [
  ["calories", "-5", "a negative value"],
  ["protein", "abc", "a non-number"],
  ["carbs", "999999", "an implausible value"],
]) {
  clearCustomFields();
  setCustom("calories", 100);
  setCustom(key, bad);
  app.el("custom-error").hidden = true;
  fireCustom();
  check(`${why} in ${key} is rejected`, customError() !== null, customError());
  check(`nothing is logged when ${key} is rejected`, storedHistory().length === 0, JSON.stringify(storedHistory()));
}

clearCustomFields();
fireCustom();
check("an entirely blank submission is rejected",
      customError() === "Enter at least one value.", customError());
check("and logs nothing", storedHistory().length === 0);

// ── a valid custom entry ──

clearCustomFields();
app.el("custom-name").value = "Homemade Soup";
setCustom("calories", 250);
setCustom("protein", 20);
// carbs and fat deliberately blank — they must read as 0, not NaN
fireCustom();

check("a valid entry logs", storedHistory().length === 1, JSON.stringify(storedHistory()));
check("blank macro fields default to zero",
      storedHistory()[0].carbs === 0 && storedHistory()[0].fat === 0,
      JSON.stringify(storedHistory()[0]));
check("it credits every macro", app.macros() === "250 / 20 / 0 / 0", app.macros());
check("the log row omits the weight rather than printing 0g",
      logLabels()[0] === "Homemade Soup (250 kcal, 20g)", logLabels()[0]);
check("the form clears after logging",
      app.el("custom-name").value === "" && app.el("custom-calories").value === "",
      `${app.el("custom-name").value} / ${app.el("custom-calories").value}`);
check("the button confirms", app.el("btn-custom-submit").textContent === "Logged! ✓");

await wait(1200);
check("the button becomes usable again",
      app.el("btn-custom-submit").textContent === "Log it" && !app.el("btn-custom-submit").disabled);

// ── deleting a custom entry ──

tapLogDelete(0);
check("deleting a custom entry decrements the totals", app.macros() === "0 / 0 / 0 / 0", app.macros());
check("and removes it from storage", storedHistory().length === 0, JSON.stringify(storedHistory()));

// ── name fallback and length cap ──

await clearAll();
app.click("btn-custom-toggle");
clearCustomFields();
setCustom("calories", 100);
fireCustom();
check("a blank name falls back to Custom Entry",
      storedHistory()[0].name === "Custom Entry", storedHistory()[0].name);

clearCustomFields();
app.el("custom-name").value = "N".repeat(200);
setCustom("calories", 100);
fireCustom();
check("an absurdly long name is capped",
      storedHistory()[1].name.length === 60, `${storedHistory()[1].name.length} chars`);

// ── optionally saving as a quick-add ──

await clearAll();
app.click("btn-custom-toggle");
clearCustomFields();
app.el("custom-name").value = "Protein Shake";
setCustom("calories", 180);
setCustom("protein", 30);
fireCustom();
check("unchecked, it does not become a saved meal", storedMeals().length === 0, JSON.stringify(storedMeals()));

clearCustomFields();
app.el("custom-name").value = "Protein Shake";
setCustom("calories", 180);
setCustom("protein", 30);
app.el("custom-save-meal").checked = true;
fireCustom();
check("checked, it is also saved as a quick-add",
      storedMeals().length === 1 && storedMeals()[0].name === "Protein Shake"
      && storedMeals()[0].calories === 180, JSON.stringify(storedMeals()));
check("the saved meal shows without a weight",
      mealLabels()[0] === "Protein Shake (180 kcal, 30g)", mealLabels()[0]);

tapMeal(0);
await wait(1200);
check("the custom quick-add credits correctly when tapped",
      app.macros() === "540 / 90 / 0 / 0", app.macros());

// ── untrusted custom names ──

await clearAll();
app.click("btn-custom-toggle");
clearCustomFields();
app.el("custom-name").value = NASTY_NAME;
setCustom("calories", 100);
fireCustom();

const customNastyRow = logRows()[0].children[0];
check("a custom name is rendered as inert literal text",
      customNastyRow.textContent.includes(NASTY_NAME) && customNastyRow.children.length === 0,
      customNastyRow.textContent.slice(0, 40));
check("it is stored verbatim rather than mangled",
      storedHistory()[0].name === NASTY_NAME, storedHistory()[0].name);

await clearAll();

// ───────────────────────── teaching a product ─────────────────────────
// A barcode Open Food Facts doesn't have (or has no numbers for) can be typed
// in from the label once, and is then found locally with no network at all.

section("teaching a product");

const TAUGHT_KEY = "nutri-scanner-custom-products";
const storedTaught = () => JSON.parse(app.store.get(TAUGHT_KEY) || "null");
const setTeach = (key, value) => { app.el(`teach-${key}`).value = String(value); };
const fireTeach = () => app.el("teach-form").listeners.submit({ preventDefault() {} });
const teachError = () => (app.el("teach-error").hidden ? null : app.el("teach-error").textContent);
const fillTeach = (name, calories, protein = "", carbs = "", fat = "") => {
  app.el("teach-name").value = name;
  setTeach("calories", calories);
  setTeach("protein", protein);
  setTeach("carbs", carbs);
  setTeach("fat", fat);
};
// Counts every request the app makes while `run` is going.
const countFetches = async (run) => {
  let calls = 0;
  const inner = globalThis.fetch;
  globalThis.fetch = (...args) => { calls++; return inner(...args); };
  try { await run(); } finally { globalThis.fetch = inner; }
  return calls;
};

const UNKNOWN = "7290000000001";
app.store.delete(TAUGHT_KEY);
await app.loadApp();

// ── offered only for data gaps ──

await app.lookup(UNKNOWN);
check("not found offers Add Product Details",
      showing() === "error" && app.el("btn-teach").hidden === false, showing());
check("and makes it the one primary action",
      app.el("btn-error-reset").className === "btn btn-secondary", app.el("btn-error-reset").className);

const workingFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
await app.lookup(UNKNOWN);
globalThis.fetch = workingFetch;
check("a network error does not offer it",
      app.el("error-message").textContent.startsWith("Network error") && app.el("btn-teach").hidden === true,
      app.el("error-message").textContent);
check("and keeps Scan Another Product primary",
      app.el("btn-error-reset").className === "btn btn-primary", app.el("btn-error-reset").className);

app.click("btn-error-reset");
check("leaving the error hides the offer again", app.el("btn-teach").hidden === true);

// ── the form ──

await app.lookup(UNKNOWN);
app.click("btn-teach");
check("the form opens on its own screen", showing() === "teach", showing());
check("with the Home tab still lit", app.activeTab() === "home", app.activeTab());
check("naming the barcode", app.el("teach-barcode").textContent === `Barcode ${UNKNOWN}`,
      app.el("teach-barcode").textContent);
check("as a new product", app.el("teach-title").textContent === "Add Product Details");
check("with empty fields",
      app.el("teach-name").value === "" && app.el("teach-calories").value === "",
      `${app.el("teach-name").value} / ${app.el("teach-calories").value}`);

for (const [fields, why] of [
  [["", 100], "a blank name"],
  [["   ", 100], "a whitespace-only name"],
  [["Hummus", ""], "blank calories"],
  [["Hummus", -5], "negative calories"],
  [["Hummus", 1200], "over 1000 kcal per 100 g"],
  [["Hummus", 100, "abc"], "a non-numeric protein"],
  [["Hummus", 100, 7, 101], "over 100 g of carbs per 100 g"],
]) {
  fillTeach(...fields);
  app.el("teach-error").hidden = true;
  fireTeach();
  check(`${why} is rejected`, teachError() !== null && showing() === "teach", teachError());
  check(`nothing is saved for ${why}`, storedTaught() === null, app.store.get(TAUGHT_KEY));
}

fillTeach("Hummus", 250, 7.5, 12);   // fat left blank
fireTeach();
check("a valid product saves", teachError() === null, teachError());
check("it is stored by barcode with the per-100 g schema",
      JSON.stringify(storedTaught()) === JSON.stringify({
        [UNKNOWN]: { name: "Hummus", calories_100g: 250, protein_100g: 7.5, carbs_100g: 12, fat_100g: 0 },
      }),
      app.store.get(TAUGHT_KEY));
check("and lands on results", showing() === "results", showing());
check("at 100 g", app.el("weight-results").value === "100", app.el("weight-results").value);
check("with the entered figures",
      app.headline().join(" | ") === "250 kcalCalories | 7.5 gProtein | 12 gCarbs | 0 gFat",
      app.headline().join(" | "));
check("named and barcoded",
      app.el("product-name").textContent === "Hummus" && app.el("product-barcode").textContent === UNKNOWN,
      `${app.el("product-name").textContent} / ${app.el("product-barcode").textContent}`);
check("marked as entered by the user",
      app.el("result-note").textContent.includes("values you entered"), app.el("result-note").textContent);
check("and offering Fix Product Details", app.el("btn-fix-product").hidden === false);

setGrams("50");
check("it scales like any product", /^125 kcal/.test(app.headline()[0]), app.headline()[0]);
app.click("btn-save-meal");
check("Save as Quick Add works from it",
      storedMeals().length === 1 && storedMeals()[0].name === "Hummus" && storedMeals()[0].calories === 125,
      JSON.stringify(storedMeals()));
app.click("btn-add-total");
await wait(1200);
check("Add works from it", app.macros() === "125 / 3.8 / 6 / 0", app.macros());

// ── found locally, with no network ──

let lookups = await countFetches(() => app.lookup(UNKNOWN));
check("looking it up again makes no request", lookups === 0, `${lookups} requests`);
check("and goes straight to results", showing() === "results" && app.el("product-name").textContent === "Hummus",
      showing());

lookups = await countFetches(() => app.lookup(NUTELLA_BARCODE));
check("other barcodes still go to Open Food Facts", lookups === 1, `${lookups} requests`);
check("which offers a correction rather than a fix",
      app.el("btn-fix-product").hidden === false
      && app.el("btn-fix-product").textContent === "Values wrong? Enter your own",
      app.el("btn-fix-product").textContent);
check("and no toggle", app.el("source-toggle").hidden === true);
check("and no entered-by-you note", !app.el("result-note").textContent.includes("values you entered"),
      app.el("result-note").textContent);

await app.loadApp();
lookups = await countFetches(() => app.lookup(UNKNOWN));
check("it survives a reload", lookups === 0 && app.el("product-name").textContent === "Hummus",
      `${lookups} requests, ${app.el("product-name").textContent}`);

// Taught as a 12-digit UPC-A, scanned as the 13-digit EAN form of it.
await app.lookup("123123123123");
app.click("btn-teach");
fillTeach("Store Brand Crackers", 430, 9);
fireTeach();
lookups = await countFetches(() => app.lookup("0123123123123"));
check("a product taught as UPC-A is found from its EAN-13 form",
      lookups === 0 && app.el("product-name").textContent === "Store Brand Crackers",
      `${lookups} requests, ${app.el("product-name").textContent}`);

// ── fixing a taught product ──

app.click("btn-fix-product");
check("Fix opens the form filled with the saved values",
      showing() === "teach" && app.el("teach-title").textContent === "Fix Product Details"
      && app.el("teach-name").value === "Store Brand Crackers" && app.el("teach-calories").value === "430"
      && app.el("teach-protein").value === "9",
      `${app.el("teach-title").textContent}: ${app.el("teach-name").value} ${app.el("teach-calories").value}`);
app.click("btn-teach-cancel");
check("cancelling a fix returns to the results", showing() === "results", showing());

app.click("btn-fix-product");
setTeach("calories", 410);
fireTeach();
check("saving a fix updates the stored entry in place",
      storedTaught()["123123123123"].calories_100g === 410 && !("0123123123123" in storedTaught()),
      app.store.get(TAUGHT_KEY));
check("and the results show the fixed value", /^410 kcal/.test(app.headline()[0]), app.headline()[0]);
await app.lookup("123123123123");
check("as does the next lookup", /^410 kcal/.test(app.headline()[0]), app.headline()[0]);

// Cancelling a brand-new product has no results to go back to.
await app.lookup("7290000000002");
app.click("btn-teach");
app.click("btn-teach-cancel");
check("cancelling a new product goes home", showing() === "home", showing());
check("and saves nothing", !("7290000000002" in storedTaught()), app.store.get(TAUGHT_KEY));

// ── found, but with no nutrition facts ──

routes.set("7290000000003", { status: 1, product: { product_name: "Mystery Bar", nutriments: {} } });
await app.lookup("7290000000003");
check("a product with no nutrition data offers Add Product Details",
      app.el("error-message").textContent.includes("no nutrition data") && app.el("btn-teach").hidden === false,
      app.el("error-message").textContent);
app.click("btn-teach");
check("the form starts from the Open Food Facts name",
      app.el("teach-name").value === "Mystery Bar", app.el("teach-name").value);
setTeach("calories", 0);   // 0 is a real answer, not a missing one
fireTeach();
check("0 kcal is accepted", teachError() === null && showing() === "results", teachError());
lookups = await countFetches(() => app.lookup("7290000000003"));
check("and from now on it is answered locally", lookups === 0, `${lookups} requests`);
check("with no toggle, since the database has nothing to toggle to",
      app.el("source-toggle").hidden === true && !("fromOff" in storedTaught()["7290000000003"]),
      app.store.get(TAUGHT_KEY));

// ── untrusted names and bad storage ──

await app.lookup("7290000000004");
app.click("btn-teach");
fillTeach(NASTY_NAME, 100);
fireTeach();
app.click("btn-add-total");
await wait(1200);
app.click("tab-log");
const taughtNastyRow = logRows()[0].children[0];
check("a taught name renders as inert literal text",
      app.el("product-name").children.length === 0 && taughtNastyRow.textContent.includes(NASTY_NAME)
      && taughtNastyRow.children.length === 0,
      taughtNastyRow.textContent.slice(0, 40));

app.store.set(TAUGHT_KEY, "{not json");
await app.loadApp();
await app.lookup(UNKNOWN);
check("a corrupt dictionary loads as empty", showing() === "error", showing());

// Spliced in as text: a "__proto__" key in an object literal sets the
// prototype instead of an own key, so JSON.stringify would silently drop it.
app.store.set(TAUGHT_KEY, JSON.stringify({
  [UNKNOWN]: { name: "Hummus", calories_100g: 250, protein_100g: 7.5, carbs_100g: 12, fat_100g: 0 },
  "7290000000005": { name: "Bad", calories_100g: "lots", protein_100g: 1, carbs_100g: 1, fat_100g: 1 },
  "7290000000006": { name: "Negative", calories_100g: -1, protein_100g: 1, carbs_100g: 1, fat_100g: 1 },
}).replace(/^\{/, '{"__proto__":{"name":"Polluter","calories_100g":1,"protein_100g":1,"carbs_100g":1,"fat_100g":1},'));
check("the hostile key really is in storage", app.store.get(TAUGHT_KEY).includes('"__proto__"'));
await app.loadApp();
check("loading it doesn't pollute Object.prototype", ({}).name === undefined, String(({}).name));
await app.lookup(UNKNOWN);
check("a good entry survives bad neighbours",
      showing() === "results" && app.el("product-name").textContent === "Hummus", showing());
await app.lookup("7290000000005");
check("a malformed entry is dropped", showing() === "error", showing());
await app.lookup("7290000000006");
check("a negative entry is dropped", showing() === "error", showing());

app.click("btn-reset");
app.store.delete(TAUGHT_KEY);
await clearAll();

// ───────────────────── correcting a database product ──────────────────
// The teach form also corrects a product Open Food Facts has wrong. The entry
// is laid over the database's product, and the results screen toggles between
// the two.

section("correcting a database product");

const pressed = (id) => app.el(id).attrs["aria-pressed"] === "true";
const teachShown = () => ["calories", "protein", "carbs", "fat"].map((k) => app.el(`teach-${k}`).value).join(" / ");

// Where things live: the toggle above the weight, the correction right under the figures.
const resultsHtml = sectionOf("results");
const resultsOrder = ["source-toggle", "weight-results", "secondary", "btn-fix-product", "btn-add-total"]
  .map((id) => resultsHtml.indexOf(`id="${id}"`));
check("results hold the toggle, weight, figures, correction link and Add, in that order",
      resultsOrder.every((at, i) => at >= 0 && (i === 0 || at > resultsOrder[i - 1])), resultsOrder.join(", "));

await app.lookup(NUTELLA_BARCODE);
app.click("btn-fix-product");
check("the correction opens the form", showing() === "teach" && app.el("teach-title").textContent === "Enter Your Own Values",
      app.el("teach-title").textContent);
check("prefilled with the database's name and per-100 g figures",
      app.el("teach-name").value === "Nutella" && teachShown() === "539 / 6.3 / 57.5 / 30.9",
      `${app.el("teach-name").value}: ${teachShown()}`);

app.click("btn-teach-cancel");
check("cancelling returns to the results and saves nothing",
      showing() === "results" && storedTaught() === null, showing());

app.click("btn-fix-product");
setTeach("calories", 500);
setTeach("protein", 10);
fireTeach();
check("saving stores a correction, marked as one",
      JSON.stringify(storedTaught()) === JSON.stringify({
        [NUTELLA_BARCODE]: { name: "Nutella", calories_100g: 500, protein_100g: 10, carbs_100g: 57.5, fat_100g: 30.9, fromOff: true },
      }),
      app.store.get(TAUGHT_KEY));
check("and switches the results to it at once",
      showing() === "results" && /^500 kcal/.test(app.headline()[0]) && /^10 g/.test(app.headline()[1]),
      app.headline().join(" | "));
check("the toggle appears with My values chosen",
      app.el("source-toggle").hidden === false && pressed("btn-source-mine") && !pressed("btn-source-off"));
check("the link now fixes your values", app.el("btn-fix-product").textContent === "Fix Product Details",
      app.el("btn-fix-product").textContent);
check("the picture and brand are kept",
      app.el("product-image").hidden === false && app.el("product-brand").textContent === "Nutella, Ferrero",
      app.el("product-brand").textContent);
check("and the secondary rows still come from the database", app.secondary()[0] === "Sugars56.3 g", app.secondary()[0]);

setGrams("50");
check("your values scale with the weight", /^250 kcal/.test(app.headline()[0]), app.headline()[0]);
app.click("btn-add-total");
check("Add credits your values", app.totals() === "250 / 5", app.totals());
await wait(1200);

// ── the next scan ──

lookups = await countFetches(() => app.lookup(NUTELLA_BARCODE));
check("scanning it again still asks the database", lookups === 1, `${lookups} requests`);
check("but uses your values by default", pressed("btn-source-mine") && /^500 kcal/.test(app.headline()[0]),
      app.headline()[0]);

setGrams("50");
app.click("btn-source-off");
check("choosing Open Food Facts shows its values, at the weight you typed",
      pressed("btn-source-off") && !pressed("btn-source-mine") && /^270 kcal/.test(app.headline()[0])
      && app.el("weight-results").value === "50", `${app.headline()[0]} at ${app.el("weight-results").value}`);
check("with its own name and no entered-by-you note",
      app.el("product-name").textContent === "Nutella" && !app.el("result-note").textContent.includes("values you entered"),
      app.el("result-note").textContent);
app.click("btn-add-total");
check("and Add credits those", app.totals() === "520 / 8.1", app.totals());
await wait(1200);

await app.lookup(NUTELLA_BARCODE);
app.click("btn-source-off");
app.click("btn-source-mine");
check("switching back restores yours", /^500 kcal/.test(app.headline()[0]), app.headline()[0]);
app.click("btn-save-meal");
check("Save as Quick Add saves your values",
      storedMeals().at(-1)?.calories === 500 && storedMeals().at(-1)?.per100?.calories === 500,
      JSON.stringify(storedMeals().at(-1)));

// ── fixing the correction ──

app.click("btn-source-off");
app.click("btn-fix-product");
check("Fix edits your saved values even from the database side",
      app.el("teach-title").textContent === "Fix Product Details" && teachShown() === "500 / 10 / 57.5 / 30.9",
      `${app.el("teach-title").textContent}: ${teachShown()}`);
app.el("teach-name").value = "Nutella (my jar)";
setTeach("calories", 520);
fireTeach();
check("saving updates the one entry and keeps it a correction",
      Object.keys(storedTaught()).length === 1 && storedTaught()[NUTELLA_BARCODE].calories_100g === 520
      && storedTaught()[NUTELLA_BARCODE].fromOff === true, app.store.get(TAUGHT_KEY));
check("and shows it, under your name",
      pressed("btn-source-mine") && /^520 kcal/.test(app.headline()[0])
      && app.el("product-name").textContent === "Nutella (my jar)", app.el("product-name").textContent);

await app.loadApp();
await app.lookup(NUTELLA_BARCODE);
check("it survives a reload", /^520 kcal/.test(app.headline()[0]) && pressed("btn-source-mine"), app.headline()[0]);

// ── without the database ──

const onlineFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
await app.lookup(NUTELLA_BARCODE);
globalThis.fetch = onlineFetch;
check("offline, your values still answer", showing() === "results" && /^520 kcal/.test(app.headline()[0]),
      `${showing()} ${app.headline()[0] || ""}`);
check("with no toggle, since there's nothing to toggle to", app.el("source-toggle").hidden === true);

routes.delete(NUTELLA_BARCODE);
await app.lookup(NUTELLA_BARCODE);
routes.set(NUTELLA_BARCODE, NUTELLA);
check("if the database drops the product, your values still answer",
      showing() === "results" && /^520 kcal/.test(app.headline()[0]), showing());

// ── UPC-A forms ──

routes.set("0456456456456", NUTELLA);
await app.lookup("456456456456");
app.click("btn-fix-product");
setTeach("calories", 100);
fireTeach();
await app.lookup("0456456456456");
check("a correction saved under UPC-A applies to its EAN-13 form",
      pressed("btn-source-mine") && /^100 kcal/.test(app.headline()[0]), app.headline()[0]);
app.click("btn-fix-product");
setTeach("calories", 110);
fireTeach();
check("and fixing it from there keeps one entry",
      storedTaught()["456456456456"]?.calories_100g === 110 && !("0456456456456" in storedTaught()),
      app.store.get(TAUGHT_KEY));

// ── leaving ──

app.click("tab-log");
app.click("tab-home");
await app.lookup("5000000000009");   // not found
check("leaving clears the toggle", app.el("source-toggle").hidden === true);

app.click("btn-reset");
app.store.delete(TAUGHT_KEY);
await clearAll();

// ───────────────────────── editing a log entry ────────────────────────
// Tapping a row edits its weight. Entries carry their per-100 g values, so the
// new figures are exactly what a scan at that weight would have credited.

section("editing a log entry");

const tapLogLabel = (i) => logRows()[i].children[0].listeners.click?.();
const editorOpen = () => logRows().some((row) => row.id === "log-edit-form");
const setEditWeight = (value) => { app.el("log-edit-weight").value = String(value); };
const saveEdit = () => app.el("log-edit-form").listeners.submit({ preventDefault() {} });
const editError = () => (app.el("log-edit-error").hidden ? null : app.el("log-edit-error").textContent);
const editTo = (grams) => { tapLogLabel(0); setEditWeight(grams); saveEdit(); };
const logMatchesTotals = () =>
  app.macros() === [sumOf("calories", 0), sumOf("protein", 1), sumOf("carbs", 1), sumOf("fat", 1)].join(" / ");

await app.lookup(NUTELLA_BARCODE, 50);
app.click("btn-add-total");
await wait(1200);

const per100 = storedHistory()[0].per100;
check("a scanned entry stores its per-100 g values",
      per100 && [per100.calories, per100.protein, per100.carbs, per100.fat].every(Number.isFinite),
      JSON.stringify(per100));

app.click("tab-log");
check("its row is editable", logRows()[0].children[0].className.includes("log-edit"),
      logRows()[0].children[0].className);
tapLogLabel(0);
check("tapping it opens the editor", editorOpen());
check("titled with the product",
      textOf(app.el("log-edit-form")).startsWith("Edit Weight for Nutella"), textOf(app.el("log-edit-form")).slice(0, 30));
check("pre-filled with the current weight", app.el("log-edit-weight").value === "50", app.el("log-edit-weight").value);

app.click("log-edit-cancel");
check("Cancel closes it", !editorOpen() && logLabels()[0] === "Nutella — 50g (270 kcal, 3.1g)", logLabels()[0]);
check("and changes nothing", app.macros() === "270 / 3.1 / 28.8 / 15.4", app.macros());

// ── validation ──

for (const bad of ["", "0", "-5", "abc", "99999"]) {
  tapLogLabel(0);
  setEditWeight(bad);
  saveEdit();
  check(`weight ${JSON.stringify(bad)} shows an error and stays open`, editError() !== null && editorOpen(), editError());
  check(`weight ${JSON.stringify(bad)} changes nothing`,
        app.macros() === "270 / 3.1 / 28.8 / 15.4" && storedHistory()[0].weight === 50,
        `${app.macros()} / ${storedHistory()[0].weight} g`);
}
app.click("log-edit-cancel");

// ── a valid edit ──

editTo(100);
check("saving closes the editor", !editorOpen());
check("the entry is rescaled and stored",
      storedHistory()[0].weight === 100 && storedHistory()[0].calories === 539 && storedHistory()[0].protein === 6.3,
      JSON.stringify(storedHistory()[0]));
check("the row shows the new weight", logLabels()[0] === "Nutella — 100g (539 kcal, 6.3g)", logLabels()[0]);
check("the totals move by the difference", app.macros() === "539 / 6.3 / 57.5 / 30.9", app.macros());
check("the counter still equals the sum of the log", logMatchesTotals(), app.macros());
check("the totals are persisted", stored(TOTALS_KEY).calories === 539, app.store.get(TOTALS_KEY));

// Matches what scanning 100 g live would have credited.
await app.lookup(NUTELLA_BARCODE, 100);
const live100 = app.headline().slice(0, 4).map((text) => text.match(/^[\d.]+/)[0]).join(" / ");
app.click("btn-reset");
check("an edited entry equals a live scan at that weight", live100 === "539 / 6.3 / 57.5 / 30.9", live100);

// ── no drift ──

app.click("tab-log");
for (let round = 0; round < 5; round++) {
  for (const grams of [100, 37, 12.5, 333, 50]) editTo(grams);
}
check("many edits back to 50 g land exactly on the 50 g figures",
      app.macros() === "270 / 3.1 / 28.8 / 15.4", app.macros());
check("and the counter still equals the log", logMatchesTotals(), app.macros());

// With other items alongside, only the edited one moves.
await app.lookup(NUTELLA_BARCODE, 100);
app.click("btn-save-meal");
app.click("btn-reset");
app.click("tab-log");
// Ids are timestamps. Adding in the same millisecond as saving would make the
// two equal by coincidence, so the id check below would fail on a fast machine
// (it did, in CI). A short gap keeps it testing the actual bug: a log entry
// that inherits the meal's id matches it however much time has passed.
await wait(5);
tapMeal(0);
await wait(1200);
check("a quick-add's log entry is editable too",
      logRows()[0].children[0].className.includes("log-edit"), logRows()[0].children[0].className);
check("and has an id of its own, not the meal's",
      storedHistory()[1].id !== storedMeals()[0].id, `${storedHistory()[1].id} / ${storedMeals()[0].id}`);
tapMeal(0);
await wait(1200);
check("two adds of one meal get distinct log ids",
      new Set(storedHistory().map((entry) => entry.id)).size === 3, JSON.stringify(storedHistory().map((e) => e.id)));
editTo(20);   // the newest row
check("editing the newest of two identical rows changes that one",
      logLabels()[0].includes("20g") && logLabels()[1].includes("100g") && logLabels()[2].includes("50g"),
      logLabels().join(" | "));
check("with the totals still matching the log", logMatchesTotals(), app.macros());

// ── entries that can't be edited ──

await clearAll();
app.click("btn-custom-toggle");
clearCustomFields();
app.el("custom-name").value = "Soup";
setCustom("calories", 250);
fireCustom();
app.store.set(HISTORY_KEY, JSON.stringify([
  ...storedHistory(),
  // Logged before per100 existed.
  { id: 1, name: "Old Nutella", weight: 50, calories: 270, protein: 3.1, carbs: 28.8, fat: 15.4, timestamp: Date.now() },
  // per100 present but malformed.
  { id: 2, name: "Broken", weight: 50, calories: 100, protein: 1, carbs: 1, fat: 1,
    per100: { calories: "x", protein: 1, carbs: 1, fat: 1 }, timestamp: Date.now() },
]));
await app.loadApp();
app.click("tab-log");
check("custom, pre-update and malformed entries render as plain text",
      logRows().every((row) => !row.children[0].className.includes("log-edit")
                               && row.children[0].listeners.click === undefined),
      logRows().map((row) => row.children[0].className).join(" | "));

// ── leaving and day boundaries ──

await clearAll();
app.store.delete(RESET_TIME_KEY);
app.store.delete(DAY_KEY);
app.setTime("2026-10-28T23:50");
await app.loadApp();
await app.lookup(NUTELLA_BARCODE, 50);
app.click("btn-add-total");
await wait(1200);
app.click("tab-log");

tapLogLabel(0);
app.click("tab-home");
app.click("tab-log");
check("a tab switch closes an open editor", !editorOpen());

tapLogLabel(0);
setEditWeight(100);
app.setTime("2026-10-29T00:10");
saveEdit();
check("an edit saved after the reset time doesn't revive yesterday's entry",
      storedHistory().length === 0 && app.macros() === "0 / 0 / 0 / 0" && !editorOpen(),
      `${storedHistory().length} logged, ${app.macros()}`);
app.setTime(null);

await clearAll();

// ──────────────────────── selecting the weight ────────────────────────
// The first tap into a weight field selects the number, so typing replaces it.

section("selecting the weight");

// A tap as the browser delivers it: pointerdown (before focus moves), focus if
// it wasn't focused already, then click.
const tapField = (field) => {
  field.selected = false;
  field.listeners.pointerdown();
  if (document.activeElement !== field) {
    document.activeElement = field;
    field.listeners.focus();
  }
  field.listeners.click();
};

await app.lookup(NUTELLA_BARCODE);
const weightField = app.el("weight-results");
document.activeElement = null;
tapField(weightField);
check("tapping the results weight selects the whole number", weightField.selected);

weightField.selected = false;
weightField.listeners.pointerdown();
weightField.listeners.click();
check("a second tap into the focused field leaves the caret alone", !weightField.selected);

document.activeElement = null;
weightField.selected = false;
weightField.listeners.focus();
check("focusing it from the keyboard selects it too", weightField.selected);

app.click("btn-add-total");
await wait(1200);
app.click("tab-log");
tapLogLabel(0);
check("the log editor opens with the weight already selected", app.el("log-edit-weight").selected);
document.activeElement = null;
tapField(app.el("log-edit-weight"));
check("and tapping its field selects it as well", app.el("log-edit-weight").selected);

document.activeElement = null;
await clearAll();

// ───────────────────────────── insights ───────────────────────────────
// Finished days are archived before a reset clears them, body weight is kept
// one reading per day, and the Insights tab charts both. Chart.js itself isn't
// under test: a fake records the exact data the app hands each chart.

section("insights");

const DAILY_KEY = "nutri-scanner-historical-totals";
const WEIGHT_KEY = "nutri-scanner-body-weight";
const storedDaily = () => JSON.parse(app.store.get(DAILY_KEY) || "[]");
const storedWeights = () => JSON.parse(app.store.get(WEIGHT_KEY) || "[]");
const startInsights = async (when) => {
  for (const key of [DAILY_KEY, WEIGHT_KEY, RESET_TIME_KEY, DAY_KEY, TARGETS_KEY]) app.store.delete(key);
  app.setTime(when);
  await clearAll();
};
const seedTotals = (logicalDay, values) => {
  app.store.set(TOTALS_KEY, JSON.stringify(values));
  app.store.set(DAY_KEY, JSON.stringify(logicalDay));
};
const dailyRow = (date, calories, targetCalories = 2000) =>
  ({ date, calories, protein: 100, carbs: 200, fat: 60, targetCalories, targetProtein: 150, targetCarbs: 250, targetFat: 70 });
const openInsights = async () => {
  app.click("tab-insights");
  await wait(0);   // the chart library resolves on the next microtask
};
const emptyMessage = (name) => (app.el(`chart-${name}-empty`).hidden ? null : app.el(`chart-${name}-empty`).textContent);
globalThis.confirm = () => true;

// ── archiving a finished day ──

await startInsights("2026-10-28T10:00");
seedDay("2026-10-28");
await app.loadApp();
app.setTime("2026-10-29T00:05");
app.returnToApp();
check("the automatic reset archives the finished day, with that day's goals",
      JSON.stringify(storedDaily()) === JSON.stringify([{
        date: "2026-10-28", calories: 270, protein: 3.1, carbs: 28.8, fat: 15.4,
        targetCalories: 2000, targetProtein: 150, targetCarbs: 250, targetFat: 70,
      }]),
      app.store.get(DAILY_KEY));
check("and still clears the counter afterwards", cleared(), dayState());

seedDay("2026-10-29");
await app.loadApp();
app.click("btn-reset-counter");
check("Reset Counter archives the day too",
      storedDaily().length === 2 && storedDaily()[1].date === "2026-10-29" && storedDaily()[1].calories === 270,
      app.store.get(DAILY_KEY));

seedTotals("2026-10-29", { calories: 500, protein: 10, carbs: 50, fat: 20 });
await app.loadApp();
app.click("btn-reset-counter");
check("a second reset on the same date replaces that row rather than adding one",
      storedDaily().length === 2 && storedDaily()[1].calories === 500, app.store.get(DAILY_KEY));

app.setTime("2026-10-30T09:00");
app.returnToApp();
check("a day with nothing logged isn't archived", storedDaily().length === 2, app.store.get(DAILY_KEY));

app.store.set(RESET_TIME_KEY, JSON.stringify("04:00"));
app.setTime("2026-10-31T01:30");   // still the 30th, logically
seedDay("2026-10-30");
await app.loadApp();
app.setTime("2026-10-31T04:10");
app.returnToApp();
check("with a 04:00 reset, a late-night day is filed under its logical date",
      storedDaily().at(-1).date === "2026-10-30" && storedDaily().length === 3, app.store.get(DAILY_KEY));
app.store.delete(RESET_TIME_KEY);

app.store.set(TARGETS_KEY, JSON.stringify({ calories: 1800, protein: 140, carbs: 200, fat: 60 }));
seedDay("2026-10-31");
await app.loadApp();
app.click("btn-reset-counter");
check("the archived goals are the ones in force that day",
      storedDaily().at(-1).targetCalories === 1800 && storedDaily().at(-1).targetFat === 60,
      JSON.stringify(storedDaily().at(-1)));
app.store.delete(TARGETS_KEY);

// ── body weight ──

await startInsights("2026-10-29T12:00");
await openInsights();
const logWeight = (value) => {
  app.el("body-weight").value = String(value);
  app.el("body-weight-form").listeners.submit({ preventDefault() {} });
};
const weightError = () => (app.el("body-weight-error").hidden ? null : app.el("body-weight-error").textContent);

check("with no weight logged, the status says so",
      app.el("body-weight-status").textContent === "No weight logged today yet.", app.el("body-weight-status").textContent);

for (const bad of ["", "0", "-5", "abc", "999"]) {
  app.el("body-weight-error").hidden = true;
  logWeight(bad);
  check(`weight ${JSON.stringify(bad)} is rejected and nothing is saved`,
        weightError() !== null && storedWeights().length === 0, `${weightError()} | ${app.store.get(WEIGHT_KEY)}`);
}

logWeight("80.5");
check("logging a weight stores it under today's logical date",
      JSON.stringify(storedWeights()) === JSON.stringify([{ date: "2026-10-29", weight: 80.5 }]), app.store.get(WEIGHT_KEY));
check("clears the error and the field", weightError() === null && app.el("body-weight").value === "");
check("and shows it as today's",
      app.el("body-weight-status").textContent.startsWith("Today: 80.5 kg"), app.el("body-weight-status").textContent);

logWeight("80.1");
check("logging again the same day overwrites rather than duplicating",
      JSON.stringify(storedWeights()) === JSON.stringify([{ date: "2026-10-29", weight: 80.1 }]), app.store.get(WEIGHT_KEY));

app.setTime("2026-10-30T07:00");
logWeight("79.9");
check("the next day adds a second reading, in date order",
      storedWeights().map((entry) => `${entry.date}=${entry.weight}`).join() === "2026-10-29=80.1,2026-10-30=79.9",
      app.store.get(WEIGHT_KEY));

await app.loadApp();
await openInsights();
check("weights survive a reload",
      app.el("body-weight-status").textContent.startsWith("Today: 79.9 kg"), app.el("body-weight-status").textContent);

app.store.set(WEIGHT_KEY, "{not json");
await app.loadApp();
await openInsights();
check("corrupt weight storage loads as empty",
      app.el("body-weight-status").textContent === "No weight logged today yet.", app.el("body-weight-status").textContent);

// ── navigation ──

await startInsights("2026-10-29T12:00");
await openInsights();
check("the Insights tab shows its view alone", showing() === "insights", showing());
check("and is marked as the current tab", app.activeTab() === "insights", app.activeTab());
app.click("tab-log");
check("switching away hides it", showing() === "log" && app.activeTab() === "log", showing());

app.click("tab-home");
app.click("btn-scan");
await wait(50);
check("a scan is running", showing() === "scanning", showing());
await openInsights();
camera.showBarcode(NUTELLA_BARCODE);
await wait(400);
check("leaving a scan for Insights cancels it", showing() === "insights", showing());

// ── charts, when Chart.js can't load ──
// No fake yet, so the app tries the real CDN import — which Node refuses.

seedTotals("2026-10-29", { calories: 270, protein: 3.1, carbs: 28.8, fat: 15.4 });
await app.loadApp();
await openInsights();
await wait(50);
check("without Chart.js, each chart with data says it couldn't load",
      emptyMessage("macros")?.startsWith("Charts couldn't load") && emptyMessage("week")?.startsWith("Charts couldn't load"),
      `${emptyMessage("macros")} | ${emptyMessage("week")}`);
check("while one with no data keeps its own message",
      emptyMessage("weight") === "Log your weight to see a trend.", emptyMessage("weight"));

// ── charts, with a recording fake ──

const madeCharts = [];
globalThis.Chart = class {
  constructor(canvas, config) {
    this.canvas = canvas;
    this.config = config;
    this.destroyed = false;
    madeCharts.push(this);
  }
  destroy() { this.destroyed = true; }
};
const liveCharts = () => madeCharts.filter((chart) => !chart.destroyed);
// The newest: a reload in a real browser discards the page's charts with it,
// but here the previous module's instances stay in the list, undestroyed.
const chartOn = (id) => liveCharts().findLast((chart) => chart.canvas.id === id);

await startInsights("2026-10-29T12:00");   // a Thursday
await openInsights();
check("with no data at all, every chart shows its empty message and none is built",
      emptyMessage("macros") === "Nothing logged today yet." && emptyMessage("week") === "Log a day to see your week."
      && emptyMessage("weight") === "Log your weight to see a trend." && liveCharts().length === 0,
      `${emptyMessage("macros")} | ${emptyMessage("week")} | ${emptyMessage("weight")} | ${liveCharts().length}`);

app.store.set(DAILY_KEY, JSON.stringify([dailyRow("2026-10-25", 1800, 1900), dailyRow("2026-10-27", 2300)]));
app.store.set(WEIGHT_KEY, JSON.stringify([{ date: "2026-10-28", weight: 80.4 }, { date: "2026-10-20", weight: 81 }]));
seedTotals("2026-10-29", { calories: 270, protein: 3.1, carbs: 28.8, fat: 15.4 });
await app.loadApp();
await openInsights();
check("entering Insights builds all three charts", liveCharts().length === 3, `${liveCharts().length} live`);

const donut = chartOn("chart-macros").config;
check("the donut splits today's energy by macro, in kcal",
      donut.type === "doughnut" && donut.data.datasets[0].data.join() === "12,115,139",
      `${donut.type} ${donut.data.datasets[0].data.join()}`);
check("labelled with each share", donut.data.labels.join() === "Protein 5%,Carbs 43%,Fat 52%", donut.data.labels.join());

const week = chartOn("chart-week").config.data;
check("the week chart covers seven days ending today",
      week.labels.join() === "Fri,Sat,Sun,Mon,Tue,Wed,Today", week.labels.join());
check("archived days in their slots, missing days as gaps, today live",
      JSON.stringify(week.datasets[0].data) === JSON.stringify([null, null, 1800, null, 2300, null, 270]),
      JSON.stringify(week.datasets[0].data));
check("each day against its own goal",
      JSON.stringify(week.datasets[1].data) === JSON.stringify([null, null, 1900, null, 2000, null, 2000]),
      JSON.stringify(week.datasets[1].data));
check("the week chart has a readable summary",
      app.el("chart-week").attrs["aria-label"].includes("Sun 1800 of 1900 kcal")
      && app.el("chart-week").attrs["aria-label"].includes("Mon not logged"),
      app.el("chart-week").attrs["aria-label"]);

const trend = chartOn("chart-weight").config.data;
check("the weight chart gets readings oldest first",
      trend.labels.join() === "20 Oct,28 Oct" && trend.datasets[0].data.join() === "81,80.4",
      `${trend.labels.join()} | ${trend.datasets[0].data.join()}`);

const firstThree = liveCharts();
app.click("tab-home");
await openInsights();
check("re-entering destroys the old charts before building new ones",
      firstThree.every((chart) => chart.destroyed) && liveCharts().length === 3 && !liveCharts().some((c) => firstThree.includes(c)),
      `${madeCharts.length} made, ${liveCharts().length} live`);

logWeight("80.2");
await wait(0);
check("logging a weight redraws the trend with it",
      chartOn("chart-weight").config.data.datasets[0].data.join() === "81,80.4,80.2" && liveCharts().length === 3,
      chartOn("chart-weight").config.data.datasets[0].data.join());

app.store.set(DAILY_KEY, JSON.stringify([
  dailyRow("2026-10-27", 2300),
  dailyRow("27/10/2026", 999),
  { ...dailyRow("2026-10-26", 999), calories: "lots" },
  null,
  "junk",
]));
await app.loadApp();
await openInsights();
check("malformed history rows are dropped one by one",
      JSON.stringify(chartOn("chart-week").config.data.datasets[0].data) === JSON.stringify([null, null, null, null, 2300, null, 270]),
      JSON.stringify(chartOn("chart-week").config.data.datasets[0].data));

app.store.set(DAILY_KEY, "{not json");
await app.loadApp();
await openInsights();
check("corrupt history loads as empty",
      JSON.stringify(chartOn("chart-week").config.data.datasets[0].data) === JSON.stringify([null, null, null, null, null, null, 270]),
      JSON.stringify(chartOn("chart-week").config.data.datasets[0].data));

delete globalThis.Chart;
app.click("tab-home");
app.setTime(null);
await startInsights(null);

// ──────────────────────── live API contract ───────────────────────────
// Values aren't asserted — only that the response still has the shape app.js
// reads. This is what would break silently if Open Food Facts changed its API.

if (LIVE) {
  section("live Open Food Facts contract");
  globalThis.fetch = realFetch;

  // An explicit controller rather than AbortSignal.timeout(): the latter leaves
  // a 15 s timer alive after the fetch resolves, holding the process open.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const fields = "product_name,brands,quantity,nutriments,nutrition_data_per";
    const response = await fetch(
      `https://world.openfoodfacts.org/api/v2/product/${NUTELLA_BARCODE}.json?fields=${fields}`,
      { signal: controller.signal },
    );
    check("live API responds 200", response.ok, `HTTP ${response.status}`);

    const data = await response.json();
    check("live API still returns status: 1", data.status === 1, `status=${data.status}`);

    const nutriments = data.product?.nutriments ?? {};
    const required = [
      "energy-kcal_100g", "proteins_100g", "carbohydrates_100g", "fat_100g",
      "sugars_100g", "saturated-fat_100g", "fiber_100g", "salt_100g",
    ];
    const missing = required.filter((key) => !Number.isFinite(Number(nutriments[key])));
    check("every nutriment key app.js reads is still present and numeric",
          missing.length === 0, missing.length ? `missing: ${missing.join(", ")}` : "all 8 present");
    check("nutrition_data_per is still reported", typeof data.product?.nutrition_data_per === "string",
          data.product?.nutrition_data_per);
  } catch (err) {
    check("live API reachable", false, `${err.name}: ${err.message} (re-run with --offline to skip)`);
  } finally {
    clearTimeout(timeout);
  }
} else {
  section("live Open Food Facts contract");
  console.log("skipped (--offline)");
}

finish();
