// What a problem report may say of an error (docs/problem-reports.md).
import { TodospaceError } from "./client.ts";
import { isWord } from "./errors.ts";

const FRAME = /^\s*(?:at )?(?:async )?(?:([\w$.<> ]{1,80}?)(?: \(|@))?((?:(?:https?|file):\/)?\/[^\s()]+?):(\d+):(\d+)\)?$/;

/** Where an error was in the program: function names and places. The message, which a stack repeats, is not one of those. */
function framesOf(stack: string, message: string): string {
  const at = message === "" ? -1 : stack.indexOf(message);
  const lines = (at < 0 ? stack : stack.slice(at + message.length)).split("\n");
  return lines
    .flatMap((line) => {
      const [, name, file, row, column] = FRAME.exec(line) ?? [];
      return file === undefined ? [] : [`at ${name ?? "anonymous"} (${file.replace(/[?#].*$/, "").split("/").at(-1) ?? ""}:${row ?? ""}:${column ?? ""})`];
    })
    .join("\n");
}

/**
 * An error as a report may hold it: its kind, its code and where in the program it was. Never its own words, which
 * may repeat a task's.
 */
export function errorForReport(e: unknown): { name: string; message: string; stack: string } {
  const { name, message, stack } = e instanceof Error ? e : { name: "", message: "", stack: "" };
  const reason = e instanceof TodospaceError ? e.body.reason : undefined;
  const known = e instanceof TodospaceError ? [`HTTP ${String(e.status)}`, e.code, reason].filter((x) => x !== undefined && (isWord(x) || x === `HTTP ${String(e.status)}`)).join(" ") : "[message left out]";
  return { name: /^[A-Z][A-Za-z]{0,39}$/.test(name) ? name : "Error", message: known, stack: framesOf(stack ?? "", message) };
}
