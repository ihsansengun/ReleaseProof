import type { CheckStatus } from "./core.ts";

export type Answer = Exclude<CheckStatus, "not checked">;

type Item = {
  /** The browser sessions it is known to have been looked at in. Never fewer, whatever is said later. */
  seenIn: Set<number>;
  /** The answer the agent gave last, whatever code made of it, and whether it named a view. `by`: the last session it can have been seen in, where it is not said which it was. */
  last?: { answer: Answer; named: boolean; by?: number };
  /** The last session that any answer it had before can have been seen in, where it was never said of that one. */
  before?: number;
};

/**
 * For a test whose instructions ask for a browser of its own for each thing to check: whether two shared one, or may
 * have, by what the agent said of each. Two did where something of both was seen in the same session: a view that an
 * answer names, a finding, the second look at one. Two may have where it is not said where an answer was seen, and the
 * other was looked at in a session that it can have been. Pure.
 */
export class OwnSessions {
  private readonly items = new Map<string, Item>();

  private item(id: string): Item {
    const item = this.items.get(id) ?? { seenIn: new Set<number>() };
    this.items.set(id, item);
    return item;
  }

  /** The agent gave an item this answer. `named`: the sessions of the views it names. `shown`: those the agent had been shown the website in by then. */
  answered(id: string, answer: Answer, named: readonly number[], shown: readonly number[]): void {
    const item = this.item(id);
    const told = answer !== "could not tell";
    // The same answer given again is the one it was, and may name its views now. Another one is not: the views of the last say nothing of it.
    if (item.last?.answer !== answer) {
      // Where nothing could be told, nothing was carried out: that counts for as long as it is the answer.
      if (item.last?.by !== undefined && item.last.answer !== "could not tell") item.before = Math.max(item.before ?? 0, item.last.by);
      // With no view, it may have been tried anywhere, or not at all.
      item.last = { answer, named: false, by: told ? Math.max(1, ...shown) : Infinity };
    }
    if (named.length > 0) item.last.named = true;
    // What was told with no view was seen in the one session there was, where there was no more than one.
    this.sawIn(item, named.length === 0 && told && shown.length === 1 ? shown : named, true);
  }

  /** A finding against an item, or one that its answer names, was seen in these sessions. The answer rests on it, but for one that the item holds. */
  found(id: string, sessions: readonly number[]): void {
    const item = this.item(id);
    this.sawIn(item, sessions, item.last?.answer !== "holds");
  }

  /** An item was looked at in these sessions. Where its answer rests on that, it is said where that was seen, if one of them was there to be seen when it was given. */
  private sawIn({ seenIn, last }: Item, sessions: readonly number[], restsOnThem: boolean): void {
    for (const session of sessions) {
      seenIn.add(session);
      if (restsOnThem && last?.by !== undefined && session <= last.by) delete last.by;
    }
  }

  private mayShare(item: Item): boolean {
    const unsaid = ({ before, last }: Item): number[] => [before, last?.by].filter((by) => by !== undefined);
    return [...this.items.values()].some(
      (other) =>
        other !== item &&
        ([...item.seenIn].some((session) => other.seenIn.has(session)) || unsaid(item).some((by) => unsaid(other).length > 0 || [...other.seenIn].some((session) => session <= by))),
    );
  }

  /** Whether two of the items shared a session, or may have. */
  shared(): boolean {
    return [...this.items.values()].some((item) => this.mayShare(item));
  }

  /** Whether the answer an item has names no view, and may have been seen in a session of another's. */
  toBeNamed(id: string): boolean {
    const item = this.items.get(id);
    return item?.last?.by !== undefined && !item.last.named && this.mayShare(item);
  }
}
