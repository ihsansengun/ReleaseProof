import { Held, namesSecret } from "./execute/held.ts";

/**
 * Keeps credential values away from the model and out of stored output.
 *
 * The model is shown a placeholder such as {{secret:account.password}}. Tools
 * swap the real value in at the moment of use, and everything that comes back
 * is scrubbed before it is returned, logged or written to a report.
 */
const SECRET_FIELD = /pass(word|phrase)?|secret|token|api[-_]?key|credential/i;

/** How a character other than a letter or a digit can be written when a text is put into an address, a page or JSON. */
const ENCODED: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  [..."+/=.~_-:;,@!$&'()*"].map((char) => {
    const code = char.charCodeAt(0);
    const hex = code.toString(16);
    return [char, [`%${hex.toUpperCase()}`, `%${hex}`, `&#${code};`, `&#x${hex.toUpperCase()};`, `&#x${hex};`, `\\${char}`]];
  }),
);

/** What a browser encodes in each part of an address, beside spaces, control characters and all outside ASCII, where a page gives it the characters as they are (Chromium 159, which adds `|` in a path to the percent-encode sets of the URL Standard). */
const ENCODED_IN = { path: '"<>^`{|}', query: `"<>'`, fragment: '"<>`' } as const;
/**
 * A value as a browser writes it where a page puts it, as it is, into that part of an address. A `?` or `#` in it then
 * begins the next part, and the rest goes by that part's rules; where a script sets the part alone (`alone`:
 * `url.search = value`) it is encoded. What the browser leaves out of an address is not followed: a tab, a line break, and
 * a part of a path that is `.` or `..`.
 */
function inAddress(value: string, begins: keyof typeof ENCODED_IN, alone = false): string {
  let part = begins;
  let out = "";
  for (const char of value) {
    const next = char === "#" && part !== "fragment" ? "fragment" : char === "?" && part === "path" ? "query" : undefined;
    if (next !== undefined && !alone) {
      part = next;
      out += char;
    } else if (char === "\\" && part === "path") out += "/";
    else if (char === "'" && part === "query") out += "%27";
    else out += next !== undefined || char <= " " || char > "~" || ENCODED_IN[part].includes(char) ? encodeURIComponent(char) : char;
  }
  return out;
}

/**
 * The forms a value can take when an application repeats it: as given; with each character that is neither a letter
 * nor a digit written in one of the ways an address, a page or JSON writes it (percent-encoded, as an HTML character
 * reference, escaped with a backslash), all of them the same way; and as `encodeURIComponent`, `encodeURI`, a form or
 * query string (`URLSearchParams`) and a browser that is given it as it is (`inAddress`) write it, all with their codes
 * in small letters too; JSON with its slashes escaped; and a page's own text with its few named characters (`&amp;`).
 * A value an application wrote in another mixture of forms is not among them.
 */
