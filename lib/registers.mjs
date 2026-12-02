// Versioned registers (DOM-18910, founder's ask of 30 November 2026: "every process and register we
// run published and standardised with a version number (v0.1, v0.2 and so on), so anyone can see
// which version is in force and what changed").
//
// A repo opts in with a manifest, docs/registers.json, that names its registers. Each register
// carries one header:
//
//   version  "major.minor" as a string, from "0.1". 1.0 means the founder approved it.
//   updated  YYYY-MM-DD, the date of that version.
//   owner    who answers for it.
//   changes  one line per version, newest first: "0.2 2026-12-01: what changed (DOM-123)".
//
// Markdown carries it as front matter; JSON and YAML as top-level fields. A directory register
// (a folder of fragments joined into one file elsewhere) keeps it in the file its manifest row
// names as `header`.
//
// DOC-001  a register's header is missing or malformed
// DOC-002  a register changed in this pull request and its version did not rise
// DOC-003  a file in a watched folder is neither a register nor a record
// DOC-004  the index is not what `dd registers --write` makes from the registers
//
// A data register (a manifest row with `rows`, the top-level keys holding its rows) moves its
// version when anything outside those rows changes: its rules, its fields, its comment header. In a
// Markdown data register, its table lines are its rows.
// Adding or editing a row does not, or two pull requests adding rows the same day would conflict
// on the version line (dd-repo-registry's registry.yaml took 93 changes in the 30 days to
// 1 December 2026). git log is the history of its rows.
//
// The pure functions below read a `registers` view, which loadRegisters() builds from a checkout.
// The estate sweep's API view has none, so these rules find nothing there.

import { readFileSync, existsSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { execFileSync } from "node:child_process";

export const MANIFEST = "docs/registers.json";
export const DEFAULT_INDEX = "docs/registers.md";
export const HEADER_KEYS = ["version", "updated", "owner", "changes"];

const VERSION = /^(\d+)\.(\d+)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CHANGE = /^(\d+\.\d+) (\d{4}-\d{2}-\d{2}): (\S.*)$/;
// A file named for its date is a record of that day, never a living register.
const DATED = /(^|[-_/])20\d\d-\d\d(-\d\d)?([-_.]|$)/;

const isDir = (p) => p.endsWith("/");
const kindOf = (p) => (/\.json$/i.test(p) ? "json" : /\.ya?ml$/i.test(p) ? "yaml" : "md");

/** The file that holds a register's header: its own path, or `header` for a directory register. */
export const headerPath = (r) => r.header || r.path;

/** "a/**" and "a/*.md" style globs: * stays inside a segment, ** crosses them. */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") { re += ".*"; i++; if (glob[i + 1] === "/") i++; }
    else if (c === "*") re += "[^/]*";
    else re += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  if (glob.endsWith("/")) re += "[^/]+";
  return new RegExp(`^${re}$`);
}

