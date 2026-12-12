// The picture behind a result: a check about a value read earlier keeps the picture of the page when that value was
// read, a check that reads the page keeps one when it compares, and a picture that cannot be kept never costs the
// comparison. In a run whose pictures leave the machine (`--live`), each is a covered picture of the window, with
// what was read framed by the engine, not by the page. A real browser, a stand-in application on this machine, no
// model.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { CAPTURE_LIMITS } from "../src/execute/capture.ts";
import { runScenario } from "../src/execute/run.ts";
import { LiveLog } from "../src/live.ts";
import { AssertionResult, Manifest, type Scenario, type ScenarioResult, type Step } from "../src/schema.ts";

async function app(): Promise<{ baseUrl: string; server: Server }> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://app");
    const html = (body: string) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(`<!doctype html><html><body style="margin:0;background:#fff">${body}</body></html>`);
    };
    // The total far down the page, below the window, next to a password field that must stay covered.
    if (url.pathname === "/cart") {
      return html(`<div style="height:1500px">Items</div>
        <label for="p" style="display:block;font-size:40px">Password</label><input id="p" type="password" value="hunter2" style="display:block;width:1200px;height:200px;font-size:100px">
        <p data-testid="total" style="margin:40px;width:300px;height:60px;font-size:40px">60</p>`);
    }
    // Noise that does not compress: over the whole window, a picture larger than one may be; over half of it, a
    // picture that fits, of which a few use up what a scenario may keep.
    if (url.pathname === "/noise" || url.pathname === "/half-noise") {
      const height = url.pathname === "/noise" ? 720 : 360;
      return html(`<p data-testid="total" style="position:absolute;top:10px;left:10px;margin:0;font-size:40px;background:#fff">60</p><canvas id="c" width="1280" height="${height}" style="display:block"></canvas><script>
        const c = document.getElementById("c").getContext("2d"); const d = c.createImageData(1280, ${height}); let s = 7;
        for (let i = 0; i < d.data.length; i++) { s = (s * 16807) % 2147483647; d.data[i] = i % 4 === 3 ? 255 : s % 256; }
        c.putImageData(d, 0, 0);</script>`);
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("Not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

const step = (tool: string, input: Record<string, unknown>): Step => ({ tool, input, ok: true, summary: "recorded" });
const FINISH = step("finish", { outcome: "completed", reason: "Done." });
const TOTAL = { source: "page", by: "testid", value: "total" };
const SCENARIO: Scenario = {
  id: "S1",
  title: "The total",
  basis: "requirement",
  requirementIds: [],
  intent: "Read the total.",
  fixtures: {},
  observations: [{ name: "total", what: "The total", when: "on the cart", unit: "plain", type: "text" }],
  assertions: [
    { id: "A1", description: "The total read on the cart", kind: "text_equals", expected: { literal: "60" }, actual: { observation: "total" } },
    { id: "A2", description: "The total as it is now", kind: "text_equals", expected: { literal: "61" } },
  ],
};

async function run(steps: Step[], how: "live" | "capture" | "plain"): Promise<{ result: ScenarioResult; dir: string }> {
  const { baseUrl, server } = await app();
  const dir = mkdtempSync(path.join(tmpdir(), "rp-check-pictures-"));
  try {
    const result = await runScenario({
      scenario: SCENARIO,
      manifest: Manifest.parse({ baseUrl }),
      outDir: path.join(dir, "scenario"),
      mode: { kind: "replay", steps },
      viewport: { width: 1280, height: 720 },
      ...(how === "live" ? { live: { log: new LiveLog(path.join(dir, "live")), attempt: "first" as const } } : {}),
      ...(how === "capture" ? { capture: true } : {}),
    });
    return { result, dir: path.join(dir, "scenario") };
  } finally {
    server.close();
  }
}

const READ_AND_CHECK = [
  step("navigate", { path: "/cart" }),
  step("observe", { name: "total", target: TOTAL }),
  step("check", { assertionId: "A1" }),
  step("check", { assertionId: "A2", target: TOTAL }),
  FINISH,
];

async function pixel(file: string, type: "jpeg" | "png", x: number, y: number): Promise<number[]> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    return await page.evaluate(
      async ({ data, type, x, y }) => {
        const image = new Image();
        image.src = `data:image/${type};base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        return [image.width, image.height, ...Array.from(context.getImageData(x, y, 1, 1).data).slice(0, 3)];
      },
      { data: readFileSync(file).toString("base64"), type, x, y },
    );
  } finally {
    await browser.close();
  }
}
const near = (colour: number[], to: number[], by = 40) => colour.every((value, i) => Math.abs(value - to[i]!) <= by);

test("a check about a value read earlier keeps the picture of the page when it was read, as a live run keeps it: covered, of the window, with the value framed", async () => {
  const { result, dir } = await run(READ_AND_CHECK, "live");
  const [earlier, now] = result.assertionResults;
  assert.equal(earlier!.assertionId, "A1");
  assert.equal(earlier!.pass, true);
  assert.equal(earlier!.screenshot, "reading-2.jpg", "the picture of the step that read the total");
  assert.equal(now!.screenshot, "check-A2.jpg");
  for (const made of result.assertionResults) assert.ok(AssertionResult.safeParse(made).success);
  const file = path.join(dir, "reading-2.jpg");
  assert.equal(readFileSync(file).subarray(0, 3).toString("hex"), "ffd8ff", "a JPEG");
  assert.ok(readFileSync(file).length <= CAPTURE_LIMITS.screenshotBytes);
  // The window was moved to the total, far below where the page opened, and the engine drew its frame round it.
  const [width, height] = await pixel(file, "jpeg", 0, 0);
  assert.deepEqual([width, height], [1280, 720], "the window, not the whole page");
  const total = await (async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      const { baseUrl, server } = await app();
      try {
        await page.goto(`${baseUrl}/cart`);
        await page.getByTestId("total").scrollIntoViewIfNeeded();
        return (await page.getByTestId("total").boundingBox())!;
      } finally {
        server.close();
      }
    } finally {
      await browser.close();
    }
  })();
  assert.ok(near((await pixel(file, "jpeg", Math.round(total.x) - 5, Math.round(total.y + total.height / 2))).slice(2), [0x2a, 0x3c, 0xd4]), "the frame is drawn beside the total");
  // The password field above it is in the window too, and covered.
  const field = await pixel(file, "jpeg", 600, Math.round(total.y) - 200);
  assert.ok(near(field.slice(2), [0x3a, 0x3a, 0x3a], 12), `the password field is covered (${field.slice(2).join(",")})`);
});

test("a run that is not live keeps the whole page as before, and the check about a value read earlier now has its picture too", async () => {
  const { result, dir } = await run(READ_AND_CHECK, "plain");
  const [earlier, now] = result.assertionResults;
  assert.equal(earlier!.screenshot, "reading-2.png");
  assert.equal(now!.screenshot, "check-A2.png");
  const [, height] = await pixel(path.join(dir, "reading-2.png"), "png", 0, 0);
  assert.ok(height > 1500, "the whole page");
});

test("a run that collects keeps its own picture after every step and no other: nothing changes there", async () => {
  const { result, dir } = await run(READ_AND_CHECK, "capture");
  for (const made of result.assertionResults) {
    assert.equal(made.screenshot, undefined);
    assert.equal(made.noScreenshot, undefined);
  }
  assert.deepEqual(readdirSync(dir).filter((name) => /^(reading|check)-/.test(name)), []);
  assert.ok(result.capture!.steps.some((entry) => entry.screenshot !== undefined));
});

test("a picture that cannot be kept is said, and the comparison stands: a page far larger than a picture may be", async () => {
  const steps = [step("navigate", { path: "/noise" }), step("observe", { name: "total", target: TOTAL }), step("check", { assertionId: "A1" }), step("check", { assertionId: "A2", target: TOTAL }), FINISH];
  const { result, dir } = await run(steps, "live");
  assert.deepEqual(result.assertionResults.map((made) => [made.assertionId, made.pass]), [["A1", true], ["A2", false]], "both compared");
  for (const made of result.assertionResults) {
    assert.equal(made.screenshot, undefined);
    assert.equal(made.noScreenshot, "The picture was larger than the limit.");
  }
  assert.deepEqual(readdirSync(dir).filter((name) => /^(reading|check)-/.test(name)), []);
});

test("a scenario's pictures are held to the limit on all of them together, and those over it are said", async () => {
  // Enough readings of a page whose pictures are large to go past the limit for one scenario.
  const many = Array.from({ length: 24 }, (_, i) => `t${i}`);
  const scenario: Scenario = {
    ...SCENARIO,
    observations: many.map((name) => ({ name, what: "The total", when: `reading ${name}`, unit: "plain" as const, type: "text" as const })),
    assertions: many.map((name, i) => ({ id: `A${i + 1}`, description: name, kind: "text_equals" as const, expected: { literal: "60" }, actual: { observation: name } })),
  };
  const { baseUrl, server } = await app();
  const dir = mkdtempSync(path.join(tmpdir(), "rp-check-pictures-"));
  try {
    const steps = [step("navigate", { path: "/half-noise" }), ...many.map((name) => step("observe", { name, target: TOTAL })), ...many.map((_, i) => step("check", { assertionId: `A${i + 1}` })), FINISH];
    const result = await runScenario({
      scenario,
      manifest: Manifest.parse({ baseUrl }),
      outDir: path.join(dir, "scenario"),
      mode: { kind: "replay", steps },
      viewport: { width: 1280, height: 720 },
      live: { log: new LiveLog(path.join(dir, "live")), attempt: "first" },
    });
    assert.equal(result.assertionResults.length, many.length, "every comparison was made");
    const kept = result.assertionResults.filter((made) => made.screenshot !== undefined);
    const said = result.assertionResults.filter((made) => made.noScreenshot !== undefined);
    assert.ok(kept.length > 0 && said.length > 0, `some kept (${kept.length}) and some said (${said.length})`);
    assert.equal(kept.length + said.length, many.length);
    for (const made of said) assert.match(made.noScreenshot!, /^The (limit on pictures for one scenario was reached|picture was larger than the limit)\.$/);
    const bytes = readdirSync(path.join(dir, "scenario")).filter((name) => name.startsWith("reading-")).reduce((sum, name) => sum + readFileSync(path.join(dir, "scenario", name)).length, 0);
    assert.ok(bytes <= CAPTURE_LIMITS.screenshotBytesPerScenario, `${bytes} bytes`);
  } finally {
    server.close();
  }
});
