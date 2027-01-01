// What `inspect` measures of the pictures a page did load (`agent/pictures.ts`): their shape, their weight and whether
// they have a description. For each, a small made-up page where it is to speak and one much like it where it is to stay
// silent, for a false alarm sends the agent after nothing. A scripted model, and pages served from this machine.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import type Anthropic from "@anthropic-ai/sdk";
import { chromium } from "playwright";
import type { BriefDraft } from "../src/agent/brief.ts";
import { MEMBERS } from "../src/agent/browser.ts";
import { runAgent } from "../src/agent/core.ts";
import { MOST_OF_PICTURES, picturesWords, type Pictures } from "../src/agent/pictures.ts";
import { inspect, watch, weighPictures } from "../src/agent/probes.ts";
import { Budget, DEFAULT_LIMITS, DEFAULT_PRICES } from "../src/budget.ts";
import type { Driver, TaskJob, Turn } from "../src/drivers/driver.ts";
import { manifestPolicy, openSession } from "../src/execute/run.ts";
import type { Session } from "../src/execute/tools.ts";
import { Manifest } from "../src/schema.ts";

type Block = Record<string, unknown>;
let ids = 0;
const use = (name: string, input: unknown = {}): Block => ({ type: "tool_use", id: `tp_${++ids}`, name, input, ...((MEMBERS as readonly string[]).includes(name) ? { toolset_name: "browser" } : {}) });
const wait = (duration: number) => use("wait", { duration });
const textsIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap(textsIn) : value && typeof value === "object" ? [...((value as Block).type === "text" ? [String((value as Block).text)] : []), ...textsIn((value as Block).content)] : [];
const wordsOf = (turn: Turn): string => textsIn(turn.messages.at(-1)!.content).join("\n");
type Line = (turn: Turn) => Block[] | Promise<Block[]>;

class Scripted implements Driver {
  readonly label = "scripted";
  readonly live = true;
  constructor(private readonly script: Line[], private readonly kind: "desktop" | "phone" = "desktop") {}
  async task<T>(job: TaskJob<T>): Promise<T> {
    const brief: BriefDraft = { summary: "Look at the page", checks: [{ text: "Report any problem.", kind: "report" }], stayOnStartPage: false, noFormSubmission: false, noLookups: false, devices: this.kind === "phone" ? [{ kind: "phone", width: null, height: null, model: null }] : [], cookies: [], cleanEach: false, otherLimits: [], wantsScreenshots: false, unclear: [] };
    return job.schema.parse(brief);
  }
  async session(): Promise<undefined> { throw new Error("no"); }
  async converse(turn: Turn): Promise<Anthropic.Beta.BetaMessage> {
    const content = (await this.script.shift()?.(turn)) ?? [{ type: "text", text: "Nothing more to do." }];
    return { id: "msg", type: "message", role: "assistant", model: "scripted", content, stop_reason: content.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 2_000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Beta.BetaMessage;
  }
  async close(): Promise<void> {}
}

/** A picture file of one colour and this shape, with as many bytes after its end as are asked for: a browser draws it all the same. */
function png(width: number, height: number, more = 0): Buffer {
  const chunk = (kind: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(kind, "latin1"), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 90)]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk("IEND", Buffer.alloc(0)), randomBytes(more)]);
}

/** What the page's password field holds, in words the page shows as well. */
const KEPT = "Quartz-Lantern-7741-Meadow";
/** And one with a sign in it that begins the place in an address. */
const PLACED = "Quartz#Lantern-7741-Meadow";
/** Characters that nobody sees, as many as nearly fill what is read of a text: what follows them is cut in two there, and stands at the start of what is left once they are gone. */
const UNSEEN = "\u200b".repeat(1_985);
/** An address that would be cut in the middle of `KEPT` where it was cut at 2,000 characters. */
const far = (file: string, by: "?" | "/" = "?"): string => {
  const [start, end] = by === "?" ? [`${file}?pad=`, "&q="] : [`${file}/`, "-"];
  return `${start}${"p".repeat(2_000 - "http://127.0.0.1:65535".length - start.length - end.length - 15)}${end}${KEPT}`;
};
const html = (body: string) => `<!doctype html><html><head><title>Made up</title><meta name="viewport" content="width=device-width"><style>body{margin:0;font:16px/1.4 Arial,sans-serif;color:#111}</style></head><body><h1 style="margin:0;height:60px">Kettles and pans</h1>${body}</body></html>`;

/** A button, and what the page does as it is pressed (`NEXT_ONE`). */
const NEXT = (does: string) => `<button style="position:absolute;left:20px;top:700px;width:100px;height:40px">Next</button><script>document.querySelector("button").onclick = () => { ${does}; };</script>`;
const NEXT_ONE = use("left_click", { target: { type: "coordinate", x: 70, y: 720 } });
/** What the page does by itself once it has been open for three seconds. */
const LATER = (does: string) => `<script>setTimeout(() => { ${does}; }, 3_000);</script>`;

// Every picture here is 400 by 200 but for those named otherwise (see the server below).
/** A page whose forms hold all there is on it, with fields of these names that nobody sees: what is asked of a form by such a name is answered with the field, or with all of them where there are more. */
const formsWith = (names: readonly string[]) => {
  const [unseen, at] = [names.map((name) => `<input type="hidden" name="${name}">`).join(""), (top: number, left = 10) => `position:absolute;left:${left}px;top:${top}px;margin:0`];
  return html(`<form style="position:relative;height:400px;overflow:auto;padding-left:8px">${unseen}<h2 style="margin:0;height:30px">Offers</h2><ul style="height:0;margin:0"></ul>
    <p style="${at(40)}">Sorry, that pan could not be found.</p><p style="${at(44)}">Words over those words.</p>
    <img src="/wide.png" alt="A squeezed pan" style="${at(80)};width:200px;height:200px"><button type="button" style="${at(300)};width:200px;height:40px" onclick="this.textContent = 'Pressed'">Press</button><div style="height:1500px"></div></form>
    <div style="width:120px;border:1px solid;white-space:nowrap"><form style="display:inline">${unseen}A line that runs far out of its box</form><form style="margin:0">${unseen}Another that runs far out of its box</form></div>
    <form role="region" style="margin:0;padding-bottom:60px" onclick="this.style.background = '#def'" onsubmit="event.preventDefault()">${unseen}<h3 style="margin:0;height:30px;width:1500px">Wide</h3></form>
    <form onsubmit="event.preventDefault()">${unseen.replaceAll('type="hidden"', 'aria-label="Any" style="position:absolute;width:1px;height:1px;border:0;padding:0"')}<button style="display:block;width:200px;height:40px">Send</button><div role="dialog" aria-label="Cookies" style="width:300px"><p style="margin:0;height:24px">We use cookies on this site.</p><button type="button" style="width:120px;height:30px">Accept all</button></div></form>`);
};

