import { page, patternBody, softwareBody, aboutBody, whoBody, howItsScoredBody, azielHandlesBody, doorsBody, streamLcpHtml } from "./ui.js";
import { recordDescription, ABOUT_PATH, ABOUT_NAV_LABEL, FORENSICS_PATH, WHO_PATH, aboutRedirectFrom, forensicsRedirectFrom, handlesRedirectFrom, AZIEL_HANDLES_PATH, azielHandlesDoc, DOORS_PATH } from "./seo.js";
import { livePublicDoorsDoc } from "./public-doors.js";
import { treeBody, mapBody, historicalBody, gazetteerBody, intelligenceBody, healthBody, verifyBody, recordBody, receiptBody, ocrPageBody, blockedAvBody } from "./hosted-pages.js";
import { buildConstellation, constellationBody, constellationRows } from "./constellation.js";
import { json, corsHeaders } from "./runtime.js";
import { isQuotaError, isTransientOverload, rethrowIfQuota } from "./quota.js";
import { injectNotice, isCrawlerRequest, isSnapshotUnavailable, lastGoodUrl, LASTGOOD_CACHE_CONTROL, SHELF_EDGE_CACHE_CONTROL, SHELF_REVALIDATE_MS, snapshotRecords, sortTreeRows, staleNoticeHtml } from "./snapshot.js";
import { receiptForRecord, sha256hex, isJsonDocumentId } from "./ledger.js";
import { serveRecordMetadata, parseRecordMetadataPath, receiptForJsonMetadata } from "./record-metadata.js";
import { serveRecordMachine, parseRecordMachinePath, loadRecordMachineContext, recordMachineLinkHeader } from "./record-llm.js";
import { isHelpPath } from "./help.js";
import { intakeMeta, screenIntake, intakeRefusalBody, isIntakeRefusal } from "./intake-gate.js";
import { isOperator, asFile, getObject, putObject, objectExists, ingestRecord, safeFilename, serveDerived, patternClusters, loadServedFileBytes } from "./library.js";
import {
  persistOcrRun, persistMediaRun, receiptForMediaRun, isMediaRunId, truthy, bytesAsFile,
  libraryNotes, publicRunPayload, linkRunToRecord, MEDIA_MAX_BYTES, guessMediaMime,
  isAudioOrVideo, isVideoMedia,
} from "./media.js";
import {
  whisperBound, transcribeFile, vibeDetermination, safetyScanText, safetyFromVibe,
  combineSafety, blockedPublicPayload, LATTICE_AV_BLOCKED, LATTICE_TRANSCRIPT_VIBELOCK, AV_BLOCK_STATUS,
} from "./transcript.js";
import { addPeerReview, loadRecordReview } from "./review-store.js";
import {
  ensureSchema, ensurePlaces, gazetteerStatus, gazetteerSearch, lookupPlaces,
  reindexGeography, listEvents, PIN_QUALITY_SPEC, addManualEvent, unresolvedPlaceMentions,
  historicalStatus, historicalLayers, historicalGeojson, importHistorical,
  corpusTree, treeFromRows, getRecordRow, recordEvents, extractEventsForRecord,
} from "./geo.js";
import {
  aiBound, ocrFile, ocrSelftest, lastOcrSelftest, pendingOcrCount, reprocessPendingOcr,
  listPackages, installPackage, healthSnapshot, verifyHosted,
  recordOcrTextArtifact, recordSpectralOverlayArtifact, listDerivedArtifacts,
} from "./ocr.js";
import { normalizeLenses } from "./spectral.js";
import { loadSoftwareCatalog, SOFTWARE_HTML_TIMEOUT_MS } from "./software-catalog.js";
import { isSeoBot } from "./rate-limit.js";
import {
  HTML_CACHE_CONTROL,
  HTML_CACHE_PREFIX,
  HTML_EDGE_CACHE_CONTROL,
  SOFTWARE_HTML_CACHE_CONTROL,
  SEO_CACHE_CONTROL,
  ASSET_CACHE_CONTROL,
  htmlCacheUrl,
  cacheMatchText,
  cacheMatchTextAged,
  needsRevalidate,
  cachePutText,
  readPackedIndex,
} from "./library-index.js";
import {
  parsePaperPermalink,
  paperJumpTarget,
  findPaperBySlug,
  lookupPaperSlug,
  paperAliasLocation,
  stampPermalinks,
  loadReaderText,
  readPaperCounts,
  bumpPaperCount,
  readerKind,
} from "./paper-ux.js";
import { READER_FILE_CAP, oversizeReaderReason, readerWantsBytes } from "./office-extract.js";

function intelScripts() {
  var c = [104,116,116,112,115,58,47,47,99,100,110,46,106,115,100,101,108,105,118,114,46,110,101,116,47,110,112,109,47,116,101,115,115,101,114,97,99,116,46,106,115,64,53,47,100,105,115,116,47,116,101,115,115,101,114,97,99,116,46,109,105,110,46,106,115];
  return [String.fromCharCode.apply(null, c), "/ocr-fallback.js", "/transcribe-client.js"];
}

function wantsHtml(request) {
  const accept = request.headers.get("Accept") || "";
  return accept.includes("text/html") && !accept.includes("application/json");
}

async function receiptForAny(env, id) {
  const key = String(id || "").trim();
  if (isJsonDocumentId(key)) {
    const jsonRec = await receiptForJsonMetadata(env, key);
    if (jsonRec) return jsonRec;
  }
  if (isMediaRunId(key)) {
    const media = await receiptForMediaRun(env, key);
    if (media) return media;
  }
  const rec = await receiptForRecord(env, key);
  if (rec) return rec;
  return receiptForMediaRun(env, key);
}

function html(pageBody, extra) {
  extra = extra || {};
  const headers = { "Content-Type": "text/html; charset=utf-8", ...corsHeaders(), ...(extra.headers || {}) };
  headers["Cache-Control"] = extra.cacheControl || HTML_CACHE_CONTROL;
  if (!String(headers["Cache-Control"] || "").includes("no-store")) {
    headers["X-Robots-Tag"] = "index, follow, max-image-preview:large";
  }
  const status = extra.status || 200;
  if (extra.head) return new Response(null, { status, headers });
  return new Response(pageBody, { status, headers });
}

