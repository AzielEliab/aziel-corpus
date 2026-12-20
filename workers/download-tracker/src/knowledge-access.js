/**
 * Wave 1 knowledge-access surfaces.
 * Machine-only. No visible HTML chrome. Published page copy stays as it is.
 * Author: Aziel Eliab. Person @id stays https://www.azieleliab.com/#aziel.
 */
export const HOST = "https://www.azielcorpuslibrary.net";
export const PUBLIC_AUTHOR = "Aziel Eliab";
export const PERSON_ID = "https://www.azieleliab.com/#aziel";
export const LIBRARY_TITLE = "Aziel Digital Library";
export const SITE_RIGHTS = "Apache-2.0";
export const UNSTATED_RECORD_RIGHTS = "No separate rights grant is stored for this record.";

export const TDMREP_PATH = "/.well-known/tdmrep.json";
export const TDMREP_TYPE = "application/tdmrep+json";
export const ATOM_PATH = "/atom.xml";
export const JSON_FEED_PATH = "/feed.json";
export const CITE_BIB_PATH = "/cite.bib";
export const CITE_CSL_PATH = "/cite.csl.json";
export const LLMS_FULL_PATH = "/llms-full.txt";
export const INDEX_MD_PATH = "/index.md";

export const BIBTEX_TYPE = "application/x-bibtex; charset=utf-8";
export const CSL_TYPE = "application/vnd.citationstyles.csl+json; charset=utf-8";
export const MARKDOWN_TYPE = "text/markdown; charset=utf-8";
export const ATOM_TYPE = "application/atom+xml; charset=utf-8";
export const JSON_FEED_TYPE = "application/feed+json; charset=utf-8";

/** Explicit Allow: / groups. Appended to robots.txt. Not folded into the AI bot group. */
export const KNOWLEDGE_BOTS = Object.freeze([
  "archive.org_bot",
  "ia_archiver",
  "SemanticScholarBot",
  "OpenAlex",
  "FeedFetcher-Google",
  "Twitterbot",
  "Slackbot",
  "Discordbot",
  "AhrefsBot",
  "UptimeRobot",
]);

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
  }[c]));
}

function meta(name, content) {
  if (content == null || content === "") return "";
  return "<meta name=\"" + esc(name) + "\" content=\"" + esc(content) + "\">";
}

function link(rel, href, type, title) {
  let extra = "";
  if (type) extra += " type=\"" + esc(type) + "\"";
  if (title) extra += " title=\"" + esc(title) + "\"";
  return "<link rel=\"" + esc(rel) + "\" href=\"" + esc(href) + "\"" + extra + ">";
}

export function feedAlternateLinks() {
  return link("alternate", HOST + ATOM_PATH, "application/atom+xml", "Aziel Digital Library uploads")
    + link("alternate", HOST + JSON_FEED_PATH, "application/feed+json", "Aziel Digital Library uploads");
}

/** YYYY-MM-DD prefix only. No clock shift. Empty when the stamp has no calendar day. */
export function citationDay(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return { year: m[1], month: m[2], day: m[3], slash: m[1] + "/" + m[2] + "/" + m[3] };
}

export function sha256Id(value) {
  const hex = String(value || "").trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? "sha256:" + hex : "";
}

export function recordIsPdf(row) {
  const ct = String((row && (row.content_type || row.contentType)) || "").toLowerCase().split(";")[0].trim();
  const name = String((row && (row.filename || row.title)) || "").toLowerCase();
  return ct === "application/pdf" || ct === "application/x-pdf" || name.endsWith(".pdf");
}

export function citationAuthorName(work) {
  if (!work) return PUBLIC_AUTHOR;
  const lib = String(work.library || work.shelf || "").toLowerCase();
  const raw = work.author && typeof work.author === "object"
    ? work.author.name
    : work.author;
  const author = String(raw || "").trim();
  if (lib === "aziel" || /^aziel(\s+elroi)?\s+eliab$/i.test(author) || !author) return PUBLIC_AUTHOR;
  return author;
}

export function recordPdfUrl(work) {
  if (!work || !work.record_id || !recordIsPdf(work)) return "";
  return HOST + "/file/" + encodeURIComponent(String(work.record_id));
}

