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
3. Deploy it (below). The host gets its DNS record and certificate from Cloudflare. Until the next steps are done, people
   can't sign in, and whatever costs is refused.
4. Register it at devicebasedauth.org, from a device your account has let do so (or under Audiences on its website). It reads
   `/.well-known/dba-audience.json` from the deployed site:

   ```bash
   dba audiences setup tasks.example.com
   ```

5. Make the API key that may ask for decisions there, given straight to the Worker once you approve it:

   ```bash
   dba keys create --name "todospace decisions" --scopes authorize --aud tasks.example.com -- pnpm --filter @todospace/worker exec wrangler secret put DBA_API_KEY --name todospace
   ```

   At tally, its operator registers the service `todospace` (`POST /v1/admin/services`), which answers with `TALLY_KEY`, once.
   Whoever pays gives `todospace` an allowance there.
6. Set the Worker's secrets, each from standard input. `SEALING_KEY` is any long random text:

   | Secret | From | Without it |
   |---|---|---|
   | `DBA_API_KEY` | devicebasedauth.org | No device or agent can make an owner's change; a browser can |
   | `TALLY_KEY` | tally | Whatever costs is refused |
   | `SEALING_KEY` | `openssl rand -base64 48` | No organization can have alerts sent, workers woken, or long results published |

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
