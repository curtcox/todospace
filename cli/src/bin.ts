#!/usr/bin/env -S node --experimental-strip-types --no-warnings
import { main } from "./cli.ts";

process.exitCode = await main(process.argv.slice(2), {
  out: (line) => process.stdout.write(line + "\n"),
  err: (line) => process.stderr.write(line + "\n"),
});
