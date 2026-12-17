import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson } from "./ledger.js";
import { LOCKSET, LOCKSET_INDEXES, LOCKSET_TIP, locksetFile } from "./ingest-receipt.js";
import { LIVE_PUBLIC_DOORS } from "./public-doors.js";
import { filmTheaterHtml } from "./film.js";
import { page } from "./ui.js";
import {
  AUTHOR,
  FILM_PREIMAGE,
  MARGIN_KEY_SEQUENCE,
  MARGIN_PATH,
  NIBBLE_COLORS,
  coreKeys,
  interleaveStrands,
  isMarginPath,
  marginHtml,
  marginKeyScript,
  marginMarkHtml,
  marginResponseBody,
  marginShelfHtml,
  marginTxt,
  preimageDigest,
  sisterPieces,
  strandAt,
  substitutionCipher,
  tipDigest,
  tipFromPublishedFile,
  vigenere,
} from "./margin-marks.js";

function sha256Utf8(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

function vigenereDecrypt(text, key) {
  const k = String(key).toUpperCase().replace(/[^A-Z]/g, "");
  let ki = 0;
  let out = "";
  for (const ch of String(text)) {
    const up = ch.toUpperCase();
    const code = up.charCodeAt(0);
    if (code < 65 || code > 90) {
      out += ch;
      continue;
    }
    const shift = k.charCodeAt(ki % k.length) - 65;
    ki += 1;
    out += String.fromCharCode(65 + ((code - 65 - shift + 26) % 26));
  }
  return out;
}

function filmMastLastWord(html) {
  const mast = String(html).match(/<header class="mast">([\s\S]*?)<\/header>/);
  assert.ok(mast, "film mast");
  const text = mast[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return text.split(" ").pop();
}

const BANNED = /Indiana|Fishers|Collin|Horton|\b1995\b|15:20|identity-lock|Chronicles|Elroi|Elias Artista/;

test("each published puzzle answer verifies", () => {
  assert.equal(preimageDigest(), sha256Utf8(FILM_PREIMAGE));
  assert.match(filmTheaterHtml(), new RegExp(FILM_PREIMAGE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  assert.equal(vigenere("A", "B", false), "B");
  assert.equal(vigenere("Z", "B", false), "A");
  assert.equal(vigenere("A-B", "BC", false), "B-D");
  const key = MARGIN_KEY_SEQUENCE.toUpperCase();
  const cipher = substitutionCipher();
  assert.equal(vigenere(cipher, key, true), LOCKSET.id);
  assert.equal(vigenereDecrypt(cipher, key), LOCKSET.id);
  assert.equal(filmMastLastWord(filmTheaterHtml()).toUpperCase(), key);

  assert.equal(tipDigest(), sha256Utf8(canonicalJson(LOCKSET)));
  assert.equal(tipDigest(), LOCKSET_TIP);
  const fromFile = tipFromPublishedFile(locksetFile());
  assert.equal(fromFile.digest, fromFile.sha256);
  assert.equal(fromFile.digest, LOCKSET_TIP);
  assert.equal(fromFile.id, LOCKSET.id);
  assert.deepEqual(coreKeys(), Object.keys(LOCKSET).sort());

  const pieces = sisterPieces();
  const strands = pieces.strand_sites.map((site) => site.strand);
  assert.equal(interleaveStrands(strands), LOCKSET_TIP);
  assert.equal(strandAt(LOCKSET_TIP, 0), strands[0]);
  for (let i = 0; i < LOCKSET_TIP.length; i += 1) {
    assert.equal(strands[i % 4][Math.floor(i / 4)], LOCKSET_TIP[i]);
  }
});

test("margin pages publish the checks and withhold the other strands", () => {
  const html = marginHtml();
  const txt = marginTxt();
  const pieces = sisterPieces();
  assert.match(html, /<h1>Margin marks<\/h1>/);
  assert.match(html, /Visitor puzzle/);
  assert.ok(html.includes('id="margin-preimage">' + preimageDigest()));
  assert.ok(html.includes('id="margin-cipher">' + substitutionCipher()));
  assert.ok(html.includes('id="margin-strand">' + strandAt(LOCKSET_TIP, 0)));
  assert.match(html, /id="margin-core-keys"/);
  assert.match(html, new RegExp(coreKeys().join(" ")));
  assert.match(txt, new RegExp("Digest: " + preimageDigest()));
  assert.match(txt, new RegExp("Ciphertext: " + substitutionCipher()));
  assert.match(txt, new RegExp("Strand 0: " + strandAt(LOCKSET_TIP, 0)));
  assert.doesNotMatch(html, /I do not ask you to believe a name/);
  assert.doesNotMatch(txt, /I do not ask you to believe a name/);
  assert.doesNotMatch(html, new RegExp(LOCKSET.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(txt, new RegExp(LOCKSET.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(html, new RegExp(LOCKSET_TIP));
  assert.doesNotMatch(txt, new RegExp(LOCKSET_TIP));
  for (const site of pieces.strand_sites) {
    if (site.index === 0) continue;
    assert.equal(html.includes(site.strand), false);
    assert.equal(txt.includes(site.strand), false);
  }
  assert.match(html, /<nav class="margin-nav" aria-label="Library">/);
  assert.match(html, /href="\/search">Search/);
  assert.match(html, /href="\/tree">Tree/);
  assert.match(html, /href="\/map">Map/);
  assert.match(html, /href="\/lockset.json"/);
  assert.match(html, /href="\/receipts\/verify"/);
  assert.match(html, /Skip to puzzles/);
  assert.doesNotMatch(html, /og:image|twitter:image/);
  assert.equal(AUTHOR, "Aziel Eliab");
  assert.doesNotMatch(html + txt + marginMarkHtml("film") + marginKeyScript(), BANNED);
});

test("sister pieces name every robots door and the four lockset indexes", () => {
  const pieces = sisterPieces();
  assert.equal(pieces.strand_sites.length, 4);
  assert.deepEqual(pieces.strand_sites.map((site) => site.href), LOCKSET_INDEXES.slice(0, 4));
  assert.equal(pieces.strand_sites[0].here, true);
  assert.equal(pieces.strand_sites[1].href, "https://www.azieleliab.com/");
  assert.equal(pieces.strand_sites[2].href, "https://godlock.uk/");
  assert.equal(pieces.strand_sites[3].href, "https://www.hedidntjump.com/");
  assert.equal(pieces.strand_sites[3].robots_href, "https://hedidntjump.com/");
  assert.equal(pieces.github_index, "https://github.com/AzielEliab/aziel-corpus");
  assert.equal(pieces.return_href, "https://www.azielcorpuslibrary.net/margin");
  assert.equal(pieces.palette.length, 16);
  assert.deepEqual(pieces.palette, NIBBLE_COLORS.slice());
  const echoIds = pieces.echo_sites.map((site) => site.id);
  assert.deepEqual(echoIds, ["furnace", "unseal", "whitestone", "aziel-runtime", "trades-runtime", "miragegrid"]);
  for (const site of pieces.echo_sites) {
    assert.equal(site.strand, null);
    const door = LIVE_PUBLIC_DOORS.find((row) => row.id === site.id);
    assert.equal(site.href, door.href);
  }
  assert.equal(pieces.strand_sites.length + pieces.echo_sites.length, LIVE_PUBLIC_DOORS.length);
  const html = marginHtml();
  const txt = marginTxt();
  for (const site of pieces.strand_sites) assert.match(html, new RegExp(site.href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  for (const site of pieces.echo_sites) {
    assert.match(txt, new RegExp(site.href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(html, new RegExp(site.href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.match(txt, /https:\/\/www\.furnaceisntfree\.com\//);
  assert.match(txt, /https:\/\/furnaceisntfree\.com\/aziel\//);
  assert.match(txt, /https:\/\/www\.timetounsealthebook\.net/);
});

test("the film gate keeps its picture, poster, and Enter, and gains a margin mark", () => {
  const film = filmTheaterHtml();
  assert.match(film, /<video class="film" poster="\/film\/corpus-poster\.jpg"/);
  assert.match(film, /src="\/film\/aziel-corpus-the-record\.mp4\?v=1"/);
  assert.match(film, /href="\/search">Enter</);
  assert.match(film, /What matters is the record\./);
  assert.match(film, /Not the name\./);
  assert.match(film, /property="og:image" content="https:\/\/www\.azielcorpuslibrary\.net\/film\/og\.jpg"/);
  assert.match(film, /name="twitter:image" content="https:\/\/www\.azielcorpuslibrary\.net\/film\/og\.jpg"/);
  assert.match(film, /data-margin-placement="film"/);
  assert.match(film, /class="margin-mark"/);
  assert.match(film, new RegExp(strandAt(LOCKSET_TIP, 0)));
  assert.match(film, /"margin":"\/margin"/);
  assert.match(film, /id="corpus-site-footer"/);
  assert.doesNotMatch(film, /class="brandrow"/);
  assert.doesNotMatch(marginKeyScript(), /preventDefault/);
  assert.match(marginKeyScript(), new RegExp(JSON.stringify(MARGIN_KEY_SEQUENCE)));
  const visible = film.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "");
  assert.match(visible, /class="margin-mark"/);
  assert.doesNotMatch(visible, /display:\s*none/);
});

test("search, tree, and map keep their pages and carry the mark", () => {
  const search = page("Corpus Search", "<h1>Search the libraries</h1>", { path: "/search", kind: "search" });
  const tree = page("Corpus Tree", "<h1>Tree</h1>", { path: "/tree", kind: "tree" });
  const map = page("Temporal Map", "<h1>Map</h1>", { path: "/map", kind: "map", scripts: ["/map-client.js?v=3", "/map-pins.js?v=1"] });
  const software = page("Software", "<h1>Softwares</h1>", { path: "/software", kind: "software" });
  for (const html of [search, tree, map]) {
    assert.match(html, /class="margin-mark"/);
    assert.match(html, /id="jeevesFab"/);
    assert.match(html, /id="corpus-site-footer"/);
    assert.match(html, new RegExp(strandAt(LOCKSET_TIP, 0)));
  }
  assert.match(search, /<h1>Search the libraries<\/h1>/);
  assert.match(search, /aria-label="Sister sites"/);
  assert.match(tree, /<h1>Tree<\/h1>/);
  assert.match(map, /<h1>Map<\/h1>/);
  assert.match(map, /\/map-client\.js\?v=3/);
  assert.match(map, /\/map-pins\.js\?v=1/);
  assert.doesNotMatch(software, /class="margin-mark"/);
  assert.equal(marginShelfHtml("/software"), "");
  assert.equal(marginShelfHtml("/"), "");
});

test("GET /margin and /margin.txt are public reads", async () => {
  assert.equal(isMarginPath("/margin"), true);
  assert.equal(isMarginPath("/margin/"), true);
  assert.equal(isMarginPath("/margin.txt"), true);
  assert.equal(isMarginPath("/search"), false);
  assert.match(marginResponseBody("/margin.txt").type, /text\/plain/);
  assert.match(marginResponseBody("/margin").type, /text\/html/);
  const { default: worker } = await import("./index.js");
  const htmlRes = await worker.fetch(new Request("https://www.azielcorpuslibrary.net/margin", {
    headers: { "User-Agent": "Mozilla/5.0" },
  }), {}, {});
  assert.equal(htmlRes.status, 200);
  assert.match(htmlRes.headers.get("content-type") || "", /text\/html/);
  const html = await htmlRes.text();
  assert.match(html, /<h1>Margin marks<\/h1>/);
  assert.match(html, new RegExp(preimageDigest()));
  assert.equal(htmlRes.headers.get("content-security-policy") == null, false);
  const txtRes = await worker.fetch(new Request("https://www.azielcorpuslibrary.net/margin.txt"), {}, {});
  assert.equal(txtRes.status, 200);
  assert.match(txtRes.headers.get("content-type") || "", /text\/plain/);
  const txt = await txtRes.text();
  assert.match(txt, /Strand 0: /);
  const head = await worker.fetch(new Request("https://www.azielcorpuslibrary.net/margin/", { method: "HEAD" }), {}, {});
  assert.equal(head.status, 200);
  const posted = await worker.fetch(new Request("https://www.azielcorpuslibrary.net/margin", { method: "POST" }), {}, {});
  assert.equal(posted.status, 405);
  const denied = await posted.json();
  assert.equal(denied.written, false);
  assert.equal(denied.error, "read only");
});
