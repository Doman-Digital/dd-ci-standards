// A failing and a passing example of every rule in rules.json. The tests fail
// if a rule has no pair here, so a rule cannot ship that has never been seen
// to catch its own target (docs/trackers/guards.md in Doman-Digital: four
// guards there were found unable to catch theirs).
//
// ctx is merged over a default context: private dd-tooling repo "demo".
// The inventories are hashed projections (DOM-1643), so their rows are built with h().

import { inventoryHash as h, nameHash, approvalKey } from "../lib/rules.mjs";

// SEC-010's list, built the way dd-repo-registry builds public-names.json, for made-up names only.
const NAMES_SALT = "0123456789abcdef0123456789abcdef";
export const TEST_NAMES = {
  salt: NAMES_SALT,
  hashes: ["quillonplumbing", "quillon plumbing", "zedora"].map((f) => nameHash(NAMES_SALT, f)),
  allow: [{ repo: "Doman-Digital/demo", path: "^owners\\.yml$", line: "^\\s*-\\s*[\\w-]+\\s*$", reason: "a data key" }],
};

// A valid .dd/site-start.json, as @domandigital/create-site writes it (PKG-003).
export const LABEL = JSON.stringify({ tool: "@domandigital/create-site", version: "0.12.0", mode: "programme", programme: "DOM-18123", stage05Gate: true, startedAt: "2026-11-18" });

const wf = (text, path = ".github/workflows/ci.yml") => ({ workflows: [{ path, text }], vercel: [], files: {} });
const view = (over) => ({ workflows: [], vercel: [], files: {}, ...over });

const JOB = (runsOn, extra = "") => `on:
  pull_request:
concurrency:
  group: x
  cancel-in-progress: true
jobs:
  test:
    runs-on: ${runsOn}
    timeout-minutes: 10
    steps:
      - run: echo hi
${extra}`;

