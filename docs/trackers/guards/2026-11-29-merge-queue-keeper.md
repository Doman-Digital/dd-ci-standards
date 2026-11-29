# Guard: merge queue keeper (29 November 2026)

Linear: DOM-18597 (orphan runs), DOM-18512 (a dropped pull request says so), both under DOM-834.

Two rounds, each with its tests committed failing first.

- Round one. `ba9fd61` holds the first tests and stubs; `cb854f8` is the first implementation.
- Round two, the review. `87cf116` holds tests only: 49 of the 74 tests in `test/merge-queue.test.mjs` fail against `cb854f8`. The commit after it is the fix, and all 74 pass.

All guards are in `test/merge-queue.test.mjs`. "Failed at `87cf116`" means the review found the behaviour missing or wrong.

## The sweep: what it must never cancel

| Guard | Result and evidence | Blind to |
| --- | --- | --- |
| a run whose `head_sha` is a live queue entry is kept; the replaced group's run goes (lib, and through the CLI) | passed at `87cf116`; passes now | a live entry GitHub's API leaves out of a read that otherwise looks whole |
| a run of another branch's merge queue is never touched (lib, CLI) | failed at `87cf116`: it was cancelled, because only the default branch's queue was read and every other sha looked dead; passes now | a queue branch name GitHub changes from `gh-readonly-queue/<base>/pr-<n>-<sha>`: then nothing is cancelled |
| a run whose commit is already on the default branch is kept (lib, CLI) | failed at `87cf116`: a merged group's runs were cancelled, marking the branch's own commit as cancelled; passes now | a group that merged more than 100 commits ago and still has an active run |
| nothing is cancelled when the queue read fails, carries a GraphQL error beside data, has another page, has a count that is not the entries read, or names an entry with neither a head commit nor a pull request (lib, CLI) | the HTTP 500, GraphQL error and `mergeQueue: null` cases passed at `87cf116`; another page and a wrong count failed (only a page of exactly 100 was distrusted); pass now | a reply that is wrong but consistent in every one of those fields |
| `mergeQueue: null` (a branch with no queue) is not an empty queue; an empty queue read whole makes old active runs orphans (lib, CLI) | passed at `87cf116`; passes now | nothing known |
| a queue entry with no head commit holds every run of its pull request (lib, CLI) | failed at `87cf116`: the entry was dropped from the live set; passes now | whether GitHub ever sends such an entry for a built group; not seen live |
| nothing is cancelled when the default branch or its recent commits cannot be read (CLI) | the default branch case passed at `87cf116`; the commits case failed, because commits were not read; passes now | nothing known |
| the queue of the repo's own default branch is read, not of a branch called `main` (CLI, default branch `trunk`) | failed at `87cf116` only on the new commits read; the branch variable was already right | nothing known |
| a run's age is measured from the moment the queue was read (CLI) | passed at `87cf116` for a young run; the fix moves the clock to before the queue read, so a slow run listing cannot age a new group's run past the grace | a queue listing that lags a new group by more than two minutes |
| the sweep's own run, a run that is not `merge_group`, and a finished run are never cancelled (lib, CLI) | passed at `87cf116`; passes now | a status GitHub adds later: it is not swept |
| runs are listed in all five active statuses, past the first page (CLI) | passed at `87cf116`; passes now | the real API's paging; a fake shows the code's reading of it |
| a run that had already finished (HTTP 409) is not counted as cancelled; a refused cancel is a warning (CLI) | the 409 case failed at `87cf116`; passes now | nothing known |
| when GitHub cannot be reached the job warns and stays green, in `sweep`, `auto` and `dequeued` (CLI) | failed at `87cf116`: the script crashed with exit 1; passes now | a hang inside one call longer than its 20-second timeout, which the job's 3-minute timeout ends |

## The notice

