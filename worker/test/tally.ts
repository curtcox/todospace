// A small tally for tests, after the one cronly tests with (cronly/test-utils/fake-tally.js, same
// author): the two service routes the meter calls, with tally's rules for granting a lease.
const DAY = 86_400_000;
export const TALLY_KEY = "tly_todospace_test";

type Item = { settlement_id: string; account: string; amount_microdollars: number; lease_want_microdollars: number };

export function fakeTally(holds: Record<string, number>) {
  const leased = new Map<string, number>();
  const results = new Map<string, object>();
  const tally = { holds, revenue: 0, down: false, calls: [] as string[] };
  const held = (a: string) => holds[a] ?? 0;
  const view = (a: string) => ({ account: a, held_microdollars: held(a), leased_microdollars: leased.get(a) ?? 0, lease_expires_at: Date.now() + DAY, withdrawal_pending: false, policy: { settle_count: 1000, settle_amount_microdollars: 10_000, settle_max_age_ms: DAY } });
  const grant = (a: string, want: number) => leased.set(a, Math.min(Math.max(leased.get(a) ?? 0, want), held(a)));
  const settle = (i: Item) => {
    const before = results.get(i.settlement_id);
    if (before) return before;
    const accepted = Math.min(i.amount_microdollars, leased.get(i.account) ?? 0);
    holds[i.account] = held(i.account) - accepted;
    leased.set(i.account, (leased.get(i.account) ?? 0) - accepted);
    tally.revenue += accepted;
    grant(i.account, i.lease_want_microdollars);
    const result = { status: 200, accepted_microdollars: accepted, rejected_microdollars: i.amount_microdollars - accepted, ...view(i.account) };
    results.set(i.settlement_id, result);
    return result;
  };
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);
    tally.calls.push(origin + pathname);
    if (tally.down) return new Response("down", { status: 503 });
    if (request.headers.get("authorization") !== `Service ${TALLY_KEY}`) return Response.json({ code: "invalid_auth" }, { status: 401 });
    const body = (await request.json()) as { account: string; want_microdollars: number; items: Item[] };
    if (pathname === "/v1/service/leases") {
      grant(body.account, body.want_microdollars);
      return Response.json(view(body.account));
    }
    return Response.json({ results: body.items.map(settle) });
  };
  return { tally, fetch };
}
