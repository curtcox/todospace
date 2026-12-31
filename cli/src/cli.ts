// The todospace CLI (PLAN §8.4): every operation in the list as a command, `work` for running
// tasks from scripts and agents, `mcp` for MCP clients that speak only stdio, `import` for a
// repository's Tasklines file, `sync` to keep one in step, `export` for a copy of an organization, `plugin` for AI clients' plugin,
// `sign-in` to enroll this machine, `cronly` for an organization's daily job, `hashbin-key` for a key to publish with, `report-problem` to tell an instance's operator, and `instance` for instance files.
import { OPERATIONS, SPEC_VERSION } from "@todospace/spec";
import { ALIASES, ENV, callCommand, commandOperation, operationHelp } from "./call.ts";
import { BadFlags, flagName } from "./flags.ts";
import { CRONLY, CRONLY_USAGE, cronlyCommand } from "./cronly.ts";
import { EXPORT_USAGE, exportCommand } from "./export.ts";
import { HASHBIN_KEY, HASHBIN_KEY_USAGE, hashbinKeyCommand } from "./hashbin-key.ts";
import { IMPORT_USAGE, importCommand } from "./import.ts";
import { INSTANCE_SETUP, INSTANCE_USAGE, instanceSetupCommand } from "./instance-setup.ts";
import { instanceCommand } from "./instance.ts";
import type { Io } from "./io.ts";
import { MCP_USAGE, mcpCommand } from "./mcp.ts";
import { PLUGIN, PLUGIN_USAGE, pluginCommand } from "./plugin.ts";
import { REPORT_PROBLEM, REPORT_PROBLEM_USAGE, reportProblemCommand } from "./report-problem.ts";
import { SIGN_IN, SIGN_IN_USAGE, signInCommand } from "./sign-in.ts";
import { SYNC_USAGE, syncCommand } from "./sync.ts";
import { WORK_USAGE, workCommand } from "./work.ts";

export type { Io, Runner } from "./io.ts";

/** Help for the commands that are not operations. */
const USAGES: ReadonlyMap<string, readonly string[]> = new Map([[SIGN_IN, SIGN_IN_USAGE], ["work", WORK_USAGE], ["mcp", MCP_USAGE], ["import", IMPORT_USAGE], ["export", EXPORT_USAGE], ["sync", SYNC_USAGE], [PLUGIN, PLUGIN_USAGE], [CRONLY, CRONLY_USAGE], [HASHBIN_KEY, HASHBIN_KEY_USAGE], [REPORT_PROBLEM, REPORT_PROBLEM_USAGE], ["instance", INSTANCE_USAGE]]);

function help(io: Io): void {
  io.out(`todospace (contract ${SPEC_VERSION})`);
  io.out("Usage: todospace <operation> [--flags]      todospace help <operation> for its flags");
  io.out("       todospace sign-in [--url <address>]      this machine, as a worker at an instance");
  io.out("       todospace work [--flags] -- <command>");
  io.out("       todospace import [TASKS.md] [--flags]     a Tasklines file's unfinished tasks");
  io.out("       todospace sync [TASKS.md] [--flags]       a Tasklines file and an organization, kept in step");
  io.out("       todospace export [<file>] [--flags]       everything an organization holds, as JSON");
  io.out("       todospace mcp [--flags]                 an MCP server on stdio");
  io.out("       todospace plugin [--url <address>]       the plugin for AI clients, for an instance");
  io.out("       todospace cronly [--flags]              a daily job to save at cronly, for an organization");
  io.out("       todospace hashbin-key [--flags]         a key to publish long results with, made and given to an organization");
  io.out("       todospace report-problem [--url <address>]   tell the people who run an instance that something is wrong");
  io.out("       todospace instance setup|check|render|schema ...   an instance of your own (help instance)");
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
        const about = rest[0] === undefined ? null : commandOperation(rest[0]);
        const usage = USAGES.get(rest[0] ?? "");
        if (usage) for (const line of usage) io.out(line);
        else if (about) for (const line of operationHelp(about.op)) io.out(line);
        else help(io);
        return 0;
      }
      case "version":
      case "--version":
        io.out(SPEC_VERSION);
        return 0;
      case "import":
        return await importCommand(rest, io);
      case "sync":
        return await syncCommand(rest, io);
      case "export":
        return await exportCommand(rest, io);
      case "instance":
        return rest[0] === INSTANCE_SETUP ? await instanceSetupCommand(rest.slice(1), io) : instanceCommand(rest, io);
      case "mcp":
        return await mcpCommand(rest, io);
      case SIGN_IN:
        return await signInCommand(rest, io);
      case CRONLY:
        return await cronlyCommand(rest, io);
      case HASHBIN_KEY:
        return await hashbinKeyCommand(rest, io);
      case REPORT_PROBLEM:
        return await reportProblemCommand(rest, io);
      case PLUGIN:
        return pluginCommand(rest, io);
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
    return e instanceof BadFlags ? 2 : 1;
  }
}