const NAMES = ["parentElement", "assignedSlot", "getRootNode", "nodeType"];
const PAGES: Record<string, string> = {
  // The same page, with fields of ordinary names and with fields named as the browser names what an element stands in.
  "/forms/usual": formsWith(["town", "street", "house", "floor"]),
  "/forms/named": formsWith(NAMES),
  "/forms/twice": formsWith([...NAMES, ...NAMES]),
  "/off": html(`<section><h2>Offers</h2>
    <img src="/wide.png?a" alt="A squeezed pan" style="width:200px;height:200px"><img src="/wide.png?t" alt="A pan a fifth too high" style="width:200px;height:125px">
    <img src="/heavy.png" alt="A heavy pan" width="200" height="100">
    <img srcset="/wide.png?s 400w, /heavy.png?s 1200w" sizes="600px" alt="One of two sizes" style="width:200px;height:100px">
    <img src="/wide.png?b" width="200" height="100">
    <img src="/wide.png?c" alt="copper-pan-large.png" width="200" height="100">
    <svg role="img" width="60" height="60"><circle cx="30" cy="30" r="20"/></svg></section>`),
  "/well": html(`<section><h2>Offers</h2>
    <img src="/wide.png?a" alt="A pan cut to its frame" style="width:200px;height:200px;object-fit:cover"><img src="/wide.png?o" alt="A pan with room left in its frame" style="width:200px;height:200px;object-fit:contain">
    <img src="/wide.png?d" alt="A pan that is a pixel off" style="width:200px;height:101px"><img src="/wide.png?r" alt="A small pan that is a few pixels off" style="width:60px;height:26px">
    <img src="/wide.png?p" alt="A pan with room around it" style="width:240px;height:140px;padding:20px;box-sizing:border-box"><img src="/wide.png?q" alt="A framed pan" style="width:240px;height:140px;border:20px solid #ccc;box-sizing:border-box">
    <img src="/heavy.png" alt="A heavy pan, small here" width="60" height="30"><img src="/heavy.png" alt="The same, large" width="1200" height="600">
    <img src="/wide.png?b" alt="" width="200" height="100"><img src="/wide.png?e" role="presentation" width="200" height="100"><img src="/wide.png?f" aria-label="A steel pan" width="200" height="100">
    <img src="/kettle.png" alt="kettle" width="200" height="100">
    <svg role="img" aria-label="A star" width="60" height="60"><circle cx="30" cy="30" r="20"/></svg><svg role="img" width="60" height="60"><title>A moon</title><circle cx="30" cy="30" r="20"/></svg></section>`),
  // Too small to be more than icons: out of shape, and with nothing said of them.
  "/icons": html(`<img src="/small.png?1" alt="Basket" style="width:24px;height:24px"><img src="/small.png?2" style="width:48px;height:20px"><svg role="img" width="20" height="20"><circle cx="10" cy="10" r="8"/></svg><img src="/small.png?3" alt="Pan" width="80" height="40">`),
  // What is no photo is not weighed as one, nor held to its shape where it has none; and what was not judged is said.
  "/apart": html(`<section style="background:url(/heavy.png?ground);height:60px"><h2>Offers</h2></section>
    <img src="/moving.gif" alt="A pan that turns" width="200" height="100"><img src="/moving.webp" alt="A pan that may turn" width="200" height="100"><img src="/lines.svg" alt="A drawing" style="width:200px;height:60px"><img src="/drawn#star" alt="A drawing by another name" style="width:200px;height:60px">
    <img src="data:image/png;base64,${png(400, 200, 1_000).toString("base64")}" alt="In the page itself" width="200" height="100"><img src="/missing.png" alt="Not there" width="200" height="100">
    <img src="/gone.svg" alt="A drawing sent with an error" style="width:200px;height:60px"><img src="/gone.png" alt="A pan sent with an error" width="200" height="100">`),
  "/lines": html(`<img src="/lines.svg" alt="A drawing" width="60" height="60">`),
  "/none": html(`<p>Words alone.</p><img src="/wide.png" alt="" width="1" height="1">`),
  // Stretched on purpose, and small ones until the picture comes; and one a little too small that is only squeezed.
  "/stand-ins": html(`<img src="/wide.png?1" alt="" style="width:600px;height:60px"><img src="/wide.png?2" role="presentation" style="width:600px;height:60px"><img src="/wide.png?3" alt="Soon a pan" style="width:300px;height:300px;filter:blur(8px)"><img src="/small.png" alt="Soon a kettle" style="width:400px;height:300px">
    <img src="/line.png" alt="A line" style="width:600px;height:12px">`),
  "/squeezed-small": html(`<img src="/wide.png?1" alt="" style="width:600px;height:60px"><img src="/small.png?2" alt="A squeezed kettle" style="width:120px;height:120px">`),
  // Offered in several sizes, and squeezed: the browser tells its size as it is meant to be drawn, not the file's. One has a width written beside it that is not its own; of one the browser's size is too small to tell a shape by.
  "/squeezed-set": html(`<img srcset="/wide.png?z 400w" sizes="100px" alt="A squeezed pan" style="width:200px;height:200px">
    <picture><source srcset="/wide.png?y 2x"><img src="/wide.png?x" alt="A squeezed pot" style="width:200px;height:200px"></picture>
    <img srcset="/heavy.png?w 4000w" sizes="600px" alt="With a wrong width" style="width:200px;height:100px"><img srcset="/wide.png?v 400w" sizes="7px" alt="Of no clear size" style="width:200px;height:100px">`),
  // Nobody sees these, or nobody is told of them.
  "/hidden": html(["display:none", "visibility:hidden", "opacity:0"].map((how) => `<img src="/heavy.png?${how}" style="${how};width:200px;height:200px">`).join("") + `<div aria-hidden="true"><img src="/heavy.png?told" style="width:200px;height:200px"></div>`),
  // Drawn larger by the page than its own size says; as heavy at that size, where it is not; and drawn smaller for now.
  "/larger": html(["zoom:2", "transform:scale(2);transform-origin:0 0", "scale:2;transform-origin:0 0", "width:800px;height:400px", "", "width:800px;height:400px;transform:scale(.5)"].map((how, one) => `<div style="height:420px"><img src="/broad.png?${one}" alt="Kitchen ${one}" style="width:400px;height:200px;${how}"></div>`).join("")),
  // As heavy as each other for the room they take: with room around it, turned, and drawn smaller by what it stands in.
  "/around": html(["padding:48px;border:2px solid #ccc", "transform:rotate(45deg)", "rotate:10deg", ""].map((how, one) => `<div style="height:420px;padding:60px;${one === 3 ? "transform:scale(.5)" : ""}"><img src="/broad.png?${one}" alt="Kitchen ${one}" style="width:400px;height:200px;${how}"></div>`).join("")),
  // A scale that the browser does nothing with, on what stands in a line of text; and one that distance takes back.
  "/larger-not": html(`<div style="height:420px"><a style="transform:scale(3)"><img src="/broad.png?0" alt="Kitchen 0" style="width:400px;height:200px"></a></div><div style="height:420px;perspective:1px;perspective-origin:0 0"><img src="/broad.png?1" alt="Kitchen 1" style="width:400px;height:200px;transform-origin:0 0;transform:translateZ(-1px) scale(2)"></div>`),
  "/larger-squeezed": html(`<img src="/wide.png?a" alt="A squeezed pan" style="width:100px;height:100px;zoom:2"><img src="/wide.png?b" alt="A squeezed pot" style="width:100px;height:100px;scale:2;transform-origin:0 0">`),
  // The lightest first; one too light to be told for its size alone; and moving ones, one known by its address alone.
  "/heavier": html(`<img src="/large.png" alt="Heavy" width="100" height="75"><img src="/heavy.png" alt="Heavier" width="100" height="50"><img src="/light.png" alt="Light" width="10" height="10"><img src="/unsaid.gif" alt="Turns" width="100" height="50">`),
  // A form is asked for its fields by their names, and one of these is named as what reads the page is.
  "/fields": html(`<form style="width:3000px">Wide words<input name="querySelector"></form><img src="/wide.png?a" alt="A squeezed pan" style="width:200px;height:200px">`),
  // The address with a place in it; and one the browser was sent to another address for.
  "/addresses": html(`<img src="/heavy.png?f#one" alt="With a place" width="200" height="100"><img src="/moved.png" alt="Sent on" width="200" height="100">`),
  // Cut to a strip on purpose: it needs the dots of all of it at that size, not of the strip alone. The last is far too heavy all the same.
  "/cut": html(`<img src="/large.png?1" alt="A strip of a kitchen" style="width:800px;height:60px;object-fit:cover"><img src="/large.png?2" alt="A kitchen as large as it comes" style="width:800px;height:60px;object-fit:none"><img src="/large.png?3" alt="A corner of a kitchen" style="width:100px;height:60px;object-fit:cover">`),
  // What names a picture for someone who cannot see it, and what does not.
  "/names": html(`<form><input type="image" src="/wide.png?1" alt="" width="200" height="100"><input type="image" src="/small.png?2" width="40" height="20"><input type="image" src="/wide.png?3" alt="Search" width="200" height="100"><label for="go">Go</label><input id="go" type="image" src="/wide.png?4" alt="" width="200" height="100"></form>
    <img src="/IMG_2041_800x.png" alt="IMG_2041" width="200" height="100"><img src="/wide.png?5" title="DSC-1.jpeg" width="200" height="100"><img src="/IMG_2041_800x.png?2" alt="IMG_2041" aria-label="A copper pan" width="200" height="100"><img src="/wide.png?6" title="A steel pan" width="200" height="100">
    <span id="by">A tin pan</span><img src="/wide.png?7" aria-labelledby="none by" width="200" height="100"><img src="/wide.png?8" aria-label=" " aria-labelledby="none" title="" width="200" height="100"><div role="img" style="width:200px;height:60px;background:#246">Not a name</div>`),
  "/names-too": html(`<b id="says" aria-label="A brass pan"></b><img src="/wide.png?9" aria-labelledby="says" width="200" height="100"><svg role="img" width="60" height="60"><g><title>A part of it</title><circle cx="30" cy="30" r="20"/></g></svg>`),
  // Script and style in what gives a picture, or something too wide, its name.
  "/scripts": html(`<section><h2>Offers<script>window.counted = "words of a script";</script></h2><svg role="img" width="60" height="60"><style>.st0 { fill: #246 }</style><circle class="st0" cx="30" cy="30" r="20"/></svg></section>
    <div style="width:3000px"><script>window.wide = "words of a script";</script><noscript>Words for no script</noscript><b>Wider</b> than the window</div>`),
  // A heading of more pieces than any has, with a script among them: reading it has an end.
  "/pieces": html(`<section><h2><script>window.pieces = 1;</script>${"<i></i>".repeat(5_100)}Offers</h2><img src="/wide.png?a" alt="A squeezed pan" style="width:200px;height:200px"></section>`),
  // Not there yet, or not asked for yet: neither is judged by what is known of it so far.
  // ---- how long they took to come: the slowest last on the page, one of them shown twice, one asked for late, and two that failed
  "/takes": html(`<img src="/wide.png" alt="Quick" width="200" height="100"><img src="/wide.png?after=1500" alt="Not long" width="200" height="100"><img src="/wide.png?after=2800" alt="Slow" width="200" height="100"><img src="/wide.png?after=3400" alt="Slower" width="200" height="100"><img src="/wide.png?after=3400" alt="Slower again" width="200" height="100">
    <img src="/lines.svg?after=4000" alt="Lines" width="100" height="100"><img src="/not-there.png?after=3000" alt="Not there" style="display:block;width:200px;height:100px"><p></p>
    <script>setTimeout(() => { document.querySelector("p").innerHTML = '<img src="/wide.png?late" alt="Asked for late" width="200" height="100"><img src="/wide.png?late&after=4600#part" alt="Slowest" width="200" height="100">'; }, 3000)</script>`),
  // More requests than the browser keeps a record of, and the slow one is the last to end.
  "/over-full": html(`<img src="/wide.png?after=4000" alt="Slow" width="200" height="100">${Array.from({ length: 260 }, (_, at) => `<img src="/wide.png?${at}" alt="Quick" width="20" height="10">`).join("")}`),
  "/written": html(`<img src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='90' height='90'><rect width='90' height='90'/></svg>" alt="A square" width="90" height="90">`),
  "/forgets": html(`<img src="/wide.png?after=2800" alt="A pan" width="200" height="100"><script>addEventListener("load", () => setTimeout(() => performance.clearResourceTimings(), 300))</script>`),
  "/forgets-some": html(`<img src="/wide.png?after=2800" alt="A pan" width="200" height="100"><script>addEventListener("load", () => setTimeout(() => { performance.clearResourceTimings(); document.body.append(Object.assign(new Image(200, 100), { src: "/wide.png?other", alt: "Another" })); }, 300))</script>`),
  "/again": html(`<img src="/again.png" alt="A pan" width="200" height="100"><p></p><script>addEventListener("load", () => fetch("/again.png", { cache: "reload" }).then(() => { document.querySelector("p").textContent = "Asked for again."; }))</script>`),
  "/holds-late": html(`<input type="password" value="${KEPT}" style="display:block;height:30px"><img src="/wide.png?after=2800&h=${KEPT}" alt="${"b".repeat(50)}${KEPT}" width="200" height="100">`),
  // ---- a picture that a press takes out of the page: another in its place, a new part in the place of its own, or the same one larger
  "/gallery": html(`<img src="/heavy.png?one" alt="A pan from above" width="200" height="100">${NEXT(`const one = document.images[0]; one.src = "/wide.png?two"; one.alt = "A pan from the side"`)}`),
  "/gallery/anew": html(`<main><picture><source srcset="/heavy.png?one 1200w" sizes="200px"><img src="/wide.png" alt="A pan from above" width="200" height="100"></picture></main>${NEXT(`document.querySelector("main").innerHTML = '<img src="/wide.png?two" alt="A pan from the side" width="200" height="100">'`)}`),
  "/gallery/hidden": html(`<img src="/heavy.png?one" alt="A pan from above" width="200" height="100">${NEXT(`document.images[0].style.display = "none"`)}`),
  // A page that puts another view in the place of its own, at an address of its own, without loading.
  "/gallery/view": html(`<main><img src="/heavy.png?one" alt="A pan from above" width="200" height="100"></main>${NEXT(`history.pushState(null, "", "/gallery/other"); document.querySelector("main").innerHTML = '<img src="/wide.png?two" alt="Another pan" width="200" height="100">'`)}`),
  "/gallery/three": html(`<img src="/wide.png?one" alt="A pan from above" width="200" height="100">${NEXT(`const one = document.images[0]; one.src = one.src.includes("one") ? "/heavy.png?two" : "/wide.png?three"`)}`),
  "/gallery/large": html(`<img src="/heavy.png?one" alt="A pan from above" width="200" height="100">${NEXT(`Object.assign(document.images[0], { width: 1200, height: 600 })`)}`),
  // ---- heavy pictures that are brought and not drawn: one behind other things, one hidden, and all of a gallery at once with one of them shown
  "/unseen": html(`<div style="width:400px;height:200px;background:url(/heavy.png?behind)"></div><img src="/heavy.png?hidden" alt="A pan" width="200" height="100" style="display:none">`),
  "/unseen/moves": html(`<img src="/heavy.png?first" alt="A pan" width="200" height="100"><img src="/moving.gif" alt="A pan that turns" width="200" height="100">`),
  "/gallery/ready": html(`${["one", "two", "three"].map((name, at) => `<img src="/heavy.png?${name}" alt="A pan from above" width="200" height="100"${at === 0 ? "" : ' style="display:none"'}>`).join("")}${NEXT(`const all = [...document.images], now = all.findIndex((one) => one.style.display !== "none"); all[now].style.display = "none"; if (all[now + 1]) all[now + 1].style.display = ""`)}`),
  // ---- a large picture that the page itself asks for late: put in by a script, its address set late, or fetched by a script and shown by another address
  "/later/put": html(`<p>Words.</p><main></main>${LATER(`document.querySelector("main").innerHTML = '<img src="/light.png?put" alt="A kitchen" width="500" height="250">'`)}`),
  "/later/set": html(`<img alt="A kitchen" width="500" height="250" loading="lazy">${LATER(`document.images[0].srcset = "/light.png?set 1x"`)}`),
  "/later/fetched": html(`<img alt="A kitchen" width="500" height="250">${LATER(`fetch("/light.png?fetched").then((one) => one.blob()).then((one) => { document.images[0].src = URL.createObjectURL(one); })`)}`),
  // And much the same where it means nothing: the next of a row of slides, an offer over the page, one too small to matter, one that a press brings, and one that is quick in a page that is slow.
  "/later/slides": html(`<img src="/light.png?one" alt="A kitchen" width="360" height="180">${LATER(`Object.assign(document.images[0], { src: "/light.png?two", width: 400, height: 200 })`)}`),
  // It was there in time, and the page held it back: behind a fade, behind a screen that says the page is loading, and for a while after it was asked for by the page or by a script. And one that was asked for soon, and took a while.
  "/later/fades": html(`<img src="/light.png?fades" alt="A kitchen" width="500" height="250" style="visibility:hidden">${LATER(`document.images[0].style.visibility = "visible"`)}`),
  "/later/behind": html(`<link rel="preload" as="image" href="/light.png?behind"><main style="display:none"><img src="/light.png?behind" alt="A kitchen" width="500" height="250"></main>${LATER(`document.querySelector("main").style.display = "block"`)}`),
  "/later/waits": html(`<main></main><script>setTimeout(() => { document.querySelector("main").innerHTML = '<img src="/light.png?waits" alt="A kitchen" width="500" height="250" style="visibility:hidden">'; }, 1_500)</script>${LATER(`document.images[0].style.visibility = "visible"`)}`),
  "/later/soon": html(`<main></main><script>setTimeout(() => { document.querySelector("main").innerHTML = '<img src="/light.png?soon&after=2200" alt="A kitchen" width="500" height="250">'; }, 500)</script>`),
  "/later/kept": html(`<img alt="A kitchen" width="500" height="250"><script>const kept = fetch("/light.png?kept").then((one) => one.blob());</script>${LATER(`kept.then((one) => { document.images[0].src = URL.createObjectURL(one); })`)}`),
  "/later/offer": html(`<p>Words.</p><aside style="position:fixed;left:100px;top:200px"></aside>${LATER(`document.querySelector("aside").innerHTML = '<img src="/light.png?offer" alt="An offer" width="500" height="250">'`)}`),
  "/later/small": html(`<main></main>${LATER(`document.querySelector("main").innerHTML = '<img src="/light.png?small" alt="A kitchen" width="160" height="80">'`)}`),
  "/later/pressed": html(`<p>Words.</p><main></main>${NEXT(`document.querySelector("main").innerHTML = '<img src="/light.png?pressed" alt="A kitchen" width="500" height="250">'`)}`),
  "/later/quick": html(`<img src="/light.png?quick" alt="A kitchen" width="500" height="250">`),
  "/later/asked": html(`<img src="/light.png?after=3000" alt="A kitchen" width="500" height="250">`),
  "/coming": html(`<img src="/slow.png" alt="Still on its way" style="width:200px;height:200px"><div style="height:9000px"></div><img src="/wide.png?far" loading="lazy" alt="Far down" style="width:200px;height:200px">`),
  // ---- a page that would write the answer itself
  "/forges": html(`<img src="/wide.png?a" alt="A squeezed pan" style="width:200px;height:200px"><img src="/wide.png?b" width="200" height="100">
    <script>
      const styles = window.getComputedStyle;
      window.getComputedStyle = (...given) => new Proxy(styles(...given), { get: (style, name) => (name === "objectFit" ? "cover" : style[name]) });
      Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { get: () => 200 });
      Element.prototype.getAttribute = () => "A fine picture";
      Map.prototype.get = () => undefined;
      performance.now = () => 1e12;
    </script>`),
  // ---- a secret in what is told
  "/holds": html(`<input type="password" value="${KEPT}" style="display:block;height:30px"><section><h2>${"b".repeat(40)}${KEPT}</h2><img src="/wide.png?h=${KEPT}" alt="${"b".repeat(50)}${KEPT}" style="width:200px;height:200px"></section>`),
  "/cuts": html(`<input type="password" value="${KEPT}" style="display:block;height:30px"><section><h2>${UNSEEN}${KEPT}</h2><img src="${far("/wide.png")}" alt="${UNSEEN}${KEPT}" style="width:200px;height:200px"></section>
    <img src="${far("/long", "/")}" alt="By its path" style="width:200px;height:200px"><img src="${far("/heavy.png")}" width="200" height="100">`),
  // One that a cut at its place would leave the first half of.
  "/holds-place": html(`<input type="password" value="${PLACED}" style="display:block;height:30px"><img src="/wide.png?h=${PLACED}" alt="A pan" style="width:200px;height:200px"><img src="/long/${PLACED}" width="200" height="100">`),
  // ---- as much as a page can have
  "/much": html(`${Array.from({ length: 60 }, (_, one) => `<section><h2>Part ${one}: ${"error in many words ".repeat(5)}</h2><img src="/wide.png?${one}" alt="${"Squeezed ".repeat(9)}${one}" width="200" height="${200 + one}"><img src="/heavy.png?${one}" title="${"IMG_".repeat(12)}${one}.png" width="200" height="100"><img src="/missing-${one}.png" alt="Missing ${one}" width="20" height="20"></section>`).join("")}
    <script>for (let one = 0; one < 30; one++) console.error("Part " + one + " could not start " + "x".repeat(180));</script>`),
  "/many": html(`<main></main><script>document.querySelector("main").innerHTML = '<img src="/wide.png" alt="A pan" width="100" height="50">'.repeat(2050)</script>`),
  // Each so deep in the page that looking at them all takes far longer than is given to it.
  // The only one that shows comes after as many as are looked at.
  "/late": html(`<main></main><script>document.querySelector("main").innerHTML = '<img src="/wide.png" style="display:none">'.repeat(2001) + '<img src="/wide.png?a" style="width:200px;height:200px">'</script>`),
  "/deep": html(`<main></main><script>let at = document.querySelector("main"); for (let one = 0; one < 1500; one++) at = at.appendChild(document.createElement("div")); at.innerHTML = '<img src="/wide.png" alt="A pan" width="100" height="50">'.repeat(1900)</script>`),
};

