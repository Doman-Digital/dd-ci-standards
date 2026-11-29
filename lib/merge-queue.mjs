// Merge queue keeper (DOM-18597 orphan runs, DOM-18512 a dropped pull request says so).
//
// Pure decisions, no network. scripts/merge-queue-keeper.mjs reads GitHub and passes the answers in.
//
// Why orphans exist. When the queue rebuilds a group (main moved, an entry ahead failed) or drops a
// pull request (its checks did not finish inside the queue's limit), the old group's merge_group runs
// are not cancelled. They wait for a self-hosted runner slot for a group that no longer exists. In 14
// days, to 29 November 2026, 121 such jobs were cancelled by hand or by timeout while still waiting.
//
// A group's run head_sha is the entry's headCommit.oid in the live queue (GraphQL mergeQueue), so a run
// whose sha is not live belongs to a group that has gone.

const ACTIVE = new Set(["queued", "in_progress", "waiting", "pending", "requested"]);
const DEFAULT_GRACE_MS = 2 * 60_000;

/**
 * The merge_group runs to cancel: an active run whose head_sha is no longer a live queue entry, created
 * longer ago than the grace period, and not this run. With no readable queue (liveShas null or undefined)
 * nothing is cancelled: the keeper is blind, so it does not guess.
 */
export function orphanRuns({ runs, liveShas, now, selfRunId, graceMs = DEFAULT_GRACE_MS }) {
  if (!Array.isArray(liveShas)) return [];
  const live = new Set(liveShas);
  const t = now instanceof Date ? now.getTime() : Number(now);
  return (runs ?? []).filter((r) => {
    if (r.event !== "merge_group") return false;
    if (!ACTIVE.has(r.status)) return false;
    if (!r.head_sha || live.has(r.head_sha)) return false;
    if (selfRunId != null && String(r.id) === String(selfRunId)) return false;
    const created = Date.parse(r.created_at);
    if (!Number.isFinite(created) || t - created <= graceMs) return false;
    return true;
  });
}

/** The marker a notice carries, so a second run for the same head sha does not post again. */
export function noticeMarker(sha) {
  return `<!-- dd-merge-queue-keeper dequeued ${sha} -->`;
}

/** True when one of the pull request's comments already carries this head sha's marker. */
export function alreadyNoticed(comments, sha) {
  const marker = noticeMarker(sha);
  return (comments ?? []).some((c) => typeof c?.body === "string" && c.body.includes(marker));
}

// GitHub's pull_request `dequeued` payload has a `reason` field. GitHub's docs do not list its values
// (checked 29 November 2026), so the merged decision rests on pull_request.merged, and the reason is read
// by pattern. Any reason that is not recognised is treated as a failure and shown raw.
const TIMED_OUT = /TIMED?[_ -]?OUT/i;
const FAILED = /FAIL/i;

/**
 * What to tell the pull request's author when it leaves the queue. null when it merged or otherwise
 * left without a failure. Otherwise { comment, alert: { title, detail, severity } }.
 */
export function dequeueNotice({ reason, number, limitMinutes, merged = false }) {
  const why = String(reason ?? "").trim();
  if (merged === true || /^MERGED$/i.test(why)) return null;
  const limit = Number(limitMinutes) > 0 ? Number(limitMinutes) : 60;
  const head = `This pull request (#${number}) was taken out of the merge queue, so it has not merged.`;
  let what;
  if (TIMED_OUT.test(why)) {
    what = `Its checks did not finish inside the queue's ${limit}-minute limit; they were waiting for a runner.`;
  } else if (FAILED.test(why)) {
    what = "A required check failed while it was in the queue.";
  } else {
    what = `GitHub gave the reason \`${why || "(none)"}\`, which this keeper does not recognise.`;
  }
  const todo = "To merge it, fix anything that failed, then queue it again.";
  const comment = [head, what, todo, "", "This is a comment from the merge queue keeper. It does not re-queue the pull request: that is done by the relay, not by this workflow.", ""].join("\n");
  return {
    comment,
    alert: {
      title: `Pull request #${number} left the merge queue`,
      detail: `${what} ${todo}`,
      severity: "warning",
    },
  };
}
