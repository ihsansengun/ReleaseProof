// What a page shows is read in more than one step: its text, and what its password fields hold, which is taken out of
// that text. Once its text is read, the page may be replaced by another: what the page before held is taken out.
// Local pages, a real browser, no model.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { AgentBrowser, Held } from "../src/agent/browser.ts";
import { manifestPolicy, openSession } from "../src/execute/run.ts";
import { Pacer, Safeguards } from "../src/execute/safeguards.ts";
import { describePage, failureOf, type Session } from "../src/execute/tools.ts";
import { Manifest } from "../src/schema.ts";
import { SecretVault } from "../src/secrets.ts";

let browser: Browser;
before(async () => void (browser = await chromium.launch()));
after(() => browser.close());

const HOLDS = (value: string) => `<!doctype html><title>One</title><h1>First</h1><label>Password <input type="password" value="${value}"></label>`;
const OTHER = `<!doctype html><title>Two</title><h1>Second</h1>`;

test("a page that is replaced, or a field that is typed on, just as the text is read: the password is not in the text", async () => {
  const page = await browser.newPage();
  await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: route.request().url().endsWith("/two") ? OTHER : HOLDS("held-1") }));
  const cases: Record<string, { before?: () => Promise<unknown>; after?: () => Promise<unknown>; shows: RegExp }> = {
    "a page that stays": { shows: /First/ },
    "replaced once its text was read": { after: () => page.goto("http://page.test/two"), shows: /First/ },
    "replaced before its text is read": { before: () => page.goto("http://page.test/two"), shows: /Second/ },
    "a field that is typed on as the text is read": { before: () => page.locator("input").fill("held-1 and more"), shows: /First/ },
  };
  const own = page.locator.bind(page);
  let at: (typeof cases)[string];
  page.locator = ((...given: Parameters<Page["locator"]>) => {
    const found = own(...given);
    const read = found.ariaSnapshot.bind(found);
    found.ariaSnapshot = async (...how) => {
      await at.before?.();
      const text = await read(...how);
      await at.after?.();
      return text;
    };
    return found;
  }) as Page["locator"];
  for (const [name, one] of Object.entries(cases)) {
    at = one;
    await page.goto("http://page.test/");
    const text = await describePage({ page, vault: { scrub: (words: string) => words } } as unknown as Parameters<typeof describePage>[0]);
    assert.match(text, one.shows, name);
    assert.doesNotMatch(text, /held|more/, name);
  }
  await page.close();
});

