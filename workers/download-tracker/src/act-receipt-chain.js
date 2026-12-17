/**
 * ActReceiptChain: one SQLite Durable Object for the public action-receipt chain.
 *
 * Requests to this object run one at a time. Each append inserts one row inside
 * transactionSync, so a crash rolls the row back and concurrent appends cannot
 * drop a chain reference. Historical KV rows are copied in once. A listed
 * entry that continues the indexed tip in one line, and still hashes, is
 * copied with them. The KV bytes are not changed. A fork, or a continuation
 * that does not hash, is refused. A KV read or list error leaves that copy
 * unfinished and refuses appends until a later request reads the history.
 * Author: Aziel Eliab.
 */
import { planReceipt, receiptHash, ACT_RECEIPT_SPEC, ACT_WIRE_SCHEMA, ZERO_HASH } from "./act-receipt-wire.js";

export const ACT_RECEIPTS_NAME = "act-receipts-v1";
const CHAIN_KEY = "act_receipt:chain";
const ISOLATED_KEY = "act_receipt:isolated";
const ENTRY_PREFIX = "act_receipt:entry:";

const SQL_RECEIPT = `CREATE TABLE IF NOT EXISTS act_receipt (
  seq INTEGER PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,
  id TEXT NOT NULL,
  previous_hash TEXT NOT NULL,
  isolated INTEGER NOT NULL,
  body TEXT NOT NULL
)`;
const SQL_META = `CREATE TABLE IF NOT EXISTS act_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
)`;

function rowsOf(cursor) {
  if (!cursor) return [];
  if (typeof cursor.toArray === "function") return cursor.toArray();
  return [...cursor];
}

function parseStored(body, isolated) {
  const row = JSON.parse(body);
  if (isolated) row.isolated = true;
  return row;
}

