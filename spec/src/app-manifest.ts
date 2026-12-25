// What todospace tells other apps it can do for them: a 256t-app manifest, version 1 (PLAN §8.8),
// so that an app can offer it without guessing. It promises only what the website does.
import { SERVICE_NAME, SERVICE_SUMMARY } from "./about.ts";
import { JSON_MEDIA_TYPE } from "./wire.ts";

/** What another app can ask of the website through a return-URL callback (#r1.). The first is meant when it names none. */
export const CALLBACK_VERBS = ["pick", "report"] as const;
export type CallbackVerb = (typeof CALLBACK_VERBS)[number];

/** What each takes, in the fragment, beside its answer. */
const TAKES: Record<CallbackVerb, readonly string[]> = { pick: [], report: ["application/x-www-form-urlencoded"] };

/** The task an answer names. */
export interface CallbackTask {
  organization: string;
  id: string;
  title: string;
  /** Its page. */
  url: string;
}

export const appManifest = (publicUrl: string): Record<string, unknown> => ({
  format: "256t-app",
  version: 1,
  name: SERVICE_NAME,
  description: SERVICE_SUMMARY,
  origin: new URL(publicUrl).origin,
  path: "/",
  opens: [],
  operations: [],
  callbacks: CALLBACK_VERBS.map((verb) => ({ verb, ...(TAKES[verb].length > 0 ? { input: TAKES[verb] } : {}), returns: [JSON_MEDIA_TYPE] })),
});
