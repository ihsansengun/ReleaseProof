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
import type { BriefDraft } from "../src/agent/brief.ts";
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
  "/": html("Reading room", `<h1>Reading room</h1><p>A group may reserve up to 6 seats. A reservation is kept for 20 minutes.</p>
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
});
