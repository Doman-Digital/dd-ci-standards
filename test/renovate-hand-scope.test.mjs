// A hand-started Renovate run (renovate.yml, workflow_dispatch) can be scoped to one account and a
// repo filter. A real one with no account is refused: it would rebase every account's PRs and start
// their CI (1 December 2026, the overnight PR sweep, when the 04:17 schedule did not arrive).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { matrixOwners, scopeProblems } from "../scripts/check-renovate-hand-scope.mjs";

const wfUrl = new URL("../.github/workflows/renovate.yml", import.meta.url);
const wf = readFileSync(wfUrl, "utf8");
const owners = matrixOwners(wf);
const renovateJob = wf.slice(wf.indexOf("\n  renovate:\n"), wf.indexOf("\n  tooling-list:"));
const script = new URL("../scripts/check-renovate-hand-scope.mjs", import.meta.url).pathname;

const run = (env) => {
  try {
    execFileSync("node", [script], { env: { PATH: process.env.PATH, ...env }, stdio: "pipe" });
    return 0;
  } catch (e) {
    return e.status;
  }
};

test("the matrix owner list is read from the workflow", () => {
  assert.ok(owners.length >= 2, `found ${owners.join(",")}`);
  assert.ok(owners.includes("Doman-Digital"));
});

// A comment between two accounts ends the list for matrixOwners, so the ones after it could never be named in a hand run.
test("every account in the matrix is read, whatever sits between them", () => {
  const block = wf.slice(wf.indexOf("\n        owner:\n"), wf.indexOf("\n    steps:\n", wf.indexOf("\n        owner:\n")));
  assert.deepEqual(owners, [...block.matchAll(/^ {10}- (\S+)/gm)].map((m) => m[1]));
});

test("the dispatch takes owner and repos inputs, blank by default", () => {
  assert.match(wf, /\n {6}owner:\n(?: {8}.+\n)*? {8}default: ""\n/);
  assert.match(wf, /\n {6}repos:\n(?: {8}.+\n)*? {8}default: ""\n/);
});

test("the renovate job waits for the scope job", () => {
  assert.match(renovateJob, /\n {4}needs: scope\n/);
  assert.match(wf, /\n {2}scope:\n[\s\S]*?node scripts\/check-renovate-hand-scope\.mjs/);
});

test("every renovate step is skipped for an account the hand run did not name", () => {
  const steps = renovateJob.split(/\n {6}- /).slice(1);
  assert.ok(steps.length >= 4);
  for (const s of steps) {
    assert.match(s, /\n {8}if: github\.event_name != 'workflow_dispatch' \|\| inputs\.owner == '' \|\| inputs\.owner == matrix\.owner\n/,
      `step without the owner gate: ${s.split("\n")[0]}`);
  }
});

test("the repos input becomes the autodiscover filter only on a hand run", () => {
  assert.match(renovateJob,
    /RENOVATE_AUTODISCOVER_FILTER: \$\{\{ \(github\.event_name == 'workflow_dispatch' && inputs\.repos != ''\) && inputs\.repos \|\| format\('\{0\}\/\*', matrix\.owner\) \}\}/);
});

test("scope rules", () => {
  const hand = (o) => scopeProblems({ event: "workflow_dispatch", dryRun: "false", owner: "", repos: "", ...o }, owners);
  assert.deepEqual(scopeProblems({ event: "schedule", dryRun: "", owner: "", repos: "" }, owners), []);
  assert.equal(hand({}).length, 1, "real hand run with no owner is refused");
  assert.deepEqual(hand({ dryRun: "true" }), [], "a dry run may cover every account");
  assert.deepEqual(hand({ owner: "Doman-Digital", repos: "Doman-Digital/*,!Doman-Digital/Doman-Digital" }), []);
  assert.equal(hand({ owner: "nobody-here" }).length, 1, "unknown owner is refused");
  assert.ok(hand({ dryRun: "true", repos: "x/*" }).length >= 1, "repos with no owner is refused");
});

test("the script exits 1 on a refused scope and 0 on a good one", () => {
  assert.equal(run({ EVENT: "workflow_dispatch", DRY_RUN: "false", OWNER: "", REPOS: "" }), 1);
  assert.equal(run({ EVENT: "workflow_dispatch", DRY_RUN: "false", OWNER: "Doman-Digital", REPOS: "" }), 0);
  assert.equal(run({ EVENT: "schedule", DRY_RUN: "", OWNER: "", REPOS: "" }), 0);
});
