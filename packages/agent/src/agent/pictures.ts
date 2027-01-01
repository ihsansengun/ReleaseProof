// What code measures of the pictures a page did load: whether one is drawn out of its own shape, has far more bytes
// than its size on the screen needs, or has no description for someone who cannot see it. A picture of the window shows
// nothing of the last two, and the first is easily missed. Pictures that did not load are told by `probes.ts`.
//
// Beside these it tells two plain facts: which pictures took long to come once the page asked for them, and whether the
// largest came late because the page asked for it late. That is no judgement of the page, and nothing is said where
// there is none.
//
// It gives places to look, by rough rules, and is silent where a site most likely means what it does: a picture cut to
// its frame, decoration, an icon, a stand-in for a picture to come. What it could not judge it counts and names, so
// that nothing is taken as well for not being listed.
import { z } from "zod";
import type { Place } from "./probes.ts";
import { knownBy, type Off } from "./told.ts";

/** What reads the page first hands on (`measure` in `probes.ts`), so that each thing is named and placed alike. */
export type Hands = {
  nameOf: (element: Element) => string;
  whereOf: (element: Element) => string;
  placeOf: (box: DOMRect) => Place;
  shownAt: (element: Element) => boolean;
};

/** What a picture's file is, by what the website says of it: drawn from lines (SVG), where neither its size nor its bytes say what those of a photo do; moving (GIF), where its bytes do not; of a kind that may move or not (WebP, AVIF); or any other. */
export type Kind = "lines" | "moving" | "may move" | "still";
/** A picture the browser was brought, by the address the page asked for, without its fragment: the bytes it took to send, and its kind. */
export type Brought = [address: string, bytes: number, kind: Kind];

/** Fewer bytes than these are never too many. */
export const HEAVY = 200_000;

/** Why a picture was not judged by one of the three. */
const LEFT = {
  meant: "out of shape where that is often meant (decoration, or a stand-in for a picture to come)",
  away: "not loaded",
  lines: "drawn from lines (SVG)",
  unclear: "whose size the browser does not give, or too roughly",
  moving: "that may move (GIF)",
  inline: "written into the page itself or made by its script",
  unknown: "whose bytes this run does not know",
  small: "small enough to be icons (48px or less each way)",
  other: "used as a button, or drawn in the page itself",
} as const;
const REASONS = Object.keys(LEFT) as (keyof typeof LEFT)[];

const Num = z.number().finite();
const Size = z.tuple([Num, Num]);
const Left = z.partialRecord(z.enum(REASONS), Num);
/** All that are off, each by what it is known by on every page: its address without its fragment, or what it is called where none is told, and no more than `MOST_CALLED` of those. Never shown. */
const Ids = z.array(z.string().max(5_000)).max(2_000).optional();
/** `what`: what the page is said to say of it, two of its texts at most, uncut (`told` in `probes.ts`). `address`: of the web, whole, or `TOO_LONG`; none where it is written into the page. */
const Picture = z.object({ what: z.string().max(5_000), address: z.string().max(2_000), place: z.object({ top: Num, left: Num, width: Num, height: Num }) });
/** `file`: the size of its file, where the browser gives that. */
const Drawn = Picture.extend({ drawn: Size, file: Size.optional() });
const Heavy = Drawn.extend({ bytes: Num, mayMove: z.boolean() });
export type Heavy = z.infer<typeof Heavy>;
/**
 * What may be measured, and no more: read again outside the page before any of it is used. Of each of the three: how
 * many were judged by it, how many of these are off, the first of those, and how many were not judged, by reason.
 */
