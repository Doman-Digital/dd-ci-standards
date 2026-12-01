// Renovate regenerates lockfiles with Corepack's pnpm. A folder with no packageManager field got the
// latest pnpm (12.25.1, 1 December 2026), which ignores package.json "pnpm.overrides", so the
// lockfile lost its security overrides (meridian deploy/cloudflare). renovate.yml sets Corepack's
// global default to the fleet's pnpm major, the one below default.json's pnpm cap.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const wf = readFileSync(new URL("../.github/workflows/renovate.yml", import.meta.url), "utf8");
const preset = JSON.parse(readFileSync(new URL("../default.json", import.meta.url), "utf8"));
const job = wf.slice(wf.indexOf("\n  renovate:\n"), wf.indexOf("\n  tooling-list:"));

test("Corepack's default pnpm is the major below default.json's pnpm cap", () => {
  const cap = preset.packageRules.find((r) => r.matchPackageNames?.includes("pnpm"))?.allowedVersions;
  assert.match(cap ?? "", /^<\d+$/);
  const below = Number(cap.slice(1)) - 1;
  const m = job.match(/\n {8}run: corepack install -g pnpm@(\d+)\n/);
  assert.ok(m, "renovate.yml must set a global pnpm default with corepack install -g");
  assert.equal(Number(m[1]), below, "move the default with the cap");
});

test("the default is set after corepack enable and before Renovate runs", () => {
  const enable = job.indexOf("run: corepack enable");
  const dflt = job.indexOf("run: corepack install -g pnpm@");
  const run = job.indexOf("name: Run Renovate");
  assert.ok(enable > 0 && enable < dflt && dflt < run);
});
