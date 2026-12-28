// 256t content ids (PRINCIPLES §6): an 8-character base64url length prefix, then the content
// itself (64 bytes or less) or its SHA-512 digest, base64url without padding. Matches the
// reference implementation in curtcox/256t.org (implementations/ecmascript/cid.js).

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const fromBase64Url = (text: string): Uint8Array => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

function encodeLength(length: number): string {
  let remaining = Math.max(0, Math.floor(length));
  const bytes = new Uint8Array(6);
  for (let i = 5; i >= 0; i -= 1) {
    bytes[i] = remaining % 256;
    remaining = Math.floor(remaining / 256);
  }
  return toBase64Url(bytes);
}

/** The most bytes a CID holds in itself, in place of their digest. */
const HELD_IN_CID = 64;
/** The characters a length takes, and a digest. */
const PREFIX = 8;
const DIGEST = 86;

/** The 256t CID of some bytes or text. */
export async function computeCid(content: Uint8Array | string): Promise<string> {
  const data = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const suffix = data.length <= HELD_IN_CID ? toBase64Url(data) : toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-512", new Uint8Array(data))));
  return `${encodeLength(data.length)}${suffix}`;
}

/** True when the bytes match the CID (verify on every read, PRINCIPLES §6.1). */
export async function verifyCid(cid: string, content: Uint8Array | string): Promise<boolean> {
  return (await computeCid(content)) === cid;
}

/** The scheme of a link to content by its CID, whoever keeps it. */
export const CID_SCHEME = "t256:";
/** A CID, alone or as a t256: link, with what kind of file it is after it: t256:AAAA….md. */
const CID_LINK = new RegExp(`^(?:${CID_SCHEME})?([A-Za-z0-9_-]{${String(PREFIX)},})((?:\\.[A-Za-z0-9]+)*)$`, "i");

export interface CidLink {
  cid: string;
  /** How many bytes the content has. */
  bytes: number;
  /** The content, when the CID holds it: null for one that must be fetched. */
  held: Uint8Array | null;
}

/** What a CID or a t256: link names, or null when it is neither: a CID says how long its content is, so one cut short is found out. */
export function readCid(link: string): CidLink | null {
  const cid = CID_LINK.exec(link)?.[1];
  if (cid === undefined) return null;
  const [length, rest] = [cid.slice(0, PREFIX), cid.slice(PREFIX)];
  const bytes = fromBase64Url(length).reduce((n, b) => n * 256 + b, 0);
  if (rest.length % 4 === 1) return null;
  const said = fromBase64Url(rest);
  // One way only to write each: what is left over in the last character is zero.
  if (toBase64Url(said) !== rest) return null;
  if (bytes > HELD_IN_CID) return rest.length === DIGEST ? { cid, bytes, held: null } : null;
  return said.length === bytes ? { cid, bytes, held: said } : null;
}

/** Characters that would do something rather than show. */
const CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;

/** The text a CID or a t256: link holds in itself; null when it holds none, or what it holds is not text. */
export function textHeld(link: string): string | null {
  const held = readCid(link)?.held;
  if (held == null || held.length === 0) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(held);
    return CONTROLS.test(text) ? null : text;
  } catch {
    return null;
  }
}
