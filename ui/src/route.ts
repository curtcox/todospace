// The site's pages, by path. The Worker serves index.html for any path it does not own
// (wrangler.jsonc: single-page-application), so these paths work when typed or reloaded.
import { signal } from "@preact/signals";
import { keysOf, rolesGive, type Role, type Scope } from "@todospace/spec";

export const PAGES = {
  "/": { title: "Home", scope: null },
  "/work": { title: "Work", scope: "work:ask" },
  "/manage": { title: "Manage", scope: "tasks:read" },
  "/members": { title: "Members", scope: "admin:members" },
} as const satisfies Record<string, { title: string; /** What the page's calls need; null for none. */ scope: Scope | null }>;
export type Page = keyof typeof PAGES;

/** Whether someone with these roles can use a page: elsewhere, every call would be refused. */
export const mayUse = (roles: readonly Role[], p: Page): boolean => {
  const { scope } = PAGES[p];
  return scope === null || rolesGive(roles, scope);
};

const known = (p: string): Page => keysOf(PAGES).find((k) => k === p) ?? "/";

export const page = signal<Page>(known(location.pathname));
addEventListener("popstate", () => {
  page.value = known(location.pathname);
});

export function go(to: Page): void {
  if (to !== page.value) history.pushState(null, "", to);
  page.value = to;
}
