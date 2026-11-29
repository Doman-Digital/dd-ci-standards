// Merge queue keeper (DOM-18597 orphan runs, DOM-18512 a dropped pull request says so).
// Decisions live in lib/merge-queue.mjs; scripts/merge-queue-keeper.mjs is the thin network layer,
// tested here against a fake GitHub API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { orphanRuns, dequeueNotice } from "../lib/merge-queue.mjs";
import { runDoctor } from "../lib/engine.mjs";
import { FIXTURES } from "./fixtures.mjs";

const rulebook = JSON.parse(readFileSync(new URL("../rules.json", import.meta.url), "utf8"));
const taxonomy = JSON.parse(readFileSync(new URL("../repo-topics.json", import.meta.url), "utf8"));
const CLI = new URL("../scripts/merge-queue-keeper.mjs", import.meta.url).pathname;
const WORKFLOW = readFileSync(new URL("../.github/workflows/merge-queue-keeper.yml", import.meta.url), "utf8");

const NOW = Date.parse("2026-11-29T12:00:00Z");
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const run = (over) => ({ id: 1, event: "merge_group", status: "queued", head_sha: "old", head_branch: "gh-readonly-queue/main/pr-451-old", created_at: ago(10), ...over });

// ---- lib/merge-queue.mjs ----

test("an orphan merge_group run is cancelled and a live one is kept", () => {
  const runs = [run({ id: 1, head_sha: "old" }), run({ id: 2, head_sha: "live1", head_branch: "gh-readonly-queue/main/pr-451-live1" })];
  const got = orphanRuns({ runs, liveShas: ["live1"], now: NOW, selfRunId: 99, graceMs: 120_000 });
  assert.deepEqual(got.map((r) => r.id), [1]);
});

test("two groups holding the same pull request: the active replacement keeps its runs, the replaced group's go", () => {
  const runs = [
    run({ id: 10, head_sha: "replaced", head_branch: "gh-readonly-queue/main/pr-451-replaced" }),
    run({ id: 11, head_sha: "replacement", head_branch: "gh-readonly-queue/main/pr-451-replacement" }),
  ];
  const got = orphanRuns({ runs, liveShas: ["replacement"], now: NOW, selfRunId: 99 });
  assert.deepEqual(got.map((r) => r.id), [10]);
});

test("the current run is never cancelled, even when its sha is not live", () => {
  const got = orphanRuns({ runs: [run({ id: 42, head_sha: "old" })], liveShas: [], now: NOW, selfRunId: 42 });
  assert.deepEqual(got, []);
});

test("a run younger than the grace period is kept (the queue listing can lag a new group)", () => {
  const got = orphanRuns({ runs: [run({ id: 5, head_sha: "new", created_at: ago(1) })], liveShas: [], now: NOW, selfRunId: 99, graceMs: 120_000 });
  assert.deepEqual(got, []);
});

test("an unreadable queue cancels nothing", () => {
  const runs = [run({ id: 1, head_sha: "old" })];
  assert.deepEqual(orphanRuns({ runs, liveShas: null, now: NOW, selfRunId: 99 }), []);
  assert.deepEqual(orphanRuns({ runs, liveShas: undefined, now: NOW, selfRunId: 99 }), []);
});

test("runs that are not merge_group, or already completed, are never touched", () => {
  const runs = [
    run({ id: 1, event: "pull_request" }),
    run({ id: 2, event: "push" }),
    run({ id: 3, status: "completed" }),
    run({ id: 4, status: "completed", conclusion: "cancelled" }),
  ];
  assert.deepEqual(orphanRuns({ runs, liveShas: [], now: NOW, selfRunId: 99 }), []);
});

test("a merged pull request gives no notice", () => {
  assert.equal(dequeueNotice({ reason: "MERGED", number: 7, limitMinutes: 60, merged: true }), null);
  assert.equal(dequeueNotice({ reason: "MERGED", number: 7, limitMinutes: 60 }), null);
});

