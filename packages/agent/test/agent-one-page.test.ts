// Instructions that keep a test to one page which is not the page it starts on (`agent/brief.ts`, `keptElsewhere`): the
// browser has to go there first, so "stay on the page the test starts at" is no limit of theirs. Made-up instructions,
// a small made-up site served from this machine, and a scripted model.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { type BriefDraft, keptElsewhere, limitsInWords, readBrief } from "../src/agent/brief.ts";
import { MEMBERS } from "../src/agent/browser.ts";
import { type AgentOutcome, runAgent } from "../src/agent/core.ts";
import { Budget, DEFAULT_LIMITS, DEFAULT_PRICES } from "../src/budget.ts";
import type { Driver, TaskJob, Turn } from "../src/drivers/driver.ts";
import { Manifest } from "../src/schema.ts";

type Block = Record<string, unknown>;
let ids = 0;
const use = (name: string, input: unknown = {}): Block => ({ type: "tool_use", id: `op_${++ids}`, name, input, ...((MEMBERS as readonly string[]).includes(name) ? { toolset_name: "browser" } : {}) });
const textsIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap(textsIn) : value && typeof value === "object" ? [...((value as Block).type === "text" ? [String((value as Block).text)] : []), ...textsIn((value as Block).content)] : [];
const draftOf = (more: Partial<BriefDraft> = {}): BriefDraft => ({ summary: "Look at the rooms", checks: [{ text: "Every room shows its size.", kind: "verify", rules: [] }], stayOnStartPage: false, noFormSubmission: false, noLookups: false, devices: [], cookies: [], cleanEach: false, otherLimits: [], wantsScreenshots: false, unclear: [], ...more });

