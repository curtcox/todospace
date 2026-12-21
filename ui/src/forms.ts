// Turning what people type into operation input, and replies into words. Pure, so it is tested
// without a browser (ui/test/forms.test.ts).
import { TodospaceError, isRecord, keysOf, type TryAgainReason } from "@todospace/spec";


/** A number field: undefined when empty or not a number, so the field is left out. */
export function num(text: string): number | undefined {
  if (text.trim() === "") return undefined;
  const n = Number(text);
  return Number.isFinite(n) ? n : undefined;
}

/** Only the fields that have a value, so optional input stays absent rather than undefined. */
export function present<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of keysOf(o)) {
    const v = o[k];
    if (v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0)) out[k] = v;
  }
  return out;
}


const REASONS: Record<TryAgainReason, string> = {
  no_ready_work: "Nothing is ready for you right now.",
  no_matching_capability: "There is ready work, but it needs capabilities you did not offer.",
  wip_limit_reached: "You are at your work-in-progress limit.",
  outside_availability: "Your availability has ended.",
  organization_paused: "The organization is paused.",
  rate_limited: "Too many asks: slow down.",
};
export const reasonText = (r: TryAgainReason): string => REASONS[r];

/** What went wrong, in a sentence a person can act on. */
export function errorText(e: unknown): string {
  if (e instanceof TodospaceError) {
    const problems: unknown = e.body.problems;
    const detail = Array.isArray(problems)
      ? problems
          .filter(isRecord)
          .map((p) => `${typeof p.path === "string" ? p.path : ""} ${typeof p.message === "string" ? p.message : ""}`.trim())
          .join("; ")
      : "";
    return `${e.message}${detail && !e.message.includes(detail) ? ` (${detail})` : ""} [${String(e.code)}]`;
  }
  return e instanceof Error ? e.message : String(e);
}

/** "in 4 min", "2 h ago", "just now". */
export function relative(iso: string, now: number): string {
  const s = Math.round((Date.parse(iso) - now) / 1000);
  const a = Math.abs(s);
  const amount = a < 45 ? null : a < 3600 ? `${String(Math.round(a / 60))} min` : a < 86400 ? `${String(Math.round(a / 3600))} h` : `${String(Math.round(a / 86400))} d`;
  if (amount === null) return "just now";
  return s > 0 ? `in ${amount}` : `${amount} ago`;
}