test("a checks timeout gives a comment that names the queue's limit and says it was waiting for a runner", () => {
  const n = dequeueNotice({ reason: "CHECKS_TIMED_OUT", number: 7, limitMinutes: 180, merged: false });
  assert.ok(n, "a notice");
  assert.match(n.comment, /[Ii]ts checks did not finish inside the queue's 180-minute limit/);
  assert.match(n.comment, /waiting for a runner/);
  assert.match(n.comment, /queue it again/i);
  assert.equal(n.alert.severity, "warning");
  assert.match(n.alert.title, /#7/);
});

test("an unknown reason is a failure that shows the raw reason", () => {
  const n = dequeueNotice({ reason: "SOMETHING_NEW", number: 9, limitMinutes: 60, merged: false });
  assert.ok(n, "a notice");
  assert.match(n.comment, /SOMETHING_NEW/);
});

// ---- scripts/merge-queue-keeper.mjs against a fake GitHub API ----

async function fakeGitHub({ runs = [], liveShas = ["live1"], queueStatus = 200, comments = [], eventPayload = null }) {
  const calls = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      calls.push(`${req.method} ${url.pathname}`);
      const send = (code, obj) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      if (url.pathname === "/graphql") {
        if (queueStatus !== 200) return send(queueStatus, { message: "boom" });
        return send(200, { data: { repository: { mergeQueue: { entries: { nodes: liveShas.map((oid) => ({ headCommit: { oid } })) } } } } });
      }
      if (url.pathname === "/repos/o/r") return send(200, { default_branch: "main" });
      if (url.pathname === "/repos/o/r/actions/runs") {
        const status = url.searchParams.get("status");
        const page = Number(url.searchParams.get("page") || 1);
        const list = page === 1 ? runs.filter((r) => r.status === status) : [];
        return send(200, { total_count: list.length, workflow_runs: list });
      }
      if (/\/actions\/runs\/\d+\/cancel$/.test(url.pathname)) return send(202, {});
      if (/\/issues\/7\/comments$/.test(url.pathname) && req.method === "GET") return send(200, comments);
      if (/\/issues\/7\/comments$/.test(url.pathname) && req.method === "POST") return send(201, {});
      send(404, { message: "not faked" });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, calls, base: `http://127.0.0.1:${server.address().port}`, eventPayload };
}

async function cli(mode, fake, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "mqk-"));
  const eventPath = join(dir, "event.json");
  writeFileSync(eventPath, JSON.stringify(fake.eventPayload ?? {}));
  const env = {
    ...process.env,
    GITHUB_API_URL: fake.base,
    GITHUB_GRAPHQL_URL: `${fake.base}/graphql`,
    GITHUB_TOKEN: "fixture",
    GITHUB_REPOSITORY: "o/r",
    GITHUB_RUN_ID: "99",
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_STEP_SUMMARY: join(dir, "summary.md"),
    MERGE_QUEUE_LIMIT_MINUTES: "60",
    ...extraEnv,
  };
  const child = spawn("node", [CLI, mode], { env });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const status = await new Promise((r) => child.on("close", r));
  fake.server.close();
  return { status, out, calls: fake.calls };
}

test("sweep cancels only the orphan run, through the real CLI", async () => {
  const runs = [
    run({ id: 1, head_sha: "old" }),
    run({ id: 2, head_sha: "live1" }),
    run({ id: 3, event: "push", head_sha: "x" }),
  ];
  const fake = await fakeGitHub({ runs });
  const r = await cli("sweep", fake);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.calls.includes("POST /repos/o/r/actions/runs/1/cancel"), r.calls.join(", "));
  assert.ok(!r.calls.some((c) => /runs\/2\/cancel|runs\/3\/cancel/.test(c)), r.calls.join(", "));
  assert.match(r.out, /cancelled run 1/);
});

test("sweep cancels nothing when the queue cannot be read", async () => {
  const fake = await fakeGitHub({ runs: [run({ id: 1, head_sha: "old" })], queueStatus: 500 });
  const r = await cli("sweep", fake);
  assert.equal(r.status, 0, r.out);
  assert.ok(!r.calls.some((c) => c.includes("/cancel")), r.calls.join(", "));
});