async function serveAvMedia(env, sha) {
  const hex = String(sha || "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) return json({ error: "not found" }, 404);
  const obj = await getObject(env, "av/" + hex);
  if (!obj) return json({ error: "not found" }, 404);
  const headers = new Headers();
  const ct = (obj.httpMetadata && obj.httpMetadata.contentType) || "application/octet-stream";
  headers.set("Content-Type", ct);
  headers.set("Content-Disposition", "inline");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  for (const [k, v] of Object.entries(corsHeaders())) headers.set(k, v);
  return new Response(obj.body, { status: 200, headers });
}

function formHasFields(form) {
  if (!form) return false;
  try {
    const first = form.keys().next();
    return first && first.done === false;
  } catch {
    return true;
  }
}

async function assetFromPublic(env, request, name, contentType) {
  if (!env.ASSETS) return json({ error: "assets binding missing" }, 500);
  const assetUrl = new URL("/" + name, request.url);
  const res = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET" }));
  if (!res.ok) return json({ error: "asset not hosted", asset: name, status: res.status }, 404);
  const headers = new Headers();
  headers.set("Content-Type", contentType);
  headers.set("Cache-Control", ASSET_CACHE_CONTROL);
  const len = res.headers.get("Content-Length");
  if (len) headers.set("Content-Length", len);
  for (const [k, v] of Object.entries(corsHeaders())) headers.set(k, v);
  return new Response(res.body, { status: 200, headers });
}

/** D1 row, or the packed-index card when the shelf catalog has the id. */
export async function loadHostedRecordRow(env, recordId) {
  const id = decodeURIComponent(String(recordId || "").trim());
  if (!id) return null;
  let row = null;
  let quota = null;
  try { row = await getRecordRow(env, id); } catch (e) { row = null; if (isQuotaError(e) || isTransientOverload(e)) quota = e; }
  if (row && row.record_id) return row;
  try {
    const ctx = await loadRecordMachineContext(env, id);
    if (ctx && ctx.row && ctx.row.record_id) return ctx.row;
  } catch (e) { if (isQuotaError(e) || isTransientOverload(e)) quota = quota || e; /* packed catalog */ }
  // D1 throttled and no packed card: 503 + Retry-After, not a false 404.
  if (quota) rethrowIfQuota(quota, "loadHostedRecordRow");
  return null;
}

/** Record-page reads that do not depend on each other. They run in one round. */
export async function loadRecordPageParts(env, row) {
  const id = row && row.record_id;
  const declared = Number(row && row.byte_size) || 0;
  const kindGuess = readerKind({
    contentType: row && row.content_type,
    filename: row && row.filename,
    body: row && (row.body || row.snippet) || "",
  });
  const wantBytes = readerWantsBytes(kindGuess) && declared <= READER_FILE_CAP;
  const [packed, loaded, counts, events, extra, derived, fileBytes] = await Promise.all([
    readPackedIndex(env).catch(() => null),
    loadReaderText(env, row),
    readPaperCounts(env, id),
    recordEvents(env, id),
    loadRecordReview(env, row),
    listDerivedArtifacts(env, id).catch(() => []),
    wantBytes ? loadServedFileBytes(env, row).catch(() => null) : Promise.resolve(null),
  ]);
  return { packed, loaded, counts, events, extra, derived: derived || [], fileBytes, wantBytes, declared };
}

async function servePaperPage(request, env, ctx, signed, row, { permalink = "", pageNum = 1, path = "" } = {}) {
  const pageHtml = (pageBody, extra) => html(pageBody, extra || {});
  if (!row) {
    return pageHtml(page("Not found", recordBody({ row: null, events: [] }), { signed, path: path || "/record", kind: "record" }), { status: 404 });
  }
  const parts = await loadRecordPageParts(env, row);
  let catalog = [];
  try { catalog = stampPermalinks((parts.packed && parts.packed.records) || []); } catch { catalog = []; }
  const mine = catalog.find((item) => item.record_id === row.record_id);
  const link = (mine && mine.permalink) || permalink || ("/record/" + row.record_id);
  const loaded = parts.loaded;
  const previewKind = readerKind({
    contentType: loaded.contentType || row.content_type,
    filename: row.filename,
    body: loaded.text,
  });
  let fileBytes = parts.fileBytes;
  let fileSkip = "";
  if (readerWantsBytes(previewKind)) {
    if (parts.declared > READER_FILE_CAP) {
      fileSkip = oversizeReaderReason(parts.declared);
      fileBytes = null;
    } else if (!parts.wantBytes) {
      try { fileBytes = await loadServedFileBytes(env, row); } catch { fileBytes = null; }
    }
    if (fileBytes && fileBytes.byteLength > READER_FILE_CAP) {
      fileSkip = oversizeReaderReason(fileBytes.byteLength);
      fileBytes = null;
    } else if (!fileBytes && parts.declared <= READER_FILE_CAP) {
      fileSkip = "The stored file could not be read, so the reader did not paint it. Download stays below.";
    }
  } else {
    fileBytes = null;
  }
  let pdfState;
  if (previewKind === "pdf" && String(row.object_key || "").trim()) {
    if (parts.declared > READER_FILE_CAP) pdfState = "oversize";
    else {
      try {
        const got = await loadServedFileBytes(env, row);
        if (!got || !got.byteLength) pdfState = "unread";
        else if (got.byteLength > READER_FILE_CAP) pdfState = "oversize";
        else pdfState = got;
      } catch {
        pdfState = "unread";
      }
    }
  }
  const counts = parts.counts;
  const asked = Math.max(Number(pageNum) || 1, 1);
  const events = parts.events;
  const extra = parts.extra;
  const derived = parts.derived;
  const rendered = page(row.title || "Record", recordBody({
    row: { ...row, body: loaded.text, content_type: loaded.contentType || row.content_type },
    events,
    signed,
    derived,
    ...extra,
    counts,
    permalink: link,
    catalog,
    page: asked,
    truncated: loaded.truncated,
    fileBytes,
    fileSkip,
    pdfState,
  }), {
    signed,
    path: link,
    kind: "record",
    description: recordDescription(row),
    work: {
      title: row.title,
      author: row.author,
      library: row.library,
      record_id: row.record_id,
      datePublished: row.created_utc,
      dateCreated: row.created_utc,
      dateModified: row.created_utc,
      subjects: row.subjects,
      keywords: row.keywords,
      domain: row.domain,
      content_sha256: row.content_sha256,
      content: String(loaded.text || row.snippet || row.body || "").replace(/\s+/g, " ").trim().slice(0, 400),
    },
  });
  const missingPage = rendered.includes("data-page-state=\"missing\"");
  if (request.method === "GET" && !isSeoBot(request) && !missingPage) {
    const job = bumpPaperCount(env, row.record_id, "views", request).catch(() => null);
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(job);
    else await job;
  }
  return pageHtml(rendered, {
    status: missingPage ? 404 : 200,
    headers: { Link: recordMachineLinkHeader(row.record_id, "html", link) },
  });
}

export async function handleHosted(request, url, env, ctx, signed, stats) {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method;
  const head = method === "HEAD";
  const read = method === "GET" || head;
  const pageHtml = (pageBody, extra) =>
    html(pageBody, Object.assign({ cacheControl: signed ? "private, no-store" : HTML_CACHE_CONTROL }, extra, { head }));
  // /map is a shell. Cold ensureSchema (sequential D1 DDL) plus gazetteer,
  // event, and historical counts were the multi-second TTFB. Pins hydrate
  // from GET /api/events. Historical polygons and unresolved names stay lazy.
  const staticPriority = path === "/software" || path === DOORS_PATH || path === ABOUT_PATH || path === AZIEL_HANDLES_PATH || path === WHO_PATH || path === "/how-its-scored" || path === "/map" || isHelpPath(path);
  if (!staticPriority) {
    // Schema exists in production. A D1 quota/overload on these DDL checks must not take down
    // pages that can still answer from the packed snapshot (/tree, /record from packed cards).
    try { await ensureSchema(env); } catch (e) { if (!isQuotaError(e) && !isTransientOverload(e)) throw e; }
  }

  if (read && parseRecordMetadataPath(path)) {
    return serveRecordMetadata(env, path);
  }
  if (read && parseRecordMachinePath(path)) {
    return serveRecordMachine(env, path);
  }

  if ((path === "/assets/world_110m.geojson" || path === "/world_110m.geojson") && read) {
    return assetFromPublic(env, request, "world_110m.geojson", "application/geo+json");
  }
  if ((path === "/assets/ocr_selftest.png" || path === "/ocr_selftest.png") && read) {
    return assetFromPublic(env, request, "ocr_selftest.png", "image/png");
  }
  if ((path === "/sigil.png" || path === "/assets/sigil.png") && read) {
    return assetFromPublic(env, request, "sigil.png", "image/png");
  }
  if ((path === "/jeeves-kat-williams.gif" || path === "/assets/jeeves-kat-williams.gif") && read) {
    return assetFromPublic(env, request, "jeeves-kat-williams.gif", "image/gif");
  }
  const spectralSample = path.match(/^\/(?:assets\/)?spectral-samples\/([a-z0-9-]+)\.png$/);
  if (spectralSample && read) {
    return assetFromPublic(env, request, "spectral-samples/" + spectralSample[1] + ".png", "image/png");
  }
  const avMatch = path.match(/^\/media\/([0-9a-fA-F]{64})$/);
  if (avMatch && read) {
    return serveAvMedia(env, avMatch[1]);
  }

  if (path === "/api/gazetteer" && read) {
    const q = (url.searchParams.get("q") || "").trim();
    const rows = q ? await lookupPlaces(env, q, 20) : [];
    const exactNorm = q.toLowerCase();
    const exact = rows.filter((r) => String(r.alias_norm || "").toLowerCase() === exactNorm || String(r.name || "").toLowerCase() === exactNorm || String(r.asciiname || "").toLowerCase() === exactNorm);
    const ids = new Set(exact.map((r) => r.geonameid));
    return json({ ok: true, q, matches: rows, ambiguous: ids.size !== 1, pin: ids.size === 1 ? exact[0] : null, attribution: "GeoNames CC BY 4.0 https://www.geonames.org/" });
  }
  if (path === "/api/origins" && read) {
    // CITED-ORIGIN-1.0: bounded page of records (by record_id cursor), origin from the document text only. Read-only.
    const { citedOriginForRecord, ORIGIN_SPEC } = await import("./cited-origin.js");
    const { derivedTextForRecord } = await import("./geo.js");
    const after = String(url.searchParams.get("after") || "");
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 10, 1), 20);
    const rows = (await env.DB.prepare("SELECT record_id, title, substr(body,1,12000) AS body, library FROM records WHERE record_id > ? ORDER BY record_id LIMIT ?").bind(after, limit).all()).results || [];
    const origins = [];
    const none = [];
    for (const row of rows) {
      const derived = await derivedTextForRecord(env, row.record_id, { loadObjects: false });
      const out = await citedOriginForRecord(env, row, [row.body || "", derived].join("\n\n"));
      if (out.origin === null) none.push(out); else origins.push(out);
    }
    return json({
      ok: true,
      spec: ORIGIN_SPEC,
      basis: "Document text only (dateline, place written, author-stated location, cited place of origin). Never the uploader.",
      origins,
      no_origin: none,
      scanned: rows.length,
      next_after: rows.length ? rows[rows.length - 1].record_id : after,
      done: rows.length < limit,
      colors: { "library-aziel-report": "pink", "corpus-report": "darkgreen" },
    });
  }
  if (path === "/api/events" && read) {
    const includeRetracted = url.searchParams.get("include_retracted") === "1";
    const events = await listEvents(env, { includeRetracted });
    return json({
      ok: true,
      events,
      pin_quality: {
        spec: PIN_QUALITY_SPEC,
        rule: "A pin needs a gazetteer-resolved place name; bare coordinate pairs near 0,0, with an exact 0, or in whole degrees are not places. One pin per document per date and place. Retracted pins are hidden; ?include_retracted=1 lists them with retracted and retract_reason. Stored rows are not deleted.",
        include_retracted: includeRetracted,
        retracted: includeRetracted ? events.filter((e) => e.retracted).length : undefined,
      },
      law: "adaptive learning via hashchain lattice for recollection and reasoning",
      possibility_note: "HEURISTIC over lattice time×geo pins.",
      map4d: { spec: "4DM-WP-1.0", cite: "https://github.com/AzielEliab/4dmap" },
    });
  }
  if (path === "/api/historical" && read) {
    const date = url.searchParams.get("date") || url.searchParams.get("year") || "";
    return json(await historicalGeojson(env, date));
  }
  if (path === "/api/unresolved" && read) {
    let unresolved = [];
    try { unresolved = await unresolvedPlaceMentions(env); } catch { unresolved = []; }
    return json({
      ok: true,
      unresolved,
      sample: true,
      note: "Sample of recent records only, not a full-corpus scan. Names stay unpinned until one gazetteer place matches. Undated events stay undated.",
    });
  }
  if (path === "/api/map-event" && method === "POST") {
    if (!signed) return json({ error: "login required" }, 401);
    const form = await request.formData();
    try {
      const id = await addManualEvent(env, {
        intake: intakeMeta(request, "map-event"),
        signed,
        date: form.get("date"),
        place: form.get("place"),
        lat: form.get("lat"),
        lon: form.get("lon"),
        title: form.get("title"),
        record_id: form.get("record_id"),
      });
      if ((request.headers.get("Accept") || "").includes("json")) return json({ ok: true, event_id: id });
      return new Response(null, { status: 303, headers: { Location: "/map" } });
    } catch (err) {
      if (isIntakeRefusal(err)) return json(intakeRefusalBody(err), err.status || 422);
      return json({ error: err && err.message ? err.message : "event failed" }, err && err.status ? err.status : 400);
    }
  }
  if (path === "/gazetteer-reindex" && method === "POST") {
    if (!isOperator(signed)) return json({ error: "operator required" }, 403);
    const result = await reindexGeography(env);
    return new Response(null, { status: 303, headers: { Location: "/map?reindex=" + result.events_created } });
  }
  if (path === "/historical-import" && method === "POST") {
    if (!signed) return json({ error: "login required" }, 401);
    const form = await request.formData();
    const file = asFile(form.get("layer") || form.get("file"));
    if (!file) {
      const st = await historicalStatus(env);
      const layers = await historicalLayers(env);
      return pageHtml(page("Historical Geography", historicalBody({ status: st, layers, signed, error: "A layer file is required." }), { signed, path: "/historical" }), { status: 400 });
    }
    try {
      // Media floor: kits are opened and every entry is sniffed before import.
      await screenIntake(env, { ...intakeMeta(request, "historical-import"), signed, operator: isOperator(signed), file, expect: "package" });
      await importHistorical(env, { filename: file.name, bytes: await file.arrayBuffer() });
    } catch (err) {
      const st = await historicalStatus(env);
      const layers = await historicalLayers(env);
      return pageHtml(page("Historical Geography", historicalBody({ status: st, layers, signed, error: err && err.message ? err.message : "import failed" }), { signed, path: "/historical" }), { status: err && err.status ? err.status : 400 });
    }
    return new Response(null, { status: 303, headers: { Location: "/historical" } });
  }
  if (path === "/ocr" && read) {
    return pageHtml(page("OCR", ocrPageBody({ aiReady: aiBound(env), signed, operator: isOperator(signed) }), { signed, path: "/ocr", scripts: intelScripts(), kind: "ocr" }));
  }
  if (path === "/transcribe" && method === "POST") {
    let form;
    try { form = await request.formData(); } catch {
      return json({ error: "multipart form required" }, 400);
    }
    if (!formHasFields(form)) return json({ error: "empty form" }, 400);
    if (!whisperBound(env)) return json({ error: "Workers AI not bound — Whisper is not available on this Worker." }, 503);
    const file = asFile(form.get("file") || form.get("media") || form.get("audio") || form.get("video"));
    if (!file) return json({ error: "audio or video file required" }, 400);
    // Media floor (CORPUS-INTAKE-SAFETY-1.0): audio and video are refused at this door
    // before Whisper, R2 or the lattice ledger see a byte. Receipt = hashes + code.
    let transcribePass = null;
    try {
      transcribePass = await screenIntake(env, { ...intakeMeta(request, "transcribe"), signed, operator: isOperator(signed), file });
    } catch (err) {
      if (err && err.intake_refused) return json(intakeRefusalBody(err), err.status || 415);
      throw err;
    }
    if (file.size > MEDIA_MAX_BYTES) return json({ error: "file too large for hosted Whisper", max_bytes: MEDIA_MAX_BYTES }, 413);
    const name = safeFilename(file.name);
    const mime = guessMediaMime(name, file.type);
    if (!isAudioOrVideo(mime, name)) {
      return json({ error: "unsupported type — send audio/* or video/* (wav, mp3, flac, ogg, m4a, webm, mp4)", accept: "audio/*,video/*" }, 415);
    }
    const raw = await file.arrayBuffer();
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    const sha = sha256hex(bytes);
    const whisper = await transcribeFile(env, bytes, mime, name);
    const vibe = await vibeDetermination(bytes, mime, name);
    const safety = combineSafety(
      safetyScanText([whisper.text || "", name].join("\n"), { filename: name, mime }),
      safetyFromVibe(vibe)
    );
    const wantUpload = truthy(form.get("upload") || form.get("upload_library") || form.get("save"));
    let mediaUrl = null;
    let storageError = null;
    if (!safety.blocked) {
      try {
        const key = "av/" + sha;
        if (!(await objectExists(env, key))) {
          await putObject(env, key, bytes, mime || "application/octet-stream");
        }
        mediaUrl = "/media/" + sha;
      } catch (err) {
        if (err && err.status === 409) mediaUrl = "/media/" + sha;
        else storageError = err && err.message ? err.message : String(err);
      }
    }
    const run = await persistMediaRun(env, {
      kind: "transcript+vibelock",
      action: safety.blocked ? LATTICE_AV_BLOCKED : LATTICE_TRANSCRIPT_VIBELOCK,
      filename: name,
      mime,
      bytes,
      text: safety.blocked ? "" : (whisper.text || ""),
      vibe: { ...vibe, safety, determination: "mandatory" },
      blocked: safety.blocked,
      stored: !safety.blocked && !!mediaUrl,
      error: safety.blocked ? "AV_BLOCKED" : (whisper.ok ? null : (whisper.error || whisper.missing)),
    });
    if (safety.blocked) {
      const blocked = blockedPublicPayload({
        reasons: safety.reasons,
        policy: safety.policy,
        run_id: run.run_id,
        receipt_url: run.receipt_url,
        ledger_url: run.ledger_url,
        vibe,
      });
      if (wantsHtml(request)) {
        return pageHtml(page("Blocked", blockedAvBody({ blocked }), { signed, path: "/transcribe" }), { status: AV_BLOCK_STATUS });
      }
      return json(blocked, AV_BLOCK_STATUS);
    }
    let ingest = null;
    let ingest_error = null;
    if (wantUpload) {
      if (!signed) {
        ingest_error = "Sign in to upload to the library. Signed-in non-operators write Corpus (Lamb Lens). Operator writes Aziel Library. Anonymous visitors cannot write.";
      } else if (!whisper.text) {
        ingest_error = "No transcript text to store. Library upload skipped.";
      } else {
        try {
          ingest = await ingestRecord(env, {
            // Same request as the pre-screen above: fully re-checked, counted once (one rate count).
            intake: { ...intakeMeta(request, "transcribe"), followup: transcribePass },
            signed,
            title: name || "Transcript",
            body: libraryNotes(whisper.text, run, vibe),
            domain: "transcript",
            keywords: "transcript,whisper,vibelock",
            file: bytesAsFile(bytes, name, mime),
          });
          await linkRunToRecord(env, run.run_id, ingest.id, LATTICE_TRANSCRIPT_VIBELOCK, {
            content_sha256: run.content_sha256,
            transcript_sha256: run.transcript_sha256,
          });
          run.record_id = ingest.id;
        } catch (err) {
          ingest_error = err && err.message ? err.message : String(err);
        }
      }
    }
    const body = publicRunPayload(run, {
      ok: whisper.ok,
      whisper: { model: whisper.model || null, video: !!whisper.video },
      vibe,
      ingest,
      ingest_error,
      message: whisper.message || storageError || null,
    });
    body.blocked = false;
    body.playable = !!mediaUrl;
    body.media_url = mediaUrl;
    body.media_sha256 = sha;
    body.ledger_action = LATTICE_TRANSCRIPT_VIBELOCK;
    body.vibe_determination = "mandatory";
    body.player = isVideoMedia(mime, name) ? "video" : "audio";
    if (wantsHtml(request)) {
      const loc = ingest ? "/record/" + ingest.id : "/receipt/" + run.run_id;
      return new Response(null, { status: 303, headers: { Location: loc } });
    }
    return json(body, whisper.ok ? 200 : 422);
  }
  if (path === "/ocr" && method === "POST") {
    const form = await request.formData();
    const file = asFile(form.get("file"));
    const lenses = normalizeLenses(form.getAll("lens"));
    const saveWanted = truthy(form.get("save") || form.get("upload") || form.get("upload_library"));
    const operator = isOperator(signed);
    const ocrPayload = { aiReady: aiBound(env), signed, operator };
    if (!file) {
      if (wantsHtml(request)) {
        return pageHtml(page("OCR", ocrPageBody({ ...ocrPayload, error: "A file is required." }), { signed, path: "/ocr", scripts: intelScripts(), kind: "ocr" }), { status: 400 });
      }
      return json({ error: "file required" }, 400);
    }
    if (saveWanted && !signed && !wantsHtml(request)) {
      return json({ error: "login required to upload to library" }, 401);
    }
    // Media floor: image input is refused before OCR, R2 or the ledger. PDFs pass only
    // when they carry no embedded image. OCR on images returns with the scan gate.
    let ocrPass = null;
    try {
      ocrPass = await screenIntake(env, { ...intakeMeta(request, "ocr"), signed, operator, file, title: file.name || "" });
    } catch (err) {
      if (!(err && err.intake_refused)) throw err;
      if (wantsHtml(request)) {
        return pageHtml(page("OCR", ocrPageBody({ ...ocrPayload, error: "Refused at intake (" + err.code + "). Images and video are not accepted; nothing was stored." }), { signed, path: "/ocr", scripts: intelScripts(), kind: "ocr" }), { status: err.status || 415 });
      }
      return json(intakeRefusalBody(err), err.status || 415);
    }
    const result = await ocrFile(env, file, { lenses });
    let record = null;
    if (saveWanted && signed && result.text) {
      const original = result.originalBytes || result.bytes;
      const upload = original
        ? bytesAsFile(original, file.name || result.filename || "ocr-scan.png", file.type || result.contentType)
        : file;
      try {
        record = await ingestRecord(env, {
          // Same request as the OCR pre-screen: fully re-checked, counted once, no self-duplicate.
          intake: { ...intakeMeta(request, "ocr"), followup: ocrPass },
          signed,
          title: file.name || "OCR extract",
          body: result.text,
          domain: "ocr",
          subjects: lenses.join(", "),
          keywords: lenses.length ? "ocr, spectral" : "ocr",
          file: upload,
          skipOcrHint: true,
        });
      } catch (err) {
        // A refusal is final: one gate pass, one receipt. Only a non-intake failure
        // (e.g. storage) retries text-only.
        if (isIntakeRefusal(err)) {
          if (wantsHtml(request)) {
            return pageHtml(page("OCR", ocrPageBody({ ...ocrPayload, error: "Refused at intake (" + err.code + "). Nothing was stored or chained." }), { signed, path: "/ocr", scripts: intelScripts(), kind: "ocr" }), { status: err.status || 422 });
          }
          return json(intakeRefusalBody(err), err.status || 422);
        }
        record = await ingestRecord(env, {
          // Same request as the OCR pre-screen: fully re-checked, counted once, no self-duplicate.
          intake: { ...intakeMeta(request, "ocr"), followup: ocrPass },
          signed,
          title: file.name || "OCR extract",
          body: result.text,
          domain: "ocr",
          subjects: lenses.join(", "),
          keywords: lenses.length ? "ocr, spectral" : "ocr",
          file: null,
          skipOcrHint: true,
        });
      }
      try { await recordOcrTextArtifact(env, record.id, result.text, { lenses }); } catch { /* derived */ }
      if (result.enhancedBytes) {
        try { await recordSpectralOverlayArtifact(env, record.id, result.enhancedBytes, { lenses, plan: result.overlay && result.overlay.plan }); } catch { /* overlay */ }
      }
      try { await extractEventsForRecord(env, record.id); } catch { /* events */ }
    }
    let run = null;
    try {
      run = await persistOcrRun(env, {
        bytes: result.originalBytes || result.bytes,
        text: result.text || "",
        filename: file.name || result.filename,
        mime: file.type || result.contentType,
        recordId: record && record.id,
        error: result.ok ? null : (result.message || result.missing || result.error),
      });
    } catch { run = null; }
    const saveNote = saveWanted && !signed ? "Sign in to save extracted text into the library." : null;
    if (wantsHtml(request)) {
      if (record) return new Response(null, { status: 303, headers: { Location: "/record/" + record.id } });
      return pageHtml(page("OCR", ocrPageBody({
        ...ocrPayload,
        error: saveNote,
        result: { ...result, record_id: null, lenses, run_id: run && run.run_id, receipt_url: run && run.receipt_url },
      }), { signed, path: "/ocr", scripts: intelScripts(), kind: "ocr" }));
    }
    const triad = record && record.review && record.review.triad
      ? { combined: record.review.triad.combined, display: record.review.triad.display, ready: record.review.triad.ready }
      : null;
    return json({
      ok: !!result.ok,
      text: result.text || "",
      engine: result.engine || result.model || null,
      missing: result.missing || null,
      message: result.message || saveNote || null,
      kind: (run && run.kind) || result.kind,
      run_id: run && run.run_id,
      receipt_url: run && run.receipt_url,
      ledger_url: run && run.ledger_url,
      lattice_tip: run && run.lattice_tip,
      lenses,
      overlay: result.overlay ? { ok: !!result.overlay.ok, plan: result.overlay.plan, advisory: result.overlay.advisory, note: result.overlay.note } : null,
      record_id: record && record.id,
      library: record && record.library,
      triad,
      content_sha256: record && record.content_sha256,
      download: record ? "/file/" + record.id : null,
      download_hash: record && record.content_sha256 ? "/download?hash=" + record.content_sha256 : null,
    });
  }
  if (path === "/ocr-selftest" && method === "POST") {
    if (!isOperator(signed)) return json({ error: "operator required" }, 403);
    await ocrSelftest(env, request);
    return new Response(null, { status: 303, headers: { Location: FORENSICS_PATH } });
  }
  if (path === "/ocr-reprocess" && method === "POST") {
    if (!isOperator(signed)) return json({ error: "operator required" }, 403);
    await reprocessPendingOcr(env, signed);
    return new Response(null, { status: 303, headers: { Location: FORENSICS_PATH } });
  }
  if (path === "/install-package" && method === "POST") {
    if (!signed) return json({ error: "login required" }, 401);
    const form = await request.formData();
    try {
      const pkg = asFile(form.get("package") || form.get("file"));
      // Media floor: packages are opened and every entry is sniffed before install.
      if (pkg) await screenIntake(env, { ...intakeMeta(request, "install-package"), signed, operator: isOperator(signed), file: pkg, expect: "package" });
      await installPackage(env, { signed, file: pkg });
    } catch (err) {
      const packages = await listPackages(env);
      return pageHtml(page("Forensics", intelligenceBody({ packages, aiReady: aiBound(env), lastTest: await lastOcrSelftest(env), pending: await pendingOcrCount(env), signed, operator: isOperator(signed), error: err && err.message ? err.message : "install failed" }), { signed, path: FORENSICS_PATH, scripts: intelScripts() }), { status: err && err.status ? err.status : 400 });
    }
    return new Response(null, { status: 303, headers: { Location: FORENSICS_PATH } });
  }
  if (path === "/tree" && read) {
    // No gazetteer seeding here: the tree does not read places, and an unfinished seed
    // re-ran seedAll (thousands of city rows: CPU + D1 writes) in waitUntil on every GET /tree.
    if (head) return pageHtml("");
    const crawler = !signed && isCrawlerRequest(request);
    const treePage = (tree) => page("Corpus Tree", treeBody(tree), { signed, path: "/tree", kind: "tree" });
    const fromSnapshot = async () => {
      const packed = await readPackedIndex(env);
      // Missing or zero-record index is unavailable, never an empty tree.
      const records = snapshotRecords(packed);
      return { html: treePage(treeFromRows(sortTreeRows(records))), asOf: packed.ts, empty: false };
    };
    const fromD1 = async () => {
      const tree = await corpusTree(env);
      const empty = (!tree.libraries || tree.libraries.size === 0) && (!tree.standalone || tree.standalone.length === 0);
      return { html: treePage(tree), empty };
    };
    // Crawlers get the packed snapshot (no D1). People get the live D1 tree.
    const renderTree = () => (crawler ? fromSnapshot() : fromD1());
    const treeCacheUrl = HTML_CACHE_PREFIX + "/tree";
    // Never cache or last-good-write an empty render.
    const store = (r) => (!r || r.empty || !r.html) ? Promise.resolve(null) : Promise.all([
      cachePutText(treeCacheUrl, r.html, undefined, { cacheControl: SHELF_EDGE_CACHE_CONTROL }),
      cachePutText(lastGoodUrl(treeCacheUrl), r.html, undefined, { cacheControl: LASTGOOD_CACHE_CONTROL }),
    ]).catch(() => null);
    if (!signed) {
      // Edge-cached HTML, re-rendered at most once per SHELF_REVALIDATE_MS (CPU 1102, D1 reads).
      const aged = await cacheMatchTextAged(treeCacheUrl);
      if (aged && aged.text) {
        if (needsRevalidate(aged, SHELF_REVALIDATE_MS) && ctx && typeof ctx.waitUntil === "function") {
          ctx.waitUntil(renderTree().then(store).catch(() => null));
        }
        return pageHtml(aged.text);
      }
    }
    let rendered;
    try {
      rendered = await renderTree();
    } catch (err) {
      if (!isQuotaError(err) && !isTransientOverload(err)) throw err;
      const cause = isQuotaError(err) ? "daily" : "outage";
      if (!isSnapshotUnavailable(err)) {
        try {
          const snap = await fromSnapshot();
          return html(injectNotice(snap.html, staleNoticeHtml({ asOf: snap.asOf, source: "snapshot", cause })), { cacheControl: "no-store", headers: { "X-Aziel-Stale": "snapshot; cause=" + cause + "; as-of=" + (snap.asOf || "") } });
        } catch { /* KV refused or snapshot missing/empty */ }
      }
      const saved = await cacheMatchTextAged(lastGoodUrl(treeCacheUrl));
      if (saved && saved.text) {
        const asOf = Number.isFinite(saved.ageMs) ? new Date(Date.now() - saved.ageMs).toISOString() : "";
        return html(injectNotice(saved.text, staleNoticeHtml({ asOf, source: "lastgood", cause })), { cacheControl: "no-store", headers: { "X-Aziel-Stale": "lastgood; cause=" + cause + "; as-of=" + asOf } });
      }
      throw err;
    }
    if (!signed) {
      const put = store(rendered);
      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(put);
      else await put;
    }
    return pageHtml(rendered.html);
  }
  if (path === "/constellation" && read) {
    if (head) return pageHtml("");
    const crawler = !signed && isCrawlerRequest(request);
    const boardPage = (rows) => page("Constellation", constellationBody(buildConstellation(sortTreeRows(rows))), { signed, path: "/constellation", scripts: ["/constellation-client.js?v=1"], kind: "constellation" });
    const fromSnapshot = async () => {
      const packed = await readPackedIndex(env);
      const records = snapshotRecords(packed);
      return { html: boardPage(records), asOf: packed.ts, empty: false };
    };
    const fromD1 = async () => {
      const rows = await constellationRows(env);
      const empty = !rows.some((row) => row && (row.record_id || row.id));
      return { html: boardPage(rows), empty };
    };
    const renderBoard = () => (crawler ? fromSnapshot() : fromD1());
    const boardCacheUrl = HTML_CACHE_PREFIX + "/constellation";
    const store = (r) => (!r || r.empty || !r.html) ? Promise.resolve(null) : Promise.all([
      cachePutText(boardCacheUrl, r.html, undefined, { cacheControl: SHELF_EDGE_CACHE_CONTROL }),
      cachePutText(lastGoodUrl(boardCacheUrl), r.html, undefined, { cacheControl: LASTGOOD_CACHE_CONTROL }),
    ]).catch(() => null);
    if (!signed) {
      const aged = await cacheMatchTextAged(boardCacheUrl);
      if (aged && aged.text) {
        if (needsRevalidate(aged, SHELF_REVALIDATE_MS) && ctx && typeof ctx.waitUntil === "function") {
          ctx.waitUntil(renderBoard().then(store).catch(() => null));
        }
        return pageHtml(aged.text);
      }
    }
    let rendered;
    try {
      rendered = await renderBoard();
    } catch (err) {
      if (!isQuotaError(err) && !isTransientOverload(err)) throw err;
      const cause = isQuotaError(err) ? "daily" : "outage";
      if (!isSnapshotUnavailable(err)) {
        try {
          const snap = await fromSnapshot();
          return html(injectNotice(snap.html, staleNoticeHtml({ asOf: snap.asOf, source: "snapshot", cause })), { cacheControl: "no-store", headers: { "X-Aziel-Stale": "snapshot; cause=" + cause + "; as-of=" + (snap.asOf || "") } });
        } catch { /* KV refused or snapshot missing/empty */ }
      }
      const saved = await cacheMatchTextAged(lastGoodUrl(boardCacheUrl));
      if (saved && saved.text) {
        const asOf = Number.isFinite(saved.ageMs) ? new Date(Date.now() - saved.ageMs).toISOString() : "";
        return html(injectNotice(saved.text, staleNoticeHtml({ asOf, source: "lastgood", cause })), { cacheControl: "no-store", headers: { "X-Aziel-Stale": "lastgood; cause=" + cause + "; as-of=" + asOf } });
      }
      throw err;
    }
    if (!signed) {
      const put = store(rendered);
      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(put);
      else await put;
    }
    return pageHtml(rendered.html);
  }
  if (path === "/map" && read) {
    return pageHtml(page("Temporal Map", mapBody({ signed }), { signed, path: "/map", scripts: ["/map-pins.js?v=1", "/map-client.js?v=3"], kind: "map" }));
  }
  if (path === "/historical" && read) {
    const st = await historicalStatus(env);
    const layers = await historicalLayers(env);
    return pageHtml(page("Historical Geography", historicalBody({ status: st, layers, signed }), { signed, path: "/historical", kind: "historical" }));
  }
  if (path === "/gazetteer" && read) {
    const st = await gazetteerStatus(env, ctx);
    const q = (url.searchParams.get("q") || "").trim();
    const results = q ? await gazetteerSearch(env, q, 50) : [];
    return pageHtml(page("World Gazetteer", gazetteerBody({ status: st, q, results, signed }), { signed, path: "/gazetteer", kind: "gazetteer" }));
  }
  if (read) {
    const forensicsDest = forensicsRedirectFrom(path);
    if (forensicsDest) {
      return new Response(null, {
        status: 301,
        headers: {
          Location: forensicsDest + (url.search || ""),
          "Cache-Control": "public, s-maxage=86400",
          ...corsHeaders(),
        },
      });
    }
  }
  if (path === FORENSICS_PATH && read) {
    const packages = await listPackages(env);
    const lastTest = await lastOcrSelftest(env);
    const pending = await pendingOcrCount(env);
    return pageHtml(page("Forensics", intelligenceBody({ packages, aiReady: aiBound(env), lastTest, pending, signed, operator: isOperator(signed) }), { signed, path: FORENSICS_PATH, scripts: intelScripts(), kind: "forensics" }));
  }
  if (path === "/health" && read) {
    const health = await healthSnapshot(env, { views: stats && stats.views, downloads: stats && stats.downloads });
    return pageHtml(page("Health", healthBody({ health }), { signed, path: "/health", kind: "health" }));
  }
  const recpt = path.match(/^\/(?:receipt|ledger)\/([^/]+)$/);
  if (recpt && read) {
    const id = decodeURIComponent(recpt[1]);
    const doc = await receiptForAny(env, id);
    if (!doc) return json({ error: "not found" }, 404);
    if (wantsHtml(request)) {
      return pageHtml(page("Receipt " + id, receiptBody({ receipt: doc }), { signed, path: "/receipt/" + id }));
    }
    return json(doc);
  }
  if (path === "/verify" && read) {

    const report = await verifyHosted(env, request);
    return pageHtml(page("Verify", verifyBody({ report }), { signed, path: "/verify", kind: "verify" }));
  }
  if (read) {
    const jump = paperJumpTarget(path, url.searchParams.get("page"));
    if (jump && jump.invalid) {
      return pageHtml(page("Page", "<div class=\"card\"><h1>Page not opened</h1><p class=\"paper-page-error\" data-page-state=\"missing\">That page request is not a page number. Nothing was painted.</p></div>", { signed, path, kind: "record" }), { status: 400 });
    }
    if (jump && jump.redirect) {
      return new Response(null, {
        status: 302,
        headers: { Location: jump.redirect, "Cache-Control": "private, no-store", ...corsHeaders() },
      });
    }
  }
  const paperPath = parsePaperPermalink(path);
  if (paperPath && read && !paperPath.legacy) {
    let card = null;
    try {
      const packed = await readPackedIndex(env);
      const records = (packed && packed.records) || [];
      const hit = lookupPaperSlug(records, paperPath.shelf, paperPath.slug);
      if (hit && hit.alias) {
        const dest = paperAliasLocation(hit.row, paperPath.page);
        if (dest && dest !== path) {
          return new Response(null, {
            status: 301,
            headers: {
              Location: dest + (url.search || ""),
              "Cache-Control": "public, s-maxage=86400",
              ...corsHeaders(),
            },
          });
        }
      }
      card = hit && !hit.alias ? hit.row : findPaperBySlug(records, paperPath.shelf, paperPath.slug);
    } catch (e) { rethrowIfQuota(e, "paper-permalink"); card = null; }
    if (!card) return pageHtml(page("Not found", recordBody({ row: null, events: [] }), { signed, path, kind: "record" }), { status: 404 });
    const row = await loadHostedRecordRow(env, card.record_id);
    return servePaperPage(request, env, ctx, signed, row, { permalink: card.permalink, pageNum: paperPath.page, path });
  }
  const recMatch = path.match(/^\/record\/([^/]+)(?:\/p\/(\d+))?$/);
  if (recMatch && read && !parseRecordMetadataPath(path) && !parseRecordMachinePath(path)) {
    const row = await loadHostedRecordRow(env, decodeURIComponent(recMatch[1]));
    return servePaperPage(request, env, ctx, signed, row, { pageNum: recMatch[2] ? Number(recMatch[2]) : 1, path });
  }
  const derMatch = path.match(/^\/derived\/([^/]+)$/);
  if (derMatch && read) {
    return serveDerived(env, decodeURIComponent(derMatch[1]));
  }
  const peerMatch = path.match(/^\/record\/([^/]+)\/peer$/);
  if (peerMatch && method === "POST") {
    if (!signed) return json({ error: "login required" }, 401);
    const recordId = decodeURIComponent(peerMatch[1]);
    const form = await request.formData();
    try {
      await addPeerReview(env, {
        intake: intakeMeta(request, "peer-review"),
        recordId,
        stance: form.get("stance"),
        body: form.get("body") || form.get("note"),
        signed,
      });
    } catch (err) {
      if (isIntakeRefusal(err)) return json(intakeRefusalBody(err), err.status || 422);
      return json({ error: err && err.message ? err.message : "review failed" }, err && err.status ? err.status : 400);
    }
    if ((request.headers.get("Accept") || "").includes("json")) return json({ ok: true, record_id: recordId });
    return new Response(null, { status: 303, headers: { Location: "/record/" + encodeURIComponent(recordId) } });
  }
  if (path === "/pattern" && read) {
    const clusters = await patternClusters(env);
    return pageHtml(page("Pattern", patternBody(clusters), { signed, path: "/pattern", kind: "pattern" }));
  }
  if (path === DOORS_PATH && read) {
    const accept = String(request.headers.get("accept") || "");
    const wantsJson = url.searchParams.get("format") === "json" || (!accept.includes("text/html") && accept.includes("application/json"));
    if (wantsJson) {
      const res = json(livePublicDoorsDoc());
      if (head) return new Response(null, { status: 200, headers: res.headers });
      return res;
    }
    return pageHtml(page("Ecosystem / Doors", doorsBody(), { signed, path: DOORS_PATH, kind: "doors" }), { cacheControl: signed ? "private, no-store" : SEO_CACHE_CONTROL });
  }
  if (path === "/software" && read) {
    const bot = isSeoBot(request);
    const cacheControl = signed ? "private, no-store" : SOFTWARE_HTML_CACHE_CONTROL;
    if (head) return html("", { cacheControl, head: true });
    const render = async (opts) => {
      const catalog = await loadSoftwareCatalog(env, stats, Object.assign({
        requireCountPills: !bot,
      }, opts));
      return page("Software", softwareBody(catalog), { signed, path: "/software", kind: "software", runtimeVersion: catalog.catalogVersion });
    };
    const cacheUrl = htmlCacheUrl(request) + (bot ? ":bot-pills-ssot2" : ":full-pills-ssot2");
    if (!signed) {
      const aged = await cacheMatchTextAged(cacheUrl);
      const cached = aged && aged.text;
      if (cached) {
        // Re-render at most once per HTML_REVALIDATE_MS, not on every hit (CPU limit 1102).
        if (needsRevalidate(aged) && ctx && typeof ctx.waitUntil === "function") {
          ctx.waitUntil((async () => {
            try {
              const fresh = await render({
                light: bot,
                preferCache: false,
                skipEnrich: bot,
                timeoutMs: bot ? SOFTWARE_HTML_TIMEOUT_MS : 4000,
                requireCountPills: !bot,
              });
              await cachePutText(cacheUrl, fresh, undefined, { cacheControl });
            } catch { /* refresh optional */ }
          })());
        }
        return html(streamLcpHtml(cached), { cacheControl });
      }
    }
    const body = await render({
      light: true,
      preferCache: true,
      skipEnrich: true,
      timeoutMs: SOFTWARE_HTML_TIMEOUT_MS,
      requireCountPills: !bot,
    });
    if (!signed) {
      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil((async () => {
          try {
            if (bot) {
              await cachePutText(cacheUrl, body, undefined, { cacheControl });
              return;
            }
            const full = await render({
              light: false,
              preferCache: false,
              timeoutMs: 4000,
              requireCountPills: true,
            });
            await cachePutText(cacheUrl, full, undefined, { cacheControl });
          } catch { /* packed cache is enough for TTFB */ }
        })());
      } else if (bot) {
        await cachePutText(cacheUrl, body, undefined, { cacheControl });
      }
    }
    return html(streamLcpHtml(body), { cacheControl });
  }
  if (path === "/how-its-scored" && read) {
    return pageHtml(page("How it's scored", howItsScoredBody(), { signed, path: "/how-its-scored", kind: "scored" }));
  }
  if (read) {
    const handlesDest = handlesRedirectFrom(path);
    if (handlesDest) {
      return new Response(null, {
        status: 301,
        headers: {
          Location: handlesDest + (url.search || ""),
          "Cache-Control": "public, s-maxage=86400",
          ...corsHeaders(),
        },
      });
    }
  }
  if (path === AZIEL_HANDLES_PATH && read) {
    const accept = String(request.headers.get("accept") || "");
    const wantsJson = url.searchParams.get("format") === "json" || (!accept.includes("text/html") && accept.includes("application/json"));
    if (wantsJson) {
      const res = json(azielHandlesDoc());
      if (head) return new Response(null, { status: 200, headers: res.headers });
      return res;
    }
    return pageHtml(page("Aziel", azielHandlesBody(), { signed, path: AZIEL_HANDLES_PATH, kind: "handles" }), { cacheControl: signed ? "private, no-store" : SEO_CACHE_CONTROL });
  }
  if (read) {
    const aboutDest = aboutRedirectFrom(path);
    if (aboutDest) {
      return new Response(null, {
        status: 301,
        headers: {
          Location: aboutDest + (url.search || ""),
          "Cache-Control": "public, s-maxage=86400",
          ...corsHeaders(),
        },
      });
    }
  }
  if (path === ABOUT_PATH && read) {
    return pageHtml(page(ABOUT_NAV_LABEL, aboutBody(), { signed, path: ABOUT_PATH, kind: "about" }), { cacheControl: signed ? "private, no-store" : SEO_CACHE_CONTROL });
  }
  if (path === WHO_PATH && read) {
    return pageHtml(page("Who is Aziel Eliab", whoBody(), { signed, path: WHO_PATH, kind: "who", donateStrip: false }), { cacheControl: signed ? "private, no-store" : SEO_CACHE_CONTROL });
  }
  return null;
}

