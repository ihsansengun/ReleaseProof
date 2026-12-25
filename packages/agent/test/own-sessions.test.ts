// Whether two things to check shared a browser session, or may have, by what the agent said of each (`OwnSessions`).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { OwnSessions, type Answer } from "../src/agent/own-sessions.ts";

/** How many random orders are tried. */
const ORDERS = 100_000;

/**
 * A thing the agent told, and what was really looked at then: an answer to an item, with the findings it names where it
 * names any or none, or a finding seen in a session, at first or at a second look, with the item it was put down against.
 */
type Told = { really: { item: string; session: number }[] } & (
  | { kind: "answer"; item: string; answer: Answer; named: number[]; shown: number[]; findings?: number[] }
  | { kind: "finding"; id: number; item?: string; session: number }
);

/** Numbers that look random and are the same each time. */
function numbers(): (below: number) => number {
  let state = 7;
  return (below) => {
    state = (state * 48271) % 2147483647;
    return Math.floor((state / 2147483647) * below);
  };
}

/**
 * An agent that says nothing false, and leaves some of it out: it opens browsers, looks at items in them, answers with
 * the views it saw or without, records findings, looks at them again, and names them in an answer or takes that back.
 */
function history(any: (below: number) => number): { told: Told[]; sessions: number } {
  const items = ["c1", "c2", "c3"].slice(0, 1 + any(3));
  const told: Told[] = [];
  const findings: { id: number; item?: string; sessions: number[] }[] = [];
  /** The answer an item has, where it was really looked at for it, whether that was told, and the findings it goes with. */
  const last = new Map<string, { answer: Answer; seen: number[]; known: boolean; findings: number[] }>();
  /** The findings of an item since its last answer: seen for the first time or again. */
  const since = new Map<string, { id: number; itsOwn: boolean }[]>();
  let sessions = 1;
  let shown = [1];
  const look = (): number => shown[any(2) === 0 ? shown.length - 1 : any(shown.length)]!;
  /** What an answer was of is not said yet, and this would say another session of it. */
  const saysAnother = (item: string, said: readonly number[]): boolean => {
    const now = last.get(item);
    return now !== undefined && now.answer !== "holds" && !now.known && now.seen.length > 0 && !said.includes(now.seen[0]!);
  };
  const seenIn = (finding: (typeof findings)[number], session: number, of: readonly string[]): void => {
    told.push({ kind: "finding", id: finding.id, ...(finding.item ? { item: finding.item } : {}), session, really: of.map((item) => ({ item, session })) });
    for (const item of of) {
      since.set(item, [...(since.get(item) ?? []), { id: finding.id, itsOwn: finding.item === item }]);
      const now = last.get(item);
      if (now && now.answer !== "holds") now.known = true;
    }
  };
  for (let step = 0; step < 3 + any(14); step++) {
    const item = items[any(items.length)]!;
    const does = any(10);
    if (does < 3 && sessions < 4) {
      sessions += 1;
      // An answer may be given in the turn that opened a browser, before the agent has seen anything of it.
      if (any(4) > 0) shown = [...shown, sessions];
    } else if (does === 3) {
      const its = any(4) > 0 ? [item] : [];
      const session = look();
      // What an answer without a view was of is what the finding put down after it shows.
      const seen = its.some((one) => saysAnother(one, [session])) ? last.get(item)!.seen[0]! : session;
      findings.push({ id: findings.length + 1, ...(its[0] ? { item: its[0] } : {}), sessions: [seen] });
      seenIn(findings.at(-1)!, seen, its);
    } else if (does === 4 && findings.length > 0) {
      const finding = findings[any(findings.length)]!;
      const seen = shown.at(-1)!;
      const of = items.filter((one) => one === finding.item || last.get(one)?.findings.includes(finding.id));
      if (finding.sessions.includes(seen) || of.some((one) => saysAnother(one, [seen]))) continue;
      finding.sessions.push(seen);
      seenIn(finding, seen, of);
    } else {
      const answer = (["holds", "does not hold", "could not tell"] as const)[any(3)]!;
      const before = last.get(item);
      const same = before?.answer === answer;
      const names = any(3) > 0;
      let named = any(3) === 0 ? findings.filter(() => any(2) === 0) : undefined;
      if (named && same && !names && saysAnother(item, named.flatMap((finding) => finding.sessions))) named = [];
      // The same answer again, with no view, is no other look. Nor is one that a finding shows: one it names, or one seen
      // since the answer before. And that something could not be told, with no view, says of no look: whether there was
      // one, no one can tell once there is more to go by.
      const shows = answer !== "holds" && ((named ?? []).length > 0 || (since.get(item) ?? []).some(({ itsOwn }) => itsOwn || !named));
      const looks = names || !(same || shows || answer === "could not tell");
      const now = looks ? [look()] : [];
      const seen = [...new Set([...(same ? before.seen : []), ...now])];
      const through = (named ?? []).flatMap((finding) => finding.sessions);
      last.set(item, { answer, seen, known: names || (same && before.known) || (answer !== "holds" && through.some((session) => seen.includes(session))), findings: named?.map((finding) => finding.id) ?? before?.findings ?? [] });
      since.delete(item);
      told.push({ kind: "answer", item, answer, named: names ? seen : [], shown, ...(named ? { findings: named.map((finding) => finding.id) } : {}), really: [...now, ...through].map((session) => ({ item, session })) });
    }
  }
  return { told, sessions };
}

