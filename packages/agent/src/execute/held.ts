// What a page's fields hold that is a secret: which fields those are, and the values read from them, kept so that they
// are taken out of everything that is told to a model and written down. For the planned steps and for the agent alike.
import { readdirSync, readFileSync } from "node:fs";
import { readForms, secretForms } from "../secrets.ts";

/**
 * Words as they are told and written down, whoever chose them (a page for a name, the model for a note): without the
 * characters that draw nothing or change the direction in which what follows is drawn (the Unicode format class: the
 * bidirectional controls, the zero-width characters, tags), and with a space for each control character. A line that
 * holds them reads as one thing and is another. A line break and a tab stay where they are; a line or paragraph
 * separator becomes a space. Only what is told and kept goes through here: an element is found and matched by what the
 * page itself holds.
 */
export const plain = (words: string): string => words.replace(/\p{Cf}+/gu, "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]+/g, " ");

/** The most secret values one test keeps. */
const MOST_HELD = 400;
/** A value this long is taken out wherever it stands; a shorter one where it stands as a word of its own, so that a three-digit code does not take a place in the window with it. */
const WHOLE_FROM = 8;
/** The most of one value that is kept: of a longer one, this much from its beginning. */
export const MOST_OF_A_VALUE = 20_000;
/** A value this long is also taken out in pieces: a page, or a record that is cut to a length, may show only part of a long key. */
const PIECES_FROM = 32;
/** A value longer than this is looked for as it is, and in pieces: in every form of it (`readForms`) many such would fill the memory. */
const READ_FORMS_TO = 1_000;
/** And only up to this length in the forms an address or a page's own text writes it in (`secretForms`), which are more. */
const WRITTEN_FORMS_TO = 200;
/** The shortest piece of such a value that is taken out. */
const PIECE = 16;
/** The most pieces kept for all values together. A value past this is still taken out where it stands whole. */
const MOST_PIECES = 200_000;

/** A value as a pattern: written as it is, with any run of whitespace where it has one (a page draws a line break as a space). */
const patternOf = (form: string): RegExp =>
  new RegExp(
    form
      .trim()
      .split(/\s+/)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("\\s+"),
    "g",
  );
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const LETTER = /\p{L}/u;

/** A run of this many characters that stands in the run's own words is the run's, and stays where a kept value would take it out. */
const OWN_RUN = 12;
let ownWords: string | undefined;
let ownRuns: Uint8Array | undefined;
const RUN_BITS = 1 << 25;
/** The bit that stands for the `OWN_RUN` characters of a text from one place on. */
const bitOf = (text: string, from: number): number => {
  let hash = 0x811c9dc5;
  for (let index = from; index < from + OWN_RUN; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return (hash >>> 0) % RUN_BITS;
};
/**
 * The run's own fixed words: its marks, its labels, its refusal reasons and its sentences, as they stand in the source
 * of the agent and of the steps it takes (the files in `agent/` and beside this one), without the comments, with
 * what a string writes with a backslash as it reads, and with every run of whitespace as one space.
 *
 * A page decides what its fields hold. Without this, a field of a secret's purpose that holds one of these words
 * would take that word out of everything the run says. Empty where the source cannot be read: then every value is
 * kept as before.
 */
const wordsOfTheRun = (): string => {
  if (ownWords !== undefined) return ownWords;
  let source = "";
  try {
    for (const folder of ["../agent/", "./"]) {
      const at = new URL(folder, import.meta.url);
      for (const name of readdirSync(at)) if (name.endsWith(".ts")) source += `\n${readFileSync(new URL(name, at), "utf8")}`;
    }
  } catch {
    source = "";
  }
  ownWords = source
    .split("\n")
    .filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line))
    .join("\n")
    .replace(/\\(u[0-9a-fA-F]{4}|[^])/g, (_, written: string) => (written.length === 5 ? String.fromCharCode(Number.parseInt(written.slice(1), 16)) : written === "n" ? " " : written))
    .replace(/\s+/g, " ");
  // Every run of `OWN_RUN` characters in them, as one bit each: most runs that are not there are told so without a search.
  ownRuns = new Uint8Array(RUN_BITS >>> 3);
  for (let index = 0; index + OWN_RUN <= ownWords.length; index++) {
    const bit = bitOf(ownWords, index);
    ownRuns[bit >>> 3]! |= 1 << (bit & 7);
  }
  return ownWords;
};
/** Whether a run of `OWN_RUN` characters stands in the run's own words. A run that is mostly line breaks, or has no letter in it, is no run of words. */
const ownRun = (run: string): boolean => {
  const words = run.replace(/\s+/g, " ");
  const own = wordsOfTheRun();
  if (words.length !== OWN_RUN || !LETTER.test(words) || ownRuns === undefined) return false;
  const bit = bitOf(words, 0);
  return (ownRuns[bit >>> 3]! & (1 << (bit & 7))) !== 0 && own.includes(words);
};
/**
 * Whether a text stands in the run's own words: anywhere from `WHOLE_FROM` characters on, as a word of its own when
 * shorter. Never a text without a letter: a code of digits is no word of the run's, whatever numbers its source holds.
 */
