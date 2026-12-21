// Ids are a prefix and a ULID (PLAN §2.1): time-ordered, so ids sort by creation, and random enough
// that they can't be guessed. They are monotonic, as the ULID spec describes: ids made in the same
// millisecond (or after the clock stepped back) count up from the last one, so they sort in the
// order they were made too.
import { ID_PREFIXES, type IdKind } from "@todospace/spec";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const RANDOM_DIGITS = 16;

let last: { time: number; random: number[] } = { time: -1, random: [] };

/** The random digits plus one, in base 32; null when every digit is already the largest. */
function increment(digits: readonly number[]): number[] | null {
  const next = [...digits];
  for (let i = next.length - 1; i >= 0; i--) {
    if ((next[i] ?? 0) < 31) {
      next[i] = (next[i] ?? 0) + 1;
      return next;
    }
    next[i] = 0;
  }
  return null;
}

function ulid(now: number): string {
  const counted = now <= last.time ? increment(last.random) : null;
  last = counted !== null ? { time: last.time, random: counted } : { time: Math.max(now, last.time + 1), random: [...crypto.getRandomValues(new Uint8Array(RANDOM_DIGITS))].map((b) => b % 32) };
  let time = "";
  for (let t = last.time, i = 0; i < 10; i++, t = Math.floor(t / 32)) time = (CROCKFORD[t % 32] ?? "0") + time;
  return time + last.random.map((d) => CROCKFORD[d] ?? "0").join("");
}

/** Random Crockford base-32 digits: 5 bits each (256 is a multiple of 32, so each is uniform). */
export const randomDigits = (n: number): string => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => CROCKFORD[b % 32] ?? "0").join("");

export const newId = (kind: IdKind, now: number): string => ID_PREFIXES[kind] + ulid(now);
