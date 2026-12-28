/**
 * Persist reviews, quarantine, peer notes, and lattice tips on the hash-chain.
 * Author: Aziel Eliab.
 */
import { randomBytes } from "node:crypto";
import { screenIntake } from "./intake-gate.js";
import { isOperator } from "./library.js";
import { appendLedger, appendDocumentLedger, ensureLedger, hashPayload, isDocumentId } from "./ledger.js";
import { reviewDocument, TRIAD_SCHEMA, publicizeReview, isTriadFrozen, assertTriadV3, unavailableReview } from "./review.js";
import { classifyTriadInput, isPdfDocument } from "./triad-input.js";
import { extractPdfText } from "./ocr.js";
import { verifyBytes, verifyTextRecord, sha256hex } from "./structure.js";
import { latticeAnchorTip } from "./lattice.js";
import { appendPoisonLearn, HASHCHAIN_LEARN_LAW } from "./lattice-learn.js";
import {
  applySuccessionForRecord,
  backfillSuccession,
  ensureSuccessionSchema,
  loadSuccessionCite,
  maybeBackfillSuccession,
  maybeRescoreZsolverOnFirstHandPatternBreak,
  rescoreSuccessionMembers,
  successionCoverageFor,
} from "./succession.js";
import {
  compactZsolverPublic,
  drainZsolverQueue,
  ensureZsolverSchema,
  parseZsolver,
  patchTipZsolver,
  scoreZsolverForRecord,
  zsolverIsLive,
  zsolverIsSettled,
} from "./zsolver.js";
import { HTML_CACHE_PREFIX, cachePutText, htmlCacheUrl, refreshPackedIndex } from "./library-index.js";

const CLCE_LIVE = "https://azclce-download-tracker.vibelock.workers.dev/v1/score";

/** One request must finish inside Worker CPU/time limits. Tip reconcile is cursor-paginated. */
export const SHELF_SYNC_CURSOR_KEY = "shelf_sync_cursor";
export const SHELF_SYNC_DONE_KEY = "shelf_sync_done_utc";
export const SHELF_SYNC_STATS_KEY = "shelf_sync_stats";
export const SHELF_SYNC_CHUNK = 25;
export const SHELF_SYNC_CHUNK_MAX = 50;
export const SHELF_SYNC_MS = 12000;
/** Rebuild HTTP path: tip chunk only. Packed refresh is deferred to waitUntil. */
export const SHELF_REBUILD_MS = 4000;
/** One-shot TRIAD V3 remint of stored papers. Separate from full_backfill so a prior V2 done flag cannot skip the shelf. */
export const RECALIBRATE_V3_CURSOR_KEY = "recalibrate_v3_cursor";
export const RECALIBRATE_V3_DONE_KEY = "recalibrate_v3_done_utc";
export const RECALIBRATE_V3_STATS_KEY = "recalibrate_v3_stats";
export const RECALIBRATE_V3_EVENT = "recalibrate_v3";
/** Single-walker lease. Second concurrent remint (operator or cron) must not advance the cursor. */
export const RECALIBRATE_V3_LOCK_KEY = "recalibrate_v3_lock";
/** Crash/TTL steal window. HTTP/cron chunks are 8–25s; 90s covers isolate kill without a finally. */
export const RECALIBRATE_V3_LOCK_TTL_MS = 90_000;
export const RECALIBRATE_LOCKED = "RECALIBRATE_LOCKED";
/** Same-isolate mutex so Promise.all / waitUntil + scheduled cannot double-claim before D1 confirms. */
const recalibrateIsolateLocks = new WeakMap();

const SCORE_WALK_KEYS = {
  full_backfill: { cursor: "full_backfill_cursor", done: "full_backfill_done_utc", stats: "full_backfill_stats", event: "full_backfill" },
  recalibrate_v3: { cursor: RECALIBRATE_V3_CURSOR_KEY, done: RECALIBRATE_V3_DONE_KEY, stats: RECALIBRATE_V3_STATS_KEY, event: RECALIBRATE_V3_EVENT },
};

export async function ensureReviewSchema(env) {
  if (!env || !env.DB) return;
  await ensureLedger(env);
  for (const col of [
    "quarantine_status TEXT",
    "review_json TEXT",
    "bayesian_posterior REAL",
    "possibility_score REAL",
    "lattice_tip_json TEXT",
    "triad_combined REAL",
    "chain_tip TEXT",
    "chain_sequence INTEGER",
  ]) {
    try { await env.DB.prepare("ALTER TABLE records ADD COLUMN " + col).run(); } catch { /* exists */ }
  }
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS peer_reviews (review_id TEXT PRIMARY KEY, record_id TEXT NOT NULL, stance TEXT NOT NULL, body TEXT NOT NULL, created_by TEXT, created_utc TEXT NOT NULL, entry_hash TEXT)"
  ).run();
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS lattice_tips (tip_id TEXT PRIMARY KEY, record_id TEXT, tip_json TEXT NOT NULL, created_utc TEXT NOT NULL, ledger_entry_hash TEXT)"
  ).run();
  try { await ensureSuccessionSchema(env); } catch { /* succession optional */ }
  try { await ensureZsolverSchema(env); } catch { /* zsolver optional */ }
}

export async function maybeLiveClce(r, d, p) {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 2500);
    const res = await fetch(CLCE_LIVE, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0 AzielDigitalLibrary" },
      body: JSON.stringify({ r, d, p }),
      signal: ac.signal,
    });
    clearTimeout(t);
    if (!res.ok) return null;
    const json = await res.json();
    if (json && typeof json.triple === "number") {
      return {
        engine: "CLCE",
        schema: json.schema || "az-clce.report.v0.2",
        triple: json.triple,
        pairwise: json.pairwise,
        pairwise_avg: json.pairwise_avg,
        plus: json.plus,
        band: json.band,
        primary: json.primary,
        types: json.types || [],
        kid_plain: json.kid_plain,
        advisory: true,
        limitation: json.limitation,
        threshold: json.threshold || 0.7,
        source: "azclce-live",
      };
    }
  } catch {
    /* local port is enough */
  }
  return null;
}

export function structureFromBytes(bytes, meta) {
  if (bytes && (bytes.byteLength || bytes.length)) return verifyBytes(bytes, meta);
  return verifyTextRecord({ title: meta && meta.title, body: meta && meta.body });
}