/** What was told, by a plain reading of the whole of it: for each look at an item, every session it can have been in. */
function looks(told: readonly Told[], sessions: number): { item: string; in: number[] }[] {
  const all = Array.from({ length: sessions }, (_, index) => index + 1);
  const answers = (item: string, from: readonly Told[]) => from.flatMap((one) => (one.kind === "answer" && one.item === item ? [one] : []));
  /** The findings that the answer an item has goes with, by the end of these: left out of an answer, they are those of the one before. */
  const namedBy = (item: string, from: readonly Told[]): number[] => answers(item, from).flatMap((one) => (one.findings ? [one.findings] : [])).at(-1) ?? [];
  return told.flatMap((one, at) => {
    const earlier = told.slice(0, at);
    if (one.kind === "finding") {
      const of = new Set([...(one.item ? [one.item] : []), ...earlier.flatMap((other) => (other.kind === "answer" && namedBy(other.item, earlier).includes(one.id) ? [other.item] : []))]);
      return [...of].map((item) => ({ item, in: [one.session] }));
    }
    const known = [...one.named, ...earlier.flatMap((other) => (other.kind === "finding" && one.findings?.includes(other.id) ? [other.session] : []))].map((session) => ({ item: one.item, in: [session] }));
    const before = answers(one.item, earlier).at(-1);
    if (one.named.length > 0 || before?.answer === one.answer) return known;
    const after = answers(one.item, told.slice(at + 1));
    const changed = after.findIndex((other) => other.answer !== one.answer);
    // Said while nothing could be told, and taken back since: nothing was carried out.
    if (one.answer === "could not tell" && changed >= 0) return known;
    // The answer given again with its views says where it was seen, by the next answer that is another. So does a finding
    // it rests on: one of the item, seen since the answer before, or one that the answer names, for as long as it does.
    const until = changed < 0 ? told.length : told.indexOf(after[changed]!);
    const given = [one, ...after.slice(0, changed < 0 ? undefined : changed)];
    const goesWith = namedBy(one.item, told.slice(0, until));
    const rests = told.slice(0, until).flatMap((other, when) => {
      if (other.kind !== "finding") return [];
      const since = when > (before ? told.indexOf(before) : -1);
      return (other.item === one.item && since) || (goesWith.includes(other.id) && (since || given.some((answer) => answer.findings?.includes(other.id)))) ? [other.session] : [];
    });
    const said = [...given.flatMap((answer) => answer.named), ...(one.answer === "holds" ? [] : rests)];
    const can = one.answer === "could not tell" ? all : one.shown;
    return said.some((session) => can.includes(session)) ? known : [...known, { item: one.item, in: can }];
  });
}

/** Whether there is a way to have looked at them, by all that was told, in which two items had the same session. */
function canHaveShared(all: readonly { item: string; in: number[] }[]): boolean {
  const ways = (from: number, had: ReadonlyMap<number, string>): boolean => {
    const look = all[from];
    if (!look) return false;
    return look.in.some((session) => (had.has(session) && had.get(session) !== look.item) || ways(from + 1, new Map([...had, [session, look.item]])));
  };
  return ways(0, new Map());
}

