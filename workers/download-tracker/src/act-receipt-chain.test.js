import test from "node:test";
import assert from "node:assert/strict";
import { ActReceiptChain, ACT_RECEIPTS_NAME, actReceiptsCall } from "./act-receipt-chain.js";
import { appendActionReceipt, handleReceipts, listReceipts, verifyActionChain, ZERO } from "./action-receipts.js";

function listEntryPage(store) {
  const keys = [];
  for (const key of store.keys()) {
    if (String(key).startsWith("act_receipt:entry:")) keys.push({ name: String(key) });
  }
  return { keys, list_complete: true };
}

function memoryKv(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async list() { return listEntryPage(store); },
  };
}

function yieldingKv() {
  const store = new Map();
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) {
      await new Promise((resolve) => setImmediate(resolve));
      store.set(key, String(value));
    },
    async list() { return listEntryPage(store); },
  };
}

function fakeChainStorage() {
  const state = { rows: [], meta: new Map() };
  const api = {
    failInserts: 0,
    rows() { return state.rows; },
    meta() { return state.meta; },
    sql: {
      exec(query, ...args) {
        const text = String(query).replace(/\s+/g, " ").trim();
        if (text.startsWith("CREATE")) return { toArray() { return []; } };
        if (text.startsWith("SELECT value FROM act_meta")) {
          const value = state.meta.get(args[0]);
          return { toArray: () => (value == null ? [] : [{ value }]) };
        }
        if (text.startsWith("INSERT INTO act_meta")) {
          state.meta.set(args[0], args[1]);
          return { toArray() { return []; } };
        }
        if (text.startsWith("SELECT COALESCE")) {
          const n = state.rows.reduce((max, row) => Math.max(max, row.seq), 0);
          return { toArray: () => [{ n }] };
        }
        if (text.startsWith("SELECT hash FROM act_receipt")) {
          const chain = state.rows.filter((row) => row.isolated === 0).sort((a, b) => b.seq - a.seq);
          return { toArray: () => (chain.length ? [{ hash: chain[0].hash }] : []) };
        }
        if (text.startsWith("SELECT body, isolated FROM act_receipt WHERE hash")) {
          const hit = state.rows.find((row) => row.hash === args[0]);
          return { toArray: () => (hit ? [{ body: hit.body, isolated: hit.isolated }] : []) };
        }
        if (text.startsWith("SELECT body, isolated FROM act_receipt WHERE id")) {
          const hit = state.rows.find((row) => row.id === args[0]);
          return { toArray: () => (hit ? [{ body: hit.body, isolated: hit.isolated }] : []) };
        }
        if (text.startsWith("SELECT body FROM act_receipt WHERE isolated")) {
          const flag = Number(args[0]) ? 1 : 0;
          const list = state.rows.filter((row) => row.isolated === flag).sort((a, b) => a.seq - b.seq);
          return { toArray: () => list.map((row) => ({ body: row.body })) };
        }
        if (text.startsWith("INSERT INTO act_receipt")) {
          const row = {
            seq: args[0],
            hash: args[1],
            id: args[2],
            previous_hash: args[3],
            isolated: args[4],
            body: args[5],
          };
          state.rows.push(row);
          if (api.failInserts > 0) {
            api.failInserts -= 1;
            throw new Error("injected write failure");
          }
          return { toArray() { return []; } };
        }
        throw new Error("unexpected sql: " + text);
      },
    },
    transactionSync(fn) {
      const snapRows = state.rows.map((row) => ({ ...row }));
      const snapMeta = new Map(state.meta);
      try {
        return fn();
      } catch (err) {
        state.rows = snapRows;
        state.meta = snapMeta;
        throw err;
      }
    },
  };
  return api;
}

function chainNamespace(storage, kv) {
  const objects = new Map();
  const names = [];
  return {
    names,
    objects,
    idFromName(name) { names.push(name); return name; },
    get(id) {
      if (!objects.has(id)) objects.set(id, new ActReceiptChain({ storage }, { DOWNLOADS: kv }));
      const obj = objects.get(id);
      return { fetch: (url, init) => obj.fetch(new Request(url, init)) };
    },
  };
}

