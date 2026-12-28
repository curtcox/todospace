// The interfaces todospace uses to reach outside services (PRINCIPLES §3.3.2). Each has a local
// stand-in (local.ts) and, in later phases, a real implementation.

/** tally, through the meter (PLAN §10). Amounts are integer micro-dollars; a payer is the member id organizations know. */
export interface Ledger {
  /** Reserve before acting (PRINCIPLES §4.1.3): so much, or what the payer has if that is at least atLeast. Idempotent by id. Throws when the ledger cannot say. */
  reserve(r: { payer: string; id: string; microdollars: number; atLeast: number }): Promise<Reservation>;
  /** Settle a reservation to its actual cost, at most the reserved amount, giving back the rest. One settled before, or never made, is left as it is. */
  commit(r: { payer: string; id: string }, microdollars: number): Promise<void>;
  /** What the payer still allows; null when there is no limit, or it cannot be read now. */
  allowance(payer: string): Promise<number | null>;
}

export type Reservation =
  | { ok: true; microdollars: number }
  /** The payer allows too little; where they can allow more. */
  | { ok: false; topup_url: string | null };

/** A topic, and a credential of its owner's to use it with. */
export interface MessageTopic {
  topic: string;
  token: string;
}

interface Message {
  title: string;
  body: string;
  /** 5 is the most urgent: whoever subscribes says what each reaches them by. */
  priority: 1 | 2 | 3 | 4 | 5;
  tags: readonly string[];
  /** What opens when it is tapped. */
  click?: string;
  /** In seconds since the epoch: nobody is told of it after. */
  expires: number;
}

/**
 * SubEtha topics (PLAN §5.10). Each throws unavailable when the same may work later, and conflict
 * when it is refused as it stands.
 */
export interface Messaging {
  /** Send a message, once for each key, and answer its id. */
  publish(to: MessageTopic, message: Message, key: string): Promise<string>;
  /** How someone acknowledged a message, null if nobody has, or that it is gone: too old to be. */
  asked(to: MessageTopic, id: string): Promise<{ via: string } | "gone" | null>;
  /** Acknowledge a message, so that nobody else is told of it. */
  acknowledge(to: MessageTopic, id: string): Promise<void>;
}

/** What to publish: more than 64 bytes, since a CID holds fewer itself. */
interface Upload {
  /** Its 256t CID. */
  cid: string;
  bytes: Uint8Array;
  /** Its media type. */
  type: string;
  /** For how long it is paid for. */
  keep_months: number;
  now: number;
}

/**
 * HashBin, for 256t content (PLAN §8.8), with an API key of whoever pays there. Content there is
 * public. Each throws unavailable when the same may work later, and conflict when it is refused.
 */
export interface Content {
  /** See that a key may publish, which costs nothing. */
  tryKey(key: string): Promise<void>;
  /** Publish it, unless it is there already for about as long: until when it is kept, and what it cost. */
  publish(key: string, upload: Upload): Promise<{ kept_until: number; microdollars: number }>;
}

export interface Providers {
  ledger: Ledger;
  messaging: Messaging;
  content: Content;
}
