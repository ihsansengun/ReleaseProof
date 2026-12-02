// The page inventory against pages: stand-in applications made here, on this machine, looked at in the browser
// approved checks are carried out in, which can reach nothing but the target. No model, and nothing leaves this
// machine.
//
// Whether such a browser can be had depends on the machine. Where it can, these tests take inventories in it.
// Where it cannot, they show that the inventory is a refusal and that nothing was asked of the application.
// (Asked of the inventory itself, once, below: this file starts no browser of its own.)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { INVENTORY_LIMITS, inventoryPages, pageInventorySha256, type InventoryPage, type PageInventory } from "../src/remote/inventory.ts";

// Everything these tests write is in a directory of their own, so that what is left behind can be counted.
const ownTemporary = mkdtempSync(path.join(tmpdir(), "rpi-"));
process.env.TMPDIR = ownTemporary;
after(() => rmSync(ownTemporary, { recursive: true, force: true }));
const leftBehind = () => readdirSync(ownTemporary).filter((name) => name.startsWith("rp-check-") || name.startsWith("rp-isolated-"));

// ---- stand-in applications ----------------------------------------------------------

/** Values the main page shows. None of them, and no digit of any of them, may be anywhere in an inventory. */
const SHOWN = { balance: "7319", total: "$1,284.56", count: "4207", since: "2024", euros: "86.05 EUR", typed: "held-5566", zip: "90417" };