const PicturesRead = z.object({
  count: Num,
  /** Whether every picture was looked at. */
  whole: z.boolean(),
  /** `high`: how high it would be in its own shape, at the width it is drawn at. */
  shape: z.object({ judged: Num, off: Num, list: z.array(Drawn.extend({ high: Num })).max(5), left: Left, ids: Ids }),
  weight: z.object({ judged: Num, off: Num, list: z.array(Heavy).max(5), left: Left, ids: Ids }),
  /** `byFile`: it is described, and by a file's name alone. */
  description: z.object({ judged: Num, off: Num, list: z.array(Picture.extend({ byFile: z.boolean() })).max(5), left: Left, ids: Ids }),
  /** Of the files that came: how many took long, the slowest first with how long in seconds, and how many the browser has no record of asking for. */
  took: z.object({ slow: Num, list: z.array(Picture.extend({ seconds: Num })).max(3), unknown: Num, ids: Ids }),
  /** The largest picture the page drew before the run acted on it, where it was asked for late: when it was drawn and when it was asked for, in seconds since the page began to come. */
  late: Picture.extend({ seconds: Num, asked: Num }).optional(),
  /** When this page was opened, by the browser's own clock, and the path it is at: for telling whether two looks were at the same one. Never shown. */
  page: z.string(),
  /** The addresses of the files in it that have more bytes than `HEAVY`, whether or not these are too many, without their fragments. Never shown. */
  large: z.array(z.string().max(2_000)).max(2_000),
});
export type Pictures = z.infer<typeof PicturesRead>;

/** Told in the place of an address that is too long. No address reads so. */
const TOO_LONG = "too long";

/**
 * Measures the pictures of the page as it is now. `acted`: when the run first acted on the page, in milliseconds since it was opened. Runs in the page, in the run's own world of script (`measuredApart`
 * in `probes.ts`), so it uses nothing from outside itself, and changes nothing there. How many it looks at is bounded,
 * and so is the time it takes.
 */
