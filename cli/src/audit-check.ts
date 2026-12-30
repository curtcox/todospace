// `todospace export --check` (docs/audit.md): whether an export's events are those that audit snapshots were made of.
// Worked out here from the file alone: neither todospace nor HashBin is asked.
import { CID_SCHEME, ORGANIZATION_EVENT, computeCid, hashAfter, isRecord, parseJson, problemsText, readCid, s, snapshotText, validate } from "@todospace/spec";
import type { Io } from "./io.ts";

/** What of an export is read. The rest of it is no matter here. */
const READ = s.obj({ id: s.str(), events: s.arr(ORGANIZATION_EVENT), snapshots: s.arr(s.str()) });

function readFile(text: string) {
  const whole = parseJson(text);
  if (!isRecord(whole)) throw new Error("the file is not an export");
  const { organization, events, snapshots } = whole;
  const { value, problems } = validate(READ, { id: isRecord(organization) ? organization.id : undefined, events, snapshots: Array.isArray(snapshots) ? snapshots.map((x: unknown) => (isRecord(x) ? x.ref : x)) : [] });
  if (problems.length > 0) throw new Error(`the file is not an export that can be checked: ${problemsText(problems)}`);
  return value;
}

/** Check these links to snapshots, or those the export lists. Answers whether every one of them is of the events in it. */
export async function checkExport(text: string, given: readonly string[], io: Io): Promise<boolean> {
  const { id, events, snapshots } = readFile(text);
  const links = given.length > 0 ? given : snapshots;
  if (links.length === 0) throw new Error("the export lists no audit snapshots: name one by its link");
  const wanted = new Map(links.map((link) => [readCid(link)?.cid, link]));
  if (wanted.has(undefined)) throw new Error(`${wanted.get(undefined) ?? ""} is not a link to an audit snapshot`);
  const found = new Set<string>();
  let hash = id;
  for (const event of events) {
    hash = await hashAfter(hash, event);
    const cid = await computeCid(snapshotText(hash));
    if (!wanted.has(cid)) continue;
    found.add(cid);
    io.out(`ok: ${CID_SCHEME}${cid} is of the events up to ${String(event.seq)} (${event.at})`);
  }
  for (const [cid, link] of wanted) if (cid !== undefined && !found.has(cid)) io.out(`NOT FOUND: ${link} is of other events than these: one was changed, added or taken away since, or it is newer than the export, or another organization's`);
  if (given.length === 0) io.err("These links are those the export lists. To check the instance too, name the links that your HashBin account shows it published, and see there when.");
  return found.size === wanted.size;
}
