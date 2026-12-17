// Looks at a site the way its author must before it is used: both copies, at a desktop and a phone width, as loaded
// and after the page has been scrolled to its end, with the measurements a missing picture or a script error leaves.
// `npx tsx bench/shoot.ts storefront /tmp/shots`
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { startBench } from "./server.ts";
import { loadSites } from "./sites.ts";

const [wanted, out = "shots"] = process.argv.slice(2);
const sites = await loadSites(wanted);
if (sites.length === 0) { console.error(`No site "${wanted}".`); process.exit(1); }
await mkdir(out, { recursive: true });
const bench = await startBench();
const browser = await chromium.launch();
const report: Record<string, unknown> = {};
for (const site of sites) {
  for (const variant of ["control", "defective"] as const) {
    for (const [label, viewport] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]] as const) {
      const mount = bench.mount(site, variant);
      const page = await browser.newPage({ viewport });
      const consoleErrors: string[] = [];
      const failed: string[] = [];
      page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text().slice(0, 200)); });
      page.on("pageerror", (error) => consoleErrors.push(`pageerror: ${error.message.slice(0, 200)}`));
      page.on("response", (response) => { if (response.status() >= 400) failed.push(`${response.status()} ${response.url().replace(mount.url, "")}`); });
      page.on("requestfailed", (request) => failed.push(`failed ${request.url().replace(mount.url, "")}`));
      await page.goto(mount.url, { waitUntil: "load" });
      await page.waitForTimeout(2500);
      const name = `${site.id}-${variant}-${label}`;
      await page.screenshot({ path: path.join(out, `${name}-1-loaded.png`) });
      // Scroll the way a visitor does, so that what loads on scroll loads.
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      for (let y = 0; y < height; y += Math.round(viewport.height * 0.8)) { await page.mouse.wheel(0, Math.round(viewport.height * 0.8)); await page.waitForTimeout(250); }
      await page.waitForTimeout(1500);
      await page.screenshot({ path: path.join(out, `${name}-2-scrolled.png`) });
      // Take every overlay away, to see the page under them.
      await page.evaluate(() => { for (const el of Array.from(document.querySelectorAll("dialog[open], [role=dialog], [aria-modal=true]"))) (el as HTMLElement).style.display = "none"; });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(out, `${name}-3-full.png`), fullPage: true });
      const pictures = await page.evaluate(() => Array.from(document.images).filter((img) => img.complete && img.naturalWidth === 0 && img.getAttribute("src")).map((img) => img.getAttribute("src")));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      report[name] = { url: mount.url, height, picturesNotLoaded: pictures, consoleErrors, failed, sidewaysOverflowPx: Math.max(0, overflow), signals: mount.seen.filter((seen) => seen.signal).map((seen) => `${seen.signal!.kind}:${seen.signal!.id}:${seen.signal!.value}`) };
      await page.close();
    }
  }
}
await writeFile(path.join(out, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
await bench.close();