export function scoringTextForRecord({ title, body, filename, contentType, bytes, author, domain, subjects, keywords } = {}) {
  const pdf = isPdfDocument({ filename, contentType, bytes });
  const raw = bytes instanceof Uint8Array
    ? bytes
    : (bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : (bytes && bytes.byteLength ? new Uint8Array(bytes) : null));
  const bytesLoaded = !!(raw && raw.byteLength);
  const extractedText = pdf && bytesLoaded ? extractPdfText(raw) : "";
  let kind = classifyTriadInput({
    pdf,
    bytesLoaded: pdf ? bytesLoaded : false,
    extractedText,
    title,
    body,
    filename,
    author,
    domain,
    subjects,
    keywords,
    contentType,
  });
  if (!pdf && bytesLoaded && kind.triad_input !== "document_text") {
    const decoded = new TextDecoder("utf-8", { fatal: false }).decode(raw);
    const fromFile = classifyTriadInput({
      pdf: false,
      title,
      body: decoded,
      filename,
      author,
      domain,
      subjects,
      keywords,
    });
    if (fromFile.triad_input === "document_text") kind = fromFile;
  }
  return { ...kind, pdf, bytes: pdf ? (bytesLoaded ? raw : null) : (raw || null) };
}

export async function runReviewBundle({ title, body, filename, contentType, sha256, author, library, bytes, liveClce = false, coverage, domain, subjects, keywords } = {}) {
  const scored = scoringTextForRecord({ title, body, filename, contentType, bytes, author, domain, subjects, keywords });
  const structureBytes = scored.triad_input === "document_text"
    ? (scored.bytes || new TextEncoder().encode(scored.text || ""))
    : (scored.pdf ? scored.bytes : null);
  const structure = structureFromBytes(structureBytes, { filename, contentType });
  if (scored.triad_input !== "document_text") {
    const review = unavailableReview({ library, structure }, scored);
    if (!structure.ok) review.lights = { structure: "FLAG" };
    review.structure = {
      ok: structure.ok,
      files: structure.files,
      errors: structure.errors,
      sha256: structure.sha256,
      byte_size: structure.byte_size,
      kind: structure.kind,
    };
    return { structure, review };
  }
  const hashOk = /^[0-9a-f]{64}$/i.test(String(sha256 || structure.sha256 || ""));
  const pLayer = [title, structure.ok && hashOk ? "structure verified" : "structure failed"].filter(Boolean).join(" ");
  let live = null;
  if (liveClce) live = await maybeLiveClce(title, scored.text || title, pLayer);
  const review = reviewDocument({
    title,
    body: scored.text,
    filename,
    sha256: sha256 || structure.sha256,
    author,
    library,
    structure,
    clce: live,
    coverage,
    domain,
    subjects,
    keywords,
    triad_input_hint: "document_text",
  });
  review.structure = {
    ok: structure.ok,
    files: structure.files,
    errors: structure.errors,
    sha256: structure.sha256,
    byte_size: structure.byte_size,
    kind: structure.kind,
  };
  if (!structure.ok) review.lights.structure = "FLAG";
  return { structure, review };
}

export async function persistReview(env, { recordId, library, sha256, title, createdBy, event, structure, review, zsolver }) {
  await ensureReviewSchema(env);
  if (!review || !review.triad) {
    const err = new Error("TRIAD_V3_REQUIRED: missing triad");
    err.code = "TRIAD_V3_REQUIRED";
    err.status = 422;
    throw err;
  }
  assertTriadV3(review, sha256);
  const when = new Date().toISOString();
  const qStatus = review.quarantine_status || "CLEAR";
  const reviewJson = JSON.stringify(review);
  const posterior = review.bayesian && review.bayesian.posterior != null ? review.bayesian.posterior : null;
  const triad = review.triad || null;
  const combined = triad && triad.combined != null ? triad.combined : null;
  try {
    await env.DB.prepare(
      "UPDATE records SET quarantine_status=?, review_json=?, bayesian_posterior=?, triad_combined=? WHERE record_id=? AND UPPER(IFNULL(quarantine_status,'')) <> 'TOMBSTONE'"
    ).bind(qStatus, reviewJson, posterior, combined, recordId).run();
  } catch {
    try {
      await env.DB.prepare(
        "UPDATE records SET quarantine_status=?, review_json=?, bayesian_posterior=? WHERE record_id=? AND UPPER(IFNULL(quarantine_status,'')) <> 'TOMBSTONE'"
      ).bind(qStatus, reviewJson, posterior, recordId).run();
    } catch { /* schema */ }
  }

  async function chain(action, payload) {
    const global = await appendLedger(env, action, payload);
    if (isDocumentId(recordId)) await appendDocumentLedger(env, recordId, action, payload);
    return global;
  }

  const receipt = await chain("STRUCTURE_VERIFY", {
    record_id: recordId,
    library,
    sha256,
    event,
    ok: !!(structure && structure.ok),
    file_count: Array.isArray(structure && structure.files) ? structure.files.length : 0,
    errors: (structure && structure.errors) || [],
    created_by: createdBy || null,
  });

  await chain("REVIEW_SCORE", {
    record_id: recordId,
    library,
    sha256,
    event,
    spre_pc: review.spre && review.spre.pc,
    clce_triple: review.clce && review.clce.triple,
    plr_status: review.plr && review.plr.status,
    triad_combined: combined,
    triad_raw: triad && triad.triad_raw,
    frozen_to: triad && triad.frozen_to,
    triad_cycle_mean: triad && triad.triad_cycle_mean,
    pairing_count: triad && triad.pairing_count,
    triad_ready: !!(triad && triad.ready),
    bayesian_posterior: posterior,
    possibility: review.possibility && review.possibility.possibility != null ? review.possibility.possibility : null,
    possibility_kind: (review.possibility && review.possibility.kind) || "HEURISTIC",
    unranked: true,
    lights: review.lights,
    created_by: createdBy || null,
    law: HASHCHAIN_LEARN_LAW,
  });

  if (qStatus !== "CLEAR") {
    await chain("POISON_QUARANTINE", {
      record_id: recordId,
      library,
      sha256,
      status: qStatus,
      markers: review.poison && review.poison.markers,
      // New entries only: older POISON_QUARANTINE entries keep their original "immutable" field inside their hashed payload (not rewritten).
      append_only: true,
      never_delete: true,
    });
    try {
      await appendPoisonLearn(env, {
        recordId,
        sha256,
        title,
        markers: (review.poison && review.poison.markers) || [],
      });
    } catch { /* feature receipt optional */ }
  }

  let tip = null;
  let tipEntry = receipt;
  if (structure && structure.ok) {
    tip = latticeAnchorTip({
      record_id: recordId,
      library,
      content_sha256: sha256,
      ledger_entry_hash: receipt.entry_hash,
      structure,
      review,
      event,
      verified_utc: when,
      zsolver: compactZsolverPublic(zsolver),
    });
    tipEntry = await chain("LATTICE_ANCHOR", {
      record_id: recordId,
      library,
      sha256,
      schema: tip.schema,
      kind: tip.kind,
      carrier: tip.carrier,
      tip_sha256: hashPayload(tip),
      triad_combined: combined,
    });
    tip.ledger_entry_hash = tipEntry.entry_hash;
    const tipId = "AZTIP-" + randomBytes(6).toString("hex").toUpperCase();
    try {
      await env.DB.prepare(
        "INSERT INTO lattice_tips(tip_id,record_id,tip_json,created_utc,ledger_entry_hash) VALUES(?,?,?,?,?)"
      ).bind(tipId, recordId, JSON.stringify(tip), when, tipEntry.entry_hash).run();
      await env.DB.prepare("UPDATE records SET lattice_tip_json=? WHERE record_id=?").bind(JSON.stringify(tip), recordId).run();
    } catch { /* schema */ }
  }
  return { receipt, tip, quarantine_status: qStatus, review };
}

