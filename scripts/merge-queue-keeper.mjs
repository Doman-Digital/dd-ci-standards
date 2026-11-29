#!/usr/bin/env node
// Merge queue keeper, the network layer. The decisions are in lib/merge-queue.mjs.
//
// Usage: node scripts/merge-queue-keeper.mjs auto | sweep | dequeued
//   auto      what the workflow runs: on a dropped pull request, dequeued then sweep; otherwise sweep
//   sweep     cancel merge_group runs whose group the live queue no longer holds
//   dequeued  post one notice on a pull request the queue dropped (GITHUB_EVENT_PATH)
//
// Reads GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_EVENT_NAME, GITHUB_EVENT_PATH,
// GITHUB_STEP_SUMMARY and MERGE_QUEUE_LIMIT_MINUTES (default 60). GITHUB_API_URL and GITHUB_GRAPHQL_URL
// can point at a fake.
//
// It never fails its job. The keeper is a janitor: when it cannot read or cannot write it warns and
// ends green, because a red or cancelled keeper check on a live merge group helps nobody and, if that
// check were ever made required, would drop the pull request.
import { readFileSync, appendFileSync } from "node:fs";
import { ACTIVE_STATUSES, orphanRuns, queueFromReply, dequeueNotice, alreadyNoticed, noticeMarker } from "../lib/merge-queue.mjs";

const API = process.env.GITHUB_API_URL || "https://api.github.com";
const GRAPHQL = process.env.GITHUB_GRAPHQL_URL || `${API}/graphql`;
const REPO = process.env.GITHUB_REPOSITORY || "";
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const QUEUE_PAGE = 100;
const MAX_PAGES = 20;
const CALL_TIMEOUT_MS = 20_000;

