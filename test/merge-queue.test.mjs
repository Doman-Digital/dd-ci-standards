// Merge queue keeper (DOM-18597 orphan runs, DOM-18512 a dropped pull request says so).
// Decisions live in lib/merge-queue.mjs; scripts/merge-queue-keeper.mjs is the thin network layer,
// tested here against a fake GitHub API.
//
// The library is imported as a namespace, so a test for a function that does not exist yet fails on
// its own and the rest of the file still runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import * as mq from "../lib/merge-queue.mjs";
import { runDoctor } from "../lib/engine.mjs";
import { costedEvents, jobBlocks } from "../lib/rules.mjs";
import { FIXTURES } from "./fixtures.mjs";

const rulebook = JSON.parse(readFileSync(new URL("../rules.json", import.meta.url), "utf8"));
const taxonomy = JSON.parse(readFileSync(new URL("../repo-topics.json", import.meta.url), "utf8"));
const CLI = new URL("../scripts/merge-queue-keeper.mjs", import.meta.url).pathname;
const WORKFLOW = readFileSync(new URL("../.github/workflows/merge-queue-keeper.yml", import.meta.url), "utf8");
const ACTION = readFileSync(new URL("../merge-queue-keeper/action.yml", import.meta.url), "utf8");
const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");

const NOW = Date.parse("2026-11-29T12:00:00Z");
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const run = (over) => ({ id: 1, event: "merge_group", status: "queued", head_sha: "old", head_branch: `gh-readonly-queue/main/pr-451-${over?.head_sha ?? "old"}`, created_at: ago(10), ...over });
/** A queue read that can be trusted: these shas are live on main, nothing merged lately. */
const readable = (over) => ({ branch: "main", liveShas: [], heldPrs: [], mergedShas: [], now: NOW, selfRunId: 99, ...over });
const orphanIds = (o) => mq.orphanRuns(o).map((r) => r.id);

// ---- lib/merge-queue.mjs: which runs are orphans ----

test("an orphan merge_group run is cancelled and a live one is kept", () => {
  const runs = [run({ id: 1, head_sha: "old" }), run({ id: 2, head_sha: "live1" })];
  assert.deepEqual(orphanIds(readable({ runs, liveShas: ["live1"], graceMs: 120_000 })), [1]);
});

test("two groups holding the same pull request: the active replacement keeps its runs, the replaced group's go", () => {
  const runs = [run({ id: 10, head_sha: "replaced" }), run({ id: 11, head_sha: "replacement" })];
  assert.deepEqual(orphanIds(readable({ runs, liveShas: ["replacement"] })), [10]);
});

test("an empty queue that was read whole makes every old active merge_group run on that branch an orphan", () => {
  const runs = [run({ id: 1, head_sha: "a" }), run({ id: 2, head_sha: "b", status: "in_progress" }), run({ id: 3, head_sha: "c", status: "waiting" })];
  assert.deepEqual(orphanIds(readable({ runs })), [1, 2, 3]);
});

test("the current run is never cancelled, even when its sha is not live", () => {
  assert.deepEqual(orphanIds(readable({ runs: [run({ id: 42 })], selfRunId: 42 })), []);
  assert.deepEqual(orphanIds(readable({ runs: [run({ id: 42 })], selfRunId: "42" })), [], "the run id arrives as a string from the environment");
});

test("a run younger than the grace period is kept (the queue listing can lag a new group)", () => {
  assert.deepEqual(orphanIds(readable({ runs: [run({ id: 5, head_sha: "new", created_at: ago(1) })], graceMs: 120_000 })), []);
  assert.deepEqual(orphanIds(readable({ runs: [run({ id: 5, head_sha: "new", created_at: ago(1) })] })), [], "the default grace is two minutes");
  assert.deepEqual(orphanIds(readable({ runs: [run({ id: 6, head_sha: "new", created_at: "not a date" })] })), [], "an unreadable age is not old");
});

test("an unreadable queue cancels nothing", () => {
  const runs = [run({ id: 1 })];
  assert.deepEqual(orphanIds(readable({ runs, liveShas: null })), []);
  assert.deepEqual(orphanIds(readable({ runs, liveShas: undefined })), []);
});

test("runs that are not merge_group, or already completed, are never touched", () => {
  const runs = [
    run({ id: 1, event: "pull_request" }),
    run({ id: 2, event: "push" }),
    run({ id: 3, status: "completed" }),
    run({ id: 4, status: "completed", conclusion: "cancelled" }),
  ];
  assert.deepEqual(orphanIds(readable({ runs })), []);
});

test("a run of another branch's merge queue is never touched: its group is not in this branch's queue at all", () => {
  const runs = [run({ id: 1, head_sha: "rel", head_branch: "gh-readonly-queue/release/pr-9-rel" }), run({ id: 2, head_sha: "nested", head_branch: "gh-readonly-queue/release/2026/pr-9-nested" })];
  assert.deepEqual(orphanIds(readable({ runs })), []);
});

