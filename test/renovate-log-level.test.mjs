// This repository is public, and so are its run logs. Renovate's debug and trace levels write out what it read in every
// repository, so the workflow runs at info: what it opened, closed or would have done, and its warnings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const wf = readFileSync(new URL("../.github/workflows/renovate.yml", import.meta.url), "utf8");

test("Renovate's public run log stays at info or quieter", () => {
  const levels = [...wf.matchAll(/^\s*(?:RENOVATE_)?LOG_(?:FILE_)?LEVEL:\s*(.+?)\s*$/gm)].map((m) => m[1]);
  assert.ok(levels.length > 0, "set LOG_LEVEL in renovate.yml");
  for (const level of levels) assert.match(level, /^["']?(?:info|warn|error|fatal)["']?$/);
  assert.doesNotMatch(wf, /ACTIONS_STEP_DEBUG|--log-level|LOG_FILE:|LOG_CONTEXT:/);
});
