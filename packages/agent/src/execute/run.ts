import { hostEnv } from "../hostenv.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type Request } from "playwright";
import type { Driver } from "../drivers/driver.ts";
import type { Stage } from "../routing.ts";
import { createFixtures, deployedSha } from "../env.ts";
import { renderReport } from "../report/markdown.ts";
import type { Analysis, Manifest, Scenario, ScenarioResult, Step, Usage } from "../schema.ts";
import { startAddress } from "../schema.ts";
import { scrubStrings, SecretVault } from "../secrets.ts";
import { accessSecrets, engineFetch, type TargetAccess } from "../target-access.ts";
import { isNewAccount, NEW_ACCOUNT_NOTE, newIdentity } from "../test-accounts.ts";
import { briefing, SYSTEM } from "./briefing.ts";
import { endCapture, startCapture, startCovering } from "./capture.ts";
import { typedHidden, type LiveAttempt, type LiveLog } from "../live.ts";
import type { EvidenceRoute } from "./kept.ts";
import { replaySteps } from "./replay.ts";
import { withoutPreloading } from "./preloading.ts";
import { localAddress, networkFilter, UNSEEN_SENDS_REMOVED } from "./request-policy.ts";
import { ALL_TOOLS, forgetShown, noteResponse, SEQUENCE_OBSERVED, suppliedOf, testDataOf, watchRequests, type Session } from "./tools.ts";
import { computeVerdict } from "./verdict.ts";
import { identifiedUserAgent, SessionGuard, type Safeguards } from "./safeguards.ts";

/** What the caller provides about the application beyond its manifest. Built by trusted code. */
export type AppAccess = {
  /**
   * How the caller itself established which commit is running. Used only
   * for applications that have no version endpoint: without it, a scenario
   * for such an application is not executed.
   */
  commitEstablished?: string;
  /** Starts an application of its own for one scenario; `release` stops it. */
  instance?: (label: string) => Promise<{ baseUrl: string; release: () => Promise<void> }>;
  /**
   * Headers that let the run past the target's deployment protection, for the target's origin alone
   * (`target-access.ts`). A scenario whose application is elsewhere (an instance of its own) sends them nowhere.
   */
  access?: TargetAccess;
};

export type SessionOptions = {
  scenario: Scenario;
  manifest: Manifest;
  outDir: string;
  app?: AppAccess;
  /** If set, the environment must report this commit or nothing is executed. */
  expectedSha?: string;
  /**
   * State-changing requests allowed out of the browser. Default: all. With anything but "all", no WebSocket is
   * opened, and the page is not given the ways of sending that the request filter cannot see (`UNSEEN_SENDS_REMOVED`),
   * as in a run held to safeguards (`guard`).
   */
  writes?: Session["writes"];
  /**
   * Keeps the page on the application's own origin: service workers are off,
   * a WebSocket to any other host is closed, the ways of sending the request
   * filter cannot see are taken from the page, and a replay stops as soon as
   * the page is found anywhere else. For runs whose target or steps are not
   * the caller's own. A redirect elsewhere is refused or seen as the request
   * filter says (`networkFilter`); what it cannot see is for the network the
   * browser runs on.
   */
  confine?: boolean;
  /**
   * Lets a page load the scripts, styles, images, fonts and media it renders with, and make GET reads, from other
   * origins: see `browserRequestAllowed`. In a run held to safeguards (`guard`), a read the page sends by itself,
   * outside the run's actions, may be any GET or HEAD, a frame from another origin among them
   * (`SessionGuard.pageRead`). Navigation stays on the application, and nothing but a GET or HEAD goes anywhere else.
   * Off unless asked for. Either way a redirect in the answer to a read that is not a frame's is followed by the
   * browser unchecked (`networkFilter`).
   */
  thirdPartyAssets?: boolean;
  /** For a run whose plan is not the engine's own: see `Session.untrustedPlan`. */
  untrustedPlan?: boolean;
  /** Collect a picture and a time for each step, console errors and failed requests. Off unless asked for. */
  capture?: boolean;
  /** With `capture`: the trusted list of paths an endpoint may be named by. With none, no endpoint is named. */
  evidenceRoutes?: readonly EvidenceRoute[];
  /** Reports each step to a live log as it is taken, with a covered picture of the page (`live.ts`). */
  live?: { log: LiveLog; attempt: LiveAttempt; typed?: string[] };
  /**
   * The values entered hidden so far in the run, one list shared by every scenario it carries out: a value hidden in
   * one scenario is hidden wherever a later one enters it (`Session.hiddenEntries`). Each scenario adds to it.
   */
  hidden?: string[];
  /**
   * The approved text the scenario rests on (its requirements as their sources state them). With the scenario's own
   * words (unless the plan is untrusted), a value it states verbatim may be shown when entered (`Session.approvedText`).
   */
  approvedText?: string[];
  /** The size of the page. Left to the browser when absent. */
  viewport?: { width: number; height: number };
  /**
   * The page is a phone's (the agent core's phone: `agent/device.ts`): it is told that it can be touched and that nothing
   * hovers over it, its screen is `screen`, and the browser names the phone of `userAgent` to the website
   * (`phoneUserAgent`). Every picture has one dot to a pixel of the page all the same.
   */
  phone?: { screen: { width: number; height: number }; userAgent: string };
  /** Says whether the time allowed has run out. A replay asks before every step. */
  expired?: () => boolean;
  /**
   * The run's safeguards, shared by all its scenarios, and which attempt this is (`safeguards.ts`). Absent for a run
   * whose manifest means none, which keeps the behaviour it had.
   */
  guard?: { safeguards: Safeguards; attempt: LiveAttempt; /** One agent's whole test: a refusal does not end it (`SessionGuard`). */ continues?: boolean };
};

