// CI-049: every container class must be certain to stop once idle (founder, 23 December 2026, DOM-17703).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { CHECKS, containerStopGaps } from "../lib/rules.mjs";
import { loadFsView } from "../lib/view.mjs";
import { FIXTURES } from "./fixtures.mjs";

const good = FIXTURES["CI-049"].pass.containers[0].text;

test("each part of the stop is needed", () => {
  assert.deepEqual(containerStopGaps(good), []);
  assert.equal(containerStopGaps(good.replace("await this.destroy()", "await this.stop()")).length, 1);
  assert.equal(containerStopGaps(good.replace("this.ctx.storage.put", "this.remember")).length, 1);
  assert.equal(containerStopGaps(good.replace("await this.onActivityExpired()", "console.log('idle')")).length, 1);
  assert.equal(containerStopGaps(good.replace("await this.destroy()", "// await this.destroy()")).length, 1);
  const inAlarm = good.replace("await this.onActivityExpired()", "await this.destroy()").replace(/ {2}override async onActivityExpired[\s\S]*?\n {2}\}\n/, "");
  assert.ok(!inAlarm.includes("onActivityExpired"));
  assert.deepEqual(containerStopGaps(inAlarm), [], "a forced stop in the alarm is enough: the normal stop may stay polite");
});

test("a checkout finds container classes, and leaves tests, build output and other classes alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-049-"));
  execFileSync("git", ["init", "-q", dir]);
  const bad = "import { Container } from '@cloudflare/containers';\nexport class PdfSanitiser extends Container {\n  sleepAfter = '5m';\n}\n";
  for (const [path, text] of Object.entries({
    "app/pdf.ts": bad,
    "app/good.ts": good,
    "app/test/fake.ts": bad,
    "app/.cloudflare/out/index.js": bad,
    "app/ui.tsx": "class Box extends ContainerView {}\n",
  })) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  execFileSync("git", ["-C", dir, "add", "-A", "-f"]);
  const found = CHECKS["CI-049"](loadFsView(dir), {});
  assert.deepEqual(found.map((f) => [f.file, f.line]), [["app/pdf.ts", 2]]);
});
