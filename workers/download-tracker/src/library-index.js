/**
 * TUN-WP-0.1 / RL-WP-0.1 packed library index.
 * Hot path: one KV get of library:index:v1 (+ Cache API). Never KV.list().
 * Worker is the standby catalog of truth for public AZDOC cards.
 * Author: Aziel Eliab only. Not a VPN. Not a Node Gate.
 */
import { createHash } from "node:crypto";
import { compactZsolverPublic, shelfScoreState, zsolverFromRow } from "./zsolver.js";
import { triadInputFromRow } from "./triad-input.js";
import { conceptFromRow, mergeLockedPermalinks, permalinkPath, stampPermalinks } from "./paper-ux.js";
import { rethrowIfQuota } from "./quota.js";
import { listD1DimCounters, readCounters } from "./counters.js";

export const LIBRARY_INDEX_KEY = "library:index:v1";
/**
 * Ceiling for the packed shelf refresh and the sitemap D1 supplement.
 * Hot path stays one KV get of library:index:v1 (never KV.list).
 * Live audit 2026-09-25: 429 index ids; a 400-row sitemap window dropped
 * every Corpus record plus 22 older Aziel Library records.
 */
export const SHELF_INDEX_LIMIT = 5000;
export const KV_CACHE_TTL = 3600;
export const MAX_HOT_KV_OPS = 8;
export const PUBLIC_CACHE_CONTROL = "public, max-age=60, s-maxage=300, stale-while-revalidate=3600";
/** RL-WP-0.1-library: search / public HTML share this TTL so crawlers and humans hit one cache. */
export const SEARCH_CACHE_CONTROL = "public, max-age=60, s-maxage=120, stale-while-revalidate=3600";
export const HTML_CACHE_CONTROL = SEARCH_CACHE_CONTROL;
/** Worker Cache API storage for homepage HTML. Longer than the public s-maxage so a 120s browser TTL does not force a D1 rebuild. */
export const HTML_EDGE_CACHE_CONTROL = "public, max-age=3600, stale-while-revalidate=86400";
export const SEO_CACHE_CONTROL = "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";
/** Softwares HTML: longer edge TTL so Googlebot does not rebuild the live catalog on every crawl. */
export const SOFTWARE_HTML_CACHE_CONTROL = SEO_CACHE_CONTROL;
/** Corpus /v1/software (Worker SSoT re-export). Browser + edge cache; SWR refresh. */
export const SOFTWARE_API_CACHE_CONTROL = "public, max-age=120, s-maxage=300, stale-while-revalidate=3600";
/** Static JS/CSS/PNG. Versioned by Worker deploy, not query hash. */
export const ASSET_CACHE_CONTROL = "public, max-age=604800, stale-while-revalidate=86400";
export const SOFTWARE_CATALOG_CACHE_URL = "https://azielcorpuslibrary.net/__cache/software-catalog-v3";
/** Edge copy of proxied Worker GET /v1/software (raw SSoT, can be large). */
export const RUNTIME_SOFTWARE_CACHE_URL = "https://azielcorpuslibrary.net/__cache/runtime-v1-software-v1";
export const AUTHOR = "Aziel Eliab";
export const INDEX_CACHE_URL = "https://azielcorpuslibrary.net/__cache/library-index-v1";
export const HTML_CACHE_PREFIX = "https://azielcorpuslibrary.net/__cache/html-home-v9";

const PROJECT = "aziel-corpus";

function sha256hex(text) {
  return createHash("sha256").update(String(text || ""), "utf8").digest("hex");
}

export function emptyPackedIndex(extra = {}) {
  return {
    version: 1,
    key: LIBRARY_INDEX_KEY,
    ts: extra.ts || new Date().toISOString(),
    index_sha256: extra.index_sha256 || "",
    project: PROJECT,
    author: AUTHOR,
    views: 0,
    downloads: 0,
    by_repo: {},
    by_branch: {},
    by_fork: { "0": 0, "1": 0 },
    breakdown: [],
    github: { stars: 0, forks: 0, watchers: 0, release_download_count: 0, fetched_at: 0 },
    records: [],
    kv_list_hot_path: false,
    note: "Packed shelf + counters. No PDF bodies. Hot path does not KV.list(). Author Aziel Eliab.",
    ...extra,
  };
}

