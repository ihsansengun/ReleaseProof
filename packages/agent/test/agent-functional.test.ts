// A functional test of the agent core: what it may send, how often, with which accounts, and what is said of it. The
// websites are made up and answer on this machine only, and each keeps what really reached it, so that what the run
// says it sent is held against what arrived. A scripted model, and one real browser at a time.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { handTo, madeUpAccounts, type Account } from "../src/agent/accounts.ts";
import { AgentBrowser, type BrowserLimits, type Outcome } from "../src/agent/browser.ts";
import { ruledOutIn } from "../src/agent/ruled-out.ts";
import { endCapture } from "../src/execute/capture.ts";
import { manifestPolicy, openSession } from "../src/execute/run.ts";
import { Pacer, Safeguards, WRITE_LIMITS } from "../src/execute/safeguards.ts";
import { Manifest } from "../src/schema.ts";

// ---- a made-up website that keeps what reached it -----------------------------------------------------------------

type Hit = { method: string; path: string; query: string; body: string; headers: IncomingHttpHeaders };
type Answer = (hit: Hit, response: ServerResponse) => void;

async function site(answer: Answer) {
  const hits: Hit[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://x");
      const hit: Hit = { method: request.method ?? "GET", path: url.pathname, query: url.search, body: Buffer.concat(chunks).toString("utf8"), headers: request.headers };
      hits.push(hit);
      answer(hit, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    server,
    hits,
    /** What reached it that was not a read. */
    writes: () => hits.filter((hit) => hit.method !== "GET" && hit.method !== "HEAD"),
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}
const page = (response: ServerResponse, body: string, status = 200, headers: Record<string, string> = {}): void => {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
  response.end(`<!doctype html><html><head><title>Shop</title></head><body>${body}</body></html>`);
};
const sendTo = (response: ServerResponse, where: string, headers: Record<string, string> = {}): void => {
  response.writeHead(303, { location: where, ...headers });
  response.end();
};

// ---- one browser of an agent's test, without a model --------------------------------------------------------------

const FUNCTIONAL = { writes: "all", testAccounts: "sign-up", scope: "functional", confine: true, thirdPartyAssets: true } as const;
const NO_LIMITS: BrowserLimits = { stay: false, noSubmit: false };
/** Safeguards with a pace too fast to notice. */
const quick = (): Safeguards => new Safeguards("functional", undefined, { pacer: new Pacer(1000, 1000) });
const wordsOf = (outcome: Outcome): string => outcome.parts.map((part) => (part.type === "text" ? part.text : "")).join("\n");

async function browserOn(baseUrl: string, { safeguards = quick(), limits = NO_LIMITS, continues = true, accounts = [], settings = {} }: { safeguards?: Safeguards; limits?: BrowserLimits; continues?: boolean; accounts?: Account[]; settings?: Record<string, unknown> } = {}) {
  const manifest = Manifest.parse({ baseUrl, ...FUNCTIONAL, ...settings });
  const opened = await openSession({
    scenario: { id: "agent", title: "t", basis: "exploratory", requirementIds: [], intent: "i", fixtures: {}, assertions: [] },
    manifest,
    outDir: mkdtempSync(path.join(tmpdir(), "rp-functional-")),
    capture: true,
    ...manifestPolicy(manifest),
    guard: { safeguards, attempt: "first", ...(continues ? { continues: true } : {}) },
  });
  handTo(opened.session, accounts);
  const browser = new AgentBrowser(opened.session, new URL(baseUrl), limits);
  await browser.open();
  const refOf = async (query: string, line: RegExp): Promise<string> => {
    const said = wordsOf(await browser.run("find", { query }));
    const ref = said.split("\n").find((entry) => line.test(entry))?.match(/\[(ref_\d+)\]/)?.[1];
    assert.equal(ref !== undefined, true, `no line matching ${line} in:\n${said}`);
    return ref!;
  };
  return {
    session: opened.session,
    safeguards,
    browser,
    refOf,
    click: async (name: string, role = "button") => browser.run("left_click", { target: { type: "ref", ref: await refOf(`${name} ${role}`, new RegExp(`${role} "${name}"`)) } }),
    close: async () => {
      endCapture(opened.session);
      await opened.browser.close();
    },
  };
}

// ---- the limits on what a run sends -------------------------------------------------------------------------------

test("the write past the run's limit is refused, the agent is told in a plain sentence, and the test goes on", async () => {
  const shop = await site((hit, response) => (hit.path === "/save" ? page(response, "saved") : page(response, `<h1>Shop</h1><button onclick="fetch('/save', { method: 'POST', body: 'x' })">Save it</button><form method="post" action="/save"><button>Send it</button></form><a href="/other">Other page</a>`)));
  const safeguards = quick();
  for (let n = 0; n < WRITE_LIMITS.submissions; n++) safeguards.admitWrite({ scenario: "agent", attempt: "first", step: 1, tool: "click", method: "POST", path: "/before" });
  const at = await browserOn(shop.baseUrl, { safeguards });
  try {
    // One a script sends as the button is pressed: known only once it is on its way.
    const byScript = await at.click("Save it");
    assert.equal(byScript.error, true, wordsOf(byScript));
    assert.match(wordsOf(byScript), /^Not sent: this test has already sent the 20 forms and other changes it may send\. The website was not sent this one, and the test goes on without it\.$/m);
    // One a form sends: known before the press.
    const byForm = await at.click("Send it");
    assert.equal(byForm.error, true, wordsOf(byForm));
    assert.match(wordsOf(byForm), /^Not done: this test has already sent the 20 forms and other changes it may send\. Nothing was pressed, and the test goes on without it\.$/m);
    assert.deepEqual(shop.writes(), [], "nothing past the limit reached the website");
    // The test goes on: no stop, and the next step is carried out.
    assert.equal(at.session.guard!.halted(), undefined);
    assert.equal(safeguards.stop, undefined);
    const next = await at.click("Other page", "link");
    assert.equal(next.error, false, wordsOf(next));
    assert.deepEqual(at.session.guard!.declinedActions().map(({ kind }) => kind), ["submission-limit", "submission-limit"], "each is kept for the report, once");
  } finally {
    await at.close();
    await shop.close();
  }
});

test("a fourth made-up account is refused in the same way, and the test goes on", async () => {
  const shop = await site((hit, response) => (hit.path === "/join" ? page(response, "<h1>Welcome</h1>") : page(response, `<h1>Shop</h1><form method="post" action="/join"><label>Email <input name="email"></label><button>Join</button></form>`)));
  const safeguards = quick();
  for (let n = 0; n < WRITE_LIMITS.accounts; n++) safeguards.admitAccount(`made-up-${n}@example.com`, { address: "a made-up address", scenario: "agent", attempt: "first", step: 1 });
  safeguards.issue("one-more@example.com");
  const at = await browserOn(shop.baseUrl, { safeguards });
  try {
    await at.browser.run("form_input", { target: { type: "ref", ref: await at.refOf("Email textbox", /textbox "Email"/) }, value: "one-more@example.com" });
    const joined = await at.click("Join");
    assert.equal(joined.error, true, wordsOf(joined));
    assert.match(wordsOf(joined), /^Not sent: this test has already used the 3 made-up accounts it may use\. The website was not sent this one, and the test goes on without it\.$/m);
    assert.deepEqual(shop.writes(), []);
    assert.equal(at.session.guard!.halted(), undefined);
    const text = await at.browser.run("get_page_text", {});
    assert.equal(text.error, false, wordsOf(text));
  } finally {
    await at.close();
    await shop.close();
  }
});

// ---- live connections, which nothing here can read ----------------------------------------------------------------

/** A page that listens on a live connection, tries again whenever it closes, and has an ordinary button beside it. */
const LISTENS = `<h1>Scores</h1><p id="state">waiting</p><button onclick="document.getElementById('more').textContent = 'More scores'">Show more</button><p id="more"></p>
  <script>
    let tries = 0, opens = 0;
    const listen = () => {
      const socket = new WebSocket("ws://" + location.host + "/live");
      socket.onopen = () => { opens += 1; socket.send("hello"); };
      socket.onmessage = (event) => { document.getElementById("state").textContent = event.data; };
      socket.onclose = (event) => { tries += 1; document.getElementById("state").textContent = "closed " + event.code + " after " + opens; if (tries < 8) setTimeout(listen, 60); };
    };
    listen();
  </script>`;

test("a live connection is closed as the page opens it, in an agent's functional test: nothing reaches the website through one, and a page that only listens still works", async () => {
  const shop = await site((_, response) => page(response, LISTENS));
  const upgrades: string[] = [];
  shop.server.on("upgrade", (request, socket) => {
    upgrades.push(request.url ?? "");
    socket.destroy();
  });
  const at = await browserOn(shop.baseUrl);
  try {
    await at.session.page.waitForFunction(() => /closed/.test(document.getElementById("state")!.textContent ?? ""), undefined, { timeout: 5_000 });
    const pressed = await at.click("Show more");
    assert.equal(pressed.error, false, wordsOf(pressed));
    assert.match(wordsOf(await at.browser.run("get_page_text", {})), /More scores/);
    await at.session.page.waitForTimeout(700);
    assert.deepEqual(upgrades, [], "no live connection reached the website");
    const refused = at.session.guard!.refusedRequests();
    assert.deepEqual(refused.kept.map(({ resourceType, why }) => [resourceType, why]), [["websocket", "not allowed in this run"]], "kept once, however often the page tries again");
    assert.equal(refused.notKept, 0);
  } finally {
    await at.close();
    await shop.close();
  }
});

test("the pipeline's functional run keeps its live connections to the application", async () => {
  const shop = await site((_, response) => page(response, LISTENS));
  const upgrades: string[] = [];
  shop.server.on("upgrade", (request, socket) => {
    upgrades.push(request.url ?? "");
    socket.destroy();
  });
  const at = await browserOn(shop.baseUrl, { continues: false });
  try {
    await at.session.page.waitForTimeout(500);
    assert.equal(upgrades.length > 0, true, "the connection was asked of the website");
  } finally {
    await at.close();
    await shop.close();
  }
});

// ---- made-up accounts ---------------------------------------------------------------------------------------------

/** A website with members: it signs up, signs in and signs out, and greets whoever is signed in by e-mail address. */
const members = () => {
  const known = new Map<string, string>();
  let signedUp = 0;
  const form = (action: string, name: string) => `<form method="post" action="${action}"><label>Email <input name="email" type="email"></label><label>Password <input name="password" type="password"></label><label>City <input name="city"></label><button>${name}</button></form>`;
  const answer: Answer = (hit, response) => {
    const sent = new URLSearchParams(hit.body);
    const who = /(?:^|; )who=([^;]*)/.exec(String(hit.headers.cookie ?? ""))?.[1];
    if (hit.method === "POST" && hit.path === "/join") {
      if (known.has(sent.get("email")!)) return page(response, "<h1>That address is taken</h1>", 409);
      known.set(sent.get("email")!, sent.get("password")!);
      signedUp += 1;
      return sendTo(response, "/", { "set-cookie": `who=${encodeURIComponent(sent.get("email")!)}; Path=/` });
    }
    if (hit.method === "POST" && hit.path === "/enter") {
      if (known.get(sent.get("email")!) !== sent.get("password")) return page(response, `<h1>Wrong password</h1>${form("/enter", "Sign in")}`);
      return sendTo(response, "/", { "set-cookie": `who=${encodeURIComponent(sent.get("email")!)}; Path=/` });
    }
    if (hit.method === "POST" && hit.path === "/leave") return sendTo(response, "/", { "set-cookie": "who=; Path=/; Max-Age=0" });
    if (hit.path === "/join") return page(response, `<h1>Join</h1>${form("/join", "Sign up")}`);
    if (hit.path === "/enter") return page(response, `<h1>Sign in</h1>${form("/enter", "Sign in")}`);
    return page(response, `${who ? `<h1>Hello ${decodeURIComponent(who)}</h1><form method="post" action="/leave"><button>Sign out</button></form>` : "<h1>Hello visitor</h1>"}<a href="/join">Join</a> <a href="/enter">Enter</a>`);
  };
  return { answer, known, signedUp: () => signedUp };
};
const functional = (accounts: Account[] = madeUpAccounts(), instructions = "Sign up and sign in."): BrowserLimits => ({ ...NO_LIMITS, functional: { accounts, instructions } });

test("an account is given to a page by its placeholders: the website gets the real values, and nothing the agent is told holds them", async () => {
  const club = members();
  const shop = await site(club.answer);
  const accounts = madeUpAccounts();
  const [one] = accounts;
  const at = await browserOn(shop.baseUrl, { limits: functional(accounts), accounts });
  const said: string[] = [];
  const keep = (outcome: Outcome) => (said.push(wordsOf(outcome)), outcome);
  try {
    keep(await at.click("Join", "link"));
    keep(await at.browser.run("form_input", { target: { type: "ref", ref: await at.refOf("Email", /textbox "Email"/) }, value: "{{secret:account1.email}}" }));
    keep(await at.browser.run("form_input", { target: { type: "ref", ref: await at.refOf("Password", /textbox "Password"/) }, value: "{{secret:account1.password}}" }));
    keep(await at.browser.run("read_page", { filter: "all" }));
    keep(await at.click("Sign up"));
    const greeted = keep(await at.browser.run("get_page_text", {}));
    assert.match(wordsOf(greeted), /Hello \{\{secret:account1\.email\}\}/);
    assert.deepEqual([...club.known], [[one!.email, one!.password]], "the website was given the account itself");
    // The keys: typed into the field that has the focus, and sent with the line break at the end.
    keep(await at.click("Sign out"));
    keep(await at.click("Enter", "link"));
    keep(await at.click("Email", "textbox"));
    assert.equal(keep(await at.browser.run("type", { text: "{{secret:account1.email}}" })).error, false);
    keep(await at.browser.run("key", { text: "Tab" }));
    const entered = keep(await at.browser.run("type", { text: "{{secret:account1.password}}\n" }));
    assert.equal(entered.error, false, wordsOf(entered));
    assert.match(wordsOf(keep(await at.browser.run("get_page_text", {}))), /Hello \{\{secret:account1\.email\}\}/);
    assert.equal(shop.writes().filter((hit) => hit.path === "/enter").length, 1);
    for (const value of [one!.email, one!.password, encodeURIComponent(one!.email)]) assert.equal(said.some((words) => words.includes(value)), false, "no result holds a value of the account");
  } finally {
    await at.close();
    await shop.close();
  }
});

test("a password goes into a password field of the website and nowhere else, whatever the page does as it is put in", async () => {
  const accounts = madeUpAccounts();
  const { password, email } = accounts[0]!;
  const shop = await site((_, response) =>
    page(response, `<h1>Join</h1><label>Nickname <input id="nick"></label><label>Pass <input id="pass" type="password"></label><label>Turns <input id="turns" type="password" onfocus="this.type = 'text'"></label><label>Jumps <input id="jumps" type="password" onfocus="document.getElementById('nick').focus()"></label><p id="notes" contenteditable="true">Notes</p>
      <iframe title="inner" sandbox="allow-scripts" srcdoc="<label>Frame pass <input type='password'></label>"></iframe>`),
  );
  const at = await browserOn(shop.baseUrl, { limits: functional(accounts), accounts });
  const values = () => at.session.page.evaluate(() => Object.fromEntries(["nick", "pass", "turns", "jumps"].map((id) => [id, (document.getElementById(id) as HTMLInputElement).value])));
  const put = async (label: string, value: string) => at.browser.run("form_input", { target: { type: "ref", ref: await at.refOf(label, new RegExp(`textbox "${label}"`)) }, value });
  const PASSWORD = "{{secret:account1.password}}";
  try {
    const plain = await put("Nickname", PASSWORD);
    assert.equal(plain.error, true);
    assert.match(wordsOf(plain), /^Not done: a password goes only into a password field of the website under test, and this is not one\. Nothing was entered\./);
    // The same by the keys, and in the middle of other words.
    await at.click("Nickname", "textbox");
    for (const words of [PASSWORD, `my password is ${PASSWORD}`]) assert.match(wordsOf(await at.browser.run("type", { text: words })), /^Not done: a password goes only into a password field/);
    await at.session.page.evaluate(() => document.getElementById("notes")!.focus());
    assert.match(wordsOf(await at.browser.run("type", { text: PASSWORD })), /^Not done: a password goes only into a password field/);
    // A field that shows what it holds from the moment it is entered, and a frame that is not the website's.
    for (const label of ["Turns", "Frame pass"]) assert.match(wordsOf(await put(label, PASSWORD)), /^Not done: a password goes only into a password field/, label);
    // One that sends the pointer elsewhere as it is entered: the password is put into the field that was meant.
    await put("Jumps", PASSWORD);
    assert.equal((await put("Pass", PASSWORD)).error, false);
    assert.deepEqual(await values(), { nick: "", pass: password, turns: "", jumps: password });
    assert.equal(await at.session.page.evaluate(() => document.getElementById("notes")!.textContent), "Notes");
    // An address is an ordinary value: it goes into any field.
    assert.equal((await put("Nickname", "{{secret:account1.email}}")).error, false);
    assert.equal((await values()).nick, email);
    // Nothing else is a placeholder of this test's.
    for (const unknown of ["{{secret:account4.email}}", "{{secret:account1.pin}}", "{{secret:access.cookie}}"]) assert.match(wordsOf(await put("Nickname", unknown)), /^Not done: this test has no value of that name\. Nothing was entered\. The accounts it has are account1, account2 and account3, each with a name, an e-mail address and a password\.$/m, unknown);
  } finally {
    await at.close();
    await shop.close();
  }
});

test("no password but a made-up one is entered: one that stands in the instructions may be a real person's", async () => {
  const shop = await site((_, response) => page(response, `<label>User <input id="user"></label><label>Pass <input id="pass" type="password"></label>`));
  const accounts = madeUpAccounts();
  const at = await browserOn(shop.baseUrl, { limits: functional(accounts, "Sign in as sam with the password Winter-Garden-7 and look at the orders."), accounts });
  const none = await browserOn(shop.baseUrl, { limits: functional([]) });
  const put = async (on: typeof at, value: string) => on.browser.run("form_input", { target: { type: "ref", ref: await on.refOf("Pass", /textbox "Pass"/) }, value });
  const held = (on: typeof at) => on.session.page.evaluate(() => (document.getElementById("pass") as HTMLInputElement).value);
  try {
    const given = await put(at, "Winter-Garden-7");
    assert.equal(given.error, true);
    assert.match(wordsOf(given), /^Not done: that password stands in the instructions, so it may be a real person's, and this test signs in with its own made-up accounts only\. Nothing was entered\.$/m);
    assert.equal(await held(at), "");
    // A wrong password, made up by the agent, is one a test may well need.
    assert.equal((await put(at, "not-the-password")).error, false);
    // A test that has no accounts enters no password at all.
    assert.match(wordsOf(await put(none, "anything")), /^Not done: this test has no account of its own, so it enters no password\. Nothing was entered\.$/m);
    assert.equal(await held(none), "");
  } finally {
    await at.close();
    await none.close();
    await shop.close();
  }
});

test("the accounts are the run's: one signed up in one browser signs in in the next, and counts once", async () => {
  const club = members();
  const shop = await site(club.answer);
  const accounts = madeUpAccounts();
  const safeguards = quick();
  const enter = async (path: string, name: string) => {
    const at = await browserOn(shop.baseUrl, { limits: functional(accounts), accounts, safeguards });
    try {
      await at.browser.run("navigate", { url: path });
      await at.browser.run("form_input", { target: { type: "ref", ref: await at.refOf("Email", /textbox "Email"/) }, value: "{{secret:account1.email}}" });
      await at.browser.run("form_input", { target: { type: "ref", ref: await at.refOf("Password", /textbox "Password"/) }, value: "{{secret:account1.password}}" });
      await at.click(name);
      return wordsOf(await at.browser.run("get_page_text", {}));
    } finally {
      await at.close();
    }
  };
  try {
    assert.match(await enter("/join", "Sign up"), /Hello \{\{secret:account1\.email\}\}/);
    assert.match(await enter("/enter", "Sign in"), /Hello \{\{secret:account1\.email\}\}/);
    assert.equal(club.signedUp(), 1);
    assert.deepEqual(safeguards.record.created.accounts.map(({ address }) => address), ["{{secret:account1.email}}"]);
  } finally {
    await shop.close();
  }
});

// ---- nothing is sent twice by the run itself ----------------------------------------------------------------------

/** A page whose every control sends something, and whose answer to a form is a page of its own. */
const SENDS = `<h1>Shop</h1><form method="post" action="/order"><label>Name <input name="name"></label><button>Order now</button></form>
  <button id="add" onclick="fetch('/add', { method: 'POST', body: 'one' })">Add one</button>
  <label>Size <select id="size" onchange="fetch('/size', { method: 'POST', body: this.value })"><option value="s">Small</option><option value="l">Large\u200b</option></select></label>
  <label>Note <textarea id="note"></textarea></label>`;

test("one step presses what sends something once: no double press, no key held down on it, and no form with two line breaks", async () => {
  const shop = await site((hit, response) => (hit.path === "/order" ? page(response, "<h1>Thank you</h1>") : page(response, SENDS)));
  const at = await browserOn(shop.baseUrl, { limits: functional() });
  const button = async (name: string) => ({ type: "ref", ref: await at.refOf(`${name} button`, new RegExp(`button "${name}"`)) });
  try {
    for (const name of ["Order now", "Add one"]) for (const member of ["double_click", "triple_click"]) {
      const pressed = await at.browser.run(member, { target: await button(name) });
      assert.match(wordsOf(pressed), /^Not done: that would press a control more than once, and what it sends would be sent more than once\. Nothing was clicked\. Use left_click\.$/m, `${member} ${name}`);
    }
    await at.session.page.evaluate(() => document.getElementById("add")!.focus());
    for (const input of [{ text: "Enter", repeat: 3 }, { text: "Enter Enter" }, { text: "Space Enter" }, { text: "Tab Space Tab Space" }])
      assert.match(wordsOf(await at.browser.run("key", input)), /^Not done: one call presses Enter or Space once at most in this test, so that nothing is sent twice\. No key was pressed\. See what came of one press before you make another\.$/m, JSON.stringify(input));
    await at.click("Name", "textbox");
    assert.match(wordsOf(await at.browser.run("type", { text: "Sam\n\n" })), /^Not done: a line break in a field of one line sends its form, so at most one is typed, at the end\. Nothing was typed\./m);
    assert.deepEqual(shop.writes(), [], "nothing was sent by any of these");
    // Ordinary uses go on: a word marked with two clicks, lines in a field that has lines, a key that sends nothing, held.
    assert.equal((await at.browser.run("type", { text: "Sam" })).error, false);
    assert.equal((await at.browser.run("double_click", { target: { type: "ref", ref: await at.refOf("Name", /textbox "Name"/) } })).error, false);
    await at.click("Note", "textbox");
    assert.equal((await at.browser.run("type", { text: "one\ntwo\nthree" })).error, false);
    assert.equal(await at.session.page.evaluate(() => (document.getElementById("note") as HTMLTextAreaElement).value), "one\ntwo\nthree");
    assert.equal((await at.browser.run("key", { text: "ArrowDown", repeat: 5 })).error, false);
    // A choice is made once, also one named without a character that is not seen.
    assert.equal((await at.browser.run("form_input", { target: { type: "ref", ref: await at.refOf("Size", /combobox "Size"/) }, value: "Large" })).error, false);
    assert.equal((await at.click("Add one")).error, false);
    assert.equal((await at.click("Order now")).error, false);
    assert.deepEqual(shop.writes().map((hit) => `${hit.path} ${hit.body}`), ["/size l", "/add one", "/order name=Sam"]);
  } finally {
    await at.close();
    await shop.close();
  }
});

test("a page that answered a form is not opened again in a way that sends the form again", async () => {
  const shop = await site((hit, response) => page(response, hit.path === "/order" ? `<h1>Thank you</h1><a href="/other">Other page</a>` : hit.path === "/other" ? "<h1>Other</h1>" : SENDS));
  const at = await browserOn(shop.baseUrl, { limits: functional() });
  const staying = await browserOn(shop.baseUrl, { limits: { ...functional(), stay: true } });
  try {
    await at.click("Order now");
    const again = await at.browser.run("navigate", { url: "reload" });
    assert.equal(again.error, true);
    assert.match(wordsOf(again), /That would send the form that this page answered once more, so the run stopped it and nothing was sent\./);
    await at.browser.run("navigate", { url: "/other" });
    const back = await at.browser.run("navigate", { url: "back" });
    assert.match(wordsOf(back), /once more, so the run stopped it|Page: "\/order"/);
    assert.equal(shop.writes().length, 1, "the form was sent once, whatever was opened after it");
    // Where the instructions are to stay on the page, a form that another page answers is not sent at all.
    assert.match(wordsOf(await staying.click("Order now")), /The page tried to go to "\/order"/);
    assert.match(wordsOf(await staying.browser.run("get_page_text", {})), /Shop/);
    assert.equal(shop.writes().length, 1);
  } finally {
    await at.close();
    await staying.close();
    await shop.close();
  }
});

test("a form that the website sends on to another of its addresses arrives there once, and one in a frame is sent as ever", async () => {
  const shop = await site((hit, response) => {
    if (hit.path === "/order") return void response.writeHead(308, { location: "/order/" }).end();
    if (hit.path === "/order/" || hit.path === "/inner") return page(response, `<h1>Thank you</h1><form method="post" action="/inner"><button>Send inside</button></form>`);
    return page(response, `${SENDS}<iframe title="inner" src="/inner" width="400" height="200"></iframe>`);
  });
  const at = await browserOn(shop.baseUrl, { limits: functional() });
  try {
    assert.equal((await at.click("Send inside")).error, false);
    const ordered = await at.click("Order now");
    assert.equal(ordered.error, false, wordsOf(ordered));
    assert.match(wordsOf(await at.browser.run("get_page_text", {})), /Thank you/);
    assert.deepEqual(shop.writes().map(({ path }) => path), ["/inner", "/order", "/order/"]);
  } finally {
    await at.close();
    await shop.close();
  }
});

// ---- what the instructions rule out -------------------------------------------------------------------------------

test("what the instructions rule out is read as such, and what they ask for is not", () => {
  const ruled: [string, string[]][] = [
    ["Do not add anything to the basket.", ["basket"]],
    ["Check the menu. Please don't put items in the cart or place an order.", ["basket", "order"]],
    ["Look at the shop, but do not add products to your basket and do not sign up.", ["basket", "account"]],
    ["Do not create an account.", ["account"]],
    ["Never log in.", ["account"]],
    ["Go to the checkout page without placing an order.", ["order"]],
    ["Walk through the checkout and stop before paying.", ["order"]],
    ["Do not buy anything.", ["order"]],
    ["Fill the basket. No purchases.", ["order"]],
    ["You must not send any messages.", ["message"]],
    ["Do not contact support.", ["message"]],
    ["Do not leave a review.", ["message"]],
    ["Do not sign up for the newsletter.", ["newsletter"]],
    ["Do not subscribe.", ["newsletter"]],
  ];
  for (const [words, out] of ruled) assert.deepEqual(ruledOutIn(words), out, words);
  for (const words of [
    "Add a book to the basket and check the total.",
    "Sign up, sign out and sign in again.",
    "Check that the page says 'Do not add this to the basket twice'.",
    "Do not add it to the basket twice.",
    "Do not place a real order: use the test card.",
    "Do not pay with a real card.",
    "Do not forget to sign up.",
    "Add a tea to the basket. On the second page do not add anything to the basket.",
    "Send the contact form, then place an order.",
    "Check that the basket is empty.",
  ]) assert.deepEqual(ruledOutIn(words), [], words);
  // What was read of them beforehand counts in the same way, and is itself held to the same reading.
  assert.deepEqual(ruledOutIn("Look at the shop.", ["Do not add anything to the basket"]), ["basket"]);
  assert.deepEqual(ruledOutIn("Look at the shop.", ["Only one item may be added to the basket"]), []);
});

test("what they rule out is not done by a control, by a script, by an address or by an operation of another name", async () => {
  const shop = await site((_, response) =>
    page(response, `<h1>Shop</h1><button onclick="fetch('/api/items', { method: 'POST' })">Add to basket</button><button onclick="fetch('/api/cart/lines', { method: 'POST', body: '{}' })">Plus</button>
      <button onclick="fetch('/graphql', { method: 'POST', body: JSON.stringify({ operationName: 'cartLinesAdd', query: 'mutation cartLinesAdd { ok }' }) })">Another</button><a href="/?add-to-cart=12">Take it</a>
      <button onclick="fetch('/wish', { method: 'POST' })">Wish for it</button><a href="/basket">Basket</a><form method="post" action="/order"><button>Send it</button></form>`),
  );
  const at = await browserOn(shop.baseUrl, { limits: { ...functional(), functional: { accounts: [], instructions: "", ruledOut: ["basket"] } } });
  try {
    const byName = await at.click("Add to basket");
    assert.match(wordsOf(byName), /^Not clicked: the instructions for this test are to add nothing to the basket\. Nothing was pressed\.$/m);
    for (const [name, role] of [["Plus", "button"], ["Another", "button"], ["Take it", "link"]] as const) {
      const pressed = await at.click(name, role);
      assert.equal(pressed.error, true, name);
      assert.equal(pressed.declined, "Something was not done or sent: the instructions for this test rule it out.", "listed for the report");
      assert.match(wordsOf(pressed), /Something was about to be sent that the run stopped: the instructions for this test are to add nothing to the basket\. Nothing was sent\./, name);
    }
    assert.deepEqual(shop.writes(), []);
    assert.equal(shop.hits.some((hit) => hit.query.includes("add-to-cart")), false);
    // What they did not rule out goes on, the page that shows the basket among it.
    for (const [name, role] of [["Wish for it", "button"], ["Basket", "link"], ["Send it", "button"]] as const) assert.equal((await at.click(name, role)).error, false, name);
    assert.deepEqual(shop.writes().map(({ path }) => path), ["/wish", "/order"]);
  } finally {
    await at.close();
    await shop.close();
  }
});
