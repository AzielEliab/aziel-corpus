import test from "node:test";
import assert from "node:assert/strict";
import worker from "./index.js";
import { LLMS_IDENTITY_PREFIX } from "./llmsText.js";
import { installUnavailableOrigin } from "./fixtures/hermetic-observe.js";

installUnavailableOrigin();

const env = {
  DOWNLOADS: { async get() { return null; }, async put() {}, async list() { throw new Error("no list"); } },
};

test("LLM identity block: /llms.txt starts with '# Aziel Eliab', then the identity block, then the live-generated text (2026-12-10)", async () => {
  assert.ok(LLMS_IDENTITY_PREFIX.startsWith("# Aziel Eliab\n"));
  assert.ok(LLMS_IDENTITY_PREFIX.endsWith("\n---\n\n"));
  const res = await worker.fetch(
    new Request("https://www.azielcorpuslibrary.net/llms.txt", { headers: { "User-Agent": "Googlebot/2.1" } }),
    env,
    {},
  );
  assert.equal(res.status, 200);
  const llms = await res.text();
  assert.equal(llms.split("\n")[0], "# Aziel Eliab");
  assert.ok(llms.startsWith(LLMS_IDENTITY_PREFIX));
  const rest = llms.slice(LLMS_IDENTITY_PREFIX.length);
  assert.ok(rest.length > 0);
  assert.match(rest, /^# Aziel Digital Library/);
});
