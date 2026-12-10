import test from "node:test";
import assert from "node:assert/strict";
import { ActReceiptChain, ACT_RECEIPTS_NAME } from "./act-receipt-chain.js";
import { appendActionReceipt, listReceipts, verifyActionChain, ZERO } from "./action-receipts.js";

function memoryKv(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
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
  };
}

function fakeChainStorage() {
  const state = { rows: [], meta: new Map() };
  const api = {
    failInserts: 0,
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
          if (api.failInserts > 0) {
            api.failInserts -= 1;
            throw new Error("injected write failure");
          }
          state.rows.push({
            seq: args[0],
            hash: args[1],
            id: args[2],
            previous_hash: args[3],
            isolated: args[4],
            body: args[5],
          });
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
