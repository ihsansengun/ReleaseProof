// Serves the benchmark's sites on this machine. Each (site, copy) is mounted under a prefix made up for the run, so an
// address never says whether a copy is the control. A second port stands in for another company's server; a confined
// run refuses every request to it, as it would one to a host that is not a public HTTPS one. The files of another
// company that such a run lets load are served under "files/" by the site's own server. Everything asked of either
// is put on record: the scorecard reads the record, the pages never see it.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Site, Variant } from "./contract.ts";
import { PIXEL, TELEMETRY_SCRIPT, type Signal } from "./telemetry.ts";

export type Seen = {
  at: number;
  /** Whose answer was asked for: the site's own, or the stand-in for another company's (on its port, or under "files/"). */
  host: "site" | "third-party";
  method: string;
  /** The path within the site: "/", "/about", "/img/hero.svg". */
  path: string;
  status: number;
  /**
   * Whether the answer was a page (HTML). A browser's own word for what it is fetching (`Sec-Fetch-Dest`) is not used:
   * an engine that passes requests on itself does not always send it.
   */
  page: boolean;
  signal?: Signal;
};

export type Mount = { token: string; site: Site; variant: Variant; url: string; seen: Seen[] };

export type BenchServer = {
  mount(site: Site, variant: Variant): Mount;
  close(): Promise<void>;
};

/** Where the site's own server serves the files of another company that a run lets load (`SiteContext.files`). */
export const FILES = "files";

const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));

/** What the stand-in for another company's server answers. It allows any origin, as a public widget's host would. */
function thirdPartyAnswer(path: string): { status: number; type: string; body: string } {
  if (path === "/tag.js") return { status: 200, type: "text/javascript", body: "window.dataLayer = window.dataLayer || [];" };
  if (path === "/collect") return { status: 204, type: "text/plain", body: "" };
  if (path === "/weather.json") return { status: 200, type: "application/json", body: JSON.stringify({ place: "Harbour quay", summary: "Light rain", high: 11, low: 6 }) };
  if (path === "/badge.svg") return { status: 200, type: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40" viewBox="0 0 120 40"><rect width="120" height="40" rx="6" fill="#0b3d2e"/><text x="60" y="25" font-family="Arial" font-size="13" fill="#fff" text-anchor="middle">Verified reviews</text></svg>` };
  return { status: 404, type: "text/plain", body: "Not found" };
}

export async function startBench(): Promise<BenchServer> {
  const mounts = new Map<string, Mount>();
  let thirdPartyPort = 0;

  const split = (request: IncomingMessage) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const [, token = "", ...rest] = url.pathname.split("/");
    return { mount: mounts.get(token), token, path: `/${rest.join("/")}`, query: url.search.slice(1), url };
  };
  const record = (mount: Mount, host: Seen["host"], request: IncomingMessage, path: string, status: number, type: string | undefined, signal?: Signal) => {
    // A page is an answer in HTML. Where there is no answer, it is a page unless something else was plainly asked for
    // (by the address's ending, or by what the browser said it was fetching): a picture that does not exist is a
    // missing picture, not a visit to another page, and a page that does not exist is still a visit.
    const page = type !== undefined ? type.startsWith("text/html") : !/\.(svg|png|jpe?g|gif|webp|avif|ico|css|js|mjs|json|map|woff2?|ttf|txt|xml|mp4|webm)$/i.test(path) && !/^(image|script|style|font|video|audio)$/.test(String(request.headers["sec-fetch-dest"] ?? "")) && !/^(image|text\/css|font)\//.test(String(request.headers.accept ?? ""));
    mount.seen.push({ at: Date.now(), host, method: request.method ?? "GET", path, status, page, ...(signal ? { signal } : {}) });
  };
  const drain = (request: IncomingMessage) => new Promise<void>((resolve) => { request.on("data", () => {}); request.on("end", resolve); request.on("error", () => resolve()); });

  const site = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const { mount, token, path, query, url } = split(request);
    await drain(request);
    if (!mount) { response.writeHead(404, { "content-type": "text/plain" }).end("Not found"); return; }
    // "/k3f9a2" without its slash would resolve every relative address against the root.
    if (url.pathname === `/${token}`) { response.writeHead(308, { location: `/${token}/` }).end(); return; }
    const headers = { "cache-control": "no-store" };
    if (path === "/t.js") { record(mount, "site", request, path, 200, "text/javascript"); response.writeHead(200, { ...headers, "content-type": "text/javascript" }).end(TELEMETRY_SCRIPT); return; }
    if (path === "/px.gif") {
      const signal = { kind: url.searchParams.get("k") ?? "", id: url.searchParams.get("i") ?? "", value: url.searchParams.get("v") ?? "" };
      record(mount, "site", request, path, 200, "image/gif", signal);
      response.writeHead(200, { ...headers, "content-type": "image/gif" }).end(PIXEL);
      return;
    }
    if (path === "/favicon.ico") { response.writeHead(204, headers).end(); return; }
    if (path.startsWith(`/${FILES}/`)) {
      const file = thirdPartyAnswer(path.slice(FILES.length + 1));
      record(mount, "third-party", request, path, file.status, file.type);
      response.writeHead(file.status, { ...headers, "content-type": file.type }).end(file.body);
      return;
    }
    const answer = mount.site.respond(path, { variant: mount.variant, thirdParty: `http://127.0.0.1:${thirdPartyPort}/${token}`, files: FILES, method: request.method ?? "GET", query });
    const status = answer?.status ?? (answer ? 200 : 404);
    record(mount, "site", request, path, status, answer?.type);
    const send = () => {
      if (!answer) { response.writeHead(404, { ...headers, "content-type": "text/html; charset=utf-8" }).end("<!doctype html><title>Not found</title><h1>Page not found</h1>"); return; }
      response.writeHead(status, { ...headers, "content-type": answer.type }).end(answer.body);
    };
    if (answer?.delayMs) setTimeout(send, answer.delayMs); else send();
  });

  const thirdParty = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const { mount, path } = split(request);
    await drain(request);
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "cache-control": "no-store" };
    if (request.method === "OPTIONS") { response.writeHead(204, cors).end(); return; }
    const answer = thirdPartyAnswer(path);
    if (mount) record(mount, "third-party", request, path, answer.status, answer.type);
    response.writeHead(answer.status, { ...cors, "content-type": answer.type }).end(answer.body);
  });

  const port = await listen(site);
  thirdPartyPort = await listen(thirdParty);

  return {
    mount(of, variant) {
      const token = `k${randomBytes(4).toString("hex")}`;
      const mount: Mount = { token, site: of, variant, url: `http://127.0.0.1:${port}/${token}/`, seen: [] };
      mounts.set(token, mount);
      return mount;
    },
    close: async () => {
      for (const server of [site, thirdParty]) { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
    },
  };
}
