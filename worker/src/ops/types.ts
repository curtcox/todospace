import type { Infer, KnownOperation, Operation, OperationName } from "@todospace/spec";
import type { Env } from "../env.ts";
import type { Principal } from "../auth/principal.ts";
import type { Write } from "../idempotency.ts";
import type { CapabilityLimit } from "../analysis/capabilities.ts";
import type { QueueLimit } from "../analysis/queues.ts";
import type { Payment } from "../org/db.ts";
import type { KeyedRequest } from "../replay.ts";

/** The surface a call came in through. */
export type Via = "rest" | "mcp";

/** What a handler receives besides its validated input. */
export interface OpCtx<P extends Principal | null = Principal | null> {
  env: Env;
  /** Null only for public operations called anonymously. */
  principal: P;
  /** The queues the caller is limited to in the organization the input names. */
  queues: QueueLimit;
  /** The capabilities they may offer there. */
  capabilities: CapabilityLimit;
  /** Whether they may act on what others reported there: they hold the operation's forOthers. */
  others: boolean;
  /** Whether this call has the fresh approval that some take (PLAN §7, step-up), or needs none, changing nothing. */
  approved: boolean;
  /** Get one, for a call that turns out to need it, on work in this queue. Throws while there is none. */
  approve: (queue: string) => Promise<void>;
  /** For a call that waits: whom to charge now, if the caller may still do what they could when it began; null if anything about that has changed. */
  standing: () => Promise<Pick<OpCtx, "payment"> | null>;
  /** Whom to charge for the call; undefined where it names no organization. */
  payment: Payment | undefined;
  now: number;
  dryRun: boolean;
  /** The Idempotency-Key a write carried, for the organization's object, which keeps the reply with the write. */
  keyed: KeyedRequest | null;
  /** How the Worker's own operations write to D1: in one transaction, which keeps the reply for a keyed write's retries. */
  write: Write;
  via: Via;
  req: Request | null;
}

export type Handler<I = never, C extends OpCtx = OpCtx, R = unknown> = (ctx: C, input: I) => Promise<R>;

/** A principal for every operation except public ones, which anonymous callers may use. */
type CtxFor<O extends Operation> = true extends O["public"] ? OpCtx : OpCtx<Principal>;

/**
 * The handler table for a list of operations: each handler takes its own operation's input type
 * and answers its reply type, both read from the operation's schemas, and has a principal unless
 * the operation is public. A missing handler, or one for the wrong input or reply, does not compile.
 */
export type HandlersFor<O extends Operation> = { [K in O as K["name"]]: Handler<Infer<K["input"]>, CtxFor<K>, Infer<K["reply"]>> };

/** The handler for one of todospace's own operations. */
export type HandlerOf<N extends OperationName> = HandlersFor<KnownOperation>[N];

/** A handler with its operation's types erased, as the runner calls it. */
export type ErasedHandler = (ctx: OpCtx, input: unknown) => Promise<unknown>;
/** Handlers by their operation's name. */
export type ErasedHandlers = Readonly<Partial<Record<string, ErasedHandler>>>;

/**
 * The one place handler types are erased. Sound because the runner validates the input against
 * the operation's schema, and refuses anonymous callers to operations that are not public, before
 * it calls a handler: exactly what HandlersFor promises each one. It checks the reply against the
 * reply schema after.
 */
export const eraseHandlers = <O extends Operation>(handlers: HandlersFor<O>): ErasedHandlers =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the documented erasure point above
  handlers as unknown as ErasedHandlers;
