// Versioned registers (DOM-18910): the parts the fixtures do not show.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { readHeader, headerProblems, rulesText, doc001, doc002, doc003, doc004, renderIndex, bumpText, loadRegisters, globToRegExp } from "../lib/registers.mjs";

const md = (v, d, changes) => `---\nversion: "${v}"\nupdated: ${d}\nowner: Dmitri Doman\nchanges:\n${changes.map((c) => `  - "${c}"`).join("\n")}\n---\n\n# Title\n`;

test("JSON, YAML and Markdown headers read the same way", () => {
  const j = readHeader("a.json", JSON.stringify({ version: "0.18", updated: "2026-12-01", owner: "Dmitri Doman", changes: ["0.18 2026-12-01: first versioned edition"], rows: [] }));
  assert.deepEqual(headerProblems(j), []);
  const y = readHeader("a.yaml", '# comment\nversion: "0.1"\nupdated: 2026-12-01\nowner: Dmitri Doman\nchanges:\n  - "0.1 2026-12-01: first versioned edition"\nrepos:\n  - name: x\n');
  assert.deepEqual(headerProblems(y), []);
  assert.deepEqual(headerProblems(readHeader("a.md", md("0.1", "2026-12-01", ["0.1 2026-12-01: first"]))), []);
});

test("a JSON number version, an unquoted YAML version and a mismatched change line are refused", () => {
  assert.match(headerProblems(readHeader("a.json", '{"version": 18}'))[0], /must be a string/);
  assert.match(headerProblems(readHeader("a.yaml", "version: 0.10\n"))[0], /must be quoted/);
  const p = headerProblems(readHeader("a.md", md("0.2", "2026-12-02", ["0.1 2026-12-01: first"])));
  assert.ok(p.some((x) => /newest change is for 0.1/.test(x)) && p.some((x) => /dated 2026-12-01/.test(x)));
  const order = headerProblems(readHeader("a.md", md("0.2", "2026-12-02", ["0.2 2026-12-02: b", "0.3 2026-12-01: a"])));
  assert.ok(order.some((x) => /not newest first/.test(x)));
});

test("a data register's rows change without a new version; its rules do not", () => {
  const head = '# The registry\nversion: "0.1"\nupdated: 2026-12-01\nowner: Dmitri Doman\nchanges:\n  - "0.1 2026-12-01: first"\nrepos:\n  - name: a\n';
  const rowsAdded = head + "  - name: b\n";
  const rulesChanged = head.replace("# The registry", "# The registry, now with kinds");
  const manifest = { registers: [{ path: "registry.yaml", title: "Registry", rows: ["repos"] }] };
  const reg = (now) => ({ manifest, files: { "registry.yaml": now }, base: { "registry.yaml": head }, changed: ["registry.yaml"] });
  assert.deepEqual(doc002(reg(rowsAdded)), []);
  assert.equal(doc002(reg(rulesChanged)).length, 1);
  const log = '---\nversion: "0.1"\n---\n# Log\n\n| a |\n';
  assert.equal(rulesText("log.md", log, ["tables"]), rulesText("log.md", log + "| b |\n", ["tables"]));
  assert.notEqual(rulesText("log.md", log, ["tables"]), rulesText("log.md", log + "A rule.\n", ["tables"]));
  assert.equal(rulesText("x.json", '{"version":"0.1","rows":[1]}', ["rows"]), rulesText("x.json", '{"version":"0.2","rows":[1,2]}', ["rows"]));
});

test("a register first versioned in this change is not asked to have moved", () => {
  const reg = { manifest: { registers: [{ path: "a.md", title: "A" }] }, files: { "a.md": md("0.1", "2026-12-01", ["0.1 2026-12-01: first"]) }, base: { "a.md": "# A\n" }, changed: ["a.md"] };
  assert.deepEqual(doc002(reg), []);
});

test("a folder register's header must move when any fragment changes", () => {
  const hdr = JSON.stringify({ version: "0.1", updated: "2026-12-01", owner: "Dmitri Doman", changes: ["0.1 2026-12-01: first"] });
  const manifest = { registers: [{ path: "config/claude.md.d/", header: "config/claude.md.d/register.json", title: "Founder rules" }] };
  const reg = { manifest, files: { "config/claude.md.d/register.json": hdr }, base: { "config/claude.md.d/register.json": hdr }, changed: ["config/claude.md.d/05-working-style.md"] };
  assert.equal(doc002(reg).length, 1);
  assert.deepEqual(doc001(reg), []);
  assert.deepEqual(doc003({ manifest: { ...manifest, watch: ["config/claude.md.d/*"] } }, ["config/claude.md.d/05-working-style.md", "config/claude.md.d/register.json"]), []);
});

