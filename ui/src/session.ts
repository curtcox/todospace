// Who is using the site, in which organization, and the one client every page calls through.
// Until DBA sign-in (^dba), the only credential is local mode's: `Authorization: LocalDev <name>`,
// which the server refuses outside local mode. The name and the chosen organization are kept in
// the browser; the organizations themselves come from the directory (list_my_organizations).
import { computed, signal } from "@preact/signals";
import { LOCALDEV_REFUSED, LOCALDEV_SCHEME, TodospaceError, createClient, isRecord, type Me, type OrganizationView } from "@todospace/spec";
import { errorText } from "./forms.ts";

const STORE = "todospace.session";

export type Session = { name: string; organization: string };

function load(): Session {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STORE) ?? "null");
    if (isRecord(v) && typeof v.name === "string" && typeof v.organization === "string") return { name: v.name, organization: v.organization };
  } catch {
    // A saved value that does not parse is the same as none.
  }
  return { name: "", organization: "" };
}

export const session = signal<Session>(load());
/** The caller, once whoami has answered for this session's name. */
export const me = signal<Me | null>(null);
/** The organizations the caller belongs to. */
export const organizations = signal<OrganizationView[]>([]);
/** The organization every page works in, once one is chosen and the caller still belongs to it. */
export const current = computed(() => organizations.value.find((o) => o.id === session.value.organization) ?? null);

export const client = computed(() =>
  createClient({ baseUrl: location.origin, headers: { authorization: `${LOCALDEV_SCHEME} ${session.value.name}` } }),
);

/** The chosen organization's id, for calls. */
export const org = computed(() => session.value.organization);

/** A fresh idempotency key, so a retried click does not do the work twice. */
export const newKey = (): string => crypto.randomUUID();

function keep(next: Session): void {
  session.value = next;
  localStorage.setItem(STORE, JSON.stringify(next));
}

/** The caller's organizations, again. Answers what went wrong, or null. */
export async function loadOrganizations(): Promise<string | null> {
  try {
    organizations.value = (await client.value.call("list_my_organizations", {})).organizations;
    return null;
  } catch (e) {
    return errorText(e);
  }
}

/** Check the name with whoami, then keep it. Answers what went wrong, or null. */
export async function signIn(name: string): Promise<string | null> {
  const previous = session.value;
  session.value = { name, organization: previous.name === name ? previous.organization : "" };
  try {
    me.value = await client.value.call("whoami", {});
    keep(session.value);
    return await loadOrganizations();
  } catch (e) {
    session.value = previous;
    if (e instanceof TodospaceError && e.body.reason === LOCALDEV_REFUSED) {
      return "This server is not in local mode, and sign-in with DBA credentials is not built yet: run it with pnpm dev.";
    }
    return errorText(e);
  }
}

/** Work in this organization, which the caller belongs to (it is added to the list if new). */
export function choose(o: OrganizationView): void {
  if (!organizations.value.some((x) => x.id === o.id)) organizations.value = [...organizations.value, o];
  keep({ ...session.value, organization: o.id });
}

/** Back to choosing an organization. */
export function leaveOrganization(): void {
  keep({ ...session.value, organization: "" });
}

export function signOut(): void {
  localStorage.removeItem(STORE);
  session.value = { name: "", organization: "" };
  me.value = null;
  organizations.value = [];
}

/** On load: if a name was kept, check it is still good, and what it belongs to. */
export async function resume(): Promise<void> {
  if (session.value.name === "") return;
  try {
    me.value = await client.value.call("whoami", {});
    await loadOrganizations();
  } catch {
    me.value = null;
  }
}
