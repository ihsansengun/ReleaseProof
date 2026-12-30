// One test, several browsers at the same time. The test is shared out into parts (`lanesOf`), each with a browser and an
// agent of its own (`carryOut` in core.ts), and what they record becomes one outcome (`mergeOutcomes`), of the form a
// test with one browser has.
//
// The parts work under the run's one set of limits: one budget, one set of safeguards with one pace toward the website,
// and one memory of the secrets that any of them reads. What they share is the money, the tokens and the time. Each part's
// conversation may be as long as any test's. What a part may do is what any test may do, no more. A part that
// ends early ends no other. And no answer becomes surer by being put together: a check holds only where every part that
// was asked it saw it hold, and what one device showed is never said of another.
import { Budget, BudgetExceeded } from "../budget.ts";
import { supportsFallbacks } from "../routing.ts";
import { Safeguards, type RunSafeguards } from "../execute/safeguards.ts";
import { LiveLog, type LiveEvent } from "../live.ts";
import type { Step } from "../schema.ts";
import { answersOn, askedAfter, askedOn, casesOn, type Brief, type CookieAnswer } from "./brief.ts";
import { Held, keptWords, plain } from "./browser.ts";
import { Cases, joinedRules, type Rule } from "./cases.ts";
import { AT_ODDS, calledFor, carryOut, COOKIE_WORDS, endedWords, FOUND_THERE, MOST_FRESH, MOST_FRESH_EVER, NOT_SEEN, notSeenOn, OWN_DOING, ownWordsOnly, runsOwnIn, scrubbed, SEEN_ELSEWHERE, untriedHolds, wordsOf, type AgentOptions, type AgentOutcome, type Begun, type Check, type Finding, type Share } from "./core.ts";
import { deviceWords, type Device } from "./device.ts";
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

/** What is asked for on one device after one answer to a cookie notice, or with none: what one browser can do from one clean start. */
type Case = { answers: CookieAnswer[]; verify: Brief["checks"]; looks: Brief["checks"] };

