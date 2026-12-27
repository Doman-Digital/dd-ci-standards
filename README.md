# ci-standards

Shared CI policy, cost registry, and Renovate preset for the Doman Digital
portfolio (15 repos across 8 GitHub accounts as of 2026-08-16). Public
because both Renovate's cross-owner `extends` and GitHub's cross-owner
reusable workflows require it. Nothing in here is a secret: callers pass
their own via `secrets: inherit`.

**Status:** in use, consumed by tag (`@v1`, which moves with every release since 2026-10-03).
**Used by:** every repo whose CI calls `policy.yml` or whose Renovate config extends `default.json`, the `dd` command, and the estate sweep in `dd-repo-registry`.

## The DD Framework rulebook

Since 3 October 2026 this repo is the rulebook of the DD Framework: one
versioned set of rules that every Doman Digital repo is checked against, the
same way in three places.

| Where | How |
| --- | --- |
| On your machine | `node <dd-ci-standards checkout>/bin/dd.mjs doctor <repo>` (npx from GitHub is blocked where npm has `allow-git` off, as on dd-main-01) |
| On every PR | `policy.yml` (below), which runs the `doctor` action |
| Daily, every repo | the estate sweep in `Doman-Digital/dd-repo-registry` |

- **`rules.json`**: each rule's id, the incident it came from, the repo kinds
  it applies to, and two dates. From `warn_from` it is reported; from
  `enforce_from` it fails. The two are at most 90 days apart, so a new rule
  warns everyone first and nothing warns forever. `dd rules` lists them with
  today's level.
- **`lib/rules.mjs`**: the checks. **`lib/engine.mjs`**: which rules apply to
  a repo's kind and visibility on a date, and exemptions.
- **`test/fixtures.mjs`**: a failing and a passing example of every rule. The
  tests fail if a rule has none, so no rule ships that has not been seen to
  catch its own target.
- **`bin/dd.mjs`**: the command. `dd doctor` reports; `dd adopt` brings a
  repo up to the rules (`lib/adopt.mjs`); `dd new` makes a repo that starts
  compliant (`lib/new.mjs`); `dd client new <slug>` onboards a client by
  forwarding to dd-repo-registry's step table (`lib/client.mjs`). On dd-work-01
  and other Linux boxes `dd` is the coreutils disk copy, so run it as
  `dd-framework <verb>` (dd-claude-kit `tools/box/dd-framework`): it refreshes
  `~/.dd/run/dd-ci-standards` to origin/main and runs this `bin/dd.mjs` from there.
  A run that writes (`dd-framework client new` without `--dry-run`) uses the
  working clone of dd-repo-registry in `~/GitHub`, never the job copy.

### Adopting a repo

`dd adopt <repo checkout>` makes one reviewable change:

- writes the files the framework owns: the policy check caller
  (`.github/workflows/ci-standards-policy.yml`) where the org ruleset
  `dd-policy-required` does not run the check (public repos, client
  accounts; REG-003), and a `renovate.json` extending the shared preset, or
  corrects one that uses the old name;
- records everything else the doctor finds in `.github/dd.json` as
  exemptions that expire in 60 days.

It also rewrites the lines the rulebook decides: each job's `runs-on`
(CI-022, below).

So the adopting PR is green on arrival, and every piece of existing debt has
a line in the repo and a date. When the date passes the finding fails again.
A second run changes nothing. `--dry-run` prints the plan. `--only CI-022`
writes that rule's fix and nothing else, for a repo that adopted before the
rule existed.

### Runner pools

Which runner a job uses is decided here, never in the repo (CI-022,
DOM-834). dd-ci-01 has two pools: the standard one (`vars.CI_RUNNER`,
4 vCPU) and the light one (`vars.CI_RUNNER_LIGHT`, `dd-ci-light`, 2 vCPU and
3 GiB). A job's own `timeout-minutes` places it:

| The job | runs-on |
| --- | --- |
| `timeout-minutes` of 5 or less | `${{ vars.CI_RUNNER_LIGHT \|\| vars.CI_RUNNER \|\| 'ubuntu-latest' }}` |
| a longer timeout, one set by an expression, or `services:` / `container:` | `${{ vars.CI_RUNNER \|\| 'ubuntu-latest' }}` |

