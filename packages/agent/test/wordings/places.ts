// What the reader of the instructions makes of the wordings in places.json: where it takes each thing as asked for, beside
// where a careful person would look at it. No part of the tests: it asks a real model, once for each wording, and that
// costs money. From packages/agent:
//
//   npx tsx test/wordings/places.ts                       says what it would ask, and asks nothing
//   npx tsx test/wordings/places.ts --ask --max-usd 1     asks, for this much at most (ANTHROPIC_API_KEY)
//   ... --only "on the phone"                             with the wordings that have these words in them alone
//
// "LOST" is the mistake that matters: a check that was asked for somewhere and would not be looked at there. "wider" costs
// a look more than was asked for, and no more than that.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { answersOn, askedAfter, readBrief, type AskedOnly, type Brief, type CookieAnswer } from "../../src/agent/brief.ts";
import { Budget, BudgetExceeded, DEFAULT_LIMITS, DEFAULT_PRICES } from "../../src/budget.ts";
import { ApiDriver, type Driver, type TaskJob } from "../../src/drivers/driver.ts";
import { agentRoutingFromEnv, routingFromEnv } from "../../src/routing.ts";

/** Kinds of device and answers to a cookie notice that something is asked for on and after. Whichever is absent is every one. */
type Asked = { devices?: string[]; cookies?: string[] };
type Wordings = {
  /** The instructions that each of `words` stands in, at WORDS, between two checks that are asked for everywhere. One is of a shop that sells phones and laptops: there they are what is sold. */
  frames: { lamps: string; phones: string };
  /** `or`: a second reading that is as fair. */
  words: { words: string; frame?: keyof Wordings["frames"]; asked: Asked; or?: Asked }[];
  /** Whole instructions. `asked`: by a word that the check has in it. `cookies`: the kinds of device that an answer is asked for on alone. */
  lists: { about: string; instructions: string; asked: Record<string, Asked>; cookies?: Record<string, string[]> }[];
};
type Expected = { name: string; mine: (text: string) => boolean; asked: Asked; or?: Asked };
type Row = { name: string; instructions: string; expected: Expected[]; cookies: Record<string, string[]> };
type Mark = "LOST" | "wider" | "ok";

const { values } = parseArgs({ options: { ask: { type: "boolean", default: false }, "max-usd": { type: "string" }, only: { type: "string", default: "" } } });
const { frames, words, lists } = JSON.parse(await readFile(new URL("./places.json", import.meta.url), "utf8")) as Wordings;
const BESIDE = ["The logo is visible", "The footer links work"];
const isBeside = (text: string): boolean => BESIDE.some((beside) => text.startsWith(beside));

const chosen = ({ name, instructions }: Row): boolean => `${name} ${instructions}`.toLowerCase().includes(values.only.toLowerCase());
const ofWords = words
  .map(({ words: name, frame = "lamps", asked, or }): Row => ({
    name,
    instructions: frames[frame].replace("WORDS", () => name),
    // One wording may be read as two checks: together they are to be asked for where it is.
    expected: [{ name, mine: (text) => !isBeside(text), asked, ...(or ? { or } : {}) }, ...BESIDE.map((beside) => ({ name: beside, mine: (text: string) => text.startsWith(beside), asked: {} }))],
    cookies: {},
  }))
  .filter(chosen);
const ofLists = lists
  .map(({ about, instructions, asked, cookies = {} }): Row => ({ name: about, instructions, expected: Object.entries(asked).map(([word, one]) => ({ name: word, mine: (text) => text.toLowerCase().includes(word), asked: one })), cookies }))
  .filter(chosen);
const rows = [...ofWords, ...ofLists];

type Answer = CookieAnswer["answer"] | undefined;
/** Where something is asked for, as a list of places: "phone accept", "desktop". */
const placesOf = (brief: Brief, after: (device: Brief["devices"][number]) => Answer[]): Set<string> => new Set(brief.devices.flatMap((device) => after(device).map((answer) => [device.kind, answer ?? ""].join(" ").trim())));
const wantedOf = (brief: Brief, { devices, cookies }: Asked): Set<string> =>
  placesOf(brief, ({ id, kind }) => {
    if (devices && !devices.includes(kind)) return [];
    const answers: Answer[] = answersOn(brief.cookies, id);
    if (cookies) return answers.filter((answer) => answer !== undefined && cookies.includes(answer));
    return answers.length === 0 ? [undefined] : answers;
  });
const inWords = ({ devices, cookies }: AskedOnly, brief: Brief): string => {
  const kinds = brief.devices.filter(({ id }) => devices?.includes(id)).map(({ kind }) => kind);
  return [devices ? `on ${kinds.join(" and ")}` : "", cookies ? `after ${cookies.join(" or ")}` : ""].filter(Boolean).join(", ") || "everywhere";
};

