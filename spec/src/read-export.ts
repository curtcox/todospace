// Reading an organization's export whole, for the website, the CLI and anyone with the client: the
// pages export_organization answers, joined into the one document (export.ts).
import type { TodospaceClient } from "./client.ts";
import { ALL_EXPORT_LISTS, EXPORT_LIMITS, type ExportPage, type OrganizationExport } from "./export.ts";

type List = (typeof ALL_EXPORT_LISTS)[number];
type Lists<L extends List> = { [K in L]: ExportPage[K][number][] };
/** Add a page's items of one list to another's. */
function append<K extends List>(to: Lists<K>, from: Lists<K>, list: K): number {
  for (const item of from[list]) to[list].push(item);
  return from[list].length;
}

/** Read a whole export, page by page. told hears how many items there are so far. */
export async function readExport(client: Pick<TodospaceClient, "call">, organization: string, told: (items: number) => void = () => undefined): Promise<OrganizationExport> {
  const read = (after: string | null) => client.call("export_organization", { organization, limit: EXPORT_LIMITS.max, ...(after === null ? {} : { after }) });
  const { next, organization: about, ...whole } = await read(null);
  let [after, of] = [next, about];
  let items = ALL_EXPORT_LISTS.reduce((n, list) => n + whole[list].length, 0);
  told(items);
  while (after !== null) {
    const page = await read(after);
    for (const list of ALL_EXPORT_LISTS) items += append(whole, page, list);
    whole.paused = page.paused;
    whole.alert_topic = page.alert_topic;
    whole.wake_topic = page.wake_topic;
    whole.content_store = page.content_store;
    of ??= page.organization;
    after = page.next;
    told(items);
  }
  if (of === null) throw new Error("the export ended without saying which organization it is of");
  return { ...whole, organization: of };
}
