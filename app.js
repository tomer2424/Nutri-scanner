// Nutri Scanner — barcode → Open Food Facts → nutrition scaled to a weight.

const WASM_PONYFILL =
  "https://cdn.jsdelivr.net/npm/barcode-detector@3.2.3/dist/es/ponyfill.min.js";

const API_BASE = "https://world.openfoodfacts.org/api/v2/product/";
const API_FIELDS = [
  "product_name", "product_name_en", "brands", "image_small_url",
  "quantity", "nutriments", "nutrition_data_per", "serving_size",
].join(",");

const WANTED_FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e"];
const SCAN_INTERVAL_MS = 100;
const BAND_FRACTION = 0.4;   // centre slice of the frame we actually decode
const FETCH_TIMEOUT_MS = 10000;
const MAX_GRAMS = 10000;
const DEFAULT_GRAMS = "100";   // the label basis, so the first numbers match the pack
// Namespaced because every GitHub Pages project under the same account shares
// one origin, and therefore one localStorage. A bare "savedMeals" would be a
// live collision risk with any other app published there.
const TOTALS_KEY = "nutri-scanner-totals";
const MEALS_KEY = "nutri-scanner-meals";
const HISTORY_KEY = "nutri-scanner-history";
const TARGETS_KEY = "nutri-scanner-targets";
const HOME_KEY = "nutri-scanner-home";
const RESET_TIME_KEY = "nutri-scanner-reset-time";
const DAY_KEY = "nutri-scanner-logical-day";
const CUSTOM_PRODUCTS_KEY = "nutri-scanner-custom-products";
const DAILY_HISTORY_KEY = "nutri-scanner-historical-totals";
const BODY_WEIGHT_KEY = "nutri-scanner-body-weight";
const DEFAULT_RESET_TIME = "00:00";
const RESET_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ADDED_FEEDBACK_MS = 800;
const MAX_MEAL_NAME = 60;
const MAX_TARGET = 100000;
const MIN_BODY_WEIGHT = 20;    // kg; outside this is a typo, not a person
const MAX_BODY_WEIGHT = 400;
const WEEK_DAYS = 7;
// Loaded only when Insights is first opened, so a quick scan never waits on it.
const CHART_MODULE = "https://cdn.jsdelivr.net/npm/chart.js@4.4.1/auto/+esm";
const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// The four tracked macros, declared once. Totals, saved meals, log entries,
// targets and the progress cards all iterate this list, so a metric cannot be
// credited in one place and forgotten in another.
//   key      — field name in totals / meals / history / targets
//   source   — matching field on currentValues()
//   onHome   — whether its card shows on the home screen by default. The user
//              can change this from Edit Goals. A macro without a card is
//              still credited, stored and targeted exactly the same.
//   nutriment — the Open Food Facts field it's read from, which a taught
//              product is translated back into
//   max100   — the most a label can sensibly claim per 100 g; anything above is
//              taken as a typo when teaching a product
//   kcalPerGram — energy per gram, for the Insights macro split; calories
//              themselves have none
const MACROS = [
  { key: "calories", source: "kcal",          label: "Calories", unit: "kcal", decimals: 0, fallback: 2000, onHome: true,  nutriment: "energy-kcal_100g",   max100: 1000, kcalPerGram: null },
  { key: "protein",  source: "proteins",      label: "Protein",  unit: "g",    decimals: 1, fallback: 150,  onHome: true,  nutriment: "proteins_100g",      max100: 100,  kcalPerGram: 4 },
  { key: "carbs",    source: "carbohydrates", label: "Carbs",    unit: "g",    decimals: 1, fallback: 250,  onHome: false, nutriment: "carbohydrates_100g", max100: 100,  kcalPerGram: 4 },
  { key: "fat",      source: "fat",           label: "Fat",      unit: "g",    decimals: 1, fallback: 70,   onHome: false, nutriment: "fat_100g",           max100: 100,  kcalPerGram: 9 },
];

// "targetCalories", "targetProtein"… — the goal fields in a daily history row.
const targetKey = (macro) => `target${macro.label}`;

const zeroTotals = () => Object.fromEntries(MACROS.map((m) => [m.key, 0]));

const $ = (id) => document.getElementById(id);

const els = {
  btnScan: $("btn-scan"),
  btnManualToggle: $("btn-manual-toggle"),
  manualForm: $("manual-form"),
  manualBarcode: $("manual-barcode"),
  manualError: $("manual-error"),
  video: $("video"),
  btnCancelScan: $("btn-cancel-scan"),
  loadingText: $("loading-text"),
  productImage: $("product-image"),
  productName: $("product-name"),
  productBrand: $("product-brand"),
  productBarcode: $("product-barcode"),
  weightResults: $("weight-results"),
  weightError: $("weight-error"),
  headline: $("headline"),
  secondary: $("secondary"),
  resultNote: $("result-note"),
  btnAddTotal: $("btn-add-total"),
  btnSaveMeal: $("btn-save-meal"),
  btnReset: $("btn-reset"),
  btnFixProduct: $("btn-fix-product"),
  sourceToggle: $("source-toggle"),
  btnSourceMine: $("btn-source-mine"),
  btnSourceOff: $("btn-source-off"),
  teachForm: $("teach-form"),
  teachTitle: $("teach-title"),
  teachBarcode: $("teach-barcode"),
  teachName: $("teach-name"),
  teachError: $("teach-error"),
  btnTeachCancel: $("btn-teach-cancel"),
  totalsGrid: $("totals-grid"),
  btnOptions: $("btn-options"),
  optionsMenu: $("options-menu"),
  btnResetCounter: $("btn-reset-counter"),
  btnEditGoals: $("btn-edit-goals"),
  btnGoalsCancel: $("btn-goals-cancel"),
  targetsForm: $("targets-form"),
  targetsError: $("targets-error"),
  btnResetTime: $("btn-reset-time"),
  btnResetTimeCancel: $("btn-reset-time-cancel"),
  resetTimeForm: $("reset-time-form"),
  resetTimeInput: $("reset-time"),
  resetTimeError: $("reset-time-error"),
  btnCustomToggle: $("btn-custom-toggle"),
  customForm: $("custom-form"),
  customName: $("custom-name"),
  customError: $("custom-error"),
  customSaveMeal: $("custom-save-meal"),
  btnCustomSubmit: $("btn-custom-submit"),
  mealsSection: $("meals-section"),
  mealsList: $("meals-list"),
  logList: $("log-list"),
  logEmpty: $("log-empty"),
  errorMessage: $("error-message"),
  errorDetail: $("error-detail"),
  btnErrorReset: $("btn-error-reset"),
  btnTeach: $("btn-teach"),
  diagnostics: $("diagnostics"),
  bodyWeightForm: $("body-weight-form"),
  bodyWeightInput: $("body-weight"),
  bodyWeightError: $("body-weight-error"),
  bodyWeightStatus: $("body-weight-status"),
  crop: $("crop"),
};

// Bottom-nav tabs. Each one is a <button id="tab-NAME"> in the nav bar and a
// <section id="view-NAME">; adding a tab is one entry here plus that markup.
const TABS = ["home", "log", "insights"];
const VIEWS = [...TABS, "scanning", "loading", "results", "error", "teach"];

let view = "home";
// Bumped by every reset(). A camera start or lookup still awaiting when the
// user navigates away compares against it and drops its result, rather than
// yanking them back to a scan they have already left.
let flow = 0;
let product = null;      // cached OFF product, so weight edits never refetch
let engineLabel = "starting…";
let totals = zeroTotals();
let targets = {};
let shown = [];          // keys of the macros whose cards show on Home
let resetTime = DEFAULT_RESET_TIME;
let day = null;          // the logical day the totals and log belong to
let meals = [];
let history = [];
let taught = {};         // barcode → product the user typed in from the label
let shownCode = null;    // the barcode on the results screen
// The product the teach form is for: its barcode, a name to start from, and —
// when fixing one already taught — the key it's stored under.
let teachCode = null;
let teachName = "";
let teachKey = null;
// Set when the teach form is correcting a product Open Food Facts does have,
// rather than filling a gap in it.
let teachOverride = false;
// When the user has saved their own values over an Open Food Facts product,
// the results screen keeps both and shows one: `offProduct` is the database's,
// `useMine` says whether `product` is the user's version of it instead.
let offProduct = null;
let useMine = false;
let editingId = null;    // the log entry whose weight is being edited
let dailyHistory = [];   // one row per finished logical day, oldest first
let bodyWeights = [];    // one { date, weight } per logical day, oldest first
let charts = [];         // live Chart.js instances on the Insights tab
let chartLib = null;     // the pending or loaded Chart.js import
let insightsRender = 0;  // bumped per render, so a slow chart load can't paint a stale one
let addedTimer = null;
let mealAddedTimer = null;
let customTimer = null;

// ───────────────────────── view state ─────────────────────────

function setState(name) {
  view = name;
  for (const v of VIEWS) $(`view-${v}`).hidden = v !== name;

  // The scan flow belongs to Home, so its tab stays lit through scanning,
  // loading and results.
  const activeTab = TABS.includes(name) ? name : "home";
  for (const tab of TABS) {
    if (tab === activeTab) $(`tab-${tab}`).setAttribute("aria-current", "page");
    else $(`tab-${tab}`).removeAttribute("aria-current");
  }

  // Everything in the ⋮ menu acts on the Home screen, so it's only offered
  // there. Closed on the way out, so it can't reappear already open.
  const onHome = name === "home";
  els.btnOptions.hidden = !onHome;
  if (!onHome) closeMenu();

  // Saving a meal from the results screen doesn't repaint the list, since it
  // isn't on screen. Every route into the Log tab passes through here, so the
  // lists can't go stale via a path that forgot to refresh them.
  if (name === "log") {
    renderMeals();
    renderHistory();
  }
  if (name === "insights") renderInsights();
}

