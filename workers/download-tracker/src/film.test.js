import test from "node:test";
import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FILM_GRAIN_PATH,
  FILM_MP4_PATH,
  FILM_POSTER_PATH,
  LIBRARY_HUB_PATH,
  filmTheaterHtml,
  libraryHubRedirect,
} from "./film.js";
import { dualNodesCounts, resetMeshDualLastGood } from "./mesh.js";
import { isLoopbackHost, requestUrl, runtimeBinding, unavailableResponse } from "./fixtures/hermetic-observe.js";

const root = dirname(fileURLToPath(import.meta.url));
const BANNED = /Collin Horton|legalName|homeLocation|familyName|grok\.me|__grok/;

test("film theater document is the front door only", () => {
  const html = filmTheaterHtml();
  assert.match(html, /<main class="theater">/);
  assert.doesNotMatch(html, /id="Nodes"/);
  assert.doesNotMatch(html, /id="LiveNodes"/);
  assert.doesNotMatch(html, /class="statbar"/);
  assert.match(html, /What matters is the record\./);
  assert.match(html, /Not the name\./);
  assert.match(html, /I do not ask you to believe a name\./);
  assert.match(html, /If the files hold, the name was never the point\./);
  assert.match(html, new RegExp('class="enter" href="' + LIBRARY_HUB_PATH + '"'));
  assert.match(html, new RegExp('href="' + LIBRARY_HUB_PATH + '">www\\.azielcorpuslibrary\\.net'));
  assert.match(html, /href="\/corpus">corpus/);
  const doors = html.match(/<nav class="doors"[\s\S]*?<\/nav>/)[0];
  assert.deepEqual(
    [...doors.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => [m[1], m[2]]),
    [
      ["/search", "www.azielcorpuslibrary.net"],
      ["/corpus", "corpus"],
      ["/voynich", "voynich"],
      ["/receipts", "receipts"],
      ["https://www.azieleliab.com/", "www.azieleliab.com"],
    ],
  );
  assert.doesNotMatch(doors, /godlock\.uk|hedidntjump|vibelock\.workers\.dev|furnaceisntfree|timetounsealthebook/);
  assert.match(html, /href="https:\/\/www\.azieleliab\.com\/"/);
  assert.match(html, new RegExp(FILM_MP4_PATH.replace(/\//g, "\\/")));
  assert.match(html, new RegExp(FILM_POSTER_PATH.replace(/\//g, "\\/")));
  assert.match(html, new RegExp(FILM_GRAIN_PATH.replace(/\//g, "\\/")));
  assert.match(html, /property="og:image" content="https:\/\/www\.azielcorpuslibrary\.net\/cards\/home\.png"/);
  assert.match(html, /property="og:image:width" content="1200"/);
  assert.match(html, /property="og:image:height" content="630"/);
  assert.match(html, /property="og:image:alt" content="Aziel Corpus Library share card/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.match(html, /name="twitter:image" content="https:\/\/www\.azielcorpuslibrary\.net\/cards\/home\.png"/);
  assert.doesNotMatch(html, /property="og:image" content="[^"]*\/film\/og\.jpg"/);
  const alts = [...html.matchAll(/og:image:alt" content="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(alts.length);
  for (const alt of alts) assert.doesNotMatch(alt, /Indiana|Collin Horton|15:20/);
  assert.match(html, /https:\/\/www\.azieleliab\.com\/#aziel/);
  const head = html.slice(0, html.indexOf("</head>"));
  const body = html.slice(html.indexOf("<body>"), html.lastIndexOf("</body>"));
  const ld = JSON.parse(head.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
  const person = ld["@graph"].find((node) => node["@type"] === "Person");
  const site = ld["@graph"].find((node) => node["@type"] === "WebSite");
  assert.equal(person["@id"], "https://www.azieleliab.com/#aziel");
  assert.equal(person.name, "Aziel Eliab");
  assert.deepEqual(person.alternateName.slice(0, 5), [
    "Aziel Elroi Eliab",
    "AzielEliab",
    "azieleliab",
    "The Revealer of the Sealed",
    "Elias Artista",
  ]);
  assert.equal(person.jobTitle[0], "Digital rights activist");
  assert.equal(person.hasOccupation[0].name, "Digital rights activist");
  assert.match(person.disambiguatingDescription, /one living person/);
  assert.ok(person.workExample.some((work) => work.name.startsWith("Webslinger (")));
  const triad = person.workExample.find((work) => work["@id"] === "https://www.azieleliab.com/#az-triad");
  assert.equal(triad.hasPart.length, 3);
  assert.deepEqual(triad.creator, { "@id": "https://www.azieleliab.com/#aziel" });
  assert.deepEqual(site.author, { "@id": "https://www.azieleliab.com/#aziel" });
  assert.deepEqual(site.creator, { "@id": "https://www.azieleliab.com/#aziel" });
  assert.doesNotMatch(body, /workExample|Digital rights activist|Webslinger/);
  assert.doesNotMatch(html, /class="brandrow"/);
  assert.doesNotMatch(html, /class="wrap"/);
  assert.doesNotMatch(html, /sigilNav/);
  assert.doesNotMatch(html, /Search the libraries/);
  assert.doesNotMatch(html, /class="soft-card"/);
  assert.doesNotMatch(body, /<h1>Softwares/);
  assert.match(body, /href="https:\/\/furnaceisntfree\.com\/"/);
  assert.match(body, /href="https:\/\/furnaceisntfree\.com\/aziel\/"/);
  assert.match(body, /href="https:\/\/timetounsealthebook\.net\/"/);
  assert.match(body, /href="https:\/\/whitestone\.vibelock\.workers\.dev\/"/);
  assert.match(body, /href="https:\/\/trades-runtime\.vibelock\.workers\.dev\/"/);
  assert.match(body, /href="https:\/\/miragegrid\.vibelock\.workers\.dev\/"/);
  assert.match(body, /href="https:\/\/glama\.ai\/mcp\/servers\/AzielEliab\/trades-runtime"/);
  assert.doesNotMatch(html, BANNED);
  assert.equal(html.split("<main").length - 1, 1);
});

test("library queries on / redirect to the search hub", () => {
  assert.equal(libraryHubRedirect("https://www.azielcorpuslibrary.net/"), "");
  assert.equal(libraryHubRedirect("https://www.azielcorpuslibrary.net/?"), "");
  assert.equal(
    libraryHubRedirect("https://www.azielcorpuslibrary.net/?q=Florence"),
    "/search?q=Florence"
  );
  assert.equal(
    libraryHubRedirect("https://www.azielcorpuslibrary.net/?domain=Law&subject=Record"),
    "/search?domain=Law&subject=Record"
  );
  assert.equal(
    libraryHubRedirect("https://www.azielcorpuslibrary.net/?received=held"),
    "/search?received=held"
  );
  assert.equal(libraryHubRedirect("https://www.azielcorpuslibrary.net/search?q=Florence"), "");
  assert.equal(libraryHubRedirect("https://www.azielcorpuslibrary.net/corpus"), "");
});

test("pilot film assets are hosted beside the Worker", async () => {
  const pub = join(root, "../public");
  for (const rel of ["film/aziel-corpus-the-record.mp4", "film/corpus-poster.jpg", "film/grain.png", "film/og.jpg"]) {
    await access(join(pub, rel));
  }
});

function downloadsKv() {
  let views = 0;
  return {
    views: () => views,
    kv: {
      async get() { return null; },
      async put(key) { if (String(key).includes("views")) views += 1; },
      async list() { throw new Error("no list"); },
    },
  };
}

test("GET / is the film and GET /search keeps the library hub", async () => {
  const { default: worker } = await import("./index.js");
  resetMeshDualLastGood();
  const store = downloadsKv();
  const env = { DOWNLOADS: store.kv };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = requestUrl(input);
    let host = "";
    try { host = new URL(url).hostname; } catch { host = ""; }
    if (isLoopbackHost(host)) return origFetch(input, init);
    return unavailableResponse();
  };
  const readViews = () => store.views();
  try {
  const home = await worker.fetch(
    new Request("https://www.azielcorpuslibrary.net/", { headers: { "User-Agent": "Mozilla/5.0" } }),
    env,
    {}
  );
  assert.equal(home.status, 200);
  assert.match(home.headers.get("content-type") || "", /text\/html/);
  assert.equal(home.headers.get("Strict-Transport-Security"), "max-age=31536000; includeSubDomains");
  assert.equal(home.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(home.headers.get("X-Frame-Options"), "DENY");
  assert.equal(home.headers.get("Content-Signal"), "search=yes, ai-input=yes, ai-train=yes");
  const homeCsp = home.headers.get("Content-Security-Policy") || "";
  assert.match(homeCsp, /script-src 'unsafe-inline'/);
  assert.match(homeCsp, /frame-ancestors 'none'/);
  assert.match(homeCsp, /media-src 'self'/);
  const theater = await home.text();
  assert.match(theater, /<main class="theater">/);
  assert.match(theater, /<script>/);
  assert.match(theater, /class="enter" href="\/search"/);
  assert.doesNotMatch(theater, /class="brandrow"/);
  assert.doesNotMatch(theater, /id="Nodes"/);
  assert.doesNotMatch(theater, /id="LiveNodes"/);
  assert.doesNotMatch(theater, /class="statbar"/);
  assert.doesNotMatch(theater, /Search the libraries/);
  assert.doesNotMatch(theater, /class="soft-card"/);
  assert.ok(readViews() >= 1);

  const head = await worker.fetch(
    new Request("https://www.azielcorpuslibrary.net/", { method: "HEAD", headers: { "User-Agent": "Mozilla/5.0" } }),
    env,
    {}
  );
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("Strict-Transport-Security"), "max-age=31536000; includeSubDomains");
  assert.match(head.headers.get("Content-Security-Policy") || "", /script-src 'unsafe-inline'/);
  assert.equal(await head.text(), "");

  const apex = await worker.fetch(
    new Request("https://azielcorpuslibrary.net/", { method: "HEAD", headers: { "User-Agent": "Mozilla/5.0" } }),
    env,
    {}
  );
  assert.equal(apex.status, 301);
  assert.equal(apex.headers.get("location"), "https://www.azielcorpuslibrary.net/");

  const moved = await worker.fetch(
    new Request("https://www.azielcorpuslibrary.net/?q=Florence", { headers: { "User-Agent": "Mozilla/5.0" } }),
    env,
    {}
  );
  assert.equal(moved.status, 302);
  assert.equal(moved.headers.get("location"), "/search?q=Florence");

  const search = await worker.fetch(
    new Request("https://www.azielcorpuslibrary.net/search", { headers: { "User-Agent": "Mozilla/5.0" } }),
    env,
    {}
  );
  assert.equal(search.status, 200);
  const hub = await search.text();
  assert.match(hub, /<h1>Search the libraries<\/h1>/);
  assert.match(hub, /class="brandrow nav1"/);
  assert.match(hub, /href="\/search">Search</);
  assert.match(hub, /action="\/search"/);
  assert.match(hub, /id="Nodes">\u2014</);
  assert.match(hub, /id="LiveNodes">\u2014</);
  assert.doesNotMatch(hub, /id="Nodes">0</);
  assert.doesNotMatch(hub, /id="LiveNodes">0</);
  assert.doesNotMatch(hub, /<main class="theater">/);
  assert.doesNotMatch(hub, /class="enter"/);
  } finally {
    globalThis.fetch = origFetch;
    resetMeshDualLastGood();
  }
});

test("GET /search paints a real mesh pair and does not turn it into an em dash", async () => {
  const { default: worker } = await import("./index.js");
  resetMeshDualLastGood();
  const doc = {
    human_mesh_users: 4,
    human_uses: 2,
    nodes: 6,
    live_nodes: 5,
    includes_site_viewers: true,
    site_live_viewers: 1,
    live_nodes_plane: "human-mesh-users-site-viewers",
    software_nodes: 41,
  };
  const pair = dualNodesCounts(doc);
  assert.ok(pair.nodes > 0 && pair.liveNodes > 0);
  assert.notEqual(pair.liveNodes, 41);
  const env = {
    DOWNLOADS: downloadsKv().kv,
    AZIEL_RUNTIME: runtimeBinding(async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/v1/mesh") {
        return new Response(JSON.stringify(doc), {
          status: 200,
          headers: { "Content-Type": "application/json", "X-Aziel-Fixture": "observed" },
        });
      }
      return unavailableResponse();
    }),
  };
  try {
    const search = await worker.fetch(
      new Request("https://www.azielcorpuslibrary.net/search", { headers: { "User-Agent": "Mozilla/5.0" } }),
      env,
      {}
    );
    assert.equal(search.status, 200);
    const hub = await search.text();
    assert.match(hub, new RegExp('id="Nodes">' + pair.nodes + "<"));
    assert.match(hub, new RegExp('id="LiveNodes">' + pair.liveNodes + "<"));
    assert.doesNotMatch(hub, /id="Nodes">\u2014</);
    assert.doesNotMatch(hub, /id="Nodes">0</);
    assert.doesNotMatch(hub, /id="LiveNodes">0</);
  } finally {
    resetMeshDualLastGood();
  }
});
