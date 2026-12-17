import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { headMeta, SHARE_IMAGE, TAB_PATHS } from "./seo.js";
import { filmTheaterHtml } from "./film.js";
import { robotsTxt } from "./crawl.js";
import { isRateExemptPath } from "./rate-limit.js";
import { isPageView } from "./index.js";
import { handleHosted } from "./hosted.js";
import {
  CARD_WIDTH,
  CARD_HEIGHT,
  formatTruthScore,
  publishedTruthFormulaScore,
  resolveShareCard,
  shareCardPages,
  staticShareFile,
} from "./share-cards.js";
import { renderRecordSharePng } from "./share-card-png.js";

const root = dirname(fileURLToPath(import.meta.url));
const cardsDir = join(root, "../public/cards");
const BANNED = /Collin Horton|Indiana|15:20|1 Chronicles|legalName|homeLocation|identity-lock/i;
const HOST = "https://www.azielcorpuslibrary.net";

function pngSize(buf) {
  assert.equal(buf[0], 0x89);
  assert.equal(buf.slice(1, 4).toString("ascii"), "PNG");
  assert.equal(buf.slice(12, 16).toString("ascii"), "IHDR");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function pngText(buf) {
  const out = {};
  let o = 8;
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o);
    const type = buf.slice(o + 4, o + 8).toString("ascii");
    const data = buf.slice(o + 8, o + 8 + len);
    if (type === "tEXt") {
      const cut = data.indexOf(0);
      out[data.slice(0, cut).toString("latin1")] = data.slice(cut + 1).toString("latin1");
    }
    o += 12 + len;
    if (type === "IEND") break;
  }
  return out;
}