export async function reviewAndStore(env, args) {
  const bundle = await runReviewBundle({ ...args, liveClce: args.liveClce !== false, coverage: args.coverage });
  const stored = await persistReview(env, {
    recordId: args.recordId,
    library: args.library,
    sha256: args.sha256 || bundle.structure.sha256,
    title: args.title,
    createdBy: args.createdBy,
    event: args.event || "verified_ingest",
    structure: bundle.structure,
    review: bundle.review,
  });
  return { ...bundle, ...stored };
}

export async function persistPossibilityOnReview(env, recordId, possibility, review) {
  if (!env || !env.DB || !recordId || !possibility) return review || null;
  const next = { ...(review || {}), possibility };
  try {
    await env.DB.prepare(
      "UPDATE records SET review_json=?, possibility_score=? WHERE record_id=?"
    ).bind(JSON.stringify(next), possibility.possibility, recordId).run();
  } catch {
    try {
      await env.DB.prepare("UPDATE records SET review_json=? WHERE record_id=?").bind(JSON.stringify(next), recordId).run();
    } catch { /* schema */ }
  }
  return next;
}

export async function parseReviewJson(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  try { return JSON.parse(raw); } catch { return null; }
}

export async function loadRecordReview(env, row) {
  await ensureReviewSchema(env);
  const id = row && row.record_id;
  const reviewP = parseReviewJson(row && row.review_json);
  const peersP = (async () => {
    if (!id || !env || !env.DB) return [];
    try {
      return (await env.DB.prepare(
        "SELECT review_id, record_id, stance, body, created_by, created_utc, entry_hash FROM peer_reviews WHERE record_id=? ORDER BY created_utc ASC"
      ).bind(id).all()).results || [];
    } catch { return []; }
  })();
  const tipP = (async () => {
    let tip = await parseReviewJson(row && row.lattice_tip_json);
    if (tip || !id || !env || !env.DB) return tip;
    try {
      const trow = await env.DB.prepare(
        "SELECT tip_json FROM lattice_tips WHERE record_id=? ORDER BY created_utc DESC LIMIT 1"
      ).bind(id).first();
      return trow ? await parseReviewJson(trow.tip_json) : null;
    } catch { return null; }
  })();
  const successionP = loadSuccessionCite(env, id).catch(() => null);
  const zsolverP = (async () => {
    let zsolver = parseZsolver(row && row.zsolver_json);
    if (zsolver || !id || !env || !env.DB) return zsolver;
    try {
      const zrow = await env.DB.prepare("SELECT zsolver_json FROM records WHERE record_id=?").bind(id).first();
      return parseZsolver(zrow && zrow.zsolver_json);
    } catch { return null; }
  })();
  const [review, peers, tip, succession, zsolver] = await Promise.all([reviewP, peersP, tipP, successionP, zsolverP]);
  return { review, peers, tip, succession, zsolver, quarantine_status: (row && row.quarantine_status) || (review && review.quarantine_status) || "CLEAR" };
}

export const PEER_REVIEW_MAX_CHARS = 4000;

export async function addPeerReview(env, { recordId, stance, body, signed, intake }) {
  if (!signed) {
    const err = new Error("login required");
    err.status = 401;
    throw err;
  }
  const note = String(body || "").trim();
  if (!note) {
    const err = new Error("review note required");
    err.status = 400;
    throw err;
  }
  const st = String(stance || "note").toLowerCase();
  if (!["endorse", "challenge", "note"].includes(st)) {
    const err = new Error("stance must be endorse, challenge, or note");
    err.status = 400;
    throw err;
  }
  if (note.length > PEER_REVIEW_MAX_CHARS) {
    const err = new Error("review note too long (" + PEER_REVIEW_MAX_CHARS + " characters max)");
    err.status = 413;
    throw err;
  }
  // CORPUS-INTAKE-SAFETY-1.0: PEER_REVIEW goes onto the global chain, so the exact
  // text that would be chained is screened first. Throws IntakeRefusal (fail closed);
  // nothing below (schema, D1 row, ledger) runs on a refusal.
  const gate = intake || {};
  await screenIntake(env, {
    door: gate.door || "peer-review",
    ip: gate.ip || null,
    signed,
    operator: isOperator(signed),
    title: "",
    body: note,
    texts: [st, String(recordId || "").slice(0, 80)],
  });
  await ensureReviewSchema(env);
  const row = await env.DB.prepare("SELECT record_id, library, content_sha256 FROM records WHERE record_id=?").bind(recordId).first();
  if (!row) {
    const err = new Error("not found");
    err.status = 404;
    throw err;
  }
  const who = signed.username || signed.user_id || "peer";
  const id = "AZPEER-" + randomBytes(6).toString("hex").toUpperCase();
  const payload = {
    record_id: recordId,
    library: row.library,
    sha256: row.content_sha256 || null,
    review_id: id,
    stance: st,
    body: note,
    created_by: who,
  };
  const entry = await appendLedger(env, "PEER_REVIEW", payload);
  if (isDocumentId(recordId)) await appendDocumentLedger(env, recordId, "PEER_REVIEW", payload);
  await env.DB.prepare(
    "INSERT INTO peer_reviews(review_id,record_id,stance,body,created_by,created_utc,entry_hash) VALUES(?,?,?,?,?,?,?)"
  ).bind(id, recordId, st, note, who, entry.timestamp_utc, entry.entry_hash).run();
  return { review_id: id, record_id: recordId, stance: st, entry_hash: entry.entry_hash, created_utc: entry.timestamp_utc };
}

export async function verifyDownloadBytes(env, { recordId, library, filename, contentType, bytes, createdBy, event }) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const sha = sha256hex(u8);
  const structure = structureFromBytes(u8, { filename, contentType });
  structure.sha256 = sha;
  let stored = null;
  if (env && env.DB && recordId) {
    try {
      const row = await env.DB.prepare("SELECT review_json, triad_combined, content_sha256 FROM records WHERE record_id=?").bind(recordId).first();
      if (row && row.review_json) stored = await parseReviewJson(row.review_json);
    } catch { stored = null; }
  }
  const bytesOk = !!(stored && stored.triad && stored.triad.frozen_to && stored.triad.frozen_to === sha);
  if (structure.ok && stored && stored.triad && stored.triad.frozen_to && stored.triad.frozen_to !== sha) {
    structure.ok = false;
    structure.errors = (structure.errors || []).concat(["stored hash mismatch"]);
  }
  return {
    structure,
    review: stored || null,
    quarantine_status: (stored && stored.quarantine_status) || "CLEAR",
    bytes_ok: bytesOk || (stored && stored.triad && stored.triad.frozen_to == null),
    minted: false,
    event: event || "download_verify",
    sha256: sha,
    createdBy: createdBy || null,
    library: library || "package",
  };
}