// `teachable` offers Add Product Details, for the two errors that are a gap in
// the data rather than a fault: not found, and found with no nutrition facts.
function showError(message, detail, teachable = false) {
  els.errorMessage.textContent = message;
  els.errorDetail.textContent = detail || "";
  els.errorDetail.hidden = !detail;
  els.btnTeach.hidden = !teachable;
  // One primary action: teaching when it's offered, otherwise scanning again.
  els.btnErrorReset.className = teachable ? "btn btn-secondary" : "btn btn-primary";
  setState("error");
}

function setDiagnostics(extra) {
  els.diagnostics.textContent = `engine: ${engineLabel}${extra ? ` · ${extra}` : ""}`;
}

// ────────────────────── scanner engine ────────────────────────
// iOS Safari has no BarcodeDetector at all. Android Chrome has one, but it
// delegates to Google Play Services — and when that is missing (China-ROM or
// de-Googled Xiaomi devices) the spec says getSupportedFormats() resolves to an
// empty array and detect() rejects with NotSupportedError. So existence is not
// enough: probe the formats, and keep the wasm decoder ready as a fallback.

let wasmCtor = null;
let detector = null;
let detectorReady = null;

async function loadWasmCtor() {
  if (!wasmCtor) {
    const mod = await import(WASM_PONYFILL);
    wasmCtor = mod.BarcodeDetector;
  }
  return wasmCtor;
}

async function nativeFormats() {
  const Native = globalThis.BarcodeDetector;
  if (!Native || typeof Native.getSupportedFormats !== "function") return [];
  try {
    const formats = await Native.getSupportedFormats();
    return Array.isArray(formats) ? formats : [];
  } catch {
    return [];
  }
}

async function buildDetector() {
  const supported = await nativeFormats();
  const usable = WANTED_FORMATS.filter((f) => supported.includes(f));

  // ean_13 is the format that matters for retail food products.
  if (usable.includes("ean_13")) {
    try {
      const made = new globalThis.BarcodeDetector({ formats: usable });
      engineLabel = "native";
      return made;
    } catch {
      // fall through to wasm
    }
  }

  const Ctor = await loadWasmCtor();
  const made = new Ctor({ formats: WANTED_FORMATS });
  engineLabel = "wasm";
  return made;
}

async function initDetector() {
  detector = await buildDetector();

  // Warm up now rather than on first tap, so the ~1 MB wasm is fetched and
  // compiled before the camera ever opens.
  const warm = document.createElement("canvas");
  warm.width = warm.height = 1;
  try { await detector.detect(warm); } catch { /* 1x1 decode failure is fine */ }

  setDiagnostics();
  return detector;
}

function ensureDetector() {
  if (!detectorReady) {
    detectorReady = initDetector().catch((err) => {
      detectorReady = null;
      engineLabel = "unavailable";
      setDiagnostics();
      throw err;
    });
  }
  return detectorReady;
}

// Covers the case where Play Services reports formats but cannot actually
// decode yet (the barcode module downloads lazily).
async function demoteToWasm() {
  const Ctor = await loadWasmCtor();
  detector = new Ctor({ formats: WANTED_FORMATS });
  engineLabel = "wasm (demoted from native)";
  setDiagnostics();
}

// ─────────────────────────── camera ───────────────────────────

let stream = null;
let scanTimer = null;
let scanning = false;

function cameraErrorMessage(err) {
  const name = err && err.name;
  if (name === "NotAllowedError" || name === "SecurityError") {
    return [
      "Camera access was denied.",
      "Allow the camera for this site and try again. On a Redmi or other MIUI phone, check two places: Chrome's own site permissions, and the system permission manager in Settings → Apps → Chrome.",
    ];
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return ["No camera found on this device.", "You can still use “Enter Barcode Manually”."];
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return ["The camera is already in use.", "Close other apps or tabs using the camera, then try again."];
  }
  return ["Could not start the camera.", err ? `${err.name}: ${err.message}` : ""];
}

async function startCamera() {
  // Both iOS and Android expose mediaDevices only in a secure context, so this
  // is exactly what a plain-HTTP LAN test looks like from the inside.
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showError(
      "Camera needs a secure (HTTPS) connection.",
      "Open this page over https:// or on localhost. A plain http:// address — including a http://192.168.x.x LAN address — gives the browser no camera access at all.",
    );
    return;
  }

  setState("scanning");
  const mine = flow;

  let opened;
  try {
    opened = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    });
  } catch (err) {
    if (mine !== flow) return;
    const [message, detail] = cameraErrorMessage(err);
    showError(message, detail);
    return;
  }

  // Left while the permission prompt was up: release the camera rather than
  // leave its indicator on behind whatever screen they went to.
  if (mine !== flow) {
    for (const track of opened.getTracks()) track.stop();
    return;
  }

  stream = opened;
  els.video.srcObject = stream;
  try { await els.video.play(); } catch { /* autoplay attrs normally cover it */ }

  try {
    await ensureDetector();
  } catch {
    stopCamera();
    if (mine !== flow) return;
    showError(
      "Could not load the barcode scanner.",
      "The decoder is fetched from a CDN on first load. Check your connection, or use “Enter Barcode Manually”.",
    );
    return;
  }

  if (mine !== flow) return;   // reset() has already stopped the stream
  scanning = true;
  setDiagnostics("scanning");
  scanLoop();
}

function stopCamera() {
  scanning = false;
  clearTimeout(scanTimer);
  scanTimer = null;
  if (stream) {
    for (const track of stream.getTracks()) track.stop();
    stream = null;
  }
  els.video.srcObject = null;
}

// Decode only the centre band. Fewer pixels per attempt, and it matches the
// on-screen reticle — which nudges the user to fill the frame, the single
// biggest lever on 1D decode accuracy.
function cropBand() {
  const vw = els.video.videoWidth;
  const vh = els.video.videoHeight;
  if (!vw || !vh) return null;

  const bandHeight = Math.max(1, Math.round(vh * BAND_FRACTION));
  const top = Math.round((vh - bandHeight) / 2);

  els.crop.width = vw;
  els.crop.height = bandHeight;
  els.crop
    .getContext("2d", { willReadFrequently: true })
    .drawImage(els.video, 0, top, vw, bandHeight, 0, 0, vw, bandHeight);

  return els.crop;
}

async function scanLoop() {
  if (!scanning) return;

  try {
    const frame = cropBand();
    if (frame) {
      const found = await detector.detect(frame);
      if (scanning && found && found.length) {
        const raw = String(found[0].rawValue || "").replace(/\D/g, "");
        if (raw) {
          stopCamera();
          lookUp(raw);
          return;
        }
      }
    }
  } catch (err) {
    if (err && err.name === "NotSupportedError" && engineLabel === "native") {
      try { await demoteToWasm(); } catch { /* keep trying with what we have */ }
    }
    // Any other error here is a failed decode attempt — expected, keep going.
  }

  if (scanning) scanTimer = setTimeout(scanLoop, SCAN_INTERVAL_MS);
}

// ──────────────────────────── API ─────────────────────────────

class NetworkError extends Error {}

// UPC-A codes are often reported as a 13-digit EAN with a leading zero, and the
// native and wasm engines don't always agree on which form they hand back.
function barcodeVariants(code) {
  const variants = [code];
  if (code.length === 13 && code.startsWith("0")) variants.push(code.slice(1));
  else if (code.length === 12) variants.push(`0${code}`);
  return variants;
}

async function fetchProduct(code) {
  const url = `${API_BASE}${encodeURIComponent(code)}.json?fields=${API_FIELDS}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  let response;
  try {
    response = await fetch(url, { signal: controller.signal });
  } catch {
    throw new NetworkError();
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 404) return null;
  if (!response.ok) throw new NetworkError();

  let data;
  try {
    data = await response.json();
  } catch {
    throw new NetworkError();
  }

  if (data.status !== 1 || !data.product) return null;
  return data.product;
}

async function lookUp(code) {
  shownCode = null;
  offProduct = null;
  useMine = false;

  // A product the user taught from scratch never goes to the network: it isn't
  // in Open Food Facts, or it was missing the numbers we need. One they
  // corrected still does, so the toggle can offer the database's figures too.
  const local = findTaught(code);
  if (local && local[1].fromOff !== true) {
    product = taughtProduct(...local);
    renderResults(code);
    return;
  }

  const mine = flow;
  setState("loading");
  els.loadingText.textContent = `Looking up ${code}…`;

  try {
    for (const variant of barcodeVariants(code)) {
      const found = await fetchProduct(variant);
      // Navigated away mid-lookup: the answer is no longer wanted.
      if (mine !== flow) return;
      if (found) {
        offProduct = found;
        // The user's values win by default: they were saved because the
        // database had this product wrong.
        useMine = !!local;
        product = local ? withOverride(found, ...local) : found;
        renderResults(code);
        return;
      }
    }
    // Gone from Open Food Facts since, but the user's values still describe it.
    if (local) {
      product = taughtProduct(...local);
      renderResults(code);
      return;
    }
    teachCode = code;
    teachName = "";
    showError(
      "Product not found in database.",
      `Barcode ${code} isn't in Open Food Facts. It's a crowd-sourced database, so local and store-brand products are often missing — that isn't a scanning fault. You can add its details from the label.`,
      true,
    );
  } catch (err) {
    if (mine !== flow) return;
    // Offline: the user's own values don't need the network.
    if (local) {
      product = taughtProduct(...local);
      renderResults(code);
      return;
    }
    if (err instanceof NetworkError) {
      showError("Network error, please try again.", "The lookup could not reach Open Food Facts.");
    } else {
      showError("Something went wrong.", `${err.name}: ${err.message}`);
    }
  }
}