export function sealPackedIndex(doc) {
  const next = Object.assign(emptyPackedIndex(), doc || {});
  next.key = LIBRARY_INDEX_KEY;
  next.version = 1;
  next.author = AUTHOR;
  next.kv_list_hot_path = false;
  next.ts = next.ts || new Date().toISOString();
  const copy = Object.assign({}, next);
  copy.index_sha256 = "";
  next.index_sha256 = sha256hex(stableStringify(copy));
  return next;
}

function stableStringify(value) {
  if (value == null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((v) => stableStringify(v)).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(value[k])).join(",") + "}";
}

export function downloadsKv(env) {
  return env && env.DOWNLOADS && typeof env.DOWNLOADS.get === "function" ? env.DOWNLOADS : null;
}

export function createKvBudget(kv, { maxOps = MAX_HOT_KV_OPS, allowList = false } = {}) {
  const stats = { gets: 0, puts: 0, lists: 0, ops: 0, truncated: false };
  const bump = () => {
    stats.ops = stats.gets + stats.puts + stats.lists;
    if (stats.ops > maxOps) stats.truncated = true;
    return stats.truncated;
  };
  return {
    stats,
    allowList,
    async get(key, opts) {
      stats.gets += 1;
      if (bump()) return null;
      if (!kv || typeof kv.get !== "function") return null;
      return kv.get(key, opts);
    },
    async put(key, value, opts) {
      stats.puts += 1;
      if (bump()) return;
      if (!kv || typeof kv.put !== "function") return;
      return kv.put(key, value, opts);
    },
    async list(query) {
      stats.lists += 1;
      bump();
      if (!allowList) {
        const err = new Error("KV.list is not allowed on the library hot path");
        err.code = "kv-cap";
        throw err;
      }
      return kv.list(query);
    },
  };
}

async function defaultCache() {
  try {
    if (typeof caches !== "undefined" && caches && caches.default) return caches.default;
  } catch {
    /* node tests */
  }
  return null;
}

export async function cacheMatchJson(url, cache) {
  const store = cache || (await defaultCache());
  if (!store || typeof store.match !== "function") return null;
  try {
    const hit = await store.match(new Request(url, { method: "GET" }));
    if (!hit) return null;
    return await hit.json();
  } catch {
    return null;
  }
}

export function htmlCacheUrl(request) {
  try {
    const u = new URL(request && request.url ? request.url : String(request || "/"));
    return HTML_CACHE_PREFIX + u.pathname + u.search;
  } catch {
    return HTML_CACHE_PREFIX + "/";
  }
}

export async function cacheMatchText(url, cache) {
  const store = cache || (await defaultCache());
  if (!store || typeof store.match !== "function") return null;
  try {
    const hit = await store.match(new Request(url, { method: "GET" }));
    if (!hit) return null;
    return await hit.text();
  } catch {
    return null;
  }
}

/** Edge-cached HTML younger than this is served without a background re-render. */
export const HTML_REVALIDATE_MS = 10 * 60 * 1000;

/**
 * Cached text plus its age. Shelf and /software pages used to re-render in
 * waitUntil on EVERY cache hit; that CPU counts against the same invocation
 * (Workers Free: 10 ms) and produced 1102 even when the page was cached.
 */
export async function cacheMatchTextAged(url, cache) {
  const store = cache || (await defaultCache());
  if (!store || typeof store.match !== "function") return null;
  try {
    const hit = await store.match(new Request(url, { method: "GET" }));
    if (!hit) return null;
    const at = Date.parse((hit.headers && hit.headers.get && hit.headers.get("X-Aziel-Cached-At")) || "");
    const text = await hit.text();
    return { text, ageMs: Number.isFinite(at) ? Math.max(0, Date.now() - at) : Infinity };
  } catch {
    return null;
  }
}

export function needsRevalidate(aged, maxAgeMs = HTML_REVALIDATE_MS) {
  return !aged || !(aged.ageMs < maxAgeMs);
}

export async function cachePutText(url, body, cache, { cacheControl = HTML_CACHE_CONTROL, contentType = "text/html; charset=utf-8" } = {}) {
  const store = cache || (await defaultCache());
  if (!store || typeof store.put !== "function") return false;
  try {
    await store.put(
      new Request(url, { method: "GET" }),
      new Response(String(body || ""), {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Cache-Control": cacheControl,
          "X-Aziel-Cached-At": new Date().toISOString(),
        },
      })
    );
    return true;
  } catch {
    return false;
  }
}

