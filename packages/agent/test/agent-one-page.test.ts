// Instructions that keep a test to a page which is not the one it starts on (`agent/brief.ts`, `pagesKeptTo`): the
// browser has to go there first, so "stay on the page the test starts at" is no limit of theirs. Made-up instructions,
// a small made-up site served from this machine, and a scripted model.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { type BriefDraft, pagesKeptTo, readBrief } from "../src/agent/brief.ts";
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

/** What the instructions say, where the test starts, the pages a reader gives as those the test is kept to, and what is left of them. */
const READ: [instructions: string, startsAt: string, read: string[], left: string[]][] = [
  ["On the Rooms page, every room shows its size. Only look at the Rooms page.", "/", ["the Rooms page"], ["the Rooms page"]],
  ["Look only at \"Rooms\" page", "/en/", ["the Rooms page"], ["the Rooms page"]],
  ["**Only look at the Rooms page**", "/", ["Rooms page"], ["Rooms page"]],
  ["Only test the homepage and /contact.", "/", ["the homepage", "/contact"], ["the homepage", "/contact"]],
  ["Only look at https://rooms.example/rooms and nothing else.", "/", ["https://rooms.example/rooms"], ["https://rooms.example/rooms"]],
  ["Nur die Zimmer-\u00dcbersicht pr\u00fcfen.", "/de", ["Zimmer-\u00dcbersicht"], ["Zimmer-\u00dcbersicht"]],
  ["Only look at the rooms page and the help page.", "/", ["the rooms page", "the help page", " the rooms page "], ["the rooms page", "the help page"]],
  // A list, a short name, and a name that the reader wrote out in full. One that stands in the instructions is enough: the others are not lost.
  ["Only test the homepage, rooms and contact pages.", "/", ["the homepage", "the rooms page", "the contact page"], ["the homepage", "the rooms page", "the contact page"]],
  ["Open Rooms from the menu and check the sizes. Do not leave that page.", "/", ["the Rooms page"], ["the Rooms page"]],
  ["Only look at Contact. Do not navigate away.", "/", ["the contact page"], ["the contact page"]],
  ["Only look at the contact and team pages.", "/", ["the contact page", "the page of the team"], ["the contact page", "the page of the team"]],
  ["Only look at www.rooms.example/rooms.", "/", ["www.rooms.example/rooms."], ["www.rooms.example/rooms"]],
  ["Only test https://rooms.example/#/rooms", "/", ["https://rooms.example/#/rooms"], ["https://rooms.example/#/rooms"]],
  ["Only look at the contact page.", "/rooms", ["the contact page"], ["the contact page"]],
  // A page that is named together with the site is a page.
  ["Only look at the contact page of the website. Do not navigate away.", "/", ["the contact page of the website"], ["the contact page of the website"]],
  ["Only look at About this site and View all.", "/", ["About this site", "View all"], ["About this site", "View all"]],
  // The start page by another name or by its address is the other limit.
  ["On the rooms page, every room shows its size. Do not leave the page.", "/rooms", ["the rooms page"], []],
  ["Only look at the About us page.", "/en/about-us.html?from=mail", ["the About us page"], []],
  ["Nur die \u00dcbersicht.", "/%C3%9Cbersicht/", ["\u00dcbersicht"], []],
  ["Only look at the AI page.", "/ai", ["the AI page"], []],
  ["Only test www.rooms.example and nothing else", "/", ["www.rooms.example"], []],
  ["Only test rooms.example/en/.", "/en/index.html", ["rooms.example/en/"], []],  ["Stay on the \"Home\" page.", "/", ["\"Home\" page"], []],
  ["Only test our landing page.", "/", ["our landing page"], []],
  ["Only test https://rooms.example/en/. Do not navigate away.", "/en", ["https://rooms.example/en/"], []],
  ["Only test /rooms", "/rooms?from=mail", ["/rooms"], []],
  ["Only test /", "/", ["/"], []],
  // The whole site is no page to be kept to, and a page that the instructions do not name is none of theirs.
  ["Test the whole website. Look at every page.", "/", ["the whole website"], []],
  ["Test the whole website. Look at every page.", "/", ["every page"], []],
  ["Test the whole website and the rooms page.", "/", ["the rooms page", "the website"], []],
  // An address that cannot be decoded is compared as it stands.
  ["Only test /rooms", "/%E0%A4%A", ["/rooms"], ["/rooms"]],
  ["Report any broken images.", "/", ["the rooms page"], []],
  ["Only look at the bedrooms page.", "/", ["the rooms page"], []],
  ["Only look at the rooms page.", "/", ["", "  ", "..."], []],
];