const headers = { authorization: `Bearer ${TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json" };

async function call(url, { method = "GET", body } = {}) {
  const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

const warn = (message) => console.log(`::warning::${String(message).replace(/\r?\n/g, " ")}`);

function summary(lines) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, lines.join("\n") + "\n");
}

/** The live queue of a branch, as lib/merge-queue.mjs judges the reply: one page, and only if it is the whole queue. */
async function liveQueue(branch) {
  const query = `query($owner:String!,$name:String!,$branch:String!){repository(owner:$owner,name:$name){mergeQueue(branch:$branch){entries(first:${QUEUE_PAGE}){totalCount pageInfo{hasNextPage} nodes{headCommit{oid} pullRequest{number}}}}}}`;
  const [owner, name] = REPO.split("/");
  return queueFromReply(await call(GRAPHQL, { method: "POST", body: { query, variables: { owner, name, branch } } }));
}

/** The branch's last hundred commits: a group whose commit is among them merged, so its runs are left to finish. null when unread. */
async function recentCommits(branch) {
  const r = await call(`${API}/repos/${REPO}/commits?sha=${encodeURIComponent(branch)}&per_page=100`);
  if (r.status !== 200 || !Array.isArray(r.data)) return null;
  return r.data.map((c) => c?.sha).filter(Boolean);
}

async function activeRuns() {
  const byId = new Map();
  for (const status of ACTIVE_STATUSES) {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const r = await call(`${API}/repos/${REPO}/actions/runs?event=merge_group&status=${status}&per_page=100&page=${page}`);
      if (r.status !== 200) { warn(`Could not list ${status} merge_group runs (HTTP ${r.status}); any orphans among them are left.`); break; }
      const runs = r.data?.workflow_runs ?? [];
      for (const run of runs) byId.set(run.id, run);
      if (runs.length < 100) break;
    }
  }
  return [...byId.values()];
}

async function sweep() {
  const blind = (why) => {
    warn(`Merge queue sweep: ${why}; cancelling nothing.`);
    summary(["### Merge queue sweep", "", `${why}; cancelled nothing.`]);
  };
  const repo = await call(`${API}/repos/${REPO}`);
  const branch = repo.status === 200 ? repo.data?.default_branch : null;
  if (!branch) return blind(`the default branch could not be read (HTTP ${repo.status})`);
  // Ages are measured from here: a group made after the queue is read is always younger than the grace.
  const readAt = Date.now();
  const queue = await liveQueue(branch);
  if (!queue.ok) return blind(queue.why);
  // Read after the queue, so a group that merged just before the read is seen on the branch.
  const mergedShas = await recentCommits(branch);
  if (!mergedShas) return blind(`the recent commits of ${branch} could not be read`);
  const runs = await activeRuns();
  const victims = orphanRuns({ runs, branch, liveShas: queue.liveShas, heldPrs: queue.heldPrs, mergedShas, now: readAt, selfRunId: process.env.GITHUB_RUN_ID });
  let cancelled = 0;
  for (const r of victims) {
    const c = await call(`${API}/repos/${REPO}/actions/runs/${r.id}/cancel`, { method: "POST" });
    if (c.status === 202) {
      cancelled++;
      console.log(`cancelled run ${r.id} (${r.head_branch}, ${r.status})`);
    } else if (c.status === 409) {
      console.log(`run ${r.id} had already finished (${r.head_branch})`);
    } else {
      warn(`Could not cancel run ${r.id} (HTTP ${c.status}).`);
    }
  }
  const live = queue.liveShas.length + queue.heldPrs.length;
  const line = `merge queue sweep on ${branch}: ${live} live ${live === 1 ? "entry" : "entries"}, ${cancelled} orphan run${cancelled === 1 ? "" : "s"} cancelled`;
  console.log(line);
  summary(["### Merge queue sweep", "", line]);
}

async function priorComments(number) {
  const all = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await call(`${API}/repos/${REPO}/issues/${number}/comments?per_page=100&page=${page}`);
    if (r.status !== 200 || !Array.isArray(r.data)) break;
    all.push(...r.data);
    if (r.data.length < 100) break;
  }
  return all;
}

async function dequeued() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const pr = event.pull_request ?? {};
  const number = pr.number ?? event.number;
  const notice = dequeueNotice({ reason: event.reason, number, limitMinutes: process.env.MERGE_QUEUE_LIMIT_MINUTES, merged: pr.merged === true });
  if (!notice) {
    console.log(`pull request #${number} left the queue (${event.reason ?? "no reason"}): it merged or was taken out by hand, so no notice.`);
    return;
  }
  // The alert first: it shows on the run even when the comment cannot be posted.
  console.log(`::warning title=${notice.alert.title}::${notice.alert.detail}`);
  summary([`### ${notice.alert.title}`, "", notice.alert.detail]);
  // One notice per event. The run id names the event, so a re-run of this run finds its own marker.
  const key = process.env.GITHUB_RUN_ID ? `run-${process.env.GITHUB_RUN_ID}` : `sha-${pr.head?.sha}`;
  if (alreadyNoticed(await priorComments(number), key)) {
    console.log(`this run's notice is already on #${number}: not posting again.`);
    return;
  }
  const post = await call(`${API}/repos/${REPO}/issues/${number}/comments`, { method: "POST", body: { body: `${notice.comment}\n${noticeMarker(key)}` } });
  if (post.status === 201) console.log(`posted the notice on #${number}.`);
  else warn(`Could not post the notice on #${number} (HTTP ${post.status}). A pull request from a fork or from Dependabot runs with a read-only token, so the reason is on this run only.`);
}

async function auto() {
  let dropped = false;
  if (process.env.GITHUB_EVENT_NAME === "pull_request") {
    try { dropped = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")).action === "dequeued"; } catch { dropped = false; }
  }
  // The notice first, so the author hears before the sweep's API calls. Each fails soft on its own.
  if (dropped) await soft("dequeued", dequeued);
  await soft("sweep", sweep);
}

/** Run one part; anything it throws (GitHub unreachable, a bad event file) is a warning, not a failed job. */
async function soft(name, fn) {
  try {
    await fn();
  } catch (e) {
    warn(`Merge queue keeper (${name}) could not finish: ${e?.cause?.code ?? e?.name ?? "error"} ${e?.message ?? e}. Nothing more was done.`);
  }
}

const mode = process.argv[2];
const modes = { auto, sweep: () => soft("sweep", sweep), dequeued: () => soft("dequeued", dequeued) };
if (!Object.hasOwn(modes, mode)) {
  console.error("usage: merge-queue-keeper.mjs auto | sweep | dequeued");
  process.exit(2);
}
await modes[mode]();
process.exit(0);
