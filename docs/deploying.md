# Deploying an instance

An instance is described by a file kept outside this repository (PLAN §6.4), copied from
[examples/instance.example.json](../examples/instance.example.json).

## Before you start

To try todospace on your own machine, `pnpm dev` needs no account, and has stand-ins for what is below.

**Your instance needs a name of its own**, as `namespace` in its instance file, such as `mytasks`: small letters, digits and
hyphens, from a letter, 32 at most. The issuer has it before the colon of each action it grants (`mytasks:work:ask`), and tally
as the service it charges for. Each gives a name to one site only, and `todospace` is todospace.org's at the public ones:
without your own, registering is refused with `namespace_taken`. Choose it before you deploy. The issuer keeps the name a site
registered with, and credentials given under another stop working.

**It needs a tally that will take it.** Without one, whatever costs is refused, which is nearly everything. Either ask the
operator of the public one to register your service, or run your own, with an issuer of your own
([device-based-auth](https://github.com/curtcox/device-based-auth/blob/main/docs/ops/self-hosting.md),
[tally](https://github.com/curtcox/tally/blob/main/docs/SELF_HOSTING.md)), named as `DBA_ISSUER` and `TALLY_ORIGIN` in the
instance file's `vars`. The setup below asks for actions named `tally:…`, so a tally of your own with the public issuer, where
it must have another namespace, has to be given its service and allowance by hand.

Nobody has yet followed this guide to the end on a fresh account (`^self-host` in [TASKS.md](../TASKS.md)).

It takes:

- A Cloudflare account with Workers Paid, and a domain whose DNS is there.
- An account at the issuer, with a device that can approve. `dba whoami --json` shows its id, `user_…`, as `credential.acct`.
- Node 22.21 or later, pnpm, and git 2.29 or later, since this repository uses SHA-256 object ids.

Get the code, and keep the instance file beside it, not in it:

```bash
git clone https://github.com/curtcox/todospace.git
```

```bash
cd todospace && pnpm install
```

```bash
mkdir ../todospace-instance && cp examples/instance.example.json ../todospace-instance/instance.json
```

```bash
pnpm --filter @todospace/worker exec wrangler login
```

In the copy, set `host`, `account_id` and `namespace`. The example has no `vars`, which means the public issuer and tally. To see that a
file is right without changing anything at Cloudflare, once it is filled in:

```bash
pnpm run deploy ../todospace-instance/instance.json production --dry-run
```

## Once for each environment

1. Make its database, named as the instance file's `prefix`, and put the id it prints in `d1_id`. The flag keeps Wrangler from
   writing it into this repository's own `wrangler.jsonc`, which is for local mode, and a changed checkout is not deployed. If
   your sign-in reaches several Cloudflare accounts, choose the one in `account_id`:

   ```bash
   pnpm --filter @todospace/worker exec wrangler d1 create todospace --no-update-config
   ```

2. Set `owner` to your account id at the issuer: only that account can register the site there.
3. Deploy it (By hand, below). The host gets its DNS record and certificate from Cloudflare. Until the next steps are done, people
   can't sign in, and whatever costs is refused. Don't look the host up before this: the answer that there is no such name can
   be kept for half an hour, and until then your computer won't find the site.
4. Register it at devicebasedauth.org and at tally, and set the Worker's secrets, from this checkout and signed in to
   Wrangler:

   ```bash
   pnpm todospace instance setup ../todospace-instance/instance.json --env production --fund 5
   ```

   It prints links for the `owner` to approve, and never a secret. It does only what is missing: when it stops, do what it
   says and run it again. `pnpm todospace help instance` lists its flags. It is finished only when its last line says that the
   instance has an allowance. Stopped before that, it can leave a site where people sign in and make organizations, but every
   report of work is refused with `this instance is not set up to charge`: run it again. What it does, in order:

   | What | How | Without it |
   |---|---|---|
   | `SEALING_KEY` | Any long random text, made here | No organization can have alerts sent, workers woken, or long results published |
   | The site, at devicebasedauth.org | `dba audiences setup`, which reads `/.well-known/dba-audience.json` from the deployed site | No one can sign in |
   | `DBA_API_KEY` | `dba keys create`, straight to the Worker, for asking for decisions about this site only | No device or agent can make an owner's change; a browser can |
   | `TALLY_KEY` | tally shows it once, to its operator (below) | Whatever costs is refused |
   | An allowance at tally | With `--fund`, that many dollars from the owner's balance there, if the instance has none | The same, for what the owner pays for |

   Only tally's operator can register a service there (`POST /v1/admin/services`), by the instance's `namespace`. If that is you,
   add `--tally-operator` with your dba profile for it, and set `TALLY_OPERATOR_KEY`. If not, ask them for the key, and give it
   to the Worker yourself, as the command says.

To hear of the instance's own faults, and of what people say is wrong, set `problem_reports`
([problem-reports.md](problem-reports.md)). Without it none are sent.

Any of these can be done by hand instead, a secret with:

```bash
openssl rand -base64 48 | pnpm --filter @todospace/worker exec wrangler secret put SEALING_KEY --config ../build/instances/production/wrangler.jsonc
```

Changing `SEALING_KEY` later makes the tokens already kept unreadable: owners give them again.

## Each time main changes

For the hosted instance, or a fork of your own with Actions turned on. Without one, pull and deploy by hand (below).

There is no staging: CI (`.github/workflows/ci.yml`) deploys every push to main to production once its tests pass, exactly
the commit they passed on. If they fail, production stays as it was. A pull request is tested and never deployed. Runs on
main go one at a time; when several pushes arrive during one, only the newest is tested and deployed.

**A change of the database's migrations waits for a person.** Cloudflare gives the right to change a database for a whole
account, and a deployment rarely needs it, so the two have a token each, in an environment of the repository each, both
limited to the branch main, so that no other branch's workflow can read them:

| Environment | Job | When | Secrets |
|---|---|---|---|
| `production` | `deploy` | Every commit that passes the tests | `CLOUDFLARE_API_TOKEN`: an API token of the account for the instance's Worker alone, role Editor, and with Workers Routes Write on its host's domain alone. Without the second, the code is uploaded and then the job fails with "The zone does not exist on your account", since each deployment names the host again. `INSTANCE_FILE` |
| `production-database` | `migrate`, before it | Only when `worker/migrations` differs from the commit last deployed from here, or that can't be told. It waits until a required reviewer approves it | `CLOUDFLARE_D1_TOKEN`: an API token with D1 Edit for the account. `INSTANCE_FILE` |

`INSTANCE_FILE` is the instance file's text, with an environment named `production`. Set it again in both whenever the file
changes. A job fails, naming what is missing, without its secrets, and nothing is deployed when `migrate` is refused or fails.

Make the second environment under Settings, Environments: required reviewers, yourself; deployment branches, main only. **GitHub makes a missing
environment by itself, without a reviewer**, so do this before you give it a token. Then set the secrets:

```bash
gh secret set CLOUDFLARE_API_TOKEN --env production
```

```bash
gh secret set INSTANCE_FILE --env production < ../todospace-instance/instance.json
```

```bash
gh secret set CLOUDFLARE_D1_TOKEN --env production-database
```

```bash
gh secret set INSTANCE_FILE --env production-database < ../todospace-instance/instance.json
```

The run that waits says which migrations differ, in its summary. Later pushes wait behind it. Refuse it to let a newer commit
through, which then asks for the same migrations and its own. An approval is no more than GitHub's: whoever acts as the reviewer there
can give it, a program with their sign-in included.

The Worker's own secrets (above) stay at Cloudflare, and a deployment keeps them.

## By hand

The first time, or when GitHub can't:

```bash
pnpm run deploy ../todospace-instance/instance.json production
```

It needs a sign-in, or a `CLOUDFLARE_API_TOKEN`, that may do both halves; `--only database` and `--only worker` do one. Either
way, it deploys only what is committed, applies the database's migrations first, and names the commit in the version's
message. The Worker already there runs with the new schema until the upload, so a migration may take away only what no
deployed version uses.

To go back, revert the commit on main. `wrangler rollback` is quicker, and lasts until main next changes. It returns to an
earlier version of the Worker, not of the database: check first that no migration since took away what that version reads.

## Check it

With your own host:

```bash
curl https://tasks.example.com/health
```

It says `"ok":true`, which means only that the Worker runs, not that setup finished. The Worker should have all three secrets:

```bash
pnpm --filter @todospace/worker exec wrangler secret list --config ../build/instances/production/wrangler.jsonc
```

Then sign in, make an organization, and report a task and finish it. Whoever makes an organization pays for it,
from an allowance at tally: `--fund` gave the owner's. [cronly.md](cronly.md) sets up its daily digest.
