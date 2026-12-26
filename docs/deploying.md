# Deploying an instance

An instance is described by a file kept outside this repository (PLAN §6.4), copied from
[examples/instance.example.json](../examples/instance.example.json). It needs a Cloudflare account with Workers Paid, and a
domain whose DNS is there.

## Once for each environment

1. Make its database, named as the instance file's `prefix`, and put the id it prints in `d1_id`:

   ```bash
   pnpm --filter @todospace/worker exec wrangler d1 create todospace-staging
   ```

2. Set `owner` to your devicebasedauth.org account id: only that account can register the site there.
3. Deploy it (below). The host gets its DNS record and certificate from Cloudflare. Until the next steps are done, people
   can't sign in, and whatever costs is refused.
4. Register it at devicebasedauth.org, from a device your account has let do so (or under Audiences on its website). It reads
   `/.well-known/dba-audience.json` from the deployed site:

   ```bash
   dba audiences setup staging.example.com
   ```

5. Make the API key that may ask for decisions there, given straight to the Worker once you approve it:

   ```bash
   dba keys create --name "todospace decisions" --scopes authorize --aud staging.example.com -- pnpm --filter @todospace/worker exec wrangler secret put DBA_API_KEY --name todospace-staging
   ```

   At tally, its operator registers the service `todospace` (`POST /v1/admin/services`), which answers with `TALLY_KEY`, once.
   Whoever pays gives `todospace` an allowance there.
6. Set the Worker's secrets, each from standard input. `SEALING_KEY` is any long random text:

   | Secret | From | Without it |
   |---|---|---|
   | `DBA_API_KEY` | devicebasedauth.org | No device or agent can make an owner's change; a browser can |
   | `TALLY_KEY` | tally | Whatever costs is refused |
   | `SEALING_KEY` | `openssl rand -base64 48` | No organization can have alerts sent, or workers woken |

   ```bash
   openssl rand -base64 48 | pnpm --filter @todospace/worker exec wrangler secret put SEALING_KEY --config ../build/instances/staging/wrangler.jsonc
   ```

   Changing `SEALING_KEY` later makes the tokens already kept unreadable: owners give them again.

7. Until todospace does it itself (TASKS.md, ^https-only): in Cloudflare's dashboard, for the domain, turn on **Always Use HTTPS** (SSL/TLS, Edge Certificates). A Worker's custom
   domain answers plain HTTP too until then.

## Each time

```bash
pnpm run deploy ../todospace-instance/instance.json staging
```

It deploys only what is committed, applies the database's migrations first, and names the commit in the version's message.
Run [the release checklist](release.md) before production. To go back, `wrangler rollback` returns to an earlier version of the
Worker, not of the database: check first that no migration since took away what that version reads.

## Check it

```bash
curl https://staging.example.com/health
```

Then sign in, make an organization, and report a task and finish it.