export function isFullyScored(row, review) {
  const r = review || null;
  const triad = r && r.triad;
  const combined = row && row.triad_combined != null ? row.triad_combined : triad && triad.combined;
  return !!(
    r &&
    r.spre &&
    r.clce &&
    r.plr &&
    triad &&
    triad.schema === TRIAD_SCHEMA &&
    triad.ready &&
    triad.triad_raw != null &&
    triad.frozen_to &&
    combined != null
  );
}

export function storedTriadMatches(row, review, coverage) {
  const triad = review && review.triad;
  const input = triad && triad.triad_input;
  if (input && input !== "document_text") {
    if (input === "unread" || triad.settled === false) return false;
    return triad.display == null && triad.combined == null;
  }
  if (input !== "document_text") return false;
  if (!isFullyScored(row, review)) return false;
  if (!isTriadFrozen(triad)) return false;
  const stored = row && row.triad_combined != null ? Number(row.triad_combined) : triad.combined;
  if (stored == null || !Number.isFinite(Number(stored))) return false;
  if (Math.abs(Number(stored) - Number(triad.triad_raw)) >= 0.0002) return false;
  const sha = String((row && (row.content_sha256 || row.sha256)) || "").trim().toLowerCase();
  if (sha && /^[0-9a-f]{64}$/.test(sha) && triad.frozen_to !== sha) return false;
  return true;
}

export { publicizeReview };

async function loadScoreBytes(env, row) {
  let bytes = null;
  if (row && row.object_key && env && env.FILES) {
    try {
      const store = env.FILES;
      const obj = typeof store.get === "function" ? await store.get(row.object_key) : null;
      if (obj && obj.arrayBuffer) bytes = await obj.arrayBuffer();
      else if (obj && obj.body && typeof obj.body.arrayBuffer === "function") bytes = await obj.body.arrayBuffer();
      else if (obj && obj.body instanceof ArrayBuffer) bytes = obj.body;
      else if (obj && obj.body instanceof Uint8Array) bytes = obj.body;
      if (!bytes && typeof store.getWithMetadata === "function") {
        const res = await store.getWithMetadata(row.object_key, { type: "arrayBuffer" });
        if (res && res.value) bytes = res.value;
      }
    } catch {
      bytes = null;
    }
  }
  if (bytes) return bytes;
  if (isPdfDocument(row || {})) return null;
  if (row && row.body && String(row.body).trim()) return new TextEncoder().encode(String(row.body));
  return null;
}

/** Re-read PDFs that were not loaded last pass. Does not append another unread receipt. */
export async function retryUnreadTriads(env, { limit = 4, event = "recalibrate_v3" } = {}) {
  if (!env || !env.DB) return { retried: 0, pending: 0, scored: 0 };
  const cap = Math.min(Math.max(Number(limit) || 4, 1), 8);
  let rows = [];
  try {
    rows = (await env.DB.prepare(
      "SELECT record_id, filename, content_type, object_key, library, author, content_sha256, review_json, triad_combined, subjects, keywords, domain, zsolver_json, title, body FROM records WHERE review_json LIKE ? ORDER BY record_id ASC LIMIT ?"
    ).bind('%"triad_input":"unread"%', cap).all()).results || [];
  } catch {
    rows = [];
  }
  let retried = 0;
  let pending = 0;
  let scored = 0;
  for (const row of rows) {
    retried += 1;
    try {
      const one = await backfillOneRecord(env, row, { force: true, event });
      if (one && one.triad_input === "unread") pending += 1;
      else if (one && !one.pending) scored += 1;
    } catch {
      pending += 1;
    }
  }
  return { retried, pending, scored };
}

export async function backfillReviews(env, { limit = 25, force = false, recordId = null, event = "verify_backfill" } = {}) {
  await ensureReviewSchema(env);
  const cap = Math.min(Math.max(Number(limit) || 25, 1), 50);
  let rows = [];
  if (recordId) {
    const row = await env.DB.prepare(
      "SELECT record_id, title, body, filename, content_type, object_key, library, author, content_sha256, created_by, review_json, triad_combined FROM records WHERE record_id=?"
    ).bind(String(recordId).trim()).first();
    if (row) rows = [row];
  } else {
    try {
      rows =
        (await env.DB.prepare(
          force
            ? "SELECT record_id, title, body, filename, content_type, object_key, library, author, content_sha256, created_by, review_json, triad_combined FROM records ORDER BY created_utc ASC LIMIT ?"
            : "SELECT record_id, title, body, filename, content_type, object_key, library, author, content_sha256, created_by, review_json, triad_combined FROM records WHERE library='aziel' OR review_json IS NULL OR review_json='' OR triad_combined IS NULL ORDER BY CASE WHEN review_json IS NULL OR review_json='' OR triad_combined IS NULL THEN 0 ELSE 1 END, created_utc ASC LIMIT ?"
        ).bind(cap).all()).results || [];
    } catch {
      rows =
        (await env.DB.prepare(
          "SELECT record_id, title, body, filename, content_type, object_key, library, author, content_sha256, created_by FROM records ORDER BY created_utc ASC LIMIT ?"
        ).bind(cap).all()).results || [];
    }
  }
  const results = [];
  let processed = 0;
  let skipped = 0;
  for (const row of rows) {
    try { await applySuccessionForRecord(env, row); } catch { /* match only when exact */ }
    const existing = await parseReviewJson(row.review_json);
    const coverage = await successionCoverageFor(env, row.record_id);
    if (!force && storedTriadMatches(row, existing, coverage)) {
      let zsolver = null;
      try { zsolver = await scoreZsolverForRecord(env, { ...row, body: row.body, title: row.title, filename: row.filename, subjects: row.subjects, keywords: row.keywords }); } catch { zsolver = null; }
      await maybeZsolverPatternBreakRescore(env, row);
      skipped += 1;
      results.push({ record_id: row.record_id, skipped: true, reason: "already fully scored", zsolver_status: zsolver && zsolver.status, zsolver_score: zsolver && zsolver.capped_confidence });
      continue;
    }
    const bytes = await loadScoreBytes(env, row);
    const stored = await reviewAndStore(env, {
      recordId: row.record_id,
      library: row.library,
      title: row.title,
      body: row.body,
      filename: row.filename,
      contentType: row.content_type,
      sha256: row.content_sha256,
      author: row.author,
      bytes,
      createdBy: event === RECALIBRATE_V3_EVENT ? "recalibrate-all" : "verify-backfill",
      event: event || "verify_backfill",
      liveClce: false,
      coverage,
    });
    try { await rescoreSuccessionMembers(env, row.record_id, { skip: row.record_id }); } catch { /* peers optional */ }
    let zsolver = null;
    try { zsolver = await scoreZsolverForRecord(env, { ...row, body: row.body, title: row.title, filename: row.filename }); } catch { zsolver = null; }
    await maybeZsolverPatternBreakRescore(env, row);
    processed += 1;
    results.push({
      record_id: row.record_id,
      skipped: false,
      triad_combined: stored.review && stored.review.triad ? stored.review.triad.combined : null,
      triad_display: stored.review && stored.review.triad ? stored.review.triad.display : null,
      quarantine_status: stored.quarantine_status,
      zsolver_status: zsolver && zsolver.status,
      zsolver_score: zsolver && zsolver.capped_confidence,
    });
  }
  return { ok: true, force: !!force, processed, skipped, results };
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

export function parseRecalibrateLock(raw, now = Date.now()) {
  if (raw == null) return null;
  let obj = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return null;
    try { obj = JSON.parse(text); } catch { return null; }
  }
  if (!obj || typeof obj !== "object") return null;
  const expiresMs = Number(obj.expires_ms) || Date.parse(String(obj.expires_utc || "")) || 0;
  const holder = obj.holder === "cron" || obj.holder === "background" ? "cron" : obj.holder === "operator" ? "operator" : String(obj.holder || "walker");
  return {
    token: String(obj.token || ""),
    holder,
    acquired_utc: obj.acquired_utc || null,
    expires_utc: obj.expires_utc || (expiresMs ? new Date(expiresMs).toISOString() : null),
    expires_ms: expiresMs,
    ttl_ms: Number(obj.ttl_ms) || RECALIBRATE_V3_LOCK_TTL_MS,
    held: Number.isFinite(expiresMs) && expiresMs > now,
  };
}