test("concurrent appends keep every receipt on one chain", async () => {
  const kv = yieldingKv();
  const storage = fakeChainStorage();
  const ns = chainNamespace(storage, kv);
  const env = { ACT_RECEIPTS: ns, DOWNLOADS: kv };
  const jobs = [];
  for (let i = 0; i < 8; i++) {
    jobs.push(appendActionReceipt(env, {
      action: "Append row " + i + ".",
      output: "Row " + i + " stored.",
      surface: "aziel-corpus",
      path: "/v1/search",
      method: "GET",
    }));
  }
  const results = await Promise.all(jobs);
  assert.equal(results.every((row) => row.ok === true), true);
  const listed = (await listReceipts(env, 20)).slice().reverse();
  assert.equal(listed.length, 8);
  assert.equal(listed[0].previous_hash, ZERO);
  for (let i = 1; i < listed.length; i++) {
    assert.equal(listed[i].previous_hash, listed[i - 1].hash);
  }
  const actions = new Set(listed.map((row) => row.action));
  for (let i = 0; i < 8; i++) assert.equal(actions.has("Append row " + i + "."), true);
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, true);
  assert.equal(verify.entries, 8);
  assert.equal(verify.errors.length, 0);
  assert.equal(ns.names.every((name) => name === ACT_RECEIPTS_NAME), true);
  assert.equal(kv.store.has("act_receipt:chain"), false);
});

test("interrupted insert rolls back and a retry appends once", async () => {
  const storage = fakeChainStorage();
  storage.failInserts = 1;
  const ns = chainNamespace(storage, memoryKv());
  const env = { ACT_RECEIPTS: ns };
  const body = {
    action: "Append after a failed write.",
    output: "The chain keeps one row.",
    surface: "aziel-corpus",
    path: "/v1/search",
    method: "GET",
  };
  const failed = await appendActionReceipt(env, body);
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "ACT-WRITE");
  assert.equal(storage.rows().length, 0);
  const empty = await verifyActionChain(env);
  assert.equal(empty.ok, true);
  assert.equal(empty.entries, 0);
  assert.equal(empty.tip, ZERO);
  const stored = await appendActionReceipt(env, body);
  assert.equal(stored.ok, true);
  const replay = await appendActionReceipt(env, { ...body, previous_hash: stored.receipt.previous_hash });
  assert.equal(replay.replay, true);
  assert.equal(replay.hash, stored.hash);
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, true);
  assert.equal(verify.entries, 1);
  assert.equal(verify.tip, stored.hash);
});

test("historical KV chain is copied once and the next append links to it", async () => {
  const kv = memoryKv();
  const first = await appendActionReceipt({ DOWNLOADS: kv }, {
    action: "Keep the historical row.",
    output: "It stays on the chain.",
    surface: "aziel-corpus",
    path: "/v1/search",
    method: "GET",
  });
  assert.equal(first.ok, true);
  assert.equal(kv.store.has("act_receipt:chain"), true);
  const ns = chainNamespace(fakeChainStorage(), kv);
  const env = { ACT_RECEIPTS: ns, DOWNLOADS: kv };
  const second = await appendActionReceipt(env, {
    action: "Link the new row.",
    output: "Previous hash is the historical tip.",
    surface: "aziel-corpus",
    path: "/v1/search",
    method: "GET",
  });
  assert.equal(second.ok, true);
  assert.equal(second.receipt.previous_hash, first.receipt.hash);
  const listed = (await listReceipts(env, 10)).slice().reverse();
  assert.equal(listed.length, 2);
  assert.equal(listed[0].hash, first.receipt.hash);
  assert.equal(listed[1].hash, second.receipt.hash);
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, true);
  assert.equal(verify.entries, 2);
});

test("a down chain object does not write the KV index", async () => {
  const kv = memoryKv();
  const broken = {
    idFromName(name) { return name; },
    get() { return { fetch: async () => { throw new Error("durable object down"); } }; },
  };
  const refused = await appendActionReceipt({ ACT_RECEIPTS: broken, DOWNLOADS: kv }, {
    action: "Do not fall through.",
    output: "KV stays untouched.",
    surface: "aziel-corpus",
    path: "/v1/search",
    method: "GET",
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "ACT-CHAIN-UNAVAILABLE");
  assert.equal(kv.store.has("act_receipt:chain"), false);
});

function chainBody(action, output) {
  return {
    action,
    output,
    surface: "aziel-corpus",
    path: "/v1/search",
    method: "GET",
  };
}

async function seedLegacy(kv, count) {
  const hashes = [];
  for (let i = 0; i < count; i++) {
    const row = await appendActionReceipt({ DOWNLOADS: kv }, chainBody(
      "Legacy row " + i + ".",
      "Kept legacy row " + i + ".",
    ));
    assert.equal(row.ok, true);
    hashes.push(row.receipt.hash);
  }
  return hashes;
}

test("a failed KV read leaves import unfinished and refuses the append", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 3);
  let fails = 1;
  const flaky = {
    async get(key) {
      if (fails > 0) {
        fails -= 1;
        throw new Error("kv read failed");
      }
      return kv.get(key);
    },
    async list() { return listEntryPage(kv.store); },
  };
  const storage = fakeChainStorage();
  const env = { ACT_RECEIPTS: chainNamespace(storage, flaky), DOWNLOADS: flaky };
  const refused = await appendActionReceipt(env, chainBody("Do not restart.", "History is unread."));
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "ACT-IMPORT");
  assert.equal(storage.rows().length, 0);
  assert.notEqual(storage.meta().get("hydrated"), "1");
  const linked = await appendActionReceipt(env, chainBody("Link after the retry.", "Tip is the legacy end."));
  assert.equal(linked.ok, true);
  assert.equal(linked.receipt.previous_hash, hashes[2]);
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, true);
  assert.equal(verify.entries, 4);
  assert.equal(storage.meta().get("hydrated"), "1");
});

