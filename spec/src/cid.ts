// 256t content ids (PRINCIPLES §6): an 8-character base64url length prefix, then the content
// itself (64 bytes or less) or its SHA-512 digest, base64url without padding. Matches the
// reference implementation in curtcox/256t.org (implementations/ecmascript/cid.js).

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function encodeLength(length: number): string {
  let remaining = Math.max(0, Math.floor(length));
  const bytes = new Uint8Array(6);
  for (let i = 5; i >= 0; i -= 1) {
    bytes[i] = remaining % 256;
    remaining = Math.floor(remaining / 256);
  }
  return toBase64Url(bytes);
}

/** The 256t CID of some bytes or text. */
export async function computeCid(content: Uint8Array | string): Promise<string> {
  const data = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const suffix = data.length <= 64 ? toBase64Url(data) : toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-512", new Uint8Array(data))));
  return `${encodeLength(data.length)}${suffix}`;
}

/** True when the bytes match the CID (verify on every read, PRINCIPLES §6.1). */
export async function verifyCid(cid: string, content: Uint8Array | string): Promise<boolean> {
  return (await computeCid(content)) === cid;
}