function lockLease(token, holder, now) {
  const expiresMs = now + RECALIBRATE_V3_LOCK_TTL_MS;
  return {
    token,
    holder,
    acquired_utc: new Date(now).toISOString(),
    expires_utc: new Date(expiresMs).toISOString(),
    expires_ms: expiresMs,
    ttl_ms: RECALIBRATE_V3_LOCK_TTL_MS,
  };
}

function lockHolderKind(holder) {
  return holder === "cron" || holder === "background" ? "cron" : "operator";
}

export async function peekRecalibrateLock(env, now = Date.now()) {
  const iso = recalibrateIsolateLocks.get(env);
  if (iso && Number(iso.expires_ms) > now) {
    return { ...iso, held: true, isolate: true };
  }
  return parseRecalibrateLock(await metaGet(env, RECALIBRATE_V3_LOCK_KEY), now);
}

export async function acquireRecalibrateLock(env, { holder = "operator", now = Date.now() } = {}) {
  const kind = lockHolderKind(holder);
  const iso = recalibrateIsolateLocks.get(env);
  if (iso && Number(iso.expires_ms) > now) {
    return { ok: false, code: RECALIBRATE_LOCKED, ...iso, held: true };
  }
  const token = randomBytes(8).toString("hex");
  const lease = lockLease(token, kind, now);
  recalibrateIsolateLocks.set(env, { ...lease, held: true });
  try {
    const current = parseRecalibrateLock(await metaGet(env, RECALIBRATE_V3_LOCK_KEY), now);
    if (current && current.held && current.token !== token) {
      recalibrateIsolateLocks.delete(env);
      return { ok: false, code: RECALIBRATE_LOCKED, ...current };
    }
    await metaSet(env, RECALIBRATE_V3_LOCK_KEY, JSON.stringify(lease));
    const confirm = parseRecalibrateLock(await metaGet(env, RECALIBRATE_V3_LOCK_KEY), now);
    if (!confirm || confirm.token !== token) {
      recalibrateIsolateLocks.delete(env);
      return { ok: false, code: RECALIBRATE_LOCKED, ...(confirm || {}), held: true };
    }
    return { ok: true, code: null, ...lease, held: true };
  } catch (err) {
    recalibrateIsolateLocks.delete(env);
    try { await metaSet(env, RECALIBRATE_V3_LOCK_KEY, ""); } catch { /* lock optional */ }
    throw err;
  }
}

export async function releaseRecalibrateLock(env, token) {
  const iso = recalibrateIsolateLocks.get(env);
  if (!token || (iso && iso.token === token)) recalibrateIsolateLocks.delete(env);
  const current = parseRecalibrateLock(await metaGet(env, RECALIBRATE_V3_LOCK_KEY), Date.now());
  if (!current || !current.token || current.token === token || !current.held) {
    await metaSet(env, RECALIBRATE_V3_LOCK_KEY, "");
    return { ok: true, cleared: true };
  }
  return { ok: false, cleared: false, holder: current.holder, token: current.token };
}

function lockedRecalibrateReport({ holder, expires_utc, expires_ms, background, cursor, total, prior }) {
  const retryAfterS = Math.max(1, Math.ceil(((Number(expires_ms) || (Date.now() + RECALIBRATE_V3_LOCK_TTL_MS)) - Date.now()) / 1000));
  return {
    ok: false,
    code: RECALIBRATE_LOCKED,
    locked: true,
    job: "recalibrate_v3",
    schema: TRIAD_SCHEMA,
    done: false,
    deferred: !!background,
    holder: holder || null,
    expires_utc: expires_utc || null,
    ttl_ms: RECALIBRATE_V3_LOCK_TTL_MS,
    retry_after_s: retryAfterS,
    cursor: cursor || "",
    total: Number(total) || 0,
    scored: Number(prior && prior.scored) || 0,
    skipped: Number(prior && prior.skipped) || 0,
    failed: Number(prior && prior.failed) || 0,
    stats: prior || null,
    note: background
      ? "Cron TRIAD remint deferred; another walker holds the single-walker lock. Cursor not advanced. Resumes after lock clear or TTL (" + (RECALIBRATE_V3_LOCK_TTL_MS / 1000) + "s)."
      : "Another walker holds the TRIAD V3 recalibrate lock (RECALIBRATE_LOCKED). Cursor not advanced. Retry after lock clear or TTL (" + (RECALIBRATE_V3_LOCK_TTL_MS / 1000) + "s).",
  };
}

async function countRecords(env) {
  try {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM records").first();
    return Number(row && row.n) || 0;
  } catch { return 0; }
}

