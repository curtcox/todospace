import { SPEC_VERSION } from "@todospace/spec";
import { instanceCommand } from "./instance.ts";
import type { Io } from "./io.ts";

export type { Io } from "./io.ts";

/** Runs the CLI with arguments (without node and the script); returns the exit code. */
export async function main(args: string[], io: Io): Promise<number> {
  const [command, ...rest] = args;
  try {
    switch (command) {
      case undefined:
      case "help":
      case "--help":
        io.out(`todospace (contract ${SPEC_VERSION})`);
        io.out("Usage: todospace <operation> [--flags]");
        io.out("       todospace instance check|render|schema ...");
        return 0;
      case "version":
      case "--version":
        io.out(SPEC_VERSION);
        return 0;
      case "instance":
        return instanceCommand(rest, io);
      default:
        io.err(`Unknown command: ${command}`);
        return 2;
    }
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
}
