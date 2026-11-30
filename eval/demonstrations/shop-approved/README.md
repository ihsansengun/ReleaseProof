# The whole chain of an approved check, against the synthetic shop

Run by hand. **Not a run of the product, and nothing it prints is a trusted verdict.** Trusted verdicts are
disabled; what the engine works out here says of itself `trusted = false`.

It puts every merged part of the trusted-verification work end to end, once, against the synthetic shop:

1. A criteria text of three statements.
2. A stand-in for the control plane signs an approval of that text, and a statement for the set of approved
   checks ("bindings"). The key is made in the script and is gone with it.
3. The engine checks both signatures (`authoriseRemoteRun`, `authoriseBindingsOfEitherVersion`). The checks
   are of binding format version 2: each carries a time for a page to show its value, the questions the engine
   asks of its wording (none, for these statements), and the hash of the text the engine renders for an
   approver. The stand-in does the approver's part: nobody has read these and approved them.
4. Each approved check is carried out on the protected path: an isolated browser whose only way out is the
   engine's checkpoint, every request let go one by one (`carryOutProtectedCheck`).
5. The standing of the approved checks is counted over the signed set (`approvedChecksOf`).
6. A result is signed with a key made for the run, and checked as a server would check it; the same envelope is
   then checked against a result altered afterwards, and against the same result presented for another run,
   each of which must be refused (`signResultEnvelope`, `envelopeProblems`).

## Running it

The shop must be running on this machine. The address is given by the machine's name, not its number: that is
the one form the engine's check of a request takes for a target on its own machine.

```bash
cd packages/agent && BASE=http://localhost:3900 npx tsx ../../eval/demonstrations/shop-approved/run.mts
```

It needs a machine that lets an ordinary user make namespaces (see `docs/design/NETWORK-CHECKPOINT.md`). It
ends with a non-zero status if the envelope of the unaltered result does not stand, or an altered or moved one
does; and, with the reasons printed, if a signature is refused (the script stops there). A browser that cannot
be isolated is not an error status: each check is then reported as saying nothing (`browser-not-had`), and the
rest goes on.

## What it showed on 29 November 2026

Against the shop as it is: both approved checks **verified** (147 requests let go and forwarded for each, none
unaccounted); the standing "every approved check was verified", `trusted = false`; the envelope stands; the
altered result, and the same result presented for another run, are refused.

Against a copy of the shop with a deliberate fault (a cart line of two or more is one cent short; see
`../shop-protected/deliberate-bug.patch`): **neither check verified, and neither reported as failed**. The
subtotal check saw another value than the approved one and says nothing, because the shop's pages give up some
of their own loading (`read-given-up`); the points check says nothing because a value it relies on on the way
was not as approved (`condition-not-met`). The standing is "the approved checks do not all say something".

## What it does not show, stated plainly

- **The two statements checked are the demonstration's own**, written from the shop's requirements. The owner
  has not yet approved them as an authoritative example.
- **The shop's original requirement is not covered.** "After a customer's first paid order of $24.99 the
  loyalty balance is 124 points" cannot be written as an approved check under the present rules (nothing on a
  page witnesses the payment besides the balance itself). It is in the criteria text, no check covers it, and
  the output says so: "every approved check verified" never means "all criteria hold".
- **A fault in the shop is not reported as Failed here**, only as not verified: the shop's framework gives up
  reads of its own on every page, and a check that saw that never ends failed.
- **The signatures prove nothing about who signed.** There is no control plane and no worker credential: the
  script makes both keys. They show that each part accepts what the part before it produced, and refuses a
  result altered after signing.
- **No result is written or sent anywhere**, no dashboard is involved, and no model is called. The script
  writes no file of its own. It does make a synthetic customer and a cart in the shop, as any visit does, and
  the isolated browser uses a temporary directory that is removed.
- **The envelope is held against the script's own values**, not against anything a server stored: what is
  shown is that a signed result is refused once it is altered, or presented for another run.
- Binding format version 1 is used. Version 2 is not carried out by the engine yet.
