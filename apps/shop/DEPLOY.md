# Deploying the public test shop

The shop in this folder can run on the internet as **https://releaseproof-testshop.fly.dev**, for Quick tests: a
customer gives ReleaseProof the address and some acceptance criteria, and ReleaseProof tests it as it would any
outside website. This file is for the owner. Like `FAULTS.md`, it is never given to anything that drafts or carries
out checks, and neither file goes into the shop's image.

What is deployed:

- the shop built for production (`next build`, then `next start`), run as an unprivileged user;
- never in test mode: the test fixtures under `/api/test` answer 404, so nobody can make or reset accounts that way;
- a fresh database each time the machine starts, with the four products and no customers. Accounts and orders people
  make last until the machine stops, which it does by itself when nobody has used the shop for a few minutes;
- the planted faults you choose (`FAULTS.md`), set as a Fly secret, so the choice is not in the image or the
  repository;
- the site token you choose, served at `/.well-known/releaseproof.txt` (404 when there is none).

It runs in London (`lhr`) on one small machine (shared CPU, 256 MB) that stops when idle and starts on the next
request. Settings: `fly.toml`. Image: `Dockerfile`. Deployment: the **Test shop deploy** workflow
(`.github/workflows/testshop-deploy.yml`), which you start by hand.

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
   one lasts 30 days, as the runner's tokens do, and steps 3 and 4 are repeated when it runs out.

   ```bash
   fly tokens create deploy -a releaseproof-testshop --name "test shop deploy (GitHub Actions)" --expiry 720h
   ```

4. **Store it in GitHub** as the repository secret the workflow reads. Paste the token when asked; it is not shown
   or kept anywhere else.

   ```bash
   gh secret set FLY_TESTSHOP_DEPLOY_TOKEN --repo ihsansengun/ReleaseProof
   ```

   A stronger choice, which is yours to make: keep it as a secret of a GitHub environment that only `main` may use,
   with you as its required reviewer, and add that environment to the workflow's job. Then even a change to the
   workflow on another branch cannot reach the token, and every deploy waits for you.

5. **Deploy.** On GitHub: Actions → **Test shop deploy** → Run workflow, on `main`, with:

   - **faults**: the faults to switch on, as names from `FAULTS.md` separated by commas (for example
     `search-letter-case,cart-quantity-one-removes`); `none` for a correct shop; `keep` to leave them as they are.
   - **site_token**: the token the dashboard gives you for this site; `none` to serve none; `keep` to leave it.

   The workflow checks both, builds the image, runs it once on GitHub's machine with every fault on to make sure
   nothing it serves names a fault or offers source maps, then sets the faults and token on Fly, deploys exactly
   that image and checks the live shop: the right commit, not in test mode, the token served.

   The repository is public, and so are the workflow's logs. The workflow never prints the faults or the token.
   GitHub does keep a run's inputs with the run, and may show them to people who can see the run, so if even the
   choice of faults should stay off GitHub, set it from your own machine and deploy with `keep`:

   ```bash
   fly secrets set --stage -a releaseproof-testshop SHOP_PLANTED_FAULTS=search-letter-case,price-sort-text
   ```

   Then run the workflow with **faults** set to `keep`. (Anyone can read `FAULTS.md` in this repository; what is
   private is which of them are on.)

## Afterwards

- **Change the faults or the token:** run the workflow again. A deploy restarts the machine, so the database starts
  afresh.
- **Renew the token** every 30 days: steps 3 and 4. Revoke the old one with `fly tokens list` and
  `fly tokens revoke <id>`.
- **Stop it for now:** `fly scale count 0 -a releaseproof-testshop --yes`. The address then answers with an error
  until the next deploy. Nothing is charged but the stored image (below).
- **Remove it for good:** `fly apps destroy releaseproof-testshop`, then delete the `FLY_TESTSHOP_DEPLOY_TOKEN`
  secret in GitHub.

## What it costs

Estimates, made the way `docs/HOSTED-RUNNER.md` in the dashboard makes them: RAM at $6 per GB a month, CPU prices
from memory, and everything multiplied by 1.25 for London's regional pricing. Fly's pricing page could not be read
from here, so compare with it, and with the usage Fly's dashboard shows, after the first week.

| Item | Estimate |
| --- | --- |
| The machine (shared CPU, 256 MB) while it runs | about $2.45 a month if it ran all month, so about $0.003 an hour. |
| A Quick test against it | The machine wakes for the test and stops a few minutes after the last request: about 10 to 30 minutes, so about $0.001 to $0.002 a test. |
| The machine, stopped | Its stored disk (the image, about 0.7 GB) at about $0.15 to $0.20 per GB a month: about $0.10 to $0.14 a month. |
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