export async function cachePutJson(url, doc, cache, { cacheControl = PUBLIC_CACHE_CONTROL } = {}) {
  const store = cache || (await defaultCache());
  if (!store || typeof store.put !== "function") return false;
  try {
    await store.put(
      new Request(url, { method: "GET" }),
      new Response(JSON.stringify(doc), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": cacheControl,
        },
      })
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Read-side normalize. Fills defaults but does NOT re-hash: the index is ~700 KB and
 * stableStringify + SHA-256 on every read cost ~10-25 ms CPU, over the Workers Free
 * 10 ms limit (error 1102). index_sha256 is sealed once, at write time.
 */
export function normalizePackedIndex(doc) {
  if (!doc || typeof doc !== "object") return emptyPackedIndex();
  if (!doc.index_sha256) return sealPackedIndex(doc);
  const next = Object.assign(emptyPackedIndex(), doc);
  next.key = LIBRARY_INDEX_KEY;
  next.version = 1;
  next.author = AUTHOR;
  next.kv_list_hot_path = false;
  return next;
}

/** Per-isolate memo of the last parsed index. Same KV string → no second JSON.parse of ~700 KB. Readers do not mutate rows. */
let LAST_INDEX = { raw: null, doc: null };

function parseIndex(raw) {
  if (!raw) return null;
  try {
    if (typeof raw === "string" && LAST_INDEX.raw === raw && LAST_INDEX.doc) {
      return normalizePackedIndex(LAST_INDEX.doc);
    }
    const doc = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!doc || typeof doc !== "object") return null;
    if (typeof raw === "string") LAST_INDEX = { raw, doc };
    return normalizePackedIndex(doc);
  } catch {
    return null;
  }
}

/** Hot-path read. One KV get. Never list(). */
export async function readPackedIndex(env, { cache, cacheTtl = KV_CACHE_TTL } = {}) {
  const cached = await cacheMatchJson(INDEX_CACHE_URL, cache);
  if (cached && cached.key === LIBRARY_INDEX_KEY) return normalizePackedIndex(cached);
  const kv = downloadsKv(env);
  if (!kv) return emptyPackedIndex({ ts: new Date().toISOString() });
  let raw = null;
  try {
    raw = await kv.get(LIBRARY_INDEX_KEY, { cacheTtl });
  } catch {
    raw = await kv.get(LIBRARY_INDEX_KEY);
  }
  // A null/unparsable KV index is MISSING, not an empty shelf. Callers that render a
  // shelf must check `missing` / zero records and treat it as unavailable.
  const doc = parseIndex(raw) || emptyPackedIndex({ ts: new Date().toISOString(), missing: true });
  if (doc.index_sha256) await cachePutJson(INDEX_CACHE_URL, doc, cache);
  return doc;
}

/** Honest shelf file counts from packed library:index:v1. Never a vanity number. */
export function packedRecordCounts(doc) {
  const records = Array.isArray(doc && doc.records) ? doc.records : [];
  let records_aziel = 0;
  let records_corpus = 0;
  for (const row of records) {
    if (shelfOf(row) === "aziel") records_aziel += 1;
    else records_corpus += 1;
  }
  return {
    records_packed: records.length,
    records_aziel,
    records_corpus,
    count_source: LIBRARY_INDEX_KEY,
  };
}

export function statsFromPacked(doc) {
  const packed = normalizePackedIndex(doc || {});
  const counts = packedRecordCounts(packed);
  const out = {
    project: PROJECT,
    views: Number(packed.views) || 0,
    downloads: Number(packed.downloads) || 0,
    total: Number(packed.downloads) || 0,
    by_repo: packed.by_repo || {},
    by_branch: packed.by_branch || {},
    by_fork: packed.by_fork || { "0": 0, "1": 0 },
    breakdown: Array.isArray(packed.breakdown) ? packed.breakdown : [],
    github: packed.github || { stars: 0, forks: 0, watchers: 0, release_download_count: 0 },
    index_sha256: packed.index_sha256,
    index_ts: packed.ts,
    kv_list_hot_path: false,
    ...counts,
    counts_as_of: packed.ts,
    counts_refresh_s: COUNTS_REFRESH_S,
    counts_note: COUNTS_NOTE,
    note: "Forks identified by GitHub owner/repo. Packed key " + LIBRARY_INDEX_KEY + ". Views are separate from downloads. records_packed is the stored library file count (Aziel Library + Corpus). /v1 does not increment. Hot path does not KV.list().",
  };
  if (packed.views_human != null) out.views_human = Number(packed.views_human) || 0;
  if (packed.downloads_human != null) out.downloads_human = Number(packed.downloads_human) || 0;
  return out;
}