const ofTheRun = (text: string): boolean => {
  const words = text.replace(/\s+/g, " ");
  const own = wordsOfTheRun();
  if (words.trim().length < 3 || !LETTER.test(words) || own === "") return false;
  if (words.length >= WHOLE_FROM) return own.includes(words);
  for (let at = own.indexOf(words); at >= 0; at = own.indexOf(words, at + 1)) {
    const before = own[at - 1];
    const after = own[at + words.length];
    if ((before === undefined || !LETTER_OR_DIGIT.test(before)) && (after === undefined || !LETTER_OR_DIGIT.test(after))) return true;
  }
  return false;
};

/**
 * The secret values a test has read out of fields, kept for the whole test: a value stays covered after its field is
 * gone or has changed its kind, and in a fresh session. Everything that leaves for the model, and everything that is
 * written down, passes through `scrub` where messages and records are put together (`core.ts`).
 *
 * Not found, in a text or on the page: a value of fewer than three characters (it would take every "42" with it), and
 * a value written another way than the field holds it (with a space between its letters, in another case, reversed).
 *
 * Not kept, and so not taken out: a value that stands in the run's own fixed words (`wordsOfTheRun`). And where a
 * kept value is found, a run of `OWN_RUN` characters or more inside it that stands in those words is left standing.
 * A page decides what its fields hold, and it must not be able to take the run's marks, its labels or the reason of a
 * refusal out of what the model is told and what is written down. What this leaves is in the design note.
 */
export class Held {
  private readonly values = new Set<string>();
  private ordered: string[] = [];
  private patterns: { pattern: RegExp; anywhere: boolean }[] = [];
  /** What each value is looked for as, worked out once: a new value leaves the others' as they are. */
  private readonly written = new Map<string, { pattern: RegExp; anywhere: boolean }[]>();
  private readonly pieces = new Set<string>();
  /** What has been looked up in the run's own words, so that a place met again is not looked up again. */
  private readonly looked = new Map<string, boolean>();
  /** Values read and not kept, so that each is told of once: as many as are kept, and past that every one is told of each time. */
  private readonly notKept = new Set<string>();
  /**
   * `learned`: told of each value as it is first kept, so that what writes a record of its own (the live log) withholds
   * it too. Told as well, with no value, of one that is read and not kept: it is a secret all the same, and a picture
   * taken before its field was one that hides it may show it.
   */
  constructor(private readonly learned: (values: string[]) => void = () => undefined) {}

  /** Keeps values read from fields that hold a secret. */
  add(values: readonly string[]): void {
    const fresh: string[] = [];
    let passedOver = false;
    // As the field holds it, and as it is told and written down (`plain`): a value with a character in it that is not
    // seen is known in both forms, and is taken out of a line whichever of the two the line holds.
    const forms = values.flatMap((value) => {
      const told = plain(value);
      return told !== value && told.trim().length >= 3 ? [value, told] : [value];
    });
    for (const given of forms) {
      const value = given.slice(0, MOST_OF_A_VALUE);
      if (this.values.has(value) || this.notKept.has(value)) continue;
      if (this.values.size >= MOST_HELD || ofTheRun(value.trim())) {
        if (this.notKept.size < MOST_HELD) this.notKept.add(value);
        passedOver = true;
        continue;
      }
      this.values.add(value);
      fresh.push(value);
      if (value.length < PIECES_FROM) continue;
      // As written, and as a page that draws its line breaks as spaces shows it.
      for (const form of new Set([value, value.replace(/\s+/g, " ")])) {
        for (let index = 0; index + PIECE <= form.length && this.pieces.size < MOST_PIECES; index++) this.pieces.add(form.slice(index, index + PIECE));
      }
    }
    if (fresh.length === 0) {
      if (passedOver) this.learned([]);
      return;
    }
    this.ordered = [...this.values].sort((one, other) => other.length - one.length);
    this.patterns = this.ordered.flatMap((value) => {
      const known = this.written.get(value);
      if (known) return known;
      const forms = new Set(value.length > READ_FORMS_TO ? [value] : readForms(value));
      try {
        forms.add(encodeURIComponent(value));
        if (value.length <= WRITTEN_FORMS_TO) for (const form of secretForms(value)) forms.add(form);
      } catch {
        // A value that no address can carry has one form only.
      }
      const patterns = [...forms].map((form) => ({ pattern: patternOf(form), anywhere: form.length >= WHOLE_FROM }));
      this.written.set(value, patterns);
      return patterns;
    });
    this.learned(fresh);
  }

