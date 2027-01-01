// What code measured on a page is told to the agent whether or not it asked for it.
//
// `inspect` measures the page in the window, and only when the agent calls it. A page that it leaves without that is
// measured too, before the step that may take it away (`measureBefore` in `probes.ts`). What was off there is told once,
// at the end of that turn: a line a kind, with how many and one of them named. As with `inspect`, each is a place to look
// at and no conclusion. A page with nothing off adds no word. No browser and no model here, and nothing changes an answer.
import { createHash } from "node:crypto";

/** What something of a page's is known by for a whole test, from its words: short, for a page may say what it likes, at any length. */
export const knownBy = (words: string): string => createHash("sha256").update(words).digest("base64url").slice(0, 22);

/**
 * One kind of what is off on a page. `ids`: each that is off, by what it is known by wherever it is met, so that what is
 * on every page is told once (`knownBy`); never shown. `line`: what is said of those of them that are `news`, with each text of the
 * page's cut to `most` characters, once secrets are taken out of it.
 */
export type Off = { kind: string; ids: readonly string[]; line: (news: readonly string[], most: number) => string };
/** What was found on a page. `page`: its name for the agent, asked for as it is told. `inspected`: the agent asked for this, and is given all of it in the answer to that. */
export type Look = { page: () => string; off: readonly Off[]; inspected: boolean };

/** Room for a note, and for those so far as they are told again, in characters. */
export const [MOST_OF_A_NOTE, MOST_OF_NOTED] = [900, 1_500];
/** What each text of the page's is cut to in a note, and what where that leaves no room for a kind. */
const TEXTS = [80, 40];

/** What the agent was told of what code found, in all browser sessions of a test. */
export class Told {
  /** What it was told of, by kind and id, each with the turn that ended with it. */
  private readonly told = new Map<string, number>();
  private turn = 0;
  /** What was found since the agent was last told. */
  private looks: Look[] = [];
  /** The notes so far, for an agent that has forgotten them: each with the turn it is of, and with what it tells of. */
  private readonly notes: { said: string; turn: number; found: string[] }[] = [];

  found(look: Look): void {
    this.looks.push(look);
  }

  private newsOf = ({ kind, ids }: Off): string[] => ids.filter((id) => !this.told.has(`${kind} ${id}`));
  private tells = ({ kind, ids }: Off): void => ids.forEach((id) => this.told.set(`${kind} ${id}`, this.turn));

  /** Whether the agent was told of it, and replied after that. `turns`: how many replies it gave. */
  wasTold = (found: string, turns: number): boolean => (this.told.get(found) ?? Infinity) < turns;

  /** What the agent is to be told at the end of a turn, a note a page. `answered`: it is given the answers to its calls as well, and with them what `inspect` found. `turn`: which it is. */
  news(answered: boolean, turn = 0): string[] {
    this.turn = turn;
    const looks = this.looks.splice(0);
    const given = (look: Look) => answered && look.inspected;
    looks.filter(given).forEach(({ off }) => off.forEach(this.tells));
    return looks.flatMap((look) => (given(look) ? [] : (this.note(look) ?? [])));
  }

  /** What is news of a page, in as many kinds as there is room for. What is left out was not told. */
  private note({ page, off }: Look): string | undefined {
    const news = off.filter((one) => this.newsOf(one).length > 0);
    if (news.length === 0) return undefined;
    const where = page();
    const head = `[Measured by code on ${where}, before a step of yours. These are places to look at, not conclusions: a finding of one can name a view you had of that page.`;
    const rest = (left: readonly Off[]) => (left.length > 0 ? [`- and ${left.flatMap(this.newsOf).length} more: inspect lists them there.`] : []);
    const fitted = TEXTS.map((most) => {
      const lines = new Map<Off, string>();
      for (const one of news) {
        const line = `- ${one.line(this.newsOf(one), most)}`;
        if ([head, ...lines.values(), line, ...rest(news)].join("\n").length < MOST_OF_A_NOTE) lines.set(one, line);
      }
      return lines;
    });
    const lines = fitted.find((one) => one.size === news.length) ?? fitted.at(-1)!;
    const said = [...lines.values(), ...rest(news.filter((one) => !lines.has(one)))].join("\n");
    const found = [...lines.keys()].flatMap((one) => this.newsOf(one).map((id) => `${one.kind} ${id}`));
    [...lines.keys()].forEach(this.tells);
    this.notes.push({ said: `On ${where}:\n${said}`, turn: this.turn, found });
    return `${head}\n${said}]`;
  }

  /** The notes so far, and the latest of them where there is no room for all: for the first message of a conversation that begins anew. `clean`: takes out what is known to be a secret by now. */
  again(clean: (words: string) => string): string[] {
    const head = "What code has found so far on pages of this website. Places to look at, not conclusions:";
    const left = (count: number) => (count > 0 ? [`(Before these ${count} more, which there is no room for.)`] : []);
    const kept: string[] = [];
    for (const { said } of [...this.notes].reverse()) {
      const note = clean(said);
      if ([head, ...left(1_000), note, ...kept].join("\n").length > MOST_OF_NOTED) break;
      kept.unshift(note);
    }
    // A note of the turn that ended here is told nowhere else: where it has no room, what it tells of was told to nobody.
    for (const { turn, found } of this.notes.slice(0, this.notes.length - kept.length)) if (turn === this.turn) for (const one of found) this.told.delete(one);
    return kept.length === 0 ? [] : [head, ...left(this.notes.length - kept.length), ...kept];
  }
}
