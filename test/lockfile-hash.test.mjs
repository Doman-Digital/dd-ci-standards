import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// DOM-487: `hashFiles('**/pnpm-lock.yaml')` made the Actions runner walk every
// node_modules folder a self-hosted runner keeps in its workspace, and the
// "Restore Playwright browsers" post-step timed out after 120 seconds
// (journey-capture, 7 December 2026, run 47927153959). A shared workflow names
// its lockfile by one exact path, never by a `**/` pattern.
const root = new URL("..", import.meta.url).pathname;
const files = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.ya?ml$/.test(name)) files.push(path);
  }
};
for (const dir of [".github", "doctor", "gitleaks", "visual"]) {
  try { walk(join(root, dir)); } catch { /* the folder may not exist */ }
}

/** Every hashFiles(...) call that starts a pattern with `**`, in any quoting. */
const walksEverything = /hashFiles\(\s*(?:'\*\*|"\*\*|`\*\*)/;

test("shared workflows and actions are read by this guard", () => {
  assert.ok(files.some((f) => f.endsWith("playwright-journeys.yml")), "playwright-journeys.yml not scanned");
  assert.ok(files.length >= 10, `only ${files.length} files scanned`);
});

test("no shared workflow or action hashes a lockfile with a `**/` pattern", () => {
  const bad = [];
  for (const f of files) {
    readFileSync(f, "utf8").split("\n").forEach((line, i) => {
      if (walksEverything.test(line)) bad.push(`${f.slice(root.length)}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(bad, [], "hashFiles must name one exact path; `**/` walks node_modules on a self-hosted runner");
});

test("playwright-journeys keys the browser cache on its lockfile input", () => {
  const text = readFileSync(join(root, ".github/workflows/playwright-journeys.yml"), "utf8");
  assert.match(text, /\n      lockfile:\n[\s\S]*?default: pnpm-lock\.yaml/);
  assert.match(text, /key: playwright-\$\{\{ runner\.os \}\}-\$\{\{ hashFiles\(inputs\.lockfile\) \}\}/);
});
