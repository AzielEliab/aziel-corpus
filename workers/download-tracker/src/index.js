import { handleRuntimeApi, corsHeaders, json, LIMITATION } from "./runtime.js";
import { LLMS_IDENTITY_PREFIX } from "./llmsText.js";
import { isQuotaError, isTransientOverload, quotaResponse } from "./quota.js";
import { bumpCounters, readCounters } from "./counters.js";
import { isCrawlerRequest } from "./crawler.js";
import { isInternalCachePath } from "./snapshot.js";
// Durable Object class must be exported from the Worker entry (wrangler.toml HIT_COUNTERS).
export { HitCounters } from "./hit-counters.js";
export { ActReceiptChain } from "./act-receipt-chain.js";
import { handleRuntimeRoot } from "./runtime-root.js";
import { handleAuth, getSession } from "./auth.js";
import { page, homeBody, homeSearchActive, streamLcpHtml } from "./ui.js";
import { filmTheaterHtml, libraryHubRedirect, LIBRARY_HUB_PATH } from "./film.js";
import { peekMeshDualCounts } from "./mesh.js";
import { handleHosted } from "./hosted.js";
import { robotsTxt, sitemapXml, sitemapIndexXml, sitemapRecordsXml, rssDocument, atomDocument, jsonFeedDocument, RSS_PATH, ATOM_PATH, JSON_FEED_PATH, citeDoc, llmsDoc, aiTxt, humansTxt, mcpDiscovery, isReadMethod, crawlResponse, MIME, isIndexNowKeyPath, indexNowKeyBody } from "./crawl.js";
import {
  prefersMarkdown,
  libraryBibTeX,
  libraryCsl,
  llmsFullText,
  corpusCardsForLlms,
  tdmrepBody,
  TDMREP_PATH,
  TDMREP_TYPE,
  CITE_BIB_PATH,
  CITE_CSL_PATH,
  LLMS_FULL_PATH,
  INDEX_MD_PATH,
  BIBTEX_TYPE,
  CSL_TYPE,
  MARKDOWN_TYPE,
} from "./knowledge-access.js";
import { resolveRuntimeCiteStamp } from "./runtime-cite-stamp.js";
import { buildStamp } from "./build-stamp.js";
import { applyHtmlSecurity } from "./html-security.js";
import { readOutletState } from "./mesh-outlet.js";
import { helpRouteBody } from "./help.js";
import { bridgeDoc, productBySlug } from "./ai-surface.js";
import { serveDesignPack } from "./design-pack.js";
import { continueMetadataBackfill } from "./record-metadata.js";
import { bumpPaperCount, refreshPaperMetrics, continuePaperBackfill, permalinksForRows, readPaperMetrics, recordIdForContentHash, stampPermalinks, topPapers } from "./paper-ux.js";
import { continueContentHashRepair, sampleContentHashIntegrity } from "./content-hash-repair.js";
import { identityRouteBody } from "./identity.js";
import { canonicalWwwRedirect } from "./seo.js";
import { fetchLiveSurvival, isSurvivalSeoPath, SURVIVAL_SEO_CACHE_CONTROL } from "./ban-survival.js";
import { searchRecords, parseBrowseParams, serveFile, serveFileByHash, normalizeContentHash } from "./library.js";
import { continueFullBackfill, continueRecalibrateAll } from "./review-store.js";
import { continueVerifyGeo } from "./geo.js";
import {
  collectStats,
  readPackedIndex,
  refreshPackedIndex,
  statsFromPacked,
  tryTunnelFirst,
  HTML_CACHE_CONTROL,
  SEO_CACHE_CONTROL,
} from "./library-index.js";
import { enforceRateLimit, rememberCatalog, isSeoBot } from "./rate-limit.js";
import { handleDonate, DONATE_PATH } from "./donate.js";
import { handleDonateQr, isDonateQrPath } from "./donate-qr.js";
import { handleWitness, isWitnessPath } from "./witness.js";
import { handleVoynich, isVoynichPath } from "./voynich.js";
import { handleReceipts, isReceiptsPath } from "./action-receipts.js";
import { handleReceiptPort, isReceiptPortPath } from "./receipt-port.js";
import { locksetFile } from "./ingest-receipt.js";
import { isShelvesPath, shelvesDoc } from "./cold-shelf.js";
import { serveSoftwareAsset, DEFAULT_ASSET as SOFTWARE_DEFAULT_ASSET } from "./software-download.js";
import { classifyRequest, readBotManagement } from "./classify.js";
import {
  attachPresenceCookie,
  commitPreparedViewer,
  handlePresenceApi,
  isPresencePath,
  prepareViewerCookie,
} from "./presence.js";
import {
  isolatedKeys,
  isReservedCounterKey,
  shapeCountBody,
  shapeHumanBotFields,
} from "./stats-shape.js";

const WALK_API = new Set([
  "/v1/verify-backfill",
  "/v1/recalibrate-all",
  "/v1/verify-geo",
  "/v1/metadata-backfill",
  "/v1/content-hash-repair",
  "/v1/paper-backfill",
]);

function barePath(pathname) {
  return String(pathname || "").replace(/\/+$/, "") || "/";
}

/** HTML and record reads. These must not start backfill, remint, metadata, paper, or geo walks. */
export function isPageView(pathname) {
  const path = barePath(pathname);
  if (path === "/" || path === "/search") return true;
  if (path === "/record" || path.startsWith("/record/")) return true;
  if (path.startsWith("/azielcorpus/") || path.startsWith("/aziellibrary/")) return true;
  if (path.startsWith("/help")) return true;
  if (path.startsWith("/receipt/")) return true;
  if (WALK_API.has(path) || path.startsWith("/v1/") || path.startsWith("/api/") || path.startsWith("/runtime")) return false;
  if (path.startsWith("/file/") || path === "/download" || path.startsWith("/download/") || path === "/go" || path === "/count" || path === "/stats" || path === "/event") return false;
  return true;
}

