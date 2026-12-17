/**
 * ACT-RECEIPT-1.0 — public action receipts tab.
 * Origin: https://www.azielcorpuslibrary.net/receipts
 * Not a Softwares-tab product. Not GodLock. Not TemporalLock. Not local ChainLock.
 * Author: Aziel Eliab only.
 */
import { timingSafeEqual } from "node:crypto";
import { page } from "./ui.js";
import { corsHeaders, json } from "./runtime.js";
import { CANON_HOST, HUB_PERSON_ID } from "./seo.js";
import {
  CITE_RULE,
  LOCKSET_TIP,
  SURVIVE_RULE,
  ingestVerifyForm,
  ingestVerifyJson,
  matchPublishedTip,
} from "./ingest-receipt.js";
import {
  RECEIPTS_SITES_PATH,
  RECEIPTS_SITES_V1,
  aggregateCatalog,
  aggregateIndexHtml,
  aggregateSite,
  aggregateSiteHtml,
  aggregateSubtreeHtml,
  listFiledReceipts,
} from "./receipt-aggregate.js";
import {
  ACT_WIRE_SCHEMA,
  RUNTIME_VERSION,
  oneSentence,
  sanitizeMeta,
  planReceipt,
  receiptHash,
} from "./act-receipt-wire.js";
import { actReceiptsBinding, actReceiptsCall } from "./act-receipt-chain.js";

export { oneSentence, sanitizeMeta, RUNTIME_VERSION };

export const RECEIPTS_SPEC = "ACT-RECEIPT-1.0";
export const RECEIPTS_PATH = "/receipts";
export const ZERO = "0".repeat(64);
export const AUTHOR = "Aziel Eliab";

export const SISTER_SITES = Object.freeze([
  Object.freeze({ label: "azieleliab.com", origin: "https://www.azieleliab.com", path: "/receipts" }),
  Object.freeze({ label: "godlock.uk", origin: "https://godlock.uk", path: "/receipts" }),
  Object.freeze({ label: "hedidntjump.com", origin: "https://www.hedidntjump.com", path: "/receipts" }),
]);

const CHAIN_KEY = "act_receipt:chain";
const ISOLATED_KEY = "act_receipt:isolated";
const SISTERS_KEY = "act_receipt:sisters";
const ENTRY_PREFIX = "act_receipt:entry:";
const ID_PREFIX = "act_receipt:id:";

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function normPath(path) {
  return String(path || "").replace(/\/+$/, "") || "/";
}

export function shouldMint(method, path) {
  const verb = String(method || "").toUpperCase();
  const p = normPath(path);
  if (p === RECEIPTS_PATH || p === RECEIPTS_PATH + ".jsonl" || p.startsWith(RECEIPTS_PATH + "/")) return false;
  if (verb === "POST" && (p === "/event" || p.startsWith("/v1/") || p.startsWith("/runtime/"))) return true;
  if (verb === "GET" && (p === "/v1/search" || p === "/download" || p.startsWith("/download/"))) return true;
  if (p.includes("/fraggate")) return true;
  return false;
}

export function isReceiptsPath(path) {
  const p = normPath(path);
  if (p === RECEIPTS_PATH || p === RECEIPTS_PATH + ".jsonl") return true;
  if (p.startsWith(RECEIPTS_PATH + "/")) return true;
  if (p === "/v1/receipts" || p.startsWith("/v1/receipts/")) return true;
  return false;
}

/** Worker chrome routes for the human tab only — never /receipt or /v1. */
export function isReceiptsTabPath(path) {
  const p = normPath(path);
  if (p === RECEIPTS_PATH || p === RECEIPTS_PATH + ".jsonl") return true;
  return p.startsWith(RECEIPTS_PATH + "/");
}

function kv(env) {
  return env && env.DOWNLOADS && typeof env.DOWNLOADS.get === "function" && typeof env.DOWNLOADS.put === "function"
    ? env.DOWNLOADS
    : null;
}

function memChain() {
  if (!Array.isArray(globalThis.__AZ_ACTION_RECEIPTS)) globalThis.__AZ_ACTION_RECEIPTS = [];
  return globalThis.__AZ_ACTION_RECEIPTS;
}