export type OpenSession = {
  session: Session;
  browser: Browser;
  manifest: Manifest;
  /** Fixture data as the model may see it: secrets replaced by placeholders. */
  fixtures: Record<string, unknown>;
  sha?: string;
  expectedSha?: string;
  commitEstablished?: string;
  /** The application server's current date (UTC), from its response headers. */
  serverDate?: string;
  startedAt: Date;
};

/**
 * What the manifest says a scenario's browser may do: which writes may leave it, whether its page is confined to
 * the application, and whether it may load what it renders with from elsewhere. Given to every scenario a run,
 * retest or single-scenario command carries out, repeats included.
 */
export function manifestPolicy(manifest: Manifest): Required<Pick<SessionOptions, "writes" | "confine" | "thirdPartyAssets">> {
  return { writes: manifest.writes, confine: manifest.confine, thirdPartyAssets: manifest.thirdPartyAssets };
}

/** The browser's environment: the engine-wide allow-list, never the engine's own environment. */
export const browserEnv = hostEnv;

/**
 * Starts an isolated browser for one scenario, checks the environment and
 * prepares fixtures. If the scenario cannot start, `session.outcome` is
 * already set and nothing further should be executed.
 */
export async function openSession(options: SessionOptions): Promise<OpenSession> {
  const { scenario, manifest, outDir } = options;
  const startedAt = new Date();
  await mkdir(outDir, { recursive: true });

  // The browser renders untrusted pages. It gets a minimal environment, so
  // nothing the engine holds (model key, tokens) is in a process that parses
  // content from the application under test.
  const browser = await chromium.launch({ env: browserEnv(process.env) });
  // In a run held to safeguards (a scope), the browser says who it is: its own user-agent, unchanged, with
  // ReleaseProof's suffix added. Nothing else the browser says about itself changes, and it never claims to be another
  // browser. A run with no scope sends the browser's own user-agent, as before. A phone's session is the one that names
  // another device than the one it runs on: the phone, and with it the same browser, version and suffix as ever.
  const own = options.guard || options.phone ? await realUserAgent(browser) : undefined;
  const device = own !== undefined && options.phone ? phoneUserAgent(options.phone.userAgent, own) : own;
  const userAgent = device !== undefined && options.guard ? identifiedUserAgent(device) : device;
  const context = await browser.newContext({ baseURL: manifest.baseUrl, ...(userAgent ? { userAgent } : {}), ...(options.confine ? { serviceWorkers: "block" as const } : {}), ...(options.viewport ? { viewport: { ...options.viewport } } : {}), ...(options.phone ? { hasTouch: true, screen: { ...options.phone.screen } } : {}) });
  const origin = new URL(manifest.baseUrl).origin;
  // Access headers for this application's own origin, if it is theirs; sent nowhere otherwise.
  const access = options.app?.access !== undefined && options.app.access.origin === origin ? options.app.access : undefined;
  // A page the request filter answers itself (a navigation: see `networkFilter`) comes from no network address, so
  // Chromium counts it as public and keeps it from local and private addresses (Local Network Access), its own
  // application's WebSocket among them. An application at a local or private address reached them before; its own
  // origin is given them back. Any other is not: its page is public however it is answered.
  if (localAddress(new URL(origin))) await context.grantPermissions(["local-network-access"], { origin });
  // A worker shared between pages, a request put by for later, a beacon and a request kept alive past its page are
  // sent where the request filter below does not see them, and so is anything a page sends as it is being left.
  // Where the run limits what may be sent, the page is not given them, and is not told that it is being left: see
  // `UNSEEN_SENDS_REMOVED`. So in every run held to safeguards too, whose every write is refused or counted.
  const held = (options.writes ?? "all") !== "all" || options.confine === true || options.guard !== undefined;
  if (held) await context.addInitScript(UNSEEN_SENDS_REMOVED);
  // A browser trace holds pictures and copies of every page, with nothing covered. A run that collects what may
  // leave the machine does not record one, so that there is none to upload or expose by mistake. Nor does a run with
  // access headers: a trace records the headers of what is sent, and so would hold their secret.
  const traced = !options.capture && access === undefined;
  if (traced) await context.tracing.start({ screenshots: true, snapshots: true });

  const session: Session = {
    scenario,
    baseUrl: manifest.baseUrl,
    context,
    page: await context.newPage(),
    outDir,
    observations: {},
    apiResponses: new Map(),
    assertionResults: [],
    steps: [],
    vault: new SecretVault(),
    writes: options.writes ?? "all",
    ...(options.untrustedPlan ? { untrustedPlan: true } : {}),
    ...(access ? { access } : {}),
    ...(traced ? { traced: true } : {}),
    ...(options.phone ? { phone: true as const } : {}),
    hiddenEntries: options.hidden ?? [],
    // The scenario's own words count only when the plan is the engine's own: a recorded plan's are not approved text.
    approvedText: [...(options.untrustedPlan ? [] : [scenario.title, scenario.intent, scenario.setup ?? ""]), ...(options.approvedText ?? [])].filter((text) => text.trim() !== ""),
  };
  for (const [name, value] of accessSecrets(access)) session.vault.withhold(`access.${name}`, value);
  // What the live log is given is scrubbed of the secret as it is written, whichever part of the engine wrote it.
  options.live?.log.withhold(accessSecrets(access).map(([, value]) => value));
  // So is the value of the cookie the target sets in answer to the access: it lets its holder past the protection.
  const withholdCookies = (values: string[]): void => {
    for (const value of values) session.vault.withhold("access.cookie", value);
    options.live?.log.withhold(values);
  };
  if (options.phone && userAgent !== undefined) await saysMobile(session, userAgent);
  // From the first request on, the page's open requests for data are counted, for a reading of a sequence to wait on.
  watchRequests(session);

  // A redirect that sends the page itself to another origin: the scenario cannot pass. The filter refuses the first
  // such redirect it sees; one the browser follows without asking it (after a first redirect to the application)
  // is seen here.
  const pageSentAway = (request: Request, to: string): void => {
    if (session.sentAway !== undefined || !request.isNavigationRequest()) return;
    try {
      if (request.frame() !== session.page.mainFrame()) return;
    } catch {
      // A request with no frame (a service worker's) is not the page's.
      return;
    }
    let there: string;
    try {
      there = new URL(to).origin;
    } catch {
      there = "an address that could not be read";
    }
    if (there !== origin) session.sentAway = there;
  };
  context.on("request", (request) => {
    if (request.redirectedFrom()) pageSentAway(request, request.url());
  });

  // The executor may only talk to the application under test, and only send
  // what the session's write policy permits; with `thirdPartyAssets`, a page may
  // also load what it renders with from elsewhere, and nothing more. The write
  // policy is read per request, so a session can be tightened while it runs.
  // Navigations and writes are sent by the filter itself, so that a redirect in
  // their answer is checked before the browser follows it (`networkFilter`).
  const thirdPartyAssets = options.thirdPartyAssets === true;
  const policy = () => ({ origin, writes: session.writes, thirdPartyAssets, ...(access ? { access } : {}) });
  // A request it refuses is also told to the run's safeguards, for a run that has them (below): what the page shows
  // without it is not what the application shows, and the scenario cannot be tested (`SessionGuard.refusedOnTheWay`).
  // The safeguards also tell it which reads the page sends by itself (`SessionGuard.pageRead`); without them, none is.
  // And they hear when a page is handed its answer, from which moment what it asks for is its own
  // (`SessionGuard.answering`). The access headers, for a run given them, are added by the filter alone, to the
  // application's own origin alone; the safeguards see each request before the filter, with or without them.
  await context.route(
    "**/*",
    networkFilter(
      policy,
      {
        redirectRefused: pageSentAway,
        refused: (request, why) => session.guard?.refusedOnTheWay(request, why),
        answering: (request) => session.guard?.answering(request),
        followed: (request, status, next) => session.guard?.followed(request, status, next) ?? true,
        accessCookies: withholdCookies,
      },
      (request) => session.guard?.pageRead(request) ?? false,
    ),
  );

  // Nor does the filter see what the browser loads ahead on a page's say-so (its preloading rules): in the same
  // runs, the page's rules are kept from the browser (`withoutPreloading`).
  if (held) await withoutPreloading(context);

  // A WebSocket is not a request: the filter above sees neither it nor what is sent through it. One is opened only
  // where every write may go: with writes "all", to the application's own host when the page is confined, and
  // anywhere when it is not (as before). With any other write policy none is opened, to the application or
  // elsewhere. The policy is read as each socket opens, as the filter reads it per request.
  // Nor is one opened in an agent's functional test, wherever it leads: what is sent through it could be neither
  // counted, nor held to the limits, nor told of.
  // Not seen here: a WebSocket a worker opens, whose requests Playwright routes but whose sockets it does not.
  // Closing those is for a filter on the network the browser runs on.
  const host = new URL(manifest.baseUrl).host;
  const unread = options.guard?.continues === true && options.guard.safeguards.scope === "functional";
  await context.routeWebSocket(/.*/, (socket) => {
    let same = false;
    try {
      same = new URL(socket.url()).host === host;
    } catch {
      same = false;
    }
    if (!unread && session.writes === "all" && (same || !options.confine)) return void socket.connectToServer();
    // Kept with what the run refused, where a session goes on after a refusal: the page may have waited on it.
    session.guard?.socketClosed(socket.url());
    void socket.close({ code: 1008, reason: unread ? "not opened in this test" : session.writes === "all" ? "not the application under test" : "not among the writes this run may send" });
  });

  // The run's safeguards see each request before the filter above does, and every answer.
  if (options.guard) {
    session.guard = new SessionGuard(options.guard.safeguards, session, options.guard.attempt, options.guard.continues ? { continues: true } : {});
    await session.guard.watch(policy);
  }

  if (options.confine) {
    // Every address the page commits to is seen here, also one it left again
    // before a step ended. The first that is elsewhere is remembered for good.
    session.page.on("framenavigated", (frame) => {
      if (frame !== session.page.mainFrame() || session.leftTo !== undefined) return;
      const address = frame.url();
      let seen: string;
      try {
        seen = new URL(address).origin;
      } catch {
        seen = "an address that could not be read";
      }
      if (seen === origin) {
        session.arrived = true;
        return;
      }
      // A blank page is where a browser starts. After the application was
      // open it is somewhere else: another window can put a blank page in
      // this one's place and write into it.
      if (address === "about:blank") {
        if (session.arrived) session.leftTo = "a blank page";
        return;
      }
      session.leftTo = seen;
    });
  }

  if (options.capture) startCapture(session, startedAt.getTime(), options.evidenceRoutes ?? []);
  if (options.live) {
    session.live = options.live;
    // Live pictures are covered as step pictures are, also where nothing else is collected.
    startCovering(session);
  }

  if (options.untrustedPlan) {
    // Another window can keep what was typed and hand it to a page opened later. There is one window.
    context.on("page", (other) => {
      if (other !== session.page) void other.close().catch(() => {});
    });
  }

  // What the application answers to a user's action is kept when it is an error.
  context.on("response", (response) => {
    noteResponse(session, response);
    // And whether the application accepted a change.
    try {
      const request = response.request();
      if (new URL(response.url()).origin !== origin) return;
      const method = request.method();
      if (method !== "GET" && method !== "HEAD" && response.status() < 400) suppliedOf(session).writes += 1;
    } catch {
      // A response whose request or frame is already gone says nothing here.
    }
  });

  let sha: string | undefined;
  let serverDate: string | undefined;
  let fixtures: Record<string, unknown> = {};
  // An application with no version endpoint cannot say which commit it is.
  // Then the caller's own knowledge of what it started stands in, if it has any.
  const commitEstablished = manifest.version ? undefined : options.app?.commitEstablished;
  try {
    sha = await deployedSha(context.request, manifest, access);
    await session.guard?.pace();
    // The engine's first look is at the page the run was given (`Manifest.startPath`), the home page where none was:
    // never at a page the run does not test. Its refusal counts once in the window, by its address, as a page's does.
    const first = startAddress(manifest) ?? new URL(manifest.baseUrl);
    const answer = await engineFetch(context.request, first.toString(), access);
    session.guard?.answeredOwn(answer.status(), `GET ${first.origin}${first.pathname}`);
    const header = answer.headers()["date"];
    if (header && !Number.isNaN(Date.parse(header))) serverDate = new Date(header).toISOString().slice(0, 10);
    if (access !== undefined && (answer.status() === 401 || answer.status() === 403)) {
      // With access given, a refusal of the engine's own request is the protection turning the access away (a wrong,
      // revoked or rotated secret), or the application refusing every visitor: either way nothing of the application
      // can be tested, and nothing is said of it.
      session.outcome = {
        kind: "blocked",
        cause: "target-access-refused",
        reason: `The target answered HTTP ${answer.status()} to the engine's own request made with the target access given: the preview's protection refused that access (it may be wrong, revoked or rotated), or the application refuses every visitor. Nothing was executed.`,
      };
    } else if (options.expectedSha && sha !== options.expectedSha && !commitEstablished) {
      session.outcome = {
        kind: "blocked",
        reason: manifest.version
          ? `The environment runs commit ${sha ?? "unknown"}, not ${options.expectedSha}. Nothing was executed.`
          : `The application has no version endpoint and nothing else establishes that it runs commit ${options.expectedSha}. Nothing was executed.`,
      };
    } else {
      // Accounts the application ships with need no request; the rest are created through its endpoints, except a
      // made-up identity (`testAccounts: "sign-up"`), which the scenario registers through the interface itself.
      const wanted = Object.entries(scenario.fixtures);
      const madeUp = wanted.filter(([, type]) => isNewAccount(type, manifest.testAccounts));
      const created = Object.fromEntries(wanted.filter(([, type]) => !manifest.accounts[type] && !isNewAccount(type, manifest.testAccounts)));
      // What the application answered can hold what it was sent: the withheld values are taken out before anything else sees it.
      const raw = scrubStrings(await createFixtures(context.request, manifest, scenario.id, created, access), (text) => session.vault.scrubWithheld(text));
      const extra = Object.fromEntries(
        Object.entries(created).map(([alias, type]) => [alias, manifest.fixtures[type]?.secretFields ?? []]),
      );
      fixtures = session.vault.maskFixtures(raw, extra);
      // A fresh identity on every attempt, its address and password behind placeholders: a repeat of the same steps
      // then signs up a new account of its own instead of the one the first attempt already registered. Where the run
      // has made as many test accounts as it may, a scenario that needs another is not started.
      session.guard?.declare(raw);
      session.guard?.needAccounts(madeUp.length);
      for (const [alias] of madeUp) {
        const identity = newIdentity();
        session.guard?.issue(identity.email);
        const masked = session.vault.maskFixtures({ [alias]: identity }, { [alias]: ["email"] })[alias] as Record<string, unknown>;
        fixtures[alias] = { ...masked, note: NEW_ACCOUNT_NOTE };
      }
      for (const [alias, type] of wanted) {
        const account = manifest.accounts[type];
        if (account) fixtures[alias] = { existingAccount: account.description, username: account.username, password: session.vault.declared(`${alias}.password`, account.password) };
      }
    }
  } catch (error) {
    session.outcome = { kind: "blocked", reason: `Environment error: ${(error as Error).message.split("\n")[0]}` };
  }
  // What the scenario's test data says in the open (a test account's name, its user name): never shown when entered.
  session.testData = testDataOf(fixtures);
  // Any account the scenario is given signs the browser in, whatever its credential's fields are called (a PIN, a
  // one-time code, a sign-in link): one the application ships with, a fixture of a kind the manifest marks as an
  // account, or a made-up identity to sign up with. So does test data that holds a secret. From the first step on,
  // nothing typed or chosen is shown (`Session.credentialed`). A page that signs the browser in by itself, with no
  // account given (a one-click demo sign-in), is not detected.
  const signsIn = Object.values(scenario.fixtures).some((type) => manifest.accounts[type] !== undefined || manifest.fixtures[type]?.account === true || isNewAccount(type, manifest.testAccounts));
  if (signsIn || JSON.stringify(fixtures).includes("{{secret:")) session.credentialed = true;
  return { session, browser, manifest, fixtures, sha, expectedSha: options.expectedSha, commitEstablished, serverDate, startedAt };
}

