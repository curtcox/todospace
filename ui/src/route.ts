// The site's pages, by path. The Worker serves index.html for any path it does not own
// (wrangler.jsonc: single-page-application), so these paths work when typed or reloaded.
import { signal } from "@preact/signals";
import { keysOf } from "@todospace/spec";

export const PAGES = { "/": "Home", "/work": "Work", "/manage": "Manage", "/members": "Members" } as const;
export type Page = keyof typeof PAGES;

const known = (p: string): Page => keysOf(PAGES).find((k) => k === p) ?? "/";

export const page = signal<Page>(known(location.pathname));
addEventListener("popstate", () => {
  page.value = known(location.pathname);
});

export function go(to: Page): void {
  if (to !== page.value) history.pushState(null, "", to);
  page.value = to;
}