/** The cases of one device, by where each check is asked for. None where nothing is asked for there. */
function casesOf(brief: Brief, device: Device): Case[] {
  const asked = brief.checks.flatMap((check) => {
    const after = askedAfter(check, brief.cookies, device.id);
    return after.length === 0 ? [] : [{ check, after }];
  });
  const saidOf = (answers: readonly unknown[]): CookieAnswer[] => (brief.cookies ?? []).filter((one) => answers.includes(one.answer) && answersOn([one], device.id).length > 0);
  // With nothing to confirm here, the looks for problems are the whole of it, whatever the answers.
  if (asked.every(({ check }) => check.kind === "report")) return asked.length === 0 ? [] : [{ answers: saidOf(asked.flatMap(({ after }) => after)), verify: [], looks: asked.map(({ check }) => check) }];
  return casesOn(brief, device.id)
    .map((answer) => ({
      answers: saidOf([answer]),
      verify: asked.flatMap(({ check, after }) => (check.kind === "verify" && after.includes(answer) ? [check] : [])),
      // A look for problems is done once on each device: after the first answer it is asked for after.
      looks: asked.flatMap(({ check, after }) => (check.kind === "report" && after[0] === answer ? [check] : [])),
    }))
    .filter(({ verify, looks }) => verify.length + looks.length > 0);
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
 * device, and on each device each answer to a cookie notice, wherever anything is asked for after it. A part is given a
 * check only for the cases it is asked for in, and each of those is one part's. More browsers than that share the checks
 * of one case, and where there are fewer, one takes several devices or answers. A look for any problem is never cut up, for
 * no part of it is the whole: it goes to one browser on each device. Where the instructions ask for a clean browser for
 * each check, one check is enough for a browser. One part, with the brief as it was read, where there is nothing to gain:
 * only a device or a cookie answer that nothing is asked for on or after is no part's. Pure.
 */
export function lanesOf(brief: Brief, most: number): Lane[] {
  const laneOf = (devices: Device[], cases: readonly Case[], asked: Brief["checks"] = cases.flatMap(({ verify, looks }) => [...verify, ...looks])): Lane => {
    const answers = new Set(cases.flatMap((one) => one.answers));
    const cookies = (brief.cookies ?? []).filter((one) => answers.has(one));
    const checks = brief.checks.filter((check) => asked.includes(check));
    const part: Brief = { ...brief, devices, cookies, checks };
    // Whichever of these a part does not have is absent, as in a brief that says nothing of it.
    if (cookies.length === 0) delete part.cookies;
    if (checks.length < 2) delete part.cleanEach;
    delete part.checksLeftOut;
    delete part.devicesLeftOut;
    delete part.placesDropped;
    return { brief: part };
  };
  const whole: Lane[] = [{ brief }];
  if (most <= 1 || brief.checks.length === 0) return whole;
  const onEach = brief.devices.map((device) => ({ device, cases: casesOf(brief, device) })).filter(({ cases }) => cases.length > 0);

  let lanes: Lane[];
  if (most <= onEach.length) lanes = runsOf(onEach, most).map((some) => laneOf(some.map(({ device }) => device), some.flatMap(({ cases }) => cases)));
  else {
    /** How many browsers one case can use, and how much work it is. */
    const useful = ({ verify, looks }: Case): number => Math.max(1, (looks.length > 0 ? 1 : 0) + (brief.cleanEach ? verify.length : Math.floor(verify.length / LEAST_CHECKS)));
    const work = ({ verify, looks }: Case): number => verify.length + looks.length * REPORT_WEIGHT;
    const sum = (cases: readonly Case[], of: (one: Case) => number): number => cases.reduce((all, one) => all + of(one), 0);
    const browsers = dealt(onEach.map(({ cases }) => sum(cases, work)), onEach.map(({ cases }) => sum(cases, useful)), most);
    lanes = onEach.flatMap(({ device, cases }, index) => {
      const count = browsers[index]!;
      if (count <= cases.length) return runsOf(cases, count).map((some) => laneOf([device], some));
      const each = dealt(cases.map(work), cases.map(useful), count);
      return cases.flatMap((one, at) => sharesOf(one.verify, one.looks, each[at]!).map((checks) => laneOf([device], [one], checks)));
    });
  }
  if (lanes.length > 1) return lanes;
  // One browser has the test as it was read, but for what nothing is asked for on or after: it would begin on such a device, or give such an answer.
  const devices = onEach.map(({ device }) => device);
  const cookies = brief.cookies?.filter((one) => devices.some(({ id }) => answersOn([one], id).length > 0 && casesOn(brief, id).includes(one.answer))) ?? [];
  if (devices.length === brief.devices.length && cookies.length === (brief.cookies?.length ?? 0)) return whole;
  const { cookies: _all, ...rest } = brief;
  return [{ brief: { ...rest, devices, ...(cookies.length > 0 ? { cookies } : {}) } }];
}

/**
 * What the one browser of a test recorded, as of the whole test. What it was not given (`lanesOf`) is as much part of what
 * was read: the report names the device, and the cookie answer, and says why nothing was looked at there.
 */
export function ofTheWhole(brief: Brief, lane: Lane, outcome: AgentOutcome): AgentOutcome {
  if (lane.brief === brief) return outcome;
  const notGiven = lane.brief.devices.some(({ id }) => answersOn(lane.brief.cookies, id).length < answersOn(brief.cookies, id).length);
  const untried = notGiven ? cookiesSaid(brief, [{ lane, outcome }]) : [];
  return { ...outcome, brief, devices: brief.devices.map((device) => outcome.devices.find((one) => one.id === device.id) ?? { ...device, sessions: [] }), ...(untried.length > 0 ? { untried } : {}) };
}

/** What a part is told to do with a cookie notice, for each answer. No code checks how one was answered, so nothing below says more than that a part was told to. */
const TOLD_TO: Record<CookieAnswer["answer"], string> = { accept: "to accept cookies", reject: "to refuse cookies", manage: "to choose in the notice's settings" };
/** The same answers, each as a thing that is tried. */
const TRYING: Record<CookieAnswer["answer"], string> = { accept: "accepting cookies", reject: "refusing cookies", manage: "choosing in the notice's settings" };
const capital = (words: string): string => `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;
const sentence = (words: string): string => (/[.!?]["')\]]*$/.test(words) ? words : `${words}.`);
const clip = (words: string, most: number): string => (words.length > most ? `${words.slice(0, Math.max(0, most))}…` : words);

const listed = (words: readonly string[], last = "and"): string => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} ${last} ${words.at(-1)}`);