/**
 * A phone's user-agent for the browser this engine drives: the phone's own part from the description of it, and the
 * browser's name and version as the browser itself gives them (`real`), so that nothing in it says it is another browser.
 */
export function phoneUserAgent(described: string, real: string): string {
  const browser = /\S*Chrome\/[\d.]+/.exec(real)?.[0];
  return browser === undefined ? described : described.replace(/\S*Chrome\/[\d.]+/, browser);
}

/**
 * Has the page say of itself, in the hints a website may ask a browser for (`Sec-CH-UA-Mobile`), that it is on a phone, as
 * its user-agent does: without this the two would say different things, and a website that goes by the hints would send
 * its desktop page. It holds for as long as the page is open.
 */
async function saysMobile(session: Session, userAgent: string): Promise<void> {
  const control = await session.context.newCDPSession(session.page);
  await control.send("Emulation.setUserAgentOverride", { userAgent, userAgentMetadata: { mobile: true, platform: "Android", platformVersion: /Android ([\d.]+)/.exec(userAgent)?.[1] ?? "", architecture: "", model: /Android [\d.]+; ([^;)]+)/.exec(userAgent)?.[1] ?? "" } });
}

/** The user-agent the browser itself sends, as it reports it. */
async function realUserAgent(browser: Browser): Promise<string> {
  const cdp = await browser.newBrowserCDPSession();
  try {
    return (await cdp.send("Browser.getVersion")).userAgent;
  } finally {
    await cdp.detach().catch(() => {});
  }
}