/**
 * Invisible Highwire + Dublin Core tags.
 * citation_pdf_url only when a PDF file exists. DC.identifier repeats: canonical, then sha256.
 */
export function citationMeta(opts) {
  const title = String((opts && opts.title) || "").trim();
  const url = String((opts && opts.url) || "").trim();
  if (!title || !url) return "";
  const author = String((opts && opts.author) || PUBLIC_AUTHOR).trim() || PUBLIC_AUTHOR;
  const day = citationDay(opts && opts.date);
  const tags = [
    meta("citation_title", title),
    meta("citation_author", author),
    meta("citation_public_url", url),
  ];
  if (day) tags.push(meta("citation_date", day.slash));
  if (opts && opts.pdfUrl) tags.push(meta("citation_pdf_url", opts.pdfUrl));
  tags.push(meta("DC.title", title));
  tags.push(meta("DC.creator", author));
  const ids = Array.isArray(opts && opts.identifiers) ? opts.identifiers : [url];
  const seen = new Set();
  for (const id of ids) {
    const value = String(id || "").trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    tags.push(meta("DC.identifier", value));
  }
  tags.push(meta("DC.rights", (opts && opts.rights) || SITE_RIGHTS));
  return tags.filter(Boolean).join("");
}

export function libraryCitationMeta({ title, url } = {}) {
  const publicUrl = url || (HOST + "/");
  return citationMeta({
    title: title || LIBRARY_TITLE,
    url: publicUrl,
    author: PUBLIC_AUTHOR,
    identifiers: [publicUrl],
    rights: SITE_RIGHTS,
  });
}

export function recordCitationMeta(work, pageUrl) {
  if (!work || !work.record_id || !work.title) return "";
  const url = String(pageUrl || (HOST + "/record/" + work.record_id));
  const author = citationAuthorName(work);
  const sha = sha256Id(work.content_sha256);
  const identifiers = [url];
  if (sha) identifiers.push(sha);
  const aziel = author === PUBLIC_AUTHOR;
  return citationMeta({
    title: String(work.title).trim(),
    url,
    author,
    date: work.datePublished || work.dateCreated || work.created_utc || "",
    pdfUrl: recordPdfUrl(work),
    identifiers,
    rights: aziel ? SITE_RIGHTS : UNSTATED_RECORD_RIGHTS,
  });
}

/** Home (film or library hub) and record / aziellibrary pages. Other kinds stay untouched. */
export function pageCitationMeta(opts, absoluteUrl) {
  const kind = (opts && opts.kind) || "";
  const path = String((opts && opts.path) || "/").split("?")[0].split("#")[0].replace(/\/+$/, "") || "/";
  const work = opts && opts.work;
  if (kind === "record") return recordCitationMeta(work, absoluteUrl);
  if (path === "/" || kind === "search") {
    return libraryCitationMeta({ title: LIBRARY_TITLE, url: absoluteUrl || (HOST + path) });
  }
  return "";
}

export function knowledgeBotGroups() {
  const lines = [
    "# Archivers, academic bots, feed fetchers, and verified bots. Explicit Allow: / groups. No new Disallow.",
  ];
  for (const bot of KNOWLEDGE_BOTS) {
    lines.push("", "User-agent: " + bot, "Allow: /");
  }
  lines.push("");
  return lines;
}

export function tdmrepBody() {
  return JSON.stringify([{ location: "/", "tdm-reservation": 0 }]);
}

function bibText(value) {
  return String(value == null ? "" : value)
    .replace(/\\/g, "\\textbackslash{}")
    .replace(/[&%$#_{}~^]/g, (ch) => {
      if (ch === "~") return "\\textasciitilde{}";
      if (ch === "^") return "\\textasciicircum{}";
      return "\\" + ch;
    });
}

function bibField(name, value) {
  const text = String(value == null ? "" : value).trim();
  if (!text) return "";
  return "  " + name + " = {" + bibText(text) + "},\n";
}

function bibKey(raw, used) {
  let key = String(raw || "item").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!key) key = "item";
  let n = 2;
  let next = key;
  while (used.has(next)) {
    next = key + "-" + n;
    n += 1;
  }
  used.add(next);
  return next;
}

