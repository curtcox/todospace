// Which other organizations a call names as where something happens that a task waits for (PLAN §5.2).
import { ID_PREFIXES, isRecord } from "@todospace/spec";

/** Of how many a call has its caller's place looked up. Past that, an owner says when it has happened. */
const MOST_ASKED = 5;

const listed = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** In a valid input: a task may wait for them as it is reported, alone or as a part, or later. */
export function organizationsAwaited(input: unknown, own: string): string[] {
  if (!isRecord(input)) return [];
  const awaited = [input.external, ...[...listed(input.tasks), ...listed(input.parts)].flatMap((t) => (isRecord(t) ? listed(t.after_external) : []))];
  const sources = awaited.flatMap((x) => (isRecord(x) && typeof x.source === "string" && x.source.startsWith(ID_PREFIXES.organization) && x.source !== own ? [x.source] : []));
  return [...new Set(sources)].slice(0, MOST_ASKED);
}
