import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalActJson,
  hashActWire,
  ACT_WIRE_SCHEMA,
  ACT_RECEIPT_SPEC,
} from "./act-receipt-wire.js";
import {
  appendActionReceipt,
  handleReceipts,
  listReceipts,
  verifyActionChain,
  ZERO,
} from "./action-receipts.js";

const GOLDEN_BYTES = '{"event":{"method":"POST","path":"/v1/fraggate/call","runtime_version":"2.0.0-rc1","spec":"ACT-RECEIPT-1.0","status":200,"surface":"fraggate","tool":"chainlock_append"},"output":"Returned 200 without breaking the engine path.","previous_hash":"0000000000000000000000000000000000000000000000000000000000000000","request":"FragGate called chainlock_append."}';
const GOLDEN_HASH = "75691a01a3bc495723a8b88f71af506ed8a782239ca58e8d26174eee68f34563";
const ATTEMPT_BYTES = '{"event":{"attempt_n":2,"method":"POST","outcome":"completed","parent_receipt_id":null,"path":"/mcp","request_id":"req_abc","runtime_version":"2.0.0-rc1","spec":"ACT-RECEIPT-1.0","status":200,"surface":"mcp","tool":"fraggate_call"},"output":"Returned 200 without breaking the engine path.","previous_hash":"75691a01a3bc495723a8b88f71af506ed8a782239ca58e8d26174eee68f34563","request":"MCP tools/call invoked fraggate_call."}';
const ATTEMPT_HASH = "c2bb41ce8f3a006d4e7b73b73a119e2aeda6a39299056023b08742a4497a6742";

function memoryKv() {
  const store = new Map();
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
  };
}

function publisherBody(extra = {}) {
  return {
    spec: ACT_RECEIPT_SPEC,
    hash: GOLDEN_HASH,
    previous_hash: ZERO,
    request: "FragGate called chainlock_append.",
    output: "Returned 200 without breaking the engine path.",
    action: "FragGate called chainlock_append.",
    event: {
      surface: "fraggate",
      path: "/v1/fraggate/call",
      method: "POST",
      status: 200,
      tool: "chainlock_append",
      spec: ACT_RECEIPT_SPEC,
      runtime_version: "2.0.0-rc1",
    },
    ...extra,
  };
}

test("golden vector bytes and hash are the wire preimage", () => {
  const unsigned = JSON.parse(GOLDEN_BYTES);
  assert.equal(canonicalActJson(unsigned), GOLDEN_BYTES);
  assert.equal(hashActWire(unsigned), GOLDEN_HASH);
  const attempt = JSON.parse(ATTEMPT_BYTES);
  assert.equal(canonicalActJson(attempt), ATTEMPT_BYTES);
  assert.equal(hashActWire(attempt), ATTEMPT_HASH);
  assert.equal(attempt.event.parent_receipt_id, null);
  assert.equal(typeof attempt.event.status, "number");
});

