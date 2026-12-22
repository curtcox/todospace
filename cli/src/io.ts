/** Runs a command: text on its stdin, its stdout kept, and shown too unless quiet. Aborting the signal stops it. */
export type Runner = (command: readonly string[], env: Record<string, string>, stdin: string, signal: AbortSignal, opts?: { quiet?: boolean }) => Promise<{ code: number | null; stdout: string }>;

/** The runner, which only a stand-in lacks. */
export function runnerOf(io: Io): Runner {
  if (!io.run) throw new Error("this CLI cannot run commands");
  return io.run;
}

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
  /** From now on, be told to stop rather than ended: `work` asks for no more tasks, and gives back the one it holds. */
  stop?: () => AbortSignal;
}
