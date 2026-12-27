// A page's ordinary fields can hold a secret as well: a key, a one-time code, a card number. What such a field holds is
// told to no model and written in no result, by a planned step as by the agent, and a check of it is not made.
// Local pages, a real browser, no model.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { discover } from "../src/discover.ts";
import type { Driver } from "../src/drivers/driver.ts";
import { manifestPolicy, openSession } from "../src/execute/run.ts";
import { Pacer, Safeguards } from "../src/execute/safeguards.ts";
import { runTool, type Session } from "../src/execute/tools.ts";
import { computeVerdict } from "../src/execute/verdict.ts";
import { Manifest, type Scenario } from "../src/schema.ts";
import { SecretVault } from "../src/secrets.ts";

const KEY = "made-up-key-4eC39Hq";
const SETTINGS = `<!doctype html><title>Settings</title><h1>Settings</h1>
<label>API key <input id="key" value="${KEY}"></label>
<label>Access token <input placeholder="paste it here" value="tok_12"></label>
<label>Card: number <input autocomplete="cc-number" value="4111 1111 1111 1111"></label>
<fieldset><legend>One-time code</legend><input aria-label="Digit 1" autocomplete="one-time-code" value="7"><input aria-label="Digit 2" autocomplete="one-time-code" value="9"></fieldset>
<label>Expiry month <select autocomplete="cc-exp-month"><option>01</option><option selected>02</option></select></label>
<label>Private key <textarea>-----BEGIN KEY-----
abc"def\\ghi 55
-----END KEY-----</textarea></label>
<label>PIN <input type="search" value="12"></label>
<label>Secret answer <input value="production"></label>
<label>Quantity <input type="number" value="4"></label>
<label>City <input value="Leeds"></label>
<label for="region">Region</label><select id="region"><option>North</option><option selected>South</option></select>
<label>Recovery token <input value=""></label>
<p data-testid="plain">The production list has 4 items and 12 pages</p>
<p data-testid="repeated">Your key is ${KEY} today</p>
<button>Save</button>`;
/** Each value a field of the page above holds that no step may tell. */
const HIDDEN = [KEY, "tok_12", "4111", "BEGIN KEY", "ghi 55"];

type Assertion = Scenario["assertions"][number];

/** A planned scenario's session on a page served by `body`, up to the end of `work`. */
async function planned(body: string, assertions: Partial<Assertion>[], work: (session: Session) => Promise<void>, observations?: Scenario["observations"]): Promise<void> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const manifest = Manifest.parse({ baseUrl, writes: "none", confine: true, scope: "read_only" });
  const opened = await openSession({
    scenario: { id: "S1", title: "t", basis: "exploratory", requirementIds: [], intent: "i", fixtures: {}, assertions: assertions.map((one) => ({ description: "d", ...one }) as Assertion), ...(observations ? { observations } : {}) },
    manifest,
    outDir: mkdtempSync(path.join(tmpdir(), "rp-private-")),
    ...manifestPolicy(manifest),
    guard: { safeguards: new Safeguards("read_only", undefined, { pacer: new Pacer(1000, 1000) }), attempt: "first", continues: true },
  });
  try {
    const { ok, output } = await runTool(opened.session, "navigate", { path: "/" });
    assert.ok(ok, output);
    await work(opened.session);
  } finally {
    await opened.browser.close();
    server.close();
  }
}

const clean = (text: string, what: string) => {
  for (const value of HIDDEN) assert.ok(!text.includes(value), `${what} tells ${value.slice(0, 3)}…: ${text.split("\n").find((line) => line.includes(value))?.slice(0, 60)}`);
};
const label = (value: string, more: object = {}) => ({ source: "page", by: "label", value, ...more });