test("dequeued posts one notice naming the limit", async () => {
  const event = { action: "dequeued", reason: "CHECKS_TIMED_OUT", pull_request: { number: 7, merged: false, head: { sha: "abc" } } };
  const fake = await fakeGitHub({ eventPayload: event });
  const r = await cli("dequeued", fake, { MERGE_QUEUE_LIMIT_MINUTES: "180" });
  assert.equal(r.status, 0, r.out);
  assert.ok(r.calls.includes("POST /repos/o/r/issues/7/comments"), r.calls.join(", "));
  assert.match(r.out, /^::warning title=Pull request #7/m);
});

test("dequeued does not post a second notice for the same head sha", async () => {
  const event = { action: "dequeued", reason: "CHECKS_TIMED_OUT", pull_request: { number: 7, merged: false, head: { sha: "abc" } } };
  const marker = "<!-- dd-merge-queue-keeper dequeued abc -->";
  const fake = await fakeGitHub({ eventPayload: event, comments: [{ id: 5, body: `old notice\n${marker}` }] });
  const r = await cli("dequeued", fake);
  assert.equal(r.status, 0, r.out);
  assert.ok(!r.calls.includes("POST /repos/o/r/issues/7/comments"), r.calls.join(", "));
});

test("dequeued with reason MERGED posts nothing", async () => {
  const event = { action: "dequeued", reason: "MERGED", pull_request: { number: 7, merged: true, head: { sha: "abc" } } };
  const fake = await fakeGitHub({ eventPayload: event });
  const r = await cli("dequeued", fake);
  assert.equal(r.status, 0, r.out);
  assert.ok(!r.calls.includes("POST /repos/o/r/issues/7/comments"), r.calls.join(", "));
});

// ---- the workflow file and the rule ----

test("the workflow has the triggers, permissions, runner expression and timeout the callers rely on", () => {
  assert.match(WORKFLOW, /^on:[\s\S]*^  workflow_call:/m, "callable");
  assert.match(WORKFLOW, /^  merge_group:$/m, "a merge queue's run starts the sweep");
  assert.match(WORKFLOW, /^  pull_request:\n    types: \[dequeued\]$/m, "a dropped pull request starts the notice");
  assert.match(WORKFLOW, /actions: write/);
  assert.match(WORKFLOW, /pull-requests: write/);
  assert.match(WORKFLOW, /runs-on: \$\{\{ vars\.CI_RUNNER_QUEUE \|\| vars\.CI_RUNNER_LIGHT \|\| 'ubuntu-latest' \}\}/);
  assert.match(WORKFLOW, /timeout-minutes: 3/);
  assert.match(WORKFLOW, /cancel-in-progress: \$\{\{ github\.event_name == 'merge_group' \}\}/, "a sweep cancels an older sweep; a notice is never cancelled");
});

test("the notice job has no concurrency group, so a later sweep cannot cancel it", () => {
  const notice = WORKFLOW.split(/^  dequeued:$/m)[1] ?? "";
  assert.ok(notice, "a dequeued job exists");
  assert.doesNotMatch(notice.split(/^  \S/m)[0], /concurrency:/);
});

test("the workflow says the keeper never re-queues the pull request", () => {
  assert.match(WORKFLOW, /GITHUB_TOKEN[\s\S]*re-?queue/i);
});

test("REG-010 fires for a merge-queue repo without the keeper caller and is quiet with it", () => {
  const base = { selfHostedRetired: false, today: "2026-12-20", kind: "dd-tooling", visibility: "private", repoName: "demo", budget: { ghCrons: [], vercelCrons: [] }, meta: null, taxonomy };
  const fail = runDoctor(FIXTURES["REG-010"].fail, rulebook, base).findings.map((f) => f.rule);
  const pass = runDoctor(FIXTURES["REG-010"].pass, rulebook, base).findings.map((f) => f.rule);
  assert.ok(fail.includes("REG-010"), fail.join(", "));
  assert.ok(!pass.includes("REG-010"), pass.join(", "));
});
