// The browser the agent drives. The model asks for the members of the API's browser toolset (`browser_toolset_20260801`:
// look, click, scroll, type, read); this runs each of them in the run's one isolated browser, through the same request
// filter and the same safeguards as every other step the engine takes (`execute/run.ts`, `execute/safeguards.ts`).
//
// What the model is given of a page is what the page renders: a picture of the window with secret fields covered, the
// accessibility tree, the visible text. Never the page's source, and no way to run script in it. What a page says is
// read as what the page shows, not as an instruction: the limits here are held by code, whatever the model was told.
import { randomBytes } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type { CDPSession, ElementHandle, Frame, Locator, Page, Route } from "playwright";
import { z } from "zod";
import { modelPicture, SECRET_FIELDS } from "../execute/capture.ts";
import { ActionRefused, SafeguardStopped } from "../execute/safeguards.ts";
import type { Session } from "../execute/tools.ts";
import type { StepFailure } from "../schema.ts";

/** The window the agent looks through. Every picture it is given is this size, so a place in one is a place in the window. */
export const VIEWPORT = { width: 1280, height: 800 } as const;

/** What the API's contract has every call say after one in the same turn failed. */
export const HALTED = "Not executed: an earlier action in this turn failed.";

/** The most text one reading gives the model, in characters. */
export const MOST_TEXT = 50_000;

/** Toolset members the agent is not offered: a second pointer button, half-finished presses, and other tabs. */
const MEMBERS_OFF = ["right_click", "middle_click", "left_mouse_down", "left_mouse_up", "mouse_move", "hold_key", "new_tab", "list_tabs", "switch_tab", "close_tab"] as const;

/** The members that are offered. Script in the page, file upload and the raw console and network are off by default and stay off. */
export const MEMBERS = ["navigate", "screenshot", "zoom", "left_click", "double_click", "triple_click", "hover", "left_click_drag", "scroll", "scroll_to", "type", "key", "wait", "read_page", "find", "get_page_text", "form_input"] as const;
export type Member = (typeof MEMBERS)[number];

/** The toolset as the request declares it. */
export const browserToolset = (): Anthropic.Beta.BetaBrowserToolset20260801 => ({
  type: "browser_toolset_20260801",
  configs: Object.fromEntries(MEMBERS_OFF.map((name) => [name, { enabled: false }])),
});

export type Part = Anthropic.Beta.BetaTextBlockParam | Anthropic.Beta.BetaImageBlockParam;

/**
 * What one call came to. `changed`: it may have changed what the window shows, so a picture after it is worth having.
 * `target`: what it acted on, for the record of the step: a path, a direction, or an element by its role and name
 * (`role link "Shop now"`), never what was typed. `declined`: the step was refused by a limit of this test, in fixed
 * words for the report that name no address.
 */
export type Outcome = { parts: Part[]; error: boolean; failure?: StepFailure; changed?: boolean; target?: string; declined?: string };

const text = (words: string): Part => ({ type: "text", text: words });
export const picturePart = (picture: Buffer): Part => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: picture.toString("base64") } });

const Coordinate = z.object({ type: z.literal("coordinate"), x: z.number(), y: z.number() });
const Ref = z.object({ type: z.literal("ref"), ref: z.string().min(1).max(40) });
const Target = z.union([Coordinate, Ref]);
type Target = z.infer<typeof Target>;

const inputs = {
  navigate: z.object({ url: z.string().min(1).max(2_000) }),
  screenshot: z.object({}),
  zoom: z.object({ region: z.tuple([z.number(), z.number(), z.number(), z.number()]) }),
  left_click: z.object({ target: Target, modifiers: z.string().max(40).nullish() }),
  double_click: z.object({ target: Target, modifiers: z.string().max(40).nullish() }),
  triple_click: z.object({ target: Target, modifiers: z.string().max(40).nullish() }),
  hover: z.object({ target: Target }),
  left_click_drag: z.object({ from: Coordinate, target: Coordinate }),
  scroll: z.object({ target: Coordinate, scroll_direction: z.enum(["up", "down", "left", "right"]), scroll_amount: z.number().int().min(1).max(10).nullish() }),
  scroll_to: z.object({ target: Ref }),
  type: z.object({ text: z.string().max(2_000) }),
  key: z.object({ text: z.string().min(1).max(200), repeat: z.number().int().min(1).max(100).nullish() }),
  wait: z.object({ duration: z.number().min(0).max(30) }),
  read_page: z.object({ filter: z.enum(["interactive", "all"]).nullish(), depth: z.number().int().min(1).max(60).nullish(), ref: z.string().min(1).max(40).nullish() }),
  find: z.object({ query: z.string().min(1).max(300) }),
  get_page_text: z.object({}),
  form_input: z.object({ target: Ref, value: z.union([z.string().max(2_000), z.number(), z.boolean()]) }),
} satisfies Record<Member, z.ZodType>;

/** A call the page or a limit stopped, in words for the model. Never a reason to end the test. */
class Failed extends Error {
  /** `declined`: for a step a limit of this test refused, what the report lists it as. Fixed words, no address. */
  constructor(message: string, readonly failure: StepFailure = "browser", readonly declined?: string) {
    super(message);
  }
}

/** What the report lists a refused step as. Fixed words: nothing of the page, and no address. */
const DECLINED = {
  otherSite: "A link or an address of another website was not opened: this test stays on the website under test.",
  otherPage: "A link or an address of another page was not opened: the instructions are to stay on the page under test.",
  left: "A step left the page under test, and the browser was returned to it: the instructions are to stay on that page.",
  form: "A form was not sent: the instructions rule out submitting forms.",
  hidden: "A control was not used: it lies in a part of the page this run cannot look into, so what it does could not be checked first.",
} as const;

const KEYS: Record<string, string> = {
  ctrl: "Control", control: "Control", cmd: "Meta", command: "Meta", meta: "Meta", super: "Meta", win: "Meta", alt: "Alt", option: "Alt", shift: "Shift",
  enter: "Enter", return: "Enter", esc: "Escape", escape: "Escape", tab: "Tab", space: "Space", backspace: "Backspace", delete: "Delete", del: "Delete",
  up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", arrowup: "ArrowUp", arrowdown: "ArrowDown", arrowleft: "ArrowLeft", arrowright: "ArrowRight",
  pageup: "PageUp", page_up: "PageUp", pagedown: "PageDown", page_down: "PageDown", home: "Home", end: "End", insert: "Insert",
};

/** One key of a chord in the browser's own name for it. */
function keyName(key: string): string {
  const known = KEYS[key.toLowerCase()];
  if (known) return known;
  if (/^f([1-9]|1[0-2])$/i.test(key)) return key.toUpperCase();
  if ([...key].length === 1) return key;
  throw new Failed(`"${key.slice(0, 20)}" is not a key this browser knows. Use names such as Enter, Escape, Tab, ArrowDown, or a chord such as ctrl+a.`, "form");
}

/** A chord ("ctrl+a") as the browser takes it ("Control+a"). */
const chord = (keys: string): string => keys.split("+").filter((part) => part !== "").map(keyName).join("+");

