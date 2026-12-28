/**
 * Non-delete tombstone / quarantine shelf.
 * Records stay stored and viewable. They leave the main library catalog.
 * Append-only tombstone rows. Never DELETE the paper, file, or ledger.
 * Author: Aziel Eliab.
 */
import { appendDocumentLedger, appendLedger, ensureLedger, isDocumentId } from "./ledger.js";
import { isOperator, operatorSession } from "./library.js";
import { isOperatorRequest } from "./rate-limit.js";
import { inspectRecordContentHash } from "./content-hash-repair.js";
import { refreshPackedIndex } from "./library-index.js";
import { stampPermalinks } from "./paper-ux.js";

export const TOMBSTONE_STATUS = "TOMBSTONE";
export const TOMBSTONE_INDEX_KEY = "library:tombstone:v1";
export const TOMBSTONE_ACTION = "TOMBSTONE";
export const TOMBSTONE_SPEC = "TOMBSTONE-1.0";

/** Live stray probe records named for this shelf. Operator batch only; never auto-run. */
export const KNOWN_PROBE_IDS = Object.freeze([
  "AZDOC-3A5913CC4F16",
  "AZDOC-3D24BCE4F9E9",
  "AZDOC-697F4E1D8C34",
  "AZDOC-C2B6A81A5A0B",
]);

const PUBLIC_HIDE = new Set(["POISON_SUSPECT", "QUARANTINE", "TOMBSTONE"]);
const PROBE_TITLE = /^(?:probe|auth-probe|auth-probe-delete-me(?:-aziel)?)$/i;
const PROBE_FILE = /^(?:probe|auth-probe)(?:\.txt)?$/i;

export function tombstoneHiddenFromPublic(status) {
  return PUBLIC_HIDE.has(String(status || "CLEAR").toUpperCase());
}

export function publicShelfSqlHide() {
  return "UPPER(IFNULL(quarantine_status,'CLEAR')) NOT IN ('POISON_SUSPECT','QUARANTINE','TOMBSTONE')";
}

export function isTombstoned(row) {
  return String((row && row.quarantine_status) || "").toUpperCase() === TOMBSTONE_STATUS;
}

function cors() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, X-Aziel-Operator-Token",
  };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors() },
  });
}

