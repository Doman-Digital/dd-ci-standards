// CI-048: uptime and incidents come from DD Checks; a read of the retired UptimeRobot fails (uptimerobot.json, DOM-19435).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { CHECKS, nameHash, uptimeReads } from "../lib/rules.mjs";
import { loadFsView } from "../lib/view.mjs";
import { runDoctor } from "../lib/engine.mjs";

const cfg = JSON.parse(readFileSync(new URL("../uptimerobot.json", import.meta.url), "utf8"));
const rulebook = JSON.parse(readFileSync(new URL("../rules.json", import.meta.url), "utf8"));

// The list only shrinks: lower this when a reader is switched to DD Checks, never raise it.
const CEILING = 8;
// DOM-521 switches every reader by this date; an end date is never pushed back.
const LAST_DAY = "2026-12-31";

test("the exception list only shrinks, and every row ends by 31 December 2026 under DOM-521", () => {
  assert.equal(
    cfg.exceptions.length,
    CEILING,
    `${cfg.exceptions.length} rows; the ceiling is ${CEILING}. A new reader of UptimeRobot reads DD Checks instead. A reader that has switched loses its row, and the ceiling comes down with it.`,
  );
  const seen = new Set();
  for (const e of cfg.exceptions) {
    assert.match(e.repo, /^[0-9a-f]{64}$/);
    assert.match(e.until, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(e.until >= "2026-12-05" && e.until <= LAST_DAY, `${e.path}: an end date is not pushed back`);
    assert.equal(e.issue, "DOM-521");
    assert.ok(e.reason, e.path);
    const key = `${e.repo}\0${e.path}`;
    assert.equal(seen.has(key), false, e.path);
    seen.add(key);
  }
  assert.equal(nameHash(cfg.salt, "doman-digital"), cfg.exceptions[0].repo);
});

test("a permanent row is a detector, nothing else", () => {
  for (const p of cfg.permanent) assert.match(p.reason, /^detector: /, p.path);
  // Three: the hook's probe in the kit, the cloud script that carries it, and the phone queue's copy of that script.
  assert.ok(cfg.permanent.length <= 3, "a new permanent row needs a detector and a reason; a reader goes in exceptions with an end date");
});

test("what counts as a read: the API host and an environment name of the key, not a comment or a user agent", () => {
  assert.deepEqual(uptimeReads('const base = "https://api.uptimerobot.com/v3";\n').map((r) => r.kind), ["host"]);
  assert.deepEqual(uptimeReads("key = os.environ['UPTIMEROBOT_API_KEY']\n").map((r) => r.kind), ["key"]);
  assert.deepEqual(uptimeReads("UPTIME_ROBOT_TOKEN=x node poll.mjs\n").map((r) => r.kind), ["key"]);
  assert.deepEqual(uptimeReads("# UPTIMEROBOT_API_KEY=\n// api.uptimerobot.com\n * UPTIMEROBOT_API_KEY was set\n"), []);
  assert.deepEqual(uptimeReads('ua = "UptimeRobot/2.0; http://www.uptimerobot.com/"\ndef uptimerobot_list(): pass\n'), []);
});

const plant = (files, repoName = "acme-site", today = "2026-12-12") => {
  const dir = mkdtempSync(join(tmpdir(), "ci-048-"));
  execFileSync("git", ["init", "-q", dir]);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  execFileSync("git", ["-C", dir, "add", "-A"]);
  const ctx = { today, kind: "client-site", visibility: "private", repoName };
  return runDoctor(loadFsView(dir), rulebook, ctx).findings.filter((f) => f.rule === "CI-048");
};

for (const [what, path, text] of [
  ["a script calling the API", "scripts/poll.mjs", 'await fetch("https://api.uptimerobot.com/v3/monitors");\n'],
  ["a Python reader of the key", "alerts/poll.py", 'key = os.environ["UPTIMEROBOT_API_KEY"]\n'],
  ["a workflow passing the key", ".github/workflows/uptime.yml", "on: push\njobs:\n  a:\n    env:\n      UPTIMEROBOT_API_KEY: ${{ secrets.UPTIMEROBOT_API_KEY }}\n"],
  ["a secret list naming the key", "apps/portal/cloudflare/secret-names.txt", "SENTRY_DSN\nUPTIMEROBOT_API_KEY\n"],
  ["a build config passing the key", "turbo.json", '{ "globalEnv": ["UPTIMEROBOT_API_KEY"] }\n'],
]) {
  test(`planted: ${what} fails from 12 December 2026`, () => {
    assert.deepEqual(plant({ [path]: text }).map((f) => [f.file, f.level]), [[path, "enforce"]]);
  });
}

test("clean: DD Checks, a document, a comment and a test pass", () => {
  assert.deepEqual(
    plant({
      "scripts/uptime.mjs": 'const feed = "https://checks.domandigital.co.uk/admin/feed/incidents";\n',
      "docs/uptime.md": "UptimeRobot (api.uptimerobot.com, UPTIMEROBOT_API_KEY) is retired.\n",
      "alerts/poll.py": "# was UPTIMEROBOT_API_KEY until 18 November 2026\nFEED = 'dd-checks'\n",
      "tests/poll.test.mjs": 'process.env.UPTIMEROBOT_API_KEY = "x";\n',
    }),
    [],
  );
});

test("a reader in the week before 12 December is a warning", () => {
  assert.deepEqual(plant({ "a.py": 'h = "https://api.uptimerobot.com"\n' }, "acme-site", "2026-12-06").map((f) => f.level), ["warn"]);
});

const made = {
  ...cfg,
  salt: "s",
  permanent: [{ repo: nameHash("s", "kit"), path: "config/tools.json", reason: "detector: a probe" }],
  exceptions: [{ repo: nameHash("s", "ops"), path: "alerts/poll.py", until: LAST_DAY, issue: "DOM-521", reason: "r" }],
};
const POLL = { path: "alerts/poll.py", text: 'h = "https://api.uptimerobot.com"\n' };
const run = (uptime, repoName, today = "2026-12-12") => CHECKS["CI-048"]({ uptime, workflows: [], actions: [] }, { repoName, today, uptimeRetired: made });

test("today's readers pass on their dated exception, in their own repo, and fail the day after it ends", () => {
  assert.deepEqual(run([POLL], "ops"), []);
  assert.equal(run([POLL], "other").length, 1);
  assert.equal(run([POLL, { ...POLL, path: "alerts/poll2.py" }], "ops").length, 1);
  const after = run([POLL], "ops", "2027-01-01");
  assert.equal(after.length, 1);
  assert.match(after[0].message, /ended on 2026-12-31 \(DOM-521\)/);
  assert.match(after[0].message, /DD Checks/);
});

test("a detector on the permanent list passes for good", () => {
  assert.deepEqual(run([{ path: "config/tools.json", text: '"command": "curl https://api.uptimerobot.com/v3/monitors"\n' }], "kit", "2030-01-01"), []);
});

test("a row whose reader has switched is reported, never failed", () => {
  const found = run([{ path: "alerts/poll.py", text: 'FEED = "https://checks.domandigital.co.uk"\n' }], "ops");
  assert.deepEqual(found.map((f) => [f.file, f.report]), [["alerts/poll.py", true]]);
});

test("an API view reads workflows and actions, and reports no switched rows", () => {
  const view = { workflows: [{ path: ".github/workflows/a.yml", text: "env:\n  UPTIMEROBOT_API_KEY: x\n" }], actions: [] };
  assert.equal(CHECKS["CI-048"](view, { repoName: "ops", today: "2026-12-12", uptimeRetired: made }).filter((f) => !f.report).length, 1);
  assert.deepEqual(CHECKS["CI-048"]({ workflows: [], actions: [] }, { repoName: "ops", today: "2026-12-12", uptimeRetired: made }), []);
});

test("the rulebook passes its own rule", () => {
  const root = new URL("..", import.meta.url).pathname;
  assert.deepEqual(CHECKS["CI-048"](loadFsView(root), { today: "2027-06-01", repoName: "dd-ci-standards" }), []);
});
