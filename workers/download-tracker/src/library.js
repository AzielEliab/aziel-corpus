import { randomBytes, createHash } from "node:crypto";
import { appendLedger, appendDocumentLedger, ensureLedger } from "./ledger.js";
import { ensureReviewSchema, reviewAndStore, persistPossibilityOnReview, verifyDownloadBytes } from "./review-store.js";
import { preflightIngest, pinFromUpload, appendPoisonLearn } from "./lattice-learn.js";
import { applySuccessionForRecord, maybeRescoreZsolverOnFirstHandPatternBreak, rescoreSuccessionMembers, successionCoverageFor, subjectKey } from "./succession.js";
import { patchTipZsolver, scoreZsolverForRecord } from "./zsolver.js";
import { applyAutoClassification } from "./domain-classify.js";
import { isHumanTag, normalizeTag } from "./visible-tags.js";
import { fileOpensInline, redactIdentityCluster } from "./paper-ux.js";
import { screenIntake } from "./intake-gate.js";

const MAX_BYTES = 25 * 1024 * 1024;
const TEXT_CAP = 200000;
const PUBLIC_AUTHOR = "Aziel Eliab";

function cors() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, MCP-Protocol-Version, mcp-session-id, Authorization, X-Aziel-Operator-Token",
  };
}

export function isOperator(signed) {
  if (!signed) return false;
  return signed.user_id === "master" || signed.role === "superadmin";
}

/** Signed row for operator-token ingest (Aziel Library). Never a public account. */
export function operatorSession() {
  return { user_id: "master", role: "superadmin", username: "operator" };
}

export function libraryFor(signed) {
  return isOperator(signed) ? "aziel" : "corpus";
}

/** Public Corpus writer with no account. Never an Aziel Library session. */
export function guestSession() {
  return { user_id: "anonymous", role: "guest", username: "anonymous" };
}

export function quarantineHiddenFromPublic(status) {
  const q = String(status || "CLEAR").toUpperCase();
  return q === "POISON_SUSPECT" || q === "QUARANTINE" || q === "TOMBSTONE";
}

/** Latest Aziel-shelf record with the exact same subject key (succession, not topical fuzzy). */
export async function findLatestSameSubject(env, { subject, library = "aziel" } = {}) {
  const want = subjectKey(subject);
  if (!want || !env || !env.DB) return null;
  try {
    const rows = (await env.DB.prepare(
      "SELECT record_id, title, subjects, created_utc, library, content_sha256 FROM records WHERE IFNULL(library,'') = ? ORDER BY created_utc DESC LIMIT 80"
    ).bind(library).all()).results || [];
    return rows.find((r) => subjectKey(r.subjects) === want) || null;
  } catch {
    return null;
  }
}

export function safeFilename(name) {
  const base = String(name || "file").split("/").pop().split("\\").pop();
  const cleaned = base.replace(/[^\w.\- ()[\]]+/g, "_").replace(/^\.+/, "").slice(0, 180);
  return cleaned || "file";
}

export function asFile(value) {
  if (!value || typeof value !== "object") return null;
  if (typeof value.arrayBuffer !== "function") return null;
  const size = Number(value.size) || 0;
  const name = String(value.name || "");
  if (size <= 0 && !name) return null;
  if (size <= 0) return null;
  return value;
}

export const SHELF_PAGE_SIZE = 48;

export function parseBrowseParams(url) {
  const sp = url && url.searchParams ? url.searchParams : new URLSearchParams();
  const libRaw = String(sp.get("lib") || "all").trim().toLowerCase() || "all";
  const limitRaw = Number(sp.get("limit"));
  return {
    q: String(sp.get("q") || "").trim(),
    lib: libRaw === "aziel" || libRaw === "corpus" || libRaw === "all" ? libRaw : "all",
    sort: String(sp.get("sort") || "newest").trim() || "newest",
    domain: String(sp.get("domain") || "").trim(),
    subject: String(sp.get("subject") || "").trim(),
    keyword: String(sp.get("keyword") || "").trim(),
    author: String(sp.get("author") || "").trim(),
    offset: Math.max(0, Number(sp.get("offset") || 0) || 0),
    limit: Math.min(Math.max(Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : SHELF_PAGE_SIZE, 1), 300),
  };
}

function metaField(value, max = 400) {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, max);
}

