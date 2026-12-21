// Ids are a prefix and a ULID (PLAN §2.1): time-ordered, so ids sort by creation, and random enough
// that they can't be guessed.
import { ID_PREFIXES, type IdKind } from "@todospace/spec";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function ulid(now: number): string {
  let time = "";
  for (let t = now, i = 0; i < 10; i++, t = Math.floor(t / 32)) time = (CROCKFORD[t % 32] ?? "0") + time;
  const random = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => CROCKFORD[b % 32] ?? "0").join("");
  return time + random;
}

export const newId = (kind: IdKind, now: number): string => ID_PREFIXES[kind] + ulid(now);
