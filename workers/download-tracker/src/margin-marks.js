/**
 * Margin marks: a visitor puzzle on the film page, search, /tree, and /map.
 * Answers are strings already published on this site. No secret, token, or private key.
 * Author: Aziel Eliab.
 */
import { createHash } from "node:crypto";
import { canonicalJson } from "./ledger.js";
import { LOCKSET, LOCKSET_INDEXES, LOCKSET_TIP } from "./ingest-receipt.js";
import { LIVE_PUBLIC_DOORS } from "./public-doors.js";
import { FURNACE_AZIEL, FURNACE_HOME, UNSEAL_OFFICIAL } from "./identity.js";

export const AUTHOR = "Aziel Eliab";
export const MARGIN_PATH = "/margin";
export const MARGIN_TXT_PATH = "/margin.txt";
export const MARGIN_RETURN = "https://www.azielcorpuslibrary.net/margin";
export const FILM_PREIMAGE = "I do not ask you to believe a name. I ask you to read a record.";
export const MARGIN_KEY_SEQUENCE = "record";
export const STRAND_MODULUS = 4;

/** Nibble 0 through 15. Cell color repeats the hex digit. The digit text is the data. */
export const NIBBLE_COLORS = Object.freeze([
  "#2a241c",
  "#3d3426",
  "#5c4a32",
  "#7a6240",
  "#9a7b45",
  "#c9a227",
  "#e0c36a",
  "#e6d4b5",
  "#d7eadc",
  "#b0f0c4",
  "#7dcea0",
  "#4e9a78",
  "#2f6f56",
  "#1e4d3c",
  "#3a3228",
  "#12100c",
]);

const SHELF_PATHS = new Set(["/search", "/tree", "/map"]);
const STRAND_IDS = Object.freeze(["corpus", "identity", "godlock", "hedidntjump"]);

const ECHO_ALIASES = Object.freeze({
  furnace: Object.freeze([FURNACE_HOME, FURNACE_AZIEL]),
  unseal: Object.freeze([UNSEAL_OFFICIAL]),
});

export function sha256Utf8(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

export function preimageDigest() {
  return sha256Utf8(FILM_PREIMAGE);
}

export function coreKeys() {
  return Object.keys(LOCKSET).sort();
}

/** SHA-256 of the canonical lockset core. Equals the sha256 field of /lockset.json. */
export function tipDigest() {
  return sha256Utf8(canonicalJson(LOCKSET));
}

export function strandAt(tip, index, modulus = STRAND_MODULUS) {
  const hex = String(tip || "").toLowerCase();
  const slot = Number(index);
  let out = "";
  for (let i = slot; i < hex.length; i += modulus) out += hex[i];
  return out;
}

export function interleaveStrands(strands) {
  const parts = strands.map((row) => String(row || ""));
  const width = parts.reduce((n, row) => Math.max(n, row.length), 0);
  let out = "";
  for (let i = 0; i < width; i += 1) {
    for (const row of parts) if (i < row.length) out += row[i];
  }
  return out;
}

/**
 * Vigenere over A–Z. Other characters stay and do not advance the key.
 * decode=false encrypts (plaintext shifts forward by the key letter, A = 0).
 */
export function vigenere(text, key, decode = false) {
  const k = String(key || "").toUpperCase().replace(/[^A-Z]/g, "");
  if (!k) throw new Error("empty key");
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
    const base = code - 65;
    const next = decode ? (base - shift + 26) % 26 : (base + shift) % 26;
    const letter = String.fromCharCode(65 + next);
    out += ch === up ? letter : letter.toLowerCase();
  }
  return out;
}

export function substitutionCipher() {
  return vigenere(LOCKSET.id, MARGIN_KEY_SEQUENCE.toUpperCase(), false);
}

export function isMarginPath(pathname) {
  const path = String(pathname || "").replace(/\/+$/, "") || "/";
  return path === MARGIN_PATH || path === MARGIN_TXT_PATH;
}

function doorById(id) {
  return LIVE_PUBLIC_DOORS.find((row) => row.id === id) || null;
}

function uniqueUrls(urls) {
  const seen = new Set();
  const out = [];
  for (const raw of urls) {
    const href = String(raw || "").trim();
    if (!href || seen.has(href)) continue;
    seen.add(href);
    out.push(href);
  }
  return out;
}

