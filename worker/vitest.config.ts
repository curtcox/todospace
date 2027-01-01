import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { parseJsonc, type WranglerBase } from "@todospace/spec";
import { defineConfig } from "vitest/config";

/** A path next to this file, wherever the config is loaded from (vitest, knip). */
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig(async () => {
  const migrations = await readD1Migrations(here("./migrations"));
  const wrangler = parseJsonc(readFileSync(here("./wrangler.jsonc"), "utf8")) as WranglerBase;
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: here("./wrangler.jsonc") },
        miniflare: {
          bindings: {
            ENVIRONMENT: "test",
            PUBLIC_URL: "https://todospace.test",
            TALLY_KEY: "tly_todospace_test",
            TEST_MIGRATIONS: migrations,
            TEST_RUN_WORKER_FIRST: wrangler.assets?.run_worker_first ?? [],
          },
        },
      }),
    ],
    // Every test writes to the local stand-ins' disk. One that takes a tenth of a second has taken over five, Vitest's own limit, where
    // something else kept the disk busy (cici's times of each test, 2026-12-31). Only one that hangs takes this long.
    test: { setupFiles: ["./test/setup.ts"], testTimeout: 30_000 },
  };
});