/** What is to be said of one thing that was read. */
function judgedOne({ or, ...one }: Expected, brief: Brief): { mark: Mark; note: string } {
  const { name, mine, asked } = one;
  // Where two readings are as fair, either will do.
  if (or && judgedOne({ ...one, asked: or }, brief).mark === "ok") return { mark: "ok", note: "" };
  const checks = brief.checks.filter(({ text }) => mine(text));
  if (checks.length === 0) return { mark: "LOST", note: `no check has "${name}"` };
  const wanted = wantedOf(brief, asked);
  if (wanted.size === 0) return { mark: "LOST", note: `the reader names no device or answer that "${name}" is asked for on or after` };
  const given = new Set(checks.flatMap((check) => [...placesOf(brief, ({ id }) => askedAfter(check, brief.cookies, id))]));
  const lost = [...wanted].filter((one) => !given.has(one));
  const more = [...given].filter((one) => !wanted.has(one));
  if (lost.length > 0) return { mark: "LOST", note: `"${name}" is not asked for on ${lost.join(", ")}` };
  return more.length > 0 ? { mark: "wider", note: `"${name}" is also asked for on ${more.join(", ")}` } : { mark: "ok", note: "" };
}

/** What is to be said of one reading, and its worst part. */
function judged({ expected, cookies }: Row, brief: Brief): { mark: Mark; notes: string[] } {
  const all = expected.map((one) => judgedOne(one, brief));
  for (const answer of new Set(brief.cookies?.map((one) => one.answer))) {
    const given = brief.devices.filter(({ id }) => answersOn(brief.cookies, id).includes(answer)).map(({ kind }) => kind);
    const wanted = brief.devices.filter(({ kind }) => cookies[answer]?.includes(kind) ?? true).map(({ kind }) => kind);
    if (wanted.some((kind) => !given.includes(kind))) all.push({ mark: "LOST", note: `to ${answer} is asked for on ${given.join(", ")} alone` });
    else if (given.length > wanted.length) all.push({ mark: "wider", note: `to ${answer} is asked for on ${given.join(", ")}` });
  }
  const worst = (["LOST", "wider", "ok"] as const).find((mark) => all.some((one) => one.mark === mark))!;
  return { mark: worst, notes: all.flatMap(({ note }) => note || []) };
}

/** Says what would be asked. */
async function listed(): Promise<void> {
  const jobs: TaskJob<unknown>[] = [];
  const listens = { task: async (job: TaskJob<unknown>) => (jobs.push(job), Promise.reject(new Error("not asked"))) } as unknown as Driver;
  for (const { instructions } of rows) await readBrief(listens, instructions, "/", true).catch(() => undefined);
  if (jobs.length === 0) return void console.log("No wording has these words in it.");
  const lengths = jobs.map(({ input }) => input.length);
  const same = jobs[0]!.instructions.length + JSON.stringify(zodOutputFormat(jobs[0]!.schema).schema).length;
  console.log(`${jobs.length} calls to ${agentRoutingFromEnv(process.env).model}: ${ofWords.length} wordings and ${ofLists.length} lists.`);
  console.log(`Each has ${same} characters that are the same in all (what the reader is told, and the form of its answer) and ${Math.min(...lengths)} to ${Math.max(...lengths)} of its own.`);
  console.log(`Together about ${Math.round((jobs.length * same + lengths.reduce((sum, one) => sum + one, 0)) / 1_000)} thousand characters. Nothing was asked: that takes --ask --max-usd <n>.`);
}

/** Asks, and prints each answer beside what was expected. */
async function asked(maxUsd: number): Promise<void> {
  if (!(maxUsd > 0)) throw new Error("--ask needs --max-usd <n>: the most it may cost.");
  const budget = new Budget({ ...DEFAULT_LIMITS, maxUsd, maxMinutes: 60 }, DEFAULT_PRICES);
  budget.enter("agent");
  const driver = new ApiDriver({ routing: routingFromEnv(process.env), budget, agent: agentRoutingFromEnv(process.env) });
  const counts: Record<Mark, number> = { ok: 0, wider: 0, LOST: 0 };
  for (const row of rows) {
    let brief: Brief;
    try {
      brief = await readBrief(driver, row.instructions, "/", true);
    } catch (error) {
      // What was read and paid for so far is still told of.
      console.log(`not read: ${row.name}\n        ${error instanceof Error ? error.message : String(error)}`);
      if (error instanceof BudgetExceeded) break;
      continue;
    }
    const { mark, notes } = judged(row, brief);
    counts[mark] += 1;
    console.log(`${mark.padEnd(6)}${row.name}`);
    for (const note of notes) console.log(`        ${note}`);
    for (const { text, askedOnly } of brief.checks) if (!isBeside(text) || askedOnly) console.log(`      - ${text}  ->  ${inWords(askedOnly ?? {}, brief)}`);
    for (const { answer, devices } of brief.cookies ?? []) if (devices) console.log(`      - to ${answer}  ->  ${inWords({ devices }, brief)}`);
    if (brief.placesDropped) console.log(`        did not fit the test: ${JSON.stringify(brief.placesDropped)}`);
    for (const point of brief.unclear) console.log(`        unclear: ${point}`);
  }
  console.log(`\n${counts.ok + counts.wider + counts.LOST} of ${rows.length} read: ${counts.ok} as expected, ${counts.wider} wider than asked for, ${counts.LOST} with something lost. About $${budget.costUsd().toFixed(2)} at list prices.`);
}

await (values.ask ? asked(Number(values["max-usd"])) : listed());
