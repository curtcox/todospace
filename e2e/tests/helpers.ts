// What the end-to-end tests share: a fresh organization each, signing in through the page, the
// page's regions, and a client for setting up work the way an agent would.
import { expect, type Locator, type Page } from "@playwright/test";
import { ID_PREFIXES, LOCALDEV_SCHEME, createClient, type TodospaceClient } from "@todospace/spec";

/** The server global-setup.ts started. */
function baseUrl(): string {
  const url = process.env.E2E_BASE_URL;
  if (!url) throw new Error("E2E_BASE_URL is not set: run the tests with pnpm run e2e");
  return url;
}

/** An organization no other test uses. */
export const newOrg = (): string => `${ID_PREFIXES.organization}e2e${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

/** A client calling as the named principal, as an agent or script would. */
export const agent = (name: string): TodospaceClient => createClient({ baseUrl: baseUrl(), headers: { authorization: `${LOCALDEV_SCHEME} ${name}` } });

export async function signIn(page: Page, name: string, organization: string, path = "/work"): Promise<void> {
  await page.goto(path);
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Organization").fill(organization);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText(`${name} in ${organization}`)).toBeVisible();
}

/** A panel (form, section or article) by its heading. */
export const panel = (page: Page, heading: string): Locator =>
  page.locator(".panel").filter({ has: page.getByRole("heading", { name: heading, exact: true }) });

/** What the worker console last said. */
export const said = (page: Page): Locator => page.getByRole("status");

/** Ask for work from the console, without waiting for work to become ready. */
export async function askForWork(page: Page, opts: { capabilities?: string } = {}): Promise<void> {
  const ask = panel(page, "Give me work");
  if (opts.capabilities !== undefined) await ask.getByLabel("I can do").fill(opts.capabilities);
  await ask.getByLabel("Wait for work").uncheck();
  await ask.getByRole("button", { name: "Give me work" }).click();
}

/** Report one task from the console. */
export async function reportNew(page: Page, title: string, opts: { needs?: string; queue?: string } = {}): Promise<void> {
  const form = panel(page, "Report work that needs doing");
  await form.getByLabel("Title").fill(title);
  if (opts.needs !== undefined) await form.getByLabel("Needs").fill(opts.needs);
  if (opts.queue !== undefined) await form.getByLabel("Queue").fill(opts.queue);
  await form.getByRole("button", { name: "Report" }).click();
  await expect(said(page)).toContainText(`Reported “${title}”`);
}
