// Reading request bodies, up to a size: one Worker serves many requests from the same memory.
import { ApiError } from "./errors.ts";

const MIB = 1024 * 1024;
/** Bytes a body may have. A call's leaves room for the largest report its schema allows; an event from DBA is small, and read before anyone is known. */
export const BODY_LIMIT = { call: 8 * MIB, event: MIB / 4 } as const;

/** A request's body as text. Throws too_large, having read no further, past the limit. */
export async function readText(req: Request, limit: number): Promise<string> {
  if (req.body === null) return "";
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for await (const chunk of req.body) {
    size += chunk.byteLength;
    if (size > limit) throw new ApiError("too_large", `the request body may have at most ${String(limit)} bytes`, { limit });
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}
