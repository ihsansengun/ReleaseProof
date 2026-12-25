// One test, several browsers at the same time. The test is shared out into parts (`lanesOf`), each with a browser and an
// agent of its own (`carryOut` in core.ts), and what they record becomes one outcome (`mergeOutcomes`), of the form a
// test with one browser has.
//
// The parts work under the run's one set of limits: one budget, one set of safeguards with one pace toward the website,
// and one memory of the secrets that any of them reads. What they share is the money, the tokens and the time. Each part's
// conversation may be as long as any test's. What a part may do is what any test may do, no more. A part that
// ends early ends no other. And no answer becomes surer by being put together: a check holds only where every part that
// was asked it saw it hold, and what one device showed is never said of another.
import { BudgetExceeded } from "../budget.ts";
import { Safeguards, type RunSafeguards } from "../execute/safeguards.ts";
import { LiveLog, type LiveEvent } from "../live.ts";
import type { Step } from "../schema.ts";
import { COOKIE_ANSWERS, type Brief, type CookieAnswer } from "./brief.ts";
import { Held, keptWords, plain } from "./browser.ts";
import { AT_ODDS, calledFor, carryOut, COOKIE_WORDS, MOST_FRESH, MOST_FRESH_EVER, OWN_DOING, ownWordsOnly, scrubbed, wordsOf, type AgentOptions, type AgentOutcome, type Begun, type Check, type Finding, type Share } from "./core.ts";
import { DEVICE_KINDS, deviceWords, type Device, type DeviceKind } from "./device.ts";
import { MOST_BYTES, Views } from "./views.ts";

/** One part of a test: what one browser with its own agent carries out. */
export type Lane = { brief: Brief };

/** The most browsers one test may use at the same time. */
export const MOST_BROWSERS = 8;
/** A look for any problem goes over the whole site within reach: about as much work as three things to confirm. */
const REPORT_WEIGHT = 3;
/** The fewest things to confirm that are worth a browser of their own: each one has to open the page and deal with its notices first. */
const LEAST_CHECKS = 3;

/** A list cut into so many runs of neighbours, as even as they can be, the longer ones first. */
function runsOf<T>(list: readonly T[], count: number): T[][] {
  const runs: T[][] = [];
  for (let index = 0, from = 0; index < count; index += 1) {
    const size = Math.ceil((list.length - from) / (count - index));
    runs.push(list.slice(from, from + size));
    from += size;
  }
  return runs;
}

/** Deals out browsers, one for each load to begin with and then one at a time to where most work waits for each, never more than a load can use. */
function dealt(loads: readonly number[], most: readonly number[], browsers: number): number[] {
  const counts = loads.map(() => 1);
  for (let left = browsers - loads.length; left > 0; left -= 1) {
    let next = -1;
    for (const [index, load] of loads.entries()) if (counts[index]! < most[index]! && (next === -1 || load / counts[index]! > loads[next]! / counts[next]!)) next = index;
    if (next === -1) break;
    counts[next]! += 1;
  }
  return counts;
}

/** Words that may name a kind of device, whatever they are said of: a shop has a category Phones as well. */
const MAY_NAME: Record<DeviceKind, RegExp> = { desktop: /\b(?:desktops?|laptops?|computers?)\b/i, phone: /\b(?:phones?|mobiles?|smartphones?|iphones?|android|handsets?)\b/i };
const A_TABLET = /\b(?:tablets?|ipads?)\b/i;
/** Words after which naming a device may mean every other one. */
const NOT_SO = /\b(?:not?|never|except|unless|without|but|other|only|cannot)\b|n['’]t\b/i;
/**
 * Something said of a device: "on mobile", "on a phone", "on desktop devices", with nothing after it that could make it
 * the name of something on the page ("on the phone page"), and not as what is clicked on.
 */
const ON_A_DEVICE = /(?<!\b(?:click|tap|press|hover|select|focus)(?:s|ing)?\s+)\bon\s+(?:(?:an?|the|your|any|every)\s+)?(?:desktop|laptop|computer|phone|mobile|smartphone|iphone|android|handset)(?:\s+(?:phone|devices?|screens?|browsers?|windows?|view|viewport|size|width|version|layout))?(?=\s*(?:$|[,;:.!?)]|(?:with|using|by|via|through|the|an?|its?|this|that|these|each|every|all|there|when|while|after|before|if|is|are|too|also|as)\b))/i;

/** The one kind of device some words name, if they name one kind alone and clearly say something of it. Undefined in any doubt. `within`: the words of them it has to be said in. */
function deviceSaid(words: string, within: string = words): { kind: DeviceKind; at: number } | undefined {
  const kinds = DEVICE_KINDS.filter((kind) => MAY_NAME[kind].test(words));
  const at = within.search(ON_A_DEVICE);
  return kinds.length === 1 && !A_TABLET.test(words) && at >= 0 ? { kind: kinds[0]!, at } : undefined;
}

/**
 * The one kind of device an answer to a cookie notice is asked for on: only where its own words clearly say so, in what
 * they say of the answer itself ("accept all on desktop", "on mobile, refuse"). "Accept the cookies, then open the
 * Phones category" is said of every device, and so is anything that could be read in two ways.
 */
function askedOn({ words }: CookieAnswer): DeviceKind | undefined {
  if (NOT_SO.test(words)) return undefined;
  const [first, ...others] = words.split(/[,;:.]|\b(?:then|and)\b/i);
  // Past the first comma only where that is all that is said there: "accept all, on the phone".
  const said = [first!, ...others.filter((one) => one.trim().replace(ON_A_DEVICE, "") === "")].find((one) => deviceSaid(words, one));
  return said === undefined ? undefined : deviceSaid(words, said)!.kind;
}

// Which items are one part's alone. An item that a part leaves to the others is out of the count, so a wrong reading here
// would hide a check that nobody made. The words that can widen a sentence, or turn it round, are without number ("too",
// "even when", "and in a normal browser"). So what is let in is a whole sentence of one plain shape, each word of it known
// here, and any other sentence is every part's to look at.

/** What a sentence of that shape may be about: parts of a page, by one to three of these words. No word for something that is sold, which can be "on the phone" as well. */
const PART_OF_A_PAGE =
  "(?:main|side|top|bottom|sticky|menus?|navigation|header|footer|sidebar|logo|page|homepage|basket|cart|checkout|search|filters?|sort|bar|box|field|form|button|call|links?|icons?|tabs?|banner|notice|popup|dialog|chat|map|videos?|images?|pictures?|text|title|headings?|list|gallery|carousel|slider)";