The 5 is `LIGHT_MAX_TIMEOUT` in `lib/rules.mjs`. Measured over the 7 days
to 19 October 2026, the jobs it moves finish in a median of under a
minute (the monorepo's `changes` 0.65 minutes over 204 runs, its gate 0.17).
A job that runs out of time on the light pool had the wrong timeout: raise
it and the rule moves the job back. Both expressions fall back to the pool
the job used before when a variable is unset, and both variables are
private to the organisation's private repos, so a public repo never reaches
either (CI-002 still fails it). `dd adopt` rewrites `runs-on`; nothing else
in the job changes.
### Making a repo

**GitHub's included minutes (CI-028, DOM-1079).** The Enterprise plan includes
50,000 GitHub-hosted minutes a month on an Actions budget of $0, so a job may
run there only if `hosted-jobs.json` lists it (repo, workflow file, job id),
and then as `${{ vars.CI_RUNNER_HOSTED || vars.CI_RUNNER || 'ubuntu-latest' }}`.
The organisation variable `CI_RUNNER_HOSTED` is `ubuntu-latest` until
`dd-ci-hosted-valve` (dd-netcup-config `alerts/ci-hosted-valve.py`) reads 90%
of the allowance and sets it to `dd-ci-ephemeral`; it sets it back when the
billing month rolls over. CI-022 leaves a job on the variable to CI-028, and
CI-028 reports a job on the variable that is not listed, a listed job that
left it, and a listed job whose `runs-on` is not the expression above. The
list is empty until the organisation's plan reads `enterprise`.

The private repo `dd-client-ci` runs client repos' CI on the same allowance (DOM-1644): a client repo in its own account cannot draw on the org's minutes, so its checks run there and the result is posted back to the client's commit. Its two jobs are listed here like any other.

```sh
node <dd-ci-standards checkout>/bin/dd.mjs new --kind dd-site dd-example \
  --description "What the repo is, in a sentence." --programme DOM-123 --answers answers.json
```

`--programme` is the site's programme issue. The released create-site refuses
to scaffold without it (its Stage 05 gate), so `dd new` stops before making
anything when it is missing. A `--local` starter, such as the nightly check,
may skip the gate with `--no-gate` or `DD_CREATE_SITE_NO_GATE=1` (that exact value). For any other run `dd new` removes that variable before create-site starts, so a repo that will be pushed always meets the gate.

In order, and stopping at the first failure:

1. `create-next-app` (or `create-astro` with `--framework astro`), `pnpm
   install`, then `@domandigital/create-site` with the repo's visibility;
2. `dd adopt`, then `dd doctor`, which must be clean: nothing failing,
   warning or exempt. A starter that needs an exemption on its first day is a
   bug in the starter, so nothing is made on GitHub;
3. the repo in Doman-Digital with its description and tags (kind,
   `in-development`, `doman-digital`), auto-merge and delete-branch-on-merge
   turned on (REG-004), and the first commit on `main`;
4. a ruleset on `main`: pull requests only, and, where the repo has the
   caller, the policy check (`ci-standards-policy / check`) required, so a PR
   that breaks a rule past its enforce date cannot merge. A private
   Doman-Digital repo has no caller: the org ruleset runs the check and blocks
   the merge itself. GitHub's Free plan has no
   rulesets for private repos; there `dd new` says the repo is unprotected
   instead of pretending;
5. a pull request on `Doman-Digital/dd-repo-registry` adding its entry.

Deleting a repo made this way needs its registry entry removed too (close
the PR if it has not merged), or the sweep reports it every morning as
REG-005, registered but not visible.

`--dry-run` prints the plan; `--local` stops after step 2 (the nightly
starter job in dd-packages uses it); `--create-site <cli.js>` runs a
create-site build instead of the published one. It needs a token that can
create repos in the organisation (`GH_TOKEN`, or `gh auth login`).

It refuses `personal` and `it-portfolio` (outside the framework) and any owner
but Doman-Digital (personal-account repos cannot run Actions).

**Client repos (`client-site`, `client-app`; DOM-18123, DOM-18155).** A client
repo is pushed by the founder, the invited collaborator with Write, under their
own `gh` login. It is not pushed with a GitHub App installation token (the
founder, 19 November 2026: Apps are no longer needed for pushing). The Doman
Digital GitHub App is installed on the repo for checks and workflow dispatch
only, as `access-standard.yaml` in dd-repo-registry says. Many client repos sit
in the client's own account, where this repo's Actions and rulesets do not
reach. So `dd new` takes the governed route:

```sh
node <dd-ci-standards checkout>/bin/dd.mjs new --kind client-site acme-plumbing \
  --description "What the repo is, in a sentence." --owner acme-plumbing-ltd \
  --programme DOM-123 --answers answers.json
```

It runs steps 1 and 2 above (create-site with `--programme`, `dd adopt`, `dd
doctor` clean, which now includes PKG-003) and stops: **it does not create the
GitHub repo and does not push.** Every client account in dd-repo-registry today
is a personal one (checked 18 November 2026), so the account owner creates the
empty repo, invites the founder as a collaborator with Write, and installs the
App on it (adding the repo to the installation if they picked selected
repositories). Once the folder is clean, `dd new` prints the rest: a check that
`gh` is logged in and the login can push (`gh auth status`, then
`gh api repos/<repo> --jq .permissions.push`), which stops the run if either
fails and never starts a login flow; `git init` and a commit; the remote; the
first push through `gh`'s own credential helper
(`-c 'credential.helper=!gh auth git-credential'`); then the tags to set and the
registry row. The first real push has not yet been run against a client repo; it
waits for the next brand-new client repo. `test/new.test.mjs` fails if the printed
route asks for an installation token again (`dd-gh-app`, `--perms`, `GH_TOKEN`,
a login flow). This applies to every brand-new client repo. The one existing client repo that still needs the App for bot merging and pushing keeps that setup; `dd new` never makes or touches it, and its change is a separate piece of work. `--programme` is required; `--owner` is the account the repo
will live in (default Doman-Digital).

`--programme DOM-123` is passed to create-site for every kind. `--no-gate`
(create-site skips its programme gate) is accepted only with `--local`, for the
nightly starter in dd-packages; the start label records the skipped gate and the
estate sweep does not count such a site as started.

### Exemptions

An exemption is written where the next reader is standing, with a reason and
an end date at most 180 days away:

```yaml
# dd: allow CI-005 until=2027-01-31 secret-scan backstop that must re-run on main
```

or, for a repo-wide one, in `.github/dd.json`:

```json
{ "exempt": [{ "rule": "CI-001", "file": ".github/workflows/sweep.yml", "until": "2027-01-31", "reason": "needs pipx" }] }
```

An exemption counts only with a reason and a date inside the limit.
When it expires the finding comes back. FW-002 reports exemptions that are
invalid, expire within 14 days, or exempt nothing (the rule finds nothing in
that file, so the exemption would hide the next real finding unreviewed).
Remove those. The old
`# ci-standards: allow-double-run <reason>` comment still works, and is
reported as undated.

This exists because CI cost across the portfolio grew unchecked, with 400+
Actions runs/month in two repos, an 18-PR
Dependabot fan-out in one afternoon, crons added with no registry anywhere.
The point of this repo is to be the ceiling that holds by itself: new waste
has to pass a policy check to merge, not get caught in the next audit.

## What's in here

- **`budget.yml`**: the registry of every recurring cost: GitHub Actions
  `schedule:` crons and Vercel `crons:` entries, one entry per repo, each
  with a reason. `scripts/check-workflow-policy.mjs` fails a PR that adds a
  schedule or Vercel cron not listed here.
- **`.github/workflows/policy.yml`**: reusable workflow, call it from a
  repo's own CI to run the policy check against that repo. A private
  Doman-Digital repo needs no caller: the org ruleset `dd-policy-required`
  runs this file on its pull requests (its check is the bare `check`), and a
  caller there scans every commit twice (REG-009). Public repos and repos on
  other accounts (client repos) call it:

  ```yaml
  name: ci-standards policy

  on:
    pull_request:

  # The gate has to satisfy its own [missing-concurrency] rule. Copy this
  # block along with the job or the policy workflow flags its own file on
  # every PR.
  concurrency:
    group: ${{ github.workflow }}-${{ github.ref }}
    cancel-in-progress: true

  # The check only reads the repo.
  permissions:
    contents: read

  jobs:
    ci-standards-policy:
      uses: Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@v1
      # A private repo passes its runner pool; nothing else is configured here.
      # with:
      #   runner: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}
  ```

  The caller is the same in every repo, and `dd adopt` writes it. Anything
  that differs between repos lives in a register here, read by the workflow
  at the same release:

  - **`scanners.json`**: the repos that also run Semgrep (`p/default` over
    each PR's changed files, a step of the same job).

  **One scanner per kind of commit.** Pull requests are scanned by this
  workflow. Default branches are scanned by the estate sweep in
  Doman-Digital/dd-repo-registry, over every repo the GitHub App sees: the
  last 26 hours daily, all of history weekly. A repo needs no gitleaks,
  TruffleHog or Semgrep workflow of its own, and CI-015 fails one. On
  20 October 2026 (DOM-776) the separate scans in the monorepo and
  four client repos went, a VM and a full-history clone each.

  **gitleaks survives a release outage** (`gitleaks/action.yml`, 8 November
  2026). The install tries, in order, the release tarball in the caller's
  Actions cache, GitHub releases (retried with backoff), and the gitleaks
  project's own image of the same version on ghcr.io, fetched by layer
  digest. Every path is checked against a pinned sha256; a mismatch stops
  the job and is never treated as an outage. With every source down the job
  fails with `gitleaks download outage` naming both URLs, and the scan does
  not run. To bump gitleaks, change all four pins in `gitleaks/action.yml`
  together and the cache key; `test/gitleaks-install.test.mjs` and the
  self-check's live install fail when they disagree.

  **A speed budget is judged on PageSpeed, not on a shared runner** (DOM-17734).
  `.github/actions/psi-gate` (`uses: Doman-Digital/dd-ci-standards/.github/actions/psi-gate@v1`)
  runs PageSpeed Insights on a public https URL, five runs per strategy, and
  fails when the median first contentful paint (1.8 s), largest contentful
  paint (2.5 s) or layout shift (0.1) breaks its budget. Run it after a
  deploy, with `api-key` from a secret. A lab Lighthouse budget on the dd-ci-01
  runner is advice only: the same site build measured LCP 2.1 to 3.1 s
  there on 15 November 2026 while PageSpeed read 1.65 s. CPU-independent
  Lighthouse checks (accessibility, best practices) can still block a PR.
  `test/psi-gate.test.mjs` holds the median, budget and thin-evidence rules.

  **Turbo monorepos** scope pull request work with
  `.github/actions/workspace-scope` (`uses:
  Doman-Digital/dd-ci-standards/.github/actions/workspace-scope@v1`): the
  workspaces a PR changes and their dependents, or every workspace when a
  file outside them changes. Folders with their own lockfile and test job
  (`services/checks`) go in the `independent` input: a change only under
  them gives `run=false` for the root workspaces and the `independent`
  output names the folder, so the caller runs just that job. CI-025 reports
  a PR `turbo run` without it.

  Checks: push+pull_request double-runs on overlapping branches, jobs
  missing `timeout-minutes`, PR-triggered workflows missing a `concurrency`
  cancel group, unregistered crons (GitHub Actions and Vercel), and
  `continue-on-error: true` with no explanatory comment.

  Two of those take an in-file opt-out, because the intent belongs where the
  next reader is standing rather than in a config file they won't open:

  - `continue-on-error: true` is accepted with a comment in the three lines
    above it.
  - A deliberate double-run is accepted with a
    `# ci-standards: allow-double-run <reason>` comment anywhere in the
    workflow. Use it for a genuine backstop: a secret scan that re-runs on
    push to main catches whatever reaches main without a PR, which is the
    exact case branch protection can be bypassed for.
    Scoping push to a non-overlapping branch there would delete the coverage,
    not the waste.

  Neither opt-out is a way to silence the gate on ordinary waste. A full
  test suite re-running on push to main is the thing this rule exists for.

- **`.github/workflows/node-ci.yml`**: reference reusable CI for a single
  pnpm/Node app. **Not yet adopted anywhere**: see the comment at the top
  of the file for why (existing repo CI reflects real tested logic that
  shouldn't be swapped blind without a run to verify the migration). Adopt
  one repo at a time, confirming each with a green run on the repo's runner.

- **`.github/actions/post-deploy-checks`**: use this composite step after
  deployment in the same job. It requests DD Checks without another runner
  boot or queue wait (DOM-776 audit pattern 10, CI-021):

  ```yaml
  - name: Request post-deploy checks
    uses: Doman-Digital/dd-ci-standards/.github/actions/post-deploy-checks@v1
    with:
      client: example-client
      delay_seconds: "30"
    env:
      ADMIN_RUN_TOKEN: ${{ secrets.ADMIN_RUN_TOKEN }}
  ```

  Inputs are the client slug, optional check id and a delay from 0 to 120
  seconds. The runner needs Bash, curl and jq. Pass the optional token only
  through the step environment. A missing token, refused request, invalid
  response or failing check warns without failing the deployment. The token
  goes to curl on stdin; raw response and error bodies aren't printed.
  Existing client sign-off rules still apply.

- **`.github/actions/portal-preview`**: after a client site's preview deploy,
  in the same job, this tells the DD portal where the preview went. The
  project's Previews box lists it and the founder pins it with one tap, so
  nobody types the address or the commit (Doman-Digital DOM-19537):

  ```yaml
  permissions:
    contents: read
    id-token: write # the portal checks GitHub's token; no key is passed
  steps:
    # ... wrangler deploy of the preview ...
    - name: Report the preview to the portal
      uses: Doman-Digital/dd-ci-standards/.github/actions/portal-preview@v1
      with:
        url: https://staging.example.com/
        worker: example-preview
  ```

  The portal takes the repository and the commit from GitHub's OIDC token
  (audience `dd-portal-preview-deploys`). It maps the repository to its
  client through Doman-Digital `config/clients.registry.json`, and records
  the deploy on that client's one open build project. The action takes no
  secret. A missing `id-token: write`, a refusal or an unreachable portal
  warns without failing the deploy. A refusal prints the portal's own reason
  only.

- **`.github/workflows/post-deploy-checks.yml`**: legacy reusable workflow (DD
  Checks C29). After a successful production deploy it calls `POST /run` on
  `checks.domandigital.co.uk`, so the client's `http`, `domain`, `form` and
  `browser` checks run now rather than at their next slot (Schedule A s.2,
  "after any platform change"), and it lists each check with its dashboard
  link in the job summary. Its interface remains available for existing callers;
  migrate to the composite above to avoid the additional runner. Legacy call:

  ```yaml
  checks:
    needs: deploy
    uses: Doman-Digital/dd-ci-standards/.github/workflows/post-deploy-checks.yml@v1
    with:
      client: example-client   # the slug in config/clients.registry.json
    secrets:
      ADMIN_RUN_TOKEN: ${{ secrets.ADMIN_RUN_TOKEN }}
  ```

  A host that deploys outside Actions triggers the caller on
  `deployment_status` and gates the job on `state == 'success'` and
  `environment == 'Production'`. Inputs: `check` (one check id), `delay_seconds`
  (default 30, so the release is serving), `runner`.

- **`.github/workflows/playwright-journeys.yml`**: walks a site's journeys with
  the calling repo's own Playwright config and specs, keeps every capture as an
  artefact, and fails when a test fails or when fewer than `min-captures` PNG
  files were written. It covers what a crawl cannot reach: a booking widget
  after a time is picked, a form's states, a sign-in and the way back, a
  redirect, metadata on every sitemap page. For a site behind Cloudflare
  Access, pass `access-origin` and the two service-token secrets; the run
  refuses to start without them, because a login page is not a capture. The
  secrets are GitHub secrets of the caller, since Doppler trusts a repo's
  identity on its default branch only and the suite must run on the pull
  request that changes it. A newer run never cancels one in progress, so a
  spec that books and cancels reaches its cancel. Call:

  ```yaml
  journeys:
    uses: Doman-Digital/dd-ci-standards/.github/workflows/playwright-journeys.yml@v1
    with:
      config: qa/journeys/playwright.config.ts
      args: journeys.spec.ts
      artefact-name: journey-capture
      access-origin: https://staging.example.co.uk
      runner: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}
      env: |
        JOURNEY_MARKETING_URL=https://staging.example.co.uk
    secrets:
      ACCESS_CLIENT_ID: ${{ secrets.JOURNEY_SITE_STG_ACCESS_ID }}
      ACCESS_CLIENT_SECRET: ${{ secrets.JOURNEY_SITE_STG_ACCESS_SECRET }}
      API_KEY: ${{ secrets.JOURNEY_CAL_API_KEY }}
  ```

  The specs read `JOURNEY_ACCESS_ORIGIN`, `JOURNEY_ACCESS_CLIENT_ID`,
  `JOURNEY_ACCESS_CLIENT_SECRET` and `JOURNEY_API_KEY`, send the Access headers
  to that origin only, and write no secret, cookie, trace or video into the
  artefact. Other inputs: `artefact-path` (default `reports/journeys`),
  `results-json`, `retention-days` (14), `working-directory`, `node-version`
  (24), `timeout-minutes` (30), `lockfile` (`pnpm-lock.yaml`, relative to the
  repository root: the browser cache key hashes this one path, because a `**/`
  pattern walks `node_modules` on a self-hosted runner and timed out, DOM-487).
  Guards: `test/playwright-journeys.test.mjs`, `test/lockfile-hash.test.mjs`.
- **`.github/workflows/phone-visual.yml`**: the phone screenshot check on a
  site's pull requests (synthetic standard O2.5 in Doman-Digital
  `services/checks/docs/synthetic-standard.md`). One run builds the pull
  request and its base on the same machine, takes a full-page 375 x 812
  screenshot of each page the caller names on both, and fails a page that
  looks different, or one with a new sideways scroll or a sideways row that
  also scrolls up and down (craft's `rowscroll`). Nothing is kept in the
  caller's repo: both sides are rendered in the same run, so fonts, the
  browser and the CMS content match and only the change shows. A change that
  is meant is approved with the label `visual-change`, and the report
  artefact shows base, head and difference. The tooling is `visual/`, pinned
  and locked. The caller example is at the top of the file. Guard:
  `test/phone-visual.test.mjs`.
- **SEC-011, test email**: a job that runs a test fails when it reads a
  client's production `RESEND_API_KEY` (through Doppler from a prd config, as
  a `secrets.RESEND_API_KEY`, or by running the test under a production
  Doppler config). Test email goes to `fakeResend()` from
  `@domandigital/synthetic` on pull request and deploy runs, and to the
  canary inbox with Doman Digital's `E2E_RESEND_API_KEY` on the nightly run
  only (synthetic standard O2).

  `ADMIN_RUN_TOKEN` is Doppler `dd-checks`/`prd`. Set it as a secret on the
  calling repo; client repos sit in their own GitHub accounts, so an
  organisation secret does not reach them. It is never a `with:` input and
  never in this repo. The token goes to curl on stdin, and the response is
  read field by field into the summary, never printed. The run never fails the
  deploy: a missing token, a refused call or a failing check is a warning
  annotation and a summary line, and the alert for a failing check goes
  through dd-relay as for any scheduled run. A form check withheld for want
  of a client's `syntheticSignOff` cannot be forced from here.

- **Deploying a Worker** (DOM-776, 13 October 2026). Every Cloudflare
  Worker has one deploy path, and the Workers register lists them all: the
  Worker, its account, its repo and config, and the path. The register is
  `deploys.json` in the private Doman-Digital/dd-repo-registry (DOM-1643).
  `deploys.json` here is a projection that the registry generates with
  `node bin/inventory.mjs --write <this checkout>`: the repo and the Worker
  as sha256 of the lower-case name, the path and the workflow in plain text.
  Nobody edits it by hand; the registry's daily sweep reports drift (PUB-001).
  CF-001 fails a repo with a wrangler config that is not listed, or deployed
  both ways. When an Actions deploy runs wrangler inside a script, the entry's
  `workflow` field names that workflow, so CF-001 can see it.

  | Path | For | How |
  | --- | --- | --- |
  | `actions` | every internal Worker, and anything with checks, migrations, secrets or several Workers to deploy | `.github/workflows/cloudflare-deploy.yml` after CI passes on main |
  | `workers-builds` | none by choice since 29 October 2026 (DOM-1644): every client site moves to `actions`, one at a time | Cloudflare's GitHub app builds main |
  | `manual` | none by choice: listed so it is visible, with the path it moves to in `target` | `wrangler deploy` from a workstation |
  | `retired` | a Worker that no longer serves anything; deleting it is the founder's call | nothing |
  | `not-deployed` | a wrangler config with no Worker in any account (a template or a spike) | nothing |

  The shared workflow ships only the commit CI tested, and only while it is
  still the tip of main (CI-014). It fetches the deploy token from Doppler
  `dd-deploy/<config>` with the repo's GitHub identity, so no Cloudflare
  token is stored in GitHub (SEC-007), and deploys of one repo queue rather
  than cancel (CI-013). Main CI is never cancelled by a newer push (CI-012):
  each run finishes, and the guard lets only the newest one deploy, so a
  burst of merges ends with the newest commit live.

  A client site that rebuilds on a content change (a Sanity publish, a daily
  cron) adds `repository_dispatch` with its event types to `on:`. Its Worker
  asks dd-rebuild-relay, which holds the only GitHub credential, to send the
  dispatch. That run rebuilds the tip of main and runs `manual-check` first,
  because the tip's own CI run may not have finished. `release-var:
  SENTRY_RELEASE` sets that Worker variable to the deployed commit.

  A site whose build bakes secrets into the pages (a store domain and
  storefront token, analytics tags) lists their names in `build-env-names`,
  one per line. They are read from the same Doppler config as the deploy
  token (`dd-deploy/<doppler-config>`) with the same identity, and only the
  listed names reach the build: not the rest of the config, and not the
  install or the manual checks. A listed name the config does not hold fails
  the run before the build. Copy the values into the deploy config from their
  source with a script, never by hand (DOM-1644).

  ```yaml
  on:
    workflow_run:
      workflows: [CI]
      types: [completed]
      branches: [main]
    workflow_dispatch:
  permissions:
    contents: read
  jobs:
    deploy:
      permissions:
        contents: read
        id-token: write
        actions: write                 # a superseded deploy cancels its run (CI-030)
      uses: Doman-Digital/dd-ci-standards/.github/workflows/cloudflare-deploy.yml@v1
      with:
        doppler-config: relay          # Doppler dd-deploy/relay holds CLOUDFLARE_DEPLOY_VALUE
        configs: |
          wrangler.jsonc
        pre-deploy: node scripts/check-migrations.mjs   # optional
  ```

  **A deploy the guard skips reports `cancelled`, not `success` (CI-030,
  DOM-1422).** The tip guard is a step, so a run for a commit that is no
  longer the tip used to end a few seconds after it started with a green
  `success`, and a consumer that reads `workflow_run` events as "this merge is
  live" (dd-relay's `settle()`) believed it. Making the guard a job does not
  help: a run with one job that ran and one that was skipped is still a
  success. The only way a run that started can end as something else is to
  be cancelled, so the last job of the workflow (`superseded`, through
  `.github/actions/cancel-superseded`) cancels the run when the deploy job says
  it was superseded. It holds back while another job of the run is still going,
  so a caller with two Workers never stops one mid-deploy for the other.
  Cancelling needs `actions: write`, and a called workflow cannot ask for it:
  GitHub refuses to start a workflow that requests more than its caller gave,
  which would break every caller on `@v1`. So the caller's deploy job grants it,
  `cloudflare-deploy.yml` has no top-level `permissions:` (a top-level block
  would be the cancelling job's default and cap it), and SEC-008 accepts that
  in a reusable workflow whose every job states its permissions or carries
  `# dd: inherit-permissions <reason>`. A caller that has not granted it still
  deploys exactly as before: the cancel is refused, a warning says so, and a
  superseded run keeps reporting success. CI-030 warns from 27 October 2026 and
  fails from 24 November; `dd adopt --only CI-030` writes the line. Until a
  caller has it, a reader of `workflow_run` events cannot tell its skipped run
  from a deploy except by how long it took. The guard for all of this is
  `test/cancel-superseded.test.mjs` (the script against a fake API, and the
  shape of the workflow) and the CI-030 fixtures.

  **A Worker whose production is an environment of its config** (`env.production`
  beside a preview at the top level) passes `wrangler-env: production`; it
  reaches wrangler as `CLOUDFLARE_ENV` for the deploy and for the secret sync.
  **`post-deploy`** is a command run right after the last `wrangler deploy`
  with the deployed commit in `DEPLOY_SHA` (the site's check that
  `/api/health` reports it). It runs inside the deploy lane, so a failure is
  about this deploy and no other deploy of the repo can have landed first
  (DOM-1490).

  Runtime secret sync can opt into `sync-secrets-filter`, a repository Node
  script receiving Doppler JSON on stdin and emitting a filtered JSON object.
  Use it to keep CLI credentials, metadata and unused provider keys out of a
  Worker's binding budget. It must validate the complete input before writing
  output and keep values out of diagnostics. An empty input preserves the
  existing unfiltered sync. Both paths retain pipefail and the existing tip,
  CI and migration gates. Filtering does not remove existing Worker secrets.

  Setting up a repo for it, once: a deploy token in Doppler
  `dd-deploy/<config>` as `CLOUDFLARE_DEPLOY_VALUE` (Workers Scripts edit
  on that one account, with an expiry date; add Workers Routes edit on the
  zone only when the wrangler config has a route or custom domain, and the
  edit permission of any binding wrangler creates), a Doppler service account
  identity that trusts the repo's default branch, and the repo variable
  `DOPPLER_IDENTITY_ID`, plus `CLOUDFLARE_ACCOUNT_ID` when the token can see
  more than one account. The identity and both variables come from one row
  in the Doppler identity register, `doppler-identities.json` in
  dd-repo-registry: add the row there (repo, branch, the configs it reads),
  then run `node bin/doppler-identity.mjs <owner/repo>` from dd-repo-registry
  with the owner's Doppler sign-in. It creates the service account and
  identity, sets the variables, writes the identity id back into the row and
  regenerates the projection here (`doppler-identities.json`, the repo and
  the identity as sha256 only). SEC-009 fails a repo that signs in (the action's `doppler-identity-id`, the shared
  deploy, or `doppler oidc login` in a run step) without its
  row, with a row that records no identity, without the variable, or with a value whose hash differs from the
  row's; it never prints a registered value. The account id comes from
  dd-repo-registry registry.yaml `accounts.cloudflare`. This repo is public,
  so it holds no account id, plain repo list or identity id (DOM-1643). The register of
  every Cloudflare token (name, granted policy, where it is stored, a verdict,
  never a value) lives in dd-repo-registry as `cloudflare-tokens.yaml`,
  checked daily against the live token list
  (DOM-1641). It moved there from `tokens.json` here on 29 Oct 2026 because
  this repo is public.

  A deploy that has its own workflow (a monorepo service with staging first)
  keeps it, with the same three properties: the
  `.github/actions/deploy-tip` step first, the tested commit checked out,
  and `cancel-in-progress: false`.

- **`default.json`**: shared Renovate preset. Weekly Monday-morning window,
  concurrency caps, majors grouped by manager (the fix for an 18-PR fan-out
  where individually-grouped minors still let every major land separately),
  automerge on devDependencies and patch bumps (and, on our own tooling, minor
  bumps and lock file maintenance: see below), only on the repos the last rule
  lets merge their own updates. Vulnerability handling
  is the deliberate exception to all of the above: `osvVulnerabilityAlerts`
  + `vulnerabilityAlerts` bypass the weekly schedule and concurrency cap
  entirely (`schedule: "at any time"`, `prConcurrentLimit: 0`): a real CVE
  gets an immediate PR, everything else stays batched.

  Two supply-chain defaults sit on top. `minimumReleaseAge: "3 days"` holds
  every third-party update until the release is three days old, long enough
  for a compromised release (tj-actions, March 2025) to be caught and pulled
  before it reaches us; Renovate raises security updates immediately
  regardless. `helpers:pinGitHubActionDigestsToSemver` pins each
  third-party action to a commit SHA with the version as a comment, so a
  re-pointed tag can't change what runs. Our own repos are exempt from both:
  the wait protects against someone else's release, and `@v1` stays a tag
  on purpose (see Versioning).

  House packages (`@domandigital/*`) are the other exception: their own
  "house packages" group, at any time, `rangeStrategy: "bump"`, automerged
  once CI is green. `renovate.yml` runs every day for them; everything else
  still waits for Monday. Automerge waits for the repo's checks: the preset no
  longer sets `requiredStatusChecks: null`, which Renovate reads as
  `ignoreTests: true`, merge without waiting. Renovate's own commit statuses
  are off (`statusCheckNames`), because the App that runs it can read statuses
  but not write them, and the 403 aborted every repo (DOM-1043).

  Nothing merges itself, security updates included, unless the repo is one of
  our own tools named in the last rule (DOM-17784). On a client repo, or a
  product or site of ours, a merge to main can release what customers use, so
  a person merges every update there, house packages too. The rule lists the
  exceptions, so a new client is covered from its first day and this public
  repo names no client. test/renovate-automerge.test.mjs refuses a rule that is
  moved, narrowed or missing, and the tooling-list job in renovate.yml turns red
  if the registry calls an exception anything but dd-tooling. A repo whose own
  renovate.json does not extend this preset is not covered.

  Our own tooling also automerges minor bumps and lock file maintenance once
  every check is green (founder, 17 November 2026); client sites and apps never
  do. Lock file maintenance runs monthly (before 4am on the first day) for
  every repo, which cuts the estate's weekly lock file PRs and the CI runs they
  start; the tooling rule sets schedule "on monday", so our tooling keeps weekly
  lock files. House packages keep "at any time". The test pins all three.
  Renovate cannot match a GitHub topic, so the rule names each repo: every
  unarchived Doman-Digital repo tagged dd-tooling, minus the exclusions in
  renovate-tooling.json, each with its reason: repos with no build or test
  check yet, a merge-queue repo, the fleet box config, client-previews and
  this repo, whose merges move @v1 for everyone. It sets
  platformAutomerge false, so Renovate merges on its daily run only after
  reading the checks itself, even where main requires none.
  test/renovate-tooling.test.mjs refuses an unscoped, wildcard, major or
  estate-wide version of the rule, and the tooling-list job in renovate.yml
  turns red each day the list drifts from the topics.

  Four version caps hold the estate where it is until a person moves it
  (founder, 17 November 2026; test/renovate-caps.test.mjs pins them). Node
  stays on 24 (`allowedVersions "<25"`, by dependency name, so setup-node, nvm,
  `engines` and Dockerfile images are all held; a workflow's `node-version`
  has the package name `actions/node-versions`, which a package-name match
  missed). pnpm stays on 10 (`"<11"`):
  the `packageManager` field and the version pnpm/action-setup installs, while
  the action itself still updates. phpunit stays below 13 in composer. A
  project's `requires-python` is never bumped (pep621 rule disabled). To move
  a ceiling, change it here once, for every repo.

  Playwright's Docker image (`mcr.microsoft.com/playwright`, in workflow
  `container:` lines or Dockerfiles) moves in one `playwright` group with the
  npm packages `playwright` and `@playwright/test`, so the image tag and the
  lock file change in the same PR (dd-trawl#48 moved the lock to 1.65.1 while
  the image stayed 1.65.0, and its test comparing the two went red). The image
  alone skips the release-age wait: Renovate has release timestamps from Docker
  Hub only, so the wait never cleared for it. Monthly lock file maintenance is
  a separate PR and can still move the npm lock alone. test/renovate-playwright.test.mjs
  pins this.

  Renovate never takes a major on an override, security updates included:
  `pnpm.overrides`, `pnpm-workspace.overrides`, npm `overrides` and yarn
  `resolutions` have majors disabled. An override forces its version onto
  every package that asked for the older major, and two such PRs broke a
  client build on 17 November 2026. A fix that exists only in a newer major
  goes to a person through Linear; the fix inside the current major is a lock
  refresh or a raised floor. test/renovate-overrides.test.mjs pins the rule
  and refuses any matcher that would narrow it.

  A repo that falls behind anyway fails PKG-001: `dd doctor` reads the craft
  versions the lockfile resolves for the repo's own packages, reads the
  catalogue each release carries from its npm tarball (cached by version),
  and compares it with `floors.json`, the oldest catalogue copy-check trusts.
  claude-kit's `tools/copy_check.py` holds the same number; it is private and
  the policy check runs on each caller's token, so the doctor's copy is here.

  Renovate updates a lockfile by running `pnpm install --lockfile-only` in its
  folder, with no way to add `--ignore-workspace`. A nested project that sits
  inside the root pnpm workspace without being one of its packages (an
  `astro/` beside `apps/*`) therefore never gets its lockfile updated: pnpm
  installs the root workspace and exits 0, and the next frozen install fails
  (DOM-1273). PKG-002 reports that layout; the fix is a
  `pnpm-workspace.yaml` with `packages: []` in the nested folder.

  Raise both together. Where a claude-kit checkout is present, `dd doctor`
  says when they differ.

  **PKG-003 (DOM-18123): a site is started with create-site.** A `client-site`
  or `dd-site` repo needs a valid `.dd/site-start.json` (`{ tool, version,
  mode: "programme" | "handover", programme, reason?, stage05Gate?,
  startedAt }`, written by `@domandigital/create-site`) and `create-site
  --check` must exit 0 (3 means a house file has drifted). The label only
  describes; a hand-written one with a drifted site still fails the check.
  `dd doctor` runs the check itself (`lib/site-start.mjs`): the repo's own
  `node_modules/.bin/create-site`, else `npx @domandigital/create-site@latest`,
  or `DD_CREATE_SITE=<cli.js>`; `--site-answers <file>` (or `DD_SITE_ANSWERS`)
  gives it the answers the site was made with. Exit 0 passes, exit 3 is drift,
  and create-site refusing the folder (exit 1: the folder is not a Next.js or Astro
  project, so the label has no site behind it) is a finding. `--check` exits 2 when it lacks the
  answers, and then the doctor adds a note and judges the label alone. **This rule is not the hard stop.**
  Most client repos sit in the client's account, where our Actions never run:
  the estate sweep in dd-repo-registry is the guard that reaches every account.
  PKG-003 warns from 18 November 2026. Its `enforce_from` is the 90-day cap, 16
  February 2027, which takes effect on its own that day unless the founder has
  set the real date after the backfill. A label made with `--no-gate` is valid
  here (and may name no programme); the sweep, not this rule, counts it as not
  started.

A public production caller of the reusable Cloudflare deployment workflow can set
`public-accessibility-client` to its DD Checks slug. After the release check
passes, the job requests that client's `public-accessibility` journey. Use
`DD_CHECKS_CLIENT_RUN_TOKEN` in the deployment configuration as a reference to
the client's registered scoped bearer. The workflow summary records a missing
or refused grant. Leave the input empty for staging and private services.

## Public repos name no client and no staff member (SEC-010)

This repo and dd-packages are public, and a public repo publishes its history
for good. On 29 October 2026 both still named clients, their people and our
staff; taking the names out took a history rewrite and a GitHub Support
request (DOM-1643). SEC-010 fails a pull request into a public Doman-Digital
repo when a line it adds, a path it adds, one of its commit messages, its title
or its description holds a name on the list.

The list is private: `public-names.yaml` and the clients in `registry.yaml`, in
dd-repo-registry. `public-names.json` here is what that repo writes with
`node bin/public-names.mjs --write <this checkout>`: salted sha256 hashes of
each name's forms (run together, with and without "and", and its first two
words), a canary, and the allowlisted lines with their reasons. So the check
names nobody, and it runs on pull requests from forks, which get no secret.
The registry sweep reports drift (PUB-003). The same list feeds the kit's
pre-push hook, which refuses such a push from a DD machine, and the sweep's
PUB-002 (names already in a public repo) and PUB-004 (a public repo without a
reason in its registry row).