export class ActReceiptChain {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env || {};
    this._tail = Promise.resolve();
    this._hydrated = false;
    if (ctx && typeof ctx.blockConcurrencyWhile === "function") {
      ctx.blockConcurrencyWhile(() => this.importKvIfNeeded());
    }
  }

  enqueue(fn) {
    const run = this._tail.then(fn, fn);
    this._tail = run.then(() => undefined, () => undefined);
    return run;
  }

  sql() {
    const storage = this.ctx && this.ctx.storage;
    if (!storage || !storage.sql || typeof storage.sql.exec !== "function") {
      throw new Error("act receipt chain storage unavailable");
    }
    return storage.sql;
  }

  ensureTables() {
    this.sql().exec(SQL_RECEIPT);
    this.sql().exec(SQL_META);
  }

  metaGet(key) {
    const rows = rowsOf(this.sql().exec("SELECT value FROM act_meta WHERE key = ?", key));
    return rows.length ? rows[0].value : null;
  }

  metaSet(key, value) {
    this.sql().exec(
      "INSERT INTO act_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      String(value),
    );
  }

  maxSeq() {
    const rows = rowsOf(this.sql().exec("SELECT COALESCE(MAX(seq), 0) AS n FROM act_receipt"));
    return rows.length ? Number(rows[0].n) || 0 : 0;
  }

  readTip() {
    const rows = rowsOf(this.sql().exec(
      "SELECT hash FROM act_receipt WHERE isolated = 0 ORDER BY seq DESC LIMIT 1",
    ));
    return rows.length ? String(rows[0].hash) : ZERO_HASH;
  }

  selectHash(hash) {
    const rows = rowsOf(this.sql().exec("SELECT body, isolated FROM act_receipt WHERE hash = ?", hash));
    return rows.length ? rows[0] : null;
  }

  insertRow(seq, stored, isolated) {
    this.sql().exec(
      "INSERT INTO act_receipt (seq, hash, id, previous_hash, isolated, body) VALUES (?, ?, ?, ?, ?, ?)",
      seq,
      stored.hash,
      stored.id,
      stored.previous_hash,
      isolated ? 1 : 0,
      JSON.stringify(stored),
    );
  }

  readBodies(isolated) {
    const rows = rowsOf(this.sql().exec(
      "SELECT body FROM act_receipt WHERE isolated = ? ORDER BY seq ASC",
      isolated ? 1 : 0,
    ));
    return rows.map((row) => parseStored(row.body, isolated));
  }

  readOne(key) {
    const want = String(key || "").trim();
    if (!want) return null;
    if (want.startsWith("AZACT-")) {
      const rows = rowsOf(this.sql().exec("SELECT body, isolated FROM act_receipt WHERE id = ?", want));
      if (rows.length) return parseStored(rows[0].body, Number(rows[0].isolated) === 1);
    }
    const hit = this.selectHash(want);
    if (!hit) return null;
    return parseStored(hit.body, Number(hit.isolated) === 1);
  }

  verifyRows(rows) {
    const errors = [];
    let expectedPrev = ZERO_HASH;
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
      spec: ACT_RECEIPT_SPEC,
      schema: ACT_WIRE_SCHEMA,
      entries: rows.length,
      tip: rows.length ? rows[rows.length - 1].hash : ZERO_HASH,
      errors,
    };
  }

  importError(message, code = "ACT-IMPORT") {
    return Object.assign(new Error(message), { code });
  }

  async kvGet(kv, key) {
    try {
      return await kv.get(key);
    } catch {
      throw this.importError("kv read failed");
    }
  }

  async readKvList(kv) {
    if (!kv || typeof kv.list !== "function") throw this.importError("kv list unavailable");
    const hashes = [];
    let cursor = "";
    for (let page = 0; page < 50; page++) {
      let listed;
      try {
        const opts = { prefix: ENTRY_PREFIX };
        if (cursor) opts.cursor = cursor;
        listed = await kv.list(opts);
      } catch {
        throw this.importError("kv list failed");
      }
      const keys = listed && Array.isArray(listed.keys) ? listed.keys : [];
      for (const item of keys) {
        const name = typeof item === "string" ? item : item && item.name;
        if (typeof name !== "string" || !name.startsWith(ENTRY_PREFIX)) continue;
        const hash = name.slice(ENTRY_PREFIX.length);
        if (hash) hashes.push(hash);
      }
      if (!listed || listed.list_complete !== false) return hashes;
      if (!listed.cursor || String(listed.cursor) === cursor) throw this.importError("kv list failed");
      cursor = String(listed.cursor);
    }
    throw this.importError("kv list failed");
  }

  async readIndex(kv, key) {
    const raw = await this.kvGet(kv, key);
    if (raw == null || raw === "") return [];
    let parsed;
    try {
      parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch {
      throw this.importError("receipt index is corrupt and needs repair", "ACT-INDEX-CORRUPT");
    }
    if (!Array.isArray(parsed)) {
      throw this.importError("receipt index is corrupt and needs repair", "ACT-INDEX-CORRUPT");
    }
    return parsed.map((item) => String(item || "")).filter(Boolean);
  }

  async readEntry(kv, hash) {
    const raw = await this.kvGet(kv, ENTRY_PREFIX + hash);
    if (raw == null || raw === "") return { hash, reason: "missing" };
    let row;
    try {
      row = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch {
      return { hash, reason: "damaged-json" };
    }
    if (!row || typeof row !== "object" || Array.isArray(row) || String(row.hash || "") !== hash) {
      return { hash, reason: "hash-mismatch" };
    }
    return { hash, row };
  }

  continuationPastTip(chainHashes, indexed, listedHashes, loaded) {
    if (!chainHashes.length) return [];
    const children = new Map();
    for (const hash of listedHashes) {
      if (indexed.has(hash)) continue;
      const got = loaded.get(hash);
      if (!got || !got.row || got.reason) continue;
      const prev = String(got.row.previous_hash || "");
      if (!prev) continue;
      if (!children.has(prev)) children.set(prev, []);
      const list = children.get(prev);
      if (!list.includes(hash)) list.push(hash);
    }
    const tail = [];
    const seen = new Set();
    let cursor = chainHashes[chainHashes.length - 1];
    while (children.has(cursor)) {
      const nexts = children.get(cursor);
      if (nexts.length !== 1 || seen.has(nexts[0]) || indexed.has(nexts[0])) {
        throw this.importError("receipt entries past the tip fork and cannot be repaired without choosing a side");
      }
      const hash = nexts[0];
      const got = loaded.get(hash);
      if (receiptHash(got.row) !== String(got.row.hash || "")) {
        throw this.importError("a receipt past the tip does not hash and cannot be repaired without rewriting its bytes");
      }
      seen.add(hash);
      tail.push(got.row);
      cursor = hash;
    }
    return tail;
  }

  emptyReport() {
    return {
      chain_listed: 0,
      chain_imported: 0,
      isolated_listed: 0,
      isolated_imported: 0,
      damaged: [],
      refused: [],
      orphans: [],
      adopted: [],
    };
  }

  async readLegacyKv() {
    const kv = this.env && this.env.DOWNLOADS;
    if (!kv || typeof kv.get !== "function") return { chain: [], isolated: [], report: this.emptyReport() };
    const listedHashes = await this.readKvList(kv);
    const chainHashes = await this.readIndex(kv, CHAIN_KEY);
    const isolatedHashes = await this.readIndex(kv, ISOLATED_KEY);
    const listedSet = new Set(listedHashes);
    for (const hash of [...chainHashes, ...isolatedHashes]) {
      if (!listedSet.has(hash)) throw this.importError("kv list incomplete");
    }
    const isolatedSet = new Set(isolatedHashes);
    if (!chainHashes.length) {
      for (const hash of listedHashes) {
        if (!isolatedSet.has(hash)) throw this.importError("receipt entries exist without a chain index");
      }
    }
    const indexed = new Set([...chainHashes, ...isolatedHashes]);
    const loaded = new Map();
    for (const hash of new Set([...listedHashes, ...chainHashes, ...isolatedHashes])) {
      const got = await this.readEntry(kv, hash);
      if (got.reason === "missing") throw this.importError("kv entry missing");
      loaded.set(hash, got);
    }
    const tail = this.continuationPastTip(chainHashes, indexed, listedHashes, loaded);
    const tailSet = new Set(tail.map((row) => String(row.hash)));
    const report = {
      chain_listed: chainHashes.length,
      chain_imported: 0,
      isolated_listed: isolatedHashes.length,
      isolated_imported: 0,
      damaged: [],
      refused: [],
      orphans: [],
      adopted: tail.map((row) => String(row.hash)),
    };
    for (const hash of listedHashes) {
      if (indexed.has(hash) || tailSet.has(hash)) continue;
      const got = loaded.get(hash);
      report.orphans.push({ hash, reason: got && got.reason ? got.reason : "unindexed" });
    }
    const chain = [];
    let accept = true;
    let prev = null;
    for (const hash of chainHashes) {
      if (!accept) {
        report.refused.push({ hash, reason: "predecessor" });
        continue;
      }
      const got = loaded.get(hash) || { reason: "missing" };
      if (got.reason === "missing") throw this.importError("kv entry missing");
      if (got.reason) {
        report.damaged.push({ hash, reason: got.reason });
        accept = false;
        continue;
      }
      if (prev != null && String(got.row.previous_hash) !== prev) {
        report.refused.push({ hash, reason: "predecessor" });
        accept = false;
        continue;
      }
      chain.push(got.row);
      prev = String(got.row.hash);
    }
    if (tail.length) {
      const linkedTip = chain.length ? String(chain[chain.length - 1].hash) : "";
      if (chain.length !== chainHashes.length || String(tail[0].previous_hash) !== linkedTip) {
        throw this.importError("a receipt past the tip cannot be copied while the indexed prefix is incomplete");
      }
      for (const row of tail) chain.push(row);
    }
    const isolated = [];
    for (const hash of isolatedHashes) {
      const got = loaded.get(hash) || { reason: "missing" };
      if (got.reason === "missing") throw this.importError("kv entry missing");
      if (got.reason) {
        report.damaged.push({ hash, reason: got.reason });
        continue;
      }
      isolated.push(got.row);
    }
    report.chain_imported = chain.length;
    report.isolated_imported = isolated.length;
    return { chain, isolated, report };
  }

  async importKvIfNeeded() {
    if (this._hydrated) return { ok: true };
    try {
      this.tx(() => this.ensureTables());
      const flag = this.tx(() => this.metaGet("hydrated"));
      if (flag === "1") {
        this._hydrated = true;
        return { ok: true };
      }
      const imported = await this.readLegacyKv();
      this.tx(() => {
        if (this.metaGet("hydrated") === "1") return;
        let seq = this.maxSeq();
        for (const row of imported.chain) {
          if (this.selectHash(row.hash)) continue;
          seq += 1;
          this.insertRow(seq, row, 0);
        }
        for (const row of imported.isolated) {
          if (this.selectHash(row.hash)) continue;
          seq += 1;
          this.insertRow(seq, row, 1);
        }
        this.metaSet("import_report", JSON.stringify(imported.report));
        this.metaSet("hydrated", "1");
      });
      this._hydrated = true;
      return { ok: true };
    } catch (err) {
      this._hydrated = false;
      if (err && (err.code === "ACT-IMPORT" || err.code === "ACT-INDEX-CORRUPT")) {
        return { ok: false, code: err.code, error: String(err.message || "receipt history unread") };
      }
      return { ok: false, code: "ACT-WRITE", error: "receipt chain unavailable" };
    }
  }

  importReport() {
    const raw = this.metaGet("import_report");
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }

  applyReport(verified) {
    const report = this.importReport();
    verified.import_report = report;
    const damaged = report && Array.isArray(report.damaged) ? report.damaged.length : 0;
    const refused = report && Array.isArray(report.refused) ? report.refused.length : 0;
    const orphans = report && Array.isArray(report.orphans) ? report.orphans.length : 0;
    if (damaged || refused || orphans) {
      verified.degraded = true;
      verified.ok = false;
      verified.errors = (verified.errors || []).concat(["import left damaged or refused rows"]);
    } else {
      verified.degraded = false;
    }
    return verified;
  }

  tx(fn) {
    const storage = this.ctx && this.ctx.storage;
    if (storage && typeof storage.transactionSync === "function") return storage.transactionSync(fn);
    throw new Error("act receipt chain transaction unavailable");
  }

  writeAppend(body) {
    this.ensureTables();
    const tip = this.readTip();
    const planned = planReceipt(body, tip);
    if (!planned.ok) return planned;
    const existing = this.selectHash(planned.hash);
    if (existing) {
      const row = parseStored(existing.body, Number(existing.isolated) === 1);
      return {
        ok: !row.isolated,
        isolated: !!row.isolated,
        replay: true,
        hash: row.hash,
        schema: row.schema,
        receipt: row,
      };
    }
    const seq = this.maxSeq() + 1;
    this.insertRow(seq, planned.stored, planned.isolated);
    return {
      ok: !planned.isolated,
      isolated: !!planned.isolated,
      hash: planned.hash,
      schema: planned.stored.schema,
      receipt: planned.stored,
    };
  }

  async dispatch(op, body) {
    const ready = await this.importKvIfNeeded();
    if (!ready.ok) return ready;
    if (op === "append") {
      try {
        return this.tx(() => this.writeAppend(body.body));
      } catch {
        return { ok: false, code: "ACT-WRITE", error: "receipt write failed" };
      }
    }
    if (op === "chain") return { ok: true, rows: this.tx(() => this.readBodies(false)) };
    if (op === "isolated") return { ok: true, rows: this.tx(() => this.readBodies(true)) };
    if (op === "get") return { ok: true, row: this.tx(() => this.readOne(body.key)) };
    if (op === "verify") {
      return this.tx(() => this.applyReport(this.verifyRows(this.readBodies(false))));
    }
    if (op === "tip") {
      return this.tx(() => {
        const verified = this.applyReport(this.verifyRows(this.readBodies(false)));
        return {
          ok: verified.ok,
          degraded: verified.degraded === true,
          spec: ACT_RECEIPT_SPEC,
          schema: ACT_WIRE_SCHEMA,
          hash: verified.tip,
          tip: verified.tip,
          entries: verified.entries,
          errors: verified.errors,
          import_report: verified.import_report,
        };
      });
    }
    return { ok: false, code: "ACT-SCHEMA", error: "unknown chain op" };
  }

  async fetch(request) {
    let body = {};
    try { body = await request.json(); } catch { body = {}; }
    const op = String(body.op || "");
    try {
      const result = await this.enqueue(() => this.dispatch(op, body));
      const status = result && result.ok === false && (result.code === "ACT-SCHEMA" || result.code === "ACT-HASH-MISMATCH")
        ? 400
        : result && result.ok === false && (result.code === "ACT-WRITE" || result.code === "ACT-IMPORT" || result.code === "ACT-INDEX-CORRUPT")
          ? 503
          : 200;
      return new Response(JSON.stringify(result), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    } catch {
      return new Response(JSON.stringify({ ok: false, code: "ACT-WRITE", error: "receipt write failed" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    }
  }
}

export function actReceiptsBinding(env) {
  const ns = env && env.ACT_RECEIPTS;
  return ns && typeof ns.idFromName === "function" && typeof ns.get === "function" ? ns : null;
}

/** Null when the binding is absent. A bound call that fails does not fall through. */
export async function actReceiptsCall(env, op, payload = {}) {
  const ns = actReceiptsBinding(env);
  if (!ns) return null;
  try {
    const stub = ns.get(ns.idFromName(ACT_RECEIPTS_NAME));
    const res = await stub.fetch("https://act-receipts/" + op, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op, ...payload }),
    });
    const doc = await res.json();
    if (!doc || typeof doc !== "object") {
      return { ok: false, code: "ACT-CHAIN-UNAVAILABLE", error: "receipt chain unavailable" };
    }
    return doc;
  } catch {
    return { ok: false, code: "ACT-CHAIN-UNAVAILABLE", error: "receipt chain unavailable" };
  }
}
