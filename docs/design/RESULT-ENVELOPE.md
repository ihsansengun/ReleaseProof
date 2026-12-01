# Design: the result envelope, the server's half

Status: **design only. Nothing here is implemented.** Trusted verdicts stay
disabled. Nothing here is applied to a hosted database, deployed, or given a
production credential.

This note is stage 7 of [TRUSTED-BINDING.md](TRUSTED-BINDING.md) ("Result
authenticity" and "Stages"). The engine's half exists and is used by nothing:
`packages/agent/src/remote/approved-verdict.ts`. This note designs the rest:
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

## What exists today

Engine (`packages/agent/src/remote/approved-verdict.ts`):

- `ResultEnvelope`: version 1; run, workspace and project ids; snapshots
  (id, hash); binding sets (snapshot id, `bindingsSha256`); `resultSha256` of
  the result's bytes; evidence (reference, hash); an Ed25519 signature.
- `signedEnvelopeText`: the exact lines signed, under the domain line
  `releaseproof-result-envelope-v1`. It carries no time and no nonce.
- `signResultEnvelope`, `envelopeProblems`, `ENVELOPE_REFUSALS` (nine fixed
  sentences). `envelopeProblems` wants the stored evidence to be exactly the
  signed evidence, in both directions.
- Nothing calls any of it outside its test. `run.ts` writes `result.json` as
  `JSON.stringify(result, null, 2)` and a line break, makes no key and writes
  no envelope.
- The module imports `check.ts`, which imports the browser library. It cannot
  be carried into another repository as it stands.

Dashboard database (`supabase/migrations`):

- `runs`: `adapter` is `stub`, `remote` or `repository`; `status` is `queued`,
  `running`, `finished`, `cancelled` or `failed`. A run names an environment,
  not a project, not a criteria revision and not an origin. No role but the
  owner of the tables may insert a run. Only the seed does.
- `private.run_ingest_tokens`, `public.issue_run_ingest_token` (callable by
  `run_dispatcher` only, once per queued run, one minute to 24 hours) and
  `public.ingest_run_result(run, token, jsonb)` (callable by `anon` and
  `authenticated`; runs as `ingestion`). Latest definition:
  `20261202000100_result_format_2.sql`.
- The result arrives as `jsonb`. `result_sha256` is the hash of the database's
  own rendering of it, not of the bytes the engine wrote.
- Trust: `run_results_not_trusted_yet` refuses `verdictsTrusted: true` on every
  row (`20261122000100`). Format 2 must say `trusted: false` in both places.
- Refusals: `public.run_ingest_rejections`, a fixed reason, at most 100 a run,
  never the token or the result. No screen lists them (none found in `src`).
- Bindings: `binding_drafts`, `binding_approvals`,
  `binding_approval_revocations` (`20261201000200`). A binding's snapshot id is
  the criteria revision's id. "No run reads these tables, nothing here signs
  anything."
- The only thing that sets `failed` or `running` is the seed, as `postgres`.

Dashboard code:

- There is no `src/app/api` and no route handler for a worker. The backend
  holds one key, the publishable one (`src/lib/supabase/config.ts`).
- **Nothing dispatches a run.** `src/lib/execution` builds the stub adapter or
  throws "Not implemented yet." Nothing issues a binding statement, signs a
  set, or stores a set hash for a run.
- `worker/` holds the run-machine image, the egress proxy and a Fly validation
  script. The image does not contain the engine. Nothing in `worker/` submits
  a result.
- The one submitter is `scripts/ingest-local-run.mjs`, local stack only. It
  **rewrites the result** before sending: it puts each picture, in base64,
  into its evidence entry. That cannot be squared with a signed byte hash.
- `docs/plans/KAN-16-remote-adapter.md` has the engine inside the machine and
  an outside worker process that uploads. "The machine never holds the
  ingestion token."

So a worker here is two things: the **engine in the run machine**, beside the
page under test, and the **worker's control process** outside it.

## Threat model

Who can do what today, and after this stage.

| Who | Today | After this stage |
|---|---|---|
| Owner with the publishable key and a session | Reads their workspace. Cannot issue a token or write a result. Can write an approval through the data interface without the dashboard | The same. Can call none of the new functions (grants) |
| Member of another workspace | Reads nothing of this one (row-level security) | The same |
| Holder of a run's token who is not the worker | Submits any untrusted result first; the real one is then refused as a conflict | An envelope run has no token. See the next row |
| Holder of a run's worker credential | Does not exist | Before the worker claims: registers a key of their own and submits a result that checks out. After the worker claims: can end the run in error, and nothing else |
| The page under test, having taken over the engine | Makes the engine write any untrusted result | Holds the run's private key and signs what it likes. Never holds the credential. Residual risk 7 of TRUSTED-BINDING stands |
| Someone who reads logs | Finds no token: the database stores a hash, and nothing logs bodies | The same must hold for the credential, the request body and the gateway's password. A test holds the route handlers to it |
| Someone who reads the database | Finds token hashes only | Finds credential hashes and public keys only. Nothing that signs |
| Holder of the gateway's database password alone | Does not exist | Can write refusal rows against a run id they know, up to the cap of 100. Nothing else. See "What a leak gives" |

## The design

### The worker's credential

- **Issued at dispatch**, by `public.dispatch_run`, callable by
  `run_dispatcher` only, in the transaction that stores what the run was
  dispatched with. Returned once. Only its SHA-256 is stored.
- **Form**: `rpw_` and 244 random bits, made as the token is made today.
- **Scope**: one run, three uses, each once: register one key, submit one
  result, or report that the run ended in error.
- **Lifetime**: the key must be registered within five minutes of dispatch,
  or the credential is dead. After that it lives for the run's `max_minutes`
  plus 15 minutes. Both are checked by the database's clock.
- **Where it lives**: in the worker's control process only. It never enters
  the run machine, the engine's request file or a log.
- **The token**: an envelope run has no ingestion token. `dispatch_run`
  refuses a run that has one, and `issue_run_ingest_token` refuses a run that
  was dispatched. So `ingest_run_result` answers `invalid_token` for an
  envelope run without being changed. Stub runs and the seed keep the token.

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
3. `public.register_run_key` checks the credential, the claim window and that
   the run is `queued`, stores the key in `public.run_keys` and sets the run
   to `running`.

Rules, all in SQL: one key a run (primary key); the first registration
stands; the same key again answers `already_registered`; another key is
refused as `key_already_registered`; a key registered for any other run is
refused as `key_reused` (unique). A result for a run with no key is refused
as `no_key_registered`, so registration always comes first.

### What is signed

Exactly `signedEnvelopeText`, unchanged. The engine signs the bytes of
`result.json` as it wrote them, and each piece of evidence that travels. The
binding sets are those the run was authorised with: today none, so the list
is empty, which the format allows.

### Submission

`POST /api/worker/runs/{runId}/result`, credential in the `Authorization`
header, a JSON body of at most 6 MiB, read up to that limit and no further:

- `envelope`: the envelope as the engine wrote it;
- `result`: the bytes of `result.json`, in base64, untouched;
- `evidence`: a list of `{ reference, bytes }`, bytes in base64.

The result is never edited on the way. Evidence travels beside it.

### Verification, in two places

**The backend** (the route handler, with `node:crypto` and the engine's own
`envelopeProblems`, carried as a kit):

1. Asks the database, with the credential, what was stored for the run:
   ids, snapshots, sets and the registered key.
2. Runs `envelopeProblems` on the envelope, the stored facts, the result's
   bytes and the evidence bytes. Any problem is a refusal.

**The database** (`public.record_verified_result`), again and for itself:

1. The credential: right hash, not expired, not used.
2. A key is registered. The run is `running`.
3. The envelope's ids are the run's workspace and the project of its
   environment. Its snapshots and sets are those stored at dispatch.
4. The SHA-256 of the result's bytes is the envelope's `resultSha256`.
5. Each evidence entry's bytes hash to the envelope's value, and the two
   lists hold the same references.
6. The result, read as JSON, names this run, and passes every rule
   `ingest_run_result` applies today, including the constraints on trust.
7. If the run was dispatched with sets, the result is format 2 and its
   `approvedChecks.sets` are the stored sets: snapshot id and hash,
   `bindingsSha256`, format version and count. If it was dispatched with none,
   the result carries no set.

The database takes one thing on the backend's word: that the Ed25519
signature verifies with the registered key. It cannot check that itself.

### Recording

One insert into `run_results`, with the envelope columns set, the evidence
rows, the run set to `finished` and the credential marked used, in one
transaction. The row keeps the envelope with its signature, the public key,
and the hash of the result's bytes. **Anyone holding the row can check the
signature again**, with no secret: `scripts/reverify-envelopes.mjs` does so,
and a false record made with a stolen gateway password is found by it.

### Refusal

Nothing is stored and the credential is not used up. One row goes to
`run_ingest_rejections` with a fixed reason. Never the credential, a key, the
envelope or any part of the result. The worker is answered with the fixed
code only: 401 for a credential (wrong, expired and unknown run look the
same), 409 for a conflict or a closed run, 422 otherwise.

| Reason recorded | When |
|---|---|
| `invalid_credential`, `expired_credential` | Wrong hash; past the claim window or the lifetime, or used |
| `key_already_registered`, `key_reused`, `invalid_key` | See "Key registration"; not 32 bytes in base64url |
| `no_key_registered` | A result before any key |
| `envelope_malformed` | `ENVELOPE_REFUSALS.malformed` or `.key` |
| `envelope_signature` | Does not verify with the registered key: a changed byte, or another key |
| `envelope_run` | Names another run, workspace or project |
| `envelope_snapshots`, `envelope_sets` | Not those stored at dispatch |
| `envelope_result` | The bytes submitted are not the bytes signed |
| `envelope_evidence` | Missing, extra or altered evidence |
| `sets_differ` | The result's `approvedChecks.sets` are not the stored sets |
| `wrong_run`, `invalid_result`, `unsupported_format`, `run_closed`, `result_conflict` | As today |

### Replay

- The same bytes again, for a run that has that result: `already_accepted`,
  nothing written.
- Other bytes for a run that has a result, however well signed:
  `result_conflict`. The same result written out with other spacing is other
  bytes.
- A credential that is used or expired: refused.
- An envelope of another run: its key is another run's, so `envelope_signature`;
  and a key cannot be registered twice, so no two runs share one.
- The envelope has no time in it. Freshness comes from the run: one key, one
  result, one credential with an end.

### A run that ended in error

`POST /api/worker/runs/{runId}/ended` with the credential and one reason from
a fixed list: `engine_error`, `time_limit`, `machine_lost`, `result_unsafe`,
`key_refused`. No free text. `public.report_run_ended_in_error` sets the run
to `failed`, writes `public.run_failures` and uses the credential up. A run
with a result is refused (`run_closed`); a result after it is refused the same
way.

For a worker that says nothing at all: `public.fail_unanswered_run`, callable
by `run_dispatcher`, sets `failed` with `no_result_in_time` once the
credential has expired and there is no result. The dashboard never invents a
verdict for such a run. It shows that it ended in error.

### What is stored at dispatch, and what that is worth today

`dispatch_run` stores in `public.run_dispatches`: the project, the target
origin, each snapshot id and hash, and each set's `bindingsSha256`, count and
format version.

- **Checked by the database**: each snapshot is a criteria revision of the
  run's workspace and project, with that hash, whose approval stands; the
  origin is that of the run's environment; each set is of a listed snapshot.
- **Not checked, and cannot be**: that a `bindingsSha256` is the hash of the
  approved bindings. That hash is the engine's computation. The database
  stores it as the dispatcher declared it.

Nothing in the dashboard issues binding statements. So this stage can hold a
result to the sets *the dispatcher declared*, and refuse one that differs.
It cannot show that the declared sets are what the owner approved. That waits
for a control plane that issues statements, and must store the hashes in the
same transaction. Until a dispatcher exists, the only caller is a local
script and the tests.

## Where verification happens, and with what credential

PostgreSQL cannot verify Ed25519, with or without `pgcrypto`. The choices:

| Option | What it is | For | Against |
|---|---|---|---|
| (a) A database role for the verifier | The backend connects to PostgreSQL as a role that may execute the worker functions and nothing else | Standard grants. No key that passes row-level security. Works without the data interface | One new server-side secret: that role's password |
| (b) A short-lived JWT for a custom role | The backend mints it with the project's JWT secret | No direct connection | That secret can mint a `service_role` token. It is the service-role key under another name. Refused |
| (c) The database verifies an HMAC | A per-run secret; `pgcrypto`'s `hmac` over the signed text | No new credential at all; one atomic function | The database must keep the secret in clear, so whoever reads it can forge until the run closes. A stored result cannot be checked again by anyone without that secret. Not a signing key, which is what was approved. The engine's half is rewritten |
| (d) Both | Ed25519 in the backend, HMAC in the database | The database gates acceptance by itself | Still needs (a)'s credential to record that the signature was checked. Without it, (d) is (c). A second key in the engine |
| pgsodium | Ed25519 verified inside the database | No credential, atomic | Not in the local stand-in (checked). Reported as being retired by the vendor (not verified). The backend would not be the component |

**Recommendation: (a), with two rules that shrink what the secret is worth.**

1. *Two keys.* Every function the role may call also demands the run's worker
   credential. The password alone does nothing.
2. *A record anyone can check again.* The envelope, signature and key are
   stored on the row. The backend's word is one bit, and it can be audited.

It fits the decision: the dashboard backend verifies, and no service-role key
is involved. It also means no worker-facing function is exposed to `anon` at
all, so an owner with the publishable key and a worker with a credential
cannot reach the recording path by going round the backend. And every new
function can be tested on a plain PostgreSQL.

**What a leak of the password gives, exactly.** A connection as
`worker_gateway`, which reads no table. With no worker credential: refusal
rows against known run ids, up to 100 a run. With a live credential for a run
whose key is registered: a result recorded as "signature checked" without a
valid signature, if it passes every check the database makes itself. That is
one run per stolen credential, never `verdictsTrusted: true` (the constraint
stands), and the re-verification script finds it.

**What the owner would approve separately, later:** creating the role's
password on a hosted database; putting it in the backend's hosted
environment; the hosted migration; a pooled connection for the backend, if it
is hosted where direct connections are not kept. None of that is in this
stage.

## Database changes

One migration per stage below, each with an undo in `supabase/undo` that
refuses to run while its tables hold rows. Nothing is applied to a hosted
database.

| Object | What | Who may use it |
|---|---|---|
| Role `worker_gateway` | `nologin`, `noinherit`, no table right. A local script gives it a local password on the local stack only | The backend |
| Role `envelope_recorder` | `nologin`. Owns `record_verified_result`. Holds the only right to insert the envelope columns | Nothing logs in as it |
| `public.run_dispatches` | One row a run: project, origin, snapshots, sets. Never changed | Members read. Written by `dispatch_run` |
| `private.run_worker_credentials` | Hash, claim limit, expiry, used time | No one directly |
| `public.run_keys` | One row a run: the public key, unique across runs. Never changed | Members read |
| `public.run_failures` | One row a run: fixed reason, time. Never changed | Members read |
| `run_results`, new columns | `envelope`, `envelope_public_key`, `result_bytes_sha256`, `envelope_checked_at`, `envelope_checked_by`. All null or all set (a check) | `ingestion`'s insert right is narrowed to the old columns, so `ingest_run_result` cannot set them |
| `run_ingest_rejections.reason` | The check gains the reasons above | As today |
| `dispatch_run(run, expected, valid_for)` | Stores the dispatch, issues the credential | `run_dispatcher` |
| `issue_run_ingest_token` | One line more: refuses a dispatched run | `run_dispatcher` |
| `fail_unanswered_run(run)` | See above | `run_dispatcher` |
| `register_run_key`, `read_run_dispatch`, `record_verified_result`, `record_worker_refusal`, `report_run_ended_in_error` | Each takes the run and the credential first | `worker_gateway` only |

Every new function is revoked from `public`, `anon`, `authenticated` and
`service_role`, as the existing two are. `run_results_not_trusted_yet` and
`run_results_approved_checks_not_trusted` are not touched.

## Engine changes

`envelopeProblems`, `signedEnvelopeText`, `signResultEnvelope`,
`ResultEnvelope` and `ENVELOPE_REFUSALS` are used as they are. What must
change around them:

1. **Move the envelope into a module of its own** (`remote/envelope.ts`),
   exported again from `approved-verdict.ts`. No behaviour changes. Reason:
   the module imports the check runner and the browser library, and the
   dashboard must carry the envelope's rules without them.
2. **An envelope kit**, built and pinned as the approval kit is
   (`scripts/build-approval-kit.mts`), with vectors: a fixed key, an
   envelope, its signed text, and each refusal.
3. **`run-remote` makes the key and signs**, behind a switch that is off by
   default: `run-key.pub` at the start, `envelope.json` beside `result.json`
   at the end, over the bytes just written.
4. **The engine decides which evidence travels**, under limits of its own,
   and signs exactly that list. Reason: `envelopeProblems` refuses a signed
   piece that was not stored, and today the uploader decides what to leave
   out. The control process then sends what the envelope lists and nothing
   else.

## Dashboard changes

- `src/lib/envelope/`: the carried kit, held to its pinned hash by a test, and
  a pure function from (stored facts, request) to "stands" or one fixed reason.
- `src/lib/worker-gateway/`: the one place that opens the gateway connection.
  Its address is a new server-only variable, forbidden in a preview
  (`src/lib/data/mode.ts`). Unset, the three routes answer 404.
- `src/app/api/worker/runs/[runId]/{key,result,ended}/route.ts`. They log the
  run id and the fixed outcome, and nothing else. The framework's own guide in
  `node_modules/next/dist/docs` is read before any of this is written.
- `scripts/ingest-local-run.mjs` keeps serving stub runs. A new local script
  dispatches, registers and submits for an envelope run, local stack only.
- The run's page. **Wording**, in neutral colour, never a tick, never the
  words "verified", "trusted" or "passed":
  - "Signature checked. This result was signed with the key registered for
    this run, and it and its stored evidence have not changed since. This
    says where the result came from. It does not say the result is correct,
    and it is not trusted as a verdict."
  - "No signature. This result was submitted with the run's token."
  - "Ended in error: the engine stopped before it could write a result." (one
    sentence per fixed reason). "This run has no verdict."
  - Refused attempts, by their fixed reason and time.

  The existing "not trusted" wording on the verdict stays exactly as it is.

## What this proves and does not

It proves that the result stored is, byte for byte, one signed with the key
that the first presenter of the run's credential registered, for that run and
the snapshots and sets declared at dispatch, and that the stored evidence is
what was signed.

It does not prove:

- that the first presenter was the worker. Whoever gets the credential before
  the claim is the worker, as far as the server can tell;
- that the worker was not taken over. A page that owns the engine signs what
  it likes;
- that the result is correct;
- that the declared sets are what the owner approved, until something issues
  statements and stores their hashes in one transaction;
- that the backend checked the signature, except by checking it again.

## What stays disabled

- `verdictsTrusted: true` is refused by the table, as today. No migration here
  removes or weakens `run_results_not_trusted_yet`.
- The engine's `trusted: false` constant is untouched.
- "Signature checked" raises no verdict, changes no colour and is read by no
  rule. Activation is stage 9, after the independent review of stage 8, and
  needs the owner's explicit approval.
- No hosted migration, no deployment, no production credential.

## Stages of implementation

Small pull requests, each reviewed on its own. The local stand-in is a plain
PostgreSQL with the roles created and no data interface (no PostgREST); CI
runs the full local Supabase stack. Every new function is called over a
direct connection, so `tests/db` covers it on both. `tests/api` adds, in CI
only, that no new function can be reached with the publishable key.

| # | Repository | Pull request | Tested on |
|---|---|---|---|
| E1 | engine | The envelope in its own module; the kit and its vectors | Engine tests |
| E2 | engine | `run-remote` makes the key and signs, behind a switch; which evidence travels | Engine tests, recorded driver |
| D1 | dashboard | `run_dispatches`, the credential, `dispatch_run`; the token and the dispatch exclude one another | Stand-in, CI |
| D2 | dashboard | `worker_gateway`, `run_keys`, `register_run_key` | Stand-in, CI |
| D3 | dashboard | `run_failures`, the two ways a run ends in error | Stand-in, CI |
| D4 | dashboard | The envelope columns, the narrowed insert right, `record_verified_result`, `record_worker_refusal` | Stand-in, CI |
| D5 | dashboard | The carried kit and the pure verifier | Unit tests, no database |
| D6 | dashboard | The gateway connection and the three routes, tested by calling the handlers against the database | Stand-in, CI |
| D7 | dashboard | The wording on the run's page; refused attempts listed | Unit tests |
| D8 | dashboard | The local end-to-end script; the re-verification script | CI, with the engine at a pinned commit |

E1, E2, D1, D5 and D7 do not depend on which option is chosen above.

## The negative suite

Each is a named test. Each must end refused with the reason given, store
nothing, and leave the run and the credential as they were.

- **Credential:** `no_credential`; `wrong_credential`;
  `credential_of_another_run`; `expired_credential`;
  `claim_window_passed`; `credential_used_after_result`;
  `credential_used_after_ended_in_error`; `ingestion_token_presented_as_credential`.
- **Key:** `second_key_for_a_run`; `key_of_another_run`; `key_not_32_bytes`;
  `key_registered_without_credential`; `key_registered_for_a_finished_run`;
  `result_before_any_key`.
- **Envelope:** `no_envelope`; `malformed_envelope`; `signed_with_another_key`;
  `one_byte_of_the_result_changed`; `result_rewritten_with_other_spacing`;
  `envelope_names_another_run`, `_workspace`, `_project`;
  `snapshots_other_than_dispatched`; `sets_other_than_dispatched`;
  `a_set_more`, `a_set_fewer`; `evidence_missing`, `_extra`, `_altered`;
  `envelope_of_another_run_replayed`.
- **Result:** `result_names_another_run`; `approved_sets_differ_from_dispatched`;
  `format_1_for_a_run_dispatched_with_sets`; `claims_trust_with_a_valid_envelope`
  (refused by the table); `prepared_result_with_an_envelope`.
- **Replay:** `same_result_again` (`already_accepted`, nothing written);
  `second_different_result`; `result_after_ended_in_error`;
  `ended_in_error_after_result`.
- **The path:** for `anon`, `authenticated`, `service_role` and
  `run_dispatcher`, each worker function is denied; `ingestion` cannot insert
  an envelope column; `worker_gateway` can read no table; a token cannot be
  issued for a dispatched run, nor a run dispatched that has a token;
  `ingest_run_result` refuses an envelope run; an envelope column cannot be
  set half.
- **Dispatch:** a snapshot of another workspace, of another project, with
  another hash, or whose approval was withdrawn; an origin that is not the
  environment's; a set for a snapshot not listed.
- **Ended in error:** a reason not in the list; free text; twice.
- **Logs:** the handlers, run against each refusal above, write neither the
  credential, the key, the envelope nor the body.
- **Re-verification:** a row whose stored signature does not verify is
  reported.

And the positive cases: a run with no sets; a run with sets and a format 2
result; evidence of several pieces; the same key registered twice.

## Open questions for the owner

1. **A second secret in the backend.** Option (a) gives the dashboard backend
   a database role of its own beside the publishable key. The owner's
   decision names the dashboard backend as the component that verifies, and
   a component that verifies has to be able to record that it did: (a) is
   taken as following from that decision, and is built and tested on the
   local stack only, where the role's password is a local value made by a
   local script. It is still put to the owner, because it is a new
   credential: nothing creates that password on a hosted database or puts it
   in a hosted environment without separate approval, and if the owner
   prefers (c), with what it loses, D2, D3, D4, D6 and D8 change (who may
   call the worker functions) and E1, E2, D1, D5 and D7 do not.
2. **Is a per-run credential handed over at dispatch the identity meant?** It
   is short-lived and narrow, but it is not something a worker holds before
   the run. A standing identity for each worker, which the dispatcher names
   and the claim must prove, would close the race before the claim. It needs
   a register of workers and a credential that outlives a run. *Blocked:*
   nothing in this stage. The review of stage 8 should not conclude without
   the answer.
3. **Who dispatches.** Nothing does. This stage is tested with a local script
   acting as `run_dispatcher`. Is the dispatcher, and the issuing of binding
   statements with it, a stage of its own before stage 8? *Blocked:* the
   claim "the sets are what the owner approved". *Not blocked:* everything
   here.
4. **The token path for remote runs.** Once dispatch exists, should every
   `remote` and `repository` run need an envelope, and the token be left to
   stub runs? *Blocked:* nothing now.
5. **The two times.** Five minutes to claim; `max_minutes` plus 15 to finish.
   *Blocked:* nothing; they are constants in D1.