test("a failed KV list leaves import unfinished and refuses the append", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 3);
  let fails = 1;
  const flaky = {
    async get(key) { return kv.get(key); },
    async list() {
      if (fails > 0) {
        fails -= 1;
        throw new Error("kv list failed");
      }
      return listEntryPage(kv.store);
    },
  };
  const storage = fakeChainStorage();
  const env = { ACT_RECEIPTS: chainNamespace(storage, flaky), DOWNLOADS: flaky };
  const refused = await appendActionReceipt(env, chainBody("Do not restart.", "The list was unread."));
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "ACT-IMPORT");
  assert.equal(storage.rows().length, 0);
  assert.notEqual(storage.meta().get("hydrated"), "1");
  const linked = await appendActionReceipt(env, chainBody("Link after the list retry.", "Tip is the legacy end."));
  assert.equal(linked.ok, true);
  assert.equal(linked.receipt.previous_hash, hashes[2]);
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, true);
  assert.equal(verify.entries, 4);
});

test("damaged legacy rows are counted and kept off the chain", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 3);
  kv.store.set("act_receipt:entry:" + hashes[1], "{");
  const env = { ACT_RECEIPTS: chainNamespace(fakeChainStorage(), kv), DOWNLOADS: kv };
  const linked = await appendActionReceipt(env, chainBody("Link the kept prefix.", "Predecessor is the first legacy row."));
  assert.equal(linked.ok, true);
  assert.equal(linked.receipt.previous_hash, hashes[0]);
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, false);
  assert.equal(verify.degraded, true);
  assert.equal(verify.entries, 2);
  assert.equal(verify.import_report.chain_listed, 3);
  assert.equal(verify.import_report.chain_imported, 1);
  assert.deepEqual(verify.import_report.damaged, [{ hash: hashes[1], reason: "damaged-json" }]);
  assert.deepEqual(verify.import_report.refused, [{ hash: hashes[2], reason: "predecessor" }]);
});

test("a refused predecessor marks verify degraded", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 2);
  const stored = JSON.parse(kv.store.get("act_receipt:entry:" + hashes[1]));
  stored.previous_hash = ZERO;
  kv.store.set("act_receipt:entry:" + hashes[1], JSON.stringify(stored));
  const env = { ACT_RECEIPTS: chainNamespace(fakeChainStorage(), kv), DOWNLOADS: kv };
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, false);
  assert.equal(verify.degraded, true);
  assert.equal(verify.entries, 1);
  assert.deepEqual(verify.import_report.damaged, []);
  assert.deepEqual(verify.import_report.refused, [{ hash: hashes[1], reason: "predecessor" }]);
});

test("a null read of a listed entry stays retryable", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 3);
  let blanks = 1;
  const flaky = {
    async get(key) {
      if (String(key).startsWith("act_receipt:entry:") && blanks > 0) {
        blanks -= 1;
        return null;
      }
      return kv.get(key);
    },
    async list() {
      return {
        keys: hashes.map((hash) => ({ name: "act_receipt:entry:" + hash })),
        list_complete: true,
      };
    },
  };
  const storage = fakeChainStorage();
  const env = { ACT_RECEIPTS: chainNamespace(storage, flaky), DOWNLOADS: flaky };
  const refused = await appendActionReceipt(env, chainBody("Do not skip a blank read.", "The entry was missing."));
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "ACT-IMPORT");
  assert.equal(storage.rows().length, 0);
  assert.notEqual(storage.meta().get("hydrated"), "1");
  const linked = await appendActionReceipt(env, chainBody("Link after the entry reappears.", "Tip is the legacy end."));
  assert.equal(linked.ok, true);
  assert.equal(linked.receipt.previous_hash, hashes[2]);
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, true);
  assert.equal(verify.degraded, false);
  assert.equal(verify.entries, 4);
});

