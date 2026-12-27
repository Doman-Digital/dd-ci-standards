// CF-004: an OpenNext app's source maps stay off Cloudflare (DOM-18260).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { CHECKS, parseJsonc, servesOpenNext, sourceMapFlagLines, sourceMapGaps } from "../lib/rules.mjs";
import { loadFsView } from "../lib/view.mjs";

const config = (extra = "", env = "") => `{
  // OpenNext portal
  "name": "demo", /* the Worker */
  "main": "cloudflare/worker.ts",
  "assets": { "directory": ".open-next/assets", "binding": "ASSETS" },
  "vars": { "SITE": "https://demo.example/a,}" },
  ${extra}
  "env": { "staging": { "name": "demo-staging", ${env} } },
}
`;

test("the setting has to be exactly false at the top level, and no env may undo it", () => {
  assert.deepEqual(sourceMapGaps("wrangler.jsonc", config('"upload_source_maps": false,')), []);
  assert.deepEqual(sourceMapGaps("wrangler.jsonc", config('"upload_source_maps": false,', '"upload_source_maps": false')), []);
  for (const bad of ["", '"upload_source_maps": true,', '"upload_source_maps": "false",', '// "upload_source_maps": false,'])
    assert.equal(sourceMapGaps("wrangler.jsonc", config(bad)).length, 1, bad || "missing");
  assert.match(sourceMapGaps("wrangler.jsonc", config('"upload_source_maps": false,', '"upload_source_maps": true'))[0], /env\.staging/);
  assert.equal(sourceMapGaps("wrangler.jsonc", config("", '"upload_source_maps": false')).length, 1, "an env's own line does not cover the top level");
  assert.equal(sourceMapGaps("wrangler.jsonc", "{ not json .open-next").length, 1);
});

test("a TOML config is read the same way", () => {
  const toml = (top, env = "") => `name = "demo"\n${top}\n[assets]\ndirectory = ".open-next/assets"\n[env.staging]\n${env}\n`;
  assert.deepEqual(sourceMapGaps("wrangler.toml", toml("upload_source_maps = false # DOM-1")), []);
  assert.equal(sourceMapGaps("wrangler.toml", toml("# upload_source_maps = false")).length, 1);
  assert.equal(sourceMapGaps("wrangler.toml", toml("", "upload_source_maps = false")).length, 1);
  assert.equal(sourceMapGaps("wrangler.toml", toml("upload_source_maps = false", "upload_source_maps = true")).length, 1);
});

test("text inside quotes survives the comment strip", () => {
  assert.equal(parseJsonc(config()).vars.SITE, "https://demo.example/a,}");
});

test("a comment that names the build does not make a Worker an OpenNext app", () => {
  assert.equal(servesOpenNext("wrangler.jsonc", '{ "main": "a.ts" // not .open-next\n}'), false);
  assert.equal(servesOpenNext("wrangler.jsonc", config()), true);
});

test("the flag counts on a real deploy, not in a dry run, a comment or when it is false", () => {
  const sh = (s) => sourceMapFlagLines("scripts/deploy.sh", s);
  assert.deepEqual(sh('pnpm exec wrangler deploy --outdir "$out" --upload-source-maps\n'), [1]);
  assert.deepEqual(sh("wrangler deploy \\\n  --var A:b \\\n  --upload-source-maps\n"), [3]);
  assert.deepEqual(sh("wrangler deploy --dry-run \\\n  --upload-source-maps\nwrangler deploy\n"), []);
  assert.deepEqual(sh("wrangler deploy --dry-run\nwrangler deploy --upload-source-maps\n"), [2], "a dry run on another line does not excuse it");
  assert.deepEqual(sh("# wrangler deploy --upload-source-maps\nwrangler deploy --upload-source-maps=false\n"), []);
  assert.deepEqual(sourceMapFlagLines("cf.mjs", "// --upload-source-maps\nrun([\n  'deploy',\n  '--dry-run',\n  '--upload-source-maps',\n]);\n"), []);
  assert.deepEqual(sourceMapFlagLines("cf.mjs", "run([\n  'deploy',\n  '--upload-source-maps',\n]);\n"), [3]);
});

test("a checkout: every wrangler* config, script and workflow of a repo with an OpenNext app is read", () => {
  const dir = mkdtempSync(join(tmpdir(), "cf-004-"));
  execFileSync("git", ["init", "-q", dir]);
  const files = {
    "apps/web/wrangler.app.jsonc": config(),
    "apps/portal/wrangler.jsonc": config('"upload_source_maps": false,'),
    "apps/portal/package.json": '{\n  "scripts": {\n    "deploy": "opennextjs-cloudflare deploy --upload-source-maps"\n  }\n}\n',
    "apps/cron/wrangler.jsonc": '{ "name": "cron", "main": "src/index.ts" }\n',
    "apps/web/.open-next/wrangler.jsonc": config(),
    "scripts/cf-deploy.sh": "wrangler deploy --upload-source-maps\n",
    "scripts/cf-deploy.test.mjs": "assert.match(s, /--upload-source-maps/);\n",
    ".github/workflows/deploy.yml": "on:\n  push:\njobs:\n  d:\n    steps:\n      - run: pnpm exec wrangler deploy --upload-source-maps\n",
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  execFileSync("git", ["-C", dir, "add", "-A", "-f"]);
  const view = loadFsView(dir);
  assert.deepEqual(view.wrangler.map((w) => w.path).sort(), ["apps/cron/wrangler.jsonc", "apps/portal/wrangler.jsonc"], "CF-001 to CF-003 still read the plain names only");
  assert.deepEqual(CHECKS["CF-004"](view).map((f) => [f.file, f.line]).sort(), [
    [".github/workflows/deploy.yml", 6],
    ["apps/portal/package.json", 3],
    ["apps/web/wrangler.app.jsonc", undefined],
    ["scripts/cf-deploy.sh", 1],
  ]);
  assert.deepEqual(CHECKS["CF-004"]({ ...view, openNext: [] }), [], "a repo with no OpenNext app may send its maps");
});