/** Kept for tests and callers. fetch() no longer starts per-request walks at all (cron runs one per tick).
 * Operator walk APIs must not share the isolate with background backfill/geo. Page views must not start those walks. Cron and GET /v1/recalibrate-all still remint. */
export function shouldBackgroundWalk(pathname) {
  const path = barePath(pathname);
  if (isPageView(path)) return false;
  return !WALK_API.has(path);
}

/** Tunnel hop stays off operator walk APIs. Page views may still tunnel; they do not start walks. */
export function shouldTunnelFirst(pathname) {
  return !WALK_API.has(barePath(pathname));
}

/**
 * Aziel Digital Library v2.7.0 public MASTER (Cloudflare Worker).
 *
 * GET  /          increments page-view counter, MASTER HTML (search, login, counted zip)
 * GET  /download  increments downloads, serves zip via env.ASSETS.fetch (HTTP 200, no 302)
 * GET  /install.sh  one-click install script
 *
 * KV binding DOWNLOADS. Isolated: Worker aziel-corpus-download-tracker, KV AZIEL_DIGITAL_LIBRARY_DOWNLOADS.
 * Hot path reads packed library:index:v1 (no KV.list()). /v1 does not increment.
 * Author: Aziel Eliab.
 */

const PROJECT = "aziel-corpus";
const KEYS = isolatedKeys(PROJECT);

async function withHumanBotStats(env, request, stats) {
  const views = Number(stats && stats.views) || 0;
  const downloads = Number(stats && (stats.downloads != null ? stats.downloads : stats.total)) || 0;
  // Same snapshot as views/downloads (packed index, refreshed by cron) so human never runs ahead of total.
  let viewsHuman = stats && stats.views_human;
  let downloadsHuman = stats && stats.downloads_human;
  if (viewsHuman == null || downloadsHuman == null) {
    const live = await readCounters(env, [KEYS.views_human, KEYS.downloads_human]);
    viewsHuman = live[KEYS.views_human];
    downloadsHuman = live[KEYS.downloads_human];
  }
  const split = shapeHumanBotFields({
    views,
    downloads,
    views_human: Number(viewsHuman) || 0,
    downloads_human: Number(downloadsHuman) || 0,
    botManagementAvailable: readBotManagement(request).available,
  });
  return { ...stats, ...split, bot_counting: BOT_COUNTING };
}

const VERSION = "2.7.0";
const DEFAULT_ASSET = "aziel-digital-library-2.7.0.zip";
const LEGACY_ASSET = "aziel-digital-library-2.6.2.zip";
const DEFAULT_OWNER = "AzielEliab";
const DEFAULT_REPO = "aziel-corpus";
const DEFAULT_BRANCH = "main";
const HOST = "https://www.azielcorpuslibrary.net";
const FALLBACK_HOST = "https://aziel-corpus-download-tracker.vibelock.workers.dev";
const GITHUB_REPO = "https://github.com/AzielEliab/aziel-corpus";
const GITHUB_LATEST = "https://github.com/AzielEliab/aziel-corpus/releases/latest";
const CATALOG = "https://aziel-runtime.vibelock.workers.dev";

function splitOwnerRepo(value, fallbackOwner, fallbackRepo) {
  if (typeof value === "string" && value.includes("/")) {
    const [o, r] = value.split("/").filter(Boolean);
    if (o && r) return { owner: o, repo: r };
  }
  return { owner: fallbackOwner, repo: fallbackRepo };
}

function parseDims(src) {
  const get = (k) => {
    if (src == null) return null;
    if (typeof src.get === "function") {
      const v = src.get(k);
      return v == null || v === "" ? null : v;
    }
    const v = src[k];
    return v == null || v === "" ? null : v;
  };

  let owner = get("owner") || DEFAULT_OWNER;
  let repo = get("repo") || DEFAULT_REPO;
  if (typeof repo === "string" && repo.includes("/")) {
    const split = splitOwnerRepo(repo, owner, DEFAULT_REPO);
    owner = split.owner;
    repo = split.repo;
  }

  const branch = get("branch") || DEFAULT_BRANCH;
  const tag = get("tag") || "latest";
  const asset = get("asset") || "";

  const forkRaw = get("fork");
  let fork = "0";
  if (forkRaw === 1 || forkRaw === true || forkRaw === "1" || forkRaw === "true") {
    fork = "1";
  } else if (typeof forkRaw === "string" && forkRaw.includes("/")) {
    const split = splitOwnerRepo(forkRaw, owner, repo);
    owner = split.owner;
    repo = split.repo;
    fork = "1";
  } else if (forkRaw != null && forkRaw !== 0 && forkRaw !== false && forkRaw !== "0" && forkRaw !== "false") {
    fork = "1";
  }

  if (`${owner}/${repo}`.toLowerCase() !== `${DEFAULT_OWNER}/${DEFAULT_REPO}`.toLowerCase()) {
    fork = "1";
  }

  return { project: PROJECT, owner, repo, branch, fork, tag, asset };
}

function kvKey(dims) {
  return `${dims.project}|${dims.owner}|${dims.repo}|${dims.branch}|${dims.fork}`;
}

function totalKey() {
  return PROJECT + "|__total__";
}

function viewsKey() {
  return PROJECT + "|__views__";
}

function githubCacheKey() {
  return PROJECT + "|__github__";
}


