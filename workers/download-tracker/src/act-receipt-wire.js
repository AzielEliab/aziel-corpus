/**
 * ACT-RECEIPT-1.0 wire schema act-receipt-wire/1.
 *
 * Cross-repo contract with the runtime publisher (library receipts).
 * Both sides hash one preimage:
 *   { previous_hash, request, output, event }
 * Canonical bytes are UTF-8 JSON, keys sorted, then SHA-256 hex.
 * A supplied hash that does not match those bytes is refused.
 * Author: Aziel Eliab.
 */
import { createHash } from "node:crypto";
import { hashPayload } from "./ledger.js";

export const ACT_RECEIPT_SPEC = "ACT-RECEIPT-1.0";
export const ACT_WIRE_SCHEMA = "act-receipt-wire/1";
export const RUNTIME_VERSION = "2.7.0";
export const ZERO_HASH = "0".repeat(64);
const HEX64 = /^[a-f0-9]{64}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const OUTCOMES = new Set(["retry", "failed", "completed"]);

export const ACT_EVENT_KEYS = Object.freeze([
  "surface",
  "path",
  "method",
  "status",
  "tool",
  "spec",
  "runtime_version",
  "request_id",
  "attempt_n",
  "parent_receipt_id",
  "correlation_id",
  "outcome",
]);

const REQUIRED_EVENT = Object.freeze([
  "surface",
  "path",
  "method",
  "status",
  "tool",
  "spec",
  "runtime_version",
]);

const META_DENY = new Set([
  "user",
  "email",
  "ip",
  "geo",
  "lat",
  "lon",
  "latitude",
  "longitude",
  "address",
  "cookie",
  "cookies",
  "token",
  "tokens",
  "legal_name",
  "legalname",
  "legal-name",
  "device",
  "location",
]);

const META_KEEP = ["surface", "path", "method", "status", "tool", "spec", "runtime_version", "event"];

export function canonicalActJson(value) {
  if (value === undefined) return undefined;
  if (value === null) return "null";
  const t = typeof value;
  if (t === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite");
    return JSON.stringify(value);
  }
  if (t === "boolean") return value ? "true" : "false";
  if (t === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((item) => canonicalActJson(item)).join(",") + "]";
  if (t === "object") {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalActJson(value[k])).join(",") + "}";
  }
  throw new Error("cannot canonicalize " + t);
}

export function hashActWire(unsigned) {
  return createHash("sha256").update(canonicalActJson(unsigned), "utf8").digest("hex");
}

export function oneSentence(text) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  const m = s.match(/^.*?[.!?](?:\s|$)/);
  return (m ? m[0] : s).trim();
}

export function sanitizeMeta(meta) {
  const src = meta && typeof meta === "object" && !Array.isArray(meta) ? meta : {};
  const out = {};
  for (const [rawKey, value] of Object.entries(src)) {
    const key = String(rawKey || "").trim();
    if (!key || META_DENY.has(key.toLowerCase().replace(/[\s-]/g, "_"))) continue;
    if (value == null || value === "") continue;
    if (typeof value === "object") continue;
    if (META_KEEP.includes(key) || !META_DENY.has(key.toLowerCase())) {
      if (META_KEEP.includes(key)) out[key] = String(value);
    }
  }
  return out;
}

function refuse(code, error) {
  return { ok: false, code, error };
}

function legacyMetadata(input, runtimeVersion) {
  const clean = sanitizeMeta(input);
  const meta = {
    spec: ACT_RECEIPT_SPEC,
    runtime_version: String(clean.runtime_version || runtimeVersion || RUNTIME_VERSION),
  };
  if (clean.surface) meta.surface = String(clean.surface);
  if (clean.path) meta.path = String(clean.path);
  if (clean.method) meta.method = String(clean.method).toUpperCase();
  if (clean.status != null && clean.status !== "") meta.status = String(clean.status);
  if (clean.tool) meta.tool = String(clean.tool);
  return meta;
}