// ──────────────────── nutrition + calculation ─────────────────

function toNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function kcalPer100(nutriments) {
  const direct = toNumber(nutriments["energy-kcal_100g"]);
  if (direct !== null) return direct;

  // Some entries only carry kJ. Converting beats blanking the headline number.
  const generic = toNumber(nutriments.energy_100g);
  if (generic !== null) {
    const unit = String(nutriments.energy_unit || "kJ").toLowerCase();
    return unit === "kcal" ? generic : generic / 4.184;
  }

  const kj = toNumber(nutriments["energy-kj_100g"]);
  return kj === null ? null : kj / 4.184;
}

function scale(per100, weight) {
  return per100 === null ? null : (weight / 100) * per100;
}

function format(value, decimals) {
  if (value === null) return "—";
  if (decimals === 0) return String(Math.round(value));
  const fixed = value.toFixed(decimals);
  return fixed.endsWith(".0") ? fixed.slice(0, -2) : fixed;
}

// "100 g" is the usual basis, but drinks are per 100 ml.
function basisUnit(item) {
  return /\b\d*\s*(ml|cl|l|liter|litre)\b/i.test(item.quantity || "") ? "ml" : "g";
}

// Per 100 g (or ml), straight from the product; null where it has no figure.
// The results screen, saved items and log edits all scale from these.
function per100Values(item) {
  const n = item.nutriments || {};
  return {
    kcal: kcalPer100(n),
    proteins: toNumber(n.proteins_100g),
    carbohydrates: toNumber(n.carbohydrates_100g),
    fat: toNumber(n.fat_100g),
    sugars: toNumber(n.sugars_100g),
    saturatedFat: toNumber(n["saturated-fat_100g"]),
    fiber: toNumber(n.fiber_100g),
    salt: toNumber(n.salt_100g),
  };
}

function renderResults(scannedCode) {
  const per100 = per100Values(product);

  // Distinguishing this from "not found" tells the user the scan itself worked.
  if (MACROS.every((macro) => per100[macro.source] === null)) {
    teachCode = scannedCode;
    teachName = String(product.product_name || product.product_name_en || "");
    showError(
      "This product has no nutrition data yet.",
      `${product.product_name || "The product"} was found in Open Food Facts, but nobody has filled in its nutrition facts. The barcode scanned correctly. You can add them from the label.`,
      true,
    );
    return;
  }

  shownCode = scannedCode;
  // Offered on every result: a taught product can have a typo, and an Open
  // Food Facts one can simply be wrong.
  const hasMine = findTaught(scannedCode) !== null;
  els.btnFixProduct.textContent = hasMine ? "Fix Product Details" : "Values wrong? Enter your own";
  els.btnFixProduct.hidden = false;
  // The toggle needs both sides, so it's hidden when the lookup was answered
  // from the phone alone (offline, or a product taught from scratch).
  els.sourceToggle.hidden = !(hasMine && offProduct);
  els.btnSourceMine.setAttribute("aria-pressed", String(useMine));
  els.btnSourceOff.setAttribute("aria-pressed", String(!useMine));

  const name = product.product_name || product.product_name_en || "Unnamed product";
  els.productName.textContent = name;
  els.productBrand.textContent = product.brands || "";
  els.productBrand.hidden = !product.brands;
  els.productBarcode.textContent = scannedCode;

  if (product.image_small_url) {
    els.productImage.src = product.image_small_url;
    els.productImage.alt = name;
    els.productImage.hidden = false;
  } else {
    els.productImage.hidden = true;
    els.productImage.removeAttribute("src");
  }

  els.weightResults.value = DEFAULT_GRAMS;
  renderNutrition();

  const notes = [];
  if (product.taughtKey) notes.push("Saved on this phone from values you entered.");
  // The user's values are per 100 g by construction, so this concerns only the database's.
  if (!product.taughtKey && product.nutrition_data_per && product.nutrition_data_per !== "100g") {
    notes.push(`Heads up: this entry reports values per ${product.nutrition_data_per}, not per 100 g.`);
  }
  if (basisUnit(product) === "ml") {
    notes.push("This looks like a drink — values are per 100 ml, so grams and millilitres are being treated as equivalent.");
  }
  els.resultNote.textContent = notes.join(" ");
  els.resultNote.hidden = notes.length === 0;

  setState("results");
}

// Shared by the results screen and a log entry's weight editor.
function validWeight(input) {
  const raw = String(input).trim();
  if (raw === "") return { error: "Enter a weight in grams." };

  const value = Number(raw);
  if (!Number.isFinite(value)) return { error: "That isn't a number — enter a weight in grams." };
  if (value <= 0) return { error: "Enter a weight greater than zero." };
  if (value > MAX_GRAMS) return { error: `That's over ${MAX_GRAMS} g — check for a typo.` };

  return { value };
}

function readWeight() {
  return validWeight(els.weightResults.value);
}

// The first tap into a weight field selects the whole number, so typing
// replaces it rather than appending to it. Selecting on focus alone doesn't
// hold: the pointer's release lands after focus and drops a caret where it
// was tapped. So a tap that focuses the field selects again on click, while a
// second tap into an already-focused field places the caret as usual, for
// editing a single digit.
function selectAllOnTap(input) {
  let alreadyFocused = false;
  input.addEventListener("pointerdown", () => { alreadyFocused = document.activeElement === input; });
  input.addEventListener("focus", () => input.select());
  input.addEventListener("click", () => { if (!alreadyFocused) input.select(); });
}

// Every scaled number the results screen shows comes from here, and so does
// every number "Add to Daily Total" adds. One source of truth, so the total can
// never drift from what was on screen. Null for an invalid weight, which is
// what blocks Add and Save — not just their disabled state.
function currentValues() {
  const { value: weight } = readWeight();
  if (!product || weight === undefined) return null;

  const per100 = per100Values(product);
  const values = { weight, per100 };
  for (const [key, value] of Object.entries(per100)) values[key] = scale(value, weight);
  return values;
}

// The grams field's input handler, and the first render of every result.
// Recalculates from the cached product — never refetches.
function renderNutrition() {
  const { error } = readWeight();
  els.weightError.textContent = error || "";
  els.weightError.hidden = !error;

  // While "Added! ✓" shows, the add has happened and the screen is on its way
  // home; re-enabling here would let a keystroke unlock a second add.
  if (!addedTimer) els.btnAddTotal.disabled = !!error;
  // A new weight is a new portion, so "Saved! ✓" no longer describes it.
  els.btnSaveMeal.textContent = "Save as Quick Add";
  els.btnSaveMeal.disabled = !!error;

  // An invalid weight blanks every figure to "—" rather than leaving the last
  // valid set on screen beside the error.
  const values = currentValues();
  const pick = (key) => (values ? values[key] : null);

  const headline = [
    { label: "Calories", value: pick("kcal"), unit: "kcal", decimals: 0 },
    { label: "Protein", value: pick("proteins"), unit: "g", decimals: 1 },
    { label: "Carbs", value: pick("carbohydrates"), unit: "g", decimals: 1 },
    { label: "Fat", value: pick("fat"), unit: "g", decimals: 1 },
  ];

  els.headline.replaceChildren(...headline.map((stat) => {
    const card = document.createElement("div");
    card.className = "stat";

    const value = document.createElement("div");
    value.className = "stat-value";
    value.textContent = format(stat.value, stat.decimals);

    const unitSpan = document.createElement("span");
    unitSpan.className = "stat-unit";
    unitSpan.textContent = ` ${stat.unit}`;
    value.append(unitSpan);

    const label = document.createElement("div");
    label.className = "stat-label";
    label.textContent = stat.label;

    card.append(value, label);
    return card;
  }));

  const secondary = [
    { label: "Sugars", value: pick("sugars"), decimals: 1 },
    { label: "Saturated fat", value: pick("saturatedFat"), decimals: 1 },
    { label: "Fiber", value: pick("fiber"), decimals: 1 },
    { label: "Salt", value: pick("salt"), decimals: 2 },
  ];

  els.secondary.replaceChildren(...secondary.map((row) => {
    const wrapper = document.createElement("div");
    wrapper.className = "secondary-row";

    const term = document.createElement("dt");
    term.textContent = row.label;

    const definition = document.createElement("dd");
    const formatted = format(row.value, row.decimals);
    definition.textContent = formatted === "—" ? "—" : `${formatted} g`;

    wrapper.append(term, definition);
    return wrapper;
  }));

  setDiagnostics(values
    ? `${format(values.weight, 1)} ${basisUnit(product)} of ${product.product_name || "product"}`
    : "");
}

// ────────────────────── daily counter ─────────────────────────
// Totals run until the logical day ends (see checkDay) or the user presses
// Reset Counter.

function readStored(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;   // absent, unreadable and unparseable all mean "start fresh"
  }
}

function writeStored(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // iOS Safari in Private Browsing throws on every write. Swallowing it keeps
    // the feature working for the session; it just won't survive a reload.
  }
}