function csvField(value, max = 400) {
  const joined = String(value || "")
    .split(/[,;]+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .join(", ");
  return joined.slice(0, max);
}

function sortClause(sort) {
  const key = String(sort || "newest").toLowerCase();
  if (key === "oldest") return "ORDER BY created_utc ASC";
  if (key === "alpha" || key === "title") return "ORDER BY title COLLATE NOCASE ASC";
  if (key === "author") return "ORDER BY IFNULL(author,'') COLLATE NOCASE ASC, title COLLATE NOCASE ASC";
  if (key === "domain") return "ORDER BY IFNULL(domain,'') COLLATE NOCASE ASC, title COLLATE NOCASE ASC";
  // Bayesian posterior is unranked metadata — never a default shelf sort.
  return "ORDER BY created_utc DESC";
}

export async function searchRecords(env, { q, library, sort, author, domain, subject, keyword, limit, offset, includeQuarantine } = {}) {
  if (!env || !env.DB) return [];
  try { await ensureLedger(env); } catch { /* schema */ }
  try { await ensureReviewSchema(env); } catch { /* schema */ }
  const lim = Math.min(Math.max(Number(limit) || 300, 1), 500);
  const off = Math.max(Number(offset) || 0, 0);
  const query = String(q || "").trim();
  const lib = String(library || "all").toLowerCase();
  let sql =
    "SELECT record_id, title, substr(body,1,280) AS snippet, created_by, created_utc, library, filename, content_type, object_key, byte_size, author, domain, subjects, keywords, content_sha256, quarantine_status, triad_combined, json_extract(review_json, '$.triad.triad_input') AS triad_input, zsolver_score, zsolver_status, zsolver_json, chain_tip, chain_sequence FROM records";
  const where = [];
  const binds = [];
  if (query) {
    const like = "%" + query + "%";
    where.push(
      "(title LIKE ? OR body LIKE ? OR IFNULL(filename,'') LIKE ? OR IFNULL(author,'') LIKE ? OR IFNULL(domain,'') LIKE ? OR IFNULL(subjects,'') LIKE ? OR IFNULL(keywords,'') LIKE ?)"
    );
    binds.push(like, like, like, like, like, like, like);
  }
  if (lib === "aziel" || lib === "corpus") {
    where.push("library = ?");
    binds.push(lib);
  }
  // Oldest identical-SHA copies stay in D1/receipts but leave the public shelf.
  where.push("IFNULL(shelf_hidden,0) = 0");
  if (!includeQuarantine) {
    where.push("UPPER(IFNULL(quarantine_status,'CLEAR')) NOT IN ('POISON_SUSPECT','QUARANTINE','TOMBSTONE')");
  }
  const authorFilter = String(author || "").trim();
  if (authorFilter) {
    where.push("IFNULL(author,'') LIKE ?");
    binds.push("%" + authorFilter + "%");
  }
  const domainFilter = String(domain || "").trim();
  if (domainFilter) {
    where.push("IFNULL(domain,'') LIKE ?");
    binds.push("%" + domainFilter + "%");
  }
  const subjectFilter = String(subject || "").trim();
  if (subjectFilter) {
    where.push("IFNULL(subjects,'') LIKE ?");
    binds.push("%" + subjectFilter + "%");
  }
  const keywordFilter = String(keyword || "").trim();
  if (keywordFilter) {
    where.push("IFNULL(keywords,'') LIKE ?");
    binds.push("%" + keywordFilter + "%");
  }
  if (where.length) sql += " WHERE " + where.join(" AND ");
  sql += " " + sortClause(sort) + " LIMIT ? OFFSET ?";
  binds.push(lim, off);
  try {
    return (await env.DB.prepare(sql).bind(...binds).all()).results || [];
  } catch {
    let fallback = sql
      .replace(", json_extract(review_json, '$.triad.triad_input') AS triad_input", "")
      .replace(", zsolver_score, zsolver_status, zsolver_json", "")
      .replace(", zsolver_score, zsolver_status", "");
    try {
      return (await env.DB.prepare(fallback).bind(...binds).all()).results || [];
    } catch {
      fallback = fallback.replace(" AND UPPER(IFNULL(quarantine_status,'CLEAR')) NOT IN ('POISON_SUSPECT','QUARANTINE','TOMBSTONE')", "");
      try {
        return (await env.DB.prepare(fallback).bind(...binds).all()).results || [];
      } catch {
        return [];
      }
    }
  }
}

function recordTimeMs(row) {
  const ms = Date.parse(String((row && row.created_utc) || ""));
  return Number.isFinite(ms) ? ms : 0;
}

/** Prefer Aziel Library over Corpus, then newest created_utc, then record_id. */
export function preferredShelfRow(a, b) {
  const la = String((a && a.library) || "").toLowerCase() === "aziel" ? 1 : 0;
  const lb = String((b && b.library) || "").toLowerCase() === "aziel" ? 1 : 0;
  if (la !== lb) return la > lb ? a : b;
  const ta = recordTimeMs(a);
  const tb = recordTimeMs(b);
  if (ta !== tb) return ta > tb ? a : b;
  return String((a && a.record_id) || "") >= String((b && b.record_id) || "") ? a : b;
}

/** Hide duplicate public shelf rows by content SHA; keep preferred copy. */
export function dedupeShelfRows(rows) {
  const bySha = new Map();
  const noSha = [];
  for (const r of rows || []) {
    const sha = String(r.content_sha256 || "").trim().toLowerCase();
    if (!sha) {
      noSha.push(r);
      continue;
    }
    const prev = bySha.get(sha);
    bySha.set(sha, prev ? preferredShelfRow(prev, r) : r);
  }
  const keepers = new Set([...bySha.values(), ...noSha].map((r) => r && r.record_id).filter(Boolean));
  // Preserve caller sort order among keepers.
  return (rows || []).filter((r) => keepers.has(r.record_id));
}

function countTokens(rows, getter, cap) {
  const map = new Map();
  for (const r of rows || []) {
    const parts = String(getter(r) || "").split(/[,;]+/);
    for (const part of parts) {
      const token = part.trim();
      if (!isHumanTag(token)) continue;
      const label = normalizeTag(token);
      const key = label.toLowerCase();
      const cur = map.get(key) || { label, n: 0 };
      cur.n += 1;
      map.set(key, cur);
    }
  }
  return [...map.values()].sort((a, b) => b.n - a.n || a.label.localeCompare(b.label)).slice(0, cap);
}

export async function patternClusters(env, { limit = 400 } = {}) {
  const rows = dedupeShelfRows(await searchRecords(env, { library: "all", sort: "newest", limit: Math.min(Math.max(Number(limit) || 400, 1), 500) }));
  const domains = countTokens(rows, (r) => r.domain, 24);
  const subjects = countTokens(rows, (r) => r.subjects, 24);
  const keywords = countTokens(rows, (r) => r.keywords, 24);
  const pairs = new Map();
  for (const r of rows) {
    const ds = String(r.domain || "").split(/[,;]+/).map((s) => s.trim()).filter((s) => isHumanTag(s)).map((s) => normalizeTag(s));
    const ss = String(r.subjects || "").split(/[,;]+/).map((s) => s.trim()).filter((s) => isHumanTag(s)).map((s) => normalizeTag(s));
    for (const d of ds) {
      for (const s of ss) {
        const key = d.toLowerCase() + "\0" + s.toLowerCase();
        const cur = pairs.get(key) || { domain: d, subject: s, n: 0 };
        cur.n += 1;
        pairs.set(key, cur);
      }
    }
  }
  const crosses = [...pairs.values()].sort((a, b) => b.n - a.n || a.domain.localeCompare(b.domain)).slice(0, 24);
  return { total: rows.length, domains, subjects, keywords, crosses };
}

function collectTokens(values, cap) {
  const seen = new Map();
  for (const raw of values) {
    const parts = String(raw || "").split(/[,;]+/);
    for (const part of parts) {
      const token = part.trim();
      if (!isHumanTag(token)) continue;
      const label = normalizeTag(token);
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.set(key, label);
      if (seen.size >= cap) return [...seen.values()];
    }
  }
  return [...seen.values()];
}

/** Same facet shape as listFacets, from rows already in hand (packed shelf snapshot). No D1. */
export function facetsFromRows(rows) {
  const list = Array.isArray(rows) ? rows.slice(0, 400) : [];
  return {
    domains: collectTokens(list.map((r) => r.domain), 24),
    subjects: collectTokens(list.map((r) => r.subjects), 24),
    keywords: collectTokens(list.map((r) => r.keywords), 24),
    authors: collectTokens(list.map((r) => r.author), 24),
  };
}

export async function listFacets(env, { library } = {}) {
  const empty = { domains: [], subjects: [], keywords: [], authors: [] };
  if (!env || !env.DB) return empty;
  const lib = String(library || "all").toLowerCase();
  let sql = "SELECT author, domain, subjects, keywords FROM records";
  const binds = [];
  const where = ["IFNULL(shelf_hidden,0) = 0", "UPPER(IFNULL(quarantine_status,'CLEAR')) NOT IN ('POISON_SUSPECT','QUARANTINE','TOMBSTONE')"];
  if (lib === "aziel" || lib === "corpus") {
    where.push("library = ?");
    binds.push(lib);
  }
  sql += " WHERE " + where.join(" AND ");
  sql += " ORDER BY created_utc DESC LIMIT 400";
  const rows = (await env.DB.prepare(sql).bind(...binds).all()).results || [];
  return {
    domains: collectTokens(rows.map((r) => r.domain), 24),
    subjects: collectTokens(rows.map((r) => r.subjects), 24),
    keywords: collectTokens(rows.map((r) => r.keywords), 24),
    authors: collectTokens(rows.map((r) => r.author), 24),
  };
}

function isR2(store) {
  return !!(store && typeof store.head === "function");
}

/** Exact bytes that object storage and GET /file must share. Never a normalized string. */
export function asUint8(bytes) {
  if (bytes instanceof Uint8Array) return bytes;
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (typeof bytes === "string") return new TextEncoder().encode(bytes);
  if (bytes == null) return new Uint8Array(0);
  return new Uint8Array(bytes);
}

/** Canonical content_sha256: SHA-256 of the exact Uint8Array written to FILES and returned by GET /file. */
export function digestBytes(bytes) {
  return createHash("sha256").update(asUint8(bytes)).digest("hex");
}

export function hashMismatchError(live, stored) {
  const err = new Error("content_sha256 does not match served file bytes");
  err.status = 422;
  err.live_sha256 = live;
  err.stored_sha256 = stored || null;
  return err;
}

export function assertServedHash(bytes, digest) {
  const live = digestBytes(bytes);
  const want = String(digest || "").trim().toLowerCase();
  if (!want || live !== want) throw hashMismatchError(live, want);
  return live;
}

/** Re-read object storage and refuse if those bytes are not the advertised hash. */
export async function verifyStoredObject(env, key, digest) {
  if (!key) throw hashMismatchError("", digest);
  const obj = await getObject(env, key);
  if (!obj) throw hashMismatchError("", digest);
  const bytes = await readObjectBytes(obj);
  if (!bytes) throw hashMismatchError("", digest);
  return assertServedHash(bytes, digest);
}

/**
 * Bytes GET /file will return for this row: R2/KV object when object_key is set,
 * otherwise UTF-8 of the stored body (legacy text-only). Never metadata excerpts.
 */
export async function loadServedFileBytes(env, row) {
  if (!row) return null;
  if (row.object_key) {
    if (!env || !env.FILES) return null;
    const obj = await getObject(env, row.object_key);
    if (!obj) return null;
    const bytes = await readObjectBytes(obj);
    return bytes ? asUint8(bytes) : null;
  }
  const text = String(row.body || row.title || row.record_id || "");
  return new TextEncoder().encode(text);
}

export function normalizeContentHash(value) {
  let h = String(value || "").trim().toLowerCase();
  if (h.startsWith("0x")) h = h.slice(2);
  h = h.replace(/[-\s]/g, "");
  if (!/^[0-9a-f]{64}$/.test(h)) return "";
  return h;
}

export async function findRecordByHash(env, digest) {
  const h = normalizeContentHash(digest);
  if (!h || !env || !env.DB) return null;
  try {
    return await env.DB.prepare(
      "SELECT record_id, object_key, content_sha256, library FROM records WHERE lower(content_sha256)=? ORDER BY CASE WHEN object_key IS NOT NULL AND object_key != '' THEN 0 ELSE 1 END, created_utc ASC LIMIT 1"
    ).bind(h).first();
  } catch {
    try {
      return await env.DB.prepare(
        "SELECT record_id, object_key, content_sha256 FROM records WHERE lower(content_sha256)=? ORDER BY created_utc ASC LIMIT 1"
      ).bind(h).first();
    } catch {
      return null;
    }
  }
}

export async function serveFileByHash(env, digest) {
  const row = await findRecordByHash(env, digest);
  if (!row) return jsonErr("not found", 404);
  return serveFile(env, row.record_id);
}

export async function objectExists(env, key) {
  const store = env && env.FILES;
  if (!store || !key) return false;
  try {
    if (isR2(store)) {
      const h = await store.head(key);
      return !!h;
    }
    const res = await store.getWithMetadata(key);
    return !!(res && res.value != null);
  } catch {
    return false;
  }
}

export async function putObject(env, key, bytes, contentType) {
  const store = env && env.FILES;
  if (!store) {
    const err = new Error("file storage is not available");
    err.status = 503;
    throw err;
  }
  if (await objectExists(env, key)) {
    const err = new Error("object key already stored (immutable originals)");
    err.status = 409;
    throw err;
  }
  if (isR2(store)) {
    await store.put(key, bytes, { httpMetadata: { contentType } });
    return;
  }
  await store.put(key, bytes, { metadata: { contentType } });
}


/** Read bytes from an R2 object or our KV getObject wrapper. */
export async function readObjectBytes(obj) {
  if (!obj) return null;
  try {
    if (typeof obj.arrayBuffer === "function") {
      const ab = await obj.arrayBuffer();
      if (ab) return ab;
    }
  } catch { /* fall through */ }
  const b = obj.body;
  if (b == null) return null;
  try {
    if (typeof b.arrayBuffer === "function") return await b.arrayBuffer();
  } catch { /* ReadableStream has no .arrayBuffer */ }
  try {
    return await new Response(b).arrayBuffer();
  } catch { /* */ }
  if (typeof b === "string") return new TextEncoder().encode(b);
  if (b instanceof ArrayBuffer) return b;
  if (ArrayBuffer.isView(b)) return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  return null;
}

export async function getObject(env, key) {
  const store = env && env.FILES;
  if (!store) return null;
  if (isR2(store)) return store.get(key);
  // Prefer arrayBuffer so PDF/binary downloads never depend on stream.arrayBuffer().
  try {
    const res = await store.getWithMetadata(key, { type: "arrayBuffer" });
    if (res && res.value != null) {
      const value = res.value;
      const ct = (res.metadata && res.metadata.contentType) || "application/octet-stream";
      return {
        arrayBuffer: async () => value,
        body: value,
        httpMetadata: { contentType: ct },
      };
    }
  } catch { /* fall back to stream */ }
  const res = await store.getWithMetadata(key, { type: "stream" });
  if (!res || res.value == null) return null;
  const stream = res.value;
  const ct = (res.metadata && res.metadata.contentType) || "application/octet-stream";
  return {
    body: stream,
    arrayBuffer: async () => new Response(stream).arrayBuffer(),
    httpMetadata: { contentType: ct },
  };
}

function looksText(filename, contentType) {
  const ct = String(contentType || "").toLowerCase();
  const name = String(filename || "").toLowerCase();
  if (ct.startsWith("text/")) return true;
  if (ct.includes("json") || ct.includes("xml") || ct.includes("javascript") || ct.includes("markdown")) return true;
  return /\.(txt|md|markdown|json|csv|tsv|html|htm|xml|yml|yaml|log)$/i.test(name);
}

export async function ingestRecord(env, args) {
  const signed = (args && args.signed) || guestSession();
  const title = args && args.title;
  const body = args && args.body;
  const file = args && args.file;
  const author = args && args.author;
  const domain = args && args.domain;
  const subjects = args && args.subjects;
  const keywords = args && args.keywords;
  const supersedes = args && args.supersedes;
  const supersededBy = args && (args.superseded_by || args.supersededBy);
  const library = libraryFor(signed);
  if (library === "aziel" && !isOperator(signed)) {
    const err = new Error("Aziel Library upload is operator-only");
    err.status = 403;
    throw err;
  }
  if ((signed.role === "guest" || signed.user_id === "anonymous") && !String(title || "").trim()) {
    const err = new Error("Title is required.");
    err.status = 400;
    throw err;
  }
  // CORPUS-INTAKE-SAFETY-1.0: screen BEFORE any write, store or chain. Throws on refusal.
  const intake = (args && args.intake) || {};
  await screenIntake(env, {
    door: intake.door || "ingestRecord",
    ip: intake.ip || null,
    submitter: intake.submitter || null,
    // Same request, already screened once (e.g. OCR pre-screen): still fully checked, counted once.
    followup: intake.followup || null,
    signed,
    operator: isOperator(signed),
    title,
    body,
    file: asFile(file),
    texts: [author, domain, subjects, keywords].map((v) => (Array.isArray(v) ? v.join(", ") : v)),
  });
  await ensureLedger(env);
  try { await ensureReviewSchema(env); } catch { /* schema */ }
  let ocrHint = null;
  const id = "AZDOC-" + randomBytes(6).toString("hex").toUpperCase();
  const createdUtc = new Date().toISOString();
  const who = isOperator(signed) ? "operator" : signed.username || "anonymous";
  const notes = String(body || "").trim();
  let filename = null;
  let contentType = null;
  let objectKey = null;
  let byteSize = null;
  let searchBody = notes;
  let contentSha = null;
  let duplicateOf = null;
  let fileBytes = null;
  let ingestRedacted = false;
  const f = asFile(file);
  let domainIn = csvField(domain);
  let subjectsIn = csvField(subjects);
  const keywordsIn = csvField(keywords);
  let biblioAuthor = metaField(author);
  if (isOperator(signed)) {
    if (!biblioAuthor) biblioAuthor = PUBLIC_AUTHOR;
  } else if (!biblioAuthor) {
    biblioAuthor = String(signed.username || who || "").trim();
  }
  if (f) {
    if (f.size > MAX_BYTES) {
      const err = new Error("file too large (25MB max)");
      err.status = 400;
      throw err;
    }
    filename = safeFilename(f.name);
    contentType = f.type || "application/octet-stream";
    const bytes = asUint8(await f.arrayBuffer());
    fileBytes = bytes;
    byteSize = bytes.byteLength;
    contentSha = digestBytes(bytes);
    if (looksText(filename, contentType)) {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes).slice(0, TEXT_CAP);
      const fileRed = redactIdentityCluster(text);
      const notesRed = redactIdentityCluster(notes);
      searchBody = [notesRed.text, fileRed.text].filter(Boolean).join("\n\n");
      if (notesRed.redacted) ingestRedacted = true;
      if (fileRed.redacted) {
        fileBytes = new TextEncoder().encode(fileRed.text);
        byteSize = fileBytes.byteLength;
        contentSha = digestBytes(fileBytes);
        ingestRedacted = true;
      }
    } else {
      const notesRed = redactIdentityCluster([notes, filename].filter(Boolean).join("\n"));
      searchBody = notesRed.text;
      if (notesRed.redacted) ingestRedacted = true;
    }
    let existing = null;
    try {
      existing = await env.DB.prepare("SELECT record_id, object_key FROM records WHERE content_sha256=? AND object_key IS NOT NULL LIMIT 1").bind(contentSha).first();
    } catch { existing = null; }
    if (existing && existing.object_key && ingestRedacted) {
      try {
        await verifyStoredObject(env, existing.object_key, contentSha);
        return {
          id: existing.record_id,
          library,
          duplicate: true,
          redacted: true,
          content_sha256: contentSha,
          object_key: existing.object_key,
          title: String(title || filename || existing.record_id),
          metadata_url: "/record/" + existing.record_id + "/metadata.json",
        };
      } catch {
        existing = null;
      }
    }
    if (existing && existing.object_key) {
      try {
        await verifyStoredObject(env, existing.object_key, contentSha);
        objectKey = existing.object_key;
        duplicateOf = existing.record_id;
      } catch {
        existing = null;
      }
    }
    // The R2 put happens only after the poison preflight below (CORPUS-INTAKE-SAFETY-1.0 §7).
    if (!args.skipOcrHint && String(contentType).toLowerCase().startsWith("image/")) {
      ocrHint = { bytes, contentType };
    }
  }
  let finalTitle = String(title || "").trim();
  if (!finalTitle) finalTitle = filename || id;
  const titleRed = redactIdentityCluster(finalTitle);
  if (titleRed.redacted) {
    finalTitle = titleRed.text;
    ingestRedacted = true;
  }
  const indexedRed = redactIdentityCluster(searchBody || notes);
  if (indexedRed.redacted) {
    searchBody = indexedRed.text;
    ingestRedacted = true;
  }
  if (!finalTitle) {
    const err = new Error("title or file required");
    err.status = 400;
    throw err;
  }
  // Front-door auto domain classification when domain/subjects empty or weak.
  try {
    const auto = applyAutoClassification({
      title: finalTitle,
      body: searchBody || notes,
      domain: domainIn,
      subjects: subjectsIn,
      keywords: keywordsIn,
      filename,
      author: biblioAuthor,
    });
    if (auto && auto.auto) {
      domainIn = csvField(auto.domain) || domainIn;
      subjectsIn = csvField(auto.subjects) || subjectsIn;
    }
  } catch { /* classification optional */ }
  const metaBits = [biblioAuthor, domainIn, subjectsIn, keywordsIn].filter(Boolean);
  if (metaBits.length) {
    searchBody = [searchBody, metaBits.join("\n")].filter(Boolean).join("\n\n");
  }
  const afterMeta = redactIdentityCluster(searchBody || "");
  if (afterMeta.redacted) {
    searchBody = afterMeta.text;
    ingestRedacted = true;
  }
  // Text-only: hash the exact final body that is inserted and served. Never title-only
  // when author/domain/subjects were appended (AZDOC-697F4E1D8C34 / AZDOC-498664EBE53C).
  if (!f) {
    const servedText = searchBody || finalTitle || id;
    searchBody = servedText;
    const textBytes = new TextEncoder().encode(servedText);
    fileBytes = textBytes;
    byteSize = textBytes.byteLength;
    contentSha = digestBytes(textBytes);
    filename = filename || safeFilename(finalTitle + ".txt");
    contentType = contentType || "text/plain; charset=utf-8";
    if (ingestRedacted) {
      let existingText = null;
      try {
        existingText = await env.DB.prepare("SELECT record_id, object_key FROM records WHERE content_sha256=? AND object_key IS NOT NULL LIMIT 1").bind(contentSha).first();
      } catch { existingText = null; }
      if (existingText && existingText.object_key) {
        try {
          await verifyStoredObject(env, existingText.object_key, contentSha);
          return {
            id: existingText.record_id,
            library,
            duplicate: true,
            redacted: true,
            content_sha256: contentSha,
            object_key: existingText.object_key,
            title: finalTitle,
            metadata_url: "/record/" + existingText.record_id + "/metadata.json",
          };
        } catch { /* store a new copy */ }
      }
    }
  }
  // CORPUS-INTAKE-SAFETY-1.0 §7: the poison preflight runs BEFORE any R2 put and
  // fails closed. If it cannot run, nothing is stored and the item is refused, so a
  // POISON_LEARNED refusal's body_retained:false is literally true.
  let preflight = null;
  try {
    preflight = await preflightIngest(env, {
      title: finalTitle,
      body: searchBody || notes,
      filename,
      sha256: contentSha,
      library,
      bytes: fileBytes,
    }, { strict: true });
  } catch {
    const err = new Error("ingest preflight unavailable; nothing was stored or chained");
    err.status = 503;
    err.receipt = { ok: false, refuse: "PREFLIGHT_UNAVAILABLE", content_sha256: contentSha, stored: false, chained: false, body_retained: false };
    throw err;
  }
  if (!preflight || typeof preflight !== "object") {
    const err = new Error("ingest preflight returned nothing; nothing was stored or chained");
    err.status = 503;
    err.receipt = { ok: false, refuse: "PREFLIGHT_UNAVAILABLE", content_sha256: contentSha, stored: false, chained: false, body_retained: false };
    throw err;
  }
  if (preflight && preflight.refuse === "POISON_LEARNED") {
    let receipt = null;
    try {
      receipt = await appendPoisonLearn(env, {
        sha256: contentSha,
        title: finalTitle,
        filename,
        markers: (preflight.poison && preflight.poison.markers) || [],
        extra: { reason: "learned_repeat", body_retained: false },
      });
    } catch { receipt = { feature_id: preflight.features && preflight.features.feature_id }; }
    const err = new Error("poison refused — learned feature match; body not stored");
    err.status = 422;
    err.receipt = {
      ok: false,
      refuse: "POISON_LEARNED",
      content_sha256: contentSha,
      feature_id: receipt && receipt.feature_id,
      body_retained: false,
      law: "adaptive learning via hashchain lattice for recollection and reasoning",
    };
    throw err;
  }
  // Preflight passed: only now does anything reach R2.
  if (f && !objectKey) {
    objectKey = library + "/" + id + "/" + filename;
    await putObject(env, objectKey, fileBytes, contentType);
    await verifyStoredObject(env, objectKey, contentSha);
  } else if (!f && env && env.FILES) {
    objectKey = library + "/" + id + "/" + filename;
    await putObject(env, objectKey, fileBytes, contentType);
    await verifyStoredObject(env, objectKey, contentSha);
  }
  const servedBytes = f
    ? asUint8(fileBytes)
    : new TextEncoder().encode(searchBody || notes || finalTitle || id);
  const liveSha = digestBytes(servedBytes);
  if (!contentSha || contentSha !== liveSha) throw hashMismatchError(liveSha, contentSha);
  if (objectKey) {
    await verifyStoredObject(env, objectKey, liveSha);
  }
  contentSha = liveSha;
  byteSize = servedBytes.byteLength;
  await env.DB.prepare(
    "INSERT INTO records(record_id,title,body,created_by,created_utc,library,filename,content_type,object_key,byte_size,author,domain,subjects,keywords,content_sha256) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
  ).bind(
    id, finalTitle, searchBody || "", who, createdUtc, library, filename, contentType, objectKey, byteSize, biblioAuthor || null, domainIn || null, subjectsIn || null, keywordsIn || null, contentSha
  ).run();
  if (duplicateOf) {
    await appendLedger(env, "DUPLICATE_SEEN", { record_id: id, existing_record_id: duplicateOf, library, sha256: contentSha, filename, byte_size: byteSize, title: finalTitle, created_by: who });
  }
  const ingestPayload = { record_id: id, library, sha256: contentSha, filename, byte_size: byteSize, title: finalTitle, created_by: who };
  await appendLedger(env, "INGEST", ingestPayload);
  await appendDocumentLedger(env, id, "INGEST", ingestPayload);
  let succession = null;
  let successionCoverage = 0;
  try {
    succession = await applySuccessionForRecord(env, {
      record_id: id,
      title: finalTitle,
      subjects: subjectsIn,
      domain: domainIn,
      keywords: keywordsIn,
      body: searchBody || notes,
      created_utc: createdUtc,
      content_sha256: contentSha,
      library,
    }, { supersedes, superseded_by: supersededBy });
    successionCoverage = await successionCoverageFor(env, id);
  } catch {
    succession = null;
    successionCoverage = 0;
  }
  let reviewBundle = null;
  try {
    reviewBundle = await reviewAndStore(env, {
      recordId: id,
      library,
      title: finalTitle,
      body: searchBody || notes,
      filename,
      contentType,
      sha256: contentSha,
      author: biblioAuthor,
      bytes: fileBytes,
      createdBy: who,
      event: "verified_ingest",
      coverage: successionCoverage,
      domain: domainIn,
      subjects: subjectsIn,
      keywords: keywordsIn,
    });
    try { await rescoreSuccessionMembers(env, id, { skip: id }); } catch { /* peers optional */ }
  } catch {
    reviewBundle = null;
  }
  let zsolver = null;
  try {
    zsolver = await scoreZsolverForRecord(env, {
      record_id: id,
      title: finalTitle,
      body: searchBody || notes,
      filename,
      subjects: subjectsIn,
      keywords: keywordsIn,
      domain: domainIn,
    });
    try { await patchTipZsolver(env, id, zsolver); } catch { /* tip */ }
  } catch { zsolver = null; }
  try {
    await maybeRescoreZsolverOnFirstHandPatternBreak(env, {
      record_id: id,
      title: finalTitle,
      body: searchBody || notes,
      filename,
      subjects: subjectsIn,
      keywords: keywordsIn,
      zsolver_json: zsolver ? JSON.stringify(zsolver) : null,
    }, succession && succession.cite);
  } catch { /* first-hand pattern-break rescore optional */ }
  let paperUx = null;
  try {
    const { readPackedIndex } = await import("./library-index.js");
    const { stampPermalinks } = await import("./paper-ux.js");
    const packed = await readPackedIndex(env);
    const prior = ((packed && packed.records) || []).filter((r) => String(r.record_id || "") !== id);
    const catalog = stampPermalinks(prior).map((r) => ({ ...r, permalink_locked: true }));
    const stamped = stampPermalinks([...catalog, {
      record_id: id,
      title: finalTitle,
      library,
      created_utc: createdUtc,
      author: biblioAuthor,
      domain: domainIn,
      subjects: subjectsIn,
      keywords: keywordsIn,
      content_sha256: contentSha,
      chain_tip: reviewBundle && reviewBundle.tip && reviewBundle.tip.ledger_entry_hash,
    }]);
    paperUx = stamped.find((r) => r.record_id === id) || null;
  } catch { paperUx = null; }
  let discovery = null;
  try {
    const { persistRecordDiscoveryMetadata } = await import("./record-metadata.js");
    discovery = await persistRecordDiscoveryMetadata(env, {
      record_id: id,
      title: finalTitle,
      body: searchBody || notes,
      author: biblioAuthor,
      domain: domainIn,
      subjects: subjectsIn,
      keywords: keywordsIn,
      library,
      filename,
      content_type: contentType,
      content_sha256: contentSha,
      created_utc: createdUtc,
      lattice_tip: reviewBundle && reviewBundle.tip,
      chain_tip: reviewBundle && reviewBundle.tip && reviewBundle.tip.ledger_entry_hash,
      permalink: paperUx && paperUx.permalink,
      permalink_slug: paperUx && paperUx.permalink_slug,
      permalink_shelf: library === "aziel" ? "aziellibrary" : "azielcorpus/usersubmitted",
    });
  } catch { discovery = null; }
  let pin = null;
  try {
    pin = await pinFromUpload(env, {
      recordId: id,
      structure: reviewBundle && reviewBundle.structure,
      poison: reviewBundle && reviewBundle.review && reviewBundle.review.poison,
      sha256: contentSha,
      library,
    });
    if (pin && pin.possibility && reviewBundle && reviewBundle.review) {
      reviewBundle.review = await persistPossibilityOnReview(env, id, pin.possibility, reviewBundle.review);
    }
  } catch { pin = null; }
  try {
    const { noteIngestedRecord } = await import("./library-index.js");
    await noteIngestedRecord(env, {
      record_id: id,
      title: finalTitle,
      author: biblioAuthor,
      library,
      content_sha256: contentSha,
      created_utc: createdUtc,
      domain: domainIn,
      subjects: subjectsIn,
      keywords: keywordsIn,
      filename,
      chain_tip: reviewBundle && reviewBundle.tip && reviewBundle.tip.ledger_entry_hash,
      permalink_slug: paperUx && paperUx.permalink_slug,
      permalink_locked: !!(paperUx && paperUx.permalink_slug),
      triad_combined: reviewBundle && reviewBundle.review && reviewBundle.review.triad
        && reviewBundle.review.triad.triad_input === "document_text"
        ? reviewBundle.review.triad.combined
        : null,
      triad_input: reviewBundle && reviewBundle.review && reviewBundle.review.triad
        ? reviewBundle.review.triad.triad_input
        : null,
      zsolver_json: zsolver ? JSON.stringify(zsolver) : null,
    });
  } catch { /* packed index is a catalog copy; the D1 row is already the record */ }
  return {
    id,
    library,
    title: finalTitle,
    object_key: objectKey,
    author: biblioAuthor,
    domain: domainIn,
    subjects: subjectsIn,
    keywords: keywordsIn,
    ocrHint,
    extractText: searchBody,
    content_sha256: contentSha,
    signed,
    quarantine_status: reviewBundle && reviewBundle.quarantine_status,
    review: reviewBundle && reviewBundle.review,
    lattice_tip: reviewBundle && reviewBundle.tip,
    succession: succession && succession.cite,
    zsolver,
    pin,
    possibility: pin && pin.possibility,
    metadata_url: "/record/" + id + "/metadata.json",
    llms_url: "/record/" + id + "/llms.txt",
    cite_url: "/record/" + id + "/cite.json",
    permalink: paperUx && paperUx.permalink,
    permalink_slug: paperUx && paperUx.permalink_slug,
    chain_tip: reviewBundle && reviewBundle.tip && reviewBundle.tip.ledger_entry_hash,
    json_record_id: discovery && discovery.json_record_id,
    discovery,
  };
}


