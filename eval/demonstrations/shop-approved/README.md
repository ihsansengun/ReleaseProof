# The whole chain of an approved check, against the synthetic shop

Run by hand. **Not a run of the product, and nothing it prints is a trusted verdict.** Trusted verdicts are
disabled; what the engine works out here says of itself `trusted = false`, and every outcome the script prints
is worded as an observation.

## The statements

The owner approved these two statements for the synthetic demonstration on 1 December 2026, and the script
carries them word for word:

1. "With two Canvas Tote Bags in the cart, the cart subtotal is $49.98."
2. "With two Canvas Tote Bags in the cart, the cart shows 49 purchase points for this purchase."

In the owner's words: "Statement 2 means 49 points earned from this purchase, not 149 total points. Keep the
original $24.99 → 124-point requirement separate and uncovered until actually tested."

The criteria text also holds the shop's original requirement, unchanged: "After a customer's first paid order
of $24.99 the loyalty balance is 124 points." No check is bound to it, and the output says so.

**What a person approved, and what nobody did.** The owner approved the two statements. How each is checked
was written by the demonstration's author and is in `run.mts`: which element of which page is read, the steps
on the way, the values looked for on the way, the times. No person approved those through the approval
screen. The script's stand-in signs for these exact statements with a key of its own.

What each check reads on the cart page:

| Statement | Read from | What the page says round it |
|---|---|---|
| 1 | the element `cart-subtotal` | "Subtotal: **$49.98**" |
| 2 | the element `potential-points` | "You could earn **49** loyalty points with this purchase." |

For statement 2 the page does not use the words "purchase points". It shows one number in a sentence about the
points that could be earned with this purchase, and shows no total balance on the cart. That is the quantity
the owner's statement names (points from this purchase, not a total), so the check is bound to that number.
The check reads the number only. It does not read the sentence round it, so it does not show that the page
labels the number as the statement does.

## What it runs

1. The criteria text of three statements (above).
2. A stand-in for the control plane signs an approval of that text, and a statement for the set of two approved
   checks ("bindings") of format version 2. The key is made in the script and is gone with it.
3. The engine checks both signatures as the `run-remote` command does with `--approved-checks`: the same calls
   in the same sequence (`authoriseRemoteRun`, `authoriseBindingsOfEitherVersion`, `authoriseForExecution`,
   and `authoriseBindingsOfEitherVersion` again for the run as it starts).
4. A remote run (`runRemote`) is given the signed sets. It has no recorded scenario and calls no model. It
   carries each approved check out itself, in an isolated browser whose only way out is the engine's
   checkpoint, and writes its result: `result.json`, format version 2.
5. The script reads that file and says, for each check: the statement, the outcome (verified, failed, or
   unverified with the engine's fixed reason in words), and whether another value than the approved one was
   seen. Then what the approved checks come to, and that the original requirement is covered by no check.
6. The result file is signed with a key made for the run, and checked as a server would check it; the same
   envelope is then checked against a result altered afterwards, and against the same result presented for
   another run, each of which must be refused (`signResultEnvelope`, `envelopeProblems`).

The command itself is not started. It reads its request, keys, approvals and statements from files, and this
script writes no file of its own (a test holds it to that); it hands the same things over in memory, and its
ledger is one held in memory. So the reading of those files, and the ledger kept in a directory, are not part
of what is shown.

## Running it

The shop must be running on this machine. The address is given by the machine's name, not its number: that is
the one form the engine's check of a request takes for a target on its own machine.

```bash
cd packages/agent && BASE=http://localhost:3900 npx tsx ../../eval/demonstrations/shop-approved/run.mts
```

The run writes its two files (`result.json`, and `remote-run.json`, the working behind it) into a temporary
directory, which is removed at the end. To keep them, name a directory: `OUT=/some/empty/directory`.

It needs a machine that lets an ordinary user make namespaces (see `docs/design/NETWORK-CHECKPOINT.md`). It
ends with a non-zero status if the envelope of the unaltered result does not stand, or an altered or moved one
does; and, with the reasons printed, if a signature or the run is refused (the script stops there). A check
that is unverified or failed is not an error status. A result written as errored, with no approved checks in
it, is not an error status either. A browser that cannot be isolated is not one either: each
check is then unverified (`browser-not-had`), and the rest goes on.

For the faulty shop, apply `../shop-protected/deliberate-bug.patch` to a copy of `apps/shop`, build and start
the copy on another port, and run with `BASE` set to it.

## What it showed on 1 December 2026

Each shop was built from a copy of `apps/shop` and run twice. Both runs of each came out the same.

Against the shop as it is:

| Check | Outcome (an observation, not a trusted verdict) | Another value seen |
|---|---|---|
| Statement 1, subtotal $49.98 | verified | no |
| Statement 2, 49 points for this purchase | verified | no |

Counted over the signed set: 2 verified, 0 failed, 0 unverified, standing `all-verified`, `trusted = false`.
The result's own `verdict` field is `unverified` (no scenario was recorded, and the approved checks do not
enter it). The envelope stands; the altered result, and the same result presented for another run, are refused.