  has(value: string): boolean {
    return this.values.has(value);
  }

  /**
   * Whether a field that hides what it holds held this before, and it is not kept. For pictures alone: a field that
   * holds it is covered in them, also while it shows it. Nothing is taken out of any words for it.
   */
  passedOver(value: string): boolean {
    return this.notKept.has(value.slice(0, MOST_OF_A_VALUE));
  }

  /** Every value kept, longest first. */
  all(): readonly string[] {
    return this.ordered;
  }

  /**
   * Where kept values stand in a text, as written and as an address carries them: each place from its first character
   * to just past its last, one after another, none overlapping. `edge`: a place in the text where one piece of it ends and the
   * next begins (two pieces of a page's text that are joined here), which ends a word as a space does.
   */
  spans(words: string, edge: (index: number) => boolean = () => false): [number, number][] {
    if (this.ordered.length === 0 || words.length < 3) return [];
    const found: [number, number][] = [];
    for (const { pattern, anywhere } of this.patterns) {
      pattern.lastIndex = 0;
      for (let match = pattern.exec(words); match; match = pattern.exec(words)) {
        const start = match.index;
        const end = start + match[0].length;
        if (end === start) {
          pattern.lastIndex = start + 1;
          continue;
        }
        const before = start === 0 || edge(start) ? undefined : Array.from(words.slice(Math.max(0, start - 2), start)).pop();
        const after = end >= words.length || edge(end) ? undefined : Array.from(words.slice(end, end + 2))[0];
        if (anywhere || ((before === undefined || !LETTER_OR_DIGIT.test(before)) && (after === undefined || !LETTER_OR_DIGIT.test(after)))) found.push([start, end]);
        else pattern.lastIndex = start + 1;
      }
    }
    if (this.pieces.size > 0) {
      for (let index = 0; index + PIECE <= words.length; index++) if (this.pieces.has(words.slice(index, index + PIECE))) found.push([index, index + PIECE]);
    }
    if (found.length === 0) return found;
    found.sort((one, other) => one[0] - other[0]);
    const merged: [number, number][] = [found[0]!];
    for (const [start, end] of found.slice(1)) {
      const last = merged[merged.length - 1]!;
      if (start <= last[1]) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    }
    return merged.flatMap((place) => this.withoutOwn(words, place));
  }

  /**
   * A place where a kept value stands, without the runs of `OWN_RUN` characters in it that stand in the run's own
   * words. What is left between and beside such runs is taken out without the whitespace at its ends: a value may end
   * one word further than the run's sentence does. A place with no such run in it is taken out as it stands.
   */
  private withoutOwn(words: string, [start, end]: [number, number]): [number, number][] {
    if (end - start < OWN_RUN) return [[start, end]];
    const left: [number, number][] = [];
    let from = start;
    for (let index = start; index + OWN_RUN <= end; index++) {
      const run = words.slice(index, index + OWN_RUN);
      let own = this.looked.get(run);
      if (own === undefined) {
        if (this.looked.size >= MOST_PIECES) this.looked.clear();
        own = ownRun(run);
        this.looked.set(run, own);
      }
      if (!own) continue;
      if (index > from) left.push([from, index]);
      from = Math.max(from, index + OWN_RUN);
    }
    if (from === start) return [[start, end]];
    if (from < end) left.push([from, end]);
    return left.flatMap(([first, last]): [number, number][] => {
      while (first < last && /\s/.test(words[first]!)) first++;
      while (last > first && /\s/.test(words[last - 1]!)) last--;
      return last > first ? [[first, last]] : [];
    });
  }

  /** Whether a text holds a kept value, or a piece of a long one. */
  found(words: string): boolean {
    return this.spans(words).length > 0;
  }

