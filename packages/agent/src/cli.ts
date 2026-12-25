#!/usr/bin/env -S npx tsx
import { parse as parseYaml } from "yaml";
import type { AuthorityInputs } from "./ingest/context.ts";
import { AUTHORITY_FILE, readProtectedRef, sameAsRevision } from "./protected.ts";
import { Authority, NO_AUTHORITY } from "./sources.ts";
import { lstat, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { inspect, parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { BridgeDriver } from "./drivers/bridge.ts";
import { ApiDriver, type Driver } from "./drivers/driver.ts";
import { agentRoutingFromEnv, routingFromEnv } from "./routing.ts";
import { runAgent } from "./agent/core.ts";
import { agentReport, renderAgentReport } from "./agent/report.ts";
import { MOST_BROWSERS } from "./agent/team.ts";
import { loadManifest } from "./env.ts";
import { manifestPolicy, runScenario } from "./execute/run.ts";
import { Safeguards } from "./execute/safeguards.ts";
import { loadPullRequest, loadPullRequestComments, loadPullRequestCommits, loadPullRequestFile } from "./ingest/github.ts";
import { loadTicketWithProvenance, type LoadedTicket } from "./ingest/jira.ts";
import { retestRun, runPipeline, withheldOf } from "./pipeline.ts";
import { LiveLog } from "./live.ts";
import { ACCESS_FILE_MOST_BYTES, ACCESS_HEADER_NAMES, accessSecrets, loadTargetAccess, TargetAccessRefused, type TargetAccess } from "./target-access.ts";
import { withheldScrubber } from "./secrets.ts";
import { Budget, DEFAULT_LIMITS, DEFAULT_PRICES, MODEL_PRICES } from "./budget.ts";
import { RecordedDriver } from "./drivers/recorded.ts";
import { headline } from "./report/readiness.ts";
import { coverage } from "./report/run.ts";
import { authoriseForExecution, authoriseRemoteRun, directoryLedger, loadTrustedKeys, unexpected } from "./remote/authority.ts";
import { authoriseBindingsOfEitherVersion, BindingV2 } from "./remote/binding-v2.ts";
import { draftChecks, DraftFixture, draftInputProblems, DraftInventory, DRAFT_LIMITS, FixtureProposer, RulesProposer, type DraftInput, type Proposer } from "./draft/propose.ts";
import { approvalRequest, isLocalOrigin, PAID_DRAFTING_CEILINGS } from "./draft/paid-approval.ts";
import { asksOf, KEY_STANDS_FOR, MODEL_API_URL, MODEL_CLIENT_ENVIRONMENT, openPaidDrafting, PAID_RUN_ENVIRONMENT, paidRunOf } from "./draft/paid-run.ts";
import { afterJourneyProblems, INVENTORY_LIMITS, inventoryPages, pageInventorySha256, type PageInventory } from "./remote/inventory.ts";
import { approvedJourney, holdsReadAfterJourney } from "./remote/approved-run.ts";
import { remoteResult, RUN_KEY_FILE, SIGNED_ENVELOPE_FILE } from "./remote/result.ts";
import { loadRemoteRecording, RemoteRunNotWritten, runRemote, unsupported, type InventoryNotTaken } from "./remote/run.ts";
import { scopeRefusal } from "./remote/run.ts";
import { RemoteResultNotSigned, RunKeyNotWritten } from "./remote/run-key.ts";
import { loadRemoteRequest, RemoteRequestRefused, sha256Hex } from "./remote/request.ts";
import { Scenario, Step, type RunReport, type ScenarioResult } from "./schema.ts";
import { ZodError } from "zod";

/**
 * What the command says of a paid run of an inventory taken after an approved check's journey: it needs that check,
 * given with --journey, named by the SHA-256 of its binding (the inventory records it; its id is not printed). This is
 * the one place the command reads that field for it. The owner's decision of 5 December 2026, for the current milestone.
 */
const PAID_RUN_NEEDS_JOURNEY_WORDS = (takenAfter: { bindingSha256: string }) => `A paid run of an inventory taken after an approved check's journey is made only with that check given with --journey <file>: the approved check the inventory records, the SHA-256 of whose binding is ${takenAfter.bindingSha256}, which the engine's rules and the runner's must take. Without it the run is refused before any key is read or any request is built. This is a restriction of the current milestone, the initial Option F experiment (the owner's decision of 5 December 2026), not a lasting requirement of autonomous QA.`;

/** Values the command never prints, whatever error carries them: a run's access secret, once it is read. */
const NEVER_PRINTED: string[] = [];

const USAGE = `Usage:
  releaseproof run --ticket <file|key> (--repo <owner/name> --pr <n> | --pr-file <json>) --manifest <file>
        ticket + pull request -> discovery, analysis, plan, execution, report
  releaseproof retest --run <run.json> --repo <owner/name> --pr <n> --manifest <file>
        re-run a previous run's scenarios against the current build
  releaseproof run-scenario <scenario.json> --manifest <file>
        execute one scenario with a model
  releaseproof replay <scenario.json> --steps <file> --manifest <file>
        re-run recorded steps, no model
  releaseproof check-remote-request <request.json> --approvals <file> --authority-keys <file>
        --expect-run <id> --expect-workspace <id> --expect-project <id>
        check whether a remote run request is sound and approved: its format,
        its target, every criteria snapshot against its hash, that it is the
        run the caller asked for, and that the control plane approved each
        snapshot for this run. No model, no browser. It starts nothing
  releaseproof run-remote <request.json> --approvals <file> --authority-keys <file>
        --expect-run <id> --expect-workspace <id> --expect-project <id>
        --ledger <dir> --recording <file> --out <dir> [--target-manifest <file>]
        [--approved-checks <file>] [--sign-result]
        [--inventory-after <check id> --inventory-paths </a,/b> --inventory-out <file>]
        run an approved remote request against its target from a recording.
        The run is claimed in the ledger and starts once. No model is called.
        --allow-local-target accepts a target named "localhost", for a trial
        against an application on this machine
        --approved-checks <file> hands the run the signed statements of its
        approved checks ({ "statements": [...], "bindings": [...] }). Each must
        verify against the trusted keys, for this run, or the run is refused
        before it starts. The checks are carried out after the scenarios, in
        a browser that can reach nothing but the target, and reported beside
        them, not trusted as a verdict. Without it the run has none
        --sign-result has the run make a key of its own and sign its result
        with it. Off unless given. The public half of the key is written to
        run-key.pub in the output directory before anything is carried out,
        for whoever started the run to register with a server; the private
        half never leaves this process. The signed statement of the result is
        written to envelope.json beside result.json. It shows the result was
        not altered after it was signed with that key. It does not make the
        result trusted, and nothing here contacts a server. It needs an
        output directory that holds no run-key.pub and no envelope.json yet:
        one that holds either is refused before the run is claimed, so the
        same run can still be started with another directory
        Exit status: 0 when a result was written, whatever its verdict
        (failed and errored included: read the verdict from result.json);
        2 when the run was refused or nothing could be written, or, with
        --sign-result, when the key could not be written or the result
        could not be signed (then no result is left either)
        --inventory-after <check id> --inventory-paths </a,/b>
        --inventory-out <file>, all three or none, and only with
        --approved-checks: a page inventory (as the inventory command takes
        one) after the approved check with that id, which must be one check
        of format version 2 among the signed statements. Only if its
        journey ran to its end (every step done, the check verified or
        failed), the listed pages are opened, each with a plain read, in
        the browser context that journey ran in, so signed in if it signed
        in. What holds a value of the check's fixture or a text it typed
        is left out (counted instead) as far as a filter of known values
        can: docs/check-runner.md says what it misses. Other words a
        signed-in page shows are listed. Of such a file, a model drafting
        checks is shown only what the stricter filter allows: the strict
        view, the owner's decision D1 of 4 December 2026
        (docs/design/DRAFTED-CHECKS.md). The check
        can lose its verdict for what a page sends that the page does not
        account for, and never gain one; where
        every page accounts for itself, the check, its record and the
        result are what they would be without it. The list is bound to the
        run and to that check by its hash, and written to the file, which
        must not exist yet and is made readable by its owner alone. Where
        no page was opened, no file is written and one line says why; the
        exit status is the run's. It is not evidence.
        Anything wrong with the three is refused before the run is claimed
  releaseproof check-remote-request <request.json> --integrity-only
        format, target and hashes only. Authority is NOT checked
  releaseproof inventory --target <origin> --paths </,/account,...> --out <file>
        [--max-pages <n>] [--max-elements <n>] [--max-seconds <n>]
        [--allow-local-target]
        list what could be read and operated on the given pages of a target:
        for drafting approved checks from, later. Only the paths given are
        opened, each with a plain read; nothing is pressed, typed or sent. It
        is taken in the browser approved checks are carried out in, which can
        reach nothing but the target; where that browser cannot be had,
        nothing is asked of the target and nothing is written. Every number a
        page shows is written as "#". No model is called. An inventory is not
        evidence and establishes nothing
        --allow-local-target accepts a target named "localhost", for a trial
        against an application on this machine
        --max-seconds <n> is the most time the whole inventory may take
        (default and most: 300). A page whose turn comes after that is not
        opened, and says so in the file
        The file must not exist yet: nothing is written over. It is made
        readable by its owner alone
        Exit status: 0 when an inventory was written (pages that could not be
        taken say why in it); 2 when it was refused or could not be written
  releaseproof draft-checks --criteria <file> --revision <id> --inventory <file>
        --proposer fixture|rules|model [--fixture <file>] [--setups <file>]
        [--test-id-words <file>] [--journey <file>]
        [--model <id> (--paid-approval <file> | --print-approval-request
        --max-usd <usd> --max-runs <n> --max-usd-total <usd>
        | --print-model-input)]
        [--max-proposals <n>] --out <file>
        suggest approved checks for a criteria text from a page inventory.
        What is written is a set of SUGGESTIONS: nothing in it is approved,
        nothing in it is evidence, and no check is carried out. A proposer
        says which line could be read where; the engine builds each check
        itself, takes each expected value from the criteria text, and keeps
        only what its own rules for approval have nothing against and what
        names nothing outside the inventory. A check whose condition rests on
        a value only the proposer states, or that types into a field or
        presses anything (a journey), is not a suggestion: it is listed apart,
        with each such value and step marked as the proposer's own, for a
        person to confirm, approve or replace. No model is called and nothing
        is sent anywhere: "rules" chooses elements by their words, and
        "fixture" replays suggestions recorded earlier in --fixture <file>.
        "model" is the one that costs money: it asks --model, and only under
        --paid-approval <file>, an approval the OWNER wrote and saved, naming
        exactly this model, the inventory's target (on this machine only),
        the SHA-256 of the criteria text, of the inventory and of the setups,
        what the model is sent (the fingerprint of the first ask's request,
        every byte of it as it is sent but the key, and of the repair ask's
        with the one part the first reply decides standing in for it) and a
        budget (a run, runs, in all; never above $1, 2 and $2). The engine
        never writes one: --print-approval-request prints what it would have
        to say, and --print-model-input prints the requests the model would
        be sent, with their fingerprints; neither asks anything, reads a key
        or writes anything. Every request is written by a sending process of
        its own, started with nothing of this command's options or
        environment, which holds it to the approved fingerprint first: one
        that differs is not sent, and nothing is charged for it. An approval
        of an earlier version is refused. The model thinks adaptively, at effort
        "medium": fixed, and in the printed body. Every paid run of this
        account is written into one ledger
        (~/.releaseproof/paid-drafting-ledger.json), at its whole per-run
        limit, before the model is asked; the limits of $2 and 2 runs hold
        across every approval file. The API key is read from
        ANTHROPIC_API_KEY and never printed. A paid run is refused while
        the environment sets anything else the model client could read to
        send a request elsewhere or otherwise (ANTHROPIC_BASE_URL,
        ANTHROPIC_CUSTOM_HEADERS and the others --print-model-input names),
        while NODE_OPTIONS is set, and while the environment holds any name
        but ANTHROPIC_API_KEY, HOME and PATH: the command is started in a
        clean environment, never with the key on a command line
        (docs/design/DRAFTED-CHECKS.md, "Starting a paid run").
        An input that drafting would refuse (the revision's form, more than
        400 lines with text, a page, an element or a setup given twice) is
        refused before anything is printed for it or a paid run is opened
        --out <file> must not exist yet, and is made readable by its owner
        alone
        --revision is the id of the criteria revision the checks are for
        --setups <file> lists the setups the application offers
        ([{ "name", "method", "path", "body", "fields" }]); without it a
        suggestion can only start from a new browser
        --test-id-words <file> gives the application's own test-id words
        ({ "words": [...] }: lower-case letters, each once, at most 64), from
        a file the application keeps: of pages read signed in, a model is
        shown a test id only if each word of it is one of these or of the
        criteria text. The owner approves an application's list for that
        application; the filter is no guarantee that what it shows of any
        application is safe to send
        --journey <file> is the approved check (a binding of format version
        2, as approved) whose journey an inventory taken after one was taken
        after. Its id and the SHA-256 of its binding must be the ones the
        inventory records, the engine's rules, and the runner's, must take
        it, and its language and time zone must be ones a browser can be
        set to, or nothing is drafted. With it, a suggestion that only opens
        pages and reads is a check carried out after that journey, in its
        browser: the engine writes what it is carried out after and holds it
        to the rules of the two together, and it needs no condition of its
        own (the owner's decision D1 of 5 December 2026); its approver
        affirms that the journey establishes the state. One that sees a
        value its own line does not state (another line's figure, or the
        proposer's own) waits for a person, and the rules of the two are
        not asked of it while drafting, so it can wait though no value a
        person states would let it stand. They are asked of it once its
        values are stated (the approval kit's rules of a set; nothing yet
        takes such values and makes the check of them), and by the runner
        before it runs. A suggestion refused for a rule of the two is
        kept in the set file, with the engine's reasons, and is
        never handed back to the proposer: the one repair is handed only
        what was not kept for a reason the proposer can check against what
        it was given (the owner's decision of 5 December 2026 on repair
        requests). Without --journey, no suggestion of such an inventory is
        one: each waits for a person. A draft that sees no value of its own
        before it reads is kept only with --journey, as such a check:
        without --journey, it is not kept, for it has no condition.
        --journey is not sent to a model, and not taken with
        --print-approval-request or --print-model-input. A paid run
        (--paid-approval) of an inventory taken after a journey is made only
        with --journey: without it, it is refused before any key is read or
        any request is built. That is a restriction of the current
        milestone, the initial Option F experiment (the owner's decision of
        5 December 2026), not a lasting requirement of autonomous QA; what
        --print-approval-request and --print-model-input print for such an
        inventory says which journey it needs, by the SHA-256 of its binding
        The file must not exist yet: nothing is written over
        Exit status: 0 when a set was written (it may hold no suggestion),
        or a request or what the model would be sent was printed; 2 when it
        was refused or could not be written

Options:
  --driver api|bridge|recorded   how the model is attached (default api)
  --recording <run.json>         recorded: an earlier run to replay instead of a live model
  --max-usd, --max-tokens, --max-minutes   run budget (defaults 2, 3000000, 25)
  --port <n>            bridge: port to serve jobs on (default 4200)
  --base-url <url>      override the manifest's baseUrl
  --expect-sha <sha>    refuse to run unless the environment reports this commit
  --allow-sha-mismatch  run: do not require the pull request's head commit
  --out <dir>           output directory (default runs/<timestamp>)
  --max-scenarios <n>   run: plan size limit (default 10)
  --concurrency <n>     scenarios executed at once (default 3)
  --base-ref <ref>      run: git ref holding the approved documents, the owner list and
                        the ticket file (default origin/HEAD). Requirements are trusted
                        only as that revision has them
  --trust-local-docs    run: development mode. Treat the local ticket file and documents as
                        approved. The report says so; this never establishes trusted
                        requirements and is not available in CI
  --core pipeline|agent    run: what carries out the test (default pipeline, or RELEASEPROOF_CORE).
                        pipeline: analyse, plan, discover, then one browser for each check.
                        agent: one AI agent reads the instructions, then tests in one browser
                        session. It reports AI observations only: it gives no verdict, and
                        reads the ticket's description as the instructions for the test
  --browsers <n>        run, with --core agent: how many browsers may share one test at the same
                        time, 1 to ${MOST_BROWSERS} (default 1). Each has an agent of its own and a part of the
                        test, under the one set of limits of the run. A test with nothing to
                        gain from it is carried out in one, and so is a functional one, whose
                        parts would each sign up, order and send. A long test in several browsers can
                        reach the limit on tokens (--max-tokens) well before the one on cost, as
                        every call counts its whole conversation again: about 30 checks on two
                        devices are enough. The parts are then told to finish with what they have
  --questions ask|assume   run: what an open question about the requirements does (default ask).
                        ask: a scenario that depends on one is blocked until someone answers.
                        assume: for a run nobody attends. Each question gets a stated working
                        assumption, shown in the report beside the results that rest on it,
                        and only a question that needs the requirement owner blocks anything.
                        Expected values still come from the approved requirements alone
  --live <dir>          run: also write what the run does as it does it to <dir>/events.jsonl,
                        one event a line, with a covered picture of the browser after each
                        step in <dir>/frames. For someone watching; the report is the record
  --target-access <file>   run: headers that let the run past the target's deployment
                        protection, so that a protected preview is tested with its protection
                        left on. A JSON file:
                          {"origin": "<the run's target origin>",
                           "headers": {"x-vercel-protection-bypass": "<secret>",
                                       "x-vercel-set-bypass-cookie": "true"}}
                        A regular file, not a link, of at most ${ACCESS_FILE_MOST_BYTES} bytes, mode 0600 or
                        narrower. Nothing but "origin" and "headers". "origin" is exactly the
                        origin of the run's target (after --base-url), and https (http only to
                        this machine). Only the header names ${ACCESS_HEADER_NAMES.join(" and ")},
                        in lower case and both together. The bypass value is 16 to 256
                        letters, digits or . _ ~ + / = -, starting with a letter or a digit;
                        the cookie value is "true". The
                        headers go only to that exact origin, on the requests the engine sends
                        itself, with no redirect followed; the page's own reads pass on the
                        cookie. The secret is kept out of everything the run writes or shows.
                        A file that breaks a rule is refused with exit status 2, after the
                        manifest is read and before anything else is: the message names rules,
                        never anything the file holds. Refused with any other command, and
                        while DEBUG would turn on Playwright's own log (it prints the headers
                        of every request)
  --steps <file>        replay: a step array, or a result.json containing steps
  --confirm             run-scenario: replay a failure once without the model

Environment:
  RELEASEPROOF_MODEL_<STAGE>, RELEASEPROOF_EFFORT_<STAGE>   api driver, per stage
      (ANALYSE, PLAN: claude-sonnet-5-5; DISCOVER, EXECUTE: claude-haiku-5-5; ESCALATE: claude-sonnet-5-5)
  GITHUB_TOKEN                              optional, for private repositories
  JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN when --ticket is a key, not a file`;

function printScenario(result: ScenarioResult, label = "") {
  console.log(`\n${result.scenarioId} ${result.title}${label}`);
  for (const r of result.assertionResults) {
    console.log(`  ${r.pass ? "match   " : "MISMATCH"} ${r.assertionId}: expected ${r.expected}, actual ${r.actual}`);
  }
  console.log(`  verdict: ${result.verdict.toUpperCase()} - ${result.reason}`);
  console.log(`  evidence: ${result.evidence.dir}`);
}

/**
 * Works out, for a command-line run, where requirements may come from. With a
 * resolvable base ref, only what that revision holds is approved. Without
 * one, local files are unverified unless the development-mode flag is given.
 */
async function establishAuthority(
  loaded: LoadedTicket,
  manifestFile: string,
  options: { baseRef?: string; trustLocalDocs: boolean; repo?: string; pr?: number },
): Promise<{ inputs: AuthorityInputs; notices: string[] }> {
  const notices: string[] = [];
  const material =
    (await readProtectedRef(manifestFile, options.baseRef ?? "origin/HEAD")) ??
    (options.baseRef ? undefined : await readProtectedRef(manifestFile, "origin/main"));
  if (options.baseRef && !material) notices.push(`The base ref "${options.baseRef}" could not be resolved.`);
  if (material) notices.push(...material.notices);
  else notices.push("No protected revision could be established: local documents are unverified.");

  let ticketProvenance: AuthorityInputs["ticketProvenance"];
  if (loaded.via === "jira-api") ticketProvenance = { via: "jira-api", site: loaded.site };
  else if (material && (await sameAsRevision(loaded.path, material.revision))) {
    ticketProvenance = { via: "protected-file", revision: material.revision, path: loaded.path };
  } else ticketProvenance = { via: "local-file", path: loaded.path, trustedByFlag: options.trustLocalDocs };

  // In development mode the local owner list is read too, so that fixture comments can be exercised.
  let authority = material?.authority ?? NO_AUTHORITY;
  if (options.trustLocalDocs && !material) {
    const top = path.resolve(path.dirname(manifestFile));
    for (let dir = top; ; dir = path.dirname(dir)) {
      const text = await readFile(path.join(dir, AUTHORITY_FILE), "utf8").catch(() => null);
      if (text !== null) {
        const parsed = Authority.safeParse(parseYaml(text) ?? {});
        if (parsed.success) authority = parsed.data;
        break;
      }
      if (dir === path.dirname(dir)) break;
    }
  }

  let comments: AuthorityInputs["comments"];
  let commits: AuthorityInputs["commits"];
  if (options.repo && options.pr) {
    try {
      comments = await loadPullRequestComments(options.repo, options.pr);
      commits = await loadPullRequestCommits(options.repo, options.pr);
    } catch {
      notices.push("Comments on the pull request could not be read, so no approval command was considered.");
    }
  }
  return {
    inputs: {
      ticketProvenance,
      authority,
      protectedRevision: material?.revision ?? "none established",
      approvedDocs: material?.approvedDocs ?? [],
      comments,
      commits,
      trustLocalDocs: options.trustLocalDocs,
    },
    notices,
  };
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      manifest: { type: "string", default: "releaseproof.yml" },
      "base-url": { type: "string" },
      "expect-sha": { type: "string" },
      "allow-sha-mismatch": { type: "boolean", default: false },
      out: { type: "string" },
      steps: { type: "string" },
      confirm: { type: "boolean", default: false },
      driver: { type: "string", default: "api" },
      port: { type: "string", default: "4200" },
      ticket: { type: "string" },
      repo: { type: "string" },
      pr: { type: "string" },
      "pr-file": { type: "string" },
      run: { type: "string" },
      "max-scenarios": { type: "string", default: "10" },
      "max-usd": { type: "string" },
      "max-usd-total": { type: "string" },
      "max-runs": { type: "string" },
      model: { type: "string" },
      "paid-approval": { type: "string" },
      "print-approval-request": { type: "boolean", default: false },
      "print-model-input": { type: "boolean", default: false },
      "max-tokens": { type: "string" },
      "max-minutes": { type: "string" },
      recording: { type: "string" },
      concurrency: { type: "string", default: "3" },
      browsers: { type: "string", default: "1" },
      "base-ref": { type: "string" },
      "trust-local-docs": { type: "boolean", default: false },
      questions: { type: "string", default: "ask" },
      core: { type: "string" },
      live: { type: "string" },
      approvals: { type: "string" },
      "authority-keys": { type: "string" },
      "integrity-only": { type: "boolean", default: false },
      ledger: { type: "string" },
      "allow-local-target": { type: "boolean", default: false },
      "approved-checks": { type: "string" },
      "sign-result": { type: "boolean", default: false },
      "target-manifest": { type: "string" },
      "expect-run": { type: "string" },
      "expect-workspace": { type: "string" },
      "expect-project": { type: "string" },
      target: { type: "string" },
      paths: { type: "string" },
      "max-pages": { type: "string" },
      "max-elements": { type: "string" },
      "max-seconds": { type: "string" },
      criteria: { type: "string" },
      revision: { type: "string" },
      inventory: { type: "string" },
      proposer: { type: "string" },
      fixture: { type: "string" },
      setups: { type: "string" },
      "test-id-words": { type: "string" },
      journey: { type: "string" },
      "max-proposals": { type: "string" },
      "inventory-after": { type: "string" },
      "inventory-paths": { type: "string" },
      "inventory-out": { type: "string" },
      "target-access": { type: "string" },
    },
  });
  const [command, scenarioFile] = positionals;
  // Taken by run alone, and refused before any command starts: nothing else is to go on without the access it was given.
  if (values["target-access"] !== undefined) {
    if (command !== "run") {
      console.error("--target-access is taken by run alone.");
      return 2;
    }
    // Playwright's own log, which DEBUG turns on ("pw:api", "pw:*", "*"), prints the headers of every request it sends.
    if (/pw|\*/i.test(process.env.DEBUG ?? "")) {
      console.error("--target-access is refused while DEBUG turns on Playwright's own log, which prints the headers of every request: unset DEBUG, or leave pw and * out of it.");
      return 2;
    }
  }

  // A remote run. It takes no model driver, so nothing here can call a model:
  // decisions come from a recording, checked like any model's answer.
  if (command === "run-remote") {
    const need = ["approvals", "authority-keys", "expect-run", "expect-workspace", "expect-project", "ledger", "recording", "out"] as const;
    const missing = need.filter((name) => !values[name]);
    if (!scenarioFile || missing.length > 0) {
      console.error(`run-remote needs a request file and ${need.map((name) => `--${name}`).join(", ")}. Missing: ${missing.map((name) => `--${name}`).join(", ") || "the request file"}.`);
      if (missing.includes("recording")) console.error("A run from a remote request with a live model is not available yet.");
      return 2;
    }
    // A page inventory after an approved check's journey: all three options or none, only with approved checks, at
    // static paths, into a file that is not there yet. Refused here, before anything is read or claimed.
    const inventoryNames = ["inventory-after", "inventory-paths", "inventory-out"] as const;
    const inventoryGiven = inventoryNames.filter((name) => values[name] !== undefined);
    if (inventoryGiven.length > 0) {
      if (inventoryGiven.length < inventoryNames.length) {
        console.error(`An inventory after an approved check's journey needs ${inventoryNames.map((name) => `--${name}`).join(", ")}, all three. Missing: ${inventoryNames.filter((name) => values[name] === undefined).map((name) => `--${name}`).join(", ")}.`);
        return 2;
      }
      if (values["approved-checks"] === undefined) {
        console.error("An inventory after an approved check's journey is taken only with --approved-checks: the journey is one of those checks.");
        return 2;
      }
      const problems = afterJourneyProblems(values["inventory-paths"]!.split(","));
      if (problems.length > 0) {
        console.error(`The inventory after the journey was refused:\n${problems.map((problem) => `  - ${problem.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?")}`).join("\n")}`);
        return 2;
      }
      if (await lstat(values["inventory-out"]!).then(() => true, (error: { code?: string }) => error?.code !== "ENOENT")) {
        console.error("The inventory's output file is already there, or cannot be looked for. Nothing is written over.");
        return 2;
      }
      if (!(await lstat(path.dirname(path.resolve(values["inventory-out"]!))).then((found) => found.isDirectory(), () => false))) {
        console.error("The inventory's output file's directory is not there.");
        return 2;
      }
    }
    try {
      // A target on this machine is accepted only when asked for by name, for a trial here.
      const local = values["allow-local-target"] === true;
      const admitted = await loadRemoteRequest(scenarioFile, new Date(), { allowLocalTarget: local });
      if (local) console.log("A target on this machine is allowed for this run. This is for trials here only.");
      // Found before the run is claimed, so a refusal here uses nothing up.
      const cannot = unsupported(admitted);
      if (cannot.length > 0) throw new RemoteRequestRefused(cannot);
      const recording = await loadRemoteRecording(values.recording!);
      let trusted: Awaited<ReturnType<typeof loadTrustedKeys>>;
      let evidence: unknown;
      let ledger: ReturnType<typeof directoryLedger>;
      try {
        trusted = await loadTrustedKeys(values["authority-keys"]!);
      } catch (error) {
        console.error(`The trusted keys could not be read: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`);
        return 2;
      }
      try {
        evidence = JSON.parse(await readFile(values.approvals!, "utf8")) as unknown;
      } catch {
        console.error("The approvals file could not be read as JSON.");
        return 2;
      }
      // The signed statements of approved checks for this run, if it was handed any: in a file of their own,
      // beside the criteria approvals and never among them.
      let checksEvidence: unknown;
      if (values["approved-checks"] !== undefined) {
        try {
          checksEvidence = JSON.parse(await readFile(values["approved-checks"], "utf8")) as unknown;
        } catch {
          console.error("The approved checks file could not be read as JSON.");
          return 2;
        }
        // A file that says nothing is not "no approved checks": a run that names a file is held to what is in it.
        if (checksEvidence === undefined || checksEvidence === null) {
          console.error("The approved checks file holds no statements.");
          return 2;
        }
      }
      try {
        ledger = directoryLedger(values.ledger!);
      } catch (error) {
        console.error(`The ledger could not be opened: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`);
        return 2;
      }
      // Everything that can fail for a plain reason is done before the run is claimed.
      // Never the default manifest of whatever directory this runs in: only one named for the target.
      let targetManifest: Awaited<ReturnType<typeof loadManifest>> | undefined;
      try {
        if (values["target-manifest"]) targetManifest = await loadManifest(values["target-manifest"], admitted.request.target.baseUrl);
      } catch (error) {
        // A manifest refused for the scope it states (a read-only one that may write, say) is refused as a scope is
        // (below), in the schema's own fixed words, not as unreadable.
        const scope = error instanceof ZodError ? error.issues.filter((issue) => issue.path[0] === "scope") : [];
        if (scope.length > 0) {
          throw new RemoteRequestRefused(scope.map((issue) => `the target manifest is refused for its scope (${issue.message}), and a remote run does not hold a run to the safeguards a scope asks for`));
        }
        console.error("The target manifest could not be read.");
        return 2;
      }
      // A target manifest with a scope is refused here, before the run is claimed, as the run refuses it as it starts.
      const scoped = targetManifest === undefined ? undefined : scopeRefusal(targetManifest);
      if (scoped !== undefined) throw new RemoteRequestRefused([scoped]);
      try {
        await mkdir(values.out!, { recursive: true });
      } catch {
        console.error("The output directory could not be created.");
        return 2;
      }
      // Whether the run signs its result: only when asked for by name. Off, the run writes what it always wrote.
      const signResult = values["sign-result"] === true;
      // A run that signs needs an output directory that holds no key and no signed statement yet. Looked for
      // here, before the run is claimed, so that a directory that was used before does not use the run up. The
      // run looks again as it starts. Refused in the same fixed words.
      if (signResult) {
        for (const name of [RUN_KEY_FILE, SIGNED_ENVELOPE_FILE]) {
          const there = await lstat(path.join(values.out!, name)).then(() => true, (error: { code?: string }) => error?.code !== "ENOENT");
          if (there) {
            console.error(new RunKeyNotWritten().message);
            return 2;
          }
        }
      }
      // One reading of the time for every check of a signature below, so that none stands at one and falls at the next.
      const now = new Date();
      // The statements of approved checks are checked before the run is claimed: one that does not stand refuses
      // the run, with every reason, and uses nothing up. The run never starts without the checks it was handed.
      const checkedSets = checksEvidence === undefined ? undefined : authoriseBindingsOfEitherVersion(authoriseRemoteRun(admitted, evidence, trusted, now), checksEvidence, trusted, now);
      // The check an inventory is to be taken after is one of them, of the second format, and only one: asked of the
      // sets just checked, before the run is claimed. (The run asks again of its own sets, as it starts.)
      if (inventoryGiven.length > 0 && (checkedSets === undefined || approvedJourney(checkedSets, values["inventory-after"]) === undefined)) {
        console.error("The inventory after the journey was refused: --inventory-after does not name one approved check of format version 2, and only one, among the signed statements.");
        return 2;
      }
      // Nor in a run whose sets hold a check carried out after a journey (a read): an inventory is taken in a run of
      // its own. Asked before the run is claimed, as the run asks again as it starts.
      if (inventoryGiven.length > 0 && checkedSets !== undefined && holdsReadAfterJourney(checkedSets)) {
        console.error("The inventory after the journey was refused: --inventory-after is not taken in a run whose signed statements hold a check carried out after a journey.");
        return 2;
      }
      const startable = authoriseForExecution(admitted, evidence, trusted, {
        expected: { runId: values["expect-run"]!, workspaceId: values["expect-workspace"]!, projectId: values["expect-project"]! },
        ledger,
        now,
      });
      // And again for the run as it starts: the sets a run carries out are the ones checked against that very run.
      const approvedSets = checksEvidence === undefined ? undefined : authoriseBindingsOfEitherVersion(startable, checksEvidence, trusted, now);
      let inventoryTaken: PageInventory | { readonly notTaken: InventoryNotTaken } | undefined;
      const inventoryAfter = inventoryGiven.length === 0 ? undefined : { bindingId: values["inventory-after"]!, paths: values["inventory-paths"]!.split(","), taken: (taken: NonNullable<typeof inventoryTaken>) => void (inventoryTaken = taken) };
      const run = await runRemote({ run: startable, recording, manifest: targetManifest, outDir: values.out!, ...(approvedSets === undefined ? {} : { approvedSets }), ...(signResult ? { signResult } : {}), ...(inventoryAfter === undefined ? {} : { inventoryAfter }) });
      // What is printed may end up in a log that leaves the machine, so it says only what the result itself says:
      // no reason a scenario gave, which can repeat a recording's or a page's words.
      const stated = remoteResult(run);
      console.log(`${stated.title}: ${run.results.length} ${run.results.length === 1 ? "scenario" : "scenarios"} recorded, from a recording, with no model.`);
      run.results.forEach((result, index) => console.log(`  scenario ${index + 1}  ${result.verdict}`));
      if (stated.executionStatus === "ended early") console.log("Ended early.");
      // The approved checks, as the result counts them: numbers and the engine's fixed words, nothing of a page.
      if (stated.approvedChecks !== undefined) {
        const { counts } = stated.approvedChecks;
        console.log(`Approved checks, counted over the signed sets: ${counts.total}. An observation, not trusted as a verdict.`);
        console.log(`  approved checks verified    ${counts.verified}`);
        console.log(`  approved checks failed      ${counts.failed}`);
        console.log(`  approved checks unverified  ${counts.unverified}`);
      }
      console.log(
        stated.verdict === "errored" && approvedSets !== undefined
          ? `Verdict: ${stated.verdict} (the comparisons alone: ${stated.verdictBasis.observed}). ${stated.verdictBasis.reason}`
          : `Verdict: ${stated.verdict}${stated.verdict !== stated.verdictBasis.observed ? ` (the comparisons alone: ${stated.verdictBasis.observed}; not trusted as a verdict yet)` : ""}. ${stated.verdictBasis.reason}`,
      );
      console.log(`Written to ${path.join(values.out!, "result.json")}, with the working behind it in remote-run.json.`);
      // Fixed words: nothing of the key or of what was signed is printed.
      if (signResult) console.log("Signed with this run's own key: envelope.json, beside the result, and the key's public half in run-key.pub. This shows the result was not altered after it was signed. It is not trusted as a verdict for it.");
      // The inventory after the journey, if one was asked for. Numbers, the engine's fixed words and the hash: no path, and nothing of a page.
      if (inventoryAfter !== undefined) {
        const taken = inventoryTaken as PageInventory | { readonly notTaken: InventoryNotTaken } | undefined;
        if (taken === undefined || "notTaken" in taken) {
          const why = {
            "journey-not-completed": "the approved check's journey did not run to its end",
            "browser-not-had": "the browser that can reach nothing but the target could not be had",
            "journey-value-too-long": "a value the approved check typed, or its fixture answered, is longer than 256 characters, which no page's text can be held against, so no page was opened after it",
            "journey-values-too-many": "the approved check's fixture answered with more values than are looked for (1,000, or deeper than 16), so no page was opened after it",
            "no-time-left": "not enough of the run's time was left for it and for the checks after it",
            "journey-not-accounted-for": "what the browser sent for the approved check did not come to rest, or was not accounted for, so no page was opened after it",
            "check-not-carried-out": "the approved check was not carried out",
            "not-assembled": "what was read of the pages could not be put together as an inventory",
          } as const;
          console.log(`No inventory was taken after the journey: ${why[taken?.notTaken ?? "check-not-carried-out"]}. Nothing was written to the inventory's file.`);
        } else {
          try {
            await writeFile(values["inventory-out"]!, `${JSON.stringify(taken, null, 2)}\n`, { flag: "wx", mode: 0o600 });
            console.log(`Inventory of ${taken.pages.length} ${taken.pages.length === 1 ? "page" : "pages"}, taken after the approved check's journey, in the context it ran in, with no model. It is not evidence and establishes nothing.`);
            taken.pages.forEach((page, index) => console.log(`  page ${index + 1}  ${page.notTaken !== undefined ? page.notReached === true ? "not reached (the time for the whole inventory was over)" : `not taken (${page.notTaken})` : `${page.elements.length} listed${page.truncated ? ", cut at a limit" : ""}`}`));
            console.log(`inventory sha256 ${taken.sha256}`);
            console.log(`Inventory written to ${values["inventory-out"]!}.`);
          } catch (error) {
            // A file this command began is not left half written. One that was there already is not this command's: it is left as it is.
            if ((error as { code?: unknown } | undefined)?.code !== "EEXIST") await unlink(values["inventory-out"]!).catch(() => {});
            console.error("The inventory could not be written. Nothing is written over a file that is there. The run's result was written.");
          }
        }
      }
      // A result was written: that is what this status says, whatever the verdict in it, an errored one included.
      return 0;
    } catch (error) {
      // The run was carried out and nothing could be written: said in the engine's fixed words, with no place in them.
      // And so for a run that was to sign its result and could not write its key, or could not sign.
      if (error instanceof RemoteRunNotWritten || error instanceof RunKeyNotWritten || error instanceof RemoteResultNotSigned) {
        console.error(error.message);
        return 2;
      }
      if (!(error instanceof RemoteRequestRefused)) throw error;
      console.error(error.message);
      return 2;
    }
  }

  // A page inventory. It takes no model driver and no request: it looks at the pages it is given and writes a list.
  if (command === "inventory") {
    const need = ["target", "paths", "out"] as const;
    const missing = need.filter((name) => !values[name]);
    if (scenarioFile !== undefined || missing.length > 0) {
      console.error(`inventory needs ${need.map((name) => `--${name}`).join(", ")} and nothing else to read.${missing.length > 0 ? ` Missing: ${missing.map((name) => `--${name}`).join(", ")}.` : ""}`);
      return 2;
    }
    const count = (text: string | undefined, otherwise: number) => (text === undefined ? otherwise : /^[1-9][0-9]{0,5}$/.test(text) ? Number(text) : Number.NaN);
    const local = values["allow-local-target"] === true;
    const out = values.out!;
    // Never over a file that is there: looked for before anything is asked of the target, and again as it is written.
    if (await lstat(out).then(() => true, (error: { code?: string }) => error?.code !== "ENOENT")) {
      console.error("The output file is already there, or cannot be looked for. Nothing is written over.");
      return 2;
    }
    // And somewhere it can be written: found out before the target is asked anything, not after.
    if (!(await lstat(path.dirname(path.resolve(out))).then((found) => found.isDirectory(), () => false))) {
      console.error("The output file's directory is not there. Nothing was asked of the target.");
      return 2;
    }
    if (local) console.log("A target on this machine is allowed for this inventory. This is for trials here only.");
    const inventory = await inventoryPages({ target: values.target!, paths: values.paths!.split(","), maxPages: count(values["max-pages"], INVENTORY_LIMITS.pages), maxElementsPerPage: count(values["max-elements"], INVENTORY_LIMITS.elementsPerPage), ...(values["max-seconds"] === undefined ? {} : { maxSeconds: count(values["max-seconds"], 0) }), allowLocalTarget: local });
    if ("refused" in inventory) {
      // The engine's fixed words, and its own sentences about what was asked for: nothing of a page, and no path.
      if (inventory.refused === "input-not-accepted") console.error(`The inventory was refused:\n${inventory.problems.map((problem) => `  - ${problem.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?")}`).join("\n")}`);
      else console.error(`No inventory was taken: the browser that can reach nothing but the target could not be had (${inventory.refused}). Nothing was asked of the target.`);
      return 2;
    }
    try {
      await writeFile(out, `${JSON.stringify(inventory, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    } catch {
      console.error("The inventory could not be written. Nothing is written over a file that is there.");
      return 2;
    }
    // What is printed may end up in a log that leaves the machine: numbers and the engine's fixed words, no path and nothing of a page.
    console.log(`Inventory of ${inventory.pages.length} ${inventory.pages.length === 1 ? "page" : "pages"}, taken with no model. It is not evidence and establishes nothing.`);
    inventory.pages.forEach((page, index) => console.log(`  page ${index + 1}  ${page.notTaken !== undefined ? page.notReached === true ? "not reached (the time for the whole inventory was over)" : `not taken (${page.notTaken})` : `${page.elements.length} listed${page.truncated ? ", cut at a limit" : ""}`}`));
    console.log(`sha256 ${inventory.sha256}`);
    console.log(`Written to ${out}.`);
    return 0;
  }

  // Suggested checks. It takes no model driver and opens no browser: it reads three files and writes one.
  if (command === "draft-checks") {
    // --print-approval-request and --print-model-input ask nothing of anyone, read no key and write nothing: they print
    // what an approval would say, and what the model would be sent.
    const requestOnly = values["print-approval-request"] === true;
    const inputOnly = values["print-model-input"] === true;
    const printOnly = requestOnly || inputOnly;
    const need = printOnly ? (["criteria", "revision", "inventory", "proposer"] as const) : (["criteria", "revision", "inventory", "proposer", "out"] as const);
    const missing = need.filter((name) => !values[name]);
    if (scenarioFile !== undefined || missing.length > 0) {
      console.error(`draft-checks needs ${need.map((name) => `--${name}`).join(", ")} and nothing else to read.${missing.length > 0 ? ` Missing: ${missing.map((name) => `--${name}`).join(", ")}.` : ""}`);
      return 2;
    }
    // Which proposer is said here, by name. "fixture" and "rules" cost nothing. "model" costs money, and is asked only
    // under an approval file the owner wrote, for exactly this model, target, criteria text, inventory, setups and
    // budget, and the model requests whose fingerprints it holds.
    if (values.proposer !== "fixture" && values.proposer !== "rules" && values.proposer !== "model") {
      console.error('draft-checks has three proposers: "fixture" and "rules", which call no model, and "model", which is asked only under the owner\'s approval file.');
      return 2;
    }
    const paidFlags = (["model", "paid-approval", "print-approval-request", "print-model-input", "max-usd", "max-usd-total", "max-runs"] as const).filter((name) => values[name] !== undefined && values[name] !== false);
    if (values.proposer !== "model" && paidFlags.length > 0) {
      console.error(`${paidFlags.map((name) => `--${name}`).join(", ")} ${paidFlags.length === 1 ? "is" : "are"} taken only with --proposer model.`);
      return 2;
    }
    if (values.proposer === "model") {
      if (!values.model) {
        console.error("--proposer model needs --model <id>: the one model the owner's approval names.");
        return 2;
      }
      if (inputOnly && (requestOnly || (["paid-approval", "out", "max-proposals", "fixture", "max-usd", "max-usd-total", "max-runs"] as const).some((name) => values[name] !== undefined))) {
        console.error("--print-model-input prints what the model would be sent, and does nothing else: --paid-approval, --print-approval-request, --out, --max-proposals, --fixture and a budget are not taken with it.");
        return 2;
      }
      if (!inputOnly && requestOnly === (values["paid-approval"] !== undefined)) {
        console.error("--proposer model needs exactly one of --paid-approval <file> (the owner's approval, to draft under) and --print-approval-request (to print what such a file would say, and do nothing else), or --print-model-input alone (to print what the model would be sent, and do nothing else).");
        return 2;
      }
      if (requestOnly && (["out", "max-proposals", "fixture"] as const).some((name) => values[name] !== undefined)) {
        console.error("--print-approval-request prints a request and drafts nothing: --out, --max-proposals and --fixture are not taken with it.");
        return 2;
      }
      if (printOnly && values.journey !== undefined) {
        console.error("--journey decides only what is kept of a reply: it is not sent to the model, and an approval does not name it. It is not taken with --print-approval-request or --print-model-input.");
        return 2;
      }
      if (printOnly && !Object.hasOwn(MODEL_PRICES, values.model)) {
        console.error("That model is not in the engine's price list, so what a call to it costs is not known, and no approval of it is asked for.");
        return 2;
      }
      if (!requestOnly && (["max-usd", "max-usd-total", "max-runs"] as const).some((name) => values[name] !== undefined)) {
        console.error("The budget of a paid run is the one in the owner's approval file. --max-usd, --max-usd-total and --max-runs are taken only with --print-approval-request.");
        return 2;
      }
    }
    if ((values.proposer === "fixture") !== (values.fixture !== undefined)) {
      console.error('--fixture <file> is the recorded suggestions the "fixture" proposer replays: it is needed with that proposer, and taken with no other.');
      return 2;
    }
    const most = values["max-proposals"] === undefined ? DRAFT_LIMITS.proposals : /^[1-9][0-9]{0,5}$/.test(values["max-proposals"]) ? Number(values["max-proposals"]) : Number.NaN;
    if (!Number.isSafeInteger(most)) {
      console.error("--max-proposals must be a whole number of at least 1.");
      return 2;
    }
    // The budget a request is printed with, given in full and never above the owner's standing ceilings.
    let requested: { maxUsdPerRun: number; maxRuns: number; maxUsdTotal: number } | undefined;
    if (requestOnly) {
      const usd = (text: string | undefined) => (text !== undefined && /^(0|[1-9][0-9]?)(\.[0-9]{1,2})?$/.test(text) ? Number(text) : Number.NaN);
      requested = { maxUsdPerRun: usd(values["max-usd"]), maxRuns: values["max-runs"] !== undefined && /^[1-9]$/.test(values["max-runs"]) ? Number(values["max-runs"]) : Number.NaN, maxUsdTotal: usd(values["max-usd-total"]) };
      const { maxUsdPerRun, maxRuns, maxUsdTotal } = requested;
      if (![maxUsdPerRun, maxRuns, maxUsdTotal].every((value) => Number.isFinite(value) && value > 0)) {
        console.error("--print-approval-request needs the budget asked for: --max-usd <dollars a run>, --max-runs <n> and --max-usd-total <dollars in all>, each above 0 (dollars to the cent).");
        return 2;
      }
      if (maxUsdPerRun > PAID_DRAFTING_CEILINGS.maxUsdPerRun || maxUsdTotal > PAID_DRAFTING_CEILINGS.maxUsdTotal || maxRuns > PAID_DRAFTING_CEILINGS.maxRuns || maxUsdPerRun > maxUsdTotal) {
        console.error(`That budget is not one to ask for: at most $${PAID_DRAFTING_CEILINGS.maxUsdPerRun} a run, ${PAID_DRAFTING_CEILINGS.maxRuns} runs and $${PAID_DRAFTING_CEILINGS.maxUsdTotal} in all (the owner's standing limits), and no more a run than in all.`);
        return 2;
      }
    }
    const out = values.out ?? "";
    if (!printOnly && await lstat(out).then(() => true, (error: { code?: string }) => error?.code !== "ENOENT")) {
      console.error("The output file is already there, or cannot be looked for. Nothing is written over.");
      return 2;
    }
    if (!printOnly && !(await lstat(path.dirname(path.resolve(out))).then((found) => found.isDirectory(), () => false))) {
      console.error("The output file's directory is not there. Nothing was drafted.");
      return 2;
    }
    // Each file is read whole, within a size, and what it holds is never printed: only which file could not be taken.
    const read = async (what: string, file: string): Promise<string | undefined> => {
      try {
        const found = await lstat(file);
        if (!found.isFile() || found.size > 4_000_000) throw new Error("not taken");
        return await readFile(file, "utf8");
      } catch {
        console.error(`The ${what} could not be read: it is not a file that is there, or it is too large.`);
        return undefined;
      }
    };
    const json = (what: string, text: string): { value: unknown } | undefined => {
      try {
        return { value: JSON.parse(text) as unknown };
      } catch {
        console.error(`The ${what} is not JSON.`);
        return undefined;
      }
    };
    const criteria = await read("criteria text", values.criteria!);
    const inventoryText = await read("inventory", values.inventory!);
    if (criteria === undefined || inventoryText === undefined) return 2;
    const inventoryRead = json("inventory", inventoryText);
    if (inventoryRead === undefined) return 2;
    const inventory = DraftInventory.safeParse(inventoryRead.value);
    // An inventory says of itself what it holds. One that was changed after it was taken is not the one that was taken.
    if (!inventory.success || pageInventorySha256(inventory.data as Parameters<typeof pageInventorySha256>[0]) !== inventory.data.sha256) {
      console.error("The inventory is not one this engine wrote, or was changed since: its shape or its hash does not hold.");
      return 2;
    }
    // The owner, 5 December 2026: "Require --journey with a valid approved journey for strict paid runs during the
    // initial Option F experiment. This is a restriction for the current milestone, not a permanent requirement for
    // autonomous QA." Refused here, before anything else is read for the run, before any request is built and before a
    // key is read. (A journey given is held to the inventory and to the engine's rules by drafting's admission, below,
    // before either too.)
    if (values.proposer === "model" && !printOnly && inventory.data.afterJourney !== undefined && values.journey === undefined) {
      console.error(`No model was asked, no key was read and nothing was written. ${PAID_RUN_NEEDS_JOURNEY_WORDS(inventory.data.afterJourney)}`);
      return 2;
    }
    // What is refused of the input, in drafting's words. Nothing of a file's own words is printed.
    const inputRefused = (problems: string[]) => console.error(`${printOnly ? "Nothing was printed" : "Nothing was drafted"}${values.proposer === "model" ? " and no model was asked" : ""}:\n${problems.map((problem) => `  - ${problem.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?")}`).join("\n")}`);
    // The approved check whose journey the inventory was taken after: read, and held to the inventory by drafting's
    // admission, before the setups and the test-id words are read, so that every refusal of the journey comes where
    // the refusal of a paid run without one does, before anything else is read for the run.
    let journey: BindingV2 | undefined;
    if (values.journey !== undefined) {
      const text = await read("journey", values.journey);
      const listed = text === undefined ? undefined : json("journey", text);
      if (listed === undefined) return 2;
      const shaped = BindingV2.safeParse(listed.value);
      if (!shaped.success) {
        console.error("The journey (--journey) is not an approved check of format version 2: its shape does not hold.");
        return 2;
      }
      journey = shaped.data;
      // Asked without the setups and the test-id words: no rule asked of the journey reads either, so what this refuses
      // the whole input's admission, below, refuses too. It only comes first.
      const journeyRefused = draftInputProblems({ criteria: { revisionId: values.revision!, sha256: sha256Hex(criteria), text: criteria }, inventory: inventory.data, fixtures: [], maxProposals: most, journey });
      if (journeyRefused.length > 0) {
        inputRefused(journeyRefused);
        return 2;
      }
    }
    let fixtures: unknown = [];
    if (values.setups !== undefined) {
      const text = await read("list of setups", values.setups);
      const listed = text === undefined ? undefined : json("list of setups", text);
      if (listed === undefined) return 2;
      fixtures = listed.value;
      if (!Array.isArray(fixtures) || !fixtures.every((entry) => DraftFixture.safeParse(entry).success)) {
        console.error('The list of setups is not a list of { "name", "method", "path", "body", "fields" }.');
        return 2;
      }
    }
    // The application's own test-id words, from a file it keeps ({"words": [...]}): what a model may be shown of pages
    // read signed in besides the criteria text's words (strict-view.ts). Held as drafting holds them, below.
    let testIdWords: string[] | undefined;
    if (values["test-id-words"] !== undefined) {
      const text = await read("list of test-id words", values["test-id-words"]);
      const listed = text === undefined ? undefined : json("list of test-id words", text);
      if (listed === undefined) return 2;
      const value = listed.value;
      if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).length !== 1 || !Array.isArray((value as { words?: unknown }).words)) {
        console.error('The list of test-id words is not { "words": [...] }.');
        return 2;
      }
      testIdWords = (value as { words: string[] }).words;
    }
    const input: DraftInput = { criteria: { revisionId: values.revision!, sha256: sha256Hex(criteria), text: criteria }, inventory: inventory.data, fixtures: fixtures as DraftFixture[], maxProposals: most, ...(testIdWords === undefined ? {} : { testIdWords }), ...(journey === undefined ? {} : { journey }) };
    // Admitted as drafting would admit it, before anything is printed for it or a paid run is opened for it: an input
    // that would never be drafted is given no request, nothing to approve and no entry in the ledger.
    const inputProblems = draftInputProblems(input);
    if (inputProblems.length > 0) {
      inputRefused(inputProblems);
      return 2;
    }
    if (printOnly) {
      // Worked out by the code that builds what a run would send; nothing is asked, no key is read and nothing is written.
      const run = paidRunOf(values.model!, input);
      const asks = asksOf(values.model!, input);
      if (run === undefined || asks === undefined) {
        console.error("The inventory is not one this engine wrote, or was changed since: its shape or its hash does not hold.");
        return 2;
      }
      if (!isLocalOrigin(run.target)) {
        console.error(`The inventory's target is not on this machine: paid drafting is approved for local synthetic data only, so ${requestOnly ? "no request is printed" : "what the model would be sent is not printed"}.`);
        return 2;
      }
      if (requestOnly) console.error("What an approval of this paid run would have to say, for the owner to read and decide on. Nothing was asked and nothing was written. To approve, the owner writes their name and the date in place of the two <...> values and saves it as a file of their own. The requests the model would be sent, which it binds by their fingerprints (modelInputSha256 and modelRepairTemplateSha256), are printed by --print-model-input with the same files and model.");
      else {
        console.error("What the model would be sent by a paid run of this model over these files, for the owner to read. Nothing was asked, no key was read, no connection was opened and nothing was written. The requests hold the criteria text's lines and the inventory's words as they would be sent: keep what is printed as you keep those files.");
        console.error(`Every request is written, byte for byte as it is printed below (the key in place of ${KEY_STANDS_FOR}), to ${MODEL_API_URL} and nowhere else, by a sending process of its own. That process holds the request to the approved fingerprint before it opens any connection, and sends nothing else. It is started with nothing of this command's options or environment (no NODE_OPTIONS, no proxy, no extra certificate authorities, no TLS key log, no configuration file) and an empty working directory of its own, and it verifies the API's certificate against the certificate authorities Node carries with it. The model client builds the body and reads the answer; it is not given the key, and what it would send is not sent.`);
        console.error('The model is asked with adaptive thinking at effort "medium" ("thinking" and "output_config.effort" in the body): fixed in the engine, and the owner\'s to change.');
        console.error("A second attempt of an ask (after a lost connection, a rate limit, an overload or a server error) sends the same bytes as the first.");
        console.error('The repair ask depends on the first reply in one part only: "notKept" in its user text, the list of the first reply\'s proposals the engine did not keep for a reason the model can check against what it is sent, each with the id the model gave it (where it is a name a check could have), the line it named where the criteria text holds that line, and the engine\'s reasons in its own words. A proposal refused for a rule asked against what the model is not sent (the journey a check would be carried out after, a setup, words of a page it is not shown whole) is not in it. Everything else in it is fixed, and approved by its SHA-256.');
        console.error("The setups (--setups) are not sent to the model: they decide what is kept of a reply that names one, and the approval binds them by setupsSha256.");
        console.error(`A paid run is refused, before anything is written into the ledger or sent, while any of these is set in its environment, whatever its value: ${MODEL_CLIENT_ENVIRONMENT.join(", ")}. The model client could read them to change where a request goes, how it is authenticated or what it carries. The key is read from ANTHROPIC_API_KEY alone.`);
        console.error(`The sending process runs under the Node this command runs under, whichever one the shell found: ${process.execPath} (${process.version}).`);
        console.error(`A paid run is also refused while NODE_OPTIONS is set, whatever its value, and while this command's environment holds any name but ${PAID_RUN_ENVIRONMENT.join(", ")} (and macOS's own). Each other name is said, never its value. This command holds the key, so it is started with nothing else in its environment, and never with the key on a command line (in env's arguments, say), where other accounts and exec auditing can read it: "Starting a paid run" in docs/design/DRAFTED-CHECKS.md says how, under the Node's own path (not a shim of a tool that picks the Node version, nor npx or npm, which add names of their own), from packages/agent. The refusal over NODE_OPTIONS catches a setting left there by accident; code it loaded has run before any check, and can hide itself.`);
        console.error("What this does not protect against: a machine, a Node or engine files on disk that were tampered with; this command's own process, which holds the key and builds the request, if it is already compromised (code Node is told to load into it by its own options, such as --require, --import, a loader or --inspect, or by a configuration or environment file of Node's named anywhere on its command line, runs in it and can read the key: check every argument of the command you run); and any other process of this account while the run lasts, which can read the key from this command's environment or attach a debugger to either process. A machine that reaches the API only through a proxy, or that inspects TLS with a certificate authority of its own, cannot make a paid run: the sending process uses neither, and says it could not connect, with nothing sent or charged. No paid run is made on Windows.");
      }
      // Said of an inventory read signed in: what of it the model is shown, by the stricter filter the owner decided on (the strict view, D1 of 4 December 2026), with the application's own test-id words, if they were given.
      if (inventory.data.afterJourney !== undefined) {
        console.error("This inventory was taken after an approved check's journey, in the signed-in context it ran in. Values of the check's fixture answer and texts it typed were filtered out of it, as far as a filter of known values can. On 4 December 2026 the owner decided (D1) that such an inventory of synthetic pages may be sent to the model, subject to the final approval of the spending, through the stricter filter only: of its pages, the model is shown elements found by a test id made only of words of the criteria text and of the application's own test-id words given with --test-id-words (a test id an application builds of such words alone is shown, whatever it was built from), or by a role named only with words of the criteria text; and of the words near them and the pages' titles, only words of the criteria text. Every other element and word is left out. What is sent is printed by --print-model-input. The approval would bind the inventory's SHA-256, which covers the journey.");
        console.error(testIdWords === undefined ? "No test-id words were given (--test-id-words): only test ids made of words of the criteria text are shown." : `The test-id words given (--test-id-words ${values["test-id-words"]}): ${[...testIdWords].sort().join(", ")}. The owner approves an application's list for that application, outside the engine; the filter is no guarantee that what it shows of any application is safe to send.`);
        // Said before any spending: what a paid run of this inventory needs besides the approval.
        console.error(`${PAID_RUN_NEEDS_JOURNEY_WORDS(inventory.data.afterJourney)} The journey is not sent to the model, and the approval does not name it: the inventory's SHA-256, which the approval binds, covers which check it is (its id and the SHA-256 of its binding).`);
        console.error("The one repair is handed only the proposals of the first reply that the engine did not keep for a reason the model can check against what it is sent. One refused for a rule of a check and the journey it would be carried out after, or for anything else the model is not sent (a setup, words of a page it is not shown), is not in it, and the model is told nothing of it (the owner's decision of 5 December 2026 on repair requests). A check that sees a value its own line does not state waits for a person, and those rules are not asked of it while drafting.");
      }
      if (requestOnly) console.log(JSON.stringify(approvalRequest(run, requested!), null, 2));
      else {
        // Each request as it would be written to the connection: its head, an empty line, and its body (the last line).
        // As sent, each line ends CR LF and the body ends with nothing; each fingerprint is the SHA-256 of exactly that.
        console.log(`first ask: its request, exactly as it would be sent, with ${KEY_STANDS_FOR} in place of the key (the next lines up to the fingerprint: as sent, each line but the last ends CR LF)`);
        console.log(asks.first.request.replaceAll("\r\n", "\n"));
        console.log("first ask: its fingerprint, the SHA-256 of that request (modelInputSha256)");
        console.log(asks.first.sha256);
        console.log(`repair ask, sent at most once and only if the engine did not keep a proposal of the first reply: its request as approved, with "notKept" standing for the list built from that reply, and ${KEY_STANDS_FOR} in place of the key (the next lines up to the fingerprint, likewise)`);
        console.log(asks.repair.request.replaceAll("\r\n", "\n"));
        console.log("repair ask: its fingerprint, the SHA-256 of that request (modelRepairTemplateSha256)");
        console.log(asks.repair.sha256);
      }
      return 0;
    }
    let proposer: Proposer = new RulesProposer();
    let paidRun: Exclude<ReturnType<typeof openPaidDrafting>, { problems: string[] }> | undefined;
    if (values.proposer === "fixture") {
      const text = await read("recorded suggestions", values.fixture!);
      const recorded = text === undefined ? undefined : json("recorded suggestions", text);
      if (recorded === undefined) return 2;
      proposer = new FixtureProposer(recorded.value);
    } else if (values.proposer === "model") {
      // Opened only now, when every file has been read and checked: the run is written into the approval's ledger here,
      // after what the model would be sent is held to the approval.
      const run = paidRunOf(values.model!, input);
      if (run === undefined) {
        console.error("No model was asked. The inventory is not one this engine wrote, or was changed since: its shape or its hash does not hold.");
        return 2;
      }
      const opened = openPaidDrafting(values["paid-approval"]!, run);
      if ("problems" in opened) {
        console.error(`No model was asked. The run is not under the owner's approval:\n${opened.problems.map((problem) => `  - ${problem.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?")}`).join("\n")}`);
        return 2;
      }
      paidRun = opened;
      proposer = opened.proposer;
      console.error(`Asking ${run.model} under the owner's approval: at most $${opened.approval.maxUsdPerRun} this run, ${opened.approval.maxRuns} runs and $${opened.approval.maxUsdTotal} in all.`);
    }
    let set: Awaited<ReturnType<typeof draftChecks>>;
    try {
      set = await draftChecks(input, proposer, paidRun === undefined ? {} : { paidApproval: paidRun.approval });
    } finally {
      if (paidRun !== undefined) {
        // What was spent, as the budget counted it: every attempt that failed is counted at its worst case.
        const spent = paidRun.close();
        if (spent.notSent.length > 0) console.error(`Not sent:\n${spent.notSent.map((reason) => `  - ${reason}`).join("\n")}`);
        const ledger = "problem" in spent.ledger ? `the ledger could not be read back (${spent.ledger.problem})` : `under this approval $${spent.ledger.approval.spentUsd.toFixed(4)} in ${spent.ledger.approval.runs} run${spent.ledger.approval.runs === 1 ? "" : "s"}; in all $${spent.ledger.all.spentUsd.toFixed(4)} in ${spent.ledger.all.runs}`;
        console.error(`Spent this run: $${spent.spentUsd.toFixed(4)} (as counted)${spent.stillAsking ? ", with an ask still going: the run stays in the ledger at its whole limit" : ""}. The ledger says: ${ledger}.`);
      }
    }
    if ("refused" in set) {
      // The engine's own sentences about what was asked for: a place in the input and a kind, nothing of a file's words.
      console.error(`Nothing was drafted:\n${set.problems.map((problem) => `  - ${problem.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?")}`).join("\n")}`);
      return 2;
    }
    try {
      await writeFile(out, `${JSON.stringify(set, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    } catch {
      console.error(`The set could not be written. Nothing is written over a file that is there.${paidRun !== undefined ? " The run was paid for all the same, and is in the ledger." : ""}`);
      return 2;
    }
    // What is printed may end up in a log that leaves the machine: counts, the engine's fixed words and hashes. No line, no path, nothing a proposer said.
    console.log(`Suggested checks, from ${set.proposer.label}. They are suggestions: nothing here is approved, nothing is evidence, and no check was carried out.`);
    console.log(`  lines with text    ${set.lines}`);
    console.log(`  suggested          ${set.proposals.length}`);
    console.log(`  waiting for a condition's value  ${set.needsConditionValue.length}  (not suggestions: a value only the proposer states, or another line's figure, is taken for nothing)`);
    console.log(`  waiting for a journey's approval ${set.needsJourneyApproval.length}  (not suggestions: what is typed or pressed is approved by a person, never by the proposer)`);
    console.log(`  not suggested      ${set.notProposed.length}`);
    console.log(`  not kept           ${set.rejected.length}`);
    if (set.replyProblems.length > 0) console.log(`  the proposer's reply was not read whole (${set.replyProblems.length} ${set.replyProblems.length === 1 ? "reason" : "reasons"}, in the file)`);
    console.log(`criteria sha256  ${sha256Hex(criteria)}`);
    console.log(`inventory sha256 ${inventory.data.sha256}`);
    console.log(`input sha256     ${set.inputSha256}`);
    // Information only: what was suggested does not depend on it.
    if (set.inventoryTakenAfterJourney !== undefined && set.journeyGiven !== true) console.log(`The inventory was taken after an approved check's journey (that check's sha256 ${set.inventoryTakenAfterJourney.bindingSha256}): so no draft of it is a proposal: each that would be one waits for a person, and every draft says which journey its pages were read after.`);
    if (set.inventoryTakenAfterJourney !== undefined && set.journeyGiven === true) console.log(`The inventory was taken after an approved check's journey (that check's sha256 ${set.inventoryTakenAfterJourney.bindingSha256}), and that check was given (--journey): a draft that only opens pages and reads, and sees no value but one its own line states, is suggested as a check carried out after it, whose approver affirms that the journey establishes the state; nothing here affirms it. Every other draft that is kept waits for a person, and every draft says which journey its pages were read after.`);
    console.log(`Written to ${out}.`);
    return 0;
  }

  // Decided before anything else is loaded: no manifest, no driver, no model.
  if (command === "check-remote-request") {
    if (!scenarioFile) {
      console.error("check-remote-request needs a request file");
      return 2;
    }
    try {
      const admitted = await loadRemoteRequest(scenarioFile);
      const { request } = admitted;
      // Authority is checked unless the caller says, in so many words, not to.
      // A flag that is absent or empty is never read as that.
      if (values["integrity-only"]) {
        if (values.approvals !== undefined || values["authority-keys"] !== undefined) {
          console.error("--integrity-only is not given together with --approvals or --authority-keys");
          return 2;
        }
        console.log(`Run ${request.runId} against ${request.target.baseUrl}: the request is well formed and every snapshot matches its hash.`);
        for (const snapshot of admitted.snapshots) {
          console.log(`  criteria ${snapshot.id}  sha256 ${snapshot.sha256}  approver as claimed: ${snapshot.approvedBy} at ${snapshot.approvedAt} (not verified)`);
        }
        console.log("Integrity only: authority was NOT checked. Nothing here says the control plane approved these criteria.");
        return 0;
      }
      if (!values.approvals || !values["authority-keys"]) {
        console.error("check-remote-request needs --approvals and --authority-keys, each naming a file. To check integrity alone, give --integrity-only.");
        return 2;
      }
      // Which run the caller asked for is stated by the caller, never read from the request.
      const expected = { runId: values["expect-run"], workspaceId: values["expect-workspace"], projectId: values["expect-project"] };
      if (!expected.runId || !expected.workspaceId || !expected.projectId) {
        console.error("check-remote-request needs --expect-run, --expect-workspace and --expect-project: the run its caller asked for.");
        return 2;
      }
      const mismatch = unexpected(admitted, expected as { runId: string; workspaceId: string; projectId: string });
      if (mismatch.length > 0) throw new RemoteRequestRefused(mismatch);
      // The keys come from this command's caller, never from the request.
      let trusted: Awaited<ReturnType<typeof loadTrustedKeys>>;
      let evidence: unknown;
      try {
        trusted = await loadTrustedKeys(values["authority-keys"]);
      } catch (error) {
        console.error(`The trusted keys could not be read: ${error instanceof Error ? error.message.split("\n")[0] : "unknown error"}`);
        return 2;
      }
      try {
        evidence = JSON.parse(await readFile(values.approvals, "utf8")) as unknown;
      } catch {
        console.error("The approvals file could not be read as JSON.");
        return 2;
      }
      const authorised = authoriseRemoteRun(admitted, evidence, trusted);
      console.log(`Run ${request.runId} against ${request.target.baseUrl}: every snapshot matches its hash and is approved for this run.`);
      for (const snapshot of authorised.snapshots) {
        console.log(`  criteria ${snapshot.id}  sha256 ${snapshot.sha256}  approved by ${snapshot.authority.approvedBy}, signed by key ${snapshot.authority.keyId}`);
      }
      console.log("This is a check. It starts nothing and claims nothing: a run is claimed when it starts, and starts once.");
      return 0;
    } catch (error) {
      if (!(error instanceof RemoteRequestRefused)) throw error;
      console.error(error.message);
      return 2;
    }
  }

  if (!command || !["run", "retest", "run-scenario", "replay"].includes(command)) {
    console.error(USAGE);
    return 2;
  }

  const manifest = await loadManifest(values.manifest, values["base-url"]);
  const outDir = values.out ?? path.join("runs", new Date().toISOString().replace(/[:.]/g, "-"));
  const budget = new Budget(
    {
      maxUsd: Number(values["max-usd"] ?? DEFAULT_LIMITS.maxUsd),
      maxTokens: Number(values["max-tokens"] ?? DEFAULT_LIMITS.maxTokens),
      maxMinutes: Number(values["max-minutes"] ?? DEFAULT_LIMITS.maxMinutes),
    },
    DEFAULT_PRICES,
  );
  const makeDriver = async (): Promise<Driver> => {
    if (values.driver === "bridge") {
      console.log(`Bridge: waiting for a model on http://127.0.0.1:${values.port} (POST /claim)`);
      return new BridgeDriver(Number(values.port), "external model via HTTP bridge");
    }
    if (values.driver === "recorded") {
      if (!values.recording) throw new Error("--driver recorded needs --recording <run.json>");
      return new RecordedDriver(JSON.parse(await readFile(values.recording, "utf8")) as RunReport);
    }
    return new ApiDriver({ routing: routingFromEnv(process.env), budget });
  };

  if (command === "run") {
    if (!values.ticket || !(values["pr-file"] || (values.repo && values.pr))) {
      console.error("run needs --ticket, and either --repo with --pr or --pr-file");
      return 2;
    }
    if (values.questions !== "ask" && values.questions !== "assume") {
      console.error(`--questions must be "ask" or "assume", not "${values.questions}"`);
      return 2;
    }
    // Refused here, before anything is read or run. The message names fields and rules, never a value.
    let access: TargetAccess | undefined;
    if (values["target-access"] !== undefined) {
      try {
        access = await loadTargetAccess(values["target-access"], manifest.baseUrl);
        for (const [, value] of accessSecrets(access)) NEVER_PRINTED.push(value);
      } catch (error) {
        if (!(error instanceof TargetAccessRefused)) throw error;
        console.error(error.message);
        return 2;
      }
    }
    // An empty setting is no setting: the default.
    const core = values.core || process.env.RELEASEPROOF_CORE || "pipeline";
    if (core !== "pipeline" && core !== "agent") {
      console.error(`--core must be "pipeline" or "agent", not "${core}"`);
      return 2;
    }
    const browsers = Number(values.browsers);
    if (!/^\d$/.test(values.browsers) || browsers < 1 || browsers > MOST_BROWSERS) {
      console.error(`--browsers must be a whole number from 1 to ${MOST_BROWSERS}, not "${values.browsers}"`);
      return 2;
    }
    if (browsers > 1 && core !== "agent") {
      console.error("--browsers is for --core agent alone");
      return 2;
    }
    const loaded = await loadTicketWithProvenance(values.ticket);
    const ticket = loaded.ticket;
    const pullRequest = values["pr-file"]
      ? await loadPullRequestFile(values["pr-file"])
      : await loadPullRequest(values.repo!, Number(values.pr));
    if (core === "agent") {
      if (values.driver !== undefined && values.driver !== "api") {
        console.error("--core agent holds a conversation with the model API: it takes no other --driver");
        return 2;
      }
      const instructions = ticket.description.trim() || ticket.summary.trim();
      if (!instructions) {
        console.error("--core agent needs the instructions for the test: the ticket has no description");
        return 2;
      }
      if (manifest.scope === undefined) {
        console.error('--core agent needs to know what the test may do: the manifest must say scope: "read_only" or scope: "functional"');
        return 2;
      }
      const agent = agentRoutingFromEnv(process.env);
      const driver = new ApiDriver({ routing: routingFromEnv(process.env), budget, agent });
      try {
        await mkdir(outDir, { recursive: true });
        const app = access ? { access } : undefined;
        const outcome = await runAgent({
          instructions,
          manifest,
          driver,
          budget,
          outDir,
          browsers,
          ...(values.live ? { live: new LiveLog(values.live) } : {}),
          ...(app ? { app } : {}),
          // As every run is held to the pull request's commit unless it is told not to be.
          ...(values["allow-sha-mismatch"] ? {} : { expectedSha: pullRequest.headSha }),
        });
        const report = agentReport(outcome, { ticketKey: ticket.key, pullRequest, manifest, model: agent.model, budget, outDir, ...(outcome.safeguards ? { safeguards: outcome.safeguards } : {}) });
        // The access given for the test is written nowhere, in whatever encoding a page or a model repeated it.
        const withheld = withheldOf(app);
        await writeFile(path.join(outDir, "run.json"), JSON.stringify(withheld(report), null, 2));
        await writeFile(path.join(outDir, "report.md"), withheld(renderAgentReport(report)));
        const count = (status: string) => outcome.checks.filter((check) => check.status === status).length;
        console.log(`\n${outcome.stopped ? `Couldn't finish: ${outcome.stopped}` : "The agent finished."}`);
        console.log(`AI observations, not independently verified: ${count("holds")} observed, ${count("does not hold")} mismatches observed, ${count("could not tell")} couldn't confirm, ${count("not checked")} not checked; ${outcome.findings.length} findings.`);
        console.log(`report: ${path.join(outDir, "report.md")}`);
        // No verdict was given, so none is signalled: the exit code says only that the run produced its report.
        return 0;
      } finally {
        await driver.close();
      }
    }
    const authority = await establishAuthority(loaded, values.manifest, {
      baseRef: values["base-ref"],
      trustLocalDocs: values["trust-local-docs"],
      repo: values["pr-file"] ? undefined : values.repo,
      pr: values["pr-file"] ? undefined : Number(values.pr),
    });
    for (const notice of authority.notices) console.log(`requirements: ${notice}`);
    const driver = await makeDriver();
    try {
      const report = await runPipeline({
        ticket,
        pullRequest,
        manifest,
        manifestFile: values.manifest,
        authority: authority.inputs,
        authorityNotices: authority.notices,
        driver,
        budget,
        outDir,
        maxScenarios: Number(values["max-scenarios"]),
        concurrency: Number(values.concurrency),
        allowShaMismatch: values["allow-sha-mismatch"],
        escalation: process.env.RELEASEPROOF_ESCALATION !== "off",
        questions: values.questions,
        ...(values.live ? { live: new LiveLog(values.live) } : {}),
        ...(access ? { app: { access } } : {}),
      });
      const { documented, covered, assessment } = coverage(report);
      const count = (v: string) => report.results.filter((r) => r.verdict === v).length;
      console.log(`\n${headline(assessment)}`);
      console.log(
        `\n${report.ticketKey}: ${count("passed")} passed, ${count("failed")} failed, ${count("errored")} application errors, ${count("blocked")} blocked, ${count("unverified")} unverified; ${report.plan.scenarios.filter((s) => s.status === "blocked").length} not run; ${covered}/${documented.length} documented requirements compared`,
      );
      console.log(`report: ${path.join(outDir, "report.md")}`);
      return count("failed") === 0 ? 0 : 1;
    } finally {
      await driver.close();
    }
  }

  if (command === "retest") {
    if (!values.run || !values.repo || !values.pr) {
      console.error("retest needs --run <run.json>, --repo and --pr");
      return 2;
    }
    const previous = JSON.parse(await readFile(values.run, "utf8")) as RunReport;
    const pullRequest = await loadPullRequest(values.repo, Number(values.pr));
    const driver = await makeDriver();
    try {
      const report = await retestRun({
        previous,
        pullRequest,
        manifest,
        driver,
        budget,
        outDir,
        concurrency: Number(values.concurrency),
        allowShaMismatch: values["allow-sha-mismatch"],
      });
      for (const r of report.retestOf!.rows) console.log(`${r.scenarioId}: ${r.before} -> ${r.after} (${r.how})`);
      console.log(`report: ${path.join(outDir, "report.md")}`);
      return report.results.some((r) => r.verdict === "failed") ? 1 : 0;
    } finally {
      await driver.close();
    }
  }

  if (!scenarioFile) {
    console.error(USAGE);
    return 2;
  }
  const scenario = Scenario.parse(JSON.parse(await readFile(scenarioFile, "utf8")));
  // One scenario is held to the manifest's policy as a whole run is, and to the same safeguards.
  const safeguards = Safeguards.of(manifest);
  const base = { scenario, manifest, expectedSha: values["expect-sha"], ...manifestPolicy(manifest), guard: safeguards && { safeguards, attempt: "first" as const } };

  if (command === "replay") {
    if (!values.steps) {
      console.error("replay needs --steps <file>");
      return 2;
    }
    const raw = JSON.parse(await readFile(values.steps, "utf8"));
    const steps = Step.array().parse(Array.isArray(raw) ? raw : raw.steps);
    const result = await runScenario({ ...base, guard: safeguards && { safeguards, attempt: "repeat" }, outDir: path.join(outDir, scenario.id), mode: { kind: "replay", steps } });
    printScenario(result, " (replay)");
    return result.verdict === "passed" ? 0 : 1;
  }

  const driver = await makeDriver();
  try {
    const result = await runScenario({ ...base, outDir: path.join(outDir, scenario.id), mode: { kind: "agent", driver } });
    printScenario(result);
    if (values.confirm && result.verdict === "failed") {
      const confirmation = await runScenario({
        ...base,
        guard: safeguards && { safeguards, attempt: "repeat" },
        outDir: path.join(outDir, `${scenario.id}-confirm`),
        mode: { kind: "replay", steps: result.steps },
      });
      printScenario(confirmation, " (confirmation replay)");
    }
    return result.verdict === "passed" ? 0 : 1;
  } finally {
    await driver.close();
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    const shown = error instanceof Anthropic.APIError ? `API error ${error.status}: ${error.message}` : error;
    // An error from a request the engine sent can carry the request's headers in its text: a run's access secret is
    // never printed.
    if (NEVER_PRINTED.length === 0) console.error(shown);
    else console.error(withheldScrubber(NEVER_PRINTED)(typeof shown === "string" ? shown : inspect(shown)));
    process.exit(2);
  },
);