test("entry keys with a null index are not a new chain from zero", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 3);
  kv.store.delete("act_receipt:chain");
  const storage = fakeChainStorage();
  const paged = {
    async get(key) { return kv.get(key); },
    async list(opts) {
      if (!opts || !opts.cursor) return { keys: [], list_complete: false, cursor: "page-2" };
      return {
        keys: hashes.map((hash) => ({ name: "act_receipt:entry:" + hash })),
        list_complete: true,
      };
    },
  };
  const env = { ACT_RECEIPTS: chainNamespace(storage, paged), DOWNLOADS: paged };
  const refused = await appendActionReceipt(env, {
    ...chainBody("Do not chain from zero.", "Entries were already stored."),
    previous_hash: ZERO,
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "ACT-IMPORT");
  assert.equal(storage.rows().length, 0);
  assert.notEqual(storage.meta().get("hydrated"), "1");
  const again = await verifyActionChain(env);
  assert.equal(again.ok, false);
  assert.equal(again.code, "ACT-IMPORT");
  assert.equal(storage.rows().length, 0);
});

test("a corrupt index stays a repair error", async () => {
  for (const bad of ["{", JSON.stringify({ not: "array" })]) {
    const kv = memoryKv();
    await seedLegacy(kv, 1);
    kv.store.set("act_receipt:chain", bad);
    const storage = fakeChainStorage();
    const env = { ACT_RECEIPTS: chainNamespace(storage, kv), DOWNLOADS: kv };
    const first = await appendActionReceipt(env, chainBody("Do not chain.", "The index is corrupt."));
    assert.equal(first.ok, false);
    assert.equal(first.code, "ACT-INDEX-CORRUPT");
    assert.match(first.error, /corrupt/);
    assert.match(first.error, /repair/);
    assert.equal(storage.rows().length, 0);
    assert.notEqual(storage.meta().get("hydrated"), "1");
    const second = await appendActionReceipt(env, chainBody("Still do not chain.", "The index still needs repair."));
    assert.equal(second.ok, false);
    assert.equal(second.code, "ACT-INDEX-CORRUPT");
    assert.match(second.error, /corrupt/);
    assert.match(second.error, /needs repair/);
    assert.equal(storage.rows().length, 0);
  }
});

test("ACT-IMPORT from the append route is retryable 503", async () => {
  const kv = memoryKv();
  await seedLegacy(kv, 1);
  const flaky = {
    async get() { throw new Error("kv read failed"); },
  };
  const env = {
    RECEIPT_APPEND_TOKEN: "token-1",
    ACT_RECEIPTS: chainNamespace(fakeChainStorage(), flaky),
    DOWNLOADS: flaky,
  };
  const res = await handleReceipts(new Request("https://www.azielcorpuslibrary.net/v1/receipts/append", {
    method: "POST",
    headers: { "content-type": "application/json", "x-aziel-receipt": "token-1" },
    body: JSON.stringify(chainBody("Do not chain.", "The history was unread.")),
  }), env);
  assert.equal(res.status, 503);
  const doc = await res.json();
  assert.equal(doc.ok, false);
  assert.equal(doc.code, "ACT-IMPORT");
});

test("the append queue does not overlap KV reads", async () => {
  const store = new Map();
  let inflight = 0;
  let maxInflight = 0;
  const kv = {
    store,
    async get(key) {
      inflight += 1;
      maxInflight = Math.max(maxInflight, inflight);
      await new Promise((resolve) => setImmediate(resolve));
      inflight -= 1;
      return store.has(key) ? store.get(key) : null;
    },
    async put() { throw new Error("kv put during chain append"); },
    async list() { return listEntryPage(store); },
  };
  const env = { ACT_RECEIPTS: chainNamespace(fakeChainStorage(), kv), DOWNLOADS: kv };
  const results = await Promise.all([
    appendActionReceipt(env, chainBody("First queued row.", "Stored first.")),
    appendActionReceipt(env, chainBody("Second queued row.", "Stored second.")),
  ]);
  assert.equal(results.every((row) => row.ok === true), true);
  assert.equal(maxInflight, 1);
  const listed = (await listReceipts(env, 10)).slice().reverse();
  assert.equal(listed.length, 2);
  assert.equal(listed[0].previous_hash, ZERO);
  assert.equal(listed[1].previous_hash, listed[0].hash);
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, true);
  assert.equal(verify.entries, 2);
});

function entryName(hash) {
  return "act_receipt:entry:" + hash;
}

async function chainStatus(env, body) {
  const ns = env.ACT_RECEIPTS;
  const res = await ns.get(ns.idFromName(ACT_RECEIPTS_NAME)).fetch("https://act-receipts/append", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ op: "append", body }),
  });
  return { status: res.status, doc: await res.json() };
}

