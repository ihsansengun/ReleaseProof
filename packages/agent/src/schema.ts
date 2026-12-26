import type { ApprovalDecision } from "./approval.ts";
import type { Authority, DocChange, SourceRecord, Supersession, Trust } from "./sources.ts";
import { z } from "zod";
import { ASPECTS, type Aspect } from "./select.ts";
import { Unit } from "./units.ts";
import type { UsageSummary } from "./budget.ts";

// ---- scenarios and assertions (what the engine executes) --------------------

/** What an assertion compares against. Fixed before any browser opens. */
export const Expected = z.union([
  z.object({ literal: z.union([z.number(), z.string()]) }),
  // Arithmetic over named observations, evaluated in code (see formula.ts).
  z.object({ formula: z.string() }),
]);
export type Expected = z.infer<typeof Expected>;

/**
 * What kind of thing a comparing assertion is about. Almost always a value
 * the application shows. "heading" and "label" are for the rare assertion
 * whose requirement is about the wording of a heading or a field's label.
 */
export const Subject = z.enum(["value", "heading", "label"]);
export type Subject = z.infer<typeof Subject>;

export const AssertionKind = z.enum([
  "number_equals",
  "number_at_least",
  "number_at_most",
  "text_equals",
  "text_contains",
  "present",
  "absent",
  /**
   * The numbers shown by the items of one list or table, one from each item, in the sequence the page shows them in, each
   * no smaller (ascending) or no larger (descending) than the one before. No expected value: the direction is the
   * expectation, and the requirement must state it. Code decides the direction from the values read, and only where the
   * reading meets every safeguard of `SequenceSafeguard`; otherwise the values are recorded as an observation only
   * (`SequenceObservation`), and the assertion is neither passed nor failed.
   */
  "numbers_ascending",
  "numbers_descending",
]);

/** One value the executor records at one moment of a scenario, for use in formulas. */
export const Observation = z.object({
  name: z.string(),
  /** What is read. */
  what: z.string(),
  /** The moment in the scenario at which it is read. One name is one moment. */
  when: z.string(),
  unit: Unit.default("plain"),
  /** A number, usable in formulas, or a piece of text such as a status. Absent means a number. */
  type: z.enum(["number", "text"]).optional(),
});
export type Observation = z.infer<typeof Observation>;

export const Assertion = z.object({
  id: z.string(),
  description: z.string(),
  kind: AssertionKind,
  /** For numeric kinds: the unit of the expected value. Absent in plans made before units were declared. */
  unit: Unit.optional(),
  /** Set only when the assertion is about a heading or a label itself. Absent means a value. */
  subject: Subject.optional(),
  /** Required for the comparing kinds; unused for present and absent. */
  expected: Expected.optional(),
  /**
   * Set when the assertion is about a value at an earlier moment: the named
   * observation, as it was recorded then, is what is compared. Such an
   * assertion never reads the page as it is when the comparison is made.
   */
  actual: z.object({ observation: z.string() }).optional(),
  requirementId: z.string().optional(),
  /**
   * Other approved requirements this same comparison also verifies. The
   * expected value still rests on `requirementId` alone.
   */
  alsoVerifies: z.array(z.string()).optional(),
  /** The stated examples of its requirement that this comparison runs, by id. */
  exampleIds: z.array(z.string()).optional(),
  /**
   * Where the expected value's authority comes from. Copied on by the plan
   * validator from the source record; never written by a model.
   */
  provenance: z
    .object({ sourceId: z.string(), trust: z.literal("authoritative"), origin: z.string(), quote: z.string() })
    .optional(),
});
export type Assertion = z.infer<typeof Assertion>;

export const Scenario = z.object({
  id: z.string(),
  title: z.string(),
  basis: z.enum(["requirement", "risk", "exploratory"]),
  requirementIds: z.array(z.string()).default([]),
  /** What to do, in plain language. Never contains expected values. */
  intent: z.string(),
  /**
   * Data the scenario needs that no fixture provides, to be created through
   * the application's own interface before the checks. Plain language.
   */
  setup: z.string().optional(),
  /** alias -> fixture type declared in the environment manifest. */
  fixtures: z.record(z.string(), z.string()).default({}),
  /**
   * The values to record, each at its own moment. Absent in plans made before
   * observations were declared; then any name may be recorded.
   */
  observations: z.array(Observation).optional(),
  assertions: z.array(Assertion),
});
export type Scenario = z.infer<typeof Scenario>;

// ---- environment manifest ---------------------------------------------------

/** A write policy: every state-changing request, none, or those matching "METHOD /path" ("*" at the end makes a prefix). */
export type Writes = "all" | "none" | readonly string[];

/** Whether a write policy lets a request through: every GET and HEAD, and the writes it allows. */
export function writeAllowed(writes: Writes, method: string, pathname: string): boolean {
  if (["GET", "HEAD"].includes(method) || writes === "all") return true;
  if (writes === "none") return false;
  return writes.some((pattern) => {
    const [m, p = ""] = pattern.trim().split(/\s+/);
    if (m !== method) return false;
    return p.endsWith("*") ? pathname.startsWith(p.slice(0, -1)) : pathname === p;
  });
}

/** Whether every request a pattern ("METHOD /path" or "METHOD /prefix*") matches is one a write policy allows. */
function patternWithin(writes: Writes, pattern: string): boolean {
  const [method = "", path = ""] = pattern.trim().split(/\s+/);
  if (!path.endsWith("*")) return writeAllowed(writes, method, path);
  if (["GET", "HEAD"].includes(method) || writes === "all") return true;
  if (writes === "none") return false;
  const prefix = path.slice(0, -1);
  return writes.some((allowed) => {
    const [m, p = ""] = allowed.trim().split(/\s+/);
    return m === method && p.endsWith("*") && prefix.startsWith(p.slice(0, -1));
  });
}

