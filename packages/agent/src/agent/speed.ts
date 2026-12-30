// What code measures of how fast a page came and how still it stood: when its main content was drawn, what moved by
// itself, and how long it took to answer the presses of this run. The browser keeps a record of all three, and a picture
// of the window shows none of them.
//
// Of the first two only what came before this run first acted on the page counts: from then on the run may have set off
// what comes, and the browser stops looking for the main content. Nothing is judged of a page that is still loading.
import type { Page } from "playwright";
import { z } from "zod";
import type { Hands } from "./pictures.ts";
import type { Place } from "./probes.ts";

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
  /** Whether a picture is still on its way, on a page this run has not acted on. */
  coming: z.boolean(),
  /** Whether its address is another now than it was opened at. */
  elsewhere: z.boolean(),
  /** `address`: of the web, whole, or `TOO_LONG`; none where it is written into the page. */
  main: Named.extend({ at: Num, picture: z.boolean(), address: z.string().max(2_000).optional() }).optional(),
  /** `full`: the browser keeps no more, so there may have been more. `list`: what moved most, from where in the window to where (top, left, width, height), and in how many moves; that told is its largest. */
  moved: z.object({ score: Num, full: z.boolean(), list: z.array(Named.extend({ at: Num, from: Side, to: Side, moves: Num })).max(3) }).optional(),
  /** `slow`: how many took longer than the limit by the page's own work. `unsure`: how many did by the browser's count alone. */
  pressed: z.object({ count: Num, slow: Num, unsure: Num, full: z.boolean(), list: z.array(z.object({ ms: Num, own: Num, key: z.boolean(), what: z.string().max(5_000).optional() })).max(3) }).optional(),
});
export type Speed = z.infer<typeof SpeedRead>;

/** Told in the place of an address that is too long. No address reads so. */
const TOO_LONG = "too long";

/**
 * Reads the browser's own record of the page. Runs in the page, in the run's own world of script (`measuredApart` in
 * `probes.ts`), so it uses nothing from outside itself, and nothing the page defined or rewrote is in its way. It changes
 * nothing there. The browser keeps 150 entries of a kind and 200 long frames at most, so what it reads is bounded.
 */
export const measureSpeed = ({ nameOf, whereOf, placeOf }: Hands, acts: readonly number[]): Speed => {
  const [FULL, FULL_OF_FRAMES, SLOW, LISTED] = [150, 200, 200, 3];
  type Entry = PerformanceEntry & {
    value: number; hadRecentInput: boolean; sources: { node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[];
    element: Element | null; url: string; interactionId: number; target: Node | null; renderStart: number; scripts: PerformanceEntry[];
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
  /** An address of the web to tell, whole or not at all: a secret in it that is cut in two is not known again where secrets are taken out. */
  const web = (address: string): string | undefined => (!/^https?:/i.test(address) ? undefined : address.length <= 2_000 ? address : "too long");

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

  const main = tried(() => {
    const all = kept("largest-contentful-paint");
    const last = all.length < FULL ? all.filter((one) => one.startTime < until).at(-1) : undefined;
    return last && { at: last.startTime, picture: last.url !== "", address: web(last.url), ...named(last.element) };
  });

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
      else if (part && list.size < LISTED) list.set(element ?? one, { at: one.startTime, from: side(part.previousRect), to: side(part.currentRect), moves: 1, ...named(element) });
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
    /** How much of the time a press waited the page itself was at work: its scripts, and drawing, each moment once. The run's own scripts are in neither. */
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
    const long = [...presses.values()].filter((one) => one.ms > SLOW).map((one) => ({ ...one, own: ownOf(one) }));
    const slow = long.filter((one) => one.own > SLOW).sort((one, other) => other.ms - one.ms);
    return {
      count: (performance as { interactionCount?: number }).interactionCount ?? presses.size, slow: slow.length, unsure: long.length - slow.length,
      full: events.length >= FULL || frames.length >= FULL_OF_FRAMES,
      list: slow.slice(0, LISTED).map(({ ms, own, key, on }) => ({ ms, own, key, what: named(on).what })),
    };
  });

  return {
    now, opened, address: load.name.split("#", 1)[0]!, ...(first < Infinity ? { first } : {}), loaded: load.loadEventEnd,
    coming: first === Infinity && Array.from(document.images).some(coming), elsewhere: load.name !== location.href, main, moved, pressed,
  };
};

