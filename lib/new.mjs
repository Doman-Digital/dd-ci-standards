// dd new: a repo that starts compliant.
//
//   1. create-next-app (or create-astro), then @domandigital/create-site,
//      in a new local folder;
//   2. dd adopt, then dd doctor, which must be clean: nothing failing,
//      nothing warning, nothing exempt. A starter that needs an exemption on
//      its first day is a bug in the starter, so dd new stops there;
//   3. only then the GitHub repo: created in the organisation with its
//      description and tags, and the first commit pushed;
//   4. a ruleset on main: changes arrive by pull request and the policy check
//      must pass, so a PR that breaks a rule past its enforce date is
//      blocked, not merely red;
//   5. a pull request on Doman-Digital/dd-repo-registry adding the entry, so
//      the next estate sweep knows the repo instead of reporting it.
//
// The local steps come first so a failure leaves a folder to look at, not an
// empty repo on GitHub. This file is pure: the plan, the registry edit and the
// checks. bin/dd.mjs runs the commands and calls the API.

import { costedEvents, placedJobs, workflowFile, LONG_JOB_MINUTES } from "./rules.mjs";

export const ORG = "Doman-Digital";
export const REGISTRY_REPO = "Doman-Digital/dd-repo-registry";
export const CREATE_NEXT_APP = "create-next-app@16";
export const CREATE_ASTRO = "create-astro@4";
/** The same day create-site writes into the new site's pnpm-workspace.yaml (SEC-002). */
export const MINIMUM_RELEASE_AGE_MINUTES = 1440;
export const CREATE_SITE = "@domandigital/create-site@latest";

// A client repo is pushed by the founder, the invited collaborator with Write,
// under their own `gh` login (DOM-18155; the founder, 19 November 2026: Apps are
// no longer needed for pushing). The Doman Digital GitHub App is installed on the
// repo only for checks and workflow dispatch (access-standard.yaml, github). dd new
// makes the compliant local folder (create-site with --programme, adopt, a clean
// doctor) and prints the steps that are left; it does not create the repo itself,
// because the account owner does that, and it never asks for an installation token.
export const CLIENT_KINDS = ["client-site", "client-app"];
const PROGRAMME = /^DOM-\d+$/;
const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;

const NAME = /^[a-z0-9][a-z0-9-]{0,98}[a-z0-9]$/;

/**
 * The environment changes for the create-site step. DD_CREATE_SITE_NO_GATE=1 (set in tests and the nightly starter)
 * is passed on only to a --local starter; a repo that will be pushed, and any client repo, is started through its
 * programme, so the variable is removed (undefined) before create-site can read it (DOM-18140).
 */
export function createSiteEnv(plan) {
  return plan.local && !plan.governed ? {} : { DD_CREATE_SITE_NO_GATE: undefined };
}

/**
 * Checks the request and returns the plan, or { error } naming what is wrong.
 * opts: { kind, name, description, owner, visibility, framework, dir, today,
 *         createSite, siteArgs, local }
 */
