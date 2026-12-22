// One page of a list, as every list operation answers it.

/** Rows read with one more than the page holds, which says there are more: the page, and where the next begins, or null on the last. */
export function pageOf<T, P>(rows: readonly T[], limit: number, placeOf: (last: T) => P): { page: T[]; next: P | null } {
  const page = rows.slice(0, limit);
  const last = rows.length > limit ? page.at(-1) : undefined;
  return { page, next: last === undefined ? null : placeOf(last) };
}
