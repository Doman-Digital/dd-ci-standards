// DOC-005: one home for client facts and decisions (one-home.json, DOM-19404).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { CHECKS, nameHash, secondSource } from "../lib/rules.mjs";
import { loadFsView } from "../lib/view.mjs";
import { runDoctor } from "../lib/engine.mjs";

const cfg = JSON.parse(readFileSync(new URL("../one-home.json", import.meta.url), "utf8"));
const rulebook = JSON.parse(readFileSync(new URL("../rules.json", import.meta.url), "utf8"));

// The list only shrinks: lower this when a row goes, never raise it.
const CEILING = 15;

test("the exception list only shrinks, and every row is dated, named and hashed", () => {
  assert.equal(
    cfg.exceptions.length,
    CEILING,
    `${cfg.exceptions.length} rows; the ceiling is ${CEILING}. A new file goes in its one home. A file that has gone loses its row, and the ceiling comes down with it.`,
  );
  const seen = new Set();
  for (const e of cfg.exceptions) {
    assert.match(e.repo, /^[0-9a-f]{64}$/);
    assert.match(e.until, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(e.until >= "2026-12-05" && e.until <= "2027-03-05", `${e.path}: an end date is not pushed back`);
    assert.equal(e.issue, "DOM-19406");
    assert.ok(e.reason && secondSource(e.path), e.path);
    const key = `${e.repo}\0${e.path}`;
    assert.equal(seen.has(key), false, e.path);
    seen.add(key);
  }
  assert.equal(cfg.homes.decisions.repo, "Doman-Digital");
  assert.equal(cfg.homes.decisions.folder, "docs/trackers/decisions/");
  assert.equal(nameHash(cfg.salt, "doman-digital"), cfg.exceptions[0].repo);
});

for (const [pattern, path] of [
  ["**/adr/**", "docs/adr/0001-x.md"],
  ["**/decisions.md", "docs/decisions.md"],
  ["**/decisions*.md", "notes/Decisions-2026-12-05.md"],
  ["**/decisions/**", "docs/decisions/one.yaml"],
  ["**/client*.json", "data/clients.json"],
  ["**/client*.yaml", "client-list.yaml"],
  ["**/client*.yml", "config/client.yml"],
]) {
  test(`${pattern}: creating ${path} in a repo is refused`, () => {
    const dir = mkdtempSync(join(tmpdir(), "doc-005-"));
    execFileSync("git", ["init", "-q", dir]);
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), "x\n");
    execFileSync("git", ["-C", dir, "add", "-A"]);
    const ctx = { today: "2026-12-12", kind: "client-site", visibility: "private", repoName: "acme-site" };
    const found = runDoctor(loadFsView(dir), rulebook, ctx).findings.filter((f) => f.rule === "DOC-005");
    assert.deepEqual(found.map((f) => [f.file, f.level]), [[path, "enforce"]]);
  });
}

const made = {
  salt: "s",
  homes: cfg.homes,
  permanent: cfg.permanent,
  exceptions: [{ repo: nameHash("s", "acme"), path: "docs/decisions.md", until: "2027-03-05", issue: "DOM-1", reason: "r" }],
};
const run = (paths, repoName = "acme", today = "2026-12-12") => CHECKS["DOC-005"]({ paths }, { repoName, today, oneHome: made });

test("an exception covers one file in one repo until its date", () => {
  assert.deepEqual(run(["docs/decisions.md"]), []);
  assert.equal(run(["docs/decisions.md"], "other").length, 1);
  assert.equal(run(["docs/decisions.md", "web/decisions.md"]).length, 1);
  assert.match(run(["docs/decisions.md"], "acme", "2027-03-06")[0].message, /ended on 2027-03-05/);
});

test("a row whose file has gone is reported, never failed", () => {
  const found = run([]);
  assert.deepEqual(found.map((f) => f.report), [true]);
  const dir = mkdtempSync(join(tmpdir(), "doc-005-gone-"));
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "add", "-A"]);
  const ctx = { today: "2026-12-12", kind: "client-site", visibility: "private", repoName: "acme", oneHome: made };
  const levels = runDoctor(loadFsView(dir), rulebook, ctx).findings.filter((f) => f.rule === "DOC-005").map((f) => f.level);
  assert.deepEqual(levels, ["report"]);
});

test("the decisions home is allowed in Doman-Digital only, and the generated handover stays allowed", () => {
  const path = "docs/trackers/decisions/2026-12-05-x.md";
  assert.deepEqual(run([path], "Doman-Digital"), []);
  assert.equal(run([path], "other").length, 1);
  assert.deepEqual(run(["docs/decisions.md", "astro/docs/client-facts.entry.json"], "acme"), []);
  assert.equal(run(["docs/decisions.md", "docs/client-facts.json"], "acme").length, 1);
});
