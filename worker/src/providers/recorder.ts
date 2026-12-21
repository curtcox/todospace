// What the local stand-ins would have sent, kept in D1 so it survives between requests in
// `wrangler dev` and can be read at GET /dev/recordings (local mode only).
import type { ProviderKind } from "@todospace/spec";

export interface Recording {
  seq: number;
  provider: ProviderKind;
  action: string;
  payload: unknown;
  created_at: number;
}

export interface Recorder {
  record(provider: ProviderKind, action: string, payload: unknown): Promise<void>;
  list(provider?: ProviderKind): Promise<Recording[]>;
  clear(): Promise<void>;
}

export function d1Recorder(db: D1Database, now: () => number = Date.now): Recorder {
  return {
    async record(provider, action, payload) {
      await db.prepare("INSERT INTO dev_recordings (provider, action, payload_json, created_at) VALUES (?, ?, ?, ?)").bind(provider, action, JSON.stringify(payload), now()).run();
    },
    async list(provider) {
      const q = provider
        ? db.prepare("SELECT seq, provider, action, payload_json, created_at FROM dev_recordings WHERE provider = ? ORDER BY seq").bind(provider)
        : db.prepare("SELECT seq, provider, action, payload_json, created_at FROM dev_recordings ORDER BY seq");
      const { results } = await q.all<{ seq: number; provider: ProviderKind; action: string; payload_json: string; created_at: number }>();
      return results.map((r) => ({ seq: r.seq, provider: r.provider, action: r.action, payload: JSON.parse(r.payload_json) as unknown, created_at: r.created_at }));
    },
    async clear() {
      await db.batch([db.prepare("DELETE FROM dev_recordings"), db.prepare("DELETE FROM dev_ledger"), db.prepare("DELETE FROM dev_reservations")]);
    },
  };
}
