import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const workflowDir = fileURLToPath(new URL("../../../.github/workflows/", import.meta.url));

test("workflow actions are pinned to commit SHAs", () => {
  const files = readdirSync(workflowDir).filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"));
  assert.ok(files.length >= 1);
  const uses = [];
  for (const name of files) {
    const src = readFileSync(workflowDir + name, "utf8");
    for (const match of src.matchAll(/uses:\s*['"]?([^'"\s#]+)/g)) uses.push(match[1]);
  }
  assert.deepEqual(uses, [
    "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
    "cloudflare/wrangler-action@9acf94ace14e7dc412b076f2c5c20b8ce93c79cd",
  ]);
  for (const ref of uses) {
    assert.match(ref, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    assert.equal(ref.includes("@v"), false);
  }
});