/** Stops the browser, computes the verdict and writes result.json and report.md. */
export async function closeSession(
  open: OpenSession,
  info: { mode: "agent" | "replay"; driver?: string; usage?: Usage },
): Promise<ScenarioResult> {
  const { session } = open;
  // A firewall's block page still being read is read to the end while the browser is open (`SessionGuard.settled`).
  await session.guard?.settled();
  const capture = endCapture(session);
  if (session.traced) await session.context.tracing.stop({ path: path.join(session.outDir, "trace.zip") });
  await open.browser.close();

  const outcome = session.outcome ?? { kind: "stopped" as const, reason: "No outcome recorded." };
  // A scenario a safeguard stopped (it refused or stopped one of the run's actions, the website refused the run, a
  // page or the run's look at it, paying would have been for real, a write limit was reached) could not be tested.
  // What it compared is set aside: it is not evidence, so the verdict is computed from no comparisons, with the stop
  // as its obstacle. It is "blocked", whatever was compared before or after the stop: never "failed", never "passed".
  const stop = session.guard?.halted();
  // Without a stop: a comparison that did not match after one of the page's own requests was refused for the run's
  // scope is set aside as well, and the scenario is couldn't test, never failed (`SessionGuard.undecided`).
  const undecided = stop ? undefined : session.guard?.undecided(session.assertionResults);
  const compared = stop ? [] : (undecided?.kept ?? session.assertionResults);
  const obstacle = stop
    ? { kind: "blocked" as const, reason: `Couldn't test: ${stop.words} (${stop.detail}). What the scenario compared is set aside: it says nothing about whether the requirement is met.` }
    : undecided
      ? { kind: "blocked" as const, reason: undecided.reason }
      : outcome;
  // Checks the engine refused as not evidence of the behaviour, and checks of a list's direction recorded as an
  // observation only because their reading did not meet every safeguard: not compared, and said so, with why. After a stop nothing was compared, and the stop says why.
  const notCompared = stop
    ? {}
    : {
        ...Object.fromEntries(session.uninformative ?? []),
        ...Object.fromEntries(session.notRead ?? []),
        ...Object.fromEntries(
          (session.sequenceObservations ?? []).map((observed) => [
            observed.assertionId,
            observed.unmet?.length ? `${SEQUENCE_OBSERVED}: ${observed.unmet.map((u) => u.detail).join("; ")}` : SEQUENCE_OBSERVED,
          ]),
        ),
      };
  const computed = computeVerdict(session.scenario.assertions, compared, obstacle, notCompared);
  // A confined session whose page was somewhere else at any moment does not
  // pass, also when every comparison had been made before it left; nor does a
  // session whose page the application sent to another origin with a redirect.
  // A recorded mismatch stays a failure.
  const sentAway = session.sentAway === undefined ? "" : ` The application sent the page on to ${session.sentAway.slice(0, 200)} with a redirect.`;
  const { verdict, reason } =
    outcome.kind === "blocked" && outcome.cause === "target-access-refused"
      ? // Nothing ran: blocked, also for a scenario with no comparison to miss.
        { verdict: "blocked" as const, reason: outcome.reason }
      : (session.leftTo !== undefined || session.sentAway !== undefined) && computed.verdict === "passed"
        ? { verdict: "blocked" as const, reason: `${outcome.reason}${sentAway} The comparisons made before that matched.` }
        : computed;
  const made: ScenarioResult = {
    scenarioId: session.scenario.id,
    title: session.scenario.title,
    mode: info.mode,
    driver: info.driver,
    verdict,
    reason: session.vault.scrub(reason),
    ...(outcome.kind !== "stopped" && outcome.byExecutor ? { executorReason: session.vault.scrub(outcome.reason) } : {}),
    environment: { baseUrl: session.baseUrl, deployedSha: open.sha, expectedSha: open.expectedSha, commitEstablished: open.commitEstablished },
    assertionResults: compared,
    ...(!stop && session.sequenceObservations?.length ? { sequenceObservations: session.sequenceObservations } : {}),
    ...(session.appErrors?.length ? { applicationErrors: session.appErrors } : {}),
    ...(outcome.kind === "blocked" && outcome.cause ? { blockedCause: outcome.cause } : {}),
    ...(session.errorSignals?.length ? { errorSignals: session.errorSignals } : {}),
    observations: session.observations,
    ...(session.texts && Object.keys(session.texts).length > 0 ? { textObservations: session.texts } : {}),
    steps: session.steps,
    ...(capture ? { capture } : {}),
    evidence: { trace: session.traced ? "trace.zip" : "not recorded", dir: session.outDir },
    usage: info.usage,
    startedAt: open.startedAt.toISOString(),
    durationMs: Date.now() - open.startedAt.getTime(),
    ...(session.guard ? { safeguards: session.guard.result(stop ? session.assertionResults : (undecided?.setAside ?? [])) } : {}),
  };
  // What the page's fields that hold a secret hold is learned as the run meets them, and what was kept before that may
  // hold one of these values: what comes from the application is scrubbed once more, now that all of them are known.
  Object.assign(made, withoutLearned(session, made));
  // A withheld value (the access secret) is the engine's own and never given out. The texts above are scrubbed where
  // they are made; whatever else of the application's reached the result (an application can show what it was sent)
  // is scrubbed of it here, whichever field holds it.
  const result = session.vault.withholds ? scrubStrings(made, (text) => session.vault.scrubWithheld(text)) : made;
  await writeFile(path.join(session.outDir, "result.json"), JSON.stringify(result, null, 2));
  await writeFile(path.join(session.outDir, "report.md"), renderReport(session.scenario, result));
  return result;
}