export const measurePictures = ({ nameOf, whereOf, placeOf, shownAt }: Hands, brought: readonly Brought[], phone: boolean, heavyFrom: number, acted: number): Pictures => {
  const until = performance.now() + 400;
  /** The most that are looked at, and the most of each kind that are handed on. */
  const [MOST, LISTED] = [2_000, 5];
  /** An icon is no larger than this, each way. */
  const ICON = 48;
  /** More bytes than `heavyFrom` are too many where they are over so many for each dot, which is more than a photo takes that is saved with care. */
  const BYTES_A_DOT = 0.3;
  /** A picture that took more seconds than this to come is told, and so many of them by name. One was asked for late where that was so many seconds after the page began to come. */
  const [LONG, NAMED, LATE] = [2.5, 3, 1];
  // Dense screens need more dots than this run's window has: two each way are allowed for, three on a phone, or its own where it has more.
  const dots = Math.max(phone ? 3 : 2, devicePixelRatio) ** 2;

  const known = new Map(brought.map(([address, bytes, kind]) => [address, { bytes, kind }]));
  const ids: Record<"shape" | "description", string[]> = { shape: [], description: [] };
  const shape: Pictures["shape"] = { judged: 0, off: 0, list: [], left: {}, ids: ids.shape };
  const weight: Pictures["weight"] = { judged: 0, off: 0, list: [], left: {} };
  const description: Pictures["description"] = { judged: 0, off: 0, list: [], left: {}, ids: ids.description };
  const leave = (why: keyof Pictures["shape"]["left"], ...of: { left: Pictures["shape"]["left"] }[]): void => {
    for (const { left } of of) left[why] = (left[why] ?? 0) + 1;
  };

  /** The address a picture was asked for by, whole, with its fragment. */
  const addressOf = (element: Element): string => (element instanceof HTMLImageElement && element.currentSrc) || String((element as Partial<HTMLInputElement>).src || "");
  /** What is told of one. Its address is never cut: a secret in it that is cut in two is not known again where secrets are taken out. One that is too long is not told. */
  const pictureOf = (element: Element) => {
    const address = addressOf(element);
    return { what: `${nameOf(element)}${whereOf(element)}`, address: !/^https?:/i.test(address) ? "" : address.length <= 2_000 ? address : "too long", place: placeOf(element.getBoundingClientRect()) };
  };

  /** What a picture is known by (`Ids`), as `idOf` outside the page has it. To read what one is called takes long on a large page: past `MOST_CALLED` of them it is not read, and nothing is given. */
  const MOST_CALLED = 50;
  let called = 0;
  const idOf = (element: Element, address = addressOf(element).split("#", 1)[0]!): string[] => (/^https?:/i.test(address) && address.length <= 2_000 ? [address] : ++called > MOST_CALLED ? [] : [`${nameOf(element)}${whereOf(element)}`]);

  /** Whether words are a file's name and nothing more: they end as one does, or the file's own name begins with them and they read as one that a camera or a program gave. */
  const isFileName = (words: string, address: string): boolean => {
    if (/^\S+\.(?:jpe?g|png|gif|webp|avif|svg|bmp|tiff?|heic)$/i.test(words)) return true;
    let file = "";
    try {
      file = decodeURIComponent(new URL(address).pathname.split("/").pop()!);
    } catch {
      return false;
    }
    return file.startsWith(words) && (words.includes("_") || /^(?:img|dscn?|pxl|image|photo|picture|screenshot)[- ]?\d+$/i.test(words));
  };
  /** What is wrong with how a picture is described to someone who cannot see it (WCAG 1.1.1), if anything is: it has a name, from wherever a browser takes one, or says that it is decoration. */
  const undescribed = (element: Element, address: string): "none" | "by file" | undefined => {
    const says = (name: string) => (element.getAttribute(name) ?? "").trim();
    if (says("aria-labelledby").split(/\s+/, 20).some((id) => id !== "" && /\S/.test(`${document.getElementById(id)?.textContent ?? ""}${document.getElementById(id)?.getAttribute("aria-label") ?? ""}`))) return undefined;
    const button = element instanceof HTMLInputElement;
    const picture = element instanceof HTMLImageElement;
    const name = says("aria-label") || (picture || button ? says("alt") : "") || says("title");
    if (name !== "") return isFileName(name, address) ? "by file" : undefined;
    // A button does something, so it is no decoration, whatever it says.
    if (button) return Array.from(element.labels ?? []).some((label) => /\S/.test(label.textContent ?? "")) ? undefined : "none";
    if ((picture && element.hasAttribute("alt")) || /^(?:none|presentation)$/i.test(says("role"))) return undefined;
    return element instanceof SVGElement && /\S/.test(element.querySelector(":scope > title")?.textContent ?? "") ? undefined : "none";
  };

  /** How much larger or smaller the page draws a picture than its own size says: by its zoom, and by the scale of it and of all it stands in. How it is turned is no part of that, nor is the room around it. */
  const scaledBy = (image: HTMLElement): number => {
    let by = (image as Element & { currentCSSZoom?: number }).currentCSSZoom ?? 1;
    // Asked of the browser itself: a form has its fields by their names, and one may be named as that is.
    for (let at: Element | null = image; at; at = Reflect.get(Node.prototype, "parentElement", at)) {
      const { transform, scale } = getComputedStyle(at);
      const { a, b, c, d } = new DOMMatrix(transform === "none" ? "" : transform);
      const [x = 1, y = x] = scale === "none" ? [] : scale.split(" ").map(Number);
      by *= Math.sqrt(Math.abs((a * d - b * c) * x * y));
    }
    // Not by clearly more than it has grown on the screen (its own size is in whole dots): a scale does nothing on what stands in a line of text, and distance takes some of it back.
    const box = image.getBoundingClientRect();
    const grown = Math.sqrt((box.width * box.height) / (image.offsetWidth * image.offsetHeight));
    return grown < 0.95 * by ? grown : by;
  };

  /** Each file that may be too heavy, where it is drawn at its largest. `drawn`: the room it takes on the screen. `room`: how many dots of the page all of the picture takes at that size, also what is cut off. */
  const weighty = new Map<string, { image: HTMLImageElement; drawn: [number, number]; file: { file?: [number, number] }; room: number }>();
  /** How long each file took from when the page first asked for it, in seconds as they are told, by the browser's own record of its requests. */
  const asked = new Map<string, number>();
  const askedAt = new Map<string, number>();
  for (const { name, startTime, responseEnd } of performance.getEntriesByType("resource") as PerformanceResourceTiming[]) {
    const address = name.split("#", 1)[0]!;
    if (asked.has(address)) continue;
    asked.set(address, Math.round((responseEnd - startTime) / 100) / 10);
    askedAt.set(address, startTime);
  }
  /** Each file that came, where it is drawn first. */
  const came = new Map<string, HTMLImageElement>();
  const all = document.querySelectorAll('img, input[type="image" i], [role="img" i]');
  let count = 0;
  let whole = all.length <= MOST;
  for (const element of Array.from(all).slice(0, MOST)) {
    if (performance.now() >= until) {
      whole = false;
      break;
    }
    const box = element.getBoundingClientRect();
    // Smaller than anything a visitor would look at: a counting picture, a spacer.
    if (box.width < 8 || box.height < 8 || !shownAt(element)) continue;
    count += 1;
    const image = element instanceof HTMLImageElement ? element : undefined;
    // Without its fragment, which is asked of no website.
    const address = addressOf(element).split("#", 1)[0]!;
    const small = box.width <= ICON && box.height <= ICON;

    if (small && !(element instanceof HTMLInputElement)) leave("small", description);
    else {
      description.judged += 1;
      const wrong = undescribed(element, address);
      if (wrong) {
        description.off += 1;
        ids.description.push(...idOf(element));
        if (description.list.length < LISTED) description.list.push({ ...pictureOf(element), byFile: wrong === "by file" });
      }
    }

    if (!image) {
      leave("other", shape, weight);
      continue;
    }
    const { naturalWidth: wide, naturalHeight: high } = image;
    const inline = !/^https?:/i.test(address);
    if (!image.complete || wide === 0 || high === 0) {
      leave("away", shape, weight);
      continue;
    }
    if (!inline && !came.has(address)) came.set(address, image);
    const file = inline ? undefined : known.get(address);
    const kind = /^data:image\/svg/i.test(address) || (!inline && /\.svg$/i.test(address.split("?", 1)[0]!)) ? "lines" : /^data:image\/gif/i.test(address) || (!inline && /\.gif$/i.test(address.split("?", 1)[0]!)) ? "moving" : file?.kind;
    if (kind === "lines") {
      leave("lines", shape, weight);
      continue;
    }
    const style = getComputedStyle(image);
    /** The room the picture is drawn in: without borders and padding, and as it is before the page turns it or scales it. */
    const inner = (side: "width" | "height", ends: readonly string[]): number =>
      parseFloat(style[side]) - (style.boxSizing === "border-box" ? ends.reduce((sum, end) => sum + parseFloat(style.getPropertyValue(`padding-${end}`)) + parseFloat(style.getPropertyValue(`border-${end}-width`)), 0) : 0);
    const drawn: [number, number] = [inner("width", ["left", "right"]), inner("height", ["top", "bottom"])];
    if (!(drawn[0] > 0 && drawn[1] > 0)) {
      leave("unclear", shape, weight);
      continue;
    }
    // Of a picture that the page offers in several sizes the browser gives the size it is meant to be drawn at, in whole dots, and not the file's.
    const offered = image.srcset !== "" || (image.parentElement instanceof HTMLPictureElement && image.parentElement.querySelector("source[srcset]") !== null);
    const size: { file?: [number, number] } = offered ? {} : { file: [wide, high] };

    // Clearly another shape: more than a tenth off, and more than a few pixels, on the side that is off.
    const off = (is: number, meant: number) => Math.abs(is - meant) > 4 && Math.abs(is - meant) > 0.1 * Math.max(is, meant);
    const own = (drawn[0] * high) / wide;
    if (small) leave("small", shape);
    else if (offered && Math.min(wide, high) < 16) leave("unclear", shape);
    else if (style.objectFit !== "fill" || !off(drawn[1], own) || !off(drawn[0], (drawn[1] * wide) / high)) shape.judged += 1;
    // A line or a wash that is stretched over its place, and a small or blurred stand-in until the picture comes.
    else if (image.getAttribute("alt")?.trim() === "" || /^(?:none|presentation)$/i.test(image.getAttribute("role") ?? "") || Math.min(wide, high) < 16 || (drawn[0] >= 4 * wide && drawn[1] >= 4 * high) || style.filter.includes("blur")) leave("meant", shape);
    else {
      shape.judged += 1;
      shape.off += 1;
      ids.shape.push(...idOf(image));
      if (shape.list.length < LISTED) {
        const by = scaledBy(image);
        shape.list.push({ ...pictureOf(image), drawn: [drawn[0] * by, drawn[1] * by], ...size, high: own * by });
      }
    }

    if (kind === "moving") leave("moving", weight);
    else if (inline) leave("inline", weight);
    else if (!file) leave("unknown", weight);
    else {
      weight.judged += 1;
      if (file.bytes <= heavyFrom) continue;
      const scale = style.objectFit === "cover" ? Math.max(drawn[0] / wide, drawn[1] / high) : style.objectFit === "none" ? 1 : undefined;
      // Where the page draws it larger yet, it needs the dots of that; where smaller, it may be made to grow.
      const by = scaledBy(image);
      const room = (scale === undefined ? drawn[0] * drawn[1] : wide * high * scale ** 2) * Math.max(1, by) ** 2;
      if (room > (weighty.get(address)?.room ?? 0)) weighty.set(address, { image, drawn: [drawn[0] * by, drawn[1] * by], file: size, room });
    }
  }

  const heavy = Array.from(weighty, ([address, one]) => ({ address, ...one, ...known.get(address)! })).filter((one) => one.bytes > one.room * dots * BYTES_A_DOT).sort((one, other) => other.bytes - one.bytes);
  weight.off = heavy.length;
  weight.ids = heavy.flatMap(({ image }) => idOf(image));
  weight.list = heavy.slice(0, LISTED).map(({ image, drawn, file, bytes, kind }) => ({ ...pictureOf(image), drawn, ...file, bytes, mayMove: kind === "may move" }));
  const timed = Array.from(came, ([address, image]) => ({ image, seconds: asked.get(address) }));
  const slow = timed.flatMap(({ image, seconds }) => (seconds !== undefined && seconds > LONG ? [{ image, seconds }] : [])).sort((one, other) => other.seconds - one.seconds);
  const unknown = timed.filter(({ seconds }) => seconds === undefined).length;
  const took: Pictures["took"] = { slow: slow.length, list: slow.slice(0, NAMED).map(({ image, seconds }) => ({ ...pictureOf(image), seconds })), unknown, ids: slow.flatMap(({ image }) => idOf(image)) };

  /** When a picture was asked for and when it had come. One that a script fetched is shown by an address of its own: it is the first that any script fetched, or a later one. */
  const cameBy = (address: string): { from: number; to: number } | undefined => {
    if (askedAt.has(address)) return { from: askedAt.get(address)!, to: askedAt.get(address)! + asked.get(address)! * 1_000 };
    if (!address.startsWith("blob:")) return undefined;
    const fetched = (performance.getEntriesByType("resource") as (PerformanceResourceTiming & { contentType?: string })[]).filter(({ initiatorType, contentType }) => /^(?:fetch|xmlhttprequest)$/.test(initiatorType) && /^image\//i.test(contentType ?? ""));
    return fetched.length === 0 ? undefined : { from: Math.min(...fetched.map(({ startTime }) => startTime)), to: Math.min(...fetched.map(({ responseEnd }) => responseEnd)) };
  };
  /**
   * The largest picture the page drew by itself, where it came late because the page asked for it late, and not because it
   * took long or because the page had it in time and held it back (a fade, a loading screen). The browser notes each
   * thing it draws in the window that is larger than all before, until somebody acts on the page. Nothing is said of one
   * that follows another picture of half its size or more, as the next of a row of slides does, nor of one that
   * stands over the page, as an offer does.
   */
  const latest = (): Pictures["late"] => {
    type Entry = PerformanceEntry & { element: Element | null; url: string; size: number };
    const reader = new PerformanceObserver(() => undefined);
    reader.observe({ type: "largest-contentful-paint", buffered: true });
    const drew = (reader.takeRecords() as Entry[]).filter(({ startTime }) => startTime < acted);
    reader.disconnect();
    const last = drew.pop();
    const image = last?.element;
    if (!last || !(image instanceof HTMLImageElement) || addressOf(image) !== last.url || !shownAt(image)) return undefined;
    // A fiftieth of the window at least: a smaller one is not what a visitor waits for.
    if (last.size < (innerWidth * innerHeight) / 50 || drew.some(({ url, size }) => url !== "" && size >= last.size / 2)) return undefined;
    // Asked of the browser itself: a form has its fields by their names, and one may be named as that is.
    if (Element.prototype.closest.call(image, "dialog, [role=dialog], [role=alertdialog], [aria-modal=true]")) return undefined;
    for (let at: Element | null = image; at; at = Reflect.get(Node.prototype, "parentElement", at)) if (getComputedStyle(at).position === "fixed") return undefined;
    // From when the page began to come: how long the website thinks about a page is not its picture's doing.
    const began = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming).responseStart;
    const since = (moment: number) => Math.round((moment - began) / 100) / 10;
    const address = last.url.split("#", 1)[0]!;
    const by = cameBy(address);
    if (!by || since(by.from) < LATE || since(by.to) <= LONG || (asked.get(address) ?? 0) > LONG) return undefined;
    return { ...pictureOf(image), seconds: since(last.startTime), asked: since(by.from) };
  };
  let late: Pictures["late"];
  try {
    late = latest();
  } catch {
    // A browser that keeps no such record: nothing is said of it, and the rest stands without it.
  }
  return { count, whole, shape, weight, description, took, ...(late ? { late } : {}), page: `${performance.timeOrigin} ${location.pathname}`, large: [...weighty.keys()].filter((address) => address.length <= 2_000) };
};

