// Turning what people type into operation input, and replies into words. Pure, so it is tested
// without a browser (ui/test/forms.test.ts).
import { TodospaceError, explain, keysOf, type Effort, type TryAgainReason } from "@todospace/spec";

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

/** How a page says there is no queue limit. */
export const EVERY_QUEUE = "every queue";
/** The queues someone is limited to, for a person; null is no limit. */
export const queuesText = (queues: readonly string[] | null): string => queues?.join(", ") ?? EVERY_QUEUE;

/** How a page says there is no limit on what may be offered. */
export const ANY_CAPABILITY = "anything";
/** The capabilities someone is limited to, for a person; null is no limit. */
export const capabilitiesText = (names: readonly string[] | null): string => (names === null ? ANY_CAPABILITY : names.join(", ") || "nothing");

/** What tasks take together, for a person. */
export function effortText({ p50_h, p90_h, unestimated }: Effort): string {
  const hours = p90_h === 0 ? "" : `${String(p50_h)} to ${String(p90_h)} h`;
  return [hours, unestimated === 0 ? "" : `${String(unestimated)} without an estimate`].filter((t) => t !== "").join(", ");
}

/** So many hours, for a person. */
export const durationText = (h: number): string => (h < 0.1 ? "no time" : h < 48 ? `${String(h)} h` : `${String(Math.round(h / 24))} d`);

/** What went wrong, in a sentence a person can act on, with the server's code if it refused. */
export const errorText = (e: unknown): string => (e instanceof TodospaceError ? `${explain(e)} [${e.code}]` : explain(e));

/** Shows a message on the page. */
export type Say = (text: string) => void;

/** Do something, and say what went wrong if it did. */
export async function attempt(say: Say, what: () => Promise<void>): Promise<void> {
  try {
    await what();
  } catch (e) {
    say(errorText(e));
  }
}

/**
 * Do something that answers what it did, then load the page again, whether or not it was done: a
 * change is often refused because the page is out of date. Answers what to say of it.
 */
export async function doneThenLoaded(what: () => Promise<string>, load: () => Promise<void>): Promise<string> {
  const says: string[] = [];
  const say = (text: string) => {
    if (text !== "" && !says.includes(text)) says.push(text);
  };
  await attempt(say, async () => {
    say(await what());
  });
  await attempt(say, load);
  return says.join(" ");
}

/** One page of a list, and what asks for the page after it; null on the last. */
export interface Page<T> {
  items: readonly T[];
  more: (() => Promise<Page<T>>) | null;
}

/** What asks for a list's page from a place on: read answers one, and where the next begins. */
export const pagesOf =
  <T, P>(read: (from?: P) => Promise<{ items: readonly T[]; next: P | null }>, from?: P): (() => Promise<Page<T>>) =>
  async () => {
    const { items, next } = await read(from);
    return { items, more: next === null ? null : pagesOf(read, next) };
  };

/** What was typed in a form, by field: only where it differs from what is there. */
export const typedOver = <T extends object>(there: T, typed: Partial<T>): Partial<T> => {
  const out: Partial<T> = {};
  for (const k of keysOf(typed)) if (typed[k] !== there[k]) out[k] = typed[k];
  return out;
};

/** A time as a forecast gives it, which has none for what is over ten years away. */
export const timeText = (time: string | null): string => (time === null ? "over ten years from now" : new Date(time).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }));

/** "in 4 min", "2 h ago", "just now". */
export function relative(iso: string, now: number): string {
  const s = Math.round((Date.parse(iso) - now) / 1000);
  const a = Math.abs(s);
  const amount = a < 45 ? null : a < 3600 ? `${String(Math.round(a / 60))} min` : a < 86400 ? `${String(Math.round(a / 3600))} h` : `${String(Math.round(a / 86400))} d`;
  if (amount === null) return "just now";
  return s > 0 ? `in ${amount}` : `${amount} ago`;
}
