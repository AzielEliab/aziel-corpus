/**
 * Open Graph / Twitter large-card targets for public corpus pages.
 * Static cards are files under public/cards. A record card is drawn only
 * from the title and, when the published review keeps one, the Truth Formula
 * score. This module does not compute a new score.
 * Author: Aziel Eliab.
 */
import { SHARE_CARD_MANIFEST } from "./share-card-manifest.js";
import { applyApplicabilityToReview } from "./review.js";
import { publicEngineView } from "./review-applicability.js";

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;
const CANON_HOST = "https://www.azielcorpuslibrary.net";

const BY_PATH = new Map();
let recordCard = null;
let libraryCard = null;
for (const row of SHARE_CARD_MANIFEST) {
  if (row.path) BY_PATH.set(row.path, row);
  if (row.role === "record") recordCard = row;
  if (row.role === "library") libraryCard = row;
}
const FILES = new Set(SHARE_CARD_MANIFEST.map((row) => row.file));

export function cardUrl(file) {
  return CANON_HOST + "/cards/" + file;
}

export function formatTruthScore(n) {
  const rounded = Math.round(Number(n) * 10000) / 10000;
  if (!Number.isFinite(rounded)) return "";
  return rounded.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

/**
 * Score the public review already stores. Null when the shelf would not
 * publish one: unread/filing stub, N/A engine, or no numeric score.
 */
export function publishedTruthFormulaScore(review, row) {
  if (!review || typeof review !== "object") return null;
  const input = review.triad && review.triad.triad_input;
  if (input !== "document_text") return null;
  let stamped = review;
  try {
    stamped = applyApplicabilityToReview(review, row || {}, row && row.library) || review;
  } catch {
    return null;
  }
  if (!stamped || !stamped.triad || stamped.triad.triad_input !== "document_text") return null;
  const view = publicEngineView(stamped.truth_formula);
  if (!view || view.applicable === false || view.status === "not_applicable") return null;
  const n = Number(view.score);
  if (!Number.isFinite(n)) return null;
  return n;
}

function finiteScore(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function metaOf(row) {
  return {
    image: cardUrl(row.file),
    alt: row.alt,
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
    type: "image/png",
    kind: row.kind,
    file: row.file,
    source: row.source || "",
    schematicSource: row.schematicSource || "",
  };
}

export function safeRecordId(id) {
  const s = String(id || "");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(s)) return "";
  return s;
}

export function staticShareFile(path) {
  const m = String(path || "").match(/^\/cards\/([a-z0-9-]+)\.png$/);
  if (!m) return "";
  const file = m[1] + ".png";
  return FILES.has(file) ? file : "";
}

export function recordIdFromSharePath(path) {
  const m = String(path || "").match(/^\/og\/record\/([^/]+)\.png$/);
  if (!m) return "";
  let id = "";
  try { id = decodeURIComponent(m[1]); } catch { return ""; }
  return safeRecordId(id);
}

export function recordSharePath(id) {
  const safe = safeRecordId(id);
  if (!safe) return "";
  return "/og/record/" + encodeURIComponent(safe) + ".png";
}

function isRecordPath(path) {
  return path.startsWith("/record/") || path.startsWith("/aziellibrary/") || path.startsWith("/azielcorpus/");
}

/**
 * Absolute large-card image for a public HTML page.
 * A record with no published Truth Formula score gets a title card and no number.
 */
export function resolveShareCard({ path, kind, title, work } = {}) {
  const p = String(path || "/").replace(/\/+$/, "") || "/";
  const id = work && work.record_id ? safeRecordId(work.record_id) : "";
  const recordish = kind === "record" || isRecordPath(p);
  if (recordish && id) {
    const name = String(title || "Record").replace(/\s+/g, " ").trim() || "Record";
    const score = finiteScore(work.truth_formula_score);
    const scoreText = score == null ? "" : formatTruthScore(score);
    const alt = scoreText
      ? "Truth Formula " + scoreText + ". " + name + ". Aziel Corpus Library. Author Aziel Eliab."
      : name + ". Record on Aziel Corpus Library. Author Aziel Eliab.";
    return {
      image: CANON_HOST + recordSharePath(id),
      alt,
      width: CARD_WIDTH,
      height: CARD_HEIGHT,
      type: "image/png",
      kind: scoreText ? "score" : "title",
      file: "",
      scoreText,
    };
  }
  const exact = BY_PATH.get(p);
  if (exact) return metaOf(exact);
  if (p.startsWith("/receipt/") && BY_PATH.get("/receipt")) return metaOf(BY_PATH.get("/receipt"));
  if (recordish && recordCard) return metaOf(recordCard);
  return metaOf(libraryCard);
}

export function shareCardPages() {
  return SHARE_CARD_MANIFEST.filter((row) => row.path);
}
