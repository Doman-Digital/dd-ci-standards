#!/usr/bin/env node
// Merge queue keeper, the network layer. The decisions are in lib/merge-queue.mjs.
//
// Usage: node scripts/merge-queue-keeper.mjs sweep | dequeued
//   sweep     cancel merge_group runs whose group the live queue no longer holds
//   dequeued  post one notice on a pull request the queue dropped (GITHUB_EVENT_PATH)
//
// Reads GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_EVENT_PATH, GITHUB_STEP_SUMMARY and
// MERGE_QUEUE_LIMIT_MINUTES (default 60). GITHUB_API_URL and GITHUB_GRAPHQL_URL can point at a fake.
import { readFileSync, appendFileSync } from "node:fs";
import { orphanRuns, dequeueNotice, alreadyNoticed, noticeMarker } from "../lib/merge-queue.mjs";

const API = process.env.GITHUB_API_URL || "https://api.github.com";
const GRAPHQL = process.env.GITHUB_GRAPHQL_URL || `${API}/graphql`;
const REPO = process.env.GITHUB_REPOSITORY || "";
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const STATUSES = ["queued", "in_progress", "waiting", "pending", "requested"];
const QUEUE_PAGE = 100;
const MAX_PAGES = 20;

const headers = { authorization: `Bearer ${TOKEN}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json" };

async function call(url, { method = "GET", body } = {}) {
  const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

function summary(lines) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, lines.join("\n") + "\n");
}

/** Head shas of the live queue, or null when it cannot be read or is too long to read whole. */
async function liveQueueShas(defaultBranch) {
  const query = `query($owner:String!,$name:String!,$branch:String!){repository(owner:$owner,name:$name){mergeQueue(branch:$branch){entries(first:${QUEUE_PAGE}){nodes{headCommit{oid}}}}}}`;
  const [owner, name] = REPO.split("/");
  const r = await call(GRAPHQL, { method: "POST", body: { query, variables: { owner, name, branch: defaultBranch } } });
  if (r.status !== 200 || r.data?.errors) return null;
  const nodes = r.data?.data?.repository?.mergeQueue?.entries?.nodes;
  if (!Array.isArray(nodes)) return null;
  // A full page may be cut short: then a live group could be missing, so treat the queue as unreadable.
  if (nodes.length >= QUEUE_PAGE) return null;
  return nodes.map((n) => n?.headCommit?.oid).filter(Boolean);
}

async function activeRuns() {
  const out = [];
  for (const status of STATUSES) {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const r = await call(`${API}/repos/${REPO}/actions/runs?event=merge_group&status=${status}&per_page=100&page=${page}`);
      if (r.status !== 200) { console.log(`::warning::Could not list ${status} merge_group runs (HTTP ${r.status}).`); break; }
      const runs = r.data?.workflow_runs ?? [];
      out.push(...runs);
      if (runs.length < 100) break;
    }
  }
  return out;
}

async function sweep() {
  const repo = await call(`${API}/repos/${REPO}`);
  const defaultBranch = repo.data?.default_branch;
  if (!defaultBranch) {
    console.log("::warning::Could not read the default branch; cancelling nothing.");
    return 0;
  }
  const liveShas = await liveQueueShas(defaultBranch);
  if (liveShas === null) console.log("::warning::Could not read the merge queue; cancelling nothing.");
  const runs = liveShas === null ? [] : await activeRuns();
  const selfRunId = process.env.GITHUB_RUN_ID;
  const victims = orphanRuns({ runs, liveShas, now: new Date(), selfRunId });
  let cancelled = 0;
  for (const r of victims) {
    const c = await call(`${API}/repos/${REPO}/actions/runs/${r.id}/cancel`, { method: "POST" });
    if (c.status === 202 || c.status === 409) {
      cancelled++;
      console.log(`cancelled run ${r.id} (${r.head_branch ?? r.head_sha}, ${r.status})`);
    } else {
      console.log(`::warning::Could not cancel run ${r.id} (HTTP ${c.status}).`);
    }
  }
  const line = `merge queue sweep: ${liveShas ? liveShas.length : "unreadable"} live entries, ${cancelled} orphan run${cancelled === 1 ? "" : "s"} cancelled`;
  console.log(line);
  summary([`### Merge queue sweep`, "", line]);
  return 0;
}

async function dequeued() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const pr = event.pull_request ?? {};
  const sha = pr.head?.sha;
  const limitMinutes = Number(process.env.MERGE_QUEUE_LIMIT_MINUTES) || 60;
  const notice = dequeueNotice({ reason: event.reason, number: pr.number, limitMinutes, merged: pr.merged === true });
  if (!notice) {
    console.log(`pull request #${pr.number} merged or left without a failure: no notice.`);
    return 0;
  }
  const comments = await call(`${API}/repos/${REPO}/issues/${pr.number}/comments?per_page=100`);
  if (comments.status === 200 && alreadyNoticed(comments.data, sha)) {
    console.log(`a notice for ${sha} is already on #${pr.number}: not posting again.`);
    return 0;
  }
  const body = `${notice.comment}\n${noticeMarker(sha)}`;
  const post = await call(`${API}/repos/${REPO}/issues/${pr.number}/comments`, { method: "POST", body: { body } });
  if (post.status !== 201) console.log(`::warning::Could not post the notice on #${pr.number} (HTTP ${post.status}).`);
  console.log(`::warning title=${notice.alert.title}::${notice.alert.detail}`);
  summary([`### ${notice.alert.title}`, "", notice.alert.detail]);
  return 0;
}

const mode = process.argv[2];
const modes = { sweep, dequeued };
if (!modes[mode]) {
  console.error("usage: merge-queue-keeper.mjs sweep | dequeued");
  process.exit(2);
}
process.exit(await modes[mode]());
