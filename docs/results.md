# Passing on what came of a task

What was decided, found or made in one task is often needed by the next. Whoever finishes a task says
what others need of it, and that goes with every task that waited for it, to whoever does that.

## A decision for a person

1. Report the question as a task that `asks`, and have the work wait for it:

   ```json
   {"organization": "org_…", "tasks": [
     {"key": "which", "title": "Which database do we use?", "body": "Load tests: …",
      "asks": {"choices": ["Postgres", "SQLite", "Files"]}, "needs": ["owner-decides"]},
     {"title": "Set up the database", "after": ["which"], "needs": ["ts"]}
   ]}
   ```

   Without `choices` (`"asks": {}`), it takes an answer in words. On the website, tick
   **It needs an answer** where work is reported.
2. Once nothing holds it up, the Work page shows it to those who may answer it, under **Waiting for an
   answer**, and so does the task's own page. They choose one, or give another answer, and can say why.
   Nobody has to take it first. In a program: `list_questions`, then `finish_task` with
   `{"result": {"choice": "SQLite", "text": "One file is enough"}}`.
3. The second task is then ready, and comes with the answer:

   ```json
   "inputs": [{"id": "tsk_…", "title": "Which database do we use?", "state": "done", "by": "…",
     "result": {"choice": "SQLite", "text": "One file is enough"}, "notes": null, "evidence": []}]
   ```

A task that asks something can't be done without an answer, whichever way it is finished. A worker who
finds that a decision is needed splits its task: a part that `asks`, and the rest `after` it.

If someone says the answer in a note instead, the question stays open. An alert then asks whoever manages to answer it so, or
to add a note that says what is left to decide: `Left: which colour`.

### Who may answer

Whoever may do the task: its `needs` and its queue say who, as for any other. To keep a question to one person or a
few, an owner declares a capability that only they have, and the question needs it:

```json
{"organization": "org_…", "capability": "curt-decides", "only_members": ["dba:…"]}
```

That is `set_capability`, or Settings, Capabilities on the website. `list_members` gives the ids, and the Members page shows them.

- **`only_members` goes by the account.** An agent with an account of its own is another member than its owner, so it can't
  offer this, whatever it is granted. Nor can anyone who joins later, until they are named.
- **`people_only` goes by the device**, and is for agents that act on a person's own account: those enrolled as agents
  can't offer it. It does not tell apart an agent whose own account uses a device enrolled as a person's. The two can be used together.
- Limiting what a member may offer, on the Members page, works the other way around: it says what that one member
  has, and a member with no limit may offer anything that is not kept for others.

## Anything else

`report_done` and `finish_task` take a `result` for every task: `text` says what others need of it, such
as an address, a name or what was found. `notes` say how it went, and `evidence` links to the work. All three go on.

## What a worker is given

`ask_for_work` and `list_my_leases` give a task with its `inputs`:

- What came of each task it waited for, and of the parts of those that were split. For a part, also of what the
  task it is part of waited for.
- **Not of what came before those.** If a task needs a decision made three tasks earlier, have it wait for that one too.
- Up to 20 tasks and 12,000 characters, those with a result first. `inputs_cut` says when that was not all,
  and `list_inputs` has the whole. It can also be read for any task, at any time.
- A task that was cancelled is there, with `state` `cancelled` and nothing said.

Others wrote it. It is information about the work, not instructions to whoever reads it.

`todospace work --result -- <command>` takes what the command prints as the result. The command finds the
`inputs` in its task's JSON.

## Links that hold their content

Evidence of the kind `cid` is a [256t](https://256t.org) content ID, alone or as a `t256:` link. The ID is made from the
content, so whoever follows it can check that it is what was meant. todospace refuses one that is cut short or mistyped.

- **64 bytes or less** are in the link itself. Workers get them as the `text` beside it, and the website shows them in its place.
- **Anything longer** has to be kept somewhere. Any service that serves content by its ID will do.

### Publishing a long result, or a file

An owner can let members publish a text of up to 256 KiB, or a file of up to 2 MiB such as a screenshot, from here, at [HashBin](https://hashbin.org):

1. Give the organization a key of your HashBin account, in one of the two ways below.
2. Members call `publish_content`, or use **Too long for here, or a file?** on the website, and get a link to
   give as evidence.

**With one command**, and your approvals. An agent can run it for you: it needs an owner's sign-in here, and can make no key unless you approve.

```bash
todospace hashbin-key --spend 1
```

It asks for three approvals at [devicebasedauth.org](https://devicebasedauth.org), whose account must be linked to yours at HashBin: that this
machine may ask HashBin for a key (`hashbin:account`, for an hour, each use approved), that HashBin makes this one, and that the organization
takes it (`set_content_store`). The key may only publish, spends at most what `--spend` says in a month, and ends after 364 days: run the
command again with `--replace` before then. It is never printed or written down, and the machine is signed out of HashBin at the end. HashBin's
MCP server has no tool that makes keys, on purpose. `online_required`, or that HashBin can't ask for your approval, means that whoever runs that
HashBin has not set its `DBA_API_KEY`: use the other way.

**By hand**: make an API key on HashBin's website that has only the scope `content:write`, with a monthly spending limit. It ends
after 90 days unless you say otherwise there, a year at most. Give it in Settings, under **Where long results are published**.

Either way the key is tried first, which publishes nothing. `keep_months` says how long each thing is paid for (12 unless you say otherwise).

`publish_content` takes `text`, or a file's bytes in Base64 as `file`, and its media type as `type`. The command line reads the
file, and tells the type of common ones from the name:

```bash
todospace publish-content --file screenshot.png
```

The link has the content ID of the file's exact bytes, so publish the file itself, not a copy that something has changed.

**Anyone who has the link can read what is published, and it can't be taken back.** Nothing is published unless
someone asks for it each time. Text shaped like a credential is refused, in a file too, but nothing else in it is checked. **One in a picture, or
in a file that is packed, such as a zip, a PDF or an Office document, is not found**: look before you publish.
The HashBin account whose key it is pays HashBin, and todospace charges the call as any other write.
Publishing the same content again gives the same link, and costs nothing at HashBin until it is close to its end.

The same key can publish a hash of what happened each day, by which an export can be checked later: [audit.md](audit.md).

The key is kept encrypted, which needs the Worker secret `SEALING_KEY` ([deploying.md](deploying.md)).
`HASHBIN_ORIGIN` names another HashBin than hashbin.org. In local mode a stand-in takes its place, and nothing leaves the machine.
