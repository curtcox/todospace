// Credentials that organizations give todospace to use for them, which it must be able to read back:
// encrypted with a key that only the Worker has (AES-256-GCM), so that neither the database nor a copy
// of it is enough. Each is bound to its organization, and opens for no other.
import { CIPHER } from "@todospace/spec";
import { allowsLocalDev, type Env } from "./env.ts";
import { ApiError, NOT_SET_UP } from "./errors.ts";
import { sha256 } from "./hash.ts";

const IV_BYTES = 12;

async function keyOf(env: Env): Promise<CryptoKey> {
  const secret = env.SEALING_KEY ?? (allowsLocalDev(env) ? "local mode's, which protects nothing" : undefined);
  if (secret === undefined) throw new ApiError("unavailable", "this instance is not set up to keep credentials", { reason: NOT_SET_UP.sealing });
  return crypto.subtle.importKey("raw", await sha256(secret), CIPHER, false, ["encrypt", "decrypt"]);
}

const asText = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const asBytes = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

const algorithm = (iv: Uint8Array, organization: string) => ({ name: CIPHER, iv, additionalData: new TextEncoder().encode(organization) });

export async function seal(env: Env, organization: string, credential: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await crypto.subtle.encrypt(algorithm(iv, organization), await keyOf(env), new TextEncoder().encode(credential));
  return asText(new Uint8Array([...iv, ...new Uint8Array(sealed)]));
}

/** What was sealed. Throws when it was with another key, or for another organization. */
export async function unseal(env: Env, organization: string, sealed: string): Promise<string> {
  const key = await keyOf(env);
  const bytes = asBytes(sealed);
  const opened = await crypto.subtle.decrypt(algorithm(bytes.slice(0, IV_BYTES), organization), key, bytes.slice(IV_BYTES)).catch(() => null);
  if (opened === null) throw new ApiError("unavailable", "the token or key kept here can no longer be read: set it again", { reason: NOT_SET_UP.resealed });
  return new TextDecoder().decode(opened);
}
