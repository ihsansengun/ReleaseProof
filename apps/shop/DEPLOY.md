# Deploying the public test shop

The shop in this folder can run on the internet as **https://releaseproof-testshop.fly.dev**, for Quick tests: a
customer gives ReleaseProof the address and some acceptance criteria, and ReleaseProof tests it as it would any
outside website. This file is for the owner. Like `FAULTS.md`, it is never given to anything that drafts or carries
out checks, and neither file goes into the shop's image.

What is deployed:

- the shop built for production (`next build`, then `next start`), run as an unprivileged user;
- never in test mode: the test fixtures under `/api/test` answer 404, so nobody can make or reset accounts that way,
  and the payment webhook takes only events signed with a key the running shop makes for itself, so nobody outside
  it can mark an order paid;
- a fresh database each time the machine starts, with the four products and no customers. Accounts and orders people
  make last until the machine is deployed again or starts afresh. When nobody has used the shop for a few minutes it
  is suspended, not stopped, so they usually outlast that too (below);
- the planted faults you choose (`FAULTS.md`), set as a Fly secret, so the choice is not in the image or the
  repository;
- the site token you choose, served at `/.well-known/releaseproof.txt` (404 when there is none).

It runs in London (`lhr`) on one small machine (shared CPU, 256 MB) that is suspended when idle and resumes on the
next request. Settings: `fly.toml`. Image: `Dockerfile`. Deployment: the **Test shop deploy** workflow
(`.github/workflows/testshop-deploy.yml`), which you start by hand.

**Suspended, not stopped** (since 11 December 2026). Before each run, ReleaseProof's dispatcher looks for the site's
token at `/.well-known/releaseproof.txt` and gives the site 5 seconds to answer; a site that does not answer has its
verification withdrawn. A stopped machine boots the whole server on the next request, which can take longer than that
on this small machine. A suspended machine resumes from memory, typically in well under a second. Fly bills a
suspended machine as a stopped one: its stored disk only. Fly does not promise that a suspended machine resumes rather
than boots afresh (for example after a host move or maintenance); when it boots afresh, the database starts afresh
too, and a run can still find the shop booting. Patience in the dispatcher with a site that is waking up is proposed
in the dashboard, not yet deployed. Accounts and orders made by runs now usually outlast idle periods; each run signs
up its own new account, and the shop keeps no stock, so one run's data does not change another's. The keys the shop
makes for itself at start (sign-in sessions, payment events) also last until the next deploy or fresh start, not
just a few idle minutes. A sign-in cookie's value carries no expiry of its own (the 8 hours is the browser's limit),
so a copy of one is accepted until then too; the accounts are throwaway test accounts with nothing of worth in them.

## Once: set it up

You need `flyctl` signed in to the Fly organisation the hosted runner uses, and `gh` signed in to GitHub.

1. **Make the app.** An app with no machine costs nothing.

   ```bash
   fly apps create releaseproof-testshop
   ```

2. **Give it its addresses**: a shared IPv4 address and an IPv6 address, both free. Do not leave out `--shared`: a
   dedicated IPv4 address costs about $2 a month.

   ```bash
   fly ips allocate-v4 --shared -a releaseproof-testshop
   fly ips allocate-v6 -a releaseproof-testshop
   ```

3. **Make a deploy token** that can change this app and nothing else. Without `--expiry` it would last 20 years; this
   one lasts 30 days, as the runner's tokens do, and is renewed when it runs out (Afterwards, below).

   ```bash
   fly tokens create deploy -a releaseproof-testshop --name "test shop deploy (GitHub Actions)" --expiry 720h
   ```

4. **Store it in GitHub, in the environment `testshop`**, which only `main` may use. The workflow's job runs in that
   environment, so it gets the token only when it runs from `main`.

   Why an environment, and not a repository secret: anyone with write access to the repository can push a branch
   with a changed copy of the workflow and start it on that branch. The workflow's own "only from main" check is
   part of the copy, so it does not stop that; a repository secret would be given to the copy. An environment
   secret is not: GitHub gives it only to a job on a branch the environment allows.

   Make the environment and its rule first, then store the token in it. (Do this before the first run: a run makes
   an environment it names that does not exist yet, with no rule at all.) Paste the token when asked; it is not
   shown or kept anywhere else.

   ```bash
   gh api -X PUT repos/ihsansengun/ReleaseProof/environments/testshop \
     -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api -X POST repos/ihsansengun/ReleaseProof/environments/testshop/deployment-branch-policies -f name=main -f type=branch
   gh secret set FLY_TESTSHOP_DEPLOY_TOKEN --repo ihsansengun/ReleaseProof --env testshop
   ```

   Or on GitHub: Settings → Environments → New environment `testshop`; under Deployment branches and tags choose
   Selected branches and tags and add `main`; then add the secret `FLY_TESTSHOP_DEPLOY_TOKEN` there.

   Two more things hold it together:

   - **`main` needs branch protection** (a pull request and a review before anything is merged), or someone with
     write access can push a changed workflow to `main` itself.
   - **No repository secret of the same name.** If you stored the token as a repository secret before, delete it
     (`gh secret delete FLY_TESTSHOP_DEPLOY_TOKEN --repo ihsansengun/ReleaseProof`): a copy of the workflow on
     another branch with the environment taken out would still get it.

   You can also make yourself the environment's required reviewer, so that every deploy waits for you to approve
   it. That is your choice; the branch rule is what keeps the token from other branches.

   The weaker alternative, a repository secret (`gh secret set FLY_TESTSHOP_DEPLOY_TOKEN --repo
   ihsansengun/ReleaseProof`, with the `environment:` line taken out of the workflow), gives the token to any branch
   that carries a copy of the workflow. With a deploy token that can only change this app it puts the test shop, not
   the rest of Fly, in the hands of anyone with write access. Use it only if you accept that.

