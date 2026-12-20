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
  calls, hosting) without the owner's approval. Fly.io: the earlier conditional $0.50 test is withdrawn. In the
  owner's words, in a message to the working session on 2 December 2026 (after RPAI-33 comment 10183, and
  recorded on RPAI-33 since): "The earlier conditional $0.50 Fly.io experiment is no longer authorised. No
  Fly.io spending or hosted execution without a new explicit approval." Confirmed on 3 December 2026: "No
  hosted migrations, Fly.io spending or paid-model calls are authorised." For the Chromium 159 demonstration
  and dogfooding runs the owner chose GitHub Actions (3 December 2026: "Use GitHub Actions for the real
  Chromium 159 demonstration and dogfooding runs.", with among its requirements "Synthetic test data only." and
  "No paid services or hosted database changes.").
  On 6 December 2026 the owner approved, each separately: one Fly.io isolation feasibility test (at most US$0.25,
  run once, with the result "Isolation worked": the test's words, dashboard Actions run 47642965579); a staging dashboard on its own Supabase project,
  promoted only through a two-run owner approval; and the design and building of a hosted Fly.io runner for the
  synthetic shop, and an integrated "Suggest checks" in the dashboard (see the decision record). The rest of Stage 2
  of hosted testing, and its Stage 3, are not approved. "Each actual Fly.io experiment
  requires separate spending approval." Production, real websites, paid model calls and trusted verdicts stay
  unauthorised.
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
| Demonstration, whole chain | The synthetic shop from a signed approval to a signed result (`eval/demonstrations/shop-approved`), run by hand, through a remote run that carries its approved checks out; says of itself that it is not trusted | merged (#74); changed on 1 December 2026 to the two statements the owner approved that day, word for word (#90, commit eab872b). How each is checked was approved by nobody through the approval screen |
| Approved checks and envelope, engine side | What the approved checks of a run come to, counted over the signed sets; the text a worker signs for a result and the checks a server makes of it | merged (#73) |
| Protected path over https | The isolated browser, the checkpoint and the runner together over https | merged (#72) |
| Binding format V2, stage 3b | The engine's own questions about the text a check rests on; the signed confirmations must be exactly those. Rebuilt on the owner's two rules: plain text only, and the approver marks what governs a requirement and affirms that nothing else does | merged (#81), on the owner's rules of 29 and 30 November 2026; reviewed with no blocker or high open |
| Binding format V2, stage 4a | The runner carries out a version 2 binding handed to it directly: the approved drawing time in every reading, the longer hold, refusal of one that is not whole or not rendered as this engine renders it. Called by nothing; version 1 carried out as before | merged (#78), after six reviews: the first three and the fifth each found a high, all fixed; the fourth and sixth found none. Reads at particular instants, at most 0.3 s apart: not proof of what was shown between |
| Binding format V2, pages that poll | Once a version 2 reading is made, a page that sends reads by itself is given up to a second and a half for one to be answered before it is closed; nothing is read in that time | merged (#80), reviewed with no blocker or high. Lows recorded: nothing pins that the wait is skipped when a reading fails; one test of the drawing suite ("a number that outstays the drawing time...") failed once in five full runs, by timing |
| Binding format V2, stage 4b | Signed sets of version 2 may be handed to the runner; version 1 is known and no longer carried out; the runner's suite, the protected path's suite and both demonstrations carry out version 2 | merged (#83) |
| Binding format V2, stage 5, first part | The approval kit: the engine's own rules for what an approver is asked and shown, built into one file for the dashboard to carry, with a set of vectors (drafts, the questions or refusals, the rendered text and its hashes) that hold the file and the engine together. No screen, nothing stored, nothing signed | merged (#84) |
| Binding format V2, stage 5, in the dashboard | The dashboard carries the kit (held to the engine's pinned hash and its 29 vectors) and lays out, for one proposed check, the engine's reasons for refusing it or the exact text to approve with the engine's questions. What governs a requirement, the affirmations and the answers are the approver's and are never taken from a draft. No page, nothing stored, nothing signed | merged (dashboard #21) |
| Binding format V2, stage 5: the words asked | The kit hands on the fixed words of the two affirmations and of each question (the very sentences of the text that is approved), so that a screen asks in the engine's words. A text that raises more questions than a binding can carry (40) is refused in words of its own, where before it could be asked about and then never stand | merged (#85; the dashboard takes it: dashboard #23) |
| Trusted checks, stage 5: what is stored | In the dashboard's database: the criteria text as written, numbered and hashed by the database, with an owner's approval and its withdrawal; and proposed checks, an owner's approval of one (the check as approved, the text shown, what was affirmed and confirmed) and its withdrawal. The database holds what it can; the engine's rules are not in it, and what issues a statement for a run must check again. No run reads any of it, nothing is signed, and none of it is applied to a hosted database (the authors' statement; see "Open for the owner") | merged (dashboard #22, #24) |
| Trusted checks, stage 5: the pages | In the dashboard: a criteria document's page (its text by revision, an owner's approval and its withdrawal, proposed checks and a new proposal) and a proposed check's page. On the latter an owner marks which other text governs the requirement (nothing is marked for them: not by the proposal, not by a link), reads the engine's own text of what would be approved for exactly those marks, and ticks each affirmation and each question by itself; a changed mark takes the text and the form away until the check is shown again. The server works out everything that is stored. No run reads any of it | merged (dashboard #25, #26, #27) |
| Trusted checks, stage 6: the result format | Result format version 2: version 1 with the approved checks of the run beside it (each by the hash of its exact binding, with its outcome and fixed reason; the sets by their hashes; what they come to), saying of itself that it is not trusted, never raising or lowering the verdict, and written only in the shape the engine's own counting gives, consistent with itself. The bindings are not in it, so it does not show that a hash is the hash of a real binding. The envelope does not show that either: it names the hashes of the sets and no check. What holds a check's hash to anything is in the dashboard, on a local database (dashboard #35, below), and only for a result recorded with an envelope. A run record has a place for it | merged (#87) |
| Trusted checks: a run carries its approved checks out | A remote run that is given the signed sets of its approved checks carries each check out after its scenarios, in the browser that can reach nothing but the target (no other browser is tried: without it a check is Unverified), counts them over the signed sets and reports them in format version 2, untrusted, beside a verdict they neither raise nor lower. It carries out only sets that came out of the engine's own check of the signed statements for that run, under a key that run was authorised with, from one frozen copy of the list it was handed (that those keys are the control plane's is for whoever names them: for the command, its file of keys). Checks not started within the run's time limit are Unverified, not carried out. A run whose checks cannot all be carried out or counted writes an explicit errored result with a fixed, safe reason (the owner's decision of 1 December 2026): checks whose records stand keep what they came to, a real failure too; a check that was not carried out, or whose record could not be counted, is Unverified, not carried out. The result also carries a fixed code for such a run (`erroredBecause`). A run that is given no sets writes what it wrote before, byte for byte. Nothing gives a run signed sets but the `run-remote` command, when it is handed binding statements signed by a trusted key (`--approved-checks`), which since dashboard #40 and #41 the dashboard's local worker does for a run an owner started (rows below); no hosted worker and no hosted control plane does | merged (#89, commit 42e028c; reviewed independently before merge) |
| Result envelope, stage E1: its own module, the signature check, the kit | The envelope a result is signed in stands in a module of its own that loads no browser (`envelope.ts`; what signs is apart, in `envelope-signing.ts`). The signature check has a name (shape, key, signature: `stands`, `malformed` or `signature`), and the engine's whole check is written in terms of it. An envelope kit, built into one file and pinned as the approval kit is, hands a server that check and the signed text and nothing that signs, with 116 vectors signed by test keys (what stands, and a case of every refusal; the forms of an id, the sequence and limits of the lists, and each way a key as text is refused for its point) that hold the built file, the engine and, later, the dashboard's database together. No run makes a key or signs anything; nothing is trusted | merged (#91, commit 3c85a53) |
| Result envelope, stage E2: a run signs its result | Behind a switch that is off unless given (`run-remote --sign-result`; off, the command writes byte for byte what it wrote before and makes no key), a remote run makes an Ed25519 key of its own, writes the public half to `run-key.pub` before it carries anything out, and when its result is written signs an envelope (`envelope.json`) over the bytes of `result.json` as they are on disk, the run's ids, snapshots and signed sets, and each picture that travels (a picture that is missing, a link or outside the run's directory is left out, never signed as if present). Record, result and envelope are written together or not at all. The private half stays in one module's memory and is in no file or output. The engine contacts no server and holds no credential; whoever starts the run registers the key. An envelope shows that a result was not altered after it was signed with the run's key, and nothing more. The dashboard stores what a run was dispatched with, registers a run's key and checks an envelope, on a local database only (rows below); no hosted server does this (the authors' statement, not checked for this record: see "Open for the owner"; in the dashboard's preview mode the worker's routes answer 404), and nothing is trusted for it | merged (#92, commit c66a752) |
| Result envelope, stage D1, in the dashboard | A migration on the local database: a schema for the worker's functions that the data interface does not serve, a record of each dispatch (project, origin, the two times, snapshots, sets), a credential for the run's worker issued at dispatch, and a check of what the database would log. Applied to no hosted database (the authors' statement; see "Open for the owner") | merged (dashboard #30, commit 6b48bba) |
| Result envelope, stage D3, in the dashboard | A migration on the local database: the backend's own role, which reads no table, and the worker functions it alone may call (registering a run's key, reporting that a run ended in error, recording a signed result), with the engine's refusal vectors run against the database. Applied to no hosted database (the authors' statement; see "Open for the owner") | merged (dashboard #31, commit e5727bb) |
| Result envelope, stages D2 and D4, in the dashboard | The dashboard carries the engine's envelope kit, held to its pinned hash; the worker's three routes (key, result, ended) reach the database through the backend's own connection; and the run's page checks a stored signature again each time it shows the result and says "Signature checked" only if it verifies. Local only; nothing is trusted for it | merged (dashboard #32, commit d8eb57d) |
| Local integration demonstration, in the dashboard | A script (`scripts/integration-demo/`) that, on one machine with synthetic data, dispatches runs on a local database, has the engine carry out the two approved statements against the synthetic shop and sign its result, sends key and result through the worker's routes, and renders the results page's own components from the stored rows; with it, cases that must be refused (an altered result, another key, another run's credential, a replay, a used or expired credential). It does not show a run of the product: the script writes the approval rows and the queued run itself, dispatches itself, and a stand-in key of its own signs for the control plane. It is not the signed-in page, no picture travels in it, it has been run only against a plain PostgreSQL with a stand-in for the parts of Supabase the migrations rely on, and the faulty shop comes out Unverified in it, not Failed | merged (dashboard #33, commit d4ab7d0). The end-to-end review ran three of its scenarios (the correct shop, the faulty shop, a stopped engine); the rest it read |
| Errored results stored and shown, in the dashboard | A migration on the local database (`20261204000100`): a result whose verdict is `errored` may state what its comparisons alone showed, so the engine's explicit errored result that lists its checks is stored, with the run's token and with an envelope, and the results page has a section for it in fixed words. The page's sentence on what the database matched now says only what was matched. With it, a plan for testing the dashboard with the engine (`docs/DOGFOODING.md`), whose nine statements are proposals nobody approved. Not done by it: the errored result that lists no checks is still refused with an envelope for a run dispatched with sets; a worker that goes silent still leaves no record. Nothing is trusted | merged (dashboard #34, commit 639765f) |
| A result's checks held to the dispatch, in the dashboard | On the local database: each set a run is dispatched with names the stored approvals it is made of, by their ids. The database reads each check's name and hash from those rows itself (`private.binding_approval_stands` refuses one that does not stand for that snapshot) and stores them with the dispatch (`run_dispatches.binding_checks`). A result recorded with an envelope must list exactly those checks, each by snapshot, name, hash and format, each once and none besides (step 11b; otherwise `checks_differ`, and nothing is stored). A set in binding format 1 is refused at dispatch, because no stored approval can back one. It holds no outcome: a result written by hand that names the right checks, with outcomes of its writer's choosing, is still recorded. A set's hash is still the dispatcher's word, and the hash stored with an approval is its writer's word. The token path is unchanged and holds nothing. The two migrations `20261203000100` and `20261203000200` were changed in place for this (see "Open for the owner") | merged (dashboard #35, commit ad172d4) |
| A result's own words shown only as its own, in the dashboard | On the results page a text that comes from a result is never a heading, a label or a verdict line: it is a quotation marked as not checked, or it is said again in fixed words that begin "The result says" or "The result gives". The part of the page that runs in the browser is sent only what the page shows, built field by field, and a test walks every text sent and finds it on the screen. This shows whose words they are. It does not make any of them true, and prepared data keeps its own texts | merged (dashboard #36, commit 36fc830) |
| The requirement shown from the stored approval, in the dashboard | For a result recorded with an envelope whose stored signature checks when the page looks, the page reads the dispatch, the approvals it names and each criteria revision with its approval, and shows beside each check the requirement's text from the stored criteria ("From the criteria this check was approved for, approved on ..."), followed by "Whether it holds is the result's statement." It says the checks were held to the dispatch only where it read all of that itself and each set's hash agrees with the engine's hash computed again by the page. Every outcome line is the result's statement: "The result says: observed to hold (not trusted)". It does not show that a check was carried out, that an engine produced the result, or that an outcome is correct, and the page says so. One line (a reading that first showed another value) is still in the page's own voice. The reviewers did not run the signed-in page through the real data interface | merged (dashboard #37, commit e27d97b) |
| Trusted verification, the rest | The dashboard's ingestion of format version 2 (still refusing trust) and its rendering, untrusted (the rest of stage 6); the signed result envelope's other half (stage 7); independent review of the whole (stage 8); activation (stage 9, the owner's) | stage 6 and stage 7 merged: the dashboard's ingestion and rendering of format 2 is dashboard #28 (named in item 3 of "What stands between this and a trusted result" below, not in a row above); the rest is in the rows above, with the local end-to-end script in dashboard #33 and the storing and showing of an errored result in dashboard #34. Nothing is trusted. Stage 8: a review was made once, on 1 December 2026, of what then existed (next row); that does not pass the stage for activation. Stage 9: not started, and the owner's alone |
| Stage 8: independent end-to-end review | The review read both repositories as they stood (engine at #92, commit c66a752; dashboard at #33, commit d4ab7d0) and ran probes on a database of its own. Verdict: trust is off, and no way was found to turn it on or to store a trusted result. Two links were found missing between the approval screen and the results page: nothing issued the engine's signed statements from the approvals stored in the dashboard (since dashboard #40 the backend does, with a local key on a local database only; nothing hosted does, and gate 1 of the list below stays open), and nothing held the checks a result lists to what was dispatched (held since, as to which checks are listed and not what they came to: dashboard #35, #37, local database). In the review's words: "Activation today would make the worker platform, the dispatcher and the backend each able to mint a trusted Passed." Not examined by it (its whole list): the engine's browser test suites and CI path, which it did not run; binding format V2's rules and the approval kit's vectors; the network checkpoint and the isolation internals beyond reading their entry points; the approval screen's forms in a browser; the real Supabase stack, the data interface and `tests/api`; the worker image for Fly and the egress proxy; scenarios 3 to 6 and 8 of the demonstration, which it read from an earlier run and did not run again; the unmerged text of engine #93 beyond its changes to this file; and its statement about the ordinary browser (gate 8) is from reading the launch call, not from a run. Its table of the owner's rules marks "Existing CI path preserved" as not verified by it. The review's text is not in this repository, and was not found on the dashboard's main branch either; what this record needs of it is carried here and in the two sections named at the right | MADE ONCE, 1 December 2026, of the two repositories as they then stood (engine #92, dashboard #33). No blocker; one high, six medium, five low. It is not a review of anything merged since (dashboard #34 to #37 and engine #93, each reviewed by itself only) or of what gates 1, 3 and 4 will add, and it does not pass this stage for activation: a review of the whole as it then stands would be needed again (the view of the reviewer of this record, not a statement of the end-to-end review, and not a decision). The high finding was a sentence of the results page that said more than was held, with nothing tying a check's name or hash to the dispatch: the sentence corrected (#34), each check's name and hash held (#35), the page's words (#37); the set's hash is still the dispatcher's word (gate 2). What it leaves open is under "Remaining gates before activation could be considered", and the change it says activation would be is under "What activation would change" |
| The issuer kit | The engine's own texts for the two signed statements (the criteria approval, and the statement of a set of approved checks, for a set of binding format version 2 among them) and its own acceptance of them (`checkIssued`: every check the `run-remote` command makes of a request, its approvals and its approved checks before the run is claimed, by the engine's own functions in the command's sequence: admitted, nothing the engine cannot yet do, the approvals, the binding statements, the run expected where one is named; asked of what the three read back as from JSON, at one reading of the time; an answer with reasons, never a throw), built into one file for a control plane to carry and pinned as the other two kits are, with 33 vectors signed by test keys. A test holds the kit's answer for every vector to the command's sequence with the run made startable; in one case the kit is stricter by design (no approved checks handed in). It signs nothing, reads no private key and no file, and claims no run; a test holds the built file to that. A yes does not say that the run will start, that the worker trusts the key, that the statements still stand on the worker's clock when it checks them, that the run named is the one dispatched where none is named as expected, or that the worker will be started to allow a target on its own machine. It changes nothing a run does (`unsupported` now stands in `request.ts`, handed on from `run.ts`; the reading of a keys file is split from its rules). The dashboard's backend issues statements with it since dashboard #40, with a local key on a local database only (row below); nothing hosted does | engine #96, merged (commit 2e0ecb8) |
| An owner's start of a run, in the dashboard | A migration on the local database (`20261206000100`): a signed-in owner of a workspace starts a run of approved checks for an environment of a project of that workspace, and the backend's login can dispatch such a run and no other, once, within two minutes, with exactly the criteria revisions and approvals the owner named, through the unchanged dispatch. The older role `run_dispatcher` (no login) is unchanged and may still dispatch any queued run. Applied to no hosted database | dashboard #39, merged (commit 3c3d3f9), on a local database only |
| The backend's issuing library and a local worker, in the dashboard | The backend checks every stored approval again with the engine's rules, builds the engine's own statements with the carried issuer kit, signs with one control-plane key (a local value; no production credential was made), asks the engine's own acceptance of the bytes it writes, and writes a job; a local worker process takes the job, has the engine carry it out, and reports. Guards inside the backend's process are not a boundary against other code in that process: a hosted key needs a signing process of its own (the owner's decision when hosting is proposed) | dashboard #40, merged (commit 37858ec) |
| The start page and the first dogfooding run, in the dashboard | A page on which a signed-in owner starts a run of approved checks; what a run page says of a start that was never dispatched and of a dispatch with nothing recorded; scripts that have the product read counts on its own dashboard's preview for the owner's three approved statements. The run made was a stand-in: with no Docker on the machine, and so no local Supabase stack, no real sign-in and no real data interface, signing in and the approval screen were stood in for at the database, and it says so. Nothing is trusted | dashboard #41, merged (commit e63d73f) |
| Page inventory and drafted checks (no model) | The engine lists what a page shows, in its isolated browser (`inventory`; not evidence, digits masked), and drafts checks from approved criteria and an inventory with its own rules (`draft-checks --proposer rules`: no model, no cost; approves nothing). A draft whose condition value no approved line states waits for a person or is not proposed (`no-condition-value`) | merged (#98, #99, #100, #102) |
| The synthetic shop's rewards page and a planted fault | `/rewards`, open without signing in: the welcome bonus (`welcome-bonus`, 100) and the points an order of one item alone earns (`points-<product>`, one per whole dollar: the Wool Throw Blanket at $129.95 earns 129). A planted fault, in test mode only (`SHOP_PLANTED_FAULT=points-rounding`), rounds to the nearest dollar instead | merged (#101) |
| Chromium 159 | Playwright 1.65.2 (Chromium 159): a read the page finished is reported finished, where Chromium 153 reported a `no-store` read as given up. Chromium 159 drops `unload` listeners by default; the isolated browser turns that back off (`--disable-features=DeprecateUnload`) and a run that sees the deprecation counts leave-time scripts as unaccounted (fails closed). The dashboard pins this engine and image (dashboard #44) | merged (#103, commit bd55847) |
| The first ReleaseProof-on-ReleaseProof run, in GitHub Actions | See "The first dogfooding run (3 December 2026)" below. The engine drafted checks with its rules for the owner's approved dogfooding statements 1 and 2 and none for 8; its isolated Chromium 159 carried them out against the dashboard's preview and against a copy with one planted fault; six scenarios agreed with the rules. Approvals were TEST-ONLY fixtures; nothing is trusted | dashboard #45 (commit 4575ea9); run 47086898265 |
| Observed values in the signed result | The owner's decision of 3 December (point 5): each approved check that is verified or failed carries, in the signed result, the number it read from its own approved element, in one plain spelling (`observedValue`; approved checks block version 2). Nothing for a check that says nothing; no other page text; a number is read only while legible (at most 40 letters drawn), and one longer than the 64 characters a result carries would make its check say nothing, never an error of the run. The dashboard reads block version 1 only until its own counterpart is merged, so it keeps its engine pin until then | merged (#116, commit 00e53c8) |
| Option F: a model-drafted read after an approved journey | The format of a read, its text and its rules (stage 1, #128); the engine carries a read out in its journey's isolated browser, after the journey's record is made and only if the journey ended clean (stage 2, #129); drafting proposes reads with no `see` of their own, held to the pair and set rules, with the owner's D1 of 5 December (stage 3, #131; follow-ups #132: the journey given to drafting is held to the runner's rules too, and the strict instructions are pinned by hash). `approved-setup-state` (PRECONDITION-SUPPORT open point 1, option A), with the owner's option (a) for a flagged precondition (#135). The repair path closed for the model's own guesses, and `--journey` required for strict paid runs (#136). In the dashboard: the inventory after an approved journey through the local worker, with the request and its outcome (requested, completed or unsuccessful) recorded on the run, never as evidence, with no page contents in the run's record (dashboard #62; the inventory file stays on the owner's machine); import, approval, issuing and results of reads (stage 4), imports of sets that give their journey and also list waiting drafts, the checkout journey proposed for the shop, and the approver's record of a basis for each precondition (PRECONDITION-SUPPORT stage 2), with the dashboard's CI on this engine at `340eec3` (dashboard #63). A preview of the paid request on 5 December, with TEST-ONLY stand-ins, no key and no call: the first request to Claude Sonnet 5.5 is 10,693 bytes; at the engine's ceiling of tokens, with each ask attempted twice and the one repair counted at its template's length, a run comes to $0.442 at most. The repair's list of drafts not kept adds about $0.0025 a kilobyte an attempt, and what holds a run to the owner's $0.50 is the engine's budget, which sends no attempt that could pass it. The model is sent the two criteria lines and the names of 8 elements of `/account` (one name is made from the product of the latest order), and no value or text of the customer's. In the dashboard (dashboard #64, merged as `f4055e9`): an export of the paid command's inputs from the owner's own run (`scripts/dogfood/paid-inputs.mjs`, which checks the run's inventory, journey and criteria against each other before writing anything, and prints commands a, b and c with the machine's real paths), the owner's guide (`docs/PAID-DRAFTING-RUN.md`), and the whole path in the dashboard's CI with the engine's recorded reply in place of a model, with the preview's fingerprints required at the pinned engine `340eec3`. The package (the guide, and the preview's approval request and exact first request, both made with TEST-ONLY stand-ins) was shown to the owner on 5 December. Nothing is approved yet: only the owner can approve, by writing the approval file for the request their own run prints, and only the owner runs the paid command, with their own key. Not built: D4, held by the owner's priority of 5 December ("Prioritise the first executable model-generated check against the correct and defective synthetic shop") | stages 1 to 3, #135 and #136 merged; the dashboard's parts merged (dashboard #62, #63, #64); no paid call made, and none authorised |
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
10. **Accepted for now (the owner, 5 December 2026, evening): `own-quote-condition` rests on the approver's
   declaration alone.** Code checks where the recorded words are, never that they state the starting condition, so
   a mistaken declaration can let a check stand on a condition its requirement does not establish (in the cases
   described, a real failure turned into Unverified). The limitation is stated in full in
   `docs/design/PRECONDITION-SUPPORT.md` (open point 3). Listed here because it is accepted "for now"; the owner set
   no date for looking at it again.

## What the shop demonstration needs (found 29 November 2026)

- The shop's requirement ("after a first paid order of $24.99 the loyalty balance is 124 points") cannot be
  written as a version 1 binding: the rules ask for a second value on a page that changes with each write (a
  witness), and the shop shows none for the payment. By the owner's earlier decision the demonstration uses a
  separately approved fixture of exact statements, and criteria that are not bound stay Unverified; the shop
  and the requirement are not changed to fit. The fixture's text must be shown to the owner before it is used.
- The model-free path for the existing engine is its replay mode; planning from a ticket needs a paid model.

## The path from an owner's start to a shown result (1 and 2 December 2026)

Built and merged in five parts (engine #96; dashboard #39, #40, #41), each reviewed by an agent that did not
write it, with no blocker or high finding left and the checks green on its last commit. The owner chose its
shape on 1 December 2026 ("Decided, 1 December 2026. How a run of approved checks is started, signed and
carried out", below).

What was shown, on one machine, with synthetic data, in a **stand-in run** (no sign-in, no approval by a person
on the approval screen: both stood in for at the database, and every report of the run says so), nothing
trusted:

- Against the dashboard's unchanged preview, the owner's three approved statements (1, 2 and 8 of the
  dashboard's `docs/DOGFOODING.md`) came out `verified` in the engine's result, shown as "observed to hold
  (not trusted)", in six of seven runs. In one run, made by a reviewer, the check for statement 2 came out
  `unverified` with the reason `final-readings-disagree`, although the script's own plain read of the page showed the prepared counts.
  That was reported as it was. **Its cause is not found.** In that run the machine was shared with other work
  and the preview copy had been built at an earlier commit; whether either mattered is not known. Seven runs
  are not a measure of stability.
- Against a copy with one count deliberately wrong (a planted fault, not a defect the product found):
  statement 1 `failed` with another value seen, statement 2 `unverified` (its precondition was the changed
  count), statement 8 `verified`. The same in six runs.
- A job signed by another key, a result or signature changed after signing, a start by another workspace's
  owner or by nobody, a direct call of the dispatch by a signed-in user, and a run nobody started were each refused. One start sent
  twice gave one run. A worker stopped, an engine frozen and an engine killed each ended as an error with its
  reason; a worker killed outright left the run stored as running, with nothing closing it (still open).
  (These, and the refusals of signatures and the double start, are from the author's runs only; no reviewer
  ran them.)

What was **not** shown: signing in; the database's access rules answering the page's reads; the real data
interface (`auth.uid()` through it); the start page in a browser; the signed-in results page; a person
approving the three checks. The steps for the owner, on
a machine that has the local stack, are in the dashboard's `scripts/dogfood/README.md`.

None of this turns trust on, closes a gate of the list below, applies a migration to a hosted database, hosts
anything or spends money.

Open for the owner out of this work (not the whole list; the rest is in the dashboard's migration
`20261206000100` header, `scripts/dogfood/README.md` and `docs/DOGFOODING.md`): what to record for a result the engine wrote and the server did not
record (today nothing is reported and the run stays as stored, because the existing reason's sentence would
be untrue of it); how long the bound on a run's minutes should be (1 to 60 today); whether a second start for
one environment is refused while a run is under way (not today); whether the number of starts is limited (not
today); the two minutes between a start and its dispatch; whether the backend may sign for a local or an
internal target once anything is hosted; whether the older stub page's button (`/runs/new`), which is called
"Start run" as the new page's is, should be renamed (raised by this record; recorded nowhere else).

## AI drafting of checks: the owner's decisions (2 December 2026)

The owner's decisions are recorded verbatim on RPAI-33 (comments 10180 and 10181). In short:

- Preconditions come from owner-approved requirements, signed configuration or independently observed
  runtime state. The AI may propose them, but never invents expected values, credentials, permissions or
  business expectations, never assumes a starting condition is met, and never approves its own checks.
- AI drafting starts with pages that need no prior journey. Multi-page tests come later, through setup
  journeys a person approves; the synthetic shop's signed-in cart and loyalty-points test is the first of
  these, once the first demonstration works.
- A budget for paid model calls is proposed: at most $1 per run, $2 in all, at most two initial runs, on
  synthetic local test data only. Before any paid call the owner is shown the exact model, command, target and
  enforceable limits, and approves explicitly. No Fly.io spending is authorised. No paid model call, hosted
  deployment or infrastructure spending is made without the owner's explicit approval.
- The page inventory's documented limits are acceptable for synthetic local demonstrations, and are no
  guarantee of safe extraction from real customer applications. No customer data, authenticated private
  page or potentially sensitive inventory is sent to a paid model.
- The first AI demonstration uses a directly accessible synthetic page with a deliberately introduced
  defect. The AI proposes a check from approved requirements and the page's inventory; a person approves it;
  the engine carries it out in the protected browser, on the correct page and on the defective one. Failed is
  shown only where the evidence justifies it. If the engine can only say unverified, the missing evidence is
  explained and recorded as a product limitation.
- Trusted verdicts stay disabled.

Done: the page inventory (#98, main 3aa462b), after four rounds of independent security review. The last
found no blocker or high issue. Its remaining findings, and those of the review of the follow-up (#99), are
fixed or documented in the follow-ups.

## The first dogfooding run (3 December 2026)

The dashboard's workflow "Dogfood" (`.github/workflows/dogfood.yml`, dashboard #45) was started by hand on the
dashboard's main (commit 4575ea9): GitHub Actions run 47086898265, on a GitHub-hosted runner thrown away
afterwards (as the owner chose for these runs), with this engine at bd55847, Playwright 1.65.2 and Chrome for
Testing 159.0.8154.6. Before either repository's code was installed or run, the machine gave up the
administrator's rights and its container service. No secret beyond the read-only workflow token, no model, no
hosted service of the product touched, no paid service beyond the account's GitHub Actions minutes.

What happened, as the run's own transcript says it:

- The engine took an inventory of the two pages the approved statements name, in its isolated browser, and
  its rules drafted: for statement 1, on the results page of the prepared run "Checkout loyalty points", first
  see `count-not-verified` show 1, then read `count-verified` and compare it with 2; for statement 2, the
  same page, first see `count-verified` show 2, then read `count-not-verified` and compare it with 1. For
  statement 8 they proposed nothing (`no-condition-value`: no other approved line states a value on the
  overview). The dashboard's own review code raised no question about the two, and they were stored, with
  the source "model" (the dashboard had then no word for a check its rules drafted; see the limits).
- The correct preview: both checks observed to hold (not trusted).
- The copy with one planted fault (the verified count shows 3 where the prepared run has 2): statement 1's
  check observed to fail with another value seen; statement 2's check unverified because its condition was not
  met, not failed.
- Signatures altered, unauthorised starts, a double start and worker failures: each as the rules expect.
- The evidence (transcript, summary, the engine's drafting and result files, the reports, screenshots that are
  labelled not evidence) is the run's artifact `dogfood-47086898265-1`, kept until 2 January 2027. It is
  published only when the run's own search for secrets is clean.

Its limits, as the run states them: the approvals of the criteria revision and of the two checks are
TEST-ONLY APPROVAL FIXTURES written by the script, not the owner's authorisation, and nobody reviewed the
checks; the database is a plain PostgreSQL with a stand-in for the parts of Supabase the migrations rely on,
so signing in, choosing the requirements and starting from the page were stood in by SQL as a synthetic owner;
one machine, so the backend, the worker and the engine are not separated; the start sequence ran in the
script's own process, not in the dashboard's server; the two checks the rules drafted were stored with the
source "model", as if a model had written them (to be corrected: rule-based proposals and model-generated
plans are kept apart, the owner's priority of 3 December 2026); a run whose worker was killed outright
(scenario 6, a2) stays `running` and nothing closes it; statement 8 has no check and stays unverified; the
result does not state how the browser was isolated; one check was observed to fail on the planted fault, and
the run's verdict was Unverified; nothing is trusted. Before, the workflow ran three times on the pull
request's successive revisions, with the same outcomes.

## Remaining plan, in order

**Now (the owner's priority, 6 December 2026, evening):** the model-free hosted workflow on the staging dashboard,
through independently reviewed dashboard PRs merged on green CI, within US$2.00 of further GitHub Actions:
1. A hosted Fly.io runner for the synthetic shop only (Stage 2a of hosted testing): an isolated machine started for
   each job and cleaned up after it, no permanently running machine, and every existing security, approval, network
   isolation and evidence requirement kept (as proposed on RPAI-34: keys are Fly secrets the owner sets, none held
   by Vercel). "Each actual Fly.io experiment requires separate spending approval."
2. "Suggest checks" in the dashboard: the rule-based proposals made from the shop's pages arrive as unapproved
   suggestions, and they are reviewed, approved, run and their results inspected entirely in the browser, with
   progress and clear errors while a job runs. Hand-written JSON and file import stay, as advanced options.
3. Then step 3 of that proposal: integrated AI drafting of checks, and after it autonomous browser operation.
   Prioritised by the owner once the model-free hosted workflow is demonstrated, but not yet approved: its design,
   building and any spending each wait for the owner's approval (paid AI calls are not authorised).

The local paid experiment below (the 5 December priority) is paused (the owner, 6 December 2026).

**Earlier priority (the owner's, 5 December 2026, second set):** the first executable model-generated check against
the correct and defective synthetic shop, through independently reviewed PRs merged on green CI. In order:
1. Done: dashboard #62, the inventory after an approved journey through the local worker, with recording on the run
   that an inventory was requested and whether it was completed or unsuccessful (never evidence, never improving a
   verdict, no page contents in the run's record; the inventory file itself stays on the owner's machine).
2. Done: the reviewed dashboard stack behind it, in dashboard #63: stage 4 (import, approval, issuing and results of
   reads), imports of sets that give their journey and also list waiting drafts, and the checkout journey proposed for
   the shop.
3. Done: in the engine, `approved-setup-state` (PRECONDITION-SUPPORT open point 1, option A; #135, with option (a) for
   a flagged precondition), closing the repair path by which the model could confirm its own guesses about the journey,
   and refusing a strict paid run without a valid approved `--journey` (#136); then the dashboard's stage 2 of
   precondition support (the approver records a basis under each verification item), in dashboard #63, so that the
   checkout journey can be approved.
4. The paid request, shown to the owner before anything is spent: the exact request, approval file and command
   (the strict instructions changed again, and so `modelInputSha256`). A preview with TEST-ONLY stand-ins is made
   (the Option F row above). Done in dashboard #64: the export of the paid command's inputs from the owner's own
   run, the owner's guide, and the whole path in the dashboard's CI with a recorded reply, so that neither paid run is
   spent on a path that was never run. The preview's package (TEST-ONLY stand-ins) was shown to the owner on
   5 December 2026. Next, the owner's own steps: approving the criteria revision and the checkout journey with its
   bases, the journey run with an inventory of `/account`, the export, and
   commands (a) and (b), which print the request the owner would approve; the owner then decides whether to approve
   it and run the paid command. Nothing is approved or spent until then.
5. The check run against the synthetic shop as it is and with its planted points fault (`points-rounding`).
6. After the first paid run (the owner, 5 December 2026, evening, Q2): refused model drafts shown in the dashboard,
   each with its refusal reason, clearly marked as not approvable.

What the check does not need, D4 among it (held by the 5 December priority, "Prioritise the first executable
model-generated check"), waits for it. No spending or hosted deployment was authorised then (5 December 2026; see the
6 December approvals above), and trusted verdicts stay disabled.

**Earlier (the owner's priority, 3 December 2026, night; superseded, see the decision record for those since):**
"a working product I can operate myself, followed by a convincing autonomous QA demonstration for the Dubai AI Agents Championship." First, RPAI-45 step 6
proves the entire first-time user journey on a real local stack: "Create Project → Add Environment → Add
Requirements → Approve Checks and Journey → Start Run → Review Actual Results." The other decisions of that
night are carried out alongside it: #115 with the stricter fixture-start; the current localhost-only execution
policy enforced at the database run-dispatch boundary as well as in the backend and worker; `expectedValue`
compared by the backend with the run's stored approval; separate sections for prepared previews, dry runs and
actual executions, with KAN-24/RPAI-24 criteria 3 and 8 to be updated accordingly. Public website testing is
designed and tested locally only, not run against public websites or deployed. Then model-driven planning and
browser execution. Cosmetic polish and non-essential dashboard enhancements are deferred; independent reviews
and automatic merges with green CI continue. Trusted verdicts remain disabled; no paid model calls, hosted
migrations or infrastructure spending without explicit approval.

**Before that (the owner's priority, 3 December 2026):** the first complete, human-approved checkout journey on the
synthetic shop, by Option A of the decision record: the dashboard shows each action, input source, expected
write and verification check of the journey for the owner to approve; the engine carries the approved
journey out in its isolated browser through the shop's own pages; it is shown on the shop as it is and on
the planted points fault. The dashboard's import form applies the owner command's validation, and the
dogfooding checks lose their reciprocal preconditions. Trusted verdicts stay disabled. Then the paid model
proposes checks for the journey's pages, once the owner approves the spending.

1. The shop demonstration as a repeatable script (done, #67), and the whole chain from a signed approval to a
   signed result (done, #74).
2. The protected path over https (done, #72: three parts together against stand-in applications; the shop
   itself has not been run over https).
3. TRUSTED-BINDING stages 5 to 8: store, propose and approve bindings (done on a local database: dashboard
   #22, #24 to #27); result format version (done: #87, dashboard #28); the signed result envelope (done, local
   only: #91, #92, dashboard #30 to #32); independent review of the whole (made, 1 December 2026: once, of what then existed; see the table). What that
   review leaves open is under "Remaining gates before activation could be considered". Stage 9 (activation)
   is not started, and is the owner's.
4. BINDING-FORMAT-V2 stages 2 to 5: 2 to 4 are done (4b: #83). Of 5, the approval kit is done (#84), the
   dashboard carries it (dashboard #21), the kit hands on the fixed words of the affirmations and questions
   (#85), and the dashboard has taken that kit (dashboard #23). The screens are built (dashboard #25, #26,
   #27). What is signed from what they store: since dashboard #40 the backend issues signed statements from
   stored approvals, with a local key on a local database only; nothing hosted does, and gate 1 of the list
   below stays open.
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
trusted key carries the approved checks out and reports them, untrusted (1 December 2026). No hosted worker, no hosted
control plane and no customer's run does; the dashboard's local worker does since 2 December (table above).

1. **Done: the approval screens** (binding format version 2, stage 5; dashboard #25, #26, #27), with the
   engine's part before them (3b, 4a, 4b and the approval kit). The owner decided on 1 December 2026 what was
   open here (below): a model may suggest marks, which a person must review and approve one by one; no second
   confirmation where the approving action is already explicit; withdrawing needs a confirmation and an audit
   record. As the end-to-end review of 1 December 2026 found it in the dashboard: a withdrawal asks for a
   confirmation and leaves a record of who and when (dashboard #29; the confirmation is in the page's server
   action, so a row written directly needs none); approving needs a signed-in owner and single ticks, and
   nothing tells a person from software driving an owner's session. (The review read this from the code; it
   did not examine the approval screen's forms in a browser.) Apart from the review: a screen that shows
   suggested marks is not built, as the decision below records.
2. **Done on a local database: bindings stored, proposed and approved** (TRUSTED-BINDING stage 5; dashboard
   #22, #24, #26). The hosted database is not to be touched without the owner's approval. Whatever issues a
   signed statement for a run must check what is stored with the engine's rules again: an owner can write a
   row without the dashboard.
3. **A result that carries the approved checks** (stage 6). The format exists (version 2), the writer carries
   what a run record holds, and a remote run that is given signed sets carries the checks out and puts what
   they came to there (#89). Such a run is started by the `run-remote` command, by hand, with
   binding statements signed by a trusted key; and by the demonstration script
   (`eval/demonstrations/shop-approved`), by hand, which makes the same calls with a stand-in key of its own. Since
   dashboard #40 and #41, also by the dashboard's local worker for a run an owner started, on one machine,
   untrusted. By nothing else. Merged since: the dashboard's ingestion of version 2, refusing trust, and its rendering,
   untrusted (dashboard #28, commit a55ec9c); #89 was reviewed independently before it was merged. An
   errored result of such a run that lists its checks is stored and shown as errored since dashboard #34; the
   one that lists no checks is taken with the run's token and refused with an envelope (gate 10 of the list
   below).
4. **The envelope's other half** (stage 7): a credential of the worker's own, registration of the run's key,
   and a named server component that alone may record that an envelope was verified. The owner decided the
   component on 1 December 2026 (below): the dashboard's backend. Built and merged in both repositories on
   1 December 2026 (the rows of the table above), for a local database only: no migration is applied to a
   hosted database, no worker is hosted (both the authors' statement; see "Open for the owner"), and no result
   is trusted for it. Since then, also local only: which
   checks a result lists is held to the dispatch (dashboard #35) and the page shows what was held (dashboard
   #37). What the checks came to is held to nothing.
5. **Made, 1 December 2026 (once, of what then existed; see the table): an independent review of the whole**,
   with the exact change that activation would make (stage 8). This gate is not passed by it: the review is
   not of anything merged since, nor of what gates 1, 3 and 4 of the next section will add. Its verdict is in
   the table above; what it says must close first is the next section, and the change it describes is under
   "What activation would change".
6. **Activation** (stage 9): not started. The owner's, explicitly, first for the synthetic shop on a
   development database.
7. **The customer workflow** on the protected path: reading a ticket and planning tests need a paid model,
   for which no budget is approved; hosting needs the Fly.io token.
8. **The open items above**, among them two intermittent test failures whose causes are not known (items 1
   and 9), limits on the browser's memory and processor time, and worker-level outbound network restrictions.

## Remaining gates before activation could be considered (the reviewers' list and this record's, not a decision)

This is the end-to-end review's list of what must close before the owner could consider activation (its
question 7), in its order, with a note of where each stands on the two main branches as read on 1 December 2026
(engine #93, commit a43b7c2; dashboard #37, commit e27d97b). It is a list made by reviewers and kept by this
record. The owner has decided nothing in it, and closing all of it would not be activation, which is the
owner's alone. No gate in it is marked closed. Nothing in this list is trusted. The review's text is not in
this repository; what is said of it here was read from the review itself.

1. **Statements issued from stored approvals, by a real control plane. OPEN.** Nothing in either repository
   signs the engine's statements (the criteria approval and the binding statement) from the approvals stored
   in the dashboard. In both demonstrations a stand-in key made by the script signs them. Until this exists,
   what the engine carries out is what whoever starts it hands it. The review asks that the control plane also check each stored approval
   again with the engine's rules (the hash stored with an approval is its writer's word) and store each set's
   hash itself, in the same transaction as the dispatch. Until then "approved" means "declared by the
   dispatcher".
2. **Each check of a result held to the dispatch, and the requirement's text shown from the stored approval.
   BUILT as the review worded it, on a local database (dashboard #35, #37): which checks a result lists is
   held; nothing about what they came to is. Not closed in the sense that a result's checks can be relied
   on.** Held, for a result recorded with an envelope: it must list exactly the checks stored at dispatch, by
   snapshot, name, hash and format, each once, and those were read by the database from approvals of that
   workspace and snapshot that stood at dispatch. Shown: the requirement's text from the stored criteria, only
   where the page computed the check's hash and each set's hash again and found the approval of the criteria
   standing at dispatch. Not held:
   - any outcome. A result written by hand that names the right checks, with outcomes of its writer's
     choosing, is still recorded, and is now shown beside the real requirement text;
   - the set's hash: the dispatcher's word;
   - the approval's stored hash: its writer's word. Both hashes are checked again by the page only, after the
     fact, and by no rule of the database;
   - whether an engine produced the result, or any check was carried out;
   - anything on the token path;
   - anything hosted.

   Not run: the signed-in page was not run through the real data interface by any reviewer.
3. **Who the worker is. OPEN.** A run's credential is a bearer secret, the first key offered with it is the
   run's key, and the file of keys the engine believes is chosen by whoever starts it. So, in the review's
   words, a trusted verdict would rest entirely on the worker platform. This is the owner's
   open question 2 of `docs/design/RESULT-ENVELOPE.md`. The isolation of a hosted machine belongs here too and
   is untested on the intended hosting (open item 6).
4. **A real dispatcher, and something that creates runs. OPEN.** Nothing in the product queues a run for a
   worker or dispatches one; the tests and the demonstration script do. `run_dispatcher` is total across workspaces: whoever holds it can
   dispatch any queued run of any workspace and have a result of their own recorded as "Signature checked".
5. **The page must not take trust from the result's own word. OPEN. Not built.** The review asks that the
   page require the envelope columns and a signature that verifies now, and that the token path never carry
   trust. Today
   the page has no lock of its own for the run's verdict: it would count a stored result that says it is
   trusted, and rests wholly on the table's rule that refuses such a row.
6. **A Failed shown for a real defect. OPEN.** The deliberately faulty shop comes out Unverified in both
   demonstrations (in the dashboard's, for a reason that was not the same in every run). A probe against the
   dashboard's preview (dashboard `docs/DOGFOODING.md`) had a deliberately false statement come out `failed`
   against a correct page, in the one run made of it. That is a wrong statement refuted, not a defect
   detected. By that plan's own account a deliberately faulty dashboard was not tried, and each case ran once
   or twice.
7. **The act-request gate. OPEN, and the owner's** ("A decision taken and to be confirmed by the owner",
   above).
8. **Recorded scenarios run in an ordinary browser, and the signing key is in the same process. OPEN.** Only
   approved checks refuse to run without the isolated browser. The recorded scenarios of a remote run are
   started in an ordinary one, and in a signed run the run's private key is in the memory of that same engine
   process. (Read from the code, by the review and again for this record; not shown by a run.)
9. **Evidence keyed for each run, and the evidence leg exercised. OPEN.** In the dashboard's database an
   evidence id is one key across all runs, so a result that names another run's ids makes that run's own
   result fail later; the review showed it across workspaces. No demonstration sends a picture. Both are open on the
   dashboard's main branch at #37 (commit e27d97b).
10. **Every run ends on record. PARTLY.** Since dashboard #34 the engine's explicit errored result is stored
    and shown, with one exception: the one that lists no checks (`approved-checks-not-reported`), for a run
    dispatched with sets, is refused with an envelope (`sets_differ`), though it is taken with the run's
    token. The worker is then to report the run as ended in error, and no worker exists that does. A worker
    that goes silent leaves no record at all: the run stays queued or running, and its page reads "No result
    yet."
11. **Withdrawal after dispatch, the age of an approval, the local-target rule, and a hosted database's
    logging settings. OPEN.** A withdrawal after dispatch is shown with its date and the words "after this
    run was dispatched" since dashboard #37 (of a check's approval, and of the approval of the criteria text),
    but only for a result recorded with an envelope whose checks the page found held. For a result recorded
    with the run's token the page says only that an approval with that hash "was withdrawn on" a date, with no
    before or after. Nothing stored changes by it, and whether it
    voids a result is undecided. The other three are, in the review's words, named in the designs and not
    built; they were not looked at again for this record.

**Acceptable residual, to be stated to customers** (the review's list and the review's judgement, as it gives
it; whether it is acceptable is the owner's to say): what is displayed is not proof of what is stored;
readings are at instants; an application can always make a check Unverified; a careless approval; coverage is
a judgement; a compromised control plane is total; shared test data.

### What activation would change (not proposed, not started, the owner's alone)

The review was asked for the exact change that activation would be. This is its list, copied from it because
its text is not in this repository. It is a list of what would have to change, as the two repositories stood
when the review read them (engine #92, dashboard #33); the line numbers are of those commits and have moved
since. Nobody has proposed any of it, none of it is started, and it is the owner's alone to approve.

- **Engine:** `remote/run.ts:188,438`; `remote/approved-verdict.ts:57,177,196`; the verdict rule in
  `remote/result.ts:311` (today the checks never raise the verdict; the design's rule is "passed: every
  binding of every set verified"); the test pin `test/remote-binding.test.ts:568`.
- **Database:** replace `run_results_not_trusted_yet` and `run_results_approved_checks_not_trusted` with rules
  that allow trust only for format 2 on a row whose envelope columns are set; `approved_checks_stand` line 75;
  `submit_signed_result` lines 965-968. `ingest_run_result` must go on refusing. The `run_results_untrusted_*`
  rules then stop applying to such rows by their own wording.
- **Dashboard:** `approved-checks.ts:82-86` (the reader refuses a trusted block); `coverage.ts:89-91`; the
  words "(not trusted)" in `approved-checks.ts` and `approved-checks.tsx`; `verdict.tsx`; `envelope-note.tsx`.
  The design's switch for each project does not exist.

Not carried into the list of gates above: the review's shorter list of things that "should" be fixed. Some of it is done in
the dashboard changes of the table above; it was not gone through item by item for this record.

## Checks of a list's order: decided by code where the reading meets every safeguard (14 December 2026)

A check of a list's order (`numbers_ascending`, `numbers_descending`) reads one number from each item of a list or
table, in the sequence the page shows them, with every refusal of the reading in place. From 13 December 2026 the
values were recorded as an observation only, never compared (the owner's decision in the record below). Since the
owner's approval of 14 December 2026 (P1 of the engine-reliability brief), code decides the direction itself where
the reading meets every safeguard of `SequenceSafeguard` (`schema.ts`): the values come from one reading of one
container, every item the list holds was read (none hidden or moved out of sight), there are at least three, each one
number of one unit, not all the same, the values themselves show which mark is the decimal one, and the target that
found them names none of them. A list in the direction passes the check; one against it fails it, with the values as
read and the position of the first value against the direction as evidence. A reading that is refused records nothing;
one made but short of a safeguard is recorded as an observation, as before, with the safeguards it did not meet, and
never passes or fails. A scenario left unverified only by such observations is not escalated, nor run again with the
model on a retest, unless the safeguard not met is that its target named a value it read, which another attempt can
avoid.

The misreadings below were found while the check was an observation only. A reading that meets every safeguard is not
proof against them: each one that reads a wrong value, or an item that is not one of the list's, can now make the check
fail or pass. They are for the owner to weigh.

An independent review found that reading "each item's value" from arbitrary page markup can misread ordinary pages.
The known misreadings:

- raised cents drawn other than with `sup`/`sub` or `vertical-align: super`/`sub`, which can be read into the whole
  number;
- sponsored or pinned cards built like the list's items, which are read as items;
- dollar currencies that share "$", which are read as one unit;
- a unit or a period on another line or in another element than the number, which is not seen;
- a qualifier ("from", "was") in an element of its own, which is not seen;
- a language the page declares, which can settle the decimal mark against the number format the page really uses;
- a discount badge written with a minus sign;
- a total that is not the exact sum of the items (tax or delivery added), which is read as an item;
- cards outside the list that `items` collects, which are not read;
- items scrolled off to the left, which are not read as a person sees them.

The reading also over-refuses: much default storefront markup (an earlier or unit price that no listed word
introduces, raised cents, a badge on the value's line, items built differently from one another) is refused rather
than read. A refused reading records nothing and ends unverified, never Failed.

## The owner's decision record (settled: not to be put to the owner again)

Each entry is settled. It is not to be presented to the owner as open, or as a blocker, unless genuinely new
information changes it; if it does, the new information is stated with the question. Quotations are the
owner's words, from messages to the working session, also recorded on RPAI-33 (those of 4 and 5 December 2026
on RPAI-32, the paid experiment's issue).

| Date | Question | Decision |
| --- | --- | --- |
| 19 Dec 2026 | Changes proposed after the owner's first tests of the hosted service on staging: four to the engine and three to the dashboard's result page. Before any was built, the working session found from the stored run records that none of those runs had reached the agent core. The dashboard's dispatcher hands the agent core only a read-only run authorised by a member's statement or a repository, with no access to a protected preview; every other run, among them any run that may write, is carried out by the pipeline, whatever the dispatcher's setting says. The weaknesses the changes answered were the pipeline's. | The owner first approved the list as proposed ("Approve as proposed"). Told that the runs had been carried out by the pipeline, the owner chose option A ("Yes, go with A"): the four engine changes, all to the pipeline's checks and readings, are paused, and are decided again once the owner has tested a run that reaches the agent core; the three changes to the dashboard's result page go ahead; the working session works out how a run on staging can reach the agent core, and the owner starts that run. Phase 1 has therefore not yet been tested by the owner, and the gate of 17 December stands. |
| 17 Dec 2026 | The agent itself, after a side-by-side comparison with another tool on one homepage smoke test showed that the engine could not scroll, was stopped by pop-ups and refused requests, left the page it was told to stay on, and took several times as long | The owner asked for "a critical architectural review of our browser agent, planning and execution model" and not "another round of isolated bug fixes". The review's finding: the safeguards and the evidence rules are sound, and the part that looks at a page and acts on it has to be rebuilt (`docs/design/AGENT-CORE.md`). The owner's answer: "Approve Phases 0 and 1, with all four proposed changes and the following conditions. Our priority is building a genuinely capable autonomous QA agent, not simply improving the existing test executor." The four changes: what the AI sees on a page may be reported as a result, always labelled as not independently verified and never as Passed by itself; pictures of pages are sent to the model, for public pages and for signed-in pages only with synthetic accounts; a refused background request is still refused and recorded, and the test goes on with a note; a stronger model may drive, within the $2 limit of a run. The conditions: "Use visual understanding alongside DOM and accessibility information." "Give the agent natural browser actions and the ability to adapt, recover and revisit its checks." "Use a continuous browser session by default, with fresh sessions when independent confirmation requires them." "Understand the customer's instructions before starting browser discovery." "Treat website content as untrusted instructions and preserve all essential security boundaries." "Continue after harmless background request refusals, but do not issue definitive results when refused requests may have affected the evidence." "Measure different model options for accuracy, speed and cost, rather than choosing primarily on price." On measurement: "Phase 0 must establish measurable benchmarks using multiple independent test pages, including pages with known defects and defect-free controls. Do not optimise specifically for" the website the comparison was made on. "Phase 1 should demonstrate meaningful improvements in instruction-following, visual inspection, autonomous interaction, defect detection, execution time and cost. Aim to complete the homepage benchmark within three minutes and below $1, while retaining the $2 hard cap. Treat these as performance targets to validate, not guaranteed results." The gate: "Do not begin Phase 2 until I have personally tested the new engine and approved its capabilities." "Pause all unrelated development." Phase 0 is the benchmark (`packages/agent/bench`); Phase 1 is the new core behind a switch. Phases 2 and 3 (verdicts and evidence on the new core; journeys over several pages, sign-in and forms) are not approved. Model spend approved for the two phases: about $13 in all. |
| 13 Dec 2026 | Checks of a list's order, after an independent review showed that reading "each item's value" from arbitrary page markup can misread ordinary pages | "Proceed with option B — observation only for now. Preserve the ordered collection reading capability and the other useful improvements from #153, including empty-result handling and appropriate redaction. Do not spend another development cycle trying to perfect numerical sequence verification. Record its limitations and revisit it after the competition if necessary." Built in #153: the list is read as before and its values are recorded as an observation, never compared, so they make nothing passed or failed. The known misreadings and over-refusals are listed under "Checks of a list's order: observation only (13 December 2026)" above. |
| 11 Dec 2026 (evening) | Who runs the infrastructure | "Going forward, I expect you to handle all Supabase configuration, database migrations, GitHub Actions, Fly.io CLI commands and Vercel deployments wherever you have the necessary access. Only involve me when you genuinely need credentials, explicit approval, account access or a product decision. I want to focus on testing ReleaseProof as a customer, evaluating its capabilities and improving the UX, rather than manually executing infrastructure commands." This replaces, for staging, the 6 December rule that an AI agent never starts an apply run of "Promote to staging": the working session now starts staging plans and applies itself and reports what each applied. Production stays untouched, and the other standing rules on spending, credentials and production hold. Staging settings that were typed into the SQL editor are changed through a reviewed workflow (dashboard `docs/STAGING.md`, "Staging settings"). |
| 11 Dec 2026 (evening) | Website registration and ownership proof | "Mandatory website registration and DNS/file ownership verification must not be prerequisites for ordinary authorised QA testing. We want a URL-first experience like Momentic, with proportionate security and abuse-prevention safeguards behind the scenes." "Record this for the upcoming UX overhaul, but do not interrupt your current development tasks." A direction for the UX overhaul, not yet designed or built: the hosted runner still requires a verified site, and which safeguards replace the proof is a design to put to the owner. |
| 11 Dec 2026 (evening) | The public test shop | Deployed on Fly.io with planted defects chosen by the owner, registered and verified in the owner's staging workspace. The working session does not learn which defects are planted or where: "The AI must have no advance knowledge of their locations or expected outcomes." The owner asked for external website testing to be enabled on staging so the shop can be tested through the dashboard. |
| 11 Dec 2026 | The GitHub integration | "Approve 1A, 3A, 4A and 5A": the GitHub workflow reaches the staging dashboard with a Vercel automation-bypass secret held as a GitHub secret limited to main; a small "GitHub keys" section in the dashboard's Settings; a paid run only on a maintainer's label; acceptance criteria read from a file on the default branch. On what is tested: "I prefer B. Testing the deployed main branch does not validate the changes introduced by a pull request. However, investigate whether we can support existing PR preview deployment URLs before introducing dedicated preview infrastructure. Customers using Vercel and similar platforms already have preview environments. ReleaseProof should be able to discover or receive those URLs and test against them." "Eventually, Jira-linked acceptance criteria must also be supported by the GitHub workflow." "The UX is still unsatisfactory, but I want you to finish the current development tasks before we prioritise a proper UX overhaul." |
| 11 Dec 2026 | The first successful autonomous session | The owner's record: "Run 2 completed successfully. Two autonomous tests executed with browser evidence, including account creation, sign-in, basket, checkout and loyalty points validation. This is the first successful end-to-end autonomous session." Next: "test the publicly hosted shop with multiple planted defects, using my own acceptance criteria, and verify whether ReleaseProof independently discovers those defects." "Continue with Jira and GitHub integration as planned. No further redesign at this stage." |
| 11 Dec 2026 | The browser timing faults | "Both timing fixes A and B are approved, with the existing verification rules and timing requirements preserved. Keep them separate from today's deployment." Fix A accounts for a page's requests still open when the engine closes it; fix B makes each sample cheaper and gives its own unverified reason when the engine samples too seldom. Neither turns a timing problem into a trusted verdict. |
| 11 Dec 2026 | Jira | "Use our own ReleaseProof test Jira site only for now." "Clean problematic invisible characters and inform the user without unnecessarily rejecting tickets or changing their meaning." "Keep one shared connection per workspace for the MVP, using a restricted test account. Revisit individual account permissions before commercial rollout." "Keep Jira credentials and token retrieval server-side before enabling real customer connections." "Retain read-only access for now." "Keep the Jira credential hardening as a requirement before customer rollout, but don't let it delay our controlled staging tests." |
| 11 Dec 2026 | Autonomous sessions, after the first hosted session executed nothing: its three scenarios were all blocked on open questions nobody could answer | Approved: "The quick-test mode should be the default execution model for autonomous sessions. A missing detail must not block an entire session. Explore the website, resolve what can reasonably be resolved, make documented assumptions where appropriate and execute every test that can be executed. However, the website's current behaviour must never override the acceptance criteria or become the expected result simply because that is what the website does." Earlier the same day: "I do not want another mandatory requirement approval workflow. The AI should explore further, make reasonable documented assumptions where appropriate, execute all unambiguous tests and ask the user only when genuinely necessary. Our built-in demo example must work without manual intervention, hardcoded selectors or predefined test journeys." "Fix the demo shop's navigation and document its simulated payment details. These are legitimate improvements to the test environment, not special treatment for the AI." "Support test account creation and sign-in on explicitly authorised test environments only." Live visibility: "Show actual execution events, not simulated progress or invented AI messages." "Prioritise working autonomous execution, then live visibility, followed by Jira and GitHub integration." Built in the engine as `run --questions assume` (each open question gets a stated working assumption, which never supplies an expected value and is never taken from what the application shows; only a question that needs the requirement owner blocks anything) and the manifest's `testAccounts: "sign-up"` (refused unless writes are "all"). |
| 6 Dec 2026 (evening) | The hosted workflow: steps 1 and 2 of the working session's proposal on RPAI-34 (step 1 is Stage 2a of hosted testing, the hosted Fly.io runner, staging and synthetic shop only; step 2 is "Suggest checks"). The rest of Stage 2, and Stage 3, of hosted testing are not approved by this | "I approve designing and implementing stages 1 and 2, with up to $2.00 of additional GitHub Actions spending for this work." Requirements: "Hosted Fly.io runner for the synthetic shop only." "Automatically start and clean up isolated machines for test jobs." "No permanently running machines or unnecessary recurring hosting costs." "Integrated Suggest checks functionality in the dashboard." "Review, approve, execute and inspect results entirely through the browser." "No manual JSON, file imports or Terminal commands required for the normal user journey." "Display meaningful progress and clear errors while jobs are running." "Preserve all existing security, approval, network isolation and evidence requirements." "Each actual Fly.io experiment requires separate spending approval." "Once the complete model-free hosted workflow is demonstrated, prioritise stage 3: integrated AI test generation and subsequently autonomous browser operation." "Keep JSON and file import as advanced options rather than the primary user experience." "Continue independently reviewed automatic merges with green CI." "No production changes, real website testing, paid AI calls or trusted verdict activation are authorised." |
| 6 Dec 2026 | The staging database's plan run, and the limits of the two-run approval | "For the staging database, retain the current read-only transaction approach for now. Record separate read-only credentials as a future security improvement." (RPAI-53, not approved for building.) "Keep the limitations of the two-run approval mechanism explicitly documented." (Dashboard `docs/STAGING.md`, "Limits of the two-run approval".) "Do not apply migrations or change the production database without my explicit approval." The owner applied the first staging promotion on 6 December 2026 (dashboard Actions run 47665249614). |
| 6 Dec 2026 | Approving staging migrations without GitHub's required reviewers (dashboard #67) | "I approve the two-run migration approval approach" (a plan run that only reads and prints a code, then an apply run with that code), keeping the dashboard repository private: "I don't want to upgrade GitHub solely for this feature." Its requirements: "The plan run is strictly read-only." "The approval code is tied to the exact commit, staging project and migration list." "The apply run verifies the authorised GitHub account that initiated it." "Stale or previously consumed approval codes are rejected." "Concurrent migration runs are prevented." "Production remains completely untouched." An AI agent never starts an apply run: a rule the agent keeps, which the workflow cannot enforce (stated in dashboard `docs/STAGING.md`, "Limits of the two-run approval"). |
| 6 Dec 2026 | Stage 1 of hosted testing: a staging dashboard | Approved: "Stage 1 and the approval-gated migration workflow for staging". "Keep staging completely isolated from production." "Preserve all existing security and approval controls." "Prioritise a genuine customer experience rather than another prepared-data demonstration." "Minimise infrastructure costs and use existing services wherever possible." "The local paid experiment is paused for now." Still held then: "Stage 2 implementation, Stage 3 implementation, paid AI requests and production database changes remain unapproved." Then: "Vercel Authentication plus in-app authentication for staging." "Start with no proposed checks, so I can experience ReleaseProof as a new customer." "One Fly.io isolation feasibility test, with a maximum total cost of $0.25, including GitHub Actions. Do not weaken any browser isolation requirements to make Fly.io work." The test ran once, with the result "Isolation worked" (the test's words, not the owner's; dashboard `docs/fly-isolation-feasibility.md`, Actions run 47642965579). |
| 5 Dec 2026 (evening) | Q1: what checks that a requirement's own words state a starting condition (`own-quote-condition`; `docs/design/PRECONDITION-SUPPORT.md`, open point 3) | "For Q1, accept the approver's declaration for now, but document the trust limitation explicitly." The limitation is stated in that document (point 3), and listed among the open items to close before customer use (item 10). |
| 5 Dec 2026 (evening) | Q2: where refused model drafts are shown | "For Q2, I prefer refused drafts to be visible in the dashboard, including the refusal reason, clearly marked as not approvable. Schedule this after the first paid run." In the remaining plan (item 6). Until then they are in the drafted set's file only (the command's output gives their count). That settles where they are shown; it does not by itself confirm the two placements of refused and waiting reads put to the owner in `docs/design/READ-AFTER-JOURNEY.md`. |
| 5 Dec 2026 (evening) | What waits until the first paid run | "Keep all changes that could affect the paid request fingerprint or execution code on hold." "Do not execute any paid requests without my explicit approval." |
| 5 Dec 2026 (second set) | A flagged precondition seen after setup actions | "Approve option (a). Refuse follows-from-steps for a flagged precondition observed after setup actions. Keep own-quote-condition available only where the check's own approved requirement explicitly establishes that starting condition. Preserve the existing reciprocal-precondition refusals. Relabelling a condition must not bypass the restriction. Accept the conservative limitation that some legitimate conditions may remain Unverified when their independent basis cannot be established. Since neither option affects the current shop journeys, keep the change narrowly scoped." Built in #135. |
| 5 Dec 2026 (second set) | Recording a page inventory on the run (dashboard #62) | "Approve recording that an inventory was requested. Distinguish requested, completed and unsuccessful inventory generation. Do not treat inventory generation as evidence of verification or allow it to improve a verdict. Do not persist unnecessary page contents." |
| 5 Dec 2026 (second set) | The basis for a value seen after approved setup actions (`docs/design/PRECONDITION-SUPPORT.md`, open point 1) | "Approve option A, introducing approved-setup-state. The owner confirms the starting value and identifies the approved setup steps that establish it. The engine must independently observe the value before relying on it. Keep fixture-created state, approved setup state and journey results distinct. Do not reintroduce reciprocal preconditions." Open point 2 (whether an `act` that declares no write ends the starting state) stays open (not decided). |
| 5 Dec 2026 (second set) | What a repair request can confirm of the journey (`docs/design/READ-AFTER-JOURNEY.md`, h) | "Close the path that allows the model to validate its own guesses. Such drafts must wait for human review. Retain the single bounded repair attempt for correcting proposal structure and other independently verifiable problems. The model must not establish the authority of its own expected values or preconditions." |
| 5 Dec 2026 (second set) | `--journey` for strict paid runs | "Require --journey with a valid approved journey for strict paid runs during the initial Option F experiment. This is a restriction for the current milestone, not a permanent requirement for autonomous QA." |
| 5 Dec 2026 (second set) | Priority (follows the earlier 5 December priority) | "Unblock #62 and continue the reviewed dashboard stack, including stage 4, waiting-draft imports and checkout journey support." "Continue independently reviewed automatic merges with green CI. Do not stop for routine implementation decisions within the approved scope. Prepare the exact paid request, approval file and command as soon as the integration is ready. No spending, hosted deployment or trusted verdict activation is authorised yet." |
| 5 Dec 2026 | Option F, D1: an approved journey as a read's condition | "An approved journey can serve as a condition for a subsequent read, provided it independently establishes the required application state. The read must not depend on another check producing its expected value. Preserve the previous ruling against reciprocal preconditions." This answers yes to D1 of `docs/design/READ-AFTER-JOURNEY.md`. A read, its journey and their association, approved together, are one complete check. The journey's conditions, observed in the run before the read, are its condition binding. The engine observes the journey's steps and conditions. That they establish the state the read's requirement needs is the approver's affirmation (`journey-establishes-state`), not something observed (design, D1 and Limits). A read is carried out only when every step of the journey was done and its browser was found at rest; otherwise the read is Unverified with the reason (design, section c; built in #129, open when this was recorded). The read rests on the journey's steps and conditions, never on its comparison: the gate asks nothing of what the journey expected (section c, #129). The pair rules (on main since #128) keep the read's value out of the journey's conditions (rules 2 and 3), and the journey's observation and value out of the read (rules 5 and 6). That preserves the ruling against reciprocal preconditions. Places are compared as written, so one element named two ways is not caught (design, Limits). Beyond #129, the one change still to build: a binding with `after` need not have a `see` of its own. Drafting of reads may then omit one (stage 3). |
| 5 Dec 2026 | Option F, D3: reads sharing browser state | "Do not share browser state between independent reads for now" (the owner's heading). "Each read should have independently established state, using fresh synthetic data where necessary." The engine's refusal of a set in which two reads name one journey stays (design, set rule 5), so a run carries at most one read after a journey. Another read of it needs another run, which makes its own synthetic customer and simulated payment (design, section d). "Record grouping compatible read-only checks after a shared journey as a future execution-efficiency optimisation under RPAI-11": recorded as RPAI-49. |
| 5 Dec 2026 | Option F, D4: a read's unaccounted requests and the journey's verdict | Approved with a safeguard: "Attribute unaccounted requests to the read alone when the engine can reliably establish that they belong to the read and cannot invalidate the journey's evidence. If attribution is uncertain, or the request could invalidate the journey's evidence, keep both affected results Unverified. Do not weaken network accounting or evidence requirements." Until it is built, the rule as built in #129 stands: a read's network window that is not accounted for also takes away the journey's verdict. When attribution is reliable is a design question, to be independently reviewed with the change. |
| 5 Dec 2026 | The closing of a check's pages (#129) | "Keep the bounded cleanup behaviour. Avoid unnecessary busy retries, but do not introduce further review cycles unless there is a correctness or security reason." Applied in #129 (open when this was recorded): the closing asks for the list of pages again until none is left, ends after a pass that closes nothing, and is bounded by `CHECK_LIMITS.restMs`. Where a check has already stopped, it keeps the reason it stopped for and asks for the list once more at most. |
| 5 Dec 2026 | Priority (follows the 4 December evening's) | "Finish #129 through the established independent review and CI process, then continue the remaining Option F integration. Prioritise the first executable model-generated check against the correct and defective synthetic shop." "No spending, hosted deployment or trusted verdict activation is authorised yet." |
| 4 Dec 2026 (evening) | Option F: a model-drafted read run after an approved journey | "Option F approved. Allow model-drafted reads to be associated with an existing approved journey. The owner must approve the exact association between the journey and the new check. Execute the approved journey and the approved check in the same isolated browser session. Preserve all existing action, network and evidence restrictions. The new check depends on the journey establishing the required application state, not another check returning its expected value. Do not reintroduce reciprocal preconditions. If the journey cannot establish the required state, report the check as Unverified with the reason. Do not execute additional actions proposed by the model without approval. Ensure repeated execution uses fresh synthetic state where necessary and cannot accidentally duplicate payment or other writes. Option F is our first model-driven execution milestone. Option J, where the AI independently proposes complete journeys, remains our subsequent goal." |
| 4 Dec 2026 (evening) | The test-ID vocabulary | "Approve all 18 proposed words for the controlled synthetic-shop experiment. Keep the vocabulary narrow and validated. Do not generalise this filter into a guarantee of safe data extraction from arbitrary customer websites." The words are the shop's, so they are kept in a file of the shop's (`apps/shop/test-id-words.json`, given to drafting with `--test-id-words`), not in the engine's source, which holds no application's vocabulary (`test/agnostic.test.ts`); a test holds the file to the approved list and to the shop's own test ids. |
| 4 Dec 2026 (evening) | The approval statement, version 3 | "Approve the proposed wording in substance. Clearly distinguish the exact initial request from the bounded, dynamically constructed repair request. The owner authorises the repair mechanism and its permitted variations, rather than claiming to have inspected future response-dependent bytes. Preserve request fingerprint validation, retry limits and total budget enforcement." |
| 4 Dec 2026 (evening) | NODE_OPTIONS | "Approve refusing paid execution whenever NODE_OPTIONS is set. Ensure the parent process holding the API key also starts in a clean environment. Document that an already-compromised process or host remains outside this protection." |
| 4 Dec 2026 (evening) | Priority (replaces the afternoon's) | "Finish #124, the separate sending-process PR, the corrected model instructions and dashboard import support. Implement Option F through independently reviewed PRs. Then prepare the first meaningful paid-model experiment for my final approval: Claude Sonnet 5.5. Synthetic shop only. Maximum $0.50 per run. Maximum two runs. $1 combined budget. Show me the exact request, approval file and command before spending. Keep trusted verdicts disabled. Record the two deferred bugs in Jira and continue without expanding their scope unless they block the demonstration. Continue independently reviewed automatic merges. No paid calls or hosted spending are authorised yet. Our priority is now demonstrating a real model-generated test that ReleaseProof can execute successfully and use to detect an actual defect." |
| 4 Dec 2026 (afternoon) | The paid request process | "Choose the structural solution for the paid-model request process. Five rounds of individual Node.js patches are enough. Use a dedicated process with a known executable, fixed arguments, a minimal allow-listed environment and an isolated working directory. Prevent inherited Node options, configuration files, proxy overrides, injected headers and TLS key logging from changing the approved request. The approval fingerprint must correspond to the actual request transmitted. Document the remaining trust assumptions, including that this does not protect against a compromised host or parent process." |
| 4 Dec 2026 (afternoon) | ReleaseProof PR #121 | "PR #121 may merge when its final CI is green and independent review requirements are satisfied. However, complete the structural protection before authorising paid execution." |
| 4 Dec 2026 (afternoon) | E2-rest and the test-ID words | "Continue E2-rest with the stricter inventory filter and signed-in journey dependency rules. Show me the exact proposed test-ID word allow-list. Do not introduce another endless series of word-matching patches. Prefer a narrowly defined, validated vocabulary." The list proposed in E2-rest (18 words, each from a test id of the synthetic shop) was approved that evening (above). |
| 4 Dec 2026 (afternoon) | Dashboard PR #59 | "Dashboard PR #59 is a valuable milestone. Preserve the distinction between proposed, approved, executed and observed." |
| 4 Dec 2026 (afternoon) | The browser timing test | "Investigate the browser timing test if it fails again. Do not weaken the verification rules or repeatedly rerun CI simply to obtain a green result." |
| 4 Dec 2026 (afternoon) | Priority (follows the morning's) | "Once these changes are complete, prioritise the first genuine model-generated test and its execution. No paid calls, hosted deployment or new spending are authorised yet. Trusted verdicts remain disabled. Continue independent reviews and automatic merges. Keep the focus on core functionality and the Dubai AI Agents Championship prototype. Defer cosmetic polish and unrelated infrastructure improvements." |
| 4 Dec 2026 | D1: what a model may be sent of signed-in pages | "Approve sending the strictly filtered inventory of synthetic signed-in pages to the model for the planned experiment, subject to final spending approval. Use the stricter filter rather than relying solely on best-effort redaction. Permit only validated, non-sensitive test IDs, element roles and permitted words from the approved criteria. Do not expose credentials, session tokens, customer details or arbitrary page contents. Real customer data remains outside the approved scope." |
| 4 Dec 2026 | D2: AI-drafted journeys and conditions | "Approve displaying model-generated journeys, checks and preconditions on the dashboard as unapproved suggestions. The AI should be able to propose complete multi-page customer journeys." Clearly distinguish "What the AI proposes. What the owner approves. What the engine actually executes. What the browser actually observes." "The AI must not approve its own suggestions, invent business expectations or authorise writes." |
| 4 Dec 2026 | The paid approval's wording | "Extend the approval statement to explicitly cover the setup fingerprints and the exact model requests, including permitted repair attempts. The fingerprint must correspond to the actual request sent, not a reconstructed approximation. Prevent environment-injected headers from silently changing the approved request." |
| 4 Dec 2026 | Reasoning effort | "Approve adaptive thinking with medium effort for the initial experiment." |
| 4 Dec 2026 | Priority | "Complete E2, obtain independent review and merge when CI is green. Then prepare the first meaningful model-driven demonstration, using synthetic data and the previously approved shop requirements. Show me the exact request, model, target, cost controls and command before making the first paid call. No spending is authorised by this message." Autonomous development and independently reviewed automatic merges continue; trusted verdicts remain disabled. "Focus on core autonomous QA capabilities rather than cosmetic improvements." |
| 3 Dec 2026 (late night) | Expected values: mandatory | "Make expectedValue mandatory for all new approved-check results submitted by workers. The backend must independently verify each expected value against the stored approval. Refuse missing or mismatched values and record the run as errored with a clear explanation. Preserve historical results, but do not accept new approved-check results in the older format." A check of a binding of format version 1 is never carried out ("nothing is asked of the application") and has no expected value to state; every check a run is dispatched with is of format version 2, and states one. |
| 3 Dec 2026 (late night) | The token route and approved checks | "Keep the token route restricted from submitting approved-check results unless it can independently establish the stored approval and verify the expected value. Check existing integrations for dependencies on this route. Do not weaken the security model for compatibility." A run with a token is never dispatched, so the token route can establish no stored approval: it takes no block of approved checks at all. |
| 3 Dec 2026 (late night) | Priority (replaces the night's) | Finish dashboard PR 56, then expected values and the separation of prepared previews, dry runs and actual runs, through reviewed pull requests. "Once those are complete, prioritise genuinely autonomous model-driven planning and browser execution. We have sufficiently demonstrated the basic dashboard workflow. Do not expand into cosmetic improvements or optional infrastructure work at this stage. Prepare the first meaningful paid-model experiment for my explicit spending approval." Independent reviews and automatic merges continue. Trusted verdicts remain disabled; hosted deployment and spending still require explicit approval. |
| 3 Dec 2026 (night) | Fixture-start (#115) | Approved: the stricter cutoff (a value is fixture-start only if it is seen before any write of the check) and the "synthetic starting state" label. "Distinguish fixture-created state, approved setup actions and state produced by the actual customer journey. Do not claim that fixture-created state proves customer-facing functionality worked. Preserve legitimate approved setup journeys and independently observed preconditions." #115 is completed and merged once independent review and the final CI requirements are satisfied. |
| 3 Dec 2026 (night) | Expected values in signed results | Approved: a signed result includes `expectedValue` for approved checks. "The backend must independently compare it with the stored approval for that run. Never trust the result's own expected value. If a mismatch is found, refuse the result and record the run as errored, with a safe explanation. Do not silently lose the run." |
| 3 Dec 2026 (night) | Prepared previews, dry runs and actual executions | Approved: separate sections for each. KAN-24/RPAI-24 acceptance criteria 3 and 8 to be updated accordingly, "preserving the original preview's no-execution and zero-spending guarantees. Prepared results must never contribute to actual test statistics." |
| 3 Dec 2026 (night) | Public website testing (RPAI-45, Q1) | Approved: designing support for registered public environments "with proven ownership or explicit delegated authorisation", requiring "an isolated browser restricted to authorised targets". The design covers redirects, DNS changes, private-network addresses and unexpected external requests, and eventually authorised staging environments and deployment previews. "This approves design and local testing, not unrestricted public website execution or hosted deployment." |
| 3 Dec 2026 (night) | Where the execution policy is enforced | "Enforce the current localhost-only execution policy at the database run-dispatch boundary as well as in the backend and worker. Registering an environment for future use is separate from authorising execution against it. Do not allow direct database operations to bypass the current execution restriction." |
| 3 Dec 2026 (night) | Priority (replaces the evening's) | Complete RPAI-45 step 6 and prove the entire first-time user journey: "Create Project → Add Environment → Add Requirements → Approve Checks and Journey → Start Run → Review Actual Results." Then model-driven planning and browser execution. Cosmetic polish and non-essential dashboard enhancements are deferred. Independent reviews and automatic merges with green CI continue. "Our immediate objective is a working product I can operate myself, followed by a convincing autonomous QA demonstration for the Dubai AI Agents Championship." Trusted verdicts stay disabled; no paid model calls, hosted migrations or infrastructure spending without explicit approval. |
| 3 Dec 2026 (evening) | #109's README line | Remains approved; the owner posts the `/releaseproof approve-requirements` comment on the pull request themselves. |
| 3 Dec 2026 (evening) | The general precondition safeguard (design #112) | Approved to proceed: "Each required precondition must be supported by approved setup actions, signed configuration or independent runtime evidence. Do not invent preconditions for read-only checks that require no special initial state." This settles the design's open point: a read-only check with no precondition needs none and is given none; a precondition a check does have needs a basis from the closed list. |
| 3 Dec 2026 (evening) | Numbers written as words or in other numeral characters | "Should be handled consistently where their meaning matters, but do not continue adding individual spelling-based patches. Replace the fragile heuristic with the structural rule." One reader of figures, used by the structural rule; no further patches to `borrowed.ts`. |
| 3 Dec 2026 (evening) | Unrelated figures (headings, version labels, dates) | "Must not automatically invalidate legitimate checks. Preserve existing security protections until the structural replacement is independently reviewed." The dashboard's `borrowed.ts` refusals stay until the structural rule replaces them after an independent review. |
| 3 Dec 2026 (evening) | Observed values in results | Approved: "adding actual observed numeric values to the signed result, tied to the approved check and verified browser evidence. Keep outputs narrowly scoped and prevent sensitive arbitrary page text from leaking into reports." |
| 3 Dec 2026 (evening) | Dashboard #50 and the approval kit | Once #109 has its requirements approval and is merged, #50 moves to the final engine version, reruns all required CI and merges after independent review. The updated approval kit goes to the dashboard in its own reviewed pull request. The correct-checkout, planted-fault and unsettled-payment scenarios are kept as regression scenarios. |
| 3 Dec 2026 (evening) | Priority | "Prioritise completing the genuine checkout journey and the AI-driven demonstration for the Dubai competition. Do not reopen settled owner decisions unless genuinely new information requires it." Trusted verdicts stay disabled; no paid model calls or hosted spending without explicit approval. |
| 3 Dec 2026 (later) | The shop README's requirement lines of #107 and #109 | Approved by the owner in a message to the working session: "I approve the exact four README requirement changes from PRs #107 and #109 for the synthetic shop. Record this owner decision and use the project's proper requirements-approval process. Do not represent approval as evidence that implementation passed." The four: the three lines of #107 (an order keeps what it held; the account overview shows the latest paid order; `GET /api/account` also returns the latest paid order) and the one line of #109 (the account overview also shows the points credited in all, by reason). The proper record is the owner's own `/releaseproof approve-requirements <commit> <change hash>` comment on each pull request, posted from the owner's GitHub account: an AI agent cannot post it for them. An approved requirement is not evidence that the shop meets it. |
| 3 Dec 2026 (later) | Preconditions taken from another statement, in general | Keep the specific refusals of the rejected shop and dogfooding checks. No blanket, product-wide ban on checks that reference other observations. The general rule: "every precondition must be independently supported by approved setup actions or permitted runtime evidence. Another requirement's expected answer alone is not proof that a precondition holds." A general safeguard is to be designed and independently reviewed, without breaking legitimate existing checks. |
| 3 Dec 2026 (later) | What a journey's approval page shows | Every setup action, field, value source, button press, expected write and check, each listed; nothing pre-approved. |
| 3 Dec 2026 (later) | The dogfooding harness | Move it away from the rejected reciprocal-precondition checks, without weakening its existing security or failure scenarios. |
| 3 Dec 2026 (later) | What the checkout journey must show | Correct shop: 129 purchase points and 100 welcome points. Planted fault: 130 purchase points, so the purchase check fails, while the independently established welcome-bonus check still holds. Then model-driven testing for the competition (paid calls still need the final spending approval). |
| 3 Dec 2026 | Whose approvals are real | A genuine local owner account for the owner's own approvals (dashboard #48). `owner-a@releaseproof.test` is for clearly labelled synthetic test fixtures only, and seeded approvals are never attributed to the owner. |
| 3 Dec 2026 | The shop checks' reciprocal preconditions | Rejected. "Each check must have independently justified preconditions based on approved requirements and observable application state. For the welcome bonus, verify a first simulated paid order occurred. For blanket purchase points, verify the relevant order and its contents. Do not treat labels displaying 100 and 129 as proof that the awards were credited." Applied in dashboard #49. |
| 3 Dec 2026 | The model proposer | Approved to implement with Claude Sonnet 5.5, at most $0.50 per run and two runs, $1.00 combined, behind an explicit owner-supplied approval file bound to the model, target, criteria hash, inventory hash and budget; local synthetic data only; no hosted execution (built in #106). |
| 3 Dec 2026 | How a shop check gets its paid order | **Option A.** "Use the actual customer-facing shop pages: create a synthetic customer, sign in, add the Wool Throw Blanket, complete simulated checkout and verify the recorded purchase and points." Not a test-only setup that writes the order. |
| 3 Dec 2026 | When the paid model is asked | "Wait until the journey is ready and meaningful checks can be proposed. No paid calls are authorised yet." The final spending approval is asked for then, with the exact command and the verified cost controls, and not before. |
| 3 Dec 2026 | The dashboard's import form | "Apply the same validation to the import form and backend as the owner command. Rejected reciprocal-precondition checks must not become approvable through another entry point." |
| 3 Dec 2026 | Dogfooding statements 1 and 2 | "Remove reciprocal preconditions. Each check must depend on independently established, approved conditions. If those conditions cannot be established, leave the check Unverified rather than inventing a replacement." |
| 3 Dec 2026 | Dogfooding statements 8 and 9 | Statement 8 stays Unverified, not reinterpreted; statement 9 is not approved. |
| 3 Dec 2026 | The 129 points | 129 is the Wool Throw Blanket's purchase award, excluding the 100-point first-order welcome bonus; an eligible first paid order of the blanket alone earns 229 in all. The two shop statements stay as approved, word for word. |
| 3 Dec 2026 | Where real approvals are made | Local Supabase on the owner's own machine, through the dashboard. The owner's approval is never simulated. No hosted migrations, Fly.io spending or paid-model calls. |
| 2 Dec 2026 | Journeys | Drafting covers pages reached directly; a journey (setup, fill, act) needs a person's explicit approval, of each action, input source, expected write and verification check. |

Standing, whatever the entries above say: trusted verdicts stay disabled; an AI agent cannot approve; the
owner's approval is never simulated or attributed to a fixture; no paid model call, hosted execution or
production migration without separate approval.

**Not decisions, and so not blockers:** the owner's own acts of approval (a criteria revision, a check, a
journey, a requirement change through `/releaseproof approve-requirements`). They are asked for when the thing
to approve exists, shown word for word, and are never made on the owner's behalf.

**A gap in how requirement changes were merged, and the rule from now on.** A requirement document on the
default branch is the protected revision the QA stage trusts. #107 was merged by the working session on green CI
before the owner had approved its README lines (the owner approved them afterwards, above), so for a time those
lines stood as protected text that no owner had approved. Following the owner's instruction to use the proper
process, a pull request that changes a document a manifest lists (`docs:`) is not merged by the working session
until the owner's `/releaseproof approve-requirements` comment for its change, as it stands, is on the pull
request. For #107, already merged, the owner's comment on it is the record after the fact.

## Decisions the owner has made, in detail (earlier entries)

- **Decided, 3 December 2026** (the owner's message after the first dogfooding run):
  - "I confirm that 129 points is the Wool Throw Blanket's purchase award, excluding the 100-point first-order
    welcome bonus. An eligible first paid order of the blanket alone therefore earns 229 total points." And:
    "Prepare proposed checks for the two previously approved shop requirement statements. Keep the purchase
    award and welcome bonus separate, and do not manufacture my approval of specific bindings." The two
    statements are the ones the owner approved in messages to the working session on 2 and 3 December 2026
    (recorded on RPAI-33 since): "I approve both proposed synthetic-shop demonstration statements as written",
    and then "Keep these exact approved source statements, without numbered prefixes: 'A first paid order
    earns a welcome bonus of 100 points.' 'An order of the Wool Throw Blanket alone earns 129 points.'" (The
    Canvas Tote Bag statements of 1 December 2026, below, are a separate pair.)
  - Dogfooding statement 8 stays Unverified for now. Statement 9 is not approved and statement 8 is not
    reinterpreted; its exact wording and a possible revised requirement are to be shown to the owner later.
  - Real owner approvals are made on local Supabase on the owner's own machine, through the dashboard. The
    owner's approval is never simulated.
  - "No hosted migrations, Fly.io spending or paid-model calls are authorised."
  - Next priorities, in the owner's words: "Make the actual Start Run and approval workflow usable.
    Demonstrate a genuine owner-approved dogfooding run. Complete real AI model-driven test planning and
    browser execution for the Dubai championship. Preserve the distinction between rule-based proposals and
    model-generated plans. Keep trusted verdicts disabled."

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
  been ticked singly. Since dashboard #29 (commit 1518cba) a withdrawal asks for a confirmation, and it is
  stored with who withdrew and when (as the end-to-end review found it; the confirmation is the page's, so a
  row written directly needs none).
- **Decided, 1 December 2026. Characters that cannot be seen, or that change the direction of text, in a
  criteria text.** In the owner's words: "Refuse invisible or direction-changing characters in criteria used
  for trusted verification, with clear feedback." As built before the decision, such a text was stored and
  shown as it is; the engine already refuses a binding whose quote, or a line shown with it, holds such
  characters. Since dashboard #29 (commit 1518cba) the database refuses a criteria text that holds one, by a
  rule on the table, and the server checks for it as well (as the end-to-end review found it).
- **Decided, 1 December 2026. What a run writes when its approved checks cannot be carried.** In the owner's
  words: "When approved checks cannot be carried out, write an explicit errored run result with a safe
  reason. Do not omit the result silently. Do not mark an unexecuted check Passed or Failed. Preserve accurate
  coverage information and mark unexecuted checks Unverified. If the engine cannot safely produce its result,
  the control plane should still record that the run ended in error." Built in the engine with the change
  that first gives a run approved checks (`docs/remote-result-format.md`, "A run whose approved checks could
  not be carried out or counted"). The control plane's own record that a run ended in error when the engine wrote no result is built
  (dashboard #31 and #32: a worker reports it with the run's credential). Not built: a record for a worker that
  goes silent, which is open for the owner. Since dashboard #34 the dashboard stores and shows the engine's
  explicit errored result, but for the one that lists no checks when it comes with an envelope (gate 10 of the
  list above; a question below).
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
- **Decided, 1 December 2026. Three statements for testing the dashboard with the engine.** In the owner's
  words: "I approve dogfooding statements 1, 2 and 8 exactly as written in docs/DOGFOODING.md." As written in
  that file of the dashboard repository (at its main, commit bae9863), under their own numbers there:
  statement 1, "The results page of the prepared run Checkout loyalty points shows 2 requirements as
  verified."; statement 2, "The results page of the prepared run Checkout loyalty points shows 1 requirement
  as unverified."; statement 8, "The overview of the prepared workspace shows 8 requirements as verified."
  With the approval, in the owner's words (six points of a list, run together here): "Preserve the exact wording and expected behaviour of statements 1,
  2 and 8. Do not treat the remaining six statements as approved. Use ReleaseProof to test its own dashboard
  as soon as the necessary execution path is ready. Record any unsupported checks honestly as Unverified.
  Continue conventional tests and independent security reviews. Keep trusted verdicts disabled." And:
  "Prioritise connecting the real control plane, dispatcher and worker so these approved dashboard tests can
  execute end to end. Do not apply hosted database migrations or incur new costs without my approval."
  What this is and is not: the wording of three statements is approved. Statements 3, 4, 5, 6, 7 and 9 of that
  file are still proposals. No check has been written for the three from this approval yet (an earlier trial carried the statements out before anyone had approved them, with checks nobody had reviewed); a check for each still has to be proposed and approved on the
  approval screen, by its rules; nothing has been run with them; nothing is trusted.
  The approval is not recorded here as an answer to the open question below of whether a prepared sample may
  show a plain "Passed" and "Verified": that is still the owner's to rule.
- **Decided, 1 December 2026. How a run of approved checks is started, signed and carried out.** (The
  second, third and fourth questions were put "for the prototype"; the first was not.) Four questions were put to the owner through a multiple-choice form, each with two options.
  In each, the first option was marked "(Recommended)" by the one who put the questions, and the owner chose
  that one in all four. The owner selected options and wrote no words of their own; the labels below are
  quoted without that mark, and what follows each label is a paraphrase of the option's description as it was
  put:
  - Who may start a run of approved checks: "Workspace owner". A signed-in owner of the workspace starts a
    run for their own project in the dashboard; the backend dispatches on their behalf and the database checks
    that they own that workspace, so that no one can dispatch for a workspace they do not own. (Not chosen: an
    operator's tool only.)
  - Where the key lives that signs what the engine is handed: "Dashboard backend". The backend holds one
    signing key as a new secret, a local value for now and nothing hosted; at dispatch it checks each stored
    approval again with the engine's rules and signs exactly those checks. (Not chosen: keep the stand-in.)
  - How a worker shows who it is: "Per-run secret, stated limit". Today's design is kept for the prototype (each
    run gets a one-time secret at dispatch and the worker makes its own signing key), and the limit is to be
    stated plainly on reports and is stated here: where a result came from rests on whoever received the run's
    secret. (Not chosen: an enrolled worker identity, which is still needed before a result could
    be trusted.)
  - Where the worker runs: "Local machine, no cost". A local process beside the dashboard and the database (the
    owner's machine, or CI);
    no hosting, no new cost, nothing applied to a hosted database. (Not chosen: hosted on Fly.io.)
  None of this is built at the time of writing. (Built since, local only: see "The path from an owner's
  start to a shown result".) None of it turns trust on, and none of it is approval to host
  anything, to apply a migration to a hosted database or to spend money.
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
- The Fly.io hosting test: withdrawn by the owner on 2 December 2026 (see "Standing rules").
- Branch protection: make `test` and `isolation` required checks on `main` (recommended, not yet set).

Open for the owner as of 1 December 2026, after the result envelope's stages were merged and the end-to-end
review was made. Each is open. None is answered here, and no answer is assumed:

- A worker that goes silent leaves its run queued or running, with no record that it failed, and its page
  reads "No result yet." (`docs/design/RESULT-ENVELOPE.md`, question 6).
- Whether the existing token path should refuse very large and very small numbers, as the worker path now
  does. It has the same expansion of a number into a long text as before, and was left unchanged to preserve
  the format it supports.
- The demonstration against the deliberately faulty shop reports Unverified, not Failed (on Chromium 153).
  So detection of a genuine defect as Failed is not yet demonstrated. Since 3 December 2026, on Chromium 159,
  in the first dogfooding run one check was observed to fail on a planted fault in the dashboard, with another
  value seen, and the run's verdict was Unverified (untrusted; a planted fault, not a defect the product
  discovered). The shop demonstration has not been run again on Chromium 159.
- Applying migrations to a hosted database.
- A budget for paid model calls.
- Hosted execution.
- Activation of trusted verdicts.
- Questions 2 to 6 of `docs/design/RESULT-ENVELOPE.md` ("Open questions for the owner") are still open and
  unanswered.
- Whether a prepared sample, labelled as prepared or synthetic on every screen, may show a plain "Passed" and
  "Verified". The dashboard shows its prepared runs so. The end-to-end review (finding 5) reads "Never report
  Passed where the proof is missing" strictly and calls this a breach of it by that reading; whether a
  labelled sample is exempt is the owner's to rule.
- Whether the errored result that lists no checks should be accepted with an envelope for a run dispatched
  with sets, or whether the worker's report that the run ended in error is the record and that result is
  knowingly not stored. Today it is refused there, and nothing reports in its place.
- Whether sets in the older binding format (format 1) may ever be dispatched. Since dashboard #35 one is
  refused at dispatch, because a stored approval is always of format 2 and so none can back it. That follows
  from what is stored and was not decided by anyone.
- Who computes the hash of a set for a dispatch. Today whoever dispatches declares it, and the database
  cannot compute it.
- Whether a withdrawal after dispatch, of a check's approval or of the criteria text's, voids a result.
  Today nothing stored changes, and the page shows the withdrawal with its date.
- Of the nine statements proposed for testing the dashboard with the engine (dashboard `docs/DOGFOODING.md`),
  three were approved by the owner on 1 December 2026 (statements 1, 2 and 8: see the decision above). The
  other six (3, 4, 5, 6, 7 and 9) await approval of their exact wording, one by one, and are not used.
- Confirmation that the dashboard's migrations `20261203000100` and `20261203000200` have not been applied to
  any hosted database. They were changed in place (dashboard #35, and `20261203000100` again in #37), so a
  database that took the earlier text would keep the earlier schema under the same version. The files say of
  themselves that they were changed before being applied to any hosted database. No hosted database was
  looked at for this record, here or where the record says "applied to no hosted database", "no worker is
  hosted" or "no hosted server does this": each is the authors' statement, not something this record or any
  reviewer checked. The dashboard documents a preview deployment; whether one is live was not seen.
