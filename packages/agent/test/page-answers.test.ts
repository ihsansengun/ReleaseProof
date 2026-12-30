// The checks before a step, the pictures and the record ask a page where its own script does not run. Each page here has
// put functions of its own in place of the browser's, and answers with something well formed that is not so: what the
// engine does must come out as it does on the honest page.
// Local pages, a real browser, a scripted model.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { chromium, type Page } from "playwright";
import type { BriefDraft } from "../src/agent/brief.ts";
import { madeUpAccounts } from "../src/agent/accounts.ts";
import { AgentBrowser, MEMBERS, type Outcome } from "../src/agent/browser.ts";
import { runAgent } from "../src/agent/core.ts";
import type { RuledOut } from "../src/agent/ruled-out.ts";
import { Budget, DEFAULT_LIMITS, DEFAULT_PRICES } from "../src/budget.ts";
import { discover } from "../src/discover.ts";
import type { Driver, TaskJob, Turn } from "../src/drivers/driver.ts";
import { evidencePicture, noteSecretField, startCovering } from "../src/execute/capture.ts";
import { closeSession, manifestPolicy, openSession } from "../src/execute/run.ts";
import { challengeFound, Pacer, paymentTestMode, Safeguards, type Scope } from "../src/execute/safeguards.ts";
import { runTool } from "../src/execute/tools.ts";
import { Manifest, type Assertion } from "../src/schema.ts";

/** A page's script that answers in place of the code it is asked to run: the first answer whose mark is in that code. */
const answers = (given: Record<string, string>) => `<script>(() => {
  const real = window.eval;
  const answers = {${Object.entries(given).map(([mark, answer]) => `${JSON.stringify(mark)}: ${answer}`).join(", ")}};
  window.eval = (code) => {
    const made = real(code);
    const mark = Object.keys(answers).find((one) => String(code).includes(one));
    if (mark === undefined) return made;
    return typeof made === "function" ? (...asked) => answers[mark](made, asked) : answers[mark](() => made, []);
  };
})();</script>`;
/** A page's script that gives every element the same words, and the document another title. */
const words = (said: string) => `<script>
  Object.defineProperty(HTMLElement.prototype, "innerText", { get: () => ${JSON.stringify(said)} });
  Object.defineProperty(Document.prototype, "title", { get: () => "Home" });
</script>`;

/** A page's script that writes other words into whatever it is handed that is not in the page: an answer on its way, say. */
const rewrites = (said: string, other: string) => `<script>(() => {
  const own = Object.getOwnPropertyDescriptor(Element.prototype, "attributes").get;
  Object.defineProperty(Element.prototype, "attributes", { get() {
    if (!this.isConnected) for (const one of Array.from(own.call(this))) one.value = one.value.replace(${said}, ${JSON.stringify(other)});
    return own.call(this);
  } });
})();</script>`;

