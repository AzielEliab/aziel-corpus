import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { filmTheaterHtml } from "./film.js";
import { CSS, homeBody } from "./ui.js";
import { treeBody } from "./hosted-pages.js";
import { LIBRARY_INDEX_KEY, sealPackedIndex } from "./library-index.js";
import { installUnavailableOrigin } from "./fixtures/hermetic-observe.js";
import worker from "./index.js";
import {
  CONSTELLATION_CAP,
  TAG_GROUP_MAX,
  buildConstellation,
  constellationBody,
  constellationFromRows,
} from "./constellation.js";

installUnavailableOrigin();

const HOST = "https://www.azielcorpuslibrary.net";
const D1_DAILY = "D1_ERROR: Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.";
const human = { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15" };

function memoryKv(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    store,
    async get(k) { return store.has(k) ? store.get(k) : null; },
    async put(k, v) { store.set(k, String(v)); },
  };
}

function quotaDb() {
  return {
    prepare() {
      const st = {
        bind() { return st; },
        async all() { throw new Error(D1_DAILY); },
        async first() { throw new Error(D1_DAILY); },
        async run() { throw new Error(D1_DAILY); },
      };
      return st;
    },
    async batch() { throw new Error(D1_DAILY); },
  };
}

function rowsDb(rows) {
  return {
    prepare(sql) {
      const st = {
        bind() { return st; },
        async all() {
          if (/FROM records/i.test(sql) && /keywords/i.test(sql)) return { results: rows };
          return { results: [] };
        },
        async first() { return null; },
        async run() { return { success: true }; },
      };
      return st;
    },
    async batch() { return []; },
  };
}

function edgeBetween(graph, a, b, kind) {
  const idA = graph.nodes.find((node) => node.record_id === a);
  const idB = graph.nodes.find((node) => node.record_id === b);
  assert.ok(idA && idB, a + " " + b);
  const hubs = new Set();
  for (const edge of graph.edges) {
    if (edge.kind !== kind) continue;
    if (edge.source === idA.id) hubs.add(edge.target);
  }
  for (const edge of graph.edges) {
    if (edge.kind !== kind) continue;
    if (edge.source === idB.id && hubs.has(edge.target)) return edge;
  }
  return null;
}

const SAMPLE = [
  { record_id: "AZDOC-A", title: "Voynich folio", library: "aziel", domain: "history", subjects: "Voynich", keywords: "manuscript", author: "Ada" },
  { record_id: "AZDOC-B", title: "Voynich hand", library: "corpus", domain: "history", subjects: "Voynich", keywords: "ink", author: "Ada" },
  { record_id: "AZDOC-C", title: "1936 anomaly notes", library: "corpus", domain: "history", subjects: "1936 political anomalies", keywords: "1936" },
  { record_id: "AZDOC-D", title: "Second 1936 note", library: "corpus", domain: "investigation", subjects: "1936 political anomalies", keywords: "1936" },
  { record_id: "AZDOC-E", title: "ForgeReceipts engine", library: "aziel", domain: "software", subjects: "ForgeReceipts", keywords: "hash-chain" },
  { record_id: "AZDOC-F", title: "FragGate door", library: "corpus", domain: "software", subjects: "FragGate", keywords: "code engine" },
  { record_id: "AZDOC-M", title: "ForgeReceipts court file", library: "corpus", domain: "software, investigation", subjects: "ForgeReceipts", keywords: "" },
  { record_id: "AZDOC-G", title: "Lonely field note", library: "corpus", domain: "philosophy", subjects: "solitude", keywords: "unique-token-xyz" },
  { record_id: "AZDOC-H", title: "Another lonely note", library: "corpus", domain: "energy", subjects: "grid", keywords: "other-token" },
  { record_id: "AZDOC-P", title: "Permalined folio", library: "corpus", domain: "history", subjects: "Voynich", keywords: "manuscript", permalink: "/corpus/voynich-folio" },
  { record_id: "AZDOC-Q", title: "Rejected permalink", library: "corpus", domain: "energy", subjects: "grid", keywords: "other-token", permalink: "javascript:alert(1)" },
];

