# Design: drafted checks (suggestions, not approvals)

`packages/agent/src/draft/propose.ts`, and the command

```
releaseproof draft-checks --criteria <file> --revision <id> --inventory <file>
    --proposer fixture|rules|model [--fixture <file>] [--setups <file>]
    [--test-id-words <file>]
    [--model <id> (--paid-approval <file> | --print-approval-request
    --max-usd <usd> --max-runs <n> --max-usd-total <usd>
    | --print-model-input)]
    [--max-proposals <n>] --out <file>
```

## What a draft set is

A person approves checks ("bindings", format version 2: see
[BINDING-FORMAT-V2.md](BINDING-FORMAT-V2.md) and
[TRUSTED-BINDING.md](TRUSTED-BINDING.md)). Each ties one statement of the
criteria text to steps on pages of the target and one number read from one
element. Until now a person wrote each binding by hand.

A draft set is what software suggests instead of that writing: for each line
of a criteria text, either a binding as a proposal carries one, or a reason
why there is none.

**A draft set is a suggestion. Nothing in it is approved, and nothing in it
is evidence.** No check is carried out to make one, nothing is compared with
a page, and no outcome of any kind comes of it. The file says so in its
first field (`"kind": "suggestions-not-approved"`). A draft becomes a check
only when a person has read it on the approval screen and approved it there,
with the two affirmations and every question answered singly. What an
approved check then comes to is decided by the engine when it carries the
check out, and by nothing here. A remote run reports `verdictsTrusted: false`
exactly as before.

No run of the engine makes or takes a draft set. The command does, and a
test holds that nothing else in the engine's source uses the module.

## What code decides, and what a proposer may say

There are two parts, kept apart.

A **proposer** says which line of the criteria text could be checked, on
which page, by which steps, in which element, and why it thinks so. That is
all it may say. Its reply is treated as data nobody trusts: a later proposer
may be a language model that has read the words of a hostile page.

**Code** does everything else:

| | Who |
|---|---|
| Which line a check is for | the proposer names it by its number |
| The quote | code: that line, whole, taken from the criteria text by its place |
| The expected value and its place | code: a number the engine's own reader of quoted numbers (`quotedNumbers`) finds in that line. The proposer says which one by its count, and need not where the line states one |
| The criteria's id and hash, format, wording and safeguard versions | code |
| Language, time zone, settling time, readings, drawing time | code: fixed (`DRAFT_DEFAULTS`: `en-US`, `UTC`, 2 seconds and 3 readings, 2 seconds), the values of the checks written by hand so far; for a check carried out after an approved journey, the language and time zone are the journey's |
| What a check is carried out after (`after`) | code, from the inventory's record, and only with that journey given (`--journey`): its id and hash. A proposer writes none of it, and the approver's affirmation of it (`affirmed`) is never written |
| Requests passed over, error answers tolerated | code: none. A proposer cannot ask for any |
| Path, steps, elements | the proposer, **only from the inventory**: every path is a page the inventory took, and every locator is one it lists for that page, letter for letter |
| What kind of value an element shows | code, from the inventory's listing: a `number` is read as a plain number, an `amount` as an amount (in whole units unless the proposer says hundredths). An element listed as anything else cannot be read |
| The setup | a new browser, or one of the setups the caller offered, by name. Method, path and body are the caller's; a proposer writes none of them. A draft that names a setup is a journey, and is never a proposal (see "Journeys wait for a person") |
| What is typed | a field the named setup is said to give back, or a text of the proposer's own. Never a text of its own into a field the inventory marks as one for a secret, or whose words say it is one. A draft that types anything is a journey, and is never a proposal |
| The two affirmations, the answers to the engine's questions, which other text governs the requirement, the hash of the text approved | **nobody here.** They are the approver's, and a draft carries none of them |

A proposal is **kept** only if all of this holds:

- it is plain data within limits and has exactly the shape of a proposal (a
  key that is not known refuses it);
- the line it names is one the engine's rules take: see below;
- everything it names is in the inventory, as above;
- at least one step sees a value in an element of the inventory before the
  final observation (the format has no check without a condition), unless it
  is a check carried out after an approved journey given with `--journey`,
  whose conditions are the journey's (below), and is held to the rules of the
  two together;
- the binding code built from it passes what an approval screen asks of the
  engine before a person is shown a check: it has the shape of `BindingV2`;
  `questionsOf` refuses nothing about the wording; `interpretationOf` can
  render the text to approve; and `FORMAT_2.problems` (which holds
  `bindingV2Problems` and the rules of format 1) finds nothing;
- the same binding passes the two sets of rules the runner holds a check to
  before it carries it out: `criteriaProblems` (the quote and its values
  against the criteria text) and `checkProblems` (the journey: what follows
  what, every write witnessed, nothing typed that is later read). Both are
  asked of the binding and the text alone. No browser is had and nothing is
  carried out. So nothing is kept here that the runner would refuse
  outright (`binding-refused`);
- no condition of it rests on a value of the proposer's own: see "A
  condition needs a value" below. One that does is listed apart, and is not
  a proposal.

Everything else is **listed, with the reason**. Reasons are this module's
fixed sentences or the engine's own. They repeat nothing a proposer or a
page wrote: at most a name that is a valid name of a binding, a line number
and a step number.