export function secretForms(value: string): string[] {
  const forms = new Set([value]);
  if (/[^A-Za-z0-9]/.test(value)) {
    for (let way = 0; way < 6; way += 1) forms.add([...value].map((char) => ENCODED[char]?.[way] ?? char).join(""));
    // Half of a character that takes two cannot be encoded (a browser writes a stand-in for it), and is looked for as it is.
    const inAddresses = /\p{Surrogate}/u.test(value)
      ? []
      : [encodeURIComponent(value), encodeURI(value), new URLSearchParams([["v", value]]).toString().slice(2), inAddress(value, "path"), inAddress(value, "path", true), inAddress(value, "query"), inAddress(value, "query", true), inAddress(value, "fragment")];
    for (const address of inAddresses) {
      forms.add(address);
      forms.add(address.replace(/%[0-9A-F]{2}/g, (code) => code.toLowerCase()));
    }
    forms.add(value.replaceAll("/", "\\/"));
    forms.add(value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"));
  }
  return [...forms].filter((form) => form !== "");
}

/** The mark the engine ends a text it cut short with. */
const CUT_MARK = "\u2026";
/** The fewest characters of a withheld value's start, left by a cut, that are taken out with it. */
const CUT_LEAST = 4;

/**
 * Each form in `forms` (longest first) replaced by what is shown for it; and where the engine cut a text short in
 * the middle of one, the start of it left before the cut mark (at least `CUT_LEAST` characters) replaced too: a cut
 * made before the text was scrubbed would otherwise leave part of a withheld value.
 */
function withoutForms(text: string, forms: readonly (readonly [form: string, shown: string])[]): string {
  let out = text;
  for (const [form, shown] of forms) if (out.includes(form)) out = out.split(form).join(shown);
  return withoutCutStarts(out, forms);
}

/** The second half of it alone: the start of a form, left where a text was cut in the middle of one. */
function withoutCutStarts(text: string, forms: readonly (readonly [form: string, shown: string])[]): string {
  if (!text.includes(CUT_MARK)) return text;
  const parts = text.split(CUT_MARK);
  for (let at = 0; at < parts.length - 1; at += 1) {
    const part = parts[at]!;
    for (const [form, shown] of forms) {
      let cut = Math.min(form.length - 1, part.length);
      while (cut >= CUT_LEAST && !part.endsWith(form.slice(0, cut))) cut -= 1;
      if (cut >= CUT_LEAST) {
        parts[at] = `${part.slice(0, part.length - cut)}${shown}`;
        break;
      }
    }
  }
  return parts.join(CUT_MARK);
}

/**
 * How the browser's reading of a page (`ariaSnapshot`) writes a value: as it is, or with its runs of spaces joined;
 * and where it writes it in quotes, with a backslash before each quote and backslash, and a single quote twice.
 */
export function readForms(value: string): string[] {
  const inQuotes = [value, value.replace(/\s+/g, " ").trim()].flatMap((form) => [form, JSON.stringify(form).slice(1, -1)]);
  return [...new Set(inQuotes.flatMap((form) => [form, form.replaceAll("'", "''")]))].filter((form) => form !== "");
}

/** Replaces each of `values`, in each of its forms (`secretForms`), with `[withheld]`. Longest first. */
export function withheldScrubber(values: readonly string[], placeholder: (index: number) => string = () => "[withheld]"): (text: string) => string {
  const forms = values.flatMap((value, index) => (value === "" ? [] : secretForms(value).map((form) => [form, placeholder(index)] as const)));
  forms.sort((a, b) => b[0].length - a[0].length);
  return (text) => withoutForms(text, forms);
}

/**
 * A copy of a JSON-like value with `scrub` applied to every string in it, keys included, and to every number written
 * out. A walk over the values, not a replacement in the JSON text, so a value that looks like a number or a piece of
 * JSON cannot break the text.
 */
export function scrubStrings<T>(value: T, scrub: (text: string) => string): T {
  if (typeof value === "string") return scrub(value) as T;
  // A value of digits alone can be repeated as a number: such a number is given back as the scrubbed text.
  if (typeof value === "number" || typeof value === "bigint") {
    const text = String(value);
    const shown = scrub(text);
    return (shown === text ? value : shown) as T;
  }
  if (Array.isArray(value)) return value.map((item) => scrubStrings(item, scrub)) as T;
  if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [scrub(key), scrubStrings(item, scrub)])) as T;
  }
  return value;
}

export class SecretVault {
  private byName = new Map<string, string>();
  private public = new Map<string, string>();
  /**
   * Values only scrubbed, each in all its forms (`secretForms`): no placeholder of theirs is ever resolved, so nothing
   * can have one typed into a page.
   */
  private withheldForms: [name: string, form: string][] = [];
  /** Values read from fields of a page that hold a secret. Made with the first of them. */
  private learned?: Held;
  /** Those with a value of the run's own in them, as they stand in a text that was scrubbed of it (`keepAsTold`). */
  private readonly told = new Set<string>();
  /** Those of them that are looked for only beside a word that names a secret (`learnBeside`). */
  private beside?: Held;

  private register(name: string, value: string): string {
    this.byName.set(name, value);
    return `{{secret:${name}}}`;
  }

  /** Returns a copy of fixture data with secret fields replaced by placeholders. */
  maskFixtures(
    fixtures: Record<string, unknown>,
    extraFields: Record<string, string[]> = {},
  ): Record<string, unknown> {
    const masked: Record<string, unknown> = {};
    for (const [alias, data] of Object.entries(fixtures)) {
      if (data === null || typeof data !== "object") {
        masked[alias] = data;
        continue;
      }
      const extra = extraFields[alias] ?? [];
      masked[alias] = Object.fromEntries(
        Object.entries(data).map(([field, value]) =>
          typeof value === "string" && value !== "" && (SECRET_FIELD.test(field) || extra.includes(field))
            ? [field, this.register(`${alias}.${field}`, value)]
            : [field, value],
        ),
      );
    }
    return masked;
  }

  /**
   * Registers a value that is declared in the manifest, such as the password
   * of an account the application ships with. The model still works with a
   * placeholder. The value is not scrubbed from output: it is in a file
   * anyone can read, and such values are often ordinary words ("admin")
   * whose removal would garble every page that contains them.
   */
  declared(name: string, value: string): string {
    this.public.set(name, value);
    return `{{secret:${name}}}`;
  }

  /**
   * Registers a value the engine itself holds and never gives the model, such as the secret that lets the run past
   * its target's deployment protection (`target-access.ts`): every text that is scrubbed has it replaced by
   * `{{secret:<name>}}`, and that placeholder is never resolved, so the model cannot have it typed or sent anywhere.
   */
  withhold(name: string, value: string): void {
    if (value === "" || this.withheldForms.some(([, form]) => form === value)) return;
    for (const form of secretForms(value)) this.withheldForms.push([name, form]);
  }