Name a client by its trade and a person by their role. A commit message
counts, so rewrite the branch rather than adding a commit on top. A line that
has to name one (renovate.yml's owners, budget.yml's repo keys) goes on the
allow list in dd-repo-registry, with its reason, and `public-names.json` is
regenerated here. A client's own public repo is not checked here: the sweep's
PUB-002 reads it against the plain list, which knows whose repo is whose.

## Every pull request names its issue (LIN-001, LIN-002)

The policy check reads the pull request it runs on (the Actions event file)
and fails one that names no Linear issue. It reads the title and description
the way dd-relay does when it moves Linear on a merge (`CLOSES_RE`,
`PART_OF_RE` and `BRANCH_RE` in `dd-relay/src/github-webhook/webhook.ts`,
copied into `lib/rules.mjs`):

- a `Closes DOM-123` or `Part of DOM-123` line (also `Fixes`, `Resolves`;
  `CRO-7` works too) in the title or description, or
- the key at the start of the branch name, `dom-123-short-name`, or
- the `no-issue` label, for work that has no issue.

A key mentioned in passing (`see DOM-123`) does not count, because the relay
ignores it too. Renovate and Dependabot branches are exempt, and so are
`changeset-release/` branches, the Changesets Version Packages PR, which names
no issue by design (LIN-002 still reads them). It warns from
21 October 2026 and fails from 28 October (27 October 2026, DOM-1363: the
reading tightened to the relay's, and the `no-issue` label arrived).

**LIN-002** warns when a closing word sits inside backticks, a code block, a
`>` quote or double quotes beside a key the pull request does not claim as its
own (a Closes or Part of line outside the quote, or the branch). The Linear
GitHub app, installed on the whole org, reads closing words anywhere, so a
quoted `Closes DOM-1014` in dd-claude-kit#178 closed DOM-1014 on 26 October
2026. When you mention another issue write `names DOM-n`, never `closes DOM-n`.
It warns until 25 January 2027, the 90-day limit, then fails.

**Where it runs.** In the org, the `dd-policy-required` ruleset (DOM-1084, active
from 27 October 2026) runs `policy.yml@v1` on every private repo, so the check
needs nothing in the repo. Client repos on other accounts keep their caller.
REG-003 asks for a caller only where the ruleset does not apply, read from
the default branch's live rules (or, when they cannot be read, from who
`org-rulesets.yaml` covers). REG-009 (warns from 14 November 2026, fails from
14 December) flags a caller in a repo the ruleset already covers: that is a
second scan of every commit. Before deleting such a caller, stop requiring
its check (`retire_checks` in dd-repo-registry `repo-settings.yaml`), or the
pull request that deletes it waits for a check that never comes.

