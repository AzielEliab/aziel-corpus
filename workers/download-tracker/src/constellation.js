/**
 * Constellation board for filed records.
 * Nodes are records plus shared domain, subject, and tag hubs.
 * A line exists only when two or more records already share that filed field.
 * Paths match the tree (expandTreePaths). Links are never invented.
 * Author: Aziel Eliab.
 */
import { expandTreePaths } from "./domain-classify.js";
import { visibleTagEntries } from "./visible-tags.js";
import { redactIdentityCluster, BLACK_BAR } from "./paper-ux.js";
import { isQuotaError, isTransientOverload } from "./quota.js";
import { exploreRowHtml } from "./explore-nav.js";

export const CONSTELLATION_PATH = "/constellation";
export const CONSTELLATION_CAP = 800;
export const TAG_GROUP_MAX = 16;

const GENERIC = new Set([
  "unclassified",
  "standalone",
  "general",
  "misc",
  "miscellaneous",
  "other",
  "unknown",
  "na",
  "n a",
  "none",
  "untitled",
  "no domain",
  "no subject",
]);

function normKey(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function slugId(prefix, key) {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (Math.imul(h, 33) + key.charCodeAt(i)) >>> 0;
  const slug = key.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "x";
  return prefix + slug + "-" + h.toString(36);
}

function recordNodeId(id) {
  const clean = String(id || "").replace(/[^A-Za-z0-9._-]+/g, "");
  let h = 0;
  const raw = String(id || "");
  for (let i = 0; i < raw.length; i++) h = (Math.imul(h, 33) + raw.charCodeAt(i)) >>> 0;
  return "rec-" + (clean || "x") + "-" + h.toString(36);
}

function shownLabel(value) {
  const text = redactIdentityCluster(value).text;
  return String(text || "").replace(/\s+/g, " ").trim();
}

function facetHref(kind, label) {
  const text = shownLabel(label);
  if (!text || text.includes(BLACK_BAR)) return "/search";
  const param = kind === "shared-domain" ? "domain" : kind === "shared-subject" ? "subject" : "keyword";
  return "/search?" + param + "=" + encodeURIComponent(text);
}

function recordHref(row, id) {
  const perm = String((row && row.permalink) || "").trim();
  if (perm.startsWith("/") && !perm.startsWith("//") && !/[\s"'<>\\]/.test(perm)) return perm;
  const href = String((row && row.href) || "").trim();
  if (href.startsWith("/record/") && !href.startsWith("//") && !/[\s"'<>\\]/.test(href)) return href.split("?")[0];
  return "/record/" + encodeURIComponent(id);
}

function libraryOf(row) {
  const raw = String((row && (row.library || row.shelf)) || "corpus").toLowerCase();
  return raw === "aziel" ? "aziel" : "corpus";
}

function addMember(map, key, label, recordId) {
  if (!key || GENERIC.has(key)) return;
  let bucket = map.get(key);
  if (!bucket) {
    bucket = { key, label: shownLabel(label) || key, ids: new Set() };
    map.set(key, bucket);
  }
  const next = shownLabel(label);
  if (next && !next.includes(BLACK_BAR)) {
    if (!bucket.label || bucket.label === bucket.label.toLowerCase() && next !== next.toLowerCase()) bucket.label = next;
  }
  bucket.ids.add(recordId);
}

function edgeWord(kind) {
  if (kind === "shared-domain") return "shared domain";
  if (kind === "shared-subject") return "shared subject";
  return "shared tag";
}

/**
 * Pure graph. `rows` order is kept; the caller applies the tree sort.
 * The first CONSTELLATION_CAP rows are drawn.
 */
export function constellationFromRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const truncated = list.length > CONSTELLATION_CAP;
  const source = truncated ? list.slice(0, CONSTELLATION_CAP) : list;
  const seen = new Set();
  const records = [];
  for (const row of source) {
    const id = String((row && (row.record_id || row.id)) || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    records.push({ id, row });
  }

  const domains = new Map();
  const subjects = new Map();
  const tags = new Map();
  const meta = new Map();

  for (const item of records) {
    const paths = expandTreePaths(item.row);
    const domainLabels = [];
    const subjectLabels = [];
    for (const path of paths) {
      const dKey = normKey(path.main);
      if (dKey && !GENERIC.has(dKey)) {
        addMember(domains, dKey, path.main, item.id);
        domainLabels.push(shownLabel(path.main));
      }
      const sKey = normKey(path.sub);
      if (sKey && !GENERIC.has(sKey)) {
        addMember(subjects, sKey, path.sub, item.id);
        subjectLabels.push(shownLabel(path.sub));
      }
    }
    const tagLabels = [];
    for (const tag of visibleTagEntries(item.row && item.row.keywords)) {
      const key = normKey(tag.value);
      if (!key || key.length < 2 || GENERIC.has(key)) continue;
      addMember(tags, key, tag.label || tag.value, item.id);
      tagLabels.push(shownLabel(tag.label || tag.value));
    }
    meta.set(item.id, { domainLabels, subjectLabels, tagLabels });
  }

  const nodes = [];
  const edges = [];
  const nodeIds = new Map();

  for (const item of records) {
    const info = meta.get(item.id);
    const nodeId = recordNodeId(item.id);
    nodeIds.set(item.id, nodeId);
    const label = shownLabel(item.row.title) || item.id;
    nodes.push({
      id: nodeId,
      kind: "record",
      label,
      href: recordHref(item.row, item.id),
      record_id: item.id,
      library: libraryOf(item.row),
      domains: info.domainLabels,
      subjects: info.subjectLabels,
      tags: info.tagLabels,
    });
  }

  const omittedTags = [];

  function addFacets(map, kind, prefix) {
    const entries = [...map.values()].sort((a, b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key));
    for (const bucket of entries) {
      if (bucket.ids.size < 2) continue;
      if (kind === "shared-tag" && bucket.ids.size > TAG_GROUP_MAX) {
        omittedTags.push({ label: bucket.label, count: bucket.ids.size });
        continue;
      }
      const nodeId = slugId(prefix, bucket.key);
      const kindName = kind === "shared-domain" ? "domain" : kind === "shared-subject" ? "subject" : "tag";
      nodes.push({
        id: nodeId,
        kind: kindName,
        label: bucket.label,
        href: facetHref(kind, bucket.label),
        via: bucket.label,
        count: bucket.ids.size,
      });
      const ids = [...bucket.ids].sort();
      for (const recordId of ids) {
        const source = nodeIds.get(recordId);
        if (!source) continue;
        edges.push({
          id: kind + ":" + nodeId + ":" + source,
          source,
          target: nodeId,
          kind,
          label: edgeWord(kind),
          via: bucket.label,
        });
      }
    }
  }

  addFacets(domains, "shared-domain", "dom-");
  addFacets(subjects, "shared-subject", "sub-");
  addFacets(tags, "shared-tag", "tag-");
  omittedTags.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  return {
    nodes,
    edges,
    omittedTags,
    truncated,
    cap: CONSTELLATION_CAP,
    recordCount: records.length,
  };
}

function hashAngle(key) {
  let h = 0;
  const s = String(key || "");
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) + s.charCodeAt(i)) >>> 0;
  return (h % 360) * Math.PI / 180;
}

function goldenSpiral(n) {
  const pts = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const t = n <= 1 ? 0 : Math.sqrt(i / (n - 1));
    const radius = 64 + t * (36 + 10 * Math.sqrt(n));
    const angle = i * golden;
    pts.push({ x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
  }
  return pts;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * Deterministic positions. Home cluster is the alphabetically first shared domain.
 * Subject and tag hubs sit on the centroid of the records that share them.
 */
export function layoutConstellation(graph) {
  const nodes = graph.nodes || [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const domains = nodes.filter((node) => node.kind === "domain").sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  const records = nodes.filter((node) => node.kind === "record");
  const homes = new Map();
  for (const edge of graph.edges || []) {
    if (edge.kind !== "shared-domain") continue;
    const recId = byId.get(edge.source) && byId.get(edge.source).kind === "record" ? edge.source : edge.target;
    const domId = recId === edge.source ? edge.target : edge.source;
    const dom = byId.get(domId);
    if (!dom || !byId.get(recId)) continue;
    if (!homes.has(recId)) homes.set(recId, []);
    homes.get(recId).push(dom);
  }
  for (const list of homes.values()) list.sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));

  const members = new Map();
  const solo = [];
  for (const rec of records) {
    const list = homes.get(rec.id);
    if (!list || !list.length) {
      solo.push(rec);
      continue;
    }
    const home = list[0];
    if (!members.has(home.id)) members.set(home.id, []);
    members.get(home.id).push(rec);
  }

  const clusters = [];
  for (const dom of domains) {
    const recs = members.get(dom.id) || [];
    if (!recs.length) continue;
    const reach = 64 + 36 + 10 * Math.sqrt(recs.length);
    const size = Math.ceil(reach * 2 + 120);
    clusters.push({ id: dom.id, kind: "domain", node: dom, records: recs, size });
  }
  if (solo.length) {
    const cols = Math.ceil(Math.sqrt(solo.length));
    const rows = Math.ceil(solo.length / cols);
    const w = cols * 58 + 96;
    const h = rows * 58 + 96;
    clusters.push({ id: "solo", kind: "solo", records: solo, size: Math.max(w, h), w, h, cols });
  }

  const cols = Math.max(1, Math.ceil(Math.sqrt(clusters.length || 1)));
  let x = 56;
  let y = 56;
  let col = 0;
  let rowH = 0;
  const clusterBox = [];
  for (const cluster of clusters) {
    if (col === cols) {
      col = 0;
      x = 56;
      y += rowH + 80;
      rowH = 0;
    }
    const size = cluster.size;
    if (cluster.kind === "domain") {
      const cx = x + size / 2;
      const cy = y + size / 2;
      cluster.node.x = cx;
      cluster.node.y = cy;
      const spiral = goldenSpiral(cluster.records.length);
      cluster.records.forEach((rec, i) => {
        rec.x = cx + spiral[i].x;
        rec.y = cy + spiral[i].y;
      });
      clusterBox.push({ id: cluster.id, x, y, w: size, h: size, label: cluster.node.label });
    } else {
      const width = cluster.w;
      const height = cluster.h;
      cluster.records.forEach((rec, i) => {
        const cc = i % cluster.cols;
        const rr = Math.floor(i / cluster.cols);
        rec.x = x + 56 + cc * 58;
        rec.y = y + 56 + rr * 58;
      });
      clusterBox.push({ id: "solo", x, y, w: width, h: height, label: "Standalone" });
    }
    x += size + 72;
    rowH = Math.max(rowH, size);
    col += 1;
  }

  function memberPoints(nodeId) {
    const pts = [];
    for (const edge of graph.edges || []) {
      if (edge.source !== nodeId && edge.target !== nodeId) continue;
      const otherId = edge.source === nodeId ? edge.target : edge.source;
      const other = byId.get(otherId);
      if (other && other.kind === "record" && Number.isFinite(other.x)) pts.push(other);
    }
    return pts;
  }

  const movers = [];
  for (const node of nodes) {
    if (node.kind === "record") continue;
    if (Number.isFinite(node.x) && Number.isFinite(node.y)) continue;
    const pts = memberPoints(node.id);
    if (!pts.length) {
      node.x = 0;
      node.y = 0;
      continue;
    }
    let sx = 0;
    let sy = 0;
    for (const pt of pts) {
      sx += pt.x;
      sy += pt.y;
    }
    const cx = sx / pts.length;
    const cy = sy / pts.length;
    let max = 0;
    for (const pt of pts) max = Math.max(max, Math.hypot(pt.x - cx, pt.y - cy));
    const nudge = max < 160 ? 40 : 0;
    const angle = hashAngle(node.id);
    node.x = cx + Math.cos(angle) * nudge;
    node.y = cy + Math.sin(angle) * nudge;
    movers.push(node);
  }

  const anchors = nodes.filter((node) => node.kind === "record" || (node.kind === "domain" && Number.isFinite(node.x)));
  for (let iter = 0; iter < 10; iter++) {
    for (let i = 0; i < movers.length; i++) {
      for (let j = i + 1; j < movers.length; j++) {
        separate(movers[i], movers[j], 52);
      }
      for (const anchor of anchors) {
        if (anchor === movers[i]) continue;
        separate(movers[i], anchor, anchor.kind === "record" ? 36 : 48, true);
      }
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) continue;
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x);
    maxY = Math.max(maxY, node.y);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 320;
    maxY = 180;
  }
  const pad = 88;
  const full = {
    x: round1(minX - pad),
    y: round1(minY - pad),
    w: round1(Math.max(240, maxX - minX + pad * 2)),
    h: round1(Math.max(180, maxY - minY + pad * 2)),
  };
  for (const node of nodes) {
    if (!Number.isFinite(node.x)) continue;
    node.x = round1(node.x);
    node.y = round1(node.y);
  }
  for (const box of clusterBox) {
    box.x = round1(box.x);
    box.y = round1(box.y);
    box.w = round1(box.w);
    box.h = round1(box.h);
  }
  let focus = full;
  if (clusterBox.length > 1) {
    let best = clusterBox[0];
    let bestN = -1;
    for (const box of clusterBox) {
      const n = box.id === "solo" ? solo.length : (members.get(box.id) || []).length;
      if (n > bestN) {
        best = box;
        bestN = n;
      }
    }
    focus = {
      x: round1(best.x - 24),
      y: round1(best.y - 24),
      w: round1(best.w + 48),
      h: round1(best.h + 48),
    };
  }
  graph.clusters = clusterBox;
  graph.full = full;
  graph.focus = focus;
  graph.overviewWidth = clusterBox.length > 1 ? round1(full.w * 0.72) : 0;
  return graph;
}

function separate(a, b, min, onlyA) {
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  let dist2 = dx * dx + dy * dy;
  if (dist2 >= min * min) return;
  if (dist2 < 0.01) {
    dx = 1;
    dy = 0;
    dist2 = 1;
  }
  const dist = Math.sqrt(dist2);
  const push = (min - dist) / (onlyA ? 1 : 2);
  const ux = dx / dist;
  const uy = dy / dist;
  a.x -= ux * push;
  a.y -= uy * push;
  if (!onlyA) {
    b.x += ux * push;
    b.y += uy * push;
  }
}

export function buildConstellation(rows) {
  const graph = constellationFromRows(rows);
  return layoutConstellation(graph);
}

export async function constellationRows(env) {
  if (!env || !env.DB || typeof env.DB.prepare !== "function") {
    const err = new Error("constellation catalog unavailable");
    err.code = "CONSTELLATION_NO_DB";
    throw err;
  }
  const queries = [
    "SELECT record_id,title,library,domain,subjects,keywords,author,filename,created_utc FROM records WHERE IFNULL(shelf_hidden,0)=0 ORDER BY library, IFNULL(domain,''), IFNULL(subjects,''), title LIMIT " + (CONSTELLATION_CAP + 1),
    "SELECT record_id,title,library,domain,subjects,keywords,author,filename,created_utc FROM records ORDER BY library, IFNULL(domain,''), IFNULL(subjects,''), title LIMIT " + (CONSTELLATION_CAP + 1),
    "SELECT record_id,title,library,domain,subjects,author,filename,created_utc FROM records ORDER BY library, IFNULL(domain,''), IFNULL(subjects,''), title LIMIT " + (CONSTELLATION_CAP + 1),
  ];
  let last;
  for (const sql of queries) {
    try {
      return (await env.DB.prepare(sql).all()).results || [];
    } catch (err) {
      if (isQuotaError(err) || isTransientOverload(err)) throw err;
      last = err;
    }
  }
  throw last || new Error("constellation catalog unavailable");
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function shortLabel(label) {
  const text = String(label || "");
  if (text.length <= 32) return text;
  return text.slice(0, 31) + "…";
}

function edgeCount(edges, kind) {
  return (edges || []).filter((edge) => edge.kind === kind).length;
}

export function constellationBody(graph) {
  const g = graph || { nodes: [], edges: [], clusters: [], omittedTags: [] };
  const nodes = g.nodes || [];
  const edges = g.edges || [];
  const records = nodes.filter((node) => node.kind === "record");
  const focus = g.focus || { x: 0, y: 0, w: 640, h: 420 };
  const full = g.full || focus;
  const counts = records.length
    + " records · "
    + edgeCount(edges, "shared-domain") + " shared-domain lines · "
    + edgeCount(edges, "shared-subject") + " shared-subject lines · "
    + edgeCount(edges, "shared-tag") + " shared-tag lines";
  const capNote = g.truncated
    ? "<p class=\"muted\">This board draws " + CONSTELLATION_CAP + " records in tree order (library, domain, subject, title). The tree lists the rest.</p>"
    : "";
  const omitted = (g.omittedTags || []).slice(0, 12);
  const omittedNote = omitted.length
    ? "<p class=\"muted\">Keywords shared by more than " + TAG_GROUP_MAX + " records stay off the board: "
      + omitted.map((tag) => esc(tag.label) + " (" + Number(tag.count) + ")").join(", ")
      + ((g.omittedTags || []).length > omitted.length ? ", and " + ((g.omittedTags || []).length - omitted.length) + " more" : "")
      + ".</p>"
    : "";
  const chips = (g.clusters || []).map((box) => {
    return "<button type=\"button\" class=\"chip\" data-cluster=\"" + esc(box.id) + "\">" + esc(box.label || box.id) + "</button>";
  }).join("");
  const clusterRects = (g.clusters || []).map((box) => {
    return "<rect class=\"constellation-cluster\" data-cluster=\"" + esc(box.id) + "\" x=\"" + box.x + "\" y=\"" + box.y + "\" width=\"" + box.w + "\" height=\"" + box.h + "\" fill=\"none\" stroke=\"none\"></rect>";
  }).join("");
  const lines = edges.map((edge) => {
    const a = nodes.find((node) => node.id === edge.source);
    const b = nodes.find((node) => node.id === edge.target);
    if (!a || !b || !Number.isFinite(a.x) || !Number.isFinite(b.x)) return "";
    const cls = edge.kind === "shared-domain" ? "domain" : edge.kind === "shared-subject" ? "subject" : "tag";
    const stroke = cls === "domain" ? "#c9a227" : cls === "subject" ? "#8fbf9f" : "#d08ad0";
    const title = edge.label + ": " + (edge.via || "");
    const dash = cls === "tag" ? " stroke-dasharray=\"5 4\"" : "";
    return "<line class=\"constellation-edge constellation-edge-" + cls + "\" stroke=\"" + stroke + "\" stroke-width=\"1.5\"" + dash + " x1=\"" + a.x + "\" y1=\"" + a.y + "\" x2=\"" + b.x + "\" y2=\"" + b.y + "\" data-source=\"" + esc(edge.source) + "\" data-target=\"" + esc(edge.target) + "\" data-kind=\"" + esc(edge.kind) + "\" data-label=\"" + esc(edge.label) + "\" data-via=\"" + esc(edge.via || "") + "\"><title>" + esc(title) + "</title></line>";
  }).join("");
  const order = { domain: 0, subject: 1, tag: 2, record: 3 };
  const drawn = nodes.slice().sort((a, b) => (order[a.kind] || 9) - (order[b.kind] || 9));
  const dots = drawn.map((node) => {
    if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) return "";
    const radius = node.kind === "domain" ? 16 : node.kind === "record" ? 8 : 12;
    const hit = node.kind === "record" ? 20 : 24;
    const fill = node.kind === "domain" ? "#efe6d6" : node.kind === "subject" ? "#8fbf9f" : node.kind === "tag" ? "#d08ad0" : node.library === "aziel" ? "#6b3fa0" : "#c9a227";
    const labelY = round1(node.y + radius + (node.kind === "record" ? 16 : 20));
    const cls = "constellation-node constellation-" + node.kind + (node.library === "aziel" ? " aziel" : "");
    const labelCls = node.kind === "record" ? "constellation-label constellation-label-record" : "constellation-label constellation-label-hub";
    const aria = (node.kind === "record" ? "Record: " : node.kind === "domain" ? "Shared domain: " : node.kind === "subject" ? "Shared subject: " : "Shared tag: ") + node.label;
    return "<a class=\"" + cls + "\" href=\"" + esc(node.href) + "\" data-id=\"" + esc(node.id) + "\" data-kind=\"" + esc(node.kind) + "\" data-label=\"" + esc(node.label) + "\" data-href=\"" + esc(node.href) + "\""
      + (node.record_id ? " data-record=\"" + esc(node.record_id) + "\"" : "")
      + " aria-label=\"" + esc(aria) + "\">"
      + "<circle cx=\"" + node.x + "\" cy=\"" + node.y + "\" r=\"" + radius + "\" fill=\"" + fill + "\"></circle>"
      + "<circle class=\"constellation-hit\" cx=\"" + node.x + "\" cy=\"" + node.y + "\" r=\"" + hit + "\" fill=\"transparent\"></circle>"
      + "<text class=\"" + labelCls + "\" x=\"" + node.x + "\" y=\"" + labelY + "\" data-x=\"" + node.x + "\" data-y=\"" + labelY + "\" fill=\"#efe6d6\">" + esc(shortLabel(node.label)) + "</text>"
      + "<title>" + esc(node.label) + "</title></a>";
  }).join("");
  const empty = records.length
    ? ""
    : "<p class=\"muted\">No filed records are on this board yet. Browse <a href=\"/aziel-library\">Aziel Library</a> or <a href=\"/corpus\">Corpus</a>.</p>";
  const board = records.length
    ? "<div class=\"constellation-board\" id=\"constellation-board\">"
      + "<div class=\"constellation-zoom\" role=\"group\" aria-label=\"Zoom the board\">"
      + "<button type=\"button\" class=\"button ghost\" id=\"constellation-zoom-in\" aria-label=\"Zoom in\">+</button>"
      + "<button type=\"button\" class=\"button ghost\" id=\"constellation-zoom-out\" aria-label=\"Zoom out\">−</button>"
      + "<button type=\"button\" class=\"button ghost\" id=\"constellation-fit\" aria-label=\"Fit the whole board\">Fit</button>"
      + "</div>"
      + "<svg id=\"constellation\" tabindex=\"0\" role=\"group\" aria-label=\"Filed records and shared field lines\" viewBox=\"" + focus.x + " " + focus.y + " " + focus.w + " " + focus.h + "\" data-full=\"" + full.x + " " + full.y + " " + full.w + " " + full.h + "\" data-overview-width=\"" + (g.overviewWidth || 0) + "\">"
      + clusterRects + lines + dots
      + "</svg></div>"
    : "";
  return "<section class=\"hero\"><h1>Constellation</h1>"
    + "<p class=\"muted\">A board of filed records. Dots are records. Hubs are shared domains, shared subjects, and shared tags from the fields stored on those records, the same paths the tree uses. A line is that shared field. Links are never invented. Choose a dot to read its links. Choose it again, or Open, to go to the record. Drag to pan. Pinch or use the zoom buttons.</p>"
    + "<p class=\"muted\">" + esc(counts) + "</p>"
    + capNote
    + exploreRowHtml(CONSTELLATION_PATH)
    + "</section>"
    + "<div class=\"card constellation-card\">"
    + "<ul class=\"constellation-legend\"><li><i class=\"swatch domain\"></i> shared domain</li><li><i class=\"swatch subject\"></i> shared subject</li><li><i class=\"swatch tag\"></i> shared tag</li></ul>"
    + "<p class=\"muted\">Aziel Library records use the royal dot. Corpus records use the gold dot. A hub opens Search with that field filled in.</p>"
    + omittedNote
    + (chips ? "<div class=\"constellation-jumps\" role=\"group\" aria-label=\"Jump to a cluster\">" + chips + "</div>" : "")
    + empty
    + board
    + "<div class=\"constellation-detail card\" id=\"constellation-detail\">"
    + "<h2 id=\"constellation-detail-title\">Constellation</h2>"
    + "<p class=\"muted\" id=\"constellation-detail-kind\">Choose a dot. The panel lists records that share a filed domain, subject, or tag.</p>"
    + "<p id=\"constellation-detail-open\"></p>"
    + "<div id=\"constellation-detail-links\"></div>"
    + "</div>"
    + "</div>";
}