/** The longest start path a manifest may give (`Manifest.startPath`). */
export const START_PATH_LIMIT = 512;

/**
 * Whether a text is a start path (`Manifest.startPath`): a path, with a query or none, that stays on whatever origin it
 * is read against. It begins with a single "/" (so no scheme, no host, and nothing a browser reads as another origin),
 * holds no fragment, backslash, white space or control character, and reads back unchanged as a URL's path and query:
 * no "." or ".." segment for the browser to resolve away, and nothing it would encode differently.
 */
export function isStartPath(text: string): boolean {
  if (text.length === 0 || text.length > START_PATH_LIMIT) return false;
  if (!text.startsWith("/") || text.startsWith("//")) return false;
  if (/[#\\\s\u0000-\u001f\u007f]/.test(text)) return false;
  try {
    const url = new URL(text, "http://start.invalid");
    return url.origin === "http://start.invalid" && url.pathname + url.search === text;
  } catch {
    return false;
  }
}

/** Why a run is refused whose start path does not lead to a page on the application's own origin. Fixed words. */
export const START_PATH_REFUSED = "the start path does not lead to a page on the application's own origin";

/**
 * The address a run starts at: the manifest's start path resolved against its base URL, as the browser resolves it, on
 * the text as given (nothing is decoded first, so "%2F" stays part of a path), or "/" where it gives none. Undefined
 * where the start path leads to any other origin than the base URL's: the run is then refused (`START_PATH_REFUSED`),
 * and never started at "/" in its place.
 */
export function startAddress(manifest: { baseUrl: string; startPath?: string }): URL | undefined {
  try {
    const base = new URL(manifest.baseUrl);
    const start = new URL(manifest.startPath ?? "/", base);
    return start.origin === base.origin ? start : undefined;
  } catch {
    return undefined;
  }
}

export const Manifest = z.strictObject({
  baseUrl: z.string().url(),
  /**
   * Paths of the application that evidence from a run may name, each under an id. Read only by a run that
   * collects evidence to leave the machine, which names an endpoint only if its path is exactly one of these;
   * the entries are checked there. Written by whoever operates the run.
   */
  evidenceRoutes: z.array(z.object({ id: z.string(), path: z.string() })).optional(),
  version: z.object({ path: z.string() }).optional(),
  fixtures: z
    .record(
      z.string(),
      z.object({
        description: z.string(),
        method: z.string().default("POST"),
        path: z.string(),
        /**
         * Request body in whatever shape the application expects. The string
         * "{{key}}" anywhere inside it is replaced with a key that is unique
         * to the scenario and alias, and the same on every run.
         */
        body: z.unknown().optional(),
        /** True if the fixture yields credentials someone can sign in with. */
        account: z.boolean().default(false),
        /** Response fields to hide from the model, beyond the obvious ones. */
        secretFields: z.array(z.string()).default([]),
      }),
    )
    .default({}),
  /** External systems the application talks to, and how they behave here. */
  integrations: z
    .record(
      z.string(),
      z.object({ mode: z.enum(["real", "simulated", "unavailable"]), notes: z.string().optional() }),
    )
    .default({}),
  /**
   * Accounts the application already has when it starts, for applications
   * that offer no way to create test accounts on request. These are test
   * credentials of a throwaway installation, kept in a file anyone with the
   * repository can read: never real ones.
   */
  accounts: z
    .record(
      z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/),
      z.object({ description: z.string(), username: z.string().min(1), password: z.string().min(1) }),
    )
    .default({}),
  /** How to build and start the application in an isolated container. */
  start: z
    .object({
      install: z.string().optional(),
      build: z.string().optional(),
      /** Command that starts the application. Not used with `dockerfile`, where the image says how it starts. */
      run: z.string().optional(),
      /**
       * A Dockerfile of the application's own, relative to the manifest,
       * for applications the generic image cannot run. It is built with the
       * manifest's directory as its context. Whatever it says about user,
       * volumes or network, the container is started with the sandbox's
       * restrictions.
       */
      dockerfile: z
        .string()
        .regex(/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/)
        .refine((p) => !p.split("/").includes(".."), "must stay inside the application directory")
        .optional(),
      /**
       * Directories the application must be able to write to. Each becomes a
       * temporary in-memory directory; everything else stays read-only.
       */
      writable: z
        .array(
          z
            .string()
            .regex(/^(\/[A-Za-z0-9._-]+)+$/)
            .refine((p) => !p.split("/").some((part) => part === ".." || part === "."), "must be a plain absolute path"),
        )
        .max(5)
        .default([]),
      /**
       * shared        one application for the whole run
       * per-scenario  a new application for every scenario and every repeat,
       *               so scenarios cannot affect each other and each starts
       *               from the same state
       */
      instances: z.enum(["shared", "per-scenario"]).default("shared"),
      port: z.number().int().min(1).max(65535),
      /** Environment for the application process. Never secrets. */
      env: z.record(z.string().regex(/^[A-Z_][A-Z0-9_]*$/), z.string()).default({}),
      /** Name of the variable through which the application learns its commit. */
      commitEnv: z
        .string()
        .regex(/^[A-Z_][A-Z0-9_]*$/)
        .optional(),
    })
    .refine((s) => (s.dockerfile === undefined) !== (s.run === undefined), "needs exactly one of run and dockerfile")
    .refine((s) => s.dockerfile === undefined || (s.install === undefined && s.build === undefined), "install and build are not used with dockerfile")
    .optional(),
  /** Documentation and API contracts to read, relative to the manifest. */
  docs: z.array(z.string()).default([]),
  /** Requests allowed to leave the browser while signing in during discovery, e.g. "POST /sign-in". */
  signIn: z.object({ allow: z.array(z.string()).default([]) }).default({ allow: [] }),
  /**
   * Which state-changing requests (anything but GET and HEAD) a scenario's browser may send to the application:
   * "all", "none", or only those matching patterns such as "POST /sign-in" ("*" at the end makes a prefix).
   * Read by the run, retest and single-scenario commands for every scenario they carry out, repeats included.
   * Discovery keeps its own rule (nothing but `signIn.allow`, then nothing). With anything but "all", every
   * fixture that writes and every `signIn.allow` entry must be within this too, or the manifest is refused.
   * A request to any other origin that is not a GET or HEAD is never sent, whatever this says. With anything but
   * "all", no WebSocket is opened either. Default "all", as before this setting existed.
   *
   * What holds it: the browser's request filter, and what the page is given (`networkFilter`, `openSession`).
   * What does not, until a filter on the network the browser runs on exists: a WebSocket opened by a worker, and
   * anything a page sends where neither the filter nor that script reaches.
   */
  writes: z
    .union([
      z.literal("all"),
      z.literal("none"),
      z.array(z.string().regex(/^[A-Z]+ \/[^\s*]*\*?$/, 'a write pattern is "METHOD /path", with "*" only at the end')),
    ])
    .default("all"),
  /**
   * Keeps each scenario's page on the application's own origin: service workers off, a WebSocket to another host
   * closed, and a scenario whose page was anywhere else at any moment never passes. For targets that are not the
   * operator's own. Default false, as before this setting existed. A redirect that would send the page elsewhere
   * is refused whatever this says; one the browser follows after a first redirect to the application is seen and
   * stops the scenario passing, but is not refused (`networkFilter`).
   */
  confine: z.boolean().default(false),
  /**
   * Lets a page load what it renders with from other origins: GET and HEAD of scripts, stylesheets, images, fonts
   * and media, and GET by fetch or XMLHttpRequest, over https on its default port, from a host that is a name
   * and not a local or private one. Navigation, and every other request to another origin, is still refused.
   * Default false: the page asks nothing of another origin, as before this setting existed. Not checked in the
   * browser, either way: where a name resolves to, and where a redirect in the answer to a read goes (one of the
   * application's own images, say, sent on to another host). The browser follows those itself; refusing them is
   * for a filter on the network it runs on.
   */
  thirdPartyAssets: z.boolean().default(false),
  /**
   * Test accounts the engine may create through the application's own sign-up: "none", or "sign-up". With
   * "sign-up", discovery signs up one account and maps what it sees signed in, and a scenario may ask for a
   * "new-account" fixture: a fresh synthetic identity the engine makes up, which the scenario registers through the
   * application's interface. Only for an environment its operator has marked as a test environment, where writes
   * are "all": the manifest is refused otherwise. Default "none", as before this setting existed.
   */
  testAccounts: z.enum(["none", "sign-up"]).default("none"),
  /**
   * What the run may do on the website, as the person who started it stated it: "read_only" (pages are opened and
   * read; nothing is submitted) or "functional" (the run may also make test accounts, sign in with them, submit forms
   * and pay with a provider's test card, within the engine's write limits). Either one also paces the run's actions,
   * stops it when the website refuses it or puts a bot challenge in its way, and keeps it from deleting, paying for
   * real or sending to anyone (`safeguards.ts`). "read_only" needs writes "none" and no test accounts; "functional"
   * needs writes other than "none". Absent: no safeguards, and exactly the behaviour a run had before scopes existed,
   * whatever the other settings are (`scopeOf`): nothing is derived from them. The dashboard states a scope for every
   * URL-first run, and checks that the engine held the run to it.
   */
  scope: z.enum(["read_only", "functional"]).optional(),
  /**
   * Where on the application the run starts: a path, with a query if the address given has one, on the origin of
   * `baseUrl` (`START_PATH`). Discovery opens it first and maps outward from it, and every scenario starts there
   * unless what it tests says otherwise. The report records its path alone (`RunReport.environment.startPath`).
   * Absent: the run starts at "/", exactly as it did before this setting existed. Like `scope`, the dashboard states
   * it for a URL-first run whose address names a page.
   */
  startPath: z
    .string()
    .max(START_PATH_LIMIT)
    .refine(isStartPath, 'a start path is a path on the application, such as "/guides/start?lang=en": it begins with one "/", and has no scheme, host, fragment, "." or ".." segment, backslash, space or control character')
    .optional(),
  discovery: z
    .object({
      /** Extra link text or path fragments never to follow. */
      deny: z.array(z.string()).default([]),
      maxPages: z.number().int().positive().default(12),
    })
    .default({ deny: [], maxPages: 12 }),
})
  // Fixtures are made, and discovery signs in, with requests the write policy would refuse in a browser: a fixture
  // is sent by the engine itself, outside the browser's filter. So with a write policy other than "all", a fixture
  // or a sign-in request that writes must be one the policy allows, or the manifest says two things at once.
  .superRefine((manifest, issues) => {
    // Whatever the start path's own form, where it leads is decided as the browser decides it, against the base URL.
    if (manifest.startPath !== undefined && startAddress(manifest) === undefined) {
      issues.addIssue({ code: "custom", path: ["startPath"], message: START_PATH_REFUSED });
    }
    if (manifest.testAccounts === "sign-up" && manifest.writes !== "all") {
      issues.addIssue({ code: "custom", path: ["testAccounts"], message: 'creating test accounts through sign-up needs writes "all": a test environment' });
    }
    if (manifest.scope === "read_only" && (manifest.writes !== "none" || manifest.testAccounts !== "none")) {
      issues.addIssue({ code: "custom", path: ["scope"], message: 'a read-only run needs writes "none" and testAccounts "none": it submits nothing' });
    }
    if (manifest.scope === "functional" && manifest.writes === "none") {
      issues.addIssue({ code: "custom", path: ["scope"], message: 'a functional run submits forms, which writes "none" refuses' });
    }
    if (manifest.writes === "all") return;
    for (const [name, fixture] of Object.entries(manifest.fixtures)) {
      let pathname: string;
      try {
        pathname = new URL(fixture.path, "http://fixture.invalid").pathname;
      } catch {
        pathname = fixture.path;
      }
      if (!writeAllowed(manifest.writes, fixture.method, pathname)) {
        issues.addIssue({ code: "custom", path: ["fixtures", name], message: `the fixture's ${fixture.method} ${pathname} is a write that "writes" does not allow` });
      }
    }
    manifest.signIn.allow.forEach((pattern, index) => {
      if (!patternWithin(manifest.writes, pattern)) {
        issues.addIssue({ code: "custom", path: ["signIn", "allow", index], message: `"${pattern}" is a write that "writes" does not allow` });
      }
    });
  });
export type Manifest = z.infer<typeof Manifest>;

// ---- execution records ------------------------------------------------------

/** One executed tool call. `input` alone is enough to replay it. */
/**
 * What kind of failure a step that did not work met, decided by code from where the error came from, never from its
 * words. "form": the executor named a tool it does not have, or gave input the tool does not take, so nothing was
 * done. "not-found": the page had no element, or more than one, that fits what the executor named, so nothing was
 * done. "timeout": the browser waited for the page and its time ran out. "browser": the browser could not do it on
 * the page. "refused": the engine declined the step, or found nothing it could record, by one of its own rules.
 * "internal": a fault of the engine itself. "not-informative": the comparison would rest on two empty readings (a count
 * of 0 compared with an expected value made only of counts that read 0), which says nothing about the behaviour under
 * test, so nothing was recorded. None of them is a finding about the application.
 */
export const StepFailure = z.enum(["form", "not-found", "timeout", "browser", "refused", "internal", "not-informative"]);
export type StepFailure = z.infer<typeof StepFailure>;

export const Step = z.object({
  tool: z.string(),
  input: z.unknown(),
  ok: z.boolean(),
  summary: z.string(),
  /** The executor's stated reason for the step. Informational only. */
  rationale: z.string().optional(),
  /** For a step that did not work: what kind of failure it met. */
  failure: StepFailure.optional(),
  /**
   * Set by code on a fill or select step that worked, when the value it entered may be shown to people: it came from
   * no secret or test account, the field is not one for personal details or credentials, and the value does not look
   * like either. Absent means the value is hidden, which is the default.
   */
  shown: z.literal(true).optional(),
  /** In a test that several browsers shared at the same time (`agent/team.ts`): which of them took the step, counted from 1. Absent where there was one. */
  browser: z.number().int().positive().optional(),
});
export type Step = z.infer<typeof Step>;

/** One value of a sequence as it was read, and the number taken from it. */
export const SequenceValue = z.object({ raw: z.string(), value: z.number() });
export type SequenceValue = z.infer<typeof SequenceValue>;

/**
 * What stands behind one comparison, assembled by code at the moment it was
 * made. It does not depend on the step listing, and nothing in it is written
 * by a model. Identities are fixture aliases; secrets never enter it.
 */
export const Evidence = z.object({
  /** The step of the scenario at which the comparison was made. */
  step: z.number(),
  /** The approved requirement the expected value rests on. */
  requirement: z.object({ id: z.string(), sourceId: z.string().optional(), quote: z.string().optional() }).optional(),
  /** The expected value as the plan fixed it, and for a formula the observations it was computed from. */
  expected: z.object({ literal: z.union([z.number(), z.string()]).optional(), formula: z.string().optional(), kind: z.string(), unit: z.string().optional() }),
  /** Whose credentials were last entered in this browser session: a fixture alias, and the step. */
  actor: z.object({ alias: z.string(), step: z.number() }).optional(),
  /** What was looked at: the page, or the API call whose response was read. */
  resource: z.object({
    page: z.string().optional(),
    request: z.object({ step: z.number(), method: z.string(), path: z.string(), status: z.number(), body: z.string().optional() }).optional(),
  }),
  /** Observations the comparison used: the state read earlier, each at its declared moment. */
  before: z.array(z.object({ name: z.string(), when: z.string().optional(), value: z.number(), step: z.number().optional() })),
  /** The last step before the comparison that could change the application's state. */
  action: z.object({ step: z.number(), tool: z.string(), what: z.string() }).optional(),
  /** How the thing compared was identified. */
  target: z.object({
    locatedBy: z.string(),
    within: z.string().optional(),
    /** For a count: where it was counted and how many elements of that kind the place holds in all. */
    scope: z.string().optional(),
    /** For a count: how many items were shown, which is what was counted, and how many were present in the page in all. */
    shown: z.number().optional(),
    present: z.number().optional(),
    matched: z.number().optional(),
    visible: z.boolean().optional(),
    element: z.object({ tag: z.string(), role: z.string().optional(), context: z.string().optional() }).optional(),
  }),
  /** The text as read, before a pattern or a unit conversion. */
  raw: z.string().optional(),
  /**
   * For numbers_ascending and numbers_descending: the values read, one from each item, in the sequence the page shows
   * the items, each as it is written (its number with its unit) and as a number. `read`: how many values were read;
   * `values` keeps the first SEQUENCE_KEPT of them. `items`: how many items the list holds in all, read or not (one
   * hidden, or moved out of sight, is not read). `breaksAt`: on a result code decided and found against the direction,
   * the position (from 1, in the sequence read) of the first value that runs against it. `items` and `breaksAt` are
   * absent in runs made before code decided the direction.
   */
  sequence: z
    .object({
      read: z.number(),
      values: z.array(SequenceValue),
      items: z.number().optional(),
      breaksAt: z.number().optional(),
    })
    .optional(),
});
export type Evidence = z.infer<typeof Evidence>;

/** How many values of a sequence its evidence keeps. */
export const SEQUENCE_KEPT = 100;

/**
 * What a reading of a list must show before code decides the direction its values run in (owner's decision of
 * 14 December 2026). Every reading is of one list or table, in the sequence the page shows it, with at least three values
 * that are not all the same, each one number of one kind; a reading that cannot be made so is refused and records
 * nothing. A reading made so is decided by code only where also:
 *
 *   every-item-read      every item the list holds was read: none hidden or moved out of sight;
 *   unambiguous-numbers  the values themselves show which mark is the decimal one, not only the language the page declares;
 *   not-circular         the target that found the values names none of the values read;
 *   enough-values        at least three values (a reading of fewer is refused before this);
 *   not-all-equal        not every value the same (likewise refused before this);
 *   break-not-at-an-end  the direction does not break only at the first or the last value, where an item of another
 *                        kind may be set;
 *   no-advertising-item  leaving out the items that carry a mark of advertising does not change the outcome.
 */
export const SequenceSafeguard = z.enum(["every-item-read", "unambiguous-numbers", "not-circular", "enough-values", "not-all-equal", "break-not-at-an-end", "no-advertising-item"]);
export type SequenceSafeguard = z.infer<typeof SequenceSafeguard>;

/**
 * What a check of a list's direction read when the reading did not meet every safeguard of `SequenceSafeguard`:
 * recorded as an observation and never compared. The assertion has no result, so it can make no scenario passed or
 * failed. `unmet` says which safeguards the reading did not meet, each with fixed words that say why and quote nothing
 * the page shows; absent in runs made before code decided the direction, when every reading was an observation. The
 * picture is of the list.
 */
export const SequenceObservation = z.object({
  assertionId: z.string(),
  evidence: Evidence,
  unmet: z.array(z.object({ safeguard: SequenceSafeguard, detail: z.string() })).optional(),
  screenshot: z.string().optional(),
  noScreenshot: z.string().optional(),
});
export type SequenceObservation = z.infer<typeof SequenceObservation>;

export const AssertionResult = z.object({
  assertionId: z.string(),
  expected: z.union([z.number(), z.string()]),
  actual: z.union([z.number(), z.string()]),
  pass: z.boolean(),
  target: z.unknown(),
  /** The number as it was read, when it was converted to the assertion's unit before comparing. */
  readAs: z.number().optional(),
  /** For a mismatch: what stands behind it besides this one reading. Set by code after the run. */
  standing: z.enum(["state", "corroborated", "re-resolved", "single"]).optional(),
  evidence: Evidence.optional(),
  /** The picture behind the result: of the page when its value was read. */
  screenshot: z.string().optional(),
  /** Why there is no picture, in the engine's own words, when there is none. */
  noScreenshot: z.string().optional(),
});
export type AssertionResult = z.infer<typeof AssertionResult>;

/** Why an executor could not go on. Only the first is about the application. */
/** The causes the executor may give when it ends a scenario as blocked (the `finish` tool). */
export const ExecutorBlockedCause = z.enum(["application-error", "cannot-operate", "missing-capability", "test-data"]);
/**
 * Why a scenario was blocked. The executor's own causes, and the engine's: "target-access-refused", when the target
 * answered the engine's own first request, made with the target access the run was given, with 401 or 403. The
 * executor can never give that one.
 */
export const BlockedCause = z.enum([...ExecutorBlockedCause.options, "target-access-refused"]);
export type BlockedCause = z.infer<typeof BlockedCause>;

/**
 * An error the application answered with during a scenario. "response": an
 * HTTP status of 500 or above to a request that followed a user action,
 * noted by code. "page": error text the executor pointed at and code read.
 */
export const ApplicationError = z.object({
  step: z.number(),
  source: z.enum(["response", "page"]),
  actor: z.object({ alias: z.string(), step: z.number() }).optional(),
  action: z.object({ step: z.number(), tool: z.string(), what: z.string() }).optional(),
  request: z.object({ method: z.string(), path: z.string(), status: z.number() }).optional(),
  page: z.string().optional(),
  locatedBy: z.string().optional(),
  text: z.string(),
});
export type ApplicationError = z.infer<typeof ApplicationError>;

export const ErrorSignal = z.object({
  step: z.number(),
  actor: z.object({ alias: z.string(), step: z.number() }).optional(),
  action: z.object({ step: z.number(), tool: z.string(), what: z.string() }),
  page: z.string(),
  text: z.string(),
});
export type ErrorSignal = z.infer<typeof ErrorSignal>;

/**
 * "errored": the scenario could not reach its comparisons because the
 * application itself answered with an error, and the same steps met the same
 * error again without a model. Not a mismatch, and not a gap of the test.
 */
export const Verdict = z.enum(["passed", "failed", "errored", "blocked", "unverified"]);
export type Verdict = z.infer<typeof Verdict>;

/** `byExecutor`: the executor declared it with finish, and `reason` is its own words. */
export type Outcome =
  | { kind: "completed"; reason: string; byExecutor?: true }
  | { kind: "blocked"; reason: string; cause?: BlockedCause; byExecutor?: true }
  /** The run ended without the executor declaring an outcome. */
  | { kind: "stopped"; reason: string };

export type Usage = { model: string; inputTokens: number; outputTokens: number; turns: number };

export type ScenarioResult = {
  scenarioId: string;
  title: string;
  mode: "agent" | "replay";
  /** What chose the steps: a model id, or how an external model was attached. */
  driver?: string;
  verdict: Verdict;
  reason: string;
  /**
   * The executor's own words, when it ended the scenario with finish. Informational only: the verdict never depends
   * on them. `reason` holds them among the engine's words; this holds them alone, so that a reader can tell whose
   * words are whose. Absent when the engine ended the scenario.
   */
  executorReason?: string;
  environment: {
    baseUrl: string;
    deployedSha?: string;
    expectedSha?: string;
    /** How the commit was established when the application cannot report it. */
    commitEstablished?: string;
  };
  assertionResults: AssertionResult[];
  /**
   * Checks of a list's direction whose reading did not meet every safeguard (`SequenceSafeguard`), each recorded as an
   * observation of the values read and not compared: their assertions are not in `assertionResults`, and the verdict's
   * reason says so and why. A reading that met them all is a result in `assertionResults`, decided by code.
   */
  sequenceObservations?: SequenceObservation[];
  /**
   * Comparisons taken out of the verdict because two attempts, each locating
   * the value its own way, disagreed about them. They stay on record here.
   */
  setAside?: { assertionId: string; expected: number | string; actual: number | string; target: unknown; otherActual: number | string; otherTarget: unknown }[];
  /** Errors the application answered with, in the sequence they were met. */
  applicationErrors?: ApplicationError[];
  /**
   * Why the scenario was blocked, when a cause is known: the executor's own (it said it could not go on), or the
   * engine's ("target-access-refused": the target refused the access the run was given; nothing was executed).
   */
  blockedCause?: BlockedCause;
  /**
   * Text that appeared after a user's action and reads like a failure of the
   * application. Noted by code from the words alone, so it is a lead and
   * never a finding: it changes no verdict unless the executor shows where it is
   * and the same steps show it again.
   */
  errorSignals?: ErrorSignal[];
  observations: Record<string, number>;
  /** Observations that hold text, such as a status read at one moment. */
  textObservations?: Record<string, string>;
  steps: Step[];
  /**
   * What the browser showed and said, when the run asked for it to be
   * collected: a picture and a time for each step, console errors, failed
   * requests. Evidence of what happened; no verdict rests on it.
   */
  capture?: import("./execute/capture.ts").Capture;
  evidence: { trace?: string; dir: string };
  usage?: Usage;
  startedAt: string;
  durationMs: number;
  /**
   * For a run held to safeguards (`Manifest.scope`): the safeguard that stopped this scenario, if one did (its verdict
   * is then "blocked": couldn't test), what it created on the website, and what the page sent by itself that the
   * record names (`PageRequest`).
   */
  safeguards?: import("./execute/safeguards.ts").ScenarioSafeguards;
};

// ---- ingestion --------------------------------------------------------------

export type Ticket = {
  key: string;
  summary: string;
  description: string;
  comments: { author: string; created: string; body: string; id?: string; authorId?: string; updated?: string }[];
  /** Jira's numeric issue id, and who reported the issue, when the record carries them. */
  id?: string;
  reporter?: { name: string; accountId?: string };
  updated?: string;
};

export type PullRequest = {
  repo: string;
  number: number;
  title: string;
  body: string;
  headSha: string;
  headRef: string;
  baseRef: string;
  baseSha?: string;
  /** "owner/name" of the repository the head branch lives in. */
  headRepo?: string;
  draft?: boolean;
  files: { path: string; status: string; additions: number; deletions: number; patch?: string }[];
};

export type Doc = { path: string; text: string };

/** Everything read before any model is involved. */
export type RunContext = {
  ticket: Ticket;
  pullRequest: PullRequest;
  /** Approved documents, as read at the protected revision. */
  docs: Doc[];
  /** The same documents as the pull request has them. Never authoritative by themselves. */
  headDocs: Doc[];
  protectedRevision: string;
  /** Every text of the run with the trust level code assigned to it. */
  sources: SourceRecord[];
  /** What the pull request changes in the documents that count as requirements. */
  docChanges: DocChange[];
  /** How approval commands on the pull request were judged. */
  approvals: ApprovalDecision[];
  /** Things a reader must know about how trust was assigned. */
  authorityNotices: string[];
  /** Material left out to stay within the size budget. Never silent. */
  omitted: string[];
};

// ---- discovery --------------------------------------------------------------

export type AppMap = {
  views: {
    /** "anonymous", or the alias of the account that was signed in. */
    as: string;
    signedIn: boolean;
    pages: { path: string; title: string; snapshot: string }[];
    /** Same-origin requests the pages made while being viewed. */
    requests: { method: string; path: string; status: number }[];
    skippedLinks: string[];
  }[];
};

// ---- analysis and plan (shapes the model fills in) ----------------------------

/** What the analyst model returns. It names a source and quotes it; it has no field for trust. */
export const AnalysisDraft = z.object({
  featureSummary: z.string(),
  requirements: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      kind: z.enum(["documented", "inferred"]),
      /** Id of the one source the quote is copied from. Empty for inferred requirements. */
      sourceId: z.string(),
      /** Exact text copied from that source. Empty for inferred requirements. */
      quote: z.string(),
      /**
       * Only for statements quoted from pull-request material: how the
       * statement relates to the approved requirements.
       */
      relation: z.enum(["none", "consistent", "contradicts", "adds", "removes"]),
      /** The approved requirement the relation refers to, or empty. */
      relatedRequirementId: z.string(),
      /**
       * Inputs, boundaries and results the source itself names for this
       * requirement, each with the exact words it is named in. Absent or
       * empty when the source names none.
       */
      examples: z.array(z.object({ input: z.string(), expected: z.string(), quote: z.string() })).optional(),
    }),
  ),
  ambiguities: z.array(
    z.object({
      id: z.string(),
      question: z.string(),
      why: z.string(),
      relatedRequirementIds: z.array(z.string()),
      /**
       * Autonomous runs only: the reading of the criteria the run goes on with, in one sentence. It may decide what a
       * word of the criteria refers to, or where and when a value is read; it never supplies an expected value, and
       * never takes one from what the application does or shows.
       */
      assumption: z.string().optional(),
      /** Autonomous runs only: true when no reading is reasonable without the requirement owner's answer. */
      needsAnswer: z.boolean().optional(),
    }),
  ),
  risks: z.array(
    z.object({
      id: z.string(),
      description: z.string(),
      basis: z.string(),
      relatedRequirementIds: z.array(z.string()),
    }),
  ),
  /**
   * Rules in an earlier approved source that a later approved source
   * replaces. A proposal only: code checks the sources, their sequence and
   * the text before anything is retired.
   */
  supersessions: z.array(
    z.object({
      /** Exact text of the replaced rule, copied from the earlier source. */
      retiredText: z.string(),
      retiredSourceId: z.string(),
      /** The later approved source that replaces it. */
      bySourceId: z.string(),
    }),
  ),
  /** Pairs of approved requirements that cannot both hold and that no supersession settles. */
  contradictions: z.array(
    z.object({
      firstRequirementId: z.string(),
      secondRequirementId: z.string(),
      why: z.string(),
    }),
  ),
});
export type AnalysisDraft = z.infer<typeof AnalysisDraft>;

