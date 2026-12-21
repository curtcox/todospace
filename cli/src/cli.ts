// The todospace CLI (PLAN §8.4): every operation in the list as a command, `work` for running
// tasks from scripts and agents, and `instance` for instance files.
import { OPERATIONS, SPEC_VERSION } from "@todospace/spec";
import { ALIASES, ENV, callCommand, commandOperation, operationHelp } from "./call.ts";
import { flagName } from "./flags.ts";
import { instanceCommand } from "./instance.ts";
import type { Io } from "./io.ts";
import { WORK_USAGE, workCommand } from "./work.ts";

export type { Io, Runner } from "./io.ts";

function help(io: Io): void {
  io.out(`todospace (contract ${SPEC_VERSION})`);
  io.out("Usage: todospace <operation> [--flags]      todospace help <operation> for its flags");
  io.out("       todospace work [--flags] -- <command>");
  io.out("       todospace instance check|render|schema ...");
  io.out(`Calls the instance at $${ENV.url} as $${ENV.as} (local mode), in the organization $${ENV.organization}.`);
  io.out("");
  io.out("Operations:");
  const short = Object.fromEntries(Object.entries(ALIASES).map(([alias, { op }]) => [op, alias]));
  for (const op of OPERATIONS) io.out(`  ${flagName(op.name)}${short[op.name] ? ` (${short[op.name]})` : ""}: ${op.summary}`);
}

/** Runs the CLI with arguments (without node and the script); returns the exit code. */
export async function main(args: string[], io: Io): Promise<number> {
  const [command, ...rest] = args;
  try {
    switch (command) {
      case undefined:
      case "help":
      case "--help": {
        const about = rest[0] === undefined ? null : rest[0] === "work" ? "work" : commandOperation(rest[0]);
        if (about === "work") for (const line of WORK_USAGE) io.out(line);
        else if (about) for (const line of operationHelp(about.op)) io.out(line);
        else help(io);
        return 0;
      }
      case "version":
      case "--version":
        io.out(SPEC_VERSION);
        return 0;
      case "instance":
        return instanceCommand(rest, io);
      case "work":
        return await workCommand(rest, io);
      default: {
        const found = commandOperation(command);
        if (!found) {
          io.err(`Unknown command: ${command}. todospace help lists them.`);
          return 2;
        }
        return await callCommand(found.op, rest, io, found.defaults);
      }
    }
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
}