const html = (body: string, title = "Stand-in") => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="margin:0">${body}</body></html>`;

const MAIN = html(
  `<h1>Your account</h1>
   <p>Balance: <span data-testid="balance">${SHOWN.balance}</span></p>
   <table><thead><tr><th>Item</th><th>Amount</th></tr></thead><tbody>
     <tr><td>Total</td><td data-testid="total">${SHOWN.total}</td></tr>
     <tr><td>In euros</td><td data-testid="euros">${SHOWN.euros}</td></tr>
   </tbody></table>
   <dl><dt>Entries</dt><dd data-testid="entries">${SHOWN.count}</dd></dl>
   <p data-testid="state">Active since ${SHOWN.since}</p>
   <h2 data-testid="heading-number">${SHOWN.count}</h2>
   <h2>Sign in</h2>
   <form method="post" action="/submitted">
     <label for="mail">Email</label><input id="mail" type="email" value="${SHOWN.typed}">
     <label>Password <input type="password" data-testid="secret-word" value="${SHOWN.typed}"></label>
     <label>Code <input type="text" autocomplete="one-time-code" aria-label="One-time code"></label>
     <input type="text" placeholder="Postcode" value="${SHOWN.zip}">
     <select aria-label="Plan"><option>Basic</option><option>Plus</option></select>
     <input type="hidden" name="token" value="${SHOWN.typed}">
     <button type="submit">Sign in</button>
   </form>
   <button onclick="fetch('/pressed', { method: 'POST' })">Buy now</button>
   <a href="/linked">Read the terms</a>
   <a href="/linked-too" data-testid="more-link">More</a>
   <span data-testid="twice">${SHOWN.count}</span><span data-testid="twice">${SHOWN.count}</span>
   <button>Remove</button><button>Remove</button>
   <span data-testid="line-2-quantity">${SHOWN.count}</span>
   <button>Add 2 more</button>
   <input type="text">
   <span data-testid="unseen" style="display:none">${SHOWN.balance}</span>
   <div data-state="open" data-kind="panel"><span>Nothing a locator names</span></div>`,
  `Account ${SHOWN.count}`,
);

type Standin = { baseUrl: string; server: Server; requests: string[]; upgrades: number };
async function app(pages: Record<string, string | ((request: IncomingMessage, response: ServerResponse) => void)>): Promise<Standin> {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      requests.push(`${request.method} ${request.url}`);
      const page = pages[(request.url ?? "/").split("?")[0]!];
      if (typeof page === "function") return void page(request, response);
      if (request.method === "GET" && page !== undefined) return void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
      response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    });
  });
  const standin: Standin = { baseUrl: "", server, requests, upgrades: 0 };
  server.on("upgrade", (_request, socket) => {
    standin.upgrades += 1;
    socket.destroy();
  });
  // By its name: an inventory takes this machine by the name "localhost" and by nothing else.
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  standin.baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
  return standin;
}
const close = (server: Server) => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve())));

const take = (standin: Standin, paths: string[], change: Record<string, unknown> = {}) => inventoryPages({ target: standin.baseUrl, paths, maxPages: 10, maxElementsPerPage: 100, allowLocalTarget: true, ...change });
const locatorOf = (element: InventoryPage["elements"][number]) => (element.locator.by === "testid" ? `testid:${element.locator.value}` : `${element.locator.role}:${element.locator.name}`);
/** A page as text, without its counts and its path: everything in it that came from the page. */
const fromThePage = (page: InventoryPage) => JSON.stringify({ title: page.title, elements: page.elements });

// Asked once, of the inventory itself: can the browser be had on this machine?
const probe = await app({ "/plain": html(`<p data-testid="plain">words</p>`) });
const probed = await take(probe, ["/plain"]);
await close(probe.server);
const can = !("refused" in probed);
const required = process.env.RELEASEPROOF_REQUIRE_ISOLATION === "1";
const skip = can ? false : `the browser that can reach nothing but the target cannot be had here (${"refused" in probed ? probed.refused : ""})`;

test("where a protected browser is to be shown, it can be had", { skip: required ? false : "not asked for here" }, () => assert.equal(can, true));

test("where the browser cannot be had, the inventory is the refusal and nothing was asked of the application", { skip: can ? "it can be had here" : false }, () => {
  assert.ok("refused" in probed);
  assert.deepEqual(Object.keys(probed), ["refused"]);
  assert.match(String(probed.refused), /^[a-z-]+$/);
  assert.notEqual(probed.refused, "input-not-accepted");
  assert.deepEqual(probe.requests, []);
  assert.deepEqual(leftBehind(), []);
});

test("a machine told to verify no certificate gets no inventory, and nothing is asked of the application", async () => {
  const standin = await app({ "/plain": html("<p>words</p>") });
  const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  try {
    assert.deepEqual(await take(standin, ["/plain"]), { refused: "browser-not-had" });
    assert.deepEqual(standin.requests, []);
    assert.deepEqual(leftBehind(), []);
  } finally {
    if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before;
    await close(standin.server);
  }
});

describe("pages looked at in the protected browser", { skip }, () => {
  test("a page's numbers, amounts, fields, buttons and links are listed by locators a binding may use, and only what is listed was opened", async () => {
    const standin = await app({ "/account": MAIN, "/linked": html("<p>Terms</p>"), "/linked-too": html("<p>More</p>") });
    try {
      const inventory = (await take(standin, ["/account"])) as PageInventory;
      assert.ok(!("refused" in inventory), JSON.stringify(inventory));
      assert.equal(inventory.origin, standin.baseUrl);
      const [page] = inventory.pages;
      assert.equal(page!.notTaken, undefined);
      assert.equal(page!.path, "/account");
      assert.equal(page!.title, "Account #");
      const listed = Object.fromEntries(page!.elements.map((element) => [locatorOf(element), element]));
      assert.deepEqual(
        Object.fromEntries(Object.entries(listed).map(([name, element]) => [name, element.kind])),
        {
          "button:Buy now": "button",
          "button:Sign in": "button",
          "combobox:Plan": "field",
          "link:Read the terms": "link",
          "testid:balance": "number",
          "testid:entries": "number",
          "testid:euros": "amount",
          "testid:heading-number": "text",
          "testid:more-link": "link",
          "testid:secret-word": "field",
          "testid:state": "text",
          "testid:total": "amount",
          "textbox:Email": "field",
          "textbox:One-time code": "field",
        },
      );
      // In one sequence, by locator, whatever the page's own.
      assert.deepEqual(Object.keys(listed), [...Object.keys(listed)].sort((one, other) => (JSON.stringify(encoded(listed[one]!)) < JSON.stringify(encoded(listed[other]!)) ? -1 : 1)));
      // Fields for a secret say so, by the engine's own rule for them; no other does.
      assert.deepEqual(Object.entries(listed).filter(([, element]) => element.secretField).map(([name]) => name).sort(), ["testid:secret-word", "textbox:One-time code"]);
      // Words near an element: its label, what stands before it, its row and its column, the heading above.
      assert.equal(listed["testid:balance"]!.nearbyText, "Balance: | Your account");
      assert.equal(listed["testid:total"]!.nearbyText, "Total | Amount | Your account");
      assert.equal(listed["testid:entries"]!.nearbyText, "Entries | Your account");
      assert.equal(listed["testid:state"]!.nearbyText, "Your account | Active since #");
      assert.match(listed["testid:secret-word"]!.nearbyText, /^Password/);
      assert.match(listed["button:Sign in"]!.nearbyText, /Sign in/);
      // Left out, and counted: two elements under one test id and two buttons of one name; a test id and a
      // name with a digit in them; a field no locator of the two kinds finds, and a filled field named only by
      // its placeholder, which is not shown while the field holds something.
      assert.deepEqual([page!.skippedAmbiguous, page!.skippedWithDigits, page!.skippedUnaddressable, page!.truncated, page!.otherHostBlocked], [4, 2, 2, false, false]);
      for (const absent of ["testid:twice", "button:Remove", "testid:line-2-quantity", "button:Add 2 more", "testid:unseen", "testid:open", "testid:panel"]) assert.equal(listed[absent], undefined, absent);
      // The hash is of what is in it.
      assert.equal(inventory.sha256, pageInventorySha256(inventory));
      // Nothing a page showed is anywhere in it: no value, no digit of one, and nothing a field held.
      const text = fromThePage(page!);
      assert.doesNotMatch(text, /\p{N}/u, "a digit of the page is in the inventory");
      // (Asked of what came from the page: the port in the origin and the hash are digits of the engine's own.)
      for (const value of Object.values(SHOWN)) assert.ok(!text.includes(value), value);
      assert.doesNotMatch(JSON.stringify({ ...page!, path: "" }).replace(/"skipped[A-Za-z]+":[0-9]+/g, ""), /[0-9]/, "a digit is in the page's entry besides its counts");
      assert.ok(!text.includes("held-"), "what a field held is in the inventory");
      // Only the page that was listed was opened, with plain reads, once: no link was followed, no button
      // pressed, no form sent.
      assert.deepEqual(standin.requests, ["GET /account"]);
      assert.deepEqual(leftBehind(), []);
    } finally {
      await close(standin.server);
    }
  });

  test("the same page gives the same inventory, and a page whose values alone differ gives the same too", async () => {
    const other = MAIN.replaceAll(SHOWN.balance, "1").replaceAll(SHOWN.total, "$9.00").replaceAll(SHOWN.count, "7").replaceAll(SHOWN.since, "1999").replaceAll(SHOWN.euros, "1,000.00 EUR");
    const standin = await app({ "/account": MAIN, "/again": MAIN, "/other": other });
    try {
      const inventory = (await take(standin, ["/account", "/again", "/other"])) as PageInventory;
      const [first, second, third] = inventory.pages.map((page) => fromThePage(page));
      assert.equal(first, second);
      // What an element shows at the moment is not in the inventory, so it cannot tell these pages apart.
      assert.equal(first, third);
    } finally {
      await close(standin.server);
    }
  });

  test("a page that sends a write as it loads gives nothing, as a check with no act would; the write does not reach the application, and other pages are still taken", async () => {
    const standin = await app({
      "/writes": html(`<p data-testid="shown">5</p><script>fetch("/changed", { method: "POST", body: "x" })</script>`),
      "/form": html(`<form id="f" method="post" action="/changed"><input name="a" value="b"></form><p data-testid="shown">5</p><script>document.getElementById("f").submit()</script>`),
      "/beacon": html(`<p data-testid="shown">5</p><script>navigator.sendBeacon("/changed", "x")</script>`),
      "/plain": html(`<p data-testid="plain">words</p>`),
    });
    try {
      const inventory = (await take(standin, ["/writes", "/plain", "/form", "/beacon"])) as PageInventory;
      const pages = Object.fromEntries(inventory.pages.map((page) => [page.path, page]));
      for (const path of ["/writes", "/beacon"]) {
        assert.equal(pages[path]!.notTaken, "uncounted-write", path);
        assert.deepEqual([pages[path]!.elements, pages[path]!.title], [[], ""], path);
      }
      // A form sent by the page takes the page elsewhere besides: nothing of it is taken, for one reason or the other.
      assert.ok(pages["/form"]!.notTaken !== undefined && pages["/form"]!.elements.length === 0);
      assert.equal(pages["/plain"]!.notTaken, undefined);
      assert.deepEqual(pages["/plain"]!.elements.map(locatorOf), ["testid:plain"]);
      // The application heard of no write at all.
      assert.deepEqual(standin.requests.filter((request) => !request.startsWith("GET ")), []);
      assert.ok(!standin.requests.some((request) => request.includes("/changed")));
      assert.deepEqual(leftBehind(), []);
    } finally {
      await close(standin.server);
    }
  });

  test("a page that asks another host for something is kept from it and says so; one that opens a socket to the target gives nothing", async () => {
    const elsewhere = await app({ "/taken": html("x") });
    // The other host is this machine by its address: another origin than the target's name.
    const otherOrigin = elsewhere.baseUrl.replace("localhost", "127.0.0.1");
    const standin = await app({
      "/asks-elsewhere": html(`<p data-testid="shown">5</p><script>fetch("${otherOrigin}/taken?v=5", { mode: "no-cors" }).catch(() => {}); new Image().src = "${otherOrigin}/taken.png";</script>`),
      "/socket-elsewhere": html(`<p data-testid="shown">5</p><script>try { new WebSocket("${otherOrigin.replace("http", "ws")}/socket") } catch {}</script>`),
      "/socket": html(`<p data-testid="shown">5</p><script>new WebSocket("ws://" + location.host + "/socket")</script>`),
      "/plain": html(`<p data-testid="plain">words</p>`),
    });
    try {
      const inventory = (await take(standin, ["/asks-elsewhere", "/socket-elsewhere", "/socket", "/plain"])) as PageInventory;
      const pages = Object.fromEntries(inventory.pages.map((page) => [page.path, page]));
      // As for a check: what is asked of another host is blocked and the page is read on, and the inventory says it was kept from something.
      for (const path of ["/asks-elsewhere", "/socket-elsewhere"]) {
        assert.equal(pages[path]!.notTaken, undefined, path);
        assert.equal(pages[path]!.otherHostBlocked, true, path);
        assert.deepEqual(pages[path]!.elements.map(locatorOf), ["testid:shown"], path);
      }
      assert.deepEqual(elsewhere.requests, []);
      assert.equal(elsewhere.upgrades, 0);
      // A socket to the target is not a request the engine lets go: it is refused on the way, the application
      // does not hear of it, and the page gives nothing, as a check there would say nothing.
      assert.equal(pages["/socket"]!.notTaken, "request-not-accounted");
      assert.deepEqual(pages["/socket"]!.elements, []);
      assert.equal(standin.upgrades, 0);
      // The page after it is taken as any other.
      assert.equal(pages["/plain"]!.notTaken, undefined);
      assert.equal(pages["/plain"]!.otherHostBlocked, false);
      assert.deepEqual(standin.requests.filter((request) => !request.startsWith("GET /")), []);
    } finally {
      await close(standin.server);
      await close(elsewhere.server);
    }
  });

  test("a page that is not there, sends the browser on, or never comes to rest gives nothing, each for the runner's own reason and within its limits", async () => {
    const standin = await app({
      "/sent-on": (_request, response) => void response.writeHead(302, { location: "/plain" }).end(),
      "/restless": html(`<p data-testid="shown">5</p><script>setInterval(() => fetch("/tick"), 50)</script>`),
      "/tick": (_request, response) => void response.writeHead(200, { "content-type": "text/plain" }).end("ok"),
      "/throws": html(`<p data-testid="shown">5</p><script>throw new Error("broken")</script>`),
      "/plain": html(`<p data-testid="plain">words</p>`),
    });
    try {
      const began = performance.now();
      const inventory = (await take(standin, ["/missing", "/sent-on", "/restless", "/throws", "/plain"])) as PageInventory;
      assert.deepEqual(inventory.pages.map((page) => [page.path, page.notTaken, page.elements.length]), [
        ["/missing", "error-answer", 0],
        ["/sent-on", "address-not-bound", 0],
        ["/restless", "page-not-at-rest", 0],
        ["/throws", "page-error", 0],
        ["/plain", undefined, 1],
      ]);
      assert.ok(performance.now() - began < 5 * INVENTORY_LIMITS.pageMs);
      assert.deepEqual(leftBehind(), []);
    } finally {
      await close(standin.server);
    }
  });

  test("a hostile page's text is data: nothing unseen or direction-changing is kept, a locator with such a character is not listed, and nothing of the page is run", async () => {
    const standin = await app({
      "/hostile": html(
        `<h1>Acc‮ount‬​</h1>
         <p>Bal​ance ١٢٣ <span data-testid="fine">1​2‍3 units ⁦held⁩</span></p>
         <span data-testid="bal​ance">12</span>
         <button aria-label="Pay‮ now">x</button>
         <button aria-label="Fine button">y</button>
         <p data-testid="markup">&lt;img src=x onerror="fetch('/run', {method:'POST'})"&gt; \${process.exit(1)} {{constructor.constructor('return 1')()}}</p>
         <p data-testid="__proto__">proto</p>
         <p data-testid="quote&quot;]); fetch('/run'); ([&quot;">quoted</p>
         <script>
           // The page replaces what a reader in its own world would use. The engine does not read there.
           Element.prototype.getAttribute = function () { return "lied"; };
           Element.prototype.getBoundingClientRect = function () { return { width: 0, height: 0 }; };
           Object.defineProperty(Node.prototype, "textContent", { get() { return "9999"; } });
           document.createTreeWalker = function () { throw new Error("no"); };
           Array.prototype.includes = function () { return true; };
         </script>`,
        "T‮itle​ 77",
      ),
    });
    try {
      const inventory = (await take(standin, ["/hostile"])) as PageInventory;
      const [page] = inventory.pages;
      assert.equal(page!.notTaken, undefined);
      assert.equal(page!.title, "Title #");
      const listed = Object.fromEntries(page!.elements.map((element) => [locatorOf(element), element]));
      assert.deepEqual(Object.keys(listed).sort(), ["button:Fine button", "testid:__proto__", "testid:fine", "testid:markup", `testid:quote"]); fetch('/run'); (["`]);
      assert.equal(listed["testid:fine"]!.nearbyText, "Balance # | Account | # units held");
      const text = JSON.stringify(inventory);
      assert.doesNotMatch(text, /[​-‏‪-‮⁠-⁩﻿]/u);
      assert.doesNotMatch(fromThePage(page!), /\p{N}/u);
      // (Asked of what came from the page: the origin's port and the hash are digits of the engine's own.)
      assert.ok(!fromThePage(page!).includes("lied") && !fromThePage(page!).includes("9999"));
      // Markup and code in a page's text stay text.
      assert.match(listed["testid:markup"]!.nearbyText, /<img src=x onerror=/);
      // The button whose name holds a character that changes direction is not listed, and is counted.
      assert.equal(page!.skippedUnaddressable, 1);
      assert.deepEqual(standin.requests, ["GET /hostile"]);
    } finally {
      await close(standin.server);
    }
  });

  test("a very large page is cut at the limits and says so, and the limit a caller sets is kept", async () => {
    const letters = (index: number) => [...String(index)].map((digit) => "abcdefghij"[Number(digit)]).join("");
    const large = html(`<p data-testid="first">start</p>${Array.from({ length: 25_000 }, (_, index) => `<span data-testid="k-${letters(index)}">${"w".repeat(300)} ${index}</span>`).join("")}`);
    const standin = await app({ "/large": large, "/small": html(`<p data-testid="a">one</p><p data-testid="b">two</p><p data-testid="c">three</p><p data-testid="d">four</p>`) });
    try {
      const began = performance.now();
      const inventory = (await take(standin, ["/large", "/small"], { maxElementsPerPage: 1_000_000 })) as PageInventory;
      const [big, small] = inventory.pages;
      assert.equal(big!.notTaken, undefined);
      assert.equal(big!.truncated, true);
      assert.equal(big!.elements.length, INVENTORY_LIMITS.elementsPerPage);
      for (const element of big!.elements) assert.ok(element.nearbyText.length <= INVENTORY_LIMITS.textLength);
      assert.ok(Buffer.byteLength(JSON.stringify(inventory), "utf8") < INVENTORY_LIMITS.totalBytes * 2);
      assert.doesNotMatch(fromThePage(big!), /\p{N}/u);
      assert.deepEqual([small!.truncated, small!.elements.length], [false, 4]);
      assert.ok(performance.now() - began < 2 * INVENTORY_LIMITS.pageMs);
      // A smaller limit of the caller's own.
      const few = (await take(standin, ["/small"], { maxElementsPerPage: 3 })) as PageInventory;
      assert.deepEqual([few.pages[0]!.truncated, few.pages[0]!.elements.length], [true, 3]);
    } finally {
      await close(standin.server);
    }
  });

  test("the command writes the inventory to a new file, prints no path and nothing of a page, and writes over nothing", async () => {
    const standin = await app({ "/account-of-somebody": MAIN });
    const directory = mkdtempSync(path.join(ownTemporary, "out-"));
    const out = path.join(directory, "inventory.json");
    const here = path.dirname(fileURLToPath(import.meta.url));
    const cli = (...args: string[]) =>
      new Promise<{ status: number | null; printed: string }>((resolve) => {
        const child = spawn(process.execPath, ["--import", "tsx", path.join(here, "..", "src", "cli.ts"), "inventory", ...args], { cwd: path.join(here, ".."), env: { ...process.env, TMPDIR: ownTemporary } });
        let printed = "";
        child.stdout.on("data", (chunk) => void (printed += String(chunk)));
        child.stderr.on("data", (chunk) => void (printed += String(chunk)));
        child.on("close", (status) => resolve({ status, printed }));
      });
    try {
      // Without being asked for by name, this machine is not a target.
      const refused = await cli("--target", standin.baseUrl, "--paths", "/account-of-somebody", "--out", out);
      assert.equal(refused.status, 2);
      assert.ok(!existsSync(out));
      assert.deepEqual(standin.requests, []);
      const done = await cli("--target", standin.baseUrl, "--paths", "/account-of-somebody", "--out", out, "--allow-local-target");
      assert.equal(done.status, 0, done.printed);
      // For its owner alone: it holds words of the target's pages.
      assert.equal(statSync(out).mode & 0o777, 0o600);
      const written = JSON.parse(readFileSync(out, "utf8")) as PageInventory;
      assert.equal(written.sha256, pageInventorySha256(written));
      assert.equal(written.pages[0]!.elements.length, 14);
      // What it prints is exactly this, and nothing else: fixed words, counts, the hash the file itself carries,
      // and where the file was written. Held whole, so that nothing of a page and no path of the target can be
      // in it. (Not held by looking for the page's values in it: the hash and the file's place are of chance
      // letters and digits, and a short value can be in them by chance.)
      assert.equal(
        done.printed,
        ["A target on this machine is allowed for this inventory. This is for trials here only.", "Inventory of 1 page, taken with no model. It is not evidence and establishes nothing.", "  page 1  14 listed", `sha256 ${written.sha256}`, `Written to ${out}.`, ""].join("\n"),
      );
      // A second time, the file is there: refused before anything is asked of the application.
      const before = standin.requests.length;
      writeFileSync(out, "kept");
      const again = await cli("--target", standin.baseUrl, "--paths", "/account-of-somebody", "--out", out, "--allow-local-target");
      assert.equal(again.status, 2);
      assert.equal(readFileSync(out, "utf8"), "kept");
      assert.equal(standin.requests.length, before);
    } finally {
      await close(standin.server);
    }
  });

  // ---- what is taken as words of a page, and what never is ----------------------------

  /** Everything of a page's entry that came from the page, the locators included, as one text. */
  const everything = (inventory: PageInventory) => JSON.stringify(inventory.pages.map((page) => ({ ...page, path: "" })));

  test("what a field holds, what a script or a style holds and what is not drawn are in no part of an inventory, each case by itself", async () => {
    // One word for each case, of letters alone, so that it is kept out by where it stands and by nothing else
    // (a word like these is not taken for a token, and holds no number).
    const cases: Record<string, { body: string; title?: string; secret: string[]; listed: string[] }> = {
      "/script-data": {
        secret: ["zqaccesssecret", "zqcsrfsecret"],
        body: `<h1>Profile</h1><script id="__NEXT_DATA__" type="application/json">{"props":{"accessToken":"zqaccesssecret","csrf":"zqcsrfsecret"}}</script><footer data-testid="footer">Footer</footer>`,
        listed: ["testid:footer"],
      },
      "/script-code": { secret: ["zqcodesecret"], body: `<script>window.session = "zqcodesecret";</script><button>Go on</button><p data-testid="after">After</p>`, listed: ["button:Go on", "testid:after"] },
      // A script and a style that a page has drawn as if they were words are a script and a style all the same.
      "/script-drawn": { secret: ["zqdrawnsecret"], body: `<div data-testid="box">Shown <script style="display:block">var held = "zqdrawnsecret";</script><style style="display:block">.zqdrawnsecret { color: red }</style></div><script type="application/json" style="display:block">{"token":"zqdrawnsecret"}</script><button>Next</button>`, listed: ["button:Next", "testid:box"] },
      "/textarea": { secret: ["zqnotessecret"], body: `<label>Notes <textarea data-testid="notes">zqnotessecret confidential</textarea></label><button>Save</button>`, listed: ["button:Save", "testid:notes"] },
      "/textarea-inside": { secret: ["zqinsidesecret"], body: `<div data-testid="panel">Panel words <textarea>zqinsidesecret</textarea></div>`, listed: ["testid:panel"] },
      "/contenteditable": { secret: ["zqeditedsecret"], body: `<div contenteditable data-testid="editor">zqeditedsecret typed</div><div contenteditable="true"><p data-testid="inside-editor">zqeditedsecret again</p></div><button>Send</button>`, listed: ["button:Send", "testid:editor", "testid:inside-editor"] },
      "/role-textbox": { secret: ["zqrolesecret"], body: `<div role="textbox" aria-label="Free notes">zqrolesecret typed</div><div role="combobox" aria-label="Pick"><span>zqrolesecret</span></div><div role="searchbox" data-testid="search">zqrolesecret</div><button>Send</button>`, listed: ["button:Send", "combobox:Pick", "testid:search", "textbox:Free notes"] },
      "/display-none": { secret: ["zqhiddensecret"], body: `<div data-testid="box">Shown <span style="display:none">zqhiddensecret</span></div><p style="display:none">zqhiddensecret</p><button>Next</button>`, listed: ["button:Next", "testid:box"] },
      "/visibility-hidden": { secret: ["zqunseensecret"], body: `<div data-testid="box">Shown <span style="visibility:hidden">zqunseensecret</span></div><p style="visibility:hidden">zqunseensecret</p><button>Next</button>`, listed: ["button:Next", "testid:box"] },
      "/aria-hidden": { secret: ["zqariasecret"], body: `<div data-testid="box">Shown <span aria-hidden="true">zqariasecret</span><span hidden>zqariasecret</span></div><p aria-hidden="TRUE">zqariasecret</p><button>Next</button>`, listed: ["button:Next", "testid:box"] },
      "/option-text": { secret: ["zqoptionsecret"], body: `<div data-testid="box">Shown <select aria-label="Plan"><option>zqoptionsecret</option></select><datalist id="d"><option value="zqoptionsecret">zqoptionsecret</option></datalist></div><button>Next</button>`, listed: ["button:Next", "combobox:Plan", "testid:box"] },
      "/style-text": { secret: ["zqstylesecret"], body: `<div data-testid="box">Shown <style>.zqstylesecret { color: red }</style></div><style>/* zqstylesecret */</style><button>Next</button>`, listed: ["button:Next", "testid:box"] },
      "/screen-reader-only": {
        secret: ["zqclippedsecret"],
        body: `<div data-testid="box">Shown <span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">zqclippedsecret</span><span style="position:absolute;left:-9999px">zqclippedsecret</span><span style="opacity:0">zqclippedsecret</span><span style="font-size:0">zqclippedsecret</span><span style="color:transparent">zqclippedsecret</span></div><button>Next</button>`,
        listed: ["button:Next", "testid:box"],
      },
      "/not-text": { secret: ["zqcommentsecret"], body: `<div data-testid="box">Shown <!-- zqcommentsecret --><template>zqcommentsecret</template><noscript>zqcommentsecret</noscript><iframe srcdoc="zqcommentsecret"></iframe></div><button>Next</button>`, listed: ["button:Next", "testid:box"] },
    };
    const standin = await app(Object.fromEntries(Object.entries(cases).map(([path, one]) => [path, html(one.body, one.title ?? "Stand-in")])));
    try {
      const inventory = (await take(standin, Object.keys(cases), { maxPages: 20 })) as PageInventory;
      for (const page of inventory.pages) {
        const one = cases[page.path]!;
        assert.equal(page.notTaken, undefined, page.path);
        // What is drawn as words is still taken: the page is listed, by what it shows.
        assert.deepEqual(page.elements.map(locatorOf).sort(), one.listed, page.path);
        const text = JSON.stringify({ ...page, path: "" }).toLowerCase();
        for (const secret of one.secret) assert.ok(!text.includes(secret), `${page.path}: ${secret} is in the inventory`);
      }
      assert.ok(!everything(inventory).toLowerCase().includes("zq"));
      // A panel with a field in it keeps its own words and not the field's.
      const panel = inventory.pages.find((page) => page.path === "/textarea-inside")!.elements[0]!;
      assert.equal(panel.nearbyText, "Panel words");
      assert.deepEqual(standin.requests.filter((request) => !request.startsWith("GET ")), []);
    } finally {
      await close(standin.server);
    }
  });

  test("the whole document under one test id, and a page's title, give nothing of the head, of a script or of a token", async () => {
    const standin = await app({
      "/whole": `<!doctype html><html data-testid="root"><head><meta charset="utf-8"><title>Orders sk-ab12cd34ef 4417 eyJhbGciOiJIUzIxxxxxxxxxxx</title><style>.zqheadstyle{}</style><script>var zqheadscript = 1;</script></head><body data-testid="body"><p>Shown words</p><script>var zqbodyscript = 1;</script></body></html>`,
    });
    try {
      const inventory = (await take(standin, ["/whole"])) as PageInventory;
      const [page] = inventory.pages;
      assert.equal(page!.notTaken, undefined);
      // A title is the page's own text like any other: no token of it is kept, in whole or in part, and no number.
      assert.equal(page!.title, "Orders #");
      assert.deepEqual(page!.elements.map((element) => [locatorOf(element), element.nearbyText]), [["testid:body", "Shown words"], ["testid:root", "Shown words"]]);
      assert.doesNotMatch(everything(inventory), /zq|sk-ab|cd#|eyJ|4417/);
    } finally {
      await close(standin.server);
    }
  });

  test("a marker in every place that is a field's, a script's or not drawn is nowhere in the inventory, and the same word where it is drawn is", async () => {
    const marker = "zqmarkerword";
    // Every place of the first kind this file knows of, round every kind of element that is listed.
    const places = (word: string) =>
      [
        `<script>var a = "${word}";</script>`, `<script type="application/json">{"k":"${word}"}</script>`, `<script type="text/plain">${word}</script>`, `<style>.${word}{}</style>`, `<noscript>${word}</noscript>`, `<template>${word}</template>`,
        `<textarea>${word}</textarea>`, `<input value="${word}">`, `<input type="hidden" value="${word}">`, `<input type="password" value="${word}">`, `<select><option>${word}</option><optgroup label="x"><option selected>${word}</option></optgroup></select>`, `<datalist><option>${word}</option></datalist>`,
        `<div contenteditable>${word}</div>`, `<div contenteditable="plaintext-only">${word}</div>`, `<span role="textbox">${word}</span>`, `<span role="searchbox">${word}</span>`, `<span role="combobox">${word}</span>`, `<span role="spinbutton">${word}</span>`, `<span role="listbox"><span role="option">${word}</span></span>`,
        `<span style="display:none">${word}</span>`, `<span style="visibility:hidden">${word}</span>`, `<span style="visibility:collapse">${word}</span>`, `<span hidden>${word}</span>`, `<span aria-hidden="true">${word}</span>`, `<span style="opacity:0">${word}</span>`, `<span style="font-size:0">${word}</span>`, `<span style="color:transparent">${word}</span>`, `<span style="color:rgba(0,0,0,0)">${word}</span>`, `<span style="color:color(srgb 0 0 0 / 0)">${word}</span>`, `<span style="color:oklch(0.5 0.1 100 / 0%)">${word}</span>`, `<span style="color:rgba(0,0,0,0.004)">${word}</span>`, `<span style="color:color(srgb 0 0 0 / none)">${word}</span>`, `<span style="color:oklch(0.5 0.1 100 / none)">${word}</span>`, `<span style="-webkit-text-fill-color:rgb(from red r g b / none)">${word}</span>`, `<span style="-webkit-text-fill-color:transparent">${word}</span>`, `<div style="-webkit-user-modify:read-write">${word}</div>`,
        `<span style="position:absolute;width:1px;height:1px;overflow:hidden">${word}</span>`, `<span style="position:absolute;clip:rect(0,0,0,0)">${word}</span>`, `<span style="clip-path:inset(50%)">${word}</span>`, `<span style="position:absolute;left:-9999px;top:0">${word}</span>`, `<span style="position:absolute;top:-9999px">${word}</span>`, `<span style="content-visibility:hidden">${word}</span>`, `<div style="display:none"><span style="display:block">${word}</span></div>`, `<div style="height:0;overflow:hidden">${word}</div>`,
        `<!-- ${word} -->`, `<iframe srcdoc="${word}"></iframe>`, `<object>${word}</object>`, `<canvas>${word}</canvas>`, `<video>${word}</video>`, `<svg width="0" height="0"><text>${word}</text></svg>`, `<details><summary>More</summary><p>${word}</p></details>`, `<details><summary>More</summary>${word}</details>`, `<details><summary>More</summary><details open><summary>Inner</summary>${word}</details></details>`,
      ].join("\n");
    const around = (inner: string) =>
      `<h1>Heading ${inner}</h1>
       <p>Before ${inner} <span data-testid="value">shown</span> ${inner}</p>
       <table><thead><tr><th>Item ${inner}</th><th>Amount ${inner}</th></tr></thead><tbody><tr><td>Row ${inner}</td><td data-testid="cell">words ${inner}</td></tr></tbody></table>
       <dl><dt>Term ${inner}</dt><dd data-testid="described">words ${inner}</dd></dl>
       <label for="field">Label ${inner}</label><input id="field">
       <label>Wrapped ${inner}<input data-testid="wrapped"></label>
       <span id="named">Named ${inner}</span><button aria-labelledby="named">x</button>
       <button data-testid="press">Press ${inner}</button>
       <a href="/elsewhere" data-testid="follow">Follow ${inner}</a>
       <div data-testid="container">Container ${inner}</div>
       <div role="textbox" data-testid="editable" aria-label="Editable">${inner}</div>`;
    const standin = await app({ "/seeded": html(around(places(marker)), "Seeded"), "/drawn": html(around(`<span>${marker}</span>`), "Drawn"), "/in-a-field": html(`<div role="textbox" data-testid="editable" aria-label="Editable"><span>${marker}</span></div><div contenteditable data-testid="typed-into" aria-label="Typed into"><b>${marker}</b></div><label for="valued">Valued</label><input id="valued" value="${marker}"><input type="password" data-testid="word" aria-label="Word" value="${marker}"><textarea data-testid="area" aria-label="Area">${marker}</textarea>`) });
    try {
      const inventory = (await take(standin, ["/seeded", "/drawn", "/in-a-field"])) as PageInventory;
      const [seeded, drawn, inField] = inventory.pages;
      assert.equal(seeded!.notTaken, undefined);
      assert.ok(seeded!.elements.length >= 8, "the page is listed");
      assert.ok(!JSON.stringify(seeded).includes(marker), "the marker is in the inventory");
      for (const element of seeded!.elements) assert.doesNotMatch(element.nearbyText, /zq/);
      // The words beside the marker, which are drawn, are there: nothing was kept out by leaving the page out.
      const said = seeded!.elements.map((element) => element.nearbyText).join(" | ");
      for (const shown of ["Heading", "Row", "Amount", "Term", "Press", "Follow", "Container"]) assert.ok(said.includes(shown), shown);
      // And the same word, drawn, is taken: the rule is about where a text stands, not about the word.
      assert.equal(drawn!.notTaken, undefined);
      assert.ok(drawn!.elements.filter((element) => element.nearbyText.includes(marker)).length >= 6);
      // But never from inside a field, drawn or not.
      assert.deepEqual(inField!.elements.map(locatorOf).sort(), ["testid:area", "testid:editable", "testid:typed-into", "testid:word", "textbox:Valued"]);
      assert.equal(inField!.elements.find((element) => locatorOf(element) === "testid:editable")!.nearbyText, "Editable");
      assert.ok(!JSON.stringify(inField).includes(marker));
    } finally {
      await close(standin.server);
    }
  });

  test("an element whose name would come from what a field holds or from hidden text is left out and counted, and so is one named by a token or at length", async () => {
    const standin = await app({
      "/names": html(
        `<button><span style="display:none">zqhiddenname</span>Shown name</button>
         <button><span style="position:absolute;width:1px;height:1px;overflow:hidden">zqreadername</span>Other name</button>
         <span id="unseen" hidden>zqlabelname</span><button aria-labelledby="unseen">x</button>
         <label for="area">Area</label><textarea id="area">zqheld</textarea>
         <div role="textbox">zqtypedname</div>
         <button>Plain name</button>
         <span data-testid="eyJhbGciOiJIUzIxxxxxxxxxxx">token id</span>
         <span data-testid="ghp_abcdEFGHijklMNOPqrstUVWX">token id</span>
         <span data-testid="${"long-".repeat(13)}id">long id</span>
         <button aria-label="Use key AbCdEfGhIjKlMnOpQrStUvWx">y</button>
         <span data-testid="short-id">short id</span>`,
      ),
    });
    try {
      const inventory = (await take(standin, ["/names"])) as PageInventory;
      const [page] = inventory.pages;
      assert.equal(page!.notTaken, undefined);
      const listed = page!.elements.map(locatorOf).sort();
      // No listed name holds a word that is not drawn, and no token is a locator.
      assert.doesNotMatch(everything(inventory), /zq|eyJ|ghp_|AbCdEf|long-long/);
      for (const name of ["button:Plain name", "testid:short-id", "textbox:Area"]) assert.ok(listed.includes(name), `${name} of ${listed.join(", ")}`);
      // Counted, not passed over in silence: the button named from hidden text by a label, the field with the
      // role of one and no name that is drawn, the three test ids and the button named by a token.
      assert.ok(page!.skippedUnaddressable >= 6, String(page!.skippedUnaddressable));
      assert.equal(page!.skippedWithDigits, 0);
    } finally {
      await close(standin.server);
    }
  });

  test("what an author wrote on an element to name it is taken only of an element that is drawn, and a placeholder only while it is shown", async () => {
    const standin = await app({
      "/designed": html(`<p>zqdesigned words</p><button aria-label="zqdesignedlabel">x</button><span data-testid="value">42</span><script>document.designMode = "on"</script>`),
      "/written": html(
        `<button style="opacity:0" aria-label="zqfaded">a</button>
         <button style="position:absolute;left:-9999px;top:0" aria-label="zqaway">b</button>
         <input type="submit" style="visibility:hidden" value="zqunseen">
         <div style="opacity:0"><input type="submit" value="zqinfaded"></div>
         <input type="image" style="display:none" alt="zqpicture">
         <details><summary>More</summary><button aria-label="zqfolded">c</button></details>
         <label for="filled">Filled</label><input id="filled" placeholder="zqplaceheld" value="typed">
         <div data-testid="titled" title="zqtitle">Titled</div>
         <p>Shown <span data-testid="spanned" aria-label="zqspan" style="opacity:0">x</span></p>
         <input type="submit" value="Send now">
         <label for="empty">Empty</label><input id="empty" placeholder="Your town">
         <button aria-label="Close panel">x</button>
         <input type="password" role="button" value="zqrolepassword" data-testid="rolepassword">
         <input role="button" value="zqroletext" aria-label="Pay">
         <input type="number" role="button" value="zqrolenumber" data-testid="rolenumber">
         <button aria-hidden="true" aria-label="zqariahidden">z</button>
         <style>#see::placeholder { color: transparent }</style><label for="see">Unseen hint</label><input id="see" placeholder="zqclearplaceholder">
         <div data-testid="sronly"><template shadowrootmode="open"><div style="position:absolute;width:1px;height:1px;overflow:hidden"><slot></slot></div><p>s</p></template><span>zqslotreader</span><button aria-label="zqslotlabel">q</button></div>
         <div data-testid="slotclip"><template shadowrootmode="open"><div style="clip-path:inset(50%)"><slot></slot></div></template><span>zqslotclip</span></div>
         <section><h2>Keys</h2><x-fold><template shadowrootmode="open"><details><summary>Show</summary><slot></slot></details></template>zqslotfolded</x-fold><button>Copy key</button></section>
         <div data-testid="slotshown"><template shadowrootmode="open"><div><slot></slot></div></template><span>Slotted and shown</span></div>
         <input type="image" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="zqimagealt" value="zqimagevalue" width="20" height="20"><input type="image" alt="zqnoimagealt" width="20" height="20">
         <style>#filled-in::placeholder { -webkit-text-fill-color: transparent } #tiny::placeholder { font-size: 0 }</style>
         <label for="filled-in">Fill hint</label><input id="filled-in" placeholder="zqfillplaceholder">
         <label for="tiny">Tiny hint</label><input id="tiny" placeholder="zqtinyplaceholder">
         <div data-testid="holds-editable"><div contenteditable>42</div></div>
         <div data-testid="holds-textbox"><span role="textbox">42</span></div>
         <div data-testid="holds-select"><select><option>$12.50</option></select></div>
         <div data-testid="holds-nothing">42</div>`,
      ),
    });
    try {
      const designed = (await take(standin, ["/designed"])) as PageInventory;
      assert.equal(designed.pages[0]!.notTaken, undefined);
      assert.doesNotMatch(everything(designed), /zq/);
      // A page made editable from end to end is a field: not even whether its text is a number is told.
      assert.ok(designed.pages[0]!.elements.every((element) => element.kind !== "number"));
      const inventory = (await take(standin, ["/written"])) as PageInventory;
      const [page] = inventory.pages;
      assert.equal(page!.notTaken, undefined);
      assert.doesNotMatch(everything(inventory), /zq/);
      // The same attributes of elements that are drawn are taken: the rule is about the element, not the attribute.
      const listed = page!.elements.map(locatorOf);
      for (const name of ["button:Send now", "button:Close panel"]) assert.ok(listed.includes(name), `${name} of ${listed.join(", ")}`);
      assert.ok(page!.elements.some((element) => element.nearbyText.includes("Your town")), "a shown placeholder is taken");
      // An input that states the role of a button is a field unless its type is a button's: nothing it holds is taken.
      assert.equal(page!.elements.find((element) => locatorOf(element) === "testid:rolepassword")?.kind, "field");
      // Text placed into a shadow tree is judged by where the tree draws it, and is taken where that is drawn.
      assert.ok(page!.elements.some((element) => element.nearbyText.includes("Slotted and shown")), "slotted text that is drawn is taken");
      // What a field inside an element holds does not make the element a number or an amount: its text is not read.
      const kinds = Object.fromEntries(page!.elements.map((element) => [locatorOf(element), element.kind]));
      assert.deepEqual([kinds["testid:holds-editable"], kinds["testid:holds-textbox"], kinds["testid:holds-select"], kinds["testid:holds-nothing"]], ["text", "text", "text", "number"]);
    } finally {
      await close(standin.server);
    }
  });

  // ---- the element that is described is the one that is found --------------------------

  test("a locator that finds one element is listed for that element and for no other that bears the same word", async () => {
    const standin = await app({
      // The first element bears, in an attribute that is no test id, the word the second has as its test id.
      "/elsewhere": html(`<button data-kind="save" aria-label="Keep">k</button><p>Total <span data-testid="save">${SHOWN.balance}</span></p>`),
    });
    try {
      const inventory = (await take(standin, ["/elsewhere"])) as PageInventory;
      assert.deepEqual(inventory.pages[0]!.elements.map((element) => [locatorOf(element), element.kind]), [["button:Keep", "button"], ["testid:save", "number"]]);
    } finally {
      await close(standin.server);
    }
  });

  test("a page is looked at no further than the limit on elements looked at, and says it was cut", async () => {
    const standin = await app({ "/long": html(`<p data-testid="first">start</p>${"<i>x</i>".repeat(INVENTORY_LIMITS.visited + 2_000)}<p data-testid="last">end</p>`) });
    try {
      const inventory = (await take(standin, ["/long"])) as PageInventory;
      const [page] = inventory.pages;
      assert.equal(page!.notTaken, undefined);
      assert.deepEqual([page!.elements.map(locatorOf), page!.truncated], [["testid:first"], true]);
    } finally {
      await close(standin.server);
    }
  });

  // ---- what a page does while it is looked at, and as it is left --------------------------

  /** A page that takes long to list: every question of the finder is slow on it. */
  const slow = `${Array.from({ length: 8_000 }, (_, index) => `<button>${index % 2 === 0 ? "Even" : "Odd"}</button>`).join("")}${Array.from({ length: 300 }, (_, index) => `<button>B ${"abcdefghij"[index % 10]}${"abcdefghij"[Math.floor(index / 10) % 10]}${"abcdefghij"[Math.floor(index / 100)]}</button>`).join("")}`;

  test("a page that goes elsewhere, or sends a write, while it is being listed gives nothing", async () => {
    const standin = await app({
      "/moves": html(`<p data-testid="shown">words</p>${slow}<script>setTimeout(() => history.pushState({}, "", "/moved"), 4000)</script>`),
      "/writes-late": html(`<p data-testid="shown">words</p>${slow}<script>setTimeout(() => fetch("/changed", { method: "POST" }), 4000)</script>`),
      "/plain": html(`<p data-testid="plain">words</p>`),
    });
    try {
      const inventory = (await take(standin, ["/moves", "/writes-late", "/plain"])) as PageInventory;
      assert.deepEqual(inventory.pages.map((page) => [page.path, page.notTaken, page.elements.length]), [
        ["/moves", "address-not-bound", 0],
        ["/writes-late", "uncounted-write", 0],
        ["/plain", undefined, 1],
      ]);
      assert.deepEqual(standin.requests.filter((request) => !request.startsWith("GET ")), []);
      assert.deepEqual(leftBehind(), []);
    } finally {
      await close(standin.server);
    }
  });

  test("a page sent on to another host, one that opens a window, shows a dialog, starts a download, a worker, or writes as it is left: nothing but plain reads reaches the application, and nothing reaches another host", async () => {
    const elsewhere = await app({ "/landed": html("x") });
    const otherOrigin = elsewhere.baseUrl.replace("localhost", "127.0.0.1");
    const standin = await app({
      "/sent-elsewhere": (_request, response) => void response.writeHead(302, { location: `${otherOrigin}/landed` }).end(),
      "/part-sent-elsewhere": html(`<p data-testid="shown">words</p><img src="/picture">`),
      "/picture": (_request, response) => void response.writeHead(302, { location: `${otherOrigin}/landed` }).end(),
      "/window": html(`<p data-testid="shown">words</p><script>window.open("/plain")</script>`),
      "/dialog": html(`<p data-testid="shown">words</p><script>alert("one"); setTimeout(() => confirm("two"), 50)</script>`),
      "/download": html(`<p data-testid="shown">words</p><a id="d" href="/file" download>get</a><script>document.getElementById("d").click()</script>`),
      "/file": (_request, response) => void response.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment" }).end("data"),
      "/worker": html(`<p data-testid="shown">words</p><script>new Worker("/worker.js")</script>`),
      "/worker.js": (_request, response) => void response.writeHead(200, { "content-type": "text/javascript" }).end(`fetch("/changed", { method: "POST" })`),
      "/left": html(`<p data-testid="shown">words</p><script>addEventListener("pagehide", () => { navigator.sendBeacon("/changed", "x"); fetch("/changed", { method: "POST", keepalive: true }); })</script>`),
      "/plain": html(`<p data-testid="plain">words</p>`),
      "/last": html(`<p data-testid="plain">words</p>`),
    });
    try {
      const inventory = (await take(standin, ["/sent-elsewhere", "/part-sent-elsewhere", "/window", "/dialog", "/download", "/worker", "/left", "/plain", "/last"])) as PageInventory;
      const pages = Object.fromEntries(inventory.pages.map((page) => [page.path, page]));
      // Sent on to another host, the page itself or a part of it: the runner's own reason, and nothing taken.
      for (const path of ["/sent-elsewhere", "/part-sent-elsewhere"]) assert.deepEqual([pages[path]!.notTaken, pages[path]!.elements.length], ["redirect-to-other-host", 0], path);
      // A window it opens and a dialog it shows change nothing that is taken: both are the page's own, and are closed with it.
      for (const path of ["/window", "/dialog"]) assert.deepEqual([pages[path]!.notTaken, pages[path]!.elements.map(locatorOf)], [undefined, ["testid:shown"]], path);
      // A download, a write from a worker: nothing taken.
      assert.ok(pages["/download"]!.notTaken !== undefined && pages["/download"]!.elements.length === 0);
      assert.deepEqual([pages["/worker"]!.notTaken, pages["/worker"]!.elements.length], ["uncounted-write", 0]);
      // A write as the page is left is not sent on. It is counted against that page or, if it comes late, against
      // the one after: one of the two gives nothing. (The last page is counted with the browser ended.)
      assert.ok(pages["/left"]!.notTaken !== undefined || pages["/plain"]!.notTaken !== undefined, "a write as a page was left went uncounted");
      assert.equal(pages["/last"]!.notTaken, undefined);
      // The application heard plain reads and nothing else; the other host heard nothing at all.
      assert.deepEqual(standin.requests.filter((request) => !request.startsWith("GET ")), []);
      assert.ok(!standin.requests.some((request) => request.includes("/changed")));
      assert.deepEqual(elsewhere.requests, []);
      assert.deepEqual(leftBehind(), []);
    } finally {
      await close(standin.server);
      await close(elsewhere.server);
    }
  });

  test("a form or a document that answers for the engine's questions with its own elements stops nothing: what can be placed is listed, what cannot is left out and said to be", async () => {
    const standin = await app({
      "/named": html(
        `<form><input name="parentNode"><input name="parentElement"><input name="closest"><input name="matches"><input name="attributes"><input name="localName"><input name="children"><input name="querySelectorAll"><input name="getBoundingClientRect"><input name="previousSibling"><input name="nodeType"><input name="id"><button>In the form</button></form>
         <img name="title" alt=""><img name="getElementById" alt=""><img name="querySelectorAll" alt=""><img name="createTreeWalker" alt=""><img name="createRange" alt=""><img name="documentElement" alt=""><img name="body" alt="">
         <form data-testid="asked-itself"><input name="closest"><input name="matches"><input name="attributes"><input name="localName"><input name="firstElementChild"><input name="previousSibling"><input name="children">Form words</form>
         <form id="second"><input name="labels"><label>Wrapped <input data-testid="in-second"></label></form>
         <h2>Outside</h2><p data-testid="outside">words</p><button>Outside button</button>`,
        "Named",
      ),
      // Two names stop the finder itself, which is the browser library's and asks an element for them by its own
      // properties. A check on such a page ends the same way. The page gives nothing, and says so; the next is taken.
      "/named-for-the-finder": html(`<form><input name="getAttribute"><input name="hasAttribute"><button>In the form</button></form><p data-testid="outside">words</p>`),
      "/plain": html(`<p data-testid="plain">words</p>`),
    });
    try {
      const inventory = (await take(standin, ["/named", "/named-for-the-finder", "/plain"])) as PageInventory;
      const [named, forFinder, plain] = inventory.pages;
      assert.deepEqual([forFinder!.notTaken, forFinder!.elements.length], ["engine-error", 0]);
      assert.equal(named!.notTaken, undefined);
      assert.equal(named!.title, "Named");
      const listed = named!.elements.map(locatorOf);
      for (const name of ["testid:outside", "button:Outside button", "testid:in-second", "testid:asked-itself"]) assert.ok(listed.includes(name), `${name} of ${listed.join(", ")}`);
      // What stands in the form whose way up never arrives has no place that can be told: it is not listed, and the page says it was cut.
      assert.ok(!listed.includes("button:In the form"));
      assert.equal(named!.truncated, true);
      assert.equal(plain!.notTaken, undefined);
    } finally {
      await close(standin.server);
    }
  });

  test("the whole inventory has a time: a page that keeps the browser busy has what is left of it, and pages after it are not opened and say so", async () => {
    const standin = await app({
      "/plain": html(`<p data-testid="plain">words</p>`),
      "/busy": html(`<p data-testid="shown">words</p><script>addEventListener("load", () => setTimeout(() => { for (;;) {} }, 0))</script>`),
      "/after": html(`<p data-testid="plain">words</p>`),
      "/after-too": html(`<p data-testid="plain">words</p>`),
    });
    try {
      const began = performance.now();
      const inventory = (await take(standin, ["/plain", "/busy", "/after", "/after-too"], { maxSeconds: 12 })) as PageInventory;
      const took = performance.now() - began;
      assert.deepEqual(inventory.pages.map((page) => [page.path, page.notTaken, page.notReached, page.elements.length]), [
        ["/plain", undefined, undefined, 1],
        ["/busy", "time-ran-out", undefined, 0],
        ["/after", "time-ran-out", true, 0],
        ["/after-too", "time-ran-out", true, 0],
      ]);
      // Twelve seconds, the grace a page that does not answer is given, and the ending of the browser.
      assert.ok(took < 12_000 + 5_000 + 15_000, String(took));
      assert.equal(inventory.sha256, pageInventorySha256(inventory));
      // The pages that were not reached were not asked for.
      assert.deepEqual(standin.requests, ["GET /plain", "GET /busy"]);
      assert.deepEqual(leftBehind(), []);
    } finally {
      await close(standin.server);
    }
  });
});

/** The sequence an inventory lists elements in: by what its locator is written as. */
function encoded(element: InventoryPage["elements"][number]): unknown[] {
  return element.locator.by === "testid" ? ["testid", element.locator.value] : ["role", element.locator.role, element.locator.name];
}
