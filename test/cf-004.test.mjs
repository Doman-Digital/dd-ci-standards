// CF-004: an OpenNext app's source maps stay off Cloudflare (DOM-18260).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { CHECKS, parseJsonc, servesOpenNext, sourceMapGaps } from "../lib/rules.mjs";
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

test("a checkout: every wrangler* config of an OpenNext app is read, other Workers are left alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "cf-004-"));
  for (const [path, text] of Object.entries({
    "apps/web/wrangler.app.jsonc": config(),
    "apps/portal/wrangler.jsonc": config('"upload_source_maps": false,'),
    "apps/portal/package.json": '{\n  "scripts": {\n    "deploy": "opennextjs-cloudflare deploy --upload-source-maps"\n  }\n}\n',
    "apps/cron/wrangler.jsonc": '{ "name": "cron", "main": "src/index.ts" }\n',
    "apps/web/.open-next/wrangler.jsonc": config(),
    ".github/workflows/deploy.yml": "on:\n  push:\njobs:\n  d:\n    steps:\n      - run: pnpm exec opennextjs-cloudflare deploy --upload-source-maps\n      - run: pnpm exec opennextjs-cloudflare deploy --upload-source-maps=false\n      - run: pnpm exec wrangler deploy --upload-source-maps\n",
  })) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const view = loadFsView(dir);
  assert.deepEqual(view.wrangler.map((w) => w.path).sort(), ["apps/cron/wrangler.jsonc", "apps/portal/wrangler.jsonc"], "CF-001 to CF-003 still read the plain names only");
  assert.deepEqual(CHECKS["CF-004"](view).map((f) => [f.file, f.line]).sort(), [
    [".github/workflows/deploy.yml", 6],
    ["apps/portal/package.json", 3],
    ["apps/web/wrangler.app.jsonc", undefined],
  ]);
});
