// Merge queue keeper (DOM-18597 orphan runs, DOM-18512 a dropped pull request says so).
//
// Pure decisions, no network. scripts/merge-queue-keeper.mjs reads GitHub and passes the answers in.
//
// Why orphans exist. When the queue rebuilds a group (main moved, an entry ahead failed) or drops a
// pull request (its checks did not finish inside the queue's limit), the old group's merge_group runs
// are not cancelled. They wait for a self-hosted runner slot for a group that no longer exists. In 14
// days, to 29 November 2026, 121 such jobs were cancelled by hand or by timeout while still waiting.
//
// A group's run head_sha is the entry's headCommit.oid in the live queue (GraphQL mergeQueue, shown
// live on 29 November 2026), so a run whose sha is not live belongs to a group that has gone.
//
// The cost of a wrong cancel. A cancelled required check on a live group drops that pull request from
// the queue, which is worse than leaving an orphan to wait. So every rule below errs towards keeping a
// run, and anything the keeper could not read whole means it cancels nothing.

export const ACTIVE_STATUSES = Object.freeze(["queued", "in_progress", "waiting", "pending", "requested"]);
const ACTIVE = new Set(ACTIVE_STATUSES);
const DEFAULT_GRACE_MS = 2 * 60_000;

/** A merge group's branch is gh-readonly-queue/<base branch>/pr-<number>-<sha>. { base, pr } or null. */
export function queueBranch(headBranch) {
  const m = /^gh-readonly-queue\/(.+)\/pr-(\d+)-[0-9A-Za-z]+$/.exec(String(headBranch ?? ""));
  return m ? { base: m[1], pr: Number(m[2]) } : null;
}

/**
 * Is a reply to the mergeQueue query one to act on? { ok: true, liveShas, heldPrs } or { ok: false, why }.
 *
 * Not trusted: a failed call, a GraphQL error (even beside data), a branch with no merge queue
 * (mergeQueue null, which is not an empty queue), a reply cut short by a page boundary or whose count is
 * not the number of entries read, and an entry that names neither a head commit nor a pull request.
 * An entry with a pull request but no head commit yet is held by number: every run of that pull request
 * is kept (heldPrs).
 */
export function queueFromReply({ status, data } = {}) {
  const no = (why) => ({ ok: false, why });
  if (status !== 200) return no(`the queue read failed (HTTP ${status})`);
  if (!data || typeof data !== "object") return no("the queue read gave no JSON");
  if (data.errors) return no("the queue read came back with a GraphQL error");
  const repository = data.data?.repository;
  if (!repository) return no("the repository could not be read");
  if (repository.mergeQueue === null) return no("GitHub gave no merge queue for this branch (it has none, or this token may not read it)");
  const entries = repository.mergeQueue?.entries;
  if (!Array.isArray(entries?.nodes)) return no("the queue read gave no list of entries");
  if (entries.pageInfo?.hasNextPage !== false) return no("the queue is longer than one page, so some live groups were not read");
  if (entries.totalCount !== entries.nodes.length) return no(`the queue says it has ${entries.totalCount} entries and ${entries.nodes.length} were read`);
  const liveShas = [];
  const heldPrs = [];
  for (const n of entries.nodes) {
    const oid = n?.headCommit?.oid;
    const number = n?.pullRequest?.number;
    if (typeof oid === "string" && oid) liveShas.push(oid);
    else if (Number.isInteger(number)) heldPrs.push(number);
    else return no("a queue entry named neither a head commit nor a pull request");
  }
  return { ok: true, liveShas, heldPrs };
}

/**
 * The merge_group runs to cancel. A run is an orphan only when all of this holds:
 *   - the queue of `branch` was read whole (liveShas an array) and so were the branch's recent commits
 *     (mergedShas an array): with either unread the keeper is blind, and cancels nothing;
 *   - it is a merge_group run, in an active status, on a queue branch of `branch` (a run of another
 *     branch's queue is never in this queue, so it is never judged by it);
 *   - its head_sha is not a live entry, and is not already on the branch (that group merged: its runs
 *     are finishing, and a cancel would only mark the branch's own commit as cancelled);
 *   - its pull request is not one a queue entry holds without a head commit (heldPrs);
 *   - it is not this run (selfRunId);
 *   - it was created more than the grace before `now`. `now` is the moment the queue was read, not the
 *     moment of the cancel: a group made after the read is younger than the read, however long the run
 *     listing takes.
 */
export function orphanRuns({ runs, branch, liveShas, heldPrs = [], mergedShas, now, selfRunId, graceMs = DEFAULT_GRACE_MS }) {
  if (!Array.isArray(liveShas) || !Array.isArray(mergedShas) || !Array.isArray(heldPrs)) return [];
  if (typeof branch !== "string" || !branch) return [];
  const live = new Set(liveShas);
  const merged = new Set(mergedShas);
  const held = new Set(heldPrs.map(Number));
  const t = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(t)) return [];
  return (runs ?? []).filter((r) => {
    if (r?.event !== "merge_group") return false;
    if (!ACTIVE.has(r.status)) return false;
    const q = queueBranch(r.head_branch);
    if (!q || q.base !== branch) return false;
    if (!r.head_sha || live.has(r.head_sha) || merged.has(r.head_sha)) return false;
    if (held.has(q.pr)) return false;
    if (selfRunId != null && String(r.id) === String(selfRunId)) return false;
    const created = Date.parse(r.created_at);
    if (!Number.isFinite(created) || t - created <= graceMs) return false;
    return true;
  });
}