function memIsolated() {
  if (!Array.isArray(globalThis.__AZ_ACTION_ISOLATED)) globalThis.__AZ_ACTION_ISOLATED = [];
  return globalThis.__AZ_ACTION_ISOLATED;
}

function emptyMeta() {
  return { spec: RECEIPTS_SPEC, runtime_version: RUNTIME_VERSION };
}

function receiptId(hash) {
  return "AZACT-" + String(hash || "").slice(0, 16);
}

function toPublic(row) {
  if (!row) return null;
  const hash = String(row.hash || row.entry_hash || "");
  const out = {
    id: String(row.id || receiptId(hash)),
    hash,
    entry_hash: hash,
    previous_hash: String(row.previous_hash || ZERO),
    action: String(row.action || row.request || ""),
    output: String(row.output || ""),
    metadata: row.metadata && typeof row.metadata === "object" ? { ...row.metadata } : emptyMeta(),
    isolated: row.isolated ? true : undefined,
  };
  if (row.schema) out.schema = String(row.schema);
  if (row.request) out.request = String(row.request);
  if (row.event && typeof row.event === "object" && !Array.isArray(row.event)) out.event = { ...row.event };
  return out;
}

async function readJson(store, key, fallback) {
  try {
    const raw = await store.get(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function chainUnavailable(routed) {
  return {
    ok: false,
    code: (routed && routed.code) || "ACT-CHAIN-UNAVAILABLE",
    error: (routed && routed.error) || "receipt chain unavailable",
    spec: RECEIPTS_SPEC,
    entries: 0,
    tip: ZERO,
    errors: ["receipt chain unavailable"],
  };
}

async function loadChainRows(env) {
  if (actReceiptsBinding(env)) {
    const routed = await actReceiptsCall(env, "chain", {});
    if (!routed || routed.ok === false) throw Object.assign(new Error("receipt chain unavailable"), { code: "ACT-CHAIN-UNAVAILABLE" });
    return (routed.rows || []).map(toPublic).filter(Boolean);
  }
  const store = kv(env);
  if (!store) return memChain().map(toPublic).filter(Boolean);
  const hashes = await readJson(store, CHAIN_KEY, []);
  const rows = [];
  for (const hash of hashes) {
    const row = await readJson(store, ENTRY_PREFIX + hash, null);
    if (row) rows.push(toPublic(row));
  }
  return rows;
}

async function loadIsolatedRows(env) {
  if (actReceiptsBinding(env)) {
    const routed = await actReceiptsCall(env, "isolated", {});
    if (!routed || routed.ok === false) {
      throw Object.assign(new Error("receipt chain unavailable"), { code: "ACT-CHAIN-UNAVAILABLE" });
    }
    return (routed.rows || []).map(toPublic).filter(Boolean);
  }
  const store = kv(env);
  if (!store) return memIsolated().map(toPublic).filter(Boolean);
  const hashes = await readJson(store, ISOLATED_KEY, []);
  const rows = [];
  for (const hash of hashes) {
    const row = await readJson(store, ENTRY_PREFIX + hash, null);
    if (row) rows.push(toPublic({ ...row, isolated: true }));
  }
  return rows;
}

// Fallback when ACT_RECEIPTS is not bound. Production appends go through
// ActReceiptChain (one row per receipt, one transaction). This index write is
// serialized in-process only.
async function persistReceipt(env, receipt, isolated) {
  const store = kv(env);
  if (!store) {
    const bag = isolated ? memIsolated() : memChain();
    bag.push(receipt);
    return;
  }
  await store.put(ENTRY_PREFIX + receipt.hash, JSON.stringify(receipt));
  await store.put(ID_PREFIX + receipt.id, receipt.hash);
  const key = isolated ? ISOLATED_KEY : CHAIN_KEY;
  const hashes = await readJson(store, key, []);
  hashes.push(receipt.hash);
  await store.put(key, JSON.stringify(hashes));
}

async function chainTip(env) {
  const rows = await loadChainRows(env);
  return rows.length ? rows[rows.length - 1].hash : ZERO;
}

let localTail = Promise.resolve();

function enqueueLocal(fn) {
  const run = localTail.then(fn, fn);
  localTail = run.then(() => undefined, () => undefined);
  return run;
}

async function appendLocal(env, body) {
  const tip = await chainTip(env);
  const planned = planReceipt(body, tip, { runtimeVersion: RUNTIME_VERSION });
  if (!planned.ok) return planned;
  const existing = await getReceipt(env, planned.hash);
  if (existing) {
    return {
      ok: !existing.isolated,
      isolated: !!existing.isolated,
      replay: true,
      hash: existing.hash,
      schema: existing.schema,
      receipt: existing,
    };
  }
  await persistReceipt(env, planned.stored, planned.isolated);
  return {
    ok: !planned.isolated,
    isolated: !!planned.isolated,
    hash: planned.hash,
    schema: planned.stored.schema,
    receipt: toPublic(planned.stored),
  };
}

async function appendViaDo(env, body) {
  const routed = await actReceiptsCall(env, "append", { body });
  if (!routed) return chainUnavailable();
  if (routed.receipt) routed.receipt = toPublic(routed.receipt);
  return routed;
}

export async function appendActionReceipt(env, body) {
  if (actReceiptsBinding(env)) return appendViaDo(env, body);
  return enqueueLocal(() => appendLocal(env, body));
}

export async function listReceipts(env, limit = 50) {
  const rows = await loadChainRows(env);
  const newest = rows.slice().reverse();
  const n = Number(limit);
  if (Number.isFinite(n) && n > 0) return newest.slice(0, n);
  return newest;
}

export async function getReceipt(env, key) {
  const want = String(key || "").trim();
  if (!want) return null;
  if (actReceiptsBinding(env)) {
    const routed = await actReceiptsCall(env, "get", { key: want });
    if (!routed || routed.ok === false) {
      throw Object.assign(new Error("receipt chain unavailable"), { code: (routed && routed.code) || "ACT-CHAIN-UNAVAILABLE" });
    }
    return routed.row ? toPublic(routed.row) : null;
  }
  const store = kv(env);
  if (store) {
    if (want.startsWith("AZACT-")) {
      const hash = await store.get(ID_PREFIX + want);
      if (hash) {
        const row = await readJson(store, ENTRY_PREFIX + hash, null);
        if (row) return toPublic(row);
      }
    }
    const byHash = await readJson(store, ENTRY_PREFIX + want, null);
    if (byHash) return toPublic(byHash);
  }
  const all = [...memChain(), ...memIsolated(), ...(store ? [] : await loadChainRows(env))];
  return all.map(toPublic).find((row) => row && (row.hash === want || row.id === want || row.entry_hash === want)) || null;
}

export async function verifyActionChain(env) {
  if (actReceiptsBinding(env)) {
    const routed = await actReceiptsCall(env, "verify", {});
    if (!routed || routed.ok == null) return chainUnavailable(routed);
    return routed;
  }
  const rows = await loadChainRows(env);
  const errors = [];
  let expectedPrev = ZERO;
  rows.forEach((row, i) => {
    if (!row) {
      errors.push("missing receipt at index " + i);
      return;
    }
    if (String(row.previous_hash) !== expectedPrev) {
      errors.push("previous_hash mismatch at " + (row.hash || i));
    }
    const recomputed = receiptHash(row);
    if (recomputed !== row.hash && recomputed !== row.entry_hash) {
      errors.push("entry_hash mismatch at " + (row.hash || i));
    }
    expectedPrev = row.hash || row.entry_hash || expectedPrev;
  });
  return {
    ok: errors.length === 0,
    spec: RECEIPTS_SPEC,
    entries: rows.length,
    tip: rows.length ? rows[rows.length - 1].hash : ZERO,
    errors,
  };
}

export function receiptsDataset(tip) {
  return {
    "@context": "https://schema.org",
    "@type": "Dataset",
    name: "ACT-RECEIPT-1.0 public action receipts",
    url: CANON_HOST + RECEIPTS_PATH,
    description: "Hash-linked, append-only public action receipts on Aziel Digital Library. Four fields only. Author Aziel Eliab.",
    creator: { "@id": HUB_PERSON_ID },
    author: { "@id": HUB_PERSON_ID },
    license: "https://www.apache.org/licenses/LICENSE-2.0",
    isAccessibleForFree: true,
    identifier: tip && tip !== ZERO ? tip : RECEIPTS_SPEC,
  };
}

function metaLine(meta) {
  const m = meta || {};
  return ["surface", "path", "method", "status", "tool", "spec", "runtime_version"]
    .filter((k) => m[k])
    .map((k) => k + "=" + m[k])
    .join(" · ");
}

function receiptCard(row, { tip } = {}) {
  const rec = toPublic(row);
  if (!rec) return "";
  const href = RECEIPTS_PATH + "/" + encodeURIComponent(rec.hash);
  const tipMark = tip && rec.hash === tip ? ` <span class="pill ok">tip</span>` : "";
  return (
    `<article class="card" id="${esc(rec.id)}">` +
    `<p class="muted">hash${tipMark}</p>` +
    `<p><a href="${esc(href)}"><code>${esc(rec.hash)}</code></a> · <code>${esc(rec.id)}</code></p>` +
    `<p><strong>Action.</strong> ${esc(rec.action)}</p>` +
    `<p><strong>Output.</strong> ${esc(rec.output)}</p>` +
    `<p class="muted"><strong>Event.</strong> ${esc(metaLine(rec.metadata) || "spec=" + RECEIPTS_SPEC)}</p>` +
    `<p class="muted">previous_hash <code>${esc(rec.previous_hash)}</code></p>` +
    `</article>`
  );
}

export function receiptsBody({ rows = [], isolated = [], verify, sisters = SISTER_SITES, tip } = {}) {
  const list = rows || [];
  const chainTipHash = tip || (list[0] && list[0].hash) || ZERO;
  const tipRow = list.find((row) => row && row.hash === chainTipHash) || list[0] || null;
  const tipHtml = tipRow
    ? receiptCard(tipRow, { tip: chainTipHash })
    : `<div class="card"><p class="muted">No public action receipts on this origin yet. The chain is empty and verifies against ${esc(ZERO.slice(0, 8))}… genesis.</p></div>`;
  const listHtml = list.length
    ? list.map((row) => receiptCard(row, { tip: chainTipHash })).join("")
    : `<div class="card"><p class="muted">Newest-first list is empty.</p></div>`;
  const isolatedHtml = isolated.length
    ? `<h2>Isolated</h2><p class="muted">Broken previous_hash rows stay off the main chain.</p>${isolated.map((row) => receiptCard(row)).join("")}`
    : "";
  const sisterHtml = (sisters || SISTER_SITES).map((site) => {
    const href = String(site.href || (site.origin + (site.path || RECEIPTS_PATH)));
    const label = site.label || href;
    const sisterTip = site.tip ? ` — tip <code>${esc(site.tip)}</code>` : "";
    return `<li><a href="${esc(href)}" rel="noopener noreferrer">${esc(label)}${esc(RECEIPTS_PATH)}</a>${sisterTip}</li>`;
  }).join("");
  const verifyHtml = verify
    ? `<p class="pill ${verify.ok ? "ok" : ""}">${verify.ok ? "chain verifies" : "chain failed"} · ${Number(verify.entries) || 0} entries</p>`
    : "";
  const tipMatch = verify && verify.tip_match ? verify.tip_match : null;
  const dataset = receiptsDataset(chainTipHash);
  return `<section class="hero">
<p class="pill">${esc(RECEIPTS_SPEC)}</p>
<h1>Receipts</h1>
<p>Public action receipts. Each row is four fields: hash, one sentence of the requested action, one sentence of the output given, and event metadata. previous_hash is the chain link. Not a Softwares-tab product. Not GodLock challenge receipts. Not TemporalLock. Not local ChainLock.</p>
<p class="muted">Published lockset tip <code>${esc(LOCKSET_TIP)}</code>. ${esc(CITE_RULE)}. ${esc(SURVIVE_RULE)}.</p>
${verifyHtml}
${ingestVerifyForm({ pasted: tipMatch && tipMatch.pasted, result: tipMatch })}
</section>
<h2>Chain tip</h2>
${tipHtml}
<h2>Newest first</h2>
${listHtml}
${isolatedHtml}
<div class="card">
<h2>Cross-lattice</h2>
<p class="muted">Sister <code>/receipts</code> tabs. Hash-chain previous_hash must verify on each origin. Tips are shown when present.</p>
<ul>${sisterHtml}</ul>
<p class="muted"><a href="${RECEIPTS_PATH}.jsonl">receipts.jsonl</a> · <a href="${RECEIPTS_PATH}/verify">verify</a></p>
</div>
${aggregateSubtreeHtml()}
<script type="application/ld+json">${JSON.stringify(dataset)}</script>`;
}

function wantsJson(request) {
  const accept = String((request && request.headers && request.headers.get("Accept")) || "");
  return /application\/json/i.test(accept) && !/text\/html/i.test(accept);
}

function htmlHeaders() {
  return {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store, max-age=0, must-revalidate",
    ...corsHeaders(),
  };
}

function tokenOk(request, env) {
  const got = String((request && request.headers && request.headers.get("x-aziel-receipt")) || "");
  const want = String((env && env.RECEIPT_APPEND_TOKEN) || "");
  if (!got || !want) return false;
  const left = Buffer.from(got, "utf8");
  const right = Buffer.from(want, "utf8");
  if (left.length !== right.length) return false;
  try {
    return timingSafeEqual(left, right);
  } catch {
    return false;
  }
}

async function loadSisterTips(env) {
  const store = kv(env);
  if (!store) {
    return SISTER_SITES.map((site) => ({ ...site, href: site.origin + site.path }));
  }
  const cached = await readJson(store, SISTERS_KEY, null);
  return SISTER_SITES.map((site) => {
    const hit = cached && cached[site.origin];
    return {
      ...site,
      href: site.origin + site.path,
      tip: hit && hit.tip ? String(hit.tip) : "",
    };
  });
}

function jsonldBundle(tip, receipts) {
  return {
    spec: RECEIPTS_SPEC,
    tip,
    lockset_tip: LOCKSET_TIP,
    cite_rule: CITE_RULE,
    survive_rule: SURVIVE_RULE,
    receipts,
    lattice: SISTER_SITES.map((site) => ({ origin: site.origin, receipts: site.origin + site.path })),
    jsonld: receiptsDataset(tip),
    author: AUTHOR,
  };
}

export async function handleReceipts(request, env) {
  const url = new URL(request.url);
  const path = normPath(url.pathname);
  const method = String(request.method || "GET").toUpperCase();

  if (method === "POST" && (path === "/v1/receipts" || path === "/v1/receipts/append")) {
    if (!tokenOk(request, env)) return json({ ok: false, error: "receipt append denied" }, 401);
    let body = {};
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: "JSON body required" }, 400);
    }
    const result = await appendActionReceipt(env, body);
    const status = result.ok ? 200 : result.isolated ? 200 : (result.code === "ACT-WRITE" || result.code === "ACT-IMPORT" || result.code === "ACT-INDEX-CORRUPT" || result.code === "ACT-CHAIN-UNAVAILABLE" ? 503 : 400);
    return json(result, status);
  }

  if ((method === "GET" || method === "HEAD") && path === "/v1/receipts/tip") {
    const verify = await verifyActionChain(env);
    return json({
      spec: RECEIPTS_SPEC,
      schema: ACT_WIRE_SCHEMA,
      hash: verify.tip || ZERO,
      tip: verify.tip || ZERO,
      entries: Number(verify.entries) || 0,
      ok: verify.ok === true,
    }, verify.ok ? 200 : 409);
  }

  if (method !== "GET" && method !== "HEAD") {
    return json({ ok: false, error: "method not allowed" }, 405);
  }

  if (path === RECEIPTS_SITES_PATH || path === RECEIPTS_SITES_V1) {
    const catalog = aggregateCatalog();
    if (path === RECEIPTS_SITES_V1 || wantsJson(request)) return json(catalog);
    const html = page("receipts", aggregateIndexHtml(), { path: RECEIPTS_SITES_PATH, kind: "receipts" });
    if (method === "HEAD") return new Response(null, { status: 200, headers: htmlHeaders() });
    return new Response(html, { status: 200, headers: htmlHeaders() });
  }

  const siteMatch = path.match(/^\/(?:v1\/)?receipts\/sites\/([a-z0-9][a-z0-9-]{0,40})$/);
  if (siteMatch) {
    const site = aggregateSite(siteMatch[1]);
    if (!site) {
      return json({
        ok: false,
        live: false,
        code: "AGGREGATE-SITE",
        decryption_complete: false,
        cap7_is_icann: false,
        paid_sat: "HELD",
        sat: false,
      }, 404);
    }
    const filed = await listFiledReceipts(env, site.slug);
    const status = filed.ok ? 200 : 503;
    if (path.startsWith("/v1/") || wantsJson(request)) {
      return json({
        ok: filed.ok,
        live: false,
        decryption_complete: false,
        cap7_is_icann: false,
        public_icann: false,
        resolves_to_hub: false,
        paid_sat: "HELD",
        sat: false,
        tiebreak: "refused",
        tiebreak_owner: "aziel-runtime",
        code: filed.code,
        site: site.slug,
        receipts: filed.receipts,
      }, status);
    }
    const html = page("receipts", aggregateSiteHtml(site, filed), {
      path: RECEIPTS_SITES_PATH + "/" + site.slug,
      kind: "receipts",
    });
    if (method === "HEAD") return new Response(null, { status, headers: htmlHeaders() });
    return new Response(html, { status, headers: htmlHeaders() });
  }

  if (path === "/receipts/verify" || path === "/v1/receipts/verify") {
    const verify = await verifyActionChain(env);
    const pasted = url.searchParams.get("hash") || url.searchParams.get("tip") || url.searchParams.get("sha256") || "";
    const extras = [];
    if (verify.tip && verify.tip !== ZERO) extras.push({ hash: verify.tip, kind: "act-receipt" });
    const tipMatch = pasted ? matchPublishedTip(pasted, extras) : null;
    const machine = ingestVerifyJson(tipMatch || matchPublishedTip(""), { chain: verify });
    if (wantsJson(request) || path === "/v1/receipts/verify") {
      if (tipMatch && !tipMatch.ok) return json(machine, 400);
      if (pasted) return json(machine, 200);
      return json(machine, verify.ok ? 200 : 409);
    }
    const rows = await listReceipts(env, 20);
    const html = page("Receipts verify", receiptsBody({
      rows,
      verify: { ...verify, tip_match: tipMatch },
      sisters: await loadSisterTips(env),
      tip: verify.tip,
    }), {
      path: "/receipts/verify",
      kind: "receipts",
    });
    const status = tipMatch && !tipMatch.ok ? 400 : (verify.ok ? 200 : 409);
    if (method === "HEAD") return new Response(null, { status, headers: htmlHeaders() });
    return new Response(html, { status, headers: htmlHeaders() });
  }

  if (path === "/receipts.jsonl") {
    const rows = (await loadChainRows(env)).map(toPublic);
    const body = rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : "");
    const headers = {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, max-age=0, must-revalidate",
      ...corsHeaders(),
    };
    if (method === "HEAD") return new Response(null, { status: 200, headers });
    return new Response(body, { status: 200, headers });
  }

  const detail = path.match(/^\/receipts\/([^/]+)$/);
  if (detail && detail[1] !== "verify") {
    const rec = await getReceipt(env, decodeURIComponent(detail[1]));
    if (!rec) return json({ ok: false, error: "not found" }, 404);
    if (wantsJson(request)) return json(rec);
    const html = page("Receipt " + rec.id, receiptsBody({ rows: [rec], sisters: await loadSisterTips(env), tip: rec.hash }), {
      path: RECEIPTS_PATH + "/" + rec.hash,
      kind: "receipts",
    });
    if (method === "HEAD") return new Response(null, { status: 200, headers: htmlHeaders() });
    return new Response(html, { status: 200, headers: htmlHeaders() });
  }

  if (path === "/v1/receipts") {
    const rows = await listReceipts(env, 50);
    const verify = await verifyActionChain(env);
    return json(jsonldBundle(verify.tip, rows));
  }

  const rows = await listReceipts(env, 50);
  const isolated = await loadIsolatedRows(env);
  const verify = await verifyActionChain(env);
  const html = page("Receipts", receiptsBody({
    rows,
    isolated,
    verify,
    sisters: await loadSisterTips(env),
    tip: verify.tip,
  }), { path: RECEIPTS_PATH, kind: "receipts" });
  if (method === "HEAD") return new Response(null, { status: 200, headers: htmlHeaders() });
  return new Response(html, { status: 200, headers: htmlHeaders() });
}
