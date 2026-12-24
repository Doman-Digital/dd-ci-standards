// CI-050: client sites keep their counters and caches on their own Cloudflare account; a use of Upstash fails (upstash.json, DOM-19622).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { CHECKS, nameHash, upstashReads } from "../lib/rules.mjs";
import { loadFsView } from "../lib/view.mjs";
import { runDoctor } from "../lib/engine.mjs";

const cfg = JSON.parse(readFileSync(new URL("../upstash.json", import.meta.url), "utf8"));
const rulebook = JSON.parse(readFileSync(new URL("../rules.json", import.meta.url), "utf8"));

test("nobody is excepted, and nobody can be: the rule warns everyone, then fails everyone", () => {
  assert.equal("exceptions" in cfg, false);
  const rule = rulebook.rules.find((r) => r.id === "CI-050");
  assert.equal(rule.enforce_from, "2027-02-15", "bring it forward when the last site has moved; never push it back without the founder");
});

test("a permanent row is a detector or history that cannot change", () => {
  for (const p of cfg.permanent) assert.match(p.reason, /^(?:detector|history): /, p.path);
  assert.ok(cfg.permanent.length <= 3, "a site that uses Upstash moves; it gets no row");
});

test("what counts as a use: a quoted package and a key's name, not a comment or the vendor's name", () => {
  assert.deepEqual(upstashReads('import { Redis } from "@upstash/redis";\n').map((r) => r.kind), ["package"]);
  assert.deepEqual(upstashReads('    "@upstash/ratelimit": "2.0.0",\n').map((r) => r.kind), ["package"]);
  assert.deepEqual(upstashReads("const url = process.env.KV_REST_API_URL;\n").map((r) => r.kind), ["key"]);
  assert.deepEqual(upstashReads('import { kv } from "@vercel/kv";\n').map((r) => r.kind), ["package"]);
  assert.deepEqual(upstashReads('const base = "https://some-store-1.upstash.io";\n').map((r) => r.kind), ["host"]);
  assert.deepEqual(upstashReads("UPSTASH_REDIS_REST_TOKEN=\n").map((r) => r.kind), ["key"]);
  assert.deepEqual(upstashReads("// was @upstash/redis, with KV_REST_API_URL\n# KV_REST_API_TOKEN\n * '@upstash/redis'\n"), []);
  assert.deepEqual(upstashReads('const was = "Upstash";\n'), []);
  assert.deepEqual(upstashReads('{ "name": "@upstash/cli" }\n'), [], "the vendor's command line tool is no store");
});

const plant = (files, repoName = "acme-site", today = "2027-02-15") => {
  const dir = mkdtempSync(join(tmpdir(), "ci-050-"));
  execFileSync("git", ["init", "-q", dir]);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  execFileSync("git", ["-C", dir, "add", "-A"]);
  const ctx = { today, kind: "client-site", visibility: "private", repoName };
  return runDoctor(loadFsView(dir), rulebook, ctx).findings.filter((f) => f.rule === "CI-050");
};

for (const [what, path, text] of [
  ["a package", "astro/package.json", '{ "dependencies": { "@upstash/redis": "1.35.0" } }\n'],
  ["an import", "src/lib/limits.ts", "import { Ratelimit } from '@upstash/ratelimit';\n"],
  ["a key read in code", "src/lib/kv.ts", "export const url = process.env.KV_REST_API_URL;\n"],
  ["a workflow passing the key", ".github/workflows/deploy.yml", "on: push\nenv:\n  KV_REST_API_TOKEN: x\n"],
]) {
  test(`planted: ${what} fails from 15 February 2027, and warns before`, () => {
    assert.deepEqual(plant({ [path]: text }).map((f) => [f.file, f.level]), [[path, "enforce"]]);
    assert.deepEqual(plant({ [path]: text }, "acme-site", "2027-02-14").map((f) => f.level), ["warn"]);
  });
}

test("clean: the shared store, a document, a comment and a test pass", () => {
  assert.deepEqual(
    plant({
      "src/limits.ts": "// replaced @upstash/ratelimit\nimport { guardStore } from '@domandigital/guard-store';\n",
      "docs/limits.md": "KV_REST_API_URL is no longer used.\n",
      "src/limits.test.ts": 'process.env.KV_REST_API_URL = "x";\n',
    }),
    [],
  );
});

test("a permanent row covers one file in one of our own repos", () => {
  const made = { ...cfg, salt: "s", permanent: [{ repo: nameHash("s", "kit"), path: "tools.json" }] };
  const run = (path, repoName) =>
    CHECKS["CI-050"]({ upstash: [{ path, text: 'import "@upstash/redis";\n' }], workflows: [], actions: [] }, { repoName, upstashRetired: made }).length;
  assert.equal(run("tools.json", "kit"), 0);
  assert.equal(run("other.json", "kit"), 1);
  assert.equal(run("tools.json", "shop"), 1);
});

test("the rulebook passes its own rule", () => {
  const root = new URL("..", import.meta.url).pathname;
  assert.deepEqual(CHECKS["CI-050"](loadFsView(root), { today: "2027-06-01", repoName: "dd-ci-standards" }), []);
});
