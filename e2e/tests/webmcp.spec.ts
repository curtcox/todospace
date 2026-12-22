// The website's tools for an agent in the browser (ui/src/webmcp.ts), in Chromium's own WebMCP,
// which is behind a flag.
import { expect, test, type Page } from "@playwright/test";
import { newOrg, signIn } from "./helpers.ts";

test.use({ launchOptions: { args: ["--enable-features=WebMCP"] } });

/** The page's tools by name, as an agent finds them. */
const tools = (page: Page): Promise<string[]> => page.evaluate("document.modelContext.getTools().then((ts) => ts.map((t) => t.name).sort())");

/** Execute a tool as an agent does; the browser answers JSON text. */
async function execute(page: Page, name: string, input: object): Promise<unknown> {
  const text: string = await page.evaluate(
    `document.modelContext.getTools().then((ts) => document.modelContext.executeTool(ts.find((t) => t.name === ${JSON.stringify(name)}), ${JSON.stringify(input)}))`,
  );
  return JSON.parse(text);
}

test("offers tools while someone is signed in, which act as them", async ({ page }) => {
  const org = await newOrg();
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  expect(await tools(page)).toEqual([]);

  await signIn(page, "ana", org);
  await expect.poll(() => tools(page)).toEqual(["get_outstanding", "get_task", "list_my_organizations", "list_tasks", "report_needed", "whoami"]);
  await execute(page, "report_needed", { organization: org.id, tasks: [{ title: "From the browser" }] });
  expect(await execute(page, "list_tasks", { organization: org.id })).toMatchObject({ tasks: [{ title: "From the browser" }] });
  expect(await execute(page, "list_tasks", { organization: org.id, limit: 0 })).toMatchObject({ error: { code: "validation_failed" } });

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect.poll(() => tools(page)).toEqual([]);
});
