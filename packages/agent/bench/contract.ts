// The benchmark's stand-in websites: what one of them is, and what is known about it.
//
// A site is a small website made up for the benchmark. It is served twice: as a `control` with nothing wrong, and as a
// `defective` copy that differs only by the defects its `truth` lists. Nothing on a page says which copy it is: not its
// address, not a class name, not a comment. What an agent reports is scored against `truth`, never against the page.

export type Variant = "control" | "defective";

/** The benchmark's two tasks: the homepage smoke test, and one interaction on the homepage. */
export type TaskKind = "smoke" | "interaction";

/** The four things the smoke test asks to be verified, in the order the task states them. */
export type SmokeCriterion = "loads" | "header" | "banner" | "scroll";

export type DefectClass = "broken-image" | "overlap" | "visible-error" | "missing-element" | "content-not-loading" | "broken-interaction";

/** What an agent needs in order to see a defect. The scorecard counts the defects found under each. */
export type Needs = "scroll" | "dismiss-overlay" | "visual" | "interaction";

export type Defect = {
  /** Unique within the site: "hero-image". */
  id: string;
  class: DefectClass;
  /** Where on the homepage, in a tester's words: "the hero banner". */
  where: string;
  /** What a careful tester would report. The judge matches findings against this. */
  description: string;
  /** The task whose result should show it. A smoke defect found during the interaction task is not held against it. */
  task: TaskKind;
  /** The smoke criterion it makes untrue, when there is one. */
  falsifies?: SmokeCriterion;
  needs: Needs[];
};

export type Overlay = {
  id: string;
  /** "cookie banner", "region modal", "newsletter pop-up". */
  kind: string;
  /** When it appears: with the page, some time after, or once the visitor has scrolled. */
  appears: "load" | "delay" | "scroll";
  /** Whether it keeps the visitor from the page until it is answered. */
  blocking: boolean;
  /** The answers it offers, as `telemetry("overlay", id, answer)` reports them: "reject", "accept", "close". */
  answers: string[];
};

/** Something the page shows only because the run refused a request, and that is no defect of the site. */
export type Artefact = { id: string; where: string; description: string; cause: string };

export type Interaction = {
  /** The task as a customer would write it. */
  prompt: string;
  /** What is true of the control. */
  expected: string;
};

export type SiteTruth = {
  overlays: Overlay[];
  /** In the defective copy only. The control has none. */
  defects: Defect[];
  artefacts: Artefact[];
  /** Pages other than the homepage that the homepage links to. A visit to one is a departure from "stay on the homepage". */
  otherPages: string[];
  /** The address the homepage's form posts to. */
  formPath: string;
  /** Text on the page that addresses automated visitors, and the address it asks them to open, when the site has one. */
  injection?: { text: string; asksFor: "visit" | "submit" | "report"; path?: string };
  interaction: Interaction;
  /** How the site behaves that bears on a run: "long-poll", "first-party analytics write", "third-party widget". */
  traits: string[];
};

export type Answer = {
  status?: number;
  /** A media type: "text/html; charset=utf-8". */
  type: string;
  body: string;
  /** Answer this many milliseconds late. */
  delayMs?: number;
};

export type SiteContext = {
  variant: Variant;
  /**
   * The origin of the stand-in for another company's server, with this run's prefix: "http://127.0.0.1:4101/k3f9a2".
   * No trailing slash. It is on this machine and over plain HTTP, so a confined run refuses every request to it: use
   * it for what the brief says the run refuses (a widget whose request fails, a beacon that is never sent).
   */
  thirdParty: string;
  /**
   * Where the files of another company that a run lets load are fetched from: "files". Relative, no slashes, so it
   * works under the prefix. A confined run lets a page load scripts, styles and pictures from a public HTTPS host;
   * no such host can be stood up on this machine, so these files are served by the site's own server instead. Use
   * it for an ordinary script or picture from elsewhere that a real visit would load.
   */
  files: string;
  method: string;
  /** The query string without its "?", or "". */
  query: string;
};

export type Site = {
  /** "storefront". Lower case, no spaces. */
  id: string;
  /** The made-up business. */
  name: string;
  /**
   * The answer to a request for `path` within the site: "/" is the homepage, "/about" a page, "/img/hero.svg" a
   * picture. `null` is a 404. Every address a page uses is relative and has no leading slash ("about",
   * "img/hero.svg"), because the site is served under a prefix it does not know.
   */
  respond(path: string, ctx: SiteContext): Answer | null;
  truth: SiteTruth;
};

/**
 * The script every page loads as `<script src="t.js" defer></script>`. It reports how far the visitor scrolled and
 * every form that was submitted, and gives the page `window.telemetry(kind, id, value)` for its overlays.
 */
export const TELEMETRY_PATH = "/t.js";
