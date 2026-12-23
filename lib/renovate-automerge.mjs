// The last rule in default.json (DOM-17784): nothing merges itself except on our own tools. Shared by
// test/renovate-automerge.test.mjs and scripts/check-renovate-automerge.mjs. This repo is public, so a problem never
// prints a repo from the registry that default.json does not already name.

/** The one rule that switches automerge off for every repo but its "!" exceptions. */
export function closingRules(preset) {
  return (preset.packageRules ?? []).filter((r) => r.automerge === false && (r.matchRepositories ?? []).some((m) => m.startsWith("!")));
}

/** The repos allowed to merge their own updates. */
export function exceptions(preset) {
  return (closingRules(preset)[0]?.matchRepositories ?? []).map((m) => m.replace(/^!/, ""));
}

/** Problems with the preset on its own, no network. An empty list means it holds. */
export function closingProblems(preset) {
  const rules = closingRules(preset);
  if (rules.length !== 1) return [`expected exactly one rule that switches automerge off by exception, found ${rules.length}`];
  const [rule] = rules;
  const problems = [];
  if (preset.packageRules.at(-1) !== rule) problems.push("the rule must be the last packageRule, or a later one could switch automerge back on");
  if (rule.platformAutomerge !== false) problems.push("the rule must set platformAutomerge false, or GitHub can still merge");
  const matchers = Object.keys(rule).filter((k) => /^(match|exclude)/.test(k) && k !== "matchRepositories");
  if (matchers.length) problems.push(`the rule must cover every update, but ${matchers.join(", ")} narrows it`);
  for (const m of rule.matchRepositories) {
    // One entry without "!" would make Renovate apply the rule to that repo alone and release every other.
    if (!/^!Doman-Digital\/[\w.-]+$/.test(m)) problems.push(`${m} is not "!" and one exact Doman-Digital repo`);
  }
  if (preset.vulnerabilityAlerts?.automerge) problems.push("vulnerabilityAlerts.automerge is forced over every rule, so it must stay off");
  if (preset.automerge) problems.push("automerge must stay off at the top level");
  return problems;
}

/** Reads { repo, kind } for each entry of registry.yaml's `repos:` list. */
export function registryRepos(yaml) {
  const at = yaml.search(/^repos:\s*$/m);
  if (at === -1) return [];
  const rest = yaml.slice(at).split("\n").slice(1);
  const end = rest.findIndex((l) => /^[A-Za-z_]/.test(l));
  const out = [];
  for (const line of end === -1 ? rest : rest.slice(0, end)) {
    const remote = /^  - remote:\s*["']?([^\s"'#]+)/.exec(line);
    if (remote) out.push({ repo: remote[1].replace(/^.*github\.com[:/]/, "").replace(/\.git$/, ""), kind: null });
    const kind = /^    kind:\s*["']?([\w-]+)/.exec(line);
    if (kind && out.length) out.at(-1).kind = kind[1];
  }
  return out;
}

/** Every exception must be one of our own tools in the registry, so a client repo, product or site never is. */
export function registryProblems(preset, repos) {
  const kinds = new Map(repos.map((r) => [r.repo.toLowerCase(), r.kind]));
  return exceptions(preset).flatMap((r) => {
    const kind = kinds.get(r.toLowerCase());
    if (kind === "dd-tooling") return [];
    return [`${r} may merge its own updates, but the registry ${kind ? `calls it ${kind}` : "does not list it"}: only dd-tooling may`];
  });
}