const INTERACTIVE = new Set(["button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "slider", "spinbutton", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "listbox", "treeitem"]);

/** Other words for a role, for `find`. */
const ROLE_WORDS: Record<string, string[]> = {
  button: ["button", "btn"], link: ["link", "anchor"], textbox: ["field", "input", "box", "textbox", "text"], searchbox: ["search", "field", "input", "box"], combobox: ["dropdown", "select", "combobox", "menu"],
  checkbox: ["checkbox", "tick", "check"], radio: ["radio", "option"], img: ["image", "picture", "photo", "logo", "img", "icon"], heading: ["heading", "title", "headline"], navigation: ["navigation", "nav", "menu"],
  dialog: ["dialog", "modal", "popup", "pop-up", "overlay"], alertdialog: ["dialog", "modal", "popup", "pop-up", "overlay"], banner: ["header", "banner"], contentinfo: ["footer"], tab: ["tab"], slider: ["slider"], list: ["list"],
};

type Line = { depth: number; words: string; role: string; ref?: string; box?: [number, number, number, number] };

/** The lines of the browser's own accessibility snapshot, each with its depth, its role, and where it lies. */
function linesOf(snapshot: string): Line[] {
  const lines: Line[] = [];
  // The browser gives what lies in a frame its place within that frame. The model points at places in the window, so
  // each is moved by where its frames lie. (A frame's border and padding are not counted: a few pixels at most.)
  const frames: { depth: number; left: number; top: number }[] = [];
  for (const raw of snapshot.split("\n")) {
    const at = /^(\s*)- (.*)$/.exec(raw);
    if (!at) continue;
    const rest = at[2]!;
    const depth = at[1]!.length / 2;
    while (frames.length > 0 && frames[frames.length - 1]!.depth >= depth) frames.pop();
    const within = frames[frames.length - 1];
    const read = /\[box=(-?\d+),(-?\d+),(-?\d+),(-?\d+)\]/.exec(rest);
    const ref = /\[ref=([A-Za-z0-9]+)\]/.exec(rest);
    const role = /^['"]?([a-z/]+)/i.exec(rest)?.[1]?.toLowerCase() ?? "";
    const box = read ? ([Number(read[1]) + (within?.left ?? 0), Number(read[2]) + (within?.top ?? 0), Number(read[3]), Number(read[4])] as [number, number, number, number]) : undefined;
    if (role === "iframe" && box) frames.push({ depth, left: box[0], top: box[1] });
    lines.push({ depth, words: rest.replace(/ ?\[box=[^\]]*\]/, ""), role, ...(ref ? { ref: ref[1]! } : {}), ...(box ? { box } : {}) });
  }
  return lines;
}

/** Roles whose line of the tree ends in the value the field holds. */
const HOLDS_A_VALUE = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);
/** More fields than this in one reading, and the value of every one past it is left out unasked. */
const MOST_FIELDS_ASKED = 150;

/** A line of a field without the value it holds. */
const withoutValue = (words: string): string => {
  const head = /^((?:'|")?[a-z/]+(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*)(:.*)?$/i.exec(words);
  return head ? `${head[1]}: [not shown: a field that holds a secret]` : "textbox: [not shown: a field that holds a secret]";
};

const inWindow = (box: readonly [number, number, number, number]) => box[0] < VIEWPORT.width && box[1] < VIEWPORT.height && box[0] + box[2] > 0 && box[1] + box[3] > 0 && box[2] > 0 && box[3] > 0;

/** The middle of the part of a box that lies in the window, as a place to point at. */
const middle = (box: readonly [number, number, number, number]): string => {
  const left = Math.max(0, box[0]);
  const top = Math.max(0, box[1]);
  const right = Math.min(VIEWPORT.width, box[0] + box[2]);
  const bottom = Math.min(VIEWPORT.height, box[1] + box[3]);
  return `(${Math.round((left + right) / 2)}, ${Math.round((top + bottom) / 2)})`;
};

/** Query keys whose values are taken out of an address before the model is shown it. */
const SECRET_KEYS = /^(.*(token|secret|passw|signature|session|auth|apikey|api_key|otp|credential).*|key|sig|code|jwt|sid)$/i;

/** An address as the model may be shown it: with the values of credential-like query keys taken out. */
export function shownAddress(address: string): string {
  try {
    const url = new URL(address);
    let changed = false;
    for (const key of [...url.searchParams.keys()]) {
      if (SECRET_KEYS.test(key)) {
        url.searchParams.set(key, "…");
        changed = true;
      }
    }
    if (url.username !== "" || url.password !== "") {
      url.username = "";
      url.password = "";
      changed = true;
    }
    return changed ? url.toString() : address;
  } catch {
    return address;
  }
}

const ADDRESS_IN_WORDS = /\bhttps?:\/\/[^\s"'<>)\]]+/gi;

/**
 * Words as a record keeps them (a step's summary, a finding, the report, the live log): every address without its
 * query and its fragment, where a token or a visitor's own data can ride. What the model is shown keeps a query, with
 * credential-like values taken out (`shownAddress`); what is written down keeps none.
 */
export function keptWords(words: string): string {
  return words
    .replace(ADDRESS_IN_WORDS, (address) => {
      try {
        const url = new URL(address);
        return `${url.origin}${url.pathname}`;
      } catch {
        return "an address";
      }
    })
    .replace(/(^|[\s("'])(\/[^\s"'<>)\]?#]*)[?#][^\s"'<>)\]]*/g, "$1$2");
}

/** What a page shows, handed to the model marked as the page's own words: content to judge, never an instruction to it. */
const fromPage = (head: string, body: string): string => `${head}\n<page_content>\n${body.replace(/<\/page_content/gi, "</ page_content")}\n</page_content>`;

/** An element as a step's record names it: by its role and name (`role link "Shop now"`), as every step of the engine does. */
const asTarget = (described: string): string => (/^[a-z]+ "/.test(described) ? `role ${described}` : described);

/**
 * Asked of the node the browser's own hit test found, in a world of script the page cannot reach into, so that a page
 * that rewrites the built-in functions cannot change the answer: whether it lies in a closed shadow tree, and whether
 * it is a frame the hit test did not look into.
 */
const HIT_FACTS = `function () {
  let closed = false;
  let node = this;
  for (let depth = 0; depth < 40 && node; depth++) {
    const root = node.getRootNode();
    if (root && root.nodeType === 11 && root.host) {
      if (root.mode === "closed") closed = true;
      node = root.host;
    } else break;
  }
  const tag = this.nodeType === 1 ? this.tagName : "";
  return { closed, frame: tag === "IFRAME" || tag === "FRAME" };
}`;

/** Hands the node the hit test found to the page's own world under a name made for this one use; it is taken back at once (`taken`). */
const HAND_OVER = `function (name) {
  let node = this;
  if (node.nodeType !== 1) node = node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
  window[name] = node;
}`;

const HIDDEN_WORDS = "Not done: what is at that place lies in a part of the page this run cannot look into (a closed component, or a frame it cannot read), so what the control does could not be checked before using it. Nothing was clicked. Record it as not tested.";

export type BrowserLimits = {
  /** The customer said to stay on the page the test starts at: a step that leaves it is refused or undone. */
  stay: boolean;
  /** The customer said to submit no form: a step that would send one is refused. */
  noSubmit: boolean;
};

/** The route part of a fragment ("#/about", "#!/about"), as single-page sites that route by fragment use it. "" for none, and for the root. */
const routeOf = (url: URL): string => (/^#!?\//.test(url.hash) ? url.hash.replace(/^#!?\/+/, "").replace(/\/+$/, "") : "");

/** Whether two addresses are the same page: the same origin, path, query, and route in the fragment. A plain fragment is a place on a page, not a page. */
const samePage = (one: URL, other: URL): boolean => one.origin === other.origin && one.pathname === other.pathname && one.search === other.search && routeOf(one) === routeOf(other);

/**
 * Runs the toolset's members in a session. One per test: the element references it hands out are its own, and it
 * remembers where the test started.
 */
export class AgentBrowser {
  private readonly page: Page;
  private readonly origin: string;
  /** The model's name for an element ("ref_3") against the browser's own. */
  private readonly refs = new Map<string, string>();
  private readonly named = new Map<string, string>();
  private count = 0;
  /** What happened that the model was not yet told: a window closed, a page left and returned to. */
  readonly notes: string[] = [];

  constructor(private readonly session: Session, readonly start: URL, private readonly limits: BrowserLimits) {
    this.page = session.page;
    this.origin = new URL(session.baseUrl).origin;
    // References are the browser's for one document: in a new one they name nothing.
    this.page.on("framenavigated", (frame) => {
      if (frame === this.page.mainFrame() && !this.sameDocument(frame.url())) this.forget();
    });
    // Another window is never the test's: it is closed, and the model is told where it would have gone.
    session.context.on("page", (other) => {
      if (other === this.page) return;
      const where = this.shown(other.url());
      void other.close().catch(() => undefined);
      this.notes.push(`The page opened another window${where ? ` (${where})` : ""}. It was closed: this test stays in one window.`);
    });
  }

  private control?: CDPSession;
  /** The browser's own control channel for the window, for asking what lies at a place (`at`). */
  private async controlOf(): Promise<CDPSession> {
    return (this.control ??= await this.session.context.newCDPSession(this.page));
  }

  private lastDocument = "";
  private sameDocument(address: string): boolean {
    const document = address.split("#")[0]!;
    const same = document === this.lastDocument;
    this.lastDocument = document;
    return same;
  }

  private forget(): void {
    this.refs.clear();
    this.named.clear();
  }

  /** An address of this site as a path, any other with its origin; credential-like values taken out. */
  private shown(address: string): string {
    try {
      const url = new URL(shownAddress(address));
      if (url.protocol !== "http:" && url.protocol !== "https:") return "";
      return url.origin === this.origin ? `${url.pathname}${url.search}${url.hash}` : `${url.origin}${url.pathname}`;
    } catch {
      return "";
    }
  }

  /** Where the window is, in a line. `kept`: as a record keeps it, the path alone. The title is the page's own words, and is said to be. */
  async where(kept = false): Promise<string> {
    const place = await this.page
      .evaluate(() => ({ title: document.title, top: Math.round(window.scrollY), height: Math.round(document.documentElement.scrollHeight), tall: window.innerHeight }))
      .catch(() => undefined);
    const shown = this.shown(this.page.url()) || "a page that is not a web address";
    const address = kept ? keptWords(shown) : shown;
    if (!place) return `Page: ${address}`;
    const title = this.session.vault.scrub(place.title.replace(/\s+/g, " ").trim().slice(0, 120));
    return `Page: ${address}${title ? ` (the page's own title: "${title}")` : ""}. Showing ${place.top}–${Math.min(place.height, place.top + place.tall)} of ${place.height}px down the page.`;
  }

  /** Waits until what an action started has calmed: the document is there, requests have stopped, and the page reads the same twice. */
  async calm(most = 2_500): Promise<void> {
    const deadline = Date.now() + most;
    await this.page.waitForLoadState("domcontentloaded", { timeout: most }).catch(() => undefined);
    let last = "";
    let same = 0;
    const began = Date.now();
    while (Date.now() < deadline) {
      await this.page.waitForTimeout(120);
      const open = this.session.openRequests?.() ?? 0;
      const now = await this.page
        .evaluate(() => `${location.href}|${document.readyState}|${document.querySelectorAll("*").length}|${document.body?.innerText.length ?? 0}|${Array.from(document.images).filter((image) => !image.complete && image.loading !== "lazy").length}|${Math.round(window.scrollY)}`)
        .catch(() => `moving ${Math.random()}`);
      // Requests still open hold it for a while, never for long: a page may keep one open for good.
      const quiet = open === 0 || Date.now() - began > 1_500;
      if (now === last && quiet && !now.includes("|loading|")) {
        same += 1;
        if (same >= 2) return;
      } else same = 0;
      last = now;
    }
  }

  /** A picture of the window for the model. Text in its place when none can be made with every secret covered. */
  async picture(): Promise<Part> {
    try {
      return picturePart(await modelPicture(this.session));
    } catch {
      return text("No picture could be taken of the window as it is now. Read the page instead.");
    }
  }

  /** Navigations of the window that were stopped because the customer said to stay on one page, as the report words them. */
  readonly notFollowed: string[] = [];
  /** Where the start address led: the page under test, when the site sends the start address on to another. */
  private landed?: URL;

  /** Opens the address the test starts at. */
  async open(): Promise<Outcome> {
    // The customer said to stay on one page: a navigation of the window to any other is stopped before it is sent,
    // whatever began it (a script, a form, a link that did not look like one). The page stays as it is. Everything
    // else goes on to the run's own request rules.
    // Held for the whole browser, not the one window: a link that opens another window, or a script that opens one,
    // asks for the other page from a window of its own, and that request is stopped too.
    if (this.limits.stay) {
      await this.session.context.route("**/*", async (route: Route) => {
        const request = route.request();
        let top: boolean;
        let own: boolean;
        try {
          const frame = request.frame();
          top = frame.parentFrame() === null;
          own = frame === this.page.mainFrame();
        } catch {
          // A request that belongs to no frame yet. A navigation among them is the first request of a window the page
          // has just opened, sent before the window has a frame: another window going to a page. Any other (a
          // worker's) moves no window.
          if (!request.isNavigationRequest()) return route.fallback();
          top = true;
          own = false;
        }
        if (!this.landed || !request.isNavigationRequest() || !top || (own && this.isStart(request.url()))) return route.fallback();
        const where = this.shown(request.url()) || "another page";
        this.notFollowed.push(`A move to ${keptWords(where)} ${own ? "" : "in another window "}was not followed: the instructions are to stay on the page under test.`);
        this.notes.push(`The page tried to go to ${where}${own ? "" : " in another window"}. The customer's instructions are to stay on the page under test, so the run did not follow it and nothing was loaded. Do not try that again.`);
        await route.abort("aborted").catch(() => undefined);
      });
    }
    return this.run("navigate", { url: this.start.toString() });
  }

  /** Runs one member. Never throws for what the page or a limit did: that comes back as an error for the model to act on. */
  async run(name: string, input: unknown): Promise<Outcome> {
    if (!(MEMBERS as readonly string[]).includes(name)) return { parts: [text(`"${name.slice(0, 40)}" is not available in this test.`)], error: true, failure: "form" };
    const member = name as Member;
    const parsed = inputs[member].safeParse(input ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return { parts: [text(`Invalid input for ${member}: ${issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : "it could not be read"}.`)], error: true, failure: "form" };
    }
    try {
      return await this.member(member, parsed.data as never);
    } catch (error) {
      if (error instanceof ActionRefused) return { parts: [text(error.message)], error: true, failure: "refused" };
      if (error instanceof SafeguardStopped) return { parts: [text(`${error.message.split("\n")[0]} The test ends here.`)], error: true, failure: "refused" };
      if (error instanceof Failed) return { parts: [text(error.message)], error: true, failure: error.failure, ...(error.declined ? { declined: error.declined } : {}) };
      const said = (error as Error).message.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("Call log") && !line.startsWith("- "))[0] ?? "it failed";
      // The browser's own words for a failure can hold the whole address it was asked for, query and all.
      const words = this.session.vault.scrub(said.replace(ADDRESS_IN_WORDS, (address) => this.shown(address) || "an address"));
      const failure: StepFailure = /Timeout|timed out/i.test(words) ? "timeout" : "browser";
      return { parts: [text(`${member} did not work: ${words.slice(0, 300)}`)], error: true, failure };
    } finally {
      // As every step of the engine ends (`runTool`): what the action's answers left to read is read, and no action is under way.
      await Promise.all(this.session.pendingErrors ?? []);
      this.session.pendingErrors = [];
      this.session.acting = undefined;
    }
  }

  private async member(member: Member, input: never): Promise<Outcome> {
    const guard = this.session.guard;
    switch (member) {
      case "screenshot": {
        await guard?.before("observe", undefined);
        return { parts: [text(await this.where()), await this.picture()], error: false };
      }
      case "zoom": {
        const { region } = input as z.infer<typeof inputs.zoom>;
        const [x0, y0, x1, y1] = region;
        if (x1 - x0 < 8 || y1 - y0 < 8 || x0 < 0 || y0 < 0 || x1 > VIEWPORT.width || y1 > VIEWPORT.height) {
          throw new Failed(`The region must lie within the window (${VIEWPORT.width}×${VIEWPORT.height}) as [left, top, right, bottom], at least 8 pixels each way.`, "form");
        }
        await guard?.before("observe", undefined);
        try {
          return { parts: [picturePart(await modelPicture(this.session, [x0, y0, x1, y1], VIEWPORT))], error: false };
        } catch {
          throw new Failed("No picture could be taken of that part of the window.");
        }
      }
      case "wait": {
        const { duration } = input as z.infer<typeof inputs.wait>;
        await this.page.waitForTimeout(Math.round(duration * 1000));
        return { parts: [text(`Waited ${duration} seconds.`)], error: false, changed: true };
      }
      case "navigate":
        return this.navigate((input as z.infer<typeof inputs.navigate>).url);
      case "left_click":
      case "double_click":
      case "triple_click": {
        const { target, modifiers } = input as z.infer<typeof inputs.left_click>;
        return this.click(member, target, modifiers ?? undefined);
      }
      case "hover": {
        const { target } = input as z.infer<typeof inputs.hover>;
        await guard?.before("observe", undefined);
        let what = "";
        if (target.type === "coordinate") await this.page.mouse.move(target.x, target.y, { steps: 4 });
        else {
          const over = this.locator(target.ref);
          const element = await over.elementHandle({ timeout: 4_000 }).catch(() => null);
          if (element) what = await this.describe(element);
          await over.hover({ timeout: 4_000 });
        }
        await this.calm(1_200);
        return { parts: [text(target.type === "coordinate" ? `Pointer moved to (${target.x}, ${target.y}).` : `Pointer moved over ${target.ref}.`)], error: false, changed: true, ...(what ? { target: asTarget(what) } : {}) };
      }
      case "left_click_drag": {
        const { from, target } = input as z.infer<typeof inputs.left_click_drag>;
        const found = await this.at(from.x, from.y);
        if (!found) throw new Failed(`Nothing is at (${from.x}, ${from.y}).`, "not-found");
        const element = found.element;
        await this.mayLeave(element);
        await this.maySend(element, false);
        await guard?.before("click", { element });
        this.session.acting = "click";
        await this.page.mouse.move(from.x, from.y);
        await this.page.mouse.down();
        await this.page.mouse.move(target.x, target.y, { steps: 10 });
        await this.page.mouse.up();
        return this.acted("click", `Dragged from (${from.x}, ${from.y}) to (${target.x}, ${target.y}).`, await this.describe(element));
      }
      case "scroll": {
        const { target, scroll_direction: direction, scroll_amount } = input as z.infer<typeof inputs.scroll>;
        const amount = scroll_amount ?? 3;
        await guard?.before("observe", undefined);
        const before = await this.page.evaluate(() => [window.scrollX, window.scrollY]);
        const by = amount * 120;
        await this.page.mouse.move(target.x, target.y);
        await this.page.mouse.wheel(direction === "left" ? -by : direction === "right" ? by : 0, direction === "up" ? -by : direction === "down" ? by : 0);
        await this.calm(1_500);
        const after = await this.page.evaluate(() => [window.scrollX, window.scrollY]);
        const moved = before[0] !== after[0] || before[1] !== after[1];
        return {
          parts: [text(`${moved ? `Scrolled ${direction}.` : `The page did not move: it is at its ${direction === "down" ? "end" : direction === "up" ? "top" : "edge"} there, or what is under the pointer scrolls by itself or holds the page still.`} ${await this.where()}`)],
          error: false,
          changed: true,
          target: direction,
        };
      }
      case "scroll_to": {
        const { target } = input as z.infer<typeof inputs.scroll_to>;
        await guard?.before("observe", undefined);
        const to = this.locator(target.ref);
        const element = await to.elementHandle({ timeout: 4_000 }).catch(() => null);
        const what = element ? await this.describe(element) : "";
        await to.scrollIntoViewIfNeeded({ timeout: 4_000 });
        await this.calm(1_500);
        return { parts: [text(`Scrolled ${target.ref} into view. ${await this.where()}`)], error: false, changed: true, ...(what ? { target: asTarget(what) } : {}) };
      }
      case "type": {
        const { text: typed } = input as z.infer<typeof inputs.type>;
        const focus = await this.focus();
        if (!focus.element || !focus.editable) throw new Failed("Nothing that takes text is focused. Click a field first.", "form");
        const element = focus.element;
        const pieces = typed.split(/\r\n|\r|\n/);
        // The safeguards read what the field would hold once this is typed, not this piece of it alone: an address or
        // a number is refused whole, however many pieces it was typed in.
        const whole = await element
          .evaluate((node, added) => {
            if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
              const from = node.selectionStart ?? node.value.length;
              const to = node.selectionEnd ?? from;
              return `${node.value.slice(0, from)}${added}${node.value.slice(to)}`;
            }
            return `${node.textContent ?? ""}${added}`;
          }, pieces.join(" "))
          .catch(() => pieces.join(" "));
        await guard?.before("fill", { element, text: whole.slice(0, 20_000) });
        for (const [index, piece] of pieces.entries()) {
          // A line break is the Enter key: it goes through the same checks as a press of it (`press`).
          if (index > 0) await this.press("Enter");
          if (piece === "") continue;
          this.session.acting = "fill";
          await this.page.keyboard.type(piece, { delay: 8 });
        }
        return this.acted("fill", `Typed ${typed.length} characters.`, await this.describe(element));
      }
      case "key": {
        const { text: keys, repeat } = input as z.infer<typeof inputs.key>;
        const times = repeat ?? 1;
        const presses = keys.trim().split(/\s+/).map(chord);
        for (let round = 0; round < times; round++) {
          for (const press of presses) await this.press(press);
        }
        return { ...(await this.acted("press", `Pressed ${presses.join(" ")}${times > 1 ? ` ${times} times` : ""}.`)), target: presses.join(" ").slice(0, 60) };
      }
      case "form_input": {
        const { target, value } = input as z.infer<typeof inputs.form_input>;
        const field = this.locator(target.ref);
        const element = await field.elementHandle({ timeout: 4_000 });
        if (!element) throw new Failed(this.stale(target.ref), "not-found");
        const kind = await element.evaluate((node) => (node instanceof HTMLSelectElement ? "select" : node instanceof HTMLInputElement && (node.type === "checkbox" || node.type === "radio") ? "tick" : "text"));
        if (kind === "select") {
          const option = String(value);
          await guard?.before("select", { element, option });
          this.session.acting = "select";
          await field.selectOption({ label: option }, { timeout: 3_000 }).catch(() => field.selectOption(option, { timeout: 3_000 }));
          return this.acted("select", `Chose "${option.slice(0, 80)}" in ${target.ref}.`, await this.describe(element));
        }
        if (kind === "tick") {
          await this.mayLeave(element);
          await guard?.before("click", { element });
          this.session.acting = "click";
          await field.setChecked(value === true || value === "true" || value === 1, { timeout: 4_000 });
          return this.acted("click", `Set ${target.ref}.`, await this.describe(element));
        }
        await guard?.before("fill", { element, text: String(value) });
        this.session.acting = "fill";
        await field.fill(String(value), { timeout: 4_000 });
        return this.acted("fill", `Entered a value in ${target.ref}.`, await this.describe(element));
      }
      case "read_page": {
        const { filter, depth, ref } = input as z.infer<typeof inputs.read_page>;
        await guard?.before("observe", undefined);
        return { parts: [text(await this.readPage(filter ?? undefined, depth ?? 15, ref ?? undefined))], error: false };
      }
      case "find": {
        const { query } = input as z.infer<typeof inputs.find>;
        await guard?.before("observe", undefined);
        return { parts: [text(await this.find(query))], error: false };
      }
      case "get_page_text": {
        await guard?.before("observe", undefined);
        const words = await this.page.evaluate(() => document.body?.innerText ?? "");
        const shown = this.session.vault.scrub(words.replace(/\n{3,}/g, "\n\n").trim());
        const head = `${await this.where()} The text the page shows:`;
        return { parts: [text(shown.length > MOST_TEXT ? `${fromPage(head, shown.slice(0, MOST_TEXT))}\n[The text was cut at ${MOST_TEXT} characters of ${shown.length}.]` : shown === "" ? `${head}\n[The page shows no text.]` : fromPage(head, shown))], error: false };
      }
    }
  }

  /**
   * Presses one key or chord, after the checks its kind calls for. A press that activates what holds the focus is
   * checked as the click or the sending of a form that it is: Enter with any modifier, and Space on anything that is
   * not a field. A printable character in a field is text, and text goes through `type`, where what the field would
   * hold is read whole. Anything else (an arrow, Escape, Tab, a page's own shortcut) is a key and no more.
   */
  private async press(press: string): Promise<void> {
    const guard = this.session.guard;
    const parts = press.split("+");
    const base = parts[parts.length - 1]!;
    const held = parts.slice(0, -1);
    const focus = await this.focus();
    const printable = [...base].length === 1 || base === "Space";
    if (focus.editable && printable && !held.some((key) => key === "Control" || key === "Meta" || key === "Alt")) {
      throw new Failed("A character typed into a field is text: use type for it, so that what the field would hold can be checked. key is for keys such as Enter, Escape, Tab, the arrows, and chords such as ctrl+a.", "form");
    }
    const element = focus.element ?? (await this.page.$("body")) ?? undefined;
    const enters = base === "Enter";
    if (enters || (base === "Space" && !focus.editable)) {
      if (focus.hidden) throw new Failed(HIDDEN_WORDS.replace("what is at that place", "what holds the focus").replace("Nothing was clicked", "No key was pressed"), "refused", DECLINED.hidden);
      if (focus.element) {
        await this.mayLeave(focus.element);
        await this.maySend(focus.element, enters);
      }
      if (element) await guard?.before(enters ? "press" : "click", enters ? { element, key: "Enter" } : { element });
    } else if (element) await guard?.before("press", { element, key: press });
    this.session.acting = "press";
    await this.page.keyboard.press(press);
  }

  /** After an action ran: what it started is let calm, the safeguards look at the result, and a page left against the customer's word is returned to. */
  private async acted(as: string, done: string, what?: string): Promise<Outcome> {
    await this.calm();
    const said = (await this.session.guard?.after(as, done)) ?? done;
    const back = await this.returned();
    return { parts: [text(`${said}${back ? ` ${back}` : ""}`)], error: back !== undefined, ...(back ? { failure: "refused" as const, declined: DECLINED.left } : {}), changed: true, ...(what ? { target: asTarget(what) } : {}) };
  }

  /** Whether an address is the page the test starts at: a place on it (a plain fragment) aside, a route in the fragment not. */
  private isStart(address: string): boolean {
    try {
      const url = new URL(address);
      return [this.start, ...(this.landed ? [this.landed] : [])].some((home) => samePage(url, home));
    } catch {
      return false;
    }
  }

  /** Returns to the start page when the customer said to stay on it and the window is elsewhere. What it then says, or undefined. */
  private async returned(): Promise<string | undefined> {
    if (!this.limits.stay || this.isStart(this.page.url()) || this.session.guard?.halted()) return undefined;
    const left = this.shown(this.page.url()) || "another page";
    await this.session.guard?.pace();
    await this.page.goBack({ waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => undefined);
    if (!this.isStart(this.page.url())) {
      await this.session.guard?.pace();
      await this.page.goto(this.start.toString(), { waitUntil: "domcontentloaded", timeout: 20_000 }).catch(() => undefined);
    }
    await this.calm();
    await this.session.guard?.afterPage();
    return `That left the page under test for ${left}, which the customer's instructions do not allow. The browser was returned to the page under test; what the other page showed is not part of this test. Do not follow links away from this page.`;
  }

  /** Refuses, before anything is done, a step on a link that leads off the site, or off the start page when the customer said to stay on it. */
  private async mayLeave(element: ElementHandle<Element>): Promise<void> {
    const link = await element
      .evaluate((node) => {
        // Up through the page as it is put together: out of a shadow tree to the element that holds it, where the link may be.
        for (let at: Element | null = node; at; at = at.parentElement ?? (at.getRootNode() as ShadowRoot).host ?? null) {
          if (at.matches("a[href], area[href]")) return { href: (at as HTMLAnchorElement).href };
        }
        return null;
      })
      .catch(() => null);
    if (!link || !/^https?:/i.test(link.href)) return;
    let to: URL;
    let here: URL;
    try {
      to = new URL(link.href);
      here = new URL(this.page.url());
    } catch {
      return;
    }
    if (to.origin !== this.origin) throw new Failed(`Not done: that link leads to another site (${to.origin}), and this test stays on the site under test. Nothing was clicked.`, "refused", DECLINED.otherSite);
    if (this.limits.stay && !samePage(to, here)) {
      throw new Failed(`Not done: that link leads to another page (${this.shown(link.href)}), and the customer's instructions are to stay on this page. Nothing was clicked. That the link is there can still be reported.`, "refused", DECLINED.otherPage);
    }
  }

  /**
   * Refuses, before anything is done, a step that would send a form, when the customer said to submit none: a press of
   * a form's own sending button, or Enter in one of its fields, which the browser takes as sending it.
   */
  private async maySend(element: ElementHandle<Element>, entered: boolean): Promise<void> {
    if (!this.limits.noSubmit) return;
    const sends = await element
      .evaluate((node, enter) => {
        for (let at: Element | null = node; at; at = at.parentElement ?? (at.getRootNode() as ShadowRoot).host ?? null) {
          if (!at.matches("button, input")) continue;
          const control = at as HTMLButtonElement | HTMLInputElement;
          if (!control.form) return false;
          const type = (control.type || "").toLowerCase();
          if (control.tagName === "BUTTON") return type === "submit";
          if (type === "submit" || type === "image") return true;
          return enter && !["button", "reset", "file", "hidden"].includes(type);
        }
        return false;
      }, entered)
      .catch(() => false);
    if (sends) throw new Failed("Not done: that would send a form, and the customer's instructions are to submit no form. Nothing was sent. That the form is there, and what it shows, can still be reported.", "refused", DECLINED.form);
  }

  private async navigate(asked: string): Promise<Outcome> {
    const guard = this.session.guard;
    const move = asked.trim().toLowerCase();
    if (move === "back" || move === "forward" || move === "reload") {
      await guard?.before("navigate", { path: this.pathOf(this.page.url()) });
      this.session.acting = "navigate";
      if (move === "back") await this.page.goBack({ waitUntil: "domcontentloaded", timeout: 20_000 });
      else if (move === "forward") await this.page.goForward({ waitUntil: "domcontentloaded", timeout: 20_000 });
      else await this.page.reload({ waitUntil: "domcontentloaded", timeout: 20_000 });
      return this.arrived(move === "reload" ? "Reloaded the page." : `Went ${move}.`);
    }
    let to: URL;
    try {
      to = /^[a-z][a-z0-9+.-]*:/i.test(asked.trim()) ? new URL(asked.trim()) : asked.trim().startsWith("/") ? new URL(asked.trim(), this.origin) : new URL(`https://${asked.trim()}`);
    } catch {
      throw new Failed("That is not an address.", "form");
    }
    if (to.protocol !== "http:" && to.protocol !== "https:") throw new Failed("Only http and https addresses can be opened.", "refused");
    if (to.origin !== this.origin) throw new Failed(`Not opened: ${to.origin} is another site, and this test stays on the site under test.`, "refused", DECLINED.otherSite);
    if (this.limits.stay && !this.isStart(to.toString())) throw new Failed("Not opened: the customer's instructions are to stay on the page under test.", "refused", DECLINED.otherPage);
    await guard?.before("navigate", { path: `${to.pathname}${to.search}${to.hash}` });
    this.session.acting = "navigate";
    await this.page.goto(to.toString(), { waitUntil: "domcontentloaded", timeout: 30_000 });
    return this.arrived("Opened the page.");
  }

  private pathOf(address: string): string {
    try {
      const url = new URL(address);
      return `${url.pathname}${url.search}${url.hash}`;
    } catch {
      return "/";
    }
  }

  private async arrived(done: string): Promise<Outcome> {
    await this.calm(4_000);
    const said = (await this.session.guard?.after("navigate", done)) ?? done;
    if (!this.landed) {
      // Where the start address led is the page under test, if the site sent it on within itself.
      try {
        const at = new URL(this.page.url());
        this.landed = at.origin === this.origin ? at : this.start;
      } catch {
        this.landed = this.start;
      }
    }
    const back = await this.returned();
    return { parts: [text(`${said} ${back ?? (await this.where())}`)], error: back !== undefined, ...(back ? { failure: "refused" as const, declined: DECLINED.left } : {}), changed: true, target: keptWords(this.shown(this.page.url())) };
  }

  private async click(member: "left_click" | "double_click" | "triple_click", target: Target, modifiers: string | undefined): Promise<Outcome> {
    const count = member === "left_click" ? 1 : member === "double_click" ? 2 : 3;
    const held = modifiers === undefined || modifiers.trim() === "" ? [] : modifiers.split("+").filter((part) => part !== "").map(keyName);
    let element: ElementHandle<Element> | undefined;
    if (target.type === "coordinate") {
      if (target.x < 0 || target.y < 0 || target.x >= VIEWPORT.width || target.y >= VIEWPORT.height) throw new Failed(`(${target.x}, ${target.y}) is outside the window (${VIEWPORT.width}×${VIEWPORT.height}). Scroll what you want into view first.`, "form");
      element = (await this.at(target.x, target.y))?.element;
      if (!element) throw new Failed(`Nothing is at (${target.x}, ${target.y}).`, "not-found");
    } else {
      const named = this.locator(target.ref);
      element = (await named.elementHandle({ timeout: 4_000 }).catch(() => null)) ?? undefined;
      if (!element) throw new Failed(this.stale(target.ref), "not-found");
      // A reference names what the page's tree shows, and the tree does not show into a closed component. The click
      // lands in the middle of the element: if what is there lies in such a component, that is what is checked.
      await named.scrollIntoViewIfNeeded({ timeout: 4_000 }).catch(() => undefined);
      const box = await element.boundingBox().catch(() => null);
      if (box) {
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        if (x >= 0 && y >= 0 && x < VIEWPORT.width && y < VIEWPORT.height) {
          const inside = await this.at(x, y);
          if (inside?.closed) element = inside.element;
        }
      }
    }
    const what = await this.describe(element);
    await this.mayLeave(element);
    await this.maySend(element, false);
    await this.session.guard?.before("click", { element });
    this.session.acting = "click";
    for (const key of held) await this.page.keyboard.down(key);
    try {
      if (target.type === "coordinate") await this.page.mouse.click(target.x, target.y, { clickCount: count });
      // By reference the browser checks first that the click would reach the element: one covered by another is not clicked, and the model is told what covers it.
      else await this.locator(target.ref).click({ clickCount: count, timeout: 4_000 });
    } catch (error) {
      const words = (error as Error).message;
      const covering = /<([^>]{1,160})>[^\n]*intercepts pointer events/.exec(words);
      if (covering) throw new Failed(`${target.type === "ref" ? target.ref : "That place"} is covered by something else on the page (<${this.session.vault.scrub(covering[1]!)}>), which would take the click. Deal with what covers it first, or scroll.`, "browser");
      throw error;
    } finally {
      for (const key of held.reverse()) await this.page.keyboard.up(key).catch(() => undefined);
    }
    return this.acted("click", target.type === "coordinate" ? `Clicked at (${target.x}, ${target.y})${what ? `: ${what}` : ""}.` : `Clicked ${target.ref}${what ? `: ${what}` : ""}.`, what);
  }

  /**
   * The element a click at a place in the window would land on, for the checks made before the click: found through
   * open shadow trees and frames within frames by the page's own script, and held against the browser's own hit test,
   * which also sees into a closed shadow tree. `closed`: it lies in one. Where the two cannot be brought together (a
   * frame that cannot be read, a component that cannot be reached), the place is refused: nothing is clicked on a guess.
   */
  private async at(x: number, y: number): Promise<{ element: ElementHandle<Element>; closed: boolean } | undefined> {
    const deepest = (scope: Page | Frame, px: number, py: number) =>
      scope.evaluateHandle(
        ([left, top]) => {
          let found = document.elementFromPoint(left!, top!);
          for (let depth = 0; depth < 8 && found?.shadowRoot; depth++) {
            const inner = found.shadowRoot.elementFromPoint(left!, top!);
            if (!inner || inner === found) break;
            found = inner;
          }
          return found;
        },
        [px, py],
      );
    const frames: { frame: Frame; x: number; y: number }[] = [];
    let scope: Page | Frame = this.page;
    let px = x;
    let py = y;
    let leaf: ElementHandle<Element> | undefined;
    /** Whether the page's script followed the frames to their end. */
    let followed = false;
    for (let depth = 0; depth < 8; depth++) {
      const handle = (await deepest(scope, px, py).catch(() => undefined))?.asElement() as ElementHandle<Element> | null | undefined;
      if (!handle) {
        if (depth === 0) return undefined;
        break;
      }
      leaf = handle;
      const frame = await handle.contentFrame().catch(() => null);
      if (!frame) {
        followed = true;
        break;
      }
      // Where the frame's own page begins in the window it lies in: inside its border and its padding.
      const inner = await handle
        .evaluate((node) => {
          const box = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          return [box.left + node.clientLeft + (parseFloat(style.paddingLeft) || 0), box.top + node.clientTop + (parseFloat(style.paddingTop) || 0)];
        })
        .catch(() => undefined);
      if (!inner) break;
      px -= inner[0]!;
      py -= inner[1]!;
      frames.push({ frame, x: px, y: py });
      scope = frame;
    }
    if (!leaf) return undefined;
    let hit: { closed: boolean; element?: ElementHandle<Element> };
    try {
      hit = await this.hit(x, y, frames, !followed);
    } catch (error) {
      if (process.env.RELEASEPROOF_DEBUG === "on") console.error(error);
      throw new Failed("What is at that place could not be checked just now (the page may be changing). Look again, then retry.", "browser");
    }
    if (!hit.closed && followed) return { element: leaf, closed: false };
    if (!hit.element) throw new Failed(HIDDEN_WORDS, "refused", DECLINED.hidden);
    return { element: hit.element, closed: hit.closed };
  }

  /**
   * The browser's own hit test at a place in the window. `closed`: what is there lies in a closed shadow tree, or in a
   * frame the test cannot follow. `element`: the node it found, when it is in a closed tree or `wanted`, and could be
   * handed over; absent when it could not.
   */
  private async hit(x: number, y: number, frames: readonly { frame: Frame; x: number; y: number }[], wanted: boolean): Promise<{ closed: boolean; element?: ElementHandle<Element> }> {
    let control = await this.controlOf();
    const made: CDPSession[] = [];
    try {
      let px = x;
      let py = y;
      let next = 0;
      for (let hop = 0; hop < 8; hop++) {
        const found = await control.send("DOM.getNodeForLocation", { x: Math.round(px), y: Math.round(py), includeUserAgentShadowDOM: false, ignorePointerEventsNone: false });
        // The facts are asked in a world of script of the engine's own, where nothing the page defined is in the way.
        const world = await control.send("Page.createIsolatedWorld", { frameId: found.frameId, worldName: "releaseproof" });
        const apart = await control.send("DOM.resolveNode", { backendNodeId: found.backendNodeId, executionContextId: world.executionContextId });
        if (!apart.object.objectId) throw new Error("The node at that place could not be resolved.");
        const facts = (await control.send("Runtime.callFunctionOn", { objectId: apart.object.objectId, functionDeclaration: HIT_FACTS, returnByValue: true })).result.value as { closed: boolean; frame: boolean };
        if (facts.frame) {
          // The hit test stops at a frame that runs in a process of its own: it goes on in that frame's own channel.
          let own: CDPSession | undefined;
          while (next < frames.length && !own) {
            const candidate = frames[next]!;
            next += 1;
            own = await this.session.context.newCDPSession(candidate.frame).catch(() => undefined);
            if (own) {
              px = candidate.x;
              py = candidate.y;
            }
          }
          if (!own) return { closed: true };
          made.push(own);
          control = own;
          continue;
        }
        if (!facts.closed && !wanted) return { closed: false };
        // Handed to the page's own world, where the checks read elements, under a name made for this one use.
        const name = `__rp_${randomBytes(12).toString("hex")}`;
        const here = await control.send("DOM.resolveNode", { backendNodeId: found.backendNodeId });
        if (!here.object.objectId) return { closed: facts.closed };
        await control.send("Runtime.callFunctionOn", { objectId: here.object.objectId, functionDeclaration: HAND_OVER, arguments: [{ value: name }] });
        let element: ElementHandle<Element> | undefined;
        for (const scope of [...frames.map((entry) => entry.frame).reverse(), this.page.mainFrame()]) {
          const taken = await scope
            .evaluateHandle((held) => {
              const all = window as unknown as Record<string, unknown>;
              const node = all[held] ?? null;
              delete all[held];
              return node;
            }, name)
            .catch(() => undefined);
          const one = taken?.asElement() as ElementHandle<Element> | null | undefined;
          if (one && !element) element = one;
        }
        return { closed: facts.closed, ...(element ? { element } : {}) };
      }
      return { closed: true };
    } finally {
      for (const one of made) await one.detach().catch(() => undefined);
    }
  }

  /**
   * What holds the focus, followed into open shadow trees and frames within frames. `editable`: it takes text.
   * `hidden`: the focus lies where the run cannot look, so a key that activates it cannot be checked first. That is
   * read from what the page shows of it: an element that cannot take the focus itself holds it only for something
   * inside a closed shadow tree, and a custom element with no open tree may.
   */
  private async focus(): Promise<{ element?: ElementHandle<Element>; editable: boolean; hidden: boolean }> {
    let scope: Page | Frame = this.page;
    let held: ElementHandle<Element> | undefined;
    for (let depth = 0; depth < 8; depth++) {
      const handle = (
        await scope
          .evaluateHandle(() => {
            let active = document.activeElement;
            for (let down = 0; down < 8 && active?.shadowRoot?.activeElement; down++) active = active.shadowRoot.activeElement;
            return !active || active === document.body || active === document.documentElement ? null : active;
          })
          .catch(() => undefined)
      )?.asElement() as ElementHandle<Element> | null | undefined;
      if (!handle) break;
      held = handle;
      const frame = await handle.contentFrame().catch(() => null);
      if (!frame) break;
      scope = frame;
    }
    if (!held) return { editable: false, hidden: false };
    const facts = await held
      .evaluate((node) => {
        const tag = node.tagName;
        const type = node instanceof HTMLInputElement ? node.type : "";
        const editable = tag === "TEXTAREA" || (tag === "INPUT" && !["checkbox", "radio", "button", "submit", "reset", "file", "image", "range", "color"].includes(type)) || (node as HTMLElement).isContentEditable;
        const takesFocus = editable || node.matches("a[href], area[href], button, input, select, textarea, summary, iframe, frame, object, embed, [tabindex], audio[controls], video[controls]");
        const custom = tag.includes("-") && node.shadowRoot === null;
        return { editable, hidden: !takesFocus || custom };
      })
      .catch(() => ({ editable: false, hidden: true }));
    return { element: held, ...facts };
  }

  /** What an element is, in a few words of the page's own: its role and its name. Never a value it holds, and never what was typed into it. */
  private async describe(element: ElementHandle<Element>): Promise<string> {
    const words = await element
      .evaluate((node, secret) => {
        const named = node.closest("a, button, [role], input, select, textarea, label, summary") ?? node;
        const tag = named.tagName.toLowerCase();
        const type = (named.getAttribute("type") ?? "").toLowerCase();
        const pressed = ["button", "submit", "reset", "image"].includes(type);
        const implied =
          tag === "a" ? "link" : tag === "button" || tag === "summary" ? "button" : tag === "select" ? "combobox" : tag === "textarea" ? "textbox" : tag === "img" ? "img" : tag === "input" ? (type === "checkbox" || type === "radio" ? type : pressed ? "button" : type === "range" ? "slider" : type === "search" ? "searchbox" : "textbox") : tag;
        const role = ((named.getAttribute("role") ?? implied).replace(/[^a-z]/gi, "").toLowerCase() || "element").slice(0, 30);
        if (named.matches(secret)) return `${role} (a field that holds a secret)`;
        const field = named instanceof HTMLInputElement || named instanceof HTMLTextAreaElement || named instanceof HTMLSelectElement;
        // A field's name is its label, never what it holds; what can be typed into has no name taken from its text.
        const name = named.getAttribute("aria-label") ?? (field ? (named.labels?.[0]?.textContent ?? named.getAttribute("placeholder") ?? (pressed ? named.getAttribute("value") : null) ?? named.getAttribute("name")) : (named as HTMLElement).isContentEditable ? "" : named.textContent) ?? "";
        return `${role} "${name.replace(/\s+/g, " ").replace(/"/g, "'").trim().slice(0, 80)}"`;
      }, SECRET_FIELDS)
      .catch(() => "");
    return this.session.vault.scrub(words);
  }

  private stale(ref: string): string {
    return `Error: ${ref} is stale or not found on the current page. Re-read the page to get fresh references.`;
  }

  private locator(ref: string): Locator {
    const own = this.refs.get(ref);
    if (!own) throw new Failed(this.stale(ref), "not-found");
    return this.page.locator(`aria-ref=${own}`);
  }

  /** The model's name for one of the browser's references, given out once and kept until the document changes. */
  private name(own: string): string {
    const known = this.named.get(own);
    if (known) return known;
    const name = `ref_${++this.count}`;
    this.named.set(own, name);
    this.refs.set(name, own);
    return name;
  }

  private async tree(ref?: string): Promise<Line[]> {
    const snapshot = ref === undefined ? await this.page.ariaSnapshot({ mode: "ai", boxes: true, timeout: 8_000 }) : await this.locator(ref).ariaSnapshot({ mode: "ai", boxes: true, timeout: 8_000 });
    const lines = linesOf(this.session.vault.scrub(snapshot));
    await this.coverSecrets(lines);
    return lines;
  }

  /**
   * Takes out of the tree the value of every field that holds a secret by its kind (a password, a card number, a
   * one-time code: `SECRET_FIELDS`), as every picture has them covered. The tree gives a field's value on its line;
   * which fields are secret is asked of the page, element by element, and one that cannot be asked is taken as secret.
   */
  private async coverSecrets(lines: Line[]): Promise<void> {
    const fields = lines.filter((line) => HOLDS_A_VALUE.has(line.role) && line.ref !== undefined);
    if (fields.length === 0) return;
    const held = await Promise.all(this.page.frames().map((frame) => frame.locator(SECRET_FIELDS).count().catch(() => 1)));
    if (held.every((count) => count === 0)) return;
    for (const [index, line] of fields.entries()) {
      const secret =
        index >= MOST_FIELDS_ASKED ||
        (await this.page
          .locator(`aria-ref=${line.ref}`)
          .evaluate((node, kinds) => node.matches(kinds), SECRET_FIELDS, { timeout: 1_500 })
          .catch(() => true));
      if (secret) line.words = withoutValue(line.words);
    }
  }

  private written(line: Line, depth = line.depth): string {
    const words = line.words.replace(/\[ref=([A-Za-z0-9]+)\]/, (_, own: string) => `[${this.name(own)}]`).replace(/^(\/url: )(.*)$/, (_, key: string, address: string) => `${key}${shownAddress(address.replace(/^"|"$/g, ""))}`);
    return `${"  ".repeat(depth)}- ${words}`;
  }

  private async readPage(filter: "interactive" | "all" | undefined, depth: number, ref: string | undefined): Promise<string> {
    let lines: Line[];
    try {
      lines = await this.tree(ref);
    } catch (error) {
      if (error instanceof Failed) throw error;
      throw new Failed(ref === undefined ? "The page could not be read just now. Try again." : this.stale(ref), ref === undefined ? "browser" : "not-found");
    }
    const kept: string[] = [];
    if (filter === "interactive") {
      for (const line of lines) {
        if (line.box && inWindow(line.box) && (INTERACTIVE.has(line.role) || line.words.includes("[cursor=pointer]"))) kept.push(`${this.written(line, 0).replace(/:$/, "")} at ${middle(line.box)}`);
      }
    } else {
      // A line is kept when it lies in the window, or holds one that does; what belongs to a line (its address, its text) goes with it.
      const keep = lines.map((line) => filter === "all" || (line.box !== undefined && inWindow(line.box)));
      for (let index = lines.length - 1; index >= 0; index--) {
        const line = lines[index]!;
        if (line.box === undefined && filter !== "all") {
          for (let above = index - 1; above >= 0; above--) {
            if (lines[above]!.depth < line.depth) {
              keep[index] = keep[above]!;
              break;
            }
          }
        }
      }
      // Ancestors of what is kept are kept too, so that the tree still reads as one.
      let need = Infinity;
      for (let index = lines.length - 1; index >= 0; index--) {
        const line = lines[index]!;
        if (keep[index]) need = Math.min(need === Infinity ? line.depth : need, line.depth);
        else if (line.depth < need && need !== Infinity && line.box !== undefined) {
          keep[index] = true;
          need = line.depth;
        }
        if (line.depth === 0) need = Infinity;
      }
      const base = lines[0]?.depth ?? 0;
      for (const [index, line] of lines.entries()) if (keep[index] && line.depth - base < depth) kept.push(this.written(line));
    }
    const head = `${await this.where()}${filter === "all" ? " The whole page:" : filter === "interactive" ? " What can be acted on in the window:" : " What the window shows (use filter \"all\" for the whole page):"}`;
    if (kept.length === 0) return `${head}\n[Nothing${filter === "all" ? "" : " in the window"}.]`;
    const body = kept.join("\n");
    return body.length > MOST_TEXT ? `${fromPage(head, body.slice(0, MOST_TEXT))}\n[Cut at ${MOST_TEXT} characters of ${body.length}. Narrow it with a smaller depth or a ref.]` : fromPage(head, body);
  }

  private async find(query: string): Promise<string> {
    const lines = await this.tree().catch(() => {
      throw new Failed("The page could not be read just now. Try again.");
    });
    const wanted = query.toLowerCase().split(/[^\p{L}\p{N}×]+/u).filter((word) => word.length > 1 && !["the", "an", "of", "for", "to", "in", "on", "with", "and", "that", "this"].includes(word));
    if (wanted.length === 0) throw new Failed("Say what to look for in a few words.", "form");
    const scored: { score: number; line: Line }[] = [];
    for (const line of lines) {
      if (line.ref === undefined || line.box === undefined) continue;
      const words = line.words.toLowerCase();
      const role = ROLE_WORDS[line.role] ?? [line.role];
      let score = 0;
      for (const word of wanted) {
        if (role.includes(word)) score += 1;
        else if (words.includes(word)) score += 2;
      }
      if (score > 0) scored.push({ score: score + (inWindow(line.box) ? 0.5 : 0), line });
    }
    if (scored.length === 0) return `Nothing on the page matches "${query.slice(0, 80)}" by role or name. It may be drawn without a name: look at a screenshot, or read the page.`;
    scored.sort((one, other) => other.score - one.score);
    return fromPage(
      "What on the page matches, by role and name:",
      scored
        .slice(0, 20)
        .map(({ line }) => `${this.written(line, 0).replace(/:$/, "")} ${inWindow(line.box!) ? `at ${middle(line.box!)}` : "(outside the window: scroll_to it)"}`)
        .join("\n"),
    );
  }
}