  /** A text with every kept value taken out, as written and as an address carries it, and every piece of a long one. */
  scrub(words: string): string {
    const spans = this.spans(words);
    if (spans.length === 0) return words;
    let kept = "";
    let from = 0;
    for (const [start, end] of spans) {
      kept += `${words.slice(from, start)}[not shown]`;
      from = end;
    }
    return kept + words.slice(from);
  }
}

/** Words that name a secret, in a text of small letters and digits with a space for everything else (`namesSecret`). */
const SECRET_NAMES =
  /pass ?(word|code|phrase)|passwd|\bpwd\b|secret|token|\b(api|access|private|auth|license|licence|signing|encryption|recovery|ssh) ?keys?\d*\b|\bcards? ?(numbers?|no|num|nr)\d*\b|\bcc ?(number|num|no|nr)\b|\bccn\b|\b(credit|debit) ?card\b|\bcvv ?2?\b|\bcvc ?2?\b|\bcsc\b|\bcvn\b|security ?code|card ?code|verification ?(code|value|number)|\botps?\d*\b|\btotp\d*\b|one ?time|\b2 ?fa\b|two ?factor|\bmfa\b|\b(auth|authentication|login|sms|confirmation|access|recovery|backup|reset|unlock) ?codes?\d*\b|(?<!\b(?:zip|post|postal|area|sort|country) (?:code )?)\b\d+ ?digits? codes?\b|\bpin\d*\b/;
/**
 * Names that hold such a word and name no secret, as a whole: how many tokens there may be, what one is called, what is
 * given once. A longer name may be a token's own ("Token (expires in 30 days)").
 */
const NAMES_NO_SECRET = /^((max|maximum|min|minimum|total) (input |output |completion )?tokens?|tokens? (name|limit|count|budget|amount)|one ?time (donation|gift|fee|charge|purchase|amount)|secret santa)$/;
/** Names that are a secret's as a whole. In a longer one the word speaks of the user's name and the address as well. */
const WHOLE_NAMES = /^((api|client|access) ?)?credentials?$/;
/**
 * The keys in what a list offers, or the button that opens one shows, where most words are ordinary ones ("Read-only",
 * "RSA-4096", "eu-west-1", "31-Dec-2027"): each word in which letters and digits change places as they do in no
 * ordinary one, and each number written as a card's is. A key that is not written so is not known there. A function
 * made of text, as `FIELD_FACTS` is, for the page asks it too.
 */
export const KEYS_IN = new Function(
  "text",
  String.raw`
  const isKey = (word) => {
    const mixed = (word.match(/[\p{L}\d]{4,}/gu) || []).filter((piece) => /\p{L}/u.test(piece) && /\d/.test(piece));
    return mixed.join("").length >= 8 && mixed.some((piece) => /\p{L}\d+\p{L}|\d\p{L}+\d/u.test(piece));
  };
  const all = text.slice(0, 4000);
  const cards = all.match(/(?<![\d+])\d{4}([ -]?)\d{4}\1\d{4}\1\d{1,7}(?!\d)/g) || [];
  return [...new Set([...cards, ...all.split(/\s+/).map((word) => word.replace(/^[^\p{L}\d]+|[^\p{L}\d=]+$/gu, "")).filter(isKey)])];
`,
) as (text: string) => string[];
/** Whether a line of text names a secret, as the name of a field does. */
export const namesSecret = (line: string): boolean => SECRET_NAMES.test(line.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[^A-Za-z0-9]+/g, " ").toLowerCase());

/** A field as the run reads it: whether it holds a secret by its purpose, what it holds, and where it is drawn in its own document. */
export type FieldFacts = { secret: boolean; values: string[]; box: [number, number, number, number] };

/**
 * Asked of one element, in the page: whether it is a field, whether it holds a secret by its purpose, what it holds,
 * and where it is drawn. A secret by purpose is a password, a card number or its security code, a one-time code, a
 * PIN, a token, a key or anything named a secret: by the field's kind, by what the browser is told to fill it with,
 * by how it is named and labelled, and by being drawn as dots. Written as text and made into a function here, so that
 * it is the same wherever it runs (through `ask`, or in a world of the run's own) and no build step wraps
 * anything in it.
 */
