// Work as plain text, read the same way by the website, the CLI and SDKs: comma lists, and the
// parts of a decomposition and links one per line. Parts use this small line format: an optional
// [key], the title, !urgent, !asks with choices, and "after:" with keys it waits for.
import { CID_SCHEME, readCid } from "./cid.ts";
import type { Evidence } from "./fields.ts";
import type { PartInput } from "./operations.ts";

/** "ts, Docs ,, gpu" → ["ts", "Docs", "gpu"]. */
export const list = (text: string): string[] =>
  text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const URGENT = " !urgent";
const ASKS_FOR = /\s!asks(?::(.*))?$/;

/** One item a line, or between other marks. */
export const items = (text: string, between = "\n"): string[] =>
  text
    .split(between)
    .map((s) => s.trim())
    .filter(Boolean);

/** Whether a link is a web address, to follow. */
export const isWebAddress = (ref: string): boolean => /^https?:\/\//i.test(ref);

/** Links given for what was done, one a line: a web address, 256t content, or else a commit. */
export const links = (text: string): Evidence =>
  items(text).map((ref) => ({ kind: isWebAddress(ref) ? "url" : ref.toLowerCase().startsWith(CID_SCHEME) || readCid(ref) !== null ? "cid" : "commit", ref }));

/**
 * Parts of a decomposition, one per line. A line may start with a key in brackets, and say what it
 * waits for after "after:", by key: "[b] Write docs after: a". !urgent after the title marks a part
 * that keeps the task's deadline or urgency; one without it can wait. !asks after those marks one
 * that needs an answer, perhaps with choices: "[c] Choose one !asks: this | that after: a".
 */
export function parts(text: string): PartInput[] {
  return items(text).map((line) => {
    const m = /^(?:\[([^\]]+)\]\s*)?(.*?)(?:\s+after:\s*(.+))?$/.exec(line);
    const [, key, said = line, after] = m ?? [];
    const asked = ASKS_FOR.exec(said);
    const title = said.replace(ASKS_FOR, "");
    const urgent = title.endsWith(URGENT);
    const choices = items(asked?.[1] ?? "", "|");
    return { title: (urgent ? title.slice(0, -URGENT.length) : title).trim(), ...(urgent ? { keeps_urgency: true } : {}), ...(asked ? { asks: choices.length > 0 ? { choices } : {} } : {}), ...(key !== undefined ? { key: key.trim() } : {}), ...(after !== undefined ? { after: list(after) } : {}) };
  });
}

/**
 * How a command run by a worker loop (`todospace work -- <command>`, the SDKs' worker()) says what
 * happened: exit 0 is done; `decomposed` means the parts are on its stdout, one per line (parts());
 * any other exit is a failure.
 */
export const WORK_EXIT = { done: 0, decomposed: 3 } as const;