export function planNew(opts, taxonomy, rulebook) {
  const { kind, name } = opts;
  const owner = opts.owner || ORG;
  const visibility = opts.visibility || "private";
  const framework = opts.framework || "next";
  if (!kind) return { error: "--kind is required: one of " + taxonomy.kind.join(", ") };
  if (!taxonomy.kind.includes(kind)) return { error: `unknown kind "${kind}": one of ${taxonomy.kind.join(", ")}` };
  const governed = CLIENT_KINDS.includes(kind);
  if (governed) {
    if (!opts.programme || !PROGRAMME.test(opts.programme)) {
      return { error: `${kind} repos start in a site programme: pass --programme DOM-123, the programme issue opened from the Site programme template (dd-programme open). create-site refuses to scaffold without it.` };
    }
    if (!OWNER.test(owner)) return { error: `--owner ${owner} is not a GitHub account name` };
  }
  const inScope = [...rulebook.kinds.full, ...rulebook.kinds.light].includes(kind);
  if (!inScope) return { error: `${kind} repos are outside the framework, so dd new does not make them.` };
  if (!name || !NAME.test(name)) return { error: "a repo name is required: lowercase letters, digits and hyphens, e.g. dd-starter" };
  if (!governed && owner !== ORG) return { error: `dd new creates repos in ${ORG} only. Personal-account repos cannot run Actions, so their checks never run.` };
  if (!["private", "public"].includes(visibility)) return { error: "--visibility is private or public" };
  if (!["next", "astro"].includes(framework)) return { error: "--framework is next or astro" };
  const description = (opts.description || "").trim();
  if (!description) return { error: '--description is required: what the repo is, in a sentence (REG-002)' };
  if (description.length > 350) return { error: `--description is ${description.length} characters; 350 at most (REG-002)` };
  if (/[–—]/.test(description)) return { error: "--description has an em or en dash (REG-002)" };

  const dir = opts.dir || name;
  const scaffold =
    framework === "next"
      ? { cmd: "npx", args: ["--yes", CREATE_NEXT_APP, dir, "--ts", "--app", "--eslint", "--tailwind", "--no-src-dir", "--import-alias", "@/*", "--use-pnpm", "--yes", "--disable-git", "--skip-install"] }
      : { cmd: "npx", args: ["--yes", CREATE_ASTRO, dir, "--template", "minimal", "--no-install", "--no-git", "--yes"] };
  // Astro's starter has no lockfile manager of its own: install with pnpm first,
  // so create-site sees a pnpm project and SEC-002's protections apply.
  // The first install waits a day for a release, as create-site's pnpm-workspace.yaml will from the next step on.
  // Without it the lockfile can hold a release made today, and pnpm then refuses create-site's own `pnpm add`.
  const install = { cmd: "pnpm", args: ["install", `--config.minimumReleaseAge=${MINIMUM_RELEASE_AGE_MINUTES}`] };
  if (opts.noGate && (governed || !opts.local)) return { error: "--no-gate skips create-site's programme gate, so it is for a --local starter only (the nightly check). A repo that will be pushed is started through its programme." };
  // The released create-site refuses to scaffold without a programme (its Stage 05 gate). Say so here, before
  // anything is made, rather than after the framework starter has run. A --local starter may skip the gate.
  const gateSkipped = Boolean(opts.noGate) || process.env.DD_CREATE_SITE_NO_GATE === "1";
  if (!opts.programme && !(opts.local && gateSkipped)) {
    return { error: `${kind} repos start in a site programme: pass --programme DOM-123 (opened with dd-programme open). create-site refuses to scaffold without it. Only a --local starter may skip the gate, with --no-gate or DD_CREATE_SITE_NO_GATE=1.` };
  }
  const siteArgs = [...(opts.programme ? ["--programme", opts.programme] : []), ...(opts.noGate ? ["--no-gate"] : []), ...(opts.siteArgs || [])];
  const createSite = opts.createSite
    ? { cmd: process.execPath, args: [opts.createSite, "--yes", "--visibility", visibility, ...siteArgs] }
    : { cmd: "npx", args: ["--yes", CREATE_SITE, "--yes", "--visibility", visibility, ...siteArgs] };

  const topics = [kind, "in-development", "doman-digital", ...(framework === "next" ? ["nextjs"] : []), "typescript"];
  return {
    owner,
    name,
    repo: `${owner}/${name}`,
    kind,
    visibility,
    framework,
    description,
    dir,
    topics,
    // A client repo is made by its owner and pushed by the founder, not here: dd new stops at the clean local folder.
    governed,
    programme: opts.programme || null,
    local: governed || Boolean(opts.local),
    steps: [scaffold, install, createSite],
    commitMessage: `feat: start ${name} with dd new\n\nKind ${kind}. Made by create-${framework === "next" ? "next-app" : "astro"}, @domandigital/create-site and dd adopt; dd doctor clean.`,
    registry: registryEntry({ owner, name, kind, today: opts.today }),
  };
}

