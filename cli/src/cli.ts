import { SPEC_VERSION } from "@todospace/spec";

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
}

/** Runs the CLI with arguments (without node and the script); returns the exit code. */
export async function main(args: string[], io: Io): Promise<number> {
  const [command] = args;
  if (command === undefined || command === "help" || command === "--help") {
    io.out(`todospace (contract ${SPEC_VERSION})`);
    io.out("Usage: todospace <operation> [--flags]");
    return 0;
  }
  if (command === "version" || command === "--version") {
    io.out(SPEC_VERSION);
    return 0;
  }
  io.err(`Unknown command: ${command}`);
  return 2;
}