function esc(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function sessionFromCookie(env, request) {
  if (!request || !env || !env.DB) return null;
  const raw = String(request.headers.get("Cookie") || "");
  const m = raw.match(/(?:^|;\s*)aziel_session=([^;]+)/);
  const token = m ? decodeURIComponent(m[1]) : "";
  if (!token) return null;
  try {
    const row = await env.DB.prepare("SELECT * FROM sessions WHERE token=?").bind(token).first();
    if (!row) return null;
    if (row.expires_utc && row.expires_utc < new Date().toISOString()) return null;
    return row;
  } catch {
    return null;
  }
}

async function operatorWho(signed, request, env) {
  if (isOperator(signed)) return signed;
  if (!signed && request) {
    signed = await sessionFromCookie(env, request);
    if (isOperator(signed)) return signed;
  }
  if (isOperatorRequest(request, env, signed)) return operatorSession();
  return null;
}

function kvOf(env) {
  return env && env.DOWNLOADS && typeof env.DOWNLOADS.get === "function" ? env.DOWNLOADS : null;
}

export async function ensureTombstoneSchema(env) {
  if (!env || !env.DB) return;
  await ensureLedger(env);
  try { await env.DB.prepare("ALTER TABLE records ADD COLUMN quarantine_status TEXT").run(); } catch { /* exists */ }
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS tombstones (tombstone_id TEXT PRIMARY KEY, record_id TEXT NOT NULL, reason TEXT NOT NULL, kind TEXT NOT NULL, created_utc TEXT NOT NULL, created_by TEXT, ledger_entry_hash TEXT, document_entry_hash TEXT, never_delete INTEGER NOT NULL DEFAULT 1)"
  ).run();
  try { await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_tombstones_record ON tombstones(record_id, created_utc)").run(); } catch { /* exists */ }
}

async function loadRecord(env, recordId) {
  const id = String(recordId || "").trim();
  if (!id || !env || !env.DB) return null;
  try {
    return await env.DB.prepare(
      "SELECT record_id, title, body, filename, content_type, object_key, byte_size, library, author, content_sha256, quarantine_status, created_utc, chain_tip FROM records WHERE record_id=?"
    ).bind(id).first();
  } catch {
    try {
      return await env.DB.prepare(
        "SELECT record_id, title, body, filename, content_type, object_key, byte_size, library, author, content_sha256, quarantine_status, created_utc FROM records WHERE record_id=?"
      ).bind(id).first();
    } catch {
      return null;
    }
  }
}

async function latestTombstone(env, recordId) {
  try {
    return await env.DB.prepare(
      "SELECT tombstone_id, record_id, reason, kind, created_utc, created_by, ledger_entry_hash, document_entry_hash, never_delete FROM tombstones WHERE record_id=? ORDER BY created_utc DESC LIMIT 1"
    ).bind(recordId).first();
  } catch {
    return null;
  }
}

export async function listTombstoneRows(env) {
  await ensureTombstoneSchema(env);
  if (!env || !env.DB) return [];
  try {
    const rows = (await env.DB.prepare(
      "SELECT t.tombstone_id, t.record_id, t.reason, t.kind, t.created_utc, t.created_by, t.ledger_entry_hash, t.document_entry_hash, t.never_delete, r.title, r.library, r.filename, r.author, r.content_sha256, r.quarantine_status, r.created_utc AS filed_utc, r.body, r.object_key, r.content_type, r.byte_size, r.chain_tip FROM tombstones t LEFT JOIN records r ON r.record_id = t.record_id ORDER BY t.created_utc DESC"
    ).all()).results || [];
    const seen = new Set();
    const out = [];
    for (const row of rows) {
      const id = String(row.record_id || "");
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(row);
    }
    return out;
  } catch {
    try {
      const flagged = (await env.DB.prepare(
        "SELECT record_id, title, library, filename, author, content_sha256, quarantine_status, created_utc, body, object_key, content_type, byte_size, chain_tip FROM records WHERE UPPER(IFNULL(quarantine_status,'')) = 'TOMBSTONE' ORDER BY created_utc DESC"
      ).all()).results || [];
      return flagged.map((row) => ({
        ...row,
        reason: "tombstoned",
        kind: "operator",
        created_utc: row.created_utc,
        never_delete: 1,
      }));
    } catch {
      return [];
    }
  }
}

function cardFromTombstone(row) {
  const id = String((row && row.record_id) || "").trim();
  if (!id) return null;
  return {
    record_id: id,
    title: String(row.title || id),
    library: String(row.library || ""),
    filename: String(row.filename || ""),
    author: String(row.author || ""),
    content_sha256: String(row.content_sha256 || ""),
    reason: String(row.reason || ""),
    kind: String(row.kind || "operator"),
    tombstoned_utc: String(row.created_utc || ""),
    filed_utc: String(row.filed_utc || row.created_utc || ""),
    ledger_entry_hash: String(row.ledger_entry_hash || ""),
    document_entry_hash: String(row.document_entry_hash || ""),
    never_delete: true,
    href: "/tombstone/" + id,
    record_href: "/record/" + id,
    file_href: "/file/" + id,
  };
}

export async function readTombstoneIndex(env) {
  const kv = kvOf(env);
  if (kv) {
    try {
      const raw = await kv.get(TOMBSTONE_INDEX_KEY);
      if (raw) {
        const doc = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (doc && Array.isArray(doc.records)) return doc;
      }
    } catch { /* rebuild from D1 */ }
  }
  return refreshTombstoneIndex(env);
}

export async function refreshTombstoneIndex(env) {
  const rows = await listTombstoneRows(env);
  const records = rows.map(cardFromTombstone).filter(Boolean);
  const doc = {
    spec: TOMBSTONE_SPEC,
    key: TOMBSTONE_INDEX_KEY,
    author: "Aziel Eliab",
    never_delete: true,
    append_only: true,
    ts: new Date().toISOString(),
    count: records.length,
    records,
    note: "Tombstoned and quarantined records stay stored and viewable here. They are omitted from the main library catalog. Nothing is deleted.",
  };
  const kv = kvOf(env);
  if (kv && typeof kv.put === "function") {
    try { await kv.put(TOMBSTONE_INDEX_KEY, JSON.stringify(doc)); } catch { /* D1 remains source */ }
  }
  return doc;
}

export function looksLikeProbe(row) {
  const id = String((row && row.record_id) || "").trim().toUpperCase();
  if (KNOWN_PROBE_IDS.includes(id)) return true;
  const title = String((row && row.title) || "").trim();
  const filename = String((row && row.filename) || "").trim();
  return PROBE_TITLE.test(title) || PROBE_FILE.test(filename);
}

export async function inspectDamagedRecord(env, row) {
  const reasons = [];
  const status = String((row && row.quarantine_status) || "").toUpperCase();
  if (status === "HASH_UNVERIFIED") reasons.push("HASH_UNVERIFIED");
  const check = await inspectRecordContentHash(env, row);
  if (check.unverified) reasons.push(check.error || "stored file unreadable");
  else if (check.ok && check.byte_size === 0) reasons.push("empty served bytes");
  else if (check.ok && check.stored_sha256 && !check.match) reasons.push("content hash mismatch");
  if (row && row.object_key && (!row.byte_size || Number(row.byte_size) === 0) && check.unverified) {
    reasons.push("missing or empty stored object");
  }
  if (!row || (!row.object_key && !String(row.body || "").trim() && !String(row.title || "").trim())) {
    reasons.push("empty record");
  }
  return {
    record_id: row && row.record_id,
    damaged: reasons.length > 0,
    reasons,
    stored_sha256: check.stored_sha256,
    live_sha256: check.live_sha256,
    byte_size: check.byte_size,
  };
}

async function loadAllRecords(env, limit = 5000) {
  if (!env || !env.DB) return [];
  try {
    return (await env.DB.prepare(
      "SELECT record_id, title, body, filename, content_type, object_key, byte_size, library, author, content_sha256, quarantine_status, created_utc FROM records ORDER BY created_utc DESC LIMIT ?"
    ).bind(limit).all()).results || [];
  } catch {
    try {
      return (await env.DB.prepare(
        "SELECT record_id, title, body, filename, content_type, object_key, byte_size, library, author, content_sha256, created_utc FROM records ORDER BY created_utc DESC LIMIT ?"
      ).bind(limit).all()).results || [];
    } catch {
      return [];
    }
  }
}

export async function scanTombstoneCandidates(env) {
  const rows = await loadAllRecords(env);
  const probes = [];
  const damaged = [];
  for (const row of rows) {
    if (isTombstoned(row)) continue;
    if (looksLikeProbe(row)) {
      probes.push({
        record_id: row.record_id,
        title: row.title,
        filename: row.filename,
        library: row.library,
        reason: KNOWN_PROBE_IDS.includes(String(row.record_id || "").toUpperCase())
          ? "known stray probe record"
          : "probe title or filename",
      });
    }
    const damage = await inspectDamagedRecord(env, row);
    if (damage.damaged) {
      damaged.push({
        record_id: row.record_id,
        title: row.title,
        filename: row.filename,
        library: row.library,
        reasons: damage.reasons,
      });
    }
  }
  return {
    ok: true,
    spec: TOMBSTONE_SPEC,
    never_delete: true,
    known_probe_ids: KNOWN_PROBE_IDS.slice(),
    probes,
    damaged,
    probe_count: probes.length,
    damaged_count: damaged.length,
  };
}

function newTombstoneId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return "AZTOMB-" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export async function tombstoneRecord(env, { recordId, reason, kind, signed, request } = {}) {
  await ensureTombstoneSchema(env);
  const id = String(recordId || "").trim().toUpperCase();
  if (!isDocumentId(id)) {
    const err = new Error("record_id required");
    err.status = 400;
    throw err;
  }
  const why = String(reason || "").trim();
  if (!why) {
    const err = new Error("reason required");
    err.status = 400;
    throw err;
  }
  const row = await loadRecord(env, id);
  if (!row) {
    const err = new Error("not found");
    err.status = 404;
    throw err;
  }
  const existing = await latestTombstone(env, id);
  if (existing && isTombstoned(row)) {
    return {
      ok: true,
      idempotent: true,
      never_delete: true,
      record_id: id,
      tombstone: existing,
      href: "/tombstone/" + id,
      record_href: "/record/" + id,
    };
  }
  const stamp = String(kind || (looksLikeProbe(row) ? "probe" : "operator")).trim() || "operator";
  const who = (signed && (signed.username || signed.user_id)) || "operator";
  const created = new Date().toISOString();
  const tombstoneId = newTombstoneId();
  const payload = {
    record_id: id,
    tombstone_id: tombstoneId,
    reason: why,
    kind: stamp,
    never_delete: true,
    append_only: true,
    file_kept: true,
    library: row.library || null,
    content_sha256: row.content_sha256 || null,
    title: row.title || null,
  };
  let ledger = null;
  let doc = null;
  const warnings = [];
  try { ledger = await appendLedger(env, TOMBSTONE_ACTION, payload); } catch (err) {
    ledger = null;
    warnings.push("ledger append failed: " + String((err && err.message) || err || "unknown"));
  }
  try { doc = await appendDocumentLedger(env, id, TOMBSTONE_ACTION, payload); } catch (err) {
    doc = null;
    warnings.push("document chain append failed: " + String((err && err.message) || err || "unknown"));
  }
  await env.DB.prepare(
    "INSERT INTO tombstones(tombstone_id, record_id, reason, kind, created_utc, created_by, ledger_entry_hash, document_entry_hash, never_delete) VALUES(?,?,?,?,?,?,?,?,1)"
  ).bind(
    tombstoneId,
    id,
    why,
    stamp,
    created,
    who,
    (ledger && ledger.entry_hash) || null,
    (doc && doc.entry_hash) || null
  ).run();
  let statusError = null;
  try {
    await env.DB.prepare("UPDATE records SET quarantine_status=? WHERE record_id=?").bind(TOMBSTONE_STATUS, id).run();
  } catch (err) {
    statusError = err;
  }
  const after = await loadRecord(env, id);
  const stuck = String((after && after.quarantine_status) || "").toUpperCase() === TOMBSTONE_STATUS;
  const result = {
    ok: stuck,
    idempotent: false,
    never_delete: true,
    append_only: true,
    record_id: id,
    tombstone_id: tombstoneId,
    reason: why,
    kind: stamp,
    created_utc: created,
    ledger_entry_hash: (ledger && ledger.entry_hash) || null,
    document_entry_hash: (doc && doc.entry_hash) || null,
    href: "/tombstone/" + id,
    record_href: "/record/" + id,
    file_kept: true,
    quarantine_status: (after && after.quarantine_status) || null,
  };
  if (warnings.length) result.warnings = warnings;
  if (!stuck) {
    result.error = statusError
      ? ("quarantine_status update failed: " + String((statusError && statusError.message) || statusError))
      : "quarantine_status did not stick as TOMBSTONE";
  }
  return result;
}

async function refreshPackedShelf(env) {
  try {
    await refreshPackedIndex(env);
    return { index_refreshed: true };
  } catch (err) {
    return {
      index_refreshed: false,
      warning: "packed library index refresh failed: " + String((err && err.message) || err || "unknown"),
    };
  }
}

export async function tombstoneBatch(env, { recordIds, probes, damaged, reason, signed, request } = {}) {
  const scan = (probes || damaged) ? await scanTombstoneCandidates(env) : null;
  const ids = [];
  const seen = new Set();
  function add(id) {
    const key = String(id || "").trim().toUpperCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    ids.push(key);
  }
  for (const id of recordIds || []) add(id);
  if (probes && scan) for (const row of scan.probes) add(row.record_id);
  if (damaged && scan) for (const row of scan.damaged) add(row.record_id);
  const results = [];
  for (const id of ids) {
    const row = (scan && ((scan.probes || []).find((p) => p.record_id === id) || (scan.damaged || []).find((p) => p.record_id === id))) || null;
    const why = String(reason || "").trim()
      || (row && row.reason)
      || (row && row.reasons && row.reasons.join("; "))
      || (probes ? "stray probe record" : damaged ? "damaged file" : "operator tombstone");
    const kind = probes && (!damaged || (scan && scan.probes.some((p) => p.record_id === id)))
      ? "probe"
      : (damaged ? "damaged" : "operator");
    try {
      results.push(await tombstoneRecord(env, { recordId: id, reason: why, kind, signed, request }));
    } catch (err) {
      results.push({ ok: false, record_id: id, error: err && err.message ? err.message : "tombstone failed" });
    }
  }
  const packed = await refreshPackedShelf(env);
  const index = await refreshTombstoneIndex(env);
  const out = {
    ok: results.every((r) => r.ok),
    never_delete: true,
    append_only: true,
    count: results.length,
    tombstoned: results.filter((r) => r.ok).length,
    results,
    index_count: index.count,
    index_refreshed: packed.index_refreshed,
  };
  if (packed.warning) out.warnings = [packed.warning];
  return out;
}

export async function findTombstonedPaper(env, shelf, slug) {
  const wantShelf = String(shelf || "").toLowerCase() === "aziel" ? "aziel" : "corpus";
  const wantSlug = String(slug || "").trim().toLowerCase();
  if (!wantSlug) return null;
  const rows = await listTombstoneRows(env);
  const stamped = stampPermalinks(rows.map((row) => ({
    record_id: row.record_id,
    title: row.title,
    library: row.library,
    created_utc: row.filed_utc || row.created_utc,
  })));
  return stamped.find((row) => {
    const lib = String(row.library || "").toLowerCase() === "aziel" ? "aziel" : "corpus";
    return lib === wantShelf && String(row.permalink_slug || "").toLowerCase() === wantSlug;
  }) || null;
}

function tombstoneBanner(row) {
  const reason = esc(row.reason || "tombstoned");
  return "<div class=\"q-banner\">Tombstone — kept, not deleted. Reason: " + reason
    + ". This record is off the main library shelf. <a href=\"/tombstone/" + esc(row.record_id) + "\">Open the tombstone view</a>.</div>";
}

export function tombstoneIndexBody({ index, signed, operator, scan, error, notice } = {}) {
  const records = (index && index.records) || [];
  const err = error ? "<p class=\"bad\">" + esc(error) + "</p>" : "";
  const note = notice ? "<p class=\"muted\">" + esc(notice) + "</p>" : "";
  const list = records.length
    ? "<div class=\"shelf\">" + records.map((row) => {
      return "<article class=\"doc\"><span class=\"q-badge stop\">Tombstone</span><h3><a href=\"/tombstone/" + esc(row.record_id) + "\">"
        + esc(row.title || row.record_id) + "</a></h3><p class=\"meta\">" + esc(row.record_id)
        + (row.kind ? " · " + esc(row.kind) : "") + (row.tombstoned_utc ? " · " + esc(String(row.tombstoned_utc).replace("T", " ").slice(0, 16)) : "")
        + "</p><p class=\"excerpt\">" + esc(row.reason || "") + "</p><p class=\"doc-actions\"><a class=\"button\" href=\"/tombstone/" + esc(row.record_id)
        + "\">View tombstone</a><a class=\"button ghost\" href=\"/record/" + esc(row.record_id) + "\">Original record</a></p></article>";
    }).join("") + "</div>"
    : "<p class=\"muted\">No tombstoned records.</p>";
  let operatorHtml = "";
  if (operator) {
    const probes = (scan && scan.probes) || [];
    const damaged = (scan && scan.damaged) || [];
    operatorHtml = "<div class=\"card\"><h2>Operator tombstone</h2>"
      + "<p class=\"muted\">Marks a record tombstoned. The file and ledger stay. PUT, PATCH, and DELETE remain rejected.</p>"
      + "<form method=\"post\" action=\"/tombstone\"><label>Record id <input name=\"record_id\" required placeholder=\"AZDOC-…\"></label>"
      + "<label>Reason <input name=\"reason\" required placeholder=\"stray probe or damaged file\"></label>"
      + "<p><button type=\"submit\">Tombstone record</button></p></form>"
      + "<form method=\"post\" action=\"/tombstone\"><input type=\"hidden\" name=\"batch\" value=\"probes\">"
      + "<p><button type=\"submit\">Batch-tombstone probe records</button></p></form>"
      + "<form method=\"post\" action=\"/tombstone\"><input type=\"hidden\" name=\"batch\" value=\"damaged\">"
      + "<p><button type=\"submit\">Batch-tombstone damaged files</button></p></form>"
      + "<h3>Probe candidates</h3>"
      + (probes.length ? "<ul>" + probes.map((p) => "<li>" + esc(p.record_id) + " · " + esc(p.title || "") + " · " + esc(p.reason) + "</li>").join("") + "</ul>" : "<p class=\"muted\">No probe candidates on this scan.</p>")
      + "<h3>Damaged candidates</h3>"
      + (damaged.length ? "<ul>" + damaged.map((p) => "<li>" + esc(p.record_id) + " · " + esc((p.reasons || []).join("; ")) + "</li>").join("") + "</ul>" : "<p class=\"muted\">No damaged candidates on this scan.</p>")
      + "</div>";
  } else if (signed) {
    operatorHtml = "<p class=\"muted\">Operator session required to tombstone a record.</p>";
  }
  return "<section class=\"hero\"><h1>Tombstone shelf</h1><p class=\"muted\">Non-delete quarantine. Records here still exist and stay viewable. They are kept off Aziel Library, Corpus, search, feeds, and sitemaps so they do not pollute the main catalog. Lamb Lens: Peace, Clarity, Service.</p></section>"
    + err + note
    + "<div class=\"card\"><p class=\"meta\">" + records.length + " tombstoned · never_delete true · append-only</p>"
    + "<p class=\"machine-cites\"><a href=\"/v1/tombstone\">/v1/tombstone</a><a href=\"/quarantine\">/quarantine</a></p></div>"
    + list + operatorHtml;
}

export function tombstoneRecordBody({ row, record, tombstone } = {}) {
  if (!row && !record) return "<div class=\"card\"><h2>Not found</h2><p>That tombstone is not on this shelf.</p></div>";
  const rec = record || row;
  const stone = tombstone || row || {};
  const id = rec.record_id || stone.record_id;
  const body = String(rec.body || "").slice(0, 4000);
  return "<section class=\"hero\"><span class=\"q-badge stop\">Tombstone</span> <h1>" + esc(rec.title || id) + "</h1>"
    + "<p class=\"muted\">Kept, not deleted. Off the main library shelf.</p></section>"
    + tombstoneBanner({ record_id: id, reason: stone.reason })
    + "<div class=\"card\"><h2>Tombstone receipt</h2><dl>"
    + "<dt>Record</dt><dd>" + esc(id) + "</dd>"
    + "<dt>Reason</dt><dd>" + esc(stone.reason || "") + "</dd>"
    + "<dt>Kind</dt><dd>" + esc(stone.kind || "") + "</dd>"
    + "<dt>Tombstoned</dt><dd>" + esc(stone.created_utc || stone.tombstoned_utc || "") + "</dd>"
    + "<dt>Ledger</dt><dd>" + esc(stone.ledger_entry_hash || "") + "</dd>"
    + "<dt>Document chain</dt><dd>" + esc(stone.document_entry_hash || "") + "</dd>"
    + "<dt>SHA-256</dt><dd>" + esc(rec.content_sha256 || "") + "</dd>"
    + "<dt>never_delete</dt><dd>true</dd>"
    + "</dl>"
    + "<p class=\"record-actions\"><a class=\"button\" href=\"/record/" + esc(id) + "\">Original record</a>"
    + "<a class=\"button ghost\" href=\"/file/" + esc(id) + "\">File</a>"
    + "<a class=\"button ghost\" href=\"/tombstone\">Tombstone shelf</a></p></div>"
    + (body ? "<div class=\"card\"><h2>Original record data</h2><pre class=\"verify\">" + esc(body) + "</pre></div>" : "<div class=\"card\"><h2>Original record data</h2><p class=\"muted\">No stored text excerpt. The original file remains at /file/" + esc(id) + ".</p></div>");
}

async function parseTombstoneBody(request) {
  const ct = String(request.headers.get("Content-Type") || "");
  if (ct.includes("application/json")) {
    try { return await request.json(); } catch { return {}; }
  }
  try {
    const form = await request.formData();
    const ids = form.getAll("record_id").concat(form.getAll("record_ids")).map((v) => String(v || "").trim()).filter(Boolean);
    return {
      record_id: form.get("record_id") || ids[0] || "",
      record_ids: ids,
      reason: form.get("reason") || "",
      kind: form.get("kind") || "",
      batch: form.get("batch") || "",
      probes: form.get("probes") === "1" || form.get("batch") === "probes",
      damaged: form.get("damaged") === "1" || form.get("batch") === "damaged",
    };
  } catch {
    return {};
  }
}

function wantsHtml(request) {
  const accept = String(request.headers.get("Accept") || "");
  return accept.includes("text/html") || !accept.includes("application/json");
}

export async function handleTombstoneApi(request, url, env, signed) {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path !== "/v1/tombstone" && path !== "/v1/tombstone/scan" && !path.startsWith("/v1/tombstone/") && path !== "/v1/operator/tombstone" && path !== "/v1/operator/tombstone/batch" && path !== "/v1/operator/tombstone/scan") {
    return null;
  }
  if (request.method === "OPTIONS") return json({ ok: true });
  if (path === "/v1/tombstone" && (request.method === "GET" || request.method === "HEAD")) {
    const index = await readTombstoneIndex(env);
    if (request.method === "HEAD") return new Response(null, { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", ...cors() } });
    return json({ ok: true, ...index });
  }
  const one = path.match(/^\/v1\/tombstone\/([^/]+)$/);
  if (one && (request.method === "GET" || request.method === "HEAD")) {
    const id = decodeURIComponent(one[1]).toUpperCase();
    if (id === "SCAN") {
      /* handled below */
    } else {
      const record = await loadRecord(env, id);
      const stone = await latestTombstone(env, id);
      if (!record || (!stone && !isTombstoned(record))) return json({ error: "not found" }, 404);
      if (request.method === "HEAD") return new Response(null, { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", ...cors() } });
      return json({
        ok: true,
        never_delete: true,
        tombstone: stone || { record_id: id, reason: "tombstoned", kind: "operator" },
        record: {
          record_id: record.record_id,
          title: record.title,
          library: record.library,
          filename: record.filename,
          author: record.author,
          content_sha256: record.content_sha256,
          body: record.body,
          quarantine_status: record.quarantine_status,
          created_utc: record.created_utc,
        },
        href: "/tombstone/" + id,
        record_href: "/record/" + id,
      });
    }
  }
  const scanPath = path === "/v1/tombstone/scan" || path === "/v1/operator/tombstone/scan";
  if (scanPath && (request.method === "GET" || request.method === "HEAD")) {
    if (!(await operatorWho(signed, request, env))) return json({ error: "operator token or operator session required" }, signed ? 403 : 401);
    const scan = await scanTombstoneCandidates(env);
    if (request.method === "HEAD") return new Response(null, { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", ...cors() } });
    return json(scan);
  }
  if ((path === "/v1/operator/tombstone" || path === "/v1/operator/tombstone/batch") && request.method === "POST") {
    if (!(await operatorWho(signed, request, env))) return json({ error: "operator token or operator session required" }, signed ? 403 : 401);
    const body = await parseTombstoneBody(request);
    try {
      if (path.endsWith("/batch") || body.probes || body.damaged || (Array.isArray(body.record_ids) && body.record_ids.length > 1)) {
        return json(await tombstoneBatch(env, {
          recordIds: body.record_ids || body.ids || (body.record_id ? [body.record_id] : []),
          probes: !!body.probes,
          damaged: !!body.damaged,
          reason: body.reason,
          signed,
          request,
        }));
      }
      const result = await tombstoneRecord(env, {
        recordId: body.record_id || body.id,
        reason: body.reason,
        kind: body.kind,
        signed,
        request,
      });
      const packed = await refreshPackedShelf(env);
      await refreshTombstoneIndex(env);
      result.index_refreshed = packed.index_refreshed;
      if (packed.warning) result.warnings = [...(result.warnings || []), packed.warning];
      return json(result, result.ok ? 200 : 500);
    } catch (err) {
      return json({ error: err && err.message ? err.message : "tombstone failed" }, err && err.status ? err.status : 400);
    }
  }
  if (request.method === "PUT" || request.method === "PATCH" || request.method === "DELETE") {
    return json({ error: "records are append-only; PUT/PATCH/DELETE are rejected" }, 405);
  }
  return json({ error: "not found" }, 404);
}

export async function handleTombstonePages(request, url, env, signed, page, pageHtml) {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const alias = path === "/quarantine" || path.startsWith("/quarantine/");
  const tomb = path === "/tombstone" || path.startsWith("/tombstone/");
  if (!alias && !tomb) return null;
  const method = request.method;
  if (method === "PUT" || method === "PATCH" || method === "DELETE") {
    return json({ error: "records are append-only; PUT/PATCH/DELETE are rejected" }, 405);
  }
  if (alias && (method === "GET" || method === "HEAD")) {
    const dest = path === "/quarantine" ? "/tombstone" : "/tombstone/" + path.slice("/quarantine/".length);
    return new Response(null, { status: 308, headers: { Location: dest, "Cache-Control": "public, s-maxage=86400", ...cors() } });
  }
  const operator = !!(await operatorWho(signed, request, env));
  if (path === "/tombstone" && method === "POST") {
    if (!operator) {
      const body = tombstoneIndexBody({ index: await readTombstoneIndex(env), signed, operator, error: "Operator token or operator session required." });
      return pageHtml(page("Tombstone shelf", body, { signed, path: "/tombstone", kind: "tombstone" }), { status: signed ? 403 : 401, cacheControl: "no-store" });
    }
    const fields = await parseTombstoneBody(request);
    try {
      if (fields.probes || fields.damaged || fields.batch) {
        const batch = await tombstoneBatch(env, {
          recordIds: fields.record_ids,
          probes: !!fields.probes,
          damaged: !!fields.damaged,
          reason: fields.reason,
          signed,
          request,
        });
        if (!batch.ok || batch.index_refreshed === false) {
          const scan = await scanTombstoneCandidates(env);
          const body = tombstoneIndexBody({
            index: await readTombstoneIndex(env),
            signed,
            operator,
            scan,
            error: batch.ok ? "" : "One or more records did not tombstone.",
            notice: batch.index_refreshed === false ? ((batch.warnings && batch.warnings[0]) || "Packed library index refresh failed.") : "",
          });
          return pageHtml(page("Tombstone shelf", body, { signed, path: "/tombstone", kind: "tombstone" }), { status: batch.ok ? 200 : 500, cacheControl: "no-store" });
        }
      } else {
        const one = await tombstoneRecord(env, {
          recordId: fields.record_id,
          reason: fields.reason || "operator tombstone",
          kind: fields.kind,
          signed,
          request,
        });
        if (!one.ok) {
          const err = new Error(one.error || "tombstone status did not stick");
          err.status = 500;
          throw err;
        }
        const packed = await refreshPackedShelf(env);
        await refreshTombstoneIndex(env);
        if (!packed.index_refreshed) {
          const scan = await scanTombstoneCandidates(env);
          const body = tombstoneIndexBody({
            index: await readTombstoneIndex(env),
            signed,
            operator,
            scan,
            notice: packed.warning || "Packed library index refresh failed.",
          });
          return pageHtml(page("Tombstone shelf", body, { signed, path: "/tombstone", kind: "tombstone" }), { cacheControl: "no-store" });
        }
      }
      return new Response(null, { status: 303, headers: { Location: "/tombstone", "Cache-Control": "no-store" } });
    } catch (err) {
      const scan = await scanTombstoneCandidates(env);
      const body = tombstoneIndexBody({
        index: await readTombstoneIndex(env),
        signed,
        operator,
        scan,
        error: err && err.message ? err.message : "tombstone failed",
      });
      return pageHtml(page("Tombstone shelf", body, { signed, path: "/tombstone", kind: "tombstone" }), { status: err && err.status ? err.status : 400, cacheControl: "no-store" });
    }
  }
  if (path === "/tombstone" && (method === "GET" || method === "HEAD")) {
    const index = await readTombstoneIndex(env);
    const scan = operator ? await scanTombstoneCandidates(env) : null;
    const html = page("Tombstone shelf", tombstoneIndexBody({ index, signed, operator, scan }), { signed, path: "/tombstone", kind: "tombstone" });
    return pageHtml(html, { cacheControl: "no-store", headers: { "X-Robots-Tag": "noindex, follow" } });
  }
  const one = path.match(/^\/tombstone\/([^/]+)$/);
  if (one && (method === "GET" || method === "HEAD")) {
    const id = decodeURIComponent(one[1]).toUpperCase();
    const record = await loadRecord(env, id);
    const stone = await latestTombstone(env, id);
    if (!record || (!stone && !isTombstoned(record))) {
      return pageHtml(page("Tombstone", tombstoneRecordBody({}), { signed, path, kind: "tombstone" }), { status: 404, cacheControl: "no-store" });
    }
    const html = page("Tombstone " + id, tombstoneRecordBody({ record, tombstone: stone || { record_id: id, reason: "tombstoned" } }), { signed, path, kind: "tombstone" });
    return pageHtml(html, { cacheControl: "no-store", headers: { "X-Robots-Tag": "noindex, follow" } });
  }
  return null;
}

