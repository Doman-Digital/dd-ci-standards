// The checks behind rules.json. Each takes a repo view (lib/view.mjs) and a
// context, and returns findings { rule, file, line?, message }. Whether a
// finding warns, fails or is exempt is decided in lib/engine.mjs, not here.
//
// Line-scanning on purpose, as before: these are structural shape checks on
// workflow YAML, not semantic ones, and the repo has no dependencies.

import { readFileSync } from "node:fs";
import { doc001, doc002, doc003, doc004 } from "./registers.mjs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { compareCatalogue } from "./craft.mjs";
import { LABEL_PATH, SITE_TOOL, labelProblems, siteLabel } from "./site-start.mjs";

const POLICY_CALL = "dd-ci-standards/.github/workflows/policy.yml";
/**
 * The org ruleset that runs the policy check with no caller in the repo (DOM-1084), as
 * dd-repo-registry org-rulesets.yaml defines it: on every private repo of the org, minus kinds
 * outside the framework, repos the registry leaves out and repos repo-settings.yaml skips.
 * Public repos and repos on other accounts (client repos) are never covered and keep a caller.
 * The registry's test/org-rulesets.test.mjs pins these fields, so a ruleset that moves the file
 * or changes who it covers fails there before REG-003 and REG-009 read it wrong (DOM-17635).
 */
export const POLICY_RULESET = Object.freeze({
  name: "dd-policy-required",
  org: "Doman-Digital",
  repo: "Doman-Digital/dd-ci-standards",
  path: ".github/workflows/policy.yml",
  ref: "refs/tags/v1",
  excludeVisibility: Object.freeze(["public"]),
  // The pull request's issue reference (LIN-001, LIN-002) in a job of its own, run by an org ruleset
  // with the pull-requests read the policy check cannot ask for (a called workflow cannot exceed its
  // caller's permissions). Where a ruleset runs it, the policy check's ruleset run leaves those
  // rules to it (bin/dd.mjs issueRefElsewhere).
  issueRefPath: ".github/workflows/issue-ref.yml",
  issueRefRules: Object.freeze(["LIN-001", "LIN-002"]),
});
/** dd-ci-standards' own issue-ref.yml, the file dd-issue-ref-required runs (REG-007). Empty when unreadable. */
const ISSUE_REF_WORKFLOW = (() => {
  try {
    return readFileSync(new URL(`../${POLICY_RULESET.issueRefPath}`, import.meta.url), "utf8");
  } catch {
    return "";
  }
})();
const callsPolicy = (view) => view.workflows.some((w) => w.text.includes(POLICY_CALL));
/**
 * Whether dd-policy-required runs the policy check on this repo's pull requests. The branch's
 * live rules decide when they could be read (view.orgPolicy, lib/view-github.mjs branchRules):
 * they also see a repo the registry leaves out, and a ruleset still at evaluate, which blocks
 * nothing. Otherwise it is worked out the way org-rulesets.yaml applies it: a repo of the org that
 * is not public (kinds outside the framework are not checked at all, lib/engine.mjs).
 */