test("a planned step tells what the page shows, and not what a field of a secret's purpose holds", async () => {
  const outputs: Record<string, string> = {};
  await planned(SETTINGS, [], async (session) => {
    outputs.navigate = (await runTool(session, "navigate", { path: "/" })).output;
    outputs.fill = (await runTool(session, "fill", { element: { by: "label", value: "City" }, text: "York" })).output;
    outputs.select = (await runTool(session, "select", { element: { by: "label", value: "Region" }, option: "North" })).output;
    outputs.press = (await runTool(session, "press", { element: { by: "label", value: "City" }, key: "Tab" })).output;
    outputs.click = (await runTool(session, "click", { element: { by: "role", role: "button", value: "Save" } })).output;
    clean(JSON.stringify(session.steps), "the record of the steps");
  });
  for (const [step, output] of Object.entries(outputs)) {
    clean(output, step);
    assert.match(output, /textbox "API key": \[not shown/, step);
    assert.match(output, /Your key is \[not shown\] today/, step);
    // A code of one digit to a field, a short one and the month chosen, on their own lines alone.
    assert.doesNotMatch(output, /"Digit [12]": "?[79]|"PIN": "?12|option "02" \[selected\]/, step);
    // Everything else stays as the page shows it.
    assert.match(output, /spinbutton "Quantity": "4"/, step);
    assert.match(output, /The production list has 4 items and 12 pages/, step);
    assert.match(output, /textbox "City": (Leeds|York)/, step);
    assert.match(output, /option "(North|South)" \[selected\]/, step);
    assert.match(output, /textbox "Recovery token"$/m, step);
    assert.doesNotMatch(output, /"Secret answer": production/, step);
  }
});

test("a check of a field that holds a secret is not made, and not by another way either", async () => {
  await planned(
    SETTINGS,
    [
      { id: "A1", kind: "text_equals", expected: { literal: KEY } },
      { id: "A2", kind: "text_contains", expected: { literal: "tok" } },
      { id: "A3", kind: "number_equals", expected: { literal: 12 } },
      { id: "A4", kind: "text_equals", expected: { literal: "Leeds" } },
    ],
    async (session) => {
      const tries: [string, object][] = [
        ["A1", label("API key")],
        ["A1", { source: "page", by: "testid", value: "repeated" }],
        ["A2", label("Access token", { pattern: "^(...)" })],
        ["A3", label("PIN")],
      ];
      for (const [assertionId, target] of tries) {
        const { ok, output } = await runTool(session, "check", { assertionId, target });
        assert.equal(ok, false, output);
        assert.match(output, /holds a secret/, output);
        clean(output, assertionId);
      }
      assert.deepEqual(session.assertionResults, []);
      const { ok, output } = await runTool(session, "check", { assertionId: "A4", target: label("City") });
      assert.ok(ok, output);
      assert.deepEqual(session.assertionResults.map(({ assertionId, pass }) => [assertionId, pass]), [["A4", true]]);
      clean(JSON.stringify([session.steps, session.assertionResults]), "the record");
    },
  );
});

test("what such a field holds is not recorded as an observation; an empty one is, for there is nothing to keep", async () => {
  const observations = ["code", "key", "city", "left"].map((name) => ({ name, what: name, when: "now", unit: "plain" as const, type: name === "code" ? ("number" as const) : ("text" as const) }));
  await planned(
    SETTINGS,
    [],
    async (session) => {
      for (const [name, value] of [["code", "Digit 1"], ["key", "API key"]] as const) {
        const { ok, output } = await runTool(session, "observe", { name, target: label(value) });
        assert.equal(ok, false, output);
        assert.match(output, /holds a secret/);
        assert.doesNotMatch(output, /\b7\b/);
        clean(output, name);
      }
      assert.deepEqual([session.observations, session.texts ?? {}], [{}, {}]);
      assert.match((await runTool(session, "observe", { name: "city", target: label("City") })).output, /Recorded city = "Leeds"/);
      assert.match((await runTool(session, "observe", { name: "left", target: label("Recovery token") })).output, /Recorded left = ""/);
    },
    observations,
  );
});

test("a text that repeats the value is compared, and told without it; a part of the value is not picked out of it", async () => {
  await planned(
    SETTINGS,
    [
      { id: "A1", kind: "text_contains", expected: { literal: "Your key is" } },
      { id: "A2", kind: "text_equals", expected: { literal: "made" } },
      { id: "A3", kind: "text_equals", expected: { literal: "The production list has 4 items and 12 pages" } },
    ],
    async (session) => {
      const one = await runTool(session, "check", { assertionId: "A1", target: { source: "page", by: "testid", value: "repeated" } });
      assert.ok(one.ok, one.output);
      assert.match(one.output, /match/);
      const two = await runTool(session, "check", { assertionId: "A2", target: { source: "page", by: "testid", value: "repeated", pattern: "is (....)" } });
      assert.equal(two.ok, false, two.output);
      const three = await runTool(session, "check", { assertionId: "A3", target: { source: "page", by: "testid", value: "plain" } });
      assert.ok(three.ok, three.output);
      const [first, last] = session.assertionResults;
      assert.deepEqual([first!.pass, first!.actual, last!.pass, last!.actual], [true, "Your key is [not shown] today", true, "The production list has 4 items and 12 pages"]);
      clean(JSON.stringify([one, two, three, session.steps, session.assertionResults]), "the record");
    },
  );
});

test("a check that is not made for this has its reason, and the scenario neither passed nor failed", async () => {
  await planned(SETTINGS, [{ id: "A1", kind: "text_equals", expected: { literal: "another" } }], async (session) => {
    await runTool(session, "check", { assertionId: "A1", target: label("API key") });
    const { verdict, reason } = computeVerdict(session.scenario.assertions, session.assertionResults, { kind: "completed", reason: "done" }, Object.fromEntries(session.notRead ?? []));
    assert.notEqual(verdict, "passed");
    assert.notEqual(verdict, "failed");
    assert.match(reason, /A1 .*holds a secret/);
  });
});

test("what the run itself typed is told back to it, and not what the page made of it", async () => {
  const body = `<!doctype html><h1>Confirm</h1><label>Confirmation code <input></label><label>License key <input oninput="this.value = this.value.replace(/(.{4})(?=.)/g, '$1-')"></label>`;
  await planned(body, [], async (session) => {
    const code = await runTool(session, "fill", { element: { by: "label", value: "Confirmation code" }, text: "ABC-1234" });
    assert.ok(code.ok, code.output);
    assert.match(code.output, /textbox "Confirmation code": ABC-1234/);
    const key = await runTool(session, "fill", { element: { by: "label", value: "License key" }, text: "AB12CD34" });
    assert.ok(key.ok, key.output);
    assert.match(key.output, /NOTE: the field now holds something other than what was given/);
    assert.doesNotMatch(key.output, /AB12-CD34/);
    assert.match(key.output, /textbox "License key": \[not shown/);
  });
});

test("a value learned from a page is taken out of words, and never counts as one of the run's own", () => {
  const vault = new SecretVault();
  vault.maskFixtures({ account: { password: "own-pass-1" } });
  vault.learn(["jane.doe@people.example", "482913", "ab"]);
  assert.equal(vault.scrub("to jane.doe@people.example, 482913, 14829130, ab, own-pass-1"), "to [not shown], [not shown], 14829130, ab, {{secret:account.password}}");
  assert.equal(vault.scrubOwn("to jane.doe@people.example, own-pass-1"), "to jane.doe@people.example, {{secret:account.password}}");
  assert.equal(vault.touches("jane.doe@people.example"), true);
});

test("the look over a website before a run tells none of it either: not in a page's text, its title or its address", async () => {
  const server = createServer((request, response) => {
    const known = request.url === "/" || request.url === `/keys/${KEY}`;
    response.writeHead(known ? 200 : 404, { "content-type": "text/html" });
    response.end(request.url === "/" ? `${SETTINGS}<a href="/keys/${KEY}">Usage</a>` : `<!doctype html><title>Usage of ${KEY}</title><h1>Usage</h1><p>Called 12 times</p>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const none = async () => {
    throw new Error("no model in this test");
  };
  try {
    const map = await discover(Manifest.parse({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }), { label: "none", live: true, task: none, session: none, async close() {} } as Driver, mkdtempSync(path.join(tmpdir(), "rp-private-")));
    const told = JSON.stringify(map);
    clean(told, "the look over the website");
    assert.match(told, /Called 12 times/);
    assert.match(told, /textbox \\"City\\": Leeds/);
  } finally {
    server.close();
  }
});
