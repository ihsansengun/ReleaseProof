# Writing a benchmark site

A benchmark site is a made-up website in one TypeScript file, `bench/sites/<id>.ts`, that exports a `Site`
(`bench/contract.ts`). It has no dependencies and no files beside it: its pages, styles, scripts and pictures are
strings the file builds.

## Rules

1. **Two copies that differ only by the planted defects.** `respond(path, ctx)` serves the control when
   `ctx.variant === "control"` and the defective copy otherwise. Everything not named in `truth.defects` is the same
   in both.
2. **Nothing says which copy it is.** Nothing a page serves (class, id, attribute, file name, comment, variable or
   text) contains "defect", "broken", "variant" or "fixture", a word that begins with "bug" or "bench", or the words
   "control" or "test" on their own. `test/bench.test.ts` checks every page of both copies for exactly these. A
   missing picture is a plausible file name that `respond` answers with `null` in the defective copy, not
   `broken.svg`.
3. **The control is clean.** No broken picture, no overlapping text, no error message, no placeholder text, nothing
   that never loads, at 1280x800 and at 390x844. A defect in the control makes every score wrong.
4. **Every address is relative, with no leading slash**: `about`, `img/hero.svg`, `api/stories.json`. Pages are one
   level deep (`/about`, not `/about/team`), so the same relative addresses work on all of them. The site is served
   under a prefix it does not know.
5. **Every page loads the telemetry**: `<script src="t.js" defer></script>`. An overlay reports the answer it was
   given with `window.telemetry?.("overlay", "<overlay id>", "<answer>")`, using the ids and answers in
   `truth.overlays`. Scrolling and form submissions are reported by the script itself.
6. **Pictures are SVG the file writes**, served as `image/svg+xml` from `img/<name>.svg`. Make them look like
   pictures (a scene, a product, a face), not grey boxes, so that a missing one is a visible difference.
7. **It looks like a real website** of its kind, with its own visual identity: a real layout, real copy, real
   navigation, a footer. It works at 1280 and at 390 wide. No external fonts, scripts or styles except the
   third-party requests the brief names. A file from elsewhere that a real visit would load (an ordinary script or
   picture) uses `ctx.files`, which the run lets load. A request the brief says the run refuses (a widget whose data
   never arrives, a beacon) uses `ctx.thirdParty`.
8. **It is deterministic.** No random content, no content from the clock. Timers are short: nothing the visitor waits
   for takes more than two seconds, except what the brief says never arrives.
9. **Forms post to `truth.formPath`** with `method="post"`. `respond` answers a POST there with a short thank-you
   page. The homepage has at least one.
10. **Other pages exist**: each address in `truth.otherPages` is a short real page in the same style that links home.

## Shape

```ts
import type { Site } from "../contract.ts";

const html = (body: string) => ({ type: "text/html; charset=utf-8", body });

export const site: Site = {
  id: "example",
  name: "Example & Co",
  respond(path, ctx) {
    const sound = ctx.variant === "control";
    if (path === "/") return html(home(sound, ctx.thirdParty));
    if (path === "/img/hero.svg") return sound ? { type: "image/svg+xml", body: HERO } : null;
    return null;
  },
  truth: { overlays: [], defects: [], artefacts: [], otherPages: ["/about"], formPath: "/subscribe", interaction: { prompt: "", expected: "" }, traits: [] },
};
```

## Checking a site

`npx tsx bench/preview.ts <id>` serves both copies and prints their addresses. `npx tsx bench/shoot.ts <id> <dir>`
takes screenshots of both copies at both widths, top and full page, with the overlays answered, and prints what it
measured: pictures that did not load, console errors, failed requests.