function receiptId(hash) {
  return "AZACT-" + String(hash || "").slice(0, 16);
}

export function isActWireBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  if (body.schema != null) return true;
  if (body.event != null) return true;
  if (typeof body.request === "string") return true;
  if (typeof body.hash === "string" && HEX64.test(body.hash)) return true;
  return false;
}

function stringField(value, max) {
  if (typeof value !== "string") return null;
  if (value.length > max) return null;
  return value;
}

function projectEvent(event) {
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    return refuse("ACT-SCHEMA", "event must be an object");
  }
  const allowed = new Set(ACT_EVENT_KEYS);
  for (const key of Object.keys(event)) {
    if (!allowed.has(key)) return refuse("ACT-SCHEMA", "event field is not in the schema");
  }
  for (const key of REQUIRED_EVENT) {
    if (!Object.prototype.hasOwnProperty.call(event, key)) {
      return refuse("ACT-SCHEMA", "event is missing " + key);
    }
  }
  const surface = stringField(event.surface, 64);
  const path = stringField(event.path, 256);
  const method = stringField(event.method, 16);
  const tool = stringField(event.tool, 80);
  const spec = stringField(event.spec, 64);
  const runtime_version = stringField(event.runtime_version, 64);
  if (surface == null || path == null || method == null || tool == null || runtime_version == null) {
    return refuse("ACT-SCHEMA", "event fields have the wrong type");
  }
  if (spec !== ACT_RECEIPT_SPEC) return refuse("ACT-SCHEMA", "event spec is not " + ACT_RECEIPT_SPEC);
  if (typeof event.status !== "number" || !Number.isInteger(event.status) || event.status < 0 || event.status > 999) {
    return refuse("ACT-SCHEMA", "event status must be an integer");
  }
  const out = { surface, path, method, status: event.status, tool, spec, runtime_version };
  if (Object.prototype.hasOwnProperty.call(event, "request_id")) {
    if (typeof event.request_id !== "string" || !ID_RE.test(event.request_id)) {
      return refuse("ACT-SCHEMA", "request_id is not in the schema");
    }
    out.request_id = event.request_id;
  }
  if (Object.prototype.hasOwnProperty.call(event, "attempt_n")) {
    const n = event.attempt_n;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 100000) {
      return refuse("ACT-SCHEMA", "attempt_n is not in the schema");
    }
    out.attempt_n = n;
  }
  if (Object.prototype.hasOwnProperty.call(event, "parent_receipt_id")) {
    if (event.parent_receipt_id !== null && (typeof event.parent_receipt_id !== "string" || !ID_RE.test(event.parent_receipt_id))) {
      return refuse("ACT-SCHEMA", "parent_receipt_id is not in the schema");
    }
    out.parent_receipt_id = event.parent_receipt_id;
  }
  if (Object.prototype.hasOwnProperty.call(event, "correlation_id")) {
    if (typeof event.correlation_id !== "string" || !ID_RE.test(event.correlation_id)) {
      return refuse("ACT-SCHEMA", "correlation_id is not in the schema");
    }
    out.correlation_id = event.correlation_id;
  }
  if (Object.prototype.hasOwnProperty.call(event, "outcome")) {
    if (typeof event.outcome !== "string" || !OUTCOMES.has(event.outcome)) {
      return refuse("ACT-SCHEMA", "outcome is not in the schema");
    }
    out.outcome = event.outcome;
  }
  return { ok: true, event: out };
}

function displayMeta(event) {
  const meta = {};
  for (const key of ["surface", "path", "method", "status", "tool", "spec", "runtime_version"]) {
    if (event[key] == null || event[key] === "") continue;
    meta[key] = String(event[key]);
  }
  return meta;
}