| Guard | Result and evidence | Blind to |
| --- | --- | --- |
| the table holds every reason GitHub lists and no other (lib) | failed at `87cf116`: the table did not exist; passes now | a value GitHub adds: the test's list is a copy, read 29 November 2026 |
| `MERGE` and `ALREADY_MERGED` give no notice while `pull_request.merged` is still false (lib, CLI) | failed at `87cf116`: only the string `MERGED` was known, so a merged pull request would have been told it had not merged; passes now | nothing known |
| `MANUAL` gives no comment and no alert (lib, CLI) | failed at `87cf116`; passes now | nothing known |
| `CI_TIMEOUT` names the limit passed in and says the checks were most likely waiting for a runner (lib, CLI with 180) | failed at `87cf116` on the wording; passes now | whether the caller's number is the queue's real setting |
| `CI_FAILURE` says a required check failed or was cancelled (lib) | failed at `87cf116`; passes now | which check |
| each other listed reason has its own sentence (lib) | failed at `87cf116`: all were "not recognised"; passes now | what GitHub means by `ROLL_BACK` in detail; the sentence stays general |
| an unknown value is a failure with the raw value shown; one that reads like a timeout or a failure is worded as one (lib) | failed at `87cf116` on the wording; passes now | nothing known |
| a raw reason cannot carry markup or a workflow command into the comment or the annotation (lib) | failed at `87cf116`; passes now | nothing known |
| every notice is what happened, why, what to do, with GitHub's reason, and no mention of a re-queue by the relay (lib) | failed at `87cf116`; passes now | how GitHub renders it |
| a second drop of the same head commit is told too; a re-run of the same run is not (lib, CLI) | failed at `87cf116`: the marker was the head sha, so a second drop was silent; passes now | a marker comment a person deletes before a re-run |
| a read-only token (a fork's or Dependabot's pull request) is a warning, the job stays green and the reason shows on the run (CLI, HTTP 403) | failed at `87cf116` on the message; the exit code was already 0 | a real fork pull request in a queue |

## The workflow, the action and the rule

| Guard | Result and evidence | Blind to |
| --- | --- | --- |
| the workflow starts on `workflow_call` alone (static, with the doctor's own `costedEvents`) | failed at `87cf116`: it also started on `merge_group` and `pull_request`, which let a ruleset require it and needed a budget row here | a ruleset that names it anyway: GitHub would not run it |
| the called workflow has no concurrency group (static) | failed at `87cf116`: a newer sweep cancelled an older one, which is a cancelled check on a live group; passes now | nothing known |
| one job, `keeper`, with the three permissions, the runner expression, `timeout-minutes: 3`, the action at `@v1` and mode `auto` (static) | failed at `87cf116`: two jobs, so two runner slots for one drop; passes now | whether `CI_RUNNER_QUEUE` is set in the org |
| `limit-minutes` is a number input, default 60, and reaches the script (static, CLI) | failed at `87cf116`: the input was `queue-limit-minutes` and the caller read a variable nobody had set; passes now | nothing known |
| `auto` posts the notice then sweeps on a drop, and only sweeps otherwise (CLI) | failed at `87cf116`: the mode did not exist; passes now | the real event payload |
| the header says why the keeper never re-queues, and that its check must never be required (static) | failed at `87cf116` on the required-check warning; passes now | a comment that says it while the code does otherwise; no code path re-queues |
| the caller in the header passes the doctor with a budget row, and carries the limit, the permissions and a run-keyed concurrency group (doctor over the header's own text) | failed at `87cf116`: the caller had no concurrency block, so CI-004 would have failed it in every queue repo; passes now | rules that read more than the file (settings, pins) |
| REG-010 fires without a caller, and for a caller missing a trigger or a write permission; passes `@v1` and a commit pin; is silent when the rules were not read; warns from 29 November and enforces from 13 December 2026 (doctor) | the permission cases failed at `87cf116`; the rest passed | a caller whose permissions are right in text but narrowed by the org |
| the README names `limit-minutes` and the monorepo's 180 (static) | failed at `87cf116`; passes now | nothing known |

## Notes

- The reason values are confirmed from GitHub's OpenAPI description (github/rest-api-description, `webhook-pull-request-dequeued`, `reason` enum, read 29 November 2026). The octokit/webhooks file `payload-schemas/api.github.com/pull_request/dequeued.schema.json` was read too and gives `reason` as a plain string with no values. No live payload has been seen.
- The GraphQL fields the sweep asks for (`entries.totalCount`, `pageInfo.hasNextPage`, `headCommit.oid`, `pullRequest.number`) are in GitHub's public schema, read 29 November 2026.
- `budget.yml` has no row for this repo: the workflow is `workflow_call` only, so its cost is in each caller's row (CI-035), and CI-036 would fail a row here. Each calling repo needs its own row, added with its caller.
- Not run against GitHub live. The cancel, the comment, the token's right to read `mergeQueue`, and the reason strings are proven against a fake API and GitHub's published schemas only. The first caller's first replaced group and first dropped pull request are the live proof.