const DOES = "(?:opens?|closes?|works?|loads?|plays?|appears?|scrolls?|collapses?|(?:is|are) (?:shown|hidden|visible|readable|open|closed|gone)|stays? (?:shown|hidden|visible|open|closed|away))";
const PLAINLY = `(?:(?:the|an?) )?${PART_OF_A_PAGE}(?: ${PART_OF_A_PAGE}){0,2} ${DOES}`;
/** A device named at the start of it, with a comma after it. */
const FIRST_ON: Record<DeviceKind, string> = { desktop: "on (?:desktop|(?:a|the) (?:desktop|laptop|computer)|desktops|laptops)", phone: "on (?:mobile|(?:a|the) (?:mobile )?phone|(?:a|the) smartphone|(?:mobile )?phones|smartphones)" };
/** And at the end of it, where "on the phone" may be what the sentence is about: a price, an offer. */
const LAST_ON: Record<DeviceKind, string> = { desktop: "on desktop", phone: "on mobile" };
const cookiesDone = (done: string, doing: string): string => `(?:with (?:all )?cookies ${done}|when (?:all )?cookies are ${done}|after ${doing} (?:all )?cookies)`;
/** An answer to a cookie notice, at either end. What "with cookies managed" would mean nobody can say. */
const AFTER_ANSWER: Partial<Record<CookieAnswer["answer"], string>> = { accept: cookiesDone("accepted", "accepting"), reject: cookiesDone("(?:refused|rejected|declined)", "(?:refusing|rejecting|declining)") };

const isWhole = (text: string, shape: string): boolean => new RegExp(`^(?:${shape})\\.?$`, "i").test(text.trim());

/**
 * Whether an item is another part's alone: it asks for something on a device, or after an answer to a cookie notice, that
 * this part does not have and another has that was given the item too. Only the item's own words count for that. The
 * agent's word for it would take a check it skipped out of the count.
 */
export function asksAnother({ id, text }: Pick<Brief["checks"][number], "id" | "text">, part: Lane, lanes: readonly Lane[]): boolean {
  const given = lanes.filter(({ brief }) => brief.checks.some((check) => check.id === id));
  const isOthers = (has: (lane: Lane) => boolean): boolean => !has(part) && given.some(has);
  return (
    DEVICE_KINDS.some((kind) => isWhole(text, `${FIRST_ON[kind]}, ${PLAINLY}|${PLAINLY} ${LAST_ON[kind]}`) && isOthers(({ brief }) => brief.devices.some((one) => one.kind === kind))) ||
    COOKIE_ANSWERS.some((answer) => {
      const after = AFTER_ANSWER[answer];
      return after !== undefined && isWhole(text, `${after}, ${PLAINLY}|${PLAINLY} ${after}`) && isOthers(({ brief }) => brief.cookies?.some((one) => one.answer === answer) ?? false);
    })
  );
}

/**
 * The answers to a cookie notice asked for on a device, each with all that is said of it. An answer asked for on one kind
 * of device is not given on the other kind: "accept on desktop, refuse on mobile" is two cases and not four. Any doubt,
 * and it is given on both: a case too many costs a browser, and one too few would be a gap. Which were read so is said in
 * the outcome (`cookiesSaid`).
 */
function answersOn(brief: Brief, device: Device): CookieAnswer[][] {
  const kinds = new Set(brief.devices.map((one) => one.kind));
  const asked = (brief.cookies ?? []).filter((one) => kinds.size < 2 || (askedOn(one) ?? device.kind) === device.kind);
  const each = new Map<string, CookieAnswer[]>();
  for (const one of asked) each.set(one.answer, [...(each.get(one.answer) ?? []), one]);
  return each.size === 0 ? [[]] : [...each.values()];
}

/** The checks of one device with one answer, shared among so many browsers. Looks for any problem stay together, in the first. */
function sharesOf(verify: Brief["checks"], reports: Brief["checks"], browsers: number): Brief["checks"][] {
  if (browsers === 1) return [[...verify, ...reports]];
  if (reports.length === 0) return runsOf(verify, browsers);
  const looks = reports.length * REPORT_WEIGHT;
  const beside = Math.min(verify.length - (browsers - 1), Math.max(0, Math.round((verify.length + looks) / browsers - looks)));
  return [[...verify.slice(0, beside), ...reports], ...runsOf(verify.slice(beside), browsers - 1)];
}

/**
 * How a test is shared out among at most `most` browsers. What needs a browser of its own anyway comes first: each
 * device, and on each device each answer to a cookie notice. More browsers than that share the checks of one, and where
 * there are fewer, one takes several devices or answers. A look for any problem is never cut up, for no part of it is
 * the whole: it goes to one browser on each device. Where the instructions ask for a clean browser for each check, one
 * check is enough for a browser. One part, with the brief as it was read, where there is nothing to gain. Pure.
 */
export function lanesOf(brief: Brief, most: number): Lane[] {
  const verify = brief.checks.filter((check) => check.kind === "verify");
  const reports = brief.checks.filter((check) => check.kind === "report");
  const laneOf = (devices: Device[], cookies: CookieAnswer[], asked: Brief["checks"]): Lane => {
    const checks = brief.checks.filter((check) => asked.includes(check));
    const part: Brief = { ...brief, devices, cookies, checks };
    // Whichever of these a part does not have is absent, as in a brief that says nothing of it.
    if (cookies.length === 0) delete part.cookies;
    if (checks.length < 2) delete part.cleanEach;
    delete part.checksLeftOut;
    delete part.devicesLeftOut;
    return { brief: part };
  };
  const onEach = brief.devices.map((device) => {
    const answers = answersOn(brief, device);
    // With nothing to confirm after each answer, the look for problems is the whole of it, whatever the answers.
    return { device, answers: verify.length === 0 ? [answers.flat()] : answers };
  });
  const whole: Lane[] = [{ brief }];
  if (most <= 1 || brief.checks.length === 0) return whole;

  let lanes: Lane[];
  if (most <= onEach.length) {
    lanes = runsOf(onEach, most).map((some) => {
      const asked = new Set(some.flatMap(({ answers }) => answers.flat()));
      return laneOf(some.map(({ device }) => device), (brief.cookies ?? []).filter((one) => asked.has(one)), brief.checks);
    });
  } else {
    /** How many browsers the checks of one answer can use, and how much work they are. Looks for problems are done once on each device: with its first answer. */
    const useful = (first: boolean): number => {
      const looks = first && reports.length > 0 ? 1 : 0;
      return Math.max(1, looks + (brief.cleanEach ? verify.length : Math.floor(verify.length / LEAST_CHECKS)));
    };
    const work = (first: boolean): number => verify.length + (first ? reports.length * REPORT_WEIGHT : 0);
    const sum = (answers: readonly unknown[], of: (first: boolean) => number): number => answers.reduce((all: number, _one, index) => all + of(index === 0), 0);
    const browsers = dealt(onEach.map(({ answers }) => sum(answers, work)), onEach.map(({ answers }) => sum(answers, useful)), most);
    lanes = onEach.flatMap(({ device, answers }, index) => {
      const count = browsers[index]!;
      if (count <= answers.length) return runsOf(answers, count).map((some, at) => laneOf([device], some.flat(), at === 0 ? brief.checks : verify));
      const each = dealt(answers.map((_one, at) => work(at === 0)), answers.map((_one, at) => useful(at === 0)), count);
      return answers.flatMap((answer, at) => sharesOf(verify, at === 0 ? reports : [], each[at]!).map((checks) => laneOf([device], answer, checks)));
    });
  }
  return lanes.length === 1 ? whole : lanes;
}