test("N7: a null chain index with an isolated hash does not chain from zero", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 3);
  kv.store.delete("act_receipt:chain");
  kv.store.set("act_receipt:isolated", JSON.stringify([hashes[0]]));
  const storage = fakeChainStorage();
  const env = { ACT_RECEIPTS: chainNamespace(storage, kv), DOWNLOADS: kv };
  const refused = await appendActionReceipt(env, {
    ...chainBody("Do not chain from zero.", "The chain index was null."),
    previous_hash: ZERO,
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "ACT-IMPORT");
  assert.equal(storage.rows().length, 0);
  assert.notEqual(storage.meta().get("hydrated"), "1");
});

test("N4b: a truncated chain prefix is not extended", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 3);
  const kept = hashes.map((hash) => kv.store.get(entryName(hash)));
  kv.store.set("act_receipt:chain", JSON.stringify(hashes.slice(0, 1)));
  const index = kv.store.get("act_receipt:chain");
  const env = { ACT_RECEIPTS: chainNamespace(fakeChainStorage(), kv), DOWNLOADS: kv };
  const linked = await appendActionReceipt(env, chainBody("Link the copied tip.", "The short index is not the tip."));
  assert.equal(linked.ok, true);
  assert.equal(linked.receipt.previous_hash, hashes[2]);
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, true);
  assert.equal(verify.degraded, false);
  assert.equal(verify.entries, 4);
  assert.deepEqual(verify.import_report.adopted, hashes.slice(1));
  assert.deepEqual(verify.import_report.orphans, []);
  assert.equal(verify.import_report.chain_listed, 1);
  assert.equal(verify.import_report.chain_imported, 3);
  assert.equal(kv.store.get("act_receipt:chain"), index);
  hashes.forEach((hash, i) => assert.equal(kv.store.get(entryName(hash)), kept[i]));
});

test("N5: an entry past the indexed tip is not an orphan", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 3);
  const kept = kv.store.get(entryName(hashes[2]));
  kv.store.set("act_receipt:chain", JSON.stringify(hashes.slice(0, 2)));
  const index = kv.store.get("act_receipt:chain");
  const env = { ACT_RECEIPTS: chainNamespace(fakeChainStorage(), kv), DOWNLOADS: kv };
  const linked = await appendActionReceipt(env, chainBody("Link the copied tip.", "The leftover stays on the chain."));
  assert.equal(linked.ok, true);
  assert.equal(linked.receipt.previous_hash, hashes[2]);
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, true);
  assert.equal(verify.entries, 4);
  assert.deepEqual(verify.import_report.adopted, [hashes[2]]);
  assert.deepEqual(verify.import_report.orphans, []);
  assert.equal(kv.store.get("act_receipt:chain"), index);
  assert.equal(kv.store.get(entryName(hashes[2])), kept);
});

test("a multi-page listing imports the whole chain", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 3);
  const cursors = [];
  const paged = {
    async get(key) { return kv.get(key); },
    async list(opts) {
      const cursor = opts && opts.cursor ? opts.cursor : "";
      cursors.push(cursor);
      const names = hashes.map((hash) => ({ name: entryName(hash) }));
      if (!cursor) return { keys: names.slice(0, 1), list_complete: false, cursor: "page-2" };
      return { keys: names.slice(1), list_complete: true };
    },
  };
  const env = { ACT_RECEIPTS: chainNamespace(fakeChainStorage(), paged), DOWNLOADS: paged };
  const linked = await appendActionReceipt(env, chainBody("Link the full listed chain.", "The tip is the third legacy row."));
  assert.equal(linked.ok, true);
  assert.equal(linked.receipt.previous_hash, hashes[2]);
  assert.deepEqual(cursors, ["", "page-2"]);
  const listed = (await listReceipts(env, 10)).slice().reverse();
  assert.deepEqual(listed.map((row) => row.hash), [hashes[0], hashes[1], hashes[2], linked.receipt.hash]);
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, true);
  assert.equal(verify.entries, 4);
  assert.equal(verify.tip, linked.receipt.hash);
});

test("a repeated list cursor does not finish the import", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 3);
  let calls = 0;
  const stuck = {
    async get(key) { return kv.get(key); },
    async list() {
      calls += 1;
      if (calls === 1) return { keys: [{ name: entryName(hashes[0]) }], list_complete: false, cursor: "again" };
      if (calls === 2) return { keys: hashes.slice(1).map((hash) => ({ name: entryName(hash) })), list_complete: false, cursor: "again" };
      return { keys: hashes.map((hash) => ({ name: entryName(hash) })), list_complete: true };
    },
  };
  const storage = fakeChainStorage();
  const env = { ACT_RECEIPTS: chainNamespace(storage, stuck), DOWNLOADS: stuck };
  const refused = await appendActionReceipt(env, chainBody("Do not import a loop.", "The cursor repeated."));
  assert.equal(refused.code, "ACT-IMPORT");
  assert.equal(storage.rows().length, 0);
  assert.ok(calls < 5);
});