describe("whether two things to check shared a browser", () => {
  test("what an answer did not say of where it was seen stays unsaid once another is given, whichever browsers were open by then", () => {
    const own = new OwnSessions();
    const give = (id: string, answer: Answer, named: number[], shown: number[]): boolean => { own.answered(id, answer, named, shown); return own.shared(); };
    assert.deepEqual([give("c1", "holds", [], [1, 2]), give("c1", "does not hold", [], [1, 2, 3]), give("c1", "holds", [2], [1, 2, 3])], [false, false, false], "one alone shares with none");
    assert.equal(give("c2", "holds", [4], [1, 2, 3, 4]), false, "it was opened after all of them");
    assert.equal(give("c3", "holds", [3], [1, 2, 3, 4]), true, "the second of them may have been seen in it");
  });

  test("the agent is asked for a view where its answer names none, and where that could be another's browser", () => {
    const own = new OwnSessions();
    const asked = () => ["c1", "c2", "c3"].filter((id) => own.toBeNamed(id));
    own.answered("c1", "holds", [], [1, 2]);
    assert.deepEqual(asked(), [], "nothing else was looked at yet");
    own.found(1, 2, "c2");
    assert.deepEqual(asked(), ["c1"], "an item that has no answer has none to name a view of");
    own.answered("c1", "holds", [3], [1, 2, 3]);
    assert.deepEqual([asked(), own.shared()], [[], true], "it names one, and where it was seen at first is still not said");
    own.answered("c3", "does not hold", [], [1, 2, 3]);
    assert.deepEqual(asked(), ["c3"]);
    own.found(2, 3, "c3");
    assert.deepEqual(asked(), [], "a finding says it");
    own.answered("c3", "could not tell", [], [1, 2, 3]);
    assert.deepEqual(asked(), [], "and where another came after it");
    own.answered("c3", "does not hold", [], [1, 2, 3]);
    assert.deepEqual(asked(), ["c3"], "one from before the last answer does not");
    own.answered("c3", "could not tell", [], [1, 2, 3]);
    own.answered("c3", "could not tell", [], [1, 2, 3], [2]);
    assert.deepEqual(asked(), [], "it does where the answer names it");
    own.answered("c3", "could not tell", [], [1, 2, 3], []);
    assert.deepEqual(asked(), ["c3"], "for as long as it does");
    // Of what was answered while there was one browser alone it is known, also where that was another's.
    const one = new OwnSessions();
    one.answered("c1", "holds", [], [1]);
    one.answered("c2", "holds", [1], [1]);
    assert.deepEqual([one.shared(), one.toBeNamed("c1")], [true, false]);
  });

  test("a finding put down against no item is that of an answer that names it, for as long as it does", () => {
    const own = new OwnSessions();
    own.found(1, 1);
    own.answered("c1", "does not hold", [], [1, 2], [1]);
    own.found(1, 2);
    own.answered("c2", "holds", [2], [1, 2]);
    assert.deepEqual([own.shared(), own.toBeNamed("c1")], [true, false], "its second look is one of the item too");
    own.answered("c1", "does not hold", [], [1, 2], []);
    assert.deepEqual([own.shared(), own.toBeNamed("c1")], [true, true], "it was looked at in both, and which the answer is of is not said any more");
    const other = new OwnSessions();
    other.found(1, 1);
    other.answered("c1", "does not hold", [1], [1], [1]);
    other.answered("c1", "does not hold", [1], [1], []);
    other.found(1, 2);
    other.answered("c2", "holds", [2], [1, 2]);
    assert.equal(other.shared(), false, "it was looked at again when it was no longer the item's");
  });

  test("in any order of answers, views, findings and second looks, it is said where they did or may have, and only there", () => {
    const wrong: string[] = [];
    let said = 0;
    let shared = 0;
    const any = numbers();
    for (let order = 0; order < ORDERS; order++) {
      const { told, sessions } = history(any);
      const own = new OwnSessions();
      for (const one of told) {
        if (one.kind === "finding") own.found(one.id, one.session, one.item);
        else own.answered(one.item, one.answer, one.named, one.shown, one.findings);
      }
      const had = new Map<number, string>();
      const really = told.some((one) => one.really.some(({ item, session }) => { const other = had.get(session); had.set(session, item); return other !== undefined && other !== item; }));
      const wanted = canHaveShared(looks(told, sessions));
      if (own.shared()) said += 1;
      if (really) shared += 1;
      if (own.shared() !== wanted || (really && !own.shared())) wrong.push(`${really ? "shared" : wanted ? "may have shared" : "each had its own"}, ${own.shared() ? "said" : "nothing said"}: ${JSON.stringify(told)}`);
    }
    assert.deepEqual([wrong.length, wrong.slice(0, 3)], [0, []]);
    // Both kinds came up often enough to tell.
    assert.equal(shared > ORDERS / 5 && said > shared && ORDERS - said > ORDERS / 5, true, `${shared} shared one, ${said} were said to, of ${ORDERS}`);
  });
});
