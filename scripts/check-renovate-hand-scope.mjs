#!/usr/bin/env node
// Runs first in renovate.yml. A hand-started run that opens or rebases PRs (dryRun off) must name
// ONE account: with no scope it rebases every account's PRs and starts their CI, so a sweep that
// only owns some repos could not use it (1 December 2026, when the 04:17 schedule did not arrive).
// Also refuses an account the matrix does not list, which would otherwise skip every job quietly,
// and a repo filter with no account, which would be applied to all of them.
//
// Env: EVENT (github.event_name), DRY_RUN ("true"/"false"), OWNER, REPOS. Exit 1 with ::error:: lines.
import { readFileSync } from "node:fs";

export function matrixOwners(workflowText) {
  const m = workflowText.match(/\n {8}owner:\n((?: {10}- .+\n)+)/);
  if (!m) return [];
  return m[1].split("\n").map((l) => l.replace(/^ {10}- /, "").trim()).filter(Boolean);
}

export function scopeProblems({ event, dryRun, owner, repos }, owners) {
  if (event !== "workflow_dispatch") return [];
  const problems = [];
  owner = (owner ?? "").trim();
  repos = (repos ?? "").trim();
  if (owner && !owners.includes(owner)) {
    problems.push(`owner "${owner}" is not in the renovate matrix (${owners.join(", ")}); every job would skip.`);
  }
  if (repos && !owner) problems.push("a repos filter needs an owner, or it would be applied to every account.");
  if (dryRun !== "true" && !owner) {
    problems.push("a real hand run (dryRun off) must name one owner; it would otherwise rebase every account's PRs.");
  }
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const wf = readFileSync(new URL("../.github/workflows/renovate.yml", import.meta.url), "utf8");
  const owners = matrixOwners(wf);
  const env = process.env;
  const problems = scopeProblems(
    { event: env.EVENT, dryRun: env.DRY_RUN, owner: env.OWNER, repos: env.REPOS },
    owners,
  );
  for (const p of problems) console.error(`::error::${p}`);
  if (problems.length) process.exit(1);
  console.log(env.EVENT === "workflow_dispatch"
    ? `Hand run: owner=${env.OWNER || "(all)"} repos=${env.REPOS || "(all)"} dryRun=${env.DRY_RUN}`
    : "Scheduled run: every account.");
}