export function sisterPieces() {
  const tip = LOCKSET_TIP;
  const strandSites = STRAND_IDS.map((id, index) => {
    const door = doorById(id);
    const href = LOCKSET_INDEXES[index];
    return {
      index,
      id,
      name: door ? door.label : id,
      href,
      robots_href: door ? door.href : href,
      strand: strandAt(tip, index),
      here: index === 0,
    };
  });
  const echoSites = LIVE_PUBLIC_DOORS.filter((row) => !STRAND_IDS.includes(row.id)).map((row) => {
    const aliases = uniqueUrls([row.href, ...(ECHO_ALIASES[row.id] || [])]).filter((href) => href !== row.href);
    return {
      id: row.id,
      name: row.label,
      href: row.href,
      aliases,
      strand: null,
    };
  });
  return {
    modulus: STRAND_MODULUS,
    tip_source: "/lockset.json",
    tip_field: "sha256",
    palette: NIBBLE_COLORS.slice(),
    return_href: MARGIN_RETURN,
    accessible_name: "Margin mark",
    strand_sites: strandSites,
    echo_sites: echoSites,
    github_index: LOCKSET_INDEXES[4] || "",
  };
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

export const MARGIN_CSS = `
.margin-mark-row{margin:1.15rem 0 0}
.margin-mark{display:inline-flex;align-items:center;gap:.65rem;flex-wrap:wrap;min-height:44px;padding:4px 0;color:inherit;text-decoration:none;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.75rem;letter-spacing:.04em;border-bottom:1px solid currentColor}
.margin-mark:hover{opacity:.85}
.margin-mark:focus-visible{outline:2px solid #b0f0c4;outline-offset:3px}
.margin-mark-name{text-transform:uppercase;letter-spacing:.16em;font-size:.68rem}
.margin-mark-strand{font-variant-numeric:tabular-nums;letter-spacing:.12em}
.margin-spokes{display:inline-flex;gap:3px}
.margin-spokes span{width:7px;height:7px;border:1px solid currentColor;border-radius:50%;display:block}
.margin-spokes span[data-on="1"]{background:currentColor}
.margin-cells{display:block;flex:0 0 auto}
`;

function spokesHtml(active) {
  const dots = [0, 1, 2, 3].map((i) => `<span${i === active ? ' data-on="1"' : ""}></span>`).join("");
  return `<span class="margin-spokes" aria-hidden="true">${dots}</span>`;
}

export function strandSvg(hex) {
  const cells = [];
  const text = String(hex || "");
  for (let i = 0; i < text.length; i += 1) {
    const n = parseInt(text[i], 16);
    const fill = NIBBLE_COLORS[Number.isNaN(n) ? 0 : n];
    cells.push(`<rect x="${i * 12}" y="0" width="10" height="10" fill="${fill}"/>`);
  }
  const w = Math.max(text.length, 1) * 12;
  return `<svg class="margin-cells" aria-hidden="true" width="${w}" height="10" viewBox="0 0 ${w} 10">${cells.join("")}</svg>`;
}

export function marginMarkHtml(placement) {
  const where = String(placement || "mark").toLowerCase().replace(/[^a-z]/g, "") || "mark";
  const strand = strandAt(LOCKSET_TIP, 0);
  return `<style>${MARGIN_CSS}</style><p class="margin-mark-row"><a class="margin-mark" href="${MARGIN_PATH}" data-margin-index="0" data-margin-placement="${where}">${spokesHtml(0)}<span class="margin-mark-name">Margin mark</span>${strandSvg(strand)}<span class="margin-mark-strand">${esc(strand)}</span></a></p>`;
}

export function marginKeyScript() {
  return "<script>(function(){var seq=" + JSON.stringify(MARGIN_KEY_SEQUENCE)
    + ";var i=0;document.addEventListener(\"keydown\",function(e){if(e.ctrlKey||e.metaKey||e.altKey)return;var t=e.target;if(t&&t.closest&&t.closest(\"input,textarea,select,[contenteditable=true]\"))return;var ch=String(e.key||\"\").toLowerCase();if(ch.length!==1)return;i=(ch===seq.charAt(i))?i+1:(ch===seq.charAt(0)?1:0);if(i!==seq.length)return;i=0;var mark=document.querySelector(\"a.margin-mark\");if(mark&&mark.focus)mark.focus();});})();</script>";
}

export function marginShelfHtml(path) {
  const bare = String(path || "").replace(/\/+$/, "") || "/";
  if (!SHELF_PATHS.has(bare)) return "";
  return marginMarkHtml(bare.slice(1)) + marginKeyScript();
}

function puzzleLines() {
  const pieces = sisterPieces();
  const keys = coreKeys();
  return {
    pieces,
    keys,
    digest: preimageDigest(),
    cipher: substitutionCipher(),
    strand: strandAt(LOCKSET_TIP, 0),
  };
}

export function marginTxt() {
  const { pieces, keys, digest, cipher, strand } = puzzleLines();
  const lines = [
    "Margin marks",
    "",
    "Author: " + AUTHOR,
    "Visitor puzzle. The answers are strings already published on this site.",
    "",
    "Film: https://www.azielcorpuslibrary.net/",
    "Search: https://www.azielcorpuslibrary.net/search",
    "Tree: https://www.azielcorpuslibrary.net/tree",
    "Map: https://www.azielcorpuslibrary.net/map",
    "Lockset: https://www.azielcorpuslibrary.net/lockset.json",
    "Receipts verify: https://www.azielcorpuslibrary.net/receipts/verify",
    "",
    "Preimage",
    "SHA-256 of one sentence on the film page. UTF-8. No trailing newline. The final period is part of the sentence.",
    "Digest: " + digest,
    "",
    "Substitution",
    "Vigenere. Letters A-Z. Other characters stay in place and do not advance the key. The key is the last word of the film mast, in capitals. A is 0. Encrypt by moving each letter forward by the key letter. Decrypt by moving backward. The key repeats.",
    "Ciphertext: " + cipher,
    "Plaintext: the id field of /lockset.json",
    "",
    "Published tip",
    "The sha256 field of /lockset.json is the SHA-256 of the lockset core. Use only these keys, sorted A-Z. UTF-8 JSON. No spaces. Strings use JSON quotes. Null stays null. The indexes array keeps its published order. No trailing newline.",
    "Core keys: " + keys.join(" "),
    "Confirm the digest equals the sha256 field. Paste that field at /receipts/verify.",
    "",
    "Strand",
    "The same sha256 field is 64 hex digits. Four websites are lockset indexes 0, 1, 2, and 3, in that order. Site n keeps digit i where i % 4 = n. This site is index 0.",
    "Strand 0: " + strand,
    "This split is a visitor rule. The sha256 field in the file stays the whole hash. The fifth lockset index is the GitHub repository and is outside the four-site split: " + pieces.github_index,
    "",
    "Matching pieces",
    "A matching mark links to " + MARGIN_RETURN + " and keeps the accessible name Margin mark. It stays in tab order.",
    "Draw 16 cells, 10 by 10 pixels, 2 pixels apart, left to right. The color of hex digit d is palette entry d (0 is the first color). Put the hex digits in text as well. Fill the spoke at that site's index. Four spokes, in index order.",
    "Palette: " + pieces.palette.join(" "),
  ];
  for (const site of pieces.strand_sites) {
    const robots = site.robots_href === site.href ? "" : " robots.txt lists " + site.robots_href + " for this same door.";
    if (site.here) {
      lines.push("Index " + site.index + ". " + site.href + " This site publishes strand 0 on this page." + robots);
    } else {
      lines.push("Index " + site.index + ". " + site.name + ". " + site.href + "." + robots + " Publish strand " + site.index + " there. Compute it from the sha256 field. Link the mark back here.");
    }
  }
  for (const site of pieces.echo_sites) {
    const extra = site.aliases.length ? " Same door, also published at " + site.aliases.join(" ") + "." : "";
    lines.push("Pointer. " + site.name + ". " + site.href + "." + extra + " Link the mark back here. Leave the hex strand off. The four spokes stay with the index websites.");
  }
  lines.push("");
  return lines.join("\n");
}

export function marginHtml() {
  const { pieces, keys, digest, cipher, strand } = puzzleLines();
  const nav = [
    ["/", "Film"],
    ["/search", "Search"],
    ["/tree", "Tree"],
    ["/map", "Map"],
    ["/lockset.json", "Lockset"],
    ["/receipts/verify", "Receipts verify"],
    [MARGIN_TXT_PATH, "Plain text"],
  ].map(([href, label]) => `<a href="${esc(href)}">${esc(label)}</a>`).join(" ");
  const strandItems = pieces.strand_sites.map((site) => {
    const robots = site.robots_href === site.href ? "" : ` <span>robots.txt lists <a href="${esc(site.robots_href)}">${esc(site.robots_href)}</a> for this same door.</span>`;
    if (site.here) {
      return `<li>Index ${site.index}. <a href="${esc(site.href)}">${esc(site.href)}</a> This site publishes strand 0. ${spokesHtml(0)} ${strandSvg(strand)} <code id="margin-strand">${esc(strand)}</code>${robots}</li>`;
    }
    return `<li>Index ${site.index}. <a href="${esc(site.href)}">${esc(site.name)}</a> ${esc(site.href)}.${robots} Publish strand ${site.index} there. Compute it from the sha256 field. Link the mark back here.</li>`;
  }).join("");
  const echoItems = pieces.echo_sites.map((site) => {
    const extra = site.aliases.length
      ? ` Same door, also published at ${site.aliases.map((href) => `<a href="${esc(href)}">${esc(href)}</a>`).join(" ")}.`
      : "";
    return `<li>Pointer. <a href="${esc(site.href)}">${esc(site.name)}</a> ${esc(site.href)}.${extra} Link the mark back here. Leave the hex strand off. The four spokes stay with the index websites.</li>`;
  }).join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Margin marks</title>
<meta name="description" content="Visitor puzzle. The answers are strings already published on Aziel Corpus Library.">
<meta name="author" content="${esc(AUTHOR)}">
<link rel="canonical" href="${esc(MARGIN_RETURN)}">
<style>
${MARGIN_CSS}
html,body{margin:0;background:#12100c;color:#efe6d6}
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.5}
.margin-page{max-width:40rem;margin:0 auto;padding:1.25rem 1.1rem 3rem}
.margin-skip{position:absolute;left:8px;top:8px}
h1{font-size:1.8rem;font-weight:560;letter-spacing:-.02em;margin:0 0 .4rem}
h2{font-size:1.05rem;margin:1.6rem 0 .4rem}
p,li{font-size:1rem}
a{color:#e6d4b5}
a:focus-visible{outline:2px solid #b0f0c4;outline-offset:3px}
.margin-nav{display:flex;flex-wrap:wrap;gap:.35rem 1rem;margin:1rem 0}
.margin-nav a{min-height:44px;display:inline-flex;align-items:center}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.92rem;overflow-wrap:anywhere}
.margin-byte{display:block;margin:.4rem 0;padding:.55rem .7rem;background:#1b1712;border:1px solid #3a3228;border-radius:8px}
.margin-author{color:#a89880;font-size:.85rem}
</style>
</head>
<body>
<a class="margin-skip" href="#margin-puzzles">Skip to puzzles</a>
<main class="margin-page" id="margin-puzzles">
<p class="margin-author">Author: ${esc(AUTHOR)}</p>
<h1>Margin marks</h1>
<p>Visitor puzzle. The answers are strings already published on this site.</p>
<nav class="margin-nav" aria-label="Library">${nav}</nav>
<h2>Preimage</h2>
<p>SHA-256 of one sentence on the film page. UTF-8. No trailing newline. The final period is part of the sentence.</p>
<code class="margin-byte" id="margin-preimage">${esc(digest)}</code>
<h2>Substitution</h2>
<p>Vigenere. Letters A–Z. Other characters stay in place and do not advance the key. The key is the last word of the film mast, in capitals. A is 0. Encrypt by moving each letter forward by the key letter. Decrypt by moving backward. The key repeats.</p>
<code class="margin-byte" id="margin-cipher">${esc(cipher)}</code>
<p>Plaintext: the id field of <a href="/lockset.json">/lockset.json</a>.</p>
<h2>Published tip</h2>
<p>The sha256 field of <a href="/lockset.json">/lockset.json</a> is the SHA-256 of the lockset core. Use only these keys, sorted A–Z. UTF-8 JSON. No spaces. Strings use JSON quotes. Null stays null. The indexes array keeps its published order. No trailing newline.</p>
<code class="margin-byte" id="margin-core-keys">${esc(keys.join(" "))}</code>
<p>Confirm the digest equals the sha256 field. Paste that field at <a href="/receipts/verify">/receipts/verify</a>.</p>
<h2>Strand</h2>
<p>The same sha256 field is 64 hex digits. Four websites are lockset indexes 0, 1, 2, and 3, in that order. Site n keeps digit i where i % 4 = n. This site is index 0.</p>
<p>This split is a visitor rule. The sha256 field in the file stays the whole hash. The fifth lockset index is the GitHub repository and is outside the four-site split: <a href="${esc(pieces.github_index)}">${esc(pieces.github_index)}</a></p>
<h2>Matching pieces</h2>
<p>A matching mark links to <a href="${esc(MARGIN_RETURN)}">${esc(MARGIN_RETURN)}</a> and keeps the accessible name Margin mark. It stays in tab order.</p>
<p>Draw 16 cells, 10 by 10 pixels, 2 pixels apart, left to right. The color of hex digit d is palette entry d (0 is the first color). Put the hex digits in text as well. Fill the spoke at that site's index. Four spokes, in index order.</p>
<code class="margin-byte" id="margin-palette">${esc(pieces.palette.join(" "))}</code>
<ol>${strandItems}</ol>
<ul>${echoItems}</ul>
</main>
</body>
</html>`;
}

export function marginResponseBody(pathname) {
  const path = String(pathname || "").replace(/\/+$/, "") || "/";
  if (path === MARGIN_TXT_PATH) return { body: marginTxt(), type: "text/plain; charset=utf-8" };
  return { body: marginHtml(), type: "text/html; charset=utf-8" };
}

/** Rebuild the published tip from the served lockset file. Drops every key outside the core. */
export function tipFromPublishedFile(fileText) {
  const pub = JSON.parse(fileText);
  const core = {};
  for (const key of coreKeys()) core[key] = pub[key];
  return {
    digest: sha256Utf8(canonicalJson(core)),
    sha256: String(pub.sha256 || ""),
    id: String(pub.id || ""),
  };
}