const onDevices = (devices: readonly Device[]): string => `on ${devices.map(deviceWords).join(" and ")}`;
const devicesInWords = ({ brief }: Lane): string => onDevices(brief.devices);
const toldTo = (answers: readonly CookieAnswer["answer"][]): string => (answers.length === 0 ? "" : `told ${listed(answers.map((answer) => TOLD_TO[answer]))}${answers.length > 1 ? " in turn" : ""}`);
const cookiesInWords = ({ brief }: Lane): string => toldTo([...new Set(brief.cookies?.map((one) => one.answer))]);

/** What is said of each of some devices, once for those of which the same is said. */
function saidOfEach(devices: readonly Device[], said: (device: Device) => string): { words: string; on: Device[] }[] {
  const each = new Map<string, Device[]>();
  for (const device of devices) each.set(said(device), [...(each.get(said(device)) ?? []), device]);
  return [...each].map(([words, on]) => ({ words, on }));
}

/** The answers to a cookie notice that a part has to give on one of its devices, and in how many browser sessions it looked at the website there. A notice is answered once in each: with fewer of them than answers, which were given is not known. */
const answersIn = ({ brief }: Lane, device: string): CookieAnswer["answer"][] => casesOn(brief, device).filter((answer) => answer !== undefined);
const sessionsOn = ({ devices }: Pick<AgentOutcome, "devices">, device: string): number | undefined => devices.find((one) => one.id === device)?.sessions.length;

/**
 * The devices of a part, and what it was told to do with a cookie notice there: of each apart, where it is not the same.
 * One that it was told nothing for comes last, or what was said of another would read as said of both.
 */
const devicesAndCookies = (lane: Lane): string =>
  saidOfEach(lane.brief.devices, ({ id }) => toldTo(answersIn(lane, id)))
    .sort((one, other) => Number(one.words === "") - Number(other.words === ""))
    .map(({ words, on }) => [onDevices(on), words].filter(Boolean).join(", "))
    .join(", and ");

/** What a part has of its devices and its answers to a cookie notice for one check: those the check is asked for on and after. */
function forCheck({ askedOnly }: Brief["checks"][number], { brief }: Lane): Lane {
  const devices = brief.devices.filter(({ id }) => askedAfter({ askedOnly }, brief.cookies, id).length > 0);
  const after = devices.flatMap(({ id }) => askedAfter({ askedOnly }, brief.cookies, id));
  return { brief: { ...brief, devices, ...(brief.cookies ? { cookies: brief.cookies.filter((one) => after.includes(one.answer)) } : {}) } };
}

/** Which of the answers to a cookie notice that a check is asked for after were given to no part with it, on the devices of one of the parts that have it (`having`): said of those devices apart where it is not the same. "" where there are none. */
function notGivenWith(check: Brief["checks"][number], whole: Brief, { brief: { devices } }: Lane, having: readonly Lane[]): string {
  const left = saidOfEach(devices, ({ id }) => {
    const given = having.flatMap((lane) => (lane.brief.devices.some((one) => one.id === id) ? askedAfter(check, lane.brief.cookies, id) : []));
    return listed(askedAfter(check, whole.cookies, id).flatMap((answer) => (answer === undefined || given.includes(answer) ? [] : [TOLD_TO[answer]])), "or");
  });
  return left.map(({ words, on }) => (words === "" ? "" : ` No browser ${on.length < devices.length ? `${onDevices(on)} ` : whole.devices.length > 1 ? "there " : ""}was told ${words} for this.`)).join("");
}