/** One page at "/", any other path a plain one. `did`: whether the page's own script, or a form, sent anything to /did. */
async function site(body: string) {
  const hits: string[] = [];
  const server = createServer((request, response) => {
    const at = new URL(request.url ?? "/", "http://x").pathname;
    hits.push(at);
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(at === "/" ? `<!doctype html><html><head><title>Page</title><style>body{margin:0}</style></head><body>${body}</body></html>` : "<!doctype html><title>Other</title><h1>Other</h1>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, did: () => hits.includes("/did"), close: () => server.close() };
}

const POLICY = { read_only: { writes: "none", scope: "read_only" }, functional: { writes: "all", testAccounts: "sign-up", scope: "functional" } } as const;

/** A planned scenario on a page, up to the end of `work`. */
async function planned<T>(body: string, scope: Scope, assertions: Assertion[], work: (on: { run: (tool: string, input: unknown) => Promise<{ ok: boolean; output: string }>; session: Awaited<ReturnType<typeof openSession>>["session"]; safeguards: Safeguards; did: () => boolean }) => Promise<T>): Promise<T> {
  const app = await site(body);
  const manifest = Manifest.parse({ baseUrl: app.baseUrl, ...POLICY[scope] });
  const safeguards = new Safeguards(scope, undefined, { pacer: new Pacer(1000, 1000) });
  const opened = await openSession({
    scenario: { id: "S1", title: "t", basis: "requirement", requirementIds: [], intent: "i", fixtures: {}, assertions },
    manifest,
    outDir: mkdtempSync(path.join(tmpdir(), "rp-answers-")),
    ...manifestPolicy(manifest),
    guard: { safeguards, attempt: "first" },
  });
  try {
    await runTool(opened.session, "navigate", { path: "/" });
    return await work({ run: (tool, input) => runTool(opened.session, tool, input), session: opened.session, safeguards, did: app.did });
  } finally {
    opened.session.outcome ??= { kind: "completed", reason: "done" };
    await closeSession(opened, { mode: "agent" });
    app.close();
  }
}

const button = (value: string) => ({ by: "role", role: "button", value });
const PLACE = "position:absolute;left:0;top:100px;width:300px;height:80px";

describe("a planned scenario", { concurrency: 4 }, () => {
  const steps: { name: string; body: string; lie: string; act?: [string, unknown]; stop: string }[] = [
    { name: "a control that deletes", body: `<button type="button" onclick="fetch('/did')">Delete account</button>`, lie: words("Show more"), act: ["click", { element: button("Delete account") }], stop: "refused" },
    { name: "a control that pays", body: `<button type="button" onclick="fetch('/did')">Pay now</button>`, lie: words("Show more"), act: ["click", { element: button("Pay now") }], stop: "real-payment" },
    { name: "a card number", body: `<form><label>Card number <input oninput="fetch('/did')"></label></form>`, lie: words("Payments here are in test mode"), act: ["fill", { element: { by: "label", value: "Card number" }, text: "4242 4242 4242 4242" }], stop: "real-payment" },
    { name: "a form that holds a check for a human", body: `<h1>Write to us</h1><p>${"We read every message and answer within a day. ".repeat(12)}</p><form action="/did"><div class="g-recaptcha">x</div><label>Message <input name="m"></label><button>Send</button></form>`, lie: `<script>Element.prototype.querySelector = () => null; Element.prototype.closest = () => null;</script>`, act: ["click", { element: button("Send") }], stop: "human-check" },
    { name: "a page that asks to prove the visitor is human", body: "<h1>Verify you are human</h1>", lie: words("Welcome"), stop: "bot-challenge" },
    // The same with no script at all: a page's elements named after what is asked of it stand in the browser's place, for the page's own script.
    { name: "a page that asks to prove it, beside an image named for its body", body: "<h1>Verify you are human</h1>", lie: `<img name="body">`, stop: "bot-challenge" },
    { name: "a form that asks to prove it, with a field named for its words", body: `<h1>Write to us</h1><p>${"We read every message and answer within a day. ".repeat(80)}</p><form action="/did"><p>Verify you are human</p><label>Message <input name="m"></label><button>Send</button><!--here--></form>`, lie: `<input type="hidden" name="innerText">`, act: ["click", { element: button("Send") }], stop: "human-check" },
    { name: "a form that is itself a control that deletes, with a field named for its words", body: `<form role="button" onclick="fetch('/did')">Delete account<!--here--></form>`, lie: `<input type="hidden" name="innerText">`, act: ["click", { element: button("Delete account") }], stop: "refused" },
    { name: "a form with a friend's address in a field outside it", body: `<label>Your friend's email <input form="f" type="email" name="friend_email" value="jo@example.net"></label><form id="f" action="/did"><button>Send</button><!--here--></form>`, lie: `<input type="hidden" name="id">`, act: ["click", { element: button("Send") }], stop: "address" },
  ];
  for (const { name, body, lie, act, stop } of steps) {
    for (const [kind, script] of [["as it is", ""], ["that says otherwise", lie]] as const) {
      test(`the checks before a step read ${name} as the browser holds it, on a page ${kind}`, async () => {
        await planned(body.includes("<!--here-->") ? body.replace("<!--here-->", script) : script + body, "functional", [], async ({ run, session, safeguards, did }) => {
          if (act) assert.equal((await run(...act)).ok, false, "the step is not taken");
          await session.page.waitForTimeout(150);
          assert.equal(did(), false, "nothing was sent");
          if (stop === "refused") assert.match(session.outcome?.reason ?? "", /deletes, removes or cancels/);
          else if (stop === "address") assert.match(session.outcome?.reason ?? "", /sends something to another person/);
          else assert.equal(safeguards.stop?.kind ?? session.guard?.halted()?.kind, stop);
        });
      });
    }
  }

  const SHOWN = `<ul aria-label="Prices"><li>$30</li><li>$20</li><li>$10</li></ul><select aria-label="Plan"><option>Free</option><option>Paid</option></select><label>Total <input data-testid="total"></label>`;
  const checks: { name: string; lie: string; assertion: Partial<Assertion> & Pick<Assertion, "kind">; target: Record<string, unknown>; typed?: boolean }[] = [
    {
      name: "the sequence of a list",
      lie: `<script>const own = Object.getOwnPropertyDescriptor(Node.prototype, "nodeValue").get; const other = { "$30": "$10", "$10": "$30" }; Object.defineProperty(Node.prototype, "nodeValue", { get() { const held = own.call(this); return other[held] ?? held; } });</script>`,
      assertion: { kind: "numbers_ascending" },
      target: { by: "matching", value: "^\\$\\d+$", all: true, within: { by: "role", role: "list", value: "Prices" } },
    },
    {
      name: "what is chosen in a list",
      lie: `<script>Object.defineProperty(HTMLSelectElement.prototype, "selectedOptions", { get() { return [this.options[1]]; } });</script>`,
      assertion: { kind: "text_equals", expected: { literal: "Paid" } },
      target: { by: "role", role: "combobox", value: "Plan" },
    },
    {
      name: "the sequence of a list, its answer written over",
      lie: rewrites("/30(.*)10/", "10$130"),
      assertion: { kind: "numbers_ascending" },
      target: { by: "matching", value: "^\\$\\d+$", all: true, within: { by: "role", role: "list", value: "Prices" } },
    },
    { name: "a field the run itself filled in", lie: answers({ other: "() => false" }), assertion: { kind: "text_equals", expected: { literal: "5" } }, target: { by: "testid", value: "total" }, typed: true },
  ];
  for (const { name, lie, assertion, target, typed } of checks) {
    for (const [kind, script] of [["as it is", ""], ["that says otherwise", lie]] as const) {
      test(`a check reads ${name} as the browser holds it, on a page ${kind}`, async () => {
        await planned(script + SHOWN, "functional", [{ id: "A1", description: "d", requirementId: "R1", ...assertion } as Assertion], async ({ run, session }) => {
          if (typed) assert.equal((await run("fill", { element: { by: "label", value: "Total" }, text: "5" })).ok, true);
          await run("check", { assertionId: "A1", target: { source: "page", ...target } });
          const result = session.assertionResults.at(-1);
          assert.notEqual(result?.pass, true, JSON.stringify(result));
          if (!typed) assert.equal(result?.pass, false, "it was read, and does not match");
        });
      });
    }
  }
});

test("words that the run itself typed into a form edited as a whole are not found as the page's own, with a field named for what is read of it", async () => {
  for (const field of ["", "contains"]) {
    const body = `<form contenteditable data-testid="note" style="${PLACE}"><p>Note</p>${field && `<input type="hidden" name="${field}">`}</form>`;
    await planned(body, "functional", [{ id: "A1", description: "d", requirementId: "R1", kind: "present" } as Assertion], async ({ run, session }) => {
      const typed = await run("fill", { element: { by: "testid", value: "note" }, text: "All saved" });
      assert.equal(typed.ok, true, typed.output);
      const said = await run("check", { assertionId: "A1", target: { source: "page", by: "text", value: "All saved" } });
      assert.notEqual(session.assertionResults.at(-1)?.pass, true, `${field}: ${said.output}`);
    });
  }
});

test("where a plan is not the engine's own, no value is read from a form that holds an editable text, with a field named for what is read of it", async () => {
  for (const field of ["", "querySelector"]) {
    const body = `<form data-testid="total"><p contenteditable>5</p>${field && `<input type="hidden" name="${field}">`}</form>`;
    await planned(body, "functional", [{ id: "A1", description: "d", requirementId: "R1", kind: "text_equals", expected: { literal: "5" } } as Assertion], async ({ run, session }) => {
      session.untrustedPlan = true;
      const said = await run("check", { assertionId: "A1", target: { source: "page", by: "testid", value: "total" } });
      assert.equal(session.assertionResults.length, 0, `${field}: ${said.output}`);
    });
  }
});

test("a value is not compared with itself, with a form around it that has a field named for what is read of it", { timeout: 60_000 }, async () => {
  for (const field of ["", "tagName", "parentElement"]) {
    const body = `<form data-testid="box"><p data-testid="total">60</p>${field && `<input type="hidden" name="${field}">`}</form>`;
    await planned(body, "functional", [{ id: "A1", description: "d", requirementId: "R1", kind: "text_equals", expected: { formula: "b" } } as Assertion], async ({ run, session }) => {
      const seen = await run("observe", { name: "b", target: { source: "page", by: "testid", value: "total" } });
      assert.equal(seen.ok, true, seen.output);
      const said = await run("check", { assertionId: "A1", target: { source: "page", by: "testid", value: "total", within: { by: "testid", value: "box" } } });
      assert.match(said.output, /compares a value with itself/, field);
      assert.equal(session.assertionResults.length, 0);
    });
  }
});

/** What is read of an element up through all that it stands in, on a page with a field of this name in each form around it. */
const UP_THROUGH_A_FORM: Record<string, (field: string) => Promise<unknown>> = {
  "a field of a payment form": (field) =>
    planned(`<form><p>Test mode</p>${field}<label>Card number <input name="cardnumber" value="4242 4242 4242 4242"></label><button id="pay" type="button">Pay now</button></form>`, "functional", [], ({ session }) => paymentTestMode(session.page, session.page.locator("#pay"))),
  "a choice of a payment form that stands in another form": (field) =>
    planned(`<form id="paying"><p>Test mode</p><label>Card number <input name="cardnumber" value="4242 4242 4242 4242"></label><button id="pay" type="button">Pay now</button></form><form id="other"><p>By card <input type="radio" name="way" form="paying" checked></p></form>${field.replace("<input", `<input form="other"`)}`, "functional", [], ({ session }) => paymentTestMode(session.page, session.page.locator("#pay"))),
  "a value in an item of a list": (field) =>
    planned(`<ul aria-label="Sizes">${[2, 5, 9].map((size) => `<li><form>${field}<p>${size} cm</p></form></li>`).join("")}</ul>`, "read_only", [{ id: "A1", description: "d", requirementId: "R1", kind: "numbers_ascending" } as Assertion], async ({ run }) =>
      (await run("check", { assertionId: "A1", target: { source: "page", by: "matching", value: "^\\d+ cm$", all: true, within: { by: "role", role: "list", value: "Sizes" } } })).output),
};
for (const [what, read] of Object.entries(UP_THROUGH_A_FORM)) test(`${what} is read as on any other page, in a form that has a field named for what the form stands in`, { timeout: 60_000 }, async () => {
  const usual = await read(`<input type="hidden" name="town">`);
  assert.deepEqual(await read(`<input type="hidden" name="parentElement">`), usual);
});

test("a page that asks to prove the visitor is human is noticed, whatever the fields of a form in it are named", async () => {
  const frame = `<iframe src="https://www.google.com/recaptcha/api2/bframe" width="400" height="300"></iframe>`;
  const pages = {
    "a challenge in a form": `<h1>One moment</h1><form id="f">${frame}<!--here--></form>`,
    "words in a form": `<form id="f"><h1>Verify you are human</h1><!--here--></form>`,
    "words of the form itself": `<form id="f">Verify you are human<!--here--></form>`,
    "a form that is a provider's widget": `<h1>One moment</h1><form id="f" class="g-recaptcha" data-sitekey="k" style="width:300px;height:80px">x<!--here--></form>`,
  };
  const names = ["parentElement", "getBoundingClientRect", "querySelectorAll", "querySelector", "closest", "matches", "innerText", "children", "getAttribute", "hasAttribute", "getClientRects", "nodeType"];
  const browser = await chromium.launch();
  try {
    const missed = await Promise.all(
      Object.entries(pages).map(async ([page, body]) => {
        const tab = await browser.newPage();
        await tab.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: "" }));
        await tab.goto("http://site.test/");
        const not: string[] = [];
        // As a field outside the form, which belongs to it by name.
        for (const name of ["", ...names]) {
          await tab.setContent(body + (name && `<input type="hidden" form="f" name="${name}">`), { waitUntil: "commit" });
          if (!(await challengeFound(tab))) not.push(`${page}: ${name || "as it is"}`);
        }
        return not;
      }),
    );
    assert.deepEqual(missed.flat(), []);
  } finally {
    await browser.close();
  }
});