/** The agent's own browser on a page that is served by `body`, up to the end of `work`. No step of it writes anything. */
async function onPage(body: (path: string) => string, work: (agent: AgentBrowser, page: Page, session: Session) => Promise<void>): Promise<void> {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(body(request.url ?? "/"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const manifest = Manifest.parse({ baseUrl, writes: "none", confine: true, scope: "read_only" });
  const opened = await openSession({
    scenario: { id: "agent", title: "t", basis: "exploratory", requirementIds: [], intent: "i", fixtures: {}, assertions: [] },
    manifest,
    outDir: mkdtempSync(path.join(tmpdir(), "rp-one-page-")),
    ...manifestPolicy(manifest),
    guard: { safeguards: new Safeguards("read_only", undefined, { pacer: new Pacer(1000, 1000) }), attempt: "first", continues: true },
  });
  try {
    const agent = new AgentBrowser(opened.session, new URL(baseUrl), { stay: false, noSubmit: false });
    await agent.open();
    await work(agent, opened.session.page, opened.session);
  } finally {
    await opened.browser.close();
    server.close();
  }
}

/** What a step told the agent. */
const told = async (agent: AgentBrowser, tool: string, input: object): Promise<string> =>
  (await agent.run(tool, input)).parts.map((part) => (part.type === "text" ? part.text : "")).join("\n");

/** Has `then` happen once, just after the page was read as a tree. */
const afterTree = (page: Page, then: () => Promise<unknown>): { times: number } => {
  const read = page.ariaSnapshot.bind(page);
  const since = { times: 0 };
  page.ariaSnapshot = async (...how) => {
    const text = await read(...how);
    if ((since.times += 1) === 1) await then();
    return text;
  };
  return since;
};

const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** The ways a page may go on to show something else: by loading another, by its own script, and in a frame of it. */
const GOES_ON: Record<string, { body: (value: string) => string; goes: (page: Page) => Promise<unknown> }> = {
  "loads another": { body: HOLDS, goes: (page) => page.goto(new URL("/two", page.url()).toString()) },
  "shows another view": { body: HOLDS, goes: (page) => page.evaluate("document.body.innerHTML = '<h1>Second</h1>'") },
  "loads another in a frame": {
    body: (value) => `<!doctype html><title>One</title><h1>First</h1><iframe srcdoc="${escaped(HOLDS(value))}"></iframe>`,
    goes: (page) => page.frames()[1]!.goto(new URL("/two", page.url()).toString()),
  },
};

for (const [how, { body, goes }] of Object.entries(GOES_ON)) {
  test(`a page that ${how} just after it was read: its password is not in what the agent is told`, async () => {
    // One value that the page puts there itself, and repeats, since its fields were last read; and one too short to be looked for everywhere.
    for (const [value, late] of [["held-by-the-first", true], ["q7", false]] as const) {
      await onPage((at) => (at === "/two" ? OTHER : body(late ? "" : value)), async (agent, page) => {
        if (late) {
          await page.frames().at(-1)!.locator("input").evaluate((field, held) => {
            (field as HTMLInputElement).value = held;
            field.ownerDocument.body.append(`Yours is ${held}`);
          }, value);
        }
        const read = afterTree(page, () => goes(page));
        const words = await told(agent, "read_page", { filter: "all" });
        assert.ok(read.times > 0, "the page went on");
        assert.match(words, /First|Second/);
        assert.doesNotMatch(words, new RegExp(value));
      });
    }
  });
}

test("a page that goes on just after its text was read: what its fields held is not in the text", async () => {
  const pages = {
    "a password that the page repeats": `<!doctype html><h1>First</h1><input type="password" value="held-1"><p>Yours is held-1</p>`,
    "a text that is edited as a key": `<!doctype html><h1>First</h1><div contenteditable="true" role="textbox" aria-label="API key">held-1</div>`,
  };
  for (const [name, body] of Object.entries(pages)) {
    await onPage((at) => (at === "/two" ? OTHER : at === "/one" ? body : "<!doctype html><h1>Start</h1>"), async (agent, page) => {
      // There since the last step, by the page's own doing: none of its fields was read before.
      await page.goto(new URL("/one", page.url()).toString());
      const reads = agent as unknown as { secrets: () => Promise<readonly string[]> };
      const { secrets } = reads;
      reads.secrets = async function (this: unknown) {
        await page.goto(new URL("/two", page.url()).toString());
        return secrets.call(this);
      };
      const words = await told(agent, "get_page_text", {});
      assert.match(words, /First/, name);
      assert.doesNotMatch(words, /held-1/, name);
    });
  }
});

test("a value with quotes, backslashes or runs of spaces is taken out as the browser writes it", async () => {
  // In quotes, with a mark before each quote and backslash or a single quote twice; and with its spaces joined.
  const bare = (words: string) => words.replace(/\\(["\\])/g, "$1").replace(/''/g, "'").replace(/\s+/g, " ");
  const repeats: ((value: string) => string)[] = [() => "", (value) => `<p>${value}</p>`, (value) => `<p>Yours is: ${value} now</p>`, (value) => `<button>${value}</button>`, (value) => `<a href="/x">${value}: it</a>`];
  for (const value of [`!Qa"9xyz`, "@pa\\ss77", "two  spaces9", "it's {me} 9", `#q'uo"te\\7`]) {
    let repeat = repeats[0]!;
    let field = true;
    await onPage(() => `<!doctype html><title>One</title><h1>First</h1>${field ? `<label>Password <input type="password" value="${escaped(value)}"></label>` : ""}${repeat(escaped(value))}`, async (agent, page, session) => {
      for (repeat of repeats) {
        await page.reload();
        const read = [await describePage(session), await told(agent, "read_page", { filter: "all" }), await told(agent, "find", { query: "Yours" })];
        for (const words of read) assert.ok(!bare(words).includes(bare(value)), words);
        assert.match(read[0]!, /First/);
      }
      // A password of the test's own, on a page that has no such field.
      session.vault.maskFixtures({ user: { password: value } });
      field = false;
      for (repeat of repeats.slice(1)) {
        await page.reload();
        const words = await describePage(session);
        assert.ok(!bare(words).includes(bare(value)), words);
        assert.match(words, /\{\{secret:user\.password\}\}/);
      }
    });
  }
});

test("a value with a space at its start or end leaves its placeholder whole", () => {
  for (const value of ["password ", " secret", "a ", " user"]) {
    const vault = new SecretVault();
    vault.maskFixtures({ user: { password: value } });
    const words = vault.scrub(`One ${value} two`);
    assert.equal(words, "One {{secret:user.password}} two");
    assert.equal(vault.resolve(words), `One ${value} two`);
  }
});

test("a field that holds a secret keeps its name and its reference, also where its name has a colon", async () => {
  await onPage(() => `<!doctype html><title>One</title><h1>First</h1><label>Password (min: 8) <input type="password" value="held-1"></label><label>It's yours: again <input type="password" value="held-1"></label>`, async (agent) => {
    const words = await told(agent, "read_page", { filter: "all" });
    assert.match(words, /textbox "Password \(min: 8\)" \[ref_\d+\]: \[not shown: a field that holds a secret\]/);
    assert.match(words, /textbox "It'+s yours: again" \[ref_\d+\]: \[not shown: a field that holds a secret\]/);
    assert.doesNotMatch(words, /held/);
  });
});

test("a page whose fields have gone does not hold a reading up: what is not asked in time is taken as secret", async () => {
  const fields = Array.from({ length: 24 }, (_, index) => `<label>Field ${index} <input value="kept-${index}"></label>`).join("");
  await onPage(() => `${HOLDS("held-1")}${fields}`, async (agent, page) => {
    afterTree(page, () => page.evaluate("document.body.innerHTML = '<h1>Second</h1>'"));
    const begun = Date.now();
    const words = await told(agent, "read_page", { filter: "all" });
    // Asked one after another, each waited for, they would take more than half a minute.
    assert.ok(Date.now() - begun < 20_000, `${Date.now() - begun} ms`);
    assert.match(words, /Field 23/);
    assert.doesNotMatch(words, /held|kept/);
  });
});

test("a page that goes on just as its fields are first asked for is read all the same", async () => {
  await onPage((at) => (at === "/two" ? OTHER : HOLDS("held-1")), async (_agent, page, session) => {
    const own = page.locator.bind(page);
    let asked = 0;
    page.locator = ((...given: Parameters<Page["locator"]>) => {
      if (String(given[0]).startsWith("input") && (asked += 1) === 1) {
        return { locator: () => { throw new Error("Execution context was destroyed, most likely because of a navigation"); } } as unknown as ReturnType<Page["locator"]>;
      }
      return own(...given);
    }) as Page["locator"];
    assert.match(await describePage(session), /First/);
    assert.ok(asked > 1);
  });
});

test("a page that is frozen, from the start or once its text was read, is given up on", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const turns = async () => { for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve)); };
  for (const answers of [0, 1]) {
    let asked = 0;
    const field = { getAttribute: async () => JSON.stringify({ value: [] }), dispose: async () => {} };
    const body = { locator: () => body, elementHandles: () => ((asked += 1) <= answers ? Promise.resolve([field]) : new Promise(() => {})), ariaSnapshot: async () => "- heading \"First\"" };
    const page = { url: () => "http://page.test/", locator: () => body };
    let end = "still waiting";
    void describePage({ page, vault: { scrub: (words: string) => words } } as unknown as Parameters<typeof describePage>[0]).then(() => (end = "read"), (error: unknown) => (end = failureOf(error)));
    await turns();
    assert.deepEqual([asked, end], [answers + 1, "still waiting"]);
    t.mock.timers.tick(30_000);
    await turns();
    assert.equal(end, "timeout");
  }
});

test("many long values of a page's own are kept, and taken out of a text, within the memory there is", () => {
  let seed = 7;
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
  const characters = `abcdefghijklmnopqrstuvwxyz0123456789"'\\  `;
  const values = Array.from({ length: 120 }, () => `x${Array.from({ length: 19_998 }, () => characters[Math.floor(next() * characters.length)]).join("")}x`);
  const held = new Held();
  held.add(values);
  assert.equal(held.scrub(`One ${values[7]} two`), "One [not shown] two");
});