/** Views/Downloads are exact but delayed: they are folded into the packed index by the 30-min cron. */
export const COUNTS_REFRESH_S = 1800;
export const COUNTS_NOTE =
  "Views and Downloads are exact counts (legacy KV history + D1 hit_counters + the HitCounters Durable Object, which takes new hits), published as of counts_as_of. They refresh every 30 minutes, so they can lag live traffic by up to counts_refresh_s seconds. Not sampled.";

/** Hot-path stats. Replaces KV.list() + per-key walk. */
export async function collectStats(env, opts) {
  const packed = await readPackedIndex(env, opts);
  return statsFromPacked(packed);
}

export function shelfOf(row) {
  const raw = String((row && (row.shelf || row.library)) || "corpus").toLowerCase();
  return raw === "aziel" ? "aziel" : "corpus";
}

export function cardFromRecord(row) {
  if (!row || typeof row !== "object") return null;
  const id = String(row.record_id || row.id || "").trim();
  if (!id) return null;
  const shelf = shelfOf(row);
  const updated = String(row.updated || row.updated_utc || row.ts || row.created_utc || "");
  const scores = shelfScoreState(row);
  const triadInput = triadInputFromRow(row);
  const z = compactZsolverPublic(zsolverFromRow(row));
  const card = {
    id,
    record_id: id,
    title: String(row.title || id),
    shelf,
    library: shelf,
    author: String(row.author || ""),
    content_sha256: String(row.content_sha256 || ""), // verified SHA-256 of GET /file bytes
    chain_tip: String(row.chain_tip || ""),
    updated,
    ts: updated,
    created_utc: String(row.created_utc || updated),
    domain: String(row.domain || ""),
    subjects: String(row.subjects || ""),
    keywords: String(row.keywords || ""),
    filename: String(row.filename || ""),
    quarantine_status: String(row.quarantine_status || "CLEAR"),
    href: "/record/" + id,
    metadata_url: "/record/" + id + "/metadata.json",
    llms_url: "/record/" + id + "/llms.txt",
    cite_url: "/record/" + id + "/cite.json",
    triad_combined: triadInput === "document_text" && row.triad_combined != null ? Number(row.triad_combined) : null,
    triad_display: scores.triad_display,
    triad_input: triadInput || null,
    zsolver: z,
    zsolver_status: z && z.status,
    zsolver_applicable: z ? z.applicable !== false : null,
  };
  if (scores.zsolver_display != null) card.zsolver_display = scores.zsolver_display;
  if (scores.zsolver_seed) card.zsolver_seed = true;
  const concept = conceptFromRow(row);
  if (concept) card.concept = concept;
  const slug = String(row.permalink_slug || "").trim().toLowerCase();
  if (slug) {
    card.permalink_slug = slug;
    card.permalink = permalinkPath(shelf, slug);
    if (row.permalink_locked) card.permalink_locked = true;
  }
  return card;
}

/** Public /v1/search card. AZDOC id, title, shelf, content_sha256, chain_tip, updated. No PDF body. */
export function publicSearchCard(row) {
  const card = cardFromRecord(row);
  if (!card) return null;
  const out = {
    id: card.id,
    record_id: card.record_id,
    title: card.title,
    shelf: card.shelf,
    library: card.library,
    content_sha256: card.content_sha256,
    chain_tip: card.chain_tip,
    updated: card.updated,
    ts: card.ts,
    created_utc: card.created_utc,
    author: card.author,
    domain: card.domain,
    subjects: card.subjects,
    keywords: card.keywords,
    filename: card.filename,
    href: card.href,
    metadata_url: card.metadata_url,
    llms_url: card.llms_url,
    cite_url: card.cite_url,
  };
  if (card.permalink) out.permalink = card.permalink;
  if (card.permalink_slug) out.permalink_slug = card.permalink_slug;
  if (card.concept) out.concept = card.concept;
  if (card.triad_input === "document_text" && card.triad_display != null) out.triad_display = card.triad_display;
  if (card.triad_input) out.triad_input = card.triad_input;
  if (card.zsolver_display != null) out.zsolver_display = card.zsolver_display;
  if (card.zsolver && card.zsolver.status === "not_applicable") {
    /* omit ZionPattern from search JSON when N/A */
  } else if (card.zsolver) {
    out.zsolver = card.zsolver;
  }
  return out;
}