const unquote = (s) => {
  const t = s.trim();
  if (t.length > 1 && t.startsWith('"') && t.endsWith('"')) {
    try { return { value: JSON.parse(t), quoted: true }; } catch { return { value: t.slice(1, -1), quoted: true }; }
  }
  if (t.length > 1 && t.startsWith("'") && t.endsWith("'")) return { value: t.slice(1, -1).replace(/''/g, "'"), quoted: true };
  return { value: t.replace(/\s+#.*$/, ""), quoted: false };
};

/** The flat header out of YAML-shaped lines: top-level scalars and the `changes:` list. */
function flatHeader(lines, prefix = "") {
  const out = { found: false, quotedVersion: false };
  const re = new RegExp(`^${prefix}(version|updated|owner|changes):(.*)$`);
  for (let i = 0; i < lines.length; i++) {
    const m = re.exec(lines[i]);
    if (!m) continue;
    out.found = true;
    if (m[1] === "changes") {
      const list = [];
      for (let j = i + 1; j < lines.length; j++) {
        const item = /^\s+-\s+(.*)$/.exec(lines[j]);
        if (item) list.push(unquote(item[1]).value);
        else if (/^\s*(#.*)?$/.test(lines[j])) continue;
        else break;
      }
      out.changes = list;
    } else {
      const { value, quoted } = unquote(m[2]);
      out[m[1]] = value;
      if (m[1] === "version") out.quotedVersion = quoted;
    }
  }
  return out;
}

/** Markdown front matter's lines, or null when the file has none. */
export function frontMatter(text) {
  if (!text?.startsWith("---\n")) return null;
  const end = text.indexOf("\n---\n", 4);
  const endAtEof = text.endsWith("\n---") ? text.length - 4 : -1;
  const stop = end >= 0 ? end : endAtEof;
  return stop < 0 ? null : text.slice(4, stop).split("\n");
}

/**
 * { version, updated, owner, changes } read from a header file, or { error }. prefix: for a file
 * whose own `version` already means something else (a schema number), the header keys are
 * `<prefix>version` and so on; the manifest row names it.
 */
export function readHeader(path, text, prefix = "") {
  if (text == null) return { error: "the file is missing" };
  const kind = kindOf(path);
  const v = `${prefix}version`;
  if (kind === "json") {
    let j;
    try { j = JSON.parse(text); } catch (e) { return { error: `it is not valid JSON (${e.message})` }; }
    if (!j || typeof j !== "object" || Array.isArray(j)) return { error: "it is not a JSON object" };
    if (j[v] != null && typeof j[v] !== "string") return { error: `${v} must be a string such as "0.1", not ${JSON.stringify(j[v])}` };
    return { version: j[v], updated: j[`${prefix}updated`], owner: j[`${prefix}owner`], changes: j[`${prefix}changes`] };
  }
  const lines = kind === "md" ? frontMatter(text) : text.split("\n");
  if (kind === "md" && !lines) return { error: "it has no front matter (a --- block on line 1)" };
  const h = flatHeader(lines, prefix);
  if (!h.found) return { error: `it has no ${HEADER_KEYS.map((k) => prefix + k).join(", ")}` };
  if (h.version != null && !h.quotedVersion) return { error: `${v} must be quoted ("${h.version}"): unquoted, YAML reads 0.10 as the number 0.1` };
  return { version: h.version, updated: h.updated, owner: h.owner, changes: h.changes };
}

export const parseVersion = (v) => { const m = VERSION.exec(v ?? ""); return m ? [Number(m[1]), Number(m[2])] : null; };
export const compareVersions = (a, b) => { const x = parseVersion(a), y = parseVersion(b); return x[0] - y[0] || x[1] - y[1]; };

/** Every way a header breaks the convention, as sentences. */
export function headerProblems(h) {
  if (h.error) return [h.error];
  const out = [];
  if (!parseVersion(h.version)) out.push(`version ${JSON.stringify(h.version ?? null)} is not "major.minor" (from "0.1")`);
  if (!DATE.test(h.updated ?? "") || Number.isNaN(Date.parse(h.updated))) out.push(`updated ${JSON.stringify(h.updated ?? null)} is not a YYYY-MM-DD date`);
  if (typeof h.owner !== "string" || !h.owner.trim()) out.push("owner is missing");
  if (!Array.isArray(h.changes) || !h.changes.length) { out.push('changes is missing: one line per version, newest first, "0.1 2026-12-01: what changed"'); return out; }
  const parsed = h.changes.map((c) => (typeof c === "string" ? CHANGE.exec(c) : null));
  parsed.forEach((m, i) => { if (!m) out.push(`changes line ${i + 1} is not "major.minor YYYY-MM-DD: what changed": ${JSON.stringify(h.changes[i])}`); });
  if (out.length) return out;
  if (parsed[0][1] !== h.version) out.push(`the newest change is for ${parsed[0][1]} but version is ${h.version}`);
  if (parsed[0][2] !== h.updated) out.push(`the newest change is dated ${parsed[0][2]} but updated is ${h.updated}`);
  for (let i = 1; i < parsed.length; i++) {
    if (compareVersions(parsed[i - 1][1], parsed[i][1]) <= 0) out.push(`changes are not newest first: ${parsed[i - 1][1]} above ${parsed[i][1]}`);
  }
  return out;
}

/** Text with the header and the named row blocks taken out: what must not change without a new version. */
export function rulesText(path, text, rows = [], prefix = "") {
  if (text == null) return null;
  const header = HEADER_KEYS.map((k) => prefix + k);
  if (kindOf(path) === "json") {
    try {
      const j = JSON.parse(text);
      for (const k of [...header, ...rows]) delete j[k];
      return JSON.stringify(j);
    } catch {
      return text;
    }
  }
  if (kindOf(path) === "md") {
    const fm = frontMatter(text);
    const body = fm ? text.slice(text.indexOf("\n---", 4) + 4) : text;
    // A Markdown data register's rows are its table lines (a release log a bot appends to).
    return rows.length ? body.split("\n").filter((l) => !l.trimStart().startsWith("|")).join("\n") : body;
  }
  // YAML: a top-level block runs from its key at column 0 to the next key at column 0.
  const drop = new Set([...header, ...rows]);
  const out = [];
  let skipping = false;
  for (const line of text.split("\n")) {
    const key = /^([A-Za-z_][\w-]*|"[^"]+"|'[^']+'):(\s|$)/.exec(line);
    if (key) skipping = drop.has(key[1].replace(/^["']|["']$/g, ""));
    if (!skipping) out.push(line);
  }
  return out.join("\n");
}

/** Is `file` inside register `r` (its path, or anything under a directory register)? */
const covers = (r, file) => (isDir(r.path) ? file.startsWith(r.path) : file === r.path) || file === r.header;

function manifestProblems(reg) {
  if (!reg) return [];
  if (reg.manifestError) return [`${MANIFEST} cannot be read: ${reg.manifestError}`];
  const m = reg.manifest;
  const out = [];
  if (!Array.isArray(m.registers)) out.push(`${MANIFEST} has no registers list`);
  for (const [i, r] of (m.registers || []).entries()) {
    if (typeof r?.path !== "string" || !r.path) out.push(`${MANIFEST} registers[${i}] has no path`);
    else if (typeof r.title !== "string" || !r.title) out.push(`${MANIFEST} ${r.path} has no title`);
    else if (isDir(r.path) && !r.header && !r.external) out.push(`${MANIFEST} ${r.path} is a folder and names no header file`);
    else if (r.prefix != null && !/^[a-z][a-z_]*_$/.test(r.prefix)) out.push(`${MANIFEST} ${r.path} has prefix ${JSON.stringify(r.prefix)}: lower-case letters ending in "_", such as "register_"`);
  }
  return out;
}

/** DOC-001: every register's header follows the convention. */
export function doc001(reg) {
  if (!reg?.manifest && !reg?.manifestError) return [];
  const out = manifestProblems(reg).map((message) => ({ rule: "DOC-001", file: MANIFEST, message }));
  if (reg.manifestError) return out;
  for (const r of reg.manifest.registers || []) {
    if (!r?.path || r.external) continue;
    const hp = headerPath(r);
    for (const p of headerProblems(readHeader(hp, reg.files[hp], r.prefix))) {
      out.push({ rule: "DOC-001", file: hp, message: `register "${r.title}": ${p}. See ${MANIFEST}.` });
    }
  }
  return out;
}

/** DOC-002: a register this change touches moved its version, unless only its rows changed. */
export function doc002(reg) {
  if (!reg?.manifest || !Array.isArray(reg.changed) || !reg.base) return [];
  const out = [];
  for (const r of reg.manifest.registers || []) {
    if (!r?.path || r.external) continue;
    const touched = reg.changed.filter((f) => covers(r, f));
    if (!touched.length) continue;
    const hp = headerPath(r);
    const lost = [hp, r.path].find((p) => reg.baseUnreadable?.includes(p));
    if (lost) {
      // Fail closed: an unreadable base copy is not a new register (DOM-18910, a blobless CI clone).
      out.push({
        rule: "DOC-002",
        file: hp,
        message: `could not read ${lost} at the base commit ${String(reg.baseRef || "").slice(0, 12)}, so this change cannot be compared. Does the checkout lack git credentials for its lazy blob fetches?`,
      });
      continue;
    }
    const before = readHeader(hp, reg.base[hp], r.prefix);
    if (before.error || headerProblems(before).length) continue; // new, or first versioned in this change
    const after = readHeader(hp, reg.files[hp], r.prefix);
    if (after.error || !parseVersion(after.version)) continue; // DOC-001 says why
    if (r.rows?.length && !isDir(r.path)) {
      const same = rulesText(r.path, reg.base[r.path], r.rows, r.prefix) === rulesText(r.path, reg.files[r.path], r.rows, r.prefix);
      if (same) continue;
    }
    if (compareVersions(after.version, before.version) > 0) continue;
    const what = r.rows?.length ? "its rules (outside the rows it names)" : touched.length > 1 ? `${touched.length} of its files` : touched[0];
    out.push({
      rule: "DOC-002",
      file: hp,
      message: `register "${r.title}" changed (${what}) and its version is still ${after.version}. Raise it and add the change: \`dd registers bump ${r.path} "what changed (DOM-n)"\`.`,
    });
  }
  return out;
}

/** The path a watched file is excused by, or null. */
function excuse(manifest, file) {
  if (file === MANIFEST || file === (manifest.index || DEFAULT_INDEX)) return "manifest";
  if ((manifest.registers || []).some((r) => r?.path && covers(r, file))) return "register";
  for (const rec of manifest.records || []) {
    if (rec.path && (isDir(rec.path) ? file.startsWith(rec.path) : rec.path === file)) return "record";
    if (rec.glob && globToRegExp(rec.glob).test(file)) return "record";
  }
  if (DATED.test(file.slice(file.lastIndexOf("/") + 1))) return "dated";
  return null;
}

/** DOC-003: a new process document in a watched folder joins the manifest, as a register or a record. */
export function doc003(reg, paths) {
  if (!reg?.manifest || !Array.isArray(paths)) return [];
  const watch = (reg.manifest.watch || []).map(globToRegExp);
  const out = [];
  for (const f of paths) {
    if (!watch.some((re) => re.test(f))) continue;
    if (excuse(reg.manifest, f)) continue;
    out.push({ rule: "DOC-003", file: f, message: `${f} is in a folder ${MANIFEST} watches and is neither a register nor a record. Add it to registers (with a header) or to records (with why).` });
  }
  return out;
}

const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
// "versions.-1.version" reads a list's newest entry, for a register that keeps its own version list.
const dig = (obj, key) => key?.split(".").reduce((o, k) => (o == null ? o : Array.isArray(o) && /^-?\d+$/.test(k) ? o.at(Number(k)) : o[k]), obj);

/** One row per register: what the index prints. */
export function indexRows(reg) {
  const m = reg.manifest;
  return (m.registers || []).filter((r) => r?.path).map((r) => {
    const hp = headerPath(r);
    if (r.external) {
      let j = null;
      try { j = JSON.parse(reg.files[hp] ?? "null"); } catch { /* shown as unread */ }
      const v = dig(j, r.external.version);
      return { title: r.title, path: r.path, version: v == null ? "its own scheme" : String(v), updated: dig(j, r.external.updated) ?? "", owner: r.external.owner ?? "", change: r.external.note ?? "" };
    }
    const h = readHeader(hp, reg.files[hp], r.prefix);
    const latest = Array.isArray(h.changes) ? CHANGE.exec(h.changes[0] ?? "")?.[3] ?? "" : "";
    return { title: r.title, path: r.path, version: h.version ?? "missing", updated: h.updated ?? "", owner: h.owner ?? "", change: latest, rows: r.rows };
  });
}

/** The index, exactly as `dd registers --write` writes it. Nothing in it depends on today. */
export function renderIndex(reg) {
  const m = reg.manifest;
  const index = m.index || DEFAULT_INDEX;
  const from = posix.dirname(index);
  const rows = indexRows(reg);
  const groups = new Map();
  for (const r of rows) {
    const g = (m.registers.find((x) => x.path === r.path)?.group) || "Registers";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  }
  const lines = [
    `# ${m.title || "Registers"}`,
    "",
    "<!-- Generated by `dd registers --write` from docs/registers.json and each register's own header. Never edit by hand: DOC-004 fails when this file differs from what the registers say. -->",
    "",
    m.about ? `${m.about}\n` : null,
    "Each register carries its own version (major.minor, from 0.1; 1.0 means the founder approved it), the date of that version, its owner and a change log, newest first. A data register's version moves when its rules or fields change; its rows change every day and git holds their history.",
    "",
  ].filter((l) => l !== null);
  for (const [g, list] of groups) {
    lines.push(`## ${g}`, "", "| Register | Version | Date | Owner | Latest change |", "| --- | --- | --- | --- | --- |");
    for (const r of list) {
      const link = posix.relative(from, r.path.replace(/\/$/, "")) + (isDir(r.path) ? "/" : "");
      const title = r.rows?.length ? `${r.title} (data: rows in ${r.rows.join(", ")})` : r.title;
      lines.push(`| [${cell(title)}](${link}) | ${cell(r.version)} | ${cell(r.updated)} | ${cell(r.owner)} | ${cell(r.change)} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/** DOC-004: the committed index is the generated one. */
export function doc004(reg) {
  if (!reg?.manifest || !Array.isArray(reg.manifest.registers)) return [];
  const index = reg.manifest.index || DEFAULT_INDEX;
  const want = renderIndex(reg);
  if (reg.index === want) return [];
  return [{ rule: "DOC-004", file: index, message: reg.index == null ? `${index} is missing. Write it with \`dd registers --write\`.` : `${index} is not what the registers say. Regenerate it with \`dd registers --write\`; never edit it by hand.` }];
}

// ---- Loading from a checkout ----------------------------------------------------------------

function git(root, args) {
  try {
    return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

/**
 * The commit a change is measured from: DD_BASE_SHA; else the pull request's or merge queue's base
 * from the Actions event; else where HEAD left origin's default branch. null when none can be found.
 */
export function baseRevision(root, env = process.env) {
  if (env.DD_BASE_SHA) return env.DD_BASE_SHA;
  if (env.GITHUB_EVENT_PATH && existsSync(env.GITHUB_EVENT_PATH)) {
    try {
      const ev = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
      const sha = ev.pull_request?.base?.sha || ev.merge_group?.base_sha;
      if (sha) return sha;
    } catch { /* fall through */ }
  }
  const head = git(root, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"])?.trim() || "refs/remotes/origin/main";
  return git(root, ["merge-base", "HEAD", head])?.trim() || null;
}

/** The registers view of a checkout, or undefined when it has no manifest. */
export function loadRegisters(root, env = process.env) {
  const mp = join(root, MANIFEST);
  if (!existsSync(mp)) return undefined;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(mp, "utf8"));
  } catch (e) {
    return { manifest: null, manifestError: e.message, files: {}, base: null, changed: null, index: null };
  }
  const read = (p) => { const a = join(root, p); return existsSync(a) && statSync(a).isFile() ? readFileSync(a, "utf8") : null; };
  const wanted = new Set();
  for (const r of manifest.registers || []) {
    if (!r?.path) continue;
    wanted.add(headerPath(r));
    if (!isDir(r.path)) wanted.add(r.path);
  }
  const files = {};
  for (const p of wanted) files[p] = read(p);
  const base = baseRevision(root, env);
  let changed = null;
  let baseFiles = null;
  const unreadable = [];
  if (base) {
    // --no-renames: rename detection reads blobs, which a blobless clone may not be able to fetch.
    const diff = git(root, ["diff", "--name-only", "--no-renames", base]);
    const untracked = git(root, ["ls-files", "--others", "--exclude-standard"]);
    if (diff != null) {
      changed = [...new Set([...diff.split("\n"), ...(untracked || "").split("\n")])].filter(Boolean);
      baseFiles = {};
      // Only the registers this change touches are read at the base: in a blobless clone each read is a fetch.
      const touched = new Set();
      for (const r of manifest.registers || []) {
        if (!r?.path || !changed.some((f) => covers(r, f))) continue;
        touched.add(headerPath(r));
        if (!isDir(r.path)) touched.add(r.path);
      }
      for (const p of touched) {
        baseFiles[p] = git(root, ["show", `${base}:${p}`]);
        // ls-tree reads only trees, so it tells "not there at the base" from "there but unreadable".
        if (baseFiles[p] == null && git(root, ["ls-tree", "--name-only", base, "--", p])?.trim()) unreadable.push(p);
      }
    }
  }
  return { manifest, files, base: baseFiles, baseRef: base, baseUnreadable: unreadable, changed, index: read(manifest.index || DEFAULT_INDEX) };
}

// ---- Bumping ---------------------------------------------------------------------------------

/** The next minor version: "0.9" -> "0.10". */
export const nextMinor = (v) => { const p = parseVersion(v); return `${p[0]}.${p[1] + 1}`; };

/**
 * Text with the header moved to `version` (default: the next minor) on `date`, and `summary` as the
 * newest change. Edits lines in place, so the rest of the file keeps its layout.
 */
export function bumpText(path, text, summary, date, version, prefix = "") {
  const h = readHeader(path, text, prefix);
  if (h.error || !parseVersion(h.version)) throw new Error(`${path}: no version to raise (${h.error || h.version})`);
  const next = version || nextMinor(h.version);
  if (compareVersions(next, h.version) <= 0) throw new Error(`${path}: ${next} is not above ${h.version}`);
  const entry = `${next} ${date}: ${summary}`;
  if (kindOf(path) === "json") {
    let t = text.replace(new RegExp(`("${prefix}version"\\s*:\\s*)"[^"]*"`), `$1"${next}"`).replace(new RegExp(`("${prefix}updated"\\s*:\\s*)"[^"]*"`), `$1"${date}"`);
    return t.replace(new RegExp(`("${prefix}changes"\\s*:\\s*\\[)(\\s*)`), (_m, open, ws) => `${open}${ws}${JSON.stringify(entry)},${ws}`);
  }
  const lines = text.split("\n");
  const limit = kindOf(path) === "md" ? (frontMatter(text)?.length ?? 0) + 1 : lines.length;
  for (let i = 0; i < limit; i++) {
    if (lines[i].startsWith(`${prefix}version:`)) lines[i] = `${prefix}version: "${next}"`;
    else if (lines[i].startsWith(`${prefix}updated:`)) lines[i] = `${prefix}updated: ${date}`;
    else if (new RegExp(`^${prefix}changes:\\s*$`).test(lines[i])) {
      const indent = /^(\s+)-/.exec(lines[i + 1] ?? "")?.[1] ?? "  ";
      lines.splice(i + 1, 0, `${indent}- ${JSON.stringify(entry)}`);
      i++;
    }
  }
  return lines.join("\n");
}
