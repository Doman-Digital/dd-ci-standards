// Runs the rulebook against a repo view: picks the rules that apply to the
// repo's kind and visibility on the given day, runs their checks, and applies
// exemptions. The one place that decides warn, fail or exempt.

import { CHECKS } from "./rules.mjs";
import { checkRepoMetadata } from "../scripts/repo-metadata-rules.mjs";

const DAY = 864e5;
const MAX_EXEMPT_DAYS = 180;
const EXPIRY_NOTICE_DAYS = 14;
export const OUT_OF_SCOPE_KINDS = ["personal", "it-portfolio"];

CHECKS["REG-002"] = (view, ctx) => {
  if (!ctx.meta || !ctx.taxonomy) return [];
  return checkRepoMetadata({ description: ctx.meta.description, topics: ctx.meta.topics }, ctx.taxonomy).map((p) => ({
    rule: "REG-002",
    file: "(repository settings)",
    message: `${p}. Set it in the repo's About settings.`,
  }));
};

/** off | warn | enforce | report, for a rule on a day (YYYY-MM-DD). */
export function levelOn(rule, today) {
  if (today < rule.warn_from) return "off";
  if (rule.report_only) return "report";
  return today >= rule.enforce_from ? "enforce" : "warn";
}

/** Does the rule apply to this kind and visibility? null kind: unknown, apply. */
export function applies(rule, rulebook, kind, visibility) {
  if (rule.visibility && visibility && rule.visibility !== visibility) return false;
  if (rule.visibility && !visibility) return false;
  if (!kind) return true;
  if (OUT_OF_SCOPE_KINDS.includes(kind)) return false;
  const { full, light } = rulebook.kinds;
  if (rule.applies === "all") return full.includes(kind) || light.includes(kind);
  if (rule.applies === "full") return full.includes(kind);
  return Array.isArray(rule.applies) && rule.applies.includes(kind);
}

