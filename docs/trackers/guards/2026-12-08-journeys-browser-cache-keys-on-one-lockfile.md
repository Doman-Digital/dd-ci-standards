# Guard: journeys browser cache keys on one lockfile (8 December 2026)

Linear: DOM-487. Pull request #267, commit `f0d198959`.

The shared journeys workflow keyed its browser cache on `hashFiles('**/pnpm-lock.yaml')`. On a self-hosted runner the workspace keeps `node_modules`, so the `**/` pattern walks all of it. On 7 December 2026 a scheduled journeys run passed every journey and then failed in the cache post-step: `hashFiles` did not finish within 120 seconds.

The guard is `test/lockfile-hash.test.mjs`. It was added in the same pull request as the fix.

## The guard

| Guard (test name) | Result and evidence | Blind to |
| --- | --- | --- |
| `shared workflows and actions are read by this guard`: `playwright-journeys.yml` is among the scanned files, and at least 10 files are scanned | not recorded in the pull request | a scan that finds 10 or more files but misses the one that matters in future; a folder outside `.github`, `doctor`, `gitleaks` and `visual` |
| ``no shared workflow or action hashes a lockfile with a `**/` pattern``: it fails if any line in a `.yml` or `.yaml` file under `.github`, `doctor`, `gitleaks` or `visual` has `hashFiles(` followed by a pattern that starts with `**`, in single, double or backtick quotes | failed on the old workflow, naming line 149, then passed with the fix (pull request description) | a walking pattern that does not start with `**` (for example `src/**`); a `hashFiles` call split over lines; `hashFiles` in a file type other than YAML or in a folder not listed; a slow `hashFiles` for any other reason |
| `playwright-journeys keys the browser cache on its lockfile input`: the workflow has a `lockfile` input defaulting to `pnpm-lock.yaml`, and the cache key is exactly `playwright-${{ runner.os }}-${{ hashFiles(inputs.lockfile) }}` | not recorded in the pull request | a caller that passes a path that does not exist or a pattern that walks; a cache key changed to a different but equally slow form |

## What changed with it

- `.github/workflows/playwright-journeys.yml` gains an optional `lockfile` input, relative to the repository root and not to `working-directory`, defaulting to `pnpm-lock.yaml`. The cache key is `hashFiles(inputs.lockfile)`: one exact path.
- A repository with one lockfile at its root gets the same key as before and needs no change. A repository with its lockfile elsewhere passes the path.
- The README gained a line about the input.

## Notes

- The cause is read from the failed run's log. The timing could not be reproduced on demand.
- `actionlint` was not available where the pull request was written, so the workflow change was not linted there.
- The guard reads text. It does not run the workflow, so the first journeys run on a self-hosted runner after release is the live proof.