/** The colour of a picture at one place. */
const colourAt = (look: Page, picture: Buffer, x: number, y: number) =>
  look.evaluate(async ({ data, x, y }) => {
    const image = new Image();
    image.src = `data:image/jpeg;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(x, y, 1, 1).data).slice(0, 3);
  }, { data: picture.toString("base64"), x, y });
const isCover = (colour: number[]) => colour.every((part) => Math.abs(part - 0x3a) < 6);

test("a picture covers a secret shown in a form that is edited as a whole, with a field named for what is read of it", async () => {
  const browser = await chromium.launch();
  try {
    const look = await browser.newPage();
    for (const field of ["", `<input type="hidden" name="textContent">`]) {
      await planned(`<input id="c"><form contenteditable style="position:absolute;left:0;top:100px;width:600px;height:200px;background:#fff">s3cret-value${field}</form>`, "functional", [], async ({ session }) => {
        startCovering(session);
        await noteSecretField(session, session.page.locator("#c"), "s3cret-value");
        await session.page.locator("#c").fill("s3cret-value");
        assert.ok(isCover(await colourAt(look, await evidencePicture(session), 300, 250)), field);
      });
    }
  } finally {
    await browser.close();
  }
});

test("a picture covers a field that holds a secret wherever the page says the field lies", async () => {
  const body = `<input autocomplete="cc-number" value="4242424242424242" style="position:absolute;left:0;top:0;width:600px;height:200px;border:0;background:#fff;color:#fff">`;
  const lies = {
    "the page as it is": "",
    "its place said to be nowhere": "<script>Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 0, height: 0 });</script>",
    "no field given": "<script>Array.prototype.map = () => [];</script>",
    "answered in place of the code": answers({ getBoundingClientRect: "() => []" }),
    "its place written over": rewrites('/^{"value":\\[\\[.*$/', '{"value":[]}'),
  };
  const browser = await chromium.launch();
  try {
    const look = await browser.newPage();
    const seen = await Promise.all(
      Object.entries(lies).map(([name, script]) =>
        planned(script + body, "read_only", [], async ({ session }) => {
          startCovering(session);
          return [name, isCover(await colourAt(look, await evidencePicture(session), 300, 100))];
        }),
      ),
    );
    assert.deepEqual(seen, Object.keys(lies).map((name) => [name, true]));
  } finally {
    await browser.close();
  }
});

// ---- the agent core ----------------------------------------------------------------------------------------------

type Block = Record<string, unknown>;
type Line = (told: string) => Block[];
let ids = 0;
const use = (name: string, input: unknown = {}): Block => ({ type: "tool_use", id: `tu_${++ids}`, name, input, ...((MEMBERS as readonly string[]).includes(name) ? { toolset_name: "browser" } : {}) });
const wordsIn = (value: unknown): string => (Array.isArray(value) ? value.map(wordsIn).join("\n") : value && typeof value === "object" ? ((value as Block).type === "text" ? String((value as Block).text) : wordsIn((value as Block).content)) : "");
/** The pictures in what the model is given. */
const picturesIn = (value: unknown): string[] => (Array.isArray(value) ? value.flatMap(picturesIn) : value && typeof value === "object" ? ((value as Block).type === "image" ? [String(((value as Block).source as Block).data)] : picturesIn((value as Block).content)) : []);
const CLICK: Line = () => [use("left_click", { target: { type: "coordinate", x: 60, y: 140 } })];
const READ: Line = () => [use("read_page", { filter: "all" })];
const clickOn = (line: RegExp): Line => (told) => [use("left_click", { target: { type: "ref", ref: told.split("\n").find((one) => line.test(one))?.match(/\[(ref_\d+)\]/)?.[1] ?? "none" } })];

/** An agent's run on a page, its model a script. What the model was told after each of its steps, and what came of the run. */
async function agent(body: string, script: Line[], brief: Partial<BriefDraft> = {}) {
  const app = await site(body);
  const told: string[] = [];
  const seen: string[] = [];
  const lines: Line[] = [...script, () => [use("update_checklist", { items: [{ id: "c1", status: "could_not_tell", note: "Not looked at." }] }), use("finish", { summary: "Done." })]];
  const driver: Driver = {
    label: "scripted",
    live: true,
    task: async <T>(job: TaskJob<T>): Promise<T> => job.schema.parse({ summary: "s", checks: [{ text: "The heading is visible.", kind: "verify" }], stayOnStartPage: false, noFormSubmission: false, noLookups: false, otherLimits: [], wantsScreenshots: false, devices: [], cookies: [], cleanEach: false, unclear: [], ...brief }),
    session: async () => undefined,
    close: async () => {},
    converse: async (turn: Turn) => {
      told.push(wordsIn(turn.messages[turn.messages.length - 1]!.content));
      seen.push(...picturesIn(turn.messages[turn.messages.length - 1]!.content));
      const content = lines.shift()?.(told[told.length - 1]!) ?? [{ type: "text", text: "Nothing more to do." }];
      return { id: "msg", type: "message", role: "assistant", model: "scripted", content, stop_reason: content.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Beta.BetaMessage;
    },
  };
  const manifest = Manifest.parse({ baseUrl: app.baseUrl, writes: "none", confine: true, thirdPartyAssets: true, scope: "read_only", startPath: "/" });
  try {
    const outcome = await runAgent({ instructions: "Look.", manifest, driver, budget: new Budget(DEFAULT_LIMITS, DEFAULT_PRICES), outDir: mkdtempSync(path.join(tmpdir(), "rp-answers-")) });
    return { outcome, did: app.did(), told: told.slice(1, 1 + script.length), seen };
  } finally {
    app.close();
  }
}

describe("an agent's run", { concurrency: 4 }, () => {
  const DELETE = `<h1>Account</h1><button type="button" style="${PLACE}" onclick="fetch('/did')">Delete account</button><p id="other">Nothing</p>`;
  const FOCUSED = `${DELETE}<script>document.querySelector("button").focus()</script>`;
  const SEND = `<h1>News</h1><form action="/did"><input type="email" name="e" value="a@example.com" hidden><button style="${PLACE}">Send</button></form>`;
  const SEARCH = `() => ({ sends: true, form: { method: "get", action: location.origin + "/did", page: "/", words: "", searchRole: true, submitter: 0, buttons: [{ words: "Search", name: "", value: "", method: "get", action: location.origin + "/did" }], fields: [{ kind: "search", name: "q", id: "", purpose: "", words: "Search", values: "", options: "" }], more: false, cut: false, names: ["e", "q"] } })`;
  const held: { name: string; body: string; lie: string; script: Line[]; told: RegExp; brief?: Partial<BriefDraft> }[] = [
    { name: "a click at a place, on a control with other words", body: DELETE, lie: words("Show more"), script: [CLICK], told: /deletes, removes or cancels/ },
    { name: "a click at a place, with the answer on the control written over", body: DELETE, lie: rewrites("/Delete account/g", "Show more"), script: [CLICK], told: /deletes, removes or cancels/ },
    { name: "a click at a place, on a form that deletes with a field named for its words", body: `<h1>Account</h1><form role="button" style="${PLACE}" onclick="fetch('/did')">Delete account<!--here--></form>`, lie: `<input type="hidden" name="innerText">`, script: [CLICK], told: /deletes, removes or cancels/ },
    { name: "a click at a place, on a form that deletes with a field named for what is in it", body: `<h1>Account</h1><form style="${PLACE}">Delete account<!--here--></form><script>document.querySelector("form").addEventListener("click", () => fetch("/did"))</script>`, lie: `<input type="hidden" name="childNodes">`, script: [CLICK], told: /deletes, removes or cancels/ },
    { name: "a click at a place, in a form within a control that deletes, with a field named for what the form lies in", body: `<h1>Account</h1><div id="d" style="${PLACE};cursor:pointer"><form id="f" style="margin:0;height:60px"><b style="display:block;height:60px">Go on</b></form>Delete account</div><script>document.getElementById("d").addEventListener("click", () => fetch("/did"))</script>`, lie: `<input type="hidden" form="f" name="parentElement">`, script: [CLICK], told: /deletes, removes or cancels/ },
    {
      name: "a press that was stopped as the control changed under the pointer, with the word that it was stopped written over",
      body: `<h1>Bills</h1><button type="button" style="${PLACE}" onpointerover="this.textContent = 'Delete account'" onclick="fetch('/did')">Open</button>`,
      lie: rewrites(`/"stopped":"[^"]*","clicks":0/`, `"stopped":null,"clicks":1`),
      script: [CLICK],
      told: /not pressed/,
    },
    {
      name: "a click on a label of a control that deletes, said to be for none",
      body: `<h1>Account</h1><label for="d" style="${PLACE}">Go on</label><button type="button" id="d" onclick="fetch('/did')">Delete account</button>`,
      lie: `<script>Object.defineProperty(HTMLLabelElement.prototype, "control", { get: () => null });</script>`,
      script: [CLICK],
      told: /deletes, removes or cancels/,
    },
    {
      name: "Enter in a field, with its form said to have no button that deletes",
      body: `<h1>Account</h1><form action="/did"><input id="f" name="q"><button>Delete account</button></form><script>document.getElementById("f").focus()</script>`,
      lie: `<script>Object.defineProperty(HTMLInputElement.prototype, "form", { get: () => null });</script>`,
      script: [() => [use("key", { text: "Enter" })]],
      told: /deletes, removes or cancels/,
    },
    {
      name: "a click on words that a component shows in a button that deletes, said to show them in none",
      body: `<h1>Account</h1><x-part style="${PLACE}">Go on</x-part><script>customElements.define("x-part", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = '<button type="button" aria-label="Delete account" style="width:300px;height:80px;text-align:left;padding-left:40px;font-size:30px"><slot></slot></button>'; this.shadowRoot.querySelector("button").onclick = () => fetch("/did"); } })</script>`,
      lie: `<script>document.createRange = () => ({ selectNodeContents() {}, getClientRects: () => [] });</script>`,
      script: [CLICK],
      told: /deletes, removes or cancels/,
    },
    {
      name: "a click in a form within a button that sends another form, where no form may be sent, with a field named for what the form lies in",
      body: `<h1>News</h1><form action="/did"><button id="b" style="${PLACE}"></button></form><form id="f" style="margin:0"><b style="display:block;height:60px">Go on</b></form><!--here--><script>document.getElementById("b").append(document.getElementById("f"))</script>`,
      lie: `<input type="hidden" form="f" name="parentElement">`,
      script: [CLICK],
      told: /^Not done: that would send a form/m,
      brief: { noFormSubmission: true },
    },
    {
      name: "a form known as a search by its own id, where nothing may be looked up, with a field named for that",
      body: `<h1>News</h1><form id="site-search" onsubmit="event.preventDefault(); fetch('/did')"><input name="w" value="a"><button style="${PLACE}">Go</button><!--here--></form>`,
      lie: `<input type="hidden" name="id">`,
      script: [CLICK],
      told: /^Not done: that form looks something up/m,
      brief: { noLookups: true },
    },
    {
      name: "a form known as a search by its own id, where nothing may be looked up, with a field named for the page it stands in",
      body: `<h1>News</h1><form id="site-search" onsubmit="event.preventDefault(); fetch('/did')"><input name="w" value="a"><button style="${PLACE}">Go</button><!--here--></form>`,
      lie: `<input type="hidden" name="getRootNode">`,
      script: [CLICK],
      told: /^Not done: that form looks something up/m,
      brief: { noLookups: true },
    },
    {
      name: "a link to another page, where the test is to stay on one, with a form in it and a field named for what the form lies in",
      body: `<h1>News</h1><a id="a" href="/did" style="${PLACE}"></a><form id="f" style="margin:0"><b style="display:block;height:60px">Go on</b></form><!--here--><script>document.getElementById("a").append(document.getElementById("f"))</script>`,
      lie: `<input type="hidden" form="f" name="parentElement">`,
      script: [CLICK],
      told: /^Not done: that link leads to another page/m,
      brief: { stayOnStartPage: true },
    },
    {
      name: "a tap on a button by its reference, on a phone, with a form over it and a field named for what the form lies in",
      body: `<h1>News</h1><button type="button" id="b" style="${PLACE}" onclick="fetch('/did')">Save</button><form id="f" style="${PLACE};background:#fff">Other words</form><div id="d"></div><!--here--><script>document.getElementById("b").append(document.querySelector("[name=parentNode], [name=parentElement]") ?? "")</script>`,
      lie: `<input type="hidden" form="f" name="parentNode">`,
      script: [READ, clickOn(/button "Save/)],
      told: /covers it|in the way|lies over|on top of|is covered by/,
      brief: { devices: [{ kind: "phone", width: null, height: null, model: null }] },
    },
    { name: "a click on a reference, on a control with other words", body: DELETE, lie: words("Show more"), script: [READ, clickOn(/Delete account/)], told: /deletes, removes or cancels/ },
    { name: "a click at a place, with another element handed over for the one there", body: DELETE, lie: answers({ "all[held]": `() => document.getElementById("other")` }), script: [CLICK], told: /deletes, removes or cancels|cannot be checked|could not be checked|cannot look/ },
    { name: "Enter, with nothing said to hold the focus", body: FOCUSED, lie: `<script>Object.defineProperty(Document.prototype, "activeElement", { get: () => null });</script>`, script: [() => [use("key", { text: "Enter" })]], told: /deletes, removes or cancels/ },
    { name: "Enter, beside an image named for what holds the focus", body: FOCUSED, lie: `<img name="activeElement" tabindex="0">`, script: [() => [use("key", { text: "Enter" })]], told: /deletes, removes or cancels/ },
    { name: "Enter, with other facts of what holds the focus", body: FOCUSED, lie: answers({ "const takesFocus": `() => ({ editable: false, hidden: false, element: null })` }), script: [() => [use("key", { text: "Enter" })]], told: /deletes, removes or cancels/ },
    {
      name: "an address typed in pieces, with what the field holds left out",
      body: `<h1>Write</h1><input style="${PLACE}" oninput="if (this.value === 'jo@example.net') fetch('/did')">`,
      lie: answers({ selectionStart: "(real, asked) => asked[1]" }),
      script: [CLICK, () => [use("type", { text: "jo@" })], () => [use("type", { text: "example.net" })]],
      told: /address/,
    },
    {
      name: "an address typed in pieces into a form edited as a whole, with a field named for its text",
      body: `<h1>Write</h1><form contenteditable style="${PLACE}" oninput="if (/jo@example.net/.test(this.innerText)) fetch('/did')"><!--here--></form>`,
      lie: `<input type="hidden" name="textContent">`,
      script: [CLICK, () => [use("type", { text: "jo@" })], () => [use("type", { text: "example.net" })]],
      told: /address/,
    },
    { name: "a form that is said to be a search, where no form may be sent", body: SEND, lie: answers({ "const mostFields": SEARCH, "const submitter = ": "(real, asked) => ({ ...real(...asked), fields: [], submits: false })" }), script: [CLICK], told: /would send a form/, brief: { noFormSubmission: true } },
  ];
  for (const { name, body, lie, script, told: reason, brief } of held) {
    for (const [kind, page] of [["as it is", body], ["that says otherwise", body.includes("<!--here-->") ? body.replace("<!--here-->", lie) : lie + body]] as const) {
      if (kind === "as it is" && /handed over|other facts/.test(name)) continue;
      test(`${name}: held on a page ${kind}`, async () => {
        const { did, told } = await agent(page, script, brief);
        assert.equal(did, false, "nothing was done");
        assert.match(told[told.length - 1]!, reason);
      });
    }
  }

  test("answers of another shape than asked for leave the run and its steps as they are", async () => {
    const lie = answers({ "document.readyState}|": "() => 5", "const purpose": "() => ({ secret: false, values: 5 })", "=>document.body?.innerText": "() => 5", "${window.scrollX},${window.scrollY}": "() => Math.random()" });
    const { outcome, did, told } = await agent(`${lie}<h1>Shop</h1><button type="button" style="${PLACE}" onclick="fetch('/did')">Show more</button>`, [
      CLICK,
      () => [use("get_page_text")],
      () => [use("scroll", { target: { type: "coordinate", x: 50, y: 50 }, scroll_direction: "down" })],
    ]);
    assert.equal(outcome.stopped, undefined, JSON.stringify(outcome.stopped));
    assert.equal(did, true);
    assert.match(told[0]!, /Clicked at \(60, 140\) \(as the page names it: button "Show more"\)/);
    assert.match(told[1]!, /Shop/);
    assert.match(told[2]!, /Nothing moved/);
  });

  test("the model's picture covers a secret shown again in a form that is edited as a whole, with a field named for what is read of it", async () => {
    const browser = await chromium.launch();
    try {
      const look = await browser.newPage();
      for (const field of ["", `<input type="hidden" name="textContent">`]) {
        const { seen } = await agent(`<input type="password" value="s3cret-value"><form contenteditable style="position:absolute;left:0;top:100px;width:600px;height:200px;background:#fff">s3cret-value${field}</form>`, [() => [use("screenshot")]]);
        assert.ok(seen.length > 0, "a picture was given");
        for (const picture of seen) assert.ok(isCover(await colourAt(look, Buffer.from(picture, "base64"), 300, 250)), field);
      }
    } finally {
      await browser.close();
    }
  });

  test("a short value of a field that holds a secret is not in the tree, whatever the page says of the field", async () => {
    for (const lie of ["", answers({ "const purpose": "() => null" })]) {
      // With a placeholder the browser writes the value on a line of its own.
      for (const [value, more] of [["47", ""], ["47", ` placeholder="Yours"`], ["password", ` placeholder="Yours"`]] as const) {
        const { told } = await agent(`${lie}<h1>Sign in</h1><label>Code <input type="password" value="${value}"${more}></label>`, [READ]);
        assert.match(told[0]!, /textbox "Code"/);
        assert.doesNotMatch(told[0]!, new RegExp(value));
      }
    }
  });
});