/** Room for all of it, in characters: beside the room of what is told of the page already, and never out of that. */
export const MOST_OF_SPEED = 1_200;
/** The public limits for "good" (web.dev/articles/vitals): seconds until the main content is drawn, and how much moves. That for a press, 200 ms, is in `measureSpeed`. */
const LIMIT = { main: 2.5, moved: 0.1 } as const;

/** Which way something moved and how far. A side that lay past the window's edge is cut there by the browser, so the side that moved further tells. */
function wayOf(from: readonly number[], to: readonly number[]): string {
  if (from[2]! * from[3]! === 0) return "into the window";
  if (to[2]! * to[3]! === 0) return "out of the window";
  const further = (side: number, length: number) => {
    const [start, end] = [to[side]! - from[side]!, to[side]! + to[length]! - from[side]! - from[length]!];
    return Math.round(Math.abs(start) >= Math.abs(end) ? start : end);
  };
  const [down, across] = [further(0, 3), further(1, 2)];
  return Math.abs(down) >= Math.abs(across) ? `${Math.abs(down)}px ${down < 0 ? "up" : "down"}` : `${Math.abs(across)}px to the ${across < 0 ? "left" : "right"}`;
}

/**
 * What was measured, in words for the agent. `scrub` and `named` set words and addresses of the page's in quotes, with
 * every secret taken out, and `at` says where on the page something is. `refused`: how many requests of the page at this
 * address this run refused between two moments of this machine's clock. `phone`: this run's window is a phone's, in its
 * size and not in how fast it is.
 */
