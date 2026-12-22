/** Runs a command: text on its stdin, its stdout kept, and shown too unless quiet. Aborting the signal stops it. */
export type Runner = (command: readonly string[], env: Record<string, string>, stdin: string, signal: AbortSignal, opts?: { quiet?: boolean }) => Promise<{ code: number | null; stdout: string }>;

/** What the CLI touches outside itself, so tests can stand in for each. */
export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  /** The environment (TODOSPACE_URL and the like); none when left out. */
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
  /** Runs the command `todospace work` was given, and the dba CLI. */
  run?: Runner;
  /** Standard input, a line at a time, read only when asked for: `mcp` takes its messages from it. */
  lines?: () => AsyncIterable<string>;
  /** Set when the CLI should stop: `work` asks for no more tasks. */
  stop?: AbortSignal;
}
