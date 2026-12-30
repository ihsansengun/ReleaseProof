// What a test tries of each item, written down as it goes (`agent/cases.ts`), and how a test ends near a limit. A
// scripted model, one real browser, and a made-up reading room that answers on this machine only and keeps what
// reached it.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { MOST_RULES, readBrief, type Brief, type BriefDraft } from "../src/agent/brief.ts";
import { Cases, joinedRules, MOST_ADDED, MOST_CASES, MOST_CASES_IN_ALL, notTriedWords, shortened, triedWords, type Entry, type Rule } from "../src/agent/cases.ts";
import { runAgent, type AgentOptions } from "../src/agent/core.ts";
import { agentReport, renderAgentReport } from "../src/agent/report.ts";
import { Budget, DEFAULT_LIMITS, DEFAULT_PRICES, type Limits } from "../src/budget.ts";
import type { Driver, TaskJob } from "../src/drivers/driver.ts";
import { LiveLog } from "../src/live.ts";
import { Manifest } from "../src/schema.ts";

// ---- a model that carries out a script -----------------------------------------------------------------------------

type Turn = Parameters<NonNullable<Driver["converse"]>>[0];
type Block = { type: string; text?: string; content?: unknown };
type Line = (turn: Turn) => Anthropic.Beta.BetaToolUseBlock[];
const OWN = new Set(["inspect", "update_checklist", "update_cases", "report_finding", "fresh_session", "recheck_finding", "finish"]);
let calls = 0;
const use = (name: string, input: unknown = {}) => ({ type: "tool_use", id: `toolu_${++calls}`, name, input, ...(OWN.has(name) ? {} : { toolset_name: "browser" }) }) as unknown as Anthropic.Beta.BetaToolUseBlock;
/** Everything one message tells the model, as text. */
const words = (message: Turn["messages"][number]): string => {
  const flat = (content: unknown): string => (typeof content === "string" ? content : (content as Block[]).map((block) => (block.type === "text" ? block.text! : block.type === "tool_result" ? flat(block.content ?? []) : "")).join("\n"));
  return flat(message.content);
};
/** The number of the last view the model was told of. */
const view = (turn: Turn): number => Number([...turn.messages.map(words).join("\n").matchAll(/\[View (\d+)\.\]/g)].at(-1)![1]);
const refIn = (turn: Turn, line: RegExp) => {
  const ref = turn.messages.map(words).join("\n").split("\n").filter((entry) => line.test(entry)).at(-1)?.match(/\[(ref_\d+)\]/)?.[1];
  assert.ok(ref, `no line matching ${line}`);
  return { target: { type: "ref", ref } };
};

type Used = { tokens?: number; output?: number };
/** Each turn is charged to the run's budget, as the driver of a real model charges it. `used`: what the nth turn took. */
class Scripted implements Driver {
  readonly label = "scripted";
  readonly live = true;
  readonly turns: Turn[] = [];
  readonly jobs: { instructions: string }[] = [];
  constructor(private readonly brief: Partial<BriefDraft>, private readonly script: Line[], private readonly budget: Budget, private readonly used: (turn: number) => Used) {}
  async task<T>(job: TaskJob<T>): Promise<T> {
    this.jobs.push(job);
    return job.schema.parse(this.brief);
  }
  async session(): Promise<undefined> {
    throw new Error("The agent core starts no pipeline session.");
  }
  async converse(turn: Turn): Promise<Anthropic.Beta.BetaMessage> {
    this.turns.push({ ...turn, messages: [...turn.messages] });
    const { tokens = 2_000, output = 100 } = this.used(this.turns.length);
    const usage = { input_tokens: 0, output_tokens: output, cache_read_input_tokens: tokens, cache_creation_input_tokens: 0 };
    this.budget.record(usage);
    // Past its script it calls finish, again and again: whatever the run holds, such a model must come to an end.
    const content = this.script.shift()?.(turn) ?? [finish()];
    return { id: `msg_${this.turns.length}`, type: "message", role: "assistant", model: "scripted", content, stop_reason: "tool_use", stop_sequence: null, usage } as unknown as Anthropic.Beta.BetaMessage;
  }
  async close(): Promise<void> {}
}
const finish = (summary = "Done.") => use("finish", { summary });
const answer = (id: string, status = "holds", more: Record<string, unknown> = {}) => use("update_checklist", { items: [{ id, status, note: "Seen on the page.", ...more }] });
/** A turn that changes nothing of the test. */
const looks: Line = () => [use("screenshot")];