export function speedWords(
  measured: unknown,
  { scrub, named, at, refused, phone }: { scrub: (words: string) => string; named: (address: string) => string; at: (place: Place) => string; refused: (from: number, until: number, address: string) => number; phone: boolean },
): string {
  const read = SpeedRead.safeParse(measured);
  if (!read.success) return "Speed and movement: not measured, for the page could not be read just now.";
  const { now, opened, address, first, loaded, coming, elsewhere, main, moved, pressed } = read.data;
  const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)} s`;
  if (loaded === 0 || coming) return `Speed and movement: not judged, for the page is still loading, ${seconds(now)} after it was opened.`;

  const until = first ?? now;
  const refusals = refused(opened, opened + until, address);
  const head = [
    `Speed and movement, by the public limits for good (Core Web Vitals): places to look, not conclusions. Timed in this run's browser on a fast line, with every request passing through this run: a visitor's times differ${phone ? ", and a real phone is mostly slower" : ""}.`,
    `The first two are of the page's first ${seconds(until)}, until ${first === undefined ? "now" : "this run first acted on it"}.`,
    ...(refusals > 0 ? [`This run refused ${refusals} of the page's requests, which may have changed them.`] : []),
    ...(elsewhere ? ["The address has changed since without a new load: of how that view came nothing is known."] : []),
  ].join(" ");
  // Before the page had loaded nothing is judged, and one that was watched for less time than the limit gives it is not said to be within it.
  const early = first !== undefined && first < loaded ? `not measured: this run first acted on the page after ${seconds(first)}, before it had loaded.` : undefined;
  const brief = until < LIMIT.main * 1_000;
  const NONE = "not measured: the browser has no record of it, or not all of it.";
  const thing = ({ what }: { what?: string | undefined }) => (what === undefined ? "something gone from the page since, or inside a component" : what === "" ? "something whose name cannot be read" : scrub(what));
  const where = (place: Place | undefined) => (place ? `; ${at(place)}` : "");
  // What is told is rounded before it is held against its limit, so that the number and what is said of it agree.
  const held = (is: number, limit: number, unit: string, within: string) => (is > limit ? `, over the limit of ${limit}${unit}` : brief ? ` so far, watched too briefly to hold against the limit of ${limit}${unit}` : within);

  let ofMain = early ?? NONE;
  /** What is told of the main content where there is room for it: its address, and where it is. */
  const more = { address: "", place: "" };
  if (early === undefined && main) {
    const took = (main.at / 1_000).toFixed(2);
    ofMain = `after ${took} s${held(Number(took), LIMIT.main, " s", `, within the limit of ${LIMIT.main} s unless something larger came later`)}. A ${main.picture ? "picture" : "text"}: ${thing(main)}`;
    more.address = main.address === undefined ? "" : main.address === TOO_LONG ? " (its address is too long to be told)" : ` (${named(main.address)})`;
    more.place = where(main.place);
  }

  let ofMoved = early ?? NONE;
  const movements: string[] = [];
  if (early === undefined && moved) {
    const { score, full, list } = moved;
    const much = `${full ? "at least " : ""}${score > 0 && score < 0.0005 ? "less than 0.001" : score.toFixed(3)}${full ? " (the browser's record is full)" : ""}`;
    if (score === 0 && !full) ofMoved = `none recorded${brief ? held(0, LIMIT.moved, "", "") : " in that time"}.`;
    else ofMoved = `${much}${held(Number(score.toFixed(3)), LIMIT.moved, "", full ? `, so not held against the limit of ${LIMIT.moved}` : `, within the limit of ${LIMIT.moved} for that time`)}.`;
    movements.push(...list.map((one) => `${thing(one)}, ${wayOf(one.from, one.to)} after ${seconds(one.at)}${one.moves > 1 ? `, the largest of its ${one.moves} moves` : ""}${where(one.place)}.`));
  }

  let ofPresses = NONE;
  const presses: string[] = [];
  if (pressed?.count === 0) ofPresses = "not measured: the browser counted none on this page (inside a frame it counts none).";
  else if (pressed) {
    const { count, slow, unsure, full, list } = pressed;
    ofPresses = [
      slow > 0 ? `${slow} of ${count} took longer than the limit of 200 ms by the page's own work, until it was next drawn.` : `none of ${full ? "those recorded took longer" : `${count} is recorded as longer`} than the limit of 200 ms${unsure > 0 ? " by the page's own work" : ""}.`,
      ...(unsure > 0 ? [`${unsure} took longer, but not surely by that (this run reads what it presses): not judged.`] : []),
      ...(full ? ["The browser's record is full: later ones are not judged."] : []),
    ].join(" ");
    presses.push(...list.map((one) => `${Math.round(one.ms)} ms after a ${one.key ? "key in" : "press of"} ${thing(one)}, ${Math.round(Math.min(one.own, one.ms))} ms of it the page's own work.`));
  }

  const listed = (leads: string, list: readonly string[]) => (list.length > 0 ? [` ${leads}:`, ...list.map((one) => `\n  - ${one}`)].join("") : "");
  const said = () => [
    head,
    `- Main content drawn (LCP): ${ofMain}${early === undefined && main ? `${more.address}${more.place}.` : ""}`,
    `- Moved by itself (CLS, 0 is still): ${ofMoved}${listed("What moved most, not what pushed it", movements)}`,
    `- Answers to presses and keys (INP): ${ofPresses}${listed("The slowest", presses)}`,
  ].join("\n");
  // The longer list gives way first, from its end. The last line of each, which is what moved or answered worst, goes only after where the main content is.
  while (said().length > MOST_OF_SPEED) {
    const longer = movements.length >= presses.length ? movements : presses;
    if (longer.length > 1) longer.pop();
    else if (more.address !== "") more.address = "";
    else if (more.place !== "") more.place = "";
    else if (longer.length > 0) longer.pop();
    else break;
  }
  return said();
}