test("watch globs, records and dated names", () => {
  assert.ok(globToRegExp("docs/ops/").test("docs/ops/a.md"));
  assert.ok(!globToRegExp("docs/ops/").test("docs/ops/vps-units/a.service"));
  assert.ok(globToRegExp("skills/*/SKILL.md").test("skills/x/SKILL.md"));
  assert.ok(globToRegExp("docs/**").test("docs/a/b/c.md"));
  const m = { registers: [], watch: ["docs/ops/"], records: [{ path: "docs/ops/old.md", why: "finished" }, { glob: "docs/ops/stripe-*.json", why: "snapshots" }] };
  assert.deepEqual(doc003({ manifest: m }, ["docs/ops/old.md", "docs/ops/stripe-x.json", "docs/ops/2026-05-02-rationalisation.md"]), []);
  assert.equal(doc003({ manifest: m }, ["docs/ops/new.md"]).length, 1);
});

test("an external version list is read from its newest entry, so adding one moves the index", () => {
  const manifest = { registers: [{ path: "std.json", title: "Standard", external: { version: "versions.-1.version", updated: "versions.-1.warn_from", owner: "Dmitri Doman" } }] };
  const files = (list) => ({ "std.json": JSON.stringify({ versions: list }) });
  const one = [{ version: "0.1", warn_from: "2026-11-19" }];
  const two = [...one, { version: "0.2", warn_from: "2026-12-01" }];
  assert.match(renderIndex({ manifest, files: files(one) }), /\| 0\.1 \| 2026-11-19 \|/);
  assert.match(renderIndex({ manifest, files: files(two) }), /\| 0\.2 \| 2026-12-01 \|/);
  assert.equal(doc004({ manifest, files: files(two), index: renderIndex({ manifest, files: files(one) }) }).length, 1);
});

test("external registers show their own version and are not checked", () => {
  const manifest = { registers: [{ path: "docs/brand-facts.json", title: "Brand facts", external: { version: "version", updated: "verifiedAt", owner: "Dmitri Doman", note: "integer revision" } }] };
  const reg = { manifest, files: { "docs/brand-facts.json": '{"version": 86, "verifiedAt": "2026-11-08"}' }, index: null };
  assert.deepEqual(doc001(reg), []);
  assert.match(renderIndex(reg), /\| \[Brand facts\]\(brand-facts.json\) \| 86 \| 2026-11-08 \| Dmitri Doman \| integer revision \|/);
  assert.equal(doc004(reg).length, 1);
  assert.deepEqual(doc004({ ...reg, index: renderIndex(reg) }), []);
});

test("bump raises the version, dates it and adds the change, in all three formats", () => {
  const m = bumpText("a.md", md("0.9", "2026-12-01", ["0.9 2026-12-01: x"]), "y (DOM-1)", "2026-12-02");
  assert.deepEqual(headerProblems(readHeader("a.md", m)), []);
  assert.equal(readHeader("a.md", m).version, "0.10");
  const y = bumpText("a.yaml", 'version: "0.1"\nupdated: 2026-12-01\nowner: o\nchanges:\n  - "0.1 2026-12-01: x"\nrows: []\n', "y", "2026-12-02", "1.0");
  assert.equal(readHeader("a.yaml", y).version, "1.0");
  assert.deepEqual(headerProblems(readHeader("a.yaml", y)), []);
  const j = bumpText("a.json", '{\n  "version": "0.18",\n  "updated": "2026-12-01",\n  "owner": "o",\n  "changes": [\n    "0.18 2026-12-01: x"\n  ]\n}\n', 'say "hi"', "2026-12-02");
  assert.deepEqual(headerProblems(readHeader("a.json", j)), []);
  assert.equal(JSON.parse(j).changes[0], '0.19 2026-12-02: say "hi"');
  assert.throws(() => bumpText("a.md", md("0.2", "2026-12-01", ["0.2 2026-12-01: x"]), "y", "2026-12-02", "0.1"));
});

test("loadRegisters reads a checkout against its base commit", () => {
  const dir = mkdtempSync(join(tmpdir(), "dd-reg-"));
  const g = (...a) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
  g("init", "-q", "-b", "main"); g("config", "user.email", "t@example.com"); g("config", "user.name", "t");
  mkdirSync(join(dir, "docs"));
  writeFileSync(join(dir, "docs/registers.json"), JSON.stringify({ registers: [{ path: "docs/a.md", title: "A" }], watch: ["docs/*.md"] }));
  writeFileSync(join(dir, "docs/a.md"), md("0.1", "2026-12-01", ["0.1 2026-12-01: first"]));
  g("add", "."); g("commit", "-qm", "base");
  const base = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  writeFileSync(join(dir, "docs/a.md"), readFileSync(join(dir, "docs/a.md"), "utf8") + "\nchanged\n");
  const reg = loadRegisters(dir, { DD_BASE_SHA: base });
  assert.deepEqual(reg.changed, ["docs/a.md"]);
  assert.equal(doc002(reg).length, 1);
  writeFileSync(join(dir, "docs/a.md"), bumpText("docs/a.md", readFileSync(join(dir, "docs/a.md"), "utf8"), "changed", "2026-12-02"));
  assert.deepEqual(doc002(loadRegisters(dir, { DD_BASE_SHA: base })), []);
});

