// The page inventory against pages: stand-in applications made here, on this machine, looked at in the browser
// approved checks are carried out in, which can reach nothing but the target. No model, and nothing leaves this
// machine.
//
// Whether such a browser can be had depends on the machine. Where it can, these tests take inventories in it.
// Where it cannot, they show that the inventory is a refusal and that nothing was asked of the application.
// (Asked of the inventory itself, once, below: this file starts no browser of its own.)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
          "textbox:Postcode": "field",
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
      // name with a digit in them; a field no locator of the two kinds finds.
      assert.deepEqual([page!.skippedAmbiguous, page!.skippedWithDigits, page!.skippedUnaddressable, page!.truncated, page!.otherHostBlocked], [4, 2, 1, false, false]);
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
      const written = JSON.parse(readFileSync(out, "utf8")) as PageInventory;
      assert.equal(written.sha256, pageInventorySha256(written));
      assert.equal(written.pages[0]!.elements.length, 15);
      // What it prints is exactly this, and nothing else: fixed words, counts, the hash the file itself carries,
      // and where the file was written. Held whole, so that nothing of a page and no path of the target can be
      // in it. (Not held by looking for the page's values in it: the hash and the file's place are of chance
      // letters and digits, and a short value can be in them by chance.)
      assert.equal(
        done.printed,
        ["A target on this machine is allowed for this inventory. This is for trials here only.", "Inventory of 1 page, taken with no model. It is not evidence and establishes nothing.", "  page 1  15 listed", `sha256 ${written.sha256}`, `Written to ${out}.`, ""].join("\n"),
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
});

/** The sequence an inventory lists elements in: by what its locator is written as. */
function encoded(element: InventoryPage["elements"][number]): unknown[] {
  return element.locator.by === "testid" ? ["testid", element.locator.value] : ["role", element.locator.role, element.locator.name];
}