Against a copy of the shop with a deliberate fault (a cart line of two or more is one cent short; see
`../shop-protected/deliberate-bug.patch`):

| Check | Outcome (an observation, not a trusted verdict) | Another value seen |
|---|---|---|
| Statement 1, subtotal $49.98 | **unverified**, reason `read-given-up` | yes |
| Statement 2, 49 points for this purchase | **unverified**, reason `condition-not-met` | no |

Counted over the signed set: 0 verified, 0 failed, 2 unverified, standing `unverified`, `trusted = false`. The
envelope checks came out as above.

What this means, plainly:

- **Another value than the approved one was seen, and it is not reported as Failed.** The subtotal check saw
  another value than the approved one in every final reading, and the statement is no longer verified. This
  run does not establish that what was seen is the fault. It is unverified and not
  failed because of one rule: a check in which any page gave up a read of its own never ends failed
  (`read-given-up`). The shop's framework starts to load pages ahead for its links and cancels those loads
  itself, on every page (seen in the earlier demonstration, `../shop-protected`: 30 to 40 reads given up per
  check on the shop as it is; this run's result does not carry that count). The engine cannot tell such a cancelled load from a page that stopped waiting for its
  own numbers, and something not observed is never reported as a failure. The owner decided on 1 December 2026:
  "Never allow an approver to turn missing network evidence or abandoned reads into a Failed verdict.
  Uncertainty remains Unverified."
- For the engine to report this fault as failed, no page of the check would have to give up a read of its own
  (with everything else as approved, and the same wrong value in every final reading over the approved time).
  The engine's tests hold that case against a stand-in application. The shop was not changed to bring it about.
- **The result does not carry the value that was read.** It says only that another value was seen. (The
  earlier demonstration, `../shop-protected`, prints the readings: 49.97 against an approved 49.98.)
- **The points check is unverified for a reason of its own.** On its way it looks for a subtotal of $49.98
  after the quantity is changed, as its witness that the change took effect; the faulty shop does not show that,
  so a precondition is unmet and nothing is said about the statement. By the shop's code the faulty cart would
  still show 49 points (the whole dollars of $49.97); this run did not read that number, and does not say so.

## What it does not show, stated plainly

- **The statements are approved; the checks are not.** The owner approved the two statements on 1 December
  2026. The technical part of each binding (the element read, the steps, the values looked for on the way,
  the times) was written by the demonstration's author, and nobody approved it through the approval screen.
  The stand-in also gives the approver's affirmations a binding of format version 2 carries (that the
  statement means "equals", and that nothing else in the text governs it). The engine raised no question about
  the wording of either statement; had it raised one, the script would have stopped, as it answers none.
- **The signatures prove nothing about who signed.** There is no control plane and no worker credential: the
  script makes both keys, and the name under the signatures is `demonstration-stand-in`, not the owner's. They
  show that each part accepts what the part before it produced, and refuses a result altered after signing.
- **Nothing here is trusted.** `verified` on a check is an observation, not a verified requirement;
  `all-verified` is not a pass and is not shown as one.
- **The shop's original requirement is not covered.** "After a customer's first paid order of $24.99 the
  loyalty balance is 124 points" is in the criteria text and no check is bound to it. The owner's instruction
  is to keep it separate and uncovered until it is actually tested. It also cannot be written as an approved
  check under the present rules (nothing on a page witnesses the payment besides the balance itself; see
  `../shop-protected/README.md`). "Every approved check verified" never means "all criteria hold".
- **A fault in the shop is not reported as Failed here**, only as unverified, for the reason given above.
- **No defect is detected here.** The owner asked for "detection of genuine defects where the evidence
  supports them". This demonstration reports no defect as failed on the faulty shop, so that part of the
  instruction is not met by this demonstration. A failed outcome is shown only by the engine's own tests,
  against a stand-in application.
- **The value actually read is not shown.** The run's result does not carry it (for example 49.97 on the faulty
  shop): it says only that another value than the approved one was seen, so this demonstration cannot print
  it. The older script, `../shop-protected`, does print its readings.
- **Statement 2's wording on the page is not checked**, only its number (above).
- **No result is sent anywhere**, no dashboard is involved, and no model is called. The script writes no file of
  its own; the run it starts writes its result and its working record, which are removed unless `OUT` is given.
  It does make a synthetic customer and a cart in the shop, as any visit does, and the isolated browser uses a
  temporary directory that is removed.
- **The envelope is held against the script's own values**, not against anything a server stored: what is
  shown is that a signed result is refused once it is altered, or presented for another run.
- **The `run-remote` command is not started** (above): its reading of files and its ledger directory are not
  exercised here.
