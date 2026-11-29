# Guard: merge queue keeper (29 November 2026)

Linear: DOM-18597 (orphan runs), DOM-18512 (a dropped pull request says so), both under DOM-834.

Failing first: commit `ba9fd61` holds the tests and the stubs only. The stubs return nothing, so the tests run and the ones that expect a cancel or a notice fail. Commit 2 is the implementation.

| Guard | Result and evidence | Blind to |
| --- | --- | --- |
| an orphan merge_group run is cancelled and a live one is kept (lib) | failed at `ba9fd61` (stub cancels nothing); passes now | a sha that is live in the queue but whose run is for a different group |
| two groups holding the same pull request: the active replacement keeps its runs (lib) | failed at `ba9fd61`; passes now | a pull request that appears in two groups under different shas |
| the current run is never cancelled (lib) | passed at `ba9fd61` too (the stub cancels nothing); passes now | nothing beyond the sha and id match |
| a run younger than the grace is kept (lib) | passed at `ba9fd61` too; passes now | a queue listing that lags by more than two minutes |
| an unreadable queue cancels nothing (lib) | passed at `ba9fd61` too; passes now | a queue that reads but is partial (a read is only partial at 100 entries, which the CLI treats as unreadable) |
| non-merge_group runs and completed runs are never touched (lib) | passed at `ba9fd61` too; passes now | a status GitHub adds later |
| dequeue reason MERGED gives no notice (lib) | failed at `ba9fd61`; passes now | a reason string GitHub has not yet sent (see Notes) |
| a timeout reason gives a comment that names the limit (lib) | failed at `ba9fd61`; passes now | the exact timeout reason string, which GitHub does not document |
| an unknown reason is a failure that shows the raw reason (lib) | failed at `ba9fd61`; passes now | nothing: every unrecognised reason is shown raw |
| sweep cancels only the orphan run, through the CLI (fake API) | failed at `ba9fd61`, because the CLI did not exist; passes now | the real GitHub API's pagination and status values; a fake only shows the code's reading of them |
| sweep cancels nothing when the queue cannot be read (fake API) | failed at `ba9fd61`, because the CLI did not exist; passes now | a 200 response that carries a wrong shape |
| dequeued posts one notice naming the limit (fake API) | failed at `ba9fd61`; passes now | the real comment rendering on GitHub |
| dequeued does not post a second notice for the same head sha (fake API) | failed at `ba9fd61`; passes now | a comment edited or deleted by a person |
| dequeued with reason MERGED posts nothing (fake API) | failed at `ba9fd61`; passes now | nothing beyond the `merged` flag and the MERGED reason |
| the workflow has the triggers, permissions, runner expression and timeout (static) | failed at `ba9fd61` (stub file); passes now | whether a caller can actually reach the workflow |
| the notice job has no job-level concurrency group (static) | failed at `ba9fd61`; passes now | the top-level concurrency group, which the notice relies on for its per-run group |
| the workflow says the keeper never re-queues the pull request (static) | failed at `ba9fd61`; passes now | a comment that says it but code that does it |
| REG-010 fires for a merge-queue repo without the caller and is quiet with it (doctor) | failed at `ba9fd61`, because the rule did not exist; passes now | a caller that names the file but has the wrong triggers |

Notes

- GitHub's docs list the `reason` field of a pull request `dequeued` event as a required string and do not list its values (read 29 November 2026, the webhook events page and rest-api-description issue 3838, closed as stale). The keeper therefore treats a merged pull request as merged by `pull_request.merged`, not by a reason string, and matches timeouts and failures by pattern. The exact values GitHub sends are still to be seen in a live payload.
- The four tests that passed at `ba9fd61` assert that nothing is cancelled. An empty stub satisfies them, so they guard against over-cancelling only. The two orphan cancels and the two-group case are what show the sweep acts.
- Not run against GitHub live: no real merge queue group has been replaced in this change, so the cancel and the notice are proven against a fake API only.
