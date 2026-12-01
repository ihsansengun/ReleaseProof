# Design: the result envelope, the server's half

Status: **design, with all six of its stages merged, the local end-to-end
script of D4 among them (dashboard pull request 33, commit d4ab7d0), for a
local database only. The end-to-end review of the whole (stage 8 of
TRUSTED-BINDING.md) was made on 1 December 2026; what the dashboard changed
after it is under "What was settled in building".** In the engine: stage
E1 (the envelope in a module of its own, the signature check by name, the kit
and its vectors; pull request 91, commit 3c85a53) and stage E2 (`run-remote`
makes the run's key and signs, behind a switch that is off by default; pull
request 92, commit c66a752). In the dashboard: D1 (pull request 30, commit
6b48bba), D3 (pull request 31, commit e5727bb), and D2 with D4 (pull request
32, commit d8eb57d). See "Stages of implementation", and "What was settled in
building" for where the building differs from the words below. Trusted
verdicts stay disabled. Nothing here is applied to a hosted database,
deployed, or given a production credential (the authors' statement; see
MISSION, "Open for the owner"). The design was reviewed
independently twice, and its text is the revision after the second review,
with the record of what was built added on 1 December 2026, and brought up
to the dashboard's pull request 37 (commit e27d97b) the same day.

This note is stage 7 of [TRUSTED-BINDING.md](TRUSTED-BINDING.md) ("Result
authenticity" and "Stages"). The engine's half exists
(`packages/agent/src/remote/envelope.ts`) and, since stage E2, is used by a
run only when it is told to sign its result. This note designs the rest:
a worker's credential, registration of the run's key, verification by a named
server component, and the one path that may record that an envelope was
checked. "Dashboard" below means the repository `releaseproof-dashboard`.

## Purpose and the owner's decision

The owner decided, on 1 December 2026:

> "Use the dashboard backend/control plane as the authoritative server
> component. I approve implementing worker authentication and run-bound
> signing-key registration. The worker must authenticate to the server using a
> securely issued, short-lived, narrowly scoped identity. The server must
> verify the worker's authority, the run and signing-key association, and the
> signed result. Reject invalid signatures, unexpected keys, wrong-run results,
> expired authorisation and replay attempts. A worker must not be able to
> register an arbitrary key and declare itself trusted without authenticating.
> Implement and test locally first. Do not create production credentials,
> deploy or incur hosting costs without separate approval."

Standing rules that bind this design:

- "Trusted Passed verdicts remain disabled. Stage 9 activation requires my
  explicit approval."
- No hosted database migration is applied without separate approval.
- "Do not require a service-role key."
- "Never log passwords, session tokens or request bodies."
- "If the engine cannot safely produce its result, the control plane should
  still record that the run ended in error."
- The owner wants a working prototype, not more infrastructure than the
  decision needs. Several parts of the first draft were cut for that reason.

## What exists today

This section says what stood before the stages of this note were built.

Engine (`packages/agent/src/remote/envelope.ts`; what signs is beside it in
`envelope-signing.ts`. Until stage E1 both stood in `approved-verdict.ts`):

- `ResultEnvelope` and `signedEnvelopeText`: run, workspace and project ids,
  snapshots, binding sets, the hash of the result's bytes, evidence hashes
  and an Ed25519 signature, under the domain line
  `releaseproof-result-envelope-v1`. No time and no nonce.
- `signResultEnvelope`, `envelopeProblems`, `ENVELOPE_REFUSALS` (nine fixed
  sentences). Stored evidence must be exactly the signed evidence.
- No run calls any of it unless it is told to sign its result (stage E2,
  `--sign-result`): then `run-key.ts` makes the key and signs. Outside that
  and its tests it is used in two places: the `shop-approved` demonstration
  calls `signResultEnvelope` and `envelopeProblems`, and the envelope kit
  hands part of it on. `run.ts` writes `result.json` as
  `JSON.stringify(result, null, 2)` and a line break; a run that is not told
  to sign makes no key and writes no envelope.
- Since stage E1 the module imports the schema library and `node:crypto` and
  nothing else. (Before, it stood in a module that imports `check.ts`, which
  imports the browser library, and could not be carried into another
  repository.)
- A result states `runId`, `workspaceId`, `projectId`, `target.baseUrl` and
  `snapshots`, copied from the run's request (`result.ts`, `request.ts`).

Dashboard database (`supabase/migrations`):

- `runs`: `adapter` is `stub`, `remote` or `repository`; `status` is `queued`,
  `running`, `finished`, `cancelled` or `failed`. A run names an environment,
  not a project, not a criteria revision and not an origin. `max_minutes` is
  only held above zero. No role but the owner of the tables may insert a run.
  Only the seed does.
- `private.run_ingest_tokens`, `public.issue_run_ingest_token` (callable by
  `run_dispatcher` and by its owner `ingestion`; once per queued run, one
  minute to 24 hours) and `public.ingest_run_result(run, token, jsonb)`
  (callable by `anon` and `authenticated`; runs as `ingestion`). Latest
  definition: `20261202000100_result_format_2.sql`.
- The result arrives as `jsonb`. `result_sha256` is the hash of the database's
  own rendering of it, not of the bytes the engine wrote.
- Trust: `run_results_not_trusted_yet` refuses `verdictsTrusted: true` on every
  row (`20261122000100`). Format 2 must say `trusted: false` in both places.
- Refusals: `public.run_ingest_rejections`, a fixed reason, at most 100 a run,
  never the token or the result. No screen lists them (none found in `src`).
- Bindings and their approvals (`20261201000200`). A binding's snapshot id is
  the criteria revision's id. In that file's words, "no run reads these
  tables, nothing here signs anything".
- The only thing that sets `failed` or `running` is the seed, as `postgres`.

Dashboard code:

- There is no `src/app/api` and no route handler for a worker. The backend
  holds one key, the publishable one, and says so as a rule
  (`src/lib/supabase/config.ts`).
- **Nothing dispatches a run.** `src/lib/execution` builds the stub adapter or
  throws "Not implemented yet." Nothing issues a binding statement, signs a
  set, or stores a set hash for a run.
- `worker/` holds the run-machine image, the egress proxy and a Fly validation
  script. The image does not contain the engine. Nothing there submits a
  result.
- The one submitter is `scripts/ingest-local-run.mjs`, local stack only. It
  **rewrites the result** before sending, putting each picture into its
  evidence entry. That cannot be squared with a signed byte hash.
- `docs/plans/KAN-16-remote-adapter.md` has the engine inside the machine and
  an outside process that uploads.

So a worker here is two things: the **engine in the run machine**, beside the
page under test, and the **worker's control process** outside it.

## Threat model

Who can do what today, and after this stage.

| Who | Today | After this stage |
|---|---|---|
| Owner with the publishable key and a session | Reads their workspace. Cannot issue a token or write a result. Can write an approval through the data interface without the dashboard | The same. The worker functions are in a schema the data interface does not serve, and are granted to no role a key can become |
| Member of another workspace | Reads nothing of this one (row-level security) | The same |
| Holder of a run's token who is not the worker | Submits any untrusted result first; the real one is then refused as a conflict | An envelope run has no token. See the next row |
| Holder of a run's worker credential | Does not exist | Before the worker claims: registers a key of their own and submits a result that checks out. After the worker claims: can end the run in error, which destroys one real result, and nothing else |
| The page under test, having taken over the engine | Makes the engine write any untrusted result | Holds the run's private key and signs what it likes. Never holds the credential. Can name evidence ids of another run (see "Evidence"). Residual risk 7 of TRUSTED-BINDING stands |
| Holder of `run_dispatcher` | Issues a token for any queued run in any workspace and writes its result | Dispatches any queued run in any workspace with sets of their choosing (as built since the dashboard's pull request 35: with any approvals of that workspace that stand, and a hash of their choosing for each set), takes the credential, registers a key and records a result that reads "Signature checked". **Total for where a result came from, and across workspaces** |
| The backend, compromised | Has the publishable key only | Sees every credential in transit. Can record "signature checked" for every run that submits while it is compromised, and end any such run in error. It can also register a key of its own for a run whose credential it sees, before the run's key is registered (the first key stands), and sign what it likes with it. Once the backend is sound again, the page's own check shows as not checking out only a row that was recorded without a signature that verifies. A row signed with a key the backend registered itself verifies for good, and the page shows it as checked. While it is compromised, nothing it shows can be relied on |
| Holder of the gateway's database password alone | Does not exist | A connection, and refusal rows against a run id they know, up to the cap. Nothing else. See "What a leak gives" |
| Someone who reads logs | Finds no token in what the dashboard writes. **PostgreSQL may log it**: see "Logs" | The same, for the credential and the result's bytes |
| Someone who reads the database | Finds token hashes only | Finds credential hashes and public keys only. Nothing that signs |

## The design

### The worker's credential

- **Issued at dispatch**, by `worker_api.dispatch_run(run, expected)`, callable
  by `run_dispatcher` only, in the transaction that stores what the run was
  dispatched with. Returned once, as the function's result. Only its SHA-256
  is stored. The dispatcher must not log it.
- **Form**: `rpw_` and 244 random bits, made as the token is made today.
- **Scope**: one run, three uses, each once: register one key, submit one
  result, or report that the run ended in error.
- **Lifetime, fixed at dispatch and by the database's clock**:
  `claim_by = dispatched_at + 5 minutes`;
  `expires_at = dispatched_at + least(max_minutes + 20 minutes, 24 hours)`.
  The caller cannot choose either. After `claim_by` no key can be registered.
  A credential with no key is then good for one thing until `expires_at`: an
  error report. A run with a huge `max_minutes` still gets 24 hours.
- **Where it lives**: in the worker's control process only. It never enters
  the run machine, the engine's request file or a log.
- **The token**: an envelope run has no ingestion token. `dispatch_run`
  refuses a run that has one, and `issue_run_ingest_token` refuses a run that
  was dispatched; both lock the run's row. So `ingest_run_result` answers
  `invalid_token` for an envelope run without being changed. Stub runs and the
  seed keep the token.

Stated plainly: this is a bearer secret for one run, not an identity a worker
holds before the run. Whoever receives the dispatch receives it. It is
"securely issued" only as far as the dispatch channel is private, and no
dispatch channel exists yet.

### Key registration (the claim)

1. The engine makes an Ed25519 key pair when the run starts, before it opens
   a browser. It writes the public half to `run-key.pub` (32 bytes,
   base64url). The private half stays in the engine's memory.
2. The control process sends the credential and the public key to
   `POST /api/worker/runs/{runId}/key`.
3. `worker_api.register_run_key` checks the credential, the claim limit and
   that the run is `queued`, stores the key and the time on the credential's
   own row, and sets the run to `running`.

Rules, all in SQL: one key a run (it is a column of the run's one credential
row); the first registration stands; the same key again answers
`already_registered`; another key is refused as `key_already_registered`; a
key registered for any other run is refused as `key_reused` (unique). A result
for a run with no key is refused as `no_key_registered`, so registration
always comes first.

What each side checks of a key:

- **The database checks its form**, and that is all it can check: the text is
  the one spelling of 32 bytes in base64url (43 characters, no padding, no
  spare bits set). Anything else is `invalid_key`. It cannot tell whether the
  32 bytes are a point of the curve.
- **The backend checks its point, when the key is offered.** The key route
  asks the kit (`isRunPublicKeyText`) before
  it registers a key, and on a no it registers nothing: the refusal is
  `invalid_key`. As built (D4), the key route writes that refusal down by
  calling `register_run_key` with a null key: the database then checks the
  credential, registers nothing, and answers `invalid_key`. A
  worker cannot register an arbitrary 32 bytes as its key. The kit refuses a
  key when its y is written a second way (not below the
  field's prime), when the bytes are no point of the curve, and when the
  point is one of the eight of small order (in each of the fourteen ways 32
  bytes can be read as one). Under a key of small order anyone could write a
  signature that verifies; for the neutral point one fixed signature verifies
  every message. (Under bytes that are no point nothing verifies, and a y
  written a second way is refused so that one text is one key.)
- **The second line is at submission.** `checkEnvelopeSignatureWithKeyText`
  refuses the same keys, as the engine's `key` refusal. Were such a key in a
  row all the same (the database, which checks form only, would hold it), no
  envelope stands under it: the backend finds `malformed`, the result is
  refused, and the page's check of a row says the same.
- `key_reused` is uniqueness of the key's text. For every key the backend
  lets through, one text is one key: one spelling of the bytes, one way of
  writing the point. So for those keys uniqueness of text is uniqueness of
  key. (Two texts can be one point only where the backend refuses both.)

What is signed is exactly `signedEnvelopeText`, unchanged: the bytes of
`result.json` as written, and each piece of evidence that travels. The
binding sets are those the run was authorised with. When this was written
that was none, and the format allows an empty list. (Since the engine's
pull requests 89 and 92 a run that is handed signed sets and told to sign
names them.)

### Submission

`POST /api/worker/runs/{runId}/result`, credential in the `Authorization`
header. The handler refuses a request with no credential of the right form,
or with a `Content-Length` over 6 MiB, before it reads the body. The body:

- `envelope`: the envelope as the engine wrote it;
- `publicKey`: the run's public key, as registered;
- `result`: the bytes of `result.json`, in base64, untouched;
- `evidence`: a list of `{ reference, bytes }`, bytes in base64.

The result is never edited on the way. Evidence travels beside it. The
gateway's connections are few and capped. Limiting how often a caller may try
is a matter for hosting and is not designed here.

### Verification: the backend checks one thing, the database the rest

**The backend** (`node:crypto` and the engine's own code, carried as a kit)
checks shape, key and signature only:

1. The envelope parses as `ResultEnvelope`. If not: `malformed`.
2. `publicKey` is an Ed25519 public key: the one spelling of 32 bytes, which
   are a point of the curve written the one way, and not a point of small
   order (see "Key registration"). If not (the engine's `key` refusal):
   `malformed`.
3. The signature verifies over `signedEnvelopeText` with `publicKey`. If not:
   `signature`.

It then calls `worker_api.submit_signed_result` every time, with what it
found. It passes the envelope written out again from the parsed value, never
the request's own text, so the two readers cannot differ.

**The database** does every other check, and must: nothing the backend says
about the run is believed.

```
worker_api.submit_signed_result(
  p_run_id uuid, p_credential text,
  p_envelope jsonb,            -- null when the backend found it malformed
  p_result bytea,              -- the bytes as submitted
  p_evidence_references text[], p_evidence_bytes bytea[],
  p_verified_with_key text,    -- the key the backend verified with
  p_backend_found text         -- 'stands', 'malformed' or 'signature'
) returns jsonb
```

Inside, in this order. It is the order `ingest_run_result` has today:

1. Lock the credential's row, then the run's row, `for update`. Every worker
   function locks in that order, so a result, an error report and a second
   submission wait for one another.
2. The credential's hash. Otherwise `invalid_credential`.
3. A result exists for the run: if `sha256(p_result)` is its
   `result_bytes_sha256`, answer `already_accepted`; otherwise
   `result_conflict`. A used credential gets these answers and no other.
4. The credential is not used and not expired. A key is registered. The run
   is `running`.
5. `p_backend_found` is `stands`, or the refusal is `envelope_malformed` or
   `envelope_signature` as the backend found. Any other value, a null, or
   `stands` with a null envelope is refused as `envelope_malformed`. Nothing
   but the exact word `stands` goes on.
6. `p_verified_with_key` is the registered key. Otherwise `unexpected_key`.
7. The envelope's ids, compared as they are written, are the run, its
   workspace and the project stored at dispatch, each as the text of the
   stored id, which a database holds in lower case. This is the engine's
   rule. An envelope whose ids are written in upper case is an envelope (the
   schema allows either case) and is refused here as `envelope_run`: it is
   not this run's. Its snapshots and sets are those stored at dispatch.
8. `sha256(p_result)`, by the built-in function, is the envelope's
   `resultSha256`.
9. The stored result is derived here and nowhere else:
   `convert_from(p_result, 'UTF8')::jsonb`. The backend never passes a parsed
   result.
10. The result names this run, this workspace and this project. Its
    `snapshots` have the ids and hashes dispatched. The origin of its
    `target.baseUrl` is the origin stored at dispatch. Then every rule
    `ingest_run_result` applies today, and the table's constraints on trust.
11. If the run was dispatched with sets, the result is format 2 and its
    `approvedChecks.sets` are the stored sets: snapshot id and hash,
    `bindingsSha256`, format version and count. If with none, it carries none.
    As built since the dashboard's pull request 35, a step 11b follows: the
    checks the result lists are the checks stored at dispatch
    (`run_dispatches.binding_checks`), the whole list, each by its snapshot,
    its name, its hash and its binding format, each once and none besides.
    Otherwise `checks_differ`. No outcome is held to anything: what a check
    came to is the result's own statement.
12. Evidence, as under "Evidence" below.

Anything that cannot be read is a refusal, not an error: bad UTF-8, a
`\u0000`, a cast that fails and a row the table refuses are caught and
recorded as `invalid_result`; a second row for the run as `result_conflict`.

The database takes one thing on the backend's word: that the Ed25519
signature verifies with the registered key. It cannot check that itself.

### Evidence

- Every reference in the envelope is the `id` of an entry in the result's
  `evidence` list. Label and media type are read from that entry, which is
  signed with the result. The two lists hold the same references, once each.
- The database hashes each `bytea` and compares it with the envelope's value,
  and stores `encode(bytes, 'base64')` of the bytes it hashed.
- An entry of the result whose bytes do not travel is stored without a body.
- Arrays of unequal length, a reference twice, or a result entry that has
  both a `body` of its own and travelling bytes: `envelope_evidence`.
- The engine decides which evidence travels and signs that list. The control
  process maps each reference to a file with the checks
  `scripts/ingest-local-run.mjs` makes today: the real path is inside the
  run's directory, it is a plain file, and it is within the size limit. The
  list comes from an engine that may have been taken over.
- **Known residual, inherited from the token path.** `evidence.id` is a
  primary key across all runs, and the engine derives an id from the run id,
  the step and the kind (`evidenceIdOf`). A result for run A that
  names ids of run B makes B's real result fail later. It needs B's run id
  and nothing else of B, and it costs one run. It is not confined to one
  workspace: the key is across all runs, and the end-to-end review of 1
  December 2026 showed the collision between runs of two workspaces (an
  earlier text of this note said "in practice the same workspace", which
  was wrong). The fix is a key on (`run_id`, `id`), which changes an
  existing table's primary key. **A known defect, open:** it is not fixed
  on the dashboard's main branch at pull request 37 (commit e27d97b), where
  a named test records the collision as it is.

### Recording

One insert into `run_results`, with the envelope columns set, the evidence
rows, the run set to `finished` and the credential marked used, in one
transaction. The row keeps the envelope with its signature, the public key
and the hash of the result's bytes.

**The page checks the signature again each time it shows the row**, with the
same carried code and no secret. It writes "Signature checked" only if the
stored signature verifies with the stored key. A row recorded without a
signature that verifies (by a stolen password, or by a backend that was
compromised and reported a signature as checked when it was not) then does
not display as checked. That is all the re-check exposes. A backend that,
while it was compromised, registered a key of its own for a run (before the
run's key was registered) and signed with it leaves a row whose signature verifies for good: the page shows it as
checked, and nothing in the re-check tells it from a worker's row. So
`envelope_checked_at` is not the one thing a later stage would rest on, and
the page's re-check cannot be that thing either.

- The kit uses `node:crypto` and is imported only from server code
  (`import "server-only"`, the Node runtime, never a client component).
- The check runs on the run's own page only. Lists of runs do not select
  `envelope`, which can hold 2,000 evidence entries.
- It verifies the stored `envelope` with `envelope_public_key` of the same
  row. The cost is one Ed25519 verification a view.

What that check can and cannot repeat:

- It repeats the signature over the envelope. On serving a piece of evidence,
  its hash can be compared with the envelope's; that is deferred.
- It **cannot** repeat that the stored result is the signed bytes. The bytes
  are read into `jsonb` and not kept. That link rests on step 9 above and on
  the triggers that make a stored result unchangeable.

### Refusal

Nothing is stored and the credential is not used up. One row goes to
`run_ingest_rejections` with a fixed reason, written by the database
function, whoever found the problem. Never the credential, a key, the
envelope or any part of the result. The worker is answered with the fixed
code only: 401 for a credential (wrong, expired and unknown run look the
same), 409 for a conflict or a closed run, 422 otherwise.

| Reason recorded | When |
|---|---|
| `invalid_credential`, `expired_credential` | Wrong hash; a key offered past `claim_by`; anything past `expires_at`; used |
| `key_already_registered`, `key_reused`, `invalid_key` | See "Key registration"; `invalid_key`: the database's check of a key's form (not the one spelling of 32 bytes in base64url), and the key route's check of its point with the kit (written a second way, no point of the curve, of small order), made before anything is registered. (Such a key in a row all the same is found again when a result is submitted: `envelope_malformed`) |
| `no_key_registered` | A result before any key |
| `envelope_malformed`, `envelope_signature` | As the backend found |
| `unexpected_key` | Verified with a key that is not the run's |
| `envelope_run`, `envelope_snapshots`, `envelope_sets` | Not this run, or not what was dispatched |
| `envelope_result`, `envelope_evidence` | The bytes are not those signed; evidence missing, extra, altered or not named by the result |
| `sets_differ` | The result's `approvedChecks.sets` are not the stored sets |
| `checks_differ` | As built since the dashboard's pull request 35: the checks the result lists are not exactly the checks stored at dispatch (step 11b) |
| `wrong_run`, `invalid_result`, `unsupported_format`, `run_closed`, `result_conflict` | As today; `wrong_run` also for a result of another workspace, project, snapshot or origin |

The cap of 100 refusals a run is shared with the token path. Anyone with the
publishable key and a run id can fill it today, through `ingest_run_result`.
After that a refusal is still answered but no longer recorded.

### Replay

- The same bytes again: `already_accepted`, nothing written. Other bytes,
  however well signed: `result_conflict`. The same result with other spacing
  is other bytes.
- A credential that is used or expired, for a run with no result: refused.
- An envelope of another run names another run, and was signed by a key that
  cannot be registered twice.
- The envelope has no time in it. Freshness comes from the run: one key, one
  result, one credential with an end.

### A run that ended in error

`POST /api/worker/runs/{runId}/ended` with the credential and one reason from
a fixed list: `engine_error`, `time_limit`, `machine_lost`, `result_unsafe`,
`key_refused`. No free text. `worker_api.report_run_ended_in_error` sets the
run to `failed`, writes `public.run_failures` and uses the credential up.

- It is accepted until `expires_at` for a run that is `queued` or `running`,
  with a key or without one, before `claim_by` or after. A worker whose
  machine never started can so report `machine_lost`.
- A report for a run that has a result is refused as `run_closed`.
- A result after a report meets a used credential at step 4 and is refused as
  `expired_credential`, which the worker sees as `invalid_credential` (401).
- As built: the same report again, with the run's credential and the reason
  already recorded, is answered `already_recorded` and writes nothing.

**A worker that says nothing is deferred.** No function sets such a run to
`failed`: it would have no caller and nothing to schedule it. `expires_at` is
kept in `run_dispatches`, and the page says "No result arrived in time" for a
run past it with no result. (That wording is not built. As built, the page
shows nothing new for such a run: it stays queued or running and reads "No
result yet.", and nothing in the page reads `expires_at`, so it cannot tell
a silent worker from one still at work.) What it gives, as designed: the page states a fact it can read,
no verdict is made up, and a late result is refused by the expired credential.
What it does not give: a record. The run stays `queued` or `running` in the
database. **This narrows the owner's rule "the control plane should still
record that the run ended in error" until a dispatcher exists to record it.**
It is put to the owner as open question 6, not decided here.

### What is stored at dispatch, and what that is worth today

`dispatch_run` stores in `public.run_dispatches`: the project, the target
origin, `claim_by`, `expires_at`, each snapshot id and hash, and each set's
`bindingsSha256`, count and format version.

- **Checked by the database**: each snapshot is a criteria revision of the
  run's workspace and project, with that hash, whose approval stands; the
  origin is that of the run's environment at that moment; each set is of a
  listed snapshot. An environment's address changed later changes nothing:
  the stored origin is what a result is held to.
- **Checked at dispatch only**: an approval withdrawn while the run is under
  way still leaves a recorded result. Noted for the review of stage 8.
- **Not checked, and cannot be**: that a `bindingsSha256` is the hash of the
  approved bindings. That hash is the engine's computation. The database
  stores it as the dispatcher declared it.

Nothing in the dashboard issues binding statements. So this stage can hold a
result to the sets *the dispatcher declared*, and refuse one that differs.
It cannot show that the declared sets are what the owner approved. That waits
for a control plane that issues statements, and must store the hashes in the
same transaction. Until a dispatcher exists, the only caller is a local
script and the tests.

**As built since the dashboard's pull request 35** (commit ad172d4; see "What
was settled in building"): each set declared at dispatch also names the
stored approvals it is made of (`approvals`), and the database reads each
check's name and hash from those rows and stores them
(`run_dispatches.binding_checks`). So the checks a result may list are
checks whose approvals stood at dispatch. The set's `bindingsSha256` is
still stored as the dispatcher declared it, and the two paragraphs above
still hold for it. An approval withdrawn after dispatch still leaves a
recorded result; since pull request 37 the page shows such a withdrawal with
its date, and what it should mean for the result is not decided.

### Logs

The dashboard's handlers log the run id and the fixed outcome, and nothing
else. That is not the whole of it. The credential and the result's bytes
reach PostgreSQL as parameters of a statement, and PostgreSQL writes
parameters to its own log under some settings: `log_statement`,
`log_min_duration_statement` and `log_min_duration_sample` (a large
submission is the likely slow statement), `log_parameter_max_length`,
`log_parameter_max_length_on_error`, and the `pgaudit` and `auto_explain`
extensions. The token path has the same exposure today.

- A test in `tests/db` reads those settings on the local stack and fails if
  one would write a parameter, with the one exception below.
- The same list is part of what the owner approves before anything is hosted.

**Known on the local Supabase stack.**

- `auto_explain.log_min_duration = 10s`, with no limit on the length of a
  parameter. A statement that takes longer than ten seconds would be logged
  with its parameters: a credential, a result's bytes. This is on the list
  the owner approves before anything is hosted.
- Roles of the platform that are members of `pg_read_all_data` can read every
  table, the hashes of credentials among them. They read no credential: none
  is stored.

## Where verification happens, and with what credential

PostgreSQL cannot verify Ed25519, with or without `pgcrypto`. The choices:

| Option | What it is | For | Against |
|---|---|---|---|
| (a) A database role for the backend | The backend connects to PostgreSQL as a role that may execute the worker functions and nothing else | Standard grants. No key that passes row-level security. Needs no data interface | One new server-side secret: that role's password. Ends the rule that the dashboard holds one key |
| (b) A short-lived JWT for a custom role | The backend mints it with the project's JWT secret | No direct connection | That secret can mint a `service_role` token. It is the service-role key under another name. Refused |
| (c) The database verifies an HMAC | A per-run secret; `pgcrypto`'s `hmac` over the signed text | No new credential at all; one atomic function | The database must keep the secret in clear, so whoever reads it can forge until the run closes. Nobody without that secret can check a stored result again. Not a signing key, which is what was approved. The engine's half is rewritten |
| (d) Both | Ed25519 in the backend, HMAC in the database | The database gates acceptance by itself | Still needs (a)'s credential to record that the signature was checked. Without it, (d) is (c). A second key in the engine |
| (e) A gateway secret as an argument | The backend passes a secret of its own to functions served by the data interface; the database stores its hash | No login role, no pooled connection | The functions are open to `anon`, and the secret travels in every request to the data interface. Not preferred |
| pgsodium | Ed25519 verified inside the database | No credential, atomic | Not in a plain PostgreSQL (checked on version 16). Whether the local stack's PostgreSQL 17 image carries it is not verified. Reported as being retired by the vendor (not verified). The backend would not be the component |

**Recommendation: (a), with two rules that shrink what the secret is worth.**
It is a recommendation. The decision is the owner's: see open question 1,
which the owner answered on 1 December 2026 with (a), as a narrow database
role.

1. *Two keys.* Every function the role may call also demands the run's worker
   credential.
2. *A record anyone can check again*, which the page does each time.

It fits the decision: the dashboard backend verifies, and no service-role key
is involved. No worker function is served by the data interface at all, so an
owner with the publishable key and a worker with a credential cannot go round
the backend.

**What a leak of the password gives, exactly.** A connection as
`worker_gateway`, which reads no table, and the use of that connection. With
no worker credential: refusal rows against known run ids, up to the cap. With
a live credential: also `envelope_malformed` and `envelope_signature` rows at
will, up to the same cap; and, for a run whose key is registered, a result
recorded with
the envelope columns set and no valid signature, if it passes every check the
database makes itself. That is one run per stolen credential, never
`verdictsTrusted: true` (the constraint stands), and the page does not show
it as checked. A compromised backend is worse than a leaked password: see the
threat model.

**What the owner would approve separately, later:** giving the role a login
and a password on a hosted database; putting that in the backend's hosted
environment; the hosted migration; the database's logging settings; a pooled
connection for the backend, if it is hosted where direct connections are not
kept. None of that is in this stage.

## Database changes

Two migrations, each with an undo in `supabase/undo` that refuses to run while
its tables hold rows. Nothing is applied to a hosted database (the authors'
statement; see MISSION, "Open for the owner").

| Object | What | Who may use it |
|---|---|---|
| Schema `worker_api` | Holds every function below. Not among the schemas the data interface serves (`supabase/config.toml` lists `public` only) | Usage: `run_dispatcher` from the first migration (D1); `worker_gateway` added by the second (D3) |
| Role `worker_gateway` | Made `nologin`, `noinherit`, with no table right, and left so by the migration. A local script gives it `login` and a local password, on the local stack only | The backend |
| Role `envelope_recorder` | `nologin`. Owns `submit_signed_result`. Holds the only right to insert the envelope columns | Nothing logs in as it |
| `public.run_dispatches` | One row a run: project, origin, the two times, snapshots, sets and, since the dashboard's pull request 35, the checks of those sets as read from the approvals named (`binding_checks`). Never changed | Members read |
| `private.run_worker_credentials` | Hash, used time; `public_key` (unique) and `claimed_at`, null until the claim | No one directly |
| `public.run_failures` | One row a run: fixed reason, time. Never changed | Members read |
| `run_results`, new columns | `envelope`, `envelope_public_key`, `result_bytes_sha256`, `envelope_checked_at`, `envelope_checked_by`. All null or all set (a check) | `ingestion`'s insert right is narrowed to the old columns, so `ingest_run_result` cannot set them |
| `run_ingest_rejections.reason` | The check gains the reasons above | As today |
| `worker_api.dispatch_run(run, expected)` | Stores the dispatch, issues the credential | `run_dispatcher` |
| `public.issue_run_ingest_token` | One line more: refuses a dispatched run | As today |
| `worker_api.register_run_key`, `submit_signed_result`, `report_run_ended_in_error` | Each takes the run and the credential first | `worker_gateway` only |

Every `worker_api` function is `security definer` with
`set search_path = pg_catalog, pg_temp`, and writes every name with its
schema. `dispatch_run`, `register_run_key` and `report_run_ended_in_error` are
owned by `ingestion`, which is given the rights on the new tables that they
need and no more. `submit_signed_result` is owned by `envelope_recorder`.
Every new function is revoked from `public`, `anon`, `authenticated` and
`service_role`. Each migration's pull request updates the lists in
`tests/db/security.test.ts`, which already names every function's callers and
owners. `run_results_not_trusted_yet` and
`run_results_approved_checks_not_trusted` are not touched. There is no table
of keys of its own: a member sees a run's key on its result row.

## Engine changes

`signedEnvelopeText`, `signResultEnvelope`, `ResultEnvelope` and
`ENVELOPE_REFUSALS` are used as they are. `envelopeProblems` stays the
engine's statement of every check and is not what the dashboard runs: the
database makes the checks after the signature. So that the SQL and the
engine's second half cannot drift apart, D3 runs the kit's refusal vectors
against the database function. It skips every vector marked
`engineOnly: true`: what the server stored in such a vector is something a
database cannot hold. Every other vector stores from 1 to 40 snapshots and
no set for a snapshot that is not among them. The harness writes the
dispatch rows directly: the snapshot ids of the vectors are not UUIDs, so
they do not go through `dispatch_run`. A vector marked
`problemsWithStandInKey: true` has a key that is no key; its
`expected.problems` was worked out with a stand-in. Of those, the ones marked
`keyRefusedForPoint: true` have the form of a key, so a check of form alone
would hold them; the backend refuses them at registration. A vector marked
`databaseAnswersFirst` names the reason a database gives before it reaches
the engine's list (`unexpected_key`, for an envelope checked with a key that
is not the run's). What must change:

1. **Move the envelope into a module of its own** (`remote/envelope.ts`),
   exported again from `approved-verdict.ts`. No behaviour changes. Reason:
   the module imports the check runner and the browser library.
2. **Give the first half of `envelopeProblems` a name**: shape, key and
   signature, as a function it then calls itself. No behaviour changes.
   Reason: the backend checks exactly that and must not write it again.
3. **An envelope kit**, built and pinned as the approval kit is
   (`packages/agent/scripts/build-approval-kit.mts`), with vectors: a fixed
   key, an envelope, its signed text, and each refusal.
*Items 1 to 3 are written (stage E1), with these differences from the words
above.* The envelope is in `remote/envelope.ts` and is **not** exported again
from `approved-verdict.ts`: the two places that used it (its test and the
`shop-approved` demonstration) name the new module. What signs
(`signResultEnvelope`) is in `remote/envelope-signing.ts`, so that the kit's
built file does not reach for a function that signs. The first half has the
name `checkEnvelopeSignature(envelope, runKey)`; a server, which holds a key
as text, calls `checkEnvelopeSignatureWithKeyText(envelope, publicKey)`. Each
answers `stands`, `malformed` or `signature`, with the engine's fixed sentence
and, unless malformed, the envelope as read. The kit is
`remote/envelope-kit.ts`, built by `scripts/build-envelope-kit.mts` and pinned
in `test/vectors/envelope-kit-v1.sha256`. The vectors are
`test/vectors/envelope-v1.json`, pinned in `envelope-v1.sha256`, signed with
test keys made from sentences written in `test/vectors/envelope-cases.ts`.
There are 116 vectors.
**Ids are compared as they are written**, by the engine and by the database
(step 7 above). The stored ids are in lower case, so an envelope with ids in
upper case is refused as not this run's, and a vector holds that. One other
vector has the *stored* ids in upper case too, where the envelope stands: it
states the engine's rule, a database cannot hold what it stores, and it is
marked `engineOnly: true`. The later database stage (D3) skips vectors
marked `engineOnly`. (An earlier draft of this note had the database compare
ids as lower-case text and listed upper-case ids as accepted. That is
withdrawn: the database follows the engine.)
**A key as text is refused for its point** (`isRunPublicKeyText`, which the
key route asks at registration, and `checkEnvelopeSignatureWithKeyText`; see
"Key registration"). Each vector states whether its key may be registered
(`expected.keyAccepted`). The kit does not hand on `checkEnvelopeSignature`:
a server has only the forms that check the point. `checkEnvelopeSignature`, which takes a key
object, and `envelopeProblems` ask nothing of the point, as before. The
vectors hold each refused way of writing a key, and the forms of an id (which
are the schema library's rule: the kit's built file leaves the library
outside, and was tested with zod 4.6.7), the sequence of the lists by code
unit, and the limits of the lists (40, 40 and 2,000).

4. **`run-remote` makes the key and signs**, behind a switch that is off by
   default: `run-key.pub` at the start, `envelope.json` beside `result.json`
   at the end, over the bytes just written.
5. **The engine decides which evidence travels**, under limits of its own,
   and signs exactly that list.

*Items 4 and 5 are written (stage E2).* The switch is `--sign-result`
(`signResult` of `runRemote`). The key is made and signs in
`remote/run-key.ts`, which alone holds the private half; `run.ts` writes the
files. What a run writes is set out in
[../remote-result-format.md](../remote-result-format.md), "A signed result".
What this note left open, and how it was settled, each time the more
cautious way:

- *The hand-over.* The engine writes `run-key.pub` before it carries anything
  out and waits for nothing: it cannot know whether its key was registered.
  **If registration is refused, the run's work is lost**, and the control
  process reports the run as ended in error (`key_refused`). This note does
  not say how the control process learns that the file is there. `claim_by`
  is five minutes from dispatch, which must cover starting the machine.
- *A picture that cannot be sent* (missing, a link, outside the directory,
  over a limit) is left out of the envelope and the result is signed all the
  same: "an entry of the result whose bytes do not travel is stored without a
  body". The limits are 500,000 bytes a picture, 3,600,000 together and 2,000
  pictures.
- *The sets named* are those the run was authorised with, as "What is signed"
  says. They are the sets `approvedChecks.sets` states in every result but
  one: a run whose approved checks could not be reported at all writes format
  1 with no sets, while its envelope names them. **Such an errored result
  cannot be submitted with an envelope**: step 11 of the database's checks
  refuses it ("format 1 for a run dispatched with sets"). The run is recorded
  only through the control process's error report. No test reaches that case
  through a run.
- *A run that cannot write its key or sign* leaves no result and the command
  exits 2 in fixed words. Reporting that to the server is the control
  process's, and is not built.
- `run-key.pub` holds the key's 43 characters and no line break.
- *A key signs for one run, once*, and a signed run needs an output directory
  that holds no key and no envelope yet. Of the files of such a run, only
  the pictures the envelope names may leave with it.

## Dashboard changes

- `src/lib/envelope/`: the carried kit, held to its pinned hash by a test, and
  a pure function from (envelope, key) to `stands`, `malformed` or
  `signature`. The route and the page both use it.
- `src/lib/worker/gateway.ts` (designed as `src/lib/worker-gateway/`): the one place that opens the gateway connection.
  Its address is a new server-only variable, added to `FORBIDDEN_IN_PREVIEW`
  (`src/lib/data/mode.ts`) in the pull request that adds it. As built: unset,
  the three routes answer 503; in preview they answer 404.
- `src/app/api/worker/runs/[runId]/{key,result,ended}/route.ts`. The
  framework's own guide in `node_modules/next/dist/docs` is read before any of
  this is written.
- `scripts/ingest-local-run.mjs` keeps serving stub runs. A new local script
  dispatches, runs the engine, registers and submits, on the local stack only.
  (Merged: dashboard pull request 33, commit d4ab7d0,
  `scripts/integration-demo/`. Its own README says where it stands in for
  something: it writes the approval rows and the queued run itself,
  dispatches itself, and signs the engine's statements with a stand-in key.)
  The engine gets its ids and snapshots from its request file, as now. The
  credential stays in the script.
- The run's page. **Wording**, in neutral colour, never a tick, never the
  words "verified", "trusted" or "passed":
  - "Signature checked", and under it: "The signature stored with this
    result verifies with the key stored for this run, and names this run. It
    was checked again just now. The database recorded it only after matching
    the key, the run and the approved checks." (the wording as first built.
    The end-to-end review found its last sentence to say more than was held,
    and it was changed: see "The page's wording" under "What was settled in
    building"). A sentence follows that says this is where the result came
    from, not that the result is correct, and not a verdict.
  - "A signature was recorded for this result and does not check out." (the
    stored signature does not verify when the page looks)
  - As built, a result with no envelope (one submitted with the run's token)
    shows nothing new: the page is as it was for such a result.
  - "Ended in error: the engine stopped before it could write a result." (one
    sentence per fixed reason). "This run has no verdict."
  - "No result arrived in time. This run has no verdict." (Not built: the
    page shows nothing new for a worker that says nothing. The run stays
    queued or running and its page reads "No result yet.")

  A run that ended in error is shown today as "not completed"
  (`src/lib/data/progress.ts`). A test holds that the word "Failed" never
  appears for such a run: a missing observation is never a failure. The
  existing "not trusted" wording on the verdict stays exactly as it is.
- **Deferred: a list of refused attempts.** The rows are written and a member
  can read them through row-level security. Nothing depends on a screen.

## What was settled in building

Where the building settled something this note left open, or differs from its
words. Each is also noted at its place above, where the note spoke of it.

- **A key the kit refuses.** The key route records it by calling
  `register_run_key` with a null key. The database then checks the
  credential, registers nothing, and answers `invalid_key`.
- **No gateway address.** The three routes answer 503, not 404. In preview
  they answer 404.
- **Very large and very small numbers.** The worker path refuses a result
  that holds a number of 1e40 or more, or one that is not zero and smaller
  than 1e-40, in either sign. (A database writes a number out in full, so a few bytes
  submitted could be stored as a very long text.) The token path is not
  changed: see "Still open for the owner" below.
- **An error report sent again.** The identical report is answered
  `already_recorded`.
- **Waiting.** A worker function waits at most 5 seconds for a row that
  another holds.
- **A body that is slow to arrive.** The route answers 408, `body_timeout`.
- **The page's wording.** A result with no envelope shows nothing new under
  "Signature checked". The sentence on what the database matched, as first
  built, ended "the key, the run and the approved checks"; the end-to-end
  review showed that to say more than was held. As built at the dashboard's
  pull request 37 it is one of three, by what the page could read:
  - "The database recorded it only after matching the key, the run and,
    where the run was dispatched with sets of checks, their hashes. It did
    not check the individual checks this result lists."
  - "The database recorded it only after matching the key, the run and the
    checks the run was dispatched with: the hash of each set, and each check
    by name and hash. It did not check that any check was carried out, or
    what any check came to." (only where the page itself read the dispatch
    and found the checks listed to be its checks)
  - the first sentence of the first, alone (the result lists checks and the
    page could not show what they were held to).
- **A worker that says nothing.** The wording "No result arrived in time" is
  not built. The page shows nothing new for such a run: it stays queued or
  running and reads "No result yet." Question 6 stays open for the owner.
- **The local end-to-end script.** Merged: dashboard pull request 33, commit
  d4ab7d0 (`scripts/integration-demo/`). It dispatches, runs the engine,
  registers the run's key and submits, on one machine with synthetic data,
  and has cases that must be refused. It is a demonstration with stand-ins,
  named in its README: the script writes the approval rows and the queued
  run, dispatches as `run_dispatcher` itself, and a stand-in key of its own
  signs the engine's statements. It is not the signed-in page, no picture
  travels in it, and by its README it has been run only against a plain
  PostgreSQL with a stand-in for the parts of Supabase the migrations rely
  on. The routes are also tested with a stand-in worker.
- **The gateway's place.** `src/lib/worker/gateway.ts`, not
  `src/lib/worker-gateway/`.

Settled after the end-to-end review of 1 December 2026, in the dashboard, on
a local database only (pull requests 34 to 37). Nothing in it is trusted.

- **A set names its approvals** (pull request 35, commit ad172d4). Each set
  declared to `dispatch_run` carries `approvals`: the ids of the stored
  approvals of checks (`binding_approvals`) it is made of. The database
  reads each check's name and hash from those rows itself, refuses one that
  is not an approval of the run's workspace for that set's snapshot or is
  withdrawn (`private.binding_approval_stands`), and stores the checks in a
  new column, `run_dispatches.binding_checks`. A rule on the table holds
  that the checks stored fit the sets stored. Not checked, because the
  database cannot: that a set's `bindingsSha256` is the hash of the checks
  it names (the dispatcher's word), and that the hash stored with an
  approval is the engine's hash of that check (its writer's word).
- **Step 11b and `checks_differ`** (pull request 35). A result recorded
  with an envelope must list exactly the checks stored at dispatch, each by
  snapshot, name, hash and binding format, each once and none besides.
  Otherwise it is refused as `checks_differ` and nothing is stored. The
  review had a result written by hand, with made-up check names, recorded
  through this path; that one is now refused. Outcomes are held to nothing:
  a result written by hand that names exactly the checks dispatched, with
  outcomes of its writer's choosing, is still recorded. The token path
  (`ingest_run_result`) is unchanged.
- **Sets of binding format 1 are refused at dispatch** (pull request 35). A
  stored approval is always of format 2, so no approval can be named for
  such a set. The migration says this follows from that table and is no
  decision that format 1 may never be dispatched. Put to the owner.
- **The two migrations were changed in place** for the three points above
  (`20261203000100`, `20261203000200`; the first again in pull request 37).
  A database made from the earlier text is made again. The files say they
  were changed before being applied to any hosted database; no hosted
  database was looked at for this note.
- **An errored result may state what its comparisons showed** (pull request
  34, commit 639765f; migration `20261204000100`). The table's rule let a
  verdict differ from what the comparisons showed in one way only, so the
  engine's explicit errored result was refused on both paths unless its
  comparisons showed `errored` too. The rule now also takes a verdict of
  `errored` over any of the five observations, in a result that says it is
  not trusted. No function was changed and nothing becomes storable as
  trusted. Not changed: step 11. The errored result that lists no checks
  (format 1, `approved-checks-not-reported`) for a run dispatched with sets
  is still refused there as `sets_differ`, as "Engine changes" says; with
  the run's token it is taken. Put to the owner.
- **The page's words for the checks, as built** (pull requests 36 and 37,
  commits 36fc830 and e27d97b). The section is headed "Checks this result
  lists as approved (not trusted)". Every outcome is said as the result's
  statement: "The result says: observed to hold (not trusted)", "The result
  says: observed to fail (not trusted)", "The result says nothing for this
  check". For a result recorded with an envelope whose stored signature
  checks now, the page reads the dispatch, the approvals it names by their
  ids and each criteria revision with its approval, and only where all of
  it fits, and each set's hash is the engine's hash of those checks computed
  again by the page, does it say the checks were held to the dispatch. It
  then shows beside a check "From the criteria this check was approved for,
  approved on <date>:", the requirement's text from the stored criteria,
  and "Whether it holds is the result's statement."
- **What the page says is not shown**, in a line of its own above the
  checks: "None of that shows that a check was carried out, that an engine
  produced this result, or that what a check came to is correct: those are
  the result's own statement, and the result is not trusted." One line was
  still in the page's own voice at pull request 37: the one for a reading
  that first showed another value.
- **Evidence ids.** The collision under "Evidence" is a known defect and is
  open: see there.

## What this proves and does not

It proves that the result stored is, byte for byte when it was stored, one
signed with the key that the first presenter of the run's credential
registered, for that run and the snapshots, sets and origin declared at
dispatch, and that the stored evidence is what was signed.

It does not prove:

- that the first presenter was the worker. Whoever gets the credential before
  the claim is the worker, as far as the server can tell;
- that the dispatcher was honest. Whoever can dispatch can make a result of
  their own read "Signature checked", in any workspace;
- that the backend is honest: it both checks and shows;
- that the worker was not taken over. A page that owns the engine signs what
  it likes;
- that the result is correct;
- that the declared sets are what the owner approved, until something issues
  statements and stores their hashes in one transaction. (Since the
  dashboard's pull request 35 the checks a result lists are held to
  approvals that stood at dispatch. A set's hash is still the dispatcher's
  word, and the engine is still handed its statements by whoever starts
  it);
- that any check was carried out, that an engine produced the result, or
  that an outcome in it is what was observed;
- that the stored result is still the signed bytes, except through the
  database function and the triggers that forbid a change.

## What stays disabled

- `verdictsTrusted: true` is refused by the table, as today. No migration here
  touches `run_results_not_trusted_yet`, nor the engine's `trusted: false`.
- "Signature checked" raises no verdict and is read by no rule. Activation is
  stage 9, after the review of stage 8, and needs the owner's explicit
  approval.
- No hosted migration, no deployment, no production credential.

## Stages of implementation

Six pull requests, each reviewed on its own. `npm run db:start` is the local
Supabase stack (PostgreSQL 17, `supabase/config.toml`), and CI runs the same.
No new test needs the data interface:
every new function is called over a direct connection, and that no key can
reach one is tested with `has_function_privilege` in `tests/db`.

| # | Repository | Pull request | Waits for question 1? | State |
|---|---|---|---|---|
| E1 | engine | The envelope in its own module; the named signature check; the kit and its vectors | No | merged (engine pull request 91, commit 3c85a53) |
| E2 | engine | `run-remote` makes the key and signs, behind a switch; which evidence travels | No | merged (engine pull request 92, commit c66a752) |
| D1 | dashboard | Migration: `worker_api` (usage to `run_dispatcher` only), `run_dispatches`, the credential, `dispatch_run`; the token and the dispatch exclude one another; the logging check | No | merged (dashboard pull request 30, commit 6b48bba) |
| D2 | dashboard | The carried kit, the pure signature check, the wording and its tests. No database, no route | No | merged with D4 (dashboard pull request 32, commit d8eb57d) |
| D3 | dashboard | Migration: `worker_gateway` and its usage of `worker_api`, the claim, the error report, the envelope columns, the narrowed insert right, `submit_signed_result`; the kit's refusal vectors run against that function | Yes. Answered 1 December 2026 | merged (dashboard pull request 31, commit e5727bb) |
| D4 | dashboard | The gateway connection, the three routes, the page reading the new columns, the local end-to-end script | Yes. Answered 1 December 2026 | merged with D2 (dashboard pull request 32, commit d8eb57d); the local end-to-end script that runs the engine merged after it (dashboard pull request 33, commit d4ab7d0, `scripts/integration-demo/`) |

A credential and a dispatch record are needed under every option, so E1, E2
and D1 did not wait. D3 and D4 were to wait for the owner's answer to question
1, which came on 1 December 2026 ("Open questions for the owner"). All six
stages are merged, D4's local end-to-end script among them (see its row); D2
was merged in one pull request with D4. CI already checks the engine out at a pinned commit, so
D4 needs no new credential there.

## The negative suite

Each is a named test. Each must end refused with the reason given, store
nothing, and leave the run and the credential as they were.

- **Credential:** none; wrong; another run's; expired; a key offered past
  the claim limit;
  a huge `max_minutes` (still ends in 24 hours); used after an error report;
  an ingestion token presented as one.
- **Key:** a second key for a run; another run's key; not 32 bytes; no
  credential; a finished run; a result before any key; verified with a key
  that is not the run's; a key of the right form whose point the backend
  refuses (of small order, written a second way, or no point of the curve):
  refused at registration as `invalid_key`, and, put in a row by hand, no
  result is accepted under it (`envelope_malformed`).
- **Envelope:** none; malformed; signed with another key; one byte of the
  result changed; the result written with other spacing; another run,
  workspace or project named; other snapshots or sets than dispatched, one
  more, one fewer; evidence missing, extra, altered, or not named by the
  result; another run's envelope replayed; ids written in upper case
  (`envelope_run`: ids are compared as written, and stored ids are in lower
  case).
- **Result:** names another run, workspace, project, snapshot or origin; the
  environment's address changed after dispatch (held to the stored origin);
  approved sets differ from those dispatched; format 1 for a run dispatched
  with sets; claims trust with a valid envelope (refused by the table);
  prepared; not UTF-8; holds a null character (both `invalid_result`, never an
  error).
- **Replay:** the same result again (`already_accepted`, nothing written,
  with the used credential); another result with the used credential
  (`result_conflict`); a result after an error report (`expired_credential`);
  an error report after a result (`run_closed`); both at once (one wins, the
  other is refused).
- **The path:** each worker function is denied to `anon`, `authenticated`,
  `service_role` and `run_dispatcher`; `worker_api` is not served by the data
  interface; `ingestion` cannot insert an envelope column; `worker_gateway`
  reads no table; a token and a dispatch exclude one another;
  `ingest_run_result` refuses an envelope run; an envelope column cannot be
  set half.
- **Dispatch:** a snapshot of another workspace or project, with another
  hash, or whose approval was withdrawn; an origin that is not the
  environment's; a set for a snapshot not listed.
- **Ended in error:** a reason not in the list; free text; twice; past
  `expires_at`. Accepted, as positive cases: with no key before `claim_by`,
  and with no key after it.
- **What the backend found:** a fourth word; a null; `stands` with a null
  envelope (each `envelope_malformed`); a key that is not Ed25519.
- **Evidence lists:** arrays of unequal length; a reference twice; a result
  entry with a `body` of its own and travelling bytes.
- **Logs:** the handlers, run against each refusal above, write neither the
  credential, the key, the envelope nor the body; the database's settings
  write no parameter.
- **The page:** a row whose stored signature does not verify is not shown as
  checked; "Failed" is not shown for a run that ended in error.
- **Known residual, shown:** a result that names another run's evidence ids.
  The test records what happens today.

And the positive cases: a run with no sets; a run with sets and a format 2
result; evidence of several pieces, one without
bytes; the same key registered twice.

## Open questions for the owner

1. **Answered, 1 December 2026: "Narrow database role".** The backend gets a
   database login of its own that can call a handful of worker functions and
   read no table. It is not a service-role key. The Ed25519 signature is
   kept. It is one new secret in the backend, a local value for now. Nothing
   is hosted without separate approval. The question as it was put:
   **A second credential in the backend.** The backend's own database role
   (option (a)) is a new credential, and it ends the rule that the dashboard
   holds one key. Whether to have it is the owner's to decide. It is
   recommended, for the reasons under "Where verification happens"; the
   alternative that needs no credential is (c), with what it loses.
   *Blocked until answered:* D3 and D4. Neither starts before the answer.
   *Not blocked:* E1, E2, D1 and D2, which are built first.
2. **Is a per-run credential handed over at dispatch the identity meant?** It
   is short-lived and narrow, but it is not something a worker holds before
   the run. A standing identity for each worker, which the dispatcher names
   and the claim must prove, would close the race before the claim. It needs
   a register of workers and a credential that outlives a run. *Blocked:*
   nothing in this stage. The review of stage 8 should not conclude without
   the answer. (That review was made on 1 December 2026 without it, and
   lists who the worker is among what must close before activation could be
   considered. The question is still open.)
3. **Who dispatches.** Nothing does. This stage is tested with a local script
   acting as `run_dispatcher`, and a holder of that role can do everything.
   Is the dispatcher, and the issuing of binding statements with it, a stage
   of its own before stage 8? *Blocked:* the claim "the sets are what the
   owner approved". *Not blocked:* everything here. (Stage 8's review was
   made on 1 December 2026 with no dispatcher and nothing that issues
   statements; it lists both as open. The question is still open.)
4. **The token path for remote runs.** Once dispatch exists, should every
   `remote` and `repository` run need an envelope, and the token be left to
   stub runs? *Blocked:* nothing now.
5. **A re-check that nobody schedules.** The first draft had a script that
   checked stored signatures again, and nobody to run it. This draft has the
   page check each time it shows a row, which answers that for what a person
   sees. What remains: whether a sweep of every stored row is also wanted
   before stage 9. *Blocked:* nothing now.
6. **A worker that says nothing is shown, not recorded.** (As built it is
   not shown either: the wording below is not built, and the page shows
   nothing new for such a run, which stays queued or running and reads "No
   result yet." The question stays open.) The page says "No
   result arrived in time"; the database keeps no record that the run ended,
   which is less than the standing rule asks. Is that enough until a
   dispatcher exists to record it? *Blocked:* nothing.

**Still open for the owner, found in building.**

- A worker that goes silent leaves its run `queued` or `running`, with no
  record that it failed, and the page shows nothing new for it: it reads "No
  result yet." This is question 6, still open.
- Whether the existing token path should refuse very large and very small
  numbers, as the worker path does. It has the same expansion of a number
  into a long text as before. It was left unchanged, to preserve the format
  it supports.
- Found after the end-to-end review, each a question and none answered:
  whether the errored result that lists no checks should be accepted with
  an envelope, or the worker's report is the record; whether sets of binding
  format 1 may ever be dispatched; who computes a dispatch's set hash;
  whether a withdrawal after dispatch voids a result. They are listed with
  the others in [../MISSION.md](../MISSION.md), "Open for the owner".

**Defaults the owner may change, to be confirmed before anything is hosted.**
These are not questions, and D1 is built with them as constants: five minutes
from dispatch to register a key; a credential's life of `max_minutes` plus 20
minutes, never more than 24 hours (the token's bound today; the run form
allows 120 minutes at most, so about two and a half hours would also do).