test("a merge_group run whose branch is not a queue branch of this base is kept", () => {
  const runs = [run({ id: 1, head_branch: null }), run({ id: 2, head_branch: "main" }), run({ id: 3, head_branch: "gh-readonly-queue/main/odd" })];
  assert.deepEqual(orphanIds(readable({ runs })), []);
});

test("with no base branch named, nothing is cancelled", () => {
  assert.deepEqual(orphanIds(readable({ runs: [run({ id: 1 })], branch: undefined })), []);
  assert.deepEqual(orphanIds(readable({ runs: [run({ id: 1 })], branch: "" })), []);
});

test("a run whose commit is already on the base branch is kept: that group merged, it was not replaced", () => {
  const runs = [run({ id: 1, head_sha: "merged1" }), run({ id: 2, head_sha: "gone" })];
  assert.deepEqual(orphanIds(readable({ runs, mergedShas: ["merged1", "older"] })), [2]);
});

test("when the base branch's recent commits could not be read, nothing is cancelled", () => {
  assert.deepEqual(orphanIds(readable({ runs: [run({ id: 1 })], mergedShas: null })), []);
  assert.deepEqual(orphanIds(readable({ runs: [run({ id: 1 })], mergedShas: undefined })), []);
});

test("a queue entry with no head commit holds every run of its pull request", () => {
  const runs = [run({ id: 1, head_sha: "x", head_branch: "gh-readonly-queue/main/pr-451-x" }), run({ id: 2, head_sha: "y", head_branch: "gh-readonly-queue/main/pr-452-y" })];
  assert.deepEqual(orphanIds(readable({ runs, heldPrs: [451] })), [2]);
});

// ---- lib/merge-queue.mjs: is the queue read to be trusted ----

const reply = (mergeQueue, extra = {}) => ({ status: 200, data: { data: { repository: { mergeQueue } }, ...extra } });
const entries = (nodes, over = {}) => ({ entries: { totalCount: nodes.length, pageInfo: { hasNextPage: false }, nodes, ...over } });
const entry = (oid, number) => ({ headCommit: oid ? { oid } : null, pullRequest: number ? { number } : null });

test("a whole queue read gives its live shas", () => {
  const q = mq.queueFromReply?.(reply(entries([entry("a", 1), entry("b", 2)])));
  assert.equal(q?.ok, true);
  assert.deepEqual(q.liveShas, ["a", "b"]);
  assert.deepEqual(q.heldPrs, []);
});

test("an empty queue is a readable queue with nothing live", () => {
  const q = mq.queueFromReply?.(reply(entries([])));
  assert.equal(q?.ok, true);
  assert.deepEqual(q.liveShas, []);
});

test("a branch with no merge queue (mergeQueue null) is not an empty queue", () => {
  const q = mq.queueFromReply?.(reply(null));
  assert.equal(q?.ok, false);
  assert.match(q.why, /no merge queue/);
});

test("a failed, errored, partial or cut-short queue read is not trusted", () => {
  const bad = {
    "HTTP 500": { status: 500, data: { message: "boom" } },
    "HTTP 200 with a text body": { status: 200, data: "<html>" },
    "no body": { status: 200, data: null },
    "a GraphQL error beside partial data": reply(entries([entry("a", 1)]), { errors: [{ message: "timeout" }] }),
    "repository null": { status: 200, data: { data: { repository: null } } },
    "no nodes": reply({ entries: { totalCount: 0, pageInfo: { hasNextPage: false } } }),
    "another page to come": reply(entries([entry("a", 1)], { pageInfo: { hasNextPage: true } })),
    "no word on another page": reply(entries([entry("a", 1)], { pageInfo: undefined })),
    "a count that is not the number of entries": reply(entries([entry("a", 1)], { totalCount: 2 })),
    "an entry that is null": reply(entries([null])),
    "an entry with no head commit and no pull request": reply(entries([entry(null, null)])),
  };
  for (const [name, r] of Object.entries(bad)) {
    const q = mq.queueFromReply?.(r);
    assert.equal(q?.ok, false, name);
    assert.ok(q.why, `${name}: says why`);
    assert.equal(q.liveShas, undefined, `${name}: no shas to act on`);
  }
});

test("an entry with no head commit is held by its pull request number", () => {
  const q = mq.queueFromReply?.(reply(entries([entry("a", 1), entry(null, 452)])));
  assert.equal(q?.ok, true);
  assert.deepEqual(q.liveShas, ["a"]);
  assert.deepEqual(q.heldPrs, [452]);
});

// ---- lib/merge-queue.mjs: what a dropped pull request is told ----

// GitHub's own list (github/rest-api-description, webhook-pull-request-dequeued, read 29 November 2026).
const GITHUB_REASONS = ["UNKNOWN_REMOVAL_REASON", "MANUAL", "MERGE", "MERGE_CONFLICT", "CI_FAILURE", "CI_TIMEOUT", "ALREADY_MERGED", "QUEUE_CLEARED", "ROLL_BACK", "BRANCH_PROTECTIONS", "GIT_TREE_INVALID", "INVALID_MERGE_COMMIT"];
const notice = (reason, over = {}) => mq.dequeueNotice({ reason, number: 7, limitMinutes: 60, merged: false, ...over });

