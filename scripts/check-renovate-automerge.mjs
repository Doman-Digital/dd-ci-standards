#!/usr/bin/env node
// Daily from renovate.yml: every repo default.json lets merge its own updates must be dd-tooling in dd-repo-registry.
// Everything else, each client repo included, waits for a person (DOM-17784). Needs GH_TOKEN that can read the registry.
// This log is public: it prints counts, and only repo names default.json already carries.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { closingProblems, exceptions, registryProblems, registryRepos } from "../lib/renovate-automerge.mjs";

const preset = JSON.parse(readFileSync(new URL("../default.json", import.meta.url), "utf8"));
const yaml = execFileSync(
  "gh",
  ["api", "-H", "Accept: application/vnd.github.raw", "repos/Doman-Digital/dd-repo-registry/contents/registry.yaml"],
  { encoding: "utf8", maxBuffer: 64e6 },
);
const repos = registryRepos(yaml);
const clients = repos.filter((r) => r.kind?.startsWith("client-")).length;
if (!clients) {
  console.error("::error::No client repo was read from registry.yaml; its format or the token changed, so nothing was checked.");
  process.exit(1);
}
const problems = [...closingProblems(preset), ...registryProblems(preset, repos)];
for (const p of problems) console.error(`::error::${p}`);
if (problems.length) process.exit(1);
console.log(`${exceptions(preset).length} of our own tools may merge their updates. The other ${repos.length - exceptions(preset).length} registered repos, ${clients} of them clients', wait for a person.`);