function planWire(body, tip) {
  if (body.spec != null && body.spec !== ACT_RECEIPT_SPEC) return refuse("ACT-SCHEMA", "spec is not " + ACT_RECEIPT_SPEC);
  if (body.schema != null && body.schema !== ACT_WIRE_SCHEMA) return refuse("ACT-SCHEMA", "schema is not " + ACT_WIRE_SCHEMA);
  const request = typeof body.request === "string" ? body.request : (typeof body.action === "string" ? body.action : "");
  const output = typeof body.output === "string" ? body.output : "";
  if (typeof body.request === "string" && typeof body.action === "string" && body.action !== body.request) {
    return refuse("ACT-SCHEMA", "action and request differ");
  }
  if (!request || !output || request.length > 512 || output.length > 512) {
    return refuse("ACT-SCHEMA", "request and output are required");
  }
  if (typeof body.previous_hash !== "string" || !HEX64.test(body.previous_hash)) {
    return refuse("ACT-SCHEMA", "previous_hash must be 64 lowercase hex");
  }
  if (typeof body.hash !== "string" || !HEX64.test(body.hash)) {
    return refuse("ACT-SCHEMA", "hash must be 64 lowercase hex");
  }
  const projected = projectEvent(body.event);
  if (!projected.ok) return projected;
  const unsigned = {
    previous_hash: body.previous_hash,
    request,
    output,
    event: projected.event,
  };
  let canonical = "";
  let hash = "";
  try {
    canonical = canonicalActJson(unsigned);
    hash = createHash("sha256").update(canonical, "utf8").digest("hex");
  } catch {
    return refuse("ACT-SCHEMA", "event cannot be hashed");
  }
  if (hash !== body.hash) return refuse("ACT-HASH-MISMATCH", "hash does not match the canonical preimage");
  const isolated = body.previous_hash !== String(tip || ZERO_HASH);
  const stored = {
    id: receiptId(hash),
    hash,
    entry_hash: hash,
    previous_hash: body.previous_hash,
    action: request,
    request,
    output,
    event: projected.event,
    metadata: displayMeta(projected.event),
    schema: ACT_WIRE_SCHEMA,
    isolated: isolated || undefined,
  };
  return { ok: true, hash, isolated, canonical, stored };
}

function planLegacy(body, tip, runtimeVersion) {
  const src = body && typeof body === "object" ? body : {};
  const action = oneSentence(src.action);
  const output = oneSentence(src.output);
  if (!action || !output) return { ok: false, error: "action and output are required" };
  const metadata = legacyMetadata({
    surface: src.surface,
    path: src.path,
    method: src.method,
    status: src.status,
    tool: src.tool,
    runtime_version: src.runtime_version,
    ...(src.metadata && typeof src.metadata === "object" ? src.metadata : {}),
  }, runtimeVersion);
  const claimed = String(src.previous_hash || tip || ZERO_HASH);
  const chainTip = String(tip || ZERO_HASH);
  const isolated = claimed !== chainTip;
  const previous_hash = isolated ? claimed : chainTip;
  const hash = hashPayload({ action, output, metadata, previous_hash });
  const stored = {
    id: receiptId(hash),
    hash,
    entry_hash: hash,
    previous_hash,
    action,
    output,
    metadata,
    isolated: isolated || undefined,
  };
  return { ok: true, hash, isolated, stored };
}

/** Pure append plan. tip is the current chain tip (64 zeros when empty). */
export function planReceipt(body, tip, opts = {}) {
  const src = body && typeof body === "object" ? body : {};
  if (isActWireBody(src)) return planWire(src, tip);
  return planLegacy(src, tip, opts.runtimeVersion || RUNTIME_VERSION);
}

export function receiptHash(row) {
  if (!row) return "";
  if (row.schema === ACT_WIRE_SCHEMA) {
    return hashActWire({
      previous_hash: String(row.previous_hash || ""),
      request: String(row.request || row.action || ""),
      output: String(row.output || ""),
      event: row.event,
    });
  }
  return hashPayload({
    action: row.action,
    output: row.output,
    metadata: row.metadata,
    previous_hash: row.previous_hash,
  });
}
