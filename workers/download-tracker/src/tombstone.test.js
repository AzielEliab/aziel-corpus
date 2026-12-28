import test from "node:test";
import assert from "node:assert/strict";
import { handleRuntimeApi } from "./runtime.js";
import { handleHosted } from "./hosted.js";
import { searchPackedRecords } from "./library-index.js";
import { rssXml, sitemapRecordsXml } from "./crawl.js";
import {
  KNOWN_PROBE_IDS,
  TOMBSTONE_INDEX_KEY,
  handleTombstoneApi,
  scanTombstoneCandidates,
  tombstoneRecord,
} from "./tombstone.js";
import { digestBytes } from "./library.js";
import { persistReview } from "./review-store.js";
import { TRIAD_SCHEMA } from "./review.js";
import worker from "./index.js";

const HOST = "https://www.azielcorpuslibrary.net";
const TOKEN = "test-operator-token";

function tombEnv(seed = [], { failStatusUpdate = false } = {}) {
  const records = seed.map((row) => ({ quarantine_status: "CLEAR", ...row }));
  const tombstones = [];
  const ledger = [];
  const docLedger = [];
  const kv = new Map();
  const files = new Map();
  for (const row of records) {
    if (row.object_key && row.bytes) files.set(row.object_key, row.bytes);
  }

  function matchRecord(sql, binds) {
    if (/FROM records WHERE record_id=\?/i.test(sql)) {
      return records.find((r) => r.record_id === binds[0]) || null;
    }
    return null;
  }

  const env = {
    OPERATOR_TOKEN: TOKEN,
    DB: {
      prepare(sql) {
        const self = {
          sql,
          binds: [],
          bind(...args) {
            self.binds = args;
            return self;
          },
          async run() {
            const text = String(sql);
            if (/CREATE TABLE|CREATE INDEX|ALTER TABLE/i.test(text)) return { success: true };
            if (/INSERT INTO tombstones/i.test(text)) {
              tombstones.push({
                tombstone_id: self.binds[0],
                record_id: self.binds[1],
                reason: self.binds[2],
                kind: self.binds[3],
                created_utc: self.binds[4],
                created_by: self.binds[5],
                ledger_entry_hash: self.binds[6],
                document_entry_hash: self.binds[7],
                never_delete: 1,
              });
              return { success: true };
            }
            if (/INSERT INTO ledger/i.test(text)) {
              ledger.push({ sql: text, binds: self.binds.slice() });
              return { success: true };
            }
            if (/INSERT INTO document_ledger/i.test(text)) {
              docLedger.push({ sql: text, binds: self.binds.slice() });
              return { success: true };
            }
            if (/UPDATE records SET quarantine_status/i.test(text)) {
              if (failStatusUpdate) throw new Error("status update failed");
              const reviewWrite = /review_json/i.test(text);
              const recordId = reviewWrite ? self.binds[self.binds.length - 1] : self.binds[1];
              const rec = records.find((r) => r.record_id === recordId);
              if (rec && !(reviewWrite && /TOMBSTONE/i.test(text) && String(rec.quarantine_status || "").toUpperCase() === "TOMBSTONE")) {
                rec.quarantine_status = self.binds[0];
                if (reviewWrite) rec.review_json = self.binds[1];
              }
              return { success: true };
            }
            if (/UPDATE records SET chain_tip/i.test(text)) return { success: true };
            return { success: true };
          },
          async first() {
            const text = String(sql);
            if (/FROM sessions/i.test(text)) return null;
            if (/FROM tombstones WHERE record_id/i.test(text)) {
              const rows = tombstones.filter((t) => t.record_id === self.binds[0]);
              return rows[rows.length - 1] || null;
            }
            if (/FROM ledger ORDER BY sequence DESC/i.test(text)) {
              return ledger.length ? { sequence: ledger.length, entry_hash: "a".repeat(64) } : null;
            }
            if (/FROM document_ledger WHERE record_id=\? ORDER BY sequence DESC/i.test(text)) {
              const rows = docLedger.filter((d) => d.binds[0] === self.binds[0]);
              return rows.length ? { sequence: rows.length, entry_hash: "b".repeat(64) } : null;
            }
            return matchRecord(text, self.binds);
          },
          async all() {
            const text = String(sql);
            if (/FROM tombstones t LEFT JOIN records/i.test(text)) {
              return {
                success: true,
                results: tombstones.map((t) => {
                  const rec = records.find((r) => r.record_id === t.record_id) || {};
                  return { ...rec, ...t, filed_utc: rec.created_utc };
                }),
              };
            }
            if (/FROM records WHERE UPPER\(IFNULL\(quarantine_status/i.test(text) && /TOMBSTONE/i.test(text) && !/NOT IN/i.test(text)) {
              return { success: true, results: records.filter((r) => String(r.quarantine_status).toUpperCase() === "TOMBSTONE") };
            }
            if (/FROM records/i.test(text)) {
              let rows = records.slice();
              if (/NOT IN \('POISON_SUSPECT','QUARANTINE','TOMBSTONE'\)/i.test(text)) {
                rows = rows.filter((r) => !["POISON_SUSPECT", "QUARANTINE", "TOMBSTONE"].includes(String(r.quarantine_status || "CLEAR").toUpperCase()));
              }
              if (/shelf_hidden,0\) != 0 OR UPPER/i.test(text)) {
                rows = records.filter((r) => Number(r.shelf_hidden) || ["POISON_SUSPECT", "QUARANTINE", "TOMBSTONE"].includes(String(r.quarantine_status || "").toUpperCase()));
              }
              return { success: true, results: rows };
            }
            return { success: true, results: [] };
          },
        };
        return self;
      },
      async batch() { return []; },
    },
    FILES: {
      async head(key) { return files.has(key) ? { key } : null; },
      async get(key) {
        if (!files.has(key)) return null;
        const bytes = files.get(key);
        return { arrayBuffer: async () => bytes, httpMetadata: { contentType: "text/plain" } };
      },
    },
    DOWNLOADS: {
      async get(key) { return kv.has(key) ? kv.get(key) : null; },
      async put(key, value) { kv.set(key, value); },
    },
    store: { records, tombstones, ledger, docLedger, kv, files },
  };
  return env;
}

function probeSeed() {
  return [
    {
      record_id: "AZDOC-3A5913CC4F16",
      title: "probe",
      body: "anonymous",
      filename: "probe.txt",
      library: "corpus",
      author: "anonymous",
      content_sha256: "2f183a4e64493af3f377f745eda502363cd3e7ef6e4d266d444758de0a85fcc8",
      created_utc: "2026-12-24T15:14:20.719Z",
      object_key: "",
    },
    {
      record_id: "AZDOC-CLEAR00001",
      title: "Clear Paper",
      body: "A real paper.",
      filename: "clear.txt",
      library: "aziel",
      author: "Aziel Eliab",
      content_sha256: digestBytes(new TextEncoder().encode("A real paper.")),
      created_utc: "2026-04-03T00:00:00Z",
      permalink_slug: "clear-paper",
      permalink: "/aziellibrary/clear-paper",
      permalink_locked: true,
    },
    {
      record_id: "AZDOC-DAMAGE0001",
      title: "Broken file",
      body: "",
      filename: "broken.pdf",
      library: "aziel",
      author: "Aziel Eliab",
      content_sha256: "bb".repeat(32),
      object_key: "aziel/AZDOC-DAMAGE0001/broken.pdf",
      byte_size: 12,
      created_utc: "2026-04-04T00:00:00Z",
      quarantine_status: "HASH_UNVERIFIED",
    },
  ];
}

test("known probe ids stay listed for the operator batch", () => {
  assert.deepEqual(KNOWN_PROBE_IDS, [
    "AZDOC-3A5913CC4F16",
    "AZDOC-3D24BCE4F9E9",
    "AZDOC-697F4E1D8C34",
    "AZDOC-C2B6A81A5A0B",
  ]);
});

test("anonymous tombstone writes are refused and records stay", async () => {
  const env = tombEnv(probeSeed());
  const url = new URL(HOST + "/v1/operator/tombstone");
  const res = await handleTombstoneApi(
    new Request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ record_id: "AZDOC-3A5913CC4F16", reason: "stray probe" }) }),
    url,
    env,
    null
  );
  assert.equal(res.status, 401);
  assert.equal(env.store.records[0].quarantine_status, "CLEAR");
  assert.equal(env.store.tombstones.length, 0);
});