/** A moment as the engine writes it. A field can hold one too, and the engine's own stays. */
const MOMENT = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/;

/** The parts of a result that come from the application, without what the vault learned from its fields. Numbers are left, and a number read from such a value is left out. */
function withoutLearned(session: Session, made: ScenarioResult): Partial<ScenarioResult> {
  const clean = <T>(value: T): T => {
    if (typeof value === "string") return (MOMENT.test(value) ? value : session.vault.scrub(value)) as T;
    if (Array.isArray(value)) return value.map(clean) as T;
    if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clean(item)])) as T;
    return value;
  };
  const readings = session.trail?.readings ?? {};
  const { assertionResults, sequenceObservations, applicationErrors, errorSignals, textObservations, capture, safeguards } = made;
  return {
    observations: Object.fromEntries(Object.entries(made.observations).filter(([name]) => !session.vault.holdsLearned(readings[name]?.raw ?? ""))),
    ...Object.fromEntries(Object.entries({ assertionResults, sequenceObservations, applicationErrors, errorSignals, textObservations, capture, safeguards }).filter(([, part]) => part !== undefined).map(([key, part]) => [key, clean(part)])),
    // What a step was given is the executor's own, and a replay goes by it.
    steps: made.steps.map((step) => ({ ...step, summary: clean(step.summary) })),
  };
}