/** When the stored type is missing or octet-stream, label bytes the browser can paint. */
function sniffedViewType(contentType, filename, bytes) {
  const mime = String(contentType || "").toLowerCase().split(";")[0].trim();
  if (mime && mime !== "application/octet-stream") return contentType;
  const u8 = asUint8(bytes || new Uint8Array());
  const ascii = (n) => {
    let s = "";
    const end = Math.min(n, u8.length);
    for (let i = 0; i < end; i++) s += String.fromCharCode(u8[i]);
    return s;
  };
  if (u8.length >= 5 && ascii(5) === "%PDF-") return "application/pdf";
  if (u8.length >= 8 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) return "image/png";
  if (u8.length >= 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return "image/jpeg";
  if (u8.length >= 6 && (ascii(6) === "GIF87a" || ascii(6) === "GIF89a")) return "image/gif";
  if (u8.length >= 12 && ascii(4) === "RIFF" && ascii(12).slice(8, 12) === "WEBP") return "image/webp";
  const ext = String(filename || "").toLowerCase().split(".").pop();
  const byExt = {
    pdf: null,
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    avif: "image/avif",
    bmp: "image/bmp",
    ico: "image/x-icon",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    ogg: "audio/ogg",
    oga: "audio/ogg",
    m4a: "audio/mp4",
    flac: "audio/flac",
    aac: "audio/aac",
    opus: "audio/opus",
    weba: "audio/webm",
    mp4: "video/mp4",
    webm: "video/webm",
    ogv: "video/ogg",
    mov: "video/quicktime",
    m4v: "video/mp4",
    html: "text/html; charset=utf-8",
    htm: "text/html; charset=utf-8",
    xhtml: "application/xhtml+xml",
  };
  if (ext && Object.prototype.hasOwnProperty.call(byExt, ext) && byExt[ext]) return byExt[ext];
  return contentType || "application/octet-stream";
}

export async function serveFile(env, recordId) {
  const id = String(recordId || "").trim();
  if (!id || !env || !env.DB) {
    return jsonErr("not found", 404);
  }
  let row;
  try {
    row = await env.DB.prepare(
      "SELECT record_id, title, body, filename, content_type, object_key, byte_size, library, author, content_sha256, quarantine_status, triad_combined FROM records WHERE record_id=?"
    ).bind(id).first();
  } catch {
    row = await env.DB.prepare(
      "SELECT record_id, title, body, filename, content_type, object_key, byte_size, library, author, content_sha256 FROM records WHERE record_id=?"
    ).bind(id).first();
  }
  if (!row) return jsonErr("not found", 404);
  let bytes = null;
  let obj = null;
  if (row.object_key) {
    if (!env.FILES) return jsonErr("files binding missing", 500);
    obj = await getObject(env, row.object_key);
    if (obj) bytes = await readObjectBytes(obj);
    if (!bytes) return jsonErr("stored file unreadable", 500);
  }
  if (!bytes) {
    // Legacy text-only (no object_key): serve stored body bytes, never a normalized excerpt.
    const text = String(row.body || row.title || row.record_id);
    bytes = new TextEncoder().encode(text);
  }
  bytes = asUint8(bytes);
  const liveSha = digestBytes(bytes);
  const storedSha = normalizeContentHash(row.content_sha256);
  const storedType = row.object_key
    ? (row.content_type || (obj && obj.httpMetadata && obj.httpMetadata.contentType) || "application/octet-stream")
    : "text/plain; charset=utf-8";
  const name = safeFilename(row.filename || (row.object_key ? "file" : (row.title || row.record_id) + ".txt"));
  const ct = sniffedViewType(storedType, name, bytes);
  let verify = null;
  try {
    verify = await verifyDownloadBytes(env, {
      recordId: row.record_id,
      library: row.library,
      filename: name,
      contentType: ct,
      bytes,
      createdBy: "download",
      event: "download_verify",
    });
  } catch { verify = null; }
  try {
    await appendDocumentLedger(env, row.record_id, "DOWNLOAD", {
      record_id: row.record_id,
      library: row.library,
      sha256: liveSha,
      filename: name,
      quarantine_status: (verify && verify.quarantine_status) || row.quarantine_status || "CLEAR",
    });
  } catch { /* document chain */ }
  const q = String((verify && verify.quarantine_status) || row.quarantine_status || "CLEAR").toUpperCase();
  const inline = fileOpensInline(ct, name);
  const headers = new Headers();
  headers.set("Content-Type", ct);
  headers.set("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${name.replaceAll('"', "")}"`);
  const servedMime = String(ct || "").toLowerCase().split(";")[0].trim();
  if (servedMime === "text/html" || servedMime === "application/xhtml+xml" || servedMime === "image/svg+xml") {
    headers.set("Content-Security-Policy", "sandbox");
    headers.set("X-Content-Type-Options", "nosniff");
  }
  headers.set("Cache-Control", "public, max-age=3600");
  headers.set("Content-Length", String(bytes.byteLength || bytes.length));
  headers.set("X-Aziel-SHA256", liveSha);
  if (storedSha && storedSha !== liveSha) headers.set("X-Aziel-Hash-Mismatch", storedSha);
  if (verify && verify.structure) headers.set("X-Aziel-Structure", verify.structure.ok ? "VERIFIED" : "FAILED");
  headers.set("X-Aziel-Quarantine", q);
  const triad = verify && verify.review && verify.review.triad;
  if (triad && triad.combined != null) headers.set("X-Aziel-Triad", String(triad.combined));
  else if (row.triad_combined != null) headers.set("X-Aziel-Triad", String(row.triad_combined));
  headers.set("X-Aziel-Downloadable", "1");
  for (const [k, v] of Object.entries(cors())) headers.set(k, v);
  return new Response(bytes, { status: 200, headers });
}

export async function serveDerived(env, derivedId) {
  const id = String(derivedId || "").trim();
  if (!id || !env || !env.DB) return jsonErr("not found", 404);
  let row = null;
  try {
    row = await env.DB.prepare(
      "SELECT derived_id, record_id, artifact_type, object_key, content_sha256 FROM derived_artifacts WHERE derived_id=?"
    ).bind(id).first();
  } catch {
    row = null;
  }
  if (!row || !row.object_key) return jsonErr("not found", 404);
  if (!env.FILES) return jsonErr("files binding missing", 500);
  const obj = await getObject(env, row.object_key);
  if (!obj) return jsonErr("not found", 404);
  const ct = (obj.httpMetadata && obj.httpMetadata.contentType) || "image/png";
  const name = safeFilename(id + (String(row.artifact_type || "").toLowerCase().includes("overlay") ? ".png" : ".bin"));
  const headers = new Headers();
  headers.set("Content-Type", ct);
  headers.set("Content-Disposition", `inline; filename="${name.replaceAll('"', "")}"`);
  headers.set("Cache-Control", "public, max-age=3600");
  for (const [k, v] of Object.entries(cors())) headers.set(k, v);
  return new Response(obj.body, { status: 200, headers });
}

function jsonErr(error, status) {
  return new Response(JSON.stringify({ error }, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors() },
  });
}