test("publisher event is stored under the supplied hash", async () => {
  const env = { DOWNLOADS: memoryKv() };
  const body = publisherBody({ email: "drop@x", metadata: { user: "drop-me", surface: "ignored" } });
  const stored = await appendActionReceipt(env, body);
  assert.equal(stored.ok, true);
  assert.equal(stored.isolated, false);
  assert.equal(stored.hash, GOLDEN_HASH);
  assert.equal(stored.receipt.hash, GOLDEN_HASH);
  assert.equal(stored.receipt.entry_hash, GOLDEN_HASH);
  assert.equal(stored.receipt.schema, ACT_WIRE_SCHEMA);
  assert.equal(stored.receipt.request, body.request);
  assert.equal(stored.receipt.event.surface, "fraggate");
  assert.equal(stored.receipt.event.status, 200);
  assert.equal(stored.receipt.event.tool, "chainlock_append");
  assert.equal(stored.receipt.metadata.surface, "fraggate");
  assert.equal(stored.receipt.metadata.user, undefined);
  assert.equal(JSON.stringify(stored.receipt).includes("drop@x"), false);
  assert.equal(JSON.stringify(stored.receipt).includes("drop-me"), false);
  const verify = await verifyActionChain(env);
  assert.equal(verify.ok, true);
  assert.equal(verify.entries, 1);
  assert.equal(verify.tip, GOLDEN_HASH);

  const attemptEvent = JSON.parse(ATTEMPT_BYTES).event;
  const linked = await appendActionReceipt(env, {
    spec: ACT_RECEIPT_SPEC,
    schema: ACT_WIRE_SCHEMA,
    hash: ATTEMPT_HASH,
    previous_hash: GOLDEN_HASH,
    request: "MCP tools/call invoked fraggate_call.",
    output: "Returned 200 without breaking the engine path.",
    action: "MCP tools/call invoked fraggate_call.",
    event: attemptEvent,
  });
  assert.equal(linked.ok, true);
  assert.equal(linked.hash, ATTEMPT_HASH);
  assert.equal(linked.receipt.previous_hash, GOLDEN_HASH);
  assert.equal(linked.receipt.event.parent_receipt_id, null);
  assert.equal(linked.receipt.event.attempt_n, 2);
  const again = await verifyActionChain(env);
  assert.equal(again.ok, true);
  assert.equal(again.entries, 2);
  assert.equal(again.tip, ATTEMPT_HASH);
});

test("incompatible wire schemas are refused and leave the chain unchanged", async () => {
  const env = { DOWNLOADS: memoryKv() };
  const cases = [
    publisherBody({ schema: "act-receipt-wire/9" }),
    publisherBody({ event: "not-an-object" }),
    publisherBody({ hash: GOLDEN_HASH.replace(/3$/, "4") }),
    publisherBody({
      event: {
        ...publisherBody().event,
        user: "secret-person",
      },
    }),
    publisherBody({
      event: {
        ...publisherBody().event,
        status: "200",
      },
    }),
    { request: "FragGate called chainlock_append.", output: "Returned 200 without breaking the engine path.", hash: GOLDEN_HASH, previous_hash: ZERO },
  ];
  for (const body of cases) {
    const refused = await appendActionReceipt(env, body);
    assert.equal(refused.ok, false, JSON.stringify(body.schema || body.event));
    assert.ok(refused.code === "ACT-SCHEMA" || refused.code === "ACT-HASH-MISMATCH");
  }
  const listed = await listReceipts(env, 10);
  assert.equal(listed.length, 0);
  const tip = await handleReceipts(new Request("https://www.azielcorpuslibrary.net/v1/receipts/tip"), env);
  assert.equal(tip.status, 200);
  const doc = await tip.json();
  assert.equal(doc.hash, ZERO);
  assert.equal(doc.tip, ZERO);
  assert.equal(doc.schema, ACT_WIRE_SCHEMA);
  assert.equal(doc.entries, 0);
});

test("append route returns the publisher hash and refuses a mismatch", async () => {
  const env = { RECEIPT_APPEND_TOKEN: "token-1", DOWNLOADS: memoryKv() };
  const headers = { "content-type": "application/json", "x-aziel-receipt": "token-1" };
  const ok = await handleReceipts(new Request("https://www.azielcorpuslibrary.net/v1/receipts/append", {
    method: "POST",
    headers,
    body: JSON.stringify(publisherBody()),
  }), env);
  assert.equal(ok.status, 200);
  const stored = await ok.json();
  assert.equal(stored.ok, true);
  assert.equal(stored.hash, GOLDEN_HASH);
  const tip = await handleReceipts(new Request("https://www.azielcorpuslibrary.net/v1/receipts/tip"), env);
  assert.equal((await tip.json()).hash, GOLDEN_HASH);
  const bad = await handleReceipts(new Request("https://www.azielcorpuslibrary.net/v1/receipts/append", {
    method: "POST",
    headers,
    body: JSON.stringify(publisherBody({ spec: "ACT-RECEIPT-9" })),
  }), env);
  assert.equal(bad.status, 400);
  const refused = await bad.json();
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "ACT-SCHEMA");
  assert.equal((await verifyActionChain(env)).entries, 1);
});
