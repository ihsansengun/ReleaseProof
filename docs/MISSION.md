# ReleaseProof: mission and progress record

This file is the durable record of where the work stands, so that it can be picked up in a new session. It is
kept current with every merged change. Jira (project RPAI, main ticket RPAI-33) holds the detail of each step.

## The goal (owner's mission, 29 November 2026)

A complete, secure, useful AI QA engineer: read a Jira ticket and its pull request, plan tests, carry them out in
an isolated browser, compare what is seen with the approved requirements, and report Passed, Failed and
Unverified accurately, with evidence, as a GitHub Check and in a dashboard.

## Standing rules

- Never report Passed where the proof is missing. Unknown or incomplete is Unverified.
- **Trusted verdicts stay disabled** until the owner approves activation. `verdictsTrusted` is never true.
- No production deployment, no customer access, no real credentials or data, and no new spending (paid model
  calls, hosting) without the owner's approval. Fly.io: one test approved, limit $0.50, app `releaseproof-runner`
  only; blocked until the owner configures an app-specific token.
- Synthetic applications, accounts and payments only.
- Every pull request: tests, type-check, CI green, and an independent review by an agent that did not write it
  (security-focused where it matters). Blockers and high findings are fixed before merging; medium and low ones
  are recorded here or in Jira. Reviewed, green pull requests are squash-merged without asking (owner's
  permission, 29 November 2026).
- Never push to `main` directly. Never weaken a security rule to make a test pass.
- Stop and ask the owner for: a new architectural decision, a change to the security model, an unfixable
  blocker, activation of trusted verdicts, deployment, spending, real data, anything irreversible, or a missing
  permission.

## Where things stand