function assertLargeCard(html, imagePath) {
  const image = HOST + imagePath;
  assert.match(html, new RegExp('property="og:image" content="' + image.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + '"'));
  assert.match(html, /property="og:image:width" content="1200"/);
  assert.match(html, /property="og:image:height" content="630"/);
  assert.match(html, /property="og:image:alt" content="[^"]+"/);
  assert.match(html, /property="og:title" content="/);
  assert.match(html, /property="og:description" content="/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.match(html, new RegExp('name="twitter:image" content="' + image.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + '"'));
  assert.match(html, /name="twitter:title" content="/);
  assert.match(html, /name="twitter:description" content="/);
  assert.doesNotMatch(html, /twitter:card" content="summary"/);
  const alts = [...html.matchAll(/(?:og:image:alt|twitter:image:alt)" content="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(alts.length);
  for (const alt of alts) assert.doesNotMatch(alt, BANNED);
}

test("every public tab and extra page points at a 1200x630 card", () => {
  const pages = shareCardPages();
  const byPath = new Map(pages.map((row) => [row.path, row]));
  for (const tab of TAB_PATHS) {
    assert.ok(byPath.has(tab.href), tab.href);
  }
  for (const row of pages) {
    const html = headMeta({ title: row.title, path: row.path, kind: row.path === "/runtime" ? "runtime" : "" });
    assertLargeCard(html, "/cards/" + row.file);
    const card = resolveShareCard({ path: row.path, title: row.title });
    assert.equal(card.image, HOST + "/cards/" + row.file);
    assert.equal(card.width, CARD_WIDTH);
    assert.equal(card.height, CARD_HEIGHT);
    assert.equal(card.alt, row.alt);
    assert.doesNotMatch(card.alt, BANNED);
    assert.doesNotMatch(card.image, /sigil\.png/);
    const buf = readFileSync(join(cardsDir, row.file));
    const size = pngSize(buf);
    assert.equal(size.width, 1200);
    assert.equal(size.height, 630);
    const text = pngText(buf);
    assert.equal(text.Title, row.title);
    assert.equal(text.Kind, row.kind);
    assert.doesNotMatch(text.Title + (text.Source || "") + (text.Schematic || ""), BANNED);
    if (row.kind === "render") assert.ok(text.Source, row.file);
    if (row.file === "runtime.png") {
      assert.equal(text.Source, "public/film/og.jpg");
      assert.equal(text.Schematic, "dossiers/fraggate-aziel-dossier-1.0.md");
    }
    if (row.file === "home.png") assert.equal(text.Source, "public/film/corpus-poster.jpg");
    if (row.file !== "how-its-scored.png") {
      /* title cards do not print a numeric Truth Formula score */
    }
    assert.doesNotMatch(text.Title, /Truth Formula \d/);
  }
  assert.equal(SHARE_IMAGE, HOST + "/cards/home.png");
});

test("how it's scored does not print a Truth Formula number", () => {
  const html = headMeta({ title: "How it's scored", path: "/how-its-scored", kind: "scored" });
  assertLargeCard(html, "/cards/how-its-scored.png");
  assert.doesNotMatch(html, /Truth Formula \d/);
  assert.doesNotMatch(html, /og:image:alt" content="[^"]*\d/);
});

test("a record card shows a published Truth Formula score and omits one that is not published", () => {
  const published = {
    triad: { triad_input: "document_text", display: 66, combined: 0.658, ready: true },
    truth_formula: {
      engine: "TRUTH_FORMULA",
      name: "Cover-Up Truth Formula",
      score: 0.3,
      applicable: true,
      not_applicable: false,
      mode: "coverup",
    },
    applicability: {
      flags: { truth_formula: true, spre: true, clce: true, plr: false, bayesian: true, physics: false, linguistics: false },
    },
  };
  const row = {
    record_id: "AZDOC-C2B22EF9B23E",
    title: "Cover-Up Truth Formula v2.0",
    library: "aziel",
    author: "Aziel Eliab",
    filename: "blueprint.txt",
    content_sha256: "ab".repeat(32),
    body: "The cover-up suppressed the raw record. Officials said the file was lost. Metadata shadow on the ledger.",
  };
  assert.equal(publishedTruthFormulaScore(published, row), 0.3);
  assert.equal(formatTruthScore(0.3), "0.3");
  assert.notEqual(publishedTruthFormulaScore(published, row), 66);

  const bare = headMeta({
    title: "The Cockroach Doctrine",
    path: "/record/AZDOC-1",
    kind: "record",
    work: { title: "The Cockroach Doctrine", record_id: "AZDOC-1" },
  });
  assertLargeCard(bare, "/og/record/AZDOC-1.png");
  assert.match(bare, /Record on Aziel Corpus Library/);
  assert.doesNotMatch(bare, /Truth Formula/);

  const scored = headMeta({
    title: row.title,
    path: "/record/" + row.record_id,
    kind: "record",
    work: { title: row.title, record_id: row.record_id, truth_formula_score: 0.3 },
  });
  assertLargeCard(scored, "/og/record/" + row.record_id + ".png");
  assert.match(scored, /Truth Formula 0\.3/);
  assert.doesNotMatch(scored, /Truth Formula 66/);

  const stub = { ...published, triad: { triad_input: "filing_stub", display: 45, ready: false } };
  assert.equal(publishedTruthFormulaScore(stub, row), null);
  const hidden = {
    triad: { triad_input: "document_text", ready: true },
    truth_formula: { score: 0.5, applicable: false, not_applicable: true, status: "not_applicable" },
    applicability: { flags: { truth_formula: false, spre: false, clce: false, plr: false, bayesian: true, physics: false, linguistics: false } },
  };
  assert.equal(publishedTruthFormulaScore(hidden, { library: "corpus" }), null);
  assert.equal(publishedTruthFormulaScore(null, row), null);
  assert.equal(publishedTruthFormulaScore({ triad: { triad_input: "document_text" } }, row), null);
});

test("record share PNG is 1200x630 and only draws a score when one is passed", () => {
  const plain = renderRecordSharePng({ title: "Cover-Up Truth Formula v2.0" });
  const scored = renderRecordSharePng({ title: "Cover-Up Truth Formula v2.0", scoreText: "0.3" });
  assert.deepEqual(pngSize(plain), { width: 1200, height: 630 });
  assert.deepEqual(pngSize(scored), { width: 1200, height: 630 });
  assert.notEqual(Buffer.compare(plain, scored), 0);
  assert.match(plain.slice(0, 8).toString("hex"), /^89504e470d0a1a0a/);
  assert.equal(plain[0], 0x89);
});

test("robots and rate limits let card crawlers fetch the image", () => {
  const robots = robotsTxt();
  assert.match(robots, /User-agent: \*\nAllow: \//);
  assert.match(robots, /Allow: \/cards\n/);
  assert.match(robots, /Allow: \/og\n/);
  assert.doesNotMatch(robots, /Disallow: \/cards/);
  assert.doesNotMatch(robots, /Disallow: \/og/);
  for (const bot of ["Twitterbot", "Discordbot", "redditbot", "facebookexternalhit"]) {
    assert.doesNotMatch(robots, new RegExp("User-agent: " + bot + "\\nDisallow"));
  }
  assert.equal(isRateExemptPath("/cards/home.png"), true);
  assert.equal(isRateExemptPath("/og/record/AZDOC-1.png"), true);
  assert.equal(isPageView("/cards/home.png"), false);
  assert.equal(isPageView("/og/record/AZDOC-1.png"), false);
  assert.equal(staticShareFile("/cards/home.png"), "home.png");
  assert.equal(staticShareFile("/cards/not-a-card.png"), "");
});

test("the film gate keeps its poster and points the large card at the library still", () => {
  const html = filmTheaterHtml();
  const head = html.slice(0, html.indexOf("</head>"));
  const body = html.slice(html.indexOf("<body>"));
  assert.match(head, /og:image" content="https:\/\/www\.azielcorpuslibrary\.net\/cards\/home\.png"/);
  assert.match(head, /summary_large_image/);
  assert.match(body, /<main class="theater">/);
  assert.match(body, /\/film\/corpus-poster\.jpg/);
  assert.match(body, /class="enter" href="\/search"/);
  assert.doesNotMatch(body, /\/cards\/home\.png/);
});

function dbEnv(row) {
  const stmt = {
    bind() { return this; },
    async run() { return { success: true }; },
    async first() { return row; },
    async all() { return { results: [] }; },
  };
  return { DB: { prepare() { return stmt; }, async batch() { return []; } } };
}

test("card routes answer 200 image/png without a session", async () => {
  const home = readFileSync(join(cardsDir, "home.png"));
  const env = {
    ASSETS: {
      async fetch() {
        return new Response(home, { status: 200, headers: { "Content-Length": String(home.length) } });
      },
    },
  };
  const url = new URL(HOST + "/cards/home.png");
  const res = await handleHosted(new Request(url, { headers: { "User-Agent": "Twitterbot" } }), url, env, {}, null, null);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.match(res.headers.get("cache-control") || "", /public/);
  assert.doesNotMatch(res.headers.get("x-robots-tag") || "", /noindex/i);
  const body = Buffer.from(await res.arrayBuffer());
  assert.deepEqual(pngSize(body), { width: 1200, height: 630 });

  const review = {
    triad: { triad_input: "document_text", display: 66, combined: 0.658, ready: true },
    truth_formula: { score: 0.3, applicable: true, not_applicable: false, engine: "TRUTH_FORMULA" },
    applicability: { flags: { truth_formula: true, spre: true, clce: true, plr: false, bayesian: true, physics: false, linguistics: false } },
  };
  const row = {
    record_id: "AZDOC-C2B22EF9B23E",
    title: "Cover-Up Truth Formula v2.0",
    library: "aziel",
    author: "Aziel Eliab",
    filename: "blueprint.txt",
    content_sha256: "cd".repeat(32),
    body: "The cover-up suppressed the raw record.",
    review_json: JSON.stringify(review),
  };
  const ogUrl = new URL(HOST + "/og/record/AZDOC-C2B22EF9B23E.png");
  const og = await handleHosted(new Request(ogUrl, { headers: { "User-Agent": "Discordbot" } }), ogUrl, dbEnv(row), {}, null, null);
  assert.equal(og.status, 200);
  assert.equal(og.headers.get("content-type"), "image/png");
  const ogBody = Buffer.from(await og.arrayBuffer());
  const expect = renderRecordSharePng({ title: row.title, scoreText: "0.3" });
  assert.equal(Buffer.compare(ogBody, expect), 0);

  const missingUrl = new URL(HOST + "/og/record/AZDOC-MISSING.png");
  const missing = await handleHosted(new Request(missingUrl, { headers: { "User-Agent": "redditbot" } }), missingUrl, dbEnv(null), {}, null, null);
  assert.equal(missing.status, 200);
  assert.equal(missing.headers.get("content-type"), "image/png");
  const missingBody = Buffer.from(await missing.arrayBuffer());
  const noScore = renderRecordSharePng({ title: "Record" });
  assert.equal(Buffer.compare(missingBody, noScore), 0);
  assert.notEqual(Buffer.compare(missingBody, expect), 0);
});