// A number from storage, or the fallback. Validating rather than trusting:
// one NaN would poison every later add and never recover without a reset.
function storedNumber(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function loadTotals() {
  const parsed = readStored(TOTALS_KEY);
  const loaded = zeroTotals();
  for (const macro of MACROS) loaded[macro.key] = storedNumber(parsed?.[macro.key], 0);

  // Totals saved before carbs and fat existed used { kcal, protein }. Carry the
  // calories across rather than silently zeroing a counter mid-day.
  if (!Number.isFinite(parsed?.calories) && Number.isFinite(parsed?.kcal)) {
    loaded.calories = parsed.kcal;
  }
  return loaded;
}

function saveTotals() {
  writeStored(TOTALS_KEY, totals);
}

function loadTargets() {
  const parsed = readStored(TARGETS_KEY);
  const loaded = {};
  // Per-field fallback: one bad value shouldn't discard the other three.
  for (const macro of MACROS) {
    const value = parsed?.[macro.key];
    loaded[macro.key] = Number.isFinite(value) && value > 0 ? value : macro.fallback;
  }
  return loaded;
}

const defaultShown = () => MACROS.filter((m) => m.onHome).map((m) => m.key);

// Filtered through MACROS, so unknown keys drop out and the cards keep their
// usual order whatever order was stored. An empty result would leave Home with
// no cards at all, so it falls back to the defaults.
function loadShown() {
  const parsed = readStored(HOME_KEY);
  if (!Array.isArray(parsed)) return defaultShown();
  const loaded = MACROS.filter((m) => parsed.includes(m.key)).map((m) => m.key);
  return loaded.length ? loaded : defaultShown();
}

function progressPercent(current, target) {
  if (!(target > 0)) return 0;
  return Math.min(100, (current / target) * 100);
}

function renderTotals() {
  els.totalsGrid.replaceChildren(...MACROS.map((macro) => {
    const current = totals[macro.key] || 0;
    const target = targets[macro.key];
    const percent = progressPercent(current, target);

    const card = document.createElement("div");
    card.className = "stat";
    // Built and kept current even when hidden, so ticking a macro back on in
    // Edit Goals shows the right number straight away.
    card.hidden = !shown.includes(macro.key);

    const value = document.createElement("div");
    value.className = "stat-value";

    const amount = document.createElement("span");
    amount.id = `total-${macro.key}`;
    amount.textContent = format(current, macro.decimals);

    const against = document.createElement("span");
    against.className = "stat-unit";
    against.textContent = ` / ${format(target, macro.decimals)} ${macro.unit}`;

    value.append(amount, against);

    const label = document.createElement("div");
    label.className = "stat-label";
    label.textContent = macro.label;

    const track = document.createElement("div");
    track.className = "meter";
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-label", `${macro.label} progress`);
    track.setAttribute("aria-valuenow", String(Math.round(percent)));
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");

    const fill = document.createElement("div");
    fill.className = percent >= 100 ? "meter-fill meter-full" : "meter-fill";
    fill.id = `meter-${macro.key}`;
    // Capped at 100% so an overshoot can't paint outside the track.
    fill.style.width = `${percent}%`;

    track.append(fill);
    card.append(value, label, track);
    return card;
  }));
}

// Reads back exactly what format() put on screen. Rounding the number a second
// time by any other route is not equivalent: 50 g of Nutella is 3.15 g protein,
// which toFixed(1) renders "3.1" (the stored double is 3.1499…) while
// Math.round(3.15 * 10) / 10 gives 3.2, because 3.15 * 10 lands on exactly 31.5
// in float64. Going through format() makes "adds what it showed you" literal.
function displayed(value, decimals) {
  return value === null ? 0 : Number(format(value, decimals));
}

// The single path into the daily totals. The results-screen button and a saved
// quick-add both go through here, and the log entry is written here too — so an
// item can't be credited without being logged, which is what keeps the log and
// the totals reconcilable.
function creditTotals(item) {
  // A tab left open and on screen never fires visibilitychange, so the reset
  // time can pass unnoticed. Checking here keeps an item from landing in
  // yesterday's totals.
  checkDay();
  for (const macro of MACROS) {
    totals[macro.key] = displayed((totals[macro.key] || 0) + (item[macro.key] || 0), macro.decimals);
  }
  saveTotals();

  // The id goes after the spread: a quick-add passes in the saved meal, whose
  // own id would otherwise give every add of that meal the same log id — and
  // deleting or editing one row would then act on another.
  history.push({ ...item, id: uniqueId(history), timestamp: Date.now() });
  writeStored(HISTORY_KEY, history);

  renderTotals();
  // A quick-add happens while the log is already on screen, so it has to
  // repaint now rather than waiting for the next visit to the Log tab.
  renderHistory();
}

function addToTotal() {
  const values = currentValues();
  if (!values) return;

  // Credit the rounded values the user actually saw, not full precision. Two
  // 50 g scoops of Nutella each display as 270 kcal; totalling 539 would read
  // as a bug even though it's nearer the truth. Worst case: 0.5 kcal/item.
  creditTotals(itemFrom(values));

  els.btnAddTotal.textContent = "Added! ✓";
  els.btnAddTotal.disabled = true;

  clearTimeout(addedTimer);
  addedTimer = setTimeout(() => {
    addedTimer = null;
    reset();
  }, ADDED_FEEDBACK_MS);
}

// Shared by Reset Counter and the automatic daily reset. Saved meals and
// targets are settings, not daily data, so neither is touched. The day is
// archived first, and both resets come through here, so neither can skip it.
function clearDay() {
  archiveDay();
  totals = zeroTotals();
  saveTotals();
  history = [];
  writeStored(HISTORY_KEY, history);
  renderTotals();
  renderHistory();
}

function resetCounter() {
  if (!confirm("Are you sure you want to reset today's totals and log?")) return;
  clearDay();
  if (view === "insights") renderInsights();
}

// ─────────────────────── automatic daily reset ────────────────
// The totals and log belong to a "logical day" that starts at the user's reset
// time rather than at midnight, so 01:00 can still count as yesterday for
// someone who sets 04:00.

function loadResetTime() {
  const stored = readStored(RESET_TIME_KEY);
  return typeof stored === "string" && RESET_TIME_PATTERN.test(stored) ? stored : DEFAULT_RESET_TIME;
}

function loadDay() {
  const stored = readStored(DAY_KEY);
  return typeof stored === "string" && DAY_PATTERN.test(stored) ? stored : null;
}

// The local calendar date. Not toISOString(): that's UTC, so in Israel it
// would name the wrong day for the first two or three hours after midnight.
function dateKey(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function logicalDay(now = new Date(), time = resetTime) {
  const [hours, minutes] = time.split(":").map(Number);
  if (now.getHours() * 60 + now.getMinutes() >= hours * 60 + minutes) return dateKey(now);
  // Stepping back a calendar day rather than 24 hours: it rolls over month and
  // year ends, and a DST change can't skip or repeat a day.
  return dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
}

// Runs at load, whenever the app comes back to the foreground, and after the
// reset time changes. The day is held in memory like the totals, so in iOS
// Private Browsing, where writes throw, it still rolls over within a session.
function checkDay() {
  const today = logicalDay();
  // Only a later day clears. No stored day means the first load since this
  // shipped, and wiping a counter mid-day for that would lose real data. An
  // earlier day means the clock or the reset time moved back: clearing would
  // throw away today's entries, so the day is restamped and the next boundary
  // clears it as usual.
  const cleared = day !== null && today > day;
  if (cleared) clearDay();
  if (today !== day) {
    day = today;
    writeStored(DAY_KEY, day);
  }
  // After `day` moves, so the week chart ends on the new day.
  if (cleared && view === "insights") renderInsights();
}

// ────────────────────── saved quick-add meals ─────────────────
// The in-memory array is the source of truth, loaded once at init. Re-reading
// storage on every visit to the Log tab would look equivalent but loses data
// on iOS Private Browsing, where writes throw: the meal just saved would
// vanish the moment you opened the tab to use it.

// Saved meals and log entries carry the same nutrition fields, so one shape
// check serves both. Only calories and protein are required: rows written
// before carbs and fat were tracked are still perfectly usable.
function hasItemShape(item) {
  return !!item
    && (typeof item.id === "number" || typeof item.id === "string")
    && typeof item.name === "string"
    && Number.isFinite(item.weight)
    && Number.isFinite(item.calories)
    && Number.isFinite(item.protein);
}

const validPer100 = (per100) => !!per100 && typeof per100 === "object"
  && MACROS.every((macro) => Number.isFinite(per100[macro.key]) && per100[macro.key] >= 0);

// Fills in any macro a stored row predates, so nothing downstream ever sees
// undefined and turns it into NaN. A malformed per100 is dropped, which just
// makes that row read-only.
function normalizeItem(item) {
  const filled = { ...item };
  for (const macro of MACROS) filled[macro.key] = storedNumber(item[macro.key], 0);
  if (!validPer100(item.per100)) delete filled.per100;
  return filled;
}

// Builds a meal / log item from whatever the results screen is showing, with
// every macro routed through displayed() so stored figures match the screen.
// per100 keeps the unrounded label values, so a log entry's weight can be
// changed later by exactly the arithmetic a fresh scan would use. A missing
// figure is stored as 0, which is what it already contributes.
function itemFrom(values) {
  const item = { name: productLabel(), weight: values.weight };
  const per100 = {};
  for (const macro of MACROS) {
    item[macro.key] = displayed(values[macro.source], macro.decimals);
    per100[macro.key] = values.per100[macro.source] ?? 0;
  }
  item.per100 = per100;
  return item;
}

function loadMeals() {
  const parsed = readStored(MEALS_KEY);
  // Drop bad rows rather than render NaN or let one of them take the list down.
  return Array.isArray(parsed) ? parsed.filter(hasItemShape).map(normalizeItem) : [];
}

// Delete targets by id, so a collision would remove the wrong row — or both.
// Date.now() alone repeats when two items land in the same millisecond.
function uniqueId(existing) {
  let id = Date.now();
  while (existing.some((item) => item.id === id)) id++;
  return id;
}

function productLabel() {
  return String(product.product_name || product.product_name_en || "Saved Item").slice(0, MAX_MEAL_NAME);
}

function saveMeal() {
  const values = currentValues();
  if (!values) return;

  meals.push({ id: uniqueId(meals), ...itemFrom(values) });
  writeStored(MEALS_KEY, meals);

  els.btnSaveMeal.textContent = "Saved! ✓";
  els.btnSaveMeal.disabled = true;
}

function addSavedMeal(id, button) {
  const meal = meals.find((item) => item.id === id);
  if (!meal) return;

  creditTotals(meal);   // already normalized, so every macro is present

  // The totals are on the Home tab, out of sight, so this and the new row in
  // Today's Log below are the confirmation. renderMeals() restores the label.
  button.textContent = "Added! ✓";
  button.disabled = true;
  clearTimeout(mealAddedTimer);
  mealAddedTimer = setTimeout(renderMeals, ADDED_FEEDBACK_MS);
}

function deleteMeal(id) {
  meals = meals.filter((meal) => meal.id !== id);
  writeStored(MEALS_KEY, meals);
  renderMeals();
}

// Shared by saved-meal buttons and log rows. The weight is omitted when there
// isn't one — a manually entered item has no portion weight, and "— 0g" would
// read as a measurement rather than an absence.
function itemLabel(item) {
  const parts = [item.name];
  if (item.weight > 0) parts.push(`— ${format(item.weight, 1)}g`);
  parts.push(`(${format(item.calories, 0)} kcal, ${format(item.protein, 1)}g)`);
  return parts.join(" ");
}

function mealRow(meal) {
  const row = document.createElement("div");
  row.className = "meal-row";

  const add = document.createElement("button");
  add.type = "button";
  add.className = "btn btn-secondary meal-add";
  // textContent, never innerHTML: product names come from Open Food Facts,
  // which anyone can edit, and they are persisted and re-rendered here.
  add.textContent = itemLabel(meal);
  add.addEventListener("click", () => addSavedMeal(meal.id, add));

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "meal-delete";
  remove.textContent = "✕";
  remove.setAttribute("aria-label", `Delete ${meal.name}`);
  remove.addEventListener("click", () => deleteMeal(meal.id));

  row.append(add, remove);
  return row;
}

function renderMeals() {
  clearTimeout(mealAddedTimer);
  mealAddedTimer = null;
  els.mealsSection.hidden = meals.length === 0;
  els.mealsList.replaceChildren(...meals.map(mealRow));
}

// ────────────────────── custom manual entry ───────────────────
// Logs an item with no barcode and no API lookup, straight through
// creditTotals() — so it lands in the totals and today's log by the same path
// as a scan, with no separate bookkeeping to keep in step.

// Shared by the custom-item and teach-a-product forms.
function readMacroField(field, label, max) {
  const raw = field.value.trim();
  if (raw === "") return { value: 0 };          // a blank field means zero

  const value = Number(raw);
  if (!Number.isFinite(value)) return { error: `${label} must be a number.` };
  if (value < 0) return { error: `${label} can't be negative.` };
  if (value > max) return { error: `${label} is over ${max} — check for a typo.` };
  return { value };
}

function closeCustomForm() {
  els.customForm.hidden = true;
  els.customError.hidden = true;
  els.btnCustomToggle.setAttribute("aria-expanded", "false");
}

function toggleCustomForm() {
  if (!els.customForm.hidden) {
    closeCustomForm();
    return;
  }
  els.customForm.hidden = false;
  els.customError.hidden = true;
  els.btnCustomToggle.setAttribute("aria-expanded", "true");
  els.customName.focus();
}

function clearCustomForm() {
  els.customName.value = "";
  for (const macro of MACROS) $(`custom-${macro.key}`).value = "";
  els.customSaveMeal.checked = false;
}

function submitCustom(event) {
  event.preventDefault();

  const item = { name: els.customName.value.trim().slice(0, MAX_MEAL_NAME) || "Custom Entry", weight: 0 };

  for (const macro of MACROS) {
    const { value, error } = readMacroField($(`custom-${macro.key}`), macro.label, MAX_TARGET);
    if (error) {
      els.customError.textContent = error;
      els.customError.hidden = false;
      $(`custom-${macro.key}`).focus();
      return;
    }
    // Through displayed(), like every other route into the totals.
    item[macro.key] = displayed(value, macro.decimals);
  }

  // An all-blank submission would otherwise add a meaningless "0 kcal" row that
  // the user then has to delete.
  if (MACROS.every((macro) => item[macro.key] === 0)) {
    els.customError.textContent = "Enter at least one value.";
    els.customError.hidden = false;
    $(`custom-${MACROS[0].key}`).focus();
    return;
  }

  els.customError.hidden = true;
  creditTotals(item);

  if (els.customSaveMeal.checked) {
    meals.push({ id: uniqueId(meals), ...item });
    writeStored(MEALS_KEY, meals);
    renderMeals();
  }

  clearCustomForm();
  els.btnCustomSubmit.textContent = "Logged! ✓";
  els.btnCustomSubmit.disabled = true;

  clearTimeout(customTimer);
  customTimer = setTimeout(() => {
    customTimer = null;
    els.btnCustomSubmit.textContent = "Log it";
    els.btnCustomSubmit.disabled = false;
  }, ADDED_FEEDBACK_MS);
}

// ─────────────────────── teach a product ──────────────────────
// Products missing from Open Food Facts (or missing their numbers) can be typed
// in from the label once. They're kept on this phone by barcode and translated
// into the same shape an Open Food Facts product has, so the results screen,
// Add, Save as Quick Add and the log all treat them like any other.
//
// The same form corrects a product the database has wrong. Such an entry is
// marked fromOff: it's laid over the database's product rather than replacing
// the lookup, so the results screen can toggle between the two.

// Keys must be digits: a stored "__proto__" key would otherwise be assigned
// as the object's prototype rather than as an entry.
function isTaughtEntry(code, entry) {
  return /^\d+$/.test(code)
    && !!entry && typeof entry === "object"
    && typeof entry.name === "string" && entry.name.trim() !== ""
    && MACROS.every((macro) => Number.isFinite(entry[`${macro.key}_100g`]) && entry[`${macro.key}_100g`] >= 0);
}

function loadTaught() {
  const parsed = readStored(CUSTOM_PRODUCTS_KEY);
  const loaded = {};
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return loaded;
  // One bad entry is dropped on its own rather than taking the rest with it.
  for (const [code, entry] of Object.entries(parsed)) {
    if (isTaughtEntry(code, entry)) loaded[code] = entry;
  }
  return loaded;
}

// Checks every form of the barcode, so a product taught from a 12-digit UPC-A
// is still found when the decoder reports it as a 13-digit EAN.
function findTaught(code) {
  for (const variant of barcodeVariants(code)) {
    if (Object.hasOwn(taught, variant)) return [variant, taught[variant]];
  }
  return null;
}

function taughtProduct(key, entry) {
  const nutriments = {};
  for (const macro of MACROS) nutriments[macro.nutriment] = entry[`${macro.key}_100g`];
  return { product_name: entry.name, nutriments, taughtKey: key };
}

// The database's product with the user's name and four macros laid over it.
// Its picture, brand and secondary rows (sugars, fiber…) are kept: the user
// only corrected what they track.
function withOverride(off, key, entry) {
  const nutriments = { ...(off.nutriments || {}) };
  for (const macro of MACROS) nutriments[macro.nutriment] = entry[`${macro.key}_100g`];
  return { ...off, product_name: entry.name, nutriments, taughtKey: key };
}

// Two decimals is plenty for a label, and keeps 6.300000000000001 off the form.
const prefill = (value) => (value === null ? "" : String(Math.round(value * 100) / 100));

// New when teachKey is null; otherwise fixing the product stored under it.
// Correcting a database product starts from its figures, so fixing one wrong
// number means changing one field.
function openTeachForm() {
  const entry = teachKey ? taught[teachKey] : null;
  const correcting = !entry && teachOverride && offProduct;
  const start = correcting ? per100Values(offProduct) : null;
  els.teachTitle.textContent = entry ? "Fix Product Details" : correcting ? "Enter Your Own Values" : "Add Product Details";
  els.teachBarcode.textContent = `Barcode ${teachCode}`;
  els.teachName.value = entry ? entry.name : teachName;
  for (const macro of MACROS) {
    $(`teach-${macro.key}`).value = entry ? String(entry[`${macro.key}_100g`])
      : start ? prefill(start[macro.source]) : "";
  }
  els.teachError.hidden = true;
  setState("teach");
  els.teachName.focus();
}

function teachFailed(message, field) {
  els.teachError.textContent = message;
  els.teachError.hidden = false;
  field.focus();
}

function submitTeach(event) {
  event.preventDefault();

  const name = els.teachName.value.trim().slice(0, MAX_MEAL_NAME);
  if (!name) {
    teachFailed("Enter the product's name.", els.teachName);
    return;
  }

  const entry = { name };
  for (const macro of MACROS) {
    const field = $(`teach-${macro.key}`);
    // Calories are on every label, and a blank there is more likely a skipped
    // field than a zero. 0 itself is fine: water, diet drinks.
    if (macro.key === "calories" && field.value.trim() === "") {
      teachFailed("Enter the calories per 100 g from the label.", field);
      return;
    }
    const { value, error } = readMacroField(field, macro.label, macro.max100);
    if (error) {
      teachFailed(error, field);
      return;
    }
    entry[`${macro.key}_100g`] = value;
  }

  const key = teachKey || teachCode;
  // Once a correction, always one: fixing it again keeps it laid over the database.
  const fromOff = teachOverride || taught[key]?.fromOff === true;
  if (fromOff) entry.fromOff = true;
  taught[key] = entry;
  writeStored(CUSTOM_PRODUCTS_KEY, taught);

  els.teachError.hidden = true;
  teachKey = null;
  teachOverride = false;
  if (fromOff && offProduct) {
    useMine = true;
    product = withOverride(offProduct, key, entry);
  } else {
    // A product found with no nutrition data is answered locally from now on,
    // so there's no database side left to toggle to.
    offProduct = null;
    useMine = false;
    product = taughtProduct(key, entry);
  }
  renderResults(teachCode);
}

// Fixing or correcting returns to the results it came from; a new product has
// none, so cancelling that ends the flow.
function cancelTeach() {
  if (shownCode) {
    teachKey = null;
    teachOverride = false;
    setState("results");
  } else {
    reset();
  }
}

// The toggle on a corrected product. Keeps the weight the user has typed.
function chooseSource(mine) {
  const local = findTaught(shownCode);
  if (useMine === mine || !offProduct || !local) return;
  useMine = mine;
  product = mine ? withOverride(offProduct, ...local) : offProduct;
  const grams = els.weightResults.value;
  renderResults(shownCode);
  els.weightResults.value = grams;
  renderNutrition();
}

// ───────────────────────── daily targets ──────────────────────

function renderTargetInputs() {
  for (const macro of MACROS) {
    $(`target-${macro.key}`).value = String(targets[macro.key]);
    $(`show-${macro.key}`).checked = shown.includes(macro.key);
  }
}

function closeTargetsForm() {
  els.targetsForm.hidden = true;
  els.targetsError.hidden = true;
}

// Reached from the options menu, which is on every screen. The form edits the
// goals shown on the Home cards, so it opens there.
function openTargetsForm() {
  if (view !== "home") reset();
  closeResetTimeForm();
  els.targetsForm.hidden = false;
  els.targetsError.hidden = true;
  renderTargetInputs();              // always opens showing what's actually saved
  $(`target-${MACROS[0].key}`).focus();
}

function saveTargets(event) {
  event.preventDefault();

  const nextShown = MACROS.filter((m) => $(`show-${m.key}`).checked).map((m) => m.key);
  if (nextShown.length === 0) {
    els.targetsError.textContent = "Pick at least one macro to show on Home.";
    els.targetsError.hidden = false;
    $(`show-${MACROS[0].key}`).focus();
    return;
  }

  // Unticked macros are still tracked, so their goals are validated too.
  const next = {};
  for (const macro of MACROS) {
    const raw = $(`target-${macro.key}`).value.trim();
    const value = raw === "" ? NaN : Number(raw);

    if (!Number.isFinite(value) || value <= 0) {
      els.targetsError.textContent = `${macro.label} must be a number greater than zero.`;
      els.targetsError.hidden = false;
      $(`target-${macro.key}`).focus();
      return;
    }
    if (value > MAX_TARGET) {
      els.targetsError.textContent = `${macro.label} is over ${MAX_TARGET} — check for a typo.`;
      els.targetsError.hidden = false;
      $(`target-${macro.key}`).focus();
      return;
    }
    next[macro.key] = value;
  }

  // Only commit once every field has passed, so a later failure can't leave
  // half the goals updated.
  targets = next;
  shown = nextShown;
  writeStored(TARGETS_KEY, targets);
  writeStored(HOME_KEY, shown);
  closeTargetsForm();
  renderTotals();
}

// ───────────────────────── reset time ─────────────────────────

function closeResetTimeForm() {
  els.resetTimeForm.hidden = true;
  els.resetTimeError.hidden = true;
}

// Opens on Home, beside the goals form, for the same reason: it's reached from
// the options menu on every screen and changes what the Home cards show.
function openResetTimeForm() {
  if (view !== "home") reset();
  closeTargetsForm();
  els.resetTimeForm.hidden = false;
  els.resetTimeError.hidden = true;
  els.resetTimeInput.value = resetTime;
  els.resetTimeInput.focus();
}

function saveResetTime(event) {
  event.preventDefault();

  // A time input yields "HH:MM", or "HH:MM:SS" in some browsers; seconds are
  // dropped either way.
  const value = els.resetTimeInput.value.trim().slice(0, 5);
  if (!RESET_TIME_PATTERN.test(value)) {
    els.resetTimeError.textContent = "Pick a time for the new day to start.";
    els.resetTimeError.hidden = false;
    els.resetTimeInput.focus();
    return;
  }

  // An earlier time can mean the new day has already begun, which clears the
  // counter on save. Ask first, unless there's nothing logged to lose.
  const clearsNow = day !== null && logicalDay(new Date(), value) > day;
  const hasData = history.length > 0 || MACROS.some((macro) => totals[macro.key] > 0);
  if (clearsNow && hasData
      && !confirm(`With the day starting at ${value}, a new day has already begun. Saving will clear today's totals and log. Continue?`)) {
    closeResetTimeForm();   // cancelling discards the new time
    return;
  }

  resetTime = value;
  writeStored(RESET_TIME_KEY, resetTime);
  closeResetTimeForm();
  checkDay();
}

// ──────────────────────── today's log ─────────────────────────
// Every credit to the daily totals is written here by creditTotals(), so the
// log and the counter always describe the same set of items. Deleting an entry
// subtracts it back out.

function isLogEntry(entry) {
  return hasItemShape(entry) && Number.isFinite(entry.timestamp);
}

function loadHistory() {
  const parsed = readStored(HISTORY_KEY);
  return Array.isArray(parsed) ? parsed.filter(isLogEntry).map(normalizeItem) : [];
}

function deleteHistoryEntry(id) {
  const index = history.findIndex((entry) => entry.id === id);
  if (index === -1) return;

  const [entry] = history.splice(index, 1);
  if (entry.id === editingId) editingId = null;

  // Clamped at zero: the totals are a running sum of rounded values, so a
  // sequence of adds and deletes can otherwise leave a stray -0.1 behind.
  // `|| 0` covers entries logged before carbs and fat were tracked.
  for (const macro of MACROS) {
    const next = displayed((totals[macro.key] || 0) - (entry[macro.key] || 0), macro.decimals);
    totals[macro.key] = Math.max(0, next);
  }

  saveTotals();
  writeStored(HISTORY_KEY, history);
  renderTotals();
  renderHistory();
}

// Only entries that carry their per-100 g values can be rescaled exactly.
// Custom items have no weight, and rows saved before per100 existed would
// have to be reverse-engineered from rounded numbers.
const isEditable = (entry) => entry.weight > 0 && !!entry.per100;

function startHistoryEdit(id) {
  editingId = id;
  renderHistory();
  $("log-edit-weight").focus();
}

function cancelHistoryEdit() {
  editingId = null;
  renderHistory();
}

function saveHistoryEdit(id) {
  // Read first: checkDay() below may re-render the list and detach the field.
  const raw = $("log-edit-weight").value;

  // An editor left open across the reset time belongs to yesterday's log,
  // which has just been cleared. Editing it would revive a deleted entry.
  checkDay();
  const entry = history.find((item) => item.id === id);
  if (!entry || !isEditable(entry)) {
    cancelHistoryEdit();
    return;
  }

  const { value: weight, error } = validWeight(raw);
  if (error) {
    $("log-edit-error").textContent = error;
    $("log-edit-error").hidden = false;
    $("log-edit-weight").focus();
    return;
  }

  // The same displayed(scale()) a scan at this weight would credit, and the
  // same delta-through-displayed() and zero clamp that deleting uses — so the
  // counter still equals the sum of the log afterwards.
  for (const macro of MACROS) {
    const next = displayed(scale(entry.per100[macro.key], weight), macro.decimals);
    const total = displayed((totals[macro.key] || 0) - entry[macro.key] + next, macro.decimals);
    totals[macro.key] = Math.max(0, total);
    entry[macro.key] = next;
  }
  entry.weight = weight;

  saveTotals();
  writeStored(HISTORY_KEY, history);
  editingId = null;
  renderTotals();
  renderHistory();
}

function editRow(entry) {
  const form = document.createElement("form");
  form.className = "log-edit-form";
  form.id = "log-edit-form";
  form.noValidate = true;   // our own messages, as in the other forms
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    saveHistoryEdit(entry.id);
  });

  const title = document.createElement("p");
  title.className = "log-edit-title";
  title.textContent = `Edit Weight for ${entry.name}`;

  const input = document.createElement("input");
  input.id = "log-edit-weight";
  input.className = "text-input";
  input.type = "number";
  input.inputMode = "decimal";
  input.min = "0";
  input.step = "any";
  input.value = String(entry.weight);
  input.setAttribute("aria-label", "Weight in grams");
  selectAllOnTap(input);   // also selects when the editor opens focused

  const error = document.createElement("p");
  error.id = "log-edit-error";
  error.className = "error-text";
  error.setAttribute("role", "alert");
  error.hidden = true;

  const actions = document.createElement("div");
  actions.className = "log-edit-actions";

  const save = document.createElement("button");
  save.type = "submit";
  save.className = "btn btn-secondary";
  save.textContent = "Save";

  const cancel = document.createElement("button");
  cancel.id = "log-edit-cancel";
  cancel.type = "button";
  cancel.className = "btn btn-link";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", cancelHistoryEdit);

  actions.append(save, cancel);
  form.append(title, input, error, actions);
  return form;
}

