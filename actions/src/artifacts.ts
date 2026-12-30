// Files a job made, as evidence (PLAN §8.8). hashbin-publish, of dba-actions, puts one at HashBin with
// devicebasedauth.org's signed statement of which run made it. An action here is given what that one
// put out, and links to the content, which its CID proves, and to the page that shows the statement.
import { CID_SCHEME, HASHBIN_ORIGIN, isWebAddress, readCid, type Evidence } from "../../spec/src/index.ts";
import { Refused, type Job } from "./job.ts";

/** Two links for each, beside the two that say which run or merge it was: as many as a task's evidence may have. */
const MOST_ARTIFACTS = 24;

/** The evidence for one: its CID, a t256: link, or its address at a HashBin, whichever that is. */
function evidenceOf(given: string): Evidence {
  const at = isWebAddress(given) && URL.canParse(given) ? new URL(given) : null;
  const named = readCid(at === null ? given : (at.pathname.split("/").at(-1) ?? ""));
  if (named === null) throw new Refused(`artifacts takes the cid or url that hashbin-publish put out, not "${given}"`);
  const content = { kind: "cid", ref: CID_SCHEME + named.cid } as const;
  // The page about it, not the address given, which leads to no statement. What a CID holds itself is kept nowhere, so it has no page.
  return named.held === null ? [content, { kind: "url", ref: `${at?.origin ?? HASHBIN_ORIGIN}/info/${named.cid}` }] : [content];
}

/** The evidence for the files that the job was given; none for none. */
export function artifactsOf(job: Job): Evidence {
  const given = [...new Set(job.input("artifacts").split(/[\s,]+/).filter(Boolean))];
  if (given.length > MOST_ARTIFACTS) throw new Refused(`artifacts takes at most ${String(MOST_ARTIFACTS)} files, not ${String(given.length)}: publish them as one archive`);
  return given.flatMap(evidenceOf);
}
