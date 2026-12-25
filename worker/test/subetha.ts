// A small SubEtha for tests: the three calls the adapter makes, as its documentation has them
// (publish, ack and traces), for one topic and the token of its owner.
export const TOPIC = "@ana/todospace";
export const TOKEN = "se_test_owner";

interface Sent {
  id: string;
  body: Record<string, unknown>;
  ack: { time: number; via: string } | null;
}

const refusal = (http: number, error: string, message = error) => Response.json({ error, http, message }, { status: http });

export function fakeSubetha() {
  const byKey = new Map<string, Sent>();
  const subetha = { sent: [] as Sent[], calls: [] as string[], down: false, broke: false, /** Forget everything, as it does in time. */ forget: () => { subetha.sent = []; } };
  const find = (id: unknown) => subetha.sent.find((m) => m.id === id);
  const publish = async (request: Request): Promise<Response> => {
    const key = request.headers.get("idempotency-key") ?? "";
    const body = (await request.json()) as Record<string, unknown>;
    if (body.topic !== TOPIC) return refusal(403, "forbidden", "This token may not publish to that topic");
    if (typeof body.title !== "string" || body.title.length > 256 || typeof body.message !== "string" || typeof body.expires !== "number") return refusal(400, "invalid_message");
    const before = byKey.get(key);
    if (before) return JSON.stringify(before.body) === JSON.stringify(body) ? Response.json({ ...body, id: before.id }, { headers: { "x-duplicate": "1" } }) : refusal(409, "idempotency_conflict");
    const message: Sent = { id: `01M${String(subetha.sent.length)}`, body, ack: null };
    byKey.set(key, message);
    subetha.sent.push(message);
    return Response.json({ ...body, id: message.id });
  };
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const { origin, pathname, searchParams } = new URL(request.url);
    subetha.calls.push(`${request.method} ${origin}${pathname}`);
    if (subetha.down) return new Response("<h1>Bad gateway</h1>", { status: 502 });
    if (request.headers.get("authorization") !== `Bearer ${TOKEN}`) return refusal(401, "unauthorized", "Unknown or revoked token");
    if (subetha.broke) return refusal(402, "insufficient_balance", "Top up to publish");
    if (request.method === "POST" && pathname === "/") return publish(request);
    if (request.method === "POST" && pathname === "/v1/ack") {
      const { topic, id, via } = (await request.json()) as { topic: string; id: string; via: string };
      const m = topic === TOPIC ? find(id) : undefined;
      if (m === undefined) return refusal(404, "not_found");
      m.ack ??= { time: Date.now(), via };
      return Response.json({ acked: true });
    }
    const m = searchParams.get("topic") === TOPIC ? find(pathname.split("/v1/traces/")[1]) : undefined;
    return m === undefined ? refusal(404, "not_found") : Response.json({ id: m.id, ack: m.ack, delivery: { state: m.ack ? "acknowledged" : "pending" } });
  };
  return { subetha, fetch };
}