/**
 * Takes the shown mark off every step of a run that entered a value hidden somewhere in the run, in the results held
 * (`forgetShown`) and in each scenario's result.json as written. A scenario's file is written when it ends, before a
 * later scenario may hide one of its values: once the run is over, no file of it shows what its report hides. `dirs`
 * says where each result's files are; `others`, where the files of runs that are not held are, such as the replays
 * that confirm a failure (a directory without a result.json is passed over).
 */
export async function forgetShownInRun(
  results: readonly { steps: Step[] }[],
  dirs: readonly (string | undefined)[],
  hidden: readonly string[],
  others: readonly string[] = [],
): Promise<void> {
  if (hidden.length === 0) return;
  for (const result of results) forgetShown(result.steps, hidden);
  const files = new Set([...dirs, ...others].filter((dir): dir is string => dir !== undefined && dir !== "").map((dir) => path.join(dir, "result.json")));
  for (const file of files) {
    let written: { steps?: Step[] };
    try {
      written = JSON.parse(await readFile(file, "utf8")) as { steps?: Step[] };
    } catch {
      continue;
    }
    const before = JSON.stringify(written.steps ?? []);
    forgetShown(written.steps ?? [], hidden);
    if (JSON.stringify(written.steps ?? []) !== before) await writeFile(file, JSON.stringify(written, null, 2));
  }
}