export async function backfillOneRecord(env, row, { force = false, event = "full_backfill" } = {}) {
  const existing = await parseReviewJson(row.review_json);
  try { await applySuccessionForRecord(env, row); } catch { /* exact match only */ }
  const coverage = await successionCoverageFor(env, row.record_id);
  const triadOk = !force && storedTriadMatches(row, existing, coverage);
  let triad = existing && existing.triad ? existing.triad : null;
  if (triadOk) {
    let zsolver = null;
    try {
      zsolver = await scoreZsolverForRecord(env, {
        record_id: row.record_id,
        title: row.title,
        body: row.body,
        filename: row.filename,
        subjects: row.subjects,
        keywords: row.keywords,
        zsolver_json: row.zsolver_json,
      }, { force: false });
    } catch { zsolver = parseZsolver(row.zsolver_json); }
    await maybeZsolverPatternBreakRescore(env, row);
    return {
      record_id: row.record_id,
      skipped: true,
      triad_combined: triad && triad.combined,
      zsolver_score: zsolver && zsolver.capped_confidence,
      zsolver_status: zsolver && zsolver.status,
    };
  }
  if (!triadOk) {
    const bytes = await loadScoreBytes(env, row);
    const preview = scoringTextForRecord({
      title: row.title,
      body: row.body,
      filename: row.filename,
      contentType: row.content_type,
      author: row.author,
      domain: row.domain,
      subjects: row.subjects,
      keywords: row.keywords,
      bytes,
    });
    if (preview.triad_input === "unread" && existing && existing.triad && existing.triad.triad_input === "unread") {
      return {
        record_id: row.record_id,
        skipped: false,
        pending: true,
        triad_input: "unread",
        triad_combined: null,
      };
    }
    const stored = await reviewAndStore(env, {
      recordId: row.record_id,
      library: row.library,
      title: row.title,
      body: row.body,
      filename: row.filename,
      contentType: row.content_type,
      sha256: row.content_sha256,
      author: row.author,
      bytes,
      createdBy: event === RECALIBRATE_V3_EVENT ? "recalibrate-all" : "full-backfill",
      event: event || "full_backfill",
      liveClce: false,
      coverage,
    });
    triad = stored.review && stored.review.triad;
    try { await rescoreSuccessionMembers(env, row.record_id, { skip: row.record_id }); } catch { /* */ }
  }
  let zsolver = null;
  try {
    zsolver = await scoreZsolverForRecord(env, {
      record_id: row.record_id,
      title: row.title,
      body: row.body,
      filename: row.filename,
      subjects: row.subjects,
      keywords: row.keywords,
      zsolver_json: row.zsolver_json,
    }, { force });
  } catch { zsolver = null; }
  await maybeZsolverPatternBreakRescore(env, row);
  const zOk = zsolverIsSettled(zsolver) || zsolverIsLive(zsolver);
  return {
    record_id: row.record_id,
    skipped: !!(triadOk && zOk),
    triad_combined: triad && triad.combined,
    zsolver_score: zsolver && zsolver.capped_confidence,
    zsolver_status: zsolver && zsolver.status,
  };
}

export async function continueFullBackfill(env, { ms = 18000, force = false, all = false, background = false, job = "full_backfill" } = {}) {
  await ensureReviewSchema(env);
  const keys = SCORE_WALK_KEYS[job] || SCORE_WALK_KEYS.full_backfill;
  const started = Date.now();
  const budgetMs = Math.max(1, Number(ms) || 18000);
  const isRecal = job === "recalibrate_v3";
  const total = await countRecords(env);
  const stats = { ok: true, job: isRecal ? "recalibrate_v3" : "full_backfill", total, scored: 0, skipped: 0, failed: 0, succession_linked: 0, zsolver_queue: null, done: false, cursor: "", schema: TRIAD_SCHEMA };
  if (!force) {
    try {
      const prior = JSON.parse(await metaGet(env, keys.stats) || "null");
      if (prior && typeof prior === "object" && (prior.job === stats.job || !prior.job)) {
        stats.scored = Number(prior.scored) || 0;
        stats.skipped = Number(prior.skipped) || 0;
        stats.failed = Number(prior.failed) || 0;
        if (prior.succession_linked != null) stats.succession_linked = Number(prior.succession_linked) || 0;
      }
    } catch { /* fresh cumulative counters */ }
  }
  try {
    const succ = await maybeBackfillSuccession(env);
    if (succ && succ.linked != null) stats.succession_linked = succ.linked;
    else if (succ && succ.skipped && !force) {
      /* already ran */
    } else {
      const again = await backfillSuccession(env);
      stats.succession_linked = again && again.linked != null ? again.linked : 0;
    }
  } catch { /* succession best-effort */ }
  try { stats.zsolver_queue = await drainZsolverQueue(env, { limit: background ? 2 : 15 }); } catch { /* */ }
  let cursor = await metaGet(env, keys.cursor);
  const doneFlag = await metaGet(env, keys.done);
  if (doneFlag && !force) {
    stats.done = true;
    stats.cursor = cursor;
    stats.done_utc = doneFlag;
    if (isRecal) {
      try {
        const retry = await retryUnreadTriads(env, { limit: 4, event: keys.event });
        stats.unread_retried = retry.retried;
        stats.unread_pending = retry.pending;
      } catch { /* unread retry is the next cron */ }
    }
    const shelfDone = await metaGet(env, SHELF_SYNC_DONE_KEY);
    if (!shelfDone) {
      try {
        stats.shelf = await syncShelfScores(env, {
          reconcile: true,
          resume: true,
          refreshPacked: !background,
          ms: background ? SHELF_REBUILD_MS : SHELF_SYNC_MS,
        });
      } catch { stats.shelf = null; }
    } else {
      stats.shelf = { ok: true, done: true, skipped: true, author: "Aziel Eliab" };
    }
    return stats;
  }
  if (force) {
    cursor = "";
    stats.scored = 0;
    stats.skipped = 0;
    stats.failed = 0;
    await metaSet(env, keys.done, "");
    await metaSet(env, keys.stats, JSON.stringify({ ...stats, updated_utc: new Date().toISOString() }));
  }
  // all=1 still honors the Worker time budget so isolate kill cannot leave the cursor racing.
  // Repeat GET /v1/recalibrate-all?all=1 until done:true.
  while (Date.now() - started < budgetMs) {
    let batch = [];
    try {
      if (cursor) {
        batch = (await env.DB.prepare(
          "SELECT record_id, title, body, filename, content_type, object_key, library, author, content_sha256, created_by, review_json, triad_combined, subjects, keywords, zsolver_json FROM records WHERE record_id>? ORDER BY record_id ASC LIMIT 8"
        ).bind(cursor).all()).results || [];
      } else {
        batch = (await env.DB.prepare(
          "SELECT record_id, title, body, filename, content_type, object_key, library, author, content_sha256, created_by, review_json, triad_combined, subjects, keywords, zsolver_json FROM records ORDER BY record_id ASC LIMIT 8"
        ).all()).results || [];
      }
    } catch {
      try {
        batch = (await env.DB.prepare(
          cursor
            ? "SELECT record_id, title, body, filename, content_type, object_key, library, author, content_sha256, created_by, review_json, triad_combined FROM records WHERE record_id>? ORDER BY record_id ASC LIMIT 8"
            : "SELECT record_id, title, body, filename, content_type, object_key, library, author, content_sha256, created_by, review_json, triad_combined FROM records ORDER BY record_id ASC LIMIT 8"
        ).bind(...(cursor ? [cursor] : [])).all()).results || [];
      } catch { batch = []; }
    }
    if (!batch.length) {
      stats.done = true;
      await metaSet(env, keys.done, new Date().toISOString());
      await metaSet(env, keys.cursor, "");
      await metaSet(env, keys.stats, JSON.stringify({ ...stats, updated_utc: new Date().toISOString() }));
      if (isRecal) {
        await metaSet(env, SHELF_SYNC_DONE_KEY, "");
        await metaSet(env, SHELF_SYNC_CURSOR_KEY, "");
        stats.shelf_invalidated = true;
      }
      break;
    }
    for (const row of batch) {
      try {
        const one = await backfillOneRecord(env, row, { force, event: keys.event });
        if (one.pending) stats.skipped += 1;
        else if (one.skipped) stats.skipped += 1;
        else stats.scored += 1;
      } catch {
        stats.failed += 1;
      }
      cursor = row.record_id;
      stats.cursor = cursor;
      if (Date.now() - started >= budgetMs) break;
    }
    await metaSet(env, keys.cursor, cursor);
    await metaSet(env, keys.stats, JSON.stringify({ ...stats, updated_utc: new Date().toISOString() }));
    if (Date.now() - started >= budgetMs) break;
  }
  try {
    // Packed refresh only after a scoring walk. Full tip reconcile is chunked via rebuild=1
    // (or the done:true path above) so one request cannot exceed Worker CPU/time limits.
    stats.shelf = await syncShelfScores(env, {
      reconcile: !!stats.done,
      resume: true,
      refreshPacked: !background,
    });
  } catch { stats.shelf = null; }
  return stats;
}

