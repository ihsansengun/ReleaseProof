import type { CheckStatus } from "./core.ts";

export type Answer = Exclude<CheckStatus, "not checked">;

/** A session that shows where an answer was seen. `finding`: the one that says so, where only an answer of the item ties that to it. */
type Seen = { session: number; finding?: number };

type Item = {
  /** The browser sessions it is known to have been looked at in. Never fewer, whatever is said later. */
  seenIn: Set<number>;
  /** The findings its answers name, as last given. */
  names: readonly number[];
  /** The answer the agent gave last, whatever code made of it, and whether it named a view. `by`: the last session it can have been seen in. `rests`: what says where it was. */
  last?: { answer: Answer; named: boolean; by: number; rests: Seen[] };
  /** What its findings were seen in since its last answer. The next one, where it is another, may rest on that. */
  since: Seen[];
  /** The last session that any answer it had before can have been seen in, where it was never said of that one. */
  before?: number;
};

/** The last session that the answer an item has can have been seen in, where it is not said which it was. One opened later says nothing of it. */
const unsaid = ({ last }: Item): number | undefined => (last === undefined || last.rests.some(({ session }) => session <= last.by) ? undefined : last.by);

/**
 * For a test whose instructions ask for a browser of its own for each thing to check: whether two shared one, or may
 * have, by what the agent said of each. Two did where something of both was seen in the same session: a view that an
 * answer names, a finding, the second look at one. Two may have where it is not said where an answer was seen, and the
 * other was looked at in a session that it can have been. Pure.
 */
export class OwnSessions {
  private readonly items = new Map<string, Item>();
  /** The sessions each finding was seen in, at first and at each second look. */
  private readonly findings = new Map<number, number[]>();

  private item(id: string): Item {
    const item = this.items.get(id) ?? { seenIn: new Set<number>(), names: [], since: [] };
    this.items.set(id, item);
    return item;
  }

  /**
   * The agent gave an item this answer. `named`: the sessions of the views it names. `shown`: those the agent had been
   * shown the website in by then. `findings`: those it names, or undefined where it leaves them out: then the ones an
   * earlier answer named are still the item's, but say nothing of where another answer was seen.
   */
  answered(id: string, answer: Answer, named: readonly number[], shown: readonly number[], findings?: readonly number[]): void {
    const item = this.item(id);
    const told = answer !== "could not tell";
    // The same answer given again is the one it was, and may name its views now. Another one is not: the views of the last say nothing of it.
    if (item.last?.answer !== answer) {
      // Where nothing could be told, nothing was carried out: that counts for as long as it is the answer.
      const by = item.last?.answer === "could not tell" ? undefined : unsaid(item);
      if (by !== undefined) item.before = Math.max(item.before ?? 0, by);
      // What could not be told may have been tried anywhere, or not at all.
      item.last = { answer, named: false, by: told ? Math.max(1, ...shown) : Infinity, rests: answer === "holds" ? [] : item.since };
    }
    item.since = [];
    if (named.length > 0) item.last.named = true;
    // What was told with no view was seen in the one session there was, where there was no more than one.
    for (const session of named.length === 0 && told && shown.length === 1 ? shown : named) this.saw(item, { session }, true);
    if (!findings) return;
    item.names = findings;
    // One that it names no more says nothing of it.
    item.last.rests = item.last.rests.filter(({ finding }) => finding === undefined || findings.includes(finding));
    for (const finding of findings) for (const session of this.findings.get(finding) ?? []) this.saw(item, { session, finding }, answer !== "holds");
  }

  /** A finding was seen in this session, at first or at a second look. It is of the item it was put down against, and of each whose answer names it. The answer rests on it, but for one that the item holds. */
  found(finding: number, session: number, id?: string): void {
    this.findings.set(finding, [...(this.findings.get(finding) ?? []), session]);
    if (id !== undefined) this.item(id);
    for (const [one, item] of this.items) {
      if (one !== id && !item.names.includes(finding)) continue;
      const seen = one === id ? { session } : { session, finding };
      this.saw(item, seen, item.last?.answer !== "holds");
      item.since.push(seen);
    }
  }

  /** An item was looked at in a session. `rests`: the answer it has rests on that. */
  private saw(item: Item, seen: Seen, rests: boolean): void {
    item.seenIn.add(seen.session);
    if (rests) item.last?.rests.push(seen);
  }

  private mayShare(item: Item): boolean {
    const open = (one: Item): number[] => [one.before, unsaid(one)].filter((by) => by !== undefined);
    return [...this.items.values()].some(
      (other) =>
        other !== item &&
        ([...item.seenIn].some((session) => other.seenIn.has(session)) || open(item).some((by) => open(other).length > 0 || [...other.seenIn].some((session) => session <= by))),
    );
  }

  /** Whether two of the items shared a session, or may have. */
  shared(): boolean {
    return [...this.items.values()].some((item) => this.mayShare(item));
  }

  /** Whether the answer an item has names no view, and may have been seen in a session of another's. */
  toBeNamed(id: string): boolean {
    const item = this.items.get(id);
    return item?.last !== undefined && !item.last.named && unsaid(item) !== undefined && this.mayShare(item);
  }
}
