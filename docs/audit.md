# Audit snapshots

An organization's events say who did what, and nothing in todospace changes or removes one. An audit snapshot lets an
owner check that, without taking todospace's word for it: each day a hash of every event so far is published at
[HashBin](https://hashbin.org), from the owner's own account there. If an event is changed, added or taken away later, no export has that hash again.

**Only the hash is published**, in a text that says it is a snapshot of an organization's events at todospace. It has no name, no id and no count.
Anyone who has the link can read it, and it can't be taken back.

## Turn it on

1. Give the organization a HashBin key, if it has none: `todospace hashbin-key` ([results.md](results.md)).
2. In Settings, under **Where long results are published**, tick **Publish an audit snapshot each day**. Or call
   `set_content_store` with `"snapshots": true`.
3. Have the daily job run ([cronly.md](cronly.md)): it is `system_run` that asks for each.

The first is published at once, and then one after each daily run, unless nothing has happened since the last. If HashBin can't be reached or
refuses, it is tried again for some hours, and then by the next daily run. Settings, and `get_content_store`, show the last one and
why the next failed.

Each is kept for as long as the key's `keep_months` says, and the owner's HashBin account pays, as for any upload. The organization's payer is
charged a write for each, and a read for every 500 events or so that are hashed ([prices](../pricing/prices.md)).

## Check an export

```bash
todospace export garden.json --organization org_…
todospace export --check garden.json
```

It works out every hash from the events in the file, asks nobody, and says for each snapshot up to which event it is of. It exits 1 if one is of other events.

Without links it takes those the export lists, which shows that the file was not changed since. **To check the instance too**, take the links from
the list of uploads in your HashBin account, which todospace can't change, and see there when each was published:

```bash
todospace export --check garden.json t256:… t256:…
```

An early snapshot that is found, and a later one that is not, say between which two something changed.

## What it does not show

- That an event was true when it was written, or that nothing was left out before the first snapshot after it: up to a day.
- What the event was before it was changed: for that, keep exports.
- Who signed it. todospace does not sign, since it is what would be checked. What vouches for a snapshot is the
  HashBin account that published it, and since when it is there.
- Anything about tasks, notes and settings themselves, only about the events. Nor changes to members, which are another list (`member_changes`).

## The format

The hash before the first event is the organization's id. After each event it is the SHA-256, in lowercase hex, of the hash
before it, a line feed, and the JSON array `[seq, at, actor, credential, type, subject, data]` as an export has them, with no spaces and every
object's keys sorted. `spec/vectors/audit.json` has examples, and the code is `spec/src/audit.ts`.

HashBin's names for content (aliases) are not used: a name costs more, needs a key that may buy and change names, and shows only
its owner what the list of uploads shows them already.
