import { readFileSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { parseJsonc, type WranglerBase } from "@todospace/spec";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  const wrangler = parseJsonc(readFileSync("./wrangler.jsonc", "utf8")) as WranglerBase;
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            ENVIRONMENT: "test",
            PUBLIC_URL: "https://todospace.test",
            TEST_MIGRATIONS: migrations,
            TEST_RUN_WORKER_FIRST: wrangler.assets?.run_worker_first ?? [],
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/setup.ts"] },
  };
});