function historyRow(entry) {
  if (entry.id === editingId && isEditable(entry)) return editRow(entry);

  const row = document.createElement("div");
  row.className = "log-row";

  const editable = isEditable(entry);
  const label = document.createElement(editable ? "button" : "span");
  label.className = editable ? "log-label log-edit" : "log-label";
  if (editable) {
    label.type = "button";
    label.addEventListener("click", () => startHistoryEdit(entry.id));
  }
  // textContent: these names come from Open Food Facts or the custom-entry
  // field — both untrusted, and both persisted and re-rendered here.
  label.textContent = itemLabel(entry);

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "meal-delete";
  remove.textContent = "✕";
  remove.setAttribute("aria-label", `Remove ${entry.name} from today's log`);
  remove.addEventListener("click", () => deleteHistoryEntry(entry.id));

  row.append(label, remove);
  return row;
}

function renderHistory() {
  els.logEmpty.hidden = history.length > 0;
  // Newest first; slice() so the stored order stays append-ordered.
  els.logList.replaceChildren(...history.slice().reverse().map(historyRow));
}

// ───────────────────────── daily history ──────────────────────
// Each finished day's totals, with the goals that applied that day, so the
// Insights week chart can show how a past day went against its own target.

const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

// One row per date: a later save for the same date replaces the earlier one.
// Reset Counter mid-day and the automatic reset that night would otherwise
// leave two rows for one date, and the week chart would count it twice.
const upsertByDate = (rows, row) => [...rows.filter((r) => r.date !== row.date), row].sort(byDate);

