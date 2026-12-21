// The end-to-end tests (PLAN §15): the website in Chromium, against a fresh local-mode
// `wrangler dev` that global-setup.ts starts on a free port. Every test uses its own organization,
// so they run in parallel against one server.
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "tests",
  globalSetup: "./global-setup.ts",
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? "list" : [["list"]],
  use: {
    // Set by global-setup.ts before the workers start.
    baseURL: process.env.E2E_BASE_URL,
    trace: "off",
    ...devices["Desktop Chrome"],
  },
});