/**
 * What is left after dd new has made a client repo's local folder: the account
 * owner creates the empty repo and invites the founder as a collaborator with
 * Write, and the founder pushes under their own `gh` login. No App installation
 * token is asked for: the App is installed on the repo for checks and workflow
 * dispatch only. Returned as lines for bin/dd.mjs to print.
 *
 * Creating the repo is not one of the steps: every client account in
 * dd-repo-registry today is a personal one (checked 18 November 2026 with
 * `gh api users/<owner> --jq .type`), so only its owner can create a repo there.
 * Step 2 stops before any push if `gh` is not logged in or the login has no
 * push access to the repo; it never starts a login flow. The first push has not
 * been run against a client repo from here. This is the route for brand-new
 * client repos; the one existing client repo that still needs the App for bot
 * merging and pushing keeps that setup and is not made by dd new.
 */
export function governedNextStep(plan, dir, cli = "dd") {
  const q = (t) => `'${String(t).replace(/'/g, "'\\''")}'`;
  const git = `git -C ${q(dir)}`;
  return [
    `dd new: ${plan.repo} is not created here. A ${plan.kind} repo is pushed by the founder, as an invited collaborator with Write, under their own gh login. It needs no GitHub App token.`,
    `Next steps for ${dir}, on dd-work-01:`,
    `  1. The account owner creates the empty ${plan.visibility} repo ${plan.repo} (no README) and invites the founder as a collaborator with Write. The owner also installs the Doman Digital GitHub App on this repo, and adds the repo to the installation if they chose selected repositories; the App is for checks and workflow dispatch only, not for this push.`,
    `  2. The founder accepts the invitation (nothing to do if already accepted): id=$(gh api user/repository_invitations --jq '.[] | select(.repository.full_name == "${plan.repo}") | .id'); [ -z "$id" ] || gh api -X PATCH "user/repository_invitations/$id"`,
    `  3. Check the login and the access, and stop here if either fails (do not start a login flow; a 404 usually means the invitation is not accepted yet): gh auth status && test "$(gh api repos/${plan.repo} --jq .permissions.push)" = true`,
    `  4. ${git} init -q -b main && ${git} add -A && ${git} commit -q -m ${q(plan.commitMessage.split("\n")[0])}`,
    `  5. ${git} remote add origin https://github.com/${plan.repo}.git`,
    `  6. ${git} -c credential.helper= -c 'credential.helper=!gh auth git-credential' push -u origin main`,
    `  7. Set the repo tags ${plan.topics.join(", ")} (REG-002) and add this to dd-repo-registry registry.yaml by pull request:`,
    ...plan.registry.trimEnd().split("\n").map((l) => `       ${l}`),
    `  Programme ${plan.programme}. Then run: ${cli} doctor ${q(dir)} --kind ${plan.kind}`,
  ];
}

// The check run the policy caller produces: caller job / called job.
export const POLICY_CHECK = "ci-standards-policy / check";

/**
 * The ruleset dd new puts on main. GitHub's Free plan refuses it on a private repo.
 * `caller` is whether the repo has the policy caller. A private Doman-Digital repo has none: the
 * org ruleset dd-policy-required runs the check and blocks the merge itself, so requiring the
 * caller's check here would hold every pull request for a check that never comes (DOM-17635).
 */
export function ruleset({ caller = true } = {}) {
  const required = caller ? [{ type: "required_status_checks", parameters: { strict_required_status_checks_policy: false, required_status_checks: [{ context: POLICY_CHECK }] } }] : [];
  return {
    name: "DD Framework",
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    rules: [
      { type: "deletion" },
      { type: "non_fast_forward" },
      {
        type: "pull_request",
        parameters: {
          required_approving_review_count: 0,
          dismiss_stale_reviews_on_push: false,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_review_thread_resolution: false,
        },
      },
      ...required,
    ],
  };
}

/** The registry.yaml entry, as text in the file's own two-space list style. */
export function registryEntry({ owner, name, kind, today }) {
  return [
    `  - remote: github.com/${owner}/${name}`,
    `    kind: ${kind}`,
    `    scope: in`,
    `    github:`,
    `      owner: ${owner}`,
    `    notes: Created ${today} by dd new. No provider linkage yet.`,
    "",
  ].join("\n");
}

/**
 * registry.yaml with the entry appended to `repos:`, or { error }. Refuses
 * when the repo is already registered, and when `repos:` is not the last
 * top-level key (appending would then land in the wrong section).
 */
