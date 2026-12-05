// BRAND-001: the retired Doman Digital house-brand values (retired-brand.json, DOM-19122).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { CHECKS, brandMatchers, brandGrepTerms, brandAllowed, brandHistoryPath, nameHash } from "../lib/rules.mjs";
import { loadFsView } from "../lib/view.mjs";

const cfg = JSON.parse(readFileSync(new URL("../retired-brand.json", import.meta.url), "utf8"));
const run = (brand, paths = [], repoName = "Doman-Digital") => CHECKS["BRAND-001"]({ brand, paths }, { repoName });

test("no retired colour is also a canonical one, and every retired colour names its replacement", () => {
  const canonical = new Set([...Object.values(cfg.canonical.day), ...Object.values(cfg.canonical.night)].map((v) => v.toLowerCase()));
  for (const g of cfg.generations) {
    for (const [hex, use] of Object.entries(g.colours)) {
      assert.match(hex, /^#[0-9a-f]{6}$/, `${hex} is written as #rrggbb in lower case`);
      assert.ok(!canonical.has(hex), `${hex} is retired in ${g.id} and canonical too`);
      assert.match(use, /#[0-9a-f]{6}/, `${hex} names a replacement colour`);
    }
    assert.ok(g.retired && g.evidence, `${g.id} has a date and its evidence`);
  }
});

test("the rulebook passes its own rule: the list does not flag itself", () => {
  const root = new URL("..", import.meta.url).pathname;
  assert.deepEqual(CHECKS["BRAND-001"](loadFsView(root), { repoName: "dd-ci-standards" }).map((f) => `${f.file}:${f.line}`), []);
});

test("a house-kind repo with its own brand is not read; ours is (names kept as salted hashes)", () => {
  const own = { salt: "0123456789abcdef", repos: [{ sha256: nameHash("0123456789abcdef", "acme-product"), reason: "a made-up product with its own brand" }] };
  const ctx = (repoName) => ({ repoName, retiredBrand: { ...cfg, own_brand_repos: own } });
  const view = { brand: [{ path: "src/theme.css", text: "a { color: #7050f5; font-family: 'Inter'; }\n" }], paths: [] };
  assert.deepEqual(CHECKS["BRAND-001"](view, ctx("Acme-Product")), []);
  assert.equal(CHECKS["BRAND-001"](view, ctx("dd-relay")).length, 2);
  assert.ok(cfg.own_brand_repos.salt && cfg.own_brand_repos.repos.length > 0);
  for (const r of cfg.own_brand_repos.repos) {
    assert.match(r.sha256, /^[0-9a-f]{64}$/);
    assert.ok(r.reason && r.reason.length > 20, "each own-brand row has a reason");
  }
});

test("every allow row has a reason", () => {
  for (const a of cfg.allow) assert.ok(a.reason && a.reason.length > 20, `${a.repo} ${a.path} has a reason`);
});

test("a colour is caught as hex in any case, with an alpha byte, and as rgb() or rgba()", () => {
  for (const line of ['color: "#7050F5";', "background: #7050f5cc;", "fill: rgb(112, 80, 245);", "box-shadow: 0 0 4px rgba(112 80 245 / 0.4);"]) {
    assert.equal(run([{ path: "a.css", text: line }]).length, 1, line);
  }
  // A longer hex that only starts with a retired one, and a git SHA without the hash, are not colours.
  assert.deepEqual(run([{ path: "a.ts", text: 'const c = "#7050f5a1b2";\nconst sha = "7050f5e";\n' }]), []);
});

test("one finding per value per file, naming the count, the first line, the generation and the replacement", () => {
  const [f, ...rest] = run([{ path: "a.css", text: ":root {\n  --bg: #f5f5f2;\n  --card-bg: #F5F5F2;\n}\n" }]);
  assert.equal(rest.length, 0);
  assert.equal(f.line, 2);
  assert.match(f.message, /on 2 lines/);
  assert.match(f.message, /Ink and Rule/);
  assert.match(f.message, /ground #ffffff/);
});

test("faces are read in code, style and data, not in prose; comment lines are not read", () => {
  assert.equal(run([{ path: "fonts.ts", text: 'export const display = "Fraunces";\n' }]).length, 1);
  assert.equal(run([{ path: "a.css", text: "h1 { font-family: 'Inter Tight', sans-serif; }\n" }]).length, 1);
  assert.equal(run([{ path: "package.json", text: '"@fontsource/inter": "5.0.0",\n' }]).length, 1);
  assert.equal(run([{ path: "a.css", text: "@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400');\n" }]).length, 1);
  assert.deepEqual(run([{ path: "notes.md", text: "Their site uses Georgia and Fraunces.\n" }]), []);
  assert.deepEqual(run([{ path: "a.ts", text: "// was Georgia until December\n * Fraunces, measured\n" }]), []);
  // Words that merely contain a face are not it.
  assert.deepEqual(run([{ path: "a.ts", text: 'const interval = "Interface"; const s = "Georgian";\n' }]), []);
});

test("prose is read for colours; an HTML comment line is not", () => {
  assert.equal(run([{ path: "docs/design-system.md", text: "The accent is `#7050f5`.\n" }]).length, 1);
  assert.deepEqual(run([{ path: "docs/design-system.md", text: "<!-- the old accent was #7050f5 -->\n" }]), []);
});

test("history, tests and fixtures are exempt by path", () => {
  for (const path of ["docs/2026-09-03-handoff-visual-rebuild-direction.md", "docs/archive/2026-09-03-handoff.md", "docs/trackers/decisions.md", "packages/craft/CHANGELOG.md", "packages/x/research/notes.md", "src/__tests__/brand.test.ts", "tests/fixtures/card.json"]) {
    assert.ok(brandHistoryPath(path, cfg) || run([{ path, text: "#7050f5\n" }]).length === 0, path);
    assert.deepEqual(run([{ path, text: "#7050f5\n" }]), [], path);
  }
});

test("the allow list is per repo, and an except row keeps our own folder checked", () => {
  assert.ok(brandAllowed("brands/acme/brand.ts", "dd-content-hq", cfg));
  assert.ok(!brandAllowed("brands/doman-digital/brand.ts", "dd-content-hq", cfg));
  assert.ok(!brandAllowed("brands/acme/brand.ts", "Doman-Digital", cfg));
  assert.equal(run([{ path: "brands/doman-digital/brand.ts", text: 'const ink = "#15171a";\n' }], [], "dd-content-hq").length, 1);
  assert.deepEqual(run([{ path: "brands/acme/brand.ts", text: 'const ink = "#15171a";\n' }], [], "dd-content-hq"), []);
});

test("a retired font file is caught by name, wherever it sits", () => {
  const f = run([], ["assets/fonts/InterTight-Variable.ttf", "apps/reels/public/fonts/ClashDisplay-Bold.woff2", "assets/fonts/PublicSans-Variable.ttf"]);
  assert.deepEqual(f.map((x) => x.file).sort(), ["apps/reels/public/fonts/ClashDisplay-Bold.woff2", "assets/fonts/InterTight-Variable.ttf"]);
});

test("the bare-domain logo address is caught; www is fine", () => {
  assert.equal(run([{ path: "brand.ts", text: 'logo: "https://domandigital.co.uk/signature/logo.png"\n' }]).length, 1);
  assert.deepEqual(run([{ path: "brand.ts", text: 'logo: "https://www.domandigital.co.uk/signature/logo.png"\n' }]), []);
});

test("git grep finds the same files the rule reads (every pattern is valid ERE), from a real checkout", () => {
  const dir = mkdtempSync(join(tmpdir(), "brand-001-"));
  const git = (...a) => execFileSync("git", ["-C", dir, ...a], { stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/a.css"), "a { color: RGB(112,80,245); }\n");
  writeFileSync(join(dir, "src/b.ts"), "export const f = 'Inter';\n");
  writeFileSync(join(dir, "src/c.ts"), "export const ok = '#15141c';\n");
  writeFileSync(join(dir, "pnpm-lock.yaml"), "  '@fontsource/inter': 5.0.0\n");
  git("add", ".");
  assert.ok(brandGrepTerms(cfg).length > 0);
  const view = loadFsView(dir);
  assert.deepEqual(view.brand.map((f) => f.path).sort(), ["src/a.css", "src/b.ts"]);
  const findings = CHECKS["BRAND-001"](view, { repoName: "demo" });
  assert.deepEqual(findings.map((f) => f.file).sort(), ["src/a.css", "src/b.ts"]);
  assert.equal(brandMatchers(cfg).filter((m) => m.kind === "colour").length, Object.values(cfg.generations).reduce((n, g) => n + Object.keys(g.colours).length, 0));
});
