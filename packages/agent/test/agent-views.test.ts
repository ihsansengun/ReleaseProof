// The views a test keeps of the window (`Views`): their numbers, the pictures held of them, and what is let go.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Views } from "../src/agent/views.ts";

const of = (size: number) => ({ where: "Page: /", step: 1, session: 1, device: "d1", picture: Buffer.alloc(size) });

describe("the views of a test", () => {
  test("are numbered from 1, in the order they were taken, and each is known by its number", () => {
    const views = new Views();
    assert.deepEqual([views.add({ where: "Page: /a", step: 1, session: 1, device: "d1" }).number, views.add({ where: "Page: /b", step: 4, session: 2, device: "d1" }).number], [1, 2]);
    assert.equal(views.named(1)?.where, "Page: /a");
    assert.deepEqual([views.named(2)?.where, views.named(2)?.step, views.named(2)?.session], ["Page: /b", 4, 2]);
    assert.equal(views.named(3), undefined);
  });

  test("a number is read from how the model may write it, and nothing it writes fails", () => {
    const views = new Views();
    for (let index = 0; index < 12; index++) views.add(of(1));
    for (const [given, number] of [[7, 7], ["7", 7], [" View 7 ", 7], ["[View 7.]", 7], ["view 12", 12]] as const) assert.equal(views.named(given)?.number, number, JSON.stringify(given));
    for (const given of [undefined, null, 0, -7, 7.5, NaN, Infinity, 13, "", "seven", "7 or 8", "/shade/7", "-7", "7.5", {}, [], [7], true, () => 7, Symbol("7"), "9".repeat(400)]) assert.equal(views.named(given), undefined, String(typeof given));
  });

  test("hold no more than their limit in pictures: the oldest are let go first, and the views stay", () => {
    const views = new Views(100);
    for (let index = 0; index < 4; index++) views.add(of(40));
    assert.deepEqual([1, 2, 3, 4].map((number) => views.named(number)!.picture?.length), [undefined, undefined, 40, 40]);
    views.add(of(101));
    assert.deepEqual([3, 4, 5].map((number) => views.named(number)!.picture?.length), [undefined, undefined, undefined], "one that is larger than all of them may be is not held");
    views.add(of(100));
    assert.equal(views.named(6)!.picture?.length, 100);
  });

  test("let go of every picture taken so far when told to, and keep those taken after", () => {
    const views = new Views(100);
    views.add(of(60));
    views.forgetPictures();
    assert.equal(views.named(1)!.picture, undefined);
    assert.equal(views.named(1)!.where, "Page: /");
    views.add(of(60));
    assert.equal(views.named(2)!.picture?.length, 60);
  });
});
