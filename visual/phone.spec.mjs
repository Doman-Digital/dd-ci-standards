// Every page the caller names, at 375px: the pull request's screenshot against its base's, both built and taken in
// this run on this machine, so fonts, the CMS and the browser are the same on both sides and only the change shows.
// The head phase also fails a sideways page or a sideways row that scrolls up and down (craft's measure, checks
// "scroll" and "rowscroll") that the base did not have, so a fault already on main does not fail every pull request.
import { expect, test } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { measurePhoneInPage, PHONE_FLOORS } from "@domandigital/craft/phone";

const phase = process.env.VISUAL_PHASE === "base" ? "base" : "head";
const out = process.env.VISUAL_OUT ?? "phone-visual";
const ratio = Number(process.env.VISUAL_MAX_DIFF_RATIO ?? "0");
const pages = (process.env.VISUAL_PAGES ?? "/").split("\n").map((p) => p.trim()).filter((p) => p.startsWith("/"));
const LAYOUT = new Set(["scroll", "rowscroll"]);
// The page's own clock starts at one moment on both sides and is stopped before the capture, so a carousel on a
// timer, a "posted 3 days ago" or the year in a footer draws the same on the base and the pull request.
const MOMENT = new Date("2026-01-05T10:00:00Z");
// How long one full-page capture may take. Taking the base needs two identical captures in a row, and a long page at
// 2x on a busy shared runner took more than Playwright's 5 seconds for one (a beauty salon site, DOM-456).
const CAPTURE_MS = 30_000;
// font-display: optional draws the fallback for the whole load when the file is not in within about 100ms, so on a
// busy runner one load had the site's semibold and the next did not. The comparison asks for block instead, on both
// sides, so every load waits for the site's own fonts. The deployed site is untouched.
export const holdFonts = (text) => text.replace(/font-display\s*:\s*(optional|swap|fallback|auto)/gi, "font-display:block");
export const nameOf = (path) => (path === "/" ? "home" : path.replace(/^\/|\/$/g, "").replace(/[^a-z0-9]+/gi, "-").toLowerCase());

for (const path of pages) {
  test(`phone ${path}`, async ({ page }) => {
    const name = nameOf(path);
    // The clock is stopped before the page loads, so every script sees the same time, and it moves only when
    // the run moves it: the page's timers and animation frames for the next five minutes, then a still page.
    await page.clock.install({ time: MOMENT });
    await page.clock.pauseAt(new Date(MOMENT.getTime() + 1_000));
    await page.route(/./, async (route) => {
      const type = route.request().resourceType();
      if (type !== "document" && type !== "stylesheet") return route.continue();
      const res = await route.fetch();
      const kind = res.headers()["content-type"] ?? "";
      if (!/text\/(html|css)/.test(kind)) return route.fulfill({ response: res });
      return route.fulfill({ response: res, body: holdFonts(await res.text()) });
    });
    // A request that never finishes (a map, a chat widget) must not hang the run: wait for quiet, but not for ever.
    const settle = async () => {
      await page.waitForLoadState("load", { timeout: 10_000 }).catch(() => {});
      await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
    };
    const res = await page.goto(path, { waitUntil: "domcontentloaded" });
    expect(res?.status(), `${path} answers`).toBeLessThan(400);
    // Recorded at once, so a base that times out anywhere after this still counts as a page the base has.
    const answered = `${out}/base/${name}.answered`;
    if (phase === "base") { mkdirSync(`${out}/base`, { recursive: true }); writeFileSync(answered, String(res?.status())); }
    await settle();
    // Lazy images and fonts load before the capture: walk the page once, then back to the top. The waits are the
    // run's own, in real time, because the page's clock is stopped.
    // Every image is asked for now rather than on scroll, and every declared font face is loaded, so nothing is
    // still arriving or decoding between two captures (a 3% difference on one page between captures 100ms apart).
    const height = await page.evaluate(async () => {
      for (const img of document.querySelectorAll("img[loading=lazy]")) img.loading = "eager";
      await Promise.all([...(document.fonts ?? [])].map((f) => f.load().catch(() => {})));
      await document.fonts?.ready;
      return document.documentElement.scrollHeight;
    });
    for (let y = 0; y < height; y += 600) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      await page.waitForTimeout(60);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.clock.runFor(5 * 60_000);
    await settle();
    // Capped in the run's own time: the page's setTimeout is stopped with its clock.
    const images = page.evaluate(async () => {
      const wait = (img) => (img.complete ? Promise.resolve() : new Promise((done) => { img.addEventListener("load", done, { once: true }); img.addEventListener("error", done, { once: true }); }));
      const all = [...document.images].map((img) => wait(img).then(() => img.decode?.().catch(() => {})));
      await Promise.all(all);
      await document.fonts?.ready;
    });
    await Promise.race([images, page.waitForTimeout(15_000)]);
    // A page the base does not have is new: nothing to compare it with, so it is reported and only measured. A page
    // the base answered but could not capture is not new: the head fails it rather than skip the comparison.
    if (phase === "head" && !existsSync(`${out}/base/${name}.png`)) {
      expect(existsSync(answered), `${path}: the base answered but its screenshot was not taken; see the base phase's log`).toBe(false);
      test.info().annotations.push({ type: "new page", description: `${path} is not on the base` });
    }
    // A video's frame and a third-party frame differ between any two loads: masked on both sides.
    else await expect(page).toHaveScreenshot(`${name}.png`, { fullPage: true, animations: "disabled", caret: "hide", maxDiffPixelRatio: ratio, timeout: CAPTURE_MS, mask: [page.locator("video, iframe")] });

    const findings = (await page.evaluate(measurePhoneInPage, { ...PHONE_FLOORS })).filter((f) => LAYOUT.has(f.check));
    const file = `${out}/base/${name}.layout.json`;
    if (phase === "base") {
      mkdirSync(`${out}/base`, { recursive: true });
      writeFileSync(file, JSON.stringify(findings));
      return;
    }
    const before = new Set((existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []).map((f) => `${f.check} ${f.element}`));
    const fresh = findings.filter((f) => !before.has(`${f.check} ${f.element}`)).map((f) => `${f.check} ${f.element}: ${f.detail}`);
    expect(fresh, `${path}: new layout faults at 375px`).toEqual([]);
  });
}