/** Force-walk every stored paper through TRIAD_V3. Own cursor so a prior V2 backfill-done cannot skip the shelf. Single-walker lock: only one remint may advance recalibrate_v3_cursor. */
export async function continueRecalibrateAll(env, opts = {}) {
  const background = !!opts.background;
  const holder = background ? "cron" : "operator";
  const lease = await acquireRecalibrateLock(env, { holder });
  if (!lease.ok) {
    const total = await countRecords(env);
    const cursor = await metaGet(env, RECALIBRATE_V3_CURSOR_KEY);
    let prior = null;
    try { prior = JSON.parse(await metaGet(env, RECALIBRATE_V3_STATS_KEY) || "null"); } catch { prior = null; }
    return lockedRecalibrateReport({
      holder: lease.holder,
      expires_utc: lease.expires_utc,
      expires_ms: lease.expires_ms,
      background,
      cursor,
      total,
      prior,
    });
  }
  try {
    return await continueFullBackfill(env, { ...opts, job: "recalibrate_v3" });
  } catch (err) {
    return {
      ok: false,
      job: "recalibrate_v3",
      schema: TRIAD_SCHEMA,
      done: false,
      code: "RECALIBRATE_ERROR",
      error: err && err.message ? String(err.message) : String(err),
    };
  } finally {
    await releaseRecalibrateLock(env, lease.token);
  }
}

export async function recalibrateAllStatus(env) {
  const total = await countRecords(env);
  const done = await metaGet(env, RECALIBRATE_V3_DONE_KEY);
  const cursor = await metaGet(env, RECALIBRATE_V3_CURSOR_KEY);
  let stats = null;
  try { stats = JSON.parse(await metaGet(env, RECALIBRATE_V3_STATS_KEY) || "null"); } catch { stats = null; }
  const lock = await peekRecalibrateLock(env);
  const held = !!(lock && lock.held);
  return {
    ok: true,
    job: "recalibrate_v3",
    schema: TRIAD_SCHEMA,
    total,
    done: !!done,
    done_utc: done || null,
    cursor: cursor || "",
    scored: Number(stats && stats.scored) || 0,
    skipped: Number(stats && stats.skipped) || 0,
    failed: Number(stats && stats.failed) || 0,
    stats,
    lock: {
      held,
      holder: held ? lock.holder : null,
      expires_utc: held ? lock.expires_utc : null,
      ttl_ms: RECALIBRATE_V3_LOCK_TTL_MS,
      key: RECALIBRATE_V3_LOCK_KEY,
      code: held ? RECALIBRATE_LOCKED : null,
    },
    trigger: "GET /v1/recalibrate-all  (repeat ?all=1 until done:true). Alias GET /v1/verify-backfill?recalibrate=1. Local: aziel-library recalibrate-all / python3 tools/recalibrate_all.py",
    note: "Remints stored papers that are not TRIAD_V3 frozen to content SHA-256. force=1 remints even already-V3. Ingest always runs V3. N/A factors omit. Single-walker lock (TTL " + (RECALIBRATE_V3_LOCK_TTL_MS / 1000) + "s) — concurrent walks return RECALIBRATE_LOCKED and do not advance the cursor. Cron defers while the lock is held. Softwares / Live Nodes / SPORE untouched.",
  };
}

export async function fullBackfillStatus(env) {
  const total = await countRecords(env);
  const done = await metaGet(env, "full_backfill_done_utc");
  const cursor = await metaGet(env, "full_backfill_cursor");
  const shelfDone = await metaGet(env, SHELF_SYNC_DONE_KEY);
  const shelfCursor = await metaGet(env, SHELF_SYNC_CURSOR_KEY);
  let stats = null;
  try { stats = JSON.parse(await metaGet(env, "full_backfill_stats") || "null"); } catch { stats = null; }
  let shelf_stats = null;
  try { shelf_stats = JSON.parse(await metaGet(env, SHELF_SYNC_STATS_KEY) || "null"); } catch { shelf_stats = null; }
  return {
    ok: true,
    total,
    done: !!done,
    done_utc: done || null,
    cursor: cursor || "",
    stats,
    shelf: {
      done: !!shelfDone,
      done_utc: shelfDone || null,
      cursor: shelfCursor || "",
      next_cursor: shelfDone ? "" : (shelfCursor || ""),
      stats: shelf_stats,
    },
  };
}

export { sha256hex };

async function invalidatePublicHtmlCache(cache) {
  const paths = ["/", "/aziel-library", "/corpus", "/?lib=aziel", "/?lib=corpus"];
  for (const path of paths) {
    try {
      const url = htmlCacheUrl(new Request("https://www.azielcorpuslibrary.net" + path));
      const req = new Request(url, { method: "GET" });
      if (cache && typeof cache.delete === "function") {
        try {
          await cache.delete(req);
          continue;
        } catch { /* fall through to empty put */ }
      }
      await cachePutText(url, "", cache, { cacheControl: "no-store" });
    } catch { /* cache optional */ }
  }
  return { busted: paths, prefix: HTML_CACHE_PREFIX };
}

