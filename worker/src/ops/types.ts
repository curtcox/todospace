import type { Infer, KnownOperation, Operation, OperationName, ReplyOf } from "@todospace/spec";
import type { Env } from "../env.ts";
import type { Principal } from "../auth/principal.ts";

/** The surface a call came in through. */
export type Via = "rest" | "mcp";

/** What a handler receives besides its validated input. */
export interface OpCtx<P extends Principal | null = Principal | null> {
  env: Env;
  /** Null only for public operations called anonymously. */
  principal: P;
  now: number;
  dryRun: boolean;
  via: Via;
  req: Request | null;
}

export type Handler<I = never, C extends OpCtx = OpCtx, R = unknown> = (ctx: C, input: I) => Promise<R>;

/** A principal for every operation except public ones, which anonymous callers may use. */
type CtxFor<O extends Operation> = true extends O["public"] ? OpCtx : OpCtx<Principal>;

/** What a handler answers: its reply type (spec/src/replies.ts) for todospace's own operations. */
type ReplyFor<O extends Operation> = O["name"] extends OperationName ? ReplyOf<O["name"]> : unknown;

/**
 * The handler table for a list of operations: each handler takes its own operation's input type,
 * read from the operation's schema, and a principal unless the operation is public, and answers
 * its reply type. A missing handler, or one for the wrong input or reply, does not compile.
 */
export type HandlersFor<O extends Operation> = { [K in O as K["name"]]: Handler<Infer<K["input"]>, CtxFor<K>, ReplyFor<K>> };

/** The handler for one of todospace's own operations. */
export type HandlerOf<N extends OperationName> = HandlersFor<KnownOperation>[N];

/** A handler with its operation's types erased, as the runner calls it. */
export type ErasedHandler = (ctx: OpCtx, input: unknown) => Promise<unknown>;

/**
 * The one place handler types are erased. Sound because the runner validates the input against
 * the operation's schema, and refuses anonymous callers to operations that are not public, before
 * it calls a handler: exactly what HandlersFor promises each one.
 */
export const eraseHandlers = <O extends Operation>(handlers: HandlersFor<O>): Readonly<Partial<Record<string, ErasedHandler>>> =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the documented erasure point above
  handlers as unknown as Readonly<Partial<Record<string, ErasedHandler>>>;