test("a prefix keeps a file's own schema version apart from its register version", () => {
  const head = '# Costs\nversion: 1\nregister_version: "0.1"\nregister_updated: 2026-12-01\nregister_owner: Dmitri Doman\nregister_changes:\n  - "0.1 2026-12-01: first"\nrows:\n  - id: a\n';
  const r = { path: "costs.yaml", title: "Costs", rows: ["rows"], prefix: "register_" };
  // Without the prefix the schema's integer is read as the header and refused.
  assert.match(headerProblems(readHeader("costs.yaml", head))[0], /must be quoted/);
  assert.deepEqual(headerProblems(readHeader("costs.yaml", head, "register_")), []);
  const reg = (now) => ({ manifest: { registers: [r] }, files: { "costs.yaml": now }, base: { "costs.yaml": head }, changed: ["costs.yaml"] });
  assert.deepEqual(doc001(reg(head)), []);
  assert.deepEqual(doc002(reg(head + "  - id: b\n")), [], "a row is not a rule");
  assert.equal(doc002(reg(head.replace("version: 1", "version: 2"))).length, 1, "the schema version is a rule");
  const bumped = bumpText("costs.yaml", head.replace("version: 1", "version: 2"), "schema 2 (DOM-1)", "2026-12-02", undefined, "register_");
  assert.match(bumped, /^version: 2$/m);
  assert.match(bumped, /^register_version: "0.2"$/m);
  assert.deepEqual(doc002(reg(bumped)), []);
  const json = bumpText("a.json", '{"version": 1, "register_version": "0.1", "register_updated": "2026-12-01", "register_changes": ["0.1 2026-12-01: first"]}', "b", "2026-12-02", undefined, "register_");
  assert.equal(JSON.parse(json).version, 1);
  assert.equal(JSON.parse(json).register_version, "0.2");
  assert.equal(doc001({ manifest: { registers: [{ ...r, prefix: "x.*" }] }, files: { "costs.yaml": head } })[0].file, "docs/registers.json");
});

// DOM-18910: the policy check clones without file contents (filter blob:none) and drops its
// credentials, so a base blob could not be fetched and DOC-002 took the register for a new one.
test("DOC-002 fails, not skips, when the base copy of a touched register cannot be read", () => {
  const src = mkdtempSync(join(tmpdir(), "dd-reg-src-"));
  const g = (d, ...a) => execFileSync("git", ["-C", d, ...a], { stdio: "ignore" });
  g(src, "init", "-q", "-b", "main"); g(src, "config", "user.email", "t@example.com"); g(src, "config", "user.name", "t");
  g(src, "config", "uploadpack.allowFilter", "true");
  mkdirSync(join(src, "docs"));
  writeFileSync(join(src, "docs/registers.json"), JSON.stringify({ registers: [{ path: "docs/a.md", title: "A" }, { path: "docs/b.md", title: "B" }], watch: ["docs/*.md"] }));
  writeFileSync(join(src, "docs/a.md"), md("0.1", "2026-12-01", ["0.1 2026-12-01: first"]));
  writeFileSync(join(src, "docs/b.md"), md("0.1", "2026-12-01", ["0.1 2026-12-01: b, so its blob is not a.md's"]));
  g(src, "add", "."); g(src, "commit", "-qm", "base");
  const base = execFileSync("git", ["-C", src, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  writeFileSync(join(src, "docs/a.md"), readFileSync(join(src, "docs/a.md"), "utf8") + "\nchanged\n");
  g(src, "commit", "-qam", "head");
  const dir = mkdtempSync(join(tmpdir(), "dd-reg-blobless-"));
  execFileSync("git", ["clone", "-q", "--filter=blob:none", `file://${src}`, dir], { stdio: "ignore" });
  rmSync(src, { recursive: true, force: true }); // the lazy fetch of base blobs now fails, as without credentials
  const found = doc002(loadRegisters(dir, { DD_BASE_SHA: base }));
  assert.equal(found.length, 1, "the unreadable base must not pass as a new register");
  assert.equal(found[0].file, "docs/a.md");
  assert.match(found[0].message, /could not read docs\/a\.md at the base/);
});
