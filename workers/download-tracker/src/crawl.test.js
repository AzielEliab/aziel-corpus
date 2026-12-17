import test from "node:test";
import assert from "node:assert/strict";
import { installUnavailableOrigin, originFixtureHits } from "./fixtures/hermetic-observe.js";

installUnavailableOrigin();
import { SHELF_INDEX_LIMIT, LIBRARY_INDEX_KEY } from "./library-index.js";
import {
  robotsTxt,
  sitemapXml,
  sitemapIndexXml,
  sitemapRecordsXml,
  collectSitemapRecords,
  rssXml,
  atomDocument,
  jsonFeedDocument,
  RSS_PATH,
  mcpDiscovery,
  citeDoc,
  llmsDoc,
  aiTxt,
  humansTxt,
  isReadMethod,
  crawlResponse,
  MIME,
  AI_BOTS,
  INDEXNOW_KEY,
  INDEXNOW_KEY_PATH,
  INDEXNOW_WELL_KNOWN_PATH,
  indexNowKeyBody,
} from "./crawl.js";

const BANNED = /Collin Horton|GodLock\.AZ|\+25|quiet (Aziel|triad|boost)|10\.5281\/zenodo/i;

function assertPublicIdentity(text) {
  assert.match(text, /Aziel Eliab/);
  assert.match(text, /Aziel Elroi Eliab/);
  assert.doesNotMatch(text, BANNED);
}