// ---- the reading room -----------------------------------------------------------------------------------------------

const html = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const PAGES: Record<string, string> = {
  "/links": html("Links", `<h1>Links</h1><nav><a href="/">Home</a> <a href="/links">Links</a> <a href="/entry">Entry</a></nav>`),
  "/entry": html("Entry", `<h1>Entry</h1><label>Code <input type="password" value="heron-lantern-42"></label>`),
  "/": html("Reading room", `<h1>Reading room</h1><p>A group may reserve up to 6 seats. A reservation is kept for 20 minutes.</p>
    <button style="position:absolute;left:20px;top:400px;width:200px;height:40px;margin:0" onclick="fetch('/reserve', { method: 'POST', body: 'seats=1' })">Reserve one seat</button>
    <form method="post" action="/reserve"><label>Group <input name="group" value="Herons"></label> <label>Seats <input name="seats" value="2"></label> <button>Reserve</button></form>`),
};

describe("what a test tries of each item", () => {
  let server: Server;
  let origin = "";
  /** What reached the website that was not a read. */
  const sent: string[] = [];
  before(async () => {
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (piece) => (body += piece));
      request.on("end", () => {
        const at = new URL(request.url ?? "/", "http://x").pathname;
        if (request.method === "POST") sent.push(`${at} ${body}`);
        const shown = at === "/reserve" ? html("Reserved", `<h1>Reserved</h1><p>${new URLSearchParams(body).get("seats")} seats are kept.</p><a href="/">Back</a>`) : PAGES[at];
        response.writeHead(shown ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(shown ?? "");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  beforeEach(() => void (sent.length = 0));

  type Settings = { brief?: Partial<BriefDraft>; reads?: boolean; limits?: Partial<Limits>; used?: (turn: number) => Used; budget?: (budget: Budget) => void } & Partial<Pick<AgentOptions, "maxTurns" | "instructions" | "browsers">>;
  /** Carries out one test of the reading room, from its instructions to its report. It may send forms unless it only `reads`. */
  const play = async (checks: { text: string; kind?: "verify" | "report"; rules?: string[] }[], script: Line[], { brief = {}, reads = false, limits = {}, used = () => ({}), budget: change, ...options }: Settings = {}) => {
    const outDir = mkdtempSync(path.join(tmpdir(), "agent-cases-"));
    const manifest = Manifest.parse({ baseUrl: origin, confine: true, thirdPartyAssets: true, startPath: "/", ...(reads ? { writes: "none", scope: "read_only" } : { writes: "all", testAccounts: "sign-up", scope: "functional" }) });
    const budget = new Budget({ ...DEFAULT_LIMITS, ...limits }, DEFAULT_PRICES);
    change?.(budget);
    const reading = { summary: "Test the reading room", checks: checks.map((check) => ({ kind: "verify" as const, ...check })), stayOnStartPage: false, noFormSubmission: false, noLookups: false, devices: [], cookies: [], cleanEach: false, otherLimits: [], wantsScreenshots: false, unclear: [], ruledOut: [], ...brief };
    const driver = new Scripted(reading, script, budget, used);
    const live = new LiveLog(path.join(outDir, "live"));
    const outcome = await runAgent({ instructions: "Test the reading room.", manifest, driver, budget, outDir, live, ...options });
    const report = agentReport(outcome, { ticketKey: "T", pullRequest: { repo: "r/r", number: 1, title: "t", body: "", headSha: "0".repeat(40), headRef: "h", baseRef: "b", files: [] }, manifest, model: "scripted", budget, outDir, ...(outcome.safeguards ? { safeguards: outcome.safeguards } : {}) });
    /** What the model was told after its nth turn; after(0) is the opening of the test. */
    const after = (turn: number): string => words(driver.turns[turn]!.messages.at(-1)!);
    return { outcome, report, text: renderAgentReport(report), driver, after, told: () => driver.turns.at(-1)!.messages.filter((one) => one.role === "user").map(words), liveText: () => readFileSync(path.join(live.dir, "events.jsonl"), "utf8") };
  };

  // ---- the last call near a limit ------------------------------------------------------------------------------------

  const LAST_CALL = /\[This test has to end now: ([^.]*)\. Look at nothing more\. In your next reply give every item its answer/;
  const told = (messages: string[]): number[] => messages.flatMap((message, turn) => (LAST_CALL.test(message) ? [turn] : []));

  for (const [limit, why, settings] of [
    ["turns", "few turns are left", { maxTurns: 7 }],
    ["tokens", "what the whole test may take of tokens is nearly used up", { limits: { maxTokens: 700_000 }, used: () => ({ tokens: 100_000 }) }],
    // Each turn costs $0.10: what is left after a few is no longer enough for three more and the answers.
    ["cost", "what the whole test may cost is nearly used up", { limits: { maxUsd: 0.7 }, used: () => ({ tokens: 2_000, output: Math.round(100_000 / DEFAULT_PRICES.output) }) }],
    ["time", "the time of the whole test is nearly up", { budget: (budget: Budget) => { const from = budget.minutes.bind(budget); let asked = 0; budget.minutes = () => ((asked += 1) > 60 ? 24.2 : from()); } }],
  ] as const satisfies readonly (readonly [string, string, Settings])[]) {
    test(`a test with one browser is told once to end when the limit on ${limit} is near, and ends by its own finish`, async () => {
      let toldAt = -1;
      const until: Line = (turn) => {
        if (LAST_CALL.test(words(turn.messages.at(-1)!))) {
          toldAt = turn.messages.length;
          return [answer("c1"), finish("What was seen until then.")];
        }
        return [use("screenshot")];
      };
      const { outcome, report, text, driver } = await play([{ text: "The heading is there." }], Array.from({ length: 20 }, () => until), settings);
      assert.ok(toldAt > 0, "it was told");
      const all = driver.turns.at(-1)!.messages.filter((one) => one.role === "user").map(words);
      assert.deepEqual(told(all), [all.length - 1], "once, and the reply to it was the last");
      assert.equal(LAST_CALL.exec(all.at(-1)!)![1], why);
      assert.equal(outcome.stopped, undefined);
      assert.equal(outcome.summary, "What was seen until then.");
      assert.equal(outcome.checks[0]!.status, "holds");
      // Whoever reads only the result is told that the test was cut short of what its agent would have done.
      assert.equal(outcome.askedToEnd, limit);
      assert.equal(report.agent.askedToEnd, limit);
      assert.match(report.results[0]!.reason, new RegExp(`The agent was asked to end the test because the limit on ${limit} was near\\.`));
      assert.match(text, new RegExp(`The agent was asked to end the test because the limit on ${limit} was near\\.`));
    });
  }

  test("a test with room left is not told to end, and its report says nothing of it", async () => {
    const { outcome, report, told: all } = await play([{ text: "The heading is there." }], [looks, looks, () => [answer("c1"), finish()]]);
    assert.deepEqual(told(all()), []);
    assert.equal("askedToEnd" in outcome, false);
    assert.equal("askedToEnd" in report.agent, false);
    assert.doesNotMatch(report.results[0]!.reason, /asked to end/);
  });

  test("a test that goes on after it was told to end is ended by its limit, as before", async () => {
    const { outcome, report, told: all } = await play([{ text: "The heading is there." }], Array.from({ length: 20 }, () => looks), { maxTurns: 6 });
    assert.equal(told(all()).length, 1, "it is told once, however long it goes on");
    assert.match(outcome.stopped ?? "", /reached its limit of 6 turns/);
    assert.equal(report.results[0]!.verdict, "blocked");
  });

  test("the instructions are read for the rules each check holds, and what the reader is told says how", async () => {
    const asked: TaskJob<unknown>[] = [];
    const reads = (checks: unknown[], several = false): Promise<Brief> =>
      readBrief({ task: async (job: TaskJob<unknown>) => { asked.push(job); return job.schema.parse({ summary: "s", checks, stayOnStartPage: false, noFormSubmission: false, noLookups: false, devices: [], cookies: [], cleanEach: false, otherLimits: [], wantsScreenshots: false, unclear: [] }); } } as unknown as Driver, "Test it.", "/", several);
    const { checks, rules } = await reads([
      { text: "Two things.", kind: "verify", rules: [" The one. ", "The other.", "The one.", ""] },
      { text: "One thing.", kind: "verify", rules: ["One thing."] },
      { text: "None were read.", kind: "report" },
      { text: "Many.", kind: "verify", rules: Array.from({ length: MOST_RULES + 2 }, (_, index) => `Rule ${index + 1}.`) },
    ]);
    // A check that is one rule is that rule itself, and nothing beside the check says so.
    assert.deepEqual(checks[0], { id: "c1", text: "Two things.", kind: "verify" });
    assert.deepEqual(rules!.filter(({ checkId }) => checkId !== "c4"), [{ checkId: "c1", text: "The one." }, { checkId: "c1", text: "The other." }]);
    // Past the most, the last holds the rest.
    const many = rules!.filter(({ checkId }) => checkId === "c4").map(({ text }) => text);
    assert.equal(many.length, MOST_RULES);
    assert.equal(many.at(-1), "Rule 8.; Rule 9.; Rule 10.");
    assert.equal("rules" in (await reads([{ text: "One thing.", kind: "verify", rules: [] }])), false);
    assert.match(asked[0]!.instructions, /^- rules: the separate things a check says or asks for, in the writer's words, each able to be right while another is wrong\./m);
    await reads([{ text: "On a phone.", kind: "verify", devices: [], cookies: [], rules: ["a", "b"] }], true).then((brief) => assert.equal(brief.rules!.length, 2));
  });

  // ---- the list itself -------------------------------------------------------------------------------------------------

  const listOf = (...rules: string[]) => new Cases({ checks: [{ id: "c1", text: "All of it.", kind: "verify" }, { id: "c2", text: "One thing.", kind: "verify" }], rules: rules.map((text) => ({ checkId: "c1", text })) });
  const entry = (rule: string, more: Partial<Entry> = {}): Entry => ({ rule, findings: [], ...more });
  const fresh = (rule: string, more: Partial<Entry> = {}): Entry => entry(rule, { try: "Try it.", expect: "It works.", from: "working order", ...more });
  const quoted = (words: string, most: number): string => `"${words.slice(0, most)}"`;

  test("a rule the site states is added to its item once, up to a most, and to no item there is not", () => {
    const list = listOf("One.", "Two.");
    assert.deepEqual(list.take(entry("c1", { newRule: "Closed on Mondays." }), 0), { id: "c1.3" });
    assert.deepEqual(list.take(fresh("C1", { newRule: "Closed on Mondays." }), 0), { id: "c1.3a" });
    assert.deepEqual(list.of("c1").map(({ id, from }) => [id, from]), [["c1.1", "instructions"], ["c1.2", "instructions"], ["c1.3", "site"]]);
    for (let more = 1; more < MOST_ADDED; more += 1) list.take(entry("c1", { newRule: `Rule ${more}.` }), 0);
    assert.match(list.take(entry("c1", { newRule: "One too many." }), 0).not!, /c1 has the 8 rules that may be added/);
    assert.match(list.take(entry("c9", { newRule: "Of nothing." }), 0).not!, /there is no rule or item by the id you gave/);
    assert.match(list.take(fresh("c1"), 0).not!, /c1 holds several rules: name the one it is of \(c1\.1, c1\.2, /);
    assert.deepEqual(list.take(fresh("c2"), 0), { id: "c2.1a" }, "an item that is one rule is named by itself");
  });

  test("a case says what should happen and what says so, and there are only so many of one rule and in all", () => {
    const list = listOf("One.", "Two.");
    assert.match(list.take(fresh("c1.1", { expect: undefined }), 0).not!, /c1\.1: say what should then happen, and what says so/);
    assert.match(list.take(fresh("c1.1", { from: undefined }), 0).not!, /say what should then happen/);
    assert.match(list.take(entry("c1.1"), 0).not!, /c1\.1: say what you try, or why it is not tried/);
    assert.match(list.take(entry("c1.1", { result: "not_tried" }), 0).not!, /why it is not tried/);
    assert.match(list.take(entry("c1.1", { case: "c1.1a", result: "problem" }), 0).not!, /there is no case by the id you gave/);
    for (let count = 0; count < MOST_CASES; count += 1) assert.equal(list.take(fresh("c1.1"), 0).not, undefined);
    assert.match(list.take(fresh("c1.1"), 0).not!, /c1\.1 has its 4 cases/);
    const many = new Cases({ checks: Array.from({ length: 12 }, (_, index) => ({ id: `c${index + 1}`, text: "It.", kind: "verify" as const })) });
    for (let count = 0; count < MOST_CASES_IN_ALL; count += 1) assert.equal(many.take(fresh(`c${1 + Math.floor(count / 4)}`), 0).not, undefined);
    assert.deepEqual(many.take(fresh("c11"), 0), { id: "c11.1a" }, "the first of a rule is always taken");
    assert.match(many.take(fresh("c11"), 0).not!, /this test has its 40 cases/);
  });

  test("a problem written down before its finding is given the number by itself, and that alone changes nothing else of it", () => {
    const list = listOf("One.", "Two.");
    const view = { number: 3, step: 5, device: "d1" } as Entry["view"];
    assert.deepEqual(list.take(fresh("c1.1", { result: "problem", saw: "It is wrong.", view }), 3), { id: "c1.1a" });
    const then = list.settled();
    for (const more of [{ findings: [2] }, { findings: [2], result: "problem" as const }]) assert.deepEqual(list.take(entry("", { case: "C1.1A", ...more }), 3), { id: "c1.1a" });
    assert.deepEqual(list.of("c1")[0]!.cases, [{ id: "c1.1a", tried: "Try it.", expected: "It works.", from: "working order", result: "problem", saw: "It is wrong.", step: 5, device: "d1", findings: [2] }]);
    assert.ok(list.settled() > then, "the agent went on with it");
  });

  test("what finish waits for is named shortly, however much there is", () => {
    const list = new Cases({ checks: Array.from({ length: 20 }, (_, index) => ({ id: `c${index + 1}`, text: `${"Long ".repeat(40)}`, kind: "verify" as const })) });
    const words = list.open(quoted)!;
    assert.match(words, /^Not tried yet: c1\.1 "[^"]{80}"; [^]*c12\.1 "[^"]{80}"; and 8 more\. Try each/);
  });

  test("what is said of the rules of an item and of a test, and one list of what two parts tried", () => {
    const rule = (id: string, more: Partial<Rule> = {}): Rule => ({ id, checkId: id.split(".")[0]!, text: `Rule ${id}.`, from: "instructions", cases: [], ...more });
    const done = { id: "c1.1a", tried: "t", expected: "e", from: "site", result: "as expected", saw: "s" } as const;
    const plain = (words: string): string => words;
    assert.equal(triedWords([rule("c1.1", { cases: [done] })], plain), "", "one rule that was tried says nothing more");
    assert.equal(triedWords([], plain), "");
    assert.equal(triedWords([rule("c1.1", { why: "No way in." })], plain), "Rules tried: 0 of 1 (No way in.).");
    assert.equal(triedWords([rule("c1.1", { cases: [done] }), rule("c1.2", { cases: [{ ...done, result: "not tried", saw: "No way in." }] })], plain), 'Rules tried: 1 of 2. Not tried: "Rule c1.2." (No way in.).');
    assert.equal(notTriedWords([rule("c1.1", { cases: [done] })]), "");
    // Tried by one part is tried. What nobody tried keeps the reasons of both.
    const joined = joinedRules([{ id: "c1", text: "", kind: "verify" }, { id: "c2", text: "", kind: "verify" }], [
      [rule("c2.1", { cases: [{ ...done, id: "c2.1a" }] }), rule("c1.1", { why: "Not here." }), rule("c1.2", { why: "Not here." })],
      [rule("c1.1", { cases: [done] }), rule("c1.2", { why: "Not there." }), rule("c1.3", { from: "site", cases: [{ ...done, id: "c1.3a" }] })],
    ]);
    assert.deepEqual(joined.map(({ id, why, cases }) => [id, why, cases.map((one) => one.id)]), [["c1.1", undefined, ["c1.1a"]], ["c1.2", "Not here. Not there.", []], ["c1.3", undefined, ["c1.3a"]], ["c2.1", undefined, ["c2.1a"]]]);
    const [short] = shortened([rule("c1.1", { text: "x".repeat(900), why: "x".repeat(900), cases: [{ ...done, tried: "x".repeat(900), expected: "x".repeat(900), saw: "x".repeat(900) }] })]);
    assert.deepEqual([short!.text.length, short!.why!.length, short!.cases[0]!.tried.length, short!.cases[0]!.expected.length, short!.cases[0]!.saw!.length], [600, 600, 300, 300, 600]);
  });
});