/** Packed library:index:v1 + homepage HTML cache. Safe for ctx.waitUntil after rebuild JSON. */
export async function refreshPackedShelf(env, cache) {
  const stats = { packed: 0, html_cache: null, index_sha256: "" };
  try {
    const packed = await refreshPackedIndex(env, { cache });
    stats.packed = packed && Array.isArray(packed.records) ? packed.records.length : 0;
    stats.index_sha256 = (packed && packed.index_sha256) || "";
  } catch { /* packed optional */ }
  try { stats.html_cache = await invalidatePublicHtmlCache(cache); } catch { stats.html_cache = null; }
  return stats;
}

function clampShelfChunk(limit) {
  const n = Number(limit);
  if (!Number.isFinite(n) || n <= 0) return SHELF_SYNC_CHUNK;
  return Math.min(Math.max(Math.floor(n), 1), SHELF_SYNC_CHUNK_MAX);
}

async function loadShelfSyncBatch(env, cursor, cap) {
  if (!env || !env.DB) return [];
  const hidden = "IFNULL(shelf_hidden,0) = 0";
  const cols = "record_id, title, filename, subjects, keywords, domain, zsolver_json, triad_combined, json_extract(review_json, '$.triad.triad_input') AS triad_input, lattice_tip_json";
  const lite = "record_id, title, filename, subjects, keywords, domain, zsolver_json, triad_combined, json_extract(review_json, '$.triad.triad_input') AS triad_input";
  try {
    if (cursor) {
      return (await env.DB.prepare(
        "SELECT " + cols + " FROM records WHERE " + hidden + " AND record_id>? ORDER BY record_id ASC LIMIT ?"
      ).bind(cursor, cap).all()).results || [];
    }
    return (await env.DB.prepare(
      "SELECT " + cols + " FROM records WHERE " + hidden + " ORDER BY record_id ASC LIMIT ?"
    ).bind(cap).all()).results || [];
  } catch {
    try {
      if (cursor) {
        return (await env.DB.prepare(
          "SELECT " + lite + " FROM records WHERE record_id>? ORDER BY record_id ASC LIMIT ?"
        ).bind(cursor, cap).all()).results || [];
      }
      return (await env.DB.prepare(
        "SELECT " + lite + " FROM records ORDER BY record_id ASC LIMIT ?"
      ).bind(cap).all()).results || [];
    } catch { return []; }
  }
}

/**
 * Copy already-scored zsolver onto tip + packed library:index:v1 so homepage/search
 * show the same numbers as /v1/review. Does not require the live zsolver API.
 *
 * Tip reconcile is cursor-paginated. One request processes at most `limit` rows
 * (default 25) or until `ms` elapses. Packed shelf is rebuilt from stored D1
 * scores after every chunk so homepage pending-backfill clears for already-scored
 * docs without waiting for every tip.
 */
export async function syncShelfScores(env, {
  reconcile = true,
  cursor,
  limit = SHELF_SYNC_CHUNK,
  all = false,
  force = false,
  resume = true,
  refreshPacked = true,
  ms = SHELF_SYNC_MS,
  cache,
} = {}) {
  await ensureReviewSchema(env);
  const started = Date.now();
  const cap = clampShelfChunk(limit);
  const total = await countRecords(env);
  const explicitCursor = cursor != null && String(cursor) !== "";
  let pos = explicitCursor ? String(cursor) : "";
  if (!explicitCursor && !force && resume) {
    pos = await metaGet(env, SHELF_SYNC_CURSOR_KEY);
  }
  const priorDone = await metaGet(env, SHELF_SYNC_DONE_KEY);
  const stats = {
    ok: true,
    records: 0,
    tips: 0,
    packed: 0,
    processed: 0,
    total,
    cursor: pos || "",
    next_cursor: "",
    done: false,
    html_cache: null,
    author: "Aziel Eliab",
  };

  if (reconcile && priorDone && !force && !explicitCursor && !all && resume) {
    stats.done = true;
    stats.skipped = true;
    stats.next_cursor = "";
    stats.note = "Shelf sync already marked done. force=1 restarts tip reconcile. TRIAD remint done:true clears this flag so rebuild walks again.";
    if (refreshPacked) {
      const packed = await refreshPackedShelf(env, cache);
      stats.packed = packed.packed;
      stats.index_sha256 = packed.index_sha256;
      stats.html_cache = packed.html_cache;
    }
    return stats;
  }

  if (force) {
    pos = explicitCursor ? String(cursor) : "";
    await metaSet(env, SHELF_SYNC_DONE_KEY, "");
    if (!explicitCursor) await metaSet(env, SHELF_SYNC_CURSOR_KEY, "");
  }

  if (reconcile && env && env.DB) {
    while (true) {
      const batch = await loadShelfSyncBatch(env, pos, cap);
      if (!batch.length) {
        stats.done = true;
        stats.next_cursor = "";
        await metaSet(env, SHELF_SYNC_DONE_KEY, new Date().toISOString());
        await metaSet(env, SHELF_SYNC_CURSOR_KEY, "");
        break;
      }
      let batchComplete = true;
      for (const row of batch) {
        try {
          const report = await scoreZsolverForRecord(env, row, { reconcileOnly: true });
          if (report) stats.tips += 1;
        } catch { /* one record */ }
        pos = row.record_id;
        stats.processed += 1;
        stats.records = stats.processed;
        stats.cursor = pos;
        stats.next_cursor = pos;
        if (!all && Date.now() - started >= ms) {
          batchComplete = false;
          break;
        }
      }
      if (batchComplete && batch.length < cap) {
        stats.done = true;
        stats.next_cursor = "";
        await metaSet(env, SHELF_SYNC_DONE_KEY, new Date().toISOString());
        await metaSet(env, SHELF_SYNC_CURSOR_KEY, "");
        break;
      }
      await metaSet(env, SHELF_SYNC_CURSOR_KEY, pos);
      await metaSet(env, SHELF_SYNC_DONE_KEY, "");
      if (!all) break;
      if (Date.now() - started >= ms) break;
    }
  } else {
    stats.done = !!(priorDone && !force);
  }

  if (refreshPacked) {
    const packed = await refreshPackedShelf(env, cache);
    stats.packed = packed.packed;
    stats.index_sha256 = packed.index_sha256;
    stats.html_cache = packed.html_cache;
  }
  await metaSet(env, SHELF_SYNC_STATS_KEY, JSON.stringify({
    processed: stats.processed,
    tips: stats.tips,
    packed: stats.packed,
    done: stats.done,
    cursor: stats.next_cursor || stats.cursor || "",
    updated_utc: new Date().toISOString(),
  }));
  return stats;
}

async function maybeZsolverPatternBreakRescore(env, row) {
  try {
    const cite = await loadSuccessionCite(env, row && row.record_id);
    await maybeRescoreZsolverOnFirstHandPatternBreak(env, {
      record_id: row.record_id,
      title: row.title,
      body: row.body,
      filename: row.filename,
      subjects: row.subjects,
      keywords: row.keywords,
      zsolver_json: row.zsolver_json,
    }, cite);
  } catch { /* first-hand pattern-break optional */ }
}
