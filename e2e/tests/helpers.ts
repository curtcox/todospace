// What the end-to-end tests share: a fresh organization each, signing in through the page, the
// page's regions, and a client for setting up work the way an agent would.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { ROOT } from "@todospace/scripts/src/local-worker.ts";
import { LOCALDEV_SCHEME, createClient, type Role, type TodospaceClient } from "@todospace/spec";

/** The server global-setup.ts started. */
export function baseUrl(): string {
  const url = process.env.E2E_BASE_URL;
  if (!url) throw new Error("E2E_BASE_URL is not set: run the tests with pnpm run e2e");
  return url;
}

/** A client calling as the named principal, as an agent or script would. */
export const agent = (name: string): TodospaceClient => createClient({ baseUrl: baseUrl(), headers: { authorization: `${LOCALDEV_SCHEME} ${name}` } });

/** An organization no other test uses, by its id and its (unique) name. */
export type Org = { id: string; name: string };

/** A name no other test uses. */
export const uniqueName = (what: string): string => `${what} ${crypto.randomUUID().slice(0, 8)}`;

/** A new organization that ana owns, which each of the others joins by invitation with the roles given. */
export async function newOrg(others: readonly string[] = [], roles: Role[] = ["worker"]): Promise<Org> {
  const { id, name } = await agent("ana").call("create_organization", { name: uniqueName("E2E") });
  for (const other of others) {
    const { code } = await agent("ana").call("invite_member", { organization: id, roles });
    await agent(other).call("accept_invitation", { code });
  }
  return { id, name };
}

/** The environment of a program that works as ana in the organization. */
export const asAna = (org: Org): NodeJS.ProcessEnv => ({ ...process.env, TODOSPACE_URL: baseUrl(), TODOSPACE_AS: "ana", TODOSPACE_ORG: org.id });

/** Run the CLI as ana in the organization, in a directory if one is named; answers its exit code and output. */
export function todospace(org: Org, args: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, ["--experimental-strip-types", "--no-warnings", join(ROOT, "cli/src/bin.ts"), ...args], { env: asAna(org), cwd }, (error, stdout, stderr) => {
      resolve({ code: typeof error?.code === "number" ? error.code : error ? 1 : 0, stdout, stderr });
    });
  });
}

/** Sign in through the page and choose the organization, landing on the path. */
export async function signIn(page: Page, name: string, org: Org, path = "/work"): Promise<void> {
  await page.goto(path);
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Sign in" }).click();
  await panel(page, "Your organizations").getByRole("button", { name: org.name }).click();
  await expect(page.getByText(`${name} in ${org.name}`)).toBeVisible();
}

/** A panel (form, section or article) by its heading. */
export const panel = (page: Page, heading: string): Locator =>
  page.locator(".panel").filter({ has: page.getByRole("heading", { name: heading, exact: true }) });

/** What the worker console last said, or a part of it. */
export const said = (page: Page | Locator): Locator => page.getByRole("status");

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