test("a list page without a cursor does not finish the import", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 3);
  let calls = 0;
  const stuck = {
    async get(key) { return kv.get(key); },
    async list() {
      calls += 1;
      if (calls === 1) return { keys: [{ name: entryName(hashes[0]) }], list_complete: false };
      return { keys: hashes.map((hash) => ({ name: entryName(hash) })), list_complete: true };
    },
  };
  const storage = fakeChainStorage();
  const env = { ACT_RECEIPTS: chainNamespace(storage, stuck), DOWNLOADS: stuck };
  const refused = await appendActionReceipt(env, chainBody("Do not import a short page.", "The cursor was missing."));
  assert.equal(refused.code, "ACT-IMPORT");
  assert.equal(storage.rows().length, 0);
  assert.equal(calls, 1);
});

test("a listing longer than the page cap does not finish the import", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 1);
  let calls = 0;
  const long = {
    async get(key) { return kv.get(key); },
    async list() {
      calls += 1;
      if (calls < 51) return { keys: [], list_complete: false, cursor: "p" + calls };
      return { keys: [{ name: entryName(hashes[0]) }], list_complete: true };
    },
  };
  const storage = fakeChainStorage();
  const env = { ACT_RECEIPTS: chainNamespace(storage, long), DOWNLOADS: long };
  const refused = await appendActionReceipt(env, chainBody("Do not walk every page.", "The listing did not finish."));
  assert.equal(refused.code, "ACT-IMPORT");
  assert.equal(storage.rows().length, 0);
  assert.equal(calls, 50);
});

test("keys outside the entry prefix are not chain hashes", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 3);
  const mixed = {
    async get(key) { return kv.get(key); },
    async list() {
      return {
        keys: [
          ...hashes.map((hash) => ({ name: entryName(hash) })),
          { name: "act_receipt:id:not-an-entry" },
        ],
        list_complete: true,
      };
    },
  };
  const env = { ACT_RECEIPTS: chainNamespace(fakeChainStorage(), mixed), DOWNLOADS: mixed };
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, true);
  assert.equal(verify.degraded, false);
  assert.equal(verify.entries, 3);
  assert.deepEqual(verify.import_report.orphans, []);
});

test("a disconnected orphan is loaded and marks verify degraded", async () => {
  const kv = memoryKv();
  await seedLegacy(kv, 1);
  const orphan = "ab".repeat(32);
  kv.store.set(entryName(orphan), "{");
  const env = { ACT_RECEIPTS: chainNamespace(fakeChainStorage(), kv), DOWNLOADS: kv };
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, false);
  assert.equal(verify.degraded, true);
  assert.deepEqual(verify.import_report.orphans, [{ hash: orphan, reason: "damaged-json" }]);
  assert.deepEqual(verify.import_report.damaged, []);
  assert.equal(verify.entries, 1);
});

test("one damaged indexed row marks verify degraded", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 1);
  kv.store.set(entryName(hashes[0]), "{");
  const env = { ACT_RECEIPTS: chainNamespace(fakeChainStorage(), kv), DOWNLOADS: kv };
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, false);
  assert.equal(verify.degraded, true);
  assert.equal(verify.entries, 0);
  assert.deepEqual(verify.import_report.damaged, [{ hash: hashes[0], reason: "damaged-json" }]);
  assert.deepEqual(verify.import_report.refused, []);
});

test("the tip report keeps degraded when rows were left off the chain", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 1);
  kv.store.set(entryName(hashes[0]), "{");
  const env = { ACT_RECEIPTS: chainNamespace(fakeChainStorage(), kv), DOWNLOADS: kv };
  const tip = await actReceiptsCall(env, "tip", {});
  assert.equal(tip.ok, false);
  assert.equal(tip.degraded, true);
  assert.deepEqual(tip.import_report.damaged, [{ hash: hashes[0], reason: "damaged-json" }]);
});

test("verify and tip refuse when the KV listing is unavailable", async () => {
  const kv = memoryKv();
  await seedLegacy(kv, 3);
  const unlistable = {
    async get(key) { return kv.get(key); },
    list: null,
  };
  const storage = fakeChainStorage();
  const env = { ACT_RECEIPTS: chainNamespace(storage, unlistable), DOWNLOADS: unlistable };
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, false);
  assert.equal(verify.code, "ACT-IMPORT");
  assert.equal(verify.error, "kv list unavailable");
  const tip = await actReceiptsCall(env, "tip", {});
  assert.equal(tip.ok, false);
  assert.equal(tip.code, "ACT-IMPORT");
  assert.equal(tip.error, "kv list unavailable");
  assert.equal(storage.rows().length, 0);
  assert.notEqual(storage.meta().get("hydrated"), "1");
});

