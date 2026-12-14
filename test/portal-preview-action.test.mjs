import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The portal preview report (Doman-Digital DOM-19537): a preview deploy tells the portal where it went, proving its
// repository and commit with the job's GitHub OIDC token. It must never fail a deploy, never print a token, and never
// take a secret as an input.
const action = readFileSync(new URL("../.github/actions/portal-preview/action.yml", import.meta.url), "utf8");
const script = fileURLToPath(new URL("../.github/actions/portal-preview/run.sh", import.meta.url));
const requestToken = "request-token-fixture";
const jwt = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl";
const ENDPOINT = "https://portal.domandigital.co.uk/api/webhooks/preview-deploy";

function run({ portalStatus = "201", portalBody = { recorded: true, project: "Fixture build" }, oidcStatus = "200", oidcBody = { value: jwt }, ...over } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "dd-portal-preview-")); mkdirSync(join(dir, "bin"));
  const env = {
    ...process.env,
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    PREVIEW_URL: "https://staging.example.com/",
    PREVIEW_WORKER: "example-preview",
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://pipelines.example.invalid/token?api-version=2.0",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: requestToken,
    GITHUB_STEP_SUMMARY: join(dir, "summary"),
    TEST_LOG: join(dir, "calls.jsonl"),
    TEST_PORTAL: JSON.stringify({ status: portalStatus, body: portalBody }),
    TEST_OIDC: JSON.stringify({ status: oidcStatus, body: oidcBody }),
    ...over,
  };
  writeFileSync(join(dir, "bin/curl"), `#!/usr/bin/env node
const fs=require('node:fs');const args=process.argv.slice(2);const url=args.at(-1);
fs.appendFileSync(process.env.TEST_LOG,JSON.stringify({args,stdin:fs.readFileSync(0,'utf8')})+'\\n');
const r=JSON.parse(url===${JSON.stringify(ENDPOINT)}?process.env.TEST_PORTAL:process.env.TEST_OIDC);
fs.writeFileSync(args[args.indexOf('--output')+1],typeof r.body==='string'?r.body:JSON.stringify(r.body));
process.stdout.write(r.status);
`, { mode: 0o755 });
  try {
    const r = spawnSync("bash", [script], { env, encoding: "utf8" });
    const summary = existsSync(env.GITHUB_STEP_SUMMARY) ? readFileSync(env.GITHUB_STEP_SUMMARY, "utf8") : "";
    const calls = existsSync(env.TEST_LOG) ? readFileSync(env.TEST_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
    assert.equal(r.status, 0, "the report must never fail a deploy");
    const printed = `${r.stdout}${r.stderr}${summary}`.replace(`::add-mask::${jwt}`, "");
    assert.ok(!printed.includes(requestToken) && !printed.includes(jwt), "no token is printed");
    for (const c of calls) assert.ok(!c.args.some((a) => a.includes(requestToken) || a.includes(jwt) || /authorization/i.test(a)), "no token is an argument");
    return { stdout: r.stdout, summary, calls };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("the action takes an address and a Worker name, never a secret", () => {
  assert.match(action, /using: composite/);
  assert.match(action, /run: bash "\$GITHUB_ACTION_PATH\/run.sh"/);
  assert.ok(!/secrets\.|inputs\.token|TOKEN/.test(action));
  execFileSync("bash", ["-n", script]);
});

test("it asks GitHub for a portal-audience token, then posts the address with it", () => {
  const r = run();
  assert.equal(r.calls.length, 2);
  assert.equal(r.calls[0].args.at(-1), "https://pipelines.example.invalid/token?api-version=2.0&audience=dd-portal-preview-deploys");
  assert.equal(r.calls[0].stdin, `header = "Authorization: bearer ${requestToken}"\n`);
  assert.equal(r.calls[1].args.at(-1), ENDPOINT);
  assert.equal(r.calls[1].stdin, `header = "Authorization: Bearer ${jwt}"\n`);
  assert.deepEqual(JSON.parse(r.calls[1].args[r.calls[1].args.indexOf("--data") + 1]), { url: "https://staging.example.com/", worker: "example-preview" });
  assert.match(r.summary, /recorded/);
  assert.match(r.stdout, /Fixture build/);
});

test("without id-token write it says how to fix it and asks nothing", () => {
  const r = run({ ACTIONS_ID_TOKEN_REQUEST_URL: "", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "" });
  assert.equal(r.calls.length, 0);
  assert.match(r.stdout, /id-token: write/);
});

test("a refusal shows the portal's reason and leaves the deploy green", () => {
  const r = run({ portalStatus: "409", portalBody: { error: "fixture has no project being built" } });
  assert.match(r.stdout, /::warning.*HTTP 409.*no project being built/);
});

for (const [name, options] of [["no OIDC token", { oidcStatus: "403" }], ["empty OIDC answer", { oidcBody: {} }], ["odd OIDC token", { oidcBody: { value: "not a jwt" } }], ["portal unreachable", { portalStatus: "000" }]]) {
  test(`${name} warns without failing the deploy`, () => { assert.match(run(options).stdout, /::warning/); });
}

for (const [name, options] of [["plain http", { PREVIEW_URL: "http://staging.example.com/" }], ["quote in the address", { PREVIEW_URL: 'https://a.example.com/"; echo x' }], ["multiline address", { PREVIEW_URL: "https://a.example.com/\nx" }], ["bad Worker name", { PREVIEW_WORKER: "Bad Name" }]]) {
  test(`${name} is refused before any request`, () => { const r = run(options); assert.equal(r.calls.length, 0); assert.match(r.stdout, /::warning/); });
}
