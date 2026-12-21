// Who is using the site, and the one client every page calls through. Until DBA sign-in (^dba),
// the only credential is local mode's: `Authorization: LocalDev <name>`, which the server refuses
// outside local mode. The name and organization are kept in the browser.
import { computed, signal } from "@preact/signals";
import { LOCALDEV_REFUSED, LOCALDEV_SCHEME, TodospaceError, createClient, isRecord, type Me } from "@todospace/spec";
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

export const client = computed(() =>
  createClient({ baseUrl: location.origin, headers: { authorization: `${LOCALDEV_SCHEME} ${session.value.name}` } }),
);

/** The organization every page works in. */
export const org = computed(() => session.value.organization);

/** A fresh idempotency key, so a retried click does not do the work twice. */
export const newKey = (): string => crypto.randomUUID();

/** Check the name with whoami, then keep it. Answers what went wrong, or null. */
export async function signIn(next: Session): Promise<string | null> {
  const previous = session.value;
  session.value = next;
  try {
    me.value = await client.value.call("whoami", {});
    localStorage.setItem(STORE, JSON.stringify(next));
    return null;
  } catch (e) {
    session.value = previous;
    if (e instanceof TodospaceError && e.body.reason === LOCALDEV_REFUSED) {
      return "This server is not in local mode, and sign-in with DBA credentials is not built yet: run it with pnpm dev.";
    }
    return errorText(e);
  }
}

export function signOut(): void {
  localStorage.removeItem(STORE);
  session.value = { name: "", organization: "" };
  me.value = null;
}

/** On load: if a name was kept, check it is still good. */
export async function resume(): Promise<void> {
  if (session.value.name === "") return;
  try {
    me.value = await client.value.call("whoami", {});
  } catch {
    me.value = null;
  }
}