/** A scenario whose application never came up: blocked, with nothing executed. */
async function notStarted(options: RunOptions, reason: string): Promise<ScenarioResult> {
  await mkdir(options.outDir, { recursive: true });
  const result: ScenarioResult = {
    scenarioId: options.scenario.id,
    title: options.scenario.title,
    mode: options.mode.kind,
    verdict: "blocked",
    reason,
    environment: { baseUrl: options.manifest.baseUrl },
    assertionResults: [],
    observations: {},
    steps: [],
    evidence: { dir: options.outDir },
    startedAt: new Date().toISOString(),
    durationMs: 0,
  };
  await writeFile(path.join(options.outDir, "result.json"), JSON.stringify(result, null, 2));
  return result;
}

/**
 * The approved text a scenario rests on: the words copied exactly from an approved source for each documented
 * requirement it cites. A requirement's own wording is the analyst's, and no approved text.
 */
export function approvedTextOf(analysis: Pick<Analysis, "requirements">, scenario: Pick<Scenario, "requirementIds">): string[] {
  return analysis.requirements.filter((requirement) => requirement.kind === "documented" && scenario.requirementIds.includes(requirement.id)).map((requirement) => requirement.quote);
}

export type RunOptions = SessionOptions & {
  maxToolCalls?: number;
  mode: { kind: "agent"; driver: Driver; stage?: Stage } | { kind: "replay"; steps: Step[] };
};