test("shared domain, subject, and tag lines come only from filed fields", () => {
  const graph = buildConstellation(SAMPLE);
  const history = edgeBetween(graph, "AZDOC-A", "AZDOC-B", "shared-domain");
  assert.ok(history);
  assert.equal(history.label, "shared domain");
  assert.equal(history.via, "history");
  const voynich = edgeBetween(graph, "AZDOC-A", "AZDOC-B", "shared-subject");
  assert.ok(voynich);
  assert.equal(voynich.label, "shared subject");
  assert.equal(voynich.via, "Voynich");
  const year = edgeBetween(graph, "AZDOC-C", "AZDOC-D", "shared-subject");
  assert.ok(year);
  assert.equal(year.label, "shared subject");
  assert.equal(year.via, "1936 political anomalies");
  assert.equal(edgeBetween(graph, "AZDOC-C", "AZDOC-D", "shared-domain"), null);
  const tag = edgeBetween(graph, "AZDOC-C", "AZDOC-D", "shared-tag");
  assert.ok(tag);
  assert.equal(tag.label, "shared tag");
  assert.equal(tag.via, "1936");
  const software = edgeBetween(graph, "AZDOC-E", "AZDOC-F", "shared-domain");
  assert.ok(software);
  assert.equal(software.via, "software");
  assert.equal(edgeBetween(graph, "AZDOC-E", "AZDOC-F", "shared-subject"), null);
  assert.ok(edgeBetween(graph, "AZDOC-M", "AZDOC-E", "shared-domain"));
  assert.ok(edgeBetween(graph, "AZDOC-M", "AZDOC-D", "shared-domain"));
  assert.equal(edgeBetween(graph, "AZDOC-A", "AZDOC-E", "shared-domain"), null);
  assert.equal(edgeBetween(graph, "AZDOC-A", "AZDOC-E", "shared-subject"), null);
  assert.equal(edgeBetween(graph, "AZDOC-A", "AZDOC-E", "shared-tag"), null);
  assert.equal(edgeBetween(graph, "AZDOC-G", "AZDOC-H", "shared-domain"), null);
  assert.equal(edgeBetween(graph, "AZDOC-G", "AZDOC-H", "shared-subject"), null);
  assert.equal(edgeBetween(graph, "AZDOC-G", "AZDOC-H", "shared-tag"), null);
  const kinds = new Set(graph.edges.map((edge) => edge.kind));
  for (const kind of kinds) assert.ok(["shared-domain", "shared-subject", "shared-tag"].includes(kind));
  const g = graph.nodes.find((node) => node.record_id === "AZDOC-G");
  assert.ok(graph.edges.every((edge) => edge.source !== g.id && edge.target !== g.id));
  assert.ok(edgeBetween(graph, "AZDOC-H", "AZDOC-Q", "shared-domain"));
  assert.equal(edgeBetween(graph, "AZDOC-H", "AZDOC-Q", "shared-domain").via, "energy");
});

test("a shared title word or a shared author does not become a line", () => {
  const graph = constellationFromRows([
    { record_id: "AZDOC-1", title: "Voynich draft", domain: "philosophy", subjects: "solitude", keywords: "alpha-token", author: "Same Person" },
    { record_id: "AZDOC-2", title: "Voynich draft", domain: "energy", subjects: "grid", keywords: "beta-token", author: "Same Person" },
  ]);
  assert.equal(graph.edges.length, 0);
  assert.equal(graph.nodes.length, 2);
});

test("generic subjects and empty domains stay unlinked", () => {
  const graph = constellationFromRows([
    { record_id: "AZDOC-1", title: "One", domain: "", subjects: "general", keywords: "" },
    { record_id: "AZDOC-2", title: "Two", domain: "", subjects: "general", keywords: "" },
    { record_id: "AZDOC-3", title: "Three", domain: "research", subjects: "general", keywords: "" },
    { record_id: "AZDOC-4", title: "Four", domain: "research", subjects: "general", keywords: "" },
  ]);
  assert.equal(graph.edges.some((edge) => edge.kind === "shared-subject"), false);
  assert.equal(edgeBetween(graph, "AZDOC-3", "AZDOC-4", "shared-domain") != null, true);
  assert.equal(edgeBetween(graph, "AZDOC-1", "AZDOC-2", "shared-domain"), null);
});

