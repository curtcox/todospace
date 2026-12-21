// Work as plain text, read the same way by the website, the CLI and SDKs: comma lists, and the
// parts of a decomposition one per line. Until Tasklines import (^tasklines-bridge), parts use
// this small line format: an optional [key], the title, and "after:" with keys it waits for.
import type { NewTaskInput } from "./operations.ts";

/** "ts, Docs ,, gpu" → ["ts", "Docs", "gpu"]. */
export const list = (text: string): string[] =>
  text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * Parts of a decomposition, one per line. A line may start with a key in brackets, and say what it
 * waits for after "after:", by key: "[b] Write docs after: a".
 */
export function parts(text: string): NewTaskInput[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const m = /^(?:\[([^\]]+)\]\s*)?(.*?)(?:\s+after:\s*(.+))?$/.exec(line);
      const [, key, title = line, after] = m ?? [];
      return { title: title.trim(), ...(key !== undefined ? { key: key.trim() } : {}), ...(after !== undefined ? { after: list(after) } : {}) };
    });
}

/**
 * How a command run by a worker loop (`todospace work -- <command>`, the SDKs' worker()) says what
 * happened: exit 0 is done; `decomposed` means the parts are on its stdout, one per line (parts());
 * any other exit is a failure.
 */
export const WORK_EXIT = { done: 0, decomposed: 3 } as const;
