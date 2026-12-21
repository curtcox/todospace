// Times are ms since the epoch in the tables and RFC 3339 text in replies.
export const iso = (ms: number): string => new Date(ms).toISOString();
export const isoOrNull = (ms: number | null): string | null => (ms === null ? null : iso(ms));
