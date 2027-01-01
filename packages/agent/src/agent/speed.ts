// What code measures of how still a page stood and how fast it answered: what moved by itself, and how long it took to
// answer the presses of this run. The browser keeps a record of both, and a picture of the window shows neither.
//
// What moved counts only until this run first acted on the page: from then on the run may have set it off. While the
// page is still loading it is not judged.
import type { Page } from "playwright";
import { z } from "zod";
import type { Hands } from "./pictures.ts";
import type { Measurement } from "./pages.ts";
import type { Place } from "./probes.ts";
import { knownBy, type Off } from "./told.ts";

const acted = new WeakMap<Page, number[]>();
/** Notes that the run is about to do something on a page that may change it: anything but looking at it, or waiting. */
export const acting = (page: Page): void => void acted.set(page, [...actedOn(page), Date.now()]);
/** When the run began to do something on a page, by this machine's clock, whatever the window showed then. */
export const actedOn = (page: Page): readonly number[] => acted.get(page) ?? [];

const Num = z.number().finite();
const Side = z.tuple([Num, Num, Num, Num]);
/** `what`: what the page is said to say of it (`told` in `probes.ts`), nothing where that cannot be read. Neither is there where the browser does not say which element it is. */
const Named = z.object({ what: z.string().max(5_000).optional(), place: z.object({ top: Num, left: Num, width: Num, height: Num }).optional() });
/** What may be measured, and no more: read again outside the page before any of it is used. Moments are in milliseconds since the page was opened. A part that is not there was not measured. */
const SpeedRead = z.object({
  now: Num,
  /** When the page was opened, by this machine's clock, and at which address: for telling which requests were its own. Never shown. */
  opened: Num,
  address: z.string(),
  /** When this run first acted on it. */
  first: Num.optional(),
  /** When it had loaded: 0 while it has not. */
  loaded: Num,
  /** Whether a picture is still on its way that shows, or will. */
  coming: z.boolean(),
  /** Whether its address is another now than it was opened at, but for the place in the page it names (`#`). */
  elsewhere: z.boolean(),
  /** `full`: the browser keeps no more, so there may have been more. `list`: what moved most, from where in the window to where (top, left, width, height), and in how many moves; that told is its largest. */
  moved: z.object({ score: Num, full: z.boolean(), list: z.array(Named.extend({ at: Num, from: Side, to: Side, moves: Num })).max(3) }).optional(),
  /** `slow`: how many took more than the limit for "poor" by the page's own work, and `some`: more than that for "good". `unsure`: how many took more than that by the browser's count alone. `ids`: when each slow one was made, the slowest first. */
  pressed: z.object({ count: Num, slow: Num, some: Num, unsure: Num, full: z.boolean(), list: z.array(z.object({ ms: Num, own: Num, key: z.boolean(), what: z.string().max(5_000).optional() })).max(3), ids: z.array(Num).max(1_000).optional() }).optional(),
});
export type Speed = z.infer<typeof SpeedRead>;

/**
 * Reads the browser's own record of the page. Runs in the page, in the run's own world of script (`measuredApart` in
 * `probes.ts`), so it uses nothing from outside itself, and nothing the page defined or rewrote is in its way. It changes
 * nothing there. The browser keeps 150 entries of a kind and 200 long frames at most, so what it reads is bounded.
 */
