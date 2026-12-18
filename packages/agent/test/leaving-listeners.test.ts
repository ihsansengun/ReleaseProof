// The start-up script that keeps a page from being told it is being left, in a browser that refuses `unload` (as
// Chromium does once unload is deprecated) and in one that allows it. In a real browser, against a page made here.
// No model is used.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { chromium } from "playwright";
import { UNSEEN_SENDS_REMOVED } from "../src/execute/request-policy.ts";

/**
 * A page that tries to send something as it is left, from each listener it may add for that. It adds one for unload
 * only where the browser allows it: elsewhere its own would be reported as a violation, as the script's was.
 */
const PAGE = `<!doctype html><title>left</title><a href="/next">next</a><script>
  const policy = document.featurePolicy;
  const unloads = !policy || policy.allowsFeature("unload");
  for (const name of unloads ? ["pagehide", "unload", "freeze", "visibilitychange"] : ["pagehide", "freeze", "visibilitychange"]) {
    addEventListener(name, () => { try { fetch("/told-" + name, { method: "POST" }); } catch (e) {} });
  }
</script>`;

async function leave(args: string[]) {
  const seen: string[] = [];
  const s = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "content-type": "text/html" });
    res.end(req.url === "/" ? PAGE : "<!doctype html><title>next</title><p>next</p>");
  });
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ args });
  try {
    const context = await browser.newContext();
    await context.addInitScript(UNSEEN_SENDS_REMOVED);
    const page = await context.newPage();
    const said: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warning") said.push(message.text());
    });
    const origin = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    await page.goto(`${origin}/`);
    const unloadAllowed = await page.evaluate(() => {
      const policy = (document as unknown as { featurePolicy?: { allowsFeature(name: string): boolean } }).featurePolicy;
      return policy ? policy.allowsFeature("unload") : true;
    });
    await page.click("a");
    await page.waitForURL(`${origin}/next`);
    await page.waitForTimeout(300);
    return { said, told: seen.filter((line) => line.includes("/told-")), unloadAllowed };
  } finally {
    await browser.close();
    s.close();
  }
}

test("where the browser refuses unload, the script adds no listener for it, so the page's console shows no error of the script's", async () => {
  const left = await leave(["--enable-features=DeprecateUnload"]);
  assert.equal(left.unloadAllowed, false, "this browser was meant to refuse unload");
  assert.deepEqual(left.said.filter((text) => /unload/i.test(text)), []);
  // The page is still not told it is being left, and so sends nothing then.
  assert.deepEqual(left.told, []);
});

test("where the browser allows unload, the page is not told of that either, nor of being hidden or left", async () => {
  const left = await leave(["--disable-features=DeprecateUnload"]);
  assert.equal(left.unloadAllowed, true, "this browser was meant to allow unload");
  assert.deepEqual(left.said.filter((text) => /unload/i.test(text)), []);
  assert.deepEqual(left.told, []);
});