A proposer that can repair is handed what was not kept **once**, with the
reasons, and what it then says is judged in the same way. There is no second
round. What a repair says about anything it was not handed back is passed
over. It is handed only what was not kept for a reason it can check against
what it was given (the owner's decision of 5 December 2026 on repair
requests: "Close the path that allows the model to validate its own
guesses. ... Retain the single bounded repair attempt for correcting
proposal structure and other independently verifiable problems."). A
proposal refused for a rule asked against what it was not given (the rules
of a check and the journey it would be carried out after; of a model, a
setup, or the words near a field that it is shown masked or not at all) is
kept in the set with the reasons, marked `notHandedBack`, and is never handed
back: nothing tells it apart, to the proposer, from a proposal that was
kept. (A person sees it in the set file; the command's output counts it
among those not kept, and the dashboard does not read `rejected`.) The
repair is not sent when nothing is left to hand back.

## Every line is accounted for

Every line of the criteria text that holds text is in one of five lists:

- `proposals`: it has at least one draft;
- `needsConditionValue`: a proposal for it would stand but for a value only
  the proposer states, or a figure another line states (below). These are
  not proposals;
- `needsJourneyApproval`: a proposal for it would stand but that it types
  into a field or presses something before it reads (below). These are not
  proposals either;
- `notProposed`: it has none, with a reason and who gave it;
- `rejected`: a proposal named it and was not kept.

Before any proposer is asked, code asks the engine's rules about each line,
once for each number the line states, with a stand-in for everything a
proposer would choose. A line comes out, **by code and whatever a proposer
says of it**, as

- `no-number`: it states no number, as the engine reads numbers;
- `not-an-equality`: the wording safeguard refuses it for every number it
  states: a bound, a negation, a change, a rate beside the value, two
  numbers joined as a range;
- `text-not-judged`: the engine does not judge its text at all: it is not
  plain text, it holds characters that are not seen or that change the
  direction of reading, or it cannot be shown whole.

A proposal for such a line is not kept. The other reasons are a proposer's
(`no-element`, `ambiguous-element`, `unsupported-step`,
`no-condition-value`), and `no-answer` is code's for a line the proposer
said nothing of.

A kept draft also says which questions the engine will put to an approver
about its wording (`questions`, by their codes), and what code has to say
about where a condition's value came from (`notes`).

## A condition needs a value, and an inventory holds none

This is the limit that matters most.

Format 2 has no check without a condition: at least one `see` step (but for
a check carried out after an approved journey, whose conditions are the
journey's: below, "With the journey"). A `see`
names an element **and the number that must be shown there**
(`binding.ts`, `SeenValue`). That number is either one the quoted line
states, by its place, or a literal, which the text to approve marks with
"This value is not from the criteria text." There is no `see` that only
looks.

A page inventory holds no value a page shows: every number is written as
`#`, and of an element that shows a number not even that is kept. That is
on purpose, so that nothing can choose an element for the value it happened
to show.

So nothing that works from an inventory can know what a condition should
see, unless the criteria text says it. Three sources exist, and a draft says
which was used:

1. `from: "quote"`: a second number of the quoted line. Code takes it.
2. `from: "line"`: a number another line of the criteria text states. Code
   takes it from that line, and only if the engine's rules take that line.
   The binding carries it as a literal, because the format has no reference
   to another line. The text to approve therefore says of it "This value is
   not from the criteria text", which is true of the quoted line and not of
   the text as a whole; the draft's note says where it came from.
3. `from: "literal"`: a value of the proposer's own. Nothing here can hold
   it against anything. From a person who has looked at the page it is
   knowledge. From anything that has only the inventory it is a guess. A
   wrong one does not make a wrong verdict: a `see` that does not match ends
   the check as unverified (`condition-not-met`), never as failed. But a
   check with a guessed condition is of no use, and its approver cannot tell
   a guess from knowledge by reading it.

**The owner has ruled (2 December 2026; verbatim on RPAI-33, comment
10180):** "Preconditions must come from owner-approved requirements, signed
configuration or independently observed runtime state, as appropriate. The
AI may propose them but must never invent expected values or silently assume
required starting conditions are satisfied." The first two sources are the
owner-approved requirements. The third is none of the three, so **it does
not make a proposal.** Signed configuration (a value a signed fixture
returns) and independently observed runtime state are not yet sources a
`see` can take its value from in format 2; adding them is later work, and
an observed value would be labelled as observed, never as expected. A
proposal that passes everything else and rests on such a value goes into
`needsConditionValue` and not into `proposals`. Its entry names the line,
each such condition (the step, the page, the element, and the value the
proposer suggested, marked "unverified suggestion of the proposer, not from
the criteria"), and the binding as it would be if someone who knows the page
confirmed every such value (`bindingIfConfirmed`). It is not a draft, and
whatever reads a draft set must not put it before an approver as one: each
entry says so in its `kind` (`needs-condition-value-not-a-proposal`). One
frozen list in the code says which sources let a draft stand
(`CONDITION_VALUES_THAT_STAND`). No caller can change it: there is no
option for it, and the command takes none.

Since the owner approved the precondition design (3 December 2026,
PRECONDITION-SUPPORT.md) that list is `quote` alone. A figure another line
states is another statement's expected answer, which is no basis for a
precondition, so a draft that rests on one goes into `needsConditionValue`
too, with the condition marked "a figure another line of the criteria text
states: another statement's answer, not a basis for a precondition". Every
draft of the rules proposer is such a draft.

### Journeys wait for a person

By the owner's second ruling, drafting covers at first pages that are
reached directly, and a journey comes only from a setup a person has
explicitly approved; the AI does not invent credentials, permissions or
business expectations. A draft with any `fill` or `act` step is therefore
not a proposal, whatever its values, and nor is a draft that names a setup
(a setup brings about a state before the first page is opened, which is a
prior journey of its own; the setups a caller offers are approved by
nobody): it goes into `needsJourneyApproval`
(`kind` `needs-journey-approval-not-a-proposal`), even when every value it
reads is the criteria text's. Its entry lists every step that types or
presses, marked "a step of a journey the proposer suggests: nobody has
approved it": for a `fill`, the setup's field it types, or the text the
proposer would type, marked as the proposer's own; for an `act`, the write
it expects; for a setup (step 0), its name, method and path. Any condition's value of the proposer's own is listed with it,
and `bindingIfApproved` is the check as it would be if a person approved
every step and confirmed every value. A draft that types into a field for a
secret a text of its own is refused outright, as before.

A draft whose condition is read in the element its observation reads, with
nothing pressed after that condition, is refused: it would ask the page the
same question twice, and could pass or say nothing but never fail.

### What an approver still judges

Code checks that every element a draft names is in the inventory and is of
the kind its step needs, and the engine's rules check the wording. Neither
can tell whether the element a proposer paired with a number is the one the
statement is about: two counts of one page are both numbers. Which element a
line is read in, and which element a condition is seen in, is the
proposer's choice and the approver's to judge. A `rationale` is the
proposer's own words; it is kept as the proposer gave it (one line of plain
text, within a length) and establishes nothing.

The checks written by hand so far all use literals their author read off the
page (a neighbouring count of 1, 2 or 6; a subtotal of 24.99 before a second
item is added). Two of the three dogfooding conditions happen to be numbers
another statement states, and are reached by the second source. The third
is stated nowhere. Replayed as recorded suggestions with their literals, all
three dogfooding checks and both journeys of the synthetic shop therefore
come out apart: the dogfooding checks in `needsConditionValue`, and the
shop's journeys, which sign in and add an item, in `needsJourneyApproval`.
What each would be is the check written by hand, field by field, and none is
a proposal.

## The two proposers that cost nothing

Neither calls a model, and nothing is sent anywhere. `draftChecks` refuses a
proposer that says it costs money to ask, unless it is handed the owner's
approval of exactly that run (below).

**`fixture`** replays a reply recorded in a file. Its label is "recorded
suggestions, no live model". What it replays is judged like any other
reply.

**`rules`** is a baseline with no model. It drafts only checks that open one
page and do nothing on it. For each line the engine's rules take that states
exactly one number:

1. A line that words a state to be brought about first ("after", "with",
   "when", "once", "if" and their like) is not drafted:
   `unsupported-step`. So is a line that states several numbers.
2. The line's words are compared with the words of each listed element that
   shows a number (for a number written with decimals, or with a sign of
   money before it: an amount). An element's words are those of its locator
   and of the text near it. Words are letters only, in lower case, with a
   plural's last "s" taken off and a short list of words passed over. A word
   of the line that begins with "un" or "non" and whose rest is a word of
   some element is read as "not" and that word.
3. Elements are ranked by: more words in common with the line; then more of
   the line's words in the title and path of the element's page; then fewer
   words of the element that the line does not have. No word in common is
   `no-element`. More than one element ranked first is
   `ambiguous-element`.
4. The condition is the number another line states, for another element of
   the same page chosen by these same rules: the nearest such line, the
   earlier of two equally near. Where there is none:
   `no-condition-value`. It never states a value of its own.

It reads "unverified" as "not verified" by rule 2. Whether that is what a
statement means rests with the person who approves the check.

## The proposer that costs money: a model, under the owner's approval file

**`model`** (`src/draft/model-proposer.ts`) asks one model, at most twice (a
proposal, then one repair), with the criteria lines and the inventory masked
again (no secret field, no digit a page shows that the criteria text does not
state, pages named `page-1`, `page-2`, ...). Its reply is judged like any
other. It is asked only under an **approval file the owner wrote**
(`src/draft/paid-approval.ts`):

- The engine never writes one. `--print-approval-request` prints what it
  would have to say, asks nothing and writes nothing. The owner reads it,
  decides, writes their name and the date in place of the two `<...>` values
  and saves it.
- The file (version 3) names one model (one the price list has), the
  inventory's target (an `http` origin on this machine: local synthetic data
  only), the SHA-256 of the criteria text, of the inventory and of the setups
  (`setupsSha256`), the fingerprints of the requests the model is sent
  (`modelInputSha256` and `modelRepairTemplateSha256`, below), and a budget: the most per run, the
  most runs, the most in all. No file can go above $1 a run, two runs or $2
  in all (the owner's standing limits).
- It holds the owner's statement, in words that carry out what the owner
  decided on 4 December 2026: that it "explicitly cover the setup
  fingerprints and the exact model requests, including permitted repair
  attempts", and that "the approval fingerprint must correspond to the actual
  request transmitted": "I, the owner, approve paid model calls to draft checks, for exactly this model, target, criteria text, inventory, setups and budget. I approve the first request exactly: its fingerprint, which this file holds, is taken over every byte of the request as it is sent but the API key. I approve the repair request's template, whose fingerprint this file holds: every byte of a repair request but the API key is held to it, except one part the engine builds after the first reply, which I have not inspected and do not claim to have inspected: a list of that reply's proposals the engine did not keep, each given only as its id, its line where it is known, and the engine's reasons, and the length that list gives the request. I authorise that mechanism and those variations only. At most one repair request is sent, and the body of no request is more than 4,000,000 bytes. Each request may be sent a second time, and billed again, after a lost connection, a rate limit, an overload or a server error, and never beyond this budget."
  The owner approved version 3 in substance on 4 December 2026 (evening),
  and asked that it "clearly distinguish the exact initial request from the
  bounded, dynamically constructed repair request. The owner authorises the
  repair mechanism and its permitted variations, rather than claiming to
  have inspected future response-dependent bytes". These words are the
  engine's revision of it, made to carry that out: the owner approves the
  repair's template, whose bytes `--print-model-input` shows, and disclaims
  only the part built from the reply, whose bounds are said (the sending
  process's own check of the list's form, and its limit on a body). They
  are put to the owner, exactly, with the approval request, and are the
  owner's words only once the owner writes them into the file. The
  fingerprints, the limit on attempts and the budget are enforced as
  before.
  A file with other words (the earlier wording among them) is refused, and
  says to print a new request.
- A run whose model, target, criteria text, inventory, setups or requests
  are not the approved ones is refused before anything is asked and before
  anything is written into the ledger; so is one without
  `ANTHROPIC_API_KEY`, and one whose environment sets anything else the
  model client could read to send a request elsewhere, otherwise or with
  more (below); so is one while `NODE_OPTIONS` is set, or while the
  command's environment holds any name but `ANTHROPIC_API_KEY`, `HOME` and
  `PATH` ("Starting a paid run", below). The key is never printed or
  written.
- An input that drafting would refuse (the revision's form, more than 400
  lines with text, a page, an element or a setup given twice) is refused by
  the command before anything is printed for it (by either of the two
  printing flags below) and before a run is opened: an input that can never
  be sent gets no request to approve and no entry in the ledger.
- An approval file of version 1 or 2, or one without `modelInputSha256`,
  bound less than this (version 2 bound a request's body, not its head), and
  is refused, never read as binding what it does not: the message says to
  print a new request. The owner approves anew.
- Every paid run of the account goes into ONE ledger at a fixed place
  (`.releaseproof/paid-drafting-ledger.json` in the account's home directory
  as the system names it, whatever HOME says; `src/draft/paid-ledger.ts`),
  under a lock, at its whole per-run limit, before the model is asked;
  afterwards, at what it spent, with every failed attempt counted at its
  worst case. A run in which the model was never asked is taken out; one
  whose ask was still going, or whose cost is not a number, stays at its
  whole limit. The standing limits (two runs, $2) hold across every approval
  file, so a copy of a file, or a second one, starts nothing again; each
  file's own limits hold for the runs under it. A ledger that cannot be
  read, or that was made and is gone, refuses every run.
- The run's budget is the approved per-run limit. Each attempt is checked
  against it first, at its worst case, and the client retries nothing itself.
  A request that is not sent (below) is charged nothing: nothing of it left
  the machine.

A set drafted so says `proposer.paid: true`. It is still only suggestions.

**What a model is shown of pages read signed in: the strict view (the
owner's decision D1 of 4 December 2026; not D1 of 5 December 2026 in
READ-AFTER-JOURNEY.md, that a journey can be a read's condition).** An inventory taken after an approved check's journey
(`afterJourney`) was read in that journey's signed-in browser. The owner
approved sending such an inventory of synthetic pages to the model, subject
to the final approval of the spending, through a stricter filter only:
"Permit only validated, non-sensitive test IDs, element roles and permitted
words from the approved criteria. Do not expose credentials, session tokens,
customer details or arbitrary page contents." Of such an inventory the model
is shown (`src/draft/strict-view.ts`), page by page, only:

- elements found by a test id of a validated shape (ASCII letters in one to
  eight parts joined by `-` or `_`, each part at most 32 letters, at most 64
  characters in all) whose every word
  (split at `-`, `_` and camel case) is a word of the criteria text or of
  the application's own list of test-id words, given with
  `--test-id-words <file>` from a file the application keeps. For the
  synthetic shop that is `apps/shop/test-id-words.json`, approved by the
  owner on 4 December 2026 for the controlled synthetic-shop experiment:
  balance, bonus, cart, count, credited, latest, line, loyalty, order,
  orders, paid, points, potential, purchase, quantity, subtotal, total,
  welcome. A test holds that file to be exactly the words of the shop's own
  test ids, no more and no fewer, and to be the list the owner approved.
  The engine's source holds no application's words (`test/agnostic.test.ts`);
  without a list, only test ids made of words of the criteria text are
  shown; or by a role
  from a fixed list (controls, and places a value is shown) whose accessible
  name is made only of words of the criteria text, written in one form
  (NFKC); never a field of a secret kind;
- each such element's kind, which the engine decides;
- of the words near it and of the page's title, only words of the criteria
  text, lower-cased, in sequence.

Every other element is left out, and every other word is left out; neither
is counted, since a count of a signed-in page's elements is itself a number
of the page (how many orders, how many lines). The user text says
`"strict": true`, and the system text says what that means. A model's reply is held to the same view: of such an
inventory, a step or an observation that names an element the filter does
not show is not kept, whether or not the page has it. The best-effort filter
of the journey's own values (`docs/check-runner.md`) still runs when the
inventory is taken; this one decides what reaches the model. An inventory
read signed out is shown as before. Since stage 3 of
`docs/design/READ-AFTER-JOURNEY.md` (the owner's decision of 5 December 2026
below), the system text of a strict input is instructions of its own
(`MODEL_PROPOSER_STRICT_INSTRUCTIONS`, and its repair): such pages were read
after an approved journey, in its browser; a check that only opens pages and
reads is carried out after that journey, and needs no `see` of its own; if
it has one, its value is one its own line states; a check that types or
presses is a journey of its own and waits for a person. The model is not
shown the journey and chooses none. They say so plainly of the journey's own
check: the model is not told which element it reads or which value it
expects, nor what else the journey sees or types; the engine holds a check
that only opens pages and reads, and sees no value but those its own line
states, to the rules of a check and its journey; one that breaks such a rule
is not kept, is not handed back, and nothing is said of it, so the one
repair never names such a rule; and a check that sees another line's figure
or a value of the model's own is not held to those rules while drafting, but
waits for a person, who states each such value, and the rules are asked of
it after that, never in answer to the model. So a check that sees, as a
value of the model's own, the value the journey expects waits; it is not
refused while drafting. (Since the owner's decision of 5 December 2026 on repair
requests. Before it they said that the engine refuses a check that reads the
journey's element, or sees it or its value, as it refuses one that breaks
any other rule of the two, and that the one repair names the rule broken.)
They say when `no-condition-value` is the reason, where a check that only opens and
reads needs no condition: never for such a check (whether the journey brings
about the state its line's value holds under is for its approver to affirm),
but for a line whose value holds only under a condition that a check's own
steps would have to bring about, by typing or pressing, where the line
states no other number for that check to see. The sentences of the other
instructions that ask every check to see a value first, or invite a journey
before the read, are not in them. The instructions for every other input are
unchanged, byte for byte. So the `modelInputSha256` of a strict input, and
its repair template's fingerprint, changed with them (and again with the
follow-ups to stage 3, which reworded the two places above, and again with
the decision on repair requests, which reworded what they say of the repair):
an approval of an earlier request does not stand for it, and
`--print-model-input` prints the new one. A test pins the SHA-256 of the
strict instructions and of their repair (`test/model-proposer.test.ts`), as
it pins the others, so that a change to either is seen; being pinned is no
approval of them.

The journey's content is never in what a model is sent, nor in the
fingerprints of its requests that an approval binds (`modelInputSha256`,
`modelRepairTemplateSha256`): the first request and the repair's template are
the same bytes whether the journey is given (`--journey`) or not, and nothing
of its binding (its id, its hash, its steps, its conditions, its observation
or its expected value) is in either. What the model is shown is the
inventory of pages read after it, through the strict view, as above. (The
inventory's hash, which an approval binds, and the draft input's hash,
`inputSha256`, each cover the journey's id and its binding's hash; neither
hash is sent.)

The one part of a repair request the engine builds after the first reply
(the drafts it did not keep, each with its id, its line and the engine's
reasons) could reflect the journey, until the owner's decision of 5 December
2026 on repair requests. The words were fixed, but a reason read against the
draft it was given for confirmed or ruled out a guess: the journey's
observation element, the elements it sees before and after its write, the
values its own conditions expect among the numbers the criteria text states,
its expected value, a number it types (even one in neither the criteria text
nor the inventory, because the pair rules were asked of drafts that see a
value of the model's own), whether a guessed id is the journey's, and
whether a journey was given at all. READ-AFTER-JOURNEY.md, h, gives the
probe and the bounds. The owner decided: "Repair requests: Close the path
that allows the model to validate its own guesses. Such drafts must wait for
human review. Retain the single bounded repair attempt for correcting
proposal structure and other independently verifiable problems. The model
must not establish the authority of its own expected values or
preconditions." So now:

- no outcome of the rules of a check and its journey reaches a proposer: a
  draft refused for one is kept in `rejected`, with the engine's reasons and
  `notHandedBack`, and is not in `notKept`;
- the rules whose answers are handed back are asked first with stand-ins for
  what no proposer is shown of the journey (an id that is not the draft's, a
  hash of zeros, drafting's own language and time zone), so whether a draft
  is handed back, and with which reasons, does not depend on the journey;
- a read that sees another line's figure or a value of the model's own is not
  judged against the journey while drafting: it waits in
  `needsConditionValue`, and its note says that those rules were not asked of
  it here and are asked before it is approved and before it is carried out.
  So it can wait though no value a person states would let it stand (one
  that reads the journey's own element, say). Nothing yet takes a person's
  values for such a read and makes the check of them: the dashboard cannot
  turn stated values into a read. Where such a read is placed is put to the
  owner (5 December 2026); it is not changed here;
- of a model, a draft that names a setup (it is shown none) is not handed
  back, whatever it is refused for; a refusal to type a text of its own into
  a field found only by the words near it (shown masked, or, of pages read
  signed in, only as words of the criteria text) is not handed back; and a
  field of a secret kind, never shown to a model, is not among the elements
  its draft is judged against;
- whether a journey was given is no longer to be learnt: a paid run of an
  inventory taken after a journey is made only with it (below).

What the one repair is still handed is what the model can check against what
it was given: a proposal's shape, the line it names, the pages and elements
it names against those it was shown, their kinds, its steps, values and
units against its line, and the engine's rules of the text and of a check by
itself.

A path in the reply that is not a page key stands for no page, so a guessed
path is never confirmed by the reasons the repair hands back.

**Without the journey, no draft of such an inventory is a proposal.** Its
pages were read in the journey's browser, signed in, and a draft does not do
that journey itself:
run as it stands, it would read those pages in a new browser, without it.
A check must never assume silently that its starting state holds, so every
draft of an inventory taken after a journey is listed apart: what would be
a proposal goes to `needsJourneyApproval` (with no steps of its own, if it
has none), and every draft listed, there or in `needsConditionValue`, ends
its notes with the same fixed words (`afterJourneyNote`), naming the
approved check whose journey its pages were read after. A person decides
what it is run after. This holds whichever proposer drafted it, and a draft
with no `see` of its own is not kept (it has no condition), as before. A
paid run of such an inventory is not made without the journey (below).

**With the journey: checks carried out after it (stage 3 of
`docs/design/READ-AFTER-JOURNEY.md`).** The owner decided on 5 December 2026
(D1 of that design): "An approved journey can serve as a condition for a subsequent read, provided it independently establishes the required application state. The read must not depend on another check producing its expected value. Preserve the previous ruling against reciprocal preconditions." `draft-checks --journey <file>` takes the approved
check (its binding of format 2, as approved) whose journey the inventory was
taken after. Nothing is drafted unless its id and `bindingV2Sha256` are the
ones the inventory records (`afterJourney`), it is of the criteria revision
drafted for, and a check can be carried out after it (it has no `after` of
its own, a fixture of its own and a write after its first `see`, and the
engine's rules take it with that criteria text: the rules of format 2, and,
since the follow-ups to stage 3, the two sets of rules the runner holds a
check to before it carries it out, `criteriaProblems` and `checkProblems`,
as each draft is held to them). A journey the runner would refuse is never
carried out, and a read after it could only end Unverified: nothing is
drafted after it, and no model is asked. It is never handed to a
proposer or sent to a model, and a paid approval does not name it: the
inventory's hash, which an approval binds, covers its id and hash. It is in
the input's hash (`inputSha256`), and the set says it was given
(`journeyGiven`).

With it, a draft that has no setup and only `open` and `see` steps is a
**check carried out after that journey** (a read). Code writes what it is
carried out after (`after`: the journey's id and hash, from the inventory's
record) and the journey's language and time zone; a reply that names
`after`, `affirmed`, a language or a time zone is not kept. It needs no `see`
of its own: the journey's conditions, each seen to hold in the run before the
read starts, are its conditions. A `see` of its own stands only with a value
its own line states, as for any draft; one with another line's figure or a
value of the proposer's own waits in `needsConditionValue`, its note saying
why, and is not judged against the journey while drafting (the owner's
decision on repair requests, above): its note says the rules of the two are
asked before it is approved and before it is carried out. So it can wait
though no stated value would let it stand: with the journey, the `rules`
proposer's drafts that read the journey's own element, or have a `see` of
their own at it with another line's figure, wait now, where they were rejected before (rules 6
and 5). Its placement is put to the owner (above). Every other read
is held to the engine's rules of a read and of a read and its journey
together (`pairProblems`; READ-AFTER-JOURNEY.md, b): one that breaks a rule
of the two is not kept, with one fixed reason for each rule broken ("with
the journey it would be carried out after, it breaks a rule of the two: "
and the engine's words), and is never handed back, so a draft that repeats
the journey's own check (reads its element, or sees the value it expects) is
never a proposal, and its proposer is not told. It is listed as not kept,
not as waiting for a person. That is the reading taken here of the owner's
words "Such drafts must wait for human review" (those of the drafts that
rest on the model's own guesses, which wait; a draft that breaks a rule of
the two is not one of them, since no person can make it stand: the approval
kit's set rules, the authorisation of a run's signed sets and the runner
each refuse it). It is not a decision of the owner's: it was put to the
owner on 5 December 2026 for confirmation. Such a draft is seen in the set
file the command writes (in `rejected`, with the reasons and
`notHandedBack`) and as a count in the command's output; the dashboard does
not read `rejected`, so it shows none until it shows refused drafts, with the
refusal reason, marked not approvable (the owner's Q2 of 5 December 2026,
evening, scheduled after the first paid run). Drafting never writes `affirmed`, of
the association or of the comparison: whoever approves the read affirms that the journey establishes
the state its requirement is about (`journey-establishes-state`). Each such
proposal's notes end with fixed words naming the journey and its hash
(`readAfterJourneyNote`). A draft with a setup, a `fill` or an `act` is a
journey of its own, never a check carried out after that one: it waits in
`needsJourneyApproval`, its note saying why. A draft that is no read and sees
nothing of its own is not kept, as before. Drafting may suggest more than one
read of one journey; a signed set holds at most one (the owner kept that
refusal on 5 December 2026), so an approver chooses one at most. The `rules`
proposer drafts as before; with the journey, its drafts that would break a
rule of the two wait, as above, where they were rejected before.

**A paid run needs the journey, for the current milestone.** The owner
decided on 5 December 2026: "Require --journey with a valid approved
journey for strict paid runs during the initial Option F experiment. This is
a restriction for the current milestone, not a permanent requirement for
autonomous QA." `draft-checks --proposer model` with an inventory taken
after a journey and no `--journey` is refused, with exit status 2, once the
inventory is read and held to its hash, and before the setups, the test-id
words, the approval file or a key is read and before any request is built.
It says which check it needs, by the SHA-256 of its binding as the inventory records it, and
that the restriction is of the current milestone, the initial Option F
experiment, not a lasting one. Drafting refuses such an input again before
it reads the approval (`PAID_RUN_NEEDS_JOURNEY`). `--print-approval-request`
and `--print-model-input` still refuse `--journey`, since the journey is in
neither request, and what they print for such an inventory says, before any
spending, that the paid run needs `--journey` with that check, named by that
hash. The approval file's words and fields are unchanged: the inventory's
hash, which it binds, already covers which check the inventory was taken
after. A journey given is refused, as before, unless it is the one the
inventory records and a check can be carried out after it, and now also when
its language or time zone is not one the runner could set the browser to;
whichever the proposer, the command reads it and asks drafting's admission
of it before it reads the setups and the test-id words, so every refusal of
the journey comes before them. Without `--journey`, runs without a model
are as before. With it, they change: a read that rests on another line's
figure or a value of the proposer's own waits, where one that broke a rule
of the two was rejected before; a fixture proposer's repair is no longer
handed a refusal for a rule of the two, nor one found with the journey's own
id, language or time zone; and a journey whose language or time zone the
runner could not set is refused. Until stage 4 of that design is built, the
dashboard's import refuses a set that holds a proposal and was drafted after
a journey.

What it does not do: a test id an application builds of such words alone is
shown whatever it was built from (`points-wool-throw-blanket`, of a
product's name the criteria text names). An application's list of test-id
words decides what is shown besides the criteria text's own words, so the
list, and any change to it, is the owner's to approve. The owner approved
the synthetic shop's list for the controlled synthetic-shop experiment, and
no more: "Keep the vocabulary narrow and validated. Do not generalise this
filter into a guarantee of safe data extraction from arbitrary customer
websites." Another application's test ids are withheld unless their words
are the criteria text's, or the owner approves a list of its own. It also leaves the model fewer words: on the synthetic shop's checkout, a
button named "Pay now" or "Proceed to checkout" is withheld, since the
criteria text does not use those words.

**What a model may propose: whole journeys, as suggestions (the owner's
decision D2, 4 December 2026).** The system text lets the model propose the
journey a user would take, across pages, before the check reads: `open`,
`fill` (a listed field, with a text of its own, never a secret) and `act`
(a listed button or link, with the write it expects pressing it sends,
`none` or one, the page it goes to named by its key). Nothing about how
such a draft is kept changed: a draft with a `fill`, an `act` or a setup is
a journey, and goes to `needsJourneyApproval`, never to `proposals` (an
`open` alone is not: a page reached directly, as the owner ruled on
2 December 2026; but of an inventory read after a journey, no draft is a
proposal at all, as above); every step is marked
"a step of a journey the proposer suggests: nobody has approved it", every
text it types "unverified suggestion of the proposer, not from the
criteria", and its expected writes are a suggestion for a person to approve,
never an approval of a write. The model is still told never to invent a
value: the only expected values are the numbers the criteria lines state.

**What the model is sent, exactly (`--print-model-input`).** With
`--proposer model`, the same `--criteria`, `--revision`, `--inventory`,
`--test-id-words` (where the paid run will be given it), `--model` (and
`--setups`, which change nothing of it), the command prints
the requests a paid run would send, and their fingerprints, and exits 0. It
asks nothing of anyone, needs no approval file, opens no connection, reads no
key and writes nothing. It is refused with `--paid-approval`,
`--print-approval-request`, `--out`, `--max-proposals`, `--fixture` or a
budget. It prints 28 lines on standard output, and what they are on standard
error:

- line 1 is a label; lines 2 to 12 are the first ask's request, exactly as
  the sending process writes it to the connection, with `<ANTHROPIC_API_KEY>`
  in place of the key: the request line (`POST /v1/messages HTTP/1.1`), eight
  fixed headers (`Host: api.anthropic.com`, `Authorization: Bearer` and the
  key, `Anthropic-Version: 2026-10-21`, `Content-Type` and `Accept`
  `application/json`, `Accept-Encoding: identity`, the body's
  `Content-Length`, `Connection: close`), an empty line, and the body: one
  line of JSON with the model, `max_tokens`, the system text, the user text
  (the criteria lines and the pages, masked again, as one JSON text),
  `thinking`, `output_config` (the effort and the reply's format) and
  `"stream": true`. Nothing else is sent: no header of the model client's,
  the environment's or anyone's;
- line 13 is a label; line 14 is that request's fingerprint
  (`modelInputSha256`): the SHA-256 of lines 2 to 12 as UTF-8, each line but
  the last ending CR LF, the last ending with nothing, as
  this prints it on Linux and macOS alike (with `out` the printed text):
  `node -e 'const l=require("fs").readFileSync("out","utf8").split("\n").slice(1,12);console.log(require("crypto").createHash("sha256").update(l.join("\r\n")).digest("hex"))'`;
- lines 15 to 28 are the same for the repair ask as approved
  (`modelRepairTemplateSha256`, of lines 16 to 26 likewise: `slice(15,26)`).

The requests hold the criteria lines and the inventory's words as they would
be sent: what is printed is as private as those files, and is not for a log
that leaves the machine. Standard error also says how the model is asked to
think, which variables of the environment refuse a paid run, and what the
sending process does not protect against (below).

**How the model is asked to think.** With adaptive thinking
(`"thinking": {"type": "adaptive"}`) at effort `"medium"`
(`"output_config": {"effort": "medium", ...}`): fixed in the engine, in the
printed body, and so bound by the approval. Thinking is not turned off
(Sonnet 5.5 and Opus 5.5 refuse `{"type": "disabled"}`). Thinking is output, within
the same `max_tokens` (8000), so the worst case of an ask, and what is
reserved for it, is what it was. Another effort is the owner's to ask for.

What a run can send, and how much of it the approval fixes:

- **The first ask** is fixed by its inputs: `modelInputSha256` is the
  fingerprint of its exact request, every byte the sending process writes but
  the key. `requestText` (`src/draft/paid-request/rules.mjs`) builds it, to be
  printed and approved and, in the sending process, to be sent: what holds
  the bytes actually sent is that process's check (below), where they are
  sent.
- **A second attempt** of an ask (after a lost connection, a rate limit, an
  overload or a server error) sends the same bytes as the first.
- **The repair ask**, sent at most once and only if the engine did not keep
  some proposal of the first reply for a reason it hands back (above),
  depends on that reply in one part only:
  `notKept` in its user text, the list of the proposals not kept for such a
  reason, each with
  the id the model gave it (where it is a name a check could have), the line
  it named and the engine's reasons in its own words (they name a step or a
  field of the reply by its place, not a page's path). That list cannot be
  approved in advance. Everything else is: the model, `max_tokens`, the thinking and its effort, the reply's format,
  the repair's own system text, the criteria lines and pages and the order of
  the fields, and the head of the request, as `modelRepairTemplateSha256`:
  the fingerprint of the request made of the repair body with `notKept`
  standing as a fixed text. Its `Content-Length` is that body's: the one
  sent is the length of the body with the list in place, the only other
  difference the list makes.
- **The application's test-id words** (`--test-id-words`) decide which
  elements of pages read signed in are in both asks' requests, so both
  fingerprints bind what they change of what is sent; the approval does not
  name the file otherwise. Printed and run with different words, or one with
  them and one without, the requests differ where the words change what is
  shown, and the run is refused; where they change nothing shown (an
  inventory with no page read signed in, or words no element's test id
  needs), the requests are the same bytes, which is what is approved. The
  file is the application's: an edit to it, committed or not, shows in the
  printed request, and an approval binds only the request it was printed for.
- **The setups** (`--setups`) are not sent to the model. They decide what is
  kept of a reply that names one (a setup named in a reply is one the setups
  offer, or it is not kept), so the approval binds them by `setupsSha256`:
  the SHA-256 of the setups as the engine reads them, each as
  `[name, method, path, body, fields]` in their order, as JSON (none is
  `[]`).
- `--revision` and `--max-proposals` are not sent and are not bound: the
  first names the revision a drafted check is for, the second only caps how
  many are kept.

Before the run is opened, the command builds both requests again from the
files and holds their fingerprints to the approval: a difference is refused,
with nothing asked, nothing charged and nothing written into the ledger. That
checks the inputs, not what is sent.

**What holds what is sent: a sending process of its own (the owner's
decision of 4 December 2026).** Five rounds of checks of what the engine's
own process, its Node and its model client might do to a request (headers
the client adds, variables, Node's options and configuration files, proxies,
TLS key logs) showed the gap was structural: a check in a process can only
look at what that process will do. The owner chose "a dedicated process with
a known executable, fixed arguments, a minimal allow-listed environment and
an isolated working directory". So a request is written by a process that
does nothing else (`src/draft/paid-request/`):

- **How it is started** (`transport.ts`), anew for each attempt of an ask:
  the program is the Node the engine runs under (`process.execPath`: the one
  the owner's shell found for the command, which `--print-model-input` names
  with its version); its one argument is its own script (`child.mjs`), with
  no option of Node's; its environment is empty; its working directory is a
  new, empty one of its own, removed when it ends; no shell. So nothing Node reads from its
  options or its environment reaches it: no `NODE_OPTIONS`, no
  `--use-env-proxy`, `HTTPS_PROXY` or `NODE_USE_ENV_PROXY`, no
  `NODE_EXTRA_CA_CERTS` or `SSL_CERT_*`, no `--tls-keylog`, no
  `NODE_TLS_REJECT_UNAUTHORIZED`, no configuration file, no `--require` or
  `--import`, no `LD_PRELOAD`. It is handed the key, the body and the approved fingerprint
  the body is held to, as one JSON text on its input, never in its arguments
  or environment. (Not on Windows, where Node's process library copies some
  of the engine's own environment, `PATH` and `SYSTEMROOT` among it, into any
  process it starts: there the sending process would find itself not started
  so and send nothing, and no paid run is opened at all.)
- **What it checks before anything else** (`sender.mjs`): that it was
  started so (no option of Node's, its script as its one argument, nothing
  in its environment, no channel to another process, an empty working
  directory);
  then (`rules.mjs`) that the key can be written into a request as it is
  (letters, digits, `-` and `_`), and that the request made of the body is
  the approved one: the first ask's, whose fingerprint is
  `modelInputSha256`; or the repair's, whose body is one as the engine
  builds it (its bytes exactly what JSON writes of it, its `notKept` a list
  of `{ id, line, reasons }`) and whose request, with that list put back as
  the fixed text, has the fingerprint `modelRepairTemplateSha256`. A request
  that fails is not sent, is charged nothing, and says why in fixed words.
  (Of that list it checks the shape alone. Which ids, lines and reasons it
  holds is the engine's own doing, before it hands the body over: the
  sending process is not a second check of them.)
- **What it sends**: it opens one connection, to `api.anthropic.com` on
  port 443, over TLS 1.2 or later, offering HTTP/1.1 alone, verified against
  the certificate authorities Node carries with it (`tls.rootCertificates`,
  not the machine's) and the host's name, without a proxy. Once it is
  connected, it writes that it is sending; once that is written out (and
  before, no byte of the request), it writes the exact bytes the fingerprint
  is of, with the key in its one place, and passes back, unread, what the
  API answers. One that cannot connect, or whose connection is not verified,
  says so in fixed words: nothing of the request left it, and nothing is
  charged. It writes no log, no file, no error text.
- **The rules are one piece of code.** `rules.mjs` builds the request that
  is printed, the one that is fingerprinted for the approval, and the one
  the sending process writes: plain JavaScript that imports `node:crypto`
  alone. The sending process's files import each other and Node's own
  `fs`, `tls` and `crypto`, nothing else (a test holds them to that).
- **The engine's own process** still builds the body (with the model client)
  and reads the answer: the client is given everything in code (the
  address, no headers of its own, no retries, no tracing, no logging) and a
  key that is not the key. Of what it would send, only the body is taken,
  and only of a `POST` to `https://api.anthropic.com/v1/messages` with
  nothing after it; its headers and whatever else it asks of the connection
  are never sent. The answer is read back as HTTP/1.1 (a length, chunks, or
  to the end of a connection that ended as it should; no encoding but
  `identity`) into what the client reads. A request is handed over at most
  once per attempt, and one the sending process did not send is taken back:
  not counted, not charged, not tried again. Not sent: one it refused in its
  own words, one it could not connect for, and one whose process could not
  be started or ended before it wrote a whole first line. A first line that
  is anything else is not its own: what was sent is not known, so the
  attempt is counted and charged at its worst case, as a lost connection
  is.

A test starts the real sending process with each of the things it must not
be started with (an option of Node's, a second argument, a variable, a file
in its working directory) and holds that it refuses; and holds, through the
sending code connected to a stand-in API, that what reaches the API is
byte for byte the printed request with the key in its place.

The client is pinned to the version installed (`@anthropic-ai/sdk` 1.10.0):
another version is a change to review. Besides, the model proposer builds
each ask before it asks and does not ask one that is not the approved one;
and drafting refuses a model proposer whose fingerprints are not the
approval's.

**What in the environment refuses a run.** The client reads some variables
of the environment whatever it is given in code (its custom headers), and
others where it is not given a thing (its address, a token, a profile, its
tracing). None of that can reach the API now (the client's own request is
never sent, only its body is taken), but a paid run is still refused while
they are set, so that a run is never made under settings that say it goes
elsewhere. A paid run is refused, before anything is written into the ledger
or sent, while any of these is set, whatever its value (empty included), by
name and never by value: `ANTHROPIC_BASE_URL`, `ANTHROPIC_CUSTOM_HEADERS`,
`ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_PROFILE`, `ANTHROPIC_CONFIG_DIR`,
`ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_WORKSPACE_ID`,
`ANTHROPIC_IDENTITY_TOKEN`, `ANTHROPIC_IDENTITY_TOKEN_FILE`,
`ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID`,
`ANTHROPIC_SCOPE`, `ANTHROPIC_OPEN_TELEMETRY`,
`ANTHROPIC_OPEN_TELEMETRY_PROPAGATION`,
`ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE` and
`ANTHROPIC_OPEN_TELEMETRY_TRACES_MAX_CONTENT_BYTES`
(`--print-model-input` names them). Read by the client and not listed:
`ANTHROPIC_LOG` (its logging is off in code), `ANTHROPIC_WEBHOOK_SIGNING_KEY`
(it checks no webhook), the variables of its worker for hosted environments
(not run here), and `HOME`, `XDG_CONFIG_HOME`, `APPDATA` and `USERPROFILE`,
read only by the credential lookup that a key given in code skips. A test
holds the list to every variable the installed client reads. (Since the
owner's decision of 4 December 2026, evening, every name of the command's
environment but `ANTHROPIC_API_KEY`, `HOME` and `PATH` refuses a paid run in
any case: "Starting a paid run", below. The list still says why these
names are refused by name, with their own words.)

**Starting a paid run.** The owner decided on 4 December 2026 (evening):
"Approve refusing paid execution whenever NODE_OPTIONS is set. Ensure the
parent process holding the API key also starts in a clean environment.
Document that an already-compromised process or host remains outside this
protection." So a paid run is refused, before anything is written into the
ledger or sent, while `NODE_OPTIONS` is set, whatever its value (an empty
one too), and while the command's environment holds any name but
`ANTHROPIC_API_KEY`, `HOME` and `PATH` (and, on macOS, the one name the
system adds itself, `__CF_USER_TEXT_ENCODING`, with a value of its own
form). Each other name is said, with any character that could move the
terminal shown as `?`; no value is printed. Nothing in a paid run reads
`HOME` or `PATH` once it has started: they are allowed because almost every
shell sets them.

The key must not be put on a command line to do this. A form such as
`env -i PATH="$PATH" HOME="$HOME" ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY" node ...`
puts the key's value in the arguments of `env`: on Linux every account can
read a process's arguments (`/proc/<pid>/cmdline`), and exec auditing
(auditd, eBPF tools, the endpoint security of a managed Mac) records them,
often off the machine. Two forms keep it off any command line, and both
were checked to give the command exactly the three names from an ordinary
environment. Where the shell was started with a name that is not a shell
variable's (one with a `-` in it, say) or with an exported variable marked
read-only, the bash form cannot remove it; the command is then refused, the
name said, and nothing is sent:

- **The key stays in the shell's environment** (bash), started from
  `packages/agent`:
  `( for n in $(compgen -e); do case $n in PATH|HOME|ANTHROPIC_API_KEY) ;; *) unset "$n";; esac; done; exec "$RP_NODE" --import tsx src/cli.ts draft-checks ... )`,
  with `RP_NODE` set, not exported, to the path of the Node to run (a
  variable the loop unsets, such as an exported `NODE`, which npm sets,
  would leave the command with no Node to start; `--print-model-input` prints the
  one it ran under). The key is where it was before: in the environment,
  which the owner's account can read and no other. `compgen` is bash's;
  zsh, macOS's own shell, needs a form of its own, not checked here.
- **The key in a file of Node's** (any shell):
  `env -i PATH="$PATH" HOME="$HOME" "$RP_NODE" --env-file=<file> --import tsx src/cli.ts draft-checks ...`,
  with `<file>` holding the one line `ANTHROPIC_API_KEY=...`, readable by
  the owner's account alone. The key is then also on disk, and the file is
  one more argument the owner checks: Node applies a `NODE_OPTIONS` it
  finds in such a file (which then refuses the run).

Which form is used on the owner's machine is the owner's decision: the
exact command is put to the owner with the request to approve spending,
before any paid run. Ways of starting it that add names of their own are
refused, safely: `npx`, `npm run`, the `releaseproof` command (whose first
line runs `npx`), and a version manager's shim for `node` (a shell script
that adds `PWD` or `SHLVL`). So the Node is named by its own path, not
found through such a shim.

**What it does not protect against.** The sending process holds the request
to the approval against any setting of the engine's process that Node or the
model client reads (its options, its environment, a configuration or
environment file of Node's): none reaches the sending process. It does not
hold against code running in the engine's process (below), nor against:

- **a compromised machine**: an operating system, a Node binary, or the
  engine's files on disk (`rules.mjs`, `sender.mjs`, `child.mjs` among them)
  that were tampered with. The sending process trusts the Node it is started
  with and the files it loads, and so does Node's reading, at start and
  whatever its environment, of the machine's own OpenSSL configuration file
  (its `nodejs_conf` section, where the file has one);
- **a compromised engine process**: the process that runs the command holds
  the key and builds the body. Code that runs in it can read the key, and can
  start a process of its own that sends anything with it, or change how the
  engine starts the sending process: code Node is told to load into it, by
  `NODE_OPTIONS` inherited from the shell, by its own options (`--require`,
  `--import`, a loader, a debugger attached by `--inspect`), or by a
  configuration or environment file of Node's named on its command line
  (`--experimental-config-file`, `--env-file`, after the script too), which
  can then hide its own argument from the engine; or the engine itself,
  changed. The sending process holds what is sent through it, not what else
  such code does. So, as the owner decided on 4 December 2026 (evening:
  "Approve refusing paid execution whenever NODE_OPTIONS is set. Ensure the
  parent process holding the API key also starts in a clean environment"),
  a paid run is refused while `NODE_OPTIONS` is set, whatever its value, and
  while the command's environment holds any name but `ANTHROPIC_API_KEY`,
  `PATH` and `HOME` (and, on macOS, the one name the system adds, with a
  value of its own form). Each other name is said, never its value
  ("Starting a paid run", above). The refusal over `NODE_OPTIONS` catches a
  setting left there by accident: code it loaded has run before any check,
  and can hide itself. Its options are not refused (`--import tsx` is one, and loads the
  engine's TypeScript), so the owner still checks the command line they
  run, every argument of it, before the script and after `--`. And none of
  this reaches a process or a machine that is already compromised: code
  that ran in the engine's process before it could check anything, or a
  tampered Node, is outside it;
- **other processes of the owner's account while the run lasts**: any of
  them can read the key from the engine process's environment, attach a
  debugger to either process (a signal starts Node's inspector), or trace
  them. So a paid run is made with nothing else running as that account
  that the owner does not trust: no agent, above all;
- **the Node it runs under**: the one the shell finds for the command.
  `--print-model-input` names its path and version;
- **the certificate authorities Node carries**: the API's certificate is
  verified against Node's own list, as that version of Node was built. A
  certificate authority on that list that issued a false certificate for
  `api.anthropic.com` could, with a hold on the network, read and change a
  request;
- **what the API does with a request**: the approval fixes what is sent,
  not what the model replies; a reply is judged as any other.

A machine that reaches the internet only through a proxy, or that inspects
TLS with a certificate authority of its own (this project's cloud sandbox
does both), cannot make a paid run: the sending process uses neither, by
design, and says it could not connect, with nothing sent or charged. No paid
run is made on Windows (above). So the owner runs a paid call on their own
machine (Linux or macOS), in their own terminal, with their key given for
the one command.

**What the file and the ledger do not do.** The approval file records the
owner's decision and binds it to one run's inputs; it does not prove who
wrote it. Anything that can write files as the owner's account could write
one, and could delete or rewrite the ledger. A paid call needs the owner's
API key, so it stays the owner's own only while that key is in no
environment an agent runs in: the owner gives it in their own terminal, for
the one command. If the key is in an agent's environment (a shell profile,
say), the approval file is no barrier, and only the ledger bounds what is
spent. That no agent working on this project writes an approval file is a
rule of conduct, not something the code enforces. A signature by a key of the owner's (as criteria approvals
have, `src/remote/authority.ts`) would close that gap, and is the owner's
decision to ask for.

## Limits

- **What is asked is what can be asked without a page.** The runner's rules
  for a binding are asked here; what the runner finds out only by carrying a
  check out is not: whether an element is there, alone, displayed and a
  place a value is shown, whether a write is the one expected. A draft that
  is kept and approved can still end unverified for any of those.
- **Asking the runner's rules loads the runner's file**, and with it the
  browser library that file brings in. Nothing is started: no browser is
  launched from this module, and a test holds that it names nothing of the
  runner's but the two rule functions.
- **A proposer is waited for two minutes each time it is asked** unless
  another time is given (`timeoutMs`). One that has not answered by then has
  said nothing: every line code knows no reason for comes out `no-answer`.
- **What the inventory does not list cannot be drafted.** An inventory
  taken the ordinary way opens each page with nothing stored and no setup.
  Elements that are only there for a signed-in session, or after a step,
  are not in it, and a proposal that names one is not kept. One taken after
  an approved check's journey has them, through the stricter filter, and a
  draft of it is a proposal only as a check carried out after that journey,
  with the journey given (above). Elements whose locator holds a digit
  are not listed either.
- **A write a step expects must be to a path of a page the inventory took.**
  An application that takes its writes at other paths cannot be drafted for.
- **No requests passed over and no error answers tolerated.** An application
  that needs either in a binding needs a person to write it.
- **One line, one quote.** A statement that runs over several lines is
  quoted by the one line named; the engine then asks the approver whether
  the lines around it change what it says.
- **Words near an element are a page's own.** A hostile page can put any
  words there, and so steer a suggestion to a wrong element of that page.
  It cannot steer one to another page, another host, or an element that is
  not listed. The approver's review and the runner's own rules stand
  against a wrong element; nothing here does.
- **What a model's draft is judged against is what it is shown, but for
  one thing.** Of an inventory this engine wrote, every locator listed is
  one that can be listed (`listable`), and a model is shown those, less
  fields of a secret kind and, of pages read signed in, what the strict view
  leaves out; its drafts are judged against exactly that. An inventory
  written by hand could hold a locator that cannot be listed: a model is not
  shown it, but drafting cannot ask `listable` (the inventory's module is not
  one drafting may load) and judges a draft that names it as naming an
  element that is there, so the reasons handed back for it can say that it
  is there. An inventory's own hash does not show what wrote it: a paid run
  of one written by hand is the owner's to approve, by that hash.
- **A reason of a proposer's is kept as it is**, if it is one line of plain
  text of at most 500 characters. It is the proposer's, it establishes
  nothing, and it is not looked through for anything.
- It was built and tested with inventories written by hand and synthetic
  statements. It has not been used with an inventory taken of a real
  application, and no model has been asked anything.

## Decided by the owner (2 December 2026)

Both questions this module had left open were ruled on by the owner on
2 December 2026 (verbatim on RPAI-33, comments 10180 and 10181):

1. **Where a condition's value may come from.** From owner-approved
   requirements, signed configuration or independently observed runtime
   state. The AI may propose a value but never invents one. Today the first
   source is built (`quote` and `line`); a value of the proposer's own stays
   in `needsConditionValue` (or with a journey in `needsJourneyApproval`)
   for a person to confirm or replace.
2. **Pages that need a state to show their elements.** AI drafting starts
   with pages that need no prior journey. Multi-page tests come later,
   through setup journeys that a person approves explicitly; the AI does not
   invent credentials, permissions or business expectations. The synthetic
   shop's signed-in cart and loyalty-points journey is the first such
   journey to build, after the first demonstration works. Until a way for a
   person to approve a journey is built, any draft with a step that types or
   presses is listed in `needsJourneyApproval` and is never a proposal.