/** Runs one scenario start to finish, driven by a model or by a recording. */
export async function runScenario(options: RunOptions): Promise<ScenarioResult> {
  // With an application per scenario, this scenario's is started now and
  // stopped when the scenario ends, whatever happens in between.
  if (options.app?.instance) {
    const { instance, ...rest } = options.app;
    let started: Awaited<ReturnType<typeof instance>>;
    try {
      started = await instance(`${options.mode.kind}-${options.scenario.id}`);
    } catch (error) {
      return notStarted(options, `The application could not be started for this scenario: ${(error as Error).message.split("\n")[0]!.slice(0, 200)}`);
    }
    try {
      return await runScenario({ ...options, app: rest, manifest: { ...options.manifest, baseUrl: started.baseUrl } });
    } finally {
      await started.release().catch(() => {});
    }
  }
  options.live?.log.emit({ kind: "scenario", state: "started", scenario: options.scenario.id, title: options.scenario.title, attempt: options.live.attempt });
  const open = await openSession(options);
  let usage: Usage | undefined;
  if (!open.session.outcome) {
    try {
      if (options.mode.kind === "agent") {
        usage = await options.mode.driver.session(open.session, {
          name: options.scenario.id,
          system: SYSTEM,
          briefing: briefing(options.scenario, open.manifest, open.fixtures, open.serverDate),
          tools: ALL_TOOLS,
          maxToolCalls: options.maxToolCalls ?? 60,
          stage: options.mode.stage,
        });
      } else {
        await replaySteps(open.session, options.mode.steps, {
          confineTo: options.confine ? new URL(open.manifest.baseUrl).origin : undefined,
          expired: options.expired,
        });
      }
    } catch (error) {
      open.session.outcome = {
        kind: "stopped",
        reason: `Execution error: ${(error as Error).message.split("\n")[0]}`,
      };
    }
  }
  const result = await closeSession(open, {
    mode: options.mode.kind,
    driver: options.mode.kind === "agent" ? options.mode.driver.label : undefined,
    usage,
  });
  // The verdict of this attempt alone: a repeat or an escalation may still change what the run reports.
  options.live?.log.emit({ kind: "scenario", state: "ended", scenario: options.scenario.id, attempt: options.live.attempt, verdict: result.verdict, reason: open.session.vault.scrub(typedHidden(result.reason, options.live.typed ?? [])), ...(result.executorReason === undefined ? {} : { executorReason: open.session.vault.scrub(typedHidden(result.executorReason, options.live.typed ?? [])) }) });
  return result;
}