5. **Deploy.** On GitHub: Actions → **Test shop deploy** → Run workflow, on `main`, with:

   - **faults**: the faults to switch on, as names from `FAULTS.md` separated by commas (for example
     `search-letter-case,cart-quantity-one-removes`); `none` for a correct shop; `keep` to leave them as they are.
   - **site_token**: the token the dashboard gives you for this site; `none` to serve none; `keep` to leave it.

   The workflow checks both, builds the image, runs it once on GitHub's machine with every fault on to make sure
   nothing it serves names a fault or offers source maps, then sets the faults and token on Fly, deploys exactly
   that image and checks the live shop: the right commit, not in test mode, no fixtures, no unsigned payment
   events, the token served.

   The repository is public, and so are the workflow's logs. The workflow never prints the faults or the token.
   GitHub does keep a run's inputs with the run, and may show them to people who can see the run, so if even the
   choice of faults should stay off GitHub, set it from your own machine and deploy with `keep`:

   ```bash
   fly secrets set --stage -a releaseproof-testshop SHOP_PLANTED_FAULTS=search-letter-case,price-sort-text
   ```

   Then run the workflow with **faults** set to `keep`. (Anyone can read `FAULTS.md` in this repository; what is
   private is which of them are on.)

## Afterwards

- **Check that it answers in time:** run the **Test shop check** workflow (`.github/workflows/testshop-check.yml`)
  after the shop has been idle. It asks for the site token twice, the way ReleaseProof's dispatcher asks once before
  a run, and fails unless the first answer is a token of the right form within the 5 seconds the dispatcher allows. It
  runs from GitHub's network, not the dispatcher's, and cannot tell whether someone woke the shop first. It holds no
  secret and never prints what was served.
- **Change the faults or the token:** run the workflow again. A deploy restarts the machine, so the database starts
  afresh.
- **Renew the token** every 30 days: step 3, then `gh secret set FLY_TESTSHOP_DEPLOY_TOKEN --repo
  ihsansengun/ReleaseProof --env testshop`. Revoke the old one with `fly tokens list` and `fly tokens revoke <id>`.
- **Stop it for now:** `fly scale count 0 -a releaseproof-testshop --yes`. The address then answers with an error
  until the next deploy. Nothing is charged but the stored image (below).
- **Remove it for good:** `fly apps destroy releaseproof-testshop`, then delete the `testshop` environment in GitHub
  (Settings → Environments), and the token with it.

## What it costs

Estimates, made the way `docs/HOSTED-RUNNER.md` in the dashboard makes them: RAM at $6 per GB a month, CPU prices
from memory, and everything multiplied by 1.25 for London's regional pricing. Fly's pricing page could not be read
from here, so compare with it, and with the usage Fly's dashboard shows, after the first week.

| Item | Estimate |
| --- | --- |
| The machine (shared CPU, 256 MB) while it runs | about $2.45 a month if it ran all month, so about $0.003 an hour. |
| A Quick test against it | The machine wakes for the test and is suspended a few minutes after the last request: about 10 to 30 minutes, so about $0.001 to $0.002 a test. |
| The machine, suspended or stopped | Its stored disk (the image, about 0.7 GB) at about $0.15 to $0.20 per GB a month: about $0.10 to $0.14 a month. Fly bills a suspended machine as a stopped one. |
| Addresses and certificate | A shared IPv4 address, an IPv6 address and the `fly.dev` certificate: nothing. |
| Network | A few hundred KB a test: well under $0.01 a month. |
| Fly's registry | Not known whether Fly charges for it: from nothing to well under $1 a month for the images kept. |
| GitHub Actions | Nothing: the repository is public. |

So, used for tests a few times a day, the shop costs about $0.15 to $0.40 a month. The hosted runner's own estimate
is about $0.10 to $0.80 a month at rest and about $0.003 (at worst $0.008) a run. Together, with a few hundred runs a
month, that stays well inside the $5 budget.

**The worst case.** The shop is a public website: anyone who keeps requesting it keeps the machine awake, up to about
$2.45 a month. Fly's proxy also wakes the runner's dispatcher for any request, at up to about $4.30 a month
(`docs/HOSTED-RUNNER.md`). If both happened all month, the two would pass $5 between them. If Fly's dashboard shows
the shop running for long stretches nobody explains, stop it (`fly scale count 0`, above).