test("the chain object maps import failures to 503", async () => {
  const kv = memoryKv();
  await seedLegacy(kv, 1);
  const unread = {
    async get() { throw new Error("kv read failed"); },
    async list() { return listEntryPage(kv.store); },
  };
  const unreadEnv = { ACT_RECEIPTS: chainNamespace(fakeChainStorage(), unread), DOWNLOADS: unread };
  const imported = await chainStatus(unreadEnv, chainBody("Do not chain.", "The read failed."));
  assert.equal(imported.status, 503);
  assert.equal(imported.doc.code, "ACT-IMPORT");
  kv.store.set("act_receipt:chain", "{");
  const corruptEnv = { ACT_RECEIPTS: chainNamespace(fakeChainStorage(), kv), DOWNLOADS: kv };
  const corrupt = await chainStatus(corruptEnv, chainBody("Do not chain.", "The index is corrupt."));
  assert.equal(corrupt.status, 503);
  assert.equal(corrupt.doc.code, "ACT-INDEX-CORRUPT");
  assert.match(corrupt.doc.error, /corrupt/);
  assert.match(corrupt.doc.error, /repair/);
  const http = await handleReceipts(new Request("https://www.azielcorpuslibrary.net/v1/receipts/append", {
    method: "POST",
    headers: { "content-type": "application/json", "x-aziel-receipt": "token-1" },
    body: JSON.stringify(chainBody("Do not chain.", "The index is corrupt.")),
  }), { ...corruptEnv, RECEIPT_APPEND_TOKEN: "token-1" });
  assert.equal(http.status, 503);
  assert.equal((await http.json()).code, "ACT-INDEX-CORRUPT");
});

test("a finished list that omits an indexed entry is refused as incomplete", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 3);
  const kept = hashes.map((hash) => kv.store.get(entryName(hash)));
  let listed = 0;
  const partial = {
    async get(key) { return kv.get(key); },
    async list() {
      listed += 1;
      return {
        keys: [hashes[0], hashes[2]].map((hash) => ({ name: entryName(hash) })),
        list_complete: true,
      };
    },
  };
  const storage = fakeChainStorage();
  const env = { ACT_RECEIPTS: chainNamespace(storage, partial), DOWNLOADS: partial };
  const refused = await appendActionReceipt(env, chainBody("Do not trust a short list.", "The middle entry was omitted."));
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "ACT-IMPORT");
  assert.equal(refused.error, "kv list incomplete");
  assert.equal(storage.rows().length, 0);
  assert.notEqual(storage.meta().get("hydrated"), "1");
  assert.ok(listed >= 1);
  hashes.forEach((hash, i) => assert.equal(kv.store.get(entryName(hash)), kept[i]));
});

test("a hashed crash leftover is copied and the append is not 503", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 2);
  const kept = kv.store.get(entryName(hashes[1]));
  kv.store.set("act_receipt:chain", JSON.stringify([hashes[0]]));
  const index = kv.store.get("act_receipt:chain");
  const env = {
    RECEIPT_APPEND_TOKEN: "token-1",
    ACT_RECEIPTS: chainNamespace(fakeChainStorage(), kv),
    DOWNLOADS: kv,
  };
  const res = await handleReceipts(new Request("https://www.azielcorpuslibrary.net/v1/receipts/append", {
    method: "POST",
    headers: { "content-type": "application/json", "x-aziel-receipt": "token-1" },
    body: JSON.stringify(chainBody("Link the copied leftover.", "The entry bytes stay in KV.")),
  }), env);
  assert.equal(res.status, 200);
  const doc = await res.json();
  assert.equal(doc.ok, true);
  assert.equal(doc.receipt.previous_hash, hashes[1]);
  assert.equal(kv.store.get(entryName(hashes[1])), kept);
  assert.equal(kv.store.get("act_receipt:chain"), index);
});