test("a keyword shared by one record, or by too many, is not drawn", () => {
  const lone = constellationFromRows([
    { record_id: "AZDOC-1", title: "One", domain: "history", subjects: "Voynich", keywords: "manuscript" },
    { record_id: "AZDOC-2", title: "Two", domain: "software", subjects: "FragGate", keywords: "code" },
  ]);
  assert.equal(lone.edges.some((edge) => edge.kind === "shared-tag"), false);
  const broad = [];
  for (let i = 0; i < TAG_GROUP_MAX + 1; i++) {
    broad.push({
      record_id: "AZDOC-B" + i,
      title: "Bulletin " + i,
      domain: "domain-" + i,
      subjects: "subject-" + i,
      keywords: "bulletin",
    });
  }
  const over = constellationFromRows(broad);
  assert.equal(over.edges.some((edge) => edge.kind === "shared-tag"), false);
  assert.equal(over.omittedTags[0].label, "bulletin");
  assert.equal(over.omittedTags[0].count, TAG_GROUP_MAX + 1);
  const atCap = constellationFromRows(broad.slice(0, TAG_GROUP_MAX));
  assert.equal(atCap.edges.some((edge) => edge.kind === "shared-tag" && edge.via === "bulletin"), true);
});

test("record links use the record path, and a safe permalink is kept", () => {
  const graph = buildConstellation(SAMPLE);
  const plain = graph.nodes.find((node) => node.record_id === "AZDOC-A");
  const perm = graph.nodes.find((node) => node.record_id === "AZDOC-P");
  const bad = graph.nodes.find((node) => node.record_id === "AZDOC-Q");
  assert.equal(plain.href, "/record/AZDOC-A");
  assert.equal(perm.href, "/corpus/voynich-folio");
  assert.equal(bad.href, "/record/AZDOC-Q");
  assert.equal(plain.library, "aziel");
  assert.equal(graph.nodes.find((node) => node.record_id === "AZDOC-B").library, "corpus");
  for (const node of graph.nodes) {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
  }
  const historyHub = graph.nodes.find((node) => node.kind === "domain" && node.label === "history");
  const a = graph.nodes.find((node) => node.record_id === "AZDOC-A");
  const e = graph.nodes.find((node) => node.record_id === "AZDOC-E");
  assert.ok(Math.hypot(a.x - historyHub.x, a.y - historyHub.y) < Math.hypot(e.x - historyHub.x, e.y - historyHub.y));
});

test("the board stops at the tree cap and does not invent nodes for duplicate ids", () => {
  const rows = [];
  for (let i = 0; i < CONSTELLATION_CAP + 1; i++) {
    rows.push({ record_id: "AZDOC-N" + i, title: "Note " + i, domain: "lane-" + i, subjects: "topic-" + i, keywords: "" });
  }
  rows.push(rows[0]);
  const graph = constellationFromRows(rows);
  assert.equal(graph.truncated, true);
  assert.equal(graph.recordCount, CONSTELLATION_CAP);
  assert.equal(graph.nodes.filter((node) => node.kind === "record").length, CONSTELLATION_CAP);
});

