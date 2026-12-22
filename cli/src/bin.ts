#!/usr/bin/env -S node --experimental-strip-types --no-warnings
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { main, type Runner } from "./cli.ts";

/** Run a command: its stdout is kept, and shown unless quiet; its stderr is shown. */
const run: Runner = (command, env, stdin, signal, opts = {}) =>
  new Promise((resolve, reject) => {
    const [file, ...args] = command;
    if (file === undefined) return reject(new Error("no command to run"));
    const child = spawn(file, args, { env, stdio: ["pipe", "pipe", "inherit"], signal });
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
    child.on("close", (code) => resolve({ code, stdout }));
  });

// Ctrl-C once: finish the task at hand (its command gets the signal too) and ask for no more.
// Twice: leave now.
const stop = new AbortController();
process.on("SIGINT", () => {
  if (stop.signal.aborted) process.exit(130);
  stop.abort();
});

process.exitCode = await main(process.argv.slice(2), {
  out: (line) => process.stdout.write(line + "\n"),
  err: (line) => process.stderr.write(line + "\n"),
  env: process.env,
  run,
  lines: () => createInterface({ input: process.stdin }),
  stop: stop.signal,
});