export type Requirement = {
  id: string;
  text: string;
  /**
   * documented  quoted from an authoritative source; may set an expected value
   * claimed     quoted from pull-request or unverified material; never sets one
   * inferred    no verifiable quote
   */
  kind: "documented" | "claimed" | "inferred";
  quote: string;
  /** Set by code from the source record the quote was verified against. */
  sourceId?: string;
  trust?: Trust;
  origin?: string;
  relation?: "none" | "consistent" | "contradicts" | "adds" | "removes";
  relatedRequirementId?: string;
  /** Present only in analyses recorded before sources had ids. */
  sourceType?: string;
  /**
   * Set by code when this approved requirement contradicts another and no
   * verified supersession says which holds. It cannot set an expected value
   * until a requirement owner settles it.
   */
  contested?: boolean;
  /**
   * What the source itself names for this requirement: an input, a boundary
   * or a result, in the source's own words. Kept only where code found the
   * words in the source and the input in the words. They are tracked one by
   * one: a requirement with four examples is not verified by three.
   */
  examples?: StatedExample[];
};

export type StatedExample = { id: string; input: string; expected: string; quote: string };

/** A disagreement between pull-request material and the approved requirements, or a change nobody accounted for. */
export type Conflict = {
  id: string;
  kind:
    | "contradiction"
    | "unstated-addition"
    | "removal"
    | "unclassified"
    | "rule-changed"
    | "change-not-analysed"
    /** Two approved requirements disagree and nothing verified says which holds. */
    | "authoritative-contradiction"
    /** A "Supersedes:" line that could not be honoured. */
    | "supersession-invalid";
  description: string;
  claimId?: string;
  requirementId?: string;
  docPath?: string;
};