test("the keeper's table holds every reason GitHub lists, and no other", () => {
  assert.deepEqual([...(mq.DEQUEUE_REASONS ?? [])].sort(), [...GITHUB_REASONS].sort());
});

test("MERGE and ALREADY_MERGED give no notice, before pull_request.merged is true", () => {
  assert.equal(notice("MERGE"), null);
  assert.equal(notice("ALREADY_MERGED"), null);
});

test("a merged pull request gives no notice whatever the reason says", () => {
  for (const r of ["CI_FAILURE", "CI_TIMEOUT", "SOMETHING_NEW", "", undefined]) assert.equal(notice(r, { merged: true }), null, String(r));
});

test("MANUAL gives no comment and no alert: someone chose to take it out", () => {
  assert.equal(notice("MANUAL"), null);
});

test("CI_TIMEOUT names the queue's limit and says the checks were most likely waiting for a runner", () => {
  const n = notice("CI_TIMEOUT", { limitMinutes: 180 });
  assert.ok(n, "a notice");
  assert.match(n.comment, /did not finish inside the queue's 180-minute limit/);
  assert.match(n.comment, /most likely .*waiting for a runner/);
  assert.match(n.alert.detail, /180-minute limit/);
  assert.equal(n.alert.severity, "warning");
  assert.match(n.alert.title, /#7/);
});

test("the limit is the one passed in, and 60 when none is", () => {
  assert.match(notice("CI_TIMEOUT", { limitMinutes: 45 }).comment, /45-minute limit/);
  assert.match(notice("CI_TIMEOUT", { limitMinutes: "180" }).comment, /180-minute limit/);
  for (const none of [undefined, "", 0, "abc", -5]) assert.match(notice("CI_TIMEOUT", { limitMinutes: none }).comment, /60-minute limit/, String(none));
});

test("CI_FAILURE says a required check failed or was cancelled", () => {
  assert.match(notice("CI_FAILURE").comment, /required check failed or was cancelled/);
});

test("each other reason GitHub lists has a plain sentence of its own", () => {
  const says = {
    MERGE_CONFLICT: /conflicts with/,
    QUEUE_CLEARED: /whole queue was cleared/,
    ROLL_BACK: /rolled .*back/,
    BRANCH_PROTECTIONS: /rule on the base branch/,
    GIT_TREE_INVALID: /Git tree/,
    INVALID_MERGE_COMMIT: /merge commit .*not valid/,
    UNKNOWN_REMOVAL_REASON: /did not say why/,
  };
  const seen = new Set();
  for (const [reason, re] of Object.entries(says)) {
    const n = notice(reason);
    assert.ok(n, `${reason}: a notice`);
    assert.match(n.comment, re, reason);
    assert.doesNotMatch(n.comment, /does not know/, `${reason} is a known reason`);
    const why = n.comment.split("\n")[2];
    assert.ok(!seen.has(why), `${reason} has its own sentence`);
    seen.add(why);
  }
});

test("a reason is read whatever its case or padding", () => {
  assert.match(notice(" ci_timeout ").comment, /60-minute limit/);
  assert.equal(notice("merge"), null);
});

test("an unknown reason is a failure that shows the raw reason", () => {
  const n = notice("SOMETHING_NEW", { number: 9 });
  assert.ok(n, "a notice");
  assert.match(n.comment, /`SOMETHING_NEW`/);
  assert.match(n.comment, /does not know/);
  assert.match(n.alert.detail, /SOMETHING_NEW/);
  assert.match(notice("").comment, /gave no reason/);
  assert.match(notice(undefined).comment, /gave no reason/);
});

test("an unknown reason that reads like a timeout or a failure is worded as one, with the raw reason shown", () => {
  const t = notice("CHECKS_TIMED_OUT", { limitMinutes: 180 });
  assert.match(t.comment, /180-minute limit/);
  assert.match(t.comment, /`CHECKS_TIMED_OUT`/);
  const f = notice("REQUIRED_CHECK_FAILED");
  assert.match(f.comment, /required check failed or was cancelled/);
  assert.match(f.comment, /`REQUIRED_CHECK_FAILED`/);
});

test("a raw reason cannot carry markup or a workflow command into the comment or the annotation", () => {
  const n = notice("X`\n::error::boom <b>");
  assert.doesNotMatch(n.comment.split("\n")[2], /::|<b>|\n/);
  assert.doesNotMatch(n.alert.detail, /::|\n|<b>/);
});

test("every notice says what happened, why, and what to do next, and promises no re-queue", () => {
  for (const reason of [...GITHUB_REASONS, "SOMETHING_NEW"]) {
    const n = notice(reason);
    if (!n) continue;
    const [what, gap, why, gap2, todo] = n.comment.split("\n");
    assert.match(what, /^The merge queue removed this pull request \(#7\), so it has not merged\.$/, reason);
    assert.equal(gap, "", reason);
    assert.match(why, /^\*\*Why:\*\* \S/, reason);
    assert.equal(gap2, "", reason);
    assert.match(todo, /^\*\*What to do:\*\* .*queue it again/i, reason);
    assert.match(n.comment, new RegExp(`GitHub's reason: \`${reason}\``), `${reason}: the raw reason is on the comment`);
    assert.doesNotMatch(n.comment, /relay/i, `${reason}: an author is not told about machinery that does not exist yet`);
    assert.ok(n.comment.length < 700, `${reason}: short`);
    assert.doesNotMatch(n.alert.detail, /\n/, `${reason}: an annotation is one line`);
  }
});

test("a notice is marked by the event that caused it, so a second drop of the same commit is told too", () => {
  assert.equal(mq.noticeMarker("run-99"), "<!-- dd-merge-queue-keeper dequeued run-99 -->");
  const comments = [{ body: "x" }, { body: `old\n${mq.noticeMarker("run-98")}` }, null, { body: null }];
  assert.equal(mq.alreadyNoticed(comments, "run-98"), true);
  assert.equal(mq.alreadyNoticed(comments, "run-99"), false);
  assert.equal(mq.alreadyNoticed(comments, "run-9"), false, "one run id is not a prefix match for another");
  assert.equal(mq.alreadyNoticed(null, "run-98"), false);
});

// ---- scripts/merge-queue-keeper.mjs against a fake GitHub API ----

async function fakeGitHub({ runs = [], liveShas = ["live1"], queueStatus = 200, queueBody = null, defaultBranch = "main", repoStatus = 200, mergedShas = [], commitsStatus = 200, cancelStatus = 202, comments = [], postStatus = 201, eventPayload = null } = {}) {
  const calls = [];
  const posted = [];
  const queries = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      calls.push(`${req.method} ${url.pathname}${url.search}`);
      const send = (code, obj) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      if (url.pathname === "/graphql") {
        queries.push(JSON.parse(body));
        if (queueStatus !== 200) return send(queueStatus, { message: "boom" });
        if (queueBody) return send(200, queueBody);
        const nodes = liveShas.map((oid, i) => ({ headCommit: { oid }, pullRequest: { number: 500 + i } }));
        return send(200, { data: { repository: { mergeQueue: { entries: { totalCount: nodes.length, pageInfo: { hasNextPage: false }, nodes } } } } });
      }
      if (url.pathname === "/repos/o/r") return repoStatus === 200 ? send(200, { default_branch: defaultBranch }) : send(repoStatus, { message: "no" });
      if (url.pathname === "/repos/o/r/commits") return commitsStatus === 200 ? send(200, mergedShas.map((sha) => ({ sha }))) : send(commitsStatus, { message: "no" });
      if (url.pathname === "/repos/o/r/actions/runs") {
        const status = url.searchParams.get("status");
        const page = Number(url.searchParams.get("page") || 1);
        const per = Number(url.searchParams.get("per_page") || 30);
        const all = runs.filter((r) => r.status === status && (!url.searchParams.get("event") || r.event === url.searchParams.get("event")));
        const list = all.slice((page - 1) * per, page * per);
        return send(200, { total_count: all.length, workflow_runs: list });
      }
      if (/\/actions\/runs\/\d+\/cancel$/.test(url.pathname)) return send(cancelStatus, {});
      if (/\/issues\/7\/comments$/.test(url.pathname) && req.method === "GET") return send(200, Number(url.searchParams.get("page") || 1) === 1 ? comments : []);
      if (/\/issues\/7\/comments$/.test(url.pathname) && req.method === "POST") {
        if (postStatus === 201) posted.push(JSON.parse(body).body);
        return send(postStatus, postStatus === 201 ? {} : { message: "Resource not accessible by integration" });
      }
      send(404, { message: "not faked" });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, calls, posted, queries, base: `http://127.0.0.1:${server.address().port}`, eventPayload };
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
    GITHUB_EVENT_NAME: fake.eventPayload?.action === "dequeued" ? "pull_request" : "merge_group",
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_STEP_SUMMARY: join(dir, "summary.md"),
    MERGE_QUEUE_LIMIT_MINUTES: "60",
    ...extraEnv,
  };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  const child = spawn("node", [CLI, mode], { env });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const status = await new Promise((r) => child.on("close", r));
  fake.server?.close();
  return { status, out, calls: fake.calls ?? [], posted: fake.posted ?? [], queries: fake.queries ?? [] };
}

const cancels = (r) => r.calls.filter((c) => c.includes("/cancel")).map((c) => Number(/runs\/(\d+)\/cancel/.exec(c)[1])).sort((a, b) => a - b);
const comments = (r) => r.calls.filter((c) => c.startsWith("POST /repos/o/r/issues/7/comments"));

test("sweep cancels only the orphan run, through the real CLI", async () => {
  const runs = [run({ id: 1, head_sha: "old" }), run({ id: 2, head_sha: "live1" }), run({ id: 3, event: "push", head_sha: "x" })];
  const r = await cli("sweep", await fakeGitHub({ runs }));
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(cancels(r), [1], r.calls.join(", "));
  assert.match(r.out, /cancelled run 1/);
});

test("sweep reads the queue of the repo's own default branch, not of a branch called main", async () => {
  const runs = [run({ id: 1, head_sha: "old", head_branch: "gh-readonly-queue/trunk/pr-1-old" }), run({ id: 2, head_sha: "m", head_branch: "gh-readonly-queue/main/pr-2-m" })];
  const r = await cli("sweep", await fakeGitHub({ runs, liveShas: [], defaultBranch: "trunk" }));
  assert.equal(r.status, 0, r.out);
  assert.equal(r.queries[0]?.variables?.branch, "trunk");
  assert.ok(r.calls.some((c) => c.startsWith("GET /repos/o/r/commits?") && c.includes("sha=trunk")), r.calls.join(", "));
  assert.deepEqual(cancels(r), [1], "an empty queue read whole makes the old run an orphan; a run of another branch's queue is left");
});

test("sweep asks for the whole queue: the count, whether there is another page, each head commit and pull request", async () => {
  const r = await cli("sweep", await fakeGitHub({}));
  const q = r.queries[0]?.query ?? "";
  for (const field of ["totalCount", "hasNextPage", "headCommit", "oid", "pullRequest", "number"]) assert.match(q, new RegExp(`\\b${field}\\b`), field);
});

test("sweep lists runs in every active status, and reads past the first page", async () => {
  const filler = Array.from({ length: 100 }, (_, i) => run({ id: 1000 + i, head_sha: "live1" }));
  const runs = [...filler, run({ id: 7, head_sha: "old" }), run({ id: 8, head_sha: "old2", status: "in_progress" }), run({ id: 9, head_sha: "old3", status: "waiting" }), run({ id: 10, head_sha: "old4", status: "pending" }), run({ id: 11, head_sha: "old5", status: "requested" })];
  const r = await cli("sweep", await fakeGitHub({ runs }));
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(cancels(r), [7, 8, 9, 10, 11], r.out);
  assert.ok(r.calls.some((c) => /actions\/runs\?.*status=queued.*page=2/.test(c)), "page 2 of the queued runs");
});

for (const [name, opts] of Object.entries({
  "the queue read fails (HTTP 500)": { queueStatus: 500 },
  "the queue read carries a GraphQL error beside partial data": { queueBody: { data: { repository: { mergeQueue: { entries: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } } } }, errors: [{ message: "partial" }] } },
  "the branch has no merge queue (mergeQueue null)": { queueBody: { data: { repository: { mergeQueue: null } } } },
  "the queue has another page": { queueBody: { data: { repository: { mergeQueue: { entries: { totalCount: 101, pageInfo: { hasNextPage: true }, nodes: [{ headCommit: { oid: "live1" }, pullRequest: { number: 1 } }] } } } } } },
  "the queue's count is not the number of entries read": { queueBody: { data: { repository: { mergeQueue: { entries: { totalCount: 3, pageInfo: { hasNextPage: false }, nodes: [] } } } } } },
  "the default branch cannot be read": { repoStatus: 403 },
  "the base branch's recent commits cannot be read": { commitsStatus: 500 },
})) {
  test(`sweep cancels nothing when ${name}`, async () => {
    const r = await cli("sweep", await fakeGitHub({ runs: [run({ id: 1, head_sha: "old" })], liveShas: [], ...opts }));
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(cancels(r), [], r.calls.join(", "));
    assert.match(r.out, /::warning::.*cancelling nothing/, "it says it is blind");
  });
}

test("sweep keeps a run whose commit is already on the default branch", async () => {
  const runs = [run({ id: 1, head_sha: "merged1" }), run({ id: 2, head_sha: "gone" })];
  const r = await cli("sweep", await fakeGitHub({ runs, liveShas: [], mergedShas: ["merged1"] }));
  assert.deepEqual(cancels(r), [2], r.out);
});

test("sweep keeps every run of a queue entry that has no head commit", async () => {
  const runs = [run({ id: 1, head_sha: "x", head_branch: "gh-readonly-queue/main/pr-451-x" }), run({ id: 2, head_sha: "y", head_branch: "gh-readonly-queue/main/pr-452-y" })];
  const queueBody = { data: { repository: { mergeQueue: { entries: { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [{ headCommit: null, pullRequest: { number: 451 } }] } } } } };
  const r = await cli("sweep", await fakeGitHub({ runs, queueBody }));
  assert.deepEqual(cancels(r), [2], r.out);
});

test("sweep measures a run's age from the moment the queue was read, so a slow run listing cannot age a new group's run past the grace", async () => {
  // Created one second from now: after the queue read whatever the clock does next.
  const runs = [run({ id: 1, head_sha: "fresh", created_at: new Date(Date.now() + 1000).toISOString() }), run({ id: 2, head_sha: "young", created_at: new Date(Date.now() - 30_000).toISOString() })];
  const r = await cli("sweep", await fakeGitHub({ runs, liveShas: [] }));
  assert.deepEqual(cancels(r), [], r.out);
});

test("sweep never cancels its own run", async () => {
  const r = await cli("sweep", await fakeGitHub({ runs: [run({ id: 99, head_sha: "old" }), run({ id: 5, head_sha: "old" })], liveShas: [] }));
  assert.deepEqual(cancels(r), [5], r.out);
});

test("a run GitHub says has already finished is not counted as cancelled", async () => {
  const r = await cli("sweep", await fakeGitHub({ runs: [run({ id: 1, head_sha: "old" })], cancelStatus: 409 }));
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /0 orphan runs cancelled/);
  assert.doesNotMatch(r.out, /cancelled run 1/);
});