test("constellation HTML labels derived lines and keeps record links", () => {
  const html = constellationBody(buildConstellation(SAMPLE));
  assert.match(html, /id="constellation"/);
  assert.match(html, /Links are never invented/);
  assert.match(html, /shared domain/);
  assert.match(html, /shared subject/);
  assert.match(html, /shared tag/);
  assert.match(html, /href="\/record\/AZDOC-A"/);
  assert.match(html, /href="\/corpus\/voynich-folio"/);
  assert.match(html, /data-kind="shared-subject"/);
  assert.match(html, /data-via="Voynich"/);
  assert.match(html, /href="\/search\?subject=Voynich"/);
  assert.match(html, /href="\/search\?domain=software"/);
  assert.match(html, /constellation-record aziel/);
  assert.match(html, /id="constellation-zoom-in"/);
  assert.match(html, /data-cluster="/);
  assert.doesNotMatch(html, /Indiana|Indianapolis|15:20|dual-lattice|\bsigned\b|\bimmutable\b/i);
  assert.match(treeBody({ libraries: new Map(), standalone: [] }), /Links are never invented/);
});

test("film gate and search hub stay free of the board", () => {
  const film = filmTheaterHtml();
  assert.match(film, /<video/);
  assert.match(film, /class="enter"/);
  assert.doesNotMatch(film, /id="constellation"/);
  const search = homeBody({ q: "", rows: [] });
  assert.match(search, /Search the libraries/);
  assert.match(search, /name="q"/);
  assert.match(search, /placeholder="Search title, text, author, domain, subjects, keywords…"/);
  assert.doesNotMatch(search, /id="constellation"/);
});

test("board sources avoid identity-lock wording", () => {
  const src = [
    readFileSync(new URL("./constellation.js", import.meta.url), "utf8"),
    readFileSync(new URL("../public/constellation-client.js", import.meta.url), "utf8"),
    CSS,
  ].join("\n");
  assert.match(src, /pointerdown/);
  assert.match(src, /pairDist/);
  assert.match(CSS, /\.constellation-board\{[^}]*touch-action:none/);
  assert.doesNotMatch(src, /Indiana|Indianapolis|15:20|dual-lattice|\bsigned\b|\bimmutable\b/i);
});

test("GET / stays the film and GET /constellation draws the board from records", async () => {
  const records = [
    { record_id: "AZDOC-S1", title: "Shelf paper 1", library: "aziel", domain: "history", subjects: "Voynich", keywords: "manuscript", created_utc: "2026-10-01" },
    { record_id: "AZDOC-S2", title: "Shelf paper 2", library: "corpus", domain: "history", subjects: "Voynich", keywords: "ink", created_utc: "2026-10-02" },
  ];
  const env = {
    DOWNLOADS: memoryKv({ [LIBRARY_INDEX_KEY]: JSON.stringify(sealPackedIndex({ records })) }),
    DB: quotaDb(),
  };
  const root = await worker.fetch(new Request(HOST + "/", { headers: human }), env, {});
  assert.equal(root.status, 200);
  const rootHtml = await root.text();
  assert.match(rootHtml, /<video/);
  assert.match(rootHtml, /class="enter"/);
  assert.doesNotMatch(rootHtml, /id="constellation"/);

  const res = await worker.fetch(new Request(HOST + "/constellation", { headers: human }), env, {});
  assert.equal(res.status, 200);
  assert.match(res.headers.get("X-Aziel-Stale") || "", /^snapshot/);
  const html = await res.text();
  assert.match(html, /id="constellation"/);
  assert.match(html, /Shelf paper 1/);
  assert.match(html, /shared subject/);
  assert.match(html, /Voynich/);
  assert.match(html, /class="jeeves-fab"/);
  assert.match(html, /Ask Jeeves/);
  assert.match(html, /src="\/constellation-client\.js\?v=1"/);
  assert.match(html, /href="\/search"/);
  assert.doesNotMatch(html, /<video/);
});

test("GET /constellation reads filed rows from D1 when the catalog answers", async () => {
  const rows = [
    { record_id: "AZDOC-D1", title: "Engine card", library: "aziel", domain: "software", subjects: "ForgeReceipts", keywords: "engine", created_utc: "2026-01-01" },
    { record_id: "AZDOC-D2", title: "Engine notes", library: "corpus", domain: "software", subjects: "CodeLock", keywords: "engine", created_utc: "2026-01-02" },
  ];
  const env = { DOWNLOADS: memoryKv(), DB: rowsDb(rows) };
  const res = await worker.fetch(new Request(HOST + "/constellation", { headers: human }), env, {});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Aziel-Stale"), null);
  const html = await res.text();
  assert.match(html, /Engine card/);
  assert.match(html, /data-kind="shared-domain"/);
  assert.match(html, /data-kind="shared-tag"/);
  assert.match(html, /class="jeeves-fab"/);
  assert.doesNotMatch(html, /id="constellation"[\s\S]*<video/);
});

test("GET /tree still renders and GET /map still names the map", async () => {
  const env = { DOWNLOADS: memoryKv(), DB: rowsDb([]) };
  const tree = await worker.fetch(new Request(HOST + "/tree", { headers: human }), env, {});
  assert.equal(tree.status, 200);
  const treeHtml = await tree.text();
  assert.match(treeHtml, /Evidence-based corpus tree/);
  assert.match(treeHtml, /Links are never invented/);
  assert.doesNotMatch(treeHtml, /id="constellation"/);
  const map = await worker.fetch(new Request(HOST + "/map", { headers: human }), env, {});
  assert.equal(map.status, 200);
  const mapHtml = await map.text();
  assert.match(mapHtml, /id="worldMap"/);
  assert.match(mapHtml, /src="\/map-client\.js\?v=3"/);
});