/** What tells each of some parts from the others, in words that follow "the part": its devices, what it was told to do with a cookie notice, and its items where those are alike. */
function partsInWords(lanes: readonly Lane[]): string[] {
  const devices = lanes.map(devicesInWords);
  const cookies = lanes.map(cookiesInWords);
  const several = (words: readonly string[]): boolean => new Set(words).size > 1;
  const told = several(devices) ? (several(cookies) ? lanes.map(devicesAndCookies) : devices) : several(cookies) ? cookies : lanes.map(() => "");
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

/** The longest that the agents' words in a check's note may be together, and the longest closing words. */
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

  // The steps as they were taken, one after another, and each number a part gave one as the whole test has it.
  const inTurn = parts.every(({ numbers, outcome }) => numbers !== undefined && numbers.length >= outcome.steps.length);
  const numbers = parts.map(({ numbers: given, outcome }, index) => (inTurn ? given! : outcome.steps.map((_step, at) => outcomes.slice(0, index).reduce((all, one) => all + one.steps.length, 0) + at + 1)));
  /** One past a part's last step was met after it: it stays with that part's last. */
  const stepIn = (part: number, step: number): number => (step <= 0 ? step : (numbers[part]![Math.min(step, outcomes[part]!.steps.length) - 1] ?? 0));
  const sessionIn = (part: number, session: number): number => outcomes.slice(0, part).reduce((all, one) => all + one.sessions, 0) + session;

  // The findings, as they were recorded, one after another. A part's own numbers lead to those of the whole.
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
    return { ...kept, seen: `${sentence(kept.seen)} (Also recorded ${others.map(({ part }) => `by the part ${names[part]}`).join("; ")}.)`, also: others.map(seenAs) };
  });

  const several = brief.devices.length > 1;
  /** Where a part looked: on what, and what it was told to do with a cookie notice. Not that, where it is not known to have tried each (`unsure`): on the only device of a test how often it was looked at tells it from the others. */
  const placeOf = (lane: Lane, part: number, unsure: boolean): string => {
    if (several) return unsure ? devicesInWords(lane) : devicesAndCookies(lane);
    const sessions = sessionsOn(outcomes[part]!, lane.brief.devices[0]!.id) ?? 0;
    return (!unsure ? cookiesInWords(lane) : sessions === 0 ? "" : `in ${sessions} browser session${sessions === 1 ? "" : "s"}`) || names[part]!;
  };
  /** What is said of a check on the devices of a part that is not known to have tried each answer to a cookie notice there (`unsure`): of each apart where it is not the same. "" for none. */
  const untriedWords = (check: Brief["checks"][number], { brief: { cookies, devices } }: Lane, unsure: readonly Device[]): string => {
    const each = saidOfEach(unsure, ({ id }) => {
      const after = askedAfter(check, cookies, id).flatMap((answer) => (answer === undefined ? [] : [TRYING[answer]]));
      return after.length === 0 ? "" : `${capital(listed(after))} ${after.length === 1 ? "is not" : `are not ${after.length === 2 ? "both" : "all"}`} known to have been tried`;
    });
    return each.map(({ words, on }) => (words === "" ? "" : ` ${words}${on.length < devices.length ? ` ${onDevices(on)}` : several ? " there" : ""}.`)).join("");
  };
  /** What a sentence of the run's own says of one part's answer, where it is not to be read as said of the whole. */
  const plainly = (note: string): string => note.replace(OWN_DOING, "(Its only finding there was put down to a request this run itself refused.)").replace(AT_ODDS, "(Its agent answered that it holds, and also recorded a problem against it.)").replace(SEEN_ELSEWHERE, "(Its answer named nothing seen on a device that this is asked for on.)").replace(FOUND_THERE, "(Its answer named no view of a device that this is asked for on: only a finding recorded for it was seen there.)").replace(NOT_SEEN, "(Its answer that it holds named nothing seen on $1.)");
  /** A part's note in two: its agent's words, and the sentence of the run's own that code put after them, "" where there is none. What has to be cut is cut from the first alone. */
  const inTwo = (part: number, note: string): { words: string; own: string } => {
    const own = runsOwnIn(note);
    return { words: retold(part, note.slice(0, note.length - own.length).trimEnd()), own };
  };
  const mergedCheck = (check: Brief["checks"][number]): Check => {
    const having = parts.flatMap(({ lane, outcome }, part) => {
      const answer = outcome.checks.find((one) => one.id === check.id);
      if (!answer) return [];
      const asked = forCheck(check, lane);
      const [seen, unseen] = [true, false].map((named) => asked.brief.devices.filter(({ id }) => (answer.devices?.includes(id) ?? false) === named)) as [Device[], Device[]];
      // It is said of what was looked at. Where nothing seen is named, of all that the part had for it: that says no more than it could.
      const some = answer.status !== "not checked" && seen.length > 0 && unseen.length > 0;
      const on = some ? forCheck(check, { brief: { ...lane.brief, devices: seen } }) : asked;
      const unsure = answer.status === "not checked" ? [] : on.brief.devices.filter(({ id }) => (sessionsOn(outcome, id) ?? 0) < answersIn(lane, id).length);
      return [{ part, lane: asked, on, unsure, unseen, some, half: NOT_SEEN.test(answer.note), answer, stopped: outcome.stopped }];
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
    // A look for any problem is given with one answer to a cookie notice alone (`lanesOf`): what it says is of the part that was told to give that one, and the others are named.
    const left = having.map(({ lane }) => notGivenWith(check, brief, lane, having.map((one) => one.lane)));
    const byPlace = left.some((words) => words !== "") || having.some(({ unsure }) => unsure.length > 0);
    if (having.length === 1 && !byPlace) {
      const { part, answer } = having[0]!;
      const { words, own } = inTwo(part, answer.note);
      return told({ ...answer, note: [clip(words, NOTE_MOST), own].filter(Boolean).join(" "), findings: linked });
    }
    const said = (status: Check["status"]) => having.filter(({ answer }) => answer.status === status);
    const status: Check["status"] = said("does not hold").length > 0 ? "does not hold" : said("holds").length === having.length ? "holds" : said("not checked").length === having.length ? "not checked" : "could not tell";
    const devicesOf = (some: typeof having): string[] => brief.devices.map((one) => one.id).filter((id) => some.some(({ answer }) => answer.devices?.includes(id)));
    // What fails on one device is said of that one, and the others beside it. What could not be told is said of all that were looked at.
    const answered = having.filter(({ answer }) => answer.status !== "not checked");
    const devices = devicesOf(status === "does not hold" ? said(status) : answered);
    const otherwiseOn = devicesOf(answered).filter((id) => !devices.includes(id));

    const labels = byPlace ? having.map(({ on, part, unsure }) => placeOf(on, part, unsure.length > 0)) : partsInWords(having.map(({ on }) => on));
    const pieces = having
      .map(({ part, answer, stopped, on, unsure, unseen, some, half }, index) => {
        // An answer that it holds, of some of its devices alone, is one all the same on those it was seen on.
        const how = some && half ? "holds" : answer.status !== "not checked" ? answer.status : stopped === undefined ? "not checked" : `not checked, for that part of the test ended early: ${clip(stopped, 200)}`;
        return { first: answer.status === status, head: `${capital(labels[index]!)}: ${sentence(how)}${left[index]}${untriedWords(check, on, unsure)}${some ? ` It is not said to be seen on ${unseen.map(deviceWords).join(" and ")}.` : ""}`, ...inTwo(part, answer.note), stated: some && half };
      })
      .sort((one, other) => Number(other.first) - Number(one.first));
    const room = fairly(pieces.map(({ words }) => words.length), NOTE_MOST - pieces.reduce((all, { head }) => all + head.length + 2, 0));
    const note = ownWordsOnly(pieces.map(({ head, words, own, stated }, index) => [head, words === "" ? "" : sentence(closed(clip(words, room[index]!))), stated ? "" : plainly(own)].filter(Boolean).join(" ")).join(" "));
    // The run's own sentence stands of the whole where it is all that keeps the whole from an answer.
    const untold = said("could not tell");
    const kept = status === "could not tell" && said("not checked").length === 0 ? [...new Set(untold.map(({ answer, half }) => (half ? notSeenOn(brief.devices.filter(({ id }) => untold.some(({ unseen }) => unseen.some((one) => one.id === id)))) : runsOwnIn(answer.note))))] : [];
    const own = kept.length === 1 ? kept[0]! : "";
    return told({ ...check, status, note: [note, own].filter(Boolean).join(" "), findings: linked, ...(devices.length > 0 ? { devices } : {}), ...(otherwiseOn.length > 0 ? { otherwiseOn } : {}) });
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
    ...endedInTime(parts, names),
  ];
  const environments = outcomes.flatMap(({ environment }) => environment ?? []);
  const environment = Object.fromEntries(Object.entries(environments[0] ?? {}).filter(([key, value]) => environments.every((one) => one[key as keyof typeof one] === value)));
  const stopped = whyStopped(parts, names);
  const reachCutShort = outcomes.flatMap((outcome, part) => (outcome.reachCutShort === undefined ? [] : [`${sentence(outcome.reachCutShort)} (This was the part ${names[part]}.)`])).join(" ");
  const casesCutShort = outcomes.flatMap((outcome, part) => (outcome.casesCutShort === undefined ? [] : [`${sentence(outcome.casesCutShort)} (This was the part ${names[part]}.)`])).join(" ");
  // What each part tried, with its findings and its steps by the numbers they have in the whole, the devices it had each item on, and what sets it apart. A part that never took a turn wrote nothing down.
  const tried = parts.map(({ lane, outcome }, part) => ({
    on: (checkId: string) => askedOn(lane.brief, checkId),
    part: cookiesInWords(lane) || names[part]!,
    rules: (outcome.rules ?? new Cases(lane.brief).ended("test ended")).map((rule): Rule => ({
      ...rule,
      ...(rule.why === undefined ? {} : { why: retold(part, rule.why) }),
      cases: rule.cases.map((one) => ({ ...one, ...(one.saw === undefined ? {} : { saw: retold(part, one.saw) }), ...(one.findings ? { findings: one.findings.map((id) => renumbered[part]!.get(id) ?? id) } : {}), ...(one.step === undefined ? {} : { step: stepIn(part, one.step) }) })),
    })),
  }));
  const rules = outcomes.some((outcome) => outcome.rules !== undefined) ? joinedRules(brief.checks, tried) : undefined;
  untriedHolds(checks, rules ?? []);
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
    ...(casesCutShort === "" ? {} : { casesCutShort }),
    ...(rules ? { rules } : {}),
    ...(outcomes.some((one) => one.sharedSessions) ? { sharedSessions: true as const } : {}),
    ...(untried.length > 0 ? { untried } : {}),
    ...(Object.keys(environment).length > 0 ? { environment } : {}),
    startedAt: first.startedAt,
    durationMs: Math.max(...outcomes.map((one) => one.durationMs)),
    briefMs: first.briefMs,
    startPath: first.startPath,
  };
}