export type Analysis = Omit<AnalysisDraft, "requirements" | "supersessions" | "contradictions"> & {
  requirements: Requirement[];
  /** Approved requirements the analyst reported as disagreeing. Kept so a replay finds the same conflicts. */
  contradictions?: AnalysisDraft["contradictions"];
  /** Every rule taken as replaced, after code checked it. Absent in runs made before precedence was enforced. */
  supersessions?: Supersession[];
  /** Computed by code. A run with any entry here cannot be reported as ready. */
  conflicts?: Conflict[];
  /**
   * Open questions the analysis raised that no planned scenario depends on and that need no answer of the requirement
   * owner's (`setAsideUnreferenced`), moved out of
   * `ambiguities` after planning. Their answers would change no expected value or verdict of the run, so they are not
   * put to the requirement owner as needing an answer. Same shape as an entry of `ambiguities`. Absent when there were
   * none, and in runs made before questions were set aside.
   */
  setAsideQuestions?: AnalysisDraft["ambiguities"];
};

/** Flat on purpose: easy for a model to fill and for code to check. */
export const PlanDraft = z.object({
  scenarios: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      basis: z.enum(["requirement", "risk"]),
      requirementIds: z.array(z.string()),
      riskIds: z.array(z.string()),
      intent: z.string(),
      /** Data to create through the application's interface first. Empty if none. */
      setup: z.string(),
      fixtures: z.array(z.object({ alias: z.string(), type: z.string() })),
      /**
       * Every value a formula uses, each recorded at ONE moment. The same value
       * read at two moments is two observations with two names.
       */
      observations: z.array(
        z.object({
          name: z.string(),
          what: z.string(),
          when: z.string(),
          unit: Unit,
          /** "text" for a value that is not a number, such as a status. Omit for a number. */
          type: z.enum(["number", "text"]).optional(),
        }),
      ),
      /**
       * Which approved requirement this scenario probes, and how. Used by code to choose
       * what runs when there are more scenarios than the limit.
       */
      focus: z.array(z.object({ requirementId: z.string(), aspect: z.enum(ASPECTS) })).optional(),
      status: z.enum(["runnable", "blocked"]),
      /** Why it cannot run, if blocked. Empty otherwise. */
      blockedReason: z.string(),
      ambiguityIds: z.array(z.string()),
      assertions: z.array(
        z.object({
          id: z.string(),
          description: z.string(),
          kind: AssertionKind,
          expectedNumber: z.number().nullable(),
          expectedText: z.string().nullable(),
          expectedFormula: z.string().nullable(),
          /** Unit of the expected value for numeric kinds; "plain" for anything that is not money. */
          unit: Unit,
          /** "heading" or "label" only when the requirement is about that wording itself. Omit for a value. */
          subject: Subject.optional(),
          /** Name of a declared observation, when the assertion is about that recorded value and not about the page at the time of checking. */
          actualObservation: z.string().nullable().optional(),
          requirementId: z.string(),
          /** Ids of other documented requirements this same comparison verifies. Empty if none. */
          alsoVerifies: z.array(z.string()),
          /** Ids of the stated examples of its requirement that this comparison runs. Empty or absent if none. */
          exampleIds: z.array(z.string()).optional(),
        }),
      ),
    }),
  ),
});
export type PlanDraft = z.infer<typeof PlanDraft>;