class Scripted implements Driver {
  readonly label = "scripted";
  readonly live = true;
  readonly told: string[] = [];
  readonly asked: string[] = [];
  constructor(private readonly brief: Partial<BriefDraft>, private readonly script: Block[][] = []) {}
  async task<T>(job: TaskJob<T>): Promise<T> { this.asked.push(job.instructions); return job.schema.parse(draftOf(this.brief)); }
  async session(): Promise<undefined> { throw new Error("no"); }
  async converse(turn: Turn): Promise<Anthropic.Beta.BetaMessage> {
    this.told.push(textsIn(turn.messages.at(-1)!.content).join("\n"));
    const content = this.script.shift() ?? [use("update_checklist", { items: [{ id: "c1", status: "could_not_tell", note: "Looked at the page." }] }), use("finish", { summary: "Done." })];
    return { id: "msg", type: "message", role: "assistant", model: "scripted", content, stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10_000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Beta.BetaMessage;
  }
  async close(): Promise<void> {}
}

/** Each keeps the test to a page that is not the site's front page, whatever a model made of it. */
const ELSEWHERE = [
  "On the Rooms page, every room shows its size, its price and a phone number. Only look at the Rooms page.",
  "Only look at the Rooms page.",
  "Look only at the rooms page.",
  "Just test the contact page, please.",
  "Test just the \"Rooms\" page.",
  "Check the rooms page only.",
  "The about us page only.",
  "Stay on the rooms page.",
  "Please stay on our team page and report broken images",
  "Keep to the rooms page; other pages are out of scope.",
  "Limit the test to the rooms page.",
  "Do not leave the rooms page.",
  "Only check the phone numbers on the rooms page.",
  "- Every room has a picture\n- Only look at the rooms page",
  "Only look at the rooms page and the help page.",
  "Only test /rooms.",
  "Only look at https://rooms.example/rooms and nothing else.",
];
/** Each names another page as the place of the test, and rules out leaving "the page": that page, and not the front page. */
const STAY_AFTER_IT_IS_NAMED = [
  "Check the sizes on the rooms page. Stay on this page.",
  "Open the menu, then go to the rooms page and check the sizes. Do not leave that page.",
  "On the rooms page, every room shows its size. Do not leave the page.",
  "On the Rooms page, check that every room shows its size. Stay on that page.",
  "Go to the rooms page and check the sizes. Do not navigate anywhere else.",
  "Look at the rooms page. Every room shows its size. No navigation to other pages.",
];
/** In each of these the page to stay on is the one the test starts at, or no page is named as the one to keep to. */
const NOT_ELSEWHERE = [
  // The page to stay on was said before another one was named, or none is named at all.
  "Stay on this page. Go to the contact section and check the phone number.",
  "Stay on this page. Check that the rooms page is in the menu.",
  "Do not navigate away. Look at the rooms page link.",
  "In the contact page section at the bottom, check the phone number. Do not leave the page.",
  "On the homepage, check the logo. Stay on this page.",
  "Do not go to the rooms page. Stay on this page.",
  // No page by a name of its own.
  "Only test 3 pages.",
  "Only test the three main pages.",
  "Only look at the first page of results.",
  "Only check images on page.",
  "Only check the footer of the page.",
  "Only look at links to rooms page.",
  "Just check the mobile page.",
  "Only test our new page.",
  "Only test https://rooms.example/.",
  "On the rooms page, every room shows its size.",
  "Go to the rooms page and check the sizes.",
  "Stay on the homepage.",
  "Only look at the home page.",
  "Only test the landing page.",
  "Homepage only.",
  "Stay on this page and report broken images.",
  "Do not navigate away.",
  "Do not leave the page.",
  "Only look at the page.",
  "Only test one page.",
  "Stay on the homepage. Check that the link to the rooms page is there.",
  "Stay on the homepage; only look at the rooms page link.",
  "Stay on the front page. On the rooms page the sizes are wrong, we know.",
  "Check that users stay on the rooms page after they sign in.",
  "Check the banner that says \"Only look at the rooms page\".",
  "Do not only look at the rooms page.",
  "You do not need to stay on the rooms page.",
  "Report any broken images.",
];

describe("instructions that keep a test to a page it does not start on", () => {
  test("code reads them as that in their ordinary wordings, and nothing that is said of the front page or of the site", () => {
    for (const words of [...ELSEWHERE, ...STAY_AFTER_IT_IS_NAMED]) assert.equal(keptElsewhere(words, "/"), true, words);
    for (const words of NOT_ELSEWHERE) assert.equal(keptElsewhere(words, "/"), false, words);
  });

  test("only where the test starts at the site's front page: an address further in can be the very page they name", () => {
    for (const front of ["/", "/?from=mail", "/en", "/en/", "/en-gb", "/EN_gb/", "/index.html"]) assert.equal(keptElsewhere("Only look at the rooms page.", front), true, front);
    for (const further of ["/rooms", "/rooms/", "/en/rooms", "/about", "/index.html/rooms"]) assert.equal(keptElsewhere("Only look at the rooms page.", further), false, further);
  });

  test("the limit to stay on the start page is then not held, whoever read it; it is held as before where the start page is meant", async () => {
    const read = (words: string, from: string, stay: boolean) => readBrief(new Scripted({ stayOnStartPage: stay }), words, from);
    for (const words of [...ELSEWHERE, ...STAY_AFTER_IT_IS_NAMED]) {
      const brief = await read(words, "/", true);
      assert.equal(brief.stayOnStartPage, false, words);
      assert.equal(brief.elsewhere, true, words);
    }
    const inWords = "On the rooms page, every room shows its size. Do not leave the page.";
    assert.equal(limitsInWords(inWords).stay, true, "code arms it by itself");
    assert.equal((await read(inWords, "/", false)).stayOnStartPage, false);
    for (const [words, from] of [["Only look at the rooms page.", "/rooms"], ["Stay on the homepage.", "/"], ["Report any broken images.", "/"]] as const) {
      const brief = await read(words, from, true);
      assert.equal(brief.stayOnStartPage, true, words);
      assert.equal("elsewhere" in brief, false, words);
    }
    assert.equal((await read("Stay on the homepage.", "/", false)).stayOnStartPage, true);
    for (const words of NOT_ELSEWHERE) assert.equal((await read(words, "/", true)).stayOnStartPage, true, words);
    // The other limit is its own matter.
    assert.equal((await read("Only look at the rooms page. Do not submit any forms.", "/", true)).noFormSubmission, true);
  });

  test("the reader of the instructions is told which page that limit is about", async () => {
    const driver = new Scripted({});
    await readBrief(driver, "Only look at the rooms page.", "/");
    assert.match(driver.asked[0]!, /stayOnStartPage is true only if they said to stay on the page the test starts at \(startsAt\)/);
    assert.match(driver.asked[0]!, /It is false where the page they keep the test to is another one/);
  });

  describe("in a browser", () => {
    const PAGES: Record<string, string> = {
      "/": `<h1>House</h1><nav><a href="/rooms" style="position:absolute;left:20px;top:100px;width:200px;height:40px">Rooms</a> <a href="/garden">Garden</a></nav>`,
      "/rooms": `<h1>Rooms</h1><p>Blue room, 12 square metres.</p>`,
      "/garden": `<h1>Garden</h1>`,
    };
    const seen: string[] = [];
    let site: Server;
    let origin = "";
    before(async () => {
      site = createServer((request, response) => {
        const at = new URL(request.url ?? "/", "http://site.test").pathname;
        seen.push(at);
        response.writeHead(PAGES[at] === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="en"><head><title>House</title></head><body style="margin:0">${PAGES[at] ?? "Not found"}</body></html>`);
      });
      await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
      origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
    });
    after(async () => { site.closeAllConnections(); await new Promise<void>((resolve) => site.close(() => resolve())); });
    const run = async (instructions: string, brief: Partial<BriefDraft>, script: Block[][]): Promise<{ outcome: AgentOutcome; driver: Scripted }> => {
      const driver = new Scripted(brief, script);
      const manifest = Manifest.parse({ baseUrl: origin, writes: "none", confine: true, thirdPartyAssets: true, scope: "read_only", startPath: "/" });
      const outcome = await runAgent({ instructions, manifest, driver, budget: new Budget(DEFAULT_LIMITS, DEFAULT_PRICES), outDir: await mkdtemp(path.join(tmpdir(), "agent-one-page-")) });
      return { outcome, driver };
    };
    const pressRooms = () => use("left_click", { target: { type: "coordinate", x: 60, y: 120 } });

    test("the page they name can be reached by a link and by its address, and the agent is told to keep to it", async () => {
      const from = seen.length;
      const { outcome, driver } = await run("On the Rooms page, every room shows its size. Only look at the Rooms page.", { stayOnStartPage: true }, [[pressRooms()], [use("navigate", { url: "/" })], [use("navigate", { url: "/rooms" })]]);
      assert.match(driver.told[1]!, /Page: "\/rooms"/);
      assert.match(driver.told[3]!, /Page: "\/rooms"/);
      assert.deepEqual(outcome.declined, []);
      assert.equal(seen.slice(from).filter((at) => at === "/rooms").length, 2);
      assert.match(driver.told[0]!, /- Stay on the page under test: no\. The instructions keep this test to a page, or to pages, other than the one it starts on\. Go there first, by the site's own links or by address, and then look at no page they do not name\./);
    });

    test("finish is not held for a look at the rest of the menu, which they ruled out", async () => {
      const report = { checks: [{ text: "Report any broken images.", kind: "report" as const, rules: [] }] };
      const { driver } = await run("Report any broken images. Only look at the Rooms page.", { ...report, stayOnStartPage: true }, [[pressRooms()]]);
      assert.equal(driver.told.some((words) => words.includes("/garden") && /finish/i.test(words)), false, driver.told.join("\n---\n"));
      // Where they keep it to no page, it is held for that, as before.
      const free = await run("Report any broken images.", report, [[pressRooms()]]);
      assert.equal(free.driver.told.some((words) => words.includes("/garden")), true);
    });

    test("a test whose instructions could not be read names no limit to the start page either", async () => {
      const none = async (instructions: string) => (await run(instructions, { checks: "none" as never }, [])).outcome;
      const named = await none("Check the sizes on the rooms page. Do not leave the page.");
      assert.match(named.stopped ?? "", /could not be read into a checklist/);
      assert.equal(named.brief.stayOnStartPage, false);
      assert.equal((await none("Stay on the homepage.")).brief.stayOnStartPage, true);
    });

    test("told to stay on the page it starts on, it still opens no other", async () => {
      const from = seen.length;
      const { driver } = await run("Stay on the homepage. Every room shows its size.", {}, [[pressRooms()]]);
      assert.match(driver.told[1]!, /Not done: that link leads to another page/);
      assert.equal(seen.slice(from).includes("/rooms"), false);
    });
  });
});
