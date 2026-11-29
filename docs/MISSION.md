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
| RPAI-33 c1 | Check runner uses a and b; one-time tickets; anything unaccounted is Unverified | PR #64, in review |
| RPAI-33 c2 | Telling the intended act's request from another; leave-time by observation | not started (after c1) |
| Demonstration | End-to-end against the synthetic shop ("after a first paid order of $24.99 the loyalty balance is 124 points") | not started (after c2) |
| Trusted verification | Binding format V2, approval of bindings, legibility checks, signed results, coverage | not started |
| Customer workflow | Jira ticket to GitHub Check to dashboard, on the protected path | not started |

## Open items (to close before customer use)

1. **Unresolved:** an intermittent failure of "evidence says what it does not have" in `test/evidence.test.ts`
   (CI, once). Not reproduced in about 80 further runs. The tests now print the cause if it recurs.
2. Memory and processor limits for the browser, with a size cap on its in-memory writable places.
3. A test that the browser's sandboxed page processes are gone after it is ended (shown in review only).
4. A test of the engine's outside check for a browser told to go without its sandbox, on its own.
5. The protected path is tested over plain http on one machine; the three parts together are untested over https.
6. Step D (file and process isolation) is untested on the intended hosting (Fly.io).
7. Applications that use WebSockets, HTTP authentication, file downloads or speculative loading cannot be
   verified on the protected path: their checks are Unverified.
8. Reading tickets and planning tests use a paid model. No paid model calls are approved yet: the owner's
   approval is needed before that part of the workflow can be exercised for real.

## Decisions the owner still has to make

- Activation of trusted verdicts (never without explicit approval).
- A budget for paid model calls, when the workflow needs them.
- The Fly.io token for the approved hosting test.
- Branch protection: make `test` and `isolation` required checks on `main` (recommended, not yet set).
