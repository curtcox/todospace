# Security

What protects an instance, where each protection lives, and what is not there yet. PLAN §7 and §11
hold the design. Report a problem privately to the instance's owner, not in a public issue.

## Who may do what

| Boundary | How it is kept |
|---|---|
| Who is calling | `worker/src/auth/`: devicebasedauth.org credentials verified offline (DPoP proofs work once), a browser session, or in local mode a name. Local mode's names, its pretend issuer and `/dev/*` answer only in local and test environments. |
| Which organization | `requireAccess` (`worker/src/directory/access.ts`), called by the one operation runner for every operation that names an organization, on every surface. An organization is private unless an owner makes it public (`set_visibility`). |
| Public organizations | Making one public takes its name and a fresh approval. Anyone may then read a copy of its tasks, made field by field (`worker/src/org/public.ts`) and kept apart from the organization, which visitors never reach: nothing of its people, workers, notes, evidence, events, alerts or spending, nor reports not yet accepted. Someone signed in who is no member may call only the operations marked `outsiders` in the operation list, as far as their own credential allows, and pays for that themselves; their calls are counted apart from its members'. They may report one task at a time, by its title, body and a queue an owner has opened, and read or cancel what they themselves reported. A report is given to no worker until an owner accepts it (`accept_task`), says that no member vouches for it (`by_outsider`), and is limited by the day; an owner can block its reporter: `worker/src/org/outsiders.ts`. |
| What there | The member's roles, queues and the capabilities they may offer, the first two intersected with the credential's grants: `reachIn` (`worker/src/auth/principal.ts`). |
| What only some may do | An owner can declare a capability that only the members they name have (`only_members`, by account), only people (`people_only`), or both: nobody else gets such a task, answers it or finishes it, whatever they are granted, and by no name that implies it (`requireTheirs`, `worker/src/org/vocabulary.ts`). An agent with an account of its own is a member apart from its owner. A person is a browser session, or a credential whose device was enrolled as a person's own (phone, tablet, computer); an agent is any other. |
| An owner's changes | Each needs a fresh approval (step-up): the scopes marked `stepUp` in `spec/src/actions.ts`, asked for in one place by the operation runner (`worker/src/run.ts`). A device's comes from devicebasedauth.org, for that exact call and once; a grant that names nobody to approve is refused. In a browser, signing in within the last 10 minutes is one. So a stolen session or device key alone cannot change members or policies. |
| Finishing sensitive work | An owner can mark a queue so that reporting a task there done or decomposed, or moving it out, needs such an approval too (`requireApproval`, `worker/src/org/queues.ts`). |
| Others' tasks | Cancelling, reopening or changing a task, or what it waits for, is for whoever reported it. The scope `admin:tasks`, from an owner's role and their credential both, reaches the rest, and alone may say that something outside has happened, which frees every task waiting for it (`forOthers` in the operation list; `worker/src/org/upkeep.ts`). |
| Another organization's tasks | A task may wait for one of another organization on the instance. The system looks at that one only if whoever said so may read it there, as a member and with that credential, and asks at each look whether the member still may. It learns the task's state and nothing else, and someone who may not read it is not told so (`worker/src/directory/access.ts`, `worker/src/durable/elsewhere.ts`). |
| Whose money | An owner can have only their own account pay (`start_paying`), with a fresh approval, and it stops when they are no longer an owner. Only they are told what is left of their allowance. Budgets, for the organization and each member, are checked with every charge (`worker/src/org/money/`). When the ledger cannot be asked, what costs is refused. |
| Someone who leaves | Removing a member or revoking a credential takes back its leases and ends its held calls and streams. Invitations stop working when whoever made them may no longer invite. |

## Input