export type PlannedScenario = {
  scenario: Scenario;
  /** "deferred": runnable, but not chosen under the scenario limit. It stays in the plan whole. */
  status: "runnable" | "blocked" | "deferred";
  blockedReason: string;
  ambiguityIds: string[];
  riskIds: string[];
  /** Which approved requirement the scenario probes in which way, as the planner declared it and the validator kept it. */
  focus?: { requirementId: string; aspect: Aspect }[];
  /** Set by the selection: its rank among those chosen (absent if deferred), and what it adds. */
  selection?: { rank?: number; score: number; reasons: string[] };
};

export type Plan = {
  scenarios: PlannedScenario[];
  /** What validation changed or removed, and why. */
  notes: string[];
  /** Questions raised because the plan needed an expectation no source states. */
  clarifications: { scenarioId: string; question: string }[];
  /** Runnable scenarios the planner wrote that were dropped to respect the limit. */
  trimmedRunnable?: number;
  /** How the scenarios that run were chosen from the candidates. */
  selection?: { cap: number; candidates: number; policy: "coverage" | "as planned"; boundaryGaps: string[]; exampleGaps?: string[] };
};

// ---- the whole run ----------------------------------------------------------

export type RunReport = {
  ticketKey: string;
  pullRequest: { repo: string; number: number; headSha: string; title: string };
  environment: {
    baseUrl: string;
    /**
     * The manifest's start path (`Manifest.startPath`), where the run started: its path alone, never its query, as the
     * run records any path. Absent when the manifest gives none and the run started at "/".
     */
    startPath?: string;
    deployedSha?: string;
    /** How the commit was established when the application cannot report it. */
    commitEstablished?: string;
    /** Whether every scenario ran against its own freshly started application. */
    instances?: "shared" | "per-scenario";
  };
  driver: string;
  context: {
    docs: string[];
    changedFiles: string[];
    omitted: string[];
    /** Every source with its trust level and origin; texts are in context.json. */
    sources?: { id: string; kind: string; trust: Trust; origin: string; basis: string; sha256?: string; identity?: string }[];
    /** The requirement owners in force for this run, as read from the protected revision. */
    owners?: Authority["requirementOwners"];
    docChanges?: DocChange[];
    approvals?: ApprovalDecision[];
    authorityNotices?: string[];
    /** Commit the approved documents and the owner list were read from. */
    protectedRevision?: string;
  };
  analysis: Analysis;
  analysisNotes: string[];
  plan: Plan;
  results: ScenarioResult[];
  confirmations: Record<string, "reproduced" | "not reproduced" | "replay diverged">;
  timings: { stage: string; seconds: number }[];
  startedAt: string;
  /**
   * Who decided what to test and how, in this run:
   *   autonomous  a live model analysed, planned and executed
   *   replay      an earlier autonomous run's scenarios were re-run
   *   recorded    no live model; an earlier run's decisions were replayed
   */
  executionMode?: "autonomous" | "replay" | "recorded";
  /**
   * How open questions about the requirements were handled. "assume": nobody could answer before the run, so each
   * was given a stated working assumption and only a question that needs the requirement owner blocked anything.
   * "ask" (or absent, for runs made before this existed): every open question blocked what depended on it.
   */
  questions?: "assume" | "ask";
  /** Model spend and the limits it ran under. Absent for runs made before budgets existed. */
  usage?: UsageSummary;
  /** Why the run ended early, if it did. */
  stopped?: string;
  /**
   * Scenarios re-run on the escalation model because their first run gave no
   * trustworthy verdict. A failure that repeats and rests on more than one
   * page observation is never among them.
   */
  escalations?: {
    scenarioId: string;
    why: string;
    before: string;
    after: string;
    kept: "escalated run" | "first run";
    /**
     * The escalated run's own repeat without a model, for one that passed or failed: whether the same steps came to the
     * same verdict. A pass, like a failure, replaces the first result only if its repeat reproduced it. Absent where
     * there was no repeat, and in runs made before passes were repeated.
     */
    repeat?: "reproduced" | "not reproduced" | "replay diverged";
    /** The run whose result was NOT kept, whole: its reason, steps and comparisons stay inspectable. */
    other?: ScenarioResult;
  }[];
  /** Fingerprint of every authoritative source, to tell whether requirements changed between runs. */
  ticketHash?: string;
  /**
   * What every scenario's browser in this run was held to, from the manifest: the writes it could send, whether
   * its page was kept on the application, and whether it could load what it renders with from elsewhere. A retest
   * records its own, which can differ from the run it repeats. Absent for runs made before it was recorded.
   */
  browserPolicy?: { writes: Writes; confine: boolean; thirdPartyAssets: boolean };
  /** Set when this run re-ran an earlier run's scenarios instead of planning afresh. */
  retestOf?: {
    headSha: string;
    rows: { scenarioId: string; before: string; after: string; how: "replay" | "model" }[];
  };
  /**
   * The safeguards every browser of the run was held to, for a run that has them (`Manifest.scope`): its scope, the
   * limits, the user-agent suffix, how many actions and refusals there were, the stop that ended the run if one did,
   * and everything the run created on the website, each with the step that made it.
   */
  safeguards?: import("./execute/safeguards.ts").RunSafeguards;
};
