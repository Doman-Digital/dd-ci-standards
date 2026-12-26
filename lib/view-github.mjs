// The same repo view as lib/view.mjs, read through the GitHub API instead of
// a checkout, so the estate sweep runs exactly the rules `dd doctor` runs.

import { ROOT_FILES, WRANGLER_FILE, ANY_WRANGLER_FILE, ACTION_FILE, skipDir } from "./view.mjs";
import { wranglerName, servesOpenNext, POLICY_RULESET } from "./rules.mjs";
import { resolvePins } from "./pins.mjs";

const API = "https://api.github.com";
const pinCache = new Map();

export async function loadGithubView(repo, token, ref) {
  const get = async (path, accept = "application/vnd.github+json") => {
    const res = await fetch(`${API}${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: accept, "User-Agent": "dd-doctor" },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status}`);
    return accept.endsWith("raw") ? res.text() : res.json();
  };
  const raw = (path) => get(`/repos/${repo}/contents/${encodeURI(path)}?ref=${encodeURIComponent(ref)}`, "application/vnd.github.raw");

  const tree = await get(`/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
  const paths = (tree?.tree || []).filter((t) => t.type === "blob").map((t) => t.path);

  const workflows = [];
  for (const p of paths.filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p)).sort()) {
    workflows.push({ path: p, text: (await raw(p)) ?? "" });
  }
  const actions = [];
  for (const p of paths.filter((p) => ACTION_FILE.test(p)).sort()) {
    actions.push({ path: p, text: (await raw(p)) ?? "" });
  }
  const vercel = [];
  for (const p of paths.filter((p) => /(^|\/)vercel\.json$/.test(p) && !/(^|\/)(node_modules|\.[^/]+)\//.test(p))) {
    try {
      vercel.push({ path: p, json: JSON.parse((await raw(p)) ?? "{}") });
    } catch {
      // as in view.mjs: an unparseable vercel.json is not a cron
    }
  }
  const present = new Set(paths);
  const wrangler = [];
  const openNext = [];
  for (const p of paths.filter((p) => ANY_WRANGLER_FILE.test(p) && !skipDir(p))) {
    const text = (await raw(p)) ?? "";
    if (WRANGLER_FILE.test(p)) wrangler.push({ path: p, name: wranglerName(p, text), text });
    const pkg = p.replace(/[^/]+$/, "package.json");
    if (servesOpenNext(p, text)) openNext.push({ path: p, text, pkg: present.has(pkg) ? await raw(pkg) : null });
  }
  const files = {};
  for (const name of ROOT_FILES) files[name] = present.has(name) ? await raw(name) : null;
  const { required, mergeQueue, orgWorkflows, orgPolicy, orgIssueRef } = await branchRules(repo, ref, get);
  // A truncated tree is a partial list; rules that need every path skip it.
  // The sweep reads many repos with one token: pins are resolved once per sweep (pinCache), CI-032.
  const pins = await resolvePins({ workflows, actions }, { token, cache: pinCache });
  return { workflows, actions, vercel, wrangler, openNext, files, paths: tree?.truncated ? null : paths, truncated: Boolean(tree?.truncated), required, mergeQueue, orgWorkflows, orgPolicy, orgIssueRef, pins };
}

/**
 * The status checks a ruleset requires on a branch that GitHub Actions has to
 * produce (checks from an app such as Workers Builds are left out), or null
 * when the rules cannot be read (a private repo on a free plan, no access).
 */
export async function requiredChecks(repo, branch, get) {
  return (await branchRules(repo, branch, get)).required;
}

/**
 * The rules on a branch the doctor reads: required (as requiredChecks),
 * mergeQueue (true when a ruleset puts the branch behind a merge queue, REG-008, REG-010)
 * and orgPolicy (true when an active ruleset runs the policy check here, as
 * dd-policy-required does: REG-003, REG-009). All three are null when the
 * rules cannot be read.
 */
export async function branchRules(repo, branch, get) {
  try {
    const rules = await get(`/repos/${repo}/rules/branches/${encodeURIComponent(branch)}`);
    if (!Array.isArray(rules)) return { required: null, mergeQueue: null, orgWorkflows: [], orgPolicy: null };
    const required = rules
      .filter((r) => r.type === "required_status_checks")
      .flatMap((r) => r.parameters?.required_status_checks ?? [])
      .filter((c) => c.integration_id === undefined || c.integration_id === null || c.integration_id === GITHUB_ACTIONS_APP)
      .map((c) => c.context);
    return {
      required,
      mergeQueue: rules.some((r) => r.type === "merge_queue"),
      orgWorkflows: await ruleWorkflows(rules, get),
      orgPolicy: await rulePolicy(rules, get),
      orgIssueRef: await rulePolicy(rules, get, POLICY_RULESET.issueRefPath),
    };
  } catch {
    return { required: null, mergeQueue: null, orgWorkflows: [], orgPolicy: null, orgIssueRef: null };
  }
}

/**
 * Whether a `workflows` rule on the branch runs one of dd-ci-standards' workflows: policy.yml by
 * default, or issue-ref.yml (orgIssueRef). GitHub lists active rules only, so an evaluate ruleset
 * does not count: it blocks nothing. A rule naming the file in a repo whose name cannot be read
 * leaves the answer unknown (null); no such rule at all is false.
 */
export async function rulePolicy(rules, get, path = POLICY_RULESET.path) {
  let unknown = false;
  for (const r of rules.filter((r) => r.type === "workflows")) {
    for (const w of r.parameters?.workflows ?? []) {
      if (w.path !== path) continue;
      let full = w.repository ?? null;
      if (!full && w.repository_id) {
        try {
          full = (await get(`/repositories/${w.repository_id}`))?.full_name ?? null;
        } catch {
          full = null;
        }
      }
      if (!full) unknown = true;
      else if (full.toLowerCase() === POLICY_RULESET.repo.toLowerCase()) return true;
    }
  }
  return unknown ? null : false;
}

/**
 * The workflow files an organisation `workflows` rule runs on this branch, as
 * { path, text } (REG-007: their jobs produce checks the repo's own workflows
 * do not). Each is read at the ref the rule pins. One that cannot be read (a
 * token that cannot see the other repo) is left out: the ruleset's check is
 * then judged against the repo's own workflows only, as before.
 */
export async function ruleWorkflows(rules, get) {
  const out = [];
  for (const r of rules.filter((r) => r.type === "workflows")) {
    for (const w of r.parameters?.workflows ?? []) {
      try {
        const id = w.repository_id;
        const full = w.repository ?? (id ? (await get(`/repositories/${id}`))?.full_name : null);
        if (!full || !w.path) continue;
        const file = await get(`/repos/${full}/contents/${w.path}?ref=${encodeURIComponent(w.sha || w.ref || "")}`);
        if (file?.content) out.push({ path: `${full}/${w.path}@${w.ref ?? ""}`, text: Buffer.from(file.content, file.encoding || "base64").toString("utf8") });
      } catch {
        // unreadable: left out
      }
    }
  }
  return out;
}
/** The GitHub Actions app: a required check from it comes from a workflow job. */
export const GITHUB_ACTIONS_APP = 15368;

