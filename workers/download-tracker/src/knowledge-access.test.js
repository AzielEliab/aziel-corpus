import test from "node:test";
import assert from "node:assert/strict";
import { installUnavailableOrigin } from "./fixtures/hermetic-observe.js";

installUnavailableOrigin();

import worker from "./index.js";
import { headMeta } from "./seo.js";
import { filmTheaterHtml } from "./film.js";
import { page } from "./ui.js";
import { robotsTxt, citeDoc } from "./crawl.js";
import { buildRecordCite, serveRecordMachine } from "./record-llm.js";
import { LIBRARY_INDEX_KEY } from "./library-index.js";
import {
  KNOWLEDGE_BOTS,
  PERSON_ID,
  PUBLIC_AUTHOR,
  citationMeta,
  libraryBibTeX,
  libraryCsl,
  recordBibTeX,
  recordCsl,
  prefersMarkdown,
  llmsFullText,
  tdmrepBody,
  TDMREP_TYPE,
  pageCitationMeta,
} from "./knowledge-access.js";

const HOST = "https://www.azielcorpuslibrary.net";
const BANNED = /Collin Horton|Indianapolis|Indiana|immutable|dual-lattice|10\.5281\/zenodo|1 Chronicles 15:20/i;

function memoryKv(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put() {},
    async list() { throw new Error("KV.list is not allowed"); },
  };
}

function envWith(records = []) {
  return {
    DB: {
      prepare() {
        return {
          bind() { return this; },
          async all() { return { success: true, results: [] }; },
          async first() { return null; },
        };
      },
    },
    DOWNLOADS: memoryKv({
      [LIBRARY_INDEX_KEY]: JSON.stringify({ key: LIBRARY_INDEX_KEY, version: 1, records }),
    }),
  };
}

async function get(env, path, headers) {
  return worker.fetch(new Request(HOST + path, {
    method: "GET",
    headers: { "User-Agent": "Mozilla/5.0", ...(headers || {}) },
  }), env, {});
}

