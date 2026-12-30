// Base64 of bytes, for files in JSON (a field whose schema has contentEncoding) and for content ids.

/** JSON Schema's word for a text that is a file's bytes in Base64. */
export const BASE64 = "base64";

export function encodeBytes(bytes: Uint8Array): string {
  let binary = "";
  // In pieces: a function takes only so many arguments.
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** The bytes, or null when it is not well formed. */
export function decodeBytes(encoded: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** How many characters so many bytes take. */
export const encodedLength = (bytes: number): number => Math.ceil(bytes / 3) * 4;