- Every input is checked against its operation's schema, which refuses unknown fields. Fields are looked up as own properties only.
- Bodies are read up to a limit (`worker/src/body.ts`).
- Calls a minute, new tasks, waiting calls, organizations and open invitations are limited (`worker/src/limits.ts`; the organization's object keeps its own).
- SQL is bound, and each table's SQL is in one file (lint rules).
- Text shaped like a credential is refused in reported work and removed from reports on a lease (`worker/src/analysis/secrets.ts`). It finds well-known formats, not passwords.
- Each event in an organization names the caller and the credential used, and so does the record of changes to its members and invitations (`directory_events`, `worker/src/directory/record.ts`). Managers and owners read the first with `list_events`, owners the second with `list_member_changes`.
- Task text is data. MCP instructions, prompts, `llms.txt` and WebMCP annotations say so.

## On the way

- An instance whose address is https answers nothing over plain HTTP but where to go instead (`worker/src/https.ts`). A page, or anything else read without a credential, is redirected. A call that carries a credential, or changes anything, is refused with the reason `plain_http`, so that its sender notices and replaces the token. The website's scripts and styles (`/assets/*`) are the exception: Cloudflare sends them without the Worker, and they are the same for everyone.
- `Strict-Transport-Security` tells browsers to come to this host over HTTPS for a year. It says nothing of the domain's other hosts, which are for its owner.

## Browsers

- The session cookie is HttpOnly, SameSite=Lax and `__Host-` over HTTPS. It counts only with a header that other sites' pages cannot send.
- The website's files carry a content security policy (`ui/public/_headers`): only its own scripts, and no framing.
- No CORS headers are sent, so another site's page can read nothing, except the app manifest (`/.well-known/256t-app.json`), which says the same to everyone.
- Another app may send someone here to choose or report a task (docs/callbacks.md). The page shows that app's origin and what it will be sent, and nothing is sent, or reported, but by a click.
- MCP also checks `Origin`.

## Secrets

- Session tokens and invitation codes are kept as hashes only. The exception is a reply kept for `Idempotency-Key` retries, which holds a new invitation's code for 24 hours.
- No secret is in the repository or in rendered configuration. `DBA_API_KEY`, which asks devicebasedauth.org to decide, is set as a Worker secret; without it, grants only DBA can decide give nothing. `TALLY_KEY`, which charges accounts in tally, is another; without it, whatever costs is refused.

- The SubEtha tokens an owner gives, for alerts (docs/alerts.md) and to wake workers (docs/wake.md), must be used again, so they are kept encrypted (`worker/src/sealed.ts`: AES-256-GCM, bound to its organization) with the Worker secret `SEALING_KEY`. They are in no reply, event, export or log. Without that secret none is taken. The database alone does not give a token away, but whoever has the Worker's secrets too can read it: limit each to its topic, with a daily cap. The HashBin key an owner gives to publish long results (docs/results.md) is kept the same way: limit it to writing content, with a monthly limit. A worker's own token, to listen with, never comes here: the worker says which SubEtha it goes to, whatever an instance answers.

## Not there yet

- A program that uses a person's own device credential, such as an agent run in their terminal and signed in as their computer, counts as that person. Enroll agents as agents, or give each an account of its own.
- What a member publishes with `publish_content` is public for good, wherever it is linked. Text shaped like a credential is refused, in a file too unless it is packed (a zip, a PDF) or a picture, and an owner sees who published what (`content.published` in `list_events`); nothing else in it is checked. No member can publish until an owner gives a key. An audit snapshot (docs/audit.md), which an owner turns on, publishes only a hash of the events, by which an owner can find that one was changed, by whoever runs the instance too. An export published with `todospace export --publish` is encrypted before it leaves the owner's computer (AES-256-GCM, a new key each time, `cli/src/sealed-export.ts`): whoever has its key file can read it, and todospace and HashBin can't.
- What was read while an organization was public cannot be taken back. Making it public shows what was written while it was private, ids of those who worked there included.
- A credential with a scope on every organization (`*`) may spend its account's allowance in any public one. Its allowance in tally is the limit; grant an agent only the organizations it is for.
- An approval comes from the account that holds the credential, so an account whose owner approves everything is no safer. Local mode asks nobody.
- A question to devicebasedauth.org for an organization nobody pays for, or whose payer has no money left, costs the instance's owner when the operation asked about is free. The limit on calls a minute bounds it.
- An organization nobody pays for keeps what it has, at the instance's cost. It cannot add to it.
- `export_organization` gives an owner's credential everything at once. It only reads, so it needs no fresh approval: a stolen owner's session could already read the same list by list. A credential can be granted without `export:read`.
- A deleted organization is kept for 30 days at the instance's cost, for its owners to bring back; nobody pays for it, and nobody can add to it. After that its rows are erased from the directory and its own object. Not erased by it: replies kept a day for retries, what tally keeps of the payer's account, copies anyone exported, and the platform's own backups, which Cloudflare lets the instance's owner restore a database from for up to 30 days more.
- `create_organization` and `accept_invitation` need a credential but no scope, so a credential limited to little may still make or join an organization for its account. It gains nothing there beyond its own grants.
- Calls without a valid credential are not counted. They cost a signature check at most, and are left to Cloudflare's own protection.
