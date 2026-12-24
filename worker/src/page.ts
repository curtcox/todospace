// One page of a list, as every list operation answers it, or of several lists, as an export does.
import { oneOf, parseJson } from "@todospace/spec";
import { ApiError } from "./errors.ts";

/** Rows read with one more than the page holds, which says there are more: the page, and where the next begins, or null on the last. */
export function pageOf<T, P>(rows: readonly T[], limit: number, placeOf: (last: T) => P): { page: T[]; next: P | null } {
  const page = rows.slice(0, limit);
  const last = rows.length > limit ? page.at(-1) : undefined;
  return { page, next: last === undefined ? null : placeOf(last) };
}

/** The values an item is found by, in its list's order. */
export type Key = readonly (string | number)[];

/** Where a page of several lists begins: in which, and the key of the last item of it on the page before, if any was. It is JSON, which clients pass back as they got it. */
export const placeText = (list: string, key: Key): string => JSON.stringify([list, ...key]);

export const wrongPlace = (why = "after is from no page of these: pass the last page's next"): ApiError => new ApiError("conflict", why, { reason: "other_list" });

/** Read a place back. Whether the key is one of its list is for who looks there to say. */
export function placeIn<L extends string>(lists: readonly L[], text: string): { list: L; key: Key } {
  let read: unknown;
  try {
    read = parseJson(text);
  } catch {
    throw wrongPlace();
  }
  if (!Array.isArray(read)) throw wrongPlace();
  const [list, ...key] = read.filter((x): x is string | number => typeof x === "string" || Number.isSafeInteger(x));
  if (typeof list !== "string" || !oneOf(lists)(list) || key.length !== read.length - 1) throw wrongPlace();
  return { list, key };
}