function authorLiteral(author) {
  if (author && typeof author === "object") {
    const name = String(author.name || author.literal || "").trim();
    return name || PUBLIC_AUTHOR;
  }
  const name = String(author || "").trim();
  return name || PUBLIC_AUTHOR;
}

function cslAuthor(name) {
  return [{ literal: name || PUBLIC_AUTHOR }];
}

function cslIssued(day) {
  if (!day) return null;
  return { "date-parts": [[Number(day.year), Number(day.month), Number(day.day)]] };
}

function yearFromHowToCite(cite) {
  const m = /\((\d{4})\)/.exec(String((cite && cite.how_to_cite) || ""));
  return m ? m[1] : "";
}

function pushBib(lines, type, key, fields) {
  lines.push("@" + type + "{" + key + ",");
  for (const [name, value] of fields) {
    const row = bibField(name, value);
    if (row) lines.push(row.replace(/\n$/, ""));
  }
  lines.push("}", "");
}

export function libraryBibTeX(cite) {
  const doc = cite && typeof cite === "object" ? cite : {};
  const used = new Set();
  const lines = [];
  const year = yearFromHowToCite(doc);
  pushBib(lines, "misc", bibKey("aziel-digital-library", used), [
    ["title", doc.title || LIBRARY_TITLE],
    ["author", PUBLIC_AUTHOR],
    ["year", year],
    ["version", doc.version || ""],
    ["url", doc.library || (HOST + "/")],
    ["license", typeof doc.license === "string" ? doc.license : SITE_RIGHTS],
  ]);
  const works = Array.isArray(doc.works) ? doc.works : [];
  for (const work of works) {
    const name = String((work && work.name) || "").trim();
    const url = String((work && work.url) || "").trim();
    if (!name || !url) continue;
    if (work.doi) continue;
    pushBib(lines, "misc", bibKey(name, used), [
      ["title", name],
      ["author", PUBLIC_AUTHOR],
      ["url", url],
      ["note", work.description || ""],
    ]);
  }
  return lines.join("\n").replace(/\n*$/, "\n");
}

export function libraryCsl(cite) {
  const doc = cite && typeof cite === "object" ? cite : {};
  const year = yearFromHowToCite(doc);
  const items = [{
    id: "aziel-digital-library",
    type: "dataset",
    title: doc.title || LIBRARY_TITLE,
    author: cslAuthor(PUBLIC_AUTHOR),
    URL: doc.library || (HOST + "/"),
    publisher: PUBLIC_AUTHOR,
    rights: typeof doc.license === "string" ? doc.license : SITE_RIGHTS,
  }];
  if (doc.version) items[0].version = String(doc.version);
  if (year) items[0].issued = { "date-parts": [[Number(year)]] };
  const works = Array.isArray(doc.works) ? doc.works : [];
  const used = new Set(["aziel-digital-library"]);
  for (const work of works) {
    const name = String((work && work.name) || "").trim();
    const url = String((work && work.url) || "").trim();
    if (!name || !url) continue;
    if (work.doi) continue;
    const type = /ScholarlyArticle/i.test(String(work.type || "")) ? "article" : "webpage";
    const item = {
      id: bibKey(name, used),
      type,
      title: name,
      author: cslAuthor(PUBLIC_AUTHOR),
      URL: url,
    };
    if (work.description) item.abstract = String(work.description);
    items.push(item);
  }
  return items;
}

function recordPublicUrl(cite) {
  const permalink = String((cite && cite.permalink) || "").trim();
  if (permalink) return permalink;
  return String((cite && (cite.url || cite.html)) || "").trim();
}

export function recordBibTeX(cite, row) {
  const doc = cite && typeof cite === "object" ? cite : {};
  const day = citationDay((row && (row.created_utc || row.datePublished)) || doc.created_utc || "");
  const author = authorLiteral(doc.author);
  const url = recordPublicUrl(doc);
  const sha = sha256Id(doc.content_sha256 || (row && row.content_sha256));
  const pdf = recordIsPdf(row) ? (doc.file_url || recordPdfUrl(row || doc)) : "";
  const lines = [];
  pushBib(lines, "misc", bibKey(doc.record_id || "record", new Set()), [
    ["title", doc.title || (row && row.title) || doc.record_id || "Record"],
    ["author", author],
    ["year", day ? day.year : ""],
    ["month", day ? MONTHS[Number(day.month) - 1] : ""],
    ["url", url],
    ["pdf", pdf],
    ["note", sha],
  ]);
  return lines.join("\n").replace(/\n*$/, "\n");
}