export function addToRegistry(text, { owner, name, kind, today }) {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => /^repos:\s*$/.test(l));
  if (at < 0) return { error: "registry.yaml has no top-level repos: list" };
  if (lines.slice(at + 1).some((l) => /^[^\s#-]/.test(l))) return { error: "repos: is not the last top-level key in registry.yaml; add the entry by hand" };
  const remote = `github.com/${owner}/${name}`.toLowerCase();
  if (lines.some((l) => l.trim().toLowerCase() === `- remote: ${remote}`)) return { error: `${owner}/${name} is already in registry.yaml` };
  return { text: `${text.replace(/\n*$/, "\n")}${registryEntry({ owner, name, kind, today })}` };
}

/**
 * A new repo has no budget.yml rows yet (they land in dd-ci-standards, not in the new repo), so the starter would
 * warn CI-035 on its first day. These are the rows its own workflows would be given: a default price until a month
 * of runs is measured, and the long jobs recorded as pull request jobs (CI-037). `dd new` prints them as YAML for
 * budget.yml, so the register gains the repo in the same sitting.
 */
export function starterBudgetRows(view) {
  return view.workflows.flatMap((w) => {
    const events = costedEvents(w.text);
    if (!events.length) return [];
    const prEvents = events.filter((e) => ["pull_request", "pull_request_target"].includes(e));
    const long = new Map();
    for (const p of prEvents.length ? placedJobs(view, w, prEvents) : []) {
      const t = /^ {4}timeout-minutes:[ \t]*(\d+)/m.exec(p.job.block);
      if (!p.offPullRequest && t && Number(t[1]) > LONG_JOB_MINUTES) long.set(p.via ? p.via.split(" / ")[0] : p.job.name, Number(t[1]));
    }
    return [{
      workflow: workflowFile(w),
      events,
      runner_class: "hosted-linux",
      per_run_usd: 0.05,
      runs_a_month: 60,
      owner: "DD Framework",
      reason: "starter default (about 8 minutes a run, 60 runs a month) until a month of real runs is measured",
      ...(long.size ? { pr_exempt_jobs: [...long.keys()], pr_exempt_reason: `starter checks; timeout-minutes is a cap (${[...long].map(([j, c]) => `${j} ${c}`).join(", ")}), not a run time` } : {}),
    }];
  });
}

/** Those rows as the YAML to paste under the repo in budget.yml. */
export function starterBudgetYaml(name, rows) {
  const q = (s) => `"${String(s).replace(/"/g, "'")}"`;
  const lines = [`  ${name}:`, "    github_actions_crons: []", "    vercel_crons: []", "    ceiling_usd: 15", "    workflows:"];
  for (const r of rows) {
    lines.push(`      - workflow: ${r.workflow}`, `        events: ${q(r.events.join(", "))}`, `        runner_class: ${r.runner_class}`, `        per_run_usd: ${r.per_run_usd}`, `        runs_a_month: ${r.runs_a_month}`, `        owner: ${q(r.owner)}`, `        reason: ${q(r.reason)}`);
    if (r.pr_exempt_jobs) lines.push(`        pr_exempt_jobs: ${q(r.pr_exempt_jobs.join(", "))}`, `        pr_exempt_reason: ${q(r.pr_exempt_reason)}`);
  }
  return lines.join("\n");
}

/** dd doctor's verdict on a new repo: clean means nothing failing, warning or exempt. */
export function cleanVerdict(result) {
  const counted = result.findings.filter((f) => f.level !== "report");
  return { clean: counted.length === 0 && result.exempted.length === 0, counted, exempted: result.exempted };
}

export const PR_BODY = (plan) => `Registers \`${plan.repo}\`, created by \`dd new\` (Doman-Digital/dd-ci-standards).

- kind: \`${plan.kind}\`, scope: \`in\`
- ${plan.visibility}, ${plan.framework === "next" ? "Next.js" : "Astro"} starter from @domandigital/create-site, adopted, \`dd doctor\` clean at creation

Until this merges the estate sweep reports the repo as REG-001 (not in the register).
`;