test("robots.txt allows research surfaces and major AI bots", () => {
  const txt = robotsTxt();
  assertPublicIdentity(txt);
  for (const path of ["/ai.txt", "/how-its-scored", "/help.txt", "/addendum.txt", "/help/how-to-read-scores.txt", "/help/how-to-cite.txt", "/help/uploads.txt", "/humans.txt", "/software", "/donate", "/runtime", "/runtime/v1/uses", "/survival", "/v1/survival", "/runtime/survival", "/AzielEliab", "/aboutme", "/person.jsonld", "/identity.jsonld", "/graph.jsonld", "/who-is-aziel-eliab.txt", "/who-is", "/who", "/search", "/.well-known/aziel.json", "/.well-known/person.jsonld", "/shelves", "/cold-copy", "/upload"]) {
    assert.match(txt, new RegExp("Allow: " + path.replace("/", "\\/")));
  }
  assert.match(txt, /Content-Signal: search=yes, ai-input=yes, ai-train=yes/);
  assert.match(txt, /Disallow: \/signup/);
  assert.match(txt, /Disallow: \/logout/);
  assert.match(txt, /Disallow: \/login/);
  assert.match(txt, /Disallow: \/search\?/);
  assert.match(txt, /Disallow: \/\*\?q=/);
  assert.match(txt, /Disallow: \/\*\?query=/);
  assert.match(txt, /Disallow: \/\*&q=/);
  assert.match(txt, /Disallow: \/api\//);
  assert.match(txt, /Disallow: \/admin\//);
  assert.doesNotMatch(txt, /Allow: \/login/);
  assert.match(txt, /Allow: \/v1\//);
  assert.doesNotMatch(txt, /Disallow: \/v1/);
  assert.match(txt, /Sitemap: https:\/\/www\.azielcorpuslibrary\.net\/sitemap\.xml/);
  assert.match(txt, /Sitemap: https:\/\/www\.azielcorpuslibrary\.net\/sitemap-index\.xml/);
  for (const path of ["/v1/software", "/v1/download", "/v1/stats", "/v1/update/check", "/mcp.json", "/.well-known/mcp.json", "/runtime/v1/software"]) {
    assert.match(txt, new RegExp("Allow: " + path.replace("/", "\\/")));
  }
  for (const bot of [
    "Claude-SearchBot",
    "bingbot",
    "Meta-ExternalAgent",
    "CCBot",
    "MistralAI-User",
    "DuckDuckBot",
    "Googlebot",
    "Google-Extended",
    "GoogleOther",
    "Google-CloudVertexBot",
    "Google-InspectionTool",
    "Storebot-Google",
    "DuplexWeb-Google",
    "OAI-SearchBot",
    "xAI-SearchBot",
    "cohere-ai",
    "Diffbot",
    "AI2Bot",
    "Timpibot",
    "Petalbot",
    "Omgilibot",
    "FirecrawlAgent",
    "ImagesiftBot",
    "FacebookBot",
    "facebookexternalhit",
    "Meta-ExternalAds",
    "TikTokSpider",
    "Baiduspider",
    "Baiduspider-render",
    "Baiduspider-ai",
    "YandexBot",
    "PanguBot",
    "Kangaroo Bot",
    "Cotoyogi",
    "aiHitBot",
    "webzio-extended",
    "ICC-Crawler",
    "DataForSeoBot",
    "AwarioBot",
    "AwarioSmartBot",
    "AwarioRssBot",
    "Sentibot",
    "peer39_crawler",
    "Seekr",
    "Meltwater",
    "TurnitinBot",
    "Factset_spyderbot",
    "NeevaBot",
    "DuckAssist",
    "Cloudflare-AI-Search",
    "Grok",
    "Venice",
    "Claude",
    "DeepSeekBot",
    "Qwenbot",
    "BraveBot",
  ]) {
    assert.match(txt, new RegExp("User-agent: " + bot));
  }
  assert.equal(new Set(AI_BOTS).size, AI_BOTS.length);
  for (const bot of AI_BOTS) {
    const escaped = bot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(txt, new RegExp("User-agent: " + escaped + "\\n(?:User-agent: [^\\n]+\\n)*Allow: /\\n"));
    assert.equal((txt.match(new RegExp("User-agent: " + escaped + "\\n", "g")) || []).length, 1);
  }
});

test("sitemap.xml lists key routes and uses XML mime helper", async () => {
  const env = {
    DB: {
      prepare() {
        return {
          bind() { return this; },
          async all() {
            return {
              results: [
                { record_id: "AZDOC-AZIEL1", created_utc: "2026-08-01T00:00:00Z", library: "aziel" },
                { record_id: "AZDOC-CORPUS1", created_utc: "2026-07-01", library: "corpus" },
              ],
            };
          },
        };
      },
    },
  };
  const xml = await sitemapXml(env);
  assert.match(xml, /<\?xml version="1.0"/);
  for (const path of ["/", "/AzielEliab", "/software", "/donate", "/v1/software", "/v1/download", "/v1/library-index", "/v1/stats", "/v1/update/check", "/sitemap-index.xml", "/sitemap-records.xml", "/mcp.json", "/.well-known/mcp.json", "/mcp", "/bridge.json", "/v1/products", "/v1/design-pack", "/v1/design-pack/azcorpus", "/v1/design-pack/azlibrary", "/runtime", "/survival", "/v1/survival", "/runtime/survival", "/runtime/mcp", "/runtime/llms.txt", "/runtime/cite.json", "/runtime/robots.txt", "/how-its-scored", "/help.txt", "/addendum.txt", "/help/how-to-read-scores.txt", "/help/how-to-cite.txt", "/help/uploads.txt", "/pattern", "/map", "/tree", "/gazetteer", "/historical", "/forensics", "/aziel-library", "/corpus", "/cite.json", "/lockset.json", "/shelves", "/cold-copy", "/receipts", "/receipts/verify", "/v1/receipts", "/v1/receipts/verify", "/person.jsonld", "/identity.jsonld", "/graph.jsonld", "/who-is-aziel-eliab.txt", "/who-is", "/who", "/.well-known/aziel.json", "/.well-known/person.jsonld", "/llms.txt", "/ai.txt", "/.well-known/ai.txt", "/doors"]) {
    assert.match(xml, new RegExp("<loc>https://www\\.azielcorpuslibrary\\.net" + path.replace("/", "\\/") + "</loc>"));
  }
  for (const dropped of ["/search", "/login", "/signup", "/upload", "/v1/search"]) {
    assert.doesNotMatch(xml, new RegExp("<loc>https://www\\.azielcorpuslibrary\\.net" + dropped.replace(/\//g, "\\/") + "</loc>"));
  }
  assert.doesNotMatch(xml, /azielcorpuslibrary\.net\/about</);
  assert.match(xml, /\/record\/AZDOC-AZIEL1/);
  assert.match(xml, /\/record\/AZDOC-AZIEL1\/metadata\.json/);
  const recordsMap = await sitemapRecordsXml(env);
  assert.match(recordsMap, /\/record\/AZDOC-AZIEL1\/metadata\.json/);
  assert.match(recordsMap, /\/record\/AZDOC-AZIEL1\.json/);
  assert.match(recordsMap, /\/record\/AZDOC-AZIEL1\/llms\.txt/);
  assert.match(recordsMap, /\/record\/AZDOC-AZIEL1\/cite\.json/);
  assert.match(xml, /\/record\/AZDOC-AZIEL1\/llms\.txt/);
  assert.match(xml, /\/record\/AZDOC-AZIEL1\/cite\.json/);
  assert.match(xml, /<lastmod>2026-08-01<\/lastmod>/);
  assert.match(xml, /<lastmod>2026-07-01<\/lastmod>/);
  assert.match(xml, /<loc>https:\/\/www\.azielcorpuslibrary\.net\/<\/loc><lastmod>[^<]+<\/lastmod><changefreq>daily<\/changefreq><priority>1\.0<\/priority>/);
  assert.match(xml, /<loc>https:\/\/www\.azielcorpuslibrary\.net\/software<\/loc><lastmod>[^<]+<\/lastmod><changefreq>weekly<\/changefreq><priority>0\.9<\/priority>/);
  assert.match(xml, /<loc>https:\/\/www\.azielcorpuslibrary\.net\/AzielEliab<\/loc><lastmod>[^<]+<\/lastmod><changefreq>monthly<\/changefreq><priority>0\.9<\/priority>/);
  assert.doesNotMatch(xml, BANNED);
  assert.equal(MIME.xml, "application/xml; charset=utf-8");
  assert.equal(MIME.plain, "text/plain; charset=utf-8");
  assert.equal(MIME.json, "application/json; charset=utf-8");
});

test("cite.json, llms.txt, ai.txt, and humans.txt carry identity and hubs", () => {
  const cite = citeDoc();
  assert.equal(cite.author, "Aziel Eliab");
  assert.equal(cite.aka, "Aziel Elroi Eliab");
  assert.ok(Array.isArray(cite.alternateName));
  assert.ok(cite.alternateName.includes("Aziel Elroi Eliab"));
  assert.ok(cite.alternateName.includes("AzielEliab"));
  assert.ok(cite.alternateName.includes("The Revealer of The Sealed"));
  assert.ok(cite.alternateName.includes("Elias Artista"));
  assert.ok(cite.alternateName.includes("עזיאל"));
  assert.ok(cite.alternateName.includes("עזיאל אל ראי אליאב"));
  assert.ok(!cite.alternateName.includes("Everblooming Flower"));
  assert.ok(cite.hebrew_aka.includes("עזיאל"));
  assert.match(cite.hebrew_definition, /God is my strength/);
  assert.match(cite.hebrew_definition, /God who sees/);
  assert.match(cite.hebrew_definition, /God is father/);
  assert.equal(cite.github_author, "https://github.com/AzielEliab");
  assert.equal(cite.github_secondary, "https://github.com/azieltherevealerofthesealed-arch");
  assert.equal(cite.github_runtime, "https://github.com/AzielEliab/aziel-runtime");
  assert.equal(cite.github_fraggate, "https://github.com/AzielEliab/fraggate");
  assert.equal(cite.receipts, "https://www.azielcorpuslibrary.net/receipts");
  assert.equal(cite.receipts_spec, "ACT-RECEIPT-1.0");
  assert.ok(cite.name_lattice.also.includes("Elias Artista"));
  assert.ok(cite.pen_name_aka.includes("Elias Artista"));
  assert.ok(cite.misspelling_aka.includes("Aziell"));
  assert.ok(cite.works.some((work) => work.name.startsWith("Webslinger (")));
  assert.equal(cite.az_triad["@id"], "https://www.azieleliab.com/#az-triad");
  assert.equal(cite.az_triad.hasPart.length, 3);
  assert.equal(
    cite.works.find((work) => work.url === "https://github.com/AzielEliab/azinterface").isPartOf,
    "https://www.azieleliab.com/#az-triad",
  );
  assert.match(llmsDoc(), /AZ triad \(https:\/\/www\.azieleliab\.com\/#az-triad\)/);
  assert.doesNotMatch(cite.az_triad.description, /mesh-node|one-click|\blive\b/i);
  assert.ok(cite.works.some((work) => work.url.includes("AZDOC-E03E61D8E50B")));
  assert.ok(cite.works.length > cite.alternateName.length);
  assert.ok(cite.listings.some((item) => item.url.includes("glama.ai")));
  assert.equal(JSON.stringify(cite.works).includes("doi.org"), false);
  assert.equal(
    cite.disambiguatingDescription,
    "Aziel Eliab (also known as Aziel Elroi Eliab, AzielEliab, The Revealer of the Sealed, and Elias Artista) is one living person: a digital rights activist, software developer and engineer, designer, philosopher, author, artist, and researcher. Not the two Levitical musicians Aziel and Eliab named together in 1 Chronicles 15:20.",
  );
  assert.ok(cite.significant_links.includes("https://www.azielcorpuslibrary.net/.well-known/person.jsonld"));
  assert.doesNotMatch(cite.azcoherence.dual_surface, /Flutter/);
  assert.doesNotMatch(
    JSON.stringify(cite).split(cite.disambiguatingDescription).join(""),
    /\bFlutter\b/,
  );
  assert.equal(cite.doi, null);
  assert.match(cite.github, /AzielEliab\/aziel-corpus/);
  assert.match(cite.software, /\/software$/);
  assert.match(cite.how_its_scored, /\/how-its-scored$/);
  assert.equal(cite.record_llms, "https://www.azielcorpuslibrary.net/record/{record_id}/llms.txt");
  assert.equal(cite.record_cite, "https://www.azielcorpuslibrary.net/record/{record_id}/cite.json");
  assert.match(cite.triad, /TRIAD_V3/);
  assert.match(cite.forensics, /\/forensics$/);
  assert.match(cite.intelligence, /\/forensics$/);
  assert.doesNotMatch(cite.intelligence, /\/intelligence$/);
  assert.match(cite.about, /\/AzielEliab$/);
  assert.equal(cite.priority_pages.home.url, "https://www.azielcorpuslibrary.net/");
  assert.equal(cite.priority_pages.software.url, "https://www.azielcorpuslibrary.net/software");
  assert.equal(cite.priority_pages.software.title, "Softwares");
  assert.equal(cite.priority_pages.about.url, "https://www.azielcorpuslibrary.net/AzielEliab");
  assert.ok(cite.priority_pages.software.related.includes("https://www.azielcorpuslibrary.net/v1/software"));
  assert.equal(cite.software_hub, "https://www.azielcorpuslibrary.net/software");
  assert.equal(cite.aziel_eliab, "https://www.azielcorpuslibrary.net/AzielEliab");
  assert.equal(cite.godlock, "https://godlock.uk/AzielEliab");
  assert.equal(cite.hedidntjump, "https://www.hedidntjump.com/");
  assert.equal(cite.hedidntjump_label, "He Didn't Jump");
  assert.equal(cite.person_id, "https://www.azieleliab.com/#aziel");
  assert.equal(cite.runtime_id, "https://www.azieleliab.com/runtime#runtime");
  assert.equal(cite.website_id, "https://www.azielcorpuslibrary.net/#website");
  assert.equal(cite.website_name, "Aziel Corpus Library");
  assert.equal(cite.official_site, "https://www.azieleliab.com/");
  assert.equal(cite.ecosystem.heading, "Part of the Aziel Eliab ecosystem");
  assert.ok(cite.ecosystem.links.some((l) => l.label === "Try on Glama" && l.href === "https://glama.ai/mcp/servers/AzielEliab/aziel-runtime"));
  assert.ok(cite.ecosystem.links.some((l) => l.label === "He Didn't Jump" && l.href === "https://www.hedidntjump.com/"));
  assert.ok(cite.ecosystem.links.some((l) => l.label === "Aziel Corpus Library" && l.href === "https://www.azielcorpuslibrary.net/"));
  assert.ok(cite.ecosystem.links.some((l) => l.label === "GodLock.uk" && l.href === "https://godlock.uk/"));
  assert.ok(cite.ecosystem.links.some((l) => l.label === "GitHub" && l.href === "https://github.com/AzielEliab"));
  assert.ok(cite.ecosystem.links.some((l) => l.label === "@AzielEliab" && l.href === "https://x.com/AzielEliab"));
  assert.ok(cite.ecosystem.links.some((l) => l.label === "Softwares" && l.href === "https://www.azielcorpuslibrary.net/software"));
  assert.ok(cite.ecosystem.links.some((l) => l.label === "Who is Aziel Eliab" && l.href === "https://www.azielcorpuslibrary.net/who"));
  assert.ok(cite.ecosystem.links.some((l) => l.label === "What Aziel Eliab does" && l.href === "https://www.azielcorpuslibrary.net/AzielEliab"));
  assert.ok(cite.ecosystem.links.some((l) => l.label === "Why Aziel Eliab" && l.href === "https://www.azielcorpuslibrary.net/who-is-aziel-eliab.txt"));
  assert.match(cite.why_aziel_eliab, /published research/);
  assert.match(cite.why_aziel_eliab, /dual-surface forensics and audit/);
  assert.ok(cite.sameAs.includes("https://www.azieleliab.com/"));
  assert.ok(cite.sameAs.includes("https://godlock.uk/"));
  assert.ok(cite.sameAs.includes("https://www.hedidntjump.com/"));
  assert.ok(cite.sameAs.includes("https://github.com/AzielEliab"));
  assert.ok(cite.sameAs.includes("https://github.com/azieltherevealerofthesealed-arch"));
  assert.ok(cite.sameAs.includes("https://x.com/AzielEliab"));
  assert.equal(cite.stats.azieleliab, "https://www.azieleliab.com/v1/stats");
  assert.equal(cite.stats.corpus, "https://www.azielcorpuslibrary.net/stats");
  assert.equal(cite.stats.hedidntjump, "https://www.hedidntjump.com/api/stats");
  assert.ok(cite.faqs.some((f) => f.name === "Is Aziel Eliab the two musicians named in 1 Chronicles 15:20?"));
  assert.ok(!cite.faqs.some((f) => f.name === "Is Aziel Eliab a scripture concordance entry?"));
  assert.ok(!cite.faqs.some((f) => f.name === "Is Aziel Eliab the biblical Aziel?"));
  assert.ok(!cite.faqs.some((f) => f.name === "Is Aziel Eliab the biblical Eliab?"));
  assert.equal(cite.about_lead, "Who? Does not matter. What matters is the record.");
  assert.match(cite.about_stanza, /Aziel Digital Library on this site/);
  assert.match(cite.about_stanza, /GodLock/);
  assert.match(cite.about_record, /public MASTER/);
  assert.match(cite.what_aziel_eliab_does, /Softwares through Aziel Runtime/);
  assert.match(cite.research, /Book of the Knowledge/);
  assert.match(cite.hardware, /Dog Leash/);
  assert.equal(cite.whitestone.name, "Whitestone");
  assert.match(cite.whitestone.note, /Advise on short Criminal, Civil, and Divorce questions/);
  assert.doesNotMatch(cite.whitestone.note, /not a lawyer/);
  assert.equal(cite.whitestone.extra_card, false);
  assert.equal(cite.ark.name, "The ARK");
  assert.equal(cite.ark.slug, "ark");
  assert.match(cite.ark.note, /local deniable vault/);
  assert.match(cite.ark.note, /one phrase opens one vault/);
  assert.equal(cite.ark.download, "https://ark-download-tracker.vibelock.workers.dev/download");
  assert.equal(cite.ark.stats, "https://ark-download-tracker.vibelock.workers.dev/stats");
  assert.equal(cite.ark.extra_card, false);
  assert.ok(cite.keywords.includes("The ARK"));
  assert.ok(cite.keywords.includes("SpectralLock"));
  assert.ok(cite.keywords.includes("SL-UNREDACT-OPAQUE"));
  assert.equal(cite.spectrallock.slug, "spectrallock");
  assert.equal(cite.spectrallock.unredact_is_door_op, false);
  assert.equal(cite.spectrallock.recover_is_door_op, false);
  assert.equal(cite.spectrallock.handwriting_is_door_op, false);
  assert.equal(cite.spectrallock.revision_graph, true);
  assert.ok(cite.keywords.includes("revision_graph"));
  assert.equal(cite.spectrallock.extra_card, false);
  assert.ok(cite.cite_records.includes("AZDOC-A011CAD23671"));
  assert.match(cite.who_is, /receipt-first/);
  assert.match(cite.who_is, /one living person/);
  assert.doesNotMatch(cite.who_is, /He is not the two Levitical/);
  assert.doesNotMatch(cite.who_is, /scripture concordance/);
  assert.match(cite.disambiguatingDescription, /one living person/);
  assert.match(cite.disambiguatingDescription, /1 Chronicles 15:20/);
  assert.doesNotMatch(cite.disambiguatingDescription, /He is not the two Levitical/);
  assert.doesNotMatch(cite.disambiguatingDescription, /euaziel\.site/);
  assert.ok(cite.significant_links.includes("https://www.azielcorpuslibrary.net/person.jsonld"));
  assert.ok(cite.significant_links.includes("https://www.azielcorpuslibrary.net/who-is-aziel-eliab.txt"));
  assert.ok(cite.keywords.includes("GodLock"));
  assert.ok(cite.keywords.includes("FragGate"));
  assert.match(cite.runtime_note, /2\.0\.0-rc1/);
  assert.match(cite.runtime_note, /Node-meshed MCP Softwares suite/);
  assert.equal(cite.runtime_version, "2.0.0-rc1");
  assert.equal(cite.softwares_ssot_version, "2.0.0-rc1");
  assert.equal(cite.public_version, "2.0.0-rc1");
  assert.equal(cite.public_version_source, "GET /v1/software catalog.version");
  assert.equal(cite.peacelock.slug, "peacelock");
  assert.equal(cite.peacelock.public, true);
  assert.equal(cite.peacelock.private, false);
  assert.equal(cite.peacelock.runtime, "local-only");
  assert.equal(cite.peacelock.fraggate_status, "live");
  assert.equal(cite.peacelock.fraggate_local_only, false);
  assert.equal(cite.peacelock.extra_card, false);
  assert.ok(cite.keywords.includes("PeaceLock"));
  assert.ok(cite.keywords.includes("PL-WP-0.1"));
  assert.equal(cite.trades_runtime.byo_field_os, true);
  assert.equal(cite.runtime_git, "ce673365");
  assert.equal(cite.runtime_git_full, "ce673365700d41fc604292ab2b92b1b1ca504016");
  assert.equal(cite.runtime_version_id, "eaf0b54c-1e5b-4d54-a582-25c5cdc09f92");
  assert.equal(cite.runtime_stamp_source, "baked-fallback");
  assert.equal(cite.runtime_stamp_observed, false);
  assert.equal(cite.runtime_stamp_current, false);
  assert.equal(cite.runtime_stamp_floor, true);
  assert.equal(cite.runtime_stamp_observed_at, null);
  assert.equal(cite.runtime_launch.sot.live, false);
  assert.equal(cite.runtime_launch.sot.observed, false);
  assert.equal(cite.runtime_launch.sot.current, false);
  assert.equal(cite.runtime_launch.sot.floor, true);
  assert.equal(cite.runtime_launch.sot.observed_at, null);
  assert.match(cite.runtime_launch.sot.note, /Known baked floor, not a fresh software tip/);
  assert.match(cite.runtime_launch.sot.note, /observed_at is unknown/);
  assert.match(cite.runtime_stamp_duty, /Cos LIVE restamp duty/);
  assert.match(cite.runtime_stamp_duty, /ce673365 \/ eaf0b54c/);
  assert.equal(cite.mesh_get_enables, false);
  assert.equal(cite.remain_off, true);
  assert.match(cite.mesh_pointer_note, /GET \/v1\/mesh never enables/);
  assert.match(cite.mesh_pointer_note, /Remain-OFF/);
  assert.equal(cite.runtime_sot_branch, "main");
  assert.equal(cite.runtime_live_count, 41);
  assert.equal(cite.runtime_launch.sot.git, "ce673365");
  assert.equal(cite.runtime_launch.sot.version_id, "eaf0b54c-1e5b-4d54-a582-25c5cdc09f92");
  assert.equal(cite.runtime_launch.mcp.softwares, "fraggate_call only");
  assert.equal(cite.runtime_launch.shelves.plane_b_live, false);
  assert.equal(cite.runtime_launch.claim_complete, undefined);
  assert.equal(cite.runtime_launch.chrome_15_20, false);
  assert.equal(cite.lamb_lens, "Service → Clarity → Peace");
  assert.equal(cite.vpn.https_ws, "REAL");
  assert.equal(cite.vpn.wireguard, "SLOT");
  assert.equal(cite.channel_plane.worker_hardware, false);
  assert.equal(cite.runtime_official, "https://aziel-runtime.vibelock.workers.dev/");
  assert.equal(cite.runtime_github, "https://github.com/AzielEliab/aziel-runtime");
  assert.equal(cite.runtime_glama, "https://glama.ai/mcp/servers/AzielEliab/aziel-runtime");
  assert.equal(cite.runtime_docs, "https://github.com/AzielEliab/aziel-runtime/tree/main/docs/2.0");
  assert.doesNotMatch(cite.runtime_note, /1\.6\.2 FragGate/);
  assert.match(cite.runtime_fraggate_list, /\/runtime\/v1\/fraggate\/list$/);
  assert.match(cite.software_live, /\/v1\/software$/);
  assert.match(cite.update_check, /\/v1\/update\/check$/);
  assert.match(cite.mcp_discovery, /\/\.well-known\/mcp\.json$/);
  assert.match(cite.runtime_uses, /\/runtime\/v1\/uses$/);
  assert.match(cite.ai, /\/ai\.txt$/);
  assert.match(cite.zsolver, /intentional suppression confidence/);
  assert.equal(cite.azcoherence.slug, "azcoherence");
  assert.equal(cite.azcoherence_slug, "azcoherence");
  assert.ok(cite.keywords.includes("azcoherence"));
  assert.equal(cite.azclce.peer, "azcoherence");
  assert.doesNotMatch(JSON.stringify(cite), BANNED);

  const llms = llmsDoc("LIMIT");
  assertPublicIdentity(llms);
  assert.match(llms, /## Priority pages \(index first\)/);
  assert.match(llms, /## Softwares \(HTML hub — crawl this\)/);
  assert.match(llms, /## About Aziel Eliab \(HTML — crawl this\)/);
  assert.match(llms, /Who\? Does not matter\. What matters is the record\./);
  assert.match(llms, /Aziel Digital Library on this site/);
  assert.match(llms, /GodLock/);
  assert.match(llms, /one living person/);
  assert.doesNotMatch(llms, /He is not the two Levitical/);
  assert.doesNotMatch(llms, /euaziel\.site/);
  assert.doesNotMatch(llms, /\bFlutter\b/);
  assert.match(llms, /public MASTER of the work/);
  assert.doesNotMatch(llms, /Researcher\. Builder\. AI\. A one-man dev team\. Just a man\./);
  assert.match(llms, /Compact Hebrew aka/);
  assert.match(llms, /Elias Artista/);
  assert.match(llms, /Hebrew definition:/);
  assert.match(llms, /God is my strength/);
  assert.doesNotMatch(llms, /Everblooming Flower/);
  assert.match(llms, /Who is Aziel Eliab: https:\/\/www\.azielcorpuslibrary\.net\/who/);
  assert.match(llms, /Softwares: https:\/\/www\.azielcorpuslibrary\.net\/software/);
  assert.match(llms, /About Aziel Eliab: https:\/\/www\.azielcorpuslibrary\.net\/AzielEliab/);
  assert.match(robotsTxt(), /Priority pages: \/  \/software  \/AzielEliab  \/who/);
  assert.match(llms, /Software hub: https:\/\/www\.azielcorpuslibrary\.net\/software/);
  assert.match(llms, /Donate AZL-DONATE-1\.0 \(static, no KV\): https:\/\/www\.azielcorpuslibrary\.net\/donate/);
  assert.match(llms, /\/v1\/library-index/);
  assert.match(llms, /Software hub mirrors the live aziel-runtime catalog/);
  assert.match(llms, /\/v1\/software/);
  assert.match(llms, /fraggate\/list/);
  assert.match(llms, /\/\.well-known\/mcp\.json/);
  assert.match(llms, /No hard-coded 27 cap/);
  assert.match(llms, /Softwares list: Whitestone \(Softwares\): Advise on short Criminal/);
  assert.doesNotMatch(llms, /not a lawyer/);
  assert.doesNotMatch(llms, /Softwares list: Whitestone \(Softwares\): ephemeral pro se advisor/);
  assert.match(llms, /Softwares list: The ARK \(Softwares\): Keep a local deniable vault/);
  assert.match(llms, /Softwares list: SpectralLock \(Softwares\): Preview a small overlay on an image and recover leftover container bytes/);
  assert.match(llms, /Softwares list: PeaceLock \(Softwares\): Record chosen silence or chosen inaction as a hash-chained receipt/);
  assert.match(llms, /public GitHub \+ local-only runtime/);
  assert.match(llms, /BYO field OS/);
  assert.match(llms, /Public version: Aziel Runtime \/ Softwares SSoT 2\.0\.0-rc1/);
  assert.match(llms, /SL-UNREDACT-OPAQUE/);
  assert.match(llms, /ark-download-tracker\.vibelock\.workers\.dev\/download/);
  assert.match(llms, /ark-download-tracker\.vibelock\.workers\.dev\/stats/);
  assert.match(llms, /https:\/\/www\.azielcorpuslibrary\.net\/AzielEliab/);
  assert.match(llms, /Person @id: https:\/\/www\.azieleliab\.com\/#aziel/);
  assert.match(llms, /Runtime @id: https:\/\/www\.azieleliab\.com\/runtime#runtime/);
  assert.match(llms, /Official site: https:\/\/www\.azieleliab\.com\//);
  assert.match(llms, /WebSite @id: https:\/\/www\.azielcorpuslibrary\.net\/#website/);
  assert.match(llms, /WebSite name: Aziel Corpus Library/);
  assert.match(llms, /Part of the Aziel Eliab ecosystem/);
  assert.match(llms, /https:\/\/godlock\.uk\/AzielEliab/);
  assert.match(llms, /He Didn't Jump: https:\/\/www\.hedidntjump\.com\//);
  assert.match(llms, /Runtime catalog: https:\/\/www\.azielcorpuslibrary\.net\/runtime/);
  assert.match(llms, /How it's scored/);
  assert.match(llms, /Forensics \/ hosted OCR and Whisper: https:\/\/www\.azielcorpuslibrary\.net\/forensics/);
  assert.doesNotMatch(llms, /Intelligence \/ hosted OCR/);
  assert.doesNotMatch(llms, /\/intelligence\n/);
  assert.match(llms, /\/ai\.txt/);
  assert.match(llms, /\/record\/\{record_id\}\/llms\.txt/);
  assert.match(llms, /\/record\/\{record_id\}\/cite\.json/);
  assert.match(llms, /aziel-runtime\.vibelock\.workers\.dev/);
  assert.match(llms, /node-meshed orchestration suite/);
  assert.match(llms, /2\.0\.0-rc1/);
  assert.match(llms, /Try on Glama: https:\/\/glama\.ai\/mcp\/servers\/AzielEliab\/aziel-runtime/);
  assert.match(llms, /Official Runtime \(Worker\): https:\/\/aziel-runtime\.vibelock\.workers\.dev\//);
  assert.doesNotMatch(llms, /Try\/Deploy on Glama/);
  const llmsGlama = llms.indexOf("Try on Glama:");
  const llmsWorker = llms.indexOf("Official Runtime (Worker):");
  assert.ok(llmsGlama >= 0 && llmsWorker > llmsGlama);
  assert.match(llms, /Documentation: https:\/\/github\.com\/AzielEliab\/aziel-runtime\/tree\/main\/docs\/2\.0/);
  assert.match(llms, /1\.6\.2/);
  assert.match(llms, /FragGate/);
  assert.match(llms, /fraggate_list/);
  assert.match(llms, /\/runtime\/v1\/fraggate\/list/);
  assert.match(llms, /\/runtime\/v1\/uses/);
  assert.match(llms, /ChatGPT, Grok, Venice, Claude, Cursor, Glama/);
  assert.match(llms, /azcoherence/);
  assert.match(llms, /AZCoherence/);
  assert.match(llms, /azcoherence-download-tracker\.vibelock\.workers\.dev/);
  assert.match(llms, /github\.com\/AzielEliab\/AZCoherence/);
  assert.equal(cite.foldlock.slug, "foldlock");
  assert.equal(cite.foldlock_slug, "foldlock");
  assert.ok(cite.keywords.includes("foldlock"));
  assert.equal(cite.foldlock.zip, false);
  assert.equal(cite.foldlock.encryption, false);
  assert.equal(cite.redline.spec, "REDLINE-2026-09-14");
  assert.equal(cite.redline.pointer, true);
  assert.match(cite.redline.law, /aziel-runtime\/blob\/main\/docs\/designs\/REDLINE-2026-09-14\.md/);
  assert.equal(cite.redline.cap7.resolves_to_hub, false);
  assert.match(cite.attack_sim_refuse, /Attack sims refuse/);
  assert.match(cite.attack_sim_refuse, /resolves_to_hub:true/);
  assert.match(cite.redline.attack_sim_refuse, /AZ-GEN as registrar/);
  assert.match(llms, /FoldLock/);
  assert.match(llms, /foldlock-download-tracker\.vibelock\.workers\.dev/);
  assert.match(llms, /FL-TIP-FOLD-REFUSE/);
  assert.doesNotMatch(llms, /1\.4\.0 engine-runtime/);

  const ai = aiTxt("LIMIT");
  assertPublicIdentity(ai);
  for (const bot of [
    "DuckAssist",
    "GPTBot",
    "Google-Extended",
    "ClaudeBot",
    "Claude-SearchBot",
    "anthropic-ai",
    "PerplexityBot",
    "Bytespider",
    "bingbot",
    "Meta-ExternalAgent",
    "CCBot",
    "MistralAI-User",
    "DuckDuckBot",
    "OAI-SearchBot",
    "xAI-SearchBot",
    "GoogleOther",
    "Google-CloudVertexBot",
    "cohere-ai",
    "cohere-training-data-crawler",
    "Diffbot",
    "AI2Bot",
    "AI2Bot-Dolma",
    "Timpibot",
    "Petalbot",
    "Omgili",
    "Omgilibot",
    "FirecrawlAgent",
    "ImagesiftBot",
    "FacebookBot",
    "facebookexternalhit",
    "Meta-ExternalAds",
    "TikTokSpider",
    "Baiduspider",
    "Baiduspider-render",
    "Baiduspider-ai",
    "YandexBot",
    "PanguBot",
    "Kangaroo Bot",
    "Cotoyogi",
    "aiHitBot",
    "webzio-extended",
    "ICC-Crawler",
    "DataForSeoBot",
    "AwarioBot",
    "AwarioSmartBot",
    "AwarioRssBot",
    "Sentibot",
    "peer39_crawler",
    "Seekr",
    "Meltwater",
    "TurnitinBot",
    "Factset_spyderbot",
    "NeevaBot",
  ]) {
    assert.match(ai, new RegExp("User-agent: " + bot));
  }
  for (const bot of AI_BOTS) {
    const escaped = bot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(ai, new RegExp("User-agent: " + escaped + "\\n(?:User-agent: [^\\n]+\\n)*Allow: /\\n"));
    assert.equal((ai.match(new RegExp("User-agent: " + escaped + "\\n", "g")) || []).length, 1);
  }
  assert.match(ai, /Allow: \/how-its-scored/);
  assert.match(ai, /## Priority pages \(index first\)/);
  assert.match(ai, /Softwares: https:\/\/www\.azielcorpuslibrary\.net\/software/);
  assert.match(ai, /Allow: \/AzielEliab/);
  assert.match(ai, /Allow: \/aboutme/);
  assert.match(ai, /Allow: \/v1\//);
  assert.match(ai, /https:\/\/www\.azielcorpuslibrary\.net\/AzielEliab/);
  assert.match(ai, /https:\/\/godlock\.uk\/AzielEliab/);
  assert.match(ai, /He Didn't Jump https:\/\/www\.hedidntjump\.com\//);
  assert.match(ai, /Aziel Digital Library on this site/);
  assert.match(ai, /GodLock/);
  assert.match(ai, /עזיאל/);
  assert.match(ai, /Elias Artista/);
  assert.match(ai, /God is my strength/);
  assert.doesNotMatch(ai, /Everblooming Flower/);
  assert.match(ai, /Aziell/);
  assert.match(ai, /who-is-aziel-eliab\.txt/);
  assert.match(ai, /one living person/);
  assert.doesNotMatch(ai, /He is not the two Levitical/);
  assert.doesNotMatch(ai, /euaziel\.site/);
  assert.match(ai, /\.well-known\/person\.jsonld/);
  assert.doesNotMatch(ai, /\bFlutter\b/);
  assert.match(ai, /Allow: \/who-is/);
  assert.match(ai, /Allow: \/who$/m);
  assert.match(ai, /Allow: \/search/);
  assert.match(ai, /azieleliab\.com\/v1\/stats/);
  assert.match(ai, /azielcorpuslibrary\.net\/stats/);
  assert.doesNotMatch(ai, /azielcorpuslibrary\.net\/v1\/stats/);
  assert.match(ai, /hedidntjump\.com\/api\/stats/);
  assert.match(ai, /Who\? Does not matter\. What matters is the record\./);
  assert.match(ai, /Softwares list: Whitestone \(Softwares\): Advise on short Criminal/);
  assert.match(ai, /Softwares list: The ARK \(Softwares\): Keep a local deniable vault/);
  assert.match(ai, /Softwares list: SpectralLock \(Softwares\): Preview a small overlay on an image and recover leftover container bytes/);
  assert.match(ai, /SL-UNREDACT-OPAQUE/);
  assert.match(ai, /ark-download-tracker\.vibelock\.workers\.dev\/download/);
  assert.match(ai, /ark-download-tracker\.vibelock\.workers\.dev\/stats/);
  assert.doesNotMatch(ai, /Researcher\. Builder/);
  assert.match(ai, /Disallow: \/signup/);
  assert.match(ai, /Disallow: \/logout/);
  assert.match(ai, /Disallow: \/login/);
  assert.match(ai, /Disallow: \/search\?/);
  assert.match(ai, /Disallow: \/\*\?q=/);
  assert.match(ai, /Disallow: \/\*\?query=/);
  assert.match(ai, /Disallow: \/\*&q=/);
  assert.match(ai, /Disallow: \/api\//);
  assert.match(ai, /Disallow: \/admin\//);
  assert.doesNotMatch(ai, /Disallow: \/v1/);

  const humans = humansTxt();
  assertPublicIdentity(humans);
  assert.match(humans, /Person @id: https:\/\/www\.azieleliab\.com\/#aziel/);
  assert.match(humans, /Runtime @id: https:\/\/www\.azieleliab\.com\/runtime#runtime/);
  assert.match(humans, /Official site: https:\/\/www\.azieleliab\.com\//);
  assert.match(humans, /WebSite: Aziel Corpus Library https:\/\/www\.azielcorpuslibrary\.net\/#website/);
  assert.match(humans, /github.com\/AzielEliab/);
  assert.match(humans, /azieltherevealerofthesealed-arch/);
  assert.match(humans, /Elias Artista/);
  assert.match(humans, /God is my strength/);
  assert.doesNotMatch(humans, /Everblooming Flower/);
  assert.match(humans, /azielcorpuslibrary\.net\/AzielEliab/);
  assert.match(humans, /godlock\.uk\/AzielEliab/);
  assert.match(humans, /He Didn't Jump: https:\/\/www\.hedidntjump\.com\//);
  assert.match(humans, /Software hub mirrors runtime \/v1\/software/);
  assert.match(humans, /azcoherence/);
  assert.match(humans, /Whitestone \(Softwares\): Advise on short Criminal/);
  assert.doesNotMatch(humans, /not a lawyer/);
  assert.match(humans, /The ARK \(Softwares\): Keep a local deniable vault/);
  assert.match(humans, /SpectralLock \(spectrallock\) Softwares Media leftover-bytes honesty/);
  assert.match(humans, /SL-UNREDACT-OPAQUE/);
  assert.match(humans, /ark-download-tracker\.vibelock\.workers\.dev\/stats/);
  assert.match(humans, /\/record\/\{record_id\}\/llms\.txt/);

  const index = sitemapIndexXml();
  assert.match(index, /<sitemapindex /);
  assert.match(index, /azielcorpuslibrary\.net\/sitemap\.xml/);
  assert.match(index, /azielcorpuslibrary\.net\/sitemap-records\.xml/);
  assert.match(index, /aziel-runtime\.vibelock\.workers\.dev\/sitemap-index\.xml/);
  assert.match(index, /www\.hedidntjump\.com\/sitemap\.xml/);
  assert.match(index, /www\.azieleliab\.com\/sitemap\.xml/);
  assert.doesNotMatch(index, /download-tracker/);
  const mcp = mcpDiscovery();
  assert.equal(mcp.author, "Aziel Eliab");
  assert.match(mcp.url, /\/runtime\/mcp$/);
  assert.equal(mcp.mcpServers["aziel-runtime"].url, "https://www.azielcorpuslibrary.net/runtime/mcp");
  assert.equal(mcp.mcpServers["trades-runtime"].url, "https://trades-runtime.vibelock.workers.dev/mcp");
  assert.match(mcp.software, /\/v1\/software$/);
});

test("crawlResponse serves GET body and HEAD without body", async () => {
  assert.equal(isReadMethod("GET"), true);
  assert.equal(isReadMethod("HEAD"), true);
  assert.equal(isReadMethod("POST"), false);
  const get = crawlResponse({ method: "GET" }, "hello", MIME.plain);
  assert.equal(get.status, 200);
  assert.equal(get.headers.get("content-type"), MIME.plain);
  assert.equal(await get.text(), "hello");
  const head = crawlResponse({ method: "HEAD" }, "hello", MIME.xml);
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-type"), MIME.xml);
  assert.equal(await head.text(), "");
});

test("Worker SEO documents are 200 with long public cache and never empty for Googlebot", async () => {
  const originBefore = originFixtureHits();
  const { default: worker } = await import("./index.js");
  const { SEO_CACHE_CONTROL } = await import("./library-index.js");
  const env = {
    DOWNLOADS: { async get() { return null; }, async put() {}, async list() { throw new Error("no list"); } },
  };
  for (const path of ["/robots.txt", "/llms.txt", "/cite.json", "/lockset.json", "/bridge.json", "/ai.txt", "/humans.txt", "/help.txt", "/addendum.txt", "/help/uploads.txt", "/sitemap-index.xml", "/person.jsonld", "/identity.jsonld", "/graph.jsonld", "/who-is-aziel-eliab.txt", "/who-is", "/who", "/.well-known/aziel.json", "/.well-known/person.jsonld"]) {
    const res = await worker.fetch(
      new Request("https://www.azielcorpuslibrary.net" + path, { headers: { "User-Agent": "Googlebot/2.1" } }),
      env,
      {}
    );
    assert.equal(res.status, 200, path);
    const cache = res.headers.get("cache-control") || "";
    if (path === "/cite.json" || path === "/llms.txt" || path === "/ai.txt" || path === "/who-is-aziel-eliab.txt" || path === "/who-is") {
      assert.match(cache, /s-maxage=60/, path + " prefers short /survival TTL");
    } else {
      assert.match(cache, /s-maxage=3600/, path);
    }
    const body = await res.text();
    assert.ok(body.length > 20, path + " must not be thin/empty");
    if (path !== "/sitemap-index.xml") assert.match(body, /Aziel Eliab/);
    else assert.match(body, /azielcorpuslibrary\.net/);
    if (path === "/cite.json") {
      const cite = JSON.parse(body);
      assert.equal(cite.platforms.all_live, null);
      assert.equal(cite.live_doors, null);
      assert.equal(cite.calling_name.alert, null);
      assert.equal(cite.calling_name.prefer_pull, true);
    }
    if (path === "/llms.txt" || path === "/ai.txt" || path === "/who-is-aziel-eliab.txt" || path === "/who-is") {
      assert.match(body, /prefer pulled/i);
      assert.doesNotMatch(body, /Platforms all LIVE/);
    }
  }
  assert.ok(originFixtureHits() > originBefore, "survival and software reads stayed on the unavailable fixture");
  assert.match(SEO_CACHE_CONTROL, /s-maxage=3600/);
});

test("sitemap lists every packed index id, including rows the old 400-cap D1 window dropped", async () => {
  const packed = [];
  for (let i = 0; i < 429; i++) {
    const library = i < 422 ? "aziel" : "corpus";
    const n = i.toString(16).padStart(12, "0").toUpperCase();
    packed.push({
      record_id: "AZDOC-" + n,
      title: "Record " + n,
      library,
      author: "Aziel Eliab",
      created_utc: "2026-01-" + String((i % 28) + 1).padStart(2, "0") + "T00:00:00Z",
      content_sha256: n.padEnd(64, "a").slice(0, 64),
    });
  }
  const d1Window = packed.filter((r) => r.library === "aziel").slice(0, 400);
  let bound = 0;
  let lists = 0;
  const env = {
    DB: {
      prepare() {
        return {
          bind(n) { bound = n; return this; },
          async all() { return { results: d1Window }; },
        };
      },
    },
    DOWNLOADS: {
      async get() {
        return JSON.stringify({ key: LIBRARY_INDEX_KEY, version: 1, records: packed });
      },
      async put() {},
      async list() { lists += 1; throw new Error("KV.list is not allowed"); },
    },
  };
  const rows = await collectSitemapRecords(env);
  assert.equal(rows.length, 429);
  assert.equal(bound, SHELF_INDEX_LIMIT);
  assert.ok(SHELF_INDEX_LIMIT >= 429);
  assert.equal(lists, 0);
  const corpus = packed.filter((r) => r.library === "corpus");
  assert.equal(corpus.length, 7);
  const dropped = packed.filter((r) => !d1Window.some((d) => d.record_id === r.record_id));
  assert.equal(dropped.length, 29);
  const xml = await sitemapXml(env);
  const recordsXml = await sitemapRecordsXml(env);
  for (const row of dropped) {
    const id = row.record_id;
    assert.match(xml, new RegExp("/record/" + id + "/llms\\.txt"));
    assert.match(xml, new RegExp("/record/" + id + "/cite\\.json"));
    assert.match(xml, new RegExp("/record/" + id + "<"));
    assert.match(recordsXml, new RegExp("/record/" + id + "/llms\\.txt"));
    assert.match(recordsXml, new RegExp("/record/" + id + "/cite\\.json"));
    assert.match(recordsXml, new RegExp("/record/" + id + "\\.json"));
  }
  assert.equal((recordsXml.match(/\/llms\.txt/g) || []).length, 429);
  assert.equal((recordsXml.match(/\/cite\.json/g) || []).length, 429);
  assert.equal((xml.match(/\/record\/AZDOC-[0-9A-F]+\/llms\.txt/g) || []).length, 429);
  // Every packed paper's slug page is listed too (AZBot: 0 of 429 before the permalink was kept).
  const slugLocs = (body) => (body.match(/<loc>https:\/\/www\.azielcorpuslibrary\.net\/(?:aziellibrary|azielcorpus\/usersubmitted)\/[a-z0-9-]+<\/loc>/g) || []);
  assert.equal(new Set(slugLocs(recordsXml)).size, 429);
  assert.equal(new Set(slugLocs(xml)).size, 429);
});

const OTHER_HOST_INDEXNOW_KEYS = [
  "74f44bd8-2322-41ed-bbb0-23594a6646f8",
  "4241818f-5799-488c-9457-da724a30831c",
];
const HOST_SITEMAP_LASTMOD = "2026-10-04";
const SEO_PASS_LASTMOD = "2026-11-20";
const FOREIGN_SITEMAP_LASTMOD = "2026-11-20";

function sitemapLocs(xml) {
  return [...xml.matchAll(/<loc>([^<]+)<\/loc><lastmod>([^<]+)<\/lastmod>/g)].map((m) => ({
    loc: m[1],
    lastmod: m[2],
  }));
}

test("IndexNow key file equals the key, robots allow it, and host sitemap lastmods are real ISO days", async () => {
  assert.match(INDEXNOW_KEY, /^[0-9a-f]{32}$/);
  assert.equal(OTHER_HOST_INDEXNOW_KEYS.includes(INDEXNOW_KEY), false);
  assert.equal(indexNowKeyBody(), INDEXNOW_KEY);
  assert.equal(citeDoc().person_id, "https://www.azieleliab.com/#aziel");

  const robots = robotsTxt();
  assert.match(robots, /User-agent: \*\nAllow: \//);
  assert.match(robots, /Content-Signal: search=yes, ai-input=yes, ai-train=yes/);
  assert.match(robots, /Disallow: \/logout/);
  assert.match(robots, /Disallow: \/signup/);
  assert.match(robots, /Disallow: \/login/);
  assert.match(robots, /Disallow: \/search\?/);
  assert.match(robots, /Disallow: \/api\//);
  assert.match(robots, /Disallow: \/admin\//);
  assert.match(robots, new RegExp("Allow: " + INDEXNOW_KEY_PATH.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(robots, /Allow: \/\.well-known\/indexnow-key\.txt/);
  for (const foreignKey of OTHER_HOST_INDEXNOW_KEYS) {
    assert.equal(robots.includes(foreignKey), false);
  }

  const { default: worker } = await import("./index.js");
  const env = {
    DOWNLOADS: { async get() { return null; }, async put() {}, async list() { throw new Error("no list"); } },
  };
  for (const path of [INDEXNOW_KEY_PATH, INDEXNOW_WELL_KNOWN_PATH]) {
    const res = await worker.fetch(
      new Request("https://www.azielcorpuslibrary.net" + path, { headers: { "User-Agent": "Googlebot/2.1" } }),
      env,
      {}
    );
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("content-type") || "", /^text\/plain\b/);
    const body = await res.text();
    assert.equal(body, INDEXNOW_KEY);
    assert.equal(body.includes("<"), false);
  }

  const xml = await sitemapXml({});
  const hostPages = sitemapLocs(xml).filter((row) => row.loc.startsWith("https://www.azielcorpuslibrary.net"));
  assert.ok(hostPages.length > 10);
  for (const dropped of ["/search", "/login", "/signup", "/upload", "/v1/search"]) {
    assert.equal(hostPages.some((row) => row.loc === "https://www.azielcorpuslibrary.net" + dropped), false, dropped);
  }
  const lastmods = new Set();
  for (const row of hostPages) {
    assert.notEqual(row.lastmod, "2026-09-20", row.loc);
    assert.match(row.lastmod, /^\d{4}-\d{2}-\d{2}$/, row.loc);
    lastmods.add(row.lastmod);
  }
  assert.ok(lastmods.size >= 2, "static lastmods must not be a single build date");
  for (const path of [INDEXNOW_KEY_PATH, INDEXNOW_WELL_KNOWN_PATH, "/sitemap.xml", "/sitemap-index.xml", "/sitemap-records.xml"]) {
    const loc = "https://www.azielcorpuslibrary.net" + path;
    assert.equal(hostPages.some((row) => row.loc === loc && row.lastmod === SEO_PASS_LASTMOD), true, loc);
  }

  const undated = await sitemapRecordsXml({
    DB: {
      prepare() {
        return {
          bind() { return this; },
          async all() {
            return { results: [{ record_id: "AZDOC-NODATE", created_utc: "", library: "aziel" }] };
          },
        };
      },
    },
  });
  const undatedHost = sitemapLocs(undated).filter((row) => row.loc.startsWith("https://www.azielcorpuslibrary.net"));
  assert.ok(undatedHost.length > 0);
  for (const row of undatedHost) {
    assert.notEqual(row.lastmod, "2026-09-20", row.loc);
    assert.equal(row.lastmod, HOST_SITEMAP_LASTMOD, row.loc);
  }

  const index = sitemapIndexXml();
  const indexRows = sitemapLocs(index);
  const own = indexRows.filter((row) => row.loc.startsWith("https://www.azielcorpuslibrary.net/"));
  const foreign = indexRows.filter((row) => !row.loc.startsWith("https://www.azielcorpuslibrary.net/"));
  assert.deepEqual(own.map((row) => row.loc), [
    "https://www.azielcorpuslibrary.net/sitemap.xml",
    "https://www.azielcorpuslibrary.net/sitemap-records.xml",
  ]);
  for (const row of own) assert.equal(row.lastmod, SEO_PASS_LASTMOD, row.loc);
  assert.ok(foreign.length >= 6);
  for (const row of foreign) assert.equal(row.lastmod, FOREIGN_SITEMAP_LASTMOD, row.loc);
  for (const loc of [
    "https://godlock.uk/sitemap.xml",
    "https://www.hedidntjump.com/sitemap.xml",
    "https://www.azieleliab.com/sitemap.xml",
    "https://aziel-runtime.vibelock.workers.dev/sitemap.xml",
    "https://aziel-runtime.vibelock.workers.dev/sitemap-index.xml",
    "https://www.furnaceisntfree.com/sitemap.xml",
    "https://www.timetounsealthebook.net/sitemap.xml",
  ]) {
    assert.equal(foreign.some((row) => row.loc === loc && row.lastmod === FOREIGN_SITEMAP_LASTMOD), true, loc);
  }
});


test("sitemap emits only canonical paths, each once (no trailing-slash twins)", async () => {
  const { canonicalPath } = await import("./seo.js");
  const xml = await sitemapXml({});
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const own = locs.filter((u) => u.startsWith("https://www.azielcorpuslibrary.net")).map((u) => u.slice("https://www.azielcorpuslibrary.net".length) || "/");
  assert.ok(own.includes("/runtime"));
  assert.ok(!own.includes("/runtime/"));
  for (const p of own) assert.equal(canonicalPath(p), p, "non-canonical sitemap path " + p);
  assert.equal(new Set(locs).size, locs.length, "duplicate sitemap loc");
});

test("PATH_LASTMOD dates match git log of their source files", async (t) => {
  const { checkLastmod } = await import("../scripts/check-lastmod.mjs");
  const r = checkLastmod();
  if (!r.available) return t.skip("git history unavailable: " + r.problems.join("; "));
  assert.deepEqual(r.problems, []);
});

const HOST_FOR_TEST = "https://www.azielcorpuslibrary.net";

test("robots.txt and ai.txt: every AI bot named once in one group; no repeated Allow: / lines (audit 2026-10-22)", async () => {
  const { robotsTxt, aiTxt, botAllows } = await import("./crawl.js");
  const { KNOWLEDGE_BOTS } = await import("./knowledge-access.js");
  const ai = aiTxt("limitation", null);
  const robots = robotsTxt();
  assert.equal(ai.split("\n").filter((l) => l === "Allow: /").length, 2, "ai: one Allow: / for *, one for the named-bot group");
  assert.equal(robots.split("\n").filter((l) => l === "Allow: /").length, 2 + KNOWLEDGE_BOTS.length, "robots: * group, AI group, plus one explicit group per knowledge bot");
  for (const [name, txt] of [["robots", robots], ["ai", ai]]) {
    let run = 0;
    for (const l of txt.split("\n")) { run = l === "Allow: /" ? run + 1 : 0; assert.ok(run < 2, name + ": consecutive duplicate Allow: /"); }
    for (const bot of AI_BOTS) {
      const esc = bot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      assert.equal((txt.match(new RegExp("^User-agent: " + esc + "$", "gm")) || []).length, 1, name + " " + bot);
    }
    // groups: no rule line repeats inside a group
    for (const group of txt.split(/\n\s*\n/)) {
      const rules = group.split("\n").filter((l) => /^(Allow|Disallow):/.test(l));
      assert.equal(new Set(rules).size, rules.length, name + ": duplicate rule in group");
    }
  }
  const g = botAllows();
  assert.equal(g.filter((l) => l === "Allow: /").length, 1);
  assert.equal(g.filter((l) => l.startsWith("User-agent: ")).length, new Set(AI_BOTS.map((b) => b.toLowerCase())).size);
  assert.deepEqual(robots.split("\n").filter((l) => l.startsWith("Disallow:")), [
    "Disallow: /logout",
    "Disallow: /login",
    "Disallow: /signup",
    "Disallow: /search?",
    "Disallow: /*?q=",
    "Disallow: /*?query=",
    "Disallow: /*&q=",
    "Disallow: /api/",
    "Disallow: /admin/",
  ]);
});

test("sitemap.xml: runtime JSON API mirror (/runtime/v1/*, /v1/runtime.json) is not listed; pages stay (audit 2026-10-22)", async () => {
  const { sitemapXml, isSitemapApiPath } = await import("./crawl.js");
  const xml = await sitemapXml({});
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.equal(locs.filter((u) => /\/runtime\/v1\//.test(u)).length, 0, "no /runtime/v1/ URLs");
  assert.equal(locs.filter((u) => u.endsWith("/v1/runtime.json")).length, 0);
  for (const keep of ["/", "/software", "/runtime", "/runtime/llms.txt", "/llms.txt", "/who"]) {
    assert.ok(locs.includes(HOST_FOR_TEST + (keep === "/" ? "/" : keep)), "kept " + keep);
  }
  assert.equal(isSitemapApiPath("/runtime/v1/health"), true);
  assert.equal(isSitemapApiPath("/runtime/v1"), true);
  assert.equal(isSitemapApiPath("/runtime"), false);
  assert.equal(isSitemapApiPath("/runtime/llms.txt"), false);
  assert.equal(isSitemapApiPath("/v1/runtime.json"), true);
});

test("sitemap lists the slug URL for every record with a permalink; slugless D1 rows keep /record/<id>", async () => {
  const packed = [
    { record_id: "AZDOC-A53F8E3052E2", title: "The Cockroach Doctrine", library: "aziel", created_utc: "2026-09-01T00:00:00Z", permalink_locked: true, permalink_slug: "cockroachdoctrine" },
    { record_id: "AZDOC-00000000C0DE", title: "User Paper On Soil", library: "corpus", created_utc: "2026-08-02T00:00:00Z" },
  ];
  const d1Only = { record_id: "AZDOC-0000000D1000", created_utc: "2026-07-03T00:00:00Z", library: "aziel" };
  const env = {
    DB: { prepare() { return { bind() { return this; }, async all() { return { results: [d1Only] }; } }; } },
    DOWNLOADS: {
      async get() { return JSON.stringify({ key: LIBRARY_INDEX_KEY, version: 1, records: packed }); },
      async put() {},
      async list() { throw new Error("KV.list is not allowed"); },
    },
  };
  const H = "https://www.azielcorpuslibrary.net";
  const rows = await collectSitemapRecords(env);
  const byId = Object.fromEntries(rows.map((r) => [r.record_id, r]));
  assert.equal(byId["AZDOC-A53F8E3052E2"].permalink, "/aziellibrary/cockroachdoctrine");
  assert.equal(byId["AZDOC-00000000C0DE"].permalink, "/azielcorpus/usersubmitted/user-paper-on-soil");
  assert.equal(byId["AZDOC-0000000D1000"].permalink, "");
  for (const xml of [await sitemapXml(env), await sitemapRecordsXml(env)]) {
    assert.match(xml, new RegExp("<loc>" + H + "/aziellibrary/cockroachdoctrine</loc><lastmod>2026-09-01</lastmod>"));
    assert.match(xml, new RegExp("<loc>" + H + "/azielcorpus/usersubmitted/user-paper-on-soil</loc><lastmod>2026-08-02</lastmod>"));
    // Existing /record/<id> entries stay listed for every row.
    for (const id of ["AZDOC-A53F8E3052E2", "AZDOC-00000000C0DE", "AZDOC-0000000D1000"]) {
      assert.match(xml, new RegExp("<loc>" + H + "/record/" + id + "</loc>"));
      assert.match(xml, new RegExp("<loc>" + H + "/record/" + id + "/llms\\.txt</loc>"));
    }
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    assert.equal(new Set(locs).size, locs.length, "no duplicate locs");
    const ownSlash = locs.filter((u) => u.startsWith(H) && u.endsWith("/") && u !== H + "/");
    assert.equal(ownSlash.length, 0, "no trailing-slash twins");
  }
});

test("rss.xml is one item per upload permalink and pubDate is the stored upload time", async () => {
  const packed = [
    { record_id: "AZDOC-A53F8E3052E2", title: "The Cockroach Doctrine", library: "aziel", author: "Aziel Eliab", created_utc: "2026-09-01T13:02:00Z", permalink_locked: true, permalink_slug: "cockroachdoctrine" },
    { record_id: "AZDOC-00000000AMP1", title: "Soil & <Roots>", library: "corpus", author: "Ada & Co", created_utc: "2026-08-02 04:15", subjects: "soil", permalink_locked: true, permalink_slug: "soil-roots" },
    { record_id: "AZDOC-NODATE000001", title: "Undated", library: "corpus", created_utc: "" },
    { record_id: "AZDOC-BADDATE0001", title: "Bad", library: "aziel", created_utc: "not-a-date", permalink_locked: true, permalink_slug: "bad-date" },
    { record_id: "AZDOC-D1DATE00001", title: "Dated In D1", library: "corpus", permalink_locked: true, permalink_slug: "dated-in-d1" },
  ];
  const d1Rows = [
    { record_id: "AZDOC-0000000D1000", created_utc: "2026-07-03T00:00:00Z", library: "aziel" },
    { record_id: "AZDOC-D1DATE00001", created_utc: "2026-06-15T08:00:00Z", library: "corpus" },
  ];
  const env = {
    DB: { prepare() { return { bind() { return this; }, async all() { return { success: true, results: d1Rows }; } }; } },
    DOWNLOADS: {
      async get() { return JSON.stringify({ key: LIBRARY_INDEX_KEY, version: 1, records: packed }); },
      async put() {},
      async list() { throw new Error("KV.list is not allowed"); },
    },
  };
  const H = "https://www.azielcorpuslibrary.net";
  const cockDate = new Date("2026-09-01T13:02:00Z").toUTCString();
  const soilDate = new Date("2026-08-02T04:15:00Z").toUTCString();
  const d1Date = new Date("2026-06-15T08:00:00Z").toUTCString();
  const xml = await rssXml(env);
  assert.match(xml, /<\?xml version="1.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<rss version="2.0"/);
  assert.match(xml, new RegExp("<atom:link href=\"" + H + RSS_PATH + "\" rel=\"self\" type=\"application/rss\\+xml\"/>"));
  assert.match(xml, /<lastBuildDate>/);
  assert.match(xml, new RegExp("<lastBuildDate>" + cockDate + "</lastBuildDate>"));
  assert.match(xml, new RegExp("<link>" + H + "/aziellibrary/cockroachdoctrine</link>"));
  assert.match(xml, new RegExp("<guid isPermaLink=\"true\">" + H + "/aziellibrary/cockroachdoctrine</guid>"));
  assert.match(xml, new RegExp("<pubDate>" + cockDate + "</pubDate>"));
  assert.match(xml, /<title>The Cockroach Doctrine<\/title>/);
  assert.match(xml, /<dc:creator>Aziel Eliab<\/dc:creator>/);
  assert.match(xml, /Filed 2026-09-01 13:02/);
  assert.match(xml, new RegExp("<link>" + H + "/azielcorpus/usersubmitted/soil-roots</link>"));
  assert.match(xml, new RegExp("<pubDate>" + soilDate + "</pubDate>"));
  assert.match(xml, /<title>Soil &amp; &lt;Roots&gt;<\/title>/);
  assert.doesNotMatch(xml, /Ada/);
  assert.match(xml, /Filed 2026-08-02 04:15/);
  assert.match(xml, new RegExp("<link>" + H + "/azielcorpus/usersubmitted/dated-in-d1</link>"));
  assert.match(xml, new RegExp("<pubDate>" + d1Date + "</pubDate>"));
  const cock = xml.indexOf("/aziellibrary/cockroachdoctrine");
  const soil = xml.indexOf("/azielcorpus/usersubmitted/soil-roots");
  const dated = xml.indexOf("/azielcorpus/usersubmitted/dated-in-d1");
  assert.ok(cock > 0 && cock < soil && soil < dated, "newest upload first");
  assert.equal((xml.match(/<item>/g) || []).length, 3);
  const creators = [...xml.matchAll(/<dc:creator>([^<]*)<\/dc:creator>/g)].map((m) => m[1]);
  assert.deepEqual(creators, ["Aziel Eliab"]);
  assert.doesNotMatch(xml, /<author>/);
  assert.doesNotMatch(xml, /undated|bad-date|AZDOC-NODATE|AZDOC-0000000D1000|\/record\/AZDOC/);
  const sm = await sitemapXml(env);
  assert.match(sm, new RegExp("<loc>" + H + RSS_PATH + "</loc><lastmod>2026-09-01</lastmod>"));
  assert.match(robotsTxt(), new RegExp("Allow: " + RSS_PATH));
  const { headMeta } = await import("./seo.js");
  assert.match(headMeta({ title: "Home", path: "/" }), /rel="alternate" href="https:\/\/www\.azielcorpuslibrary\.net\/rss\.xml" type="application\/rss\+xml" title="Aziel Digital Library uploads"/);
  assert.equal(citeDoc().rss, H + RSS_PATH);
  assert.match(llmsDoc("limit"), new RegExp(H.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + RSS_PATH.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  const atom = await atomDocument(env);
  const jsonFeed = await jsonFeedDocument(env);
  assert.match(atom.body, /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom">/);
  assert.equal((atom.body.match(/<entry>/g) || []).length, 3);
  assert.match(atom.body, new RegExp("<link href=\"" + H + "/aziellibrary/cockroachdoctrine\" rel=\"alternate\"/>"));
  assert.match(atom.body, /<author><name>Aziel Eliab<\/name><\/author>/);
  assert.doesNotMatch(atom.body, /Ada/);
  assert.match(atom.body, /Soil &amp; &lt;Roots&gt;/);
  const parsed = JSON.parse(jsonFeed.body);
  assert.equal(parsed.version, "https://jsonfeed.org/version/1.1");
  assert.equal(parsed.items.length, 3);
  assert.equal(parsed.items[0].url, H + "/aziellibrary/cockroachdoctrine");
  assert.equal(parsed.items[1].title, "Soil & <Roots>");
  assert.equal(parsed.items[0].authors[0].name, "Aziel Eliab");
  assert.equal(parsed.items[1].authors, undefined);
  assert.equal(parsed.items[0].date_published, "2026-09-01T13:02:00.000Z");
  assert.equal(parsed.items[2].url, H + "/azielcorpus/usersubmitted/dated-in-d1");
});

test("rss feed link stays in the head and out of the visible footer and body", async () => {
  const { headMeta, siteFooterHtml } = await import("./seo.js");
  const { page } = await import("./ui.js");
  const { filmTheaterHtml } = await import("./film.js");
  const footer = siteFooterHtml();
  assert.doesNotMatch(footer, /rss\.xml/i);
  assert.doesNotMatch(footer, />\s*rss\s*</i);
  const pages = [
    page("Corpus", "<p>Shelf</p>", { path: "/corpus", kind: "corpus" }),
    page("Search", "<p>Search</p>", { path: "/", kind: "search" }),
    page("Library", "<p>Shelf</p>", { path: "/aziel-library", kind: "aziel-library" }),
  ];
  for (const html of pages) {
    const split = html.toLowerCase().indexOf("</head>");
    assert.ok(split > 0, "page has a head");
    const head = html.slice(0, split);
    const body = html.slice(split);
    assert.match(head, /rel="alternate" href="https:\/\/www\.azielcorpuslibrary\.net\/rss\.xml" type="application\/rss\+xml"/);
    assert.doesNotMatch(body, /rss\.xml/i);
    assert.doesNotMatch(body, /href="[^"]*\/rss(?:\.xml)?"/i);
  }
  const film = filmTheaterHtml();
  const filmSplit = film.toLowerCase().indexOf("</head>");
  const filmHead = film.slice(0, filmSplit);
  const filmBody = film.slice(filmSplit);
  assert.match(filmHead, /rel="alternate" type="application\/rss\+xml" title="Aziel Digital Library uploads" href="https:\/\/www\.azielcorpuslibrary\.net\/rss\.xml"/);
  assert.doesNotMatch(filmBody, /rss\.xml/i);
  assert.doesNotMatch(filmBody, /href="[^"]*\/rss(?:\.xml)?"/i);
  assert.match(headMeta({ title: "Home", path: "/" }), /rel="alternate" href="https:\/\/www\.azielcorpuslibrary\.net\/rss\.xml"/);
});

function rssEnv(packed, d1Rows, { hiddenSql } = {}) {
  return {
    DB: {
      prepare(sql) {
        return {
          bind() { return this; },
          async all() {
            const text = String(sql || "");
            if (hiddenSql && /POISON_SUSPECT/.test(text)) return { success: true, results: hiddenSql };
            return { success: true, results: d1Rows || [] };
          },
        };
      },
    },
    DOWNLOADS: {
      async get() { return JSON.stringify({ key: LIBRARY_INDEX_KEY, version: 1, records: packed }); },
      async put() {},
      async list() { throw new Error("KV.list is not allowed"); },
    },
  };
}

test("rss omits impossible calendar days, empty created_utc, and hidden or quarantined rows", async () => {
  const packed = [
    { record_id: "AZDOC-FEB2800001", title: "Real February", library: "aziel", author: "Aziel Eliab", created_utc: "2026-02-28T00:00:00Z", permalink_locked: true, permalink_slug: "feb-twenty-eight" },
    { record_id: "AZDOC-FEB3000001", title: "February Thirty", library: "aziel", author: "Aziel Eliab", created_utc: "2026-02-30T12:00:00Z", permalink_locked: true, permalink_slug: "feb-thirty" },
    { record_id: "AZDOC-NOV3100001", title: "November Thirty One", library: "corpus", author: "Aziel Eliab", created_utc: "2026-11-31", permalink_locked: true, permalink_slug: "nov-thirty-one" },
    { record_id: "AZDOC-UPDATED001", title: "Updated Only", library: "aziel", author: "Aziel Eliab", created_utc: "", updated: "2026-03-01T00:00:00Z", ts: "2026-03-02T00:00:00Z", permalink_locked: true, permalink_slug: "updated-only" },
    { record_id: "AZDOC-TSONLY0001", title: "Timestamp Only", library: "corpus", author: "Aziel Eliab", updated: "2026-03-03T00:00:00Z", ts: "2026-03-04T00:00:00Z", permalink_locked: true, permalink_slug: "ts-only" },
    { record_id: "AZDOC-HIDDEN0001", title: "Hidden Paper", library: "aziel", author: "Aziel Eliab", created_utc: "2026-04-02T00:00:00Z", permalink_locked: true, permalink_slug: "hidden-paper" },
    { record_id: "AZDOC-QUAR000001", title: "Quarantine Paper", library: "corpus", author: "Aziel Eliab", created_utc: "2026-04-04T00:00:00Z", permalink_locked: true, permalink_slug: "quarantine-paper" },
    { record_id: "AZDOC-PACKPOISON", title: "Packed Poison", library: "corpus", author: "Aziel Eliab", created_utc: "2026-04-01T00:00:00Z", quarantine_status: "POISON_SUSPECT", permalink_locked: true, permalink_slug: "packed-poison" },
    { record_id: "AZDOC-SHELFHIDE1", title: "Shelf Hidden Flag", library: "aziel", author: "Aziel Eliab", created_utc: "2026-04-05T00:00:00Z", shelf_hidden: 1, permalink_locked: true, permalink_slug: "shelf-hidden-flag" },
    { record_id: "AZDOC-CLEAR00001", title: "Clear Paper", library: "corpus", author: "Aziel Eliab", created_utc: "2026-04-03T00:00:00Z", shelf_hidden: 0, quarantine_status: "CLEAR", permalink_locked: true, permalink_slug: "clear-paper" },
  ];
  const hiddenSql = [
    { record_id: "AZDOC-HIDDEN0001", shelf_hidden: 1, quarantine_status: "CLEAR" },
    { record_id: "AZDOC-QUAR000001", shelf_hidden: 0, quarantine_status: "QUARANTINE" },
  ];
  const xml = await rssXml(rssEnv(packed, [], { hiddenSql }));
  assert.match(xml, /\/aziellibrary\/feb-twenty-eight/);
  assert.match(xml, /\/azielcorpus\/usersubmitted\/clear-paper/);
  assert.match(xml, /<pubDate>Sat, 28 Feb 2026 00:00:00 GMT<\/pubDate>/);
  for (const slug of ["feb-thirty", "nov-thirty-one", "updated-only", "ts-only", "hidden-paper", "quarantine-paper", "packed-poison", "shelf-hidden-flag"]) {
    assert.doesNotMatch(xml, new RegExp(slug), slug);
  }
  assert.equal((xml.match(/<item>/g) || []).length, 2);
});

test("/rss and /feed permanently redirect to the canonical feed", async () => {
  const worker = (await import("./index.js")).default;
  const canonical = "https://www.azielcorpuslibrary.net/rss.xml";
  for (const path of ["/rss", "/feed", "/rss/", "/feed/"]) {
    for (const method of ["GET", "HEAD"]) {
      const res = await worker.fetch(new Request("https://www.azielcorpuslibrary.net" + path, { method }), {}, {});
      assert.ok(res.status === 308 || res.status === 301, path + " " + method + " " + res.status);
      const loc = res.headers.get("Location") || "";
      assert.ok(loc === "/rss.xml" || loc === canonical, path + " Location " + loc);
    }
  }
});

test("cite and llms prefer a live software stamp and ignore the retired bake", () => {
  const retired = citeDoc(null, {
    sot: { git: "231b02f", git_full: "231b02fcbb7b50fbd52762a49329042bc1715fe9", version_id: "a8f7fdc9", version: "2.0.0-rc1", branch: "main" },
  });
  assert.equal(retired.runtime_git, "ce673365");
  assert.equal(retired.runtime_version_id, "eaf0b54c-1e5b-4d54-a582-25c5cdc09f92");
  assert.equal(retired.runtime_stamp_source, "baked-fallback");
  assert.equal(retired.mesh_get_enables, false);

  const live = {
    git: "ce673365",
    git_full: "ce673365700d41fc604292ab2b92b1b1ca504016",
    version_id: "eaf0b54c-1e5b-4d54-a582-25c5cdc09f92",
    source: "live",
  };
  const cite = citeDoc(null, {
    sot: { git: "abcdef0", git_full: "abcdef0123456789abcdef0123456789abcdef01", version_id: "aaaaaaaa", branch: "main" },
  }, live);
  assert.equal(cite.runtime_git, "ce673365");
  assert.equal(cite.runtime_version_id, "eaf0b54c-1e5b-4d54-a582-25c5cdc09f92");
  assert.equal(cite.runtime_stamp_source, "live");
  assert.equal(cite.runtime_git_source, undefined);
  assert.equal(cite.runtime_version_id_source, undefined);
  assert.equal(cite.runtime_launch.sot.git, "ce673365");
  const separated = citeDoc(null, null, {
    ...live,
    git_sha_source: "deploy_var",
    version_id_source: "cf_version_metadata",
  });
  assert.equal(separated.runtime_git, "ce673365");
  assert.equal(separated.runtime_version, "2.0.0-rc1");
  assert.equal(separated.public_version_source, "GET /v1/software catalog.version");
  assert.equal(separated.runtime_git_source, "deploy_var");
  assert.equal(separated.runtime_version_id_source, "cf_version_metadata");
  assert.equal(separated.runtime_launch.sot.git_sha_source, "deploy_var");
  assert.equal(separated.runtime_launch.sot.version_id_source, "cf_version_metadata");
  assert.equal(separated.runtime_launch.sot.version, "2.0.0-rc1");
  assert.equal(separated.runtime_stamp_observed, true);
  assert.equal(separated.runtime_stamp_current, true);
  assert.equal(separated.runtime_stamp_floor, false);
  assert.equal(separated.runtime_stamp_observed_at, null);
  assert.equal(separated.runtime_launch.sot.live, true);
  assert.equal(separated.runtime_launch.sot.observed, true);
  assert.equal(separated.runtime_launch.sot.current, true);
  assert.equal(separated.runtime_launch.sot.floor, false);
  assert.notEqual(separated.runtime_version_id, separated.runtime_version);
  assert.match(cite.runtime_stamp_duty, /Cos LIVE restamp duty/);

  const llms = llmsDoc("LIMIT", null, live);
  assert.match(llms, /ce673365/);
  assert.match(llms, /eaf0b54c-1e5b-4d54-a582-25c5cdc09f92/);
  assert.match(llms, /Cos LIVE restamp duty/);
  assert.match(llms, /GET \/v1\/mesh never enables/);
  assert.match(llms, /Remain-OFF/);
  assert.match(llms, /read-only QNM ON/);
  assert.doesNotMatch(llms, /231b02f/);
  assert.doesNotMatch(llms, /a8f7fdc9/);
});
