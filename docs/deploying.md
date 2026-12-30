# Deploying an instance

An instance is described by a file kept outside this repository (PLAN §6.4), copied from
[examples/instance.example.json](../examples/instance.example.json). It needs a Cloudflare account with Workers Paid, and a
domain whose DNS is there.

## Once for each environment

1. Make its database, named as the instance file's `prefix`, and put the id it prints in `d1_id`:

   ```bash
   pnpm --filter @todospace/worker exec wrangler d1 create todospace
   ```

2. Set `owner` to your devicebasedauth.org account id: only that account can register the site there.
3. Deploy it (By hand, below). The host gets its DNS record and certificate from Cloudflare. Until the next steps are done, people
   can't sign in, and whatever costs is refused.
4. Register it at devicebasedauth.org and at tally, and set the Worker's secrets, from this checkout and signed in to
   Wrangler:

   ```bash
   pnpm todospace instance setup ../todospace-instance/instance.json --env production --fund 5
   ```

   It prints links for the `owner` to approve, and never a secret. It does only what is missing: when it stops, do what it
   says and run it again. `pnpm todospace help instance` lists its flags. What it does, in order:

   | What | How | Without it |
   |---|---|---|
   | `SEALING_KEY` | Any long random text, made here | No organization can have alerts sent, workers woken, or long results published |
   | The site, at devicebasedauth.org | `dba audiences setup`, which reads `/.well-known/dba-audience.json` from the deployed site | No one can sign in |
   | `DBA_API_KEY` | `dba keys create`, straight to the Worker, for asking for decisions about this site only | No device or agent can make an owner's change; a browser can |
   | `TALLY_KEY` | tally shows it once, to its operator (below) | Whatever costs is refused |
   | An allowance at tally | With `--fund`, that many dollars from the owner's balance there, if `todospace` has none | The same, for what the owner pays for |

   Only tally's operator can register the service `todospace` there (`POST /v1/admin/services`). If that is you, add
   `--tally-operator` with your dba profile for it, and set `TALLY_OPERATOR_KEY`. If not, ask them for the key, and give it to
   the Worker yourself, as the command says. A tally has one service of that name, so an instance of your own needs a tally
   that has none yet: name it as `TALLY_ORIGIN` in the instance file's `vars`.

Any of these can be done by hand instead, a secret with:

```bash
openssl rand -base64 48 | pnpm --filter @todospace/worker exec wrangler secret put SEALING_KEY --config ../build/instances/production/wrangler.jsonc
```

Changing `SEALING_KEY` later makes the tokens already kept unreadable: owners give them again.

## Each time main changes

There is no staging: CI (`.github/workflows/ci.yml`) deploys every push to main to production once its tests pass, exactly
the commit they passed on. If they fail, production stays as it was. A pull request is tested and never deployed. Runs on
main go one at a time; when several pushes arrive during one, only the newest is tested and deployed.

The job `deploy` needs two secrets, and fails, naming what is missing, without them. Keep them in the repository's
environment `production`, limited to the branch main, so that no other branch's workflow can read them:

| Secret | What |
|---|---|
| `CLOUDFLARE_API_TOKEN` | A Cloudflare API token for this account and zone only: the template Edit Cloudflare Workers, with D1 Edit added |
| `INSTANCE_FILE` | The instance file's text, with an environment named `production`. Set it again whenever the file changes |

```bash
gh secret set CLOUDFLARE_API_TOKEN --env production
```

```bash
gh secret set INSTANCE_FILE --env production < ../todospace-instance/instance.json
```

The Worker's own secrets (above) stay at Cloudflare, and a deployment keeps them.

## By hand

The first time, or when GitHub can't:

```bash
pnpm run deploy ../todospace-instance/instance.json production
```

Either way, it deploys only what is committed, applies the database's migrations first, and names the commit in the version's
message. The Worker already there runs with the new schema until the upload, so a migration may take away only what no
deployed version uses.

To go back, revert the commit on main. `wrangler rollback` is quicker, and lasts until main next changes. It returns to an
earlier version of the Worker, not of the database: check first that no migration since took away what that version reads.

## Check it

```bash
curl https://tasks.example.com/health
```

Then sign in, make an organization, and report a task and finish it.
