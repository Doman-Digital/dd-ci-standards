// Nothing merges itself except on our own tools (DOM-17784): the last rule in default.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { closingProblems, closingRules, exceptions, registryProblems, registryRepos } from "../lib/renovate-automerge.mjs";
import { toolingRules } from "../lib/renovate-tooling.mjs";

const preset = JSON.parse(readFileSync(new URL("../default.json", import.meta.url), "utf8"));
const cfg = JSON.parse(readFileSync(new URL("../renovate-tooling.json", import.meta.url), "utf8"));
const clone = () => JSON.parse(JSON.stringify(preset));

// Renovate's reading of an all-"!" list: the rule applies unless one of them names the repo.
const waits = (p, repo) => !exceptions(p).some((r) => r.toLowerCase() === repo.toLowerCase());

test("the shipped preset holds", () => assert.deepEqual(closingProblems(preset), []));

test("a client repo nobody has listed waits for a person, and so do our products, sites and tools that deploy", () => {
  for (const repo of ["a-new-client/website", "Doman-Digital/a-new-client-site", "Doman-Digital/Doman-Digital", "Doman-Digital/meridian",
    "Doman-Digital/dd-relay", "Doman-Digital/client-previews", "Doman-Digital/dd-seo-mcp", "Doman-Digital/dd-rebuild-relay"])
    assert.ok(waits(preset, repo), repo);
});

test("our own tooling keeps merging on green", () => {
  for (const repo of toolingRules(preset)[0].matchRepositories) assert.ok(!waits(preset, repo), repo);
});

test("each way of letting a client repo merge itself again is refused", () => {
  const broken = (change) => { const p = clone(); change(p, closingRules(p)[0]); return closingProblems(p).join("\n"); };
  assert.match(broken((p) => p.packageRules.pop()), /found 0/);
  assert.match(broken((p) => p.packageRules.push({ matchUpdateTypes: ["patch"], automerge: true })), /last packageRule/);
  assert.match(broken((p, r) => { r.platformAutomerge = true; }), /GitHub can still merge/);
  assert.match(broken((p, r) => { r.matchUpdateTypes = ["minor"]; }), /matchUpdateTypes narrows it/);
  assert.match(broken((p, r) => r.matchRepositories.push("Doman-Digital/meridian")), /not "!"/);
  assert.match(broken((p, r) => r.matchRepositories.push("!Doman-Digital/**")), /one exact/);
  assert.match(broken((p, r) => r.matchRepositories.push("!a-client/website")), /one exact/);
  assert.match(broken((p) => { p.vulnerabilityAlerts.automerge = true; }), /vulnerabilityAlerts/);
});

test("an exception the registry calls anything but our own tooling is refused, and only names already public are printed", () => {
  const yaml = ["clients:", "  - remote: github.com/not/this", "repos:", ...exceptions(preset).flatMap((r) => [`  - remote: github.com/${r}`, "    kind: dd-tooling"]),
    "  - remote: github.com/a-client/website", "    kind: client-site", "    apps:", "      - kind: worker", "sites:", "  - remote: github.com/nor/this"].join("\n");
  const repos = registryRepos(yaml);
  assert.equal(repos.length, exceptions(preset).length + 1);
  assert.deepEqual(repos.at(-1), { repo: "a-client/website", kind: "client-site" });
  assert.deepEqual(registryProblems(preset, repos), []);
  repos[0].kind = "client-site";
  assert.match(registryProblems(preset, repos).join(), /calls it client-site/);
  assert.match(registryProblems(preset, repos.slice(1)).join(), /does not list it/);
  assert.doesNotMatch(registryProblems(preset, repos).join(), /a-client/);
});

test("the tools whose merge deploys something are not exceptions", () => {
  for (const name of ["client-previews", "dd-rebuild-relay", "dd-seo-mcp"]) {
    assert.ok(name in cfg.excluded, name);
    assert.ok(!exceptions(preset).includes(`${cfg.owner}/${name}`), name);
  }
});