function isDailyRecord(row) {
  return !!row && typeof row.date === "string" && DAY_PATTERN.test(row.date)
    && MACROS.every((macro) => Number.isFinite(row[macro.key]) && Number.isFinite(row[targetKey(macro)]));
}

function loadDailyHistory() {
  const parsed = readStored(DAILY_HISTORY_KEY);
  return Array.isArray(parsed) ? parsed.filter(isDailyRecord).sort(byDate) : [];
}

// Runs just before clearDay() wipes the totals, while `day` still names the
// day they belong to — the logical day, so a 01:00 snack with a 04:00 reset is
// filed under the evening before. A day with nothing logged is skipped: zero
// means "didn't track", and the week chart shows it as a gap, not a zero bar.
function archiveDay() {
  if (day === null || MACROS.every((macro) => !(totals[macro.key] > 0))) return;
  const record = { date: day };
  for (const macro of MACROS) record[macro.key] = totals[macro.key] || 0;
  for (const macro of MACROS) record[targetKey(macro)] = targets[macro.key];
  dailyHistory = upsertByDate(dailyHistory, record);
  writeStored(DAILY_HISTORY_KEY, dailyHistory);
}

// ───────────────────────── body weight ────────────────────────
// One reading per logical day, in kg. Logging again the same day replaces it.

