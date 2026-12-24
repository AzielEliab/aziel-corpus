/**
 * Hosted gazetteer, temporal events, and historical geography.
 * Author: Aziel Eliab.
 */
import { createHash, randomBytes } from "node:crypto";
import CITIES from "./cities-lite.js";
import { unzipEntries, zipText } from "./zip.js";
import { isOperator, getObject } from "./library.js";
import { screenIntake } from "./intake-gate.js";
import { appendLedger, ensureLedger } from "./ledger.js";
import { ensureReviewSchema } from "./review-store.js";
import { expandTreePaths } from "./domain-classify.js";
import {
  bundledLayerRows,
  bundledFeatureTotal,
  eraHonesty,
  loadBundledEraCollection,
  mapBundledFeature,
  nearestBundledEra,
  parseSheetYear,
  BUNDLED_YEARS,
  BUNDLED_NOTE,
  BUNDLED_COVERAGE_NOTE,
  SOURCE_NAME,
  SOURCE_URL,
  SOURCE_LICENSE,
  ATTRIBUTION,
  COPIED_FROM,
} from "./historical-eras.js";

const GEONAMES_ATTRIBUTION = "GeoNames geographical data — https://www.geonames.org/ — CC BY 4.0";
const LAYER_CAP = 1024 * 1024;
const MONTHS = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5,
  june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9,
  october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
};
const MONTH_PAT = "(?:January|Jan\\.?|February|Feb\\.?|March|Mar\\.?|April|Apr\\.?|May|June|Jun\\.?|July|Jul\\.?|August|Aug\\.?|September|Sept?\\.?|October|Oct\\.?|November|Nov\\.?|December|Dec\\.?)";
const DATE_RE = /\b(?:[0-9]{4})(?:-[01][0-9](?:-[0-3][0-9])?)?\b/g;
const MONTH_FIRST_RE = new RegExp("\\b(?<month>" + MONTH_PAT + ")\\s+(?<day>[0-3]?\\d)(?:st|nd|rd|th)?(?:,)?\\s+(?<year>\\d{3,4})\\b", "gi");
const DAY_FIRST_RE = new RegExp("\\b(?<day>[0-3]?\\d)(?:st|nd|rd|th)?\\s+(?<month>" + MONTH_PAT + ")(?:,)?\\s+(?<year>\\d{3,4})\\b", "gi");
const MONTH_YEAR_RE = new RegExp("\\b(?<month>" + MONTH_PAT + ")\\s+(?<year>\\d{3,4})\\b", "gi");
const CAP_WORD = "[A-ZÀ-ÖØ-Þ][\\wÀ-ÖØ-öø-ÿ'’.-]*";
const CONNECTOR = "(?:of|the|de|del|da|di|do|dos|la|las|le|du|van|von|y|al)";
const CAP_PHRASE_RE = new RegExp("(?<![\\w])" + CAP_WORD + "(?:\\s+(?:(?:" + CONNECTOR + ")\\s+){0,2}" + CAP_WORD + "){0,4}", "g");
const PREP_PLACE_RE = /\b(?:in|at|near|from|to|within|outside|around|through|across)\s+([^\n.!?;:]{2,100})/gi;
const STOP = new Set("the this that these those a an and or but for with from into onto over under chapter figure table page section document report research analysis note notes appendix monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december".split(" "));

let schemaPromise = null;
let seedPromise = null;

function sha256hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function utcNow() {
  return new Date().toISOString();
}

