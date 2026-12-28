// The site's pages, by path. The Worker serves index.html for any path it does not own
// (wrangler.jsonc: single-page-application), so these paths work when typed or reloaded.
import { signal } from "@preact/signals";
import { DOCS_PATHS, MANAGE_PAGE, PUBLIC_PAGES, keysOf, rolesGive, type IdKind, type Role, type Scope } from "@todospace/spec";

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

export type DocsPage = keyof typeof DOCS_PATHS;
/** The page of the documentation a path is of, if it is of one: the first, for one there is not. */
function docsAt(path: string): DocsPage | null {
  const p = path.replace(/\/+$/, "");
  if (p !== DOCS_PATHS.home && !p.startsWith(`${DOCS_PATHS.home}/`)) return null;
  return keysOf(DOCS_PATHS).find((k) => DOCS_PATHS[k] === p) ?? "home";
}
/** The documentation's page that is shown, to anyone, if the address is of one. */
export const reading = signal<DocsPage | null>(docsAt(location.pathname));
/** The address of a page of the documentation, or of a place in it. */
export const docsLink = (to: DocsPage, at?: string): string => `${DOCS_PATHS[to]}${at === undefined ? "" : `#${at}`}`;

export const page = signal<Page>(known(location.pathname));
/** The task shown by itself, on the manager page. */
export const opened = signal<string | null>(taskHere());
/** Show what the address is of. */
function follow(): void {
  page.value = known(location.pathname);
  opened.value = taskHere();
  visited.value = visitedHere();
  reading.value = docsAt(location.pathname);
}
addEventListener("popstate", follow);

/** Where a page is, with the task it shows. */
export const linkTo = (to: Page, task: string | null = null): string => (task === null ? to : `${to}?${new URLSearchParams({ [TASK_PARAM]: task }).toString()}`);

export function go(to: Page, task: string | null = null): void {
  if (visited.value !== null || reading.value !== null || to !== page.value || task !== opened.value) history.pushState(null, "", linkTo(to, task));
  page.value = to;
  opened.value = task;
  visited.value = null;
  reading.value = null;
}

/** Open a page of the documentation, or a place in it. */
export function read(to: DocsPage, at?: string): void {
  history.pushState(null, "", docsLink(to, at));
  follow();
}