describe("instructions that keep a test to a page it does not start on", () => {
  test("the pages they were read as keeping it to are held against their own words and against where the test starts", () => {
    for (const [instructions, startsAt, read, left] of READ) assert.deepEqual(pagesKeptTo(read, instructions, startsAt), left, `${instructions} ${startsAt}`);
    const many = Array.from({ length: 30 }, (_, one) => `room ${one} page`);
    assert.equal(pagesKeptTo(many, many.join(", "), "/").length, 20);
    const long = `the ${"very ".repeat(100)}long page`;
    assert.equal(pagesKeptTo([long], `Only look at ${long}.`, "/")[0]!.length, 200);
  });

  test("the limit to stay on the start page is then not held, whoever read it, and it is held as before where no other page is left", async () => {
    const read = (words: string, stay: boolean, pages?: string[], from = "/") => readBrief(new Scripted({ stayOnStartPage: stay, ...(pages ? { keptToPages: pages } : {}) }), words, from);
    // Read by the model alone, by code alone ("do not leave the page"), and by neither.
    for (const [words, stay] of [["Only look at the rooms page.", true], ["On the rooms page, every room shows its size. Do not leave the page.", false], ["Only look at the homepage and the rooms page.", false], ["Only look at the rooms page.", false]] as const) {
      const brief = await read(words, stay, ["the rooms page"]);
      assert.equal(brief.stayOnStartPage, false, words);
      assert.deepEqual(brief.keptTo, ["the rooms page"], words);
      assert.equal("keptToPages" in brief, false, words);
    }
    // Both readings say "stay", and the model names a page as well: it is held.
    const both = await read("Stay on this page. The rooms page only has to be linked in the menu.", true, ["the rooms page"]);
    assert.equal(both.stayOnStartPage, true);
    assert.equal("keptTo" in both, false);
    // No page named, one that is not in the instructions, or the start page: as before, by either reading.
    for (const pages of [undefined, [], ["the garden page"], ["the homepage"]]) {
      for (const [words, stay] of [["Stay on the homepage.", false], ["Remain where you begin. Nothing of the homepage is to be left.", true]] as const) {
        const brief = await read(words, stay, pages);
        assert.equal(brief.stayOnStartPage, true, words);
        assert.equal("keptTo" in brief, false, words);
      }
      assert.equal((await read("Report any broken images.", false, pages)).stayOnStartPage, false);
    }
    // The other limit is its own matter.
    assert.equal((await read("Only look at the rooms page. Do not submit any forms.", false, ["the rooms page"])).noFormSubmission, true);
  });

  test("the reader of the instructions is told what each of the two is", async () => {
    const driver = new Scripted({});
    await readBrief(driver, "Only look at the rooms page.", "/");
    assert.match(driver.asked[0]!, /stayOnStartPage is true only if they keep the test to the one page it starts at \(startsAt\)/);
    assert.match(driver.asked[0]!, /keptToPages: the pages they keep the whole test to, where another page than the one it starts at is among them/);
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
      const { outcome, driver } = await run("On the Rooms page, every room shows its size. Only look at the Rooms page.", { keptToPages: ["the Rooms page"] }, [[pressRooms()], [use("navigate", { url: "/" })], [use("navigate", { url: "/rooms" })]]);
      assert.match(driver.told[1]!, /Page: "\/rooms"/);
      assert.match(driver.told[3]!, /Page: "\/rooms"/);
      assert.deepEqual(outcome.declined, []);
      assert.equal(seen.slice(from).filter((at) => at === "/rooms").length, 2);
      assert.match(driver.told[0]!, /- Stay on the page under test: no\. The instructions were read as keeping this test to these pages: "the Rooms page"\. Go there, by the site's own links or by address, and test no other page\. Where the instructions themselves say otherwise, keep to them\./);
    });

    test("finish is not held for a look at the rest of the menu, which they ruled out", async () => {
      const report = { checks: [{ text: "Report any broken images.", kind: "report" as const, rules: [] }] };
      const { driver } = await run("Report any broken images. Only look at the Rooms page.", { ...report, keptToPages: ["the Rooms page"] }, [[pressRooms()]]);
      assert.equal(driver.told.some((words) => words.includes("/garden") && /finish/i.test(words)), false, driver.told.join("\n---\n"));
      // Where they keep it to no page, it is held for that, as before.
      const free = await run("Report any broken images.", report, [[pressRooms()]]);
      assert.equal(free.driver.told.some((words) => words.includes("/garden")), true);
    });

    test("told to stay on the page it starts on, it still opens no other", async () => {
      const from = seen.length;
      const { driver } = await run("Stay on the homepage. Every room shows its size.", {}, [[pressRooms()]]);
      assert.match(driver.told[1]!, /Not done: that link leads to another page/);
      assert.equal(seen.slice(from).includes("/rooms"), false);
    });
  });
});