export async function loadShelfCards(env, { limit = SHELF_INDEX_LIMIT } = {}) {
  if (!env || !env.DB || typeof env.DB.prepare !== "function") return [];
  const lim = Math.min(Math.max(Number(limit) || SHELF_INDEX_LIMIT, 1), SHELF_INDEX_LIMIT);
  const sql =
    "SELECT record_id, title, author, library, content_sha256, chain_tip, created_utc, domain, subjects, keywords, filename, quarantine_status, triad_combined, json_extract(review_json, '$.triad.triad_input') AS triad_input, zsolver_score, zsolver_status, zsolver_json FROM records WHERE IFNULL(shelf_hidden,0) = 0 AND UPPER(IFNULL(quarantine_status,'CLEAR')) NOT IN ('POISON_SUSPECT','QUARANTINE','TOMBSTONE') ORDER BY created_utc DESC LIMIT ?";
  // Schema fallbacks only. A D1 quota/limit error is not a schema problem, so it is
  // rethrown at once instead of burning two more reads.
  try {
    const rows = (await env.DB.prepare(sql).bind(lim).all()).results || [];
    return rows.map(cardFromRecord).filter(Boolean);
  } catch (e1) {
    rethrowIfQuota(e1, "loadShelfCards");
    try {
      const fallback =
        "SELECT record_id, title, author, library, content_sha256, created_utc, domain, subjects, keywords, filename, triad_combined FROM records ORDER BY created_utc DESC LIMIT ?";
      const rows = (await env.DB.prepare(fallback).bind(lim).all()).results || [];
      return rows.map(cardFromRecord).filter(Boolean);
    } catch (e2) {
      rethrowIfQuota(e2, "loadShelfCards");
      try {
        const fallback =
          "SELECT record_id, title, author, library, content_sha256, created_utc, domain, subjects, keywords, filename FROM records ORDER BY created_utc DESC LIMIT ?";
        const rows = (await env.DB.prepare(fallback).bind(lim).all()).results || [];
        return rows.map(cardFromRecord).filter(Boolean);
      } catch (e3) {
        rethrowIfQuota(e3, "loadShelfCards");
        // Never return [] on a D1 failure: callers would treat it as an empty shelf
        // and could wipe library:index:v1.
        const err = new Error("D1 shelf read failed: " + String((e3 && e3.message) || e3));
        err.code = "D1_SHELF_UNAVAILABLE";
        err.cause = e3;
        throw err;
      }
    }
  }
}