export function recordCsl(cite, row) {
  const doc = cite && typeof cite === "object" ? cite : {};
  const day = citationDay((row && (row.created_utc || row.datePublished)) || doc.created_utc || "");
  const author = authorLiteral(doc.author);
  const url = recordPublicUrl(doc);
  const sha = sha256Id(doc.content_sha256 || (row && row.content_sha256));
  const shelf = String((doc.shelf || (row && row.library)) || "").toLowerCase();
  const item = {
    id: String(doc.record_id || "record"),
    type: shelf === "aziel" ? "article" : "webpage",
    title: String(doc.title || (row && row.title) || doc.record_id || "Record"),
    author: cslAuthor(author),
  };
  if (url) item.URL = url;
  const issued = cslIssued(day);
  if (issued) item.issued = issued;
  if (doc.summary) item.abstract = String(doc.summary);
  const pdf = recordIsPdf(row) ? (doc.file_url || recordPdfUrl(row || doc)) : "";
  const notes = [];
  if (sha) notes.push(sha);
  if (pdf) notes.push("pdf: " + pdf);
  if (notes.length) item.note = notes.join(" ");
  if (!item.URL && pdf) item.URL = pdf;
  return [item];
}

/**
 * Accept: text/markdown wins only when it is present and outranks text/html.
 * A browser Accept list that names text/html at q=1 stays HTML.
 */
export function prefersMarkdown(accept) {
  const header = String(accept || "");
  if (!/markdown/i.test(header)) return false;
  let md = null;
  let html = null;
  for (const part of header.split(",")) {
    const bits = part.trim().split(";");
    const type = bits[0].trim().toLowerCase();
    if (!type) continue;
    let q = 1;
    for (const param of bits.slice(1)) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param);
      if (!m) continue;
      const n = Number(m[1]);
      if (Number.isFinite(n)) q = Math.min(1, Math.max(0, n));
    }
    if (q <= 0) continue;
    if (type === "text/markdown" || type === "text/x-markdown") md = md == null ? q : Math.max(md, q);
    else if (type === "text/html" || type === "application/xhtml+xml") html = html == null ? q : Math.max(html, q);
  }
  if (md == null) return false;
  if (html == null) return true;
  return md > html;
}

/** null records means the packed index was not available. An array is copied as stored. */
export function corpusCardsForLlms(env, packed) {
  if (!env || !env.DOWNLOADS || !packed || packed.missing) return null;
  return Array.isArray(packed.records) ? packed.records : null;
}

export function llmsFullText(llmsBody, records) {
  const base = String(llmsBody || "");
  const sep = base.endsWith("\n") ? "\n" : "\n\n";
  const lines = [
    "## Packed corpus cards",
    "",
    "Copied from the packed library index (the same cards GET /v1/library-index serves). Titles, authors, permalinks, and sha256 values are copied. This section does not rewrite them.",
    "",
  ];
  if (!Array.isArray(records)) {
    lines.push("Packed index was not available on this read. No cards are invented.", "");
    return base + sep + lines.join("\n");
  }
  if (!records.length) {
    lines.push("Packed index has zero public cards on this read.", "");
    return base + sep + lines.join("\n");
  }
  for (const row of records) {
    const id = String((row && (row.record_id || row.id)) || "").trim();
    if (!id) continue;
    const title = String((row && row.title) || id).replace(/\s+/g, " ").trim() || id;
    const author = String((row && row.author) || "").replace(/\s+/g, " ").trim();
    const permalink = String((row && row.permalink) || "").trim();
    let url = HOST + "/record/" + id;
    if (permalink.startsWith("http://") || permalink.startsWith("https://")) url = permalink;
    else if (permalink.startsWith("/")) url = HOST + permalink;
    const bits = [id, "title: " + title];
    if (author) bits.push("author: " + author);
    bits.push("url: " + url);
    const sha = sha256Id(row && row.content_sha256);
    if (sha) bits.push(sha);
    lines.push("- " + bits.join(" | "));
  }
  lines.push("");
  return base + sep + lines.join("\n");
}