/**
 * Keys one hit counts on. Only the human bucket is stored: the bot bucket is never
 * read (every reader shows bot = total - human, stats-shape.js strategy b).
 */
function hitKeys(totalKeyName, humanKey, request) {
  // Bots are not counted at all (free-tier write budget). Totals still equal human + bot,
  // where bot is the frozen pre-change remainder. Labelled on /stats as bot_counting.
  if (!isHumanHit(request)) return [];
  return [totalKeyName, humanKey];
}

function isHumanHit(request) {
  return !!request && !isCrawlerRequest(request);
}

export const BOT_COUNTING = Object.freeze({
  counted: false,
  since: "2026-10-09",
  note: "Bot and crawler views/downloads are no longer counted (since the Oct 9, 2026 quota change) to stay inside Cloudflare's free tier. views_bot and downloads_bot are the frozen remainder from before that date. Human counts are exact.",
});

/**
 * One counted download: one atomic D1 upsert per key (per-repo key, total, human).
 * No KV put and no packed-index rewrite per download; the cron folds counts into
 * library:index:v1 every 30 min (labelled on /stats as counts_refresh_s).
 * Returns { counted, store }. Never throws: a file is never withheld for a counter.
 */
async function increment(env, dims, request) {
  if (!isHumanHit(request)) return { counted: false, store: "none", reason: "bot" };
  const keys = [kvKey(dims), ...hitKeys(totalKey(), KEYS.downloads_human, request)];
  const res = await bumpCounters(env, keys);
  return { counted: res.store !== "none", store: res.store, quota: !!res.quota };
}

/** Download count header: the file is served either way; say when the count was skipped. */
function withCountStatus(res, counted) {
  if (!res || !counted || counted.counted !== false) return res;
  try {
    const out = new Response(res.body, res);
    out.headers.set("X-Aziel-Count", counted.reason === "bot" ? "not-counted-bot" : counted.quota ? "skipped-quota" : "skipped");
    return out;
  } catch {
    return res;
  }
}

async function incrementViews(env, request) {
  if (!env || ((!env.DOWNLOADS || typeof env.DOWNLOADS.get !== "function") && !env.DB)) return { counted: false, store: "none" };
  // One upsert per key, humans only. Packed views refresh on cron; library:index:v1 is not rewritten per view.
  const keys = hitKeys(viewsKey(), KEYS.views_human, request);
  if (!keys.length) return { counted: false, store: "none", reason: "bot" };
  const res = await bumpCounters(env, keys);
  return { counted: res.store !== "none", store: res.store };
}

/** GitHub stars/forks/release counts change slowly. 6 h cache keeps KV puts to a few a day. */
export const GITHUB_CACHE_MS = 6 * 60 * 60 * 1000;

export async function githubStats(env, { nowMs = Date.now() } = {}) {
  let prior = null;
  const cached = await env.DOWNLOADS.get(githubCacheKey());
  if (cached) {
    try {
      const obj = JSON.parse(cached);
      if (obj && typeof obj === "object") prior = obj;
      if (obj && obj.fetched_at && nowMs - obj.fetched_at < GITHUB_CACHE_MS) {
        return obj;
      }
    } catch {
      /* ignore */
    }
  }
  const headers = { "User-Agent": "Mozilla/5.0 AzielCorpus-download-tracker", Accept: "application/vnd.github+json" };
  let stars = 0;
  let forks = 0;
  let watchers = 0;
  let release_download_count = 0;
  let fetched = false;
  try {
    const repoRes = await fetch("https://api.github.com/repos/AzielEliab/aziel-corpus", { headers });
    if (repoRes.ok) {
      fetched = true;
      const repo = await repoRes.json();
      stars = Number(repo.stargazers_count) || 0;
      forks = Number(repo.forks_count) || 0;
      watchers = Number(repo.subscribers_count != null ? repo.subscribers_count : repo.watchers_count) || 0;
    }
    const relRes = await fetch("https://api.github.com/repos/AzielEliab/aziel-corpus/releases/latest", { headers });
    if (relRes.ok) {
      const rel = await relRes.json();
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      release_download_count = assets.reduce((s, a) => s + (Number(a.download_count) || 0), 0);
    } else if (prior) {
      release_download_count = Number(prior.release_download_count) || 0;
    }
  } catch {
    /* public API; empty is fine */
  }
  // A failed GitHub fetch must not overwrite real numbers with zeros, and must not spend a KV put.
  if (!fetched && prior) return prior;
  const out = { stars, forks, watchers, release_download_count, fetched_at: nowMs };
  try {
    await env.DOWNLOADS.put(githubCacheKey(), JSON.stringify(out));
  } catch {
    /* ignore */
  }
  return out;
}