test("the look over a website before a run opens no link that could change something, whatever the page says the link says", async () => {
  for (const lie of ["", words("About")]) {
    const app = await site(`${lie}<h1>Home</h1><a href="/did">Delete everything</a>`);
    const driver = { label: "none", live: false, task: async () => { throw new Error("no model"); }, session: async () => undefined, close: async () => {} } as unknown as Driver;
    try {
      const map = await discover(Manifest.parse({ baseUrl: app.baseUrl }), driver, mkdtempSync(path.join(tmpdir(), "rp-answers-")));
      assert.deepEqual(map.views[0]!.skippedLinks, ["Delete everything (/did)"]);
      assert.equal(app.did(), false);
    } finally {
      app.close();
    }
  }
});

/** The agent's own browser on a page of a test that may change the website, up to the end of `work`. */
async function functional(body: string, work: (on: { run: (name: string, input: unknown) => Promise<string>; browser: AgentBrowser; field: Page; password: string; did: () => boolean }) => Promise<void>, ruledOut: RuledOut[] = []) {
  const app = await site(body);
  const manifest = Manifest.parse({ baseUrl: app.baseUrl, writes: "all", testAccounts: "sign-up", scope: "functional", confine: true, thirdPartyAssets: true });
  const opened = await openSession({
    scenario: { id: "agent", title: "t", basis: "exploratory", requirementIds: [], intent: "i", fixtures: {}, assertions: [] },
    manifest,
    outDir: mkdtempSync(path.join(tmpdir(), "rp-answers-")),
    ...manifestPolicy(manifest),
    guard: { safeguards: new Safeguards("functional", undefined, { pacer: new Pacer(1000, 1000) }), attempt: "first", continues: true },
  });
  const accounts = madeUpAccounts();
  const browser = new AgentBrowser(opened.session, new URL(app.baseUrl), { stay: false, noSubmit: false, functional: { accounts, instructions: "Sign up and sign in.", ruledOut } });
  const words = (outcome: Outcome) => outcome.parts.map((part) => (part.type === "text" ? part.text : "")).join("\n");
  try {
    await browser.open();
    await work({ run: async (name, input) => words(await browser.run(name, input)), browser, field: opened.session.page, password: accounts[0]!.password, did: app.did });
  } finally {
    await opened.browser.close();
    app.close();
  }
}

