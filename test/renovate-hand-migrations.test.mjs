// One major that needs hand work turned a whole grouped pull request red on four client sites
// (DOM-19155), so those majors wait in a group of their own until someone approves them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { packageRules } = JSON.parse(readFileSync(new URL("../default.json", import.meta.url), "utf8"));
const at = packageRules.findIndex((r) => r.matchPackageNames?.includes("typescript"));
const rule = packageRules[at];
const majors = packageRules.findIndex((r) => r.groupName === "{{manager}} major dependencies");

test("hand migrations wait for approval and never automerge", () => {
  assert.deepEqual(rule.matchPackageNames, ["typescript", "tailwindcss", "@astrojs/cloudflare"]);
  assert.equal(rule.dependencyDashboardApproval, true);
  assert.equal(rule.automerge, false);
});

test("they leave the major group, which would otherwise wait with them", () => {
  assert.ok(majors >= 0 && at > majors, "the later rule wins, so this one comes after the major group");
  assert.ok(rule.groupName && rule.groupName !== packageRules[majors].groupName);
});

test("only majors wait, so a repo already on the new version keeps its other updates", () => {
  assert.deepEqual(rule.matchUpdateTypes, ["major"]);
});

test("no later rule for all packages or all majors undoes the approval or the group", () => {
  for (const r of packageRules.slice(at + 1)) {
    if (r.matchPackageNames || r.matchDepNames) continue;
    assert.ok(!("groupName" in r) && !("dependencyDashboardApproval" in r), r.description);
  }
});