let again = 0;
let site: Server;
let origin = "";
before(async () => {
  site = createServer((request, response: ServerResponse) => {
    const { pathname, searchParams } = new URL(request.url ?? "/", "http://site.test");
    const send = (type: string, body: string | Buffer, status = 200) => void setTimeout(() => response.writeHead(status, { "content-type": type }).end(body), Number(searchParams.get("after") ?? 0));
    if (PAGES[pathname] !== undefined) return send("text/html; charset=utf-8", PAGES[pathname]);
    if (pathname === "/again.png") return void setTimeout(() => send("image/png", png(400, 200)), again++ > 0 ? 3_000 : 0);
    if (pathname === "/heavy.png") return send("image/png", png(1200, 600, 700_000));
    if (pathname === "/broad.png") return send("image/png", png(1600, 800, 250_000));
    if (pathname === "/phone.png") return send("image/png", png(1236, 824, 230_000));
    if (pathname === "/light.png") return send("image/png", png(400, 200, 150_000));
    if (pathname === "/unsaid.gif") return send("application/octet-stream", png(400, 200, 700_000));
    if (pathname === "/large.png") return send("image/png", png(1600, 1200, 500_000));
    if (pathname === "/moving.gif" || pathname === "/moving.webp") return send(`image/${pathname.slice(8)}`, png(400, 200, 700_000));
    if (pathname === "/small.png") return send("image/png", png(80, 40));
    if (pathname === "/line.png") return send("image/png", png(400, 2));
    if (pathname === "/moved.png") return void response.writeHead(302, { location: "/heavy.png?moved" }).end();
    // The first of it, and no end.
    if (pathname === "/slow.png") return void response.writeHead(200, { "content-type": "image/png" }).write(png(400, 200, 60_000).subarray(0, 50_000));
    // Sent with an error, and drawn all the same: the run keeps no bytes of these.
    if (pathname === "/gone.png") return send("image/png", png(400, 200), 404);
    if (pathname === "/lines.svg" || pathname === "/drawn" || pathname === "/gone.svg") return send("image/svg+xml", `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>`, pathname === "/gone.svg" ? 404 : 200);
    if (/^\/(?:kettle|wide|IMG_2041_800x)\.png$|^\/long\//.test(pathname)) return send("image/png", png(400, 200));
    return send("text/html", "Not found", 404);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
});
after(async () => { site.closeAllConnections(); await new Promise<void>((resolve) => site.close(() => resolve())); });

const BEGINS = "Pictures measured for shape, weight and description";
/** What `inspect` says of a page, and only its part on the shape, weight and description of pictures. */
const measured = Object.assign((startPath: string, ...steps: Block[][]) => measuredOn("desktop", startPath, ...steps), { on: (kind: "desktop" | "phone") => (startPath: string, ...steps: Block[][]) => measuredOn(kind, startPath, ...steps) });
async function measuredOn(kind: "desktop" | "phone", startPath: string, ...steps: Block[][]): Promise<{ all: string; said: string }> {
  let all = "";
  const manifest = Manifest.parse({ baseUrl: origin, writes: "none", confine: true, thirdPartyAssets: true, scope: "read_only", startPath });
  const outcome = await runAgent({
    instructions: "Report any problem.", manifest, budget: new Budget(DEFAULT_LIMITS, DEFAULT_PRICES), outDir: await mkdtemp(path.join(tmpdir(), "agent-pictures-")),
    driver: new Scripted([
      ...(steps.length > 0 ? steps : [[wait(0.5)]]).map((step) => () => step),
      () => [use("inspect")],
      (turn) => { all = wordsOf(turn); return [use("update_checklist", { items: [{ id: "c1", status: "could_not_tell", note: "Not looked at." }] }), use("finish", { summary: "Done." })]; },
    ], kind),
  });
  assert.equal(outcome.stopped, undefined);
  assert.doesNotMatch(all, /[\u0001-\u0003]/);
  return { all, said: partOf(all) };
}
/** The part on pictures: it ends where what the run itself did begins, or this run's own words on its browser. */
const partOf = (all: string): string => {
  const from = all.indexOf(BEGINS);
  assert.ok(from > 0, `nothing on the shape, weight and description of pictures in:\n${all}`);
  return all.slice(from).split(/\n\n(?=Requests THIS RUN|Errors in the browser's console that this run|\(This run's browser)|\n\[View/)[0]!.trimEnd();
};
/** One heading of it, by how it begins, with the lines under it. */
const under = (said: string, begins: string): string => said.split("\n\n").find((part) => part.startsWith(begins)) ?? `no part that begins "${begins}" in:\n${said}`;
const [SHAPE, WEIGHT, DESCRIPTION] = ["Pictures drawn out of their own shape", "Pictures with far more bytes", "Pictures with no description"];
/** The lines under a heading, without the heading. */
const lines = (said: string, begins: string): string[] => {
  const [heading, ...rest] = under(said, begins).split("\n");
  assert.match(heading!, /:$/, said);
  return rest;
};
const nothingKept = (all: string, kept = KEPT) => { for (let from = 0; from + 6 <= kept.length; from++) assert.equal(all.includes(kept.slice(from, from + 6)), false, kept.slice(from, from + 6)); };

describe("what inspect measures of the pictures a page did load", () => {
  test("pictures out of shape, far too heavy, or with no description are told, each with its place and by whose rule", async () => {
    const { said } = await measured("/off");
    assert.match(said, /^Pictures measured for shape, weight and description: 7\. /);
    assert.match(under(said, SHAPE), /by this run's own rough rule\):\n/);
    const shapes = lines(said, SHAPE);
    assert.deepEqual(shapes.slice(2), ["- not judged: 1 used as a button, or drawn in the page itself."]);
    assert.match(shapes[0]!, /^- "img 'A squeezed pan' in 'Offers'" \("\/wide\.png\?a[^"]*"\) is drawn at 200×200px, and its file is 400×200px: at that width it would be 100px high; in the window now at \(\d+, \d+\)\.$/);
    assert.match(shapes[1]!, /^- "img 'A pan a fifth too high' in 'Offers'" [^\n]* is drawn at 200×125px/);
    assert.match(under(said, WEIGHT), /by this run's own rough rule\):\n/);
    const heavy = lines(said, WEIGHT);
    assert.deepEqual(heavy.slice(2), ["- not judged: 1 used as a button, or drawn in the page itself."]);
    assert.match(heavy.join("\n"), /- "img 'A heavy pan' in 'Offers'" \("\/heavy\.png"\): 70\d kB, drawn at 200×100px, from a file of 1200×600px; in the window/);
    // Of a picture offered in several sizes the browser does not give the file's own size, so none is told.
    assert.match(heavy.join("\n"), /- "img 'One of two sizes' in 'Offers'" \("\/heavy\.png\?s[^"]*"\): 70\d kB, drawn at 200×100px; in the window/);
    assert.match(under(said, DESCRIPTION), /WCAG 1\.1\.1/);
    const nameless = lines(said, DESCRIPTION);
    assert.equal(nameless.length, 3, said);
    assert.match(nameless[0]!, /^- "img in 'Offers'" \("\/wide\.png\?b[^"]*"\): no alt text and no other name; in the window/);
    assert.match(nameless[1]!, /^- "img 'copper-pan-large\.png' in 'Offers'"[^\n]*: described by a file's name alone; /);
    assert.match(nameless[2]!, /^- "svg in 'Offers'": no alt text and no other name; /);
  });

  test("pictures that are well are not told: cut to a frame on purpose, a pixel off, with room around them, drawn large elsewhere, decoration, or named in another way", async () => {
    const { said } = await measured("/well");
    for (const begins of [SHAPE, WEIGHT]) assert.deepEqual(lines(said, begins), ["- none found (12 judged).", "- not judged: 2 used as a button, or drawn in the page itself."]);
    assert.deepEqual(lines(said, DESCRIPTION), ["- none found (14 judged)."]);
  });

  test("a picture cut on purpose is weighed by all of it at the size it is drawn at, not by the part that shows", async () => {
    const heavy = lines((await measured("/cut")).said, WEIGHT);
    assert.equal(heavy.length, 1, heavy.join("\n"));
    assert.match(heavy[0]!, /'A corner of a kitchen'"[^\n]*: 5\d\d kB, drawn at 100×60px/);
  });

  test("a picture the page draws larger than its own size says is weighed by the room it takes on the screen", async () => {
    const heavy = lines((await measured("/larger")).said, WEIGHT);
    assert.equal(heavy.length, 1, heavy.join("\n"));
    assert.match(heavy[0]!, /'Kitchen 4'"[^\n]*: 25\d kB, drawn at 400×200px/);
    const squeezed = lines((await measured("/larger-squeezed")).said, SHAPE);
    assert.equal(squeezed.length, 2, squeezed.join("\n"));
    for (const line of squeezed) assert.match(line, /is drawn at 200×200px, and its file is 400×200px: at that width it would be 100px high/);
  });

  test("the room around a picture, how it is turned, and a scale that does nothing make it no larger: it is told as heavy, at the size it is drawn at", async () => {
    const not = lines((await measured("/larger-not")).said, WEIGHT);
    assert.deepEqual(not.map((line) => /'(Kitchen \d)'"[^\n]*, drawn at (\d+×\d+px)/.exec(line)?.slice(1).join(" ") ?? line).sort(), ["Kitchen 0 400×200px", "Kitchen 1 400×200px"]);
    const heavy = lines((await measured("/around")).said, WEIGHT);
    assert.deepEqual(heavy.map((line) => /'(Kitchen \d)'"[^\n]*, drawn at (\d+×\d+px)/.exec(line)?.slice(1).join(" ") ?? line).sort(), ["Kitchen 0 400×200px", "Kitchen 1 400×200px", "Kitchen 2 400×200px", "Kitchen 3 200×100px"]);
  });

  test("the heaviest is told first, a light one is not told however small it is drawn, and a moving one is known by its address too", async () => {
    const { said } = await measured("/heavier");
    assert.deepEqual(lines(said, WEIGHT).map((line) => /'(\w+)'/.exec(line)?.[1] ?? line), ["Heavier", "Heavy", "- not judged: 1 that may move (GIF)."]);
  });

  test("a heavy one that a press took out of the page is told all the same, and said to be shown no more, on a desktop and on a phone", async () => {
    const gone = (query: string) => new RegExp(`^- "img 'A pan from above'" \\("/heavy\\.png\\?${query}"\\): 70\\d kB, drawn at 200×100px[^;]*; it was shown there at an earlier look of this run, and is not shown now\\.$`);
    for (const kind of ["desktop", "phone"] as const) {
      for (const page of ["/gallery", "/gallery/anew", "/gallery/hidden"]) {
        const { said } = await measured.on(kind)(page, [wait(0.5)], [NEXT_ONE, wait(0.5)]);
        assert.match(lines(said, WEIGHT)[0]!, gone("one"), `${page} on a ${kind}`);
      }
    }
    // Opened a second time it is another page, which is looked at again.
    const again = await measured("/gallery", [wait(0.5)], [NEXT_ONE, wait(0.5)], [use("navigate", { url: "/gallery" }), wait(0.5)], [NEXT_ONE, wait(0.5)]);
    assert.match(lines(again.said, WEIGHT)[0]!, gone("one"), "at the second visit");
    // Brought by one press and taken away by the next, in one reply.
    const { said } = await measured("/gallery/three", [wait(0.5)], [NEXT_ONE, wait(0.5), NEXT_ONE, wait(0.5)]);
    assert.match(lines(said, WEIGHT)[0]!, gone("two"));
  });

  test("of a gallery that is brought whole and shows one at a time, each heavy one that was shown is told", async () => {
    const { said } = await measured("/gallery/ready", [wait(0.5)], [NEXT_ONE, wait(0.3)], [NEXT_ONE, wait(0.3)]);
    assert.deepEqual(lines(said, WEIGHT).map((line) => /heavy\.png\?(\w+)"/.exec(line)?.[1]).sort(), ["one", "three", "two"], said);
  });

  test("a page is measured once for the heavy pictures it holds, and not before each step, where one of them is not drawn or is never weighed", async () => {
    for (const page of ["/unseen", "/unseen/moves"]) {
      const manifest = Manifest.parse({ baseUrl: origin, writes: "none", confine: true, thirdPartyAssets: true, scope: "read_only" });
      const opened = await openSession({ scenario: { id: "agent", title: "t", basis: "exploratory", requirementIds: [], intent: "i", fixtures: {}, assertions: [] }, manifest, outDir: await mkdtemp(path.join(tmpdir(), "agent-pictures-")), ...manifestPolicy(manifest) });
      const watched = watch(opened.session);
      try {
        await opened.session.page.goto(`${origin}${page}`);
        for (let waited = 0; watched.pictures.size < 2 && waited < 40; waited++) await opened.session.page.waitForTimeout(50);
        assert.equal(watched.pictures.size, 2, page);
        let looks = 0;
        const { context } = opened.session;
        const ask = context.newCDPSession.bind(context);
        context.newCDPSession = (of) => ((looks += 1), ask(of));
        for (let step = 0; step < 4; step++) await weighPictures(opened.session, watched);
        assert.equal(looks, 1, page);
      } finally {
        watched.stop();
        await opened.browser.close();
      }
    }
  });

  test("one that is not shown now is not told where it needed its bytes after all, nor on another page", async () => {
    assert.deepEqual(lines((await measured("/gallery/large", [wait(0.5)], [NEXT_ONE, wait(0.5)])).said, WEIGHT), ["- none found (1 judged)."]);
    assert.deepEqual(lines((await measured("/gallery/view", [wait(0.5)], [NEXT_ONE, wait(0.5)])).said, WEIGHT), ["- none found (1 judged)."]);
    assert.deepEqual(lines((await measured("/gallery", [wait(0.5)], [NEXT_ONE, wait(0.5)], [use("navigate", { url: "/later/quick" }), wait(0.5)])).said, WEIGHT), ["- none found (1 judged)."]);
  });

  test("a picture that nobody sees, or that is hidden from screen readers, is looked at by none of the three", async () => {
    assert.match((await measured("/hidden")).said, /^Pictures measured for shape, weight and description: none on this page\. \(Places to look at too\. Not looked at: any not shown now, any less than 8px wide or high, /);
  });

  test("a form whose fields are named as what reads the page is takes nothing away", async () => {
    const { all, said } = await measured("/fields");
    assert.match(all, /Page wider than the window:\n- yes[^\n]*"form 'Wide words'"/);
    assert.match(lines(said, SHAPE)[0]!, /'A squeezed pan'/);
  });

  test("what is small enough to be an icon is held to no shape and to no description, and is said to be so", async () => {
    const { said } = await measured("/icons");
    assert.deepEqual(lines(said, SHAPE), ["- none found (1 judged).", "- not judged: 2 small enough to be icons (48px or less each way), 1 used as a button, or drawn in the page itself."]);
    assert.deepEqual(lines(said, DESCRIPTION), ["- none found (1 judged).", "- not judged: 3 small enough to be icons (48px or less each way)."]);
  });

  test("a squeezed picture that the page offers in several sizes is told without a size of its file, and a width the page writes beside one is not told as its own", async () => {
    const { said } = await measured("/squeezed-set");
    const shapes = lines(said, SHAPE);
    assert.match(shapes[0]!, /^- "img 'A squeezed pan'" \([^)]*\) is drawn at 200×200px: at that width it would be 100px high; /);
    assert.match(shapes[1]!, /^- "img 'A squeezed pot'" \([^)]*\) is drawn at 200×200px: at that width it would be 100px high; /);
    assert.deepEqual(shapes.slice(2), ["- not judged: 1 whose size the browser does not give, or too roughly."]);
    const heavy = lines(said, WEIGHT);
    assert.match(heavy[0]!, /^- "img 'With a wrong width'" \([^)]*\): 70\d kB, drawn at 200×100px; /);
    assert.equal(heavy.length, 1, said);
  });

  test("what is no photo is neither weighed nor held to a shape as one, and what was not judged is counted and said", async () => {
    const { said } = await measured("/apart");
    assert.deepEqual(lines(said, SHAPE), ["- none found (4 judged).", "- not judged: 1 not loaded, 3 drawn from lines (SVG)."]);
    // A file of a kind that may move is told with that: it may need its bytes.
    const [heavy, left, ...more] = lines(said, WEIGHT);
    assert.match(heavy!, /^- "img 'A pan that may turn'" \("\/moving\.webp"\): 70\d kB, drawn at 200×100px, from a file of 400×200px \(of a kind that may move, which takes more: look whether it does\); /);
    assert.equal(left, "- not judged: 1 not loaded, 3 drawn from lines (SVG), 1 that may move (GIF), 1 written into the page itself or made by its script, 1 whose bytes this run does not know.");
    assert.deepEqual(more, []);
    assert.deepEqual(lines(said, DESCRIPTION), ["- none found (8 judged)."]);
    assert.match(said.split("\n")[0]!, /Not looked at: [^\n]*pictures set as a background, /);
  });

  test("where none was judged it is not said that none is off, and a page without pictures is said to have none", async () => {
    const { said } = await measured("/lines");
    assert.deepEqual(lines(said, SHAPE), ["- none was judged.", "- not judged: 1 drawn from lines (SVG)."]);
    assert.deepEqual(lines(said, WEIGHT), ["- none was judged.", "- not judged: 1 drawn from lines (SVG)."]);
    assert.match((await measured("/none")).said, /^Pictures measured for shape, weight and description: none on this page\. [^\n]*$/);
  });

  test("a picture still on its way, or not asked for yet, is not judged by what is known of it so far", async () => {
    const { all, said } = await measured("/coming");
    assert.match(all, /"img 'Still on its way'" has not loaded yet/);
    for (const begins of [SHAPE, WEIGHT]) assert.deepEqual(lines(said, begins), ["- none was judged.", "- not judged: 2 not loaded."]);
    assert.deepEqual(lines(said, DESCRIPTION), ["- none found (2 judged)."]);
  });

  test("a picture that is stretched as decoration, or stands in for one to come, is not told as out of shape, nor counted with those that are in it", async () => {
    assert.deepEqual(lines((await measured("/stand-ins")).said, SHAPE), ["- none was judged.", "- not judged: 5 out of shape where that is often meant (decoration, or a stand-in for a picture to come)."]);
    const [squeezed, left, ...more] = lines((await measured("/squeezed-small")).said, SHAPE);
    assert.match(squeezed!, /^- "img 'A squeezed kettle'" [^\n]* is drawn at 120×120px, and its file is 80×40px/);
    assert.equal(left, "- not judged: 1 out of shape where that is often meant (decoration, or a stand-in for a picture to come).");
    assert.deepEqual(more, []);
  });

  test("a picture is known by its address without the place in it, and by the one the page asked for where it was sent on to another", async () => {
    const heavy = lines((await measured("/addresses")).said, WEIGHT);
    assert.equal(heavy.length, 2, heavy.join("\n"));
    assert.match(heavy.join("\n"), /- "img 'With a place'" \("\/heavy\.png\?f[^"]*"\): 70\d kB, drawn at 200×100px, from a file of 1200×600px;/);
    assert.match(heavy.join("\n"), /- "img 'Sent on'" \("\/moved\.png"\): 70\d kB, drawn at 200×100px, from a file of 1200×600px;/);
  });

  test("an image button needs a name, for which an empty alt is none; and a name counts wherever it comes from, but for a file's", async () => {
    const said = lines((await measured("/names")).said, DESCRIPTION);
    const told = (which: string) => said.filter((line) => line.includes(which)).length;
    assert.match(said[0]!, /^- "input" \("\/wide\.png\?1[^"]*"\): no alt text and no other name; /);
    assert.match(said[1]!, /^- "input" \("\/small\.png\?2[^"]*"\): no alt text and no other name; /);
    assert.match(said[2]!, /^- "img 'IMG_2041'" \("\/IMG_2041_800x\.png"\): described by a file's name alone; /);
    assert.match(said[3]!, /^- "img 'DSC-1\.jpeg'" [^\n]*: described by a file's name alone; /);
    assert.match(said[4]!, /^- "img[^"]*" \("\/wide\.png\?8[^"]*"\): no alt text and no other name; /);
    assert.deepEqual(said.slice(5), ["- and 1 more."]);
    const too = lines((await measured("/names-too")).said, DESCRIPTION);
    assert.deepEqual([too.length, /^- "svg/.test(too[0]!)], [1, true], too.join("\n"));
    for (const which of ["?3", "?4", "A copper pan", "A steel pan", "?7"]) assert.equal(told(which), 0, which);
  });

  test("the words of a script or a style are in no name: not of a picture, of the heading it stands under, or of what is too wide", async () => {
    const { all, said } = await measured("/scripts");
    assert.match(lines(said, DESCRIPTION)[0]!, /^- "svg in 'Offers'": no alt text/);
    assert.match(all, /Page wider than the window:\n- yes[^\n]*"div 'Wider than the window'"/);
    assert.doesNotMatch(all, /words of a script|no script|st0/i);
    assert.match(lines((await measured("/pieces")).said, SHAPE)[0]!, /^- "img 'A squeezed pan'" \("\/wide\.png\?a/);
  });

  test("a page that rewrites what measures it changes nothing of what is told", async () => {
    const { said } = await measured("/forges");
    assert.match(lines(said, SHAPE)[0]!, /'A squeezed pan'[^\n]* is drawn at 200×200px, and its file is 400×200px/);
    assert.match(lines(said, DESCRIPTION)[0]!, /\("\/wide\.png\?b[^"]*"\): no alt text/);
  });

  test("what a password field holds is taken out of a picture's name, its heading and its address, before they are cut", async () => {
    const { all, said } = await measured("/holds");
    assert.match(lines(said, SHAPE)[0]!, /^- "img 'b{50}\(not shown' in 'b{40}\(not shown'" \("\/wide\.png\?h=[[(]not shown[\])]"\) is drawn/);
    nothingKept(all);
  });

  test("nor does its first half stand where the place in an address begins", async () => {
    const { all, said } = await measured("/holds-place");
    assert.match(lines(said, SHAPE)[0]!, /^- "img 'A pan'" \("\/wide\.png\?h=/);
    assert.equal(lines(said, DESCRIPTION).length, 1);
    nothingKept(all, PLACED);
  });

  test("what a password field holds is in nothing that was too long to be read whole", async () => {
    const { all, said } = await measured("/cuts");
    // Every place is told of, so none is well for being left out.
    const shapes = lines(said, SHAPE);
    assert.match(shapes[0]!, /\(its address is too long to be told\) is drawn at 200×200px/);
    assert.match(shapes[1]!, /^- "img 'By its path'" \(its address is too long to be told\) is drawn at 200×200px/);
    assert.match(lines(said, WEIGHT)[0]!, /\(its address is too long to be told\): 70\d kB/);
    assert.match(lines(said, DESCRIPTION)[0]!, /\(its address is too long to be told\): no alt text/);
    nothingKept(all);
  });

  test("it has room of its own: what was told before is told as before, however much of this there is, and each kind says how many there are", async () => {
    const { all, said } = await measured("/much");
    assert.ok(said.length <= MOST_OF_PICTURES, `${said.length}`);
    for (const begins of [SHAPE, WEIGHT, DESCRIPTION]) {
      const told = lines(said, begins);
      const named = told.filter((line) => line.startsWith('- "')).length;
      assert.ok(named > 0, said);
      assert.equal(told[named], `- and ${60 - named} more.`, said);
    }
    // The first part is cut at its own limit alone, and what the run did stays whole after both.
    const first = all.slice(all.indexOf("Measured by code"), all.indexOf(BEGINS));
    assert.match(first, /\n\[Cut\.\]\n/);
    const doing = all.slice(all.indexOf(said) + said.length).split("\n[View")[0]!;
    assert.match(doing, /\(This run's browser is not quite a visitor's:/);
    assert.ok(first.length + doing.length > 8_700, `${first.length} of the 9,000 characters it has with what the run did (${doing.length})`);
  });

  test("measuring stops at its limits of number and of time, and says that there were more", { timeout: 120_000 }, async () => {
    const many = (await measured("/many")).said;
    assert.match(many, /^Pictures measured for shape, weight and description: 2000, and not all of this page's: measuring stopped at its limit of time or number\. /);
    assert.deepEqual(lines(many, SHAPE), ["- none found (2000 judged)."]);
    assert.match((await measured("/late")).said, /^Pictures measured for shape, weight and description: none of those it got to, and not all of this page's: /);
    const deep = (await measured("/deep")).said;
    const [, count] = /^Pictures measured for shape, weight and description: (\d+), and not all of this page's: /.exec(deep) ?? [];
    assert.ok(Number(count) > 0 && Number(count) < 1_900, deep.split("\n")[0]);
  });

  test("a phone's screen is allowed the three dots each way that a real one has, though this run's window has one", async () => {
    const browser = await chromium.launch();
    try {
      for (const phone of [true, undefined]) {
        const context = await browser.newContext({ viewport: { width: 412, height: 915 } });
        const page = await context.newPage();
        const session = { baseUrl: origin, page, context, ...(phone ? { phone } : {}), vault: { scrub: (words: string) => words } } as unknown as Session;
        const seen = watch(session);
        PAGES["/phone"] = html(`<img src="/phone.png" alt="A kitchen" style="width:100%;height:auto">`);
        await page.goto(`${origin}/phone`, { waitUntil: "networkidle" });
        const said = partOf(await inspect(session, seen, { pageAt: (address: string) => address, takenOut: (words: string) => words, readFields: async () => undefined } as unknown as Parameters<typeof inspect>[2]));
        if (phone) assert.deepEqual(lines(said, WEIGHT), ["- none found (1 judged)."]);
        else assert.match(lines(said, WEIGHT)[0]!, /: 23\d kB, drawn at 412×275px/);
        seen.stop();
        await context.close();
      }
    } finally {
      await browser.close();
    }
  });

  test("a picture of another website is measured like any other, also once the browser has it already; one whose bytes the run did not see is said to be so; and a dense screen is allowed its dots", async () => {
    const other = createServer((_, response) => response.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=600" }).end(png(1200, 600, 300_000)));
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const elsewhere = `http://127.0.0.1:${(other.address() as { port: number }).port}`;
    const browser = await chromium.launch();
    try {
      for (const deviceScaleFactor of [1, 3]) {
        const context = await browser.newContext({ deviceScaleFactor });
        const page = await context.newPage();
        const session = { baseUrl: origin, page, context, vault: { scrub: (words: string) => words } } as unknown as Session;
        const seen = watch(session);
        const said = async (): Promise<string> => partOf(await inspect(session, seen, { pageAt: (address: string) => address, takenOut: (words: string) => words, readFields: async () => undefined } as unknown as Parameters<typeof inspect>[2]));
        PAGES["/elsewhere"] = html(`<img src="${elsewhere}/pan.png" alt="A pan from elsewhere" style="width:500px;height:400px">`);
        for (const _ of ["asked for", "had already"]) {
          await page.goto(`${origin}/elsewhere`, { waitUntil: "networkidle" });
          const now = await said();
          assert.match(lines(now, SHAPE)[0]!, new RegExp(`\\("${elsewhere}/pan\\.png"\\) is drawn at 500×400px, and its file is 1200×600px`));
          if (deviceScaleFactor === 1) assert.match(lines(now, WEIGHT)[0]!, /: 30\d kB, drawn at 500×400px/);
          else assert.deepEqual(lines(now, WEIGHT), ["- none found (1 judged)."]);
        }
        seen.pictures.clear();
        seen.heavy.clear();
        assert.deepEqual(lines(await said(), WEIGHT), ["- none was judged.", "- not judged: 1 whose bytes this run does not know."]);
        seen.stop();
      }
    } finally {
      await browser.close();
      await new Promise<void>((resolve) => { other.closeAllConnections(); other.close(() => resolve()); });
    }
  });
});

describe("how long the pictures of a page took to come", { concurrency: 3 }, () => {
  const [TOOK, UNKNOWN] = [/^\d+ pictures? took over/, /^How long \d+/];
  const part = (said: string, begins: RegExp) => said.split("\n\n").find((one) => begins.test(one))?.split("\n");
  const nothing = (said: string) => { for (const one of [TOOK, UNKNOWN]) assert.equal(part(said, one), undefined, said); };

  test("those that took long once they were asked for are counted by their files, and the slowest are named, with how long; none that failed, came at once or was only asked for late", async () => {
    const { said } = await measured("/takes", [wait(5)], [wait(4)]);
    const [heading, ...rest] = part(said, TOOK) ?? [];
    assert.equal(heading, "4 pictures took over 2.5 s to come, from when the page asked for them (on this run's machine and line; waiting behind other files counts), the slowest first:", said);
    assert.equal(rest.length, 3, said);
    assert.match(rest[0]!, /^- "img 'Slowest'" \("\/wide\.png\?late&after=4600[^"]*"\): [4-6]\.\d s; in the window now at \(\d+, \d+\)\.$/);
    assert.match(rest[1]!, /^- "img 'Lines'" [^\n]*: 4\.\d s; /);
    assert.match(rest[2]!, /^- "img 'Slower'" [^\n]*: 3\.\d s; /);
  });

  test("nothing is said where none took long, and those the browser has no record of are counted", async () => {
    for (const startPath of ["/off", "/written"]) nothing((await measured(startPath)).said);
    // The page asks for it a second time, for itself, and that takes long: it had come at once.
    nothing((await measured("/again", [wait(4)])).said);
    for (const [startPath, seconds] of [["/forgets", 4], ["/forgets-some", 5]] as const) {
      const { said } = await measured(startPath, [wait(seconds)]);
      assert.deepEqual([part(said, UNKNOWN), part(said, TOOK)], [["How long 1 picture took to come is not known: the browser has no record of its request."], undefined], said);
    }
  });

  const LATE = /^The largest picture /;
  test("a large one that the page itself asked for late is told with when it was drawn, however it was put there", async () => {
    for (const [how, address] of [["put", '\\("/light\\.png\\?put"\\)'], ["set", '\\("/light\\.png\\?set"\\)'], ["fetched", ""]] as const) {
      const { said } = await measured(`/later/${how}`, [wait(4)]);
      assert.match(part(said, LATE)?.join("\n") ?? said, new RegExp(`^The largest picture the page drew before this run acted on it came late: "img 'A kitchen'"${address && ` ${address}`} was drawn 3\\.\\d s after the page began to come, and the page did not ask for it before [23]\\.\\d s; in the window now at \\(\\d+, \\d+\\)\\. `), how);
      assert.equal(part(said, TOOK), undefined, "it took no time once it was asked for");
    }
  });

  test("nothing is said of one that the page had in time and held back, by a fade, a loading screen or a script of its own, nor of one it asked for soon", async () => {
    for (const how of ["fades", "behind", "waits", "kept", "soon"]) assert.equal(part((await measured(`/later/${how}`, [wait(4)])).said, LATE), undefined, how);
  });

  test("nothing is said of one that comes late for another reason: the next slide, an offer over the page, a small one, one a press brings, or a page that is slow itself", async () => {
    for (const how of ["slides", "offer", "small", "quick?after=3000"]) assert.equal(part((await measured(`/later/${how}`, [wait(4)])).said, LATE), undefined, how);
    assert.equal(part((await measured("/later/pressed", [wait(3.5)], [NEXT_ONE, wait(1)])).said, LATE), undefined);
    // One that took long once it was asked for is told as that, once.
    const { said } = await measured("/later/asked", [wait(4)]);
    assert.deepEqual([part(said, TOOK)?.length, part(said, LATE)], [2, undefined], said);
  });

  test("a slow one that the browser's full record has no room for is not passed over in silence", async () => {
    const { said } = await measured("/over-full", [wait(6)]);
    assert.match(part(said, UNKNOWN)?.join("\n") ?? "", /^How long (?:1[1-9]|[2-9]\d) pictures took to come is not known: the browser has no record of their requests\.$/, said);
  });

  test("what a password field holds is taken out of their names and addresses too", async () => {
    const { all, said } = await measured("/holds-late", [wait(4)]);
    assert.match(part(said, TOOK)?.[1] ?? "", /^- "img 'b{50}\(not shown'" \("\/wide\.png\?[^"]*not shown[^"]*"\): /);
    nothingKept(all);
  });
});

describe("a form that has fields named as the browser names what an element stands in", () => {
  /** What the run is told, step by step: by `inspect`, and by clicks on words in a form, on its button, on a form itself, on a button that sends one and in a dialog that stays, and a scroll; on a phone by a finger drawn over it. Without how long things took. */
  const told = async (page: "usual" | "named" | "twice", kind: "desktop" | "phone"): Promise<string[]> => {
    const said: string[] = [];
    const at = (x: number, y: number) => ({ type: "coordinate", x, y });
    const steps = [use("inspect"), ...(kind === "phone" ? [use("left_click_drag", { from: at(300, 525), target: at(100, 525) })] : [...[[60, 110], [110, 380], [300, 560], [110, 625], [60, 676]].map(([x, y]) => use("left_click", { target: at(x!, y!) })), use("scroll", { target: at(4, 300), scroll_direction: "down", scroll_amount: 1 })])];
    const outcome = await runAgent({
      instructions: "Report any problem.", manifest: Manifest.parse({ baseUrl: origin, writes: "none", confine: true, thirdPartyAssets: true, scope: "read_only", startPath: `/forms/${page}` }),
      budget: new Budget(DEFAULT_LIMITS, DEFAULT_PRICES), outDir: await mkdtemp(path.join(tmpdir(), "agent-pictures-")),
      driver: new Scripted([
        () => [steps[0]!],
        ...steps.map((_, one) => (turn: Turn) => { said.push(wordsOf(turn)); return steps[one + 1] ? [steps[one + 1]!] : [use("update_checklist", { items: [{ id: "c1", status: "could_not_tell", note: "Not looked at." }] }), use("finish", { summary: "Done." })]; }),
      ], kind),
    });
    assert.equal(outcome.stopped, undefined);
    return said.map((words) => words.replaceAll(`/forms/${page}`, "/forms").replace(/\b\d+\.\d+ s\b/g, "so long"));
  };

  // Asked of the form alone there would be no end to what it stands in: the limit is this test's own.
  for (const kind of ["desktop", "phone"] as const) test(`is measured and pressed as any other, on a ${kind}`, { timeout: 120_000 }, async () => {
    const usual = await told("usual", kind);
    assert.match(usual[0]!, /Text drawn over other text:\n- "[^]*runs out of its box:\n- "'A line[^\n]*\n- "'Another[^]*wider than the window:\n- yes[^]*could not be found[^]*a list under 'Offers' has nothing in it[^]*A squeezed pan'" [^\n]* is drawn at 200×200px/);
    for (const page of ["named", "twice"] as const) assert.deepEqual(await told(page, kind), usual, page);
  });
});

describe("what is said of the pictures that were measured, by the numbers", () => {
  const how = { scrub: (words: string) => `"${words}"`, named: (address: string) => `"${address}"`, at: () => "in the window" };
  const place = { top: 0, left: 0, width: 200, height: 100 };

  test("what cannot be read is said to be not measured, and nothing else", () => {
    for (const none of [undefined, { count: "many" }]) assert.equal(picturesWords(none, how), "Pictures measured for shape, weight and description: none, for they could not be measured just now.");
  });

  test("what took long is told only where there is any, one as one and more as more, and is counted where none can be named", () => {
    const picture = { what: "img", address: "https://site.test/a.png", place };
    const none = { judged: 1, off: 0, list: [], left: {} };
    const of = (took: Partial<Pictures["took"]>) => picturesWords({ count: 1, whole: true, shape: none, weight: none, description: none, took: { slow: 0, list: [], unknown: 0, ...took }, page: "", large: [] }, how).split("\n\n").slice(4);
    assert.deepEqual(of({}), []);
    assert.deepEqual(of({ unknown: 2 }), ["How long 2 pictures took to come is not known: the browser has no record of their requests."]);
    assert.deepEqual(of({ slow: 1, list: [{ ...picture, seconds: 2.6 }], unknown: 1 }), [`1 picture took over 2.5 s to come, from when the page asked for it (on this run's machine and line; waiting behind other files counts):\n- "img" ("https://site.test/a.png"): 2.6 s; in the window.`, "How long 1 picture took to come is not known: the browser has no record of its request."]);
    assert.deepEqual(of({ slow: 7 }), ["7 pictures took over 2.5 s to come, from when the page asked for them (on this run's machine and line; waiting behind other files counts), the slowest first."]);
  });

  test("where there is no room for all of it the longest lists are made shorter, no line is cut in two, and each kind still says how many there are", () => {
    const picture = { what: "x".repeat(190), address: `https://site.test/${"y".repeat(150)}`, place, drawn: [200, 200] as [number, number], file: [400, 200] as [number, number] };
    const five = <Of>(one: Of): Of[] => Array.from({ length: 5 }, () => one);
    const much: Pictures = {
      count: 50, whole: true,
      shape: { judged: 50, off: 15, list: five({ ...picture, high: 100 }), left: {} },
      weight: { judged: 50, off: 12, list: five({ ...picture, bytes: 5_000_000, mayMove: false }), left: { unknown: 2 } },
      description: { judged: 50, off: 16, list: five({ what: picture.what, address: picture.address, place, byFile: false }), left: {} },
      took: { slow: 17, list: five({ what: picture.what, address: picture.address, place, seconds: 12.3 }).slice(0, 3), unknown: 6 },
      late: { what: picture.what, address: picture.address, place, seconds: 4.1, asked: 4 }, page: "", large: [],
    };
    const said = picturesWords(much, how);
    assert.ok(said.length <= MOST_OF_PICTURES, `${said.length}`);
    for (const [begins, all] of [[SHAPE, 15], [WEIGHT, 12], [DESCRIPTION, 16]] as const) {
      const named = lines(said, begins).filter((line) => line.startsWith('- "')).length;
      assert.ok(named > 0 && lines(said, begins).includes(`- and ${all - named} more.`), said);
    }
    assert.match(said, /5,000 kB/);
    assert.match(said, /\n17 pictures took over 2\.5 s to come, [^\n]*:\n- "x/);
    assert.match(said, /\nHow long 6 pictures took to come is not known/);
    assert.match(said, /\nThe largest picture the page drew before this run acted on it came late: "x+" \("[^"]+"\) was drawn 4\.1 s after the page began to come, and the page did not ask for it before 4\.0 s; /);
    for (const line of said.split("\n").filter(Boolean)) assert.match(line, /[.:)]$/, "no line is cut in two");
  });
});