export function normName(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/’/g, "'")
    .toLowerCase()
    .replace(/[^a-z0-9' .-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[ .-]+|[ .-]+$/g, "");
}

function monthNumber(value) {
  return MONTHS[String(value || "").toLowerCase().replace(/\.$/, "")] || 0;
}

function validYmd(year, month = 0, day = 0) {
  if (!(year >= 1 && year <= 9999)) return false;
  if (!month) return true;
  if (!(month >= 1 && month <= 12)) return false;
  if (!day) return true;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

export function extractDateMentions(text) {
  const found = [];
  const add = (start, end, raw, year, month = 0, day = 0) => {
    year = Number(year); month = Number(month || 0); day = Number(day || 0);
    if (!validYmd(year, month, day)) return;
    let norm, precision;
    if (day) { norm = String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0"); precision = "DAY"; }
    else if (month) { norm = String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0"); precision = "MONTH"; }
    else { norm = String(year).padStart(4, "0"); precision = "YEAR"; }
    found.push({ start, end, raw, date: norm, precision });
  };
  const src = String(text || "");
  for (const m of src.matchAll(DATE_RE)) add(m.index, m.index + m[0].length, m[0], ...(m[0].split("-")));
  for (const rx of [MONTH_FIRST_RE, DAY_FIRST_RE]) {
    rx.lastIndex = 0;
    for (const m of src.matchAll(rx)) add(m.index, m.index + m[0].length, m[0], m.groups.year, monthNumber(m.groups.month), m.groups.day);
  }
  MONTH_YEAR_RE.lastIndex = 0;
  for (const m of src.matchAll(MONTH_YEAR_RE)) {
    if (found.some((x) => x.start <= m.index && x.end >= m.index + m[0].length)) continue;
    add(m.index, m.index + m[0].length, m[0], m.groups.year, monthNumber(m.groups.month), 0);
  }
  const rank = { YEAR: 1, MONTH: 2, DAY: 3 };
  const chosen = [];
  for (const item of found.sort((a, b) => a.start - b.start || rank[b.precision] - rank[a.precision] || (b.end - b.start) - (a.end - a.start))) {
    if (chosen.some((x) => !(item.end <= x.start || item.start >= x.end))) continue;
    chosen.push(item);
  }
  return chosen.sort((a, b) => a.start - b.start);
}

export function normalizeEventDate(value) {
  const s = String(value || "").trim();
  const mentions = extractDateMentions(s);
  if (mentions.length === 1 && s.replace(/[ ,.;]+$/g, "") === mentions[0].raw.replace(/[ ,.;]+$/g, "")) return mentions[0].date;
  throw new Error("date must be YYYY, YYYY-MM, YYYY-MM-DD, Month D YYYY, D Month YYYY, or Month YYYY");
}

export function candidatePhrases(text, maxCandidates = 400) {
  const found = [];
  const seen = new Set();
  const addVariants = (phrase) => {
    phrase = String(phrase || "").replace(/\s+/g, " ").replace(/^[ .,:;!?()[\]{}"']+|[ .,:;!?()[\]{}"']+$/g, "");
    const toks = phrase.match(/[\wÀ-ÖØ-öø-ÿ'’.-]+/g) || [];
    if (!toks.length) return false;
    const variants = [phrase];
    if (toks.length > 1) {
      for (let n = Math.min(5, toks.length); n >= 1; n--) {
        variants.push(toks.slice(-n).join(" "));
        variants.push(toks.slice(0, n).join(" "));
      }
    }
    for (const v of variants) {
      const nv = normName(v);
      if (nv.length < 3 || STOP.has(nv) || /^\d+$/.test(nv) || seen.has(nv)) continue;
      seen.add(nv);
      found.push(v);
      if (found.length >= maxCandidates) return true;
    }
    return false;
  };
  const sample = String(text || "").slice(0, 400000);
  CAP_PHRASE_RE.lastIndex = 0;
  for (const m of sample.matchAll(CAP_PHRASE_RE)) {
    if (addVariants(m[0])) return found;
  }
  PREP_PLACE_RE.lastIndex = 0;
  for (const m of sample.matchAll(PREP_PLACE_RE)) {
    const toks = (m[1].match(/[\wÀ-ÖØ-öø-ÿ'’.-]+/g) || []).slice(0, 7);
    for (let n = Math.min(5, toks.length); n >= 1; n--) {
      if (addVariants(toks.slice(0, n).join(" "))) return found;
    }
  }
  return found;
}

const PAPER_YEAR_MAX = 2036;
const BAG_BODY_CAP = 80000;
const GEO_PIN_NOTE = "Pins are paper date × event × geolocation. Never upload time. Docs without resolvable place+date stay unpinned.";

/** Strip PDF/binary so metadata + any printable text layer remain for pinning. */
export function readableBodyPrefix(body, maxLen = BAG_BODY_CAP) {
  const src = String(body || "");
  if (!src) return "";
  const pdf = src.indexOf("%PDF");
  const head = pdf >= 0 ? src.slice(0, pdf) : src;
  let rest = "";
  if (pdf >= 0) {
    const bin = src.slice(pdf, Math.min(src.length, pdf + 400000));
    const runs = (bin.match(/[\t\n\r\x20-\x7E\u00A0-\u024F]{6,}/g) || [])
      .filter((r) => !/^%PDF-\d/i.test(r.trim()));
    rest = runs.join("\n");
  }
  return (head + "\n" + rest)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, " ")
    .replace(/[^\S\n]+/g, " ")
    .slice(0, maxLen);
}

/** Title + subjects + keywords + author + domain + filename + readable body. Never upload time. */
export function buildExtractionBag(row = {}, extraText = "") {
  const bits = [
    row.title,
    row.subjects,
    row.keywords,
    row.author,
    row.domain,
    row.filename,
    readableBodyPrefix(row.body),
    extraText,
  ].map((s) => String(s || "").trim()).filter(Boolean);
  return bits.join("\n");
}

function clampCoord(lat, lon) {
  lat = Number(lat); lon = Number(lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
}

/**
 * Explicit lat/lon written in the document. Both halves required — never invent lon=0.
 * Unlabeled 40.0000,0.0000 table noise is rejected.
 */
export function extractCoordinatePairs(text) {
  const src = String(text || "");
  const found = [];
  const seen = new Set();
  const add = (start, end, lat, lon, labeled) => {
    const c = clampCoord(lat, lon);
    if (!c) return;
    if (!labeled && Math.abs(c.lon) < 0.0001) return;
    const key = c.lat.toFixed(4) + "," + c.lon.toFixed(4);
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ start, end, lat: c.lat, lon: c.lon, labeled: !!labeled });
  };
  const labeledRx = /\blat(?:itude)?\s*[:=]?\s*(-?\d{1,2}(?:\.\d+)?)\s*°?\s*[NnSs]?\s*[,;\s]+(?:lon(?:g(?:itude)?)?)\s*[:=]?\s*(-?\d{1,3}(?:\.\d+)?)/gi;
  for (const m of src.matchAll(labeledRx)) add(m.index, m.index + m[0].length, m[1], m[2], true);
  const lonlatRx = /\blon(?:g(?:itude)?)?\s*[:=]?\s*(-?\d{1,3}(?:\.\d+)?)\s*°?\s*[EeWw]?\s*[,;\s]+lat(?:itude)?\s*[:=]?\s*(-?\d{1,2}(?:\.\d+)?)/gi;
  for (const m of src.matchAll(lonlatRx)) add(m.index, m.index + m[0].length, m[2], m[1], true);
  const geoLabelRx = /\b(?:geo(?:graphic)?\s+)?(?:coord(?:inate)?s?|position)\s*[:=]?\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;]\s*(-?\d{1,3}(?:\.\d+)?)\b/gi;
  for (const m of src.matchAll(geoLabelRx)) add(m.index, m.index + m[0].length, m[1], m[2], true);
  const hemiRx = /\b(-?\d{1,2}(?:\.\d+)?)\s*°\s*([NnSs])\s*[,;\s]+(-?\d{1,3}(?:\.\d+)?)\s*°\s*([EeWw])\b/g;
  for (const m of src.matchAll(hemiRx)) {
    let lat = Number(m[1]); let lon = Number(m[3]);
    if (String(m[2]).toUpperCase() === "S") lat = -Math.abs(lat);
    if (String(m[4]).toUpperCase() === "W") lon = -Math.abs(lon);
    add(m.index, m.index + m[0].length, lat, lon, true);
  }
  const pairRx = /\b(-?\d{1,2}\.\d{2,6})\s*[,;]\s*(-?\d{1,3}\.\d{2,6})\b/g;
  for (const m of src.matchAll(pairRx)) add(m.index, m.index + m[0].length, m[1], m[2], false);
  return found.sort((a, b) => a.start - b.start);
}

export function paperDateMentions(text) {
  return extractDateMentions(text).filter((d) => {
    const year = parseInt(String(d.date).slice(0, 4), 10);
    return Number.isFinite(year) && year >= 1 && year <= PAPER_YEAR_MAX;
  });
}

/** Optional title seed: Zioncheck Visual Archive papers are Seattle × 1936-08 (paper month, not upload). */
export function zioncheckTitleSeed(row = {}) {
  const bag = [row.title, row.filename, row.subjects, row.keywords].map((x) => String(x || "")).join(" ");
  if (!/zioncheck/i.test(bag)) return null;
  if (!/visual\s+archive|marion|vol\.?\s*[1-5]/i.test(bag)) return null;
  return { date: "1936-08", placeName: "Seattle", label: "Zioncheck Visual Archive", estimated: false };
}

function dateFloor(value) {
  if (value == null) return "";
  const s = String(value).trim();
  if (!s) return "";
  if (s.length >= 10 && s[4] === "-" && s[7] === "-") return s.slice(0, 10);
  if (s.length >= 7 && s[4] === "-") return s.slice(0, 7) + "-01";
  const y = parseInt(s.slice(0, 4), 10);
  if (Number.isFinite(y) && y >= 0) return String(y).padStart(4, "0") + "-01-01";
  return s;
}

function dateCeiling(value) {
  if (value == null) return "";
  const s = String(value).trim();
  if (!s) return "";
  if (s.length >= 10 && s[4] === "-" && s[7] === "-") return s.slice(0, 10);
  if (s.length >= 7 && s[4] === "-") return s.slice(0, 7) + "-31";
  const y = parseInt(s.slice(0, 4), 10);
  if (Number.isFinite(y) && y >= 0) return String(y).padStart(4, "0") + "-12-31";
  return s;
}

function prop(props, names, fallback = "") {
  const low = {};
  for (const [k, v] of Object.entries(props || {})) low[String(k).toLowerCase()] = v;
  for (const n of names) {
    const v = low[String(n).toLowerCase()];
    if (v != null && v !== "") return v;
  }
  return fallback;
}

async function migrate(env) {
  if (!env || !env.DB) return;
  const tables = [
    `CREATE TABLE IF NOT EXISTS places (geonameid INTEGER PRIMARY KEY, name TEXT, asciiname TEXT, lat REAL, lon REAL, feature_class TEXT, feature_code TEXT, country_code TEXT, admin1 TEXT, population INTEGER, alias_norm TEXT)`,
    `CREATE INDEX IF NOT EXISTS idx_places_alias ON places(alias_norm)`,
    `CREATE INDEX IF NOT EXISTS idx_places_name ON places(name)`,
    `CREATE TABLE IF NOT EXISTS packages (package_id TEXT PRIMARY KEY, kind TEXT, package_type TEXT, version TEXT, sha256 TEXT, status TEXT, object_key TEXT, created_utc TEXT)`,
    `CREATE TABLE IF NOT EXISTS historical_layers (layer_id TEXT PRIMARY KEY, name TEXT, valid_from TEXT, valid_to TEXT, feature_count INTEGER, confidence REAL, source_name TEXT, license TEXT, attribution TEXT, source_sha256 TEXT, geojson TEXT, created_utc TEXT)`,
    `CREATE TABLE IF NOT EXISTS ocr_jobs (id TEXT PRIMARY KEY, record_id TEXT, status TEXT, result TEXT, created_utc TEXT)`,
    `CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT)`,
    `CREATE TABLE IF NOT EXISTS ledger (sequence INTEGER PRIMARY KEY, timestamp_utc TEXT NOT NULL, action TEXT NOT NULL, payload_json TEXT NOT NULL, previous_hash TEXT NOT NULL, entry_hash TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS derived_artifacts (derived_id TEXT PRIMARY KEY, record_id TEXT, artifact_type TEXT, processor TEXT, processor_version TEXT, content_sha256 TEXT, created_utc TEXT, status TEXT, object_key TEXT, note TEXT)`,
    `CREATE TABLE IF NOT EXISTS events (event_id TEXT PRIMARY KEY, event_date TEXT, place_name TEXT, lat REAL, lon REAL, title TEXT, record_id TEXT, created_by TEXT, created_utc TEXT NOT NULL)`,
  ];
  for (const sql of tables) {
    try { await env.DB.prepare(sql).run(); } catch { /* exists */ }
  }
  for (const col of ["confidence REAL", "source TEXT", "status TEXT", "historical_json TEXT"]) {
    try { await env.DB.prepare("ALTER TABLE events ADD COLUMN " + col).run(); } catch { /* duplicate column */ }
  }
  try { await env.DB.prepare("ALTER TABLE records ADD COLUMN content_sha256 TEXT").run(); } catch { /* exists */ }
  try { await env.DB.prepare("ALTER TABLE derived_artifacts ADD COLUMN object_key TEXT").run(); } catch { /* exists */ }
  try { await env.DB.prepare("ALTER TABLE derived_artifacts ADD COLUMN note TEXT").run(); } catch { /* exists */ }
  try { await ensureLedger(env); } catch { /* ledger */ }
  try { await ensureReviewSchema(env); } catch { /* review */ }
}

export function ensureSchema(env) {
  if (!schemaPromise) schemaPromise = migrate(env).catch((err) => { schemaPromise = null; throw err; });
  return schemaPromise;
}

async function countPlaces(env) {
  try {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM places").first();
    return Number(row && row.n) || 0;
  } catch {
    return 0;
  }
}

async function insertCitySlice(env, slice) {
  const ROWS = 8;
  const stmts = [];
  for (let i = 0; i < slice.length; i += ROWS) {
    const chunk = slice.slice(i, i + ROWS);
    const placeholders = chunk.map(() => "(?,?,?,?,?,?,?,?,?,?,?)").join(",");
    const binds = [];
    for (const p of chunk) {
      const alias = normName(p.name) || normName(p.asciiname);
      binds.push(p.geonameid, p.name, p.asciiname || "", p.lat, p.lon, "P", "PPL", p.country_code || "", p.admin1 || "", p.population || 0, alias);
    }
    stmts.push(env.DB.prepare("INSERT OR IGNORE INTO places(geonameid,name,asciiname,lat,lon,feature_class,feature_code,country_code,admin1,population,alias_norm) VALUES " + placeholders).bind(...binds));
  }
  const BATCH = 40;
  for (let i = 0; i < stmts.length; i += BATCH) {
    await env.DB.batch(stmts.slice(i, i + BATCH));
  }
}

async function seedAll(env) {
  await ensureSchema(env);
  const n = await countPlaces(env);
  if (n >= CITIES.length) {
    await env.DB.prepare("INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)").bind("gazetteer_state", JSON.stringify({ state: "READY", places: n, profile: "lite", attribution: GEONAMES_ATTRIBUTION })).run();
    return { places: n, seeded: false };
  }
  const meta = await env.DB.prepare("SELECT value FROM metadata WHERE key=?").bind("gazetteer_seed_offset").first();
  let offset = Number(meta && meta.value) || 0;
  if (offset > CITIES.length) offset = 0;
  if (n === 0) offset = 0;
  const STEP = 400;
  while (offset < CITIES.length) {
    await insertCitySlice(env, CITIES.slice(offset, offset + STEP));
    offset += STEP;
    await env.DB.prepare("INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)").bind("gazetteer_seed_offset", String(offset)).run();
  }
  const places = await countPlaces(env);
  await env.DB.prepare("INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)").bind("gazetteer_state", JSON.stringify({ state: "READY", places, profile: "lite", attribution: GEONAMES_ATTRIBUTION })).run();
  return { places, seeded: true };
}

export async function ensurePlaces(env, ctx) {
  await ensureSchema(env);
  const n = await countPlaces(env);
  if (n >= CITIES.length) return { places: n, state: "READY", seeded: false };
  if (!seedPromise) seedPromise = seedAll(env).finally(() => { seedPromise = null; });
  if (ctx && typeof ctx.waitUntil === "function" && n > 0) {
    ctx.waitUntil(seedPromise.catch(() => {}));
    return { places: n, state: "READY", seeded: false };
  }
  if (n === 0) {
    // Seed a first slice so the page is useful, finish the rest in waitUntil.
    await insertCitySlice(env, CITIES.slice(0, 400));
    await env.DB.prepare("INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)").bind("gazetteer_seed_offset", "400").run();
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(seedPromise.catch(() => {}));
    else await seedPromise;
    const places = await countPlaces(env);
    return { places, state: "READY", seeded: true };
  }
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(seedPromise.catch(() => {}));
  else await seedPromise;
  return { places: await countPlaces(env), state: "READY", seeded: true };
}

export async function gazetteerStatus(env, ctx) {
  const seed = await ensurePlaces(env, ctx);
  return {
    state: seed.places > 0 ? "READY" : "EMPTY",
    profile: "lite",
    places: seed.places,
    aliases: seed.places,
    historical_aliases: 0,
    attribution: GEONAMES_ATTRIBUTION,
  };
}

export async function lookupPlaces(env, q, limit = 20) {
  await ensurePlaces(env);
  const n = normName(q);
  if (!n || !env.DB) return [];
  const lim = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const exact = (await env.DB.prepare(
    "SELECT * FROM places WHERE alias_norm=? OR lower(name)=? OR lower(asciiname)=? ORDER BY population DESC LIMIT ?"
  ).bind(n, n, n, lim).all()).results || [];
  if (exact.length) return exact;
  const like = "%" + n.replace(/[%_]/g, "") + "%";
  return (await env.DB.prepare(
    "SELECT * FROM places WHERE alias_norm LIKE ? OR lower(name) LIKE ? OR lower(asciiname) LIKE ? ORDER BY population DESC LIMIT ?"
  ).bind(like, like, like, lim).all()).results || [];
}

export async function resolveUnique(env, name) {
  const n = normName(name);
  if (!n) return null;
  const rows = await lookupPlaces(env, name, 12);
  const exact = rows.filter((r) => normName(r.name) === n || normName(r.asciiname) === n || r.alias_norm === n);
  const pool = exact.length ? exact : [];
  const ids = new Set(pool.map((r) => r.geonameid));
  if (ids.size === 1) return pool[0];
  return null;
}

export async function gazetteerSearch(env, q, limit = 50) {
  const rows = await lookupPlaces(env, q, limit);
  return rows.map((x) => ({
    geonameid: x.geonameid,
    name: x.name,
    matched_name: x.name,
    lat: x.lat,
    lon: x.lon,
    feature_code: x.feature_code,
    country_code: x.country_code,
    admin1: x.admin1,
    population: x.population,
  }));
}

function sentenceBounds(text) {
  const bounds = [0];
  const rx = /[!?\n]+|\.(?=\s+[A-Z0-9])/g;
  let m;
  while ((m = rx.exec(text))) bounds.push(m.index + m[0].length);
  bounds.push(text.length + 1);
  return bounds;
}

function segmentId(bounds, pos) {
  let lo = 0, hi = bounds.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (bounds[mid] <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function mentionSpans(text, names) {
  const spans = [];
  const seen = new Set();
  const uniq = [...new Set(names.map((n) => String(n || "").trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const name of uniq) {
    const rx = new RegExp("(?<!\\w)" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\w)", "gi");
    let m;
    while ((m = rx.exec(text))) {
      const key = m.index + ":" + (m.index + m[0].length);
      if (seen.has(key)) continue;
      seen.add(key);
      spans.push({ start: m.index, end: m.index + m[0].length, raw: m[0], name });
    }
  }
  return spans.sort((a, b) => a.start - b.start);
}

function eventTitle(date, place, extra, estimated) {
  const bits = [date + " — " + place];
  if (extra) bits[0] += " (" + extra + ")";
  if (estimated) bits[0] += " (estimated)";
  return bits[0].slice(0, 240);
}

async function persistEvents(env, made) {
  if (!made.length || !env || !env.DB) return made.length;
  const stmts = made.map((e) =>
    env.DB.prepare(
      "INSERT OR IGNORE INTO events(event_id,event_date,place_name,lat,lon,title,record_id,created_by,created_utc,confidence,source,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(e.event_id, e.event_date, e.place_name, e.lat, e.lon, e.title, e.record_id, e.created_by, e.created_utc, e.confidence, e.source, e.status)
  );
  for (let i = 0; i < stmts.length; i += 40) await env.DB.batch(stmts.slice(i, i + 40));
  return made.length;
}

async function textFromObject(env, key) {
  if (!env || !key) return "";
  try {
    const obj = await getObject(env, key);
    if (!obj) return "";
    let bytes = null;
    if (obj.arrayBuffer) bytes = await obj.arrayBuffer();
    else if (obj.body && typeof obj.body.arrayBuffer === "function") bytes = await obj.body.arrayBuffer();
    else if (typeof obj.text === "function") return String(await obj.text()).slice(0, BAG_BODY_CAP);
    if (!bytes) return "";
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes).slice(0, BAG_BODY_CAP);
  } catch {
    return "";
  }
}

const DERIVED_SLICE = 8000;
const DERIVED_ROWS = 4;

function sliceDerived(value) {
  return String(value || "").slice(0, DERIVED_SLICE);
}

/** OCR / transcript / FILES-linked extracts — body of a PDF upload is often metadata + binary. */
export async function derivedTextForRecord(env, recordId, opts = {}) {
  if (!env || !env.DB || !recordId) return "";
  const loadObjects = opts.loadObjects !== false;
  const chunks = [];
  try {
    const rows = (await env.DB.prepare(
      "SELECT substr(transcript,1,8000) AS transcript FROM media_runs WHERE record_id=? AND IFNULL(transcript,'') != '' ORDER BY created_utc DESC LIMIT ?"
    ).bind(recordId, DERIVED_ROWS).all()).results || [];
    for (const r of rows) if (r.transcript) chunks.push(sliceDerived(r.transcript));
  } catch {
    try {
      const rows = (await env.DB.prepare(
        "SELECT transcript FROM media_runs WHERE record_id=? AND IFNULL(transcript,'') != '' ORDER BY created_utc DESC LIMIT 4"
      ).bind(recordId).all()).results || [];
      for (const r of rows) if (r.transcript) chunks.push(sliceDerived(r.transcript));
    } catch { /* schema */ }
  }
  try {
    const rows = (await env.DB.prepare(
      "SELECT substr(result,1,8000) AS result FROM ocr_jobs WHERE record_id=? AND IFNULL(result,'') != '' ORDER BY created_utc DESC LIMIT ?"
    ).bind(recordId, DERIVED_ROWS).all()).results || [];
    for (const r of rows) if (r.result) chunks.push(sliceDerived(r.result));
  } catch {
    try {
      const rows = (await env.DB.prepare(
        "SELECT result FROM ocr_jobs WHERE record_id=? AND IFNULL(result,'') != '' ORDER BY created_utc DESC LIMIT 4"
      ).bind(recordId).all()).results || [];
      for (const r of rows) if (r.result) chunks.push(sliceDerived(r.result));
    } catch { /* schema */ }
  }
  try {
    let rows = [];
    try {
      rows = (await env.DB.prepare(
        "SELECT artifact_type, substr(note,1,8000) AS note, object_key FROM derived_artifacts WHERE record_id=? ORDER BY created_utc DESC LIMIT ?"
      ).bind(recordId, DERIVED_ROWS).all()).results || [];
    } catch {
      rows = (await env.DB.prepare(
        "SELECT artifact_type, note, object_key FROM derived_artifacts WHERE record_id=? ORDER BY created_utc DESC LIMIT 4"
      ).bind(recordId).all()).results || [];
    }
    for (const r of rows) {
      const kind = String(r.artifact_type || "");
      const note = sliceDerived(r.note);
      if (note && /text|ocr|extract|transcript/i.test(kind + " " + note.slice(0, 40))) {
        chunks.push(note);
      } else if (note && note.length > 80) {
        chunks.push(note);
      }
      const key = String(r.object_key || "");
      const haveNote = note.length >= 40;
      if (loadObjects && !haveNote && key && (/text|ocr|extract/i.test(kind) || /\.(txt|md|json)$/i.test(key))) {
        const txt = await textFromObject(env, key);
        if (txt) chunks.push(sliceDerived(txt));
      }
    }
  } catch { /* schema */ }
  return chunks.join("\n\n").slice(0, BAG_BODY_CAP);
}

/**
 * GEO-PIN-QUALITY-1.0. A coordinate pair is pinned only when it looks like a real place AND a
 * gazetteer-resolved place named in the same text lies within COORD_PLACE_KM. Patterns that are
 * not places are refused: the 1-degree box around 0,0 ("null island"), a latitude or longitude of
 * exactly 0, and whole-degree pairs (table values such as "84, 0"). One pin per document per
 * (date, place); the most confident one is kept.
 */
export const COORD_PLACE_KM = 100;
export const PIN_QUALITY_SPEC = "GEO-PIN-QUALITY-1.0";
export function coordinateLooksReal(lat, lon) {
  lat = Number(lat); lon = Number(lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
  if (Math.abs(lat) < 1 && Math.abs(lon) < 1) return false;
  if (lat === 0 || lon === 0) return false;
  if (Number.isInteger(lat) && Number.isInteger(lon)) return false;
  return true;
}
function kmBetween(aLat, aLon, bLat, bLon) {
  const r = Math.PI / 180;
  const h = Math.sin(((bLat - aLat) * r) / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLon - aLon) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** Why a stored event is not a real pin (null when it is). Same rule on read and on write. */
export function eventRetraction(e) {
  const name = String((e && e.place_name) || "").trim();
  if (!name || /^coord\s/i.test(name)) return { retracted: "geoparser_junk", reason: "No gazetteer-resolved place name: the pin was made from a bare coordinate pair (" + (name || "no name") + ")." };
  if (!coordinateLooksReal(e.lat, e.lon)) return { retracted: "geoparser_junk", reason: "The coordinates (" + e.lat + ", " + e.lon + ") match a pattern that is not a real place (near 0,0, an exact 0, or whole degrees)." };
  return null;
}
/** One pin per document per (date, place): keep the most confident, retract the rest. */
export function dedupePerDocument(events) {
  const best = new Map();
  for (const e of events) {
    const k = [e.record_id || "", e.event_date || "", String(e.place_name || "").toLowerCase()].join("|");
    const cur = best.get(k);
    const c = Number(e.confidence == null ? 1 : e.confidence);
    if (!cur || c > Number(cur.confidence == null ? 1 : cur.confidence) || (c === Number(cur.confidence) && String(e.event_id) < String(cur.event_id))) best.set(k, e);
  }
  const keep = new Set([...best.values()].map((e) => e.event_id));
  return events.map((e) => (keep.has(e.event_id) ? e : { ...e, retracted: "duplicate_in_document", retract_reason: "Same document, date and place as " + best.get([e.record_id || "", e.event_date || "", String(e.place_name || "").toLowerCase()].join("|")).event_id + ", which is kept." }));
}

export async function extractEventsForText(env, opts = {}) {
  const {
    recordId, title, body, subjects, keywords, author, domain, filename,
    extraText = "", createdBy = "auto", skipGazetteer = false, resolve,
  } = opts;
  if (!skipGazetteer) await ensurePlaces(env);
  const resolvePlace = resolve || ((name) => resolveUnique(env, name));
  const row = { title, body, subjects, keywords, author, domain, filename };
  const raw = buildExtractionBag(row, extraText).slice(0, 400000);
  if (!raw.trim()) return 0;
  const dates = paperDateMentions(raw);
  const coords = extractCoordinatePairs(raw);
  const seed = zioncheckTitleSeed(row);
  const made = [];
  const pairKeys = new Set();
  const now = utcNow();
  const docTitle = String(title || "").trim();

  const add = (e) => {
    const key = [e.event_date, e.place_name, e.lat, e.lon, e.source].join("|");
    if (pairKeys.has(key)) return;
    pairKeys.add(key);
    made.push(e);
  };

  // Gazetteer places named in the text (used by the coordinate rule and the sentence pins).
  const resolved = [];
  if (dates.length) {
    const tried = new Set();
    for (const p of candidatePhrases(raw)) {
      const n = normName(p);
      if (!n || tried.has(n)) continue;
      tried.add(n);
      const hit = await resolvePlace(p);
      if (hit && hit.lat != null && hit.lon != null) resolved.push({ phrase: p, place: hit });
    }
  }

  if (dates.length && coords.length) {
    const bounds = sentenceBounds(raw);
    for (const c of coords) {
      if (!coordinateLooksReal(c.lat, c.lon)) continue;
      let near = null;
      for (const r of resolved) {
        const km = kmBetween(c.lat, c.lon, Number(r.place.lat), Number(r.place.lon));
        if (km <= COORD_PLACE_KM && (!near || km < near.km)) near = { km, place: r.place };
      }
      if (!near) continue;
      const candidates = [];
      for (const dm of dates) {
        let gap;
        if (dm.end < c.start) gap = c.start - dm.end;
        else if (c.end < dm.start) gap = dm.start - c.end;
        else gap = 0;
        const same = segmentId(bounds, dm.start) === segmentId(bounds, c.start);
        const estimated = dm.precision === "YEAR";
        if (same) candidates.push({ gap: gap < 500 ? 0 : gap, dm, estimated, source: "AUTO_COORD", conf: 0.85, status: estimated ? "ESTIMATED" : "AUTO" });
        else if (gap <= 400) candidates.push({ gap, dm, estimated, source: "AUTO_COORD", conf: 0.8, status: estimated ? "ESTIMATED" : "AUTO" });
      }
      if (!candidates.length && dates.length === 1) {
        const dm = dates[0];
        candidates.push({ gap: 0, dm, estimated: dm.precision === "YEAR", source: "AUTO_COORD", conf: 0.8, status: dm.precision === "YEAR" ? "ESTIMATED" : "AUTO" });
      }
      candidates.sort((a, b) => a.gap - b.gap);
      const pick = candidates[0];
      if (!pick) continue;
      const placeName = near.place.name;
      const eid = "AZEVT-" + sha256hex([recordId || "", pick.dm.date, placeName, String(c.start)].join("|")).slice(0, 12).toUpperCase();
      add({
        event_id: eid,
        event_date: pick.dm.date,
        place_name: placeName,
        lat: c.lat,
        lon: c.lon,
        title: eventTitle(pick.dm.date, docTitle || placeName, "", pick.estimated),
        record_id: recordId || "",
        created_by: createdBy,
        created_utc: now,
        confidence: pick.conf,
        source: "AUTO_COORD",
        status: pick.status,
      });
    }
  }

  if (dates.length) {
    const pmentions = [];
    for (const item of resolved) {
      for (const sp of mentionSpans(raw, [item.phrase, item.place.name, item.place.asciiname])) {
        pmentions.push({ ...sp, place: item.place });
      }
    }
    pmentions.sort((a, b) => a.start - b.start);
    const bounds = sentenceBounds(raw);
    for (const pm of pmentions) {
      const candidates = [];
      for (const dm of dates) {
        let gap;
        if (dm.end < pm.start) gap = pm.start - dm.end;
        else if (pm.end < dm.start) gap = dm.start - pm.end;
        else gap = 0;
        const same = segmentId(bounds, dm.start) === segmentId(bounds, pm.start);
        const estimated = dm.precision === "YEAR";
        if (same) candidates.push({ gap: gap < 500 ? 0 : gap, dm, source: "AUTO_SENTENCE", conf: 0.9, status: estimated ? "ESTIMATED" : "AUTO" });
        else if (gap <= 220) candidates.push({ gap, dm, source: "AUTO_CONTEXT", conf: 0.7, status: estimated ? "ESTIMATED" : "REVIEW" });
      }
      candidates.sort((a, b) => a.gap - b.gap);
      for (const c of candidates.slice(0, 2)) {
        const eid = "AZEVT-" + sha256hex([recordId, c.dm.date, String(pm.place.geonameid), String(pm.start), String(c.dm.start)].join("|")).slice(0, 12).toUpperCase();
        add({
          event_id: eid,
          event_date: c.dm.date,
          place_name: pm.place.name,
          lat: pm.place.lat,
          lon: pm.place.lon,
          title: eventTitle(c.dm.date, pm.place.name, "", c.status === "ESTIMATED"),
          record_id: recordId || "",
          created_by: createdBy,
          created_utc: now,
          confidence: c.conf,
          source: c.source,
          status: c.status,
        });
      }
    }
    if (!made.filter((e) => e.source !== "AUTO_COORD").length && dates.length === 1 && resolved.length === 1) {
      const dm = dates[0];
      const pl = resolved[0].place;
      const estimated = dm.precision === "YEAR";
      const eid = "AZEVT-" + sha256hex((recordId || "") + "|" + dm.date + "|" + pl.geonameid).slice(0, 12).toUpperCase();
      add({
        event_id: eid, event_date: dm.date, place_name: pl.name, lat: pl.lat, lon: pl.lon,
        title: eventTitle(dm.date, pl.name, "", estimated), record_id: recordId || "", created_by: createdBy, created_utc: now,
        confidence: 0.7, source: "AUTO_DOCUMENT", status: estimated ? "ESTIMATED" : "REVIEW",
      });
    }
  }

  if (seed) {
    const hit = await resolvePlace(seed.placeName);
    if (hit && hit.lat != null && hit.lon != null) {
      const eid = "AZEVT-" + sha256hex([recordId || "", seed.date, String(hit.geonameid), "SEED"].join("|")).slice(0, 12).toUpperCase();
      add({
        event_id: eid,
        event_date: seed.date,
        place_name: hit.name,
        lat: hit.lat,
        lon: hit.lon,
        title: eventTitle(seed.date, hit.name, seed.label, false),
        record_id: recordId || "",
        created_by: createdBy,
        created_utc: now,
        confidence: 0.9,
        source: "AUTO_SEED",
        status: "AUTO",
      });
    }
  }

  const kept = dedupePerDocument(made).filter((e) => !e.retracted && !eventRetraction(e));
  if (!kept.length) return 0;
  return persistEvents(env, kept);
}

export async function extractEventsForRecord(env, recordId) {
  if (!env.DB || !recordId) return 0;
  let row;
  try {
    row = await env.DB.prepare(
      "SELECT record_id,title,body,author,domain,subjects,keywords,filename FROM records WHERE record_id=?"
    ).bind(recordId).first();
  } catch {
    row = await env.DB.prepare("SELECT record_id,title,body FROM records WHERE record_id=?").bind(recordId).first();
  }
  if (!row) return 0;
  const extraText = await derivedTextForRecord(env, recordId);
  return extractEventsForText(env, {
    recordId: row.record_id,
    title: row.title,
    body: row.body,
    author: row.author,
    domain: row.domain,
    subjects: row.subjects,
    keywords: row.keywords,
    filename: row.filename,
    extraText,
    createdBy: "auto",
  });
}

async function metaGet(env, key) {
  try {
    const row = await env.DB.prepare("SELECT value FROM metadata WHERE key=?").bind(key).first();
    return row && row.value != null ? String(row.value) : "";
  } catch { return ""; }
}

async function metaSet(env, key, value) {
  try {
    await env.DB.prepare("INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)").bind(key, String(value == null ? "" : value)).run();
  } catch { /* optional */ }
}

async function countRecords(env) {
  try {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM records").first();
    return Number(row && row.n) || 0;
  } catch { return 0; }
}

async function countEvents(env) {
  try {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM events").first();
    return Number(row && row.n) || 0;
  } catch { return 0; }
}

export async function geoVerifyStatus(env) {
  await ensureSchema(env);
  const total = await countRecords(env);
  const events = await countEvents(env);
  const done = await metaGet(env, "geo_verify_done_utc");
  const cursor = await metaGet(env, "geo_verify_cursor");
  let stats = null;
  try { stats = JSON.parse(await metaGet(env, "geo_verify_stats") || "null"); } catch { stats = null; }
  return { ok: true, total, events, done: !!done, done_utc: done || null, cursor: cursor || "", stats };
}

async function fetchRecordBodyForGeo(env, recordId) {
  if (!env || !env.DB || !recordId) return "";
  const sqls = [
    "SELECT CAST(body AS TEXT) AS body FROM records WHERE record_id=?",
    "SELECT body FROM records WHERE record_id=?",
  ];
  for (const sql of sqls) {
    try {
      const row = await env.DB.prepare(sql).bind(recordId).first();
      if (row && row.body != null && row.body !== "") return readableBodyPrefix(row.body, 80000);
    } catch { /* binary PDF body can fail CAST/SELECT */ }
  }
  return "";
}

function verifyGeoListSql(cursor, full) {
  const cols = full
    ? "record_id, title, author, domain, subjects, keywords, filename"
    : "record_id, title";
  return cursor
    ? "SELECT " + cols + " FROM records WHERE record_id>? ORDER BY record_id ASC LIMIT 1"
    : "SELECT " + cols + " FROM records ORDER BY record_id ASC LIMIT 1";
}

export async function continueVerifyGeo(env, { ms = 18000, force = false } = {}) {
  await ensurePlaces(env);
  const started = Date.now();
  const total = await countRecords(env);
  const stats = { ok: true, total, scanned: 0, events_created: 0, skipped: 0, failed: 0, done: false, cursor: "" };
  let cursor = await metaGet(env, "geo_verify_cursor");
  const doneFlag = await metaGet(env, "geo_verify_done_utc");
  if (doneFlag && !force) {
    stats.done = true;
    stats.cursor = cursor;
    return stats;
  }
  if (force) {
    cursor = "";
    await metaSet(env, "geo_verify_done_utc", "");
  }
  while (Date.now() - started < ms) {
    // Rebuild from the *current* cursor each iteration. Defining SQL once from
    // cursor="" (force=1) would re-select the first row forever.
    const selectFull = verifyGeoListSql(cursor, true);
    const selectLite = verifyGeoListSql(cursor, false);
    let batch = [];
    try {
      batch = (await env.DB.prepare(selectFull).bind(...(cursor ? [cursor] : [])).all()).results || [];
    } catch {
      try {
        batch = (await env.DB.prepare(selectLite).bind(...(cursor ? [cursor] : [])).all()).results || [];
      } catch { batch = []; }
    }
    if (!batch.length) {
      stats.done = true;
      await metaSet(env, "geo_verify_done_utc", new Date().toISOString());
      await metaSet(env, "geo_verify_cursor", "");
      await metaSet(env, "geo_verify_stats", JSON.stringify(stats));
      break;
    }
    const row = batch[0];
    cursor = row.record_id;
    stats.cursor = cursor;
    await metaSet(env, "geo_verify_cursor", cursor);
    await metaSet(env, "geo_verify_stats", JSON.stringify({ ...stats, updated_utc: new Date().toISOString() }));
    try {
      let existing = 0;
      try {
        const hit = await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE record_id=?").bind(row.record_id).first();
        existing = Number(hit && hit.n) || 0;
      } catch { existing = 0; }
      if (existing && !force) {
        stats.skipped += 1;
      } else {
        const body = await fetchRecordBodyForGeo(env, row.record_id);
        const extraText = await derivedTextForRecord(env, row.record_id, { loadObjects: false });
        const n = await extractEventsForText(env, {
          recordId: row.record_id,
          title: row.title,
          body,
          author: row.author,
          domain: row.domain,
          subjects: row.subjects,
          keywords: row.keywords,
          filename: row.filename,
          extraText,
          createdBy: "verify-geo",
        });
        stats.events_created += n;
        stats.scanned += 1;
      }
    } catch {
      stats.failed += 1;
    }
    await metaSet(env, "geo_verify_stats", JSON.stringify({ ...stats, updated_utc: new Date().toISOString() }));
  }
  return stats;
}

export async function reindexGeography(env) {
  await ensurePlaces(env);
  let rows = [];
  try {
    rows = (await env.DB.prepare(
      "SELECT record_id,title,body,author,domain,subjects,keywords,filename FROM records ORDER BY created_utc DESC LIMIT 400"
    ).all()).results || [];
  } catch {
    rows = (await env.DB.prepare("SELECT record_id,title,body FROM records ORDER BY created_utc DESC LIMIT 400").all()).results || [];
  }
  let events = 0;
  for (const r of rows) {
    const extraText = await derivedTextForRecord(env, r.record_id);
    events += await extractEventsForText(env, {
      recordId: r.record_id, title: r.title, body: r.body, author: r.author,
      domain: r.domain, subjects: r.subjects, keywords: r.keywords, filename: r.filename,
      extraText, createdBy: "auto",
    });
  }
  await appendLedger(env, "GEOGRAPHY_REINDEX", { records: rows.length, events_created: events });
  return { records: rows.length, events_created: events };
}

/** Stored pins for GET /api/events. GET /map does not call this. */
/** /map pin colors for corpus event pins (AZNEWS-PINS-1.0). Shelf, never uploader. */
export const MAP_EVENT_COLORS = Object.freeze({ "library-aziel-event": "purple", "corpus-event": "lightgreen" });
export function mapPinTypeForLibrary(library) {
  return String(library || "").toLowerCase() === "aziel" ? "library-aziel-event" : "corpus-event";
}

/** Stored pins with the quality rule applied on read. Retracted pins are hidden unless includeRetracted. */
export async function listEvents(env, { minConfidence = 0, includeRetracted = false } = {}) {
  const stored = await listStoredEvents(env, { minConfidence });
  const junk = [];
  const real = [];
  for (const e of stored) {
    const r = eventRetraction(e);
    if (r) junk.push({ ...e, retracted: r.retracted, retract_reason: r.reason });
    else real.push(e);
  }
  const out = [...dedupePerDocument(real), ...junk];
  return includeRetracted ? out : out.filter((e) => !e.retracted);
}

async function listStoredEvents(env, { minConfidence = 0 } = {}) {
  await ensureSchema(env);
  try {
    let rows;
    try {
      // Read-only join: the record's shelf decides purple (Aziel Library) vs light green (Corpus).
      rows = (await env.DB.prepare(
        "SELECT e.event_id,e.event_date,e.place_name,e.lat,e.lon,e.title,e.record_id,e.created_by,e.created_utc,e.confidence,e.source,e.status,e.historical_json,(SELECT r.library FROM records r WHERE r.record_id=e.record_id) AS library FROM events e WHERE IFNULL(e.confidence,1) >= ? ORDER BY e.event_date,e.place_name LIMIT 800"
      ).bind(Number(minConfidence) || 0).all()).results || [];
    } catch {
      rows = (await env.DB.prepare(
        "SELECT event_id,event_date,place_name,lat,lon,title,record_id,created_by,created_utc,confidence,source,status,historical_json FROM events WHERE IFNULL(confidence,1) >= ? ORDER BY event_date,place_name LIMIT 800"
      ).bind(Number(minConfidence) || 0).all()).results || [];
    }
    return rows.map((e) => {
      let historical_context = [];
      if (e.historical_json) {
        try { historical_context = JSON.parse(e.historical_json); } catch { historical_context = []; }
      }
      const library = e.library ? String(e.library) : null;
      const pin_type = mapPinTypeForLibrary(library);
      return { ...e, library, pin_type, pin_color: MAP_EVENT_COLORS[pin_type], confidence: e.confidence == null ? 1 : Number(e.confidence), source: e.source || "", status: e.status || "", historical_context };
    });
  } catch {
    const rows = (await env.DB.prepare("SELECT event_id,event_date,place_name,lat,lon,title,record_id,created_by,created_utc FROM events ORDER BY event_date LIMIT 800").all()).results || [];
    return rows.map((e) => ({ ...e, confidence: 1, source: "", status: "", historical_context: [] }));
  }
}

export const MANUAL_EVENT_PLACE_MAX = 200;
export const MANUAL_EVENT_TITLE_MAX = 240;
export const MANUAL_EVENT_RECORD_ID_MAX = 80;

export async function addManualEvent(env, { signed, date, place, lat, lon, title, record_id, intake }) {
  lat = Number(lat); lon = Number(lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    const err = new Error("coordinates out of range");
    err.status = 400;
    throw err;
  }
  const eventDate = normalizeEventDate(date);
  const placeName = String(place || "").trim();
  if (!placeName) {
    const err = new Error("place required");
    err.status = 400;
    throw err;
  }
  // Caps: the place name goes onto the global chain (EVENT_ADD), so it is bounded.
  if (placeName.length > MANUAL_EVENT_PLACE_MAX) {
    const err = new Error("place name too long (" + MANUAL_EVENT_PLACE_MAX + " characters max)");
    err.status = 413;
    throw err;
  }
  const titleIn = String(title || "").trim();
  if (titleIn.length > MANUAL_EVENT_TITLE_MAX) {
    const err = new Error("title too long (" + MANUAL_EVENT_TITLE_MAX + " characters max)");
    err.status = 413;
    throw err;
  }
  const recordIdIn = String(record_id || "").trim();
  if (recordIdIn.length > MANUAL_EVENT_RECORD_ID_MAX) {
    const err = new Error("record_id too long");
    err.status = 400;
    throw err;
  }
  // CORPUS-INTAKE-SAFETY-1.0: screen what would reach D1 and the chain, before any write.
  const gate = intake || {};
  await screenIntake(env, {
    door: gate.door || "map-event",
    ip: gate.ip || null,
    signed,
    operator: isOperator(signed),
    title: titleIn,
    body: placeName,
    texts: [String(eventDate || ""), recordIdIn],
  });
  await ensureSchema(env);
  const who = isOperator(signed) ? "operator" : (signed && signed.username) || "user";
  const key = [eventDate, placeName, String(lat), String(lon), titleIn, recordIdIn, who].join("|");
  const eid = "AZEVT-" + sha256hex(key).slice(0, 12).toUpperCase();
  try {
    await env.DB.prepare(
      "INSERT INTO events(event_id,event_date,place_name,lat,lon,title,record_id,created_by,created_utc,confidence,source,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(eid, eventDate, placeName, lat, lon, String(titleIn || eventDate + " — " + placeName).slice(0, 240), recordIdIn, who, utcNow(), 1, "MANUAL", "CONFIRMED").run();
  } catch { /* identical event already stored */ }
  try {
    await appendLedger(env, "EVENT_ADD", { event_id: eid, record_id: recordIdIn, place: placeName, date: eventDate });
  } catch { /* ledger */ }
  return eid;
}

const UNRESOLVED_RECORD_CAP = 24;
const UNRESOLVED_BODY_CHARS = 1200;
const UNRESOLVED_PHRASE_CAP = 6;
const UNRESOLVED_LOOKUP_CAP = 36;

/**
 * Sample of recent place-like phrases that did not resolve to one gazetteer hit.
 * Off the GET /map critical path. Bounded so phrase × D1 cannot stall the isolate.
 */
export async function unresolvedPlaceMentions(env) {
  await ensurePlaces(env);
  const rows = (await env.DB.prepare(
    "SELECT record_id,title,substr(body,1,?) AS body FROM records ORDER BY created_utc DESC LIMIT ?"
  ).bind(UNRESOLVED_BODY_CHARS, UNRESOLVED_RECORD_CAP).all()).results || [];
  const counts = new Map();
  let lookups = 0;
  for (const r of rows) {
    if (lookups >= UNRESOLVED_LOOKUP_CAP) break;
    const phrases = candidatePhrases((r.title || "") + "\n" + (r.body || ""), UNRESOLVED_PHRASE_CAP);
    const seen = new Set();
    for (const p of phrases) {
      if (lookups >= UNRESOLVED_LOOKUP_CAP) break;
      const n = normName(p);
      if (!n || seen.has(n)) continue;
      seen.add(n);
      lookups += 1;
      const hit = await resolveUnique(env, p);
      if (hit) continue;
      const cur = counts.get(n) || { name: p, documents: 0 };
      cur.documents += 1;
      counts.set(n, cur);
    }
  }
  return [...counts.values()].sort((a, b) => b.documents - a.documents).slice(0, 100);
}

export async function historicalStatus(env) {
  await ensureSchema(env);
  let importedLayers = 0;
  let importedFeatures = 0;
  try {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n, IFNULL(SUM(feature_count),0) AS f FROM historical_layers").first();
    importedLayers = Number(row && row.n) || 0;
    importedFeatures = Number(row && row.f) || 0;
  } catch { /* imported kits are optional */ }
  const layers = importedLayers + BUNDLED_YEARS.length;
  return {
    state: layers ? "READY" : "EMPTY",
    layers,
    features: importedFeatures + bundledFeatureTotal(),
    imported_layers: importedLayers,
    bundled_eras: BUNDLED_YEARS.slice(),
    sheet_years: BUNDLED_YEARS.join(", "),
    min_year: "",
    max_year: "",
    coverage_note: BUNDLED_COVERAGE_NOTE,
  };
}

export async function historicalLayers(env) {
  await ensureSchema(env);
  let imported = [];
  try {
    imported = (await env.DB.prepare("SELECT layer_id,name,valid_from,valid_to,feature_count,confidence,source_name,license,attribution,source_sha256,created_utc FROM historical_layers ORDER BY created_utc DESC").all()).results || [];
  } catch { imported = []; }
  return bundledLayerRows().concat(imported);
}

function layerActiveOn(layer, dateStr) {
  const d = dateFloor(dateStr);
  if (!d) return false;
  if (layer.valid_from && dateFloor(layer.valid_from) > d) return false;
  if (layer.valid_to && dateCeiling(layer.valid_to) < d) return false;
  return true;
}

function featureActiveOn(props, dateStr, layer) {
  const vf = prop(props, ["valid_from", "start_date", "start", "from", "year_start", "begin"], layer.valid_from);
  const vt = prop(props, ["valid_to", "end_date", "end", "to", "year_end", "finish"], layer.valid_to);
  const d = dateFloor(dateStr);
  if (vf && dateFloor(vf) > d) return false;
  if (vt && dateCeiling(vt) < d) return false;
  return true;
}

export async function historicalGeojson(env, date) {
  await ensureSchema(env);
  const d = String(date || "").trim();
  const year = parseSheetYear(d);
  const features = [];
  let importedFeatureCount = 0;
  let layers = [];
  try {
    layers = (await env.DB.prepare("SELECT * FROM historical_layers").all()).results || [];
  } catch { layers = []; }
  for (const layer of layers) {
    if (d && !layerActiveOn(layer, d)) continue;
    let fc;
    try { fc = JSON.parse(layer.geojson || "{}"); } catch { continue; }
    for (const f of fc.features || []) {
      if (!f || !f.geometry) continue;
      const p = f.properties || {};
      if (d && !featureActiveOn(p, d, layer)) continue;
      const props = {
        ...p,
        name: p.name || p.NAME || layer.name,
        aziel_layer_id: layer.layer_id,
        source_name: layer.source_name,
        license: layer.license,
        attribution: layer.attribution,
        valid_from: prop(p, ["valid_from", "start_date", "start", "from", "year_start", "begin"], layer.valid_from),
        valid_to: prop(p, ["valid_to", "end_date", "end", "to", "year_end", "finish"], layer.valid_to),
        confidence: p.confidence != null ? p.confidence : layer.confidence,
        bundled: false,
      };
      features.push({ type: "Feature", properties: props, geometry: f.geometry });
      importedFeatureCount += 1;
    }
  }
  const base = {
    type: "FeatureCollection",
    date: d,
    bundled_eras: BUNDLED_YEARS.slice(),
    source: SOURCE_NAME,
    source_url: SOURCE_URL,
    license: SOURCE_LICENSE,
    attribution: ATTRIBUTION,
    copied_from: COPIED_FROM,
    topography: false,
    note: BUNDLED_NOTE,
    imported_feature_count: importedFeatureCount,
  };
  if (year == null) {
    return {
      ...base,
      features,
      requested_year: null,
      sheet_year: null,
      nearest_era: null,
      year_matches_sheet: false,
      bundled_feature_count: 0,
      honesty: "No year supplied. Bundled sheets are 1914, 1945, 1994, and 2010 only. A year selects the nearest sheet and says when it is not that year.",
    };
  }
  const sheet = nearestBundledEra(year);
  const honesty = eraHonesty(year, sheet);
  let bundledFeatureCount = 0;
  let loadError = "";
  try {
    const loaded = await loadBundledEraCollection(env, sheet);
    for (const feature of loaded.collection.features || []) {
      if (!feature || !feature.geometry) continue;
      const kind = feature.geometry.type;
      if (kind !== "Polygon" && kind !== "MultiPolygon") continue;
      features.push(mapBundledFeature(feature, honesty));
      bundledFeatureCount += 1;
    }
  } catch (err) {
    loadError = err && err.message ? err.message : "bundled sheet unavailable";
  }
  return {
    ...base,
    ...honesty,
    features,
    bundled_feature_count: bundledFeatureCount,
    load_error: loadError,
  };
}

export async function importHistorical(env, { filename, bytes }) {
  await ensureSchema(env);
  const name = String(filename || "layer.geojson").toLowerCase();
  let geojsonText = "";
  let manifest = {};
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (name.endsWith(".azh") || (u8.length >= 2 && u8[0] === 0x50 && u8[1] === 0x4b)) {
    const files = unzipEntries(u8);
    const man = zipText(files, "manifest.json");
    if (man) {
      manifest = JSON.parse(man);
      if (manifest.magic && manifest.magic !== "AZIEL_HISTORICAL_GEOGRAPHY_KIT") {
        throw Object.assign(new Error("not an Aziel Historical Geography Kit"), { status: 400 });
      }
    }
    const payloadName = manifest.payload || "layer.geojson";
    geojsonText = zipText(files, payloadName) || zipText(files, "layer.geojson") || zipText(files, "layer.json");
    if (!geojsonText) throw Object.assign(new Error("AZH missing layer.geojson"), { status: 400 });
    if (manifest.payload_sha256) {
      const raw = files[payloadName] || files["layer.geojson"];
      if (raw && sha256hex(raw) !== manifest.payload_sha256) throw Object.assign(new Error("AZH payload hash mismatch"), { status: 400 });
    }
  } else {
    geojsonText = new TextDecoder("utf-8", { fatal: false }).decode(u8);
  }
  if (geojsonText.length > LAYER_CAP) throw Object.assign(new Error("historical layer exceeds 1MB cap"), { status: 400 });
  const fc = JSON.parse(geojsonText);
  if (fc.type !== "FeatureCollection") throw Object.assign(new Error("historical geography import requires a GeoJSON FeatureCollection"), { status: 400 });
  const feats = (fc.features || []).filter((f) => f && f.geometry && (f.geometry.type === "Polygon" || f.geometry.type === "MultiPolygon"));
  if (!feats.length) throw Object.assign(new Error("no Polygon/MultiPolygon features were importable"), { status: 400 });
  let vf = manifest.valid_from || "";
  let vt = manifest.valid_to || "";
  if (!vf && feats[0]) vf = prop(feats[0].properties, ["valid_from", "start_date", "start", "from", "year_start", "begin"], "");
  if (!vt && feats[0]) vt = prop(feats[0].properties, ["valid_to", "end_date", "end", "to", "year_end", "finish"], "");
  const lname = manifest.layer_name || fc.name || String(filename || "layer").replace(/\.[^.]+$/, "");
  const digest = sha256hex(u8);
  let layerId = "AZHGLYR-" + sha256hex([digest, lname, String(vf), String(vt)].join("|")).slice(0, 12).toUpperCase();
  try {
    const hit = await env.DB.prepare("SELECT layer_id FROM historical_layers WHERE layer_id=?").bind(layerId).first();
    if (hit) layerId = layerId + "-" + Date.now().toString(36);
  } catch { /* schema */ }

  const slim = { type: "FeatureCollection", name: lname, features: feats };
  const stored = JSON.stringify(slim);
  if (stored.length > LAYER_CAP) throw Object.assign(new Error("historical layer exceeds 1MB cap"), { status: 400 });
  await env.DB.prepare(
    "INSERT INTO historical_layers(layer_id,name,valid_from,valid_to,feature_count,confidence,source_name,license,attribution,source_sha256,geojson,created_utc) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
  ).bind(
    layerId, String(lname).slice(0, 200), dateFloor(vf), dateCeiling(vt), feats.length,
    Number(manifest.confidence != null ? manifest.confidence : 1) || 1,
    String(manifest.source_name || lname).slice(0, 200),
    String(manifest.license || "UNSPECIFIED").slice(0, 120),
    String(manifest.attribution || manifest.source_name || lname).slice(0, 400),
    digest, stored, utcNow()
  ).run();
  await appendLedger(env, "HISTORICAL_GEOGRAPHY_IMPORT", { layer_id: layerId, name: lname, features: feats.length, sha256: digest });
  return { layer_id: layerId, name: lname, features: feats.length, source_sha256: digest };
}

export async function corpusTree(env, { rows: given } = {}) {
  let rows = [];
  if (Array.isArray(given)) return treeFromRows(given);
  try {
    rows = (await env.DB.prepare(
      "SELECT record_id,title,library,domain,subjects,author,filename,created_utc FROM records WHERE IFNULL(shelf_hidden,0)=0 AND UPPER(IFNULL(quarantine_status,'CLEAR')) NOT IN ('POISON_SUSPECT','QUARANTINE','TOMBSTONE') ORDER BY library, IFNULL(domain,''), IFNULL(subjects,''), title LIMIT 800"
    ).all()).results || [];
  } catch {
    rows = (await env.DB.prepare(
      "SELECT record_id,title,library,domain,subjects,author,filename,created_utc FROM records ORDER BY library, IFNULL(domain,''), IFNULL(subjects,''), title LIMIT 800"
    ).all()).results || [];
  }
  return treeFromRows(rows);
}

/** Tree from rows (D1 or the packed shelf snapshot). Pure. */
export function treeFromRows(rows) {
  const libs = new Map();
  const standalone = [];
  const placed = new Set();
  for (const r of rows) {
    const paths = expandTreePaths(r);
    if (!paths.length) {
      standalone.push(r);
      continue;
    }
    const lib = String(r.library || "corpus");
    if (!libs.has(lib)) libs.set(lib, new Map());
    const domains = libs.get(lib);
    for (const p of paths) {
      const dkey = p.main || "(no domain)";
      if (!domains.has(dkey)) domains.set(dkey, new Map());
      const subjects = domains.get(dkey);
      const skey = p.sub || "(no subject)";
      if (!subjects.has(skey)) subjects.set(skey, new Map());
      const micros = subjects.get(skey);
      const mkey = p.micro || "";
      if (!micros.has(mkey)) micros.set(mkey, []);
      const bucket = micros.get(mkey);
      if (!bucket.some((x) => x.record_id === r.record_id)) bucket.push(r);
      placed.add(r.record_id);
    }
  }
  return { libraries: libs, standalone };
}

export async function getRecordRow(env, id) {
  if (!env.DB || !id) return null;
  try {
    return await env.DB.prepare(
      "SELECT record_id,title,substr(body,1,4000) AS body,created_by,created_utc,library,filename,content_type,object_key,byte_size,author,domain,subjects,keywords,content_sha256,quarantine_status,review_json,bayesian_posterior,lattice_tip_json,triad_combined,zsolver_json,zsolver_score,zsolver_status,chain_tip,chain_sequence FROM records WHERE record_id=?"
    ).bind(id).first();
  } catch {
    return env.DB.prepare(
      "SELECT record_id,title,substr(body,1,4000) AS body,created_by,created_utc,library,filename,content_type,object_key,byte_size,author,domain,subjects,keywords,content_sha256,quarantine_status,review_json,bayesian_posterior,lattice_tip_json FROM records WHERE record_id=?"
    ).bind(id).first();
  }
}

export async function recordEvents(env, id) {
  try {
    return (await env.DB.prepare("SELECT event_id,event_date,place_name,lat,lon,title,confidence,source,status FROM events WHERE record_id=? ORDER BY event_date").bind(id).all()).results || [];
  } catch {
    return [];
  }
}

export async function mergeKitPlaces(env, places) {
  if (!Array.isArray(places) || !places.length) return 0;
  await ensureSchema(env);
  let n = 0;
  for (const p of places) {
    const name = String(p.name || "").trim();
    if (!name) continue;
    const lat = Number(p.lat); const lon = Number(p.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const alias = normName(name);
    const exists = await env.DB.prepare("SELECT geonameid FROM places WHERE alias_norm=?").bind(alias).first();
    if (exists) continue;
    const gid = Number(p.geonameid) || (2000000000 + parseInt(sha256hex(alias).slice(0, 8), 16) % 1000000000);
    try {
      await env.DB.prepare(
        "INSERT OR IGNORE INTO places(geonameid,name,asciiname,lat,lon,feature_class,feature_code,country_code,admin1,population,alias_norm) VALUES(?,?,?,?,?,?,?,?,?,?,?)"
      ).bind(gid, name, p.asciiname || name, lat, lon, "P", "PPL", p.country_code || "", p.admin1 || "", Number(p.population) || 0, alias).run();
      n += 1;
    } catch { /* ignore */ }
  }
  return n;
}

export function newId(prefix) {
  return prefix + randomBytes(6).toString("hex").toUpperCase();
}

export { GEONAMES_ATTRIBUTION, CITIES, sha256hex, utcNow, LAYER_CAP, GEO_PIN_NOTE, PAPER_YEAR_MAX };