/** Exemptions from workflow comments and .github/dd.json. */
export function collectExemptions(view) {
  const list = [];
  for (const w of view.workflows) {
    w.text.split("\n").forEach((line, i) => {
      const m = line.match(/#\s*dd:\s*allow\s+([A-Z]+-\d+)(?:\s+until=(\S+))?\s*(.*)$/);
      if (m) list.push({ rule: m[1], file: w.path, until: m[2] || null, reason: m[3].trim(), where: `${w.path}:${i + 1}` });
      if (/#\s*ci-standards:\s*allow-double-run\b/.test(line)) {
        list.push({ rule: "CI-005", file: w.path, until: null, reason: line.replace(/.*allow-double-run/, "").trim(), legacy: true, where: `${w.path}:${i + 1}` });
      }
    });
  }
  const dd = view.files[".github/dd.json"];
  if (dd) {
    try {
      for (const e of JSON.parse(dd).exempt || []) list.push({ ...e, file: e.file || null, where: ".github/dd.json" });
    } catch (err) {
      list.push({ invalid: `.github/dd.json is not valid JSON: ${err.message}`, where: ".github/dd.json" });
    }
  }
  return list;
}

/** valid | expired | invalid, with a reason. Legacy double-run comments stay valid. */
export function exemptionState(e, today) {
  if (e.invalid) return { state: "invalid", why: e.invalid };
  if (e.legacy) return { state: "valid", why: "legacy comment with no expiry" };
  if (!e.reason) return { state: "invalid", why: "no reason given" };
  if (!e.until || !/^\d{4}-\d{2}-\d{2}$/.test(e.until)) return { state: "invalid", why: "no until=YYYY-MM-DD date" };
  if (e.until < today) return { state: "expired", why: `expired on ${e.until}` };
  if ((Date.parse(e.until) - Date.parse(today)) / DAY > MAX_EXEMPT_DAYS) return { state: "invalid", why: `until ${e.until} is more than ${MAX_EXEMPT_DAYS} days away` };
  return { state: "valid", why: "" };
}

/** Checks that read more than the workflow files, and saw none of it this run. */
function needsMore(id, view, ctx) {
  if (id === "REG-002" || id === "REG-004") return !ctx.meta;
  if (id === "CF-001") return !Array.isArray(view.wrangler) || !(ctx.repo || ctx.meta?.full_name);
  if (id === "PKG-001") return !ctx.craft || Boolean(ctx.craft.error);
  if (id === "REG-007") return !Array.isArray(view.required);
  if (id === "REG-008") return !Array.isArray(view.required) || typeof view.mergeQueue !== "boolean";
  if (id === "REG-010") return typeof view.mergeQueue !== "boolean";
  if (id === "LIN-001" || id === "LIN-002") return !ctx.pr;
  if (id === "CI-032") return !view.pins;
  if (id === "PKG-003") return ctx.siteStart === undefined || ctx.siteStart?.check?.ran === false;
  if (id === "SEC-010") return !ctx.added && !(ctx.pr?.base && ctx.dir);
  if (id === "DOC-002") return !view.registers?.base;
  if (id === "DOC-003" || id === "DOC-005") return !Array.isArray(view.paths);
  return false;
}

/**
 * ctx: { today, kind, visibility, repoName, budget, meta?, taxonomy?, craft? (lib/craft.mjs), pr? ({ title, body, branch, base, head }, LIN-001, SEC-010), dir? (the checkout, SEC-010) }
 * Returns { findings, exempted, notes } where each finding has a level.
 */
export function runDoctor(view, rulebook, ctx) {
  const notes = [];
  if (ctx.kind && OUT_OF_SCOPE_KINDS.includes(ctx.kind)) {
    return { findings: [], exempted: [], notes: [`kind ${ctx.kind} is outside the framework; nothing checked.`] };
  }
  if (!ctx.kind) notes.push("kind unknown: every rule was applied. Pass --kind, or run where the repo's GitHub tags can be read.");
  if (!ctx.visibility) notes.push("visibility unknown: CI-001 and CI-002 were not checked.");
  if (!ctx.meta) notes.push("repository settings not read: REG-002 (description and tags) and REG-004 (auto-merge, delete branch on merge) were not checked.");
  if (ctx.craft?.error) notes.push(`craft catalogue not read (${ctx.craft.error}): PKG-001 was not checked.`);
  for (const n of ctx.craftNotes || []) notes.push(n);
  if (ctx.siteStart?.check?.ran === false) notes.push(`\`${ctx.siteStart.check.command}\` gave no verdict (${ctx.siteStart.check.error}): PKG-003 judged the start label only. create-site --check needs the answers the site was made with: pass --site-answers <file> (or DD_SITE_ANSWERS).`);
  if (!Array.isArray(ctx.cfJobs) && view.wrangler?.length) notes.push("dd-repo-registry's cf.* rows were not read (no checkout beside dd-ci-standards, and no DD_REPO_REGISTRY): CF-002 and CF-003 were not checked.");
  if (view.registers?.manifest && !view.registers.base) notes.push("no base commit to compare with (no pull request event, DD_BASE_SHA or origin default branch): DOC-002 was not checked.");
  if (view.pins === null) notes.push("pinned commits not resolved (no GitHub token): CI-032 was not checked.");
  else if (view.pins) {
    const unknown = Object.entries(view.pins).filter(([, v]) => v === "unknown").map(([k]) => k);
    if (unknown.length) notes.push(`could not tell whether a branch or tag still holds ${unknown.join(", ")} (the repo could not be read): CI-032 did not judge ${unknown.length === 1 ? "it" : "them"}.`);
  }

  const exemptions = collectExemptions(view).map((e) => ({ ...e, ...exemptionState(e, ctx.today) }));
  const raw = [];
  const ran = new Set();
  for (const rule of rulebook.rules) {
    const level = levelOn(rule, ctx.today);
    if (level === "off" || !applies(rule, rulebook, ctx.kind, ctx.visibility)) continue;
    const check = CHECKS[rule.id];
    if (!check) continue;
    ran.add(rule.id);
    for (const f of check(view, ctx)) raw.push({ ...f, level: f.report ? "report" : level });
  }

  const findings = [];
  const exempted = [];
  for (const f of raw) {
    const ex = exemptions.find((e) => e.state === "valid" && e.rule === f.rule && (!e.file || e.file === f.file));
    if (ex) exempted.push({ ...f, exemption: ex });
    else findings.push(f);
  }

  const fw = rulebook.rules.find((r) => r.id === "FW-002");
  if (fw && levelOn(fw, ctx.today) !== "off") {
    for (const e of exemptions) {
      if (e.state !== "valid") {
        findings.push({ rule: "FW-002", level: "report", file: e.where, message: `exemption for ${e.rule || "?"} does not count: ${e.why}.` });
      } else if (e.until && (Date.parse(e.until) - Date.parse(ctx.today)) / DAY <= EXPIRY_NOTICE_DAYS) {
        findings.push({ rule: "FW-002", level: "report", file: e.where, message: `exemption for ${e.rule} expires on ${e.until}.` });
      } else if (e.legacy) {
        findings.push({ rule: "FW-002", level: "report", file: e.where, message: "legacy allow-double-run comment has no expiry. Replace it with # dd: allow CI-005 until=YYYY-MM-DD <reason>." });
      }
      // An exemption that matches nothing hides the next real finding of
      // that rule in that file, unreviewed. Only for rules whose check ran
      // with everything it reads.
      if (e.state === "valid" && !e.legacy) {
        if (!rulebook.rules.some((r) => r.id === e.rule)) {
          findings.push({ rule: "FW-002", level: "report", file: e.where, message: `exemption for ${e.rule}, which is not a rule. Remove it.` });
        } else if (ran.has(e.rule) && !needsMore(e.rule, view, ctx) && !raw.some((f) => f.rule === e.rule && (!e.file || e.file === f.file))) {
          findings.push({ rule: "FW-002", level: "report", file: e.where, message: `exemption for ${e.rule} exempts nothing: the rule finds nothing${e.file ? ` in ${e.file}` : ""}. Remove it, so the next finding is seen.` });
        }
      }
    }
  }
  return { findings, exempted, notes };
}
