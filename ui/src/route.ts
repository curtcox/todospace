// The site's pages, by path. The Worker serves index.html for any path it does not own
// (wrangler.jsonc: single-page-application), so these paths work when typed or reloaded.
import { signal } from "@preact/signals";
import { MANAGE_PAGE, PUBLIC_PAGES, keysOf, rolesGive, type IdKind, type Role, type Scope } from "@todospace/spec";

export const PAGES = {
  "/": { title: "Home", scope: null },
  "/work": { title: "Work", scope: "work:ask" },
  [MANAGE_PAGE]: { title: "Manage", scope: "tasks:read" },
  "/members": { title: "Members", scope: "members:read" },
  "/settings": { title: "Settings", scope: "admin:policies" },
} as const satisfies Record<string, { title: string; /** What the page's calls need; null for none. */ scope: Scope | null }>;
export type Page = keyof typeof PAGES;

/** Whether someone with these roles can use a page: elsewhere, every call would be refused. */
export const mayUse = (roles: readonly Role[], p: Page): boolean => {
  const { scope } = PAGES[p];
  return scope === null || rolesGive(roles, scope);
};

const known = (p: string): Page => keysOf(PAGES).find((k) => k === p) ?? "/";

/** The query parameter naming the task the manager page shows by itself. */
const TASK_PARAM = "task" satisfies IdKind;
const taskHere = (): string | null => new URLSearchParams(location.search).get(TASK_PARAM);

/** The public organization whose page is shown to anyone, if the address is of one. */
const visitedHere = (): string | null => (location.pathname.startsWith(PUBLIC_PAGES) ? location.pathname.slice(PUBLIC_PAGES.length) : null);
export const visited = signal<string | null>(visitedHere());
/** The address of its page. */
export const publicLink = (organization: string): string => `${PUBLIC_PAGES}${organization}`;

export const page = signal<Page>(known(location.pathname));
/** The task shown by itself, on the manager page. */
export const opened = signal<string | null>(taskHere());
addEventListener("popstate", () => {
  page.value = known(location.pathname);
  opened.value = taskHere();
  visited.value = visitedHere();
});

/** Where a page is, with the task it shows. */
export const linkTo = (to: Page, task: string | null = null): string => (task === null ? to : `${to}?${new URLSearchParams({ [TASK_PARAM]: task }).toString()}`);

export function go(to: Page, task: string | null = null): void {
  if (visited.value !== null || to !== page.value || task !== opened.value) history.pushState(null, "", linkTo(to, task));
  page.value = to;
  opened.value = task;
  visited.value = null;
}