/**
 * The pictures with far too many bytes that the page showed at an earlier look at it and does not show now, for a step,
 * or the page by itself, may have put another in their place. `seen`: what earlier looks found, by address, which this one is added to. One that a
 * later look finds large enough for its bytes is not kept.
 */
export function noLongerShown(measured: unknown, seen: Map<string, { page: string; one: Heavy }>): Heavy[] {
  const read = PicturesRead.safeParse(measured).data;
  if (!read) return [];
  for (const address of read.large) seen.delete(address);
  for (const one of read.weight.list) if (one.address !== "" && one.address !== TOO_LONG) seen.set(one.address.split("#", 1)[0]!, { page: read.page, one });
  return [...seen].flatMap(([address, { page, one }]) => (page === read.page && !read.large.includes(address) ? [one] : []));
}

type One = z.infer<typeof Picture>;
const untold = ({ address }: One): boolean => address === "" || address === TOO_LONG;
const idOf = (one: One): string => knownBy(untold(one) ? one.what : one.address.split("#", 1)[0]!);

/** Whether every picture of the page was looked at. */
export const picturesWhole = (measured: unknown): boolean => PicturesRead.safeParse(measured).data?.whole === true;

/** What is off among them, a kind each, for an agent that did not call `inspect` (`told.ts`): the same measurement, by the same rules. `scrub` and `named` are as in `picturesWords`, cut to a length. */
export function picturesOff(measured: unknown, { scrub, named }: { scrub: (words: string, most: number) => string; named: (address: string, most: number) => string }): Off[] {
  const read = PicturesRead.safeParse(measured).data;
  if (!read) return [];
  const { shape, weight, description, took, late } = read;
  const of = (one: One, most: number) => `${scrub(one.what, most)}${untold(one) ? "" : ` (${named(one.address, most)})`}`;
  const size = (wide: number, high: number) => `${Math.round(wide)}×${Math.round(high)}px`;
  /** `its`: what is off with one, and `their`: with more. `lead`: what the one that is named stands for. */
  const kind = <Each extends One>(name: string, { ids = [], list, off }: { ids?: string[] | undefined; list: readonly Each[]; off: number }, [its, their = its]: string[], lead: string, more: (one: Each) => string): Off => ({
    kind: name,
    ids: ids.map(knownBy),
    line: (news, most) => {
      const one = list.find((each) => news.includes(idOf(each)));
      const [many, by] = news.length === 1 ? [`1 picture ${its}`, ":"] : [`${ids.length < off ? "at least " : ""}${news.length} pictures ${their}`, `, ${lead}`];
      return `${many}${one ? `${by} ${of(one, most)}${more(one)}` : ""}.`;
    },
  });
  const askew = ({ drawn: [, is], high }: (typeof shape.list)[number]) => Math.max(is / high, high / is);
  return [
    kind("shape", { ...shape, list: [...shape.list].sort((one, other) => askew(other) - askew(one)) }, ["out of its own shape", "out of their own shape"], "such as", ({ drawn: [wide, is], high }) => `, drawn at ${size(wide, is)} where its own shape would be ${size(wide, high)}`),
    kind("weight", weight, ["with far more bytes than its size needs", "with far more bytes than their size needs"], "the heaviest", ({ bytes, drawn, mayMove }) => `, ${Math.round(bytes / 1_000).toLocaleString("en-GB")} kB at ${size(...drawn)}${mayMove ? " (it may move, which takes more)" : ""}`),
    kind("description", description, ["with no description"], "such as", ({ byFile }) => (byFile ? ", described by a file's name alone" : "")),
    kind("took", { ...took, off: took.slow }, ["that took over 2.5 s to come (on this run's line)"], "the slowest", ({ seconds }) => `, ${seconds.toFixed(1)} s`),
    ...(late ? [{ kind: "late", ids: [idOf(late)], line: (_: unknown, most: number) => `The largest picture came late: ${of(late, most)}, asked for after ${late.asked.toFixed(1)} s and drawn at ${late.seconds.toFixed(1)} s (this means nothing where slides change by themselves).` }] : []),
  ].filter(({ ids }) => ids.length > 0);
}