test("operator token tombstones a probe without deleting the record or file", async () => {
  const env = tombEnv(probeSeed());
  const url = new URL(HOST + "/v1/operator/tombstone");
  const res = await handleRuntimeApi(
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Aziel-Operator-Token": TOKEN },
      body: JSON.stringify({ record_id: "AZDOC-3A5913CC4F16", reason: "stray probe record" }),
    }),
    url,
    env
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.never_delete, true);
  assert.equal(body.record_id, "AZDOC-3A5913CC4F16");
  const rec = env.store.records.find((r) => r.record_id === "AZDOC-3A5913CC4F16");
  assert.ok(rec, "record row remains");
  assert.equal(rec.body, "anonymous");
  assert.equal(rec.quarantine_status, "TOMBSTONE");
  assert.equal(env.store.tombstones.length, 1);
  assert.equal(env.store.tombstones[0].reason, "stray probe record");
  assert.equal(env.store.tombstones[0].never_delete, 1);
  const packed = env.store.kv.get(TOMBSTONE_INDEX_KEY);
  assert.ok(packed);
  assert.match(packed, /AZDOC-3A5913CC4F16/);
});

test("tombstoned records stay viewable on the tombstone shelf and original record route data", async () => {
  const env = tombEnv(probeSeed());
  await tombstoneRecord(env, { recordId: "AZDOC-3A5913CC4F16", reason: "stray probe", kind: "probe", signed: { user_id: "master", role: "superadmin" } });
  const index = await handleHosted(
    new Request(HOST + "/tombstone", { headers: { Accept: "text/html" } }),
    new URL(HOST + "/tombstone"),
    env,
    { waitUntil() {} },
    null,
    null
  );
  assert.equal(index.status, 200);
  const indexHtml = await index.text();
  assert.match(indexHtml, /Tombstone shelf/);
  assert.match(indexHtml, /AZDOC-3A5913CC4F16/);
  assert.match(indexHtml, /never_delete true/);
  const one = await handleHosted(
    new Request(HOST + "/tombstone/AZDOC-3A5913CC4F16", { headers: { Accept: "text/html" } }),
    new URL(HOST + "/tombstone/AZDOC-3A5913CC4F16"),
    env,
    { waitUntil() {} },
    null,
    null
  );
  assert.equal(one.status, 200);
  const html = await one.text();
  assert.match(html, /Kept, not deleted/);
  assert.match(html, /stray probe/);
  assert.match(html, /anonymous/);
  assert.match(html, /\/record\/AZDOC-3A5913CC4F16/);
  const alias = await handleHosted(
    new Request(HOST + "/quarantine", { headers: { Accept: "text/html" } }),
    new URL(HOST + "/quarantine"),
    env,
    { waitUntil() {} },
    null,
    null
  );
  assert.equal(alias.status, 308);
  assert.equal(alias.headers.get("Location"), "/tombstone");
});