function installScript() {
  return `#!/usr/bin/env bash
# Aziel Digital Library v${VERSION} counted zip install.
set -euo pipefail
HOST="${HOST}"
RUNTIME="\${AZIEL_RUNTIME_HOST:-${CATALOG}}"
ASSET="${DEFAULT_ASSET}"
LEGACY="${LEGACY_ASSET}"
WORKDIR="\${AZIEL_LIBRARY_HOME:-\$HOME/aziel-digital-library}"
mkdir -p "\$WORKDIR"
cd "\$WORKDIR"
echo "Checking updates via \${RUNTIME}/v1/update/check (User-Agent Mozilla/5.0)…"
UPDATE_JSON="\$(curl -fsSL -A 'Mozilla/5.0' "\${RUNTIME}/v1/update/check?slug=aziel-corpus&version=${VERSION}" || true)"
if [ -z "\$UPDATE_JSON" ]; then
  UPDATE_JSON="\$(curl -fsSL -A 'Mozilla/5.0' "\${HOST}/v1/update/check?slug=aziel-corpus&version=${VERSION}" || true)"
fi
if [ -n "\$UPDATE_JSON" ]; then
  echo "\$UPDATE_JSON"
fi
echo "Downloading counted zip from \${HOST}/download (User-Agent Mozilla/5.0)…"
if ! curl -fsSL -A 'Mozilla/5.0' "\${HOST}/download?asset=\${ASSET}" -o "\${ASSET}"; then
  echo "Canonical host failed; trying workers.dev fallback…"
  HOST="${FALLBACK_HOST}"
  if ! curl -fsSL -A 'Mozilla/5.0' "\${HOST}/download?asset=\${ASSET}" -o "\${ASSET}"; then
    ASSET="\$LEGACY"
    curl -fsSL -A 'Mozilla/5.0' "\${HOST}/download?asset=\${ASSET}" -o "\${ASSET}"
  fi
fi
python3 -m zipfile -e "\${ASSET}" .
DIR="\$(find . -maxdepth 1 -type d -name 'aziel-digital-library-*' -o -name 'aziel-digital-library-*' | head -n 1)"
if [ -n "\${DIR}" ]; then
  cd "\${DIR}"
fi
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -U pip
python -m pip install -e .
echo
echo "Installed Aziel Digital Library v${VERSION}."
echo "Run:  python3 aziel_launcher.py"
echo "Then open http://127.0.0.1:8765  (local MASTER)"
echo "Aziel Digital Library. Author Aziel Eliab. Not a 26-card index."
`;
}