/**
 * Which of the answers to a cookie notice are not known to have been tried, where there are any. A notice is answered
 * once from a clean start in each browser session, so this goes by the parts, their devices and their answers: two sessions of one part are no sign that
 * another part's answer was tried. A device that no part looked at anything on is not spoken of here: that is said by itself.
 */
function cookiesSaid(brief: Brief, parts: readonly Carried[]): string[] {
  const named = [...new Set(brief.cookies?.map((one) => one.answer))];
  const several = brief.devices.length > 1;
  const gaps = brief.devices.flatMap((device) => {
    const where = several ? `on ${deviceWords(device)}, ` : "";
    const had = parts.flatMap(({ lane, outcome }) => {
      const answers = answersIn(lane, device.id);
      const sessions = sessionsOn(outcome, device.id);
      return sessions === undefined || answers.length === 0 ? [] : [{ answers, sessions }];
    });
    if (had.every(({ sessions }) => sessions === 0)) return [];
    const tried = new Set(had.flatMap(({ answers, sessions }) => (sessions >= answers.length ? answers : [])));
    // An answer that every check was read as asked for without is no part's, and nobody gave it.
    const missed = new Set(answersOn(brief.cookies, device.id).flatMap((answer) => (had.some(({ answers }) => answers.includes(answer)) ? [] : [`${where}not to ${COOKIE_WORDS[answer]}, for nothing was read as asked for after that${several ? " there" : ""}`])));
    for (const { answers, sessions } of had) {
      const left = answers.filter((answer) => !tried.has(answer)).map((answer) => `to ${COOKIE_WORDS[answer]}`);
      if (left.length === 0) continue;
      if (sessions === 0) for (const one of left) missed.add(`${where}not ${one}`);
      else missed.add(`${where}${sessions} browser session${sessions === 1 ? "" : "s"} ${left.join(" and ")}`);
    }
    return [...missed];
  });
  if (gaps.length === 0) return [];
  // A results page finds this sentence by how it begins, "The instructions name N ways to answer a cookie notice": that beginning is not to change.
  return [`The instructions name ${named.length} ways to answer a cookie notice (${named.map((answer) => COOKIE_WORDS[answer]).join("; ")}). Not each is known to have been tried from a clean start: ${gaps.join("; ")}.`];
}