test("a cancel that is refused (a read-only token) is a warning, not a failed job", async () => {
  const r = await cli("sweep", await fakeGitHub({ runs: [run({ id: 1, head_sha: "old" })], cancelStatus: 403 }));
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /::warning::Could not cancel run 1 \(HTTP 403\)/);
});

test("when GitHub cannot be reached at all, the keeper warns and the job stays green", async () => {
  for (const mode of ["sweep", "auto"]) {
    const dead = { base: "http://127.0.0.1:1", eventPayload: null };
    const r = await cli(mode, dead);
    assert.equal(r.status, 0, `${mode}: ${r.out}`);
    assert.match(r.out, /::warning::/, mode);
  }
  const dead = { base: "http://127.0.0.1:1", eventPayload: { action: "dequeued", reason: "CI_TIMEOUT", pull_request: { number: 7, merged: false, head: { sha: "abc" } } } };
  const r = await cli("dequeued", dead);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /::warning::/);
});

const dropped = (reason, over = {}) => ({ action: "dequeued", number: 7, reason, pull_request: { number: 7, merged: false, head: { sha: "abc" }, ...over } });

test("dequeued posts one notice that names the limit the caller passed", async () => {
  const r = await cli("dequeued", await fakeGitHub({ eventPayload: dropped("CI_TIMEOUT") }), { MERGE_QUEUE_LIMIT_MINUTES: "180" });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.posted.length, 1, r.calls.join(", "));
  assert.match(r.posted[0], /inside the queue's 180-minute limit/);
  assert.match(r.posted[0], /<!-- dd-merge-queue-keeper dequeued run-99 -->/);
  assert.match(r.out, /^::warning title=Pull request #7[^:]*::.*180-minute limit/m);
});

test("dequeued names 60 minutes when no limit is passed", async () => {
  const r = await cli("dequeued", await fakeGitHub({ eventPayload: dropped("CI_TIMEOUT") }), { MERGE_QUEUE_LIMIT_MINUTES: undefined });
  assert.match(r.posted[0] ?? "", /inside the queue's 60-minute limit/);
});

test("a re-run of the same run does not post a second notice", async () => {
  const fake = await fakeGitHub({ eventPayload: dropped("CI_TIMEOUT"), comments: [{ id: 5, body: "old notice\n<!-- dd-merge-queue-keeper dequeued run-99 -->" }] });
  const r = await cli("dequeued", fake);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.posted, []);
});

test("a second drop of the same head commit is a new event, and is told too", async () => {
  const before = [{ id: 5, body: "old notice\n<!-- dd-merge-queue-keeper dequeued run-98 -->" }, { id: 6, body: "older\n<!-- dd-merge-queue-keeper dequeued abc -->" }];
  const r = await cli("dequeued", await fakeGitHub({ eventPayload: dropped("CI_TIMEOUT"), comments: before }));
  assert.equal(r.posted.length, 1, r.out);
});

for (const reason of ["MERGE", "ALREADY_MERGED", "MANUAL"]) {
  test(`dequeued with reason ${reason} posts nothing and raises no alert`, async () => {
    const r = await cli("dequeued", await fakeGitHub({ eventPayload: dropped(reason) }));
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(comments(r), [], r.calls.join(", "));
    assert.doesNotMatch(r.out, /::warning/);
  });
}

test("dequeued for a pull request that has merged posts nothing, whatever the reason", async () => {
  const r = await cli("dequeued", await fakeGitHub({ eventPayload: dropped("CI_FAILURE", { merged: true }) }));
  assert.deepEqual(comments(r), []);
});

test("a read-only token (a fork's or Dependabot's pull request) is a warning, and the reason still shows on the run", async () => {
  const r = await cli("dequeued", await fakeGitHub({ eventPayload: dropped("CI_FAILURE"), postStatus: 403 }));
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /::warning::Could not post the notice on #7 \(HTTP 403\).*read-only/);
  assert.match(r.out, /^::warning title=Pull request #7/m);
  assert.doesNotMatch(r.out, /::error/);
});

test("auto on a dropped pull request posts the notice and then sweeps", async () => {
  const fake = await fakeGitHub({ eventPayload: dropped("CI_TIMEOUT"), runs: [run({ id: 1, head_sha: "old" })], liveShas: [] });
  const r = await cli("auto", fake);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.posted.length, 1, r.out);
  assert.deepEqual(cancels(r), [1], r.out);
});

test("auto on a merge_group run sweeps and posts nothing", async () => {
  const r = await cli("auto", await fakeGitHub({ runs: [run({ id: 1, head_sha: "old" })], liveShas: [] }));
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(cancels(r), [1], r.out);
  assert.ok(!r.calls.some((c) => c.includes("/comments")), r.calls.join(", "));
});

test("auto on a pull request event that is not a drop posts nothing", async () => {
  const fake = await fakeGitHub({ eventPayload: { action: "opened", pull_request: { number: 7 } } });
  const r = await cli("auto", fake, { GITHUB_EVENT_NAME: "pull_request" });
  assert.equal(r.status, 0, r.out);
  assert.ok(!r.calls.some((c) => c.includes("/comments")), r.calls.join(", "));
});

test("an unknown mode is a usage error", async () => {
  const r = await cli("requeue", { base: "http://127.0.0.1:1" });
  assert.equal(r.status, 2, r.out);
});

// ---- the workflow file, the action and the rule ----

const code = (text) => text.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
/** The caller in the workflow's header: the comment lines from `#   name:` to the first line that is not part of it. */
function callerSnippet() {
  const lines = WORKFLOW.split("\n");
  const start = lines.findIndex((l) => l === "#   name: merge queue keeper");
  assert.ok(start >= 0, "the header holds a caller that starts `#   name: merge queue keeper`");
  const out = [];
  for (const l of lines.slice(start)) {
    if (!/^#( {3}.*)?$/.test(l)) break;
    out.push(l.replace(/^# {0,3}/, ""));
  }
  return out.join("\n").trimEnd() + "\n";
}

test("the keeper workflow starts on no event of its own: it is called, never required by a ruleset", () => {
  assert.match(code(WORKFLOW), /^on:\n  workflow_call:/m, "callable");
  assert.deepEqual(costedEvents(WORKFLOW), [], "a merge_group or pull_request trigger of its own would let a ruleset require it");
});

test("nothing in the called workflow can cancel a keeper run: it has no concurrency group", () => {
  assert.doesNotMatch(code(WORKFLOW), /concurrency:|cancel-in-progress/);
});

test("one job does both, with the permissions, runner and timeout the callers rely on", () => {
  const jobs = jobBlocks(WORKFLOW);
  assert.deepEqual(jobs.map((j) => j.name), ["keeper"], "one runner slot for a drop, not two");
  const job = jobs[0].block;
  assert.match(job, /runs-on: \$\{\{ vars\.CI_RUNNER_QUEUE \|\| vars\.CI_RUNNER_LIGHT \|\| 'ubuntu-latest' \}\}/);
  assert.match(job, /timeout-minutes: 3\b/);
  assert.match(job, /permissions:\n {6}actions: write\n {6}contents: read\n {6}pull-requests: write\n/);
  assert.match(job, /uses: Doman-Digital\/dd-ci-standards\/merge-queue-keeper@v1\n/, "the action at the same release, as policy.yml fetches the doctor");
  assert.match(job, /mode: auto\n/);
});

test("the limit is a workflow input, 60 unless the caller says, and reaches the script", () => {
  assert.match(code(WORKFLOW), /inputs:\n {6}limit-minutes:\n(?: {8}.*\n)*? {8}type: number\n(?: {8}.*\n)*? {8}default: 60\n/);
  assert.match(code(WORKFLOW), /limit-minutes: \$\{\{ inputs\.limit-minutes \}\}/);
  assert.match(ACTION, /^  limit-minutes:\n(?: {4}.*\n)*? {4}default: "60"/m);
  assert.match(ACTION, /MERGE_QUEUE_LIMIT_MINUTES: \$\{\{ inputs\.limit-minutes \}\}/);
  assert.match(ACTION, /mode:[\s\S]*auto/);
});

test("the header says why the keeper never re-queues, and that its check must never be required", () => {
  const header = WORKFLOW.split(/^on:$/m)[0];
  assert.match(header, /never re-queues/);
  assert.match(header, /GITHUB_TOKEN[\s\S]*cannot start (a )?(new )?workflow runs?/);
  assert.match(header, /hang until the (queue's )?limit/);
  assert.match(header, /relay's App identity/);
  assert.match(header, /[Nn]ever make .* a required check/);
});

test("the caller in the header is one the doctor passes, and it carries the limit and the three permissions", () => {
  const text = callerSnippet();
  assert.match(text, /^on:\n  merge_group:\n  pull_request:\n    types: \[dequeued\]\n/m);
  assert.match(text, /^permissions:\n  actions: write\n  contents: read\n  pull-requests: write\n/m);
  assert.match(text, /uses: Doman-Digital\/dd-ci-standards\/\.github\/workflows\/merge-queue-keeper\.yml@v1\n/);
  assert.match(text, /^      limit-minutes: 60\b/m);
  // Every keeper run is a group of its own: no run can cancel a notice or a sweep on a live group.
  assert.match(text, /^concurrency:\n  group: .*\$\{\{ github\.run_id \}\}\n  cancel-in-progress: true\n/m);
  const path = ".github/workflows/merge-queue-keeper.yml";
  const row = { workflow: "merge-queue-keeper.yml", events: ["merge_group", "pull_request"], runner_class: "box", per_run_usd: 0, runs_a_month: 800, owner: "DD Framework", reason: "fixture" };
  const ctx = { selfHostedRetired: false, today: "2026-12-20", kind: "dd-tooling", visibility: "private", repoName: "demo", budget: { ghCrons: [], vercelCrons: [], workflows: [row] }, meta: null, taxonomy };
  const found = runDoctor({ workflows: [{ path, text }], vercel: [], files: {}, mergeQueue: true, required: [] }, rulebook, ctx).findings;
  assert.deepEqual(found.filter((f) => f.file === path || f.rule === "REG-010" || /budget\.yml/.test(f.file ?? "")).map((f) => `${f.rule}: ${f.message}`), []);
});

test("the README gives the caller's limit and calls out the monorepo's 180", () => {
  const section = README.split(/^## Merge queue keeper/m)[1]?.split(/^## /m)[0] ?? "";
  assert.match(section, /limit-minutes/);
  assert.match(section, /180/);
  assert.match(section, /Doman-Digital/);
});

const doctorBase = { selfHostedRetired: false, today: "2026-12-20", kind: "dd-tooling", visibility: "private", repoName: "demo", budget: { ghCrons: [], vercelCrons: [] }, meta: null, taxonomy };
const reg010 = (view, ctx = doctorBase) => runDoctor(view, rulebook, ctx).findings.filter((f) => f.rule === "REG-010");

test("REG-010 fires for a merge-queue repo without the keeper caller and is quiet with it", () => {
  assert.equal(reg010(FIXTURES["REG-010"].fail).length, 1);
  assert.equal(reg010(FIXTURES["REG-010"].pass).length, 0);
});

test("REG-010 learns of the merge queue as REG-008 does, and is silent when the rules were not read", () => {
  const fail = FIXTURES["REG-010"].fail;
  assert.equal(reg010({ ...fail, mergeQueue: false }).length, 0, "no merge queue");
  assert.equal(reg010({ ...fail, mergeQueue: null }).length, 0, "rules unread");
  assert.equal(reg010({ ...fail, mergeQueue: undefined }).length, 0, "no rules on the view at all");
});

test("REG-010 takes a caller pinned @v1 or to a commit, and asks for both triggers and both write permissions", () => {
  const caller = (text) => ({ ...FIXTURES["REG-010"].pass, workflows: [{ path: ".github/workflows/merge-queue-keeper.yml", text }] });
  const good = FIXTURES["REG-010"].pass.workflows[0].text;
  assert.match(good, /merge-queue-keeper\.yml@v1\n/);
  assert.equal(reg010(caller(good)).length, 0);
  assert.equal(reg010(caller(good.replace("@v1", "@0123456789abcdef0123456789abcdef01234567"))).length, 0);
  assert.equal(reg010(caller(good.replace("  merge_group:\n", ""))).length, 1, "no merge_group");
  assert.equal(reg010(caller(good.replace("    types: [dequeued]\n", ""))).length, 1, "a pull_request trigger that never fires on a drop");
  assert.equal(reg010(caller(good.replace("# uses", "uses").replace(/^    uses:.*\n/m, "    # uses: x/merge-queue-keeper.yml@v1\n"))).length, 1, "the call is commented out");
  const noCancel = reg010(caller(good.replace("  actions: write\n", "")));
  assert.equal(noCancel.length, 1, "without actions: write the sweep cannot cancel");
  assert.match(noCancel[0].message, /actions: write/);
  const noComment = reg010(caller(good.replace("  pull-requests: write\n", "  pull-requests: read\n")));
  assert.equal(noComment.length, 1, "without pull-requests: write the notice cannot be posted");
  assert.match(noComment[0].message, /pull-requests: write/);
});

test("REG-010 warns from 29 November 2026 and fails from 13 December 2026", () => {
  const level = (today) => reg010(FIXTURES["REG-010"].fail, { ...doctorBase, today })[0]?.level;
  assert.equal(level("2026-11-28"), undefined);
  assert.equal(level("2026-11-29"), "warn");
  assert.equal(level("2026-12-12"), "warn");
  assert.equal(level("2026-12-13"), "enforce");
});
