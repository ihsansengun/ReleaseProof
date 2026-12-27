// A page's ordinary fields can hold a secret as well: a key, a one-time code, a card number. What such a field holds is
// told to no model and written in no result, by a planned step as by the agent, and a check of it is not made.
// Local pages, a real browser, no model.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { discover } from "../src/discover.ts";
import type { Driver } from "../src/drivers/driver.ts";
import { closeSession, manifestPolicy, openSession } from "../src/execute/run.ts";
import { Pacer, Safeguards } from "../src/execute/safeguards.ts";
import { secretFieldsIn, startCovering } from "../src/execute/capture.ts";
import { describePage, runTool, type Session } from "../src/execute/tools.ts";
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

type Answer = (request: IncomingMessage, response: ServerResponse) => boolean;

/**
 * A planned scenario's session on a page served by `body`, up to the end of `work`. `answer` serves what it says it
 * has served itself. Gives all that is kept of the scenario once it has ended: its result and its two files.
 */
async function planned(body: string, assertions: Partial<Assertion>[], work: (session: Session) => Promise<void>, { observations, answer, functional = false }: { observations?: Scenario["observations"]; answer?: Answer; functional?: boolean } = {}): Promise<string> {
  const server = createServer((request, response) => {
    if (answer?.(request, response)) return;
    response.writeHead(200, { "content-type": "text/html" });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const scope = functional ? ("functional" as const) : ("read_only" as const);
  const manifest = Manifest.parse({ baseUrl, writes: functional ? "all" : "none", ...(functional ? { testAccounts: "sign-up" } : { confine: true }), scope });
  const outDir = mkdtempSync(path.join(tmpdir(), "rp-private-"));
  const opened = await openSession({
    scenario: { id: "S1", title: "t", basis: "exploratory", requirementIds: [], intent: "i", fixtures: {}, assertions: assertions.map((given) => ({ description: "d", ...given }) as Assertion), ...(observations ? { observations } : {}) },
    manifest,
    outDir,
    ...manifestPolicy(manifest),
    guard: { safeguards: new Safeguards(scope, undefined, { pacer: new Pacer(1000, 1000) }), attempt: "first", continues: true },
  });
  let kept = "";
  try {
    const { ok, output } = await runTool(opened.session, "navigate", { path: "/" });
    assert.ok(ok, output);
    await work(opened.session);
  } finally {
    opened.session.outcome ??= { kind: "completed", reason: "done" };
    const result = await closeSession(opened, { mode: "agent" });
    kept = [JSON.stringify(result), ...["result.json", "report.md"].map((file) => readFileSync(path.join(outDir, file), "utf8"))].join("\n");
    server.close();
  }
  return kept;
}

const clean = (text: string, what: string) => {
  for (const value of HIDDEN) assert.ok(!text.includes(value), `${what} tells ${value.slice(0, 3)}…: ${text.slice(Math.max(0, text.indexOf(value) - 80), text.indexOf(value))}`);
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
    { observations },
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
  const body = `<!doctype html><h1>Confirm</h1><label>Confirmation code <input></label><label>License key <input oninput="this.value = this.value.replace(/(.{4})(?=.)/g, '$1-')"></label><select aria-label="Token kind"><option selected>Short</option><option>Long</option></select>`;
  await planned(body, [], async (session) => {
    const code = await runTool(session, "fill", { element: { by: "label", value: "Confirmation code" }, text: "ABC-1234" });
    assert.ok(code.ok, code.output);
    assert.match(code.output, /textbox "Confirmation code": ABC-1234/);
    const key = await runTool(session, "fill", { element: { by: "label", value: "License key" }, text: "AB12CD34" });
    assert.ok(key.ok, key.output);
    assert.match(key.output, /NOTE: the field now holds something other than what was given/);
    assert.doesNotMatch(key.output, /AB12-CD34/);
    assert.match(key.output, /textbox "License key": \[not shown/);
    assert.match(key.output, /option \[not shown/);
    assert.doesNotMatch(key.output, /option "Short"/);
    const kind = await runTool(session, "select", { element: { by: "label", value: "Token kind" }, option: "Long" });
    assert.match(kind.output, /option "Long" \[selected\]/);
  });
});

test("a value learned from a page is taken out of words, and never counts as one of the run's own", () => {
  const vault = new SecretVault();
  vault.maskFixtures({ account: { password: "own-pass-1" } });
  vault.learn(["jane.doe@people.example", "482913", "ab"]);
  assert.equal(vault.scrub("to jane.doe@people.example, 482913, 14829130, ab, own-pass-1"), "to [not shown], [not shown], 14829130, ab, {{secret:account.password}}");
  assert.equal(vault.scrubOwn("to jane.doe@people.example, own-pass-1"), "to jane.doe@people.example, {{secret:account.password}}");
  assert.equal(vault.touches("jane.doe@people.example"), true);
  // Where a text was cut in the middle of one, the start that is left goes too; a longer number that holds a code stays.
  assert.equal(vault.scrub("14829130 to jane.doe@peo\u2026 and more"), "14829130 to [not shown]\u2026 and more");
});

test("the look over a website before a run tells none of it either: not in a page's text, its title or its address", async () => {
  const server = createServer((request, response) => {
    const known = request.url === "/" || request.url === `/keys/${KEY}`;
    response.writeHead(known ? 200 : 404, { "content-type": "text/html" });
    response.end(request.url === "/" ? `${SETTINGS}<p>Older: old-key-88Zz</p><a href="/keys/${KEY}">Usage</a>` : `<!doctype html><title>Usage of ${KEY}</title><h1>Usage</h1><p>Called 12 times</p><label>API key <input value="old-key-88Zz"></label>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const none = async () => {
    throw new Error("no model in this test");
  };
  try {
    const map = await discover(Manifest.parse({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }), { label: "none", live: true, task: none, session: none, async close() {} } as Driver, mkdtempSync(path.join(tmpdir(), "rp-private-")));
    const told = JSON.stringify(map);
    clean(told, "the look over the website");
    // What a later page's field holds is taken out of the pages before it too.
    assert.match(told, /Older: \[not shown\]/);
    assert.ok(!told.includes("old-key-88Zz"));
    assert.match(told, /Called 12 times/);
    assert.match(told, /textbox \\"City\\": Leeds/);
  } finally {
    server.close();
  }
});

test("the fields are found in an open component too, and whatever a field in a form around them is named", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const name of ["", "parentElement", "getRootNode", "shadowRoot", "matches", "querySelectorAll", "tagName", "children"]) {
      await page.setContent(`<form name="${name}"><label>API key <input value="${KEY}"></label><label>City <input value="Leeds"></label>${name && `<input type="hidden" name="${name}">`}<div id="host"></div></form>
<script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = '<label>Access token <input value="tok_12"></label><label>Town <input value="York"></label>';</script>`);
      assert.deepEqual((await secretFieldsIn(page)).map(({ written }) => written), [KEY, "tok_12"], name);
    }
  } finally {
    await browser.close();
  }
});

/** What a page says of a key outside its field, as an application under development may. */
const REPEATS = `<!doctype html><title>Keys</title><h1>Keys</h1><label>API key <input value="${KEY}"></label><label>One-time code <input value="482913"></label>
<p data-testid="repeated">Your key is ${KEY} today</p><p data-testid="code">482913</p><p data-testid="usage">Usage of ${KEY}: 12 calls</p><p role="alert">Key ${KEY} was refused</p>
<button onclick="fetch('/api/keys/${KEY}/use')">Use</button>`;

test("what is kept of a scenario holds none of it: observations, an error shown or answered, an address", async () => {
  const observations = [["said", "text"], ["code", "number"], ["calls", "number"]].map(([name, type]) => ({ name: name!, what: name!, when: "now", unit: "plain" as const, type: type as "text" | "number" }));
  const kept = await planned(
    REPEATS,
    [
      { id: "A1", kind: "number_equals", expected: { formula: "code" } },
      { id: "A2", kind: "number_equals", expected: { literal: 5 } },
    ],
    async (session) => {
      const by = (value: string, more: object = {}) => ({ source: "page", by: "testid", value, ...more });
      assert.ok((await runTool(session, "observe", { name: "said", target: by("repeated") })).ok);
      const code = await runTool(session, "observe", { name: "code", target: by("code") });
      assert.equal(code.ok, false, code.output);
      const compared = await runTool(session, "check", { assertionId: "A2", target: by("code") });
      assert.equal(compared.ok, false, compared.output);
      assert.match(session.notRead?.get("A2") ?? "", /repeats what a field that holds a secret/);
      // What stands beside the value is the page's own, and is read.
      const calls = await runTool(session, "observe", { name: "calls", target: by("usage", { pattern: "(\\d+) calls" }) });
      assert.ok(calls.ok, calls.output);
      assert.equal(session.observations.calls, 12);
      assert.ok((await runTool(session, "click", { element: { by: "role", role: "button", value: "Use" } })).ok);
      const on = await runTool(session, "navigate", { path: "/go" });
      assert.ok(on.ok, on.output);
      const end = await runTool(session, "finish", { outcome: "blocked", reason: "refused", cause: "application-error", error: { source: "page", by: "role", role: "alert", value: "" } });
      assert.ok(end.ok, end.output);
    },
    {
      observations,
      answer: (request, response) => {
        if (request.url === "/go") {
          response.writeHead(302, { location: `/keys?key=${KEY}` }).end();
          return true;
        }
        if (!request.url!.startsWith("/api/")) return false;
        response.writeHead(500, { "content-type": "text/plain" }).end(`No key ${KEY}`);
        return true;
      },
    },
  );
  clean(kept, "what is kept");
  assert.doesNotMatch(kept, /482913/);
  assert.match(kept, /Your key is \[not shown\] today/);
  assert.match(kept, /Key \[not shown\] was refused/);
  assert.match(kept, /\/api\/keys\/\[not shown\]\/use/);
  // The assertion that rests on what was not read says so.
  assert.match(kept, /A1 rests on the observation \\?"code\\?", which takes its value from a text that repeats/);
});

test("what was kept before the field was met holds none of it either", async () => {
  const observations = [{ name: "said", what: "said", when: "now", unit: "plain" as const, type: "text" as const }, { name: "code", what: "code", when: "now", unit: "plain" as const, type: "number" as const }];
  const kept = await planned(
    `<!doctype html><h1>Before</h1><p data-testid="said">Made ${KEY} for you</p><p data-testid="code">482913</p>`,
    [],
    async (session) => {
      for (const name of ["said", "code"]) {
        const { ok, output } = await runTool(session, "observe", { name, target: { source: "page", by: "testid", value: name } });
        assert.ok(ok, output);
      }
      assert.deepEqual([session.texts?.said, session.observations.code], [`Made ${KEY} for you`, 482913]);
      const { ok, output } = await runTool(session, "navigate", { path: "/keys" });
      assert.ok(ok, output);
    },
    {
      observations,
      answer: (request, response) => {
        if (request.url !== "/keys") return false;
        response.writeHead(200, { "content-type": "text/html" }).end(REPEATS);
        return true;
      },
    },
  );
  assert.match(kept, /Made \[not shown\] for you/);
  clean(kept, "what is kept");
  assert.doesNotMatch(kept, /482913/);
});

test("a short code is taken out beside a word that names a secret, and around its field, and an ordinary word nowhere else", async () => {
  const body = `<!doctype html><h1>Door</h1><h2 data-testid="door">PIN 4821</h2>
<table><tr><th>Security code</th><td data-testid="cell"><input aria-label="Security code" value="737"></td></tr><tr><th>Room</th><td><input aria-label="Room" value="737"></td></tr></table>
<p><label><input type="checkbox"> Use PIN 4821</label></p><p><label>PIN <input value="4821"></label></p><p><button>Token swordfish</button></p><p><label>Token <input value="swordfish"></label></p>
<label>Purchase token type <select><option>Fast</option><option selected>Room</option></select></label>
<label>API key plan <select><option selected>Plan 2027</option></select></label><p>Plan 2027 is new</p>
<p><label>Secret word <input placeholder="One word" value="bluebell"></label></p><p>The bluebell is a flower</p>
<p><label>Token phrase <input value="correcthorsebatterystaple"></label></p><p>It says correcthorsebatterystaple there</p>
<div contenteditable role="textbox" aria-label="Recovery token words"><p>maple</p><p>river <b>stone</b></p></div>
<label>Secret notes <textarea>first line
second</textarea></label><label>Hidden key list<div contenteditable aria-label="Access token list"><p data-testid="line">DB_PASS=hunter2</p><p>other</p></div></label>
<p data-testid="plain">Flat 4821 has a swordfish in the Room for $737</p>`;
  await planned(
    body,
    [
      { id: "A1", kind: "text_equals", expected: { literal: "Flat 4821 has a swordfish in the Room for $737" } },
      { id: "A2", kind: "text_equals", expected: { literal: "abc" } },
      { id: "A3", kind: "text_contains", expected: { literal: "DB" } },
      { id: "A4", kind: "number_equals", expected: { literal: 4821 } },
    ],
    async (session) => {
      const { output } = await runTool(session, "press", { element: { by: "label", value: "Room" }, key: "Tab" });
      assert.match(output, /Flat 4821 has a swordfish in the Room for \$737/);
      assert.match(output, /option "Fast"/);
      const others = output.split("\n").filter((line) => !line.includes("Flat 4821"));
      for (const line of others) assert.doesNotMatch(line, /4821|swordfish|hunter2|first line|correcthorse|maple|river|stone|code.*737/i, line);
      // The room has the number the code has: the lines called by the room's name are not the code's.
      assert.deepEqual(output.match(/.*737(?! *$).*|.*737$/gm)?.map((line) => line.trim()).filter((line) => !line.includes("Flat")), ['- row "Room 737":', '- cell "737":', '- textbox "Room": "737"']);
      assert.match(output, /Plan 2027 is new/);
      assert.deepEqual(output.match(/.*bluebell.*/g)?.map((line) => line.trim()), ["- paragraph: The bluebell is a flower"]);
      const plain = await runTool(session, "check", { assertionId: "A1", target: { source: "page", by: "testid", value: "plain" } });
      assert.ok(plain.ok, plain.output);
      // A cell that holds nothing but such a field shows nothing of its own, which is no mismatch.
      for (const [assertionId, target] of [["A2", { source: "page", by: "testid", value: "cell" }], ["A3", { source: "page", by: "testid", value: "line" }], ["A4", { source: "page", by: "testid", value: "door", pattern: "(\\d+)" }]] as const) {
        const refused = await runTool(session, "check", { assertionId, target });
        assert.equal(refused.ok, false, refused.output);
        assert.ok(session.notRead?.has(assertionId), `${assertionId}: ${refused.output}`);
        assert.doesNotMatch(refused.output, /4821|737|hunter2/);
      }
      assert.deepEqual(session.assertionResults.map(({ assertionId, pass }) => [assertionId, pass]), [["A1", true]]);
    },
  );
});

test("an ordinary number is compared, though a field named for a token holds the same", async () => {
  const body = `<!doctype html><h1>Model</h1><label>Max tokens <input type="number" value="128000"></label><p data-testid="room">Room for 128,000 words</p>`;
  await planned(body, [{ id: "A1", kind: "number_equals", expected: { literal: 128000 } }], async (session) => {
    const { ok, output } = await runTool(session, "check", { assertionId: "A1", target: { source: "page", by: "testid", value: "room" } });
    assert.ok(ok, output);
    assert.equal(session.assertionResults[0]?.pass, true);
  });
});

test("a card's number is known together and in fours", async () => {
  await planned(`<!doctype html><h1>Card</h1><label>Card number <input value="4111111111111111"></label><p>Kept: 4111 1111 1111 1111 and 4111-1111-1111-1111</p>`, [], async (session) => {
    const { output } = await runTool(session, "press", { element: { by: "label", value: "Card number" }, key: "Tab" });
    assert.match(output, /Kept: \[not shown\] and \[not shown\]/);
  });
});

test("no picture is kept of a page that shows it outside its field", async () => {
  const pictures: Record<string, unknown> = {};
  for (const [name, body] of Object.entries({ repeats: `${REPEATS}<p data-testid="plain">Two keys</p>`, holds: `<!doctype html><h1>Keys</h1><label>API key <input value="${KEY}"></label><p data-testid="plain">Two keys</p>` })) {
    await planned(body, [{ id: "A1", kind: "text_equals", expected: { literal: "Two keys" } }], async (session) => {
      startCovering(session);
      const { ok, output } = await runTool(session, "check", { assertionId: "A1", target: { source: "page", by: "testid", value: "plain" } });
      assert.ok(ok, output);
      const [result] = session.assertionResults;
      pictures[name] = result?.screenshot ?? result?.noScreenshot;
    });
  }
  assert.deepEqual(pictures, { repeats: "The picture could not be taken.", holds: "check-A1.jpg" });
});

test("whom a message goes to is not taken for the run's own because a field that holds a secret holds it", async () => {
  const sent: string[] = [];
  const body = `<!doctype html><h1>Inbox</h1><label>Access token <input value="anna_k99"></label><label>Name <input id="a"></label><label>Words <input id="x"></label>
<button onclick="fetch('/api/threads', { method: 'POST', body: JSON.stringify({ to: 'anna_k99', body: x.value }) })">Go</button>`;
  await planned(
    body,
    [],
    async (session) => {
      assert.ok(session.vault.holdsLearned("anna_k99"));
      await runTool(session, "fill", { element: { by: "label", value: "Words" }, text: "Hello" });
      await runTool(session, "click", { element: { by: "role", role: "button", value: "Go" } });
      await session.page.waitForTimeout(150);
      assert.deepEqual(sent, []);
      assert.equal(session.guard!.refusedRequests().kept.filter(({ why }) => why.startsWith("writes to somebody")).length, 1);
    },
    {
      functional: true,
      answer: (request, response) => {
        if (request.method !== "POST") return false;
        sent.push(request.url!);
        response.writeHead(200).end("{}");
        return true;
      },
    },
  );
});

test("a value the page puts in place of another is known when a target is read, and while the page is described", async () => {
  const observations = [{ name: "said", what: "said", when: "now", unit: "plain" as const, type: "text" as const }];
  const change = (session: Session, value: string) => session.page.evaluate((now) => {
    const field = document.querySelector("input");
    if (field) field.value = now;
    document.querySelector("[data-testid=said]")!.textContent = `Now ${now} is used`;
  }, value);
  await planned(
    `<!doctype html><h1>Keys</h1><label>API key <input value="${KEY}"></label><label>PIN <input value="12"></label><p data-testid="said">Now ${KEY} is used</p>`,
    [],
    async (session) => {
      await change(session, "second-key-77Ab");
      const said = await runTool(session, "observe", { name: "said", target: { source: "page", by: "testid", value: "said" } });
      assert.ok(said.ok, said.output);
      assert.match(said.output, /Now \[not shown\] is used/);
      // What happens just before the text of the page is read, and just after.
      const around = async (before: () => Promise<unknown>, after: () => Promise<unknown>) => {
        const { page } = session;
        const locator = page.locator.bind(page);
        page.locator = ((of: string, options?: object) => {
          const found = locator(of, options);
          if (of !== "body") return found;
          const read = found.ariaSnapshot.bind(found);
          found.ariaSnapshot = async (given) => {
            await before();
            const text = await read(given);
            await after();
            return text;
          };
          return found;
        }) as typeof page.locator;
        try {
          return await describePage(session);
        } finally {
          page.locator = locator as typeof page.locator;
        }
      };
      const none = async () => undefined;
      const third = await around(() => change(session, "third-key-88Cd"), none);
      assert.match(third, /Now \[not shown\] is used/);
      assert.doesNotMatch(third, /third-key/);
      await session.page.evaluate(() => void (document.querySelector("input")!.value = "fourth-key-99Ef"));
      await session.page.evaluate(() => void (document.querySelector("[data-testid=said]")!.textContent = "Now fourth-key-99Ef is used"));
      const fourth = await around(none, () => session.page.evaluate(() => document.querySelectorAll("label").forEach((label) => label.remove())));
      assert.match(fourth, /Now \[not shown\] is used/);
      assert.doesNotMatch(fourth, /fourth-key/);
      assert.match(fourth, /textbox "PIN": \[not shown/);
    },
    { observations },
  );
});

test("a field is known by the names such fields have, and not by what is chosen or typed in it, or by a word about something else", async () => {
  const field = (name: string, value: string) => `<p><label>${name} <input value="${value}"></label></p>`;
  const body = `<!doctype html><h1>All</h1>
<label>API keys <textarea>key-one-1234</textarea></label><input id="apiKey1" name="apiKey1" aria-label="First" value="key-two-1234">
${[1, 2, 3].map((n) => `<input id="otp${n}" aria-label="Box ${n}" value="${n + 5}">`).join("")}
${field("Recovery code", "rec-ov-1234")}${field("Enter the 6-digit code", "604 913")}${field("Credential", "cred-en-1234")}${field("SSH keys", "ssh-ke-1234")}
<button role="combobox" aria-label="Access token">key-box-12a4b67c</button><div role="searchbox" tabindex="0" aria-label="PIN">9 4 7 1</div>
${field("Max tokens *", "128000")}${field("Token name", "ci-deploy-7")}${field("One-time donation", "250000")}
<p data-testid="room">Room for 128000 words, 250000 given by ci-deploy-7</p>
<label>Pay with <select data-testid="way"><option>Credit card</option><option selected>By hand</option></select></label>
<label>Message <textarea data-testid="note">Please pin this note</textarea></label>`;
  await planned(
    body,
    [
      { id: "A1", kind: "text_equals", expected: { literal: "Room for 128000 words, 250000 given by ci-deploy-7" } },
      { id: "A2", kind: "text_equals", expected: { literal: "By hand" } },
      { id: "A3", kind: "text_equals", expected: { literal: "Please pin this note" } },
      { id: "A4", kind: "number_equals", expected: { literal: 128000 } },
    ],
    async (session) => {
      const { output } = await runTool(session, "navigate", { path: "/" });
      for (const value of ["key-one", "key-two", "rec-ov", "604", "cred-en", "ssh-ke", "key-box", "9 4 7 1"]) assert.ok(!output.includes(value), `${value}: ${output}`);
      assert.doesNotMatch(output, /"Box \d": "?\d/);
      assert.match(output, /Room for 128000 words, 250000 given by ci-deploy-7/);
      for (const [assertionId, target] of Object.entries({ A1: { by: "testid", value: "room" }, A2: { by: "testid", value: "way" }, A3: { by: "testid", value: "note" }, A4: { by: "label", value: "Max tokens *" } })) {
        const { ok, output: said } = await runTool(session, "check", { assertionId, target: { source: "page", ...target } });
        assert.ok(ok, `${assertionId}: ${said}`);
      }
      assert.deepEqual(session.assertionResults.map(({ pass }) => pass), [true, true, true, true]);
    },
  );
});

test("a name that says more than how many tokens there may be is the name of a token", async () => {
  const names = ["Token (expires in 30 days)", "API token <small>expires 3 Jan 2027</small>", "Your token expires in 7 days", "Access token (expires in 30 days)", "Bearer token (limit 100 calls)", "One-time purchase code", "Token: name ci-deploy", "Token for a one-time purchase", "Client credentials"];
  for (const [index, name] of names.entries()) {
    const value = `tok_live_99Zz88Y${index}`;
    const body = `<!doctype html><h1>New</h1><label>${name} <input readonly data-testid="key" value="${value}"></label><p>Use ${value} in the header</p>`;
    const kept = await planned(body, [{ id: "A1", kind: "text_contains", expected: { literal: "tok_" } }], async (session) => {
      const { output } = await runTool(session, "navigate", { path: "/" });
      assert.ok(!output.includes(value), `${name}: ${output}`);
      const seen = await runTool(session, "check", { assertionId: "A1", target: { source: "page", by: "testid", value: "key" } });
      assert.equal(seen.ok, false, `${name}: ${seen.output}`);
    });
    assert.ok(!kept.includes(value), name);
  }
});

test("ordinary fields and lists beside a word that also names a secret are read, and leave the page as it is", async () => {
  const field = (name: string, value: string, more = "") => `<p><label>${name} <input ${more} value="${value}"></label></p>`;
  const box = (id: string, name: string, value: string) => `<p id="${id}">${name}</p><div role="combobox" tabindex="0" aria-labelledby="${id}">${value}</div>`;
  const texts = { who: "Demo user: anna-tester, anna@shop.test", seats: "Read-only: 3 seats", back: "Returns within 30 days", region: "Made in eu-west-1", pins: "Pins: 12, sent to 90210" };
  const body = `<!doctype html><h1>All</h1>
${field("Username", "anna-tester", 'name="username" id="input-username-for-credentials-provider"')}${field("Email", "anna@shop.test", 'name="credentials[email]"')}
${box("may", "Token permissions", "Read-only")}${box("long", "Token validity", "30 days")}
<label>Token region <select><option>us-east-1</option><option selected>eu-west-1</option></select></label>
${field("Pins", "12", 'type="number"')}${field("ZIP (5-digit code)", "90210")}
${Object.entries(texts).map(([id, text]) => `<p data-testid="${id}">${text}</p>`).join("\n")}`;
  const ids = Object.keys(texts);
  await planned(body, Object.values(texts).map((literal, i) => ({ id: `A${i}`, kind: "text_equals", expected: { literal } })), async (session) => {
    startCovering(session);
    const { output } = await runTool(session, "navigate", { path: "/" });
    for (const text of Object.values(texts)) assert.ok(output.includes(text), `${text}: ${output}`);
    for (const [i, value] of ids.entries()) {
      const { ok, output: said } = await runTool(session, "check", { assertionId: `A${i}`, target: { source: "page", by: "testid", value } });
      assert.ok(ok, `${value}: ${said}`);
    }
    for (const [name, value] of [["Pins", "12"], ["ZIP (5-digit code)", "90210"]] as const) {
      const seen = await runTool(session, "observe", { name: `n${value}`, target: { source: "page", by: "label", value: name } });
      assert.ok(seen.ok, `${name}: ${seen.output}`);
    }
    for (const one of session.assertionResults) assert.deepEqual([one.pass, one.noScreenshot], [true, undefined], one.assertionId);
  });
});

test("what an ordinary list offers is no key, whatever letters and digits are in it", async () => {
  const lists = {
    "SSH key type": ["RSA-4096", "ssh-ed25519", "ecdsa-sha2-nistp256"],
    "Token expiry date": ["31-Dec-2027", "2027-12-31T23:59:59Z"],
    "Token model": ["gpt-4o-2024-08-06", "mixtral-8x7b-instruct"],
    "API key version": ["2024-10-01-preview", "3.0.0-rc.1"],
    "Secret region": ["us-central1", "northamerica-northeast1"],
    "Send the verification code to": ["+44 7700 900123", "0044 7700 900123", "+4915123456789"],
    "Credit card": ["XXXX-XXXX-XXXX-4242", "Visa ending in 4242"],
    "Token kind": ["oauth2-client", "INV-2027-00123", "ISO27001", "WPA2-PSK"],
  };
  const offered = Object.values(lists).flat();
  const body = `<!doctype html><h1>Settings</h1>${Object.entries(lists).map(([name, all]) => `<label>${name} <select>${all.map((one) => `<option>${one}</option>`).join("")}</select></label><button role="combobox" aria-label="${name} now">${all[0]}</button>`).join("")}
${offered.map((one, i) => `<p data-testid="t${i}">${one}, 3 left</p>`).join("")}`;
  await planned(body, [{ id: "A1", kind: "text_equals", expected: { literal: `${offered[0]}, 3 left` } }], async (session) => {
    startCovering(session);
    const { output } = await runTool(session, "navigate", { path: "/" });
    // Only the one chosen is hidden, on its list's own line.
    for (const one of offered) assert.ok(output.includes(`${one}, 3 left`), `${one}: ${output}`);
    for (const one of Object.values(lists).flatMap((all) => all.slice(1))) assert.ok(output.includes(`option "${one}"`), `${one}: ${output}`);
    const { ok, output: said } = await runTool(session, "check", { assertionId: "A1", target: { source: "page", by: "testid", value: "t0" } });
    assert.ok(ok, said);
    const [result] = session.assertionResults;
    assert.deepEqual([result?.pass, result?.noScreenshot], [true, undefined]);
  });
});

test("a key that comes into a list once the run has chosen in it is known", async () => {
  const theirs = "tok_live_99Zz88Yy";
  const body = `<!doctype html><h1>Keys</h1><select aria-label="API key" onchange="this.add(new Option('${theirs}')); document.querySelector('#now').textContent = 'New: ${theirs.slice(0, 9)}' + '${theirs.slice(9)}'"><option>Choose one</option><option>Mine</option></select><p id="now"></p>`;
  const kept = await planned(body, [], async (session) => {
    await runTool(session, "navigate", { path: "/" });
    const { ok, output } = await runTool(session, "select", { element: label("API key"), option: "Mine" });
    assert.ok(ok, output);
    assert.match(output, /New: \[not shown\]/);
    assert.ok(!output.includes(theirs), output);
  });
  assert.ok(!kept.includes(theirs));
});

test("a closed list of keys is covered in the picture, and a page that shows one of them leaves none", async () => {
  const list = `<h1>Keys</h1><label>API key <select><option>key_live_11Aa88Ww</option><option>key_test_22Bb77Qq</option></select></label><p data-testid="doors">7 doors</p>`;
  for (const [more, shown] of [["", false], ["<p>Yours: key_test_22Bb77Qq</p>", true], ["<label>Used <select><option>key_test_22Bb77Qq</option></select></label>", true], ["<p>Yours: key_test_22Bb77Qq</p><label>PIN <select><option>2</option></select></label>", true]] as const) {
    await planned(`<!doctype html>${list}${more}`, [{ id: "A1", kind: "number_equals", expected: { literal: 7 } }], async (session) => {
      startCovering(session);
      const { ok, output } = await runTool(session, "check", { assertionId: "A1", target: { source: "page", by: "testid", value: "doors" } });
      assert.ok(ok, output);
      assert.equal(session.assertionResults[0]?.screenshot === undefined, shown, more);
    });
  }
});

/** How far apart the colours in a part of a kept picture are, from 0 for one flat colour to 255. */
async function spreadIn(session: Session, file: string, area: number[]): Promise<number> {
  const page = await session.page.context().newPage();
  try {
    return await page.evaluate(
      async ({ data, area: [x, y, width, height] }) => {
        const image = new Image();
        image.src = `data:image/jpeg;base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        const reds = Array.from(context.getImageData(x!, y!, width!, height!).data).filter((_value, index) => index % 4 === 0);
        return reds.reduce((most, one) => Math.max(most, one), 0) - reds.reduce((least, one) => Math.min(least, one), 255);
      },
      { data: readFileSync(file).toString("base64"), area },
    );
  } finally {
    await page.close();
  }
}

test("an open list of keys is covered in the picture, whether one is chosen or none", async () => {
  for (const chosen of ["", " selected"]) {
    const body = `<!doctype html><style>*{margin:0;background:#fff}select{display:block;width:400px;height:200px;border:0}</style><select aria-label="API keys" multiple size="4"><option${chosen}>tok_live_99Zz88Yy</option><option>tok_test_11Aa22Bb</option></select><p data-testid="doors">7 doors</p>`;
    await planned(body, [{ id: "A1", kind: "number_equals", expected: { literal: 7 } }], async (session) => {
      startCovering(session);
      const { ok, output } = await runTool(session, "check", { assertionId: "A1", target: { source: "page", by: "testid", value: "doors" } });
      assert.ok(ok, output);
      const [result] = session.assertionResults;
      assert.ok(result?.screenshot, result?.noScreenshot);
      // One colour from edge to edge where the list is: the cover.
      const spread = await spreadIn(session, path.join(session.outDir, result.screenshot), [10, 10, 380, 180]);
      assert.ok(spread < 12, `${chosen || "none chosen"}: colours ${spread} apart`);
    });
  }
});

test("a key is known inside what a list or its button shows, with other words around it", async () => {
  const shown = { "API key": "Production (tok_live_99Zz88Yy)", "Access token": "tok_test_11Aa22Bb ▾", "License key": "9F2KA-77QXB-10ZPC", "Card number": "Visa 4111 1111 1111 1111" };
  const values = ["tok_live_99Zz88Yy", "tok_test_11Aa22Bb", "9F2KA-77QXB-10ZPC", "4111 1111 1111 1111"];
  const kinds = {
    button: (name: string, value: string) => `<button role="combobox" aria-label="${name}">${value}</button>`,
    // The one chosen says nothing: the key is among the others.
    list: (name: string, value: string) => `<label>${name} <select><option selected>Choose one</option><option>${value}</option></select></label>`,
  };
  for (const [kind, drawn] of Object.entries(kinds)) {
    const body = `<!doctype html><h1>Keys</h1>${Object.entries(shown).map(([name, value]) => drawn(name, value)).join("")}${values.map((value) => `<p>Used: ${value}.</p>`).join("")}`;
    const kept = await planned(body, [], async (session) => {
      const { output } = await runTool(session, "navigate", { path: "/" });
      for (const value of values) assert.ok(!output.includes(value), `${kind}, ${value}: ${output}`);
    });
    for (const value of values) assert.ok(!kept.includes(value), `${kind}, ${value}`);
  }
});

test("a list that holds a key tells neither the one chosen nor the others, drawn open or closed", async () => {
  const options = (ids: string) => ["tok_live_99Zz88Yy", "tok_test_11Aa22Bb"].map((one, i) => `<option data-testid="${ids}${i}"${i === 0 ? " selected" : ""}>${one}</option>`).join("");
  const body = `<!doctype html><h1>Tokens</h1><label>Access token <select>${options("closed")}</select></label><label>Access token to end <select size="3">${options("open")}</select></label><p data-testid="used">Using tok_live_99Zz88Yy now</p>
<label>Token of the day <select size="3"><option data-testid="plan" selected>Plan 7</option><option>Plan 8</option></select></label><p>Plan 7 is new</p>`;
  const kept = await planned(body, [], async (session) => {
    const { output } = await runTool(session, "navigate", { path: "/" });
    assert.doesNotMatch(output, /99Zz|11Aa/);
    // A choice of ordinary words is hidden on its list's own lines alone, and is not read there either.
    assert.deepEqual(output.match(/.*Plan \d.*/g)?.map((line) => line.trim()), ['- option "Plan 8"', "- paragraph: Plan 7 is new"]);
    for (const [index, value] of ["open0", "used", "plan"].entries()) {
      const seen = await runTool(session, "observe", { name: `n${index}`, target: { source: "page", by: "testid", value, pattern: "(\\d+)" } });
      assert.equal(seen.ok, false, seen.output);
    }
  });
  assert.doesNotMatch(kept, /99Zz|11Aa/);
});

test("what a field holds is known in the ways an address writes it, and around a value of the run's own", () => {
  const vault = new SecretVault();
  vault.withhold("account.password", "pw-1-long");
  vault.learn(["ab~cd/ef gh!1", "zz-pw-1-long-4eC39HqLy"]);
  for (const text of ["/done?k=ab%7Ecd%2Fef+gh%211", "/done?k=ab~cd%2fef%20gh!1", "ab~cd\\/ef gh!1"]) assert.ok(!/ab|cd|ef/.test(vault.scrub(text)), vault.scrub(text));
  assert.equal(vault.scrub("It is zz-pw-1-long-4eC39HqLy."), "It is [not shown].");
  assert.ok(vault.holdsLearned("It is zz-{{secret:account.password}}-4eC39HqLy."));
  assert.ok(!vault.holdsLearned("It is {{secret:account.password}}."));
  assert.equal(vault.scrub("It is pw-1-long."), "It is {{secret:account.password}}.");
  // Half of a character, which no address can carry, is a value like any other.
  vault.learn(["half-\ud83d-value-1"]);
  assert.equal(vault.scrub("It is half-\ud83d-value-1."), "It is [not shown].");
});

test("a check that the refusal of another reading had kept back is made once its observation is recorded", async () => {
  const body = `<!doctype html><h1>Code</h1><label>PIN <input data-testid="pin" value="4821"></label><p data-testid="count">7 doors</p>`;
  const assertions: Partial<Assertion>[] = [
    { id: "A1", kind: "number_equals", expected: { formula: "n" } },
    { id: "A2", kind: "number_equals", expected: { literal: 4 } },
    { id: "A3", kind: "number_equals", expected: { literal: 7 }, actual: { observation: "n" } },
  ];
  await planned(body, assertions, async (session) => {
    const count = { source: "page", by: "testid", value: "count", pattern: "(\\d+)" };
    const pin = { source: "page", by: "testid", value: "pin" };
    assert.equal((await runTool(session, "observe", { name: "n", target: pin })).ok, false);
    assert.match((await runTool(session, "check", { assertionId: "A1", target: count })).output, /it rests on the observation "n", which reads a field that holds a secret/);
    assert.ok(session.notRead?.has("A3"), "a check whose own value is that observation");
    assert.ok((await runTool(session, "observe", { name: "n", target: count })).ok);
    assert.deepEqual([session.notRead?.has("A1"), session.notRead?.has("A3")], [false, false]);
    // A check that was itself pointed at the field stays as it is.
    assert.equal((await runTool(session, "check", { assertionId: "A2", target: pin })).ok, false);
    assert.match((await runTool(session, "check", { assertionId: "A2", target: count })).output, /refused earlier in this scenario: it reads a field that holds a secret/);
  }, { observations: [{ name: "n", when: "at the start" }] as Scenario["observations"] });
});

test("a check that rests on two readings keeps the reason of the one that was refused", async () => {
  const body = `<!doctype html><h1>Code</h1><label>PIN <input data-testid="pin" value="4821"></label><p data-testid="count">7 doors</p>`;
  const target = (value: string) => ({ source: "page", by: "testid", value, ...(value === "count" ? { pattern: "(\\d+)" } : {}) });
  const observations = ["n", "m"].map((name) => ({ name, when: "at the start" })) as Scenario["observations"];
  for (const recorded of ["n", "m"]) {
    const other = recorded === "n" ? "m" : "n";
    await planned(body, [{ id: "A1", kind: "number_equals", expected: { formula: "n + m" } }], async (session) => {
      for (const name of ["n", "m"]) assert.equal((await runTool(session, "observe", { name, target: target("pin") })).ok, false);
      assert.ok((await runTool(session, "observe", { name: recorded, target: target("count") })).ok);
      assert.match(session.notRead?.get("A1") ?? "", new RegExp(`^rests on the observation "${other}", which reads a field that holds a secret`));
    }, { observations });
  }
});

test("a short code is hidden on its own line, whatever another field that holds the same is called", async () => {
  // The page calls the first field "Digits": that it also has the title "Floor" does not make the other one's line its own.
  const body = `<!doctype html><h1>Codes</h1><span id="l">Digits</span><input name="pin" title="Floor" aria-labelledby="l" value="737"><label>Floor <input value="737"></label>`;
  await planned(body, [], async (session) => {
    const { output } = await runTool(session, "navigate", { path: "/" });
    assert.match(output, /"Digits": \[not shown/);
    assert.match(output, /"Floor": "737"/);
  });
});

test("a value that comes after the page was last read is in no picture and no result", async () => {
  const late = "late-key-77Ab99";
  const body = `<!doctype html><h1>Late</h1><label>Access token <textarea></textarea></label><p id="told"></p><button>Show</button>
<script>const show = () => { document.querySelector("textarea").value = "${late}"; document.querySelector("#told").textContent = "Your key is ${late}"; };</script>`;
  // The result keeps the text around what was looked for: around the heading, that is the whole page.
  const targets = [
    { source: "page", by: "label", value: "Access token" },
    { source: "page", by: "role", role: "heading", value: "Late" },
  ];
  for (const pictures of [true, false]) {
    for (const target of targets) {
      const kept = await planned(body, [{ id: "A1", kind: "present" }], async (session) => {
        if (pictures) startCovering(session);
        await session.page.evaluate("show()");
        const { ok, output } = await runTool(session, "check", { assertionId: "A1", target });
        assert.ok(ok, output);
        assert.ok(!output.includes(late), output);
        assert.equal(session.assertionResults[0]?.pass, true);
        if (pictures) assert.equal(session.assertionResults[0]?.screenshot, undefined);
      });
      assert.ok(!kept.includes(late), kept.slice(Math.max(0, kept.indexOf(late) - 200), kept.indexOf(late)));
    }
  }
});

test("a text that repeats what a frame's field holds leaves no picture; another field that repeats a value is covered in it", async () => {
  const pictures: Record<string, unknown> = {};
  const plain = `<p data-testid="plain">Two keys</p>`;
  const one = `<label>API key <input value="${KEY}"></label>`;
  const bodies = {
    repeats: `<h1>Keys</h1>${one}<label>Command <input value="send -H ${KEY}"></label><input aria-label="Hint" placeholder="like ${KEY}"><input type="button" value="Copy ${KEY}">${plain}`,
    frame: `<h1>Keys</h1><iframe srcdoc='${one}'></iframe><p>Yours: ${KEY}</p>${plain}`,
  };
  for (const [name, body] of Object.entries(bodies)) {
    await planned(`<!doctype html>${body}`, [{ id: "A1", kind: "text_equals", expected: { literal: "Two keys" } }], async (session) => {
      startCovering(session);
      const { ok, output } = await runTool(session, "check", { assertionId: "A1", target: { source: "page", by: "testid", value: "plain" } });
      assert.ok(ok, output);
      const [result] = session.assertionResults;
      pictures[name] = result?.screenshot ?? result?.noScreenshot;
    });
  }
  assert.deepEqual(pictures, { repeats: "check-A1.jpg", frame: "The picture could not be taken." });
});