const COOKIES_SAID: Record<CookieAnswer["answer"], string> = { accept: "with cookies accepted", reject: "with cookies refused", manage: "with cookies chosen in the notice's settings" };
const capital = (words: string): string => `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;
const sentence = (words: string): string => (/[.!?]["')\]]*$/.test(words) ? words : `${words}.`);
const clip = (words: string, most: number): string => (words.length > most ? `${words.slice(0, Math.max(0, most))}…` : words);

const devicesInWords = ({ brief }: Lane): string => `on ${brief.devices.map(deviceWords).join(" and ")}`;
const cookiesInWords = ({ brief }: Lane): string => [...new Set(brief.cookies?.map((one) => COOKIES_SAID[one.answer]))].join(" and ");

/** After which answers to a cookie notice an item was given to no part, on the devices of one of those it was given to (`having`), in words. "" where there are none. */
function notGivenAfter({ brief }: Lane, having: readonly Lane[], lanes: readonly Lane[]): string {
  const left = brief.devices.flatMap(({ id }) => {
    const answers = (some: readonly Lane[]) => some.flatMap((lane) => (lane.brief.devices.some((one) => one.id === id) ? (lane.brief.cookies?.map((one) => one.answer) ?? []) : []));
    const given = answers(having);
    return answers(lanes).filter((answer) => !given.includes(answer));
  });
  return [...new Set(left)].map((answer) => COOKIES_SAID[answer]).join(" or ");
}

/** What tells each of some parts from the others, in words: its devices, its answers to a cookie notice, and its items where those are alike. */
function partsInWords(lanes: readonly Lane[]): string[] {
  const devices = lanes.map(devicesInWords);
  const cookies = lanes.map(cookiesInWords);
  const several = (words: readonly string[]): boolean => new Set(words).size > 1;
  const told = lanes.map((_lane, index) => [several(devices) ? devices[index]! : "", several(cookies) ? cookies[index]! : ""].filter(Boolean).join(", "));
  return told.map((words, index) => (words === "" || told.filter((one) => one === words).length > 1 ? [words, `for ${lanes[index]!.brief.checks.map((check) => check.id).join(", ")}`].filter(Boolean).join(", ") : words));
}

/** How much each of some texts may keep of `total` characters: all of the short ones, and an even share of what is left for the others. */
function fairly(lengths: readonly number[], total: number): number[] {
  const kept = lengths.map(() => 0);
  let left = total;
  for (const [place, index] of lengths.map((_length, index) => index).sort((one, other) => lengths[one]! - lengths[other]!).entries()) {
    kept[index] = Math.min(lengths[index]!, Math.floor(left / (lengths.length - place)));
    left -= kept[index]!;
  }
  return kept;
}

/** Words that are to stand before others: a bracket they open and do not close would take in what follows, and could make it read as a note of the run's own. */
const closed = (words: string): string => words.replace(/[[【［](?=[^\]】］]*$)/gu, "(");

/** A limit of the run, or of one conversation of it (its turns). */
export type Limit = "turns" | "cost" | "tokens" | "time";

/**
 * What the parts carried out. `numbers`: for each step of the part, its number in the whole test; where one part has none,
 * the parts' steps follow each other. `near`: the limit that was near when the part was told to end. Absent where it was not.
 */
export type Carried = { lane: Lane; outcome: AgentOutcome; numbers?: readonly number[]; near?: Limit };

/** The longest a check's note put together of several may be, without a sentence of the run's own after it, and the longest closing words. */
const NOTE_MOST = 2_000;
const SUMMARY_MOST = 4_000;

/** The page a finding was seen on, by its address and title. Undefined where that is not known whole: two of those are not known to be one. */
function pageOf(where: string): string | undefined {
  const page = /^Page: (\/.*?)(?: Showing \d.*)?$/s.exec(where)?.[1]?.replace(/\.$/, "");
  return page === undefined || /[…[]/.test(page) ? undefined : page;
}

/**
 * One outcome of what the parts of a test recorded: what a test with one browser would have left. Nothing in it is surer
 * than the parts are, and nothing they recorded is left out. Pure; the parts' pictures keep the names they have.
 */
export function mergeOutcomes(brief: Brief, parts: readonly Carried[]): AgentOutcome {
  const outcomes = parts.map(({ outcome }) => outcome);
  const names = partsInWords(parts.map(({ lane }) => lane));
  const sum = (of: (outcome: AgentOutcome) => number | undefined): number => outcomes.reduce((all, outcome) => all + (of(outcome) ?? 0), 0);

  // The steps in the order they were taken, and each number a part gave one as the whole test has it.
  const inTurn = parts.every(({ numbers, outcome }) => numbers !== undefined && numbers.length >= outcome.steps.length);
  const numbers = parts.map(({ numbers: given, outcome }, index) => (inTurn ? given! : outcome.steps.map((_step, at) => outcomes.slice(0, index).reduce((all, one) => all + one.steps.length, 0) + at + 1)));
  /** One past a part's last step was met after it: it stays with that part's last. */
  const stepIn = (part: number, step: number): number => (step <= 0 ? step : (numbers[part]![Math.min(step, outcomes[part]!.steps.length) - 1] ?? 0));
  const sessionIn = (part: number, session: number): number => outcomes.slice(0, part).reduce((all, one) => all + one.sessions, 0) + session;

  // The findings, in the order they were recorded. A part's own numbers lead to those of the whole.
  const recorded = outcomes.flatMap((outcome, part) => outcome.findings.map((finding) => ({ finding, part }))).sort((one, other) => one.finding.id - other.finding.id || one.part - other.part);
  const renumbered = parts.map(() => new Map<number, number>());
  const joined: { key: string | undefined; seenBy: { finding: Finding; part: number }[] }[] = [];
  for (const one of recorded) {
    const { finding } = one;
    const page = pageOf(finding.where);
    // Code joins two only where it can be sure: the same page, kind and title, for the same item, seen on another device, and
    // the same said of whose doing it is. Two broken images of one page read alike: with no item, or on one device, nothing says they are one.
    const key = page === undefined || finding.checkId === undefined ? undefined : JSON.stringify([page, finding.kind, finding.title.toLowerCase().replace(/\s+/g, " ").trim(), finding.checkId, finding.ownRefusal === true, finding.ownRefusalTied === true]);
    let same = key === undefined ? undefined : joined.find((other) => other.key === key && other.seenBy.every((seen) => seen.part !== one.part && seen.finding.device !== finding.device));
    if (same) same.seenBy.push(one);
    else joined.push((same = { key, seenBy: [one] }));
    renumbered[one.part]!.set(finding.id, joined.indexOf(same) + 1);
  }
  /** A part's own words, with each finding they name by the number it has in the whole. */
  const retold = (part: number, words: string): string =>
    // Several numbers follow "findings" alone: after "finding 1, 3 pictures" the second is no finding's.
    words.replace(/\b(findings (?=\d)|finding (?:no\.? ?|number ?|#)?(?=\d{1,4}\b))((?<=findings )\d{1,4}(?:(?:, and |, | and | & )\d{1,4})*|\d{1,4})/gi, (_all, before: string, ids: string) => `${before}${ids.replace(/\d+/g, (id) => String(renumbered[part]!.get(Number(id)) ?? id))}`);
  const seenAs = ({ finding, part }: { finding: Finding; part: number }) => ({
    seen: retold(part, finding.seen),
    where: finding.where,
    ...(finding.picture === undefined ? {} : { picture: finding.picture }),
    step: stepIn(part, finding.step),
    ...(finding.seenAt === undefined ? {} : { seenAt: stepIn(part, finding.seenAt) }),
    session: sessionIn(part, finding.session),
    device: finding.device,
    ...(finding.again === undefined ? {} : { again: { ...finding.again, note: retold(part, finding.again.note), step: stepIn(part, finding.again.step), ...(finding.again.seenAt === undefined ? {} : { seenAt: stepIn(part, finding.again.seenAt) }), session: sessionIn(part, finding.again.session) } }),
  });
  const findings = joined.map(({ seenBy }, index): Finding => {
    const [first, ...others] = seenBy;
    const kept = { ...first!.finding, ...seenAs(first!), id: index + 1 };
    if (others.length === 0) return kept;
    return { ...kept, seen: `${sentence(kept.seen)} (Also recorded ${others.map(({ part }) => names[part]).join("; ")}.)`, also: others.map(seenAs) };
  });

  /** Where a part looked: on what, and after which answer to a cookie notice. */
  const placeOf = (lane: Lane, part: number): string => [brief.devices.length > 1 ? devicesInWords(lane) : "", cookiesInWords(lane)].filter(Boolean).join(", ") || names[part]!;
  /** The items that a part left to the others, by where it looked. Named in the outcome whatever their words are: that they ask for nothing there is how its agent read them. */
  const leftOut = new Map<string, Set<string>>();
  /** What a sentence of the run's own says of one part's answer, where it is not to be read as said of the whole. */
  const plainly = (note: string): string => note.replace(OWN_DOING, "(Its only finding there was put down to a request this run itself refused.)").replace(AT_ODDS, "(Its agent answered that it holds, and also recorded a problem against it.)");
  const mergedCheck = (check: Brief["checks"][number]): Check => {
    const having = parts.flatMap(({ lane, outcome }, part) => {
      const answer = outcome.checks.find((one) => one.id === check.id);
      if (!answer) return [];
      const against = outcome.findings.some((finding) => !finding.ownRefusal && (finding.checkId === check.id || answer.findings.includes(finding.id)));
      return [{ part, lane, answer, stopped: outcome.stopped, elsewhere: answer.notAskedHere === true && !against && asksAnother(check, lane, parts.map((one) => one.lane)) }];
    });
    // A problem with it that a part recorded which was not given the item counts against it as one of its own parts' does.
    const fromOthers = [...new Set(outcomes.flatMap((outcome, part) => (having.some((one) => one.part === part) ? [] : outcome.findings.flatMap((finding) => (finding.checkId === check.id && !finding.ownRefusal ? renumbered[part]!.get(finding.id)! : [])))))].sort((one, other) => one - other);
    const linked = [...new Set([...having.flatMap(({ part, answer }) => answer.findings.map((id) => renumbered[part]!.get(id) ?? id)), ...fromOthers])].sort((one, other) => one - other);
    const told = (answer: Check): Check => {
      if (fromOthers.length === 0) return answer;
      // The run's own sentence stays the last: that the two are at odds is as true of another part's finding.
      const atOdds = answer.status === "holds" || answer.note.endsWith(AT_ODDS);
      const note = plainly(answer.note.endsWith(AT_ODDS) ? answer.note.slice(0, -AT_ODDS.length).trim() : answer.note);
      const recorded = `Another part of the test recorded a problem with this: ${fromOthers.length === 1 ? "finding" : "findings"} ${fromOthers.join(", ")}.`;
      return { ...answer, status: answer.status === "holds" ? "could not tell" : answer.status, note: [note === "" ? "" : sentence(note), recorded, atOdds ? AT_ODDS : ""].filter(Boolean).join(" ") };
    };
    if (having.length === 0) return { ...check, status: "not checked", note: "", findings: [] };
    // A look for any problem is done after one answer to a cookie notice alone (`lanesOf`): what it says is of that answer, and the others are named.
    const left = having.map(({ lane }) => notGivenAfter(lane, having.map((one) => one.lane), parts.map((one) => one.lane)));
    const someLeft = left.some((words) => words !== "");
    if (having.length === 1 && !someLeft) {
      const { part, answer } = having[0]!;
      const { notAskedHere: _own, ...kept } = answer;
      return told({ ...kept, note: retold(part, answer.note), findings: linked });
    }
    // An item whose own words ask something of another part alone is that part's to answer. Where each says so, nobody could tell.
    for (const { lane, part, elsewhere } of having) if (elsewhere) leftOut.set(placeOf(lane, part), (leftOut.get(placeOf(lane, part)) ?? new Set()).add(check.id));
    const asked = having.filter(({ elsewhere }) => !elsewhere);
    const said = (status: Check["status"]) => asked.filter(({ answer }) => answer.status === status);
    const status: Check["status"] = asked.length === 0 ? "could not tell" : said("does not hold").length > 0 ? "does not hold" : said("holds").length === asked.length ? "holds" : said("not checked").length === asked.length ? "not checked" : "could not tell";
    const devicesOf = (some: typeof having): string[] => brief.devices.map((one) => one.id).filter((id) => some.some(({ answer }) => answer.devices?.includes(id)));
    // What fails on one device is said of that one, and the others beside it. What could not be told is said of all that were looked at.
    const answered = asked.filter(({ answer }) => answer.status !== "not checked");
    const devices = devicesOf(status === "does not hold" ? said(status) : answered);
    const otherwiseOn = devicesOf(answered).filter((id) => !devices.includes(id));

    const several = brief.devices.length > 1;
    const labels = someLeft ? having.map(({ lane, part }) => placeOf(lane, part)) : partsInWords(having.map(({ lane }) => lane));
    const pieces = having
      .map(({ part, answer, stopped, elsewhere }, index) => {
        const how = elsewhere ? "not asked there, as its agent read the instructions" : answer.status !== "not checked" ? answer.status : stopped === undefined ? "not checked" : `not checked, for that part of the test ended early: ${clip(stopped, 200)}`;
        return { first: !elsewhere && answer.status === status, head: `${capital(labels[index]!)}: ${sentence(how)}${left[index] === "" ? "" : ` Not done ${several ? "there " : ""}${left[index]}.`}`, note: closed(plainly(retold(part, answer.note))) };
      })
      .sort((one, other) => Number(other.first) - Number(one.first));
    const room = fairly(pieces.map(({ note }) => note.length), NOTE_MOST - pieces.reduce((all, { head }) => all + head.length + 2, 0));
    const note = ownWordsOnly(pieces.map(({ head, note: words }, index) => (words === "" ? head : `${head} ${sentence(clip(words, room[index]!))}`)).join(" "));
    // The run's own sentence stands of the whole where it is all that keeps the whole from an answer.
    const untold = said("could not tell");
    const own = status === "could not tell" && untold.length > 0 && said("not checked").length === 0 ? [OWN_DOING, AT_ODDS].find((words) => untold.every(({ answer }) => answer.note.endsWith(words))) : undefined;
    return told({ ...check, status, note: own === undefined ? note : `${note} ${own}`, findings: linked, ...(devices.length > 0 ? { devices } : {}), ...(otherwiseOn.length > 0 ? { otherwiseOn } : {}) });
  };

  const devices = brief.devices.map((device) => ({ ...device, sessions: outcomes.flatMap((outcome, part) => (outcome.devices.find((one) => one.id === device.id)?.sessions ?? []).map((session) => sessionIn(part, session))) }));
  const steps: Step[] = [];
  for (const [part, outcome] of outcomes.entries())
    for (const [at, step] of outcome.steps.entries()) {
      const input = step.tool === "recheck_finding" && typeof (step.input as { finding_id?: unknown } | null)?.finding_id === "number" ? { ...(step.input as object), finding_id: renumbered[part]!.get((step.input as { finding_id: number }).finding_id) ?? (step.input as { finding_id: number }).finding_id } : step.input;
      steps[numbers[part]![at]! - 1] = { ...step, input, summary: step.tool.endsWith("_finding") ? retold(part, step.summary) : step.summary, browser: part + 1 };
    }

  const checks = brief.checks.map(mergedCheck);
  const untried = [
    ...cookiesSaid(brief, parts),
    ...[...leftOut].map(([place, items]) => `Not looked at ${place}: ${[...items].join(", ")}. That is how the agent there read the instructions: as asking for ${items.size === 1 ? "it" : "them"} elsewhere alone.`),
    ...endedInTime(parts, names),
  ];
  const environments = outcomes.flatMap(({ environment }) => environment ?? []);
  const environment = Object.fromEntries(Object.entries(environments[0] ?? {}).filter(([key, value]) => environments.every((one) => one[key as keyof typeof one] === value)));
  const stopped = whyStopped(parts, names);
  const reachCutShort = outcomes.flatMap((outcome, part) => (outcome.reachCutShort === undefined ? [] : [`${sentence(outcome.reachCutShort)} (${capital(names[part]!)}.)`])).join(" ");
  const summary = closingWords(parts, names, retold);
  const counted = {
    siteRefused: sum((one) => one.siteRefused),
    stoppedOfThePage: sum((one) => one.stoppedOfThePage),
    dialogs: sum((one) => one.dialogs),
    removedFeatureErrors: sum((one) => one.removedFeatureErrors),
    lookups: sum((one) => one.lookups),
    lookupsHeld: sum((one) => one.lookupsHeld),
  };
  const lookupWays = outcomes.flatMap((one) => one.lookupWays ?? []);
  const first = outcomes[0]!;
  return {
    instructions: first.instructions,
    brief,
    checks,
    findings,
    ...(summary === undefined ? {} : { summary }),
    ...(stopped === undefined ? {} : { stopped }),
    turns: sum((one) => one.turns),
    sessions: sum((one) => one.sessions),
    browsers: parts.length,
    devices,
    steps,
    refused: outcomes.flatMap((outcome, part) => outcome.refused.map((one) => ({ ...one, step: stepIn(part, one.step) }))),
    refusedNotListed: sum((one) => one.refusedNotListed),
    refusedNotListedMay: sum((one) => one.refusedNotListedMay),
    declined: outcomes.flatMap((outcome, part) => outcome.declined.map((one) => ({ ...one, step: stepIn(part, one.step) }))),
    ...Object.fromEntries(Object.entries(counted).filter(([, count]) => count > 0)),
    ...(lookupWays.length > 0 ? { lookupWays } : {}),
    ...(reachCutShort === "" ? {} : { reachCutShort }),
    ...(outcomes.some((one) => one.sharedSessions) ? { sharedSessions: true as const } : {}),
    ...(untried.length > 0 ? { untried } : {}),
    ...(Object.keys(environment).length > 0 ? { environment } : {}),
    startedAt: first.startedAt,
    durationMs: Math.max(...outcomes.map((one) => one.durationMs)),
    briefMs: first.briefMs,
    startPath: first.startPath,
  };
}

const ANSWERING: Record<CookieAnswer["answer"], string> = { accept: "Accepting the cookie notice", reject: "Refusing the cookie notice", manage: "Choosing in the settings of the cookie notice" };

/**
 * What there is to say of the answers to a cookie notice, a sentence or two each: which were read as asked for on one kind
 * of device alone, and which are not known to have been tried. A notice is answered once from a clean start in each
 * browser session, so this goes by the parts, their devices and their answers: two sessions of one part are no sign that
 * another part's answer was tried. A device that no part looked at anything on is not spoken of here: that is said by itself.
 */
function cookiesSaid(brief: Brief, parts: readonly Carried[]): string[] {
  const named = [...new Set(brief.cookies?.map((one) => one.answer))];
  const several = brief.devices.length > 1;
  const wantedOn = (device: Device): CookieAnswer["answer"][] => answersOn(brief, device).flatMap(([one]) => one?.answer ?? []);
  const asRead = named.flatMap((answer) => {
    const [on, off] = [true, false].map((given) => brief.devices.filter((device) => wantedOn(device).includes(answer) === given));
    return off!.length === 0 || on!.length === 0 ? [] : [`${ANSWERING[answer]} was read as asked for on a ${on![0]!.kind} alone, so no browser was set aside for it on ${off!.map(deviceWords).join(" or ")}.`];
  });
  const gaps = brief.devices.flatMap((device) => {
    const where = several ? `on ${deviceWords(device)}, ` : "";
    const wanted = wantedOn(device);
    const had = parts.flatMap(({ lane, outcome }) => {
      const answers = wanted.filter((answer) => lane.brief.cookies?.some((one) => one.answer === answer));
      const sessions = outcome.devices.find((one) => one.id === device.id)?.sessions.length;
      return sessions === undefined || answers.length === 0 ? [] : [{ answers, sessions }];
    });
    if (had.every(({ sessions }) => sessions === 0)) return [];
    const tried = new Set(had.flatMap(({ answers, sessions }) => (sessions >= answers.length ? answers : [])));
    const missed = new Set<string>();
    for (const { answers, sessions } of had) {
      const left = answers.filter((answer) => !tried.has(answer)).map((answer) => `to ${COOKIE_WORDS[answer]}`);
      if (left.length === 0) continue;
      if (sessions === 0) for (const one of left) missed.add(`${where}not ${one}`);
      else missed.add(`${where}${sessions} browser session${sessions === 1 ? "" : "s"} ${left.join(" and ")}`);
    }
    return [...missed];
  });
  if (gaps.length === 0) return asRead;
  return [...asRead, `The instructions name ${named.length} ways to answer a cookie notice (${named.map((answer) => COOKIE_WORDS[answer]).join("; ")}). Not each is known to have been tried from a clean start: ${gaps.join("; ")}.`];
}

/** Which parts were told to end before all of their items had an answer, in a sentence or two. None where there are none. */
function endedInTime(parts: readonly Carried[], names: readonly string[]): string[] {
  const short = parts.flatMap(({ near, outcome }, part) => (near !== undefined && outcome.checks.some((check) => check.status === "could not tell" || check.status === "not checked") ? [{ near, name: names[part]! }] : []));
  if (short.length === 0) return [];
  const limits = [...new Set(short.map(({ near }) => near))];
  return [`The ${limits.length === 1 ? "limit" : "limits"} on ${limits.join(" and ")} ${limits.length === 1 ? "was" : "were"} near before all of the test was done. ${short.length === 1 ? "This part was" : "These parts were"} asked to end there, with what ${short.length === 1 ? "it" : "they"} had seen: ${short.map(({ name }) => name).join("; ")}.`];
}

/**
 * Why the test ended early, where a part of it did: that part's own words first, as whoever reads them knows them, then
 * which part it was. Said once where the same ended them all. What a safeguard stopped comes before anything else.
 */
function whyStopped(parts: readonly Carried[], names: readonly string[]): string | undefined {
  // Two that differ only in brackets (how much was spent by then, what the safeguard saw) are the same.
  const reasons = new Map<string, { words: string; of: string[] }>();
  for (const [part, { outcome }] of parts.entries()) {
    if (outcome.stopped === undefined) continue;
    const key = outcome.stopped.replace(/\([^()]*\)/g, "").replace(/\s+/g, " ").replace(/[ .]+$/, "");
    const known = reasons.get(key);
    // The fuller of two is kept.
    if (known) reasons.set(key, { words: outcome.stopped.length > known.words.length && !known.words.includes("(") ? outcome.stopped : known.words, of: [...known.of, names[part]!] });
    else reasons.set(key, { words: outcome.stopped, of: [names[part]!] });
  }
  const safeguard = parts.map(({ outcome }) => outcome.safeguards?.stop?.words).find((words) => words !== undefined);
  const [first, ...others] = [...reasons.values()].sort((one, other) => (safeguard === undefined ? 0 : Number(other.words.startsWith(safeguard)) - Number(one.words.startsWith(safeguard))));
  if (first === undefined) return undefined;
  if (first.of.length === parts.length) return first.words;
  const finished = parts.filter(({ outcome }) => outcome.stopped === undefined).length;
  return [
    sentence(first.words),
    `${first.of.length === 1 ? "This was the part" : "These were the parts"} of the test ${first.of.join("; ")}.`,
    ...others.map(({ words, of }) => `The part${of.length === 1 ? "" : "s"} ${of.join("; ")} ended early as well: ${sentence(clip(words, 300))}`),
    ...(finished > 0 ? [`The other ${finished === 1 ? "part" : `${finished} parts`} finished.`] : []),
  ].join(" ");
}

/** The closing words of the parts, each named by what it covered. Undefined where none has any. */
function closingWords(parts: readonly Carried[], names: readonly string[], retold: (part: number, words: string) => string): string | undefined {
  const given = parts.map(({ outcome }, part) => (outcome.summary === undefined ? undefined : closed(retold(part, outcome.summary))));
  if (given.every((words) => words === undefined)) return undefined;
  const heads = names.map((name) => `${capital(name)}: `);
  const texts = given.map((words) => words ?? "no closing words, for that part did not finish.");
  const room = fairly(texts.map((words) => words.length), SUMMARY_MOST - heads.reduce((all, head) => all + head.length + 3, 0));
  return ownWordsOnly(texts.map((words, part) => `${heads[part]}${clip(words, room[part]!)}`).join("\n\n"));
}

/** What the agent of one part is told of the parts, in its first message, after the instructions as they were given. */
export function laneWords(lanes: readonly Lane[], part: number): string {
  const names = partsInWords(lanes);
  /** Parts of one device with one answer are told apart by their items already. */
  const byItems = (index: number): boolean => names[index]!.endsWith(`for ${lanes[index]!.brief.checks.map((check) => check.id).join(", ")}`);
  const others = lanes.flatMap(({ brief }, index) => (index === part ? [] : [`- ${names[index]}${byItems(index) ? "" : `: ${brief.checks.map((check) => check.id).join(", ")}`}`]));
  return [
    `This test is shared out among ${lanes.length} testers who work at the same time, each in a browser of its own. You are one of them. The instructions above are for the whole test. Your part of it is this: ${names[part]}. Carry out the items listed below, and nothing else.`,
    "The others carry out the rest:",
    ...others,
    "Do not do their part, and do not write that it was not done: what they record is put together with what you record. A problem you come upon that belongs to an item of theirs is still yours to record, with that item's id. Say what you saw, never what another part may show. Every limit in the instructions holds for you as well.",
    `An item can ask for something on a device, or after an answer to a cookie notice, that is in another part alone. Answer it could_not_tell with not_asked_here set to true, and say so in its note. Only an item that says so in so many plain words is one ("On mobile, the menu opens.", "The basket works with cookies refused."): any other is yours as well. Never use that for something you could have looked at and did not.`,
    "What the test may cost and how long it may take is shared by all of you, and can run out while you are at work. So give an item its answer with update_checklist as soon as you have it, in the same reply as your next step. When you are told to end, end.",
    "Findings are numbered across all parts, so your numbers may have gaps. Fresh sessions are few, and shared: open one only for what your part calls for, or to look again at a finding of yours.",
  ].join("\n");
}

/** How long after one part the next one opens its browser: several at once would reach the website as one burst. */
const APART_MS = 1_500;

/** What a part of the test tells the run's one live log: its steps by the numbers they have in the whole test, each with the browser it was taken in. The test begins once and ends once, for all of them. */
class PartLog extends LiveLog {
  constructor(private readonly log: LiveLog, private readonly told: (event: LiveEvent) => LiveEvent | undefined) {
    super(log.dir);
  }
  override emit(event: LiveEvent): boolean {
    const told = this.told(event);
    return told !== undefined && this.log.emit(told);
  }
  override frame(picture: Buffer | undefined): string | undefined {
    return this.log.frame(picture);
  }
  override unframe(name: string): void {
    this.log.unframe(name);
  }
  override withhold(values: readonly string[]): void {
    this.log.withhold(values);
  }
}

/**
 * How many fresh sessions each part has to itself, and how many are left for any of them to look again: together with the
 * browsers the parts begin in never more than a test may open. What the parts' own devices, answers and checks call for
 * comes first, dealt out in turn where there are not enough.
 */
export function freshOf(lanes: readonly Lane[], given?: number): { own: number[]; common: number } {
  const wanted = lanes.map(({ brief }) => calledFor(brief));
  let left = given ?? Math.max(0, Math.min(MOST_FRESH + wanted.reduce((sum, one) => sum + one, 0), MOST_FRESH_EVER - (lanes.length - 1)));
  const own = lanes.map(() => 0);
  for (let dealing = true; dealing; ) {
    dealing = false;
    for (const [index, want] of wanted.entries())
      if (left > 0 && own[index]! < want) {
        own[index]! += 1;
        left -= 1;
        dealing = true;
      }
  }
  return { own, common: left };
}

/** Room for this many more turns of each part still going is left when they are told to end: for the one it may be in the middle of, one for its last answers, and one to spare. */
const LAST_TURNS = 3;
/** The last answers of a part are many at once: about so many tokens more than a step has, and so many minutes. Of a short test's time never more than a tenth. */
const LAST_ANSWERS = 2_000;
const LAST_MINUTES = 1;

/** One call of a part's conversation: how long the conversation was with its answer, and what it cost. */
export type Called = { tokens: number; usd: number };
/** What the last turns of a part take, all together. `dearerUsd`: how much dearer its last call could be than one now, as the conversation grows until then. */
export type Ahead = { tokens: number; usd: number; dearerUsd: number; minutes: number };

/** What the last turns of a part will take, going by its calls so far: two at least. `written` and `answered`: the price of so many tokens as new words of a conversation, and as an answer. Pure. */
export function aheadOf(calls: readonly Called[], minutesEach: number, written: (tokens: number) => number, answered: (tokens: number) => number): Ahead {
  // The first call writes to the cache all that the later ones read there: it says nothing of what a turn costs.
  const last = calls.slice(1).slice(-LAST_TURNS);
  const now = calls.at(-1)!.tokens;
  const grows = Math.max(0, now - calls.at(-1 - last.length)!.tokens) / last.length;
  return {
    tokens: LAST_TURNS * now + grows * ((LAST_TURNS * (LAST_TURNS + 1)) / 2),
    usd: (LAST_TURNS * last.reduce((sum, one) => sum + one.usd, 0)) / last.length + answered(LAST_ANSWERS),
    dearerUsd: written(LAST_TURNS * grows),
    minutes: LAST_TURNS * minutesEach,
  };
}

/**
 * Which limit of the run is so near that the parts still going have to end now. An agent may keep its answers for the
 * end: one that is stopped at a limit then leaves none, whatever it has seen. Pure.
 */
export function nearing(left: { usd: number; tokens: number; minutes: number; dearest: number }, going: readonly Ahead[], maxMinutes: number): Limit | undefined {
  const all = (of: (ahead: Ahead) => number): number => going.reduce((sum, one) => sum + of(one), 0);
  const most = (of: (ahead: Ahead) => number): number => Math.max(0, ...going.map(of));
  if (left.tokens <= all((one) => one.tokens)) return "tokens";
  // The last of their calls, too, is only let through with room for the dearest answer it could get.
  if (left.usd <= left.dearest + most((one) => one.dearerUsd) + all((one) => one.usd)) return "cost";
  // They work at the same time: the slowest of them counts.
  if (left.minutes <= Math.max(most((one) => one.minutes), Math.min(LAST_MINUTES, maxMinutes / 10))) return "time";
  return undefined;
}

/** What the agent of a part is told then. Nothing in it may read as leave to answer for what was not looked at. */
function lastCall(near: Limit): string {
  const why = { turns: "few turns are left", cost: "what the whole test may cost is nearly used up", tokens: "what the whole test may take of tokens is nearly used up", time: "the time of the whole test is nearly up" }[near];
  return `This part of the test has to end now: ${why}. Look at nothing more. In your next reply give every item of yours its answer with update_checklist: for one you have looked at, what you saw; for one you have not, could_not_tell, with a note that you did not get to it. What you expect of an item is no answer. Record with report_finding any problem you have seen and not recorded yet. Then call finish in that same reply.`;
}

/** Carries out a test in several browsers at the same time, one for each part, and gives back one outcome. */
export async function runTeam(options: AgentOptions, begun: Begun, lanes: readonly Lane[]): Promise<AgentOutcome> {
  const { live, budget } = options;
  const began = Date.now();
  const safeguards = Safeguards.of(options.manifest);
  // What one part learns of a secret, every part is told of: its pictures so far are let go too, and the log withholds it.
  const toldOfSecrets: ((values: string[]) => void)[] = [];
  const held = new Held((values) => {
    for (const learned of toldOfSecrets) learned(values);
  });
  const fresh = freshOf(lanes, options.maxFresh);
  const parts = lanes.map(() => ({ ended: false, freshOpened: 0, numbers: [] as number[], outcome: undefined as AgentOutcome | undefined, error: undefined as unknown, failed: false, began: 0, calls: [] as Called[], near: undefined as Limit | undefined }));
  let findings = 0;
  let steps = 0;
  /** The number a part's step has in the whole test: given as it is first told of, so that the log's own order is that of the numbers. */
  const numbered = (part: number, step: number): number => {
    const { numbers } = parts[part]!;
    while (numbers.length < step) numbers.push((steps += 1));
    return step <= 0 ? step : numbers[step - 1]!;
  };
  const begunInLog = { stage: false, scenario: false };
  const told = (part: number) => (event: LiveEvent): LiveEvent | undefined => {
    if (event.kind === "step") return { ...event, step: numbered(part, event.step), browser: part + 1 };
    if ((event.kind !== "stage" && event.kind !== "scenario") || event.state !== "started" || begunInLog[event.kind]) return undefined;
    begunInLog[event.kind] = true;
    return event;
  };
  const freshFor = (part: number): number => {
    const taken = parts.reduce((sum, one, index) => sum + Math.max(0, one.freshOpened - fresh.own[index]!), 0);
    return Math.max(parts[part]!.freshOpened, fresh.own[part]!) + Math.max(0, fresh.common - taken);
  };
  /** What the last turns of each part still going will take. One that has not taken two yet is counted as the others are on average. */
  const ahead = (model: string): Ahead[] => {
    const going = parts.filter(({ ended }) => !ended);
    const known = going.flatMap(({ calls, began: since }) =>
      calls.length < 2 ? [] : [aheadOf(calls, (Date.now() - since) / 60_000 / calls.length, (tokens) => budget.billOf({ input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: tokens }, model), (tokens) => budget.billOf({ input_tokens: 0, output_tokens: tokens }, model))],
    );
    const usual = (of: (one: Ahead) => number): number => known.reduce((sum, one) => sum + of(one), 0) / Math.max(1, known.length);
    return [...known, ...going.slice(known.length).map(() => ({ tokens: usual((one) => one.tokens), usd: usual((one) => one.usd), dearerUsd: usual((one) => one.dearerUsd), minutes: usual((one) => one.minutes) }))];
  };

  const carry = async (lane: Lane, part: number): Promise<void> => {
    const own = parts[part]!;
    try {
      await new Promise((resolve) => setTimeout(resolve, part * APART_MS));
      // What ended the whole run before this part began: no browser is opened for it.
      if (safeguards?.stop) {
        own.outcome = begun.notBegun(safeguards.stop.words, lane.brief);
        return;
      }
      own.began = Date.now();
      const share: Share = {
        words: laneWords(lanes, part),
        safeguards,
        held: (learned) => {
          toldOfSecrets.push(learned);
          return held;
        },
        // What the pictures may take of memory is shared as well.
        views: new Views(Math.floor(MOST_BYTES / lanes.length)),
        asksAnother: (check) => asksAnother(check, lane, lanes),
        isItem: (id) => begun.brief.checks.some((check) => check.id === id),
        nextFinding: () => (findings += 1),
        hasToEnd: ({ usage, model }, turnsLeft) => {
          own.calls.push({ tokens: usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + usage.output_tokens, usd: budget.billOf(usage, model) });
          if (own.near !== undefined) return undefined;
          own.near = turnsLeft <= LAST_TURNS ? "turns" : nearing(budget.left(), ahead(model), budget.limits.maxMinutes);
          return own.near && lastCall(own.near);
        },
        mostFresh: () => freshFor(part),
        opensFresh: () => void (own.freshOpened += 1),
        stepped: (step) => void numbered(part, step),
        began: (outcome) => void (own.outcome = outcome),
      };
      own.outcome = await carryOut({ ...options, ...(live ? { live: new PartLog(live, told(part)) } : {}) }, { ...begun, brief: lane.brief }, share);
    } catch (error) {
      // One part that fails ends no other. What it had recorded until then is kept, and why it ended is said.
      own.failed = true;
      own.error = error;
      own.outcome ??= begun.notBegun("", lane.brief);
      own.outcome.stopped = `This part of the test failed. ${keptWords(plain(wordsOf(error)))}`;
    } finally {
      own.ended = true;
    }
  };
  await Promise.all(lanes.map(carry));

  const merged = mergeOutcomes(
    begun.brief,
    lanes.map((lane, part) => {
      const { outcome } = parts[part]!;
      numbered(part, outcome!.steps.length);
      return { lane, outcome: outcome!, numbers: parts[part]!.numbers, near: parts[part]!.near };
    }),
  );
  // A part may have ended before another learned of a secret: all that any of them wrote goes once more through all that is known by now.
  const { checks, findings: found, steps: taken, declined, refused, summary, stopped, reachCutShort, untried } = merged;
  const clean = scrubbed({ checks, findings: found, steps: taken, declined, refused, ...(summary === undefined ? {} : { summary }), ...(stopped === undefined ? {} : { stopped }), ...(reachCutShort === undefined ? {} : { reachCutShort }), ...(untried === undefined ? {} : { untried }) }, (words) => held.scrub(plain(words)));
  const outcome: AgentOutcome = { ...merged, ...clean, ...(safeguards ? { safeguards: recordOf(safeguards.record) } : {}) };
  if (begunInLog.scenario) live?.emit({ kind: "scenario", state: "ended", scenario: "agent", attempt: "first", verdict: outcome.stopped === undefined ? "unverified" : "blocked", reason: (outcome.stopped ?? outcome.summary ?? "").slice(0, 300) });
  if (begunInLog.stage) live?.emit({ kind: "stage", stage: "execute", state: "ended", seconds: (Date.now() - began) / 1000 });
  // Where every part failed the run fails, as it does with one browser (bad credentials for the model, for one).
  if (parts.every((one) => one.failed)) throw parts[0]!.error;
  return outcome;
}

/** The safeguards' record without the step they stopped the run at: it counts the steps of one part, and nothing says which. */
function recordOf(record: RunSafeguards): RunSafeguards {
  if (record.stop === undefined) return record;
  const { step: _step, ...stop } = record.stop as RunSafeguards["stop"] & { step?: number };
  return { ...record, stop: stop as NonNullable<RunSafeguards["stop"]> };
}
