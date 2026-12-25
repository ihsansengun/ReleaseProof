// Whether two things to check shared a browser session, or may have, by what the agent said of each (`OwnSessions`).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { OwnSessions, type Answer } from "../src/agent/own-sessions.ts";

/** How many random orders are tried. */
const ORDERS = 100_000;

/** A thing that happened to an item, as it was told, and the sessions it was really looked at in then. */
type Told = { item: string; really: number[] } & ({ kind: "answer"; answer: Answer; named: number[]; shown: number[] } | { kind: "finding"; sessions: number[] });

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
 * the views it saw or without, records findings and looks at them again.
 */
function history(any: (below: number) => number): { told: Told[]; sessions: number } {
  const items = ["c1", "c2", "c3"].slice(0, 1 + any(3));
  const told: Told[] = [];
  const findings: { item: string; sessions: number[] }[] = [];
  const last = new Map<string, { answer: Answer; seen: number[]; named: boolean }>();
  let sessions = 1;
  let shown = [1];
  for (let step = 0; step < 3 + any(14); step++) {
    const item = items[any(items.length)]!;
    const does = any(10);
    if (does < 3 && sessions < 4) {
      sessions += 1;
      // An answer may be given in the turn that opened a browser, before the agent has seen anything of it.
      if (any(4) > 0) shown = [...shown, sessions];
    } else if (does === 3) {
      // What an answer without a view was of is what the finding put down after it shows.
      const now = last.get(item);
      const seen = now !== undefined && now.answer !== "holds" && !now.named && now.seen.length > 0 ? now.seen[0]! : shown.at(-1)!;
      findings.push({ item, sessions: [seen] });
      told.push({ kind: "finding", item, sessions: [seen], really: [seen] });
    } else if (does === 4 && findings.length > 0) {
      const finding = findings[any(findings.length)]!;
      const seen = shown.at(-1)!;
      if (finding.sessions.includes(seen)) continue;
      finding.sessions.push(seen);
      told.push({ kind: "finding", item: finding.item, sessions: [...finding.sessions], really: [seen] });
    } else {
      const answer = (["holds", "does not hold", "could not tell"] as const)[any(3)]!;
      const before = last.get(item);
      const itsFindings = findings.filter((finding) => finding.item === item).flatMap((finding) => finding.sessions);
      const names = any(3) > 0;
      // The same answer again, with no view, is no other look. Nor is one that a finding shows. And that something could
      // not be told, with no view, says of no look: whether there was one, no one can tell once there is more to go by.
      const looks = names || !(before?.answer === answer || (answer !== "holds" && itsFindings.length > 0) || answer === "could not tell");
      const now = looks ? [shown[any(2) === 0 ? shown.length - 1 : any(shown.length)]!] : [];
      const seen = [...new Set([...(before?.answer === answer ? before.seen : []), ...now])];
      last.set(item, { answer, seen, named: names || (before?.answer === answer && before.named) });
      told.push({ kind: "answer", item, answer, named: names ? seen : [], shown, really: now });
    }
  }
  return { told, sessions };
}

/** What was told, by a plain reading of the whole of it: for each look at an item, every session it can have been in. */
function looks(told: readonly Told[], sessions: number): { item: string; in: number[] }[] {
  const all = Array.from({ length: sessions }, (_, index) => index + 1);
  return told.flatMap((one, at) => {
    if (one.kind === "finding") return one.sessions.map((session) => ({ item: one.item, in: [session] }));
    if (one.named.length > 0) return one.named.map((session) => ({ item: one.item, in: [session] }));
    const answers = (from: readonly Told[]) => from.flatMap((other) => (other.kind === "answer" && other.item === one.item ? [other] : []));
    const before = answers(told.slice(0, at)).at(-1);
    if (before?.answer === one.answer) return [];
    const after = answers(told.slice(at + 1));
    const changed = after.findIndex((other) => other.answer !== one.answer);
    // Said while nothing could be told, and taken back since: nothing was carried out.
    if (one.answer === "could not tell" && changed >= 0) return [];
    // The answer given again with its views, or a finding it rests on, says where it was seen, by the next answer that is another.
    const until = changed < 0 ? told.length : told.indexOf(after[changed]!);
    const said = [
      ...after.slice(0, changed < 0 ? undefined : changed).flatMap((other) => other.named),
      ...(one.answer === "holds" ? [] : told.slice(0, until).flatMap((other) => (other.kind === "finding" && other.item === one.item ? other.sessions : []))),
    ];
    const can = one.answer === "could not tell" ? all : one.shown;
    return said.some((session) => can.includes(session)) ? [] : [{ item: one.item, in: can }];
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
    own.found("c2", [2]);
    assert.deepEqual(asked(), ["c1"], "an item that has no answer has none to name a view of");
    own.answered("c1", "holds", [3], [1, 2, 3]);
    assert.deepEqual([asked(), own.shared()], [[], true], "it names one, and where it was seen at first is still not said");
    own.answered("c3", "does not hold", [], [1, 2, 3]);
    assert.deepEqual(asked(), ["c3"]);
    own.found("c3", [3]);
    assert.deepEqual(asked(), [], "a finding says it");
    // Of what was answered while there was one browser alone it is known, also where that was another's.
    const one = new OwnSessions();
    one.answered("c1", "holds", [], [1]);
    one.answered("c2", "holds", [1], [1]);
    assert.deepEqual([one.shared(), one.toBeNamed("c1")], [true, false]);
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
        if (one.kind === "finding") own.found(one.item, one.sessions);
        else {
          own.answered(one.item, one.answer, one.named, one.shown);
          // As the test itself does, every finding so far is told of again after an answer.
          for (const other of told.slice(0, told.indexOf(one))) if (other.kind === "finding") own.found(other.item, other.sessions);
        }
      }
      const had = new Map<number, string>();
      const really = told.some(({ item, really }) => really.some((session) => { const other = had.get(session); had.set(session, item); return other !== undefined && other !== item; }));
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