function isWeightEntry(entry) {
  return !!entry && typeof entry.date === "string" && DAY_PATTERN.test(entry.date)
    && Number.isFinite(entry.weight) && entry.weight >= MIN_BODY_WEIGHT && entry.weight <= MAX_BODY_WEIGHT;
}

function loadBodyWeights() {
  const parsed = readStored(BODY_WEIGHT_KEY);
  return Array.isArray(parsed) ? parsed.filter(isWeightEntry).sort(byDate) : [];
}

function readBodyWeight() {
  const raw = els.bodyWeightInput.value.trim();
  if (raw === "") return { error: "Enter your weight in kg." };

  const value = Number(raw);
  if (!Number.isFinite(value)) return { error: "That isn't a number — enter your weight in kg." };
  if (value < MIN_BODY_WEIGHT || value > MAX_BODY_WEIGHT) {
    return { error: `Enter a weight between ${MIN_BODY_WEIGHT} and ${MAX_BODY_WEIGHT} kg.` };
  }
  return { value };
}

function logBodyWeight(event) {
  event.preventDefault();

  const { value, error } = readBodyWeight();
  if (error) {
    els.bodyWeightError.textContent = error;
    els.bodyWeightError.hidden = false;
    els.bodyWeightInput.focus();
    return;
  }

  // A tab left open past the reset time would otherwise file this under
  // yesterday.
  checkDay();
  els.bodyWeightError.hidden = true;
  bodyWeights = upsertByDate(bodyWeights, { date: day, weight: value });
  writeStored(BODY_WEIGHT_KEY, bodyWeights);
  els.bodyWeightInput.value = "";
  renderInsights();
}

// ─────────────────────────── insights ─────────────────────────
// The data each chart is drawn from is prepared here, apart from Chart.js, so
// the test suite can check exactly what each chart is handed.

// Today's protein, carbs and fat as shares of their energy. Null when there's
// nothing to split.
function macroBreakdown() {
  const parts = MACROS.filter((macro) => macro.kcalPerGram).map((macro) => ({
    key: macro.key,
    label: macro.label,
    grams: totals[macro.key] || 0,
    kcal: Math.round((totals[macro.key] || 0) * macro.kcalPerGram),
  }));
  return parts.some((part) => part.kcal > 0) ? parts : null;
}

// The seven logical days ending today. Past days come from the archive, each
// against the goal it had that day; a day with no record is null, a gap rather
// than a zero. Today is the live running total.
function weeklySeries() {
  const [year, month, date] = day.split("-").map(Number);
  const series = { dates: [], labels: [], consumed: [], target: [] };
  for (let back = WEEK_DAYS - 1; back >= 0; back--) {
    const when = new Date(year, month - 1, date - back);
    const key = dateKey(when);
    series.dates.push(key);
    if (back === 0) {
      series.labels.push("Today");
      series.consumed.push(totals.calories || 0);
      series.target.push(targets.calories);
      continue;
    }
    const record = dailyHistory.find((row) => row.date === key);
    series.labels.push(WEEKDAY_NAMES[when.getDay()]);
    series.consumed.push(record ? record.calories : null);
    series.target.push(record ? record.targetCalories : null);
  }
  return series;
}

const shortDate = (key) => {
  const [, month, date] = key.split("-").map(Number);
  return `${date} ${MONTH_NAMES[month - 1]}`;
};

function weightSeries() {
  return {
    dates: bodyWeights.map((entry) => entry.date),
    labels: bodyWeights.map((entry) => shortDate(entry.date)),
    values: bodyWeights.map((entry) => entry.weight),
  };
}

// A Chart already on the page wins over the CDN copy. Nothing in the app
// defines one; the test suite does, with a fake that records what it's given.
// A failed import is forgotten, so the next visit to Insights tries again.
function loadChartLib() {
  if (globalThis.Chart) return Promise.resolve(globalThis.Chart);
  chartLib ??= import(CHART_MODULE)
    .then((module) => module.default)
    .catch((err) => {
      chartLib = null;
      throw err;
    });
  return chartLib;
}

// The palette lives in CSS, light and dark, so the charts follow the theme.
function chartColors() {
  const style = getComputedStyle(document.documentElement);
  const token = (name) => style.getPropertyValue(name).trim();
  return {
    accent: token("--accent"),
    muted: token("--muted"),
    text: token("--text"),
    border: token("--border"),
    surface: token("--surface"),
    protein: token("--chart-protein"),
    carbs: token("--chart-carbs"),
    fat: token("--chart-fat"),
  };
}

// Shows the chart's canvas, or a message in its place.
function setChartState(name, message) {
  $(`chart-${name}-box`).hidden = !!message;
  $(`chart-${name}-empty`).textContent = message || "";
  $(`chart-${name}-empty`).hidden = !message;
}

function axes(colors) {
  return {
    // Level labels: at phone width Chart.js would otherwise tilt seven weekdays.
    x: { ticks: { color: colors.muted, maxRotation: 0, autoSkipPadding: 8 }, grid: { display: false } },
    y: { beginAtZero: true, ticks: { color: colors.muted }, grid: { color: colors.border } },
  };
}

