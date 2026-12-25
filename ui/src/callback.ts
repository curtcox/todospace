// What another app sent someone here for, and the way back with the answer (PLAN §8.8): return-URL
// callbacks, #r1., with Fragment Kit's rules. Nothing is sent but by a click, after the page showed where to.
import { signal } from "@preact/signals";
import { CALLBACK_VERBS, HOUR_MS, explain, isRecord, type CallbackTask } from "@todospace/spec";
import { callbackResponse, takeCallbackRequest, type CallbackRequest, type CallbackResult } from "../vendor/fragment-kit-v0.12.2/src/core/callbacks.js";
import { linkTo } from "./route.ts";

/** A request, and the task it proposes to report, which is only text to start the form with. */
export type Asked = Pick<CallbackRequest, "return" | "state" | "origin"> & { verb: string; title: string; body: string; until: number };

/** Kept for this tab, since signing in leaves the page. */
const STORE = "todospace.asked";

function kept(now: number): Asked | null {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(STORE) ?? "null");
    if (!isRecord(v) || typeof v.until !== "number" || v.until < now) return null;
    const { return: back, state, origin, verb, title, body, until } = v;
    if (typeof back === "string" && typeof state === "string" && typeof origin === "string" && typeof verb === "string" && typeof title === "string" && typeof body === "string") return { return: back, state, origin, verb, title, body, until };
  } catch {
    // A saved value that does not parse is the same as none.
  }
  return null;
}

/** The request in the page's address, taken out of it and kept; else the one kept before. */
function take(now: number): { asked: Asked | null; problem: string } {
  try {
    const request = takeCallbackRequest();
    if (request === null) return { asked: kept(now), problem: "" };
    const given = new URLSearchParams(location.hash.slice(1));
    history.replaceState(history.state, "", location.pathname + location.search);
    const asked = { return: request.return, state: request.state, origin: request.origin, verb: request.verb ?? CALLBACK_VERBS[0], title: given.get("title") ?? "", body: given.get("body") ?? "", until: now + HOUR_MS };
    sessionStorage.setItem(STORE, JSON.stringify(asked));
    return { asked, problem: "" };
  } catch (e) {
    sessionStorage.removeItem(STORE);
    return { asked: null, problem: `Another app sent you here with a request that can't be answered: ${explain(e)}` };
  }
}

const taken = take(Date.now());
/** What another app asked for and has not been answered, if anything. */
export const asked = signal<Asked | null>(taken.asked);
/** Why the request this page was opened with can't be answered, if it can't. */
export const askedBadly = taken.problem;

/** Forget it: the person stays here, and the other app hears nothing. */
export function ignore(): void {
  sessionStorage.removeItem(STORE);
  asked.value = null;
}

/** Go back to the app that asked, with the answer. Only from a click on a page that names its origin. */
export function answer(to: Asked, result: CallbackResult): void {
  const back = callbackResponse(to, { from: location.origin, verb: to.verb, result, approved: true });
  ignore();
  location.assign(back);
}

/** A task, as an answer names it. */
export const taskAnswer = (organization: string, { id, title }: { id: string; title: string }): CallbackResult => {
  const task: CallbackTask = { organization, id, title, url: new URL(linkTo("/manage", id), location.origin).href };
  return { ok: { task } };
};