test("a forked crash leftover stays 503 and the entry bytes stay", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 1);
  const savedIndex = kv.store.get("act_receipt:chain");
  const left = await appendActionReceipt({ DOWNLOADS: kv }, chainBody("Left leftover.", "Stored left."));
  assert.equal(left.ok, true);
  kv.store.set("act_receipt:chain", savedIndex);
  const right = await appendActionReceipt({ DOWNLOADS: kv }, chainBody("Right leftover.", "Stored right."));
  assert.equal(right.ok, true);
  kv.store.set("act_receipt:chain", savedIndex);
  const leftBytes = kv.store.get(entryName(left.receipt.hash));
  const rightBytes = kv.store.get(entryName(right.receipt.hash));
  const storage = fakeChainStorage();
  const env = {
    RECEIPT_APPEND_TOKEN: "token-1",
    ACT_RECEIPTS: chainNamespace(storage, kv),
    DOWNLOADS: kv,
  };
  const res = await handleReceipts(new Request("https://www.azielcorpuslibrary.net/v1/receipts/append", {
    method: "POST",
    headers: { "content-type": "application/json", "x-aziel-receipt": "token-1" },
    body: JSON.stringify(chainBody("Do not choose a side.", "Both leftovers remain.")),
  }), env);
  assert.equal(res.status, 503);
  const doc = await res.json();
  assert.equal(doc.ok, false);
  assert.equal(doc.code, "ACT-IMPORT");
  assert.equal(doc.error, "receipt entries past the tip fork and cannot be repaired without choosing a side");
  assert.equal(storage.rows().length, 0);
  assert.notEqual(storage.meta().get("hydrated"), "1");
  assert.equal(kv.store.get("act_receipt:chain"), savedIndex);
  assert.equal(kv.store.get(entryName(left.receipt.hash)), leftBytes);
  assert.equal(kv.store.get(entryName(right.receipt.hash)), rightBytes);
  assert.equal(hashes.length, 1);
});

test("a continuation that does not hash stays 503 and its bytes stay", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 2);
  kv.store.set("act_receipt:chain", JSON.stringify([hashes[0]]));
  const row = JSON.parse(kv.store.get(entryName(hashes[1])));
  row.output = "Changed output that must stay as stored.";
  const tampered = JSON.stringify(row);
  kv.store.set(entryName(hashes[1]), tampered);
  const storage = fakeChainStorage();
  const env = { ACT_RECEIPTS: chainNamespace(storage, kv), DOWNLOADS: kv };
  const refused = await appendActionReceipt(env, chainBody("Do not rewrite the leftover.", "The bytes do not hash."));
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "ACT-IMPORT");
  assert.equal(refused.error, "a receipt past the tip does not hash and cannot be repaired without rewriting its bytes");
  assert.equal(storage.rows().length, 0);
  assert.notEqual(storage.meta().get("hydrated"), "1");
  assert.equal(kv.store.get(entryName(hashes[1])), tampered);
});

test("a continuation is not copied onto an incomplete indexed prefix", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 3);
  const extra = await appendActionReceipt({ DOWNLOADS: kv }, chainBody("Tail after a damaged prefix.", "Still listed."));
  assert.equal(extra.ok, true);
  kv.store.set("act_receipt:chain", JSON.stringify(hashes));
  kv.store.set(entryName(hashes[1]), "{");
  const tailBytes = kv.store.get(entryName(extra.receipt.hash));
  const damaged = kv.store.get(entryName(hashes[1]));
  const storage = fakeChainStorage();
  const env = { ACT_RECEIPTS: chainNamespace(storage, kv), DOWNLOADS: kv };
  const refused = await appendActionReceipt(env, chainBody("Do not skip the damaged row.", "The tail stays put."));
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "ACT-IMPORT");
  assert.equal(refused.error, "a receipt past the tip cannot be copied while the indexed prefix is incomplete");
  assert.equal(storage.rows().length, 0);
  assert.notEqual(storage.meta().get("hydrated"), "1");
  assert.equal(kv.store.get(entryName(hashes[1])), damaged);
  assert.equal(kv.store.get(entryName(extra.receipt.hash)), tailBytes);
});

test("an unindexed entry that points at an earlier row stays an orphan", async () => {
  const kv = memoryKv();
  const hashes = await seedLegacy(kv, 1);
  const saved = kv.store.get("act_receipt:chain");
  const side = await appendActionReceipt({ DOWNLOADS: kv }, chainBody("Side row.", "Points at the earlier tip."));
  assert.equal(side.ok, true);
  kv.store.set("act_receipt:chain", saved);
  const later = await appendActionReceipt({ DOWNLOADS: kv }, chainBody("Indexed next.", "This is the tip."));
  assert.equal(later.ok, true);
  const env = { ACT_RECEIPTS: chainNamespace(fakeChainStorage(), kv), DOWNLOADS: kv };
  const linked = await appendActionReceipt(env, chainBody("Extend the indexed tip.", "The side row stays off the chain."));
  assert.equal(linked.ok, true);
  assert.equal(linked.receipt.previous_hash, later.receipt.hash);
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, false);
  assert.equal(verify.degraded, true);
  assert.deepEqual(verify.import_report.adopted, []);
  assert.deepEqual(verify.import_report.orphans, [{ hash: side.receipt.hash, reason: "unindexed" }]);
  assert.equal(hashes.length, 1);
});