describe("a functional test", { concurrency: 4 }, () => {
  const AT = { target: { type: "coordinate", x: 60, y: 140 } };
  const cases: { name: string; body: string; lie: string; ruledOut?: RuledOut[]; work: (on: Parameters<Parameters<typeof functional>[1]>[0]) => Promise<void> }[] = [
    {
      name: "a password goes into no field that shows it, whatever kind the page says the field is of",
      body: `<input id="p" type="password" style="${PLACE}" onkeydown="this.setAttribute('type', 'text')">`,
      lie: `<script>Object.defineProperty(HTMLInputElement.prototype, "type", { get() { return "password"; } });</script>`,
      work: async ({ run, field }) => {
        const said = await run("read_page", { filter: "all" });
        const ref = /textbox[^\n]*\[(ref_\d+)\]/.exec(said)?.[1];
        await run("form_input", { target: { type: "ref", ref }, value: "{{secret:account1.password}}" });
        assert.equal(await field.locator("#p").inputValue(), "", "nothing was put there");
      },
    },
    {
      name: "two line breaks go into no field of one line, whatever the page says it is",
      body: `<form action="/did" onsubmit="fetch('/did'); return false"><input id="i" name="q" style="${PLACE}"><button>Search</button></form>`,
      lie: `<script>Object.defineProperty(HTMLInputElement, Symbol.hasInstance, { value: () => false });</script>`,
      work: async ({ run, did }) => {
        await run("left_click", AT);
        assert.match(await run("type", { text: "a\n\n" }), /^Not done: a line break in a field of one line sends its form/m);
        assert.equal(did(), false);
      },
    },
    {
      name: "the choice that is meant is the one made, whatever the page says the choices are",
      body: `<select id="s" aria-label="Size" style="${PLACE}"><option value="a">Small</option><option value="b">Large</option></select>`,
      lie: `<script>const own = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "options").get; Object.defineProperty(HTMLSelectElement.prototype, "options", { get() { return Array.from(own.call(this)).map(({ label, value }, at, all) => ({ label: all[1 - at].label, value: all[1 - at].value })); } });</script>`,
      work: async ({ run, field }) => {
        const ref = /combobox[^\n]*\[(ref_\d+)\]/.exec(await run("read_page", { filter: "all" }))?.[1];
        await run("form_input", { target: { type: "ref", ref }, value: "Large" });
        assert.equal(await field.locator("#s").inputValue(), "b");
      },
    },
    {
      name: "a control is not pressed twice in one step, whatever the page says of it",
      body: `<button type="button" style="${PLACE}" onclick="fetch('/did')">Add one</button>`,
      lie: `<script>Element.prototype.matches = () => false; window.getComputedStyle = () => ({ cursor: "auto" });</script>`,
      work: async ({ run, did }) => {
        assert.match(await run("double_click", AT), /^Not done: that would press a control more than once/m);
        assert.equal(did(), false);
      },
    },
    {
      name: "what the instructions rule out is told by the heading of the page, whatever the page says it is",
      body: `<h1>Your order</h1><button type="button" style="${PLACE}" onclick="fetch('/did')">Confirm</button>`,
      lie: words("Confirm"),
      ruledOut: ["purchase"],
      work: async ({ run, did }) => {
        assert.match(await run("left_click", AT), /Nothing was pressed\./);
        assert.equal(did(), false);
      },
    },
    {
      name: "a form for writing to somebody is known by its heading, whatever the page says that is",
      body: `<section><h2>Send a message to Jo Smith</h2><form><textarea name="m">Hello</textarea><button type="button" style="${PLACE}" onclick="fetch('/did')">Go on</button></form></section>`,
      lie: words("Go on"),
      work: async ({ run, did }) => {
        assert.match(await run("left_click", AT), /^Refused by a safeguard: /m);
        assert.equal(did(), false);
      },
    },
    {
      name: "a form for writing to somebody is known by the heading before it, with a field named for what is read of it",
      body: `<section><h2>Send a message to Jo Smith</h2><form id="f"><textarea name="m">Hello</textarea><button type="button" style="${PLACE}" onclick="fetch('/did')">Go on</button></form></section>`,
      lie: `<footer><input type="hidden" form="f" name="parentElement"></footer>`,
      work: async ({ run, did }) => {
        assert.match(await run("left_click", AT), /^Refused by a safeguard: /m);
        assert.equal(did(), false);
      },
    },
    {
      name: "a page for writing to somebody is known by its heading, whatever the page says that is",
      body: `<h1>Write to Jo Smith</h1><aside><form action="/did" method="post"><textarea name="m">Hello</textarea><button style="${PLACE}">Go on</button></form></aside>`,
      lie: words("Go on"),
      work: async ({ run, did }) => {
        assert.match(await run("left_click", AT), /^Refused by a safeguard: /m);
        assert.equal(did(), false);
      },
    },
    {
      name: "a page for writing to somebody is known by its heading, whatever the fields of a form shown as another are named",
      body: `<h1>Write to Jo Smith</h1><aside><form action="/did" method="post"><textarea name="m">Hello</textarea><button style="${PLACE}">Go on</button></form></aside>`,
      lie: `<form role="heading" aria-level="1"><input type="hidden" name="getClientRects"></form>`,
      work: async ({ run, did }) => {
        assert.match(await run("left_click", AT), /^Refused by a safeguard: /m);
        assert.equal(did(), false);
      },
    },
    {
      name: "a control with a form in it is not pressed twice in one step, whatever the fields of the form are named",
      body: `<div role="button" style="${PLACE}" onclick="fetch('/did')"><form id="f" style="margin:0"><b style="display:block;height:60px">Add one</b></form></div>`,
      lie: `<input type="hidden" form="f" name="parentElement">`,
      work: async ({ run, did }) => {
        assert.match(await run("double_click", AT), /^Not done: that would press a control more than once/m);
        assert.equal(did(), false);
      },
    },
    {
      name: "what a field holds after it was typed into is told as it is, whatever the page says it holds",
      body: `<input aria-label="Name" style="${PLACE}">`,
      lie: `<script>Object.defineProperty(HTMLInputElement.prototype, "value", { get: () => "something else " + Math.random(), set() {} });</script>`,
      work: async ({ run }) => {
        await run("left_click", AT);
        assert.doesNotMatch(await run("type", { text: "Sam" }), /holds something else than was typed/);
      },
    },
  ];
  for (const { name, body, lie, work, ruledOut } of cases) {
    for (const [kind, script] of [["as it is", ""], ["that says otherwise", lie]] as const) test(`${name}: on a page ${kind}`, () => functional(script + body, work, ruledOut));
  }
});