test("citation meta is invisible Highwire and Dublin Core, with PDF only when a PDF exists", () => {
  const home = pageCitationMeta({ kind: "search", path: "/search", title: "Corpus Search" }, HOST + "/search");
  assert.match(home, /name="citation_title" content="Aziel Digital Library"/);
  assert.match(home, /name="citation_author" content="Aziel Eliab"/);
  assert.match(home, /name="citation_public_url" content="https:\/\/www\.azielcorpuslibrary\.net\/search"/);
  assert.match(home, /name="DC\.title"/);
  assert.match(home, /name="DC\.creator" content="Aziel Eliab"/);
  assert.match(home, /name="DC\.identifier" content="https:\/\/www\.azielcorpuslibrary\.net\/search"/);
  assert.match(home, /name="DC\.rights" content="Apache-2\.0"/);
  assert.doesNotMatch(home, /citation_pdf_url/);
  assert.doesNotMatch(home, /citation_date/);
  assert.doesNotMatch(home, /<(?!meta\b)[a-z]/i);

  const pdf = citationMeta({
    title: "Field note",
    url: HOST + "/aziellibrary/field-note",
    author: PUBLIC_AUTHOR,
    date: "2026-09-01T13:02:00Z",
    pdfUrl: HOST + "/file/AZDOC-PDF",
    identifiers: [HOST + "/aziellibrary/field-note", "sha256:" + "ab".repeat(32)],
    rights: "Apache-2.0",
  });
  assert.match(pdf, /name="citation_date" content="2026\/09\/01"/);
  assert.match(pdf, /name="citation_pdf_url" content="https:\/\/www\.azielcorpuslibrary\.net\/file\/AZDOC-PDF"/);
  assert.match(pdf, /name="DC\.identifier" content="sha256:abab/);
  assert.equal((pdf.match(/name="DC\.identifier"/g) || []).length, 2);

  const plain = pageCitationMeta({
    kind: "record",
    path: "/record/AZDOC-TEXT",
    work: {
      title: "Notes",
      record_id: "AZDOC-TEXT",
      author: "Ada Lovelace",
      library: "corpus",
      filename: "notes.txt",
      content_type: "text/plain",
      content_sha256: "c".repeat(64),
      datePublished: "2026-08-02",
    },
  }, HOST + "/record/AZDOC-TEXT");
  assert.match(plain, /name="citation_author" content="Ada Lovelace"/);
  assert.doesNotMatch(plain, /citation_pdf_url/);
  assert.match(plain, /name="DC\.rights" content="No separate rights grant is stored for this record\."/);
  assert.match(plain, /sha256:c{64}/);
  assert.doesNotMatch(plain + home + pdf, BANNED);
  assert.doesNotMatch(plain + home + pdf, new RegExp(PERSON_ID.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "extra"));
});

test("record and film heads carry citation meta and feed alternates, and the body does not", () => {
  const record = headMeta({
    title: "Field note",
    path: "/aziellibrary/field-note",
    kind: "record",
    work: {
      title: "Field note",
      record_id: "AZDOC-FIELD",
      author: "Aziel Eliab",
      library: "aziel",
      filename: "field-note.pdf",
      content_type: "application/pdf",
      content_sha256: "d".repeat(64),
      datePublished: "2026-09-01T00:00:00Z",
    },
  });
  assert.match(record, /name="citation_author" content="Aziel Eliab"/);
  assert.match(record, /name="citation_public_url" content="https:\/\/www\.azielcorpuslibrary\.net\/aziellibrary\/field-note"/);
  assert.match(record, /name="citation_pdf_url"/);
  assert.match(record, /rel="alternate" href="https:\/\/www\.azielcorpuslibrary\.net\/atom\.xml" type="application\/atom\+xml"/);
  assert.match(record, /rel="alternate" href="https:\/\/www\.azielcorpuslibrary\.net\/feed\.json" type="application\/feed\+json"/);
  assert.match(record, /\/record\/AZDOC-FIELD\/cite\.bib/);
  const film = filmTheaterHtml();
  const filmHead = film.slice(0, film.toLowerCase().indexOf("</head>"));
  const filmBody = film.slice(film.toLowerCase().indexOf("<body>"));
  assert.match(filmHead, /name="citation_title" content="Aziel Corpus Library"/);
  assert.match(filmHead, /name="citation_author" content="Aziel Eliab"/);
  assert.match(filmHead, /application\/atom\+xml/);
  assert.doesNotMatch(filmBody, /citation_title|atom\.xml|feed\.json/);
  const html = page("Field note", "<p>Shelf</p>", {
    path: "/aziellibrary/field-note",
    kind: "record",
    work: { title: "Field note", record_id: "AZDOC-FIELD", author: "Aziel Eliab", library: "aziel" },
  });
  const split = html.toLowerCase().indexOf("</head>");
  assert.match(html.slice(0, split), /citation_title/);
  assert.doesNotMatch(html.slice(split), /citation_title|name="DC\.title"/);
});

test("markdown negotiation prefers text/markdown only when it outranks HTML", () => {
  assert.equal(prefersMarkdown("text/markdown"), true);
  assert.equal(prefersMarkdown("text/markdown, text/html;q=0.8"), true);
  assert.equal(prefersMarkdown("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"), false);
  assert.equal(prefersMarkdown("text/html, text/markdown;q=0.5"), false);
  assert.equal(prefersMarkdown(""), false);
});

test("library and record citation exports stay honest and cite Aziel Eliab", () => {
  const cite = citeDoc();
  const bib = libraryBibTeX(cite);
  const csl = libraryCsl(cite);
  assert.match(bib, /^@misc\{aziel-digital-library,/);
  assert.match(bib, /author = \{Aziel Eliab\}/);
  assert.match(bib, /url = \{https:\/\/www\.azielcorpuslibrary\.net\/\}/);
  assert.doesNotMatch(bib, /^\s*doi\s*=/im);
  assert.equal(csl[0].id, "aziel-digital-library");
  assert.equal(csl[0].author[0].literal, "Aziel Eliab");
  assert.equal(csl[0].rights, "Apache-2.0");
  assert.equal(Object.prototype.hasOwnProperty.call(csl[0], "DOI"), false);
  assert.ok(csl.length > 1);
  const record = {
    record_id: "AZDOC-CITE",
    title: "A & B note",
    author: { "@type": "Person", "@id": PERSON_ID, name: "Aziel Eliab" },
    url: HOST + "/record/AZDOC-CITE",
    permalink: HOST + "/aziellibrary/a-b-note",
    file_url: HOST + "/file/AZDOC-CITE",
    content_sha256: "e".repeat(64),
    shelf: "aziel",
    summary: "Short summary.",
  };
  const row = { created_utc: "2026-09-01T13:02:00Z", content_type: "application/pdf", filename: "a-b.pdf", record_id: "AZDOC-CITE" };
  const rbib = recordBibTeX(record, row);
  const rcsl = recordCsl(record, row);
  assert.match(rbib, /title = \{A \\& B note\}/);
  assert.match(rbib, /year = \{2026\}/);
  assert.match(rbib, /month = \{sep\}/);
  assert.match(rbib, /pdf = \{https:\/\/www\.azielcorpuslibrary\.net\/file\/AZDOC-CITE\}/);
  assert.match(rbib, /note = \{sha256:e{64}\}/);
  assert.equal(rcsl[0].type, "article");
  assert.equal(rcsl[0].URL, HOST + "/aziellibrary/a-b-note");
  assert.deepEqual(rcsl[0].issued, { "date-parts": [[2026, 9, 1]] });
  assert.match(rcsl[0].note, /sha256:e{64}/);
  assert.match(rcsl[0].note, /pdf:/);
  assert.doesNotMatch(bib + rbib + JSON.stringify(csl) + JSON.stringify(rcsl), BANNED);
});

test("llms-full keeps the llms body and copies packed cards without inventing any", () => {
  const llms = "# Aziel Digital Library\n\nAuthor: Aziel Eliab\n";
  const missing = llmsFullText(llms, null);
  assert.ok(missing.startsWith(llms));
  assert.match(missing, /No cards are invented/);
  const full = llmsFullText(llms, [{
    record_id: "AZDOC-CARD",
    title: "Card title",
    author: "Aziel Eliab",
    permalink: "/aziellibrary/card-title",
    content_sha256: "f".repeat(64),
  }]);
  assert.ok(full.startsWith(llms));
  assert.match(full, /AZDOC-CARD/);
  assert.match(full, /title: Card title/);
  assert.match(full, /author: Aziel Eliab/);
  assert.match(full, /https:\/\/www\.azielcorpuslibrary\.net\/aziellibrary\/card-title/);
  assert.match(full, new RegExp("sha256:" + "f".repeat(64)));
  assert.equal(tdmrepBody(), "[{\"location\":\"/\",\"tdm-reservation\":0}]");
});

test("robots.txt appends explicit Allow: / groups and keeps the existing Disallow lines", () => {
  const txt = robotsTxt();
  assert.match(txt, /Content-Signal: search=yes, ai-input=yes, ai-train=yes/);
  for (const bot of KNOWLEDGE_BOTS) {
    const esc = bot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(txt, new RegExp("User-agent: " + esc + "\\nAllow: /\\n"));
    assert.equal((txt.match(new RegExp("^User-agent: " + esc + "$", "gm")) || []).length, 1);
  }
  assert.doesNotMatch(txt, /^Disallow: \/$(?![\s\S])/m);
  assert.match(txt, /Disallow: \/login/);
  assert.match(txt, /Allow: \/\.well-known\/tdmrep\.json/);
  assert.doesNotMatch(txt, /security\.txt/);
});

test("new machine routes return 200 with the declared types", async () => {
  const env = envWith([{
    record_id: "AZDOC-CARD000001",
    title: "Packed card",
    author: "Aziel Eliab",
    library: "aziel",
    permalink: "/aziellibrary/packed-card",
    created_utc: "2026-09-01T13:02:00Z",
    permalink_locked: true,
    permalink_slug: "packed-card",
    content_sha256: "a".repeat(64),
  }]);
  const tdm = await get(env, "/.well-known/tdmrep.json");
  assert.equal(tdm.status, 200);
  assert.equal(tdm.headers.get("Content-Type"), TDMREP_TYPE);
  assert.equal(await tdm.text(), "[{\"location\":\"/\",\"tdm-reservation\":0}]");

  const bib = await get(env, "/cite.bib");
  assert.equal(bib.status, 200);
  assert.match(bib.headers.get("Content-Type") || "", /application\/x-bibtex/);
  const bibText = await bib.text();
  assert.match(bibText, /@misc\{aziel-digital-library,/);
  assert.match(bibText, /Aziel Eliab/);
  assert.doesNotMatch(bibText, /^\s*doi\s*=/im);

  const cslRes = await get(env, "/cite.csl.json");
  assert.equal(cslRes.status, 200);
  assert.match(cslRes.headers.get("Content-Type") || "", /application\/vnd\.citationstyles\.csl\+json/);
  const csl = await cslRes.json();
  assert.ok(Array.isArray(csl) && csl.length > 0);
  assert.equal(csl[0].author[0].literal, "Aziel Eliab");
  assert.equal(csl[0].DOI, undefined);

  const atom = await get(env, "/atom.xml");
  assert.equal(atom.status, 200);
  assert.match(atom.headers.get("Content-Type") || "", /application\/atom\+xml/);
  const atomBody = await atom.text();
  assert.match(atomBody, /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom">/);
  assert.match(atomBody, /<\/feed>/);
  assert.match(atom.headers.get("Link") || "", /rel="self"/);

  const feed = await get(env, "/feed.json");
  assert.equal(feed.status, 200);
  assert.match(feed.headers.get("Content-Type") || "", /application\/feed\+json/);
  const feedDoc = await feed.json();
  assert.equal(feedDoc.version, "https://jsonfeed.org/version/1.1");
  assert.ok(Array.isArray(feedDoc.items));

  const llms = await get(env, "/llms.txt");
  assert.equal(llms.status, 200);
  const llmsBody = await llms.text();
  const full = await get(env, "/llms-full.txt");
  assert.equal(full.status, 200);
  assert.match(full.headers.get("Content-Type") || "", /text\/plain/);
  const fullBody = await full.text();
  assert.ok(fullBody.startsWith(llmsBody));
  assert.match(fullBody, /AZDOC-CARD000001/);
  assert.match(fullBody, /Packed card/);

  const indexMd = await get(env, "/index.md");
  assert.equal(indexMd.status, 200);
  assert.match(indexMd.headers.get("Content-Type") || "", /text\/markdown/);
  assert.equal(await indexMd.text(), llmsBody);

  const mdHome = await get(env, "/", { Accept: "text/markdown" });
  assert.equal(mdHome.status, 200);
  assert.match(mdHome.headers.get("Content-Type") || "", /text\/markdown/);
  assert.match(mdHome.headers.get("Vary") || "", /Accept/);
  assert.equal(await mdHome.text(), llmsBody);

  const htmlHome = await get(env, "/", { Accept: "text/html" });
  assert.equal(htmlHome.status, 200);
  assert.match(htmlHome.headers.get("Content-Type") || "", /text\/html/);
  assert.match(htmlHome.headers.get("Vary") || "", /Accept/);
  const html = await htmlHome.text();
  assert.match(html, /<html/i);
  assert.doesNotMatch(html.slice(html.toLowerCase().indexOf("<body>")), /citation_title/);

  const robots = await get(env, "/robots.txt");
  assert.equal(robots.status, 200);
  const robotsBody = await robots.text();
  assert.match(robotsBody, /User-agent: archive\.org_bot\nAllow: \//);
  assert.match(robotsBody, /User-agent: SemanticScholarBot\nAllow: \//);
  assert.match(robotsBody, /Content-Signal: search=yes, ai-input=yes, ai-train=yes/);
});

test("per-record BibTeX and CSL-JSON come from the record cite", async () => {
  const paper = "AZDOC-F99F22A4D2B1";
  const records = [{
    record_id: paper,
    title: "azbrowser-aziel-dossier-1.0.md",
    author: "Aziel Eliab",
    library: "aziel",
    filename: "azbrowser-aziel-dossier-1.0.md",
    content_sha256: "a".repeat(64),
    created_utc: "2026-04-04T00:00:00Z",
  }];
  const env = envWith(records);
  const bib = await serveRecordMachine(env, "/record/" + paper + "/cite.bib");
  const csl = await serveRecordMachine(env, "/record/" + paper + "/cite.csl.json");
  assert.equal(bib.status, 200);
  assert.match(bib.headers.get("Content-Type") || "", /application\/x-bibtex/);
  const bibText = await bib.text();
  assert.match(bibText, /Aziel Eliab/);
  assert.match(bibText, /azbrowser-aziel-dossier-1\.0\.md/);
  assert.doesNotMatch(bibText, /citation_pdf_url|application\/pdf/);
  const doc = await csl.json();
  assert.equal(csl.status, 200);
  assert.equal(doc[0].title, "azbrowser-aziel-dossier-1.0.md");
  assert.equal(doc[0].author[0].literal, "Aziel Eliab");
  assert.match(doc[0].note, /sha256:a{64}/);
  assert.doesNotMatch(doc[0].note || "", /pdf:/);
  const cite = buildRecordCite({ paper, row: records[0], meta: {}, review: null, zsolver: null });
  assert.equal(cite.bib.endsWith("/cite.bib"), true);
  assert.equal(cite.csl.endsWith("/cite.csl.json"), true);
  assert.equal(cite.author["@id"], PERSON_ID);
});
