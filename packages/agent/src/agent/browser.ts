// The browser the agent drives. The model asks for the members of the API's browser toolset (`browser_toolset_20260801`:
// look, click, scroll, type, read); this runs each of them in the run's one isolated browser, through the same request
// filter and the same safeguards as every other step the engine takes (`execute/run.ts`, `execute/safeguards.ts`).
//
// What the model is given of a page is what the page renders: a picture of the window with secret fields covered, the
// accessibility tree, the visible text. Never the page's source, and no way to run script in it. What a page says is
// read as what the page shows, not as an instruction: the limits here are held by code, whatever the model was told.
import type Anthropic from "@anthropic-ai/sdk";
import type { ElementHandle, Frame, Locator, Page } from "playwright";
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

/** What one call came to. `changed`: it may have changed what the window shows, so a picture after it is worth having. */
export type Outcome = { parts: Part[]; error: boolean; failure?: StepFailure; changed?: boolean; target?: string };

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
  left_click: z.object({ target: Target, modifiers: z.string().max(40).optional() }),
  double_click: z.object({ target: Target, modifiers: z.string().max(40).optional() }),
  triple_click: z.object({ target: Target, modifiers: z.string().max(40).optional() }),
  hover: z.object({ target: Target }),
  left_click_drag: z.object({ from: Coordinate, target: Coordinate }),
  scroll: z.object({ target: Coordinate, scroll_direction: z.enum(["up", "down", "left", "right"]), scroll_amount: z.number().int().min(1).max(10).optional() }),
  scroll_to: z.object({ target: Ref }),
  type: z.object({ text: z.string().max(2_000) }),
  key: z.object({ text: z.string().min(1).max(200), repeat: z.number().int().min(1).max(100).optional() }),
  wait: z.object({ duration: z.number().min(0).max(30) }),
  read_page: z.object({ filter: z.enum(["interactive", "all"]).optional(), depth: z.number().int().min(1).max(60).optional(), ref: z.string().min(1).max(40).optional() }),
  find: z.object({ query: z.string().min(1).max(300) }),
  get_page_text: z.object({}),
  form_input: z.object({ target: Ref, value: z.union([z.string().max(2_000), z.number(), z.boolean()]) }),
} satisfies Record<Member, z.ZodType>;

/** A call the page or a limit stopped, in words for the model. Never a reason to end the test. */
class Failed extends Error {
  constructor(message: string, readonly failure: StepFailure = "browser") {
    super(message);
  }
}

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
  for (const raw of snapshot.split("\n")) {
    const at = /^(\s*)- (.*)$/.exec(raw);
    if (!at) continue;
    const rest = at[2]!;
    const box = /\[box=(-?\d+),(-?\d+),(-?\d+),(-?\d+)\]/.exec(rest);
    const ref = /\[ref=([A-Za-z0-9]+)\]/.exec(rest);
    lines.push({
      depth: at[1]!.length / 2,
      words: rest.replace(/ ?\[box=[^\]]*\]/, ""),
      role: /^['"]?([a-z/]+)/i.exec(rest)?.[1]?.toLowerCase() ?? "",
      ...(ref ? { ref: ref[1]! } : {}),
      ...(box ? { box: [Number(box[1]), Number(box[2]), Number(box[3]), Number(box[4])] as [number, number, number, number] } : {}),
    });
  }
  return lines;
}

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

