#!/usr/bin/env -S node --use-env-proxy --experimental-strip-types --no-warnings
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { createInterface as createPrompt } from "node:readline/promises";
import { main, type Runner } from "./cli.ts";

/** The commands running now. */
const running = new Set<ChildProcess>();

/** Run a command: its stdout is kept, and shown unless quiet; its stderr is shown unless hushed. */
const run: Runner = (command, env, stdin, signal, opts = {}) =>
  new Promise((resolve, reject) => {
    const [file, ...args] = command;
    if (file === undefined) return reject(new Error("no command to run"));
    const child = spawn(file, args, { env, stdio: ["pipe", "pipe", opts.hushed ? "ignore" : "inherit"], signal });
    let stdout = "";
    // Decoded as a stream, so a character split between two chunks stays whole.
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (!opts.quiet) process.stdout.write(chunk);
    });
    child.stdin.on("error", () => {
      // A command that does not read its stdin closes it early: that is fine.
    });
    child.stdin.end(stdin);
    child.on("error", (e) => {
      if (e.name !== "AbortError") reject(e);
    });
    running.add(child);
    child.on("close", (code) => {
      running.delete(child);
      resolve({ code, stdout });
    });
  });

/**
 * For `work`: Ctrl-C or a supervisor's SIGTERM once ends the task at hand and asks for no more.
 * Twice: leave now. Every other command just ends, as any program does.
 */
function stop(): AbortSignal {
  const told = new AbortController();
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
    process.on(signal, () => {
      if (told.signal.aborted) process.exit(code);
      told.abort();
      // A terminal sends Ctrl-C to the command too; SIGTERM comes to this process alone.
      if (signal === "SIGTERM") for (const child of running) child.kill(signal);
    });
  }
  return told.signal;
}

// Whoever reads the output may stop early, as head does. The command still ends as it would have.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code !== "EPIPE") throw e;
  });
}

/** On stderr, since stdout may be going into a file. */
async function ask(question: string): Promise<string> {
  const prompt = createPrompt({ input: process.stdin, output: process.stderr });
  try {
    return await prompt.question(question);
  } finally {
    prompt.close();
  }
}

process.exitCode = await main(process.argv.slice(2), {
  out: (line) => process.stdout.write(line + "\n"),
  err: (line) => process.stderr.write(line + "\n"),
  env: process.env,
  run,
  ...(process.stdin.isTTY && process.stderr.isTTY ? { ask } : {}),
  lines: () => createInterface({ input: process.stdin }),
  stop,
});