/** Room for all of it, in characters: beside the room of what is told of the page already, and never out of that. */
export const MOST_OF_PICTURES = 3_500;

/**
 * What was measured, in words for the agent. `scrub` and `named` set words and addresses of the page's in quotes, with
 * every secret taken out, and `at` says where on the page something is. `gone`: those with far too many bytes that it shows no more (`noLongerShown`).
 */
export function picturesWords(measured: unknown, { scrub, named, at }: { scrub: (words: string) => string; named: (address: string) => string; at: (place: Place) => string }, gone: readonly Heavy[] = []): string {
  const read = PicturesRead.safeParse(measured);
  if (!read.success) return "Pictures measured for shape, weight and description: none, for they could not be measured just now.";
  const { count, whole, shape, weight, description, took, late } = read.data;
  const head = `Pictures measured for shape, weight and description: ${count === 0 ? (whole ? "none on this page" : "none of those it got to") : count}${whole ? "" : ", and not all of this page's: measuring stopped at its limit of time or number"}. (Places to look at too. Not looked at: any not shown now, any less than 8px wide or high, pictures set as a background, any inside a frame or a component of its own, any marked as hidden from screen readers, and drawings (svg) that do not say they are a picture.)`;
  if (count === 0 && gone.length === 0) return head;

  const size = ([wide, high]: readonly [number, number]) => `${Math.round(wide)}×${Math.round(high)}px`;
  const of = ({ what, address }: One) => `${scrub(what)}${address === TOO_LONG ? " (its address is too long to be told)" : address === "" ? "" : ` (${named(address)})`}`;
  const parts = [
    {
      ...shape,
      heading: "Pictures drawn out of their own shape (squeezed or stretched by more than a tenth, by this run's own rough rule)",
      list: shape.list.map((one) => `${of(one)} is drawn at ${size(one.drawn)}${one.file ? `, and its file is ${size(one.file)}` : ""}: at that width it would be ${Math.round(one.high)}px high; ${at(one.place)}.`),
    },
    {
      ...weight,
      heading: "Pictures with far more bytes than their size on the screen needs, also on a dense screen (by this run's own rough rule)",
      off: weight.off + gone.length,
      list: [...weight.list.map((one) => [one, at(one.place)] as const), ...gone.slice(0, 5).map((one) => [one, "it was shown there at an earlier look of this run, and is not shown now"] as const)].map(([one, where]) => `${of(one)}: ${Math.round(one.bytes / 1_000).toLocaleString("en-GB")} kB, drawn at ${size(one.drawn)}${one.file ? `, from a file of ${size(one.file)}` : ""}${one.mayMove ? " (of a kind that may move, which takes more: look whether it does)" : ""}; ${where}.`),
    },
    {
      ...description,
      heading: "Pictures with no description for someone who cannot see them (WCAG 1.1.1; an empty alt says that a picture is decoration, and is not listed)",
      list: description.list.map((one) => `${of(one)}: ${one.byFile ? "described by a file's name alone" : "no alt text and no other name"}; ${at(one.place)}.`),
    },
  ];
  const slow = { list: took.list.map((one) => `${of(one)}: ${one.seconds.toFixed(1)} s; ${at(one.place)}.`) };
  /** How long they took to come, where there is anything to tell. A record that is full lacks the slowest, for each is written down as it ends: so what is not known is told too. */
  const ofTime = () => [
    ...(took.slow > 0
      ? [[`${took.slow} picture${took.slow === 1 ? "" : "s"} took over 2.5 s to come, from when the page asked for ${took.slow === 1 ? "it" : "them"} (on this run's machine and line; waiting behind other files counts)${took.slow > 1 ? ", the slowest first" : ""}${slow.list.length > 0 ? ":" : "."}`, ...slow.list.map((line) => `- ${line}`)].join("\n")]
      : []),
    ...(late ? [`The largest picture the page drew before this run acted on it came late: ${of(late)} was drawn ${late.seconds.toFixed(1)} s after the page began to come, and the page did not ask for it before ${late.asked.toFixed(1)} s; ${at(late.place)}. (If what stands there changes by itself, as slides do, this means nothing.)`] : []),
    ...(took.unknown > 0 ? [`How long ${took.unknown} picture${took.unknown === 1 ? "" : "s"} took to come is not known: the browser has no record of ${took.unknown === 1 ? "its request" : "their requests"}.`] : []),
  ];
  // None is said to be well that was not judged, so each goes with how many were, and with why the others were not.
  const said = () => [head, ...parts.map(({ heading, judged, off, list, left }) => {
    const others = REASONS.flatMap((why) => (left[why] ? [`${left[why]} ${LEFT[why]}`] : []));
    return [
      `${heading}:`,
      ...list.map((line) => `- ${line}`),
      ...(off === 0 ? [judged === 0 ? "- none was judged." : `- none found (${judged} judged).`] : off > list.length ? [`- ${list.length > 0 ? "and " : ""}${off - list.length} more.`] : []),
      ...(others.length > 0 ? [`- not judged: ${others.join(", ")}.`] : []),
    ].join("\n");
  }), ...ofTime()].join("\n\n");
  // The longest list gives way first, from its end, and of two as long the one that says how long they took.
  while (said().length > MOST_OF_PICTURES) {
    const longest = [slow, ...parts].reduce((one, other) => (other.list.length > one.list.length ? other : one));
    if (longest.list.length === 0) break;
    longest.list.pop();
  }
  return said();
}
