// How the Worker answers API calls: JSON that is never cached, since operation results, errors
// and local mode's dev answers all carry one principal's or one moment's state. Discovery
// documents (health, OpenAPI, llms.txt) may be cached and don't come through here.

export function apiJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}