test("search, rss, and sitemap omit tombstoned records", async () => {
  const packed = {
    records: [
      { record_id: "AZDOC-3A5913CC4F16", title: "probe", library: "corpus", quarantine_status: "TOMBSTONE", created_utc: "2026-12-24T15:14:20.719Z", permalink: "/azielcorpus/usersubmitted/probe", permalink_slug: "probe", permalink_locked: true },
      { record_id: "AZDOC-CLEAR00001", title: "Clear Paper", library: "corpus", quarantine_status: "CLEAR", author: "Aziel Eliab", created_utc: "2026-04-03T00:00:00Z", permalink: "/azielcorpus/usersubmitted/clear-paper", permalink_slug: "clear-paper", permalink_locked: true },
    ],
  };
  const hits = searchPackedRecords(packed, { q: "probe", library: "all" });
  assert.equal(hits.length, 0);
  const env = tombEnv(probeSeed());
  env.store.records[0].quarantine_status = "TOMBSTONE";
  env.DOWNLOADS.get = async (key) => {
    if (key === "library:index:v1") {
      return JSON.stringify({
        key,
        version: 1,
        records: [
          { record_id: "AZDOC-3A5913CC4F16", title: "probe", library: "corpus", author: "anonymous", created_utc: "2026-12-24T15:14:20.719Z", quarantine_status: "TOMBSTONE", permalink_locked: true, permalink_slug: "probe" },
          { record_id: "AZDOC-CLEAR00001", title: "Clear Paper", library: "corpus", author: "Aziel Eliab", created_utc: "2026-04-03T00:00:00Z", quarantine_status: "CLEAR", permalink_locked: true, permalink_slug: "clear-paper" },
        ],
      });
    }
    return env.store.kv.get(key) || null;
  };
  const rss = await rssXml(env);
  assert.doesNotMatch(rss, /\/azielcorpus\/usersubmitted\/probe/);
  assert.match(rss, /clear-paper/);
  const sitemap = await sitemapRecordsXml(env);
  assert.doesNotMatch(sitemap, /AZDOC-3A5913CC4F16/);
  assert.match(sitemap, /AZDOC-CLEAR00001/);
});

