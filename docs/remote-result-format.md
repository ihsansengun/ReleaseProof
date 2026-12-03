# The result of a remote run (`result.json`)

`run-remote` writes two files into its output directory:

- `result.json`: what the run found. This is the file a control plane reads.
- `remote-run.json`: the working behind it (the checked analysis and plan,
  every scenario's full result). Nothing needs it to read the result.

Asked to sign its result (`--sign-result`, off unless given), it writes two
more, `run-key.pub` and `envelope.json`: see "A signed result" below. The two
files above are then the same, byte for byte.

The engine is the only author of `result.json`, and the only place a
run-level verdict is stated. A reader shows what the file says. It does not
work out a verdict, a requirement status or a step outcome from anything else
in it, and it does not treat a captured file as proof of anything.

## Format

The file follows the result contract's **format version 1**: `formatVersion`,
`runId` and `verdict` are where that version puts them. Everything else is
additional and versioned on its own by `producer.resultSchema` (now `1`).
Adding a field needs no new version; changing what a field means does.

A run that was given signed sets of approved checks writes **format version
2**: version 1, field for field, with `approvedChecks` beside it (below). It
has another number so that a reader which does not know the field refuses the
file, and does not show the run as one that had no approved checks. A run
that was given no such sets writes version 1, byte for byte as before.

**Who gives a run signed sets.** Only the `run-remote` command, when it is
handed a file of binding statements (`--approved-checks`) that verify
against the trusted keys for that run. No worker, no control plane and no
hosted service does so yet. What such a run reports of its checks is not
trusted (below).

| Field | Meaning |
| --- | --- |
| `formatVersion` | `1`, or `2` exactly when `approvedChecks` is present. |
| `runId`, `workspaceId`, `projectId` | The run, as the approved request named it. |
| `verdict` | The engine's verdict on the run: `passed`, `failed`, `errored`, `blocked` or `unverified`. `errored`, whatever the comparisons showed, for a run whose approved checks could not be carried out or counted (below). |
| `verdictsTrusted` | Whether `passed` and `verified` in this file are statements about the approved requirements. **`false` for every run for now.** |
| `verdictBasis` | `observed`: what the comparisons alone give by the same rule. `reason`. `notTrustedBecause`: set when `verdict` differs from `observed`; in a run that ended in error it says that, in fixed words. |
| `executionStatus` | `completed`, `ended early` or `nothing executed`. How far the run got. A separate fact from the verdict. |
| `endedEarly.reason` | Present when the run stopped before doing everything planned or approved: it reached its time limit (in its scenarios, or before an approved check could be started), or it ended in error over its approved checks. |
| `erroredBecause` | Present exactly when the run ended in error over its approved checks (below): `approved-checks-not-carried-out` or `approved-checks-not-reported`. An added field; absent from every other result. |
| `producer` | `{ name, resultSchema, kind: "remote-run", executionMode }`. |
| `target`, `snapshots` | Where the run went, and the approved criteria snapshots it used, each with its hash and approver. |
| `coverage` | Requirements by status, `observedOnly`, and scenarios planned, executed and not executed. |
| `requirements[]` | `{ id, status, observedStatus, text, reason, expected, observed, source, stepIds }`. `text` is the approved text as quoted from the snapshot, never the plan's own wording of it. `expected` and `observed` give a compared value only when it is a plain number or amount, and otherwise say `not shown`. |
| `steps[]` | `{ id, scenarioId, action, target, outcome, requirementIds, note, atMs?, durationMs?, screenshot? }`. `outcome` is `ok`, `mismatch` or `error`. `atMs` is counted from the start of the run's first scenario. |
| `profiles[]` | The browser the run used and the page size the run set. Empty when nothing was executed. |
| `telemetry` | For each kind of evidence, `collected` or `not collected`. |
| `diagnostics.console[]` | `{ stepId, level, endpoint, count }`: errors the page wrote to its console (`error`) and exceptions nothing caught (`uncaught`). What an error said and where it came from are not kept. `count` is how often such an error happened in the step. Ordinary lines and warnings are not kept. |
| `diagnostics.network[]` | `{ stepId, status, kind, failure, endpoint, count }`: requests to the application answered with 400 or above (`failure` is `error answer`), and requests that got no answer (`status` 0, `failure` is `no answer`). `kind` is the browser's kind of request (`fetch`, `image`, `script` and so on). No address or part of one is kept. |
| `endpoint` (in both, and in a step's `target`) | The id of a route on the operator's trusted list, when the path asked for is exactly that route's path; otherwise the words `Endpoint not recorded`. |
| `diagnostics.analytics` | An empty list; not collected yet. |
| `evidenceLimits.leftOut` | How many pictures, console entries and network entries the size limits left out. |
| `evidence[]` | `{ id, label, mediaType, path, scenarioId }`: files the run wrote, by a path inside the output directory. `id` is in the form the result contract asks of an evidence id, and is the same for the same file of the same run. The file itself is not in `result.json`. |
| `extensions` | For fields a later engine adds before they are part of this schema. |

## Approved checks (format version 2)

`approvedChecks` is what the approved checks of the run came to, counted over
**the signed sets** and never over anything a plan lists
(design: `docs/design/TRUSTED-BINDING.md`, "What a run's verdict is").

| Field | Meaning |
| --- | --- |
| `version` | `3`. The engine writes no other. (Version `2` is the same block without `expectedValue`, and version `1` the same without `observedValue` either. A reader refuses a version it does not know, and must not read one as another.) |
| `trusted` | **`false`, always, for now.** Nothing in the engine can write another value. |
| `standing` | `all-verified` (at least one check, and every one verified), `some-failed` (at least one failed) or `unverified` (anything else, an empty run included). |
| `sets[]` | `{ snapshotId, snapshotSha256, bindingsSha256, bindingFormatVersion, bindingCount }`: each signed set, by its hashes. In the sequence of `snapshotId`. |
| `checks[]` | `{ snapshotId, bindingId, bindingSha256, bindingFormatVersion, outcome, reason?, contradictionSeen, observedValue?, expectedValue? }`. One for every binding of every set. `outcome` is `verified`, `failed` or `unverified`; `reason` is present exactly when it is `unverified`, and is one of the runner's fixed reasons or `not-carried-out`; `observedValue` is present exactly when it is `verified` or `failed`; `expectedValue` is present exactly when `bindingFormatVersion` is `2`, whatever the outcome (below). In the sequence of `snapshotId`, then `bindingId`. |
| `counts` | `{ total, verified, failed, unverified }`, of `checks`. |

What a reader must hold to:

- While `trusted` is false, all of this is an observation. `all-verified`
  is **not** a pass and must never be shown as one, and `verified` on a check
  is not a verified requirement. `verdict`, `verdictsTrusted`, `coverage` and
  `requirements` are worked out without it and say what they said before.
- `all-verified` means "all N approved checks verified". It does not mean
  that all criteria hold: a sentence nobody bound is not checked.
- A check is identified by `bindingSha256`, the hash of the exact binding it
  rested on. The result carries no text of the requirement: what a check
  rested on is shown from the stored binding with that hash, not from
  whatever now has the same name.
- `contradictionSeen` in a check that is `unverified` is "a contradiction
  was seen, preconditions not established". It is not a failure.
- `observedValue` is the number the check's own approved element showed at
  its final readings, in the browser that reaches nothing but the target, as
  the engine's strict reading of numbers read it: a string in one plain
  decimal spelling (`^-?(0|[1-9][0-9]*)(\.[0-9]{2})?$`, at most 64
  characters, never `-0`; two digits after the point exactly for an amount
  in units, none otherwise). No separator, unit, currency sign or space.
  In a `verified` check it is the binding's expected value in that spelling;
  in a `failed` one it is the other value every final reading showed, and
  `contradictionSeen` is `true`. A check that is `unverified` (a reading
  that was not made, or was not a number, included) carries none. It is never
  page text, a label, a value seen in a condition on the way, or anything a
  recording or a model gave. The engine refuses a record that breaks any of
  this, and never cuts a value. A number is read only while it is legible (at
  most 40 letters drawn), and a check whose number would be longer than 64
  characters says nothing (`reading-not-a-number`) without making the run an
  error, so no record carries one. That a verified
  value is the expected one is held against the binding when the checks are
  counted.
- `expectedValue` (since version 3; the owner's decision of 3 December 2026,
  night) is the value the approved binding expects, in the spelling of its
  observation's unit: the spelling of `observedValue`. The engine reads it
  from the signed binding the check rested on, never from what the runner
  recorded. It is on every check of a binding of format version 2, a check
  that was not carried out included (it was approved to expect that value),
  and on none of format version 1. In a `verified` check `observedValue` is
  this value; in a `failed` one it is another value in the same spelling. The
  engine refuses a block that breaks any of this.
- **A reader never takes `expectedValue` on the result's word.** It is the
  engine's statement of what was approved. "The backend must independently
  compare it with the stored approval for that run. Never trust the result's
  own expected value. If a mismatch is found, refuse the result and record
  the run as errored, with a safe explanation. Do not silently lose the run."
  (The owner, 3 December 2026, night.) What a check expected is shown from the
  stored approval, as before; `expectedValue` is what it is held to.
- **Older blocks are no longer taken for a new result.** "Make expectedValue
  mandatory for all new approved-check results submitted by workers. ...
  Refuse missing or mismatched values and record the run as errored with a
  clear explanation. Preserve historical results, but do not accept new
  approved-check results in the older format." (The owner, 3 December 2026,
  late night.) A dashboard takes a block of approved checks from a worker
  only at version 3: a block of version 1 or 2, or one in which a check of
  format version 2 states no expected value, is refused and the run recorded
  as ended in error. Results already stored with an older block stay as they
  are, and are read as before. A result that comes with a run's token, not
  from a dispatched run's worker, carries no block of approved checks at all:
  that route cannot establish the stored approval of any check.
- The engine writes this block only in the shape its own counting gives, and
  consistent with itself. A record whose block is anything else (it says it
  is trusted, its counts or standing are not those of its checks, a check or
  a name is listed twice or belongs to no set) gives an errored result
  without the block (below). The block does not carry the bindings, so
  nothing in it shows that a hash is the hash of a real binding or set. The
  signed envelope does not show that either: it names the sets' hashes and
  no check. A run can sign an envelope when asked to ("A signed result",
  below). The dashboard stores what a run was dispatched with, on a local
  database only: its sets and, since the dashboard's pull request 35, the
  name and hash of each check, read from the stored approvals the dispatch
  names. A result that comes with an envelope is recorded there only if it
  lists exactly those sets and checks. That holds which checks are listed.
  It holds no outcome, a set's hash is as the dispatcher declared it, and
  the hash stored with an approval is as its writer stated it. No hosted
  server does any of this (the authors' statement; see MISSION, "Open for
  the owner"), and nothing is trusted for it.

### How a run carries its approved checks out

After its recorded scenarios, one check after another, each by the engine
itself in a browser that can reach nothing but the target
(`docs/design/NETWORK-CHECKPOINT.md`). There is no other browser for an
approved check: where that one cannot be had, the check is `unverified` with
the reason `browser-not-had` and nothing is asked of the application.

- The run carries out only sets that came out of the engine's own check of
  the signed statements, for that very run, under a key that run was
  authorised with. Anything else handed to it is refused before the run
  starts: a set built by hand, a copy, a set for another run, a set whose
  statement verified with some other key, one set twice, two sets for one
  snapshot. The run keeps one frozen copy of the list it was handed and
  carries out only what is in that copy, and it asks of each set again at
  the moment it carries it out.
- What that shows of a set: it passed the signature check for this run under
  a key the run was authorised with. That those keys are the control plane's
  is for whoever names the trusted keys when the run is authorised: for the
  command, its file of keys.
- A check is carried out against the criteria text its set is for: the run's
  own snapshot of that id and hash.
- A binding of format version 1 is never carried out. Its check is
  `unverified` with the reason `version-1-not-carried-out`.
- The run's time limit covers its checks. A check that was not started
  because the limit was reached is `unverified` with the reason
  `not-carried-out`, and the run then says it ended early (`endedEarly`, and
  so `verdictBasis.observed` is not `passed`). A check that is started is
  given no longer than what is left; one the limit cut short says so itself
  (`time-ran-out`), and a run whose last check ended just at the limit did
  not end early.
- A missing observation is never a failure: a check that was not carried
  out, or was cut short, is `unverified`.

### A run whose approved checks could not be carried out or counted

The owner's decision of 1 December 2026: such a run still writes a result,
and the result says explicitly that the run ended in error. It is never left
out, no check that was not carried out is shown as verified or failed, and
what a check that was carried out came to is not thrown away.

Nothing in such a result is a pass: `verdict` is `errored`, no requirement
is `verified` (`verdictsTrusted` is `false`), and a `verified` check in the
block is an observation, as in any other run.

This is the case when carrying a check out throws, or when a record of a
check cannot be counted over the signed sets or is not something a result
may carry. Then:

| Field | Value |
| --- | --- |
| `verdict` | `errored`, whatever the comparisons showed. |
| `verdictBasis.observed` | What the comparisons alone showed, as in any other run. A mismatch stays `failed` here. |
| `verdictBasis.reason` | One of the two fixed sentences below, then "The comparisons alone:" and the reason the comparisons give. |
| `verdictBasis.notTrustedBecause` | Present when `verdict` differs from `observed`: "The run ended in error, so what the comparisons alone showed is not taken as its verdict." |
| `endedEarly.reason` | The same fixed sentence, unless the run had already reached its time limit, which is then kept. |
| `executionStatus` | `ended early`, or `nothing executed` if no scenario ran. |
| `erroredBecause` | `approved-checks-not-carried-out`, or `approved-checks-not-reported` in the version-1 case below. A fixed code, so that a reader need not match a sentence. |
| `approvedChecks` | Every check of the signed sets. A check that was carried out to its end keeps what it came to, as counted: `verified`, `failed` or `unverified` with its reason. If carrying a check out threw, that check and every check after it has no record and is `unverified` with the reason `not-carried-out`. If the records cannot be counted together, they are counted one by one: two records that name one check are both left out, and of the rest each that stands is kept (a real failure is not lost because of another record), and a check whose record does not stand has none, and is `unverified` with the reason `not-carried-out`. `trusted` is `false`, as always. |
| `coverage`, `requirements`, `steps` | Unchanged: what the scenarios that ran found. |

The fixed sentences. Nothing of what went wrong, of a page, of a path or of
a binding is in them, or anywhere else in the file:

- With the checks listed (format version 2): "The run ended in error: not
  all of its approved checks could be carried out or counted. A check that
  was not carried out, or whose record could not be counted, is reported as
  unverified, not carried out."
- If nothing can be counted at all: the result is **format version 1**,
  without `approvedChecks`, and says "The run ended in error: its approved checks could not be carried
  out or counted, and could not be reported. This result does not list
  them."

A run does not accept a list of sets that would lead there: sets that
cannot be counted together, or that hold more checks than a result carries
(500), are refused before the run starts, so of a list a run accepts every
check can be listed. The result writer still gives the version-1 result for
a record whose block cannot be carried, whoever built that record. A reader of version 1 must therefore know that
`verdict: "errored"` with `erroredBecause: "approved-checks-not-reported"`
is a run that had approved checks and lists none.

How the dashboard takes these two results, on a local database (its pull
request 34, migration `20261204000100`): the version-2 result is stored and
shown as errored, whether it comes with the run's token or with an envelope.
The version-1 result is stored when it comes with the run's token. With an
envelope, for a run that was dispatched with sets, it is refused
(`sets_differ`), and the run is then on record only if a worker reports that
it ended in error; no worker exists that does. Whether that should change is
put to the owner.

`remote-run.json` says the same with `erroredBecause`. Both files are made
whole before either is written, each under another name first and then
given its own. If writing itself fails, neither is left behind, and the
command says so in fixed words that name no place on the machine: recording
that such a run ended in error is then the control plane's to do.

**The command's exit status.** `run-remote` exits 0 whenever a result was
written, whatever the verdict in it: `failed` and `errored` included. The
verdict is read from `result.json`, never from the exit status. It exits 2
when the run was refused or nothing could be written. With `--sign-result`
it also exits 2 when the run's key could not be written (nothing was then
carried out) or its result could not be signed (no result is then left).

Not an error, and reported as it is: a check that is `unverified` for any of
the runner's reasons, a browser that could not be had, and the time limit.

## A signed result (`run-key.pub`, `envelope.json`)

`run-remote --sign-result` has the run make a key of its own and sign its
result with it. The switch is off unless it is given, and with it off the
command writes exactly what it wrote before and makes no key. This is stage
E2 of [design/RESULT-ENVELOPE.md](design/RESULT-ENVELOPE.md). **The only
server that checks an envelope is the dashboard, on a local database**: it
stores what a run was dispatched with, registers a run's key and checks an
envelope. (The engine's own demonstration, `eval/demonstrations/shop-approved`,
also checks one, against the script's own values and with no server.) No
hosted server does this (the authors' statement; see MISSION, "Open for the
owner"), and nothing is trusted for it. The engine contacts
no server and holds no credential, with the switch on or off.

**What the envelope shows, and all it shows:** that `result.json`, and each
picture the envelope names, was not altered after it was signed by whoever
holds the run's key. It does not show who that is, that the run was not
taken over, or that the result is correct. `verdictsTrusted` stays `false`,
an approved-checks block still says `trusted: false`, and no verdict changes.
A reader must not show a signed result as verified, trusted or passed.

### The key

- The run makes an Ed25519 key pair when it starts: after the request, the
  approvals and the signed sets have been checked and the run is claimed,
  and before any scenario or approved check is carried out.
- The private half stays in the engine's memory. It is written to no file,
  printed nowhere, read from no file and no environment variable, and gone
  when the process ends. Each run makes another key.
- The public half is written to `run-key.pub` in the output directory: the
  32 bytes of the key in base64url, 43 characters, with no line break and
  nothing else. This is the form a server registers and stores
  (`runPublicKeyOf` in `envelope.ts` reads it). The file is written under
  another name and then given its own, so it is never there half written.
- **A signed run needs a fresh output directory.** If `run-key.pub` or
  `envelope.json` is already there, the run refuses before it carries
  anything out (exit 2): a key or an envelope left by another run could be
  taken for this run's. The command looks for the two names before it claims
  the run, so a directory that was used before does not use the run up: the
  same run can still be started with another directory. The run looks again
  as it starts, in the same fixed words; a refusal there, or a key that
  cannot be written, comes after the claim, and the run is then used up.
- The key signs for one run and once. The run's ids, snapshots and signed
  sets are fixed when the key is made, and it signs one envelope.

**The hand-over.** The engine cannot register its key: the worker's
credential is held by the control process outside the run machine and never
enters it. So the engine writes `run-key.pub` and carries on. It waits for
nothing and cannot know whether its key was registered. The control process
reads the file as soon as it is there and registers the key with the server
before it submits anything; a server takes a key before it takes a result,
and refuses a result signed with a key that was never registered for the
run. The dashboard's backend does this on a local database only; no hosted
server does this (the authors' statement; in the dashboard's preview mode
the routes answer 404),
and nothing in the engine registers a key.

### The envelope

Written to `envelope.json` when the run ends, beside `result.json`: the
`ResultEnvelope` of `envelope.ts`, as indented JSON with a line break at the
end. It holds, and its signature covers (`signedEnvelopeText`):

| Field | What it is |
|---|---|
| `envelopeVersion` | `1` |
| `runId`, `workspaceId`, `projectId` | Those of the authorised request |
| `snapshots` | Each criteria snapshot of the run: `id` and `sha256`, sorted by id |
| `bindingSets` | Each signed set the run was authorised with: `snapshotId` and `bindingsSha256`, sorted. The same sets `approvedChecks.sets` states, where the result carries that block. Empty for a run that was given none |
| `resultSha256` | The SHA-256 of `result.json`, byte for byte |
| `evidence` | Each picture that travels: `reference` (the `id` of its entry in the result's `evidence`) and the `sha256` of its bytes, sorted by reference |
| `signature` | Ed25519, in base64url, by the run's key |

- **The bytes signed are the file's.** The run writes `result.json`, reads
  the bytes back, holds them to what it meant to write, and signs those. The
  same result written with other spacing is another result.
- **An errored result is signed like any other.**
- **All three, or none.** `remote-run.json`, `result.json` and
  `envelope.json` are each written under another name and then given their
  own, the envelope last. If any cannot be written, or the result cannot be
  signed, none of the three is left, and the command says so in fixed words.
  `run-key.pub` stays: it holds a public key and says nothing of the run.
- Neither `run-key.pub` nor `envelope.json` is written through a link at
  its temporary name: that name is cleared and the file is made new there.
  (`result.json` and `remote-run.json` are written as they were before.)
- Before it writes the envelope the run checks it as a server's backend
  would, with the key as written to `run-key.pub`. One that does not stand
  is not written.

### Which pictures travel

The engine decides, and signs exactly that list. A picture travels if the
result names it, its path is one `filesThatMayLeave` allows
(`scenarios/<id>/step-N.png` or `.jpg`), and when the envelope is made it is
a plain file inside the run's output directory, reached through no link,
not empty, at most 500,000 bytes, and within 3,600,000 bytes for all
pictures together (taken in the result's sequence), 2,000 at most.

A picture the result names that is not such a file (missing, a link, under
a linked directory, too large) **is left out of the envelope**. It is not
signed as if it were there, nothing outside the output directory is read,
and the result is signed all the same. The result still names it; a reader
tells which pictures were signed by the envelope's `evidence` list, and
`filesThatMayLeave(result, { signed: envelope })` lists only those ("What
stays on the machine"). An id
the result gives to two entries travels under neither. The hash is of the
bytes on disk when the envelope is made, so a picture changed after that no
longer matches.

## Whose words are in it

A plan and its steps are not the engine's own in a remote run, and what a
page or a request answers is the target's. None of that is repeated here as
if the engine said it:

- the title is "Run against" and the target; the plan's summary of the
  feature is not used;
- a requirement's `text` is the approved quote; its `reason`, the verdict's
  `reason` and a step's `note` are written by the engine from the comparisons
  made, not copied from what a scenario or a step printed;
- a step's `action` is one of the steps an executor can take, or "unknown
  step";
- a step's `target` names an endpoint by an id from the operator's trusted
  list, or says `Endpoint not recorded`; or gives an element by the kind of
  locator that found it and, for a known role, the role. No path is given,
  and the words a locator looks for are text of the page and are not given;
- a step's `note` says "match" or "mismatch", with the two values only when
  each is a plain number or amount.

What does remain of other hands, and is marked as such by where it stands:

- `expected` and `observed` hold a compared value only when it is a plain
  number or amount. An observed value is what the application showed in the
  element read;
- a requirement's `text` is a quote the recording chose, and is shown only
  because the very same characters stand in an approved snapshot, in the
  same case and with the same spaces, and it is no longer than 600
  characters;
- which entries there are, and their numbers, follow from what the page
  did, and a page that set out to could choose them. No field holds text of
  the page's, but the numbers add up: each entry has a status (0, or 400 to
  599), a kind of request from a list of 13, an endpoint from the list, a
  count up to 100 and the step it belongs to, and there are up to 12 entries
  of each sort a step and 60 a scenario. That is room for some hundreds of
  bytes a scenario, enough to spell out a short secret in statuses and
  counts. A review did so with a 40-character key before the limits were
  lowered to these. It is a reason, with the pictures, not to run this
  against a page that may be working against the run;
- ids of requirements and of the steps and comparisons tied to them are the
  recording's, checked to be plain names when the recording is read;
- ids of requirements, scenarios and comparisons are the recording's, checked
  to be plain names.

The fuller account (what each step printed, why each scenario ended) is in
`remote-run.json` and each scenario's own record, which are not cleaned and
stay on the machine. A remote run records no browser trace.

## Observed and verified

Two different facts are kept apart:

- **Observed**: what a comparison that was made showed. "This element showed
  160" is an observation.
- **Verified**: that an approved requirement holds. That needs the expected
  value and the element read to be the ones the approved text means.

While `verdictsTrusted` is `false`:

- `verdict` is never `passed`. Where every planned scenario ran and every
  comparison matched, `verdict` is `unverified` and `verdictBasis.observed` is
  `passed`.
- No requirement has the status `verified`. Where its comparisons all
  matched, `status` is `unverified`, `observedStatus` is `verified`, and the
  reason begins "Observed, not verified."
- A mismatch (`failed`) and a blocked run are reported as they are. So would
  an application error (`errored`) be; a remote run does not yet produce that
  verdict from its scenarios, which the pull-request path arrives at by
  running a scenario twice. A remote run is `errored` in one case: its
  approved checks could not be carried out or counted (above).

A reader must not show a result with `verdictsTrusted: false` as "Passed" or
"Ready for release", whatever else the file holds. Showing `verdict` as it is
already satisfies this.

## The run-level verdict

A run that ended in error over its approved checks is `errored`, before
anything else: what its comparisons showed, a mismatch included, is in
`verdictBasis.observed`. Otherwise the approved checks never raise or lower
the verdict, and for the comparisons the first match wins: `failed`,
`errored`, `blocked`, `unverified`, `passed`.

`passed` needs all of: the very scenarios planned ran, each once, and made
every comparison planned; none is blocked in the plan and none was dropped
to stay within the limit; the run did not end early; no conflict about the
approved requirements is open and no earlier rule was taken as replaced
without its owner saying so; there is at least one approved requirement;
every approved requirement, and every example its text states, was compared
and matched; and `verdictsTrusted` is exactly `true`.
Anything short of that is `unverified`. Unknown, incomplete or unsupported
evidence never becomes a pass.

## What the browser showed and said

A remote run collects, for every scenario:

- **a picture after each step**, where one could be kept, of the window as a
  person would see it, and the time the step began and took;
- **console errors** and uncaught exceptions;
- **failed requests** to the application.

**This is evidence of what happened in the browser, and nothing more.** No
verdict, requirement status or count is derived from it, here or by a reader:
a page that loaded, a picture that looks right and a quiet console do not
establish that a requirement holds, and a noisy console does not fail one.
A test asserts that adding console errors and failed requests changes neither
verdict, requirements, coverage nor execution status.

`telemetry.console` and `telemetry.network` are `collected` when every
scenario that ran listened. An empty list beside `collected` means the run
listened and heard no error. That is a fact about the console, not about the
application being right.

### No free text and no address leaves the machine

A console message, an exception's words, the words of a locator, a value
read from a page and the address of a request are written or chosen by the
application under test, in no known form. Earlier versions of this work
cleaned them by rules: first free text, and then, when free text was no
longer kept, paths alone. Thirteen independent reviews each found something
that the rules of the review before had let through: a credential after a
sign the rules did not know, a secret put together again by the cleaning
itself, a value after a credential's name written in a way the list of names
did not hold, a known secret cut short at a `#`. Text and addresses of that
kind cannot be made safe by rules about what a secret looks like. So they
are **not kept in any form, and there is no fallback that keeps them**: no
raw address, host, query, fragment, path segment or message.

What is kept has a form that is checked, by the collector and again when the
result is built. A value that does not fit is left out or said not to be
recorded; nothing guesses.

| Kept | Form | Never kept |
|---|---|---|
| A console error or uncaught exception | Its kind, its step, a count, and an endpoint name (see below) | What it said; where it came from; its trace |
| A failed request | Its step, the status (0, or 400 to 599), the browser's kind of request from a fixed list, whether it was answered, a count, and an endpoint name | The address or any part of it; the method; headers, bodies; the browser's reason |
| A step | An action from a known list; an endpoint name, or the kind of locator and a known role | A path; a locator's words; what was typed, sent or answered; what the step printed |
| A compared value | Itself, if it is a plain number or amount of at most 24 characters and 12 digits | Any value with words in it: `not shown` |
| A picture after a step | PNG or JPEG named `step-N`, secret fields covered | See below |

**An endpoint is named only from a trusted list.** The operator of a run may
list routes of the application in the target manifest, as `evidenceRoutes`:
each an `id` (a short name in small letters, digits and `-`) and a `path`
(a static path of plain names: no query, no pattern, nothing to fill in). A
request or a console error's file is named by a route's `id` only when it
is a web address on the application's own origin whose path, as the browser
gives it, is exactly that route's `path`. (A browser tidies an address
before it asks: `/api/x/../points` is asked for as `/api/points`, and is
named so.) A recorded step is named only when the path it gives is, as
written and before any `?` or `#`, character for character a route's
`path`; nothing is resolved or tidied first. A page can choose which listed
file its own error is placed in (it can name its scripts), which is a
choice among the ids on the list and nothing more. In every other case, and when there is
no list, the entry says `Endpoint not recorded`. Nothing of the address is
used for anything else. An uncaught error never names an endpoint: where it
came from would have to be read from its trace, which is the page's own
text.

The list is not the page's and not the recording's: it is read from the
target manifest the operator names, and nothing a recording or a page does
reaches it. It is used for naming and nothing else: it opens no address,
changes no requirement and no verdict. An entry whose id or path is not in
the form above is left out (a manifest whose list is not a list of such
pairs at all is refused whole), at most 50 are read, and the result is built
with the same check, so only an id on the list can stand where an endpoint
is named.

Limits:

| | Limit |
|---|---|
| One picture | 400 kB; a larger one is redrawn as JPEG, and left out if still too large |
| All pictures of a scenario | 3 MB |
| Console entries, and network entries, per scenario | 60, and 12 from any one step |
| A count | 100, which then means 100 or more |

Errors of one kind and requests of one status, kind and endpoint in a step
are one entry with a count. What a limit left out is counted in
`evidenceLimits.leftOut`, and so is a picture that could not be taken.
Nothing a page says or asks for can stop the run: an entry that cannot be
taken in is counted and left out.

### Pictures

- A picture is of the window as a person would see it. Password, card and
  one-time-code fields (by type, or by what `autocomplete` says) in the page
  and in its frames, and every field the executor typed a secret into, are
  covered with a flat colour. The covering is drawn onto the picture in a
  page of the engine's own, apart from the application's. Nothing is laid
  over the application's page and nothing in it is changed. A test runs a
  page that counts every change to its own document, and it counts none.
- A field the executor typed a secret into is held by its element, not by
  the way it was found, so it stays covered when its label changes. It is
  let go only when the browser itself has reported that the page loaded a
  new document since; that is the browser's word, not the page's. In the
  same document, any failure to ask the element where it is means no
  picture, whatever caused it.
- A text field (`input`, `textarea`) or text marked editable found holding
  the very value the executor typed is covered too, in the page and in its frames: an application may
  answer a form with what was sent, a browser may put a value back when it
  goes back, and a page may draw its form anew. What each field holds is
  read out and compared in the engine; **the secret is never handed to a
  page or a frame to look for.** Each field is read whole, never in part. Once a secret has been typed,
  with more than
  5,000 fields in a document, more than 2,000,000 characters in them, a
  typed secret longer than 4,000 characters, or more than 50 different
  secrets, no picture is kept.
- While the browser is changing one view into another (a view transition)
  it may still draw the view before, with a field in it that no document
  holds any more. Once a secret has been typed, no picture is kept while
  such a change is under way in the page or in any of its frames. Whether
  one is under way is asked of the page and of each frame, like where
  their fields are.
- That second check finds a value only where a page lets it be read and
  only as it was typed. It does not find a secret shown as plain text, one
  the page has changed (cut, spaced out, encoded, in capitals), one in a
  closed component, or one behind a field the page has made to answer
  falsely. A page that set out to could also carry a field into a new
  document and change what it holds. These are the same limit as above:
  covering is not safe against a hostile page, and anything a page shows as
  text is in the picture.
- **Every field the page reports a place for is covered, or no picture is
  kept.** A place that is not four finite numbers counts as no answer. More
  than 2,000 such fields, more than 40 frames, or any stage taking over four
  seconds, and no picture is kept. Several stages can each take that long,
  so a stalling page can hold a step for some twenty seconds.
- No picture is kept of a page that is not the application under test, as
  far as the step's own check shows: the check is made just before the
  picture is taken, not at the same instant.

**Residual risk: page-controlled field geometry.** Where a field is, is
asked of the page itself, in the page's own script world. A page can see
that it was asked, and a page that answers with a false but well-formed
place leaves its own secret field uncovered in a picture that is kept.
Covering protects against an ordinary application showing a password field.
**It is not safe against a hostile page** and must not be described as such.
Also not covered in a picture: anything a page shows as text; a secret in a
field of another kind (a password switched to plain text by a "show" button,
a text area); a field inside a closed component.

### What stays on the machine

`filesThatMayLeave(result)` lists the only files of a run's directory that
may be uploaded, stored elsewhere or shown: `result.json` and the `step-N`
pictures it names. Anything that carries a run's output off the machine must
take its list from there and nowhere else.

For a run that signed its result, the caller hands over the envelope:
`filesThatMayLeave(result, { signed: envelope })`. `envelope` is the object
parsed from the text of `envelope.json`, never the file's text itself. The
list is then `result.json`, **only the pictures the envelope names** in its
`evidence` (each by the `id` the result gives it), `envelope.json` and
`run-key.pub`. A picture the result names and the envelope does not was not
signed, and is not listed: a server refuses a signed result that arrives
with a picture that was not signed. The last two files must leave for a
server to check the signature. They hold hashes, the run's ids and a public
key, and no text of a page. The function reads which pictures the envelope
names and checks nothing of it: the caller checks the envelope against the
result first.

Without `signed` (the key absent, or `undefined`) the list is what it was.
With a `signed` that is no envelope (`null`, as after a parse that failed;
the file's text; `true`; an object with no `evidence` list) the function
throws `SignedStatementNotRead`, in fixed words, and gives no list: a caller
that believes it is sending a signed result is never handed the list of an
unsigned one. A caller treats a list that does not include `envelope.json`
as "not signed", and sends nothing as signed from it. A piece of the
envelope with no `reference`, or a result entry whose `id` is not text,
names no picture.

- **A remote run records no browser trace and takes no picture at a
  comparison.** Both would hold what the page showed with nothing covered,
  so they are not written at all. A test checks that a run's directory has
  no `trace.zip` and no `check-….png`.
- Each scenario's own record and report (`scenarios/<id>/result.json`,
  `report.md`) hold what steps printed and what pages said, uncleaned. They
  are the run's working record, are not in the list, and stay on the
  machine.
- Hosted execution stays blocked until the retention of that working record
  and access to it are controlled (KAN-16).

A request the run itself stopped (to any other origin) is not listed as a
failure of the application.

Real customer data and real credentials stay out of these runs for now.

The pull-request path collects none of this and is unchanged: it records its
trace and its comparison pictures as before, and uses its own `redact`.

## What is not in it yet

Marked `not collected` in `telemetry`, and absent rather than empty-as-clean:
a screen recording, analytics events and Core Web Vitals. Browser and device
profiles other than the one used are not listed. The picture files are named
in `evidence` by their path in the output; carrying them to a control plane
is a separate step. Each is an added field when it comes, not a new format.

## The pull-request path

Unchanged. Its run report and each scenario's `result.json` keep their
fields; a test pins the scenario result's field names.