export function orgPolicyRuns(view, ctx) {
  if (typeof view.orgPolicy === "boolean") return view.orgPolicy;
  const full = ctx.repo || ctx.meta?.full_name || "";
  const owner = (full.split("/")[0] || ctx.meta?.owner?.login || "").toLowerCase();
  return owner === POLICY_RULESET.org.toLowerCase() && Boolean(ctx.visibility) && !POLICY_RULESET.excludeVisibility.includes(ctx.visibility);
}
// A line that runs a secret scanner. gitleaks counts only when it is told to scan (a subcommand, or its
// action): a repo that downloads the binary to test a hook against it (dd-claude-kit's git-hooks.yml, DOM-1264)
// is not running a scan of its own.
const SCANNER_RUN = /\b(?:trufflehog|semgrep)\b|\bgitleaks-action\b|\bgitleaks(?:\s+-{1,2}\S+)*\s+(?:detect|git|dir|protect|stdin)\b/i;
// The estate sweep: the one place that scans every default branch for
// secrets (new commits daily, all history weekly), so CI-015 lets it be.
const ESTATE_SCANNER = "doman-digital/dd-repo-registry";
/** A house workflow or action (Doman-Digital's, or the second house owner's repos): [, path, ref]. FW-004, CI-032. */
export const HOUSE_USES = /^\s*(?:-\s*)?uses:\s*["']?((?:Doman-Digital|Megameehunnah)\/[^@\s"']+)@([^\s"'#]+)/i;

/** A house pin to a full commit SHA in one line: { repo: "owner/name", sha, key }, or null (CI-032, lib/pins.mjs). */
export function shaPinOf(line) {
  const m = line.match(HOUSE_USES);
  if (!m || !/^[0-9a-f]{40}$/i.test(m[2])) return null;
  const repo = m[1].split("/").slice(0, 2).join("/");
  const sha = m[2].toLowerCase();
  return { repo, sha, key: `${repo}@${sha}` };
}
/** Workflows and the repo's own composite actions: the text the leftover rules read. */
const workflowText = (view) => [...view.workflows, ...(view.actions ?? [])];
const HOSTED = /\b(ubuntu|windows|macos)-[\w.]+/;
const SELF_HOSTED = /self-hosted|\bdd-ci\b|CI_RUNNER/;

// Runner choice (CI-022, DOM-834). The rulebook decides which pool a job runs
// on, from the job's own timeout, so no repo picks a runner. A job that says
// it is done within LIGHT_MAX_TIMEOUT minutes runs on the light pool
// (dd-ci-light, 2 vCPU / 3 GiB); every other job on the standard one. Both
// expressions fall back the same way: an unset variable leaves the job where
// it ran before, and a public repo never sees the private variables (CI-002).
export const LIGHT_MAX_TIMEOUT = 5;
export const LIGHT_RUNS_ON = "${{ vars.CI_RUNNER_LIGHT || vars.CI_RUNNER || 'ubuntu-latest' }}";
// The light line with the merge queue's lane in front (DOM-18837): a merge_group run reads CI_RUNNER_QUEUE, the
// lane the founder approved for the queue's light jobs (dd-repo-registry ci-runner-valve.yaml, 29 November 2026), and
// every other event reads the light line unchanged. dd-relay's ci.yml puts the same prefix on CI_RUNNER.
export const LIGHT_QUEUE_RUNS_ON = "${{ github.event_name == 'merge_group' && vars.CI_RUNNER_QUEUE || vars.CI_RUNNER_LIGHT || vars.CI_RUNNER || 'ubuntu-latest' }}";
export const STANDARD_RUNS_ON = "${{ vars.CI_RUNNER || 'ubuntu-latest' }}";
export const DEPLOY_RUNS_ON = "${{ vars.CI_RUNNER_DEPLOY || vars.CI_RUNNER || 'ubuntu-latest' }}";
const DEPLOY_POOL = /CI_RUNNER_DEPLOY|\bdd-ci-deploy\b/;
// The scheduled lane (CI-047, DOM-18274): a job a timer starts, which nobody is waiting at, so it must not queue behind pull
// request CI on the standard pool. dd-repo-registry's runner valve sets CI_RUNNER_SCHEDULED: GitHub-hosted until 90% of the
// month's allowance, then dd-ci-light.
export const SCHEDULED_RUNS_ON = "${{ vars.CI_RUNNER_SCHEDULED || vars.CI_RUNNER || 'ubuntu-latest' }}";
const SCHEDULED_VAR = /CI_RUNNER_SCHEDULED/;
/** Events that make a workflow CI (someone waits for it), not a timer job. */
const CI_EVENTS = ["pull_request", "pull_request_target", "push", "merge_group", "workflow_run"];

/**
 * A deploy job (CI-029): its key or name says deploy, it is not a dry run or a preview, and its workflow does not
 * run on pull requests. Deploys run on their own slot so they never wait behind pull request CI (DOM-834).
 */
export function isDeploy(job, workflowText) {
  const name = `${job.name} ${(/^ {4}name:[ \t]*(.+)$/m.exec(job.block) || [])[1] || ""}`;
  if (!/deploy/i.test(name) || /dry[-_ ]?run|preview/i.test(name)) return false;
  return !triggers(workflowText).some((t) => t.startsWith("pull_request"));
}
const LIGHT = /CI_RUNNER_LIGHT|\bdd-ci-light\b/;

// GitHub's included minutes (CI-028, DOM-1079). The Enterprise plan includes
// 50,000 GitHub-hosted minutes a month on a $0 budget. A job registered in
// hosted-jobs.json runs there through the organisation variable
// CI_RUNNER_HOSTED, which a timer on dd-work-01 (dd-ci-hosted-valve) points
// back at dd-ci-ephemeral before the allowance runs out. Every other job stays
// on the organisation's own runners.
export const HOSTED_RUNS_ON = "${{ vars.CI_RUNNER_HOSTED || vars.CI_RUNNER || 'ubuntu-latest' }}";
const HOSTED_VAR = /CI_RUNNER_HOSTED/;
const sameExpr = (a, b) => a.replace(/\s+/g, "").replace(/"/g, "'") === b.replace(/\s+/g, "").replace(/"/g, "'");

/**
 * Which pool the rulebook puts a job on: "light", "standard", or null when
 * the job does not choose one (a reusable-workflow call runs on the called
 * workflow's runners).
 */
export function runnerPool(job) {
  if (job.reusable) return { pool: null };
  if (/^ {4}(services|container):/m.test(job.block)) return { pool: "standard", why: "it starts service containers, which need the standard VM's memory" };
  const t = /^ {4}timeout-minutes:[ \t]*(\S+)/m.exec(job.block);
  if (!t || !/^\d+$/.test(t[1])) return { pool: "standard", why: "its timeout-minutes is not a plain number of minutes" };
  const minutes = Number(t[1]);
  return minutes <= LIGHT_MAX_TIMEOUT
    ? { pool: "light", minutes }
    : { pool: "standard", minutes, why: `its timeout-minutes is ${minutes}, more than ${LIGHT_MAX_TIMEOUT}` };
}

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/** Job blocks under `jobs:` (2-space indented headers). */
/**
 * Which workflows produce a status check, as GitHub names it: a job's id or
 * name:, with a matrix leg in brackets, or "<caller job> / <called job>" for a
 * reusable workflow. Returns check name => [workflow] (REG-007, REG-008).
 */
export function checkProducers(workflows) {
  const produced = new Map();
  const callers = new Map();
  const add = (map, n, w) => map.set(n, [...new Set([...(map.get(n) ?? []), w])]);
  for (const w of workflows) {
    for (const j of jobBlocks(w.text)) {
      const named = /^ {4}name:\s*["']?([^"'\n#$]+?)["']?\s*(?:#.*)?$/m.exec(j.block)?.[1];
      // A name chosen by an expression (`${{ cond && 'A' || 'B' }}`) can be any of its quoted strings.
      const expr = /^ {4}name:\s*["']?\$\{\{(.*)\}\}["']?\s*$/m.exec(j.block)?.[1];
      const picks = expr ? [...expr.matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];
      for (const n of [j.name, named, ...picks].filter(Boolean)) add(j.reusable ? callers : produced, n.trim(), w);
    }
  }
  return (ctxName) => {
    if (produced.has(ctxName)) return produced.get(ctxName);
    const base = ctxName.replace(/ \([^)]*\)$/, "");
    if (produced.has(base)) return produced.get(base);
    const slash = base.indexOf(" / ");
    return (slash > 0 && callers.get(base.slice(0, slash))) || [];
  };
}

/** Does a workflow's on: name this event (block, list or single form)? Comments do not count. */
export function triggersOn(text, event) {
  const head = text.split(/^jobs:\s*$/m)[0].split("\n").map((l) => l.replace(/(^|\s)#.*$/, "")).join("\n");
  const on = /^(?:on|"on"|'on'):(.*(?:\n(?:[ \t]+.*|\s*))*)/m.exec(head)?.[1] ?? "";
  return new RegExp(`(^|[\\s\\[,])${event}\\b`).test(on);
}

export function jobBlocks(text) {
  const jobsMatch = /^jobs:\s*\n/m.exec(text);
  if (!jobsMatch) return [];
  const bodyStart = jobsMatch.index + jobsMatch[0].length;
  const body = text.slice(bodyStart);
  const headers = [...body.matchAll(/^  ([^\s#][^:]*):\s*$/gm)];
  return headers.map((h, i) => {
    const start = h.index;
    const end = i + 1 < headers.length ? headers[i + 1].index : body.length;
    const block = body.slice(start, end);
    const runsOn = /^ {4}runs-on:[ \t]*(.*)$/m.exec(block);
    let runsOnValue = runsOn ? runsOn[1].trim() : null;
    if (runsOn && runsOnValue === "") {
      // list form: runs-on:\n      - self-hosted
      const after = block.slice(runsOn.index + runsOn[0].length);
      runsOnValue = [...after.matchAll(/^ {6}-\s*(.+)$/gm)].map((m) => m[1]).join(", ");
    }
    return {
      name: h[1],
      block,
      line: lineOf(text, bodyStart + start),
      runsOn: runsOnValue,
      runsOnLine: runsOn ? lineOf(text, bodyStart + start + runsOn.index) : null,
      reusable: /^ {4}uses:\s*\S/m.test(block),
    };
  });
}

/**
 * A job whose `if:` keeps it out of this repo: `if: false`, or
 * `github.repository != 'owner/<this repo>'`. policy.yml has both kinds since
 * an org ruleset runs it on pull_request (DOM-1084): in dd-ci-standards
 * itself the trigger fires but the jobs skip, so they take no runner here.
 */
export function neverRunsHere(job, ctx) {
  const cond = /^ {4}if:[ \t]*(.*)$/m.exec(job.block)?.[1] || "";
  if (/^(\$\{\{\s*)?false(\s*\}\})?\s*$/.test(cond)) return true;
  const m = /github\.repository\s*!=\s*'[^'\/]+\/([^']+)'/.exec(cond);
  return !!(m && ctx.repoName && m[1].toLowerCase() === String(ctx.repoName).toLowerCase() && !/\|\|/.test(cond));
}

/** Steps: each `- ` item with its lines, found from a line index inside it. */
function stepAround(lines, i) {
  const indentOf = (l) => l.match(/^(\s*)/)[1].length;
  let s = i;
  while (s >= 0 && !/^\s*- /.test(lines[s])) s--;
  if (s < 0) return { start: i, end: i, text: lines[i] };
  const ind = indentOf(lines[s]);
  let e = s + 1;
  while (e < lines.length) {
    const l = lines[e];
    if (l.trim() && indentOf(l) <= ind) break;
    e++;
  }
  return { start: s, end: e, text: lines.slice(s, e).join("\n") };
}

function onBlock(text) {
  const m = text.match(/^on:\s*\n([\s\S]*?)(?=\n\S|\n$)/m);
  return m ? m[1] : null;
}

function extractBranches(block, trigger) {
  const re = new RegExp(`^\\s{2}${trigger}:\\s*\\n([\\s\\S]*?)(?=\\n\\s{2}\\S|\\n\\S|$)`, "m");
  const m = block.match(re);
  if (!m) return [];
  const branchLine = m[1].match(/branches:\s*\[([^\]]*)\]/);
  if (!branchLine) return [];
  return branchLine[1].split(",").map((s) => s.trim().replace(/["']/g, "")).filter(Boolean);
}

/** Every cron under `schedule:`, however many and with comments between. */
export function scheduleCrons(text) {
  const lines = text.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s{2}schedule:\s*$/.test(lines[i])) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.trim() && !l.trim().startsWith("#") && l.match(/^(\s*)/)[1].length <= 2) break;
      const m = l.match(/cron:\s*["']([^"']+)["']/);
      if (m) out.push({ cron: m[1], line: j + 1 });
    }
  }
  return out;
}


// Files that hold real secrets by convention. Examples and templates are the
// documented exception: they carry names, not values.
const SECRET_FILE = /(^|\/)(\.env(\.[^/]+)?|\.dev\.vars(\.[^/]+)?|\.doppler-token)$/;
const EXAMPLE_FILE = /(^|[./_-])(example|sample|template|dist|defaults?)([./_-]|$)/i;
export const isSecretFile = (path) => SECRET_FILE.test(path) && !EXAMPLE_FILE.test(path.split("/").pop());

/** What SEC-005 requires a .gitignore to cover, and the block that covers it. */
const MUST_IGNORE = [".env", ".env.local", ".env.production", ".dev.vars", ".doppler-token"];
export const IGNORE_BLOCK = `# secrets: never tracked (SEC-005)
.env
.env.*
!.env.example
!.env.*.example
.dev.vars
.doppler-token
`;

/** The ignore (not negated) patterns of a .gitignore, as tests on a bare file name. */
function ignorePatterns(text) {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith("!"))
    .map((l) => l.replace(/^\*\*\//, "").replace(/^\//, ""))
    .filter((l) => !l.includes("/"))
    .map((l) => new RegExp(`^${l.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`));
}

// SEC-007: a step that deploys to Cloudflare, and a Cloudflare credential
// taken from a GitHub secret (directly, or as the fallback after `||`).
const CF_DEPLOY = /\bwrangler\s+(?:deploy|publish|versions\s+(?:upload|deploy)|pages\s+deploy)\b|\bopennextjs-cloudflare\s+(?:deploy|upload)\b|cloudflare\/wrangler-action/;
const CF_SECRET = /^\s*(?:CLOUDFLARE_API_TOKEN|CLOUDFLARE_API_KEY|CF_API_TOKEN|apiToken)\s*:\s*\$\{\{[^}]*\bsecrets\./;

// CI-012 to CI-014 and CF-001: what a workflow is triggered by, its
// concurrency blocks, and whether it deploys to production.

/** The workflow's own lines with comments removed, so a commented-out step is not a step. */
const codeLines = (text) => text.split("\n").map((l) => (/^\s*#/.test(l) ? "" : l.replace(/\s+#.*$/, "")));
// SEC-011: what runs a test, and a production config named to Doppler.
const EMAIL_TEST_RUN = /\b(?:playwright\s+test|vitest|jest|cypress\s+run|node\s+--test)\b|\b(?:pnpm|npm|yarn|bun)\s+(?:run\s+|exec\s+)?(?:test|e2e)[\w:.-]*/i;
const PROD_CONFIG = /(?:--config|-c)[ =]["']?(?:prd|prod|production)\b/;

/** Lighthouse CI configs at the repo root (lib/view.mjs ROOT_FILES), read by CI-033. */
const LHCI_CONFIGS = ["lighthouserc.json", ".lighthouserc.json", "lighthouserc.js", ".lighthouserc.js", "lighthouserc.cjs"];
/** A workflow line that runs Lighthouse on the runner (CI-033): Lighthouse CI, unlighthouse, the CLI, or installing it. */
const RUNS_LIGHTHOUSE = /\blhci\b|@lhci\/cli|treosh\/lighthouse-ci-action|\bunlighthouse\b|\bnpx\s+(?:--yes\s+|-y\s+)?lighthouse(?:@[\w.^~-]+)?(?=\s|$)|(?:^|[\s;&|"'])lighthouse\s+(?:https?:|--|\$)|\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|add)\b[^\n]*\slighthouse(?:@[\w.^~-]+)?(?=\s|$)/;

/** Trigger names under `on:` (block, list or single-word form). */
export function triggers(text) {
  const inline = text.match(/^on:\s*\[([^\]]*)\]/m) || text.match(/^on:\s*(\w+)\s*$/m);
  if (inline) return inline[1].split(",").map((s) => s.trim()).filter(Boolean);
  const block = onBlock(text) || "";
  return [...block.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]);
}

/** Does a push to the default branch (main or master) start this workflow? */
function pushesToMain(text) {
  if (!triggers(text).includes("push")) return false;
  const block = onBlock(text) || "";
  const push = block.match(/^ {2}push:[^\n]*\n((?: {4,}[^\n]*\n?|\s*\n)*)/m);
  const body = push ? push[1] : "";
  if (/^\s*branches:/m.test(body)) {
    const list = body.match(/branches:\s*\[([^\]]*)\]/)?.[1] ?? [...body.matchAll(/^\s*-\s*["']?([^"'\s]+)/gm)].map((m) => m[1]).join(",");
    return /(^|[\s,"'])(main|master|\*\*?)([\s,"']|$)/.test(list);
  }
  // tags only: a release, not a push to main. No filter or branches-ignore: main is in.
  return !/^\s*tags:/m.test(body) || /^\s*branches-ignore:/m.test(body);
}

/** Every `concurrency:` block: its group, its cancel-in-progress value, and its line. */
export function concurrencyBlocks(text) {
  const lines = codeLines(text);
  const out = [];
  lines.forEach((line, i) => {
    const m = line.match(/^(\s*)concurrency:\s*(.*)$/);
    if (!m) return;
    const indent = m[1].length;
    let group = m[2].trim();
    let cancel = null;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.trim() && l.match(/^(\s*)/)[1].length <= indent) break;
      const g = l.match(/^\s*group:\s*(.*)$/);
      if (g) group = g[1].trim();
      const c = l.match(/^\s*cancel-in-progress:\s*(.*)$/);
      if (c) cancel = c[1].trim();
    }
    out.push({ group, cancel, line: i + 1, workflowLevel: indent === 0 });
  });
  return out;
}

// A production deploy: wrangler deploy (not --dry-run), versions deploy,
// pages deploy, OpenNext's deploy (it runs wrangler deploy), the wrangler action, a Vercel --prod deploy, or the shared
// Cloudflare deploy workflow. `wrangler versions upload` is a preview.
const PROD_DEPLOY = /\bwrangler\s+(?:deploy|publish|versions\s+deploy|pages\s+deploy)\b(?![^\n]*--dry-run)|\bopennextjs-cloudflare\s+deploy\b|cloudflare\/wrangler-action|\bvercel\b[^\n]*--prod\b/;
const SHARED_DEPLOY = "dd-ci-standards/.github/workflows/cloudflare-deploy.yml";
export const deploysToProduction = (text) => codeLines(text).some((l) => PROD_DEPLOY.test(l));
const callsSharedDeploy = (text) => text.includes(SHARED_DEPLOY);

// The tip guard: a step that compares the commit about to be deployed with
// the branch tip now, and stops if a newer commit has landed.
const TIP_GUARD = /dd-ci-standards\/\.github\/actions\/deploy-tip@|ls-remote[^\n]*refs\/heads\/|repos\/\$\{\{\s*github\.repository\s*\}\}\/(?:commits|git\/ref)/;
// CI-019: the hour, minute or weekday read from the clock (shell date, JS, Python).
const WALL_CLOCK = /\bdate\b[^\n|;]*\+["']?[^\s"']*%[HkIlMuwaA]|\.get(?:UTC)?(?:Hours|Minutes|Day)\(\)|\b(?:utc)?now\(\)[^\n]*\.(?:hour|minute|weekday|isoweekday)\b/;
// CI-017: a job condition that never runs on a pull request.
const OFF_PR_JOB = /^ {4}if:[^\n]*github\.event_name\s*(?:!=\s*['"]pull_request['"]|==\s*['"](?:schedule|workflow_dispatch|push)['"])/m;
// CI-020: a dependency install.
const INSTALL = /\b(?:pnpm\s+(?:i|install)|npm\s+(?:ci|install)|bun\s+install|yarn\s+install)\b|^\s*(?:run:\s*)?yarn(?:\s+--(?:frozen-lockfile|immutable))?\s*$/;
/** A workflow's `name:`, and the workflows a workflow_run trigger waits for. */
const workflowName = (text) => text.match(/^name:\s*["']?([^"'\n]+?)["']?\s*$/m)?.[1];
function workflowRunNames(text) {
  if (!triggers(text).includes("workflow_run")) return [];
  const list = (onBlock(text) || "").match(/workflows:\s*(?:\[([^\]]*)\]|\n((?:\s*-\s*[^\n]+\n?)+))/);
  return (list?.[1] ?? list?.[2] ?? "").split(/[,\n]/).map((s) => s.trim().replace(/^-\s*/, "").replace(/^["']|["']$/g, "")).filter(Boolean);
}

// A job or step limited to the default branch.
const DEFAULT_REF_GUARD = /github\.ref\s*==\s*['"]refs\/heads\/(?:main|master)['"]|github\.ref_name\s*==\s*(?:['"](?:main|master)['"]|github\.event\.repository\.default_branch)/;

// CI-016: what only made sense on the persistent runners (eight on one
// host, one $HOME, a workspace that outlived the job). Every job now gets a
// fresh VM that is destroyed when it ends (DOM-555).
const PERSISTENT_RUNNER = [
  [/CI_PORT_OFFSET|RUNNER_NAME##/, "a port offset worked out from the runner's name"],
  [/\brunner\.name\b/, "a branch on the runner's name"],
  [/\/srv\/dd-ci-out|ci-handoff/, "a hand-off folder on the host, gone when the VM is"],
  [/setup-pnpm/, "a private pnpm folder per runner"],
  [/chown\s+-R[^\n]*(?:GITHUB_WORKSPACE|github\.workspace)|find\s+["']?\$\{?GITHUB_WORKSPACE\}?["']?[^\n]*-delete/, "a workspace clean-up for the next job, which never comes"],
];

/** name from a wrangler.jsonc/json/toml: the top-level one, which is the first. */
/** A cron string as the registry and wrangler write it: five fields, single spaces. */
export function normaliseCron(s) {
  return typeof s === "string" ? s.trim().split(/\s+/).join(" ") : "";
}

/**
 * The smallest gap in minutes between two firings of a cron, from its minute field alone (the hour, day
 * and month do not change how often it fires within an hour). A cron that fires once an hour is 60;
 * null when the string is not a five-field cron this reads.
 */
export function cronGapMinutes(schedule) {
  if (typeof schedule !== "string") return null;
  const fields = schedule.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const minutes = new Set();
  for (const part of fields[0].split(",")) {
    const m = part.match(/^(\*|\d{1,2}(?:-\d{1,2})?)(?:\/(\d{1,2}))?$/);
    if (!m) return null;
    const step = m[2] === undefined ? 1 : Number(m[2]);
    let lo;
    let hi;
    if (m[1] === "*") [lo, hi] = [0, 59];
    else if (m[1].includes("-")) [lo, hi] = m[1].split("-").map(Number);
    else [lo, hi] = [Number(m[1]), m[2] === undefined ? Number(m[1]) : 59];
    if (step < 1 || hi > 59 || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) minutes.add(v);
  }
  const sorted = [...minutes].sort((a, b) => a - b);
  if (sorted.length < 2) return 60;
  let gap = 60 - sorted[sorted.length - 1] + sorted[0];
  for (let i = 1; i < sorted.length; i++) gap = Math.min(gap, sorted[i] - sorted[i - 1]);
  return gap;
}

/** The cron strings a wrangler file schedules: "crons" in wrangler.jsonc, crons = [...] in wrangler.toml. */
export function wranglerCrons(path, text) {
  const pattern = /\.toml$/.test(path) ? /\bcrons\s*=\s*\[([^\]]*)\]/g : /"crons"\s*:\s*\[([^\]]*)\]/g;
  return [...text.matchAll(pattern)].flatMap((m) => [...m[1].matchAll(/["']([^"']+)["']/g)].map((q) => q[1].trim()));
}

/**
 * The names a config gives its Workers inside `env.<x>` blocks. In wrangler.jsonc every "name" after
 * the "env" key (a binding's "name" is read too, so a caller keeps only names it can match to a
 * register row); in wrangler.toml the name under each [env.<x>] table.
 */
export function wranglerEnvNames(path, text) {
  if (/\.toml$/.test(path)) return [...text.matchAll(/^\[env\.[^\]]+\]([^[]*)/gm)].map((m) => m[1].match(/^name\s*=\s*["']([^"']+)["']/m)?.[1]).filter(Boolean);
  const at = text.search(/"env"\s*:/);
  return at < 0 ? [] : [...text.slice(at).matchAll(/"name"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
}

/** A JSON-with-comments file as an object: comments and trailing commas go, text inside quotes stays. Throws when it is not one. */
export function parseJsonc(text) {
  const bare = text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : " "));
  return JSON.parse(bare.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (m) => (m[0] === '"' ? m : "")));
}

/** Does this Worker config serve an OpenNext build (.open-next)? A comment that names the folder does not count. */
export function servesOpenNext(path, text) {
  if (!text.includes(".open-next")) return false;
  if (/\.toml$/.test(path)) return text.split("\n").some((l) => l.replace(/#.*/, "").includes(".open-next"));
  try {
    return JSON.stringify(parseJsonc(text)).includes(".open-next");
  } catch {
    return true; // it names the build and cannot be read, so CF-004 says so
  }
}

/**
 * Where a Worker config lets Wrangler send source maps to Cloudflare. Wrangler sends them unless
 * upload_source_maps is exactly false, and an env.<x> block inherits the top level unless it sets its own.
 */
export function sourceMapGaps(path, text) {
  let top;
  let envs;
  if (/\.toml$/.test(path)) {
    const [head, ...tables] = text.replace(/#.*$/gm, "").split(/^(?=\s*\[)/m);
    const value = (block) => block.match(/^\s*upload_source_maps\s*=\s*(\S+)/m)?.[1];
    top = value(head) === "false" ? false : value(head);
    envs = tables.flatMap((t) => {
      const name = t.match(/^\s*\[env\.([^\].]+)\]/)?.[1];
      const own = name && value(t);
      return own ? [[name, own === "false" ? false : own]] : [];
    });
  } else {
    let config;
    try {
      config = parseJsonc(text);
    } catch {
      return ["the file could not be read as JSON"];
    }
    top = config.upload_source_maps;
    envs = Object.entries(config.env ?? {}).flatMap(([name, block]) => (block && "upload_source_maps" in block ? [[name, block.upload_source_maps]] : []));
  }
  const gaps = [];
  if (top !== false) gaps.push(top === undefined ? "upload_source_maps is missing at the top level" : `upload_source_maps is ${top} at the top level`);
  for (const [name, own] of envs) if (own !== false) gaps.push(`env.${name} sets upload_source_maps to ${own}`);
  return gaps;
}

/** The deploy flag that turns the upload back on, whatever the config says. */
const SOURCE_MAP_FLAG = /--upload-source-maps\b(?!\s*=?\s*false)/;

/**
 * The lines (from 1) where a file passes the flag to a real deploy. A shell command is read whole, across lines that end
 * in a backslash; in a script that builds the command as a list, --dry-run within six lines makes it a dry run.
 */
export function sourceMapFlagLines(path, text) {
  const script = /\.[cm]?[jt]sx?$/.test(path);
  const lines = text.split("\n").map((l) => (script ? l.replace(/^\s*(?:\/\/|\/?\*).*/, "") : l.replace(/(^|\s)#.*/, "$1")));
  return lines.flatMap((l, n) => {
    if (!SOURCE_MAP_FLAG.test(l)) return [];
    let from = script ? Math.max(0, n - 6) : n;
    let to = script ? n + 6 : n;
    if (!script) {
      while (from > 0 && /\\\s*$/.test(lines[from - 1])) from--;
      while (/\\\s*$/.test(lines[to] ?? "")) to++;
    }
    return lines.slice(from, to + 1).join("\n").includes("--dry-run") ? [] : [n + 1];
  });
}

export function wranglerName(path, text) {
  if (/\.toml$/.test(path)) return text.match(/^name\s*=\s*["']([^"']+)["']/m)?.[1] ?? null;
  return text.match(/"name"\s*:\s*"([^"]+)"/)?.[1] ?? null;
}

/**
 * How the public inventories name a repo, a Worker or a Doppler identity: the sha256 of its
 * lower-case text, in hex. This repo is public and is read at run time by client repos that cannot
 * read a private one, so deploys.json and doppler-identities.json here are a projection that
 * dd-repo-registry generates from its private tables (bin/inventory.mjs there): only the fields
 * CF-001 and SEC-009 read, with these three hashed (DOM-1643). A rule hashes the value it already
 * has and compares; it never prints a registered value.
 */
export const inventoryHash = (value) => createHash("sha256").update(String(value).toLowerCase()).digest("hex");

/** deploys.json beside this file's repo: the projection of every Worker and its one deploy path. */
const DEPLOYS = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../deploys.json", import.meta.url), "utf8"));
  } catch {
    return null;
  }
})();

/** doppler-identities.json beside this file's repo: the projection of each repo's Doppler identity (SEC-009). */
const DOPPLER_IDENTITIES = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../doppler-identities.json", import.meta.url), "utf8"));
  } catch {
    return null;
  }
})();

/**
 * public-names.json beside this file's repo: the names no public org repo may carry (SEC-010), as
 * salted sha256 hashes only. dd-repo-registry keeps the plain list (public-names.yaml) and writes
 * this file with `node bin/public-names.mjs --write <this checkout>`; its sweep reports drift
 * (PUB-003). The list cannot be plain here: this repo is public, and the check has to run on pull
 * requests from forks, which get no secret (DOM-1643).
 */
const PUBLIC_NAMES = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../public-names.json", import.meta.url), "utf8"));
  } catch {
    return null;
  }
})();

/** Words dropped before pairing, so "A and B" pairs as "a b" and "ab". */
const NAME_DROPPED = new Set(["and", "the"]);

/**
 * The forms of one line that SEC-010 hashes, the recipe in public-names.json and in dd-repo-registry
 * bin/public-names.mjs lineForms(): each word, and each adjacent pair of kept words spaced and run
 * together; read once with apostrophes dropped and once with a possessive's "s" dropped.
 */
export function nameFormsOfLine(line) {
  const forms = new Set();
  for (const text of [line, String(line).replace(/['\u2019]s\b/gi, "")]) {
    const words = String(text)
      .toLowerCase()
      .replace(/['\u2019]/g, "")
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
    const kept = words.filter((w) => !NAME_DROPPED.has(w));
    for (const w of words) forms.add(w);
    for (let i = 0; i + 1 < kept.length; i++) forms.add(`${kept[i]} ${kept[i + 1]}`).add(`${kept[i]}${kept[i + 1]}`);
  }
  return [...forms];
}

export const nameHash = (salt, form) => createHash("sha256").update(`${salt}:${form}`).digest("hex");

/** Added lines in a unified diff (--unified=0): [{ file, line, text }], plus each added path as { file, line: null, text: path }. */
export function addedLinesOf(diff) {
  const out = [];
  let file = null;
  let line = 0;
  for (const raw of String(diff).split("\n")) {
    if (raw.startsWith("+++ ")) {
      file = raw === "+++ /dev/null" ? null : raw.slice(4).replace(/^b\//, "");
      if (file) out.push({ file, line: null, text: file });
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (file && raw.startsWith("+")) out.push({ file, line: line++, text: raw.slice(1) });
  }
  return out;
}

/**
 * What a pull request adds (SEC-010): its title and description, each commit's message, and the lines
 * and paths of its diff, from the checkout (policy.yml fetches all history without blobs; git fetches
 * the blobs it reads). null outside a pull request run.
 */
export function pullRequestAdditions(ctx, git = (args) => execFileSync("git", ["-C", ctx.dir, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })) {
  const pr = ctx.pr;
  if (!pr?.base || !pr?.head || !ctx.dir) return null;
  const out = [];
  `${pr.title || ""}\n${pr.body || ""}`.split("\n").forEach((text, i) => out.push({ file: "(pull request)", line: i + 1, text }));
  for (const c of git(["log", "--format=%h%x00%B%x01", `${pr.base}..${pr.head}`]).split("\x01")) {
    const [sha, message] = c.replace(/^\n/, "").split("\0");
    if (sha) String(message ?? "").split("\n").forEach((text, i) => out.push({ file: `(commit ${sha} message)`, line: i + 1, text }));
  }
  out.push(...addedLinesOf(git(["diff", "--no-color", "--no-ext-diff", "--no-renames", "--unified=0", `${pr.base}...${pr.head}`])));
  return out;
}

/** storage-drift.json beside this file's repo: the names CI-045 keeps out of scripts, and its allow list. */
const STORAGE_DRIFT = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../storage-drift.json", import.meta.url), "utf8"));
  } catch {
    return null;
  }
})();

/** What lib/view.mjs asks git to find before it reads any file for CI-045: the names and the retired prefixes. */
export const storageGrepTerms = (cfg = STORAGE_DRIFT) => [...(cfg?.names ?? []), ...(cfg?.retired_prefixes ?? [])];

/** A file CI-045 reads as a script: a script extension, or a shebang line. Data (markdown, JSON, YAML) is not a script. */
const SCRIPT_EXT = /\.(?:sh|bash|zsh|py|mjs|cjs|js|ts|tsx|rb)$/;
export const isScriptFile = (path, text) => SCRIPT_EXT.test(path) || /^#!/.test(text ?? "");
/** Tests and fixtures are exempt from CI-045: they spell the names out to prove the real code does not. */
export const EXEMPT_PATH = /(^|\/)(?:tests?|__tests__|__fixtures__|fixtures?)\/|(^|\/)test_[^/]*$|_test\.[^/]*$|\.(?:test|spec)\.[^/]*$/;
/** A line that is only a comment, in the script languages above. */
const COMMENT_LINE = /^\s*(?:#(?!!)|\/\/|\/\*|\*(?:\s|$)|--\s)/;

/** The spellings CI-045 reads as "this script names the home of the capsule or the metrics" (names from storage-drift.json). */
export function storageNamePattern(cfg = STORAGE_DRIFT) {
  const names = (cfg?.names ?? []).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!names.length) return null;
  const home = "(?:~|\\$\\{?[A-Za-z_]*HOME[A-Za-z_]*\\}?)\\/";
  const parts = [
    `${home}(?:${names.join("|")})(?![\\w-])`, // a home-relative path: ~/<name>, $HOME/<name>
    // The exact quoted string as a path part, joined onto home with a slash or a comma (home / "<name>", join(home, "<name>")),
    // never as a value in a table of job names ("client-metrics": "<name>"), which is a job id, not a folder.
    `(?:\\/|,)\\s*["'\`](?:${names.join("|")})["'\`]`,
  ];
  // The capsule's folder is the bucket's name too, so it is also caught as a remote path or a bare word. The metrics
  // folder's name doubles as a job name (dd-client-metrics.problems, user agents), so it is read only in the forms above.
  const bucket = (cfg.names ?? []).find((n) => /capsule/.test(n));
  if (bucket) parts.push(`(?<![\\w.-])${bucket.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`);
  for (const p of cfg.retired_prefixes ?? []) parts.push(`(?:^|[\\s"'/:=])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\/|["'])`);
  return new RegExp(parts.join("|"));
}

/** retired-brand.json beside this file's repo: the Doman Digital house-brand values BRAND-001 keeps out of house repos. */
const RETIRED_BRAND = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../retired-brand.json", import.meta.url), "utf8"));
  } catch {
    return null;
  }
})();

/** Prose: BRAND-001 reads colours, files and addresses in it, never face names (prose names a client's face or an AI tell). */
const PROSE_FILE = /\.(?:md|mdx|markdown|txt)$/i;
/** A line that is only an HTML comment, for prose and markup. */
const HTML_COMMENT_LINE = /^\s*<!--/;

/**
 * Every matcher BRAND-001 runs, from retired-brand.json. A colour matches as #rrggbb (or #rrggbbaa, any case) and as
 * rgb()/rgba() with the same three channels; a face, a file and an address match their pattern. Each pattern is also
 * valid POSIX ERE, so lib/view.mjs can hand the same list to git grep before any file is read.
 */
export function brandMatchers(cfg = RETIRED_BRAND) {
  if (!cfg) return [];
  const out = [];
  for (const g of cfg.generations ?? []) {
    for (const [hex, use] of Object.entries(g.colours ?? {})) {
      const h = hex.replace(/^#/, "").toLowerCase();
      const [r, gr, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
      const rgb = `rgba?\\(\\s*${r}\\s*[,\\s]\\s*${gr}\\s*[,\\s]\\s*${b}(?![0-9])`;
      out.push({ kind: "colour", value: `#${h}`, generation: g, use, re: new RegExp(`#${h}(?:[0-9a-f]{2})?(?![0-9a-f])|${rgb}`, "i"), grep: [`#${h}`, `rgba?\\([[:space:]]*${r}[[:space:],]+${gr}[[:space:],]+${b}([^0-9]|$)`] });
    }
    for (const [name, f] of Object.entries(g.faces ?? {})) {
      out.push({ kind: "face", value: name, generation: g, use: f.use, re: new RegExp(`(?<![\\w-])(?:${f.pattern})`, "i"), grep: [f.pattern] });
    }
    for (const prefix of g.files ?? []) out.push({ kind: "file", value: prefix, generation: g, use: "the sheet's own faces and assets" });
  }
  for (const a of cfg.addresses ?? []) out.push({ kind: "address", value: a.pattern, generation: { name: "an address", retired: "", evidence: a.why }, use: a.use, re: new RegExp(a.pattern, "i"), grep: [a.pattern] });
  return out;
}

/** What lib/view.mjs asks git to find (extended regular expressions, case-insensitive) before it reads any file for BRAND-001. */
export const brandGrepTerms = (cfg = RETIRED_BRAND) => brandMatchers(cfg).flatMap((m) => m.grep ?? []);

/** Is this path history (docs/archive/, docs/trackers/, a changelog, a research/ folder, a dated record), which records what was true then? */
export function brandHistoryPath(path, cfg = RETIRED_BRAND) {
  // A dated record (a prose or table file whose name starts YYYY-MM-DD) says what was true on its date.
  if (/(^|\/)[^/]*\d{4}-\d{2}-\d{2}[^/]*\.(?:md|mdx|txt|csv)$/i.test(path)) return true;
  return (cfg?.history ?? []).some((h) => (h.endsWith("/") ? new RegExp(`(^|/)${h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(path) : path === h || path.endsWith(`/${h}`)));
}

/** Is this path on retired-brand.json's allow list for this repo (a file, or a folder ending "/", minus its except list)? */
export function brandAllowed(path, repoName, cfg = RETIRED_BRAND) {
  return (cfg?.allow ?? []).some(
    (a) => (!a.repo || a.repo === repoName) && (a.path === path || (a.path.endsWith("/") && path.startsWith(a.path))) && !(a.except ?? []).some((e) => path === e || (e.endsWith("/") && path.startsWith(e))),
  );
}

/** hosted-jobs.json beside this file's repo: the jobs allowed on GitHub's included minutes. */
const HOSTED_JOBS = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../hosted-jobs.json", import.meta.url), "utf8"));
  } catch {
    return null;
  }
})();

/**
 * A job hosted-jobs.json pins to a GitHub-hosted label by name (its row has
 * runs_on): the runner valve, which watches the self-hosted runners and so
 * must never queue on them, or on a variable it sets itself (DOM-1079,
 * 6 November 2026: dd-ci-01 offline for days, every PR's gate queued on it).
 * Such a row is the whole exemption: CI-001 and CI-022 leave the job alone,
 * and CI-028 holds it to that exact label.
 */
export function pinnedHosted(ctx, w, j) {
  const registry = ctx.hostedJobs ?? HOSTED_JOBS;
  const file = w.path.replace(/^\.github\/workflows\//, "");
  const row = (registry?.jobs ?? []).find((e) => e.runs_on && e.repo === ctx.repoName && e.workflow === file && e.job === j.name);
  const runsOn = j.runsOn?.replace(/\s+#.*$/, "").trim();
  return row && HOSTED.test(row.runs_on) && runsOn === row.runs_on ? row : null;
}

/** The account the self-hosted runners (dd-ci-01) are registered to. */
export const RUNNER_OWNER = "Doman-Digital";

// LIN-001 and LIN-002 read a pull request the way dd-relay does when it moves Linear on a merge.
// The three patterns are copied from dd-relay/src/github-webhook/webhook.ts (CLOSES_RE, PART_OF_RE,
// BRANCH_RE, 27 October 2026, DOM-1363); test/rules.test.mjs holds the relay's own cases, so a drift
// in either shows as a failing example. Dependency bots open branches that carry no issue by design;
// work with no issue carries the no-issue label.
export const CLOSES_RE = /\b(?:closes|closed|close|fixes|fixed|fix|resolves|resolved|resolve):?\s+((?:DOM|CRO)-\d+)\b/gi;
export const PART_OF_RE = /\bpart of:?\s+((?:DOM|CRO)-\d+)\b/gi;
export const BRANCH_RE = /(?:^|\/)((?:dom|cro)-\d+)(?=$|[-_/.])/i;
// Linear's own closing words are wider than the relay's (closing, completes). LIN-002 uses them,
// because Linear is what closes the issue.
const LINEAR_CLOSING_RE = /\b(?:clos(?:e|es|ed|ing)|fix(?:es|ed|ing)?|resolv(?:e|es|ed|ing)|complet(?:e|es|ed|ing)):?\s+((?:DOM|CRO)-\d+)\b/gi;
export const NO_ISSUE_LABEL = "no-issue";
const BOT_BRANCH = /^(?:renovate|dependabot)\//;
// LIN-001 only: the Changesets release action's Version Packages PR. It names no issue by design, and the
// action rewrites its title and body on every run. A label added after the action opens it arrives after the
// opened event, so a new Version PR stayed red until the next push to main (dd-packages, 17 November 2026).
// LIN-002 still reads it: a closing word in a quote closes an issue whoever opened the PR.
const RELEASE_BRANCH = /^changeset-release\//;

/** For each character of text: inside a fenced block, a `code` span, a "double-quoted" span or a > quote line? */
export function quotedMask(text) {
  const mask = new Array(text.length).fill(false);
  let fence = false, at = 0;
  for (const line of text.split("\n")) {
    const end = at + line.length;
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; mask.fill(true, at, end); }
    else if (fence || /^\s*>/.test(line)) mask.fill(true, at, end);
    else {
      let code = false, dq = false;
      for (let i = at; i < end; i++) {
        const c = text[i];
        if (c === "`") { code = !code; mask[i] = true; continue; }
        if (!code && (c === '"' || c === "“" || c === "”")) { dq = c === "“" ? true : c === "”" ? false : !dq; mask[i] = true; continue; }
        mask[i] = code || dq;
      }
    }
    at = end + 1;
  }
  return mask;
}

const keysOf = (re, text) => [...text.matchAll(re)].map((m) => ({ at: m.index, key: m[1].toUpperCase() }));

/**
 * What a pull request names. named: the keys the relay reads (quoted or not) plus the branch's.
 * own: the ones named outside any quote, plus the branch's. foreign: keys a closing word in a
 * quote would close although the pull request does not own them (dd-claude-kit#178, 26 October
 * 2026: it quoted another PR's closing line and Linear closed DOM-1014).
 */
export function issueKeysOf({ title = "", body = "", branch = "" }) {
  const text = `${title || ""}\n${body || ""}`;
  const mask = quotedMask(text);
  const relay = [...keysOf(CLOSES_RE, text), ...keysOf(PART_OF_RE, text)];
  const inBranch = BRANCH_RE.exec(branch || "")?.[1]?.toUpperCase();
  const named = new Set(relay.map((m) => m.key));
  const own = new Set(relay.filter((m) => !mask[m.at]).map((m) => m.key));
  if (inBranch) { named.add(inBranch); own.add(inBranch); }
  const foreign = [];
  for (const m of keysOf(LINEAR_CLOSING_RE, text)) if (mask[m.at] && !own.has(m.key) && !foreign.includes(m.key)) foreign.push(m.key);
  return { named: [...named], own: [...own], foreign };
}

const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const skipPath = (p) => /(^|\/)(node_modules|\.[^/]+)\//.test(p);

/** The packages globs of a pnpm-workspace.yaml: { include: [RegExp], exclude: [RegExp] }. */
export function workspaceGlobs(text) {
  const list = [];
  const lines = text.split("\n");
  const i = lines.findIndex((l) => /^packages\s*:/.test(l));
  if (i >= 0) {
    const inline = lines[i].replace(/^packages\s*:\s*/, "").replace(/\s+#.*$/, "");
    if (inline.startsWith("[")) list.push(...inline.replace(/^\[|\]$/g, "").split(",").map((g) => g.trim()).filter(Boolean));
    else {
      for (const l of lines.slice(i + 1)) {
        if (/^\s*(#|$)/.test(l)) continue;
        const m = l.match(/^\s+-\s*(.+?)\s*(#.*)?$/);
        if (!m) break;
        list.push(m[1]);
      }
    }
  }
  const toRe = (g) => new RegExp(`^${g.replace(/\/+$/, "").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0000/g, ".*")}$`);
  const globs = list.map((g) => g.replace(/^['"]|['"]$/g, ""));
  return {
    include: globs.filter((g) => !g.startsWith("!")).map(toRe),
    exclude: globs.filter((g) => g.startsWith("!")).map((g) => toRe(g.slice(1))),
  };
}

const isMember = (dir, { include, exclude }) => include.some((re) => re.test(dir)) && !exclude.some((re) => re.test(dir));

/** The furthest ahead a budget row's pending_until may be set (CI-036): time to merge a workflow, never a standing pass. */
const PENDING_ROW_DAYS = 14;

// The cost register (CI-035 to CI-039, DOM-17682). budget.yml `workflows:` holds one row per workflow
// that starts on an event of its own: {workflow, events, runner_class, per_run_usd, runs_a_month, owner,
// reason}, and optionally {pr_exempt_jobs, pr_exempt_reason} for a job that is allowed on every pull
// request. The rules below keep each demand cut from coming back: an unpriced workflow, a long job on
// every pull request push, a browser job on a pull request, macOS on push or pull request.
export const RUNNER_CLASSES = Object.freeze(["hosted-linux", "hosted-macos", "box"]);
/** Events that start a run for every push to a pull request branch. */
const PULL_REQUEST_EVENTS = ["pull_request", "pull_request_target"];
/** Events that run a job each time someone pushes (macOS, CI-039). */
const PUSH_EVENTS = ["push", ...PULL_REQUEST_EVENTS];
/** A job over this many minutes is too long for every pull request push (CI-037). */
export const LONG_JOB_MINUTES = 10;
export const workflowFile = (w) => w.path.replace(/^\.github\/workflows\//, "");
/** Events a workflow starts on by itself. workflow_call does not count: a called workflow is priced in its caller's row. */
export const costedEvents = (text) => triggers(text).filter((t) => t !== "workflow_call");
/** Does the register apply here? Only the organisation's own repos pay for its minutes; rows unread (a bare budget) means unjudged. */
function registerApplies(ctx) {
  if (!Array.isArray(ctx.budget?.workflows)) return false;
  const owner = ctx.meta?.owner?.login;
  return !owner || owner === RUNNER_OWNER;
}
const rowOf = (ctx, w) => ctx.budget?.workflows?.find((r) => r.workflow === workflowFile(w));
/** What is wrong with a row, as short phrases; empty when it prices its workflow. */
export function rowProblems(row) {
  const bad = [];
  if (!Array.isArray(row.events) || !row.events.length) bad.push("events");
  if (!RUNNER_CLASSES.includes(row.runner_class)) bad.push(`runner_class (one of ${RUNNER_CLASSES.join(", ")})`);
  if (!Number.isFinite(row.per_run_usd) || row.per_run_usd < 0) bad.push("per_run_usd");
  if (!Number.isInteger(row.runs_a_month) || row.runs_a_month < 0) bad.push("runs_a_month");
  if (!row.owner) bad.push("owner");
  if (!row.reason) bad.push("reason");
  return bad;
}

// Anything set to stay awake needs a dated reason (CI-042, DOM-17629). Holding a container or a runner awake bills all
// day for what is idle most of it: Meridian's keep-warm cron kept an API container running around the clock until
// 17 November 2026 (DOM-17703). The pattern list is small and exact on purpose: a rule that fires on ordinary crons
// gets switched off.
/** A switch that holds something awake, as it is written in a workflow or a Wrangler config. */
const KEEP_AWAKE = [
  { re: /\bKEEP[_-]?(?:WARM|ALIVE)\w*["']?\s*[:=]\s*["']?(?:1|true|yes|on)\b/i, what: "a keep-warm or keep-alive switch set on" },
  { re: /(?:--)?\b(?:min[_-]?instances|min_machines_running)\b["']?\s*(?:[:=]|\s)\s*["']?[1-9]\d*\b/i, what: "a minimum instance count above zero" },
];
/** A cron more often than this many minutes holds a runner or a Worker awake all day. */
export const AWAKE_CRON_MINUTES = 30;
const DATED = /\b20\d\d-\d\d-\d\d\b/;
/** The comment on a line: after a # (YAML, TOML) or a spaced // (JSONC); "" when there is none. */
const commentOf = (line) => /(?:^|\s)(?:#|\/\/)\s?(.*)$/.exec(line)?.[1] ?? "";
const codeOf = (line) => line.replace(/(?:^|\s)(?:#|\/\/)\s.*$/, "").replace(/(?:^|\s)#$/, "");
const isCommentLine = (line) => /^\s*(?:#|\/\/)/.test(line);
/** Does this line carry a dated reason in its comment, or the comment line above it? A date and a few words. */
export function datedReason(lines, i) {
  const ok = (c) => DATED.test(c) && c.replace(DATED, "").replace(/[\s\W_]+/g, " ").trim().length >= 8;
  return ok(commentOf(lines[i])) || (i > 0 && isCommentLine(lines[i - 1]) && ok(commentOf(lines[i - 1])));
}
const AWAKE_FIX = "Add a dated reason on the same line or the line above: # YYYY-MM-DD <issue>: <why it must stay awake>. Without one, take it out.";

// The founder's always-on ban (CI-044, founder rule of 17 November 2026): a container, or any service billed while idle, is kept
// awake only with a recorded founder approval that states the date and the monthly cost he was told. The approval is one comment,
// on the line or the line above, in this fixed form:
//   # founder-approved YYYY-MM-DD cost GBP <amount>/month: <reason>
// and the same approval is a row of dd-repo-registry costs.yaml (always_on), which that repo projects into always-on.json here.
export const APPROVAL = /founder-approved\s+(\d{4}-\d{2}-\d{2})\s+cost\s+GBP\s*(\d+(?:\.\d{1,2})?)\s*\/\s*month\s*:\s*(\S.{7,})/;
/** The approval written on a line's comment, or on the comment line above it: { date, gbp, reason }, or null. */
export function approvalAt(lines, i) {
  const read = (l) => {
    const m = APPROVAL.exec(commentOf(l));
    return m ? { date: m[1], gbp: Number(m[2]), reason: m[3].trim() } : null;
  };
  return read(lines[i]) || (i > 0 && isCommentLine(lines[i - 1]) ? read(lines[i - 1]) : null);
}
/** always-on.json beside this file's repo: the approvals dd-repo-registry costs.yaml records, projected as hashes (approvalKey): { approvals: ["<sha256>"] }. */
const ALWAYS_ON = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../always-on.json", import.meta.url), "utf8"));
  } catch {
    return null;
  }
})();
/**
 * One approval as the register projects it: the sha256 of "<repo name>|<file>|<date>|<pounds a month to two decimals>", lower-cased,
 * because this repo is public and neither a private repo's name nor what it costs may appear here in plain (as deploys.json).
 * dd-repo-registry bin/inventory.mjs writes the same key from costs.yaml always_on.
 */
export const approvalKey = (repoName, file, date, gbp) => inventoryHash(`${String(repoName).split("/").pop()}|${file}|${date}|${Number(gbp).toFixed(2)}`);
const registered = (ctx, path, a) => (ctx.alwaysOn ?? ALWAYS_ON?.approvals ?? []).includes(approvalKey(ctx.repoName || "", path, a.date, a.gbp));
const BAN_FIX = "Founder rule of 17 November 2026: a container, or any service billed while idle, is kept awake only with a recorded founder approval that states the date and the monthly cost he was told. Write it on this line or the line above as `# founder-approved YYYY-MM-DD cost GBP <amount>/month: <reason>`, with the same approval in dd-repo-registry costs.yaml (always_on). If you found this and were not asked to change it, report it; do not turn anything off.";

// CI-049: the library's own stop is a request a container can ignore, and its idle clock restarts, so each container class
// must force the stop itself, from a saved time.
export const CONTAINER_CLASS = /\bclass\s+[A-Za-z_$][\w$]*\s+extends\s+(?:[A-Za-z_$][\w$]*\.)?Container\b/;
/** Source with its comments taken out, so a rule written in a comment does not pass for code. */
const withoutComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|\s)\/\/[^\n]*/g, "$1");
/** The body of the method `name` in `code`, or null when it is not defined there. */
function methodBody(code, name) {
  const m = new RegExp(`\\basync\\s+${name}\\s*\\([^)]*\\)[^{;]*\\{`).exec(code);
  if (!m) return null;
  let depth = 1;
  let i = m.index + m[0].length;
  const from = i;
  for (; i < code.length && depth > 0; i++) depth += code[i] === "{" ? 1 : code[i] === "}" ? -1 : 0;
  return code.slice(from, i - 1);
}
/** What a container class file is missing before it is certain to stop: [] when nothing is. */
export function containerStopGaps(text) {
  const code = withoutComments(text);
  const gaps = [];
  if (!/storage\s*\.\s*put\s*\(/.test(methodBody(code, "fetch") ?? "")) gaps.push("fetch() must save the time of the last request in storage");
  const alarm = methodBody(code, "alarm") ?? "";
  // The forced stop is either in alarm() itself, or in the onActivityExpired() it calls.
  const forced = /\.destroy\s*\(/;
  const stops = forced.test(alarm) || (/\.onActivityExpired\s*\(/.test(alarm) && forced.test(methodBody(code, "onActivityExpired") ?? ""));
  if (!/storage\s*\.\s*get\b/.test(alarm) || !stops) gaps.push("alarm() must read that time and destroy() the container once it is too old");
  return gaps;
}

/** Split an expression on a top-level operator (&& or ||), leaving quoted text and parentheses alone. */
function splitTop(expr, op) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let cur = "";
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"') {
      quote = c;
      cur += c;
    } else if (depth === 0 && expr.startsWith(op, i)) {
      parts.push(cur.trim());
      cur = "";
      i += op.length - 1;
    } else {
      if (c === "(") depth++;
      if (c === ")") depth--;
      cur += c;
    }
  }
  parts.push(cur.trim());
  return parts;
}
/** (a || b) => a || b, when the first parenthesis closes at the end. */
function unparen(t) {
  while (t.startsWith("(") && t.endsWith(")")) {
    let depth = 0;
    let closesAt = -1;
    for (let i = 0; i < t.length && closesAt < 0; i++) {
      if (t[i] === "(") depth++;
      if (t[i] === ")" && --depth === 0) closesAt = i;
    }
    if (closesAt !== t.length - 1) break;
    t = t.slice(1, -1).trim();
  }
  return t;
}
/**
 * Does an `if:` keep a job or step off every one of these events? True for `false`; for `github.event_name !=
 * 'pull_request'` (one event, one term); and for event_name equal to a list of other events. Each is read as one
 * of the && terms. A term joined with || to anything else does not count: the job could still run on the event.
 */
export function excludesEvents(cond, events) {
  let e = String(cond ?? "").trim();
  e = e.replace(/^\$\{\{([\s\S]*)\}\}$/, "$1").trim();
  if (e === "false") return true;
  const terms = splitTop(e, "&&").map(unparen);
  return events.every((ev) =>
    terms.some((t) => {
      if (new RegExp(`^github\\.event_name\\s*!=\\s*['"]${ev}['"]$`).test(t)) return true;
      const alts = splitTop(t, "||").map(unparen);
      return alts.every((a) => /^github\.event_name\s*==\s*['"][a-z_]+['"]$/.test(a) && !a.includes(`'${ev}'`) && !a.includes(`"${ev}"`));
    }),
  );
}
/** A job's or step's `if:` (single line, or the folded block form). `indent` is the key's column. */
function ifOf(block, indent) {
  const lines = block.split("\n");
  const re = new RegExp(`^ {${indent}}(?:- )?if:[ \\t]*(.*)$`);
  for (let i = 0; i < lines.length; i++) {
    const m = re.exec(lines[i]);
    if (!m) continue;
    if (!/^[>|][+-]?$/.test(m[1].trim())) return m[1].trim();
    const parts = [];
    for (let j = i + 1; j < lines.length && (lines[j].trim() === "" || lines[j].match(/^ */)[0].length > indent); j++) parts.push(lines[j].trim());
    return parts.join(" ").trim();
  }
  return "";
}
/** Jobs a workflow defers to the merge queue with its own tier map: TIERS: '{"job":"queue"}' (Doman-Digital ci.yml, DOM-17637). */
export function queueJobs(text) {
  const m = /^\s*TIERS:\s*'(\{[^']*\})'/m.exec(text) || /^\s*TIERS:\s*"(\{[^"]*\})"/m.exec(text);
  if (!m) return new Set();
  try {
    return new Set(Object.entries(JSON.parse(m[1])).filter(([, v]) => v === "queue").map(([k]) => k));
  } catch {
    return new Set();
  }
}
/** The steps of a job block: [{ text, line (offset of its first line within the block), cond }]. */
function stepsOf(block) {
  const at = block.search(/^ {4}steps:\s*$/m);
  if (at < 0) return [];
  const lines = block.slice(at).split("\n");
  const out = [];
  lines.forEach((l, i) => {
    if (/^ {6}- /.test(l)) out.push({ start: i });
  });
  const base = block.slice(0, at).split("\n").length - 1;
  return out.map((s, k) => {
    const end = k + 1 < out.length ? out[k + 1].start : lines.length;
    const text = lines.slice(s.start, end).join("\n");
    return { text, line: base + s.start, cond: ifOf(text, 8) || ifOf(text.replace(/^ {6}- /, "        "), 8) };
  });
}
/**
 * Every job a workflow runs, with the jobs of the local reusable workflows it calls (and theirs):
 * { job, file, via (the caller job, or null), offPullRequest }. A job is off the given events when its own
 * `if:`, or its caller's, keeps it off them, or (pull requests only) the workflow's tier map defers it to the merge queue.
 */
export function placedJobs(view, w, events, seen = new Set()) {
  // The queue tier defers a job from pull requests only; it does nothing for a push.
  const queued = events.every((ev) => PULL_REQUEST_EVENTS.includes(ev)) ? queueJobs(w.text) : new Set();
  const out = [];
  for (const j of jobBlocks(w.text)) {
    const off = excludesEvents(ifOf(j.block, 4), events) || queued.has(j.name);
    const local = /^ {4}uses:[ \t]*(\.\/\.github\/workflows\/[^\s'"#]+)/m.exec(j.block);
    if (j.reusable && local && !seen.has(local[1])) {
      const callee = view.workflows.find((x) => x.path === local[1].replace(/^\.\//, ""));
      if (callee) {
        for (const inner of placedJobs(view, callee, events, new Set([...seen, local[1]]))) {
          out.push({ ...inner, via: inner.via ? `${j.name} / ${inner.via}` : j.name, offPullRequest: off || inner.offPullRequest });
        }
      }
      continue;
    }
    out.push({ job: j, file: w.path, via: null, offPullRequest: off, workflow: w });
  }
  return out;
}
/** Is a job's presence on pull requests recorded in its workflow's row (pr_exempt_jobs with a reason)? */
function prExempt(ctx, w, p) {
  const row = rowOf(ctx, w);
  if (!row?.pr_exempt_reason || !Array.isArray(row.pr_exempt_jobs)) return false;
  return row.pr_exempt_jobs.includes(p.via ? p.via.split(" / ")[0] : p.job.name) || row.pr_exempt_jobs.includes(p.job.name);
}
const jobLabel = (p) => (p.via ? `${p.via} / ${p.job.name}` : p.job.name);
const timeoutOf = (job) => {
  const t = /^ {4}timeout-minutes:[ \t]*(\d+)\s*(?:#.*)?$/m.exec(job.block);
  return t ? Number(t[1]) : null;
};
/** A step that starts a browser: Playwright, Chromium, Puppeteer, Cypress, or the repo's own Playwright action. */
const BROWSER_STEP = /\bplaywright\b|\bchromium\b|\bpuppeteer\b|\bcypress\b|\.github\/actions\/playwright/i;
const MAC_RUNNER = /\bmacos-[\w.]+/i;
/** The org variable the runner valve pins to GitHub-hosted until the $0 stop (CI-040, DOM-17865). */
const BROWSER_RUNNER = /\bvars\.CI_RUNNER_BROWSER\b/;
const hasEvent = (w, events) => triggers(w.text).some((t) => events.includes(t));
/**
 * The longest a job can run: its timeout-minutes number, or the largest number in an expression such as a runner-aware
 * cap (`${{ ... && 65 || 75 }}` is 75). null when the job has none (CI-003 reports that).
 */
export function capMinutes(job) {
  const m = /^ {4}timeout-minutes:[ \t]*(.+?)[ \t]*$/m.exec(job.block);
  if (!m) return null;
  const nums = (m[1].replace(/\s+#.*$/, "").match(/\d+(?:\.\d+)?/g) || []).map(Number);
  return nums.length ? Math.max(...nums) : null;
}
/** A row's expected minutes for a job (job_minutes), looked up by the job's full label, its outermost id or its own id. */
function expectedMinutes(row, p) {
  const table = row?.job_minutes;
  if (!table || typeof table !== "object") return null;
  const outer = p.via ? p.via.split(" / ")[0] : p.job.name;
  for (const key of [jobLabel(p), outer, p.job.name]) if (key in table) return table[key];
  return null;
}
const ROW_FIX = "A job that must stay on pull requests is recorded in the workflow's budget.yml row: pr_exempt_jobs (this job's id) and pr_exempt_reason (why, with its measured minutes).";
const ALLOW_FIX = (id) => `A deliberate exception is a dated comment in the workflow: # dd: allow ${id} until=YYYY-MM-DD <reason>.`;
/** Is this repo one whose minutes the organisation pays? A client's or personal account pays its own. Owner unknown: yes. */
const orgPays = (ctx) => !ctx.meta?.owner?.login || ctx.meta.owner.login === RUNNER_OWNER;
/**
 * A declared price per run may differ from the measured one by this share of the measured one (CI-043). The ledger in
 * dd-repo-registry (BUD-004) uses the same band against its live measurement.
 */
export const PRICE_TOLERANCE = 0.5;

// CI-046 (DOM-930): a page that loads Square's Web Payments SDK must be served a CSP whose frame-src and form-action carry
// the bare `https:` scheme-source, or the card issuer's 3-D Secure frame and form post are blocked.
/** What lib/view.mjs asks git to find before it reads any file for CI-046. */
export const CSP_GREP_TERMS = ["squarecdn.com", "@square/web-sdk", "frame-src", "form-action", "Content-Security-Policy"];
/** A source file that loads the SDK (the script URL, or Square's own npm loader). */
const SQUARE_SDK = /squarecdn\.com\/v1\/square\.js|@square\/web-sdk/;
/** Text that is not a live policy: docs, lockfiles, tests, fixtures. */
const CSP_SKIP_PATH = /\.(?:md|mdx|txt|lock|map|snap|svg)$|(^|\/)(?:docs?|audit)\//;
/** A comment-only line in JS, TS, shell, YAML or a Cloudflare _headers file. */
const CSP_COMMENT = /^\s*(?:#|\/\/|\/\*|\*(?:\s|$))/;
const cspLines = (text) => text.split("\n").map((l) => (CSP_COMMENT.test(l) ? "" : l.replace(/\s\/\/(?:\s.*)?$/, "")));
/** The bare scheme-source `https:` (not the start of `https://host`). */
const BARE_HTTPS = /(?<![A-Za-z0-9])https:(?!\\?\/)/;

/**
 * Every frame-src and form-action directive in a file, as { name, text, line }. text runs to the next `;`; a directive with
 * a value on the same line stops at the end of that line instead (an array of quoted directives has no `;`), and one whose
 * value starts on the next line (a template literal) runs on to its `;`.
 */
export function cspDirectives(text) {
  const lines = cspLines(text);
  const out = [];
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/(?<![\w-])(frame-src|child-src|default-src|form-action)(?![\w-])/g)) {
      let rest = line.slice(m.index + m[0].length);
      if (rest.trim() === "" || /^["'`]\s*[,;]?\s*$/.test(rest)) {
        // The value is on the following lines, up to the semicolon.
        for (let j = i + 1; j < lines.length && j < i + 80 && !rest.includes(";"); j++) rest += "\n" + lines[j];
      }
      out.push({ name: m[1], text: rest.split(";")[0], line: i + 1 });
    }
  });
  return out;
}

/**
 * Does this directive's value allow https:? Either the bare token is in it, or it ends in a variable ("..." + challenge,
 * `${challenge}`) that the same file assigns a value holding it (const challenge = cardChallenge ? " https:" : "").
 */
function directiveAllowsHttps(d, fileText) {
  if (BARE_HTTPS.test(d.text)) return true;
  const names = [...d.text.matchAll(/\$\{\s*([A-Za-z_$][\w$]*)\s*\}|\+\s*([A-Za-z_$][\w$]*)\b/g)].map((m) => m[1] ?? m[2]);
  return names.some((n) => {
    const assign = new RegExp(`(?:const|let|var)\\s+${n.replace(/\$/g, "\\$")}\\s*=([^;\\n]*)`).exec(fileText);
    return !!assign && BARE_HTTPS.test(assign[1]);
  });
}

/**
 * Whether a file's policy lets a bank's frame and form post through. An absent form-action restricts nothing; an absent
 * frame-src falls back to child-src, then default-src, and with none of those frames are unrestricted. null when the file
 * defines none of the directives. A file holding two policies (a main and a studio one) is judged as one: a known gap.
 */
function cspFileVerdict(f) {
  const dirs = cspDirectives(f.text);
  if (!dirs.length) return null;
  const allows = (name) => {
    const of = dirs.filter((d) => d.name === name);
    return of.length ? of.some((d) => directiveAllowsHttps(d, f.text)) : null;
  };
  const frame = ["frame-src", "child-src", "default-src"].map(allows).find((v) => v !== null) ?? true;
  const form = allows("form-action") ?? true;
  return { frame, form, dirs };
}

/** Do two Cloudflare _headers path patterns reach one URL? A trailing /* is a prefix, a lone /* is everything. */
function headerPathsOverlap(p, q) {
  if (p === q || p === "/*" || q === "/*") return true;
  const pre = (a, b) => a.endsWith("/*") && b.startsWith(a.slice(0, -1));
  return pre(p, q) || pre(q, p);
}

/** Cloudflare _headers blocks that set Content-Security-Policy on paths that overlap, with no `!` detach first. */
export function stackedHeaderBlocks(text) {
  const blocks = [];
  let cur = null;
  // A _headers file has # comments only; a path of /* is not a comment opener there.
  for (const line of text.split("\n").map((l) => (/^\s*#/.test(l) ? "" : l))) {
    if (!line.trim()) continue;
    if (/^\S/.test(line)) blocks.push((cur = { path: line.trim(), set: false, detached: false, stacked: false }));
    else if (cur) {
      if (/^\s+!\s*Content-Security-Policy\s*$/i.test(line)) cur.detached = true;
      else if (/^\s+Content-Security-Policy\s*:/i.test(line)) {
        cur.stacked = !cur.detached && blocks.some((b) => b !== cur && b.set && headerPathsOverlap(b.path, cur.path));
        cur.set = true;
      }
    }
  }
  return blocks.filter((b) => b.stacked).map((b) => b.path);
}

/** one-home.json beside this file's repo: the files DOC-005 allows outside the one home. */
const ONE_HOME = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../one-home.json", import.meta.url), "utf8"));
  } catch {
    return null;
  }
})();

const RECORD_FILE = /\.(?:md|mdx|markdown|txt|adoc|json|ya?ml)$/i;

/** What kind of banned source a tracked path is (DOC-005), or null. Decided on the path alone. */
export function secondSource(path) {
  if (/(^|\/)(\.github|node_modules)\//.test(path) || EXEMPT_PATH.test(path)) return null;
  const parts = path.split("/");
  const name = parts.pop();
  if (/^client[^/]*\.(?:json|ya?ml)$/i.test(name)) return "client";
  if (/^decisions.*\.mdx?$/i.test(name)) return "decision";
  if (RECORD_FILE.test(name) && parts.some((p) => /^(?:adr|decisions)$/i.test(p))) return "decision";
  return null;
}

/** uptimerobot.json beside this file's repo: what CI-048 calls a read of the retired uptime vendor, and who may keep one until when. */
const UPTIME_RETIRED = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../uptimerobot.json", import.meta.url), "utf8"));
  } catch {
    return null;
  }
})();

/** upstash.json beside this file's repo: what CI-050 calls a use of Upstash. */
const UPSTASH_RETIRED = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../upstash.json", import.meta.url), "utf8"));
  } catch {
    return null;
  }
})();

/** What lib/view.mjs asks git to find before it reads any file for CI-050. */
export const upstashGrepTerms = () => uptimeGrepTerms(UPSTASH_RETIRED);

/** CI-050's findings in one file, in the shape of uptimeReads. */
export const upstashReads = (text, cfg = UPSTASH_RETIRED) => uptimeReads(text, cfg);

/** Prose and inventories: CI-048 reads code, config and workflows, never a document that names the vendor. */
const UPTIME_PROSE = /\.(?:md|mdx|markdown|rst|adoc|csv)$/i;

/** What lib/view.mjs asks git to find (extended regular expressions, case-insensitive) before it reads any file for CI-048. */
export const uptimeGrepTerms = (cfg = UPTIME_RETIRED) => (cfg?.reads ?? []).map((r) => r.grep).filter(Boolean);

/** CI-048's findings in one file: [{ kind, line, match, count }], one per kind of read, at its first line. */
export function uptimeReads(text, cfg = UPTIME_RETIRED) {
  const res = (cfg?.reads ?? []).map((r) => ({ kind: r.kind, re: new RegExp(r.pattern, r.flags ?? "") }));
  const out = [];
  const lines = String(text ?? "").split("\n");
  for (const r of res) {
    let hit = null;
    lines.forEach((l, i) => {
      if (COMMENT_LINE.test(l) || HTML_COMMENT_LINE.test(l)) return;
      const m = r.re.exec(l);
      if (!m) return;
      if (hit) hit.count += 1;
      else hit = { kind: r.kind, line: i + 1, match: m[0], count: 1 };
    });
    if (hit) out.push(hit);
  }
  return out;
}

export const CHECKS = {
  "CI-048"(view, ctx) {
    // Uptime and incidents come from DD Checks (founder, 5 December 2026: "dd-checks is authoritative and we need to
    // ensure that is law"). The uptime vendor before it was closed on 18 November 2026 (DOM-521, DOM-18532), yet its
    // readers, key and jobs lingered. uptimerobot.json holds what counts as a read and the dated exceptions.
    const cfg = ctx.uptimeRetired ?? UPTIME_RETIRED;
    if (!cfg) return [];
    const hash = nameHash(cfg.salt, String(ctx.repoName ?? "").toLowerCase());
    const permanent = (cfg.permanent ?? []).filter((e) => e.repo === hash).map((e) => e.path);
    const rows = (cfg.exceptions ?? []).filter((e) => e.repo === hash);
    // A checkout gives every tracked file git found; an API view gives the workflows and actions only.
    const checkout = Array.isArray(view.uptime);
    const files = checkout ? view.uptime : [...(view.workflows ?? []), ...(view.actions ?? [])];
    const out = [];
    const reading = new Set();
    for (const f of files) {
      if (EXEMPT_PATH.test(f.path) || UPTIME_PROSE.test(f.path) || permanent.includes(f.path)) continue;
      const hits = uptimeReads(f.text, cfg);
      if (!hits.length) continue;
      reading.add(f.path);
      const row = rows.find((e) => e.path === f.path);
      if (row && ctx.today <= row.until) continue;
      const ended = row ? ` Its exception ended on ${row.until} (${row.issue}).` : "";
      for (const h of hits) {
        const what = h.kind === "host" ? "calls the retired uptime vendor's API" : "reads the retired uptime vendor's key";
        out.push({ rule: "CI-048", file: f.path, line: h.line, message: `${what} ("${h.match}"${h.count > 1 ? `, on ${h.count} lines` : ""}). UptimeRobot is retired (DOM-521). ${cfg.route} Remove this and read DD Checks instead.${ended}` });
      }
    }
    if (checkout) {
      for (const e of rows.filter((r) => !reading.has(r.path))) {
        out.push({ rule: "CI-048", report: true, file: e.path, message: "no longer reads UptimeRobot, so remove its row from dd-ci-standards uptimerobot.json and lower the ceiling in test/ci-048.test.mjs." });
      }
    }
    return out;
  },

  "CI-050"(view, ctx) {
    // Each site keeps its storage in the Cloudflare account its Worker runs on (founder, 23 December 2026).
    // upstash.json holds what counts as a use of Upstash. No repo has an exception: all are warned until one date.
    const cfg = ctx.upstashRetired ?? UPSTASH_RETIRED;
    if (!cfg) return [];
    const hash = nameHash(cfg.salt, String(ctx.repoName ?? "").toLowerCase());
    const permanent = (cfg.permanent ?? []).filter((e) => e.repo === hash).map((e) => e.path);
    const files = Array.isArray(view.upstash) ? view.upstash : [...(view.workflows ?? []), ...(view.actions ?? [])];
    const out = [];
    for (const f of files) {
      if (EXEMPT_PATH.test(f.path) || UPTIME_PROSE.test(f.path) || permanent.includes(f.path)) continue;
      for (const h of upstashReads(f.text, cfg)) {
        const what = { package: "uses a package for an Upstash store", key: "names an Upstash store's key", host: "names an Upstash store's address" }[h.kind];
        out.push({ rule: "CI-050", file: f.path, line: h.line, message: `${what} ("${h.match}"${h.count > 1 ? `, on ${h.count} lines` : ""}). Client sites no longer depend on Upstash (DOM-19622). ${cfg.route}` });
      }
    }
    return out;
  },

  "DOC-005"(view, ctx) {
    // One home for client facts and for decisions (founder, 5 December 2026, DOM-19387): they had spread over
    // client lists, fact files, ADR folders and decision logs that disagreed. one-home.json holds what may stay.
    const cfg = ctx.oneHome ?? ONE_HOME;
    if (!cfg || !Array.isArray(view.paths)) return [];
    const home = cfg.homes.decisions;
    const repo = String(ctx.repoName ?? "");
    const hash = nameHash(cfg.salt, repo.toLowerCase());
    const permanent = (cfg.permanent ?? []).map((p) => new RegExp(p.path));
    const rows = (cfg.exceptions ?? []).filter((e) => e.repo === hash);
    const where = {
      client: `Client facts live in ${cfg.homes.client_facts}: add them there and refer to Stripe, the portal and the rest by ID.`,
      decision: `Decisions live one file each in ${home.repo} ${home.folder}, naming the client.`,
    };
    const out = [];
    for (const path of view.paths) {
      const kind = secondSource(path);
      if (!kind || (repo === home.repo && path.startsWith(home.folder)) || permanent.some((re) => re.test(path))) continue;
      const row = rows.find((e) => e.path === path);
      if (row && ctx.today <= row.until) continue;
      const ended = row ? ` Its exception ended on ${row.until} (${row.issue}).` : "";
      const what = kind === "client" ? "client list or fact file" : "decision log";
      out.push({ rule: "DOC-005", file: path, message: `is a second ${what}. ${where[kind]}${ended}` });
    }
    const tracked = new Set(view.paths);
    for (const e of rows.filter((r) => !tracked.has(r.path))) {
      out.push({
        rule: "DOC-005",
        report: true,
        file: e.path,
        message: "is gone, so remove its row from dd-ci-standards one-home.json and lower the ceiling in test/doc-005.test.mjs.",
      });
    }
    return out;
  },

  "BRAND-001"(view, ctx) {
    // One house brand, the sheet: white, ink and magenta (founder, 2 December 2026, DOM-19122). The violet and navy
    // brand and Ink and Rule lived on in email, the briefing card, contracts, reels and docs for weeks after each was
    // replaced, because nothing failed when a retired value stayed. retired-brand.json is the list and its allow rows.
    const cfg = ctx.retiredBrand ?? RETIRED_BRAND;
    const matchers = brandMatchers(cfg);
    if (!matchers.length) return [];
    // A house-kind repo that carries another brand (a separate product, prospect demos) is not ours to police.
    // Names are salted hashes, because this repo is public (DOM-1643).
    const own = cfg.own_brand_repos;
    if (own && ctx.repoName && (own.repos ?? []).some((r) => r.sha256 === nameHash(own.salt, String(ctx.repoName).toLowerCase()))) return [];
    const skip = (path) => EXEMPT_PATH.test(path) || brandHistoryPath(path, cfg) || brandAllowed(path, ctx.repoName, cfg);
    const sheet = cfg.canonical?.source ?? "the sheet";
    const message = (m, what) =>
      `${what} ${m.kind === "address" ? `an old address (${m.generation.evidence})` : `${m.value}, from ${m.generation.name}, retired ${m.generation.retired}`}. Use ${m.use} instead: ${sheet}. A file that must keep it (history, a client's brand, a detector) goes on the allow list in dd-ci-standards retired-brand.json with its reason.`;
    const out = [];
    for (const m of matchers.filter((x) => x.kind === "file")) {
      for (const path of view.paths ?? []) {
        if (!skip(path) && (path.split("/").pop() ?? "").startsWith(m.value)) out.push({ rule: "BRAND-001", file: path, message: message(m, "is a font or asset file of") });
      }
    }
    for (const f of view.brand ?? []) {
      if (skip(f.path)) continue;
      const prose = PROSE_FILE.test(f.path);
      const lines = f.text.split("\n");
      for (const m of matchers) {
        if (!m.re || (prose && m.kind === "face")) continue;
        let first = 0;
        let count = 0;
        lines.forEach((line, i) => {
          if (prose ? HTML_COMMENT_LINE.test(line) : COMMENT_LINE.test(line) || HTML_COMMENT_LINE.test(line)) return;
          if (m.re.test(line)) {
            count += 1;
            if (!first) first = i + 1;
          }
        });
        if (count) out.push({ rule: "BRAND-001", file: f.path, line: first, message: message(m, count > 1 ? `carries, on ${count} lines,` : "carries") });
      }
    }
    return out;
  },

  // Versioned registers (DOM-18910): lib/registers.mjs. Only a repo with docs/registers.json has any.
  "DOC-001"(view) {
    return doc001(view.registers);
  },
  "DOC-002"(view) {
    return doc002(view.registers);
  },
  "DOC-003"(view) {
    return doc003(view.registers, view.paths);
  },
  "DOC-004"(view) {
    return doc004(view.registers);
  },
  "CI-001"(view, ctx) {
    if (ctx.selfHostedRetired ?? HOSTED_JOBS?.self_hosted_retired) {
      const owner = ctx.meta?.owner?.login;
      if (owner && owner !== RUNNER_OWNER) return [];
      return view.workflows.flatMap((w) => jobBlocks(w.text)
        .filter((j) => j.runsOn && /self-hosted|\bdd-ci(?:-|\b)/.test(j.runsOn))
        .map((j) => ({ rule: "CI-001", file: w.path, line: j.runsOnLine, runsOn: "ubuntu-latest", message: `job "${j.name}" uses a retired runner. Use ubuntu-latest.` })));
    }
    if (ctx.visibility !== "private") return [];
    // The runners are registered to the organisation, so only its own repos
    // can use them. A repo in a client's or a personal account has nowhere
    // else to run, and its minutes are billed to that account. Owner unknown
    // (no settings read): checked, as before.
    const owner = ctx.meta?.owner?.login;
    if (owner && owner !== RUNNER_OWNER) return [];
    const out = [];
    for (const w of view.workflows) {
      for (const j of jobBlocks(w.text)) {
        if (!j.runsOn || j.runsOn.includes("${{") || !HOSTED.test(j.runsOn)) continue;
        if (pinnedHosted(ctx, w, j)) continue;
        out.push({ rule: "CI-001", file: w.path, line: j.runsOnLine, message: `job "${j.name}" runs on ${j.runsOn}. Use runs-on: \${{ vars.CI_RUNNER || 'ubuntu-latest' }} so it runs on the organisation's own runners.` });
      }
    }
    return out;
  },

  "CI-002"(view, ctx) {
    if (ctx.visibility !== "public") return [];
    const out = [];
    for (const w of view.workflows) {
      // A reusable workflow runs in its caller's repo, on the caller's runners.
      if (triggers(w.text).every((t) => t === "workflow_call")) continue;
      for (const j of jobBlocks(w.text)) {
        if (neverRunsHere(j, ctx)) continue;
        if (j.runsOn && SELF_HOSTED.test(j.runsOn)) {
          out.push({ rule: "CI-002", file: w.path, line: j.runsOnLine, message: `job "${j.name}" can run on the self-hosted runners (${j.runsOn}) in a public repo. Use a GitHub-hosted runner.` });
        }
      }
    }
    return out;
  },

  "CI-022"(view, ctx) {
    if (ctx.selfHostedRetired ?? HOSTED_JOBS?.self_hosted_retired) return [];
    // As CI-001: the pools are the organisation's, so only its own private
    // repos are put on them. A public repo is CI-002's.
    if (ctx.visibility !== "private") return [];
    const owner = ctx.meta?.owner?.login;
    if (owner && owner !== RUNNER_OWNER) return [];
    const out = [];
    for (const w of view.workflows) {
      // A reusable workflow's jobs run where its caller says (policy.yml).
      if (triggers(w.text).every((t) => t === "workflow_call")) continue;
      for (const j of jobBlocks(w.text)) {
        const runsOn = j.runsOn?.replace(/\s+#.*$/, "");
        if (!runsOn) continue;
        // A job on GitHub's included minutes is CI-028's.
        if (HOSTED_VAR.test(runsOn) || pinnedHosted(ctx, w, j)) continue;
        if (isDeploy(j, w.text)) continue; // CI-029 decides a deploy job's pool
        if (SCHEDULED_VAR.test(runsOn)) continue; // CI-047 decides a timer job's pool
        const { pool, minutes, why } = runnerPool(j);
        if (pool === "light") {
          if (sameExpr(runsOn, LIGHT_RUNS_ON) || sameExpr(runsOn, LIGHT_QUEUE_RUNS_ON)) continue;
          // An expression the rulebook did not write (a matrix, an input) is the job's own business.
          if (runsOn.includes("${{") && !runsOn.includes("CI_RUNNER")) continue;
          out.push({ rule: "CI-022", file: w.path, line: j.runsOnLine, runsOn: LIGHT_RUNS_ON, message: `job "${j.name}" has timeout-minutes: ${minutes}, so it runs on the light runners. Use runs-on: ${LIGHT_RUNS_ON}` });
        } else if (pool === "standard" && LIGHT.test(runsOn)) {
          out.push({ rule: "CI-022", file: w.path, line: j.runsOnLine, runsOn: STANDARD_RUNS_ON, message: `job "${j.name}" runs on the light runners (2 vCPU, 3 GiB), but ${why}. Use runs-on: ${STANDARD_RUNS_ON}` });
        }
      }
    }
    return out;
  },

  "CI-029"(view, ctx) {
    if (ctx.selfHostedRetired ?? HOSTED_JOBS?.self_hosted_retired) return [];
    // As CI-022: the org's pools, its private repos only.
    if (ctx.visibility !== "private") return [];
    const owner = ctx.meta?.owner?.login;
    if (owner && owner !== RUNNER_OWNER) return [];
    const out = [];
    for (const w of view.workflows) {
      if (triggers(w.text).every((t) => t === "workflow_call")) continue;
      for (const j of jobBlocks(w.text)) {
        const runsOn = j.runsOn?.replace(/\s+#.*$/, "");
        if (!runsOn || !isDeploy(j, w.text) || DEPLOY_POOL.test(runsOn)) continue;
        // A job on GitHub's included minutes is CI-028's.
        if (HOSTED_VAR.test(runsOn)) continue;
        if (runsOn.includes("${{") && !runsOn.includes("CI_RUNNER")) continue;
        out.push({ rule: "CI-029", file: w.path, line: j.runsOnLine, runsOn: DEPLOY_RUNS_ON, message: `job "${j.name}" deploys, so it runs on the deploy slot and never waits behind pull request CI. Use runs-on: ${DEPLOY_RUNS_ON}` });
      }
    }
    return out;
  },

  "CI-047"(view, ctx) {
    if (ctx.selfHostedRetired ?? HOSTED_JOBS?.self_hosted_retired) return [];
    // As CI-022: the org's pools, its private repos only.
    if (ctx.visibility !== "private") return [];
    const owner = ctx.meta?.owner?.login;
    if (owner && owner !== RUNNER_OWNER) return [];
    const out = [];
    for (const w of view.workflows) {
      const events = triggers(w.text);
      // A timer job: the workflow has a schedule and no event someone waits for. A manual dispatch is allowed beside it.
      if (!events.includes("schedule") || events.some((e) => CI_EVENTS.includes(e))) continue;
      for (const j of jobBlocks(w.text)) {
        const runsOn = j.runsOn?.replace(/\s+#.*$/, "");
        if (!runsOn) continue;
        if (HOSTED_VAR.test(runsOn) || pinnedHosted(ctx, w, j)) continue; // CI-028's
        if (isDeploy(j, w.text) && DEPLOY_POOL.test(runsOn)) continue; // CI-029's
        // Already off the contended pool: the scheduled lane, or the light pool (a 5-minute-or-less job is CI-022's).
        if (SCHEDULED_VAR.test(runsOn) || LIGHT.test(runsOn)) continue;
        // An expression the rulebook did not write (a matrix, an input) is the job's own business.
        if (runsOn.includes("${{") && !runsOn.includes("CI_RUNNER")) continue;
        // Only the standard pool is the problem: the one heavy slot pull request CI shares.
        if (!SELF_HOSTED.test(runsOn)) continue;
        out.push({ rule: "CI-047", file: w.path, line: j.runsOnLine, runsOn: SCHEDULED_RUNS_ON, message: `job "${j.name}" runs only on a timer but asks for ${runsOn}, the pool pull request CI queues on. Use runs-on: ${SCHEDULED_RUNS_ON}` });
      }
    }
    return out;
  },

  "CI-030"(view) {
    // A job that calls the shared Cloudflare deploy must give it actions: write.
    // Without it a deploy the tip guard skipped ends as a success (DOM-1422).
    const out = [];
    for (const w of view.workflows) {
      if (!callsSharedDeploy(w.text) || triggers(w.text).every((t) => t === "workflow_call")) continue;
      const top = /^permissions:[ \t]*(.*)$/m.exec(w.text);
      const topBlock = top ? (top[1].trim() === "" ? (/^permissions:[ \t]*\n((?: {2,}.*\n?)*)/m.exec(w.text)?.[1] ?? "") : top[1]) : "";
      for (const j of jobBlocks(w.text)) {
        if (!j.reusable || !callsSharedDeploy(j.block)) continue;
        const own = /^ {4}permissions:[ \t]*(.*)$/m.exec(j.block);
        const granted = own ? (own[1].trim() === "" ? (/^ {4}permissions:[ \t]*\n((?: {6,}.*\n?)*)/m.exec(j.block)?.[1] ?? "") : own[1]) : topBlock;
        if (/\bactions:\s*write\b/.test(granted) || /\bwrite-all\b/.test(granted)) continue;
        out.push({ rule: "CI-030", file: w.path, line: j.line, message: `job "${j.name}" calls the shared deploy without actions: write, so when a newer commit supersedes this one the run still reports success and dd-relay can count it as the merge being live. Add actions: write to this job's permissions (dd adopt --only CI-030 writes it).`, job: j.name });
      }
    }
    return out;
  },

  "CI-003"(view) {
    const out = [];
    for (const w of view.workflows) {
      for (const j of jobBlocks(w.text)) {
        if (j.reusable) continue; // the timeout lives in the called workflow
        if (!/timeout-minutes:\s*(\d+|\$\{\{)/.test(j.block)) {
          out.push({ rule: "CI-003", file: w.path, line: j.line, message: `job "${j.name}" has no timeout-minutes. It can run to GitHub's 6-hour default if it hangs.` });
        }
      }
    }
    return out;
  },

  "CI-004"(view) {
    return view.workflows
      .filter((w) => /^\s{2}pull_request(_target)?:/m.test(w.text))
      .filter((w) => !(/^concurrency:/m.test(w.text) && /cancel-in-progress:\s*(true|\$\{\{)/.test(w.text)))
      .map((w) => ({ rule: "CI-004", file: w.path, message: "runs on pull_request but has no concurrency group with cancel-in-progress, so a stacked push keeps every earlier run alive." }));
  },

  "CI-005"(view) {
    const out = [];
    for (const w of view.workflows) {
      const block = onBlock(w.text);
      if (!block) continue;
      const hasPush = /^\s{2}push:\s*$/m.test(block);
      const hasPR = /^\s{2}pull_request:\s*$/m.test(block) || /^\s{2}pull_request:\s*\n/m.test(block);
      if (!hasPush || !hasPR) continue;
      const pushB = extractBranches(block, "push");
      const prB = extractBranches(block, "pull_request");
      const overlap = pushB.length === 0 || prB.length === 0 ? true : pushB.some((b) => prB.includes(b));
      if (!overlap) continue;
      // The policy check on a push scans the pushed commits for secrets, the
      // backstop for anything that reached main without a PR: not a repeat.
      if (w.text.includes(POLICY_CALL)) continue;
      // The push run is what a workflow_run deploy waits for (CI-014): not a repeat.
      const name = workflowName(w.text);
      if (name && view.workflows.some((d) => d !== w && workflowRunNames(d.text).includes(name))) continue;
      out.push({ rule: "CI-005", file: w.path, message: "runs on both push and pull_request for overlapping branches, so the push run re-tests a commit the PR already tested. Scope push to other branches, or record a deliberate backstop as an exemption." });
    }
    return out;
  },

  "CI-006"(view) {
    const out = [];
    for (const w of view.workflows) {
      const lines = w.text.split("\n");
      lines.forEach((line, i) => {
        if (!/continue-on-error:\s*true/.test(line)) return;
        const context = lines.slice(Math.max(0, i - 3), i).join("\n");
        if (!/^\s*#/m.test(context)) {
          out.push({ rule: "CI-006", file: w.path, line: i + 1, message: "continue-on-error: true has no comment in the three lines above saying why it is advisory." });
        }
      });
    }
    return out;
  },

  "CI-007"(view, ctx) {
    const out = [];
    for (const w of view.workflows) {
      const name = w.path.replace(/^\.github\/workflows\//, "");
      for (const { cron, line } of scheduleCrons(w.text)) {
        if (!ctx.budget.ghCrons.some((c) => c.workflow === name && c.cron === cron)) {
          out.push({ rule: "CI-007", file: w.path, line, message: `schedule cron "${cron}" is not registered in dd-ci-standards budget.yml for ${ctx.repoName || "this repo"}. Register it with a reason in the same change.` });
        }
      }
    }
    return out;
  },

  "CI-008"(view) {
    const out = [];
    for (const w of view.workflows) {
      const lines = w.text.split("\n");
      lines.forEach((line, i) => {
        if (!/uses:\s*["']?actions\/upload-artifact@/.test(line)) return;
        const step = stepAround(lines, i);
        const build = /path:[^\n]*\.next(?!\/(?:cache|diagnostics))|path:[^\n]*\b(dist|build|out)\b(?!-)/.test(step.text);
        if (build) {
          out.push({ rule: "CI-008", file: w.path, line: step.start + 1, message: "uploads build output as an artifact. On the free plan's storage this blocked every PR on 2 October 2026; hand the build over on the runner's disk instead." });
        } else if (!/continue-on-error:\s*true/.test(step.text)) {
          out.push({ rule: "CI-008", file: w.path, line: step.start + 1, message: "an artifact upload without continue-on-error: true fails the job when the storage quota is full. Mark it, with a comment." });
        }
      });
    }
    return out;
  },

  "CI-011"(view, ctx) {
    const out = [];
    for (const v of view.vercel) {
      for (const cron of v.json.crons || []) {
        if (!ctx.budget.vercelCrons.some((c) => c.path === cron.path && c.schedule === cron.schedule)) {
          out.push({ rule: "CI-011", file: v.path, message: `vercel.json cron "${cron.path}" (${cron.schedule}) is not registered in dd-ci-standards budget.yml. Each fire bills as a function call.` });
        }
      }
    }
    return out;
  },

  "CI-012"(view) {
    const out = [];
    for (const w of view.workflows) {
      if (!pushesToMain(w.text)) continue;
      for (const c of concurrencyBlocks(w.text)) {
        if (c.cancel !== "true") continue;
        // A group that differs per run (run id, commit) never cancels another run.
        if (/github\.(run_id|sha)\b|workflow_run\.head_sha/.test(c.group)) continue;
        out.push({
          rule: "CI-012",
          file: w.path,
          line: c.line,
          message: `runs on a push to main with cancel-in-progress: true (group ${c.group || "(none)"}), so each merge cancels the run before it, and anything that waits for it (a deploy) is skipped. Cancel pull request runs only: cancel-in-progress: \${{ github.event_name == 'pull_request' }}.`,
        });
      }
    }
    return out;
  },

  "CI-013"(view) {
    const out = [];
    for (const w of view.workflows) {
      if (!deploysToProduction(w.text)) continue;
      // A deploy that only a pull request starts is a preview: cancelling it is right.
      if (triggers(w.text).every((t) => t === "pull_request" || t === "pull_request_target")) continue;
      const blocks = concurrencyBlocks(w.text);
      if (!blocks.length) {
        out.push({ rule: "CI-013", file: w.path, message: "deploys to production with no concurrency group, so two deploys can run at once and the older one can finish last. Add concurrency: { group: deploy-production, cancel-in-progress: false }." });
        continue;
      }
      for (const c of blocks.filter((b) => b.cancel === "true")) {
        out.push({ rule: "CI-013", file: w.path, line: c.line, message: "deploys to production with cancel-in-progress: true, so a newer push can stop a deploy halfway (a Worker updated, its secrets or migrations not). Use cancel-in-progress: false: a waiting deploy is still replaced by a newer one." });
      }
    }
    return out;
  },

  "CI-014"(view) {
    const out = [];
    for (const w of view.workflows) {
      const shared = callsSharedDeploy(w.text);
      if (!deploysToProduction(w.text) && !shared) continue;
      const on = triggers(w.text);
      const fromRun = on.includes("workflow_run");
      // A manual run deploys the branch it is started on: without a guard,
      // any branch can go to production.
      if (!shared && on.includes("workflow_dispatch") && !TIP_GUARD.test(w.text) && !DEFAULT_REF_GUARD.test(w.text)) {
        out.push({ rule: "CI-014", file: w.path, message: "can be run by hand on any branch, and deploys that branch to production. Add the tip guard (deploy-tip@v1, or deploy through cloudflare-deploy.yml), or if: github.ref == 'refs/heads/main' on the deploy job." });
      }
      if (fromRun) {
        // The tip guard deploys only the newest commit, so the CI run it
        // follows must exist for every commit on main.
        const names = workflowRunNames(w.text);
        for (const ci of view.workflows.filter((c) => names.includes(workflowName(c.text)))) {
          const push = (onBlock(ci.text) || "").match(/^ {2}push:[^\n]*\n((?: {4,}[^\n]*\n?|\s*\n)*)/m)?.[1] ?? "";
          if (/^\s*paths(-ignore)?:/m.test(push)) {
            out.push({ rule: "CI-014", file: ci.path, message: `gates ${w.path} but skips some pushes to main (paths filter). When the newest commit is one it skipped, no run deploys it and the guard stops the run before it, so nothing ships. Run it on every push to main and skip work inside with a changes job.` });
          }
        }
      }
      if (shared || (!fromRun && !pushesToMain(w.text))) continue;
      if (fromRun && !/workflow_run\.head_sha/.test(w.text)) {
        out.push({ rule: "CI-014", file: w.path, message: "deploys after workflow_run but checks out the branch as it is when the deploy starts, which may be a commit CI has not tested. Check out ref: ${{ github.event.workflow_run.head_sha }}." });
      }
      if (!TIP_GUARD.test(w.text)) {
        out.push({ rule: "CI-014", file: w.path, message: "deploys without checking that its commit is still the tip of main, so when runs finish out of order an older commit can be deployed over a newer one. Add the guard step: uses: Doman-Digital/dd-ci-standards/.github/actions/deploy-tip@v1 (or deploy through cloudflare-deploy.yml, which has it)." });
      }
    }
    return out;
  },

  "CI-015"(view, ctx) {
    // Whether a caller or the org ruleset runs it: the scan is the same (DOM-17635).
    if (!callsPolicy(view) && view.orgPolicy !== true) return [];
    if ((ctx.repo || ctx.meta?.full_name || "").toLowerCase() === ESTATE_SCANNER) return [];
    const out = [];
    for (const w of workflowText(view)) {
      if (w.text.includes(POLICY_CALL)) continue;
      const i = codeLines(w.text).findIndex((l) => SCANNER_RUN.test(l));
      if (i < 0) continue;
      out.push({ rule: "CI-015", file: w.path, line: i + 1, message: "runs a scanner of its own. The policy check scans every pull request (gitleaks, and Semgrep for a repo listed in dd-ci-standards scanners.json), and the estate sweep scans every default branch: new commits daily, all of history weekly. Delete it; to run Semgrep, add the repo to scanners.json. Take its check out of the required checks first (REG-007)." });
    }
    return out;
  },

  "CI-016"(view) {
    const out = [];
    for (const w of view.workflows) {
      codeLines(w.text).forEach((l, i) => {
        const hit = PERSISTENT_RUNNER.find(([re]) => re.test(l));
        if (hit) out.push({ rule: "CI-016", file: w.path, line: i + 1, message: `${hit[1]}: left from the persistent runners. Every job now runs on a fresh VM, so remove it.` });
      });
    }
    return out;
  },

  "CI-017"(view) {
    const out = [];
    for (const w of view.workflows) {
      if (!triggers(w.text).includes("pull_request")) continue;
      for (const j of jobBlocks(w.text)) {
        const m = /^ {4}continue-on-error:\s*true\s*(?:#.*)?$/m.exec(j.block);
        if (!m) continue;
        // A job whose if: keeps it off pull requests is not on the PR path.
        if (OFF_PR_JOB.test(j.block)) continue;
        out.push({ rule: "CI-017", file: w.path, line: j.line + lineOf(j.block, m.index) - 1, message: `job ${j.name} runs on every pull request with continue-on-error: true, so it takes a VM on each push and nobody acts on its result. Run it on a schedule or by hand, or make it a real check.` });
      }
    }
    return out;
  },

  "CI-018"(view) {
    const out = [];
    for (const w of view.workflows) {
      for (const { cron, line } of scheduleCrons(w.text)) {
        if (!/^0{1,2}$/.test(cron.trim().split(/\s+/)[0])) continue;
        out.push({ rule: "CI-018", file: w.path, line, message: `schedule cron "${cron}" fires on the hour, when GitHub's scheduler is busiest and starts runs late or drops them. Pick another minute (17, 43) and update its line in budget.yml.` });
      }
    }
    return out;
  },

  "CI-019"(view) {
    const out = [];
    for (const w of view.workflows) {
      if (!triggers(w.text).includes("schedule")) continue;
      codeLines(w.text).forEach((l, i) => {
        if (!WALL_CLOCK.test(l)) return;
        out.push({ rule: "CI-019", file: w.path, line: i + 1, message: "a scheduled run works out what to do from the clock (the hour, minute or weekday it starts). GitHub starts scheduled runs hours late, so it picks the wrong batch or none. Pass the batch in, or keep a cursor of what was done last." });
      });
    }
    return out;
  },

  "CI-020"(view) {
    const out = [];
    for (const w of view.workflows) {
      if (!triggers(w.text).includes("pull_request")) continue;
      const groups = new Map();
      for (const j of jobBlocks(w.text)) {
        if (j.reusable || /^ {4}(?:services|container|strategy):/m.test(j.block)) continue;
        if (!codeLines(j.block).some((l) => INSTALL.test(l) && !/\s(?:-g|--global)\b/.test(l))) continue;
        const dir = j.block.match(/working-directory:\s*["']?([^"'\s#]+)/)?.[1] ?? ".";
        groups.set(dir, [...(groups.get(dir) || []), j]);
      }
      for (const [dir, jobs] of groups) {
        if (jobs.length < 3) continue;
        out.push({ rule: "CI-020", file: w.path, line: jobs[0].line, message: `${jobs.length} jobs (${jobs.map((j) => j.name).join(", ")}) each install the same dependencies${dir === "." ? "" : ` in ${dir}`} on a VM of their own, so each pull request push waits for ${jobs.length} VMs that spend most of their time on setup. Run them as steps of one job; keep a job of its own only for one that needs services, a container or a matrix.` });
      }
    }
    return out;
  },

  "CI-021"(view) {
    const out = [];
    for (const w of view.workflows) {
      for (const job of jobBlocks(w.text)) {
        if (!job.reusable || !/^ {4}uses:\s*["']?(?:Doman-Digital\/dd-ci-standards\/|\.\/)\.github\/workflows\/post-deploy-checks\.ya?ml(?:@[^\s"']+)?/mi.test(job.block)) continue;
        out.push({ rule: "CI-021", file: w.path, line: job.line, message: `job ${job.name} starts another runner just to request post-deploy checks. Use dd-ci-standards/.github/actions/post-deploy-checks@v1 as a step after deployment, passing ADMIN_RUN_TOKEN through env.` });
      }
    }
    return out;
  },

  "CI-023"(view) {
    const out = [];
    for (const w of workflowText(view)) {
      codeLines(w.text).forEach((l, i) => {
        if (/vercel/i.test(l)) out.push({ rule: "CI-023", file: w.path, line: i + 1, message: "names Vercel, which no longer builds or deploys anything here. Remove it; a portal still served by Vercel records an exemption with the date it moves." });
      });
    }
    return out;
  },

  "CI-031"(view) {
    const out = [];
    for (const w of workflowText(view)) {
      codeLines(w.text).forEach((l, i) => {
        const reads = /%[ac][eEnN]\b/.test(l) || /\b(?:author|committer)\.(?:email|name|username)\b/.test(l) || /^\s{2}check-author:/.test(l);
        if (reads) out.push({ rule: "CI-031", file: w.path, line: i + 1, message: "reads who wrote or committed a commit. Commit-author checks were retired with Vercel (DOM-1451) and the address is self-asserted, so it proves nothing. Remove the check." });
      });
    }
    return out;
  },

  "CI-024"(view) {
    const out = [];
    for (const w of workflowText(view)) {
      codeLines(w.text).forEach((l, i) => {
        const m = l.match(/\bdd-ci-01-[a-z]\b/);
        if (m) out.push({ rule: "CI-024", file: w.path, line: i + 1, message: `${m[0]} is one of the persistent runners, gone since every job got its own VM. Remove the branch on it.` });
      });
    }
    return out;
  },

  "CI-025"(view) {
    if (!view.files?.["turbo.json"]) return [];
    const out = [];
    for (const w of view.workflows) {
      if (!triggers(w.text).includes("pull_request")) continue;
      codeLines(w.text).forEach((l, i) => {
        if (/\bturbo\s+run\b/.test(l) && !/--filter|--affected|TURBO_FILTERS|turbo-filters/.test(l)) {
          out.push({ rule: "CI-025", file: w.path, line: i + 1, message: "runs `turbo run` over every workspace on each pull request. Scope it with Doman-Digital/dd-ci-standards/.github/actions/workspace-scope@v1 and pass its turbo-filters (or pnpm-filters), so a PR runs only the workspaces it affects." });
        }
      });
    }
    return out;
  },

  "CI-027"(view) {
    const out = [];
    for (const w of view.workflows) {
      if (!triggers(w.text).includes("pull_request")) continue;
      if (!concurrencyBlocks(w.text).some((c) => c.cancel && c.cancel !== "false")) continue;
      for (const j of jobBlocks(w.text)) {
        const m = /^ {4}if:[^\n]*\balways\(\)/m.exec(j.block);
        if (!m) continue;
        out.push({ rule: "CI-027", file: w.path, line: j.line + lineOf(j.block, m.index) - 1, message: `job ${j.name} runs with always(), so a run cancelled by a newer push still waits for a VM to run it, and holds its concurrency group until then: the newer run sits pending behind the whole queue. Use if: \${{ !cancelled() }} (add the rest of the condition after &&). A cancelled run then reports the job cancelled, which still blocks a merge.` });
      }
    }
    return out;
  },

  "CI-026"(view, ctx) {
    const out = [];
    for (const c of ctx.budget?.ghCrons ?? []) {
      const w = view.workflows.find((x) => x.path === `.github/workflows/${c.workflow}`);
      if (w && scheduleCrons(w.text).some((x) => x.cron === c.cron)) continue;
      out.push({ rule: "CI-026", file: "(dd-ci-standards budget.yml)", message: `budget.yml registers ${c.workflow} "${c.cron}" for ${ctx.repoName || "this repo"}, which ${w ? "no longer has that schedule" : "no longer exists"}. Remove the line from Doman-Digital/dd-ci-standards budget.yml.` });
    }
    return out;
  },

  "CI-028"(view, ctx) {
    if (ctx.selfHostedRetired ?? HOSTED_JOBS?.self_hosted_retired) return [];
    if (ctx.visibility !== "private") return [];
    const owner = ctx.meta?.owner?.login;
    if (owner && owner !== RUNNER_OWNER) return [];
    const registry = ctx.hostedJobs ?? HOSTED_JOBS;
    if (!registry) return [];
    const name = ctx.repoName;
    const allowed = (registry.jobs ?? []).filter((e) => e.repo === name);
    const out = [];
    const seen = new Set();
    for (const w of view.workflows) {
      if (triggers(w.text).every((t) => t === "workflow_call")) continue;
      const file = w.path.replace(/^\.github\/workflows\//, "");
      for (const j of jobBlocks(w.text)) {
        const runsOn = j.runsOn?.replace(/\s+#.*$/, "");
        const pinned = allowed.find((e) => e.runs_on && e.workflow === file && e.job === j.name);
        if (pinned) {
          seen.add(pinned);
          if (runsOn?.trim() !== pinned.runs_on) {
            out.push({ rule: "CI-028", file: w.path, line: j.runsOnLine, runsOn: pinned.runs_on, message: `job "${j.name}" is pinned to ${pinned.runs_on} in hosted-jobs.json (${pinned.why || "it watches the self-hosted runners"}), but its runs-on is ${runsOn}. Use runs-on: ${pinned.runs_on}, or remove the row.` });
          }
          continue;
        }
        if (!runsOn || !HOSTED_VAR.test(runsOn)) continue;
        const entry = allowed.find((e) => !e.runs_on && e.workflow === file && e.job === j.name);
        if (!entry) {
          out.push({ rule: "CI-028", file: w.path, line: j.runsOnLine, message: `job "${j.name}" runs on CI_RUNNER_HOSTED, GitHub's included minutes, but ${name || "this repo"} ${file} ${j.name} is not in dd-ci-standards hosted-jobs.json. Register it, with its measured minutes, in the same change; unregistered jobs use dd-ci-01.` });
          continue;
        }
        seen.add(entry);
        if (!sameExpr(runsOn, HOSTED_RUNS_ON)) {
          out.push({ rule: "CI-028", file: w.path, line: j.runsOnLine, runsOn: HOSTED_RUNS_ON, message: `job "${j.name}" is registered for GitHub's minutes but its runs-on is ${runsOn}. Use runs-on: ${HOSTED_RUNS_ON}, so the valve can send it back to dd-ci-01.` });
        }
      }
    }
    // A registered job that no longer uses the variable keeps minutes reserved for nothing.
    for (const e of allowed.filter((x) => !seen.has(x))) {
      out.push({ rule: "CI-028", file: "(dd-ci-standards hosted-jobs.json)", message: `hosted-jobs.json registers ${e.workflow} ${e.job} for ${name}, which does not run on CI_RUNNER_HOSTED. Remove the line, or put the job on ${HOSTED_RUNS_ON}.` });
    }
    return out;
  },

  "REG-007"(view) {
    // Jobs of workflows an organisation ruleset runs on every pull request count: the repo does not hold them.
    // Where dd-policy-required runs the policy check here, dd-issue-ref-required runs issue-ref.yml too:
    // dd-repo-registry's org-rulesets test pins both to exactly the same repos. GitHub's branch rules list only
    // active rules, so while dd-issue-ref-required sat at evaluate (14 to 21 November 2026) its job ran and
    // reported `issue-ref`, the registry required it, and this rule, seeing no producer, failed every PR in
    // those repos (DOM-17778). The file is read from this package, so it is the one the ruleset runs.
    const issueRef = view.orgPolicy === true && ISSUE_REF_WORKFLOW ? [{ path: `${POLICY_RULESET.repo}/${POLICY_RULESET.issueRefPath}`, text: ISSUE_REF_WORKFLOW }] : [];
    const producers = checkProducers([...view.workflows, ...(view.orgWorkflows ?? []), ...issueRef]);
    return (view.required ?? []).filter((c) => !producers(c).length).map((c) => ({ rule: "REG-007", file: "(default branch ruleset)", message: `the ruleset requires the check "${c}", and no workflow job here produces it, so every pull request waits for it forever. Remove it from the required checks, or restore the job.` }));
  },

  "REG-008"(view) {
    if (!view.mergeQueue) return [];
    const producers = checkProducers(view.workflows);
    const out = [];
    const flagged = new Set();
    for (const c of view.required ?? []) {
      for (const w of producers(c)) {
        if (flagged.has(w.path) || triggersOn(w.text, "merge_group")) continue;
        flagged.add(w.path);
        out.push({ rule: "REG-008", file: w.path, line: 1, message: `produces the required check "${c}", and the default branch has a merge queue, but this workflow does not run on merge_group. The queue waits for the check on its own run, so every queued pull request stalls until it times out. Add merge_group: under on:, and keep anything live (a deploy, a sweep with credentials) to push, schedule or a manual run.` });
      }
    }
    return out;
  },

  "SEC-008"(view) {
    const top = /^permissions:[ \t]*(?:[^#\n]*)(?:#.*)?$/m;
    // A reusable workflow has no top-level block when one of its jobs must hold
    // the permission its caller grants (cloudflare-deploy.yml's `superseded`
    // job cancels the run, and a top-level block would be that job's default).
    // Then every job states its permissions or says why it inherits; the marker
    // is `# dd: inherit-permissions <reason>` inside the job.
    const inherits = (w) =>
      triggers(w.text).length > 0 &&
      triggers(w.text).every((t) => t === "workflow_call") &&
      jobBlocks(w.text).length > 0 &&
      jobBlocks(w.text).every((j) => /^ {4}permissions:/m.test(j.block) || /^ {4}#\s*dd:[ \t]*inherit-permissions[ \t]+\S/m.test(j.block));
    return view.workflows.filter((w) => !top.test(w.text) && !inherits(w)).map((w) => ({ rule: "SEC-008", file: w.path, message: "workflow token permissions are inherited. Declare explicit top-level permissions with only the reads needed; permissions: {} is valid when none are required." }));
  },

  "SEC-001"(view) {
    const out = [];
    for (const w of view.workflows) {
      w.text.split("\n").forEach((line, i) => {
        const m = line.match(/^\s*(?:-\s+)?uses:\s*["']?([^\s"'#]+)/);
        if (!m) return;
        const ref = m[1];
        if (ref.startsWith("./") || ref.startsWith("docker://")) return;
        const [repo, version = ""] = ref.split("@");
        if (repo.split("/")[0].toLowerCase() === "doman-digital") return;
        if (/^[0-9a-f]{40}$/.test(version)) return;
        out.push({ rule: "SEC-001", file: w.path, line: i + 1, message: `${ref} is not pinned to a full commit SHA. A tag can be moved to different code.` });
      });
    }
    return out;
  },

  "SEC-002"(view) {
    if (view.files["pnpm-lock.yaml"] == null) return [];
    const cfg = `${view.files["pnpm-workspace.yaml"] || ""}\n${view.files[".npmrc"] || ""}`;
    const out = [];
    if (!/minimumReleaseAge|minimum-release-age/.test(cfg)) {
      out.push({ rule: "SEC-002", file: "pnpm-workspace.yaml", message: "no minimumReleaseAge: a release published minutes ago installs immediately. Set it (for example 1440, one day), with minimumReleaseAgeExclude: [\"@domandigital/*\"] so our own releases install at once, as in the Renovate preset." });
    }
    if (/dangerouslyAllowAllBuilds:\s*true|dangerously-allow-all-builds\s*=\s*true/.test(cfg)) {
      out.push({ rule: "SEC-002", file: "pnpm-workspace.yaml", message: "dangerouslyAllowAllBuilds lets every dependency run install scripts. List the few that need it instead." });
    }
    return out;
  },

  "SEC-003"(view) {
    const renovate = ["renovate.json", "renovate.json5", ".renovaterc", ".renovaterc.json", ".github/renovate.json", ".github/renovate.json5"]
      .map((f) => [f, view.files[f]])
      .find(([, t]) => t != null);
    const dependabot = view.files[".github/dependabot.yml"] ?? view.files[".github/dependabot.yaml"];
    if (renovate) {
      const [f, t] = renovate;
      if (/Doman-Digital\/ci-standards\b/.test(t)) {
        return [{ rule: "SEC-003", file: f, message: "extends Doman-Digital/ci-standards, the repo's old name. Use github>Doman-Digital/dd-ci-standards//default.json#v1." }];
      }
      return [];
    }
    if (dependabot != null) return [];
    return [{ rule: "SEC-003", file: "renovate.json", message: 'no Renovate or Dependabot config, so security fixes never arrive as PRs. Add renovate.json with { "extends": ["github>Doman-Digital/dd-ci-standards//default.json#v1"] }.' }];
  },

  "SEC-004"(view) {
    if (!Array.isArray(view.paths)) return [];
    return view.paths.filter(isSecretFile).map((file) => ({
      rule: "SEC-004",
      file,
      message: "is tracked by git. Treat every value in it as leaked: rotate them, then `git rm --cached` the file. Deleting it later leaves it readable in history.",
    }));
  },

  "SEC-005"(view) {
    const patterns = ignorePatterns(view.files[".gitignore"] || "");
    const missing = MUST_IGNORE.filter((name) => !patterns.some((re) => re.test(name)));
    if (!missing.length) return [];
    return [{ rule: "SEC-005", file: ".gitignore", message: `does not ignore ${missing.join(", ")}. \`dd adopt\` adds the lines (.env, .env.*, .dev.vars, .doppler-token, with the examples kept).` }];
  },

  "SEC-006"(view, ctx) {
    if (orgPolicyRuns(view, ctx) || view.workflows.some((w) => w.text.includes(POLICY_CALL) || /gitleaks/i.test(w.text))) return [];
    return [{ rule: "SEC-006", file: ".github/workflows/ci-standards-policy.yml", message: "no workflow scans pull requests for secrets. Call the policy check (it runs gitleaks on every PR), or run gitleaks in the repo's own CI." }];
  },

  "SEC-007"(view) {
    const out = [];
    for (const w of view.workflows) {
      if (!CF_DEPLOY.test(w.text)) continue;
      w.text.split("\n").forEach((line, i) => {
        if (!CF_SECRET.test(line)) return;
        out.push({
          rule: "SEC-007",
          file: w.path,
          line: i + 1,
          message: "the Cloudflare token comes from a GitHub secret, a long-lived copy nothing rotates. Deploy through dd-ci-standards' cloudflare-deploy.yml, which fetches a narrow token from Doppler with the repo's GitHub identity, then delete the secret. Client sites move off Cloudflare's GitHub app (Workers Builds) to the same deploy (DOM-1644).",
        });
      });
    }
    return out;
  },

  "SEC-011"(view) {
    // A test never holds a client's production email key (synthetic standard O2, DOM-18589). Read per job: a job with
    // a test step fails when it reads RESEND_API_KEY from a production config, runs a test under a production Doppler
    // config, or passes the RESEND_API_KEY secret. A deploy job that pushes the key to the Worker has no test step.
    const out = [];
    for (const w of view.workflows) {
      // Started only by hand: a person's one deliberate run, such as a launch's single live booking on production.
      const on = triggers(w.text);
      if (on.length && on.every((t) => t === "workflow_dispatch")) continue;
      for (const job of jobBlocks(w.text)) {
        if (job.reusable) continue;
        const lines = codeLines(job.block);
        const steps = [];
        lines.forEach((l, i) => { if (/^\s*- /.test(l)) steps.push(stepAround(lines, i)); });
        const tests = steps.filter((s) => EMAIL_TEST_RUN.test(s.text));
        if (!tests.length) continue;
        const at = (index) => job.line + index;
        lines.forEach((l, i) => {
          if (/\bRESEND_API_KEY\b/.test(l) && /\bdoppler\b/.test(l) && PROD_CONFIG.test(l)) {
            out.push({ rule: "SEC-011", file: w.path, line: at(i), message: "a test job reads the client's production RESEND_API_KEY. Test email uses up the client's own sending allowance, which their customers' confirmations need (a barber's site ran out on 22 Nov 2026). Send to the fake Resend on pull request and deploy runs, and real test email only from the nightly run with E2E_RESEND_API_KEY, Doman Digital's sending-only key for that client, from its staging config (synthetic standard O2)." });
          } else if (/\$\{\{\s*secrets\.RESEND_API_KEY\s*\}\}/.test(l)) {
            out.push({ rule: "SEC-011", file: w.path, line: at(i), message: "a test job is handed the RESEND_API_KEY secret, which is the client's own sending allowance. Use E2E_RESEND_API_KEY (Doman Digital's sending-only key for the client) for the nightly run and the fake Resend for every other run (synthetic standard O2)." });
          }
        });
        for (const s of tests) {
          const run = s.text.split("\n").findIndex((l) => /\bdoppler\s+run\b/.test(l) && PROD_CONFIG.test(l));
          if (run >= 0) out.push({ rule: "SEC-011", file: w.path, line: at(s.start + run), message: "a test runs under a production Doppler config, so it holds every production secret, the client's RESEND_API_KEY among them. Run tests under the staging config (synthetic standard O2)." });
        }
      }
    }
    return out;
  },

  "FW-004"(view) {
    const out = [];
    const PINNED = /^(?:v\d+(?:\.\d+){0,2}|[0-9a-f]{40})$/;
    for (const w of workflowText(view)) {
      codeLines(w.text).forEach((l, i) => {
        const m = l.match(HOUSE_USES);
        if (m && !PINNED.test(m[2])) out.push({ rule: "FW-004", file: w.path, line: i + 1, message: `${m[1]}@${m[2]} follows a branch, which moves without a release and breaks the day it is deleted. Use @v1, a release tag or a full commit SHA.` });
      });
    }
    return out;
  },

  "CI-034"(view) {
    // A workflow that runs psi-gate measures a deploy; dd-relay must not read it as one (DOM-17811).
    const out = [];
    for (const w of view.workflows) {
      if (!/psi-gate@/.test(codeLines(w.text).join("\n"))) continue;
      const name = /^name:\s*["']?(.*?)["']?\s*$/m.exec(w.text)?.[1] ?? "";
      const file = w.path.split("/").pop() ?? "";
      if (/deploy/i.test(name) || /deploy/i.test(file)) {
        out.push({ rule: "CI-034", file: w.path, line: 1, message: `runs psi-gate but is named like a deploy ("${/deploy/i.test(name) ? name : file}"), so dd-relay reads its runs as deploys: a slow page pages #alerts as a failed release and a green run can settle a Linear issue. Name it without "deploy" (for example "PageSpeed live", psi.yml).` });
      }
    }
    return out;
  },

  "CI-033"(view) {
    // No Lighthouse in CI: scores come only from PageSpeed against the deployed URL (founder, DOM-17811).
    const out = [];
    for (const w of view.workflows) {
      const code = codeLines(w.text);
      code.forEach((line, i) => {
        const m = RUNS_LIGHTHOUSE.exec(line);
        if (m) out.push({ rule: "CI-033", file: w.path, line: i + 1, message: `runs Lighthouse ("${m[0].trim()}"). CI runs no Lighthouse: performance, accessibility, best-practice and SEO scores come from PageSpeed against the deployed URL after the deploy (Doman-Digital/dd-ci-standards/.github/actions/psi-gate@v1). Keep axe for accessibility in CI, and remove this.` });
      });
    }
    for (const name of LHCI_CONFIGS) {
      if (view.files?.[name]) out.push({ rule: "CI-033", file: name, message: "is a Lighthouse CI config. CI runs no Lighthouse; scores come from PageSpeed after the deploy (psi-gate@v1). Delete it with the step that read it." });
    }
    return out;
  },

  "CI-045"(view, ctx) {
    // Where the capsule and metrics live is the registry's storage: block, read through the dd-storage resolver. A script
    // or workflow that spells the bucket, a working-copy folder or the retired _metrics prefix is a second copy (DOM-438).
    const cfg = ctx.storageDrift ?? STORAGE_DRIFT;
    const pattern = storageNamePattern(cfg);
    if (!pattern) return [];
    const allowed = (path) => (cfg.allow ?? []).some((a) => (!a.repo || a.repo === ctx.repoName) && (a.path === path || (a.path.endsWith("/") && path.startsWith(a.path))));
    const files = [
      ...view.workflows.map((w) => ({ path: w.path, lines: codeLines(w.text) })),
      ...(view.scripts ?? []).filter((s) => isScriptFile(s.path, s.text) && !EXEMPT_PATH.test(s.path)).map((s) => ({
        path: s.path,
        lines: s.text.split("\n").map((l) => (COMMENT_LINE.test(l) ? "" : l)),
      })),
    ];
    const out = [];
    for (const f of files) {
      if (allowed(f.path)) continue;
      f.lines.forEach((line, i) => {
        const m = pattern.exec(line);
        if (m) out.push({ rule: "CI-045", file: f.path, line: i + 1, message: `names where the capsule or metrics live ("${m[0].trim()}"). That is \`storage:\` in dd-repo-registry, read through claude-kit's resolver: \`dd-storage get <key>\` in shell, dd_storage.get() in Python, dd-storage.mjs in Node. Ask it for the bucket, a prefix or the working-copy folder instead of spelling them out. A file that has to name them goes on the allow list in dd-ci-standards storage-drift.json, with its reason.` });
      });
    }
    return out;
  },

  "CI-046"(view) {
    // Square's card form can open the issuer's 3-D Secure check ("confirm it's you") in a frame and post a form into it. The
    // bank's host differs for every bank, so only the bare `https:` source in frame-src and form-action lets it through.
    // 19 November 2026 (DOM-930): a barber studio's /book page blocked it and real bookings failed; the Sandbox run never shows a
    // bank step. This reads the policy as source text (a string, a template, a _headers file, a builder fed a flag); it
    // cannot tell which path gets which policy, so it asks that the repo defines one that allows https: in both.
    const files = (view.csp ?? []).filter((f) => !CSP_SKIP_PATH.test(f.path) && !EXEMPT_PATH.test(f.path));
    const loaders = files.filter((f) => SQUARE_SDK.test(cspLines(f.text).join("\n")));
    if (!loaders.length) return [];
    const out = [];
    const verdicts = files.map((f) => ({ f, v: cspFileVerdict(f) })).filter((x) => x.v);
    if (verdicts.length && !verdicts.some((x) => x.v.frame && x.v.form)) {
      const named = verdicts.map(({ f, v }) => `${f.path} (${[!v.frame && "frame-src", !v.form && "form-action"].filter(Boolean).join(" and ")} lack https:)`).join("; ");
      out.push({ rule: "CI-046", file: loaders[0].path, message: `loads Square's Web Payments SDK, but no Content-Security-Policy in the repo allows \`https:\` in both frame-src and form-action: ${named}. The card issuer's 3-D Secure frame and form post are blocked, so a customer whose bank asks for a check cannot pay (a barber studio's booking page, 19 November 2026: real bookings failed, the Sandbox test never shows a bank step). Add \`https:\` to frame-src and form-action on the checkout page's policy; keep script-src locked. docs/square-checkout.md in claude-kit has the lesson.` });
    }
    // Two policies on one response are both enforced, so a relaxed /book policy stacked on a site-wide one still blocks.
    for (const f of files) {
      if (/(^|\/)_headers$/.test(f.path)) {
        for (const p of stackedHeaderBlocks(f.text)) out.push({ rule: "CI-046", file: f.path, message: `sets Content-Security-Policy for ${p} as well as an earlier block that reaches the same URLs. Both are enforced, so the stricter one wins and the relaxed policy does nothing. Put \`! Content-Security-Policy\` first in the later block to detach the earlier one.` });
      } else if (/_headers/.test(f.text) && /\.(?:m?js|cjs|ts|mts)$/.test(f.path)) {
        const code = cspLines(f.text).join("\n");
        const detaches = (code.match(/!\s*Content-Security-Policy/gi) ?? []).length;
        const sets = (code.match(/Content-Security-Policy["'`]?\s*:/gi) ?? []).length;
        if (sets > 1 + detaches) out.push({ rule: "CI-046", file: f.path, message: `writes a _headers file with ${sets} Content-Security-Policy headers and ${detaches} \`! Content-Security-Policy\` detach${detaches === 1 ? "" : "es"}. A second policy on a path that already has one is enforced beside it, not instead of it. Detach the first with \`! Content-Security-Policy\` before setting the second.` });
      }
    }
    return out;
  },

  "CI-035"(view, ctx) {
    // A workflow that starts a run on its own has a priced row in budget.yml (DOM-17682).
    if (!registerApplies(ctx)) return [];
    const out = [];
    for (const w of view.workflows) {
      const events = costedEvents(w.text);
      if (!events.length) continue;
      const row = rowOf(ctx, w);
      const name = workflowFile(w);
      const repo = ctx.repoName || "this repo";
      if (!row) {
        out.push({ rule: "CI-035", file: w.path, message: `has no row in dd-ci-standards budget.yml under ${repo} workflows: ({workflow, events, runner_class, per_run_usd, runs_a_month, owner, reason}). Add ${name} with what one run costs and how many runs a month, in the change that adds it; the declared totals are tested against the monthly budget.` });
        continue;
      }
      const bad = rowProblems(row);
      if (bad.length) out.push({ rule: "CI-035", file: w.path, message: `its budget.yml row does not price it: ${bad.join(", ")} missing or not valid.` });
      const unlisted = events.filter((e) => Array.isArray(row.events) && !row.events.includes(e));
      if (unlisted.length) out.push({ rule: "CI-035", file: w.path, message: `starts on ${unlisted.join(", ")}, which its budget.yml row does not list in events. A new trigger is new demand: add it to the row and re-price per_run_usd and runs_a_month.` });
    }
    return out;
  },

  "CI-043"(view, ctx) {
    // A declared price per run far from the measured one hides what a workflow really costs: the monorepo's ci.yml was
    // declared at $0.0292 a run and measured $0.157 (DOM-17629), so the envelope test passed on a number about five times
    // too low. A row that records a measured price (measured_per_run_usd, with measured_on) must declare one within half of it.
    if (!registerApplies(ctx)) return [];
    const out = [];
    const where = "(dd-ci-standards budget.yml)";
    const repo = ctx.repoName || "this repo";
    for (const row of ctx.budget.workflows) {
      if (!("measured_per_run_usd" in row)) continue;
      const m = row.measured_per_run_usd;
      if (!Number.isFinite(m) || m <= 0) {
        out.push({ rule: "CI-043", file: where, message: `budget.yml measured_per_run_usd for ${row.workflow} in ${repo} is not a number above 0.` });
        continue;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.measured_on || "")) {
        out.push({ rule: "CI-043", file: where, message: `budget.yml records a measured price for ${row.workflow} in ${repo} with no measured_on (the date it was measured, YYYY-MM-DD), so nobody can tell how old it is.` });
      }
      if (!Number.isFinite(row.per_run_usd)) continue; // CI-035 reports a row with no price
      if (Math.abs(row.per_run_usd - m) > PRICE_TOLERANCE * m) {
        out.push({ rule: "CI-043", file: where, message: `budget.yml declares $${row.per_run_usd} a run for ${row.workflow} in ${repo} but records a measured $${m}${row.measured_on ? ` (${row.measured_on})` : ""}: more than ${PRICE_TOLERANCE * 100}% apart. Set per_run_usd (and runs_a_month) to the measured price, with the reason. The daily ledger in dd-repo-registry (BUD-004) publishes the live figure in ledger.json, under workflow_costs.` });
      }
    }
    return out;
  },

  "CI-036"(view, ctx) {
    // A row that prices a workflow or an event that is gone would keep counting, and keep hiding real headroom.
    if (!registerApplies(ctx)) return [];
    const out = [];
    for (const row of ctx.budget.workflows) {
      const w = view.workflows.find((x) => workflowFile(x) === row.workflow);
      const where = "(dd-ci-standards budget.yml)";
      const repo = ctx.repoName || "this repo";
      if (!w) {
        // A new workflow's row has to land before the workflow does (CI-035), so for a few days it prices a file main
        // does not have. pending_until says so. Without it, or past its date, or set too far ahead, the row still fails.
        const daysLeft = (Date.parse(row.pending_until) - Date.parse(ctx.today)) / 86_400_000;
        if (daysLeft >= 0 && daysLeft <= PENDING_ROW_DAYS) {
          out.push({ rule: "CI-036", report: true, file: where, message: `budget.yml prices ${row.workflow} for ${repo}, which is not there yet. The row is pending until ${row.pending_until} and fails after that.` });
          continue;
        }
        out.push({ rule: "CI-036", file: where, message: `budget.yml prices ${row.workflow} for ${repo}, which no longer exists. Remove the row from Doman-Digital/dd-ci-standards budget.yml.` });
        continue;
      }
      const events = costedEvents(w.text);
      if (!events.length) {
        out.push({ rule: "CI-036", file: where, message: `budget.yml prices ${row.workflow} for ${repo}, which starts on no event of its own (workflow_call only): its cost is in its caller's row. Remove this row.` });
        continue;
      }
      const gone = (row.events ?? []).filter((e) => !events.includes(e));
      if (gone.length) out.push({ rule: "CI-036", file: where, message: `budget.yml prices ${row.workflow} for ${repo} on ${gone.join(", ")}, which the workflow no longer starts on. Remove it from events and re-price the row.` });
    }
    return out;
  },

  "CI-042"(view) {
    // A workflow cron more often than every 30 minutes needs a dated reason on the same line or the line above. A Worker's
    // own cron is ordinary; one in front of a container is CI-044's.
    const out = [];
    for (const w of [...view.workflows, ...(view.actions || [])]) {
      const lines = w.text.split("\n");
      for (const { cron } of scheduleCrons(w.text)) {
        const gap = cronGapMinutes(cron);
        if (gap === null || gap >= AWAKE_CRON_MINUTES) continue;
        const i = lines.findIndex((l) => !isCommentLine(l) && l.includes(cron));
        if (i >= 0 && !datedReason(lines, i)) out.push({ rule: "CI-042", file: w.path, line: i + 1, message: `a cron of "${cron}" fires ${gap === 1 ? "every minute" : `every ${gap} minutes`}, more often than every ${AWAKE_CRON_MINUTES}. ${AWAKE_FIX}` });
      }
    }
    return out;
  },

  "CI-044"(view, ctx) {
    // The always-on ban (founder, 17 November 2026): a keep-warm or keep-alive switch set on, a minimum instance count above
    // zero, or a cron in front of a container more often than every 30 minutes needs a founder approval, in the file and in
    // the register. No warn-first period.
    const out = [];
    const read = (path, text, crons) => {
      const lines = text.split("\n");
      const check = (i, what, code) => {
        const a = approvalAt(lines, i);
        if (!a) out.push({ rule: "CI-044", file: path, line: i + 1, message: `${what}: \`${code}\`. It has no founder approval. ${BAN_FIX}` });
        else if (!registered(ctx, path, a)) out.push({ rule: "CI-044", file: path, line: i + 1, message: `${what} carries a founder approval of ${a.date} at GBP ${a.gbp} a month, but dd-repo-registry costs.yaml (always_on, projected into dd-ci-standards always-on.json) has no matching row for ${ctx.repoName || "this repo"} ${path}. The register must carry the same approval. ${BAN_FIX}` });
      };
      lines.forEach((line, i) => {
        if (isCommentLine(line)) return;
        const code = codeOf(line);
        for (const { re, what } of KEEP_AWAKE) if (re.test(code)) check(i, what, code.trim());
      });
      for (const cron of new Set(crons)) {
        const gap = cronGapMinutes(cron);
        if (gap === null || gap >= AWAKE_CRON_MINUTES) continue;
        const i = lines.findIndex((l) => !isCommentLine(l) && l.includes(cron));
        if (i >= 0) check(i, `a cron of "${cron}" in front of a container fires ${gap === 1 ? "every minute" : `every ${gap} minutes`}, which keeps it awake`, cron);
      }
    };
    for (const w of [...view.workflows, ...(view.actions || [])]) read(w.path, w.text, []);
    for (const f of view.wrangler || []) {
      if (!f.text) continue;
      read(f.path, f.text, /\[\[containers\]\]|["']containers["']\s*:/.test(f.text) ? wranglerCrons(f.path, f.text) : []);
    }
    return out;
  },

  "CI-049"(view) {
    // A container must be certain to stop once idle (founder, 23 December 2026). Read from a checkout only.
    const out = [];
    for (const f of view.containers ?? []) {
      if (EXEMPT_PATH.test(f.path)) continue;
      const gaps = containerStopGaps(f.text);
      if (!gaps.length) continue;
      const line = f.text.split("\n").findIndex((l) => CONTAINER_CLASS.test(l)) + 1;
      out.push({ rule: "CI-049", file: f.path, line: line || 1, message: `this container is not certain to stop once idle, so it can be billed around the clock: ${gaps.join("; ")}. sleepAfter is not enough: its clock restarts when the object reloads, an open request never counts as idle, and the stop is only a request. Copy the pattern and its tests from meridian deploy/cloudflare (src/index.ts, test/idle-stop.test.mjs).` });
    }
    return out;
  },

  "CI-037"(view, ctx) {
    // A job whose cap is over ten minutes runs on merge, in the merge queue or on a schedule, not on every pull request push.
    // Only jobs in this repo's own workflows are read: a workflow called from another repo (playwright-journeys.yml@v1) is not followed.
    const out = [];
    if (!orgPays(ctx)) return out;
    for (const w of view.workflows) {
      const events = triggers(w.text).filter((t) => PULL_REQUEST_EVENTS.includes(t));
      if (!events.length) continue;
      for (const p of placedJobs(view, w, events)) {
        if (p.offPullRequest) continue;
        const minutes = timeoutOf(p.job);
        if (minutes === null || minutes <= LONG_JOB_MINUTES) continue;
        if (prExempt(ctx, w, p)) continue;
        out.push({ rule: "CI-037", file: p.file, line: p.job.line, message: `job ${jobLabel(p)} may run ${minutes} minutes (timeout-minutes) on every pull request push. A job over ${LONG_JOB_MINUTES} minutes runs on merge to main, in the merge queue or on a schedule (give it an \`if:\` on github.event_name, or a "queue" entry in the tier map). ${ROW_FIX}` });
      }
    }
    return out;
  },

  "CI-038"(view, ctx) {
    // The browser tier is queue-only (Doman-Digital#1777): no browser starts on a pull request. Workflows called from other repos are not followed.
    const out = [];
    if (!orgPays(ctx)) return out;
    for (const w of view.workflows) {
      const events = triggers(w.text).filter((t) => PULL_REQUEST_EVENTS.includes(t));
      if (!events.length) continue;
      for (const p of placedJobs(view, w, events)) {
        if (p.offPullRequest) continue;
        const step = stepsOf(p.job.block).find((s) => !excludesEvents(s.cond, events) && BROWSER_STEP.test(s.text.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n")));
        if (!step) continue;
        out.push({ rule: "CI-038", file: p.file, line: p.job.line + step.line, message: `job ${jobLabel(p)} starts a browser (Playwright, Chromium, Puppeteer or Cypress) on every pull request push. Browser checks run in the merge queue, on a schedule or by hand; a phone-first pass costs about 40 minutes a run. Move it behind \`github.event_name != 'pull_request'\` or a "queue" tier. ${ALLOW_FIX("CI-038")}` });
      }
    }
    return out;
  },

  "CI-039"(view, ctx) {
    // macOS minutes cost ten times a Linux minute: dispatch or schedule only, never push or pull request.
    const out = [];
    if (!orgPays(ctx)) return out;
    for (const w of view.workflows) {
      const events = triggers(w.text).filter((t) => PUSH_EVENTS.includes(t));
      if (!events.length) continue;
      for (const p of placedJobs(view, w, events)) {
        if (p.offPullRequest) continue;
        if (!p.job.runsOn || !MAC_RUNNER.test(p.job.runsOn)) continue;
        out.push({ rule: "CI-039", file: p.file, line: p.job.runsOnLine || p.job.line, message: `job ${jobLabel(p)} runs on ${p.job.runsOn} in a workflow that starts on ${events.join(" and ")}. macOS minutes are billed at about ten times a Linux minute: run it on workflow_dispatch or a schedule (an \`if:\` on github.event_name), not on every push. ${ALLOW_FIX("CI-039")}` });
      }
    }
    return out;
  },

  "CI-032"(view) {
    // view.pins is read before the rules run (lib/pins.mjs); null when it could not be.
    if (!view.pins) return [];
    const out = [];
    for (const w of workflowText(view)) {
      codeLines(w.text).forEach((l, i) => {
        const pin = shaPinOf(l);
        if (!pin || view.pins[pin.key] !== "orphaned") return;
        out.push({ rule: "CI-032", file: w.path, line: i + 1, message: `${pin.key} names a commit that no branch or tag of ${pin.repo} contains (its history was rewritten or the branch deleted), so GitHub answers "workflow was not found" and this workflow never starts. Pin @v1, a release tag, or a SHA on ${pin.repo}'s default branch.` });
      });
    }
    return out;
  },

  "CI-040"(view, ctx) {
    // The merge queue's browser tier stays on GitHub-hosted runners (DOM-17865): the caller names it in a TIERS map, and
    // each of those jobs (and the jobs of a local reusable workflow it calls) reads vars.CI_RUNNER_BROWSER for runs-on.
    const out = [];
    if (!orgPays(ctx) || ctx.visibility !== "private") return out;
    for (const w of view.workflows) {
      if (!hasEvent(w, ["merge_group"])) continue;
      const tier = queueJobs(w.text);
      if (!tier.size) continue;
      for (const p of placedJobs(view, w, ["merge_group"])) {
        // placedJobs follows a reusable call; the tier names the caller job, so test against the outermost job's name.
        const top = p.via ? p.via.split(" / ")[0] : p.job.name;
        if (!tier.has(top)) continue;
        if (!p.job.runsOn || BROWSER_RUNNER.test(p.job.runsOn)) continue;
        out.push({ rule: "CI-040", file: p.file, line: p.job.runsOnLine || p.job.line, message: `job ${jobLabel(p)} is in the merge queue's browser tier (the TIERS map in ${w.path}) but runs on ${p.job.runsOn}. Use runs-on: \${{ vars.CI_RUNNER_BROWSER || 'ubuntu-latest' }}: the runner valve keeps that variable on GitHub-hosted runners until the $0 stop, because the browser tier took 148 to 303 minutes an entry on dd-ci-ephemeral against the queue's 90-minute limit (DOM-17822). ${ALLOW_FIX("CI-040")}` });
      }
    }
    return out;
  },

  "CI-041"(view, ctx) {
    // A job that runs on a pull request or in the merge queue and may run over ten minutes has its expected minutes in
    // its workflow's budget.yml row (job_minutes). CI-003 covers a missing cap and CI-037 a long job on every pull request
    // push; neither says how long an exempt job, or a merge-queue job, is meant to take, so it could double under its cap.
    if (!registerApplies(ctx)) return [];
    const out = [];
    for (const w of view.workflows) {
      const prEvents = triggers(w.text).filter((t) => PULL_REQUEST_EVENTS.includes(t));
      const queue = hasEvent(w, ["merge_group"]);
      if (!prEvents.length && !queue) continue;
      const row = rowOf(ctx, w);
      const onGate = new Map();
      if (prEvents.length) {
        for (const p of placedJobs(view, w, prEvents)) if (!p.offPullRequest) onGate.set(`${p.file} ${jobLabel(p)}`, { p, on: "every pull request push" });
      }
      if (queue) {
        for (const p of placedJobs(view, w, ["merge_group"])) {
          if (p.offPullRequest) continue;
          const k = `${p.file} ${jobLabel(p)}`;
          onGate.set(k, { p, on: onGate.has(k) ? "every pull request push and in the merge queue" : "every merge queue entry" });
        }
      }
      for (const { p, on } of onGate.values()) {
        const cap = capMinutes(p.job);
        if (cap === null || cap <= LONG_JOB_MINUTES) continue;
        const expected = expectedMinutes(row, p);
        const at = { rule: "CI-041", file: p.file, line: p.job.line };
        if (expected === null) {
          out.push({ ...at, message: `job ${jobLabel(p)} may run ${cap} minutes on ${on} and has no expected duration. A job whose cap is over ${LONG_JOB_MINUTES} minutes needs its expected minutes in dd-ci-standards budget.yml, under ${ctx.repoName || "this repo"} workflows: ${workflowFile(w)}, as job_minutes: { ${p.via ? `"${jobLabel(p)}"` : p.job.name}: <minutes> } (its measured median, so a job that grows under its cap is seen), or a timeout-minutes of ${LONG_JOB_MINUTES} or less.` });
        } else if (!Number.isFinite(expected) || expected <= 0 || expected > cap) {
          out.push({ ...at, message: `job ${jobLabel(p)} has ${JSON.stringify(expected)} expected minutes in budget.yml job_minutes against a cap of ${cap}: the figure must be a number above 0 and no higher than the cap, or the job is cancelled before it is meant to finish.` });
        }
      }
      // A figure for a job that is gone would keep a stale baseline in the ledger, as CI-036 does for a row.
      if (row?.job_minutes && typeof row.job_minutes === "object") {
        const known = new Set(placedJobs(view, w, []).flatMap((p) => [jobLabel(p), p.job.name, p.via ? p.via.split(" / ")[0] : p.job.name]));
        for (const key of Object.keys(row.job_minutes)) {
          if (!known.has(key)) out.push({ rule: "CI-041", file: "(dd-ci-standards budget.yml)", message: `budget.yml job_minutes for ${workflowFile(w)} in ${ctx.repoName || "this repo"} names ${key}, which is no longer a job of that workflow. Remove it.` });
        }
      }
    }
    return out;
  },

  "FW-003"(view) {
    const out = [];
    const PIN = /dd-ci-standards(?:\/[^@\s"'#]*)?@v\d+\.\d+[.\d]*|dd-ci-standards\/\/default\.json#v\d+\.\d+[.\d]*/i;
    for (const w of view.workflows) {
      codeLines(w.text).forEach((l, i) => {
        const m = l.match(PIN);
        if (m) out.push({ rule: "FW-003", file: w.path, line: i + 1, message: `${m[0]} pins the rulebook to one release, so this repo stops getting new rules and registrations. Use @v1, which moves with every release.` });
      });
    }
    for (const f of ["renovate.json", "renovate.json5", ".renovaterc", ".renovaterc.json", ".github/renovate.json", ".github/renovate.json5"]) {
      const m = (view.files[f] || "").match(PIN);
      if (m) out.push({ rule: "FW-003", file: f, message: `${m[0]} pins the Renovate preset to one release. Use #v1.` });
    }
    return out;
  },

  "SEC-009"(view, ctx) {
    // Signs in to Doppler with the repo's GitHub identity: passes the variable
    // to the action's doppler-identity-id input itself, or calls the shared
    // deploy, which does so in the caller's repo. Merely reading the variable
    // (policy.yml hands it to the doctor) is not a sign-in.
    // A reusable workflow (only workflow_call) signs in as its caller, so it
    // counts in the caller's repo, not its own.
    const reusable = (text) => triggers(text).every((t) => t === "workflow_call") && triggers(text).length > 0;
    // The command line signs in too: `doppler oidc login` in a run step (dd-repo-registry's
    // minutes-ledger and creds-check did, with a null register row and no variable, and nothing
    // went red for weeks: DOM-17914).
    const signsIn = view.workflows.filter((w) => !reusable(w.text) && (codeLines(w.text).some((l) => /doppler-identity-id:\s*\$\{\{\s*vars\.DOPPLER_IDENTITY_ID\b/.test(l) || /\bdoppler\s+oidc\s+login\b/.test(l)) || callsSharedDeploy(w.text)));
    const repo = ctx.repo || ctx.meta?.full_name;
    if (!signsIn.length || !repo) return [];
    const file = signsIn[0].path;
    const table = ctx.dopplerIdentities ?? DOPPLER_IDENTITIES;
    const row = table?.identities.find((r) => r.repo === inventoryHash(repo));
    // The table covers Doman Digital's Doppler; a client repo signs in to its
    // own workspace, so only the variable is checked there.
    if (table && !row && /^doman-digital\//i.test(repo)) {
      return [{ rule: "SEC-009", file, message: `signs in to Doppler with the repo's GitHub identity, but ${repo} has no row in the Doppler identity register (dd-repo-registry doppler-identities.json). Add the row there (branch and the configs it reads), then run bin/doppler-identity.mjs ${repo} from dd-repo-registry: it creates the identity, sets DOPPLER_IDENTITY_ID and regenerates this repo's projection.` }];
    }
    // A row with no identity recorded cannot be a signing-in repo's: this holds wherever the doctor
    // runs, including where the variables cannot be read (DOM-17914).
    if (table && row && !row.identity && /^doman-digital\//i.test(repo)) {
      return [{ rule: "SEC-009", file, message: `signs in to Doppler, but ${repo}'s row in the Doppler identity register (dd-repo-registry doppler-identities.json) has no identity. Run bin/doppler-identity.mjs ${repo} from dd-repo-registry: it creates the identity, sets DOPPLER_IDENTITY_ID and regenerates this repo's projection.` }];
    }
    // ctx.vars is the repo's variables as the policy job saw them; null when
    // the doctor runs outside Actions, where they cannot be read.
    if (!ctx.vars) return [];
    const live = ctx.vars.DOPPLER_IDENTITY_ID || "";
    if (!live) {
      return [{ rule: "SEC-009", file, message: "signs in to Doppler with vars.DOPPLER_IDENTITY_ID, but the repo has no such variable, so the sign-in fails (\"Input required and not supplied: doppler-identity-id\") and nothing deploys. Run bin/doppler-identity.mjs from dd-repo-registry for this repo: it creates the identity and sets the variable." }];
    }
    if (row?.identity && inventoryHash(live) !== row.identity) {
      return [{ rule: "SEC-009", file, message: "DOPPLER_IDENTITY_ID differs from the registered identity. Set the variable to the identity in dd-repo-registry doppler-identities.json, or correct the row there if the identity was remade." }];
    }
    if (row && !row.identity) {
      return [{ rule: "SEC-009", file, message: "DOPPLER_IDENTITY_ID is set, but the repo's row in dd-repo-registry doppler-identities.json has no identity. Record it there." }];
    }
    return [];
  },

  "SEC-010"(view, ctx) {
    // Doman-Digital repos only: a client's own public repo may say whose site it is, and the
    // registry sweep (PUB-002) checks those against the plain list, which knows whose repo is whose.
    const repo = ctx.repo || ctx.meta?.full_name;
    const list = ctx.publicNames ?? PUBLIC_NAMES;
    if (!repo || !/^doman-digital\//i.test(repo) || !list) return [];
    let added = ctx.added ?? null;
    if (!added) {
      try {
        added = pullRequestAdditions(ctx);
      } catch (err) {
        return [{ rule: "SEC-010", file: "(pull request)", message: `could not read what this pull request adds (${String(err.message).split("\n")[0].slice(0, 160)}), so it was not checked for names. Unverified is not a pass: push again to re-run it.` }];
      }
    }
    if (!added) return [];
    const hashes = new Set(list.hashes);
    const allow = (list.allow ?? []).map((a) => ({ repo: String(a.repo).toLowerCase(), path: a.path ? new RegExp(a.path) : null, line: a.line ? new RegExp(a.line) : null }));
    const key = repo.toLowerCase();
    const out = [];
    for (const [i, a] of added.entries()) {
      // A two-word name split by a line break (DOM-1643): the join of two adjacent added lines holds a form neither line holds.
      const next = added[i + 1];
      const own = nameFormsOfLine(a.text);
      const nextForms = next?.file === a.file && a.line && next.line === a.line + 1 && a.text.trim() && next.text.trim() ? new Set(nameFormsOfLine(next.text)) : null;
      const wrapped = nextForms ? nameFormsOfLine(`${a.text.trimEnd()} ${next.text.trimStart()}`).filter((f) => !own.includes(f) && !nextForms.has(f)) : [];
      const forms = [...own, ...wrapped].filter((f) => hashes.has(nameHash(list.salt, f)));
      if (!forms.length) continue;
      const allowed = allow.some((x) => (x.repo === "*" || x.repo === key) && (!x.path || x.path.test(a.file)) && (!x.line || x.line.test(a.text)));
      if (allowed) continue;
      out.push({
        rule: "SEC-010",
        file: a.file,
        ...(a.line ? { line: a.line } : {}),
        message: `adds "${forms[0]}", a client, a client's person or a staff member's name, to a public repo${a.line ? "" : " (in the file's path)"}. Name a client by its trade and a person by their role, and take it out of the commit message too (rewrite the branch). A line that has to name one goes on the allow list in dd-repo-registry public-names.yaml, with its reason, and public-names.json here is regenerated.`,
      });
    }
    return out;
  },

  "CF-001"(view, ctx) {
    const registry = ctx.deploys ?? DEPLOYS;
    const repo = ctx.repo || ctx.meta?.full_name;
    if (!registry || !Array.isArray(view.wrangler) || !repo) return [];
    const mine = registry.workers.filter((w) => w.repo && w.repo === inventoryHash(repo));
    const entryFor = (cfg) => mine.find((w) => w.worker === inventoryHash(cfg.name));
    const out = [];
    for (const cfg of view.wrangler) {
      if (!cfg.name) continue;
      if (!entryFor(cfg)) {
        out.push({ rule: "CF-001", file: cfg.path, message: `Worker "${cfg.name}" has no deploy path in the Workers register (dd-repo-registry deploys.json). Register it there (actions, workers-builds or retired) and regenerate this repo's projection, in the same change.` });
      }
    }
    // One path per Worker: a repo whose every Worker is built by Cloudflare's
    // GitHub app must not also deploy from Actions. The name printed is the
    // repo's own wrangler config, never a registered value.
    const live = view.wrangler.filter((c) => c.name && entryFor(c)).map((c) => ({ name: c.name, ...entryFor(c) }));
    if (live.length && live.every((w) => w.path === "workers-builds")) {
      for (const wf of view.workflows.filter((w) => deploysToProduction(w.text) || callsSharedDeploy(w.text))) {
        out.push({ rule: "CF-001", file: wf.path, message: "deploys from Actions, but the Workers register says Cloudflare's GitHub app (Workers Builds) deploys this repo. Keep one path: remove this deploy, or move the Worker to actions in the register and disconnect the app." });
      }
    }
    // A Worker named only in an `env.<x>` block of a config (a client site's live Worker, in a subfolder config) has no
    // top-level name, so `live` never sees it. Its register row still says how it deploys, and a row that
    // says actions needs a workflow just the same (DOM-1644). These names are checked for that and for
    // nothing else: an unregistered env name is not a finding.
    const envLive = view.wrangler.flatMap((c) => wranglerEnvNames(c.path, c.text ?? "").map((name) => entryFor({ name }) && { name, ...entryFor({ name }) }).filter(Boolean));
    for (const w of [...live, ...envLive].filter((w) => w.path === "actions")) {
      // `workflow` names the file when wrangler runs inside a script it calls.
      if (w.workflow && view.workflows.some((wf) => wf.path === w.workflow)) continue;
      if (!view.workflows.some((wf) => deploysToProduction(wf.text) || callsSharedDeploy(wf.text))) {
        out.push({ rule: "CF-001", file: ".github/workflows", message: `the Workers register says Actions deploys Worker "${w.name}", but no workflow here deploys it. Add the deploy (cloudflare-deploy.yml), name the workflow in its \`workflow\` field if wrangler runs inside a script, or correct the register.` });
        break;
      }
    }
    return out;
  },

  // CF-002 and CF-003 read dd-repo-registry's cf.* rows (ctx.cfJobs, lib/cf-jobs.mjs). A row names its
  // repo and file in defined_in and its cron in schedule. With no registry on the machine they say nothing.
  "CF-002"(view, ctx) {
    if (!Array.isArray(ctx.cfJobs)) return [];
    const repo = ctx.repo || ctx.meta?.full_name;
    const out = [];
    for (const cfg of view.wrangler || []) {
      for (const cron of cfg.crons || []) {
        const want = normaliseCron(cron);
        if (ctx.cfJobs.some((j) => j.repo === repo && j.path === cfg.path && normaliseCron(j.schedule) === want)) continue;
        out.push({ rule: "CF-002", file: cfg.path, message: `${cfg.path} schedules "${cron}", and dd-repo-registry has no cf.* row for this file with that schedule. Add the row (defined_in ${repo}:${cfg.path}) with its database field, and db_gate if it runs more often than every 15 minutes, in the same change.` });
      }
    }
    return out;
  },

  "CF-003"(view, ctx) {
    if (!Array.isArray(ctx.cfJobs)) return [];
    const repo = ctx.repo || ctx.meta?.full_name;
    const out = [];
    for (const j of ctx.cfJobs) {
      if (j.repo !== repo) continue;
      const gap = cronGapMinutes(j.schedule);
      if (gap === null || gap >= 15) continue;
      const file = `jobs/${j.id}.yaml`;
      if (!j.database) {
        out.push({ rule: "CF-003", file, message: `${j.id} runs every ${gap} minutes and has no database field. Set it to the Neon project id the job reads or writes, or to none, so the rule can tell whether the job keeps the database awake.` });
        continue;
      }
      if (j.database === "none" || j.dbGate) continue;
      out.push({ rule: "CF-003", file, message: `${j.id} runs every ${gap} minutes and reads Neon project ${j.database}, but has no db_gate. Name the cheap check that runs before Postgres (a due-time check in the Worker's own state, a cache, or a no-op when nothing has changed) in the same change.` });
    }
    return out;
  },

  "CF-004"(view) {
    // Source maps of an OpenNext app stay off Cloudflare, or a release is refused once they pass its limit.
    const out = [];
    for (const cfg of view.openNext ?? []) {
      const gaps = sourceMapGaps(cfg.path, cfg.text);
      if (gaps.length) out.push({ rule: "CF-004", file: cfg.path, message: `${gaps.join("; ")}, so each release sends this OpenNext app's source maps to Cloudflare, which refuses the release once they pass its size limit. Add "upload_source_maps": false at the top level. The code that runs stays the same. To keep readable errors, send the maps to Sentry in the build.` });
    }
    // Only a repo with an OpenNext app is read, and a dry run may make the map: that is how it reaches Sentry.
    if (view.openNext?.length) {
      for (const f of view.sourceMapFlags ?? [...view.workflows, ...(view.actions ?? [])]) {
        for (const line of sourceMapFlagLines(f.path, f.text)) out.push({ rule: "CF-004", file: f.path, line, message: "a deploy passes --upload-source-maps, which overrides the config and sends the source maps to Cloudflare. Make the map in a `wrangler deploy --dry-run --upload-source-maps --outdir` first, send that to Sentry, and deploy without the flag." });
      }
    }
    return out;
  },

  "PKG-001"(view, ctx) {
    // ctx.craft comes from lib/craft.mjs: the network is read before the
    // rules, never inside them. Unknown (no ctx.craft, or npm unreachable)
    // reports nothing; the doctor says so in a note.
    const c = ctx.craft;
    if (!c || c.error) return [];
    const out = [];
    const seen = new Set();
    for (const v of c.versions) {
      if (v.catalogue !== "none" && compareCatalogue(v.catalogue, c.floor) >= 0) continue;
      const key = `${v.lockfile}:${v.version}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const where = c.versions.filter((x) => x.lockfile === v.lockfile && x.version === v.version).map((x) => x.importer);
      const carries = v.catalogue === "none" ? "carries no catalogue" : `carries catalogue ${v.catalogue}`;
      out.push({
        rule: "PKG-001",
        file: v.lockfile,
        message: `@domandigital/craft ${v.version} (${where.join(", ")}) ${carries}, older than ${c.floor}, the oldest copy-check trusts (floors.json). Merge Renovate's house packages PR, or run: ${v.lockfile === "package-lock.json" ? "npm install @domandigital/craft@latest" : "pnpm up -r @domandigital/craft@latest"}`,
      });
    }
    return out;
  },

  "PKG-002"(view) {
    // A nested pnpm project with its own lockfile, inside the root workspace
    // but not one of its packages. Renovate updates that lockfile with
    // `pnpm install --lockfile-only` in the folder and cannot add
    // --ignore-workspace, so pnpm installs the root workspace, exits 0 and
    // leaves the nested lockfile stale (DOM-1273). Only the
    // root's pnpm-workspace.yaml is read: a folder whose nearest one is nested
    // deeper is that file's business.
    if (!Array.isArray(view.paths) || !view.files["pnpm-workspace.yaml"]) return [];
    const globs = workspaceGlobs(view.files["pnpm-workspace.yaml"]);
    const workspaces = new Set(view.paths.filter((f) => /(^|\/)pnpm-workspace\.yaml$/.test(f)).map(dirOf));
    const out = [];
    for (const lock of view.paths.filter((f) => /\/pnpm-lock\.yaml$/.test(f) && !skipPath(f))) {
      const dir = dirOf(lock);
      let up = dir;
      while (up && !workspaces.has(up)) up = dirOf(up);
      if (up !== "" || isMember(dir, globs)) continue;
      out.push({
        rule: "PKG-002",
        file: lock,
        message: `sits inside the root pnpm workspace without being one of its packages. Renovate updates it by running \`pnpm install --lockfile-only\` in ${dir}/, which installs the root workspace instead and leaves this lockfile stale, so the next frozen install fails. Add ${dir}/pnpm-workspace.yaml containing \`packages: []\` to make ${dir}/ a workspace of its own; installs that pass --ignore-workspace behave as before.`,
      });
    }
    return out;
  },

  "PKG-003"(view, ctx) {
    // The site was started with @domandigital/create-site (DOM-18123). The label
    // describes; the proof is `create-site --check` exiting 0 (3 is drift).
    // The check is run before the rules (lib/site-start.mjs) and comes in as
    // ctx.siteStart, as ctx.craft does for PKG-001. Not run, or no verdict
    // (the command would not start, or exited other than 0 or 3): the doctor says so in a note.
    const label = siteLabel(view);
    const how = `Start it with ${SITE_TOOL} (\`dd new\` does; a copied-in live site uses \`create-site --handover --reason "<why>" --programme DOM-n\`), then run \`create-site --check\` until it exits 0.`;
    if (!label) {
      return [{ rule: "PKG-003", file: LABEL_PATH, message: `The start label is missing: nothing shows this site was started with ${SITE_TOOL}, the scaffold that carries the programme gates, the facts, the graph and the SEO tests. ${how}` }];
    }
    const problems = labelProblems(label.text);
    if (problems.length) return problems.map((p) => ({ rule: "PKG-003", file: label.path, message: `The start label ${p}. ${how}` }));
    const check = ctx.siteStart?.check;
    if (!check?.ran) return [];
    if (check.exit === 0) return [];
    const what = check.exit === 3 ? "found work to do: a house file differs from its template, or one is missing" : `refused this folder (${check.output})`;
    return [{ rule: "PKG-003", file: label.path, message: `\`${check.command}\` ${what}. A label alone proves nothing; the site must pass the check. Run it in the repo to see the list, then \`create-site --force\` for template files or fix the site.` }];
  },

  "LIN-001"(view, ctx) {
    // The pull request comes in the context (bin/dd.mjs reads the event
    // file). Outside a pull request run there is none: not checked.
    const pr = ctx.pr;
    if (!pr) return [];
    if (BOT_BRANCH.test(pr.branch || "") || RELEASE_BRANCH.test(pr.branch || "")) return [];
    if ((pr.labels || []).some((l) => String(l).toLowerCase() === NO_ISSUE_LABEL)) return [];
    if (issueKeysOf(pr).named.length) return [];
    // Read live (the issue-ref job, DOM-17635): a re-run of that one job sees the edit, no commit needed.
    const then = pr.live
      ? "Then re-run the failed issue-ref job (`gh run rerun <run id> --failed`, or Re-run failed jobs on the run): it reads the pull request as it is now, in seconds, with no new commit and no CI run."
      : "Then push a commit (`git commit --allow-empty` will do): editing the description or labels does not start this check again, and re-running it reads the old description.";
    return [{ rule: "LIN-001", file: "(pull request)", message: `names no Linear issue. Put \`Closes DOM-123\` or \`Part of DOM-123\` (CRO-7 works too) in the title or description, or start the branch with the key (dom-123-short-name). Work with no issue gets the \`${NO_ISSUE_LABEL}\` label (\`gh pr edit --add-label ${NO_ISSUE_LABEL}\`; \`gh label create ${NO_ISSUE_LABEL}\` first if the repo has none). ${then}` }];
  },

  "LIN-002"(view, ctx) {
    const pr = ctx.pr;
    if (!pr || BOT_BRANCH.test(pr.branch || "")) return [];
    const { foreign } = issueKeysOf(pr);
    if (!foreign.length) return [];
    const many = foreign.length > 1;
    return [{ rule: "LIN-002", file: "(pull request)", message: `has a closing word next to ${foreign.join(", ")} inside a quote or code, and does not claim ${many ? "them" : "it"} as its own. Linear reads closing words even there and will close ${many ? "those issues" : "that issue"} when this merges. When you mention another issue, write \`names DOM-n\`, never \`closes DOM-n\`.` }];
  },

  "REG-003"(view, ctx) {
    if (!view.workflows.length || ctx.repoName === "dd-ci-standards") return [];
    // A caller, or the org ruleset (DOM-17635: a caller is required only where dd-policy-required does not apply).
    if (callsPolicy(view) || orgPolicyRuns(view, ctx)) return [];
    return [{ rule: "REG-003", file: ".github/workflows", message: `has workflows but nothing runs the policy check on its pull requests: no workflow calls it, and the org ruleset ${POLICY_RULESET.name} does not apply here (it covers private ${POLICY_RULESET.org} repos only; public repos and client accounts need a caller). Add the caller with \`dd adopt --only REG-003\` (Doman-Digital/dd-ci-standards/.github/workflows/policy.yml@v1).` }];
  },

  "REG-009"(view, ctx) {
    // Only on the live rules: a repo the registry leaves out has no ruleset run, and its caller is its only scan.
    if (view.orgPolicy !== true || ctx.repoName === "dd-ci-standards") return [];
    const out = [];
    for (const w of view.workflows) {
      const i = codeLines(w.text).findIndex((l) => l.includes(POLICY_CALL));
      if (i < 0) continue;
      out.push({ rule: "REG-009", file: w.path, line: i + 1, message: `calls the policy check, which the org ruleset ${POLICY_RULESET.name} already runs on every pull request here (its check is the bare \`check\`), so each commit is scanned twice. Delete the call, or the whole file when that is all it does. First stop requiring its check (\`<workflow name> / check\`): a \`retire_checks\` exception in dd-repo-registry repo-settings.yaml, applied, or the pull request that deletes the file waits for a check that never comes.` });
    }
    return out;
  },

  "REG-010"(view) {
    // A repo with a merge queue needs the keeper's caller on merge_group and on a dropped pull request (DOM-18597, DOM-18512).
    // The queue is learned as REG-008 learns it: the merge_queue rule on the default branch (branchRules in
    // lib/view-github.mjs). null or undefined means the rules were not read, so the repo is not judged.
    if (view.mergeQueue !== true) return [];
    const KEEPER = "Doman-Digital/dd-ci-standards .github/workflows/merge-queue-keeper.yml";
    const finding = (file, message) => [{ rule: "REG-010", file, message }];
    const callers = view.workflows.filter((w) => codeLines(w.text).some((l) => /^\s*(?:-\s*)?uses:\s*["']?[^\s"'#]*\/merge-queue-keeper\.yml@[^\s"'#]+/.test(l)));
    if (!callers.length) return finding(".github/workflows", `has a merge queue, but no workflow calls the merge queue keeper. Without it, the runs of a replaced queue group stay queued for a runner, and a pull request the queue drops says nothing. Add the caller from the header of ${KEEPER}: on merge_group and pull_request types [dequeued], with permissions actions: write, contents: read and pull-requests: write.`);
    const out = [];
    for (const w of callers) {
      const missing = [];
      if (!triggersOn(w.text, "merge_group")) missing.push("merge_group under on: (the sweep runs with every queue group)");
      if (!triggersOn(w.text, "pull_request") || !triggersOn(w.text, "dequeued")) missing.push("pull_request with types: [dequeued] under on: (the notice for a dropped pull request)");
      const code = codeLines(w.text).join("\n");
      if (!/^\s*permissions:\s*write-all\s*$/m.test(code)) {
        // A called workflow cannot hold more than its caller grants: without these it does not start.
        if (!/^\s*actions:\s*write\s*$/m.test(code)) missing.push("actions: write under permissions: (to cancel a run)");
        if (!/^\s*pull-requests:\s*write\s*$/m.test(code)) missing.push("pull-requests: write under permissions: (to post the notice)");
      }
      if (!missing.length) return [];
      out.push(...finding(w.path, `calls the merge queue keeper but lacks ${missing.join("; ")}. Copy the caller from the header of ${KEEPER}.`));
    }
    return out;
  },

  "REG-004"(view, ctx) {
    // Repo settings, not files. A token that cannot read them gets no field
    // back (or no meta at all): unknown, so not reported.
    const m = ctx.meta;
    if (!m || m.allow_auto_merge === undefined || m.delete_branch_on_merge === undefined) return [];
    // GitHub ignores allow_auto_merge on a private repo owned by a personal account on the Free plan
    // (the API answers 200 and changes nothing), so there it is not required; delete-on-merge still is.
    const autoMergeUnavailable = m.private === true && m.owner?.type === "User";
    const off = [m.allow_auto_merge || autoMergeUnavailable ? null : "auto-merge", m.delete_branch_on_merge ? null : "delete branch on merge"].filter(Boolean);
    if (!off.length) return [];
    const repo = m.full_name || "<owner>/<repo>";
    return [{ rule: "REG-004", file: "(repository settings)", message: `${off.join(" and ")} ${off.length > 1 ? "are" : "is"} off. Turn on with: gh api -X PATCH repos/${repo} -F allow_auto_merge=true -F delete_branch_on_merge=true` }];
  },
};