  /**
   * Keeps values read from a page's fields that hold a secret (`FIELD_FACTS`), to be taken out of every text that is
   * scrubbed: `[not shown]` stands for each. They are the page's, and not the run's: nothing resolves to one, and no
   * decision of the run takes one for a value of its own (`scrubOwn`).
   */
  learn(values: readonly string[]): void {
    const fresh = values.filter((value) => value.trim().length >= 3);
    if (fresh.length > 0) (this.learned ??= new Held()).add(fresh);
    this.keepAsTold(fresh);
  }

  /**
   * The same for a value that can be an ordinary word or a small number ("production", "500"): it is taken only out of
   * a line that names a secret. Taken out everywhere, it would take the page's own words and prices with it.
   */
  learnBeside(values: readonly string[]): void {
    const fresh = values.filter((value) => value.trim().length >= 3);
    if (fresh.length > 0) (this.beside ??= new Held()).add(fresh);
  }

  /** Whether any value was learned from a page. */
  get learns(): boolean {
    return this.learned !== undefined || this.beside !== undefined;
  }

  /** Keeps how values with one of the run's own in them stand in a text once that one was replaced by its placeholder. */
  private keepAsTold(values: readonly string[]): void {
    for (const value of values) {
      const told = this.scrubOwn(value);
      if (told !== value && told.replace(/\{\{secret:[^}]+\}\}/g, "").trim() !== "") this.told.add(told);
    }
  }

  /** Whether a text holds a value learned from a page (`learn`, `learnBeside`). */
  holdsLearned(text: string): boolean {
    return (this.learned?.found(text) ?? false) || [...this.told].some((told) => text.includes(told)) || (this.beside !== undefined && text.split("\n").some((line) => namesSecret(line) && this.beside!.found(line)));
  }

  /** Whether any value is withheld (`withhold`). */
  get withholds(): boolean {
    return this.withheldForms.length > 0;
  }

  /** Replaces the withheld values alone with their placeholders (`withhold`): for text that holds nothing else of the vault's. */
  scrubWithheld(text: string): string {
    return withoutForms(text, this.withheldShown());
  }

  /** Each withheld form with its placeholder, longest first. */
  private withheldShown(): [form: string, shown: string][] {
    return this.withheldForms.map(([name, form]): [string, string] => [form, `{{secret:${name}}}`]).sort((a, b) => b[0].length - a[0].length);
  }

  /** Replaces placeholders with real values, anywhere inside a JSON-like value. */
  resolve<T>(value: T): T {
    if (typeof value === "string") {
      return value.replace(/\{\{secret:([^}]+)\}\}/g, (whole, name) => this.byName.get(name) ?? this.public.get(name) ?? whole) as T;
    }
    if (Array.isArray(value)) return value.map((v) => this.resolve(v)) as T;
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.resolve(v)])) as T;
    }
    return value;
  }

  /**
   * Whether a text is, holds or is part of a value this vault keeps, declared and withheld ones included (a withheld
   * value in each of its forms), in any case. Parts are looked for only from four characters on; shorter texts must be
   * the whole value. So are values learned from a page.
   */
  touches(text: string): boolean {
    return overlaps(text, [...this.byName.values(), ...this.public.values(), ...this.withheldForms.map(([, form]) => form), ...(this.learned?.all() ?? [])]);
  }

  /** Replaces real values with their placeholders in text about to leave the process, and takes out what was learned from a page. */
  scrub(text: string): string {
    let out = this.scrubOwn(text);
    if (this.learned !== undefined) {
      for (const told of [...this.told].sort((a, b) => b.length - a.length)) out = out.split(told).join("[not shown]");
      out = this.learned.scrub(out);
      // And the start of one that a cut left.
      if (out.includes(CUT_MARK)) out = withoutCutStarts(out, this.learned.all().map((value) => [value, "[not shown]"] as const));
    }
    if (this.beside === undefined) return out;
    return out.split("\n").map((line) => (namesSecret(line) ? this.beside!.scrub(line) : line)).join("\n");
  }

  /** The same without what was learned from a page: also how to tell whether a text holds a value of the run's own. */
  scrubOwn(text: string): string {
    let out = text;
    // Longest first, so a secret that contains another is replaced whole.
    // A form that is a word of the placeholder itself would be replaced in it again.
    const given = [...this.byName].flatMap(([name, value]) => readForms(value).filter((form) => form === value || !`{{secret:${name}}}`.includes(form)).map((form) => [name, form] as const));
    const entries = [...given, ...this.withheldForms].sort((a, b) => b[1].length - a[1].length);
    for (const [name, value] of entries) out = out.split(value).join(`{{secret:${name}}}`);
    // And the start of a withheld value that a cut left.
    return this.withheldForms.length === 0 ? out : withoutForms(out, this.withheldShown());
  }
}

/** Whether a text equals one of the values, or one holds the other, in any case. Parts count from four characters on. */
export function overlaps(text: string, values: readonly string[]): boolean {
  const t = text.trim().toLowerCase();
  if (t === "") return false;
  return values.some((value) => {
    const v = value.trim().toLowerCase();
    return v !== "" && (t === v || (v.length >= 4 && t.includes(v)) || (t.length >= 4 && v.includes(t)));
  });
}