test("scan finds probe and damaged candidates; batch tombstones them", async () => {
  const env = tombEnv(probeSeed());
  const scan = await scanTombstoneCandidates(env);
  assert.ok(scan.probes.some((p) => p.record_id === "AZDOC-3A5913CC4F16"));
  assert.ok(scan.damaged.some((p) => p.record_id === "AZDOC-DAMAGE0001"));
  const url = new URL(HOST + "/v1/operator/tombstone/batch");
  const res = await handleTombstoneApi(
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Aziel-Operator-Token": TOKEN },
      body: JSON.stringify({ probes: true, damaged: true, reason: "batch shelf clean" }),
    }),
    url,
    env,
    null
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.never_delete, true);
  assert.ok(body.tombstoned >= 2);
  assert.equal(env.store.records.find((r) => r.record_id === "AZDOC-3A5913CC4F16").quarantine_status, "TOMBSTONE");
  assert.equal(env.store.records.find((r) => r.record_id === "AZDOC-DAMAGE0001").quarantine_status, "TOMBSTONE");
  assert.equal(env.store.records.find((r) => r.record_id === "AZDOC-CLEAR00001").quarantine_status, "CLEAR");
  assert.equal(env.store.records.length, 3);
});

test("forced persistReview cannot overwrite TOMBSTONE with CLEAR", async () => {
  const env = tombEnv(probeSeed());
  const stone = await tombstoneRecord(env, {
    recordId: "AZDOC-3A5913CC4F16",
    reason: "stray probe",
    kind: "probe",
    signed: { user_id: "master", role: "superadmin" },
  });
  assert.equal(stone.ok, true);
  const sha = "2f183a4e64493af3f377f745eda502363cd3e7ef6e4d266d444758de0a85fcc8";
  await persistReview(env, {
    recordId: "AZDOC-3A5913CC4F16",
    library: "corpus",
    sha256: sha,
    title: "probe",
    createdBy: "recalibrate",
    event: "recalibrate_v3",
    structure: { ok: true, files: [] },
    review: {
      quarantine_status: "CLEAR",
      bayesian: { posterior: 0.5 },
      triad: {
        schema: TRIAD_SCHEMA,
        ready: true,
        combined: 0.5,
        triad_cycle_mean: 0.5,
        public_score: "triad_cycle_mean",
        triad_raw: 0.5,
        frozen_to: sha,
      },
    },
  });
  assert.equal(env.store.records.find((r) => r.record_id === "AZDOC-3A5913CC4F16").quarantine_status, "TOMBSTONE");
});

test("failed records status update returns non-ok instead of success", async () => {
  const env = tombEnv(probeSeed(), { failStatusUpdate: true });
  const result = await tombstoneRecord(env, {
    recordId: "AZDOC-3A5913CC4F16",
    reason: "stray probe",
    kind: "probe",
    signed: { user_id: "master", role: "superadmin" },
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /quarantine_status/);
  assert.notEqual(env.store.records.find((r) => r.record_id === "AZDOC-3A5913CC4F16").quarantine_status, "TOMBSTONE");
  const url = new URL(HOST + "/v1/operator/tombstone");
  const res = await handleTombstoneApi(
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Aziel-Operator-Token": TOKEN },
      body: JSON.stringify({ record_id: "AZDOC-CLEAR00001", reason: "operator tombstone" }),
    }),
    url,
    env,
    null
  );
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.equal(body.ok, false);
});

test("sitemapRecordsXml fails closed when the tombstone gate cannot run", async () => {
  await assert.rejects(() => sitemapRecordsXml({}), (err) => err && err.code === "RSS_GATE_UNAVAILABLE");
});

test("PUT PATCH DELETE stay rejected on tombstone routes", async () => {
  const env = tombEnv(probeSeed());
  for (const method of ["PUT", "PATCH", "DELETE"]) {
    const res = await worker.fetch(new Request(HOST + "/tombstone/AZDOC-3A5913CC4F16", { method }), env, { waitUntil() {} });
    assert.equal(res.status, 405);
    const body = await res.json();
    assert.match(body.error, /append-only/);
  }
});
