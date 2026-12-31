// What the caller is, and how to sign in.
import { PRINCIPAL_KINDS, SCOPES } from "../actions.ts";
import { SIGN_IN_METHODS } from "../environments.ts";
import { PRINCIPAL_ID } from "../fields.ts";
import { REPORT_SETTINGS } from "../reports.ts";
import { type Infer, s } from "../schema.ts";

/** whoami: the caller. */
export const ME = s.obj({
  id: PRINCIPAL_ID,
  member: s.str({ minLength: 1, description: "Who organizations know the caller as: their account, which an agent's own id begins with" }),
  kind: s.enum(PRINCIPAL_KINDS),
  display_name: s.str(),
  scopes: s.arr(s.enum(SCOPES)),
  limits: s.arr(s.obj({ scope: s.enum(SCOPES), resources: s.arr(s.str()) }), { description: "Scopes held only for some organizations or queues, and which: org:<organization>, or queue:<organization>/<name>; a * at the end stands for anything" }),
  online_scopes: s.arr(s.enum(SCOPES), { description: "Scopes among these that the credential's issuer decides each time they are used: they have a limited number of uses, or need someone's approval" }),
  credential_id: s.str(),
});
export type Me = Infer<typeof ME>;

/** How to say who is calling this instance. */
export const SIGN_IN = s.obj({
  methods: s.arr(s.enum(SIGN_IN_METHODS)),
  issuer: s.str({ description: "Whose credentials are accepted" }),
  audience: s.str({ description: "The site name a credential must be issued for" }),
  namespace: s.str({ description: "What comes before a scope and a colon in the actions a credential is granted" }),
  problem_reports: s.nullable(
    s.obj({
      to: REPORT_SETTINGS,
      relay: s.str({ description: "The SubEtha that carries them" }),
      release: s.str({ description: "What is deployed here, for a report to name" }),
    }),
    { description: "Where a person's problem report about this instance goes, if its operator takes any" },
  ),
});