export const FIXTURES = {
  "CI-001": {
    fail: wf(JOB("ubuntu-latest")),
    pass: wf(JOB("${{ vars.CI_RUNNER || 'ubuntu-latest' }}")),
  },
  "CI-002": {
    ctx: { visibility: "public" },
    fail: wf(JOB("${{ vars.CI_RUNNER || 'ubuntu-latest' }}")),
    pass: wf(JOB("ubuntu-latest")),
  },
  "CI-029": {
    // A push-triggered deploy on the standard pool.
    fail: wf("on:\n  push:\n    branches: [main]\njobs:\n  deploy:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 15\n    steps:\n      - run: x\n"),
    // On the deploy slot; a dry run in a pull request workflow is CI, not a deploy.
    pass: view({
      workflows: [
        { path: ".github/workflows/deploy.yml", text: "on:\n  push:\n    branches: [main]\njobs:\n  deploy:\n    runs-on: ${{ vars.CI_RUNNER_DEPLOY || vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 15\n    steps:\n      - run: x\n" },
        { path: ".github/workflows/ci.yml", text: "on:\n  pull_request:\njobs:\n  dry-run-deploy:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 10\n    steps:\n      - run: x\n" },
      ],
    }),
  },
  "CI-022": {
    // A two-minute job on the standard pool, and a long one on the light pool.
    fail: view({
      workflows: [
        { path: ".github/workflows/ci.yml", text: "on:\n  pull_request:\njobs:\n  changes:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 2\n    steps:\n      - run: x\n" },
        { path: ".github/workflows/build.yml", text: "on:\n  pull_request:\njobs:\n  build:\n    runs-on: ${{ vars.CI_RUNNER_LIGHT || vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 20\n    steps:\n      - run: x\n" },
      ],
    }),
    pass: wf(`on:
  pull_request:
jobs:
  changes:
    runs-on: \${{ vars.CI_RUNNER_LIGHT || vars.CI_RUNNER || 'ubuntu-latest' }}
    timeout-minutes: 2
    steps:
      - run: x
  build:
    runs-on: \${{ vars.CI_RUNNER || 'ubuntu-latest' }}
    timeout-minutes: 20
    steps:
      - run: x
  db:
    runs-on: \${{ vars.CI_RUNNER || 'ubuntu-latest' }}
    timeout-minutes: 5
    services:
      postgres:
        image: postgres:17
    steps:
      - run: x
  call:
    uses: ./.github/workflows/other.yml
`),
  },
  "CI-003": {
    fail: wf("on:\n  push:\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: x\n"),
    pass: wf("on:\n  push:\njobs:\n  a:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n      - run: x\n  b:\n    uses: ./.github/workflows/other.yml\n"),
  },
  "CI-004": {
    fail: wf("on:\n  pull_request:\njobs:\n  a:\n    timeout-minutes: 5\n"),
    pass: wf("on:\n  pull_request:\nconcurrency:\n  group: g\n  cancel-in-progress: ${{ github.event_name == 'pull_request' }}\njobs:\n  a:\n    timeout-minutes: 5\n"),
  },
  "CI-005": {
    fail: wf("on:\n  push:\n    branches: [main]\n  pull_request:\n    branches: [main]\njobs: {}\n"),
    pass: wf("on:\n  push:\n    branches: [release]\n  pull_request:\n    branches: [main]\njobs: {}\n"),
  },
  "CI-006": {
    fail: wf("jobs:\n  a:\n    steps:\n      - run: x\n        continue-on-error: true\n"),
    pass: wf("jobs:\n  a:\n    steps:\n      # advisory: the script never exits non-zero\n      - run: x\n        continue-on-error: true\n"),
  },
  "CI-007": {
    // The second cron, after a comment, was invisible before 2026-10-03.
    ctx: { budget: { ghCrons: [{ workflow: "nightly.yml", cron: "0 3 * * *" }], vercelCrons: [] } },
    fail: wf('on:\n  schedule:\n    - cron: "0 3 * * *"\n    # weekly as well\n    - cron: "0 6 * * 1"\n  workflow_dispatch:\njobs: {}\n', ".github/workflows/nightly.yml"),
    pass: wf('on:\n  schedule:\n    - cron: "0 3 * * *"\n  workflow_dispatch:\njobs: {}\n', ".github/workflows/nightly.yml"),
  },
  "CI-008": {
    fail: wf("jobs:\n  a:\n    steps:\n      - uses: actions/upload-artifact@v7\n        with:\n          name: report\n          path: report.json\n"),
    pass: wf("jobs:\n  a:\n    steps:\n      - uses: actions/upload-artifact@v7\n        # a full quota must not fail the job\n        continue-on-error: true\n        with:\n          name: report\n          path: report.json\n"),
  },
  "CI-011": {
    ctx: { budget: { ghCrons: [], vercelCrons: [{ path: "/api/cron/a", schedule: "0 9 * * *" }] } },
    fail: view({ vercel: [{ path: "vercel.json", json: { crons: [{ path: "/api/cron/b", schedule: "0 9 * * *" }] } }] }),
    pass: view({ vercel: [{ path: "vercel.json", json: { crons: [{ path: "/api/cron/a", schedule: "0 9 * * *" }] } }] }),
  },
  "CI-012": {
    // dd-relay, 13 October 2026: every merge cancelled the main run before it.
    fail: wf("on:\n  pull_request:\n  push:\n    branches: [main]\nconcurrency:\n  group: ci-${{ github.ref }}\n  cancel-in-progress: true\njobs: {}\n"),
    pass: wf("on:\n  pull_request:\n  push:\n    branches: [main]\nconcurrency:\n  group: ci-${{ github.ref }}\n  cancel-in-progress: ${{ github.event_name == 'pull_request' }}\njobs: {}\n"),
  },
  "CI-013": {
    fail: wf("on:\n  push:\n    branches: [main]\nconcurrency:\n  group: deploy\n  cancel-in-progress: true\njobs:\n  deploy:\n    steps:\n      - run: npx wrangler deploy\n", ".github/workflows/deploy.yml"),
    // A dry run is not a deploy, and a preview on pull_request may be cancelled.
    pass: { workflows: [
      { path: ".github/workflows/deploy.yml", text: "on:\n  push:\n    branches: [main]\nconcurrency:\n  group: deploy-production\n  cancel-in-progress: false\njobs:\n  deploy:\n    steps:\n      - run: npx wrangler deploy\n" },
      { path: ".github/workflows/ci.yml", text: "on:\n  push:\n    branches: [main]\njobs:\n  check:\n    steps:\n      - run: npx wrangler deploy --dry-run\n" },
      { path: ".github/workflows/preview.yml", text: "on:\n  pull_request:\nconcurrency:\n  group: preview-${{ github.ref }}\n  cancel-in-progress: true\njobs:\n  preview:\n    steps:\n      - run: npx wrangler deploy --env preview\n" },
    ], vercel: [], files: {} },
  },
  "CI-014": {
    fail: wf("on:\n  workflow_run:\n    workflows: [CI]\n    types: [completed]\n    branches: [main]\nconcurrency:\n  group: deploy-production\n  cancel-in-progress: false\njobs:\n  deploy:\n    steps:\n      - uses: actions/checkout@v4\n      - run: npx wrangler deploy\n", ".github/workflows/deploy.yml"),
    pass: wf("on:\n  workflow_run:\n    workflows: [CI]\n    types: [completed]\n    branches: [main]\nconcurrency:\n  group: deploy-production\n  cancel-in-progress: false\njobs:\n  deploy:\n    steps:\n      - uses: Doman-Digital/dd-ci-standards/.github/actions/deploy-tip@v1\n        id: tip\n        with:\n          sha: ${{ github.event.workflow_run.head_sha }}\n      - uses: actions/checkout@v4\n        with:\n          ref: ${{ github.event.workflow_run.head_sha }}\n      - run: npx wrangler deploy\n", ".github/workflows/deploy.yml"),
  },
  "CI-034": {
    fail: wf("name: PageSpeed after deploy\non:\n  push:\n    branches: [master]\njobs:\n  psi:\n    steps:\n      - uses: Doman-Digital/dd-ci-standards/.github/actions/psi-gate@v1\n", ".github/workflows/psi.yml"),
    pass: wf("name: PageSpeed live\non:\n  push:\n    branches: [master]\njobs:\n  psi:\n    steps:\n      - uses: Doman-Digital/dd-ci-standards/.github/actions/psi-gate@v1\n", ".github/workflows/psi.yml"),
  },
  "CI-033": {
    // A client site's pull request build before DOM-17811: the Lighthouse CLI installed and run on the runner.
    fail: wf("on:\n  pull_request:\njobs:\n  checks:\n    steps:\n      - run: npm install --no-save playwright @axe-core/playwright lighthouse\n      - run: node .github/scripts/axe.mjs\n"),
    // axe in CI, and a weekly script that calls the PageSpeed API (named lighthouse.mjs) is not Lighthouse on the runner.
    pass: wf("on:\n  pull_request:\n  schedule:\n    - cron: \"17 6 * * 1\"\njobs:\n  checks:\n    steps:\n      - run: npm install --no-save playwright @axe-core/playwright\n      - run: node .github/scripts/axe.mjs\n      - run: node bin/lighthouse.mjs $SITE\n"),
  },
  "CI-047": {
    // A nightly backup on the pool pull request CI queues on (dd-netcup-config on 19 November 2026: 43 minutes behind it).
    fail: wf("on:\n  schedule:\n    - cron: \"10 4 * * *\"\n  workflow_dispatch:\njobs:\n  backup:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 120\n    steps:\n      - run: x\n"),
    // The scheduled lane; a workflow that also runs on a pull request is CI, and keeps the pool its timeout decides (CI-022).
    pass: view({
      workflows: [
        { path: ".github/workflows/backup.yml", text: "on:\n  schedule:\n    - cron: \"10 4 * * *\"\n  workflow_dispatch:\njobs:\n  backup:\n    runs-on: ${{ vars.CI_RUNNER_SCHEDULED || vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 120\n    steps:\n      - run: x\n" },
        { path: ".github/workflows/plan.yml", text: "on:\n  pull_request:\n  schedule:\n    - cron: \"5 2 * * *\"\njobs:\n  plan:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 20\n    steps:\n      - run: x\n" },
      ],
    }),
  },
  "CI-046": {
    // a barber site at the failing commit: the SDK loaded from booking.mts, and a policy whose frame-src and form-action name only Square's hosts.
    fail: view({
      csp: [
        { path: "astro/src/client/booking.mts", text: 'await loadScript("https://web.squarecdn.com/v1/square.js");\n' },
        { path: "astro/src/lib/http-policy.mjs", text: 'export const buildCsp = () => [\n  "frame-src \'self\' https://web.squarecdn.com https://pci-connect.squareup.com",\n  "form-action \'self\' https://web.squarecdn.com",\n].join("; ");\n' },
      ],
    }),
    // The fix: the same builder, with `https:` added by a flag the file assigns.
    pass: view({
      csp: [
        { path: "astro/src/client/booking.mts", text: 'await loadScript("https://web.squarecdn.com/v1/square.js");\n' },
        { path: "astro/src/lib/http-policy.mjs", text: 'export function buildCsp(h, { cardChallenge = false } = {}) {\n  const challenge = cardChallenge ? " https:" : "";\n  return [\n    "frame-src \'self\' https://web.squarecdn.com" + challenge,\n    "form-action \'self\'" + challenge,\n  ].join("; ");\n}\n' },
      ],
    }),
  },
  "CI-045": {
    // The nightly job as it was before the resolver: the bucket spelt out in a script, and a Mac folder in a workflow step.
    fail: view({ scripts: [{ path: "scripts/sync.sh", text: "#!/bin/bash\nrclone copy \"$HOME/dd-client-metrics\" r2:dd-client-capsule/_state\n" }] }),
    // The same job asking the resolver; the names appear only in a comment and in a test, which are exempt.
    pass: view({
      scripts: [
        { path: "scripts/sync.sh", text: "#!/bin/bash\n# was r2:dd-client-capsule before DOM-438\nrclone copy \"$(dd-storage get local.metrics_dir)\" \"$(dd-storage dest --prefix state)\"\n" },
        { path: "tests/sync.test.mjs", text: "assert.equal(path, '~/dd-client-capsule')\n" },
        { path: "docs/notes.md", text: "The bucket is dd-client-capsule.\n" },
      ],
    }),
  },
  "CI-030": {
    fail: wf("on:\n  workflow_run:\n    workflows: [CI]\n    types: [completed]\n    branches: [main]\npermissions:\n  contents: read\njobs:\n  deploy:\n    permissions:\n      contents: read\n      id-token: write\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/cloudflare-deploy.yml@v1\n    with:\n      doppler-config: relay\n", ".github/workflows/deploy.yml"),
    pass: wf("on:\n  workflow_run:\n    workflows: [CI]\n    types: [completed]\n    branches: [main]\npermissions:\n  contents: read\njobs:\n  deploy:\n    permissions:\n      contents: read\n      id-token: write\n      actions: write\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/cloudflare-deploy.yml@v1\n    with:\n      doppler-config: relay\n", ".github/workflows/deploy.yml"),
  },
  "CI-015": {
    // A client repo's TruffleHog beside the policy caller, on push to main only:
    // the estate sweep already scans what reaches main.
    fail: { workflows: [
      { path: ".github/workflows/ci-standards-policy.yml", text: "on:\n  pull_request:\njobs:\n  policy:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@v1\n" },
      { path: ".github/workflows/secret-scan.yml", text: "on:\n  push:\n    branches: [main]\njobs:\n  trufflehog:\n    steps:\n      - uses: trufflesecurity/trufflehog@0000000000000000000000000000000000000000\n" },
    ], vercel: [], files: {} },
    // The policy caller alone; a comment naming gitleaks is not a scanner.
    pass: { workflows: [
      { path: ".github/workflows/ci-standards-policy.yml", text: "# gitleaks runs inside the policy check\non:\n  pull_request:\njobs:\n  policy:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@v1\n" },
      { path: ".github/workflows/ci.yml", text: "on:\n  pull_request:\njobs:\n  test:\n    steps:\n      # was: gitleaks detect\n      - run: pnpm test\n" },
      // Fetching the gitleaks binary to test a hook against it is not a scan.
      { path: ".github/workflows/git-hooks.yml", text: "on:\n  pull_request:\njobs:\n  hooks:\n    steps:\n      - run: |\n          curl -fsSL https://github.com/gitleaks/gitleaks/releases/download/v8.21.2/gitleaks_8.21.2_linux_x64.tar.gz -o g.tar.gz\n          tar xzf g.tar.gz gitleaks\n" },
    ], vercel: [], files: {} },
  },
  "CI-016": {
    fail: wf("jobs:\n  e2e:\n    steps:\n      - name: Runner port offset\n        run: echo \"CI_PORT_OFFSET=${RUNNER_NAME##*-}\" >> \"$GITHUB_ENV\"\n"),
    // A comment about the old runners is not a step.
    pass: wf("jobs:\n  e2e:\n    steps:\n      # was: CI_PORT_OFFSET from runner.name\n      - run: pnpm test\n"),
  },
  "CI-017": {
    fail: wf("on:\n  pull_request:\njobs:\n  visual:\n    runs-on: x\n    continue-on-error: true\n    steps:\n      - run: pnpm test:visual\n"),
    // The same advisory job, run on a schedule.
    pass: wf("on:\n  schedule:\n    - cron: '17 3 * * 1'\njobs:\n  visual:\n    runs-on: x\n    continue-on-error: true\n    steps:\n      - run: pnpm test:visual\n"),
    // A PR workflow whose advisory job only runs on its schedule.
    passAlso: wf("on:\n  pull_request:\n  schedule:\n    - cron: '17 3 * * 1'\njobs:\n  visual:\n    if: github.event_name != 'pull_request'\n    runs-on: x\n    continue-on-error: true\n    steps:\n      - run: pnpm test:visual\n"),
  },
  "CI-018": {
    fail: wf("on:\n  schedule:\n    - cron: '0 6 * * 1'\njobs: {}\n"),
    pass: wf("on:\n  schedule:\n    - cron: '17 6 * * 1'\njobs: {}\n"),
  },
  "CI-019": {
    fail: wf("on:\n  schedule:\n    - cron: '17 * * * *'\njobs:\n  batch:\n    steps:\n      - run: echo \"BATCH=$(( $(date -u +%H) % 4 ))\" >> \"$GITHUB_ENV\"\n"),
    // A date stamp is not a choice of work.
    pass: wf("on:\n  schedule:\n    - cron: '17 * * * *'\njobs:\n  batch:\n    steps:\n      - run: echo \"STAMP=$(date -u +%Y-%m-%d)\" >> \"$GITHUB_ENV\"\n"),
  },
  "CI-020": {
    fail: wf("on:\n  pull_request:\njobs:\n  lint:\n    steps:\n      - run: pnpm install --frozen-lockfile\n      - run: pnpm lint\n  typecheck:\n    steps:\n      - run: pnpm install --frozen-lockfile\n      - run: pnpm typecheck\n  test:\n    steps:\n      - run: pnpm install --frozen-lockfile\n      - run: pnpm test\n"),
    // One job for the checks; e2e needs a database, so it keeps its own VM.
    pass: wf("on:\n  pull_request:\njobs:\n  verify:\n    steps:\n      - run: pnpm install --frozen-lockfile\n      - run: pnpm lint\n      - run: pnpm test\n  e2e:\n    services:\n      postgres:\n        image: postgres:16\n    steps:\n      - run: pnpm install --frozen-lockfile\n      - run: pnpm e2e\n  smoke:\n    steps:\n      - run: npm install -g wrangler\n"),
  },
  "CF-001": {
    ctx: { repo: "Doman-Digital/demo", deploys: { workers: [{ worker: h("demo-site"), repo: h("Doman-Digital/demo"), path: "workers-builds" }] } },
    // An unregistered Worker, and an Actions deploy beside the app's build.
    fail: { workflows: [{ path: ".github/workflows/deploy.yml", text: "on:\n  push:\n    branches: [main]\njobs:\n  d:\n    steps:\n      - run: npx wrangler deploy\n" }], vercel: [], files: {}, wrangler: [{ path: "wrangler.jsonc", name: "demo-site" }, { path: "worker/wrangler.toml", name: "demo-cron" }] },
    pass: { workflows: [{ path: ".github/workflows/ci.yml", text: "on:\n  pull_request:\njobs:\n  b:\n    steps:\n      - run: npx wrangler deploy --dry-run\n" }], vercel: [], files: {}, wrangler: [{ path: "wrangler.jsonc", name: "demo-site" }] },
  },
  "CF-002": {
    // A */2 trigger in wrangler.jsonc with no row of that schedule for the file; the row beside it is */5.
    ctx: { repo: "Doman-Digital/demo", cfJobs: [{ id: "cf.demo-site", repo: "Doman-Digital/demo", path: "wrangler.jsonc", schedule: "*/5 * * * *", database: "none", dbGate: null }] },
    fail: view({ wrangler: [{ path: "wrangler.jsonc", name: "demo-site", crons: ["*/5 * * * *", "*/2 * * * *"] }] }),
    pass: view({ wrangler: [{ path: "wrangler.jsonc", name: "demo-site", crons: ["*/5 * * * *"] }] }),
  },
  "CF-003": {
    // A */2 job that reads a Neon project with no db_gate; the passing example names the gate.
    ctx: { repo: "Doman-Digital/demo", cfJobs: [{ id: "cf.demo-queue", repo: "Doman-Digital/demo", path: "wrangler.jsonc", schedule: "*/2 * * * *", database: "fixture-neon-project", dbGate: null }] },
    fail: view({ wrangler: [{ path: "wrangler.jsonc", name: "demo-site", crons: ["*/2 * * * *"] }] }),
    pass: view({ wrangler: [{ path: "wrangler.jsonc", name: "demo-site", crons: ["*/2 * * * *"] }] }),
    passCtx: { cfJobs: [{ id: "cf.demo-queue", repo: "Doman-Digital/demo", path: "wrangler.jsonc", schedule: "*/2 * * * *", database: "fixture-neon-project", dbGate: "a due-time check in the Worker's own state before any query" }] },
  },
  "PKG-001": {
    // The catalogue comes in the context (lib/craft.mjs reads npm before the rules run).
    fail: view({}),
    pass: view({}),
    ctx: { craft: { floor: "2026.10.3", versions: [{ version: "0.20.2", catalogue: "2026.10.2", lockfile: "pnpm-lock.yaml", importer: "apps/portal" }, { version: "0.5.0", catalogue: "none", lockfile: "pnpm-lock.yaml", importer: "packages/ui" }] } },
    passCtx: { craft: { floor: "2026.10.3", versions: [{ version: "0.20.5", catalogue: "2026.10.3", lockfile: "pnpm-lock.yaml", importer: "." }] } },
  },
  "PKG-002": {
    // astro/ is outside apps/* and packages/*; apps/web is a member with a lockfile of its own.
    fail: view({ files: { "pnpm-workspace.yaml": "packages:\n  - 'apps/*'\n  - 'packages/*'\n" }, paths: ["pnpm-workspace.yaml", "pnpm-lock.yaml", "astro/package.json", "astro/pnpm-lock.yaml"] }),
    pass: view({ files: { "pnpm-workspace.yaml": "packages:\n  - 'apps/*'\n  - 'packages/*'\n" }, paths: ["pnpm-workspace.yaml", "pnpm-lock.yaml", "astro/pnpm-lock.yaml", "astro/pnpm-workspace.yaml", "apps/web/pnpm-lock.yaml"] }),
  },
  "PKG-003": {
    // A client site with no start label; the passing one has a valid label and a create-site --check that exited 0.
    ctx: { kind: "client-site" },
    fail: view({}),
    pass: view({ files: { ".dd/site-start.json": LABEL } }),
    passCtx: { siteStart: { check: { ran: true, exit: 0, command: "create-site --check --yes", output: "" } } },
  },
  "CI-027": {
    fail: wf("on:\n  pull_request:\nconcurrency:\n  group: ci-${{ github.ref }}\n  cancel-in-progress: true\njobs:\n  gate:\n    needs: [test]\n    if: ${{ always() }}\n    runs-on: x\n    steps:\n      - run: x\n"),
    // !cancelled() on the job; always() on a step inside a running job is fine.
    pass: wf("on:\n  pull_request:\nconcurrency:\n  group: ci-${{ github.ref }}\n  cancel-in-progress: true\njobs:\n  gate:\n    needs: [test]\n    if: ${{ !cancelled() }}\n    runs-on: x\n    steps:\n      - if: always()\n        run: x\n"),
  },
  "CI-028": {
    fail: wf(JOB("${{ vars.CI_RUNNER_HOSTED || vars.CI_RUNNER || 'ubuntu-latest' }}")),
    ctx: { hostedJobs: { jobs: [] } },
    pass: wf(JOB("${{ vars.CI_RUNNER_HOSTED || vars.CI_RUNNER || 'ubuntu-latest' }}")),
    passCtx: { hostedJobs: { jobs: [{ repo: "demo", workflow: "ci.yml", job: "test" }] } },
  },
  "REG-007": {
    // A client repo: the ruleset still requires gitleaks.yml's `scan` after the file went.
    fail: { workflows: [{ path: ".github/workflows/ci.yml", text: "on:\n  pull_request:\njobs:\n  lint:\n    steps:\n      - run: x\n" }], vercel: [], files: {}, required: ["lint", "scan"] },
    // A job's name:, a matrix leg and a reusable caller's "<job> / <called job>" all count.
    pass: { workflows: [
      { path: ".github/workflows/ci.yml", text: "on:\n  pull_request:\njobs:\n  gate:\n    name: All checks passed\n    steps:\n      - run: x\n  audit:\n    name: Security audit (cargo audit)\n    steps:\n      - run: x\n  test:\n    strategy:\n      matrix:\n        node: [22]\n    steps:\n      - run: x\n" },
      { path: ".github/workflows/ci-standards-policy.yml", text: "on:\n  pull_request:\njobs:\n  policy:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@v1\n" },
    ], vercel: [], files: {}, required: ["All checks passed", "Security audit (cargo audit)", "test (22)", "policy / check"] },
  },
  "REG-008": {
    // The merge queue waits for `test` on its merge_group run, and ci.yml never starts one.
    fail: { workflows: [
      { path: ".github/workflows/ci.yml", text: "on:\n  pull_request:\n  push:\n    branches: [main]\njobs:\n  test:\n    steps:\n      - run: x\n" },
      { path: ".github/workflows/ci-standards-policy.yml", text: "on:\n  pull_request:\n  merge_group:\njobs:\n  policy:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@v1\n" },
    ], vercel: [], files: {}, required: ["test", "policy / check"], mergeQueue: true },
    // Every producer runs on merge_group (list form too); a workflow that produces no required check needs nothing.
    pass: { workflows: [
      { path: ".github/workflows/ci.yml", text: "on: [pull_request, merge_group]\njobs:\n  test:\n    steps:\n      - run: x\n" },
      { path: ".github/workflows/ci-standards-policy.yml", text: "on:\n  pull_request:\n  merge_group:\njobs:\n  policy:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@v1\n" },
      { path: ".github/workflows/nightly.yml", text: "on:\n  schedule:\n    - cron: '7 3 * * *'\njobs:\n  sweep:\n    steps:\n      - run: x\n" },
    ], vercel: [], files: {}, required: ["test", "policy / check"], mergeQueue: true },
  },
  "FW-003": {
    fail: { workflows: [{ path: ".github/workflows/ci-standards-policy.yml", text: "jobs:\n  p:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@v1.0.22\n" }], vercel: [], files: { "renovate.json": '{ "extends": ["github>Doman-Digital/dd-ci-standards//default.json#v1.0.13"] }' } },
    pass: { workflows: [{ path: ".github/workflows/ci-standards-policy.yml", text: "jobs:\n  p:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@v1\n" }], vercel: [], files: { "renovate.json": '{ "extends": ["github>Doman-Digital/dd-ci-standards//default.json#v1"] }' } },
  },
  "FW-004": {
    fail: wf("on: [pull_request]\njobs:\n  policy:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@dom-776-ci-deploy-standards\n"),
    pass: wf("on: [pull_request]\njobs:\n  policy:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@v1\n  deploy:\n    uses: Doman-Digital/dd-photo-pack/.github/workflows/grade.yml@0123456789abcdef0123456789abcdef01234567\n  other:\n    steps:\n      - uses: Doman-Digital/dd-photo-pack/action@v1.2.0\n"),
  },
  "CI-021": {
    fail: wf("on: [push]\njobs:\n  checks:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/post-deploy-checks.yml@v1\n"),
    pass: wf("on: [push]\njobs:\n  deploy:\n    steps:\n      - uses: Doman-Digital/dd-ci-standards/.github/actions/post-deploy-checks@v1\n"),
  },
  "CI-023": {
    fail: wf("on: [schedule]\njobs:\n  sweep:\n    steps:\n      - run: node sweep.mjs\n        env:\n          VERCEL_TOKEN_CLIENT: ${{ secrets.VERCEL_TOKEN_CLIENT }}\n"),
    // A comment recording why Vercel went is history, not a dependency.
    pass: wf("on: [schedule]\njobs:\n  sweep:\n    steps:\n      # Vercel was retired on 2 September 2026.\n      - run: node sweep.mjs\n"),
  },
  "CI-031": {
    // A client repo's enforce-commit-author.yml, cut down.
    fail: wf("on: [pull_request]\njobs:\n  check-author:\n    steps:\n      - run: |\n          author_email=$(git show -s --format='%ae' \"$sha\")\n", ".github/workflows/enforce-commit-author.yml"),
    // A comment recording why the check went is history, and a short hash in a log format is not an author.
    pass: wf("on: [pull_request]\njobs:\n  build:\n    steps:\n      # The commit-author check was retired on 29 October 2026 (DOM-1451).\n      - run: git log -1 --format='%h %s'\n"),
  },
  "CI-032": {
    // dd-relay's deploy.yml before dd-relay#350: a commit dd-ci-standards' rewritten history no longer holds.
    fail: view({ workflows: [{ path: ".github/workflows/deploy.yml", text: "on: [push]\njobs:\n  deploy:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/cloudflare-deploy.yml@50504488e5f46eed1ec97ca47cdff80364e24949\n" }], pins: { "Doman-Digital/dd-ci-standards@50504488e5f46eed1ec97ca47cdff80364e24949": "orphaned" } }),
    pass: view({ workflows: [{ path: ".github/workflows/deploy.yml", text: "on: [push]\njobs:\n  deploy:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/cloudflare-deploy.yml@v1\n  grade:\n    uses: Doman-Digital/dd-photo-pack/.github/workflows/grade.yml@0123456789abcdef0123456789abcdef01234567\n" }], pins: { "Doman-Digital/dd-photo-pack@0123456789abcdef0123456789abcdef01234567": "ok" } }),
  },
  "CI-024": {
    fail: wf("jobs:\n  lh:\n    steps:\n      - if: runner.name != 'dd-ci-01-h'\n        run: pnpm lhci\n"),
    // The host's own name is not a runner name.
    pass: wf("jobs:\n  lh:\n    steps:\n      # Runs on a fresh VM on dd-ci-01.\n      - run: echo dd-ci-01 && pnpm lhci\n"),
  },
  "CI-025": {
    fail: { workflows: [{ path: ".github/workflows/ci.yml", text: "on:\n  pull_request:\njobs:\n  verify:\n    steps:\n      - run: pnpm exec turbo run lint --concurrency=1\n" }], vercel: [], files: { "turbo.json": "{}" } },
    pass: { workflows: [{ path: ".github/workflows/ci.yml", text: "on:\n  pull_request:\njobs:\n  verify:\n    steps:\n      - id: scope\n        uses: Doman-Digital/dd-ci-standards/.github/actions/workspace-scope@v1\n      - run: pnpm exec turbo run lint $TURBO_FILTERS\n" }], vercel: [], files: { "turbo.json": "{}" } },
  },
  "CI-026": {
    fail: { workflows: [{ path: ".github/workflows/ci.yml", text: "on:\n  schedule:\n    - cron: '43 4 * * 1'\njobs: {}\n" }], vercel: [], files: {} },
    ctx: { budget: { ghCrons: [{ workflow: "ci.yml", cron: "43 4 * * 1" }, { workflow: "lighthouse.yml", cron: "0 3 * * 1" }], vercelCrons: [] } },
    pass: { workflows: [{ path: ".github/workflows/ci.yml", text: "on:\n  schedule:\n    - cron: '43 4 * * 1'\njobs: {}\n" }], vercel: [], files: {} },
    passCtx: { budget: { ghCrons: [{ workflow: "ci.yml", cron: "43 4 * * 1" }], vercelCrons: [] } },
  },
  "SEC-008": {
    fail: wf("on: [pull_request]\njobs: {}\n"),
    pass: wf("on: [pull_request]\npermissions: {}\njobs: {}\n"),
  },
  "SEC-001": {
    fail: wf("jobs:\n  a:\n    steps:\n      - uses: tj-actions/changed-files@v45\n"),
    pass: wf("jobs:\n  a:\n    steps:\n      - uses: tj-actions/changed-files@48d8f15b2aaa3d255ca5af3eba4870f807ce6b3c # v45\n      - uses: Doman-Digital/dd-ci-standards/doctor@v1\n      - uses: ./.github/actions/setup\n"),
  },
  "SEC-002": {
    fail: view({ files: { "pnpm-lock.yaml": "lockfileVersion: '9.0'", "pnpm-workspace.yaml": "packages:\n  - apps/*\n" } }),
    pass: view({ files: { "pnpm-lock.yaml": "lockfileVersion: '9.0'", "pnpm-workspace.yaml": "packages:\n  - apps/*\nminimumReleaseAge: 1440\n" } }),
  },
  "SEC-003": {
    fail: view({ files: { "renovate.json": '{ "extends": ["github>Doman-Digital/ci-standards:default"] }' } }),
    pass: view({ files: { "renovate.json": '{ "extends": ["github>Doman-Digital/dd-ci-standards:default"] }' } }),
  },
  "SEC-004": {
    fail: view({ paths: ["package.json", ".env.example", "apps/web/.env.migrate"] }),
    pass: view({ paths: ["package.json", ".env.example", "apps/web/.env.local.example", ".dev.vars.example", "src/env.ts"] }),
  },
  "SEC-005": {
    // .env.migrate named on its own leaves every other env file unignored.
    fail: view({ files: { ".gitignore": "node_modules\n.env*.local\n.env.migrate\n" } }),
    pass: view({ files: { ".gitignore": "node_modules\n.env\n.env.*\n!.env.example\n.dev.vars\n.doppler-token\n" } }),
  },
  "SEC-006": {
    fail: wf("on:\n  pull_request:\njobs:\n  test:\n    steps:\n      - run: npm test\n"),
    pass: { workflows: [{ path: ".github/workflows/policy.yml", text: "jobs:\n  p:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@v1\n" }], vercel: [], files: {} },
  },
  "SEC-009": {
    // The shared deploy reads the variable in the caller's repo, which has none.
    ctx: { repo: "Doman-Digital/demo", vars: {}, dopplerIdentities: { identities: [{ repo: h("Doman-Digital/demo"), identity: null }] } },
    fail: wf("on:\n  workflow_run:\n    workflows: [CI]\njobs:\n  deploy:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/cloudflare-deploy.yml@v1\n    with:\n      doppler-config: demo\n", ".github/workflows/deploy.yml"),
    passCtx: { vars: { DOPPLER_IDENTITY_ID: "0f0f0f0f-0000-4000-8000-000000000000" }, dopplerIdentities: { identities: [{ repo: h("Doman-Digital/demo"), identity: h("0f0f0f0f-0000-4000-8000-000000000000") }] } },
    pass: wf("on:\n  workflow_run:\n    workflows: [CI]\njobs:\n  deploy:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/cloudflare-deploy.yml@v1\n    with:\n      doppler-config: demo\n", ".github/workflows/deploy.yml"),
  },
  "SEC-007": {
    // The old fallback: the Doppler token first, the repo secret if that is empty.
    fail: wf("jobs:\n  deploy:\n    steps:\n      - run: npx wrangler deploy\n        env:\n          CLOUDFLARE_API_TOKEN: ${{ steps.doppler.outputs.CLOUDFLARE_DEPLOY_VALUE || secrets.CLOUDFLARE_API_TOKEN }}\n", ".github/workflows/deploy.yml"),
    pass: wf("jobs:\n  deploy:\n    steps:\n      - run: npx wrangler deploy\n        env:\n          CLOUDFLARE_API_TOKEN: ${{ steps.doppler.outputs.CLOUDFLARE_DEPLOY_VALUE }}\n", ".github/workflows/deploy.yml"),
  },
  "SEC-011": {
    // The incident: the Sandbox suite took the client's own key from production to send its test email.
    fail: wf("jobs:\n  sandbox:\n    steps:\n      - run: pnpm build\n      - name: Book on Square Sandbox\n        run: |\n          RESEND_API_KEY=\"$(doppler secrets get RESEND_API_KEY --plain --project shop --config prd)\"\n          doppler run --project shop --config stg -- pnpm e2e:sandbox\n", ".github/workflows/booking-e2e.yml"),
    // The standard: the test key from staging, and a deploy job that pushes the production key to the Worker.
    pass: wf("jobs:\n  sandbox:\n    steps:\n      - name: Book on Square Sandbox\n        run: |\n          RESEND_API_KEY=\"$(doppler secrets get E2E_RESEND_API_KEY --plain --project shop --config stg)\"\n          doppler run --project shop --config stg -- pnpm e2e:sandbox\n  deploy:\n    steps:\n      - run: doppler secrets get RESEND_API_KEY --plain --config prd | npx wrangler secret put RESEND_API_KEY\n", ".github/workflows/booking-e2e.yml"),
  },
  "REG-002": {
    ctx: { meta: { description: "", topics: ["dd-tooling"] } },
    fail: view({}),
    passCtx: { meta: { description: "A test repo.", topics: ["dd-tooling", "in-use", "doman-digital"] } },
    pass: view({}),
  },
  "REG-003": {
    fail: wf(JOB("${{ vars.CI_RUNNER || 'ubuntu-latest' }}")),
    pass: { workflows: [{ path: ".github/workflows/policy.yml", text: "jobs:\n  p:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@v1\n" }], vercel: [], files: {} },
  },
  "REG-009": {
    // The org ruleset runs the check here (the branch's live rules say so) and a caller runs it again.
    fail: { workflows: [{ path: ".github/workflows/ci-standards-policy.yml", text: "on:\n  pull_request:\njobs:\n  policy:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@v1\n" }], vercel: [], files: {}, orgPolicy: true },
    // A client repo: no ruleset, so the caller is its only scan.
    pass: { workflows: [{ path: ".github/workflows/ci-standards-policy.yml", text: "on:\n  pull_request:\njobs:\n  policy:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@v1\n" }], vercel: [], files: {}, orgPolicy: false },
  },
  "REG-010": {
    // A merge queue, and the keeper is not called: a dropped pull request says nothing and orphan runs pile up.
    fail: { workflows: [{ path: ".github/workflows/ci.yml", text: "on:\n  pull_request:\n  merge_group:\njobs:\n  test:\n    steps:\n      - run: x\n" }], vercel: [], files: {}, mergeQueue: true },
    // The keeper's caller runs on merge_group and on a dequeued pull request, and grants what the keeper needs.
    pass: { workflows: [{ path: ".github/workflows/merge-queue-keeper.yml", text: "on:\n  merge_group:\n  pull_request:\n    types: [dequeued]\nconcurrency:\n  group: merge-queue-keeper-${{ github.run_id }}\n  cancel-in-progress: true\npermissions:\n  actions: write\n  contents: read\n  pull-requests: write\njobs:\n  keeper:\n    uses: Doman-Digital/dd-ci-standards/.github/workflows/merge-queue-keeper.yml@v1\n    with:\n      limit-minutes: 60\n" }], vercel: [], files: {}, mergeQueue: true },
  },
  "LIN-001": {
    // The pull request, not files: the view is empty and the pull request comes in the context.
    fail: view({}),
    pass: view({}),
    ctx: { pr: { title: "Add the booking page", body: "", branch: "feat/booking" } },
    passCtx: { pr: { title: "Add the booking page", body: "Closes DOM-123", branch: "feat/booking" } },
  },
  "SEC-010": {
    // What the pull request adds comes in the context (lib/rules.mjs pullRequestAdditions reads the checkout).
    fail: view({}),
    pass: view({}),
    ctx: { repo: "Doman-Digital/demo", visibility: "public", publicNames: TEST_NAMES, added: [{ file: "README.md", line: 3, text: "Built for Quillon Plumbing in 2026." }] },
    passCtx: { added: [{ file: "README.md", line: 3, text: "Built for a plumber in 2026." }, { file: "owners.yml", line: 2, text: "  - zedora" }] },
  },
  "LIN-002": {
    fail: view({}),
    pass: view({}),
    ctx: { pr: { title: "Add the booking page", body: "Part of DOM-123\n\nThe other PR said `Closes DOM-1014`.", branch: "feat/booking" } },
    passCtx: { pr: { title: "Add the booking page", body: "Part of DOM-123\n\nThe other PR names DOM-1014.", branch: "feat/booking" } },
  },
  "REG-004": {
    // Settings, not files: the view is empty and the settings come in the context.
    fail: view({}),
    pass: view({}),
    ctx: { meta: { full_name: "Doman-Digital/demo", allow_auto_merge: false, delete_branch_on_merge: true } },
    passCtx: { meta: { full_name: "Doman-Digital/demo", allow_auto_merge: true, delete_branch_on_merge: true } },
  },
  "FW-002": {
    // An exemption with no expiry does not count, and says so.
    fail: wf("on:\n  push:\n    branches: [main]\n  pull_request:\n    branches: [main]\n# dd: allow CI-005 a backstop with no date\njobs: {}\n"),
    pass: wf("on:\n  push:\n    branches: [main]\n  pull_request:\n    branches: [main]\n# dd: allow CI-005 until=2027-01-31 secret-scan backstop on main\njobs: {}\n"),
  },
  // The cost register (DOM-17682). A budget row for ci.yml, and a bare budget that has the rows section but none in it.
  "CI-035": {
    // A new 20-minute workflow, pushed to main, with no row.
    fail: wf("on:\n  push:\n    branches: [main]\njobs:\n  nightly:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 20\n    steps:\n      - run: make slow\n"),
    pass: wf("on:\n  push:\n    branches: [main]\njobs:\n  nightly:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 20\n    steps:\n      - run: make slow\n"),
    ctx: { budget: { ghCrons: [], vercelCrons: [], workflows: [] } },
    passCtx: { budget: { ghCrons: [], vercelCrons: [], workflows: [{ workflow: "ci.yml", events: ["push"], runner_class: "hosted-linux", per_run_usd: 0.12, runs_a_month: 60, owner: "DD Framework", reason: "the slow job, once per merge" }] } },
  },
  "CI-043": {
    // A row declared at $0.03 a run that records a measured $0.16.
    fail: wf("on:\n  push:\n    branches: [main]\njobs: {}\n"),
    pass: wf("on:\n  push:\n    branches: [main]\njobs: {}\n"),
    ctx: { budget: { ghCrons: [], vercelCrons: [], workflows: [{ workflow: "ci.yml", events: ["push"], runner_class: "hosted-linux", per_run_usd: 0.03, runs_a_month: 60, owner: "DD Framework", reason: "x", measured_per_run_usd: 0.16, measured_on: "2026-11-17" }] } },
    passCtx: { budget: { ghCrons: [], vercelCrons: [], workflows: [{ workflow: "ci.yml", events: ["push"], runner_class: "hosted-linux", per_run_usd: 0.15, runs_a_month: 60, owner: "DD Framework", reason: "x", measured_per_run_usd: 0.16, measured_on: "2026-11-17" }] } },
  },
  "CI-036": {
    // A row for a workflow that was deleted.
    fail: wf("on:\n  push:\n    branches: [main]\njobs: {}\n"),
    pass: wf("on:\n  push:\n    branches: [main]\njobs: {}\n"),
    ctx: { budget: { ghCrons: [], vercelCrons: [], workflows: [{ workflow: "old.yml", events: ["push"], runner_class: "hosted-linux", per_run_usd: 0.1, runs_a_month: 10, owner: "x", reason: "x" }] } },
    passCtx: { budget: { ghCrons: [], vercelCrons: [], workflows: [{ workflow: "ci.yml", events: ["push"], runner_class: "hosted-linux", per_run_usd: 0.1, runs_a_month: 10, owner: "x", reason: "x" }] } },
  },
  "CI-037": {
    // A 20-minute job on every pull request push.
    fail: wf("on:\n  pull_request:\njobs:\n  slow:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 20\n    steps:\n      - run: make slow\n"),
    // The same job on merge to main only.
    pass: wf("on:\n  pull_request:\n  push:\n    branches: [main]\njobs:\n  slow:\n    if: ${{ github.event_name != 'pull_request' }}\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 20\n    steps:\n      - run: make slow\n"),
  },
  "CI-042": {
    // A workflow cron every 15 minutes with no reason.
    fail: wf("on:\n  schedule:\n    - cron: '*/15 * * * *'\njobs:\n  poll:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 5\n    steps:\n      - run: ./poll.sh\n", ".github/workflows/poll.yml"),
    // The same cron with a dated reason on its line.
    pass: wf("on:\n  schedule:\n    - cron: '*/15 * * * *' # 2026-11-17 DOM-1: the queue must drain within a quarter of an hour\njobs:\n  poll:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 5\n    steps:\n      - run: ./poll.sh\n", ".github/workflows/poll.yml"),
  },
  "CI-044": {
    // A keep-warm switch on in a deploy workflow, with no founder approval.
    fail: wf("on:\n  workflow_dispatch:\njobs:\n  deploy:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 10\n    steps:\n      - run: ./deploy.sh\n        env:\n          KEEP_WARM: \"1\"\n", ".github/workflows/deploy.yml"),
    // The same switch with the approval line above it, and the register carrying the same approval.
    pass: wf("on:\n  workflow_dispatch:\njobs:\n  deploy:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 10\n    steps:\n      - run: ./deploy.sh\n        env:\n          # founder-approved 2026-11-18 cost GBP 45/month: the demo API must answer in under a second\n          KEEP_WARM: \"1\"\n", ".github/workflows/deploy.yml"),
    passCtx: { alwaysOn: [approvalKey("demo", ".github/workflows/deploy.yml", "2026-11-18", 45)] },
  },
  "CI-038": {
    // A short job, so only the browser rule sees it.
    fail: wf("on:\n  pull_request:\njobs:\n  e2e:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 8\n    steps:\n      - run: pnpm exec playwright install chromium\n      - run: pnpm exec playwright test\n"),
    // The browser step waits for the merge queue.
    pass: wf("on:\n  pull_request:\n  merge_group:\njobs:\n  e2e:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 8\n    steps:\n      - run: pnpm test\n      - run: pnpm exec playwright test\n        if: ${{ github.event_name != 'pull_request' }}\n"),
  },
  "CI-041": {
    // A 45-minute merge-queue job with no expected duration in the workflow's budget row.
    fail: wf("on:\n  merge_group:\njobs:\n  slow:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 45\n    steps:\n      - run: make slow\n"),
    pass: wf("on:\n  merge_group:\njobs:\n  slow:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 45\n    steps:\n      - run: make slow\n"),
    ctx: { budget: { ghCrons: [], vercelCrons: [], workflows: [{ workflow: "ci.yml", events: ["merge_group"], runner_class: "hosted-linux", per_run_usd: 0.3, runs_a_month: 100, owner: "DD Framework", reason: "the slow job, once per queue entry" }] } },
    passCtx: { budget: { ghCrons: [], vercelCrons: [], workflows: [{ workflow: "ci.yml", events: ["merge_group"], runner_class: "hosted-linux", per_run_usd: 0.3, runs_a_month: 100, owner: "DD Framework", reason: "the slow job, once per queue entry", job_minutes: { slow: 30 } }] } },
  },
  "CI-039": {
    fail: wf("on:\n  push:\n    branches: [main]\n  pull_request:\njobs:\n  voiceover:\n    runs-on: macos-latest\n    timeout-minutes: 20\n    steps:\n      - run: echo hi\n", ".github/workflows/screen-reader.yml"),
    pass: wf("on:\n  workflow_dispatch:\njobs:\n  voiceover:\n    runs-on: macos-latest\n    timeout-minutes: 20\n    steps:\n      - run: echo hi\n", ".github/workflows/screen-reader.yml"),
  },
  "CI-040": {
    // A queue-tier browser job on the heavy pool: the 60% flip would move it to the box.
    fail: wf("on:\n  pull_request:\n  merge_group:\njobs:\n  changes:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 5\n    steps:\n      - run: echo plan\n        env:\n          TIERS: '{\"phone\":\"queue\"}'\n  phone:\n    needs: changes\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 8\n    steps:\n      - run: echo phone\n"),
    pass: wf("on:\n  pull_request:\n  merge_group:\njobs:\n  changes:\n    runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}\n    timeout-minutes: 5\n    steps:\n      - run: echo plan\n        env:\n          TIERS: '{\"phone\":\"queue\"}'\n  phone:\n    needs: changes\n    runs-on: ${{ vars.CI_RUNNER_BROWSER || 'ubuntu-latest' }}\n    timeout-minutes: 8\n    steps:\n      - run: echo phone\n"),
  },
};