| Part | What | State |
|---|---|---|
| RPAI-33 a | Network checkpoint | merged (#56, fixes #60) |
| RPAI-33 b | Browser isolated from the network, files and processes; own sandbox on | merged (#57, #61, #62) |
| CI | Isolation job as an ordinary user; no administrator rights for installs | merged (#58, #59) |
| RPAI-33 c1 | Check runner uses a and b; one-time tickets; anything unaccounted is Unverified | merged (#64) |
| RPAI-33 c2a | Leave-time by observation on the protected path | merged (#65) |
| RPAI-33 c2b | A write nobody approved is not sent; a read the page gives up itself stops no check and never makes one failed | merged (#66; made stricter with the demonstration) |
| Demonstration | The synthetic shop on the protected path, run by hand (`eval/demonstrations/shop-protected`) | merged (#67); fixture text awaits the owner's approval |
| Binding format V2, stage 2a | The version 2 binding as a type, its field sequence, and the text an approver is shown, rendered by a fixed template | merged (#68) |
| Binding format V2, stage 2b | The wording safeguard as a module: every wording under a kind, every hit with its place, a version | merged (#69) |
| Gate | What an act's request must carry, signed by the approver (needs binding format V2) | not started |
| Binding format V2, stage 3a | Version 2's hashes; a signed statement may name version 2; refused unless made under this engine's wording and list versions and rendered as this engine renders it | merged (#70) |
| Demonstration, whole chain | The synthetic shop from a signed approval to a signed result (`eval/demonstrations/shop-approved`), run by hand, through a remote run that carries its approved checks out; says of itself that it is not trusted | merged (#74); changed on 1 December 2026 to the two statements the owner approved that day, word for word (not merged yet). How each is checked was approved by nobody through the approval screen |
| Approved checks and envelope, engine side | What the approved checks of a run come to, counted over the signed sets; the text a worker signs for a result and the checks a server makes of it | merged (#73) |
| Protected path over https | The isolated browser, the checkpoint and the runner together over https | merged (#72) |
| Binding format V2, stage 3b | The engine's own questions about the text a check rests on; the signed confirmations must be exactly those. Rebuilt on the owner's two rules: plain text only, and the approver marks what governs a requirement and affirms that nothing else does | merged (#81), on the owner's rules of 29 and 30 November 2026; reviewed with no blocker or high open |
| Binding format V2, stage 4a | The runner carries out a version 2 binding handed to it directly: the approved drawing time in every reading, the longer hold, refusal of one that is not whole or not rendered as this engine renders it. Called by nothing; version 1 carried out as before | merged (#78), after six reviews: the first three and the fifth each found a high, all fixed; the fourth and sixth found none. Reads at particular instants, at most 0.3 s apart: not proof of what was shown between |
| Binding format V2, pages that poll | Once a version 2 reading is made, a page that sends reads by itself is given up to a second and a half for one to be answered before it is closed; nothing is read in that time | merged (#80), reviewed with no blocker or high. Lows recorded: nothing pins that the wait is skipped when a reading fails; one test of the drawing suite ("a number that outstays the drawing time...") failed once in five full runs, by timing |
| Binding format V2, stage 4b | Signed sets of version 2 may be handed to the runner; version 1 is known and no longer carried out; the runner's suite, the protected path's suite and both demonstrations carry out version 2 | merged (#83) |
| Binding format V2, stage 5, first part | The approval kit: the engine's own rules for what an approver is asked and shown, built into one file for the dashboard to carry, with a set of vectors (drafts, the questions or refusals, the rendered text and its hashes) that hold the file and the engine together. No screen, nothing stored, nothing signed | merged (#84) |
| Binding format V2, stage 5, in the dashboard | The dashboard carries the kit (held to the engine's pinned hash and its 29 vectors) and lays out, for one proposed check, the engine's reasons for refusing it or the exact text to approve with the engine's questions. What governs a requirement, the affirmations and the answers are the approver's and are never taken from a draft. No page, nothing stored, nothing signed | merged (dashboard #21) |
| Binding format V2, stage 5: the words asked | The kit hands on the fixed words of the two affirmations and of each question (the very sentences of the text that is approved), so that a screen asks in the engine's words. A text that raises more questions than a binding can carry (40) is refused in words of its own, where before it could be asked about and then never stand | merged (#85; the dashboard takes it: dashboard #23) |
| Trusted checks, stage 5: what is stored | In the dashboard's database: the criteria text as written, numbered and hashed by the database, with an owner's approval and its withdrawal; and proposed checks, an owner's approval of one (the check as approved, the text shown, what was affirmed and confirmed) and its withdrawal. The database holds what it can; the engine's rules are not in it, and what issues a statement for a run must check again. No run reads any of it, nothing is signed, and none of it is applied to a hosted database | merged (dashboard #22, #24) |
| Trusted checks, stage 5: the pages | In the dashboard: a criteria document's page (its text by revision, an owner's approval and its withdrawal, proposed checks and a new proposal) and a proposed check's page. On the latter an owner marks which other text governs the requirement (nothing is marked for them: not by the proposal, not by a link), reads the engine's own text of what would be approved for exactly those marks, and ticks each affirmation and each question by itself; a changed mark takes the text and the form away until the check is shown again. The server works out everything that is stored. No run reads any of it | merged (dashboard #25, #26, #27) |
| Trusted checks, stage 6: the result format | Result format version 2: version 1 with the approved checks of the run beside it (each by the hash of its exact binding, with its outcome and fixed reason; the sets by their hashes; what they come to), saying of itself that it is not trusted, never raising or lowering the verdict, and written only in the shape the engine's own counting gives, consistent with itself (the bindings are not in it, so it does not show that a hash is real: that is the envelope's work). A run record has a place for it | merged (#87) |
| Trusted checks: a run carries its approved checks out | A remote run that is given the signed sets of its approved checks carries each check out after its scenarios, in the browser that can reach nothing but the target (no other browser is tried: without it a check is Unverified), counts them over the signed sets and reports them in format version 2, untrusted, beside a verdict they neither raise nor lower. It carries out only sets that came out of the engine's own check of the signed statements for that run, under a key that run was authorised with, from one frozen copy of the list it was handed (that those keys are the control plane's is for whoever names them: for the command, its file of keys). Checks not started within the run's time limit are Unverified, not carried out. A run whose checks cannot all be carried out or counted writes an explicit errored result with a fixed, safe reason (the owner's decision of 1 December 2026): checks whose records stand keep what they came to, a real failure too; a check that was not carried out, or whose record could not be counted, is Unverified, not carried out. The result also carries a fixed code for such a run (`erroredBecause`). A run that is given no sets writes what it wrote before, byte for byte. Nothing gives a run signed sets but the `run-remote` command, when it is handed binding statements signed by a trusted key (`--approved-checks`): no worker and no control plane does | merged (#89, commit 42e028c; reviewed independently before merge) |
| Result envelope, stage E1: its own module, the signature check, the kit | The envelope a result is signed in stands in a module of its own that loads no browser (`envelope.ts`; what signs is apart, in `envelope-signing.ts`). The signature check has a name (shape, key, signature: `stands`, `malformed` or `signature`), and the engine's whole check is written in terms of it. An envelope kit, built into one file and pinned as the approval kit is, hands a server that check and the signed text and nothing that signs, with 116 vectors signed by test keys (what stands, and a case of every refusal; the forms of an id, the sequence and limits of the lists, and each way a key as text is refused for its point) that hold the built file, the engine and, later, the dashboard's database together. No run makes a key or signs anything; nothing is trusted | merged (#91, commit 3c85a53) |
| Result envelope, stage E2: a run signs its result | Behind a switch that is off unless given (`run-remote --sign-result`; off, the command writes byte for byte what it wrote before and makes no key), a remote run makes an Ed25519 key of its own, writes the public half to `run-key.pub` before it carries anything out, and when its result is written signs an envelope (`envelope.json`) over the bytes of `result.json` as they are on disk, the run's ids, snapshots and signed sets, and each picture that travels (a picture that is missing, a link or outside the run's directory is left out, never signed as if present). Record, result and envelope are written together or not at all. The private half stays in one module's memory and is in no file or output. The engine contacts no server and holds no credential; whoever starts the run registers the key. An envelope shows that a result was not altered after it was signed with the run's key, and nothing more. The dashboard stores what a run was dispatched with, registers a run's key and checks an envelope, on a local database only (rows below); nothing is hosted, and nothing is trusted for it | merged (#92, commit c66a752) |
| Result envelope, stage D1, in the dashboard | A migration on the local database: a schema for the worker's functions that the data interface does not serve, a record of each dispatch (project, origin, the two times, snapshots, sets), a credential for the run's worker issued at dispatch, and a check of what the database would log. Applied to no hosted database | merged (dashboard #30, commit 6b48bba) |
| Result envelope, stage D3, in the dashboard | A migration on the local database: the backend's own role, which reads no table, and the worker functions it alone may call (registering a run's key, reporting that a run ended in error, recording a signed result), with the engine's refusal vectors run against the database. Applied to no hosted database | merged (dashboard #31, commit e5727bb) |
| Result envelope, stages D2 and D4, in the dashboard | The dashboard carries the engine's envelope kit, held to its pinned hash; the worker's three routes (key, result, ended) reach the database through the backend's own connection; and the run's page checks a stored signature again each time it shows the result and says "Signature checked" only if it verifies. Local only; nothing is trusted for it | merged (dashboard #32, commit d8eb57d) |
| Trusted verification, the rest | The dashboard's ingestion of format version 2 (still refusing trust) and its rendering, untrusted (the rest of stage 6); the signed result envelope's other half (stage 7); independent review of the whole (stage 8); activation (stage 9, the owner's) | stage 6 and stage 7 merged (rows above; nothing applied to a hosted database, nothing trusted); stage 8 not started; stage 9 is the owner's |
| Customer workflow | Jira ticket to GitHub Check to dashboard, on the protected path | not started |

## Open items (to close before customer use)

1. **Unresolved:** an intermittent failure of "evidence says what it does not have" in `test/evidence.test.ts`
   (CI, once). Not reproduced in about 80 further runs. The tests now print the cause if it recurs.
2. Memory and processor limits for the browser, with a size cap on its in-memory writable places.
   Also: the renderer of the approver's text reads a document of several hundred fence openings of ever
   shorter length in about a second and a half (low; classify each line once).
   Also: the CI `test` job takes about twenty-five minutes (30 November 2026); its limit is 45 minutes. If it keeps
   growing, split the suite across two jobs.
3. (Done.) A test that the browser's sandboxed page processes are gone after it is ended: they are counted
   across the machine before the browser is started, with a page open, and after it is ended.
4. (Done.) A test of the engine's outside check for a browser told to go without its sandbox, on its own: with
   the view of the files made as it should be and only the sandbox told off, nothing else refuses it, and the
   test fails with that check taken out.
5. The protected path is tested on one machine, over plain http and over https (the three parts together). Not
   yet: an application on another machine; a real authority's certificate; a setup call over https to an
   application whose certificate comes from its owner's own authority.
6. Step D (file and process isolation) is untested on the intended hosting (Fly.io).
7. Applications that use WebSockets, HTTP authentication, file downloads or speculative loading cannot be
   verified on the protected path: their checks are Unverified.
8. Reading tickets and planning tests use a paid model. No paid model calls are approved yet: the owner's
   approval is needed before that part of the workflow can be exercised for real.

9. **Closed as a failing test; open as a limit of the plain path (owner's decision, 30 November 2026).**
   The strong test of accounting for every request is on the protected path, where it holds; the plain
   path's test says only that a request the engine is told of is never passed over, and prints, without
   failing, any run in which it was not told. The limit is stated in `docs/design/NETWORK-CHECKPOINT.md`.
   Why the browser library does not report such a request is still not known. The history:
   **Proximate cause established (29 November 2026): the runner is never told of the request.** Run 1,320 times through the runner by a harness (`eval/investigations/unseen-requests`,
   "In the runner itself"): in the 1,014 runs in which the application was asked, the check ended verified in
   exactly the 3 in which the engine was never told of the request, each arriving 3 to 6 ms after the engine had
   closed its page; in the 1,011 in which it was told, never. An independent reviewer could not refute it and
   added 464 asked runs of the same kind (3 not told, all verified). So the failure is a
   request the runner is not told of when a page is closed, not a fault in what the runner does with a
   request it sees. The plain path cannot see such a request; on the protected path it bears no ticket and is
   refused at the checkpoint. The history, as it was written while the cause was not known:
   **Seen four times (29 November 2026: three times in CI, once here; not in some twenty further runs):** the
   test "a request that fails in the last moments of a check is not passed over" found a check verified
   although the application had been asked for a request that it cut off. The cause is not known. Three
   changes were made on the plain path, each of which can only make a check unverified: the runner no longer
   passes over a request cancelled by its own closing of a page; a request a page sends after its closing has
   begun ends the check; and a cancelled read counts as given up by its page only where that page is known and
   open. The failure was seen once more with the first of these in place, so that one is not the fix; the other
   two have not been tried against it. The test now prints what the engine recorded. **A failure of that test
   in which the application was asked and the check was verified is this item: its printed record is to be
   added here. Any other failure of the test is a failure of the change under test.** Two paths remain that
   none of the three covers, by an independent reading of the browser library: a request the library sends on
   by itself without telling the engine (where it does not know the frame), and a request the application cut
   off that the browser reports as cancelled on a page that is open (the record will then show a read given
   up). All of this is on the plain path; the protected path counts what reaches the application at the
   checkpoint. On the plain path a page that polls the application, or has something under way when it is
   closed, may now end unverified; what the approver lists as sent by the application itself is exempt, but
   only without a query.
   *Fourth sighting* (CI on the pull request that adds the closing-page test for the protected path, a change to
   tests only, all three changes in place): cut off 2620 ms after the page loaded;
   `{"outcome":"verified","expected":"100","stepsDone":1,"writesCounted":0,"requestsSeen":5,"readsGivenUp":0,"contradictionSeen":false,"finalReadings":[{"afterMs":1775,"value":"100"},{"afterMs":3513,"value":"100"},{"afterMs":5164,"value":"100"},{"afterMs":6763,"value":"100"},{"afterMs":9451,"value":"100"}],"durationMs":9575}`.
   The engine saw five requests, counted no read as given up, and verified. So none of the three changes is
   the fix, and the record agrees with a request the engine was never told of. The test took 91 seconds.
   *Two other failures in the same three CI runs, neither in a file the change touched.* (a) The secure-page
   test of the checkpoint required that a beacon sent as a page is left reach the checkpoint within ten
   seconds; once it did not. The test now requires the refusal of a request that is certain to be sent, and of
   the beacon only that it never reaches the application and that any record of it is a refusal (independently
   checked: the changed test fails for a checkpoint broken three ways). When the browser sends no beacon, the
   beacon's two requirements say nothing, and the test waits its ten seconds. (b) `independent-evidence.test.ts`
   stopped for 25 minutes in "opening a page that sends the browser back to the one typed into" and the job
   was cancelled at its limit; not seen in 20 runs here; cause not known; the tests of that file have no time
   limit of their own, so one stop costs the whole job.
   *What the three sightings rule out.* The first was on `main` straight after the merge of part c2a
   (`342a646`), before the rule about reads a page gives up existed: so that rule is not the cause. The third
   was with the first of the three changes in place: so the passing over of a cancelled request is not the
   whole cause either. What is left is the first of the two paths above: a request the browser library sends
   on by itself, without telling the engine, while a page's frame is being taken down. If that is it, the
   plain path cannot see such a request at all, and only the checkpoint of the protected path can, where a
   request without a ticket is refused and counted. Not shown; to be tried by sending such a request through
   the protected path.
   *Shown since, by the browser library alone* (`eval/investigations/unseen-requests`): when a page is closed
   while its script is sending, some requests reach the server that the library never tells of (310 of 4,448
   in one run; 77 of 4,885 with script switched off first, as the runner does). An independent reviewer set
   out to refute it and confirmed it, also for a single request on a timer, which is the test's own shape (22
   of 400 rounds; 6 of 400 with script off), and found a second kind: requests told of that the route never
   held. That is enough to explain the failure, and it is not shown to be what happened in the three sightings. The plain path cannot count what it
   is not told of; the protected path refuses a request without a ticket before the application sees it. What
   to do with the test, which asserts of the plain path something it cannot promise, is for the owner.

## What the shop demonstration needs (found 29 November 2026)

- The shop's requirement ("after a first paid order of $24.99 the loyalty balance is 124 points") cannot be
  written as a version 1 binding: the rules ask for a second value on a page that changes with each write (a
  witness), and the shop shows none for the payment. By the owner's earlier decision the demonstration uses a
  separately approved fixture of exact statements, and criteria that are not bound stay Unverified; the shop
  and the requirement are not changed to fit. The fixture's text must be shown to the owner before it is used.
- The model-free path for the existing engine is its replay mode; planning from a ticket needs a paid model.

## Remaining plan, in order

1. The shop demonstration as a repeatable script (done, #67), and the whole chain from a signed approval to a
   signed result (done, #74).
2. The protected path over https (done, #72: three parts together against stand-in applications; the shop
   itself has not been run over https).
3. TRUSTED-BINDING stages 5 to 8: store, propose and approve bindings (dashboard and database; of this, what
   is stored is done: dashboard #22, #24); result format version; the signed result envelope; independent
   review of the whole. Stage 9 (activation) is the owner's.
4. BINDING-FORMAT-V2 stages 2 to 5: 2 to 4 are done (4b: #83). Of 5, the approval kit is done (#84), the
   dashboard carries it (dashboard #21), the kit hands on the fixed words of the affirmations and questions
   (#85), and the dashboard has taken that kit (dashboard #23). The screens follow, and with item 3 what is
   signed.
5. The customer workflow on the protected path: ticket and pull request in, GitHub Check and dashboard out.
6. Product readiness: limits, costs, credentials handling.

## A decision taken and to be confirmed by the owner (29 November 2026)

Tying an act's write to the form of the pressed element by reading the page ("form-bound write") was built
twice and withdrawn after two independent reviews: it could be made to count requests that were not what it
said, and the page controls what is read. The proposal in its place: the approver signs what the act's
request must carry, as part of binding format version 2, and the runner holds the request against that.
Until then an act's write is identified by method, address and there being exactly one, and this is listed
as a gate before trusted verdicts.

## A limit on reporting failures (29 November 2026; decided 1 December 2026)

A check in which a page cancels a read of its own can be verified but is never reported failed
(the engine cannot tell a deliberate cancel from the page giving up on a slow answer, and something not
observed must never become a failure). The synthetic shop's framework cancels its own link pre-loads on every
page, so on the shop a wrong value is reported as "seen, unverified" and not as failed. To let such a check
fail, the approver would have to say which reads a page may give up (a field of the binding, format version
2). **Decided, 1 December 2026:** the conservative rule stands, and no such field is added. In the owner's
words: "Never allow an approver to turn missing network evidence or abandoned reads into a Failed verdict.
Uncertainty remains Unverified."

## What stands between this and a trusted result (29 November 2026; gate 2 as of 1 December)

Each is a gate, and none is passed until everything in it is done. Trusted verdicts are disabled. One kind of
run uses the parts above: a remote run started by the `run-remote` command with binding statements signed by a
trusted key carries the approved checks out and reports them, untrusted (1 December 2026). No worker, no control
plane and no customer's run does.

1. **Done: the approval screens** (binding format version 2, stage 5; dashboard #25, #26, #27), with the
   engine's part before them (3b, 4a, 4b and the approval kit). The owner decided on 1 December 2026 what was
   open here (below): a model may suggest marks, which a person must review and approve one by one; no second
   confirmation where the approving action is already explicit; withdrawing needs a confirmation and an audit
   record. This change does not touch the dashboard: whether its pages already do all of that is to be checked
   there.
2. **Done on a local database: bindings stored, proposed and approved** (TRUSTED-BINDING stage 5; dashboard
   #22, #24, #26). The hosted database is not to be touched without the owner's approval. Whatever issues a
   signed statement for a run must check what is stored with the engine's rules again: an owner can write a
   row without the dashboard.
3. **A result that carries the approved checks** (stage 6). The format exists (version 2), the writer carries
   what a run record holds, and a remote run that is given signed sets carries the checks out and puts what
   they came to there (#89). Such a run is started by the `run-remote` command, by hand, with
   binding statements signed by a trusted key; and by the demonstration script
   (`eval/demonstrations/shop-approved`), by hand, which makes the same calls with a stand-in key of its own. By
   nothing else. Merged since: the dashboard's ingestion of version 2, refusing trust, and its rendering,
   untrusted (dashboard #28, commit a55ec9c); #89 was reviewed independently before it was merged. Not
   checked for this record: whether the dashboard shows an errored result of such a run as errored.
4. **The envelope's other half** (stage 7): a credential of the worker's own, registration of the run's key,
   and a named server component that alone may record that an envelope was verified. The owner decided the
   component on 1 December 2026 (below): the dashboard's backend. Built and merged in both repositories on
   1 December 2026 (the rows of the table above), for a local database only: no migration is applied to a
   hosted database, no worker is hosted, and no result is trusted for it.
5. **An independent review of the whole**, with the exact change that activation would make (stage 8).
6. **Activation** (stage 9): the owner's, explicitly, first for the synthetic shop on a development database.
7. **The customer workflow** on the protected path: reading a ticket and planning tests need a paid model,
   for which no budget is approved; hosting needs the Fly.io token.
8. **The open items above**, among them two intermittent test failures whose causes are not known (items 1
   and 9), limits on the browser's memory and processor time, and worker-level outbound network restrictions.

## Decisions the owner still has to make

- **Decided, 29 November 2026. Binding format V2, stage 4a:** the strictest practical sampling rule within
  the current architecture (choice (a)); the limit stays documented: sampling proves what was observed at
  particular times, not what remained visible between readings, and nothing may claim an uninterrupted
  display was proven. Not merged until a fourth independent review is clean and CI is green on the final
  commit. A short, bounded wait for a polling page's own reads is approved, provided it never extends the
  approved drawing deadline or weakens network security.
- **Decided, 29 November 2026. Binding format V2, stage 3b:** plain text only; and a human approver marks
  which surrounding text governs a requirement. Rebuilt on those two rules; **and on 30 November 2026: a list
  is a block of its own; a hyphen that touches a digit is not plain; a criteria text that holds a block of
  markup, a comment or front matter is refused until such things are supported; an approved requirement is
  never changed by the engine, and one that must be rewritten needs a new approved revision.**
- **Decided, 30 November 2026. The intermittent runner failure (open item 9):** its proximate cause is
  established (requests the runner is not told of when a page is closed). The strong test of accounting for
  every request moves to the protected path; the plain path's limit is stated plainly, and nothing claims
  the plain path can detect a request it is never told of.
- **Decided, 30 November 2026. The polling wait:** no extra sample after it; the reviewed implementation and
  its documented limits stand.
- **Standing rule from the owner, 29 November 2026:** no owner-only decision is made provisionally on the
  owner's behalf, even when the option seems conservative. (Choice (a) was built before the owner ruled;
  that was wrong, and is not to be repeated.)
- **Decided, 1 December 2026. The demonstration statements.** Approved by the owner exactly as: (1) "With
  two Canvas Tote Bags in the cart, the cart subtotal is $49.98." (2) "With two Canvas Tote Bags in the cart,
  the cart shows 49 purchase points for this purchase." In the owner's words: "Statement 2 means 49 points
  earned from this purchase, not 149 total points. Keep the original $24.99 → 124-point requirement separate
  and uncovered until actually tested." (The owner's instruction of 30 November 2026 led to this wording: "For
  statement 2, distinguish purchase points from the total balance. If the intended total includes 100 welcome
  points and 49 purchase points, the total is 149. Keep the original 124-point requirement separate and
  uncovered until it is actually tested.") Done, 1 December 2026: the demonstration script
  (`eval/demonstrations/shop-approved`) carries the two approved statements word for word, through a remote
  run that carries its approved checks out, and keeps the 124-point requirement in its text with no check
  bound to it. Run twice against each shop: on the shop as it is, both checks verified; on the copy with the
  deliberate fault, both unverified and neither failed (`read-given-up` for the subtotal, with another value
  seen; `condition-not-met` for the points). Not trusted. The owner approved the statements; how each is
  checked (the element read, the steps, the times) was written by the demonstration's author and approved by
  nobody through the approval screen. It is signed with the script's own stand-in key; the stand-in also gave
  the approver's affirmations. The earlier script (`eval/demonstrations/shop-protected`) still carries
  the earlier wording of statement 2 ("49 potential loyalty points"), which is not the approved statement.
- **Decided, 1 December 2026. Whether a draft's marks may be shown to an approver as a proposal.** In the
  owner's words: "AI may suggest governing-text selections, but a human must explicitly review and approve
  them." As built (dashboard #27), the page starts from no marks, reads none from a proposal or an address,
  and shows none that the person did not make. A screen that shows suggested marks is not built.
- **Decided, 1 December 2026. Whether approving a check, or withdrawing an approval, needs a second
  confirming step.** In the owner's words: "Do not add a redundant second confirmation if the final approval
  action is already explicit." And: "Withdrawing an approval requires confirmation and an audit record." As
  built before the decision, each was one press of its own button, after every statement and question had
  been ticked singly.
- **Decided, 1 December 2026. Characters that cannot be seen, or that change the direction of text, in a
  criteria text.** In the owner's words: "Refuse invisible or direction-changing characters in criteria used
  for trusted verification, with clear feedback." As built before the decision, such a text was stored and
  shown as it is; the engine already refuses a binding whose quote, or a line shown with it, holds such
  characters.
- **Decided, 1 December 2026. What a run writes when its approved checks cannot be carried.** In the owner's
  words: "When approved checks cannot be carried out, write an explicit errored run result with a safe
  reason. Do not omit the result silently. Do not mark an unexecuted check Passed or Failed. Preserve accurate
  coverage information and mark unexecuted checks Unverified. If the engine cannot safely produce its result,
  the control plane should still record that the run ended in error." Built in the engine with the change
  that first gives a run approved checks (`docs/remote-result-format.md`, "A run whose approved checks could
  not be carried out or counted"). The control plane's own record that a run ended in error when the engine wrote no result is built
  (dashboard #31 and #32: a worker reports it with the run's credential). Not built: a record for a worker that
  goes silent, which is open for the owner.
- **Decided, 1 December 2026. The server component for result authenticity.** In the owner's words: "Use the
  dashboard backend/control plane as the authoritative server component. I approve implementing worker
  authentication and run-bound signing-key registration." Local first. No production credentials, no
  deployment and no hosting cost without separate approval. Built and merged, for a local database only
  (dashboard #30, #31, #32; engine #91, #92).
- **Decided, 1 December 2026. The backend's credential for result authenticity.** The owner chose "Narrow
  database role": the backend gets a database login of its own that can call a handful of worker functions
  and read no table. It is not a service-role key. The Ed25519 signature is kept. It is one new secret in the
  backend, a local value for now. Nothing is hosted without separate approval. Built on the local database
  (dashboard #31, #32).
- **Decided, 1 December 2026. Missing evidence never becomes a failure.** In the owner's words: "Never allow
  an approver to turn missing network evidence or abandoned reads into a Failed verdict. Uncertainty remains
  Unverified." So the approver is given no way to list reads a page may give up so that such a page can be
  reported failed: the conservative rule under "A limit on reporting failures" above stands.
- Whether the approver signs what an act's request must carry (proposed in place of the withdrawn form-bound
  rule). Still open.
- **Decided in principle, 1 December 2026. How a person's data is erased.** In the owner's words: "Design
  personal-data deletion around data minimisation, deletion or anonymisation of identifying data, and
  preservation of only legitimately necessary non-identifying audit records." Not designed in detail and not
  built. As it stands, a user who wrote a criteria revision, proposed a check, approved or withdrew cannot be
  removed while the record stands, because the records are kept for good. To be settled before real people
  use it; today every account is synthetic.
- **Still needing the owner's separate approval, each time** (confirmed 1 December 2026): activation of
  trusted verdicts (stage 9), applying migrations to a hosted database, paid model calls, Fly.io, and any
  production execution.
- **Applying the new tables to a hosted database** (dashboard migrations of 1 December 2026): done only with
  the owner's approval, given each time, whoever carries it out, as before. Not asked for yet: nothing uses
  them.
- Activation of trusted verdicts (never without explicit approval).
- A budget for paid model calls, when the workflow needs them.
- The Fly.io token for the approved hosting test.
- Branch protection: make `test` and `isolation` required checks on `main` (recommended, not yet set).

Open for the owner as of 1 December 2026, after the result envelope's stages were merged:

- A worker that goes silent leaves its run queued or running, with no record that it failed
  (`docs/design/RESULT-ENVELOPE.md`, question 6).
- Whether the existing token path should refuse very large and very small numbers, as the worker path now
  does. It has the same expansion of a number into a long text as before, and was left unchanged to preserve
  the format it supports.
- The demonstration against the deliberately faulty shop reports Unverified, not Failed. So detection of a
  genuine defect as Failed is not yet demonstrated.
- Applying migrations to a hosted database.
- A budget for paid model calls.
- Hosted execution.
- Activation of trusted verdicts.
- Questions 2 to 6 of `docs/design/RESULT-ENVELOPE.md` ("Open questions for the owner") are still open and
  unanswered.
