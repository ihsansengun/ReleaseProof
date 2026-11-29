// An investigation, run by hand. Not a test and not part of the product: it uses the browser library alone.
//
// Does a request ever reach a server without the browser library telling of it, when a page is closed while its
// script is sending? Every request has a number of its own; the server's list is held against the library's.
// Every request is held by the library first (a route that lets each one go), as the engine holds them.
//
//   cd packages/agent && npx tsx ../../eval/investigations/unseen-requests/run.mts
//   cd packages/agent && HOW=script-off npx tsx ../../eval/investigations/unseen-requests/run.mts
//
// See README.md beside this file for what it showed and what follows from it.
import http from "node:http";
import { chromium } from "playwright";
const got = new Set<string>();
const server = http.createServer((req, res) => {
  const id = /\/x\/(\d+-\d+)/.exec(req.url ?? "")?.[1];
  if (id) { got.add(id); return void req.socket.destroy(); }
  res.setHeader("content-type", "text/html");
  const round = /round=(\d+)/.exec(req.url ?? "")?.[1] ?? "0";
  res.end(`<p>x</p><script>let n = 0; setInterval(() => { for (let i = 0; i < 3; i++) fetch("/x/${round}-" + (n++)).catch(() => {}); }, 1)</script>`);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
const browser = await chromium.launch();
const told = new Set<string>();
const rounds = Number(process.env.ROUNDS ?? 150);
for (let round = 0; round < rounds; round++) {
  const context = await browser.newContext();
  await context.route("**/*", (route) => route.continue());
  context.on("request", (request) => { const id = /\/x\/(\d+-\d+)/.exec(request.url())?.[1]; if (id) told.add(id); });
  const page = await context.newPage();
  await page.goto(`${base}/?round=${round}`);
  await new Promise((r) => setTimeout(r, 5 + (round % 40)));
  if (process.env.HOW === "script-off") { const s = await context.newCDPSession(page); await s.send("Emulation.setScriptExecutionDisabled", { value: true }).catch(() => {}); }
  await page.close();
  await new Promise((r) => setTimeout(r, 30));
  await context.close();
}
await new Promise((r) => setTimeout(r, 500));
const unseen = [...got].filter((id) => !told.has(id));
console.log(`rounds ${rounds}; reached the server ${got.size}; told of ${told.size}; reached the server and never told of: ${unseen.length}`, unseen.slice(0, 8));
await browser.close(); server.closeAllConnections(); server.close();
