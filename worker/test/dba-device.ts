// Devices for tests, with credentials from local mode's stand-in for devicebasedauth.org.
import { SELF } from "cloudflare:test";
// The tests act as devices, which use DBA's own library.
import { createProof, exportPublicJwk, generateKeyPair } from "@devicebasedauth/verify";

export const BASE = "https://todospace.test";
const DEV = `${BASE}/dev/dba`;

export interface Issued {
  credential: string;
  credential_id: string;
}

async function issue(body: Record<string, unknown>): Promise<Issued> {
  const res = await SELF.fetch(`${DEV}/credentials`, { method: "POST", body: JSON.stringify(body) });
  if (res.status !== 201) throw new Error(await res.text());
  return res.json();
}

/** Revoke a credential, answering the signed event DBA would send. */
export async function revokeAtIssuer(id: string): Promise<string> {
  const res = await SELF.fetch(`${DEV}/credentials/${id}`, { method: "DELETE" });
  return ((await res.json()) as { event: string }).event;
}

export const sendEvent = (event: string): Promise<Response> => SELF.fetch(`${BASE}/hooks/dba`, { method: "POST", headers: { "content-type": "application/jwt" }, body: event });

/** Grants for all an owner may do, asking the owner each time for what needs an approval. */
export const OWNER_GRANTS = [{ actions: ["todospace:*"] }, { actions: ["todospace:admin:*"], require: { step_up: true } }];

/** Answer an approval, where a refusal says to. */
export const answerApproval = (error: { approve_url: string }, answer = "allow"): Promise<Response> => SELF.fetch(error.approve_url, { method: "POST", body: new URLSearchParams({ answer }) });

const send = async (method: string, path: string, headers: Record<string, string>, body?: unknown) => {
  const res = await SELF.fetch(BASE + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
};

/** A device with its own key and credential. */
export async function device(account: string, more: Record<string, unknown> = {}) {
  const { privateKey, publicKey } = await generateKeyPair();
  const publicJwk = await exportPublicJwk(publicKey);
  const issued = await issue({ account, public_jwk: publicJwk, ...more });
  const headers = async (method: string, path: string): Promise<Record<string, string>> => ({
    authorization: `DBA ${issued.credential}`,
    dpop: await createProof({ privateKey, publicJwk, method, url: BASE + path, credential: issued.credential }),
  });
  return { id: issued.credential_id, headers, call: async (method: string, path: string, body?: unknown) => send(method, path, await headers(method, path), body) };
}

/** An owner's own device: whatever its calls wait for, the owner approves. */
export async function ownerDevice(account: string, more: Record<string, unknown> = {}) {
  const d = await device(account, { kind: "desktop", grants: OWNER_GRANTS, ...more });
  const call: typeof d.call = async (method, path, body) => {
    const first = await d.call(method, path, body);
    if (first.body.error?.code !== "step_up_required") return first;
    await answerApproval(first.body.error);
    return d.call(method, path, body);
  };
  return { ...d, call };
}

/** Calls with a bearer token: what an MCP client's connection holds, or a device's short-lived one. */
export async function bearer(account: string, more: Record<string, unknown> = {}) {
  const issued = await issue({ account, type: "connector", ...more });
  const headers = { authorization: `Bearer ${issued.credential}` };
  return { id: issued.credential_id, headers, call: (method: string, path: string, body?: unknown) => send(method, path, headers, body) };
}
