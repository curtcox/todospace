// Types for the parts of callbacks.js that todospace uses. The kit ships none.

/** What another app asked for: where to answer, the nonce to answer with, and the operation, if it named one. */
export interface CallbackRequest {
  readonly return: string;
  readonly state: string;
  readonly verb: string | null;
  /** The exact origin of `return`, to show the person before anything is sent there. */
  readonly origin: string;
}
export type CallbackResult = { ok: unknown } | { cancelled: true } | { error: { code: string; message: string } };
/** The request in the page's address, whose parameters it removes, or null. Throws when there is one that breaks a rule. */
export function takeCallbackRequest(at?: { location?: { href: string }; history?: Pick<History, "state" | "replaceState"> }): CallbackRequest | null;
/** The address that carries the answer. approved: the person was shown request.origin, and agreed. */
export function callbackResponse(request: Pick<CallbackRequest, "return" | "state">, answer: { from: string; result: CallbackResult; verb: string; approved: boolean }): string;
/** What a fragment answers, or null when it is no callback. */
export function parseCallbackFragment(hash: string): { from: string; verb: string; state: string; result: CallbackResult } | null;