async function serveAsset(request, env, asset, { head = false, onCounted } = {}) {
  return serveSoftwareAsset(request, env, asset || SOFTWARE_DEFAULT_ASSET, { head, onCounted });
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function withRateCookie(res, limited) {
  if (!res || !limited || !limited.setCookie) return res;
  const headers = new Headers(res.headers);
  if (!headers.has("Set-Cookie")) headers.append("Set-Cookie", limited.setCookie);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function workCardsHtml() { return ""; }

async function indexHtml(env, request, signed, ctx) {
  const url = new URL(request.url);
  const browse = parseBrowseParams(url);
  const searching = homeSearchActive(browse);
  const held = String(url.searchParams.get("received") || "") === "held";
  const meshP = peekMeshDualCounts(env, { ctx });
  const rowsP = searching
    ? searchRecords(env, { q: browse.q, library: browse.lib, sort: browse.sort, author: browse.author, domain: browse.domain, subject: browse.subject, keyword: browse.keyword, limit: 300 })
    : Promise.resolve([]);
  const signedP = signed !== undefined ? Promise.resolve(signed) : getSession(env, request);
  const packedP = readPackedIndex(env);
  const metricsP = readPaperMetrics(env);
  const [packed, rows, session, mesh, metrics] = await Promise.all([packedP, rowsP, signedP, meshP, metricsP]);
  const stats = statsFromPacked(packed);
  const catalog = stampPermalinks((packed && packed.records) || []);
  const linkedRows = permalinksForRows(rows, catalog);
  const error = held
    ? "Received. Safety review held this file off the public shelf. It is not deleted."
    : "";
  return page("Corpus Search", homeBody({
    ...browse,
    rows: linkedRows,
    error,
    views: stats.views || 0,
    downloads: stats.downloads || 0,
    records_packed: stats.records_packed,
    records_aziel: stats.records_aziel,
    records_corpus: stats.records_corpus,
    trending: topPapers(metrics, catalog, "views", 5),
    downloaded: topPapers(metrics, catalog, "downloads", 5),
    host: HOST,
  }), { signed: session, path: LIBRARY_HUB_PATH, kind: "search", views: stats.views || 0, downloads: stats.downloads || 0, nodes: mesh.unknown ? null : mesh.nodes, liveNodes: mesh.unknown ? null : mesh.liveNodes, nodesUnknown: mesh.unknown === true, donateStrip: false });
}

async function canonicalLlmsBody(env, survival) {
  const live = survival === undefined
    ? (isSurvivalSeoPath("/llms.txt") ? await fetchLiveSurvival(env) : null)
    : survival;
  const outlet = await readOutletState(env);
  const stamp = await resolveRuntimeCiteStamp(env);
  const sot = outlet && outlet.cite && outlet.cite.sot;
  return LLMS_IDENTITY_PREFIX + llmsDoc(LIMITATION, live, stamp, sot, buildStamp(env));
}

function feedGateResponse(e) {
  if (isQuotaError(e) || isTransientOverload(e)) throw e;
  if (e && e.code === "RSS_GATE_UNAVAILABLE") {
    return new Response(JSON.stringify({
      ok: false,
      error: "temporarily unavailable: upload feed shelf check failed",
      code: "RSS_GATE_UNAVAILABLE",
      author: "Aziel Eliab",
    }, null, 2), {
      status: 503,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Retry-After": "30",
        "Cache-Control": "no-store",
        ...corsHeaders(),
      },
    });
  }
  throw e;
}

function llmsTxt() {
  return `# Aziel Digital Library v2.7.0

Author: Aziel Eliab
Library: ${HOST}/
GitHub: ${GITHUB_REPO}
OpenAPI: ${HOST}/openapi.json
Catalog: ${CATALOG}/
License: Apache-2.0

${LIMITATION}

## Downloads (HTTP 200, counted, no 302)

- Package: ${HOST}/download?asset=${DEFAULT_ASSET}
- Install: curl -fsSL ${HOST}/install.sh | bash

## API (does not increment)

- GET ${HOST}/v1/health
- GET ${HOST}/v1/stats
- GET ${HOST}/v1/search?q=
- GET ${HOST}/v1/skill
- GET ${HOST}/v1/example
- GET ${HOST}/v1/verify-geo?status=1
`;
}

// Cron cadence: wrangler.toml triggers every 30 min. Keep the two in step.
export const CRON_INTERVAL_MS = 30 * 60 * 1000;

/**
 * Background walks. Cron runs at most ONE per tick, in rotation, so each walk
 * runs every SCHEDULED_WALKS.length ticks (every 3 h at a 30 min cron).
 * Page views and API requests never start walks (free-tier D1 read budget).
 */
export const SCHEDULED_WALKS = Object.freeze([
  ["full-backfill", (env) => continueFullBackfill(env, { ms: 12000, all: false, background: true })],
  // TRIAD remint: continueRecalibrateAll acquires the single-walker lock or returns RECALIBRATE_LOCKED (cursor untouched).
  ["recalibrate-all", (env) => continueRecalibrateAll(env, { ms: 12000, all: false, background: true })],
  ["metadata-backfill", (env) => continueMetadataBackfill(env, { ms: 8000, all: false })],
  ["paper-backfill", (env) => continuePaperBackfill(env, { ms: 4000, all: false })],
  ["content-hash", async (env) => {
    await sampleContentHashIntegrity(env, { limit: 8 }).catch(() => null);
    return continueContentHashRepair(env, { ms: 4000, apply: false, all: false });
  }],
  ["verify-geo", (env) => continueVerifyGeo(env, { ms: 12000, force: false })],
]);

export function scheduledWalkIndex(scheduledTime, intervalMs = CRON_INTERVAL_MS) {
  const t = Number(scheduledTime);
  const tick = Number.isFinite(t) && t > 0 ? Math.floor(t / intervalMs) : 0;
  return ((tick % SCHEDULED_WALKS.length) + SCHEDULED_WALKS.length) % SCHEDULED_WALKS.length;
}

/** One cron tick: refresh the packed index once (GitHub stats folded in), then at most one walk. */
export async function runScheduledTick(env, scheduledTime = Date.now(), { walks = SCHEDULED_WALKS } = {}) {
  const out = { index: null, walk: null };
  const github = await githubStats(env).catch(() => null);
  try {
    await refreshPackedIndex(env, github ? { github } : {});
    out.index = "ok";
  } catch (e) {
    out.index = (e && e.code) || "error";
  }
  try { await refreshPaperMetrics(env); } catch { /* trending lists stay as they were */ }
  const [name, run] = walks[scheduledWalkIndex(scheduledTime) % walks.length];
  out.walk = name;
  await Promise.resolve().then(() => run(env)).catch(() => null);
  return out;
}

export default {
  async scheduled(event, env, ctx) {
    const when = event && event.scheduledTime ? event.scheduledTime : Date.now();
    const job = runScheduledTick(env, when);
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(job);
    else await job;
  },
  async fetch(request, env, ctx) {
    try {
      return applyHtmlSecurity(await handleFetch(request, env, ctx));
    } catch (err) {
      // Daily D1/KV quota: 503 + Retry-After instead of an uncaught 1101.
      if (isQuotaError(err) || isTransientOverload(err)) return quotaResponse(err, { headers: corsHeaders() });
      throw err;
    }
  },
};

async function handleFetch(request, env, ctx) {
    const url = new URL(request.url);
    const earlyPath = url.pathname.replace(/\/+$/, "") || "/";
    // Internal Cache API key paths (/__lastgood/*, /__cache/*) are never served publicly.
    if (isInternalCachePath(url.pathname)) return json({ error: "not found" }, 404);
    const www = canonicalWwwRedirect(url);
    if (www) {
      return new Response(null, {
        status: 301,
        headers: {
          Location: www,
          "Cache-Control": "public, max-age=86400",
          ...corsHeaders(),
        },
      });
    }
    // Per-request background walks removed: cron runs one walk per tick (D1 read budget).

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (isDonateQrPath(earlyPath) && isReadMethod(request.method)) {
      return handleDonateQr(request, env);
    }
    if (earlyPath === DONATE_PATH && isReadMethod(request.method)) {
      return handleDonate(request);
    }
    if (isWitnessPath(earlyPath) && isReadMethod(request.method)) {
      return handleWitness(request, env, ctx);
    }
    if (isVoynichPath(earlyPath)) {
      if (!isReadMethod(request.method)) {
        return json({
          ok: false,
          live: false,
          code: "VOYNICH-READ",
          decryption_complete: false,
          cap7_is_icann: false,
          public_icann: false,
          resolves_to_hub: false,
          paid_sat: "HELD",
          sat: false,
          written: false,
        }, 405);
      }
      return handleVoynich(request);
    }
    if (isReceiptsPath(earlyPath) && (isReadMethod(request.method) || request.method === "POST")) {
      return handleReceipts(request, env);
    }

    let signedEarly = null;
    try { signedEarly = await getSession(env, request); } catch { signedEarly = null; }
    const limited = await enforceRateLimit(request, env, { path: earlyPath, signed: signedEarly });
    if (limited && limited.response) return limited.response;
    const presencePrep = prepareViewerCookie(request, earlyPath);
    if (presencePrep.counted && !isPresencePath(earlyPath)) {
      const job = commitPreparedViewer(env, presencePrep)
        .then((touch) => {
          if (touch && touch.published && typeof touch.published.then === "function") {
            return touch.published.catch(() => null);
          }
          return touch;
        })
        .catch(() => null);
      const homePaint = earlyPath === "/" || earlyPath === "/search";
      if (homePaint || !ctx || typeof ctx.waitUntil !== "function") await job;
      else ctx.waitUntil(job);
    }
    const attachVid = (res) => attachPresenceCookie(withRateCookie(res, limited), presencePrep);

    if (isReceiptPortPath(earlyPath)) {
      return attachVid(await handleReceiptPort(request, env));
    }

    if (isReadMethod(request.method) && shouldTunnelFirst(earlyPath)) {
      const tunneled = await tryTunnelFirst(request, env);
      if (tunneled) return tunneled;
    }

    if (request.method === "PUT" || request.method === "PATCH" || request.method === "DELETE") {
      return json({ error: "records are append-only; PUT/PATCH/DELETE are rejected" }, 405);
    }


    const hostedPathEarly = url.pathname.replace(/\/+$/, "") || "/";
    if (hostedPathEarly === "/runtime" || hostedPathEarly === "/v1/runtime.json" || url.pathname.startsWith("/runtime/")) {
      const signedRuntime = hostedPathEarly === "/runtime" ? await getSession(env, request) : null;
      const runtimeRoot = await handleRuntimeRoot(request, url, env, signedRuntime, ctx);
      if (runtimeRoot) return attachVid(runtimeRoot);
    }

    const runtime = await handleRuntimeApi(request, url, env, ctx);
    if (runtime) return attachVid(runtime);

    const authed = await handleAuth(request, url, env, ctx);
    if (authed) return attachVid(authed);

    const fileMatch = url.pathname.match(/^\/file\/([^/]+)\/?$/);
    if (fileMatch && request.method === "GET") {
      const id = decodeURIComponent(fileMatch[1]);
      if (normalizeContentHash(id)) return attachVid(await serveFileByHash(env, id));
      return attachVid(await serveFile(env, id));
    }

    if ((url.pathname === "/install.sh" || url.pathname === "/install.sh/") && request.method === "GET") {
      return new Response(installScript(), {
        status: 200,
        headers: {
          "Content-Type": "text/x-shellscript; charset=utf-8",
          "Cache-Control": "private, no-store",
          ...corsHeaders(),
        },
      });
    }

    if ((url.pathname === "/search" || url.pathname === "/search/") && isReadMethod(request.method)) {
      const htmlHeaders = { "Cache-Control": HTML_CACHE_CONTROL, "X-Robots-Tag": "index, follow, max-image-preview:large", ...corsHeaders() };
      if (request.method === "HEAD") {
        return crawlResponse(request, "", "text/html; charset=utf-8", htmlHeaders);
      }
      const html = await indexHtml(env, request, signedEarly, ctx);
      return attachVid(crawlResponse(request, streamLcpHtml(html), "text/html; charset=utf-8", htmlHeaders));
    }

    if (url.pathname === "/" && isReadMethod(request.method)) {
      const hub = libraryHubRedirect(url);
      if (hub) {
        return new Response(null, {
          status: 302,
          headers: { Location: hub, "Cache-Control": "no-store", ...corsHeaders() },
        });
      }
      const vary = { Vary: "Accept" };
      if (prefersMarkdown(request.headers.get("Accept"))) {
        const markdown = await canonicalLlmsBody(env);
        return crawlResponse(request, markdown, MARKDOWN_TYPE, {
          "Cache-Control": SEO_CACHE_CONTROL,
          "X-Robots-Tag": "index, follow",
          ...vary,
          ...corsHeaders(),
        });
      }
      const htmlHeaders = { "Cache-Control": HTML_CACHE_CONTROL, "X-Robots-Tag": "index, follow, max-image-preview:large", ...vary, ...corsHeaders() };
      if (request.method === "HEAD") {
        return crawlResponse(request, "", "text/html; charset=utf-8", htmlHeaders);
      }
      if (!isSeoBot(request)) {
        const bump = incrementViews(env, request).catch(() => null);
        if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(bump);
        else await bump;
      }
      return attachVid(crawlResponse(request, filmTheaterHtml(), "text/html; charset=utf-8", htmlHeaders));
    }

    const signed = await getSession(env, request);
    let hostedStats = null;
    const hostedPath = url.pathname.replace(/\/+$/, "") || "/";
    if (hostedPath === "/health") {
      hostedStats = await collectStats(env);
    }
    const hosted = await handleHosted(request, url, env, ctx, signed, hostedStats);
    if (hosted) return attachVid(hosted);

    if (url.pathname === "/count" && request.method === "GET") {
      const stats = await collectStats(env, request);
      const __enriched = await withHumanBotStats(env, request, {
        project: PROJECT,
        views: stats.views || 0,
        downloads: stats.downloads || 0,
        total: stats.total || 0,
        kv_list_hot_path: false,
      });
      try { await rememberCatalog({ ok: true, source: "count", stats: __enriched, author: "Aziel Eliab" }); } catch { /* cache */ }
      const res = json(__enriched);
      res.headers.set("Cache-Control", "public, s-maxage=300, stale-while-revalidate=3600");
      return attachVid(res);
    }

    if (url.pathname === "/stats" && request.method === "GET") {
      const stats = await collectStats(env, request);
      const __enriched = await withHumanBotStats(env, request, stats);
      const res = json(__enriched);
      res.headers.set("Cache-Control", "public, s-maxage=300, stale-while-revalidate=3600");
      return attachVid(res);
    }

    if (url.pathname === "/event" && request.method === "POST") {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: "JSON body required" }, 400);
      }
      const dims = parseDims(body || {});
      const counted = await increment(env, dims, request);
      if (!counted.counted && counted.quota) return quotaResponse(new Error("counter stores over daily limit"), { headers: corsHeaders() });
      let count = null;
      try { count = (await readCounters(env, [totalKey()]))[totalKey()]; } catch { count = null; }
      return json({
        ok: counted.counted || counted.reason === "bot",
        counted: counted.counted,
        reason: counted.reason || undefined,
        store: counted.store,
        key: kvKey(dims),
        count,
        owner: dims.owner,
        repo: dims.repo,
        branch: dims.branch,
        fork: dims.fork,
        asset: dims.asset || null,
      });
    }

    if (url.pathname === "/go" && (request.method === "GET" || request.method === "HEAD")) {
      const dims = parseDims(url.searchParams);
      const asset = dims.asset || DEFAULT_ASSET || SOFTWARE_DEFAULT_ASSET;
      dims.asset = asset;
      let counted = null;
      const served = await serveAsset(request, env, asset, {
        head: request.method === "HEAD",
        onCounted: request.method === "GET" ? async () => { counted = await increment(env, dims, request); } : null,
      });
      return withCountStatus(served, counted);
    }

    if ((url.pathname === "/download" || url.pathname.startsWith("/download/")) && (request.method === "GET" || request.method === "HEAD")) {
      const productSlug = (url.searchParams.get("product") || url.searchParams.get("pack") || "").trim().toLowerCase();
      if (productSlug && productBySlug(productSlug)) {
        const dims = parseDims(url.searchParams);
        dims.asset = "product:" + productSlug;
        const counted = request.method === "GET" && env && (env.DOWNLOADS || env.DB) ? await increment(env, dims, request) : null;
        return withCountStatus(attachVid(await serveDesignPack(env, productSlug, { attachment: true, head: request.method === "HEAD" })), counted);
      }
      const recordId = (url.searchParams.get("record") || url.searchParams.get("record_id") || "").trim();
      if (recordId) {
        const dims = parseDims(url.searchParams);
        dims.asset = "record:" + recordId;
        let counted = null;
        if (request.method === "GET") {
          counted = await increment(env, dims, request);
          await bumpPaperCount(env, recordId, "downloads", request).catch(() => null);
        }
        return withCountStatus(await serveFile(env, recordId), counted);
      }
      const rawHash = (url.searchParams.get("hash") || url.searchParams.get("sha256") || url.searchParams.get("content_sha256") || "").trim();
      const pathTail = url.pathname.startsWith("/download/") ? decodeURIComponent(url.pathname.slice("/download/".length)) : "";
      const hash = normalizeContentHash(rawHash) || normalizeContentHash(pathTail);
      if (hash) {
        const dims = parseDims(url.searchParams);
        dims.asset = "hash:" + hash;
        let counted = null;
        if (request.method === "GET") {
          counted = await increment(env, dims, request);
          const hashedId = await recordIdForContentHash(env, hash).catch(() => null);
          if (hashedId) await bumpPaperCount(env, hashedId, "downloads", request).catch(() => null);
        }
        return withCountStatus(await serveFileByHash(env, hash), counted);
      }
      const dims = parseDims(url.searchParams);
      if (!dims.asset && pathTail) {
        dims.asset = pathTail;
      }
      const asset = dims.asset || DEFAULT_ASSET || SOFTWARE_DEFAULT_ASSET;
      dims.asset = asset;
      let counted = null;
      const served = await serveAsset(request, env, asset, {
        head: request.method === "HEAD",
        onCounted: request.method === "GET" ? async () => { counted = await increment(env, dims, request); } : null,
      });
      return withCountStatus(served, counted);
    }

    // gitbaby-seo-routes
    const crawlPath = url.pathname.replace(/\/+$/, "") || "/";
    const survival = isSurvivalSeoPath(crawlPath) || crawlPath === "/bridge.json"
      ? await fetchLiveSurvival(env)
      : null;
    const seoCache = isSurvivalSeoPath(crawlPath) ? SURVIVAL_SEO_CACHE_CONTROL : SEO_CACHE_CONTROL;
    if (isReadMethod(request.method) && isIndexNowKeyPath(crawlPath)) {
      return crawlResponse(request, indexNowKeyBody(), MIME.plain, { "Cache-Control": SEO_CACHE_CONTROL, ...corsHeaders() });
    }
    if (isReadMethod(request.method) && crawlPath === "/robots.txt") {
      return crawlResponse(request, robotsTxt(), MIME.plain, { "Cache-Control": SEO_CACHE_CONTROL, ...corsHeaders() });
    }
    if (isReadMethod(request.method) && (crawlPath === "/rss" || crawlPath === "/feed")) {
      return new Response(null, {
        status: 308,
        headers: {
          Location: "https://www.azielcorpuslibrary.net" + RSS_PATH,
          "Cache-Control": "public, s-maxage=86400",
          ...corsHeaders(),
        },
      });
    }
    if (isReadMethod(request.method) && (crawlPath === RSS_PATH || crawlPath === ATOM_PATH || crawlPath === JSON_FEED_PATH)) {
      const feedKind = crawlPath === ATOM_PATH ? "atom" : (crawlPath === JSON_FEED_PATH ? "json" : "rss");
      let feed;
      try {
        feed = feedKind === "atom" ? await atomDocument(env) : (feedKind === "json" ? await jsonFeedDocument(env) : await rssDocument(env));
      } catch (e) {
        return feedGateResponse(e);
      }
      const selfType = feedKind === "atom" ? "application/atom+xml" : (feedKind === "json" ? "application/feed+json" : "application/rss+xml");
      const headers = {
        "Cache-Control": SEO_CACHE_CONTROL,
        ...corsHeaders(),
        Link: "<https://www.azielcorpuslibrary.net" + crawlPath + ">; rel=\"self\"; type=\"" + selfType + "\"",
      };
      if (feed.lastModified) headers["Last-Modified"] = feed.lastModified;
      const type = feedKind === "atom" ? MIME.atom : (feedKind === "json" ? MIME.jsonFeed : MIME.rss);
      return crawlResponse(request, feed.body, type, headers);
    }
    if (isReadMethod(request.method) && crawlPath === "/sitemap.xml") {
      const xml = await sitemapXml(env);
      return crawlResponse(request, xml, MIME.xml, { "Cache-Control": SEO_CACHE_CONTROL, "Last-Modified": new Date().toUTCString(), ...corsHeaders() });
    }
    if (isReadMethod(request.method) && crawlPath === "/sitemap-index.xml") {
      return crawlResponse(request, sitemapIndexXml(), MIME.xml, { "Cache-Control": SEO_CACHE_CONTROL, "Last-Modified": new Date().toUTCString(), ...corsHeaders() });
    }
    if (isReadMethod(request.method) && crawlPath === "/sitemap-records.xml") {
      const xml = await sitemapRecordsXml(env);
      return crawlResponse(request, xml, MIME.xml, { "Cache-Control": SEO_CACHE_CONTROL, "Last-Modified": new Date().toUTCString(), ...corsHeaders() });
    }
    if (isReadMethod(request.method) && (crawlPath === "/mcp.json" || crawlPath === "/.well-known/mcp.json")) {
      return crawlResponse(request, JSON.stringify(mcpDiscovery(), null, 2), MIME.json, { "Cache-Control": SEO_CACHE_CONTROL, ...corsHeaders() });
    }
    if (isReadMethod(request.method) && (crawlPath === "/cite.json" || crawlPath === CITE_BIB_PATH || crawlPath === CITE_CSL_PATH)) {
      const outlet = await readOutletState(env);
      const stamp = await resolveRuntimeCiteStamp(env);
      const cite = citeDoc(survival, outlet && outlet.cite, stamp, buildStamp(env));
      if (crawlPath === CITE_BIB_PATH) {
        return crawlResponse(request, libraryBibTeX(cite), BIBTEX_TYPE, { "Cache-Control": seoCache, ...corsHeaders() });
      }
      if (crawlPath === CITE_CSL_PATH) {
        return crawlResponse(request, JSON.stringify(libraryCsl(cite), null, 2) + "\n", CSL_TYPE, { "Cache-Control": seoCache, ...corsHeaders() });
      }
      return crawlResponse(request, JSON.stringify(cite, null, 2), MIME.json, { "Cache-Control": seoCache, ...corsHeaders() });
    }
    if (isReadMethod(request.method) && crawlPath === TDMREP_PATH) {
      return crawlResponse(request, tdmrepBody(), TDMREP_TYPE, { "Cache-Control": SEO_CACHE_CONTROL, ...corsHeaders() });
    }
    if (isReadMethod(request.method) && crawlPath === "/bridge.json") {
      return crawlResponse(request, JSON.stringify(bridgeDoc(), null, 2), MIME.json, { "Cache-Control": SEO_CACHE_CONTROL, ...corsHeaders() });
    }
    if (isReadMethod(request.method) && crawlPath === "/lockset.json") {
      return crawlResponse(request, locksetFile(), MIME.json, { "Cache-Control": SEO_CACHE_CONTROL, ...corsHeaders() });
    }
    if (isReadMethod(request.method) && isShelvesPath(crawlPath)) {
      return crawlResponse(request, JSON.stringify(shelvesDoc(), null, 2), MIME.json, { "Cache-Control": SEO_CACHE_CONTROL, ...corsHeaders() });
    }
    if (isReadMethod(request.method)) {
      const identity = identityRouteBody(crawlPath, survival);
      if (identity) {
        return crawlResponse(request, identity.body, identity.type, { "Cache-Control": seoCache, ...corsHeaders() });
      }
    }
    if (isReadMethod(request.method) && (crawlPath === "/llms.txt" || crawlPath === LLMS_FULL_PATH || crawlPath === INDEX_MD_PATH)) {
      const llms = await canonicalLlmsBody(env, survival);
      if (crawlPath === INDEX_MD_PATH) {
        return crawlResponse(request, llms, MARKDOWN_TYPE, { "Cache-Control": seoCache, Vary: "Accept", ...corsHeaders() });
      }
      if (crawlPath === LLMS_FULL_PATH) {
        const packed = await readPackedIndex(env).catch(() => null);
        return crawlResponse(request, llmsFullText(llms, corpusCardsForLlms(env, packed)), MIME.plain, { "Cache-Control": seoCache, ...corsHeaders() });
      }
      return crawlResponse(request, llms, MIME.plain, { "Cache-Control": seoCache, ...corsHeaders() });
    }
    if (isReadMethod(request.method) && (crawlPath === "/ai.txt" || crawlPath === "/.well-known/ai.txt")) {
      const outlet = await readOutletState(env);
      const stamp = await resolveRuntimeCiteStamp(env);
      const sot = outlet && outlet.cite && outlet.cite.sot;
      return crawlResponse(request, aiTxt(LIMITATION, survival, stamp, sot), MIME.plain, { "Cache-Control": seoCache, ...corsHeaders() });
    }
    if (isReadMethod(request.method) && crawlPath === "/humans.txt") {
      return crawlResponse(request, humansTxt(), MIME.plain, { "Cache-Control": SEO_CACHE_CONTROL, ...corsHeaders() });
    }
    if (isReadMethod(request.method)) {
      const help = helpRouteBody(crawlPath);
      if (help) {
        return crawlResponse(request, help, MIME.plain, { "Cache-Control": SEO_CACHE_CONTROL, ...corsHeaders() });
      }
    }
    // /gitbaby-seo-routes
    if (request.method === "POST") {
      return json({ error: "login required" }, 401);
    }
    return json({ error: "not found" }, 404);
}