export function searchPackedRecords(doc, { q, library, sort, author, domain, subject, keyword, limit } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 500);
  const query = String(q || "").trim().toLowerCase();
  const lib = String(library || "all").toLowerCase();
  const authorF = String(author || "").trim().toLowerCase();
  const domainF = String(domain || "").trim().toLowerCase();
  const subjectF = String(subject || "").trim().toLowerCase();
  const keywordF = String(keyword || "").trim().toLowerCase();
  let rows = Array.isArray(doc && doc.records) ? doc.records.slice() : [];
  rows = rows.filter((r) => {
    const q = String(r.quarantine_status || "CLEAR").toUpperCase();
    return q !== "POISON_SUSPECT" && q !== "QUARANTINE" && q !== "TOMBSTONE";
  });
  if (lib === "aziel" || lib === "corpus") {
    rows = rows.filter((r) => shelfOf(r) === lib);
  }
  if (query) {
    rows = rows.filter((r) => {
      const blob = [r.title, r.author, r.filename, r.domain, r.subjects, r.keywords, r.record_id]
        .join(" ")
        .toLowerCase();
      return blob.includes(query);
    });
  }
  if (authorF) rows = rows.filter((r) => String(r.author || "").toLowerCase().includes(authorF));
  if (domainF) rows = rows.filter((r) => String(r.domain || "").toLowerCase().includes(domainF));
  if (subjectF) rows = rows.filter((r) => String(r.subjects || "").toLowerCase().includes(subjectF));
  if (keywordF) rows = rows.filter((r) => String(r.keywords || "").toLowerCase().includes(keywordF));
  const key = String(sort || "newest").toLowerCase();
  rows.sort((a, b) => {
    if (key === "oldest") return String(a.created_utc || "").localeCompare(String(b.created_utc || ""));
    if (key === "alpha" || key === "title") return String(a.title || "").localeCompare(String(b.title || ""), "en", { sensitivity: "base" });
    if (key === "author") return String(a.author || "").localeCompare(String(b.author || ""), "en", { sensitivity: "base" });
    if (key === "domain") return String(a.domain || "").localeCompare(String(b.domain || ""), "en", { sensitivity: "base" });
    return String(b.created_utc || "").localeCompare(String(a.created_utc || ""));
  });
  return rows.slice(0, lim);
}

/** Title-first slice for the search box. Same packed shelf as search, no body scan. */
export function suggestPackedRecords(doc, { q, library, limit } = {}) {
  const query = String(q || "").trim().toLowerCase();
  if (!query) return [];
  const lim = Math.min(Math.max(Number(limit) || 8, 1), 12);
  const pool = searchPackedRecords(doc, { q: query, library: library || "all", sort: "alpha", limit: 500 });
  const rank = (row) => {
    const title = String((row && row.title) || "").toLowerCase();
    if (title.startsWith(query)) return 0;
    if (title.includes(query)) return 1;
    return 2;
  };
  pool.sort((a, b) => {
    const d = rank(a) - rank(b);
    if (d) return d;
    return String((a && a.title) || "").localeCompare(String((b && b.title) || ""), "en", { sensitivity: "base" });
  });
  const seen = new Set();
  const out = [];
  for (const row of pool) {
    const title = String((row && row.title) || "").trim();
    if (!title) continue;
    const key = title.toLowerCase() + "\n" + shelfOf(row);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
    if (out.length >= lim) break;
  }
  return out;
}

function viewsKey() {
  return PROJECT + "|__views__";
}
function totalKey() {
  return PROJECT + "|__total__";
}
function humanKey(kind) {
  return PROJECT + (kind === "views" ? "|__views_human__" : "|__downloads_human__");
}
function githubCacheKey() {
  return PROJECT + "|__github__";
}