function macrosChart(parts, colors) {
  const totalKcal = parts.reduce((sum, part) => sum + part.kcal, 0);
  const share = (part) => Math.round((part.kcal / totalKcal) * 100);
  return {
    type: "doughnut",
    data: {
      labels: parts.map((part) => `${part.label} ${share(part)}%`),
      datasets: [{
        data: parts.map((part) => part.kcal),
        backgroundColor: parts.map((part) => colors[part.key]),
        borderColor: colors.surface,
        borderWidth: 2,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: "60%",
      plugins: {
        legend: { position: "bottom", labels: { color: colors.text, boxWidth: 12 } },
        tooltip: {
          callbacks: {
            label: (ctx) => ` ${format(parts[ctx.dataIndex].grams, 1)} g · ${parts[ctx.dataIndex].kcal} kcal`,
          },
        },
      },
    },
  };
}

function weekChart(week, colors) {
  const scales = axes(colors);
  scales.x.ticks.autoSkip = false;   // seven short labels fit; skipping would hide days
  return {
    type: "bar",
    data: {
      labels: week.labels,
      datasets: [
        { type: "bar", label: "Eaten (kcal)", data: week.consumed, backgroundColor: colors.accent, borderRadius: 4, order: 2 },
        {
          type: "line", label: "Goal", data: week.target, borderColor: colors.muted,
          borderDash: [5, 4], borderWidth: 2, pointRadius: 0, spanGaps: true, order: 1,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales,
      plugins: { legend: { labels: { color: colors.text, boxWidth: 12 } } },
    },
  };
}

function weightChart(weights, colors) {
  const scales = axes(colors);
  scales.y.beginAtZero = false;   // a few kg of change would be a flat line from zero
  return {
    type: "line",
    data: {
      labels: weights.labels,
      datasets: [{
        label: "Weight (kg)",
        data: weights.values,
        borderColor: colors.accent,
        backgroundColor: colors.accent,
        borderWidth: 2,
        pointRadius: 3,
        tension: 0.25,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales,
      plugins: { legend: { display: false } },
    },
  };
}

// Every visit to the tab rebuilds all three charts from fresh data: the old
// instances are destroyed first, since Chart.js refuses to draw twice on one
// canvas and would otherwise keep stale data alive.
async function renderInsights() {
  const mine = ++insightsRender;
  for (const chart of charts) chart.destroy();
  charts = [];

  const todays = bodyWeights.find((entry) => entry.date === day);
  els.bodyWeightStatus.textContent = todays
    ? `Today: ${format(todays.weight, 1)} kg. Logging again replaces it.`
    : "No weight logged today yet.";

  const parts = macroBreakdown();
  const week = weeklySeries();
  const weights = weightSeries();
  const hasWeek = week.consumed.some((value) => value > 0);

  setChartState("macros", parts ? null : "Nothing logged today yet.");
  setChartState("week", hasWeek ? null : "Log a day to see your week.");
  setChartState("weight", weights.values.length ? null : "Log your weight to see a trend.");

  // Canvases are invisible to screen readers, so each one says what it shows.
  if (parts) {
    $("chart-macros").setAttribute("aria-label",
      `Today's macros: ${parts.map((part) => `${part.label} ${format(part.grams, 1)} g`).join(", ")}`);
  }
  $("chart-week").setAttribute("aria-label", `Calories this week: ${week.labels.map((label, i) =>
    `${label} ${week.consumed[i] === null ? "not logged" : `${week.consumed[i]} of ${week.target[i]} kcal`}`).join(", ")}`);
  $("chart-weight").setAttribute("aria-label", `Body weight: ${weights.labels.map((label, i) =>
    `${label} ${format(weights.values[i], 1)} kg`).join(", ")}`);

  if (!parts && !hasWeek && !weights.values.length) return;

  let Chart;
  try {
    Chart = await loadChartLib();
  } catch {
    if (mine !== insightsRender) return;
    const offline = "Charts couldn't load. Check your connection and open Insights again.";
    if (parts) setChartState("macros", offline);
    if (hasWeek) setChartState("week", offline);
    if (weights.values.length) setChartState("weight", offline);
    return;
  }
  // Left the tab, or a newer render started, while the library was loading.
  if (mine !== insightsRender || view !== "insights") return;

  const colors = chartColors();
  if (parts) charts.push(new Chart($("chart-macros"), macrosChart(parts, colors)));
  if (hasWeek) charts.push(new Chart($("chart-week"), weekChart(week, colors)));
  if (weights.values.length) charts.push(new Chart($("chart-weight"), weightChart(weights, colors)));
}

// ───────────────────────── interactions ───────────────────────

// Ends whatever the scan flow was doing and lands on a tab — Home unless told
// otherwise. Every tab switch comes through here too.
function reset(target = "home") {
  flow++;
  stopCamera();

  // Cancel any pending "Added! ✓" hand-off, so a stray timer can't yank the
  // user back home after they've already navigated somewhere else.
  clearTimeout(addedTimer);
  addedTimer = null;
  els.btnAddTotal.textContent = "Add to Daily Total";
  els.btnAddTotal.disabled = false;
  els.btnSaveMeal.textContent = "Save as Quick Add";
  els.btnSaveMeal.disabled = false;

  product = null;
  shownCode = null;
  teachCode = null;
  teachName = "";
  teachKey = null;
  teachOverride = false;
  offProduct = null;
  useMine = false;
  editingId = null;
  els.btnTeach.hidden = true;
  els.btnFixProduct.hidden = true;
  els.sourceToggle.hidden = true;
  els.teachError.hidden = true;
  els.teachName.value = "";
  for (const macro of MACROS) $(`teach-${macro.key}`).value = "";
  els.weightResults.value = "";
  els.weightError.hidden = true;
  els.manualBarcode.value = "";
  els.manualError.hidden = true;
  els.manualForm.hidden = true;
  els.btnManualToggle.setAttribute("aria-expanded", "false");
  closeTargetsForm();
  closeResetTimeForm();
  closeCustomForm();
  clearCustomForm();
  els.headline.replaceChildren();
  els.secondary.replaceChildren();
  setState(target);
  setDiagnostics();
}

function openTab(tab) {
  if (view === tab) return;   // re-tapping the current tab keeps any open form
  reset(tab);
}

// ───────────────────────── options menu ───────────────────────

function closeMenu() {
  els.optionsMenu.hidden = true;
  els.btnOptions.setAttribute("aria-expanded", "false");
}

function toggleMenu() {
  const opening = els.optionsMenu.hidden;
  els.optionsMenu.hidden = !opening;
  els.btnOptions.setAttribute("aria-expanded", String(opening));
}

// Wrapped rather than passed directly: as a listener, reset would receive the
// click event as its target view.
els.btnScan.addEventListener("click", startCamera);
els.btnCancelScan.addEventListener("click", () => reset());
els.btnReset.addEventListener("click", () => reset());
els.btnErrorReset.addEventListener("click", () => reset());
els.btnTeach.addEventListener("click", openTeachForm);
// Edits the user's saved values when there are any, whichever side the toggle
// is on; otherwise starts a correction of the database's product.
els.btnFixProduct.addEventListener("click", () => {
  teachCode = shownCode;
  const local = findTaught(shownCode);
  teachKey = local ? local[0] : null;
  teachOverride = !local && !!offProduct;
  teachName = local ? "" : String(product.product_name || product.product_name_en || "");
  openTeachForm();
});
els.btnSourceMine.addEventListener("click", () => chooseSource(true));
els.btnSourceOff.addEventListener("click", () => chooseSource(false));
els.teachForm.addEventListener("submit", submitTeach);
els.bodyWeightForm.addEventListener("submit", logBodyWeight);
els.btnTeachCancel.addEventListener("click", cancelTeach);
els.btnAddTotal.addEventListener("click", addToTotal);
els.btnSaveMeal.addEventListener("click", saveMeal);
els.btnOptions.addEventListener("click", toggleMenu);
els.btnResetCounter.addEventListener("click", () => { closeMenu(); resetCounter(); });
els.btnEditGoals.addEventListener("click", () => { closeMenu(); openTargetsForm(); });
els.btnGoalsCancel.addEventListener("click", closeTargetsForm);
els.targetsForm.addEventListener("submit", saveTargets);
els.btnResetTime.addEventListener("click", () => { closeMenu(); openResetTimeForm(); });
els.btnResetTimeCancel.addEventListener("click", closeResetTimeForm);
els.resetTimeForm.addEventListener("submit", saveResetTime);

for (const tab of TABS) $(`tab-${tab}`).addEventListener("click", () => openTab(tab));

// A click anywhere outside the menu closes it. The ⋮ button is excluded: its
// own handler has just toggled the menu, and the same click bubbles up here.
document.addEventListener("click", (event) => {
  if (els.optionsMenu.hidden) return;
  if (els.optionsMenu.contains(event.target) || els.btnOptions.contains(event.target)) return;
  closeMenu();
});
els.btnCustomToggle.addEventListener("click", toggleCustomForm);
els.customForm.addEventListener("submit", submitCustom);

els.weightResults.addEventListener("input", renderNutrition);
selectAllOnTap(els.weightResults);

els.btnManualToggle.addEventListener("click", () => {
  const nowHidden = !els.manualForm.hidden;
  els.manualForm.hidden = nowHidden;
  els.btnManualToggle.setAttribute("aria-expanded", String(!nowHidden));
  if (!nowHidden) els.manualBarcode.focus();
});

els.manualForm.addEventListener("submit", (event) => {
  event.preventDefault();

  const code = els.manualBarcode.value.replace(/\D/g, "");
  if (code.length < 8) {
    els.manualError.textContent = "Enter at least 8 barcode digits.";
    els.manualError.hidden = false;
    els.manualBarcode.focus();
    return;
  }

  els.manualError.hidden = true;
  lookUp(code);
});

// Don't leave the camera indicator on when the page is backgrounded. Coming
// back is when a phone user is most likely to have crossed the reset time.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (scanning) reset();
  } else {
    checkDay();
  }
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => { /* not fatal */ });
}

targets = loadTargets();
shown = loadShown();
totals = loadTotals();
meals = loadMeals();
history = loadHistory();
taught = loadTaught();
dailyHistory = loadDailyHistory();
bodyWeights = loadBodyWeights();
resetTime = loadResetTime();
day = loadDay();
checkDay();
// The markup ships these hidden; own that state in code too.
closeMenu();
closeTargetsForm();
closeResetTimeForm();
closeCustomForm();
renderTotals();
renderMeals();
renderHistory();
setState("home");
setDiagnostics();
ensureDetector().catch(() => { /* reported via the diagnostics line */ });
