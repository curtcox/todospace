// Meta: the caller, and how to sign in. One area of the operation list (spec/src/operations.ts).
import { SIGN_IN, ME } from "../replies.ts";
import { s } from "../schema.ts";
import { op } from "./shared.ts";

export const META_OPERATIONS = [
  op({
    name: "whoami",
    method: "GET",
    path: "/v1/me",
    summary: "Who the caller is: principal id, kind, display name and the scopes this credential holds",
    scope: null,
    input: s.obj({}),
    reply: ME,
    tags: ["account"],
    readOnly: true,
    webmcp: true,
  }),

  op({
    name: "get_sign_in",
    method: "GET",
    path: "/v1/sign-in",
    summary: "How to sign in here: the kinds of credential accepted, who issues them, the site name they must be for, and what their actions begin with",
    scope: null,
    public: true,
    input: s.obj({}),
    reply: SIGN_IN,
    tags: ["account"],
    readOnly: true,
    // The MCP server asks for a credential first, and says how to get one.
    restOnly: true,
  }),
] as const;