async function readInt(kv, key) {
  if (!kv) return 0;
  const n = parseInt((await kv.get(key)) || "0", 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

async function readGithub(kv) {
  if (!kv) return { stars: 0, forks: 0, watchers: 0, release_download_count: 0, fetched_at: 0 };
  try {
    const raw = await kv.get(githubCacheKey());
    if (!raw) return { stars: 0, forks: 0, watchers: 0, release_download_count: 0, fetched_at: 0 };
    const obj = JSON.parse(raw);
    return {
      stars: Number(obj.stars) || 0,
      forks: Number(obj.forks) || 0,
      watchers: Number(obj.watchers) || 0,
      release_download_count: Number(obj.release_download_count) || 0,
      fetched_at: Number(obj.fetched_at) || 0,
    };
  } catch {
    return { stars: 0, forks: 0, watchers: 0, release_download_count: 0, fetched_at: 0 };
  }
}

/**
 * Empty-index write guard. A fresh index with zero records must never replace a
 * current index that has records (a failed or throttled D1 read looks empty).
 */
export function wouldWipeIndex(current, next) {
  const had = Array.isArray(current && current.records) ? current.records.length : 0;
  const has = Array.isArray(next && next.records) ? next.records.length : 0;
  return had > 0 && has === 0;
}

/** Same content as current (ignoring ts)? Then the KV put can be skipped. */
export function samePackedContent(current, next) {
  if (!current || !current.index_sha256) return false;
  const probe = sealPackedIndex(Object.assign({}, next, { ts: current.ts }));
  return probe.index_sha256 === current.index_sha256;
}

export async function writePackedIndex(env, doc, { cache, current } = {}) {
  const kv = downloadsKv(env);
  if (current && wouldWipeIndex(current, doc)) {
    const err = new Error("refusing to write an empty " + LIBRARY_INDEX_KEY + " over " + current.records.length + " records");
    err.code = "EMPTY_INDEX_GUARD";
    throw err;
  }
  if (current && !current.missing && samePackedContent(current, doc)) {
    // Nothing changed. Skip the KV put (free tier: 1,000 puts/day).
    return sealPackedIndex(current);
  }
  const clean = Object.assign({}, doc, { ts: new Date().toISOString() });
  delete clean.missing; // read-side flag only; a written index is never "missing"
  const sealed = sealPackedIndex(clean);
  if (kv && typeof kv.put === "function") {
    await kv.put(LIBRARY_INDEX_KEY, JSON.stringify(sealed));
  }
  await cachePutJson(INDEX_CACHE_URL, sealed, cache);
  return sealed;
}

export async function patchPackedStats(env, patch, { cache } = {}) {
  const current = await readPackedIndex(env, { cache, cacheTtl: 60 });
  const next = Object.assign({}, current, patch || {});
  if (patch && patch.github) next.github = Object.assign({}, current.github || {}, patch.github);
  if (patch && Array.isArray(patch.records)) next.records = patch.records;
  if (patch && patch.breakdown) next.breakdown = patch.breakdown;
  return writePackedIndex(env, next, { cache, current });
}

function upsertBreakdown(list, dims, count) {
  const rows = Array.isArray(list) ? list.slice() : [];
  const owner = String((dims && dims.owner) || "");
  const repo = String((dims && dims.repo) || "");
  const branch = String((dims && dims.branch) || "");
  const fork = String((dims && dims.fork) || "0") === "1" ? "1" : "0";
  const i = rows.findIndex(
    (r) => r && r.owner === owner && r.repo === repo && r.branch === branch && String(r.fork) === fork
  );
  const row = { project: PROJECT, owner, repo, branch, fork, count: Number(count) || 0 };
  if (i >= 0) rows[i] = row;
  else rows.push(row);
  const by_repo = {};
  const by_branch = {};
  const by_fork = { "0": 0, "1": 0 };
  for (const r of rows) {
    const repoId = `${r.owner}/${r.repo}`;
    by_repo[repoId] = (by_repo[repoId] || 0) + (Number(r.count) || 0);
    by_branch[r.branch] = (by_branch[r.branch] || 0) + (Number(r.count) || 0);
    const f = String(r.fork) === "1" ? "1" : "0";
    by_fork[f] = (by_fork[f] || 0) + (Number(r.count) || 0);
  }
  return { breakdown: rows, by_repo, by_branch, by_fork };
}

export async function notePackedIncrement(env, { views, downloads, dims, count } = {}, opts) {
  const patch = {};
  if (views != null) patch.views = Number(views) || 0;
  if (downloads != null) patch.downloads = Number(downloads) || 0;
  if (dims && count != null) {
    const current = await readPackedIndex(env, opts);
    Object.assign(patch, upsertBreakdown(current.breakdown, dims, count));
    if (patch.views == null) patch.views = current.views;
    if (patch.downloads == null) patch.downloads = downloads != null ? downloads : current.downloads;
    return writePackedIndex(env, Object.assign({}, current, patch), opts);
  }
  return patchPackedStats(env, patch, opts);
}

/** Patch one packed card's verified file-bytes hash. Does not rewrite file bytes. */
export async function patchPackedRecordSha(env, recordId, sha, { cache } = {}) {
  const current = await readPackedIndex(env, { cache, cacheTtl: 60 });
  const id = String(recordId || "").trim();
  const want = String(sha || "").trim().toLowerCase();
  const records = (current.records || []).map((r) => {
    if (String(r.record_id || r.id) !== id) return r;
    return Object.assign({}, r, { content_sha256: want });
  });
  return writePackedIndex(env, Object.assign({}, current, { records }), { cache });
}

/**
 * Ingest hook. Puts the new card on library:index:v1 immediately so sitemap
 * and /record/{id}/llms.txt can see it before the next full D1 refresh.
 * One get + one put. Never KV.list().
 */
export async function noteIngestedRecord(env, row) {
  const card = cardFromRecord(row);
  if (!card) return null;
  const current = await readPackedIndex(env, { cacheTtl: 60 });
  const prior = Array.isArray(current.records)
    ? current.records.filter((r) => String(r.record_id || r.id || "") !== card.record_id)
    : [];
  const stamped = stampPermalinks(mergeLockedPermalinks([card, ...prior], current.records));
  const mine = stamped.find((r) => r.record_id === card.record_id) || card;
  const rest = stamped.filter((r) => r.record_id !== mine.record_id);
  return writePackedIndex(env, Object.assign({}, current, {
    records: [mine, ...rest].slice(0, SHELF_INDEX_LIMIT),
  }));
}

/** Cron / ingest / operator refresh. D1 + known counter keys. No KV.list(). */
export async function refreshPackedIndex(env, { cache, github } = {}) {
  const kv = downloadsKv(env);
  const current = await readPackedIndex(env, { cache, cacheTtl: 60 });
  // Throws on D1 failure (never []), so a throttled read cannot wipe the shelf.
  const fresh = await loadShelfCards(env);
  const records = stampPermalinks(mergeLockedPermalinks(fresh, current.records));
  const gh = github || (kv ? await readGithub(kv) : current.github);
  const next = Object.assign({}, current, {
    records,
    github: gh,
  });
  if (kv || (env && env.DB)) {
    // Exact counts = legacy KV + D1 hit_counters. A D1 quota error throws (never publish a low count).
    const keys = [viewsKey(), totalKey(), humanKey("views"), humanKey("downloads")];
    const c = await readCounters(env, keys);
    next.views = Math.max(c[viewsKey()], 0);
    next.downloads = Math.max(c[totalKey()], 0);
    next.views_human = c[humanKey("views")];
    next.downloads_human = c[humanKey("downloads")];
    // Per-repo breakdown: was rewritten into the whole index on every download; now folded here.
    let breakdown = { breakdown: current.breakdown, by_repo: current.by_repo, by_branch: current.by_branch, by_fork: current.by_fork };
    for (const row of await listD1DimCounters(env, PROJECT)) {
      const [, owner, repo, branch, fork] = row.key.split("|");
      const base = kv ? await readInt(kv, row.key) : 0;
      const total = base + Math.max(0, Number(row.n) || 0);
      breakdown = upsertBreakdown(breakdown.breakdown, { owner, repo, branch, fork }, total);
    }
    Object.assign(next, breakdown);
  }
  // Guard: an empty fresh shelf never replaces a non-empty one. Keep the current index.
  if (wouldWipeIndex(current, next)) return sealPackedIndex(current);
  return writePackedIndex(env, next, { cache, current });
}

export function libraryHealthFields(packed, env) {
  const doc = packed || emptyPackedIndex();
  const counts = packedRecordCounts(doc);
  return {
    role: "standby",
    topology: "tunnel-primary",
    failover_ready: true,
    index_key: LIBRARY_INDEX_KEY,
    index_sha256: doc.index_sha256 || "",
    ts: doc.ts || new Date().toISOString(),
    kv_list_hot_path: false,
    tunnel_origin_configured: !!(env && env.TUNNEL_ORIGIN),
    ...counts,
    note: "Tunnel is primary when a named cloudflared frontend is healthy. This Worker is standby catalog of truth only while token, DNS, Worker, and account still exist. Pull the site, revoke the token, drop the Worker, or kill DNS and cloudflared has nowhere legal to land. Supervisor restart is operator kit, not the public contract. Not a VPN. Not untraceable-origin. Author Aziel Eliab only.",
  };
}

export async function tryTunnelFirst(request, env, { timeoutMs = 800 } = {}) {
  const origin = env && env.TUNNEL_ORIGIN ? String(env.TUNNEL_ORIGIN).trim() : "";
  if (!origin) return null;
  const method = String((request && request.method) || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return null;
  let dest;
  try {
    dest = new URL(request.url);
    const base = new URL(origin);
    dest.protocol = base.protocol;
    dest.host = base.host;
  } catch {
    return null;
  }
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(new Request(dest.toString(), { method, headers: request.headers, signal: ctrl && ctrl.signal }));
    if (res && res.status >= 200 && res.status < 300) return res;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
  return null;
}