/**
 * The marker a notice carries. The key names the event that caused it (the workflow run), so a re-run of
 * that run does not post again, and a second drop of the same commit, which is a new run, is told too.
 */
export function noticeMarker(key) {
  return `<!-- dd-merge-queue-keeper dequeued ${key} -->`;
}

/** True when one of the pull request's comments already carries this key's marker. */
export function alreadyNoticed(comments, key) {
  const marker = noticeMarker(key);
  return (comments ?? []).some((c) => typeof c?.body === "string" && c.body.includes(marker));
}

// The `reason` of a pull_request `dequeued` event. The values are GitHub's own list: the enum on
// webhook-pull-request-dequeued in github/rest-api-description (read 29 November 2026). GitHub's prose
// docs and the octokit/webhooks schema give only "string". A row is null (say nothing) or
// { why(limit), todo }.
const AGAIN = "Nothing in it needs to change: queue it again.";
const TIMEOUT = {
  why: (limit) => `Its checks did not finish inside the queue's ${limit}-minute limit, most likely because they were waiting for a runner.`,
  todo: AGAIN,
};
const FAILURE = {
  why: () => "A required check failed or was cancelled while it was in the queue.",
  todo: "Open the failed merge queue run in the Actions tab, fix the cause, then queue it again.",
};
const REASONS = Object.freeze({
  // It merged. pull_request.merged may not be true yet when the event fires, so the reason decides first.
  MERGE: null,
  ALREADY_MERGED: null,
  // Someone took it out on purpose: they know.
  MANUAL: null,
  CI_TIMEOUT: TIMEOUT,
  CI_FAILURE: FAILURE,
  MERGE_CONFLICT: {
    why: () => "It conflicts with the base branch, or with a pull request ahead of it in the queue.",
    todo: "Update the branch, settle the conflict, then queue it again.",
  },
  QUEUE_CLEARED: {
    why: () => "The whole queue was cleared, so every pull request in it was removed.",
    todo: AGAIN,
  },
  ROLL_BACK: {
    why: () => "GitHub rolled the queue back, and this pull request went with it.",
    todo: AGAIN,
  },
  BRANCH_PROTECTIONS: {
    why: () => "A rule on the base branch stopped the merge.",
    todo: "Open the merge box on this pull request to see which rule, meet it, then queue it again.",
  },
  GIT_TREE_INVALID: {
    why: () => "GitHub could not build the merge: the Git tree it made was not valid.",
    todo: "Update the branch from the base branch, then queue it again.",
  },
  INVALID_MERGE_COMMIT: {
    why: () => "The merge commit GitHub built for it was not valid.",
    todo: "Update the branch from the base branch, then queue it again.",
  },
  UNKNOWN_REMOVAL_REASON: {
    why: () => "GitHub did not say why.",
    todo: "Look at this pull request's timeline for what happened, then queue it again.",
  },
});
/** Every reason GitHub lists. A test holds this to GitHub's list, so a new value is noticed. */
export const DEQUEUE_REASONS = Object.freeze(Object.keys(REASONS));

// A value GitHub adds later is not in the table. It is read by pattern, and always shown raw.
const TIMED_OUT = /TIMED?[_ -]?OUT/;
const FAILED = /FAIL/;
/** A raw reason made safe to print in a comment and in a one-line workflow command. */
const printable = (s) => s.replace(/[^A-Za-z0-9_ -]/g, "").slice(0, 60);

/**
 * What to tell the pull request's author when it leaves the queue: { comment, alert: { title, detail,
 * severity } }, or null when there is nothing to say (it merged, or someone took it out by hand).
 * merged is a second guard: a pull request that has merged is never told it has not.
 *
 * The comment is three sentences: what happened, why, what to do next. It never promises a re-queue:
 * nothing re-queues a pull request yet (the workflow's header has why this keeper cannot).
 */
export function dequeueNotice({ reason, number, limitMinutes, merged = false }) {
  if (merged === true) return null;
  const raw = String(reason ?? "").trim();
  const key = raw.toUpperCase();
  const known = Object.hasOwn(REASONS, key);
  if (known && REASONS[key] === null) return null;
  const limit = Number(limitMinutes) > 0 ? Number(limitMinutes) : 60;
  const shown = printable(raw);
  let row;
  let why;
  if (known) {
    row = REASONS[key];
    why = row.why(limit);
  } else if (!shown) {
    row = REASONS.UNKNOWN_REMOVAL_REASON;
    why = "GitHub gave no reason.";
  } else if (TIMED_OUT.test(key)) {
    row = TIMEOUT;
    why = `${row.why(limit)} GitHub's reason was \`${shown}\`.`;
  } else if (FAILED.test(key)) {
    row = FAILURE;
    why = `${row.why(limit)} GitHub's reason was \`${shown}\`.`;
  } else {
    row = REASONS.UNKNOWN_REMOVAL_REASON;
    why = `GitHub's reason was \`${shown}\`, which this keeper does not know.`;
  }
  const comment = [
    `The merge queue removed this pull request (#${number}), so it has not merged.`,
    "",
    `**Why:** ${why}`,
    "",
    `**What to do:** ${row.todo}`,
    "",
    `<sub>From the merge queue keeper. GitHub's reason: \`${shown || "(none)"}\`.</sub>`,
    "",
  ].join("\n");
  return {
    comment,
    alert: {
      title: `Pull request #${number} left the merge queue`,
      detail: `${why} ${row.todo}`.replace(/`/g, ""),
      severity: "warning",
    },
  };
}