/**
 * Which parts were told to end, and the limit that was near for them, a sentence for each limit. That is all code knows: it
 * is not said to be why an item has no answer, for the agent may have had a reason of its own.
 */
function endedInTime(parts: readonly Carried[], names: readonly string[]): string[] {
  return [...new Set(parts.flatMap(({ near }) => near ?? []))].map((limit) => {
    const told = names.filter((_name, part) => parts[part]!.near === limit);
    // A results page finds this sentence by how it begins, up to "because the limit on": that beginning is not to change.
    return `${told.length === 1 ? "This part" : "These parts"} of the test ${told.length === 1 ? "was" : "were"} asked to end because the limit on ${limit} was near: ${told.map((name) => `the part ${name}`).join("; ")}.`;
  });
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
    `This test is shared out among ${lanes.length} testers who work at the same time, each in a browser of its own. You are one of them. The instructions above are for the whole test. Your part of it is the one ${names[part]}. Carry out the items listed below, and nothing else.`,
    "The others carry out the rest:",
    ...others,
    "Do not do their part, and do not write that it was not done: what they record is put together with what you record. A problem you come upon that belongs to an item of theirs is still yours to record, with that item's id. Say what you saw, never what another part may show. Every limit in the instructions holds for you as well.",
    "Each item listed below is yours to look at. The instructions were read as asking for it where you are or, with \"asked for only\" beside it, in those of your places alone. One that you cannot look at is could_not_tell, whatever its words say, with the reason in its note.",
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

/** One call of a part's conversation: how long the conversation was with its answer, and the most it may have cost. */
export type Called = { tokens: number; usd: number };
/** What the last turns of a part take, all together. `dearerUsd`: how much dearer its last call could be than one now, as the conversation grows until then. */
export type Ahead = { tokens: number; usd: number; dearerUsd: number };

/** What the last turns of a part will take, going by its calls so far: two at least. `written` and `answered`: the price of so many tokens as new words of a conversation, and as an answer. Pure. */
export function aheadOf(calls: readonly Called[], written: (tokens: number) => number, answered: (tokens: number) => number): Ahead {
  // The first call writes to the cache all that the later ones read there: it says nothing of what a turn costs.
  const last = calls.slice(1).slice(-LAST_TURNS);
  const now = calls.at(-1)!.tokens;
  const grows = Math.max(0, now - calls.at(-1 - last.length)!.tokens) / last.length;
  return {
    tokens: LAST_TURNS * now + grows * ((LAST_TURNS * (LAST_TURNS + 1)) / 2),
    usd: (LAST_TURNS * last.reduce((sum, one) => sum + one.usd, 0)) / last.length + answered(LAST_ANSWERS),
    dearerUsd: written(LAST_TURNS * grows),
  };
}

/**
 * Which limit of the run is so near that a part has to end now. An agent may keep its answers for the end: one that is
 * stopped at a limit then leaves none, whatever it has seen. What is spent is spent by all of the parts still going
 * (`going`), so it has to be enough for the last turns of each. The time passes for all of them at once, so there a part
 * goes by what its own last turns take (`minutes`), and a slow one ends no other. Pure.
 */
export function nearing(left: { usd: number; tokens: number; minutes: number; dearest: number }, going: readonly Ahead[], minutes: number, maxMinutes: number): Limit | undefined {
  const all = (of: (ahead: Ahead) => number): number => going.reduce((sum, one) => sum + of(one), 0);
  if (left.tokens <= all((one) => one.tokens)) return "tokens";
  // The last of their calls, too, is only let through with room for the dearest answer it could get.
  if (left.usd <= left.dearest + Math.max(0, ...going.map((one) => one.dearerUsd)) + all((one) => one.usd)) return "cost";
  if (left.minutes <= Math.max(minutes, Math.min(LAST_MINUTES, maxMinutes / 10))) return "time";
  return undefined;
}

/** What the agent is told then: of the whole test where it has one browser, and of its own part where several share it. Nothing in it may read as leave to answer for what was not looked at. */
function lastCall(near: Limit, whole = false): string {
  const why = { turns: "few turns are left", cost: "what the whole test may cost is nearly used up", tokens: "what the whole test may take of tokens is nearly used up", time: "the time of the whole test is nearly up" }[near];
  return `This ${whole ? "test" : "part of the test"} has to end now: ${why}. Look at nothing more. In your next reply give every item${whole ? "" : " of yours"} its answer with update_checklist: for one you have looked at, what you saw; for one you have not, could_not_tell, with a note that you did not get to it. What you expect of an item is no answer. Record with report_finding any problem you have seen and not recorded yet. Then call finish in that same reply.`;
}

/** One call, as `aheadOf` goes by it. */
const calledOf = (budget: Budget, { usage, model }: Parameters<Share["hasToEnd"]>[0]): Called => ({ tokens: usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + usage.output_tokens, usd: budget.billOf(usage, model, true) });
/** What the last turns of a conversation will take, at the prices of its model. */
const aheadOn = (budget: Budget, calls: readonly Called[], model: string): Ahead =>
  aheadOf(calls, (tokens) => Budget.worstTurn(model, tokens, 0, supportsFallbacks(model) ? 2 : 1), (tokens) => budget.billOf({ input_tokens: 0, output_tokens: tokens }, model));
/** Which limit is near for a conversation that began at `began` and has made `calls` calls, this one included. `going`: what the last turns of every conversation that spends of the same budget will take. */
const nearFor = (budget: Budget, turnsLeft: number, going: readonly Ahead[], began: number, calls: number): Limit | undefined =>
  turnsLeft <= LAST_TURNS ? "turns" : nearing(budget.left(), going, (LAST_TURNS * (Date.now() - began)) / 60_000 / calls, budget.limits.maxMinutes);

/**
 * The same for a test with one browser (`Share.hasToEnd`): it is told to end by the rules that a part of a shared test is
 * told by. An agent that keeps its answers for the end would otherwise leave none at a limit. `ended` is given the limit.
 * `anew`: its conversation began anew. How long the old one was, and what its turns took, says nothing of the new one.
 */
export function endOfOne(budget: Budget, ended: (near: Limit) => void): Pick<Share, "hasToEnd"> & { anew: () => void } {
  const began = Date.now();
  const calls: Called[] = [];
  let [told, before] = [false, 0];
  return {
    anew: () => {
      before += calls.splice(0).length;
      budget.forgetDearest();
    },
    hasToEnd: (response, turnsLeft) => {
      if (told) return undefined;
      calls.push(calledOf(budget, response));
      const near = nearFor(budget, turnsLeft, calls.length < 2 ? [] : [aheadOn(budget, calls, response.model)], began, before + calls.length);
      if (near === undefined) return undefined;
      told = true;
      ended(near);
      return lastCall(near, true);
    },
  };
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
  /** The number a part's step has in the whole test: given as it is first told of, so that the numbers in the log only go up. */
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
    const known = going.flatMap(({ calls }) => (calls.length < 2 ? [] : [aheadOn(budget, calls, model)]));
    const usual = (of: (one: Ahead) => number): number => known.reduce((sum, one) => sum + of(one), 0) / Math.max(1, known.length);
    return [...known, ...going.slice(known.length).map(() => ({ tokens: usual((one) => one.tokens), usd: usual((one) => one.usd), dearerUsd: usual((one) => one.dearerUsd) }))];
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
        cleanEach: begun.brief.cleanEach === true,
        isItem: (id) => begun.brief.checks.some((check) => check.id === id),
        nextFinding: () => (findings += 1),
        hasToEnd: (response, turnsLeft) => {
          own.calls.push(calledOf(budget, response));
          if (own.near !== undefined) return undefined;
          own.near = nearFor(budget, turnsLeft, ahead(response.model), own.began, own.calls.length);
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
  const { checks, findings: found, steps: taken, declined, refused, summary, stopped, reachCutShort, casesCutShort, rules, untried } = merged;
  const clean = scrubbed({ checks, findings: found, steps: taken, declined, refused, ...(summary === undefined ? {} : { summary }), ...(stopped === undefined ? {} : { stopped }), ...(reachCutShort === undefined ? {} : { reachCutShort }), ...(casesCutShort === undefined ? {} : { casesCutShort }), ...(rules === undefined ? {} : { rules }), ...(untried === undefined ? {} : { untried }) }, (words) => held.scrub(plain(words)));
  const outcome: AgentOutcome = { ...merged, ...clean, ...(safeguards ? { safeguards: recordOf(safeguards.record) } : {}) };
  if (begunInLog.scenario) live?.emit({ kind: "scenario", state: "ended", scenario: "agent", attempt: "first", verdict: outcome.stopped === undefined ? "unverified" : "blocked", reason: endedWords(outcome) });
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