**After fixing a failing PR, re-run the issue-ref job** where an org ruleset
runs `issue-ref.yml` (DOM-17635): `gh run rerun <run id> --failed`, or Re-run
failed jobs on the run. That job runs only LIN-001 and LIN-002, reads the pull
request live through the API with its own `pull-requests: read`, and takes
seconds; the policy check's ruleset run then leaves those two rules to it.
Editing the title or description, or adding the label, does not start it on
its own: a ruleset run ignores `edited`, `labeled` and `unlabeled` in its
workflow's `types` (probed on dd-photo-pack#22, 27 October 2026).

Elsewhere (a caller's run, or a branch no issue-ref ruleset covers) the policy
check still reads the event its run began with, so **push a commit**
(`git commit --allow-empty` will do): a re-run there reads the old
description.

Why: on 20 October 2026 the founder found client work shipping with nothing
in Linear or HubSpot to show for it. Since 22 July, 640 of the 869 pull
requests merged into the client repos named no issue (DOM-1100). The rule
runs wherever the policy check runs, so every client repo that calls it, and
every private org repo through the org ruleset, is covered at once.

Outside a pull request (`dd doctor` on a machine, the estate sweep)
there is no pull request to read, and the rule is not checked.

## Versioned registers (DOC-001 to DOC-004, DOM-18910)

The founder asked on 30 November 2026 for every process and register to carry a version number (v0.1, v0.2 and so on), so anyone can see which version is in force and what changed. The standard is Doman-Digital `docs/ops/register-standard.md`; the checks are `lib/registers.mjs`.

A repo joins by adding `docs/registers.json`, which names its registers (`path`, `title`, `group`, and `rows` for a data register or `header` for a folder of fragments, and `prefix` such as `"register_"` where the file's own `version` is already a schema number), the folders it `watch`es and the `records` that are not registers, each with why. Nothing changes for a repo without one.

| Rule | Fails when |
| --- | --- |
| DOC-001 | a register's header is missing or malformed: `version` ("major.minor", quoted), `updated`, `owner`, `changes` (newest first, the newest naming the current version and date) |
| DOC-002 | a register changed against the pull request's base and its version did not rise. A data register only when something outside its rows changed |
| DOC-003 | a file in a watched folder is neither a register nor a record (a file named for its date is a record) |
| DOC-004 | `docs/registers.md` is not what `dd registers --write` makes |

```sh
node bin/dd.mjs registers <repo> --write                       # rewrite the index
node bin/dd.mjs registers bump <path> "what changed (DOM-n)" --dir <repo>   # raise a version, add the change, rewrite the index
```

DOC-002 reads the base from the Actions event, from `DD_BASE_SHA`, or locally from where HEAD left origin's default branch; with none, `dd doctor` says it was not checked. The estate sweep reads repos through the API, with no checkout, so it runs none of them.

## One home for client facts and decisions (DOC-005, DOM-19404)

The founder asked on 5 December 2026 for one place to capture client facts and decisions, and for a new list or log to be refused. Decisions are one file each in Doman-Digital `docs/trackers/decisions/`, naming the client. Current client facts live in dd-repo-registry `registry.yaml` under `clients[]`.

DOC-005 fails a new client list or fact file (`client*.json`, `client*.yaml`, `client*.yml`), a decision log (`decisions.md`, `decisions*.md`, including `.mdx`) or a document under `adr/` or `decisions/`, when it sits outside that decisions folder. Code, tests, fixtures and workflow files are not read. `@domandigital/create-site` writes `docs/client-facts.entry.json` into every new site as the handover into the register, and that file stays allowed.

Files that already existed on 5 December 2026 are named in `one-home.json`, each with an end date of 5 March 2027 and the move that retires it (DOM-19406). Repo names are salted hashes, because this repo is public. The list only shrinks: `test/doc-005.test.mjs` holds the ceiling. A file that has gone is reported, so its row comes off the list. Warns from 5 December 2026 and fails from 12 December 2026.

## A container always stops once idle (CI-049, DOM-17703)

Founder rule, 23 December 2026: a container never runs around the clock by accident. `sleepAfter` alone does not promise a stop:
its clock restarts when the object reloads, an open request never counts as idle, and the stop itself is only a request. CI-049 fails a container class unless its `fetch()` saves the time of the last
request and its `alarm()` reads that time and calls `destroy()` once it is too old. The normal stop may stay polite, so a program
that shuts down cleanly still can. Copy the pattern
and its tests from meridian `deploy/cloudflare`. CI-044 still covers a container kept awake on purpose.

## Source maps stay off Cloudflare (CF-004, DOM-18260)

Cloudflare refuses a release whose source maps are too big, and it says so only at the last step, after the merge. Wrangler sends them
unless told not to, so CF-004 fails a Worker config that serves an OpenNext build (`.open-next`) without `"upload_source_maps": false` at
the top level, one whose `env` block turns it back on, and a script or workflow that passes `--upload-source-maps` to a real deploy, because the flag beats the config. It reads every `wrangler*` config,
such as `wrangler.app.jsonc`. For readable errors in Sentry, make the map with `wrangler deploy --dry-run --upload-source-maps --outdir`, upload that, then deploy without the flag. Warns from 26 December 2026 and fails from 11 January 2027.

## Uptime and incidents come from DD Checks (CI-048, DOM-19435)

The founder said on 5 December 2026 that DD Checks is the authority for uptime and incidents, and that this is law. UptimeRobot was closed on 18 November 2026 (DOM-521, DOM-18532). DD Checks is `https://checks.domandigital.co.uk`: the incident feed is `GET /admin/feed/incidents` and one client's status is `GET /admin/client-status?client=<id>`. Each client's checks are in Doman-Digital `config/clients.registry.json`, recorded as dd-repo-registry `clients[].services.monitoring.checks`.

CI-048 fails a tracked file when a line that is not only a comment calls UptimeRobot's API host or names an environment variable of its key. What counts as a read is in `uptimerobot.json`. Prose (md, mdx, rst, adoc, csv), tests and fixtures are not read, and nor is a user agent string that names the vendor. In a checkout every tracked file is read; the estate sweep reads workflows and actions only.

The eight readers that existed on 5 December 2026 are named in `uptimerobot.json`, each ending on 31 December 2026, the date DOM-521 switches them to DD Checks. Repo names are salted hashes, because this repo is public. The list only shrinks: `test/ci-048.test.mjs` holds the ceiling and the last day. A reader that has switched is reported, so its row comes off the list. The permanent list holds detectors only (the session hook's probe in dd-agent-kit). The session hook `dd-uptimerobot-guard` in dd-agent-kit refuses the same reads before they are written, and dd-repo-registry `bin/uptimerobot-frozen.mjs` refuses a new job, credential, secret or monitoring value. Warns from 5 December 2026 and fails from 12 December 2026.

## Client sites do not depend on Upstash (CI-050, DOM-19622)

The founder said on 23 December 2026 that every site's storage belongs on Cloudflare, in the account its Worker runs on.

CI-050 fails a tracked file when a line that is not only a comment quotes an `@upstash` package or `@vercel/kv` (which wraps the same store), names an environment variable of its Redis store (`KV_REST_API_*`, `UPSTASH_REDIS_*`) or names its host. A plain `REDIS_URL` is not read, because it can point at any Redis, including the one a test starts. What counts as a use is in `upstash.json`. Prose, lockfiles, tests and fixtures are not read. In a checkout every tracked file is read; the estate sweep reads workflows and actions only. Use `@domandigital/guard-store` in a Durable Object instead, or D1, KV or R2.

No repo has an exception, and no client is listed here in any form. A use of Upstash warns from 23 December 2026 and fails from 15 February 2027, by when the last site has moved. Bring the date forward when that happens sooner; never add a list of exceptions. `permanent` in `upstash.json` is for our own tools that must spell a name out to do their job.

## Merge queue keeper (DOM-18597, DOM-18512)

A repo with a merge queue calls `.github/workflows/merge-queue-keeper.yml` from a small workflow of its own. The caller is in that file's header; copy it whole. One job does two things.

**The notice.** When the queue drops a pull request (`pull_request`, `dequeued`), the keeper posts one comment: what happened, why, and what to do next. GitHub's `reason` decides the wording, from the list in `lib/merge-queue.mjs`:

| GitHub's reason | What the author is told |
| --- | --- |
| `MERGE`, `ALREADY_MERGED` | nothing: it merged |
| `MANUAL` | nothing: someone took it out by hand |
| `CI_TIMEOUT` | the checks did not finish inside the queue's limit, most likely waiting for a runner; queue it again |
| `CI_FAILURE` | a required check failed or was cancelled; fix the cause, queue it again |
| `MERGE_CONFLICT`, `QUEUE_CLEARED`, `ROLL_BACK`, `BRANCH_PROTECTIONS`, `GIT_TREE_INVALID`, `INVALID_MERGE_COMMIT`, `UNKNOWN_REMOVAL_REASON` | one plain sentence each, and what to do |
| a value GitHub adds later | treated as a failure, with the raw value shown |

The list is GitHub's own: the `reason` enum on `webhook-pull-request-dequeued` in github/rest-api-description, read on 29 November 2026. GitHub's prose docs and the octokit/webhooks schema say only "string". A pull request that has merged is never told it has not, whatever the reason says. Each drop gets its own comment; a re-run of the same workflow run does not post twice.

**The limit.** The timeout notice names the queue's limit, which the caller passes as `limit-minutes` (default 60). It is 60 in dd-relay, dd-repo-registry and dd-claude-kit, and **180 in the monorepo, Doman-Digital**, so that caller passes `limit-minutes: 180`. It is the merge queue's "status check timeout" on the branch; the keeper does not read it from GitHub, so change the caller when the setting changes.

**The sweep.** On every `merge_group` run, and after every drop, the keeper cancels a `merge_group` run whose group the default branch's live queue no longer holds: the runs of a group the queue rebuilt or dropped, which would otherwise wait for a runner for nothing (121 such jobs in 14 days to 29 November 2026). A wrong cancel is worse than no cancel, because a cancelled required check on a live group drops that pull request. So the sweep cancels a run only when all of this is true:

- the queue was read whole through GraphQL (`mergeQueue`): no failed call, no GraphQL error, no second page, and a count that matches the entries read. A branch with no merge queue is not an empty queue. With the queue unread it cancels nothing
- the run's `head_sha` is not a live entry, and its pull request is not one a queue entry holds without a head commit yet
- the run's commit is not among the default branch's last 100 commits: that group merged, and its runs are left to finish
- the run is a `merge_group` run, still active, on a queue branch of the default branch (`gh-readonly-queue/<default branch>/...`), and is not the sweep's own run
- the run was created more than two minutes before the queue was read.

**It never re-queues the pull request.** A run's `GITHUB_TOKEN` cannot start workflow runs, so a pull request queued with it would get a merge group whose checks never start, and would hang until the queue's limit. Re-queueing belongs to the relay's App identity, which can start runs. That is a separate change.

**Never make the keeper a required check, and never run it from a ruleset.** The sweep cancels the keeper runs of replaced groups like any other orphan, so as a required check it could be the thing that throws a pull request out. The keeper ends green whatever happens: when it cannot read or write (GitHub is down, or a fork's or Dependabot's pull request gave it a read-only token) it warns and stops.

What a caller needs:

- the triggers `merge_group` and `pull_request` with `types: [dequeued]`
- the permissions `actions: write`, `contents: read` and `pull-requests: write`. A called workflow cannot hold more than its caller grants
- the concurrency block from the header, keyed on the run id, so no keeper run can cancel another (CI-004 asks every `pull_request` workflow for a block)
- `limit-minutes`
- a row for the caller in this repo's `budget.yml`, under the calling repo (CI-035): `events: "merge_group, pull_request"`, `runner_class: box`, `per_run_usd: 0`, and the repo's own count of queue groups a month. Org-wide that was about 1,600 a month (2,323 `merge_group` runs, three workflows a group, in the 14.6 days from 15 to 29 November 2026). The row and the caller go in together: a row with no workflow fails CI-036, and a workflow with no row fails CI-035.

The job has `timeout-minutes: 3` and runs on `CI_RUNNER_QUEUE`, else `CI_RUNNER_LIGHT`, else GitHub-hosted. REG-010 warns a merge-queue repo without a working caller from 29 November 2026 and fails it from 13 December 2026. It learns of the queue as REG-008 does, from the rules on the default branch, and says nothing when they could not be read.

## Repo description and tags

Every repo must be identifiable from its GitHub page alone. `repo-topics.json` sets the rule:

* **A description**, 350 characters at most, with no em or en dashes.
* **Exactly one kind tag:** client-site, client-app, sales-demo, dd-site, dd-tooling, dd-product, personal or it-portfolio.
* **Exactly one status tag:** live, in-use, in-development, concept, demo-expired, reference or unverified.
* **A client-<name> tag** on client sites and apps, and **doman-digital** on everything except personal and it-portfolio repos.
* **Tech tags** from the list only.

It is enforced twice. The policy workflow fails any PR whose repo breaks the rule (REG-002), and the estate sweep in dd-repo-registry checks every repo daily, including the ones nobody opens a PR on and any new repo not yet registered. Add a word to `repo-topics.json` before using it anywhere.

## Versioning

Callers use `@v1`. Every merge to `main` is a release: `release.yml` runs the
tests, tags `v1.0.<next>` and moves `v1` to it, so every caller runs the new
rules on its next PR. A new rule is safe to release this way because it only
warns until its `enforce_from` date. A breaking change to how callers call
`policy.yml` needs `v2`.

This replaces the earlier rule here, "bump the tag deliberately; no existing
tag is retargeted". Under it `v1` sat at 2026-09-25 while `v1.0.1` and
`v1.0.2` carried fixes most callers never received, and Renovate, which was
meant to bump the pins, opened no routine update anywhere for a month
(`renovate.yml` explains why). Decided 2026-10-03 with the DD Framework plan.

Never pin a caller to a release (`@v1.0.22`, `#v1.0.13`): a pinned caller
stops getting rules. Renovate did exactly that to several callers, and
`policy.yml` itself ran `doctor@v1.0.13` until 13 October 2026, so every PR
gate ran 5 October's rules. `default.json` now leaves this repo alone, and
FW-003 fails a pin.

### v1.0.1

Registers the existing main-repository weekly review calibration job with its owner, purpose and 120-minute cap.

### v1.0.2

Registers the weekly client-stack capture cron (#11) for consumers.

### v1.0.6

`dd new` (`lib/new.mjs`). budget.yml registers dd-packages' nightly starter check.

### v1.0.5

`dd adopt` (`lib/adopt.mjs`).

### v1.0.4

The repo view through the API (`lib/view-github.mjs`), used by the estate sweep.

### v1.0.3

The rulebook (`rules.json`), `dd doctor`, the `doctor` action, `release.yml`.
The six original checks keep their behaviour and gain ids (CI-003 to CI-007,
CI-011), with one fix: the cron check read only the first cron under
`schedule:`, which hid this repo's own Renovate cron and one in a client repo.
New rules, warning until 31 December 2026: CI-001, CI-008, SEC-001,
SEC-002, SEC-003, SEC-005, SEC-006, REG-003. SEC-004 (a tracked file of
secrets) enforces from 18 October 2026. CI-002 (self-hosted runners in a public repo)
fails from the start.

DOM-776 follow-up rules CI-021 and SEC-008 warn from 15 October 2026 and
are enforced from 15 November. CI-021 finds the legacy post-deploy workflow
at job level; SEC-008 finds a workflow without a top-level permissions
block. These are structural checks, not a full assessment of the granted
permissions. Existing rule semantics and dates are unchanged.

DOM-834 rule CI-022 warns from 20 October 2026 and is enforced from 20
November: a job runs on the runner pool its timeout gives it (Runner pools,
above). `dd adopt` writes the fix; `dd adopt --only <rules>` writes only
those rules' fixes.

DOM-834 rule CI-029 warns from 20 October 2026 and is enforced from 20
November: a deploy job (not a dry run, a preview or a pull request workflow)
runs on `${{ vars.CI_RUNNER_DEPLOY || vars.CI_RUNNER || 'ubuntu-latest' }}`,
the reserved deploy slot `dd-ci-deploy`, so it never waits behind pull request
CI. `cloudflare-deploy.yml` reads the same variable. `dd adopt` writes the fix.

Guards from DOM-776 step 5, each warning from 20 October 2026. Every one of
them also runs daily over the whole estate in the estate sweep
(dd-repo-registry), so a repo that drifts is reported even with no PR open.

- **CI-015** (reworded; fails from 14 November): any scanner workflow beside
  the policy check, whatever triggers it.
- **CI-023** (fails from 27 October): a workflow or composite action line
  (not a comment) names Vercel. A site still served by Vercel records an
  exemption with the date it moves.
- **CI-024** (fails from 27 October): a workflow or composite action names
  one of the persistent runners, `dd-ci-01-a` to `dd-ci-01-h`.
- **FW-004** (fails from 27 October): a house workflow or action
  (`Doman-Digital/...` or the second house owner's) is pinned to a branch. Use
  `@v1`, a release tag or a full commit SHA.
- **CI-031** (DOM-1451, fails from 5 November): a workflow reads a commit's
  author or committer (a `%ae`-style log format, `author.email`, or a
  `check-author` job). The commit-author checks were a Vercel-era necessity
  and were retired on 29 October 2026; the address is self-asserted, so such a
  check proves nothing.
- **CI-025** (fails from 20 November): a Turbo monorepo's PR job runs
  `turbo run` over every workspace.
- **CI-026** (fails from 20 November): budget.yml registers a schedule the
  repo no longer has, the reverse of CI-007.
- **CI-028** (fails from 20 November): a job runs on `CI_RUNNER_HOSTED`
  without being listed in `hosted-jobs.json`, or is listed and does not.
- **CI-027** (fails from 27 October): a job in a cancellable pull request
  workflow runs with `always()`. GitHub runs it even after the run is
  cancelled, so the cancelled run holds its concurrency group until a VM is
  free for it. Use `!cancelled()`: a cancelled run then reports the job
  cancelled, which still blocks a merge.
- **REG-007** (fails from 27 October): the default branch's ruleset requires
  a check that no workflow job produces, so every PR waits for it.
- **REG-008** (fails from 28 October): the default branch has a merge queue,
  and a workflow that produces a required check does not run on
  `merge_group`, so the queue waits for a check that never starts. Add
  `merge_group:` and keep anything live to push, schedule or a manual run. The
  caller `dd adopt` writes has the trigger (DOM-1262).
- **REG-010** (warns from 29 November, fails from 13 December 2026): the default
  branch has a merge queue and no workflow calls the merge queue keeper on
  `merge_group` and a dequeued pull request, with `actions: write` and
  `pull-requests: write`. Add the caller in the header of
  `merge-queue-keeper.yml` (DOM-18597, DOM-18512).

The estate sweep in dd-repo-registry raises ids of its own (REG-001, REG-005,
REG-006, DEL-, SEC-101 to SEC-105, EST-, JOB-, DEP-) into the same report. It
fails its run when one of those ids is also in rules.json, so pick a new id
here rather than reuse one (REG-007 was REG-005 for its first day).

The policy checkout keeps full commit history with `filter: blob:none`.
Private historical blobs fetched by the secret scan use the existing job
token through process-scoped Git configuration. Credentials are neither
persisted in the checkout nor passed in process arguments. The regression
uses a real filtered local repository and protected HTTP endpoint, with an
unauthenticated negative control. Composite tests execute its actual script
against a local command stub; they never contact DD Checks or deploy.