export const measureSpeed = ({ nameOf, whereOf, placeOf }: Hands, acts: readonly number[]): Speed => {
  const [FULL, FULL_OF_FRAMES, GOOD, POOR, LISTED] = [150, 200, 200, 500, 3];
  type Entry = PerformanceEntry & {
    value: number; hadRecentInput: boolean; sources: { node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[];
    interactionId: number; target: Node | null; renderStart: number; scripts: PerformanceEntry[];
  };
  /** What the browser has kept of one kind since the page was opened. It hands them over at once. */
  const kept = (type: string): Entry[] => {
    if (!PerformanceObserver.supportedEntryTypes.includes(type)) throw new Error("not kept");
    const reader = new PerformanceObserver(() => undefined);
    reader.observe({ type, buffered: true });
    const entries = reader.takeRecords();
    reader.disconnect();
    return entries as Entry[];
  };
  const tried = <Of>(read: () => Of): Of | undefined => {
    try {
      return read();
    } catch {
      return undefined;
    }
  };
  const elementOf = (node: Node | null): Element | null => (node instanceof Element ? node : (node?.parentElement ?? null));
  // The fields of a form can stand in the way of what it is asked by: then it is told without a name.
  const named = (element: Element | null) => (element ? (tried(() => ({ what: `${nameOf(element)}${whereOf(element)}`, place: placeOf(element.getBoundingClientRect()) })) ?? { what: "" }) : {});

  const now = performance.now();
  const opened = Date.now() - now;
  const load = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
  // A step that opened this page began before it. The browser knows of a press or a key by itself too.
  const first = Math.min(...acts.map((moment) => moment - opened).filter((moment) => moment > 50), tried(() => kept("first-input")[0]?.startTime) ?? Infinity);
  const until = Math.min(first, now);

  /** Whether a picture is on its way that shows, or will: not one that is only asked for once it is scrolled near, nor one too small to be seen, which only counts visitors. */
  const coming = (image: HTMLImageElement): boolean => {
    if (image.complete || !image.checkVisibility()) return false;
    const box = image.getBoundingClientRect();
    const size = Math.max(box.width, box.height);
    return (size === 0 || size >= 8) && (image.loading !== "lazy" || (box.top < innerHeight && box.bottom > 0));
  };

  const moved = tried(() => {
    const all = kept("layout-shift");
    const own = all.filter((one) => one.startTime < until && !one.hadRecentInput);
    // As Core Web Vitals counts it: the worst stretch with less than a second between two movements, and five seconds at most.
    let [score, stretch, worst]: [number, Entry[], Entry[]] = [0, [], []];
    for (const one of own) {
      stretch = stretch.length > 0 && one.startTime - stretch.at(-1)!.startTime < 1_000 && one.startTime - stretch[0]!.startTime < 5_000 ? [...stretch, one] : [one];
      const sum = stretch.reduce((all, { value }) => all + value, 0);
      if (sum > score) [score, worst] = [sum, stretch];
    }
    const side = (box: DOMRectReadOnly): [number, number, number, number] => [box.top, box.left, box.width, box.height];
    const area = (box: DOMRectReadOnly) => box.width * box.height;
    const list = new Map<Element | Entry, NonNullable<Speed["moved"]>["list"][number]>();
    for (const one of [...worst].sort((one, other) => other.value - one.value)) {
      // Of each movement the part that takes most of the window, and each part once, where it moved most.
      const part = [...one.sources].sort((one, other) => area(other.previousRect) + area(other.currentRect) - area(one.previousRect) - area(one.currentRect))[0];
      const element = elementOf(part?.node ?? null);
      const same = list.get(element ?? one);
      if (same) same.moves += 1;
      else if (part && list.size < LISTED) list.set(element ?? one, { at: one.startTime, from: side(part.previousRect), to: side(part.currentRect), moves: 1, ...(element === document.body || element === document.documentElement ? { what: "all" } : named(element)) });
    }
    return { score, full: all.length >= FULL && all.at(-1)!.startTime < until, list: [...list.values()] };
  });

  const pressed = tried(() => {
    const [events, frames] = [kept("event"), kept("long-animation-frame")];
    const presses = new Map<number, { at: number; ms: number; key: boolean; on: Element | null }>();
    for (const { interactionId, startTime, duration, target, name } of events) {
      if (!interactionId) continue;
      const same = presses.get(interactionId);
      presses.set(interactionId, { at: Math.min(startTime, same?.at ?? Infinity), ms: Math.max(duration, same?.ms ?? 0), key: same?.key || name.startsWith("key"), on: same?.on ?? elementOf(target) });
    }
    /** How much of the time a press waited the page itself was at work: its scripts, and drawing, each moment once. What the run reads from its own world of script is in neither. What it put into the page's (`preloading.ts`, which looks at each part a page adds) is counted with the page's, for the browser does not tell them apart. */
    const ownOf = ({ at, ms }: { at: number; ms: number }): number => {
      const spans = frames
        .flatMap((frame) => [...frame.scripts.map((script) => [script.startTime, script.startTime + script.duration] as const), ...(frame.renderStart > 0 ? [[frame.renderStart, frame.startTime + frame.duration] as const] : [])])
        .sort((one, other) => one[0] - other[0]);
      let [own, reached] = [0, at];
      for (const [from, to] of spans) {
        own += Math.max(0, Math.min(to, at + ms) - Math.max(from, reached));
        reached = Math.max(reached, to);
      }
      return own;
    };
    const long = [...presses.values()].filter((one) => one.ms > GOOD).map((one) => ({ ...one, own: ownOf(one) }));
    const slow = long.filter((one) => one.own > POOR).sort((one, other) => other.ms - one.ms);
    const some = long.filter((one) => one.own > GOOD).length - slow.length;
    return {
      count: (performance as { interactionCount?: number }).interactionCount ?? presses.size, slow: slow.length, some, unsure: long.length - slow.length - some,
      full: events.length >= FULL || frames.length >= FULL_OF_FRAMES,
      list: slow.slice(0, LISTED).map(({ ms, own, key, on }) => ({ ms, own, key, what: named(on).what })),
      ids: slow.map(({ at }) => Math.round(at)),
    };
  });

  const address = load.name.split("#", 1)[0]!;
  return {
    now, opened, address, ...(first < Infinity ? { first } : {}), loaded: load.loadEventEnd,
    coming: Array.from(document.images).some(coming), elsewhere: address !== location.href.split("#", 1)[0], moved, pressed,
  };
};

/** Room for all of it, in characters: beside the room of what is told of the page already, and never out of that. */
export const MOST_OF_SPEED = 1_200;
/** The public limit for "good" (web.dev/articles/vitals) for how much moves. Those for a press, 200 ms and 500 ms for "poor", are in `measureSpeed`. */
const MOST_MOVED = 0.1;
/** A page that was watched for less time than this, in milliseconds, is not said to be within that limit. */
const BRIEF = 2_500;
/** How long a page is waited for, in milliseconds. After that it is judged without what has not come: a frame or a counting picture may never come. */
const PATIENCE = 15_000;

/** Which way something moved and how far. A side that lay past the window's edge is cut there by the browser, so the side that moved further tells. */
function wayOf(from: readonly number[], to: readonly number[]): string {
  if (from[2]! * from[3]! === 0) return "into the window";
  if (to[2]! * to[3]! === 0) return "out of the window";
  const further = (side: number, length: number) => {
    const [start, end] = [to[side]! - from[side]!, to[side]! + to[length]! - from[side]! - from[length]!];
    return Math.round(Math.abs(start) >= Math.abs(end) ? start : end);
  };
  const [down, across] = [further(0, 3), further(1, 2)];
  if (down === 0 && across === 0) return "within the window (how far is not known)";
  return Math.abs(down) >= Math.abs(across) ? `${Math.abs(down)}px ${down < 0 ? "up" : "down"}` : `${Math.abs(across)}px to the ${across < 0 ? "left" : "right"}`;
}

/**
 * How far it can be judged. `waiting`: not at all, for the page is still loading. `early`: what moved is not, for the
 * run's first step came before the page had loaded. `over`: it moved by more than the limit. What is told is rounded
 * before it is held against that, so that the number and what is said of it agree.
 */
function judged({ now, first, loaded, coming, moved }: Speed): { missing: boolean; waiting: boolean; early: boolean; brief: boolean; over: boolean } {
  const missing = loaded === 0 || coming;
  const early = first !== undefined && first < PATIENCE && (loaded === 0 || first < loaded);
  return { missing, waiting: first === undefined && missing && now < PATIENCE, early, brief: (first ?? now) < BRIEF, over: Number((moved?.score ?? 0).toFixed(3)) > MOST_MOVED };
}
const thing = (what: string | undefined, scrub: (words: string) => string): string =>
  what === undefined ? "something gone from the page since, or inside a component" : what === "" ? "something whose name cannot be read" : what === "all" ? "the whole page" : scrub(what);

/** Whether what moved was held against its limit at the address the page has now, and how many presses and keys the browser counted. */
export function speedMeasured(measured: unknown): Omit<Measurement, "pictures"> {
  const read = SpeedRead.safeParse(measured).data;
  if (!read) return { movement: false, presses: 0, elsewhere: false };
  const { waiting, early, brief, over } = judged(read);
  return { movement: read.moved !== undefined && !waiting && !early && !read.elsewhere && (over || (!brief && !read.moved.full)), presses: read.pressed?.count ?? 0, elsewhere: read.elsewhere };
}

/** What is off in it, a kind each, for an agent that did not call `inspect` (`told.ts`): by the same rules. `scrub` and `refused` are as in `speedWords`. `device`: which it was seen on, for what moves on one may not on another. */
export function speedOff(measured: unknown, { scrub, refused, device }: { scrub: (words: string, most: number) => string; refused: (from: number, until: number, address: string) => number; device: string }): Off[] {
  const read = SpeedRead.safeParse(measured).data;
  if (!read) return [];
  const { now, opened, address, first, elsewhere, moved, pressed } = read;
  const { waiting, early, over } = judged(read);
  const since = elsewhere ? " (its address has changed since, without a new load)" : "";
  const named = (what: string | undefined, most: number) => thing(what, (words) => scrub(words, most));
  const refusals = refused(opened, opened + (first ?? now), address);
  const ids = (pressed?.ids ?? []).map((at) => knownBy(`${address} ${at}`));
  const off: Off[] = [];
  if (moved && over && !waiting && !early)
    off.push({ kind: "moved", ids: [knownBy(`${device} ${address}`)], line: (_, most) => `Moved by itself (CLS) by ${moved.full ? "at least " : ""}${moved.score.toFixed(3)}, over the limit of ${MOST_MOVED}${moved.list[0] ? `; what moved most: ${named(moved.list[0].what, most)}` : ""}${since}${refusals > 0 ? `. This run refused ${refusals} of its requests, which may have changed that` : ""}.` });
  if (pressed && ids.length > 0)
    off.push({ kind: "pressed", ids, line: (news, most) => {
      const one = pressed.list[ids.findIndex((id) => news.includes(id))];
      const [many, by] = news.length === 1 ? ["1 press or key", ":"] : [`${news.length} presses or keys`, ", the slowest"];
      return `${many} took over 500 ms by the page's own work (on this run's machine)${one ? `${by} ${Math.round(one.ms)} ms after a ${one.key ? "key in" : "press of"} ${named(one.what, most)}` : ""}${since}.`;
    } });
  return off;
}

/**
 * What was measured, in words for the agent. `scrub` sets words of the page's in quotes, with every secret taken out,
 * and `at` says where on the page something is. `refused`: how many requests of the page at this address this run refused
 * between two moments of this machine's clock. `phone`: this run's window is a phone's, in its size and not in how fast
 * it is.
 */
export function speedWords(
  measured: unknown,
  { scrub, at, refused, phone }: { scrub: (words: string) => string; at: (place: Place) => string; refused: (from: number, until: number, address: string) => number; phone: boolean },
): string {
  const read = SpeedRead.safeParse(measured);
  if (!read.success) return "Movement and answers to presses: not measured, for the page could not be read just now.";
  const { now, opened, address, first, loaded, coming, elsewhere, moved, pressed } = read.data;
  const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)} s`;
  const { missing, waiting, brief, over, early: tooEarly } = judged(read.data);
  if (waiting) return `Movement and answers to presses: not judged, for the page is still loading, ${seconds(now)} after it was opened. To have it judged, wait, and call inspect again before you do anything on the page: after ${PATIENCE / 1_000} s it is judged without what has not come.`;

  const until = first ?? now;
  // Before the page had loaded nothing is judged, and one that was watched only briefly is not said to be within the limit.
  const early = tooEarly ? `not measured: this run's first step on the page came after ${seconds(until)}, before it had loaded.` : undefined;
  const refusals = refused(opened, opened + until, address);
  const head = [
    `Movement and answers to presses, by the public limits for good (Core Web Vitals): places to look, not conclusions. Timed on this run's machine, which may be slower or busier than a visitor's${phone ? " (a real phone is mostly slower)" : ""}.`,
    // How long it was watched for, and what was missing then, is told only where something was measured by it.
    ...(early === undefined && moved
      ? [
          `Movement is of the page's first ${seconds(until)}, until ${first === undefined ? "now" : "this run's first step on it"}.`,
          ...(refusals > 0 ? [`This run refused ${refusals} of the page's requests, which may have changed it.`] : []),
          ...(missing ? [`Judged without what is still on its way: ${coming ? "a picture" : "a frame, a script or another file"}.`] : loaded > until ? ["It had not finished loading by then."] : []),
        ]
      : []),
    ...(elsewhere ? ["Its address has changed without a new load: if the view changed with it, nothing is known of how that one came."] : []),
  ].join(" ");
  const NONE = "not measured: the browser has no record of it, or not all of it.";
  const where = (place: Place | undefined) => (place ? `; ${at(place)}` : "");

  let ofMoved = early ?? NONE;
  const movements: { said: string; place: string }[] = [];
  if (early === undefined && moved) {
    const { score, full, list } = moved;
    const much = `${full ? "at least " : ""}${score > 0 && score < 0.0005 ? "less than 0.001" : score.toFixed(3)}${full ? " (the record is full)" : ""}`;
    const held = over ? `, over the limit of ${MOST_MOVED}` : brief ? ` so far, watched too briefly to hold against the limit of ${MOST_MOVED}` : full ? `, so not held against the limit of ${MOST_MOVED}` : `, within the limit of ${MOST_MOVED} for that time`;
    ofMoved = score === 0 && !full ? `none recorded${brief ? held : " in that time"}.` : `${much}${held}.`;
    movements.push(...list.map((one) => ({ said: `${thing(one.what, scrub)}, ${wayOf(one.from, one.to)} after ${seconds(one.at)}${one.moves > 1 ? `, the largest of its ${one.moves} moves` : ""}`, place: where(one.place) })));
  }

  let ofPresses = NONE;
  /** Why some of them are not judged. */
  let unjudged = "";
  const presses: string[] = [];
  if (pressed?.count === 0) ofPresses = "not measured: the browser counted none on this page (inside a frame it counts none).";
  else if (pressed) {
    const { count, slow, some, unsure, full, list } = pressed;
    ofPresses = [
      `${slow > 0 ? `${slow} of ${count}` : `none of ${full ? "those recorded" : count}`} took ${slow + some + unsure > 0 ? "over 500 ms (poor) by the page's own work" : "longer than the limit of 200 ms"}.`,
      ...(some > 0 ? [`${some} took 200 to 500 ms: over the limit for good, but no fault by itself.`] : []),
      "Timed until it next drew something, not until what was asked for came.",
    ].join(" ");
    if (unsure > 0) unjudged += ` ${unsure} took over 200 ms, but not surely by that work (this run reads what it presses): not judged.`;
    if (full) unjudged += " The browser's record is full: later ones are not judged.";
    presses.push(...list.map((one) => `${Math.round(one.ms)} ms after a ${one.key ? "key in" : "press of"} ${thing(one.what, scrub)}, ${Math.round(Math.min(one.own, one.ms))} ms of it the page's own work.`));
  }

  const listed = (leads: string, list: readonly string[]) => (list.length > 0 ? [` ${leads}:`, ...list.map((one) => `\n  - ${one}`)].join("") : "");
  const said = () => [
    head,
    `- Moved by itself (CLS, 0 is still): ${ofMoved}${listed("What moved most, not what pushed it", movements.map((one) => `${one.said}${one.place}.`))}`,
    `- Answers to presses and keys (INP): ${ofPresses}${unjudged}${listed("The slowest", presses)}`,
  ].join("\n");
  // The longer list gives way first, from its end. The last line of each is what moved or answered worst: the slowest answer is always told.
  const giving = [() => movements.forEach((one) => (one.place = "")), () => unjudged && (unjudged = " Others are not judged."), () => movements.pop()];
  while (said().length > MOST_OF_SPEED && giving.length > 0) {
    const longer = movements.length >= presses.length ? movements : presses;
    if (longer.length > 1) longer.pop();
    else giving.shift()!();
  }
  return said();
}