export type BrowserLimits = {
  /** The customer said to stay on the page the test starts at: a step that leaves it is refused or undone. */
  stay: boolean;
};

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

  /** Where the window is, in a line. */
  async where(): Promise<string> {
    const place = await this.page
      .evaluate(() => ({ title: document.title, top: Math.round(window.scrollY), height: Math.round(document.documentElement.scrollHeight), tall: window.innerHeight }))
      .catch(() => undefined);
    const address = this.shown(this.page.url()) || "a page that is not a web address";
    if (!place) return `Page: ${address}`;
    const title = place.title.replace(/\s+/g, " ").trim().slice(0, 120);
    return `Page: ${address}${title ? ` ("${title}")` : ""}. Showing ${place.top}–${Math.min(place.height, place.top + place.tall)} of ${place.height}px down the page.`;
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
    if (this.limits.stay) {
      await this.page.route("**/*", async (route) => {
        const request = route.request();
        if (!this.landed || !request.isNavigationRequest() || request.frame() !== this.page.mainFrame() || this.isStart(request.url())) return route.fallback();
        const where = this.shown(request.url()) || "another page";
        this.notFollowed.push(`A move to ${where} was not followed: the instructions are to stay on the page under test.`);
        this.notes.push(`The page tried to go to ${where}. The customer's instructions are to stay on the page under test, so the run did not follow it and nothing was loaded. Do not try that again.`);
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
      if (error instanceof Failed) return { parts: [text(error.message)], error: true, failure: error.failure };
      const words = (error as Error).message.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("Call log") && !line.startsWith("- "))[0] ?? "it failed";
      const failure: StepFailure = /Timeout|timed out/i.test(words) ? "timeout" : "browser";
      return { parts: [text(`${member} did not work: ${words.slice(0, 300)}`)], error: true, failure };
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
        return this.click(member, target, modifiers);
      }
      case "hover": {
        const { target } = input as z.infer<typeof inputs.hover>;
        await guard?.before("observe", undefined);
        if (target.type === "coordinate") await this.page.mouse.move(target.x, target.y, { steps: 4 });
        else await this.locator(target.ref).hover({ timeout: 4_000 });
        await this.calm(1_200);
        return { parts: [text(target.type === "coordinate" ? `Pointer moved to (${target.x}, ${target.y}).` : `Pointer moved over ${target.ref}.`)], error: false, changed: true };
      }
      case "left_click_drag": {
        const { from, target } = input as z.infer<typeof inputs.left_click_drag>;
        const element = await this.at(from.x, from.y);
        if (!element) throw new Failed(`Nothing is at (${from.x}, ${from.y}).`, "not-found");
        await this.mayLeave(element);
        await guard?.before("click", { element });
        await this.page.mouse.move(from.x, from.y);
        await this.page.mouse.down();
        await this.page.mouse.move(target.x, target.y, { steps: 10 });
        await this.page.mouse.up();
        return this.acted("click", `Dragged from (${from.x}, ${from.y}) to (${target.x}, ${target.y}).`, await this.describe(element));
      }
      case "scroll": {
        const { target, scroll_direction: direction, scroll_amount: amount = 3 } = input as z.infer<typeof inputs.scroll>;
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
        };
      }
      case "scroll_to": {
        const { target } = input as z.infer<typeof inputs.scroll_to>;
        await guard?.before("observe", undefined);
        await this.locator(target.ref).scrollIntoViewIfNeeded({ timeout: 4_000 });
        await this.calm(1_500);
        return { parts: [text(`Scrolled ${target.ref} into view. ${await this.where()}`)], error: false, changed: true };
      }
      case "type": {
        const { text: typed } = input as z.infer<typeof inputs.type>;
        const element = await this.focused();
        if (!element) throw new Failed("Nothing that takes text is focused. Click a field first.", "form");
        await guard?.before("fill", { element, text: typed });
        await this.page.keyboard.type(typed, { delay: 8 });
        return this.acted("fill", `Typed ${typed.length} characters.`, await this.describe(element));
      }
      case "key": {
        const { text: keys, repeat = 1 } = input as z.infer<typeof inputs.key>;
        const presses = keys.trim().split(/\s+/).map(chord);
        const element = (await this.focused(true)) ?? (await this.page.$("body")) ?? undefined;
        for (let round = 0; round < repeat; round++) {
          for (const press of presses) {
            if (element) await guard?.before("press", { element, key: press });
            await this.page.keyboard.press(press);
          }
        }
        return this.acted("press", `Pressed ${presses.join(" ")}${repeat > 1 ? ` ${repeat} times` : ""}.`);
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
          await field.selectOption({ label: option }, { timeout: 3_000 }).catch(() => field.selectOption(option, { timeout: 3_000 }));
          return this.acted("select", `Chose "${option.slice(0, 80)}" in ${target.ref}.`, await this.describe(element));
        }
        if (kind === "tick") {
          await this.mayLeave(element);
          await guard?.before("click", { element });
          await field.setChecked(value === true || value === "true" || value === 1, { timeout: 4_000 });
          return this.acted("click", `Set ${target.ref}.`, await this.describe(element));
        }
        await guard?.before("fill", { element, text: String(value) });
        await field.fill(String(value), { timeout: 4_000 });
        return this.acted("fill", `Entered a value in ${target.ref}.`, await this.describe(element));
      }
      case "read_page": {
        const { filter, depth = 15, ref } = input as z.infer<typeof inputs.read_page>;
        await guard?.before("observe", undefined);
        return { parts: [text(await this.readPage(filter, depth, ref))], error: false };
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
        const head = await this.where();
        return { parts: [text(shown.length > MOST_TEXT ? `${head}\n\n${shown.slice(0, MOST_TEXT)}\n\n[The text was cut at ${MOST_TEXT} characters of ${shown.length}.]` : `${head}\n\n${shown === "" ? "[The page shows no text.]" : shown}`)], error: false };
      }
    }
  }

  /** After an action ran: what it started is let calm, the safeguards look at the result, and a page left against the customer's word is returned to. */
  private async acted(as: string, done: string, target?: string): Promise<Outcome> {
    await this.calm();
    const said = (await this.session.guard?.after(as, done)) ?? done;
    const back = await this.returned();
    return { parts: [text(`${said}${back ? ` ${back}` : ""}`)], error: back !== undefined, ...(back ? { failure: "refused" as const } : {}), changed: true, ...(target ? { target } : {}) };
  }

  /** Whether an address is the page the test starts at (its fragment aside). */
  private isStart(address: string): boolean {
    try {
      const url = new URL(address);
      return [this.start, ...(this.landed ? [this.landed] : [])].some((home) => url.origin === home.origin && url.pathname === home.pathname && url.search === home.search);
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
        const anchor = node.closest("a[href], area[href]") as HTMLAnchorElement | null;
        return anchor ? { href: anchor.href, target: anchor.target } : null;
      })
      .catch(() => null);
    if (!link || !/^https?:/i.test(link.href)) return;
    let to: URL;
    try {
      to = new URL(link.href);
    } catch {
      return;
    }
    if (to.origin !== this.origin) throw new Failed(`Not done: that link leads to another site (${to.origin}), and this test stays on the site under test. Nothing was clicked.`, "refused");
    const here = new URL(this.page.url());
    const samePage = to.pathname === here.pathname && to.search === here.search;
    if (this.limits.stay && !samePage) throw new Failed(`Not done: that link leads to another page (${this.shown(link.href)}), and the customer's instructions are to stay on this page. Nothing was clicked. That the link is there can still be reported.`, "refused");
  }

  private async navigate(asked: string): Promise<Outcome> {
    const guard = this.session.guard;
    const move = asked.trim().toLowerCase();
    if (move === "back" || move === "forward" || move === "reload") {
      await guard?.before("navigate", { path: this.pathOf(this.page.url()) });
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
    if (to.origin !== this.origin) throw new Failed(`Not opened: ${to.origin} is another site, and this test stays on the site under test.`, "refused");
    if (this.limits.stay && !this.isStart(to.toString())) throw new Failed("Not opened: the customer's instructions are to stay on the page under test.", "refused");
    await guard?.before("navigate", { path: `${to.pathname}${to.search}${to.hash}` });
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
    return { parts: [text(`${said} ${back ?? (await this.where())}`)], error: back !== undefined, ...(back ? { failure: "refused" as const } : {}), changed: true, target: this.shown(this.page.url()) };
  }

  private async click(member: "left_click" | "double_click" | "triple_click", target: Target, modifiers: string | undefined): Promise<Outcome> {
    const count = member === "left_click" ? 1 : member === "double_click" ? 2 : 3;
    const held = modifiers === undefined || modifiers.trim() === "" ? [] : modifiers.split("+").filter((part) => part !== "").map(keyName);
    let element: ElementHandle<Element> | undefined;
    if (target.type === "coordinate") {
      if (target.x < 0 || target.y < 0 || target.x >= VIEWPORT.width || target.y >= VIEWPORT.height) throw new Failed(`(${target.x}, ${target.y}) is outside the window (${VIEWPORT.width}×${VIEWPORT.height}). Scroll what you want into view first.`, "form");
      element = await this.at(target.x, target.y);
      if (!element) throw new Failed(`Nothing is at (${target.x}, ${target.y}).`, "not-found");
    } else {
      element = (await this.locator(target.ref).elementHandle({ timeout: 4_000 }).catch(() => null)) ?? undefined;
      if (!element) throw new Failed(this.stale(target.ref), "not-found");
    }
    const what = await this.describe(element);
    await this.mayLeave(element);
    await this.session.guard?.before("click", { element });
    for (const key of held) await this.page.keyboard.down(key);
    try {
      if (target.type === "coordinate") await this.page.mouse.click(target.x, target.y, { clickCount: count });
      // By reference the browser checks first that the click would reach the element: one covered by another is not clicked, and the model is told what covers it.
      else await this.locator(target.ref).click({ clickCount: count, timeout: 4_000 });
    } catch (error) {
      const words = (error as Error).message;
      const covering = /<([^>]{1,160})>[^\n]*intercepts pointer events/.exec(words);
      if (covering) throw new Failed(`${target.type === "ref" ? target.ref : "That place"} is covered by something else on the page (<${covering[1]}>), which would take the click. Deal with what covers it first, or scroll.`, "browser");
      throw error;
    } finally {
      for (const key of held.reverse()) await this.page.keyboard.up(key).catch(() => undefined);
    }
    return this.acted("click", target.type === "coordinate" ? `Clicked at (${target.x}, ${target.y})${what ? `: ${what}` : ""}.` : `Clicked ${target.ref}${what ? `: ${what}` : ""}.`, what);
  }

  /** The element at a place in the window, looked for through open shadow trees and one frame deep. */
  private async at(x: number, y: number): Promise<ElementHandle<Element> | undefined> {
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
    const handle = (await deepest(this.page, x, y)).asElement() as ElementHandle<Element> | null;
    if (!handle) return undefined;
    const frame = await handle.contentFrame().catch(() => null);
    if (!frame) return handle;
    const box = await handle.boundingBox();
    if (!box) return handle;
    const inner = (await deepest(frame, x - box.x, y - box.y).catch(() => undefined))?.asElement() as ElementHandle<Element> | null | undefined;
    return inner ?? handle;
  }

  /** The element that holds the focus, when it takes text (or, for a key press, whatever it is). */
  private async focused(any = false): Promise<ElementHandle<Element> | undefined> {
    const handle = (
      await this.page.evaluateHandle((whatever) => {
        let active = document.activeElement;
        for (let depth = 0; depth < 8 && active?.shadowRoot?.activeElement; depth++) active = active.shadowRoot.activeElement;
        if (!active || active === document.body || active === document.documentElement) return null;
        if (whatever) return active;
        const editable = active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "reset", "file", "image", "range", "color"].includes(active.type)) || (active as HTMLElement).isContentEditable;
        return editable ? active : null;
      }, any)
    ).asElement() as ElementHandle<Element> | null;
    return handle ?? undefined;
  }

  /** What an element is, in a few words of the page's own: its role or tag and its name. Never a value it holds. */
  private async describe(element: ElementHandle<Element>): Promise<string> {
    const words = await element
      .evaluate((node, secret) => {
        const named = node.closest("a, button, [role], input, select, textarea, label, summary") ?? node;
        const tag = named.getAttribute("role") ?? named.tagName.toLowerCase();
        if (named.matches(secret)) return `${tag} (a field that holds a secret)`;
        const name = named.getAttribute("aria-label") ?? (named instanceof HTMLInputElement || named instanceof HTMLTextAreaElement || named instanceof HTMLSelectElement ? (named.labels?.[0]?.textContent ?? named.getAttribute("placeholder") ?? named.getAttribute("name")) : named.textContent) ?? "";
        return `${tag} "${name.replace(/\s+/g, " ").trim().slice(0, 80)}"`;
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
    return linesOf(this.session.vault.scrub(snapshot));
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
    return body.length > MOST_TEXT ? `${head}\n${body.slice(0, MOST_TEXT)}\n[Cut at ${MOST_TEXT} characters of ${body.length}. Narrow it with a smaller depth or a ref.]` : `${head}\n${body}`;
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
    return scored
      .slice(0, 20)
      .map(({ line }) => `${this.written(line, 0).replace(/:$/, "")} ${inWindow(line.box!) ? `at ${middle(line.box!)}` : "(outside the window: scroll_to it)"}`)
      .join("\n");
  }
}