export const FIELD_FACTS = new Function(
  "node",
  "kinds",
  `
  const most = ${MOST_OF_A_VALUE};
  const purpose = ${SECRET_NAMES};
  const other = ${NAMES_NO_SECRET};
  const whole = ${WHOLE_NAMES};
  const keysIn = ${KEYS_IN.toString()};` +
    String.raw`
  if (!node || node.nodeType !== 1) return null;
  const tag = node.tagName;
  const editable = node.isContentEditable === true;
  const text = () => String(Object.getOwnPropertyDescriptor(Node.prototype, "textContent").get.call(node) || "");
  // A button that opens a list shows a choice, which holds a secret where a key is in it.
  const button = node.getAttribute("role") === "combobox" && !editable && !["INPUT", "TEXTAREA", "SELECT"].includes(tag);
  if (button && keysIn(text()).length === 0) return null;
  if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT" && !editable && !["textbox", "searchbox", "combobox", "spinbutton"].includes(node.getAttribute("role"))) return null;
  const type = tag === "INPUT" ? (node.getAttribute("type") || "text").toLowerCase() : "";
  if (["hidden", "checkbox", "radio", "button", "submit", "reset", "file", "image", "range", "color"].includes(type)) return null;
  // The words of a label without what the fields in it hold: the choices of a list, a text that is typed.
  const wordsOf = (label) => {
    let words = "";
    for (const rest of [[label]]) while (rest.length > 0 && words.length < 200) {
      const at = rest.pop();
      if (typeof at === "string") words += at;
      else if (at.nodeType === 3) words += at.nodeValue || "";
      else if (at.nodeType === 1) {
        if (at === node || /^(SELECT|TEXTAREA|SCRIPT|STYLE)$/i.test(at.tagName) || at.isContentEditable === true || at.getAttribute("role") === "textbox") { words += " "; continue; }
        rest.push(...Array.from(Object.getOwnPropertyDescriptor(Node.prototype, "childNodes").get.call(at)).reverse());
      }
    }
    return words.slice(0, 200);
  };
  let named = "";
  const add = (name) => {
    const words = String(name || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[^A-Za-z0-9]+/g, " ").toLowerCase().trim();
    named += " " + (other.test(words) ? "" : whole.test(words) ? "secret" : words);
  };
  for (const key of ["name", "id", "placeholder", "aria-label", "title", "autocomplete"]) add(node.getAttribute(key));
  // Every data- attribute counts as a name, as a test or framework may name a field only there.
  const attributes = node.attributes;
  for (let i = 0; attributes && i < attributes.length; i++) if (/^data-/.test(attributes[i].name)) add(String(attributes[i].value || "").slice(0, 200));
  try {
    if (node.labels) for (const label of node.labels) add(wordsOf(label));
    const root = node.getRootNode();
    for (const id of (node.getAttribute("aria-labelledby") || "").split(/\s+/)) {
      const by = id && root && root.getElementById ? root.getElementById(id) : null;
      if (by && by !== node) add(wordsOf(by));
    }
  } catch (error) {}
  let drawn = false;
  try {
    const security = getComputedStyle(node).webkitTextSecurity;
    drawn = typeof security === "string" && security !== "" && security !== "none";
  } catch (error) {}
  let matched = false;
  try { matched = node.matches(kinds); } catch (error) {}
  const secret = matched || type === "password" || drawn || purpose.test(named);
  const values = [];
  if (tag === "SELECT") {
    values.push(String(node.value || ""));
    const chosen = node.selectedOptions && node.selectedOptions[0];
    if (chosen) values.push(String(chosen.textContent || ""));
  } else if (tag === "INPUT" || tag === "TEXTAREA") values.push(String(node.value || ""));
  // By the browser's own property.
  else values.push(...(button ? keysIn(text()) : [text()]));
  const box = node.getBoundingClientRect();
  return { secret, values: values.map((value) => value.trim().slice(0, most)).filter((value) => value.length >= 3).slice(0, 4), box: [box.x, box.y, box.width, box.height] };
`,
) as (node: Element, kinds: string) => FieldFacts | null;

/** The same, as the browser's own control channel takes a function. */
export const FIELD_FACTS_SOURCE = FIELD_FACTS.toString();

/** Roles whose line of the tree ends in the value the field holds. */
export const HOLDS_A_VALUE = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);
/** A line of a field without the value it holds, and without the quotes the browser puts it in where a name has a colon. */
export const withoutValue = (words: string): string => {
  const head = /^['"]?([a-z/]+(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*)['"]?(:.*)?$/i.exec(words);
  return head ? `${head[1]}: [not shown: a field that holds a secret]` : "textbox: [not shown: a field that holds a secret]";
};
