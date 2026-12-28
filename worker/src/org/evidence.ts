// The links that go with a report or a note (PLAN §3.3), as far as they can be checked without asking anyone.
import { readCid, type Evidence, type EvidenceKind } from "@todospace/spec";
import { ApiError } from "../errors.ts";

export const isContent = (kind: EvidenceKind): boolean => kind === "cid";

/** Refuse a CID that is none, such as one cut short in copying: nobody could ever read what it was to name. */
export function requireLinks(evidence: Evidence | undefined): void {
  const at = evidence?.findIndex((e) => isContent(e.kind) && readCid(e.ref) === null) ?? -1;
  if (at >= 0) throw new ApiError("validation_failed", `evidence[${String(at)}].ref: this is no 256t CID, alone or as a t256: link; some of it may be missing`, { reason: "bad_cid" });
}
