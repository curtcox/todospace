// Who is using the site, in which organization, and the one client every page calls through. People
// sign in with devicebasedauth.org, which leaves a session cookie only the server reads; in local
// mode a name will do too (`Authorization: LocalDev <name>`). That name and the chosen
// organization are kept in the browser; the organizations themselves come from the directory
// (list_my_organizations).
import { computed, signal } from "@preact/signals";
import { callEnded, takeReports } from "./problems.ts";
import { LOCALDEV_SCHEME, NAMESPACE, NO_CREDENTIAL, SESSION_HEADER, SIGN_IN_PATHS, TodospaceError, createClient, isRecord, mustSignInAgain, type DeletedOrganization, type ErrorCode, type Me, type OrganizationView, type SignInMethod } from "@todospace/spec";
import { errorText } from "./forms.ts";
import { linkTo, opened, page, publicLink, visited } from "./route.ts";

const STORE = "todospace.session";

/** name: local mode's, or "" for a session cookie. */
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
/** How this server lets people sign in, once it has said. */
/** What comes before the colon in the actions credentials for this instance are granted. */
export const namespace = signal<string>(NAMESPACE);
export const methods = signal<readonly SignInMethod[]>([]);
/** The caller, once whoami has answered for this session. */
export const me = signal<Me | null>(null);
/** Whether anyone is signed in. */
export const signedIn = computed(() => me.value !== null);
/** The organizations the caller belongs to. */
export const organizations = signal<OrganizationView[]>([]);
/** Those the caller owns that were deleted, and can still be brought back. */
export const deleted = signal<DeletedOrganization[]>([]);
/** The organization every page works in, once one is chosen and the caller still belongs to it. */
export const current = computed(() => organizations.value.find((o) => o.id === session.value.organization) ?? null);

/** Whether something was refused until the person signs in again, to show that it is them. */
export const askedWho = signal(false);

export const client = computed(() =>
  createClient({
    baseUrl: location.origin,
    headers: session.value.name === "" ? { [SESSION_HEADER.name]: SESSION_HEADER.value } : { authorization: `${LOCALDEV_SCHEME} ${session.value.name}` },
    refused: (e) => {
      if (mustSignInAgain(e)) askedWho.value = true;
    },
    ended: callEnded,
  }),
);

/** The chosen organization's id, for calls. */
export const org = computed(() => session.value.organization);

function keep(next: Session): void {
  session.value = next;
  localStorage.setItem(STORE, JSON.stringify(next));
}

/** The caller's organizations, again. Answers what went wrong, or null. */
export async function loadOrganizations(): Promise<string | null> {
  try {
    const mine = await client.value.call("list_my_organizations", {});
    organizations.value = mine.organizations;
    deleted.value = mine.deleted;
    return null;
  } catch (e) {
    return errorText(e);
  }
}

/** Where signing in with devicebasedauth.org starts, to come back to this page. */
export const signInLink = (): string => `${SIGN_IN_PATHS.start}?${new URLSearchParams({ return: visited.value === null ? linkTo(page.value, opened.value) : publicLink(visited.value) }).toString()}`;

/** Check local mode's name with whoami, then keep it. Answers what went wrong, or null. */
export async function signIn(name: string): Promise<string | null> {
  const previous = session.value;
  session.value = { name, organization: previous.name === name ? previous.organization : "" };
  try {
    me.value = await client.value.call("whoami", {});
    keep(session.value);
    return await loadOrganizations();
  } catch (e) {
    session.value = previous;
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

/** Forget who was here. A session cookie is ended by the server, which the sign-out form asks (SIGN_IN_PATHS.end). */
export function signOut(): void {
  localStorage.removeItem(STORE);
  session.value = { name: "", organization: "" };
  me.value = null;
  organizations.value = [];
  deleted.value = [];
}

/** On load: how to sign in here and, if someone did, that it still holds and what they belong to. Answers what went wrong, or null. */
export async function resume(): Promise<string | null> {
  const resumed = session.value;
  /** Someone has signed in meanwhile: what is learnt of who was here before is not about them. */
  const over = () => session.value !== resumed;
  try {
    const here = await client.value.call("get_sign_in", {});
    [methods.value, namespace.value] = [here.methods, here.namespace];
    takeReports(here.problem_reports);
    if (over()) return null;
    const who = await client.value.call("whoami", {});
    if (over()) return null;
    me.value = who;
    return await loadOrganizations();
  } catch (e) {
    if (over()) return null;
    me.value = null;
    const nobody = session.value.name === "" && e instanceof TodospaceError && e.code === ("unauthenticated" satisfies ErrorCode) && e.body.reason === NO_CREDENTIAL;
    return nobody ? null : errorText(e);
  }
}
