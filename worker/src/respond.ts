// How the Worker answers API calls: JSON that is never cached, since operation results, errors
// and local mode's dev answers all carry one principal's or one moment's state. Discovery
// documents (health, OpenAPI, llms.txt) may be cached and don't come through here.

/** For answers no cache may keep. */
export const NOT_CACHED = { "cache-control": "no-store" } as const;

/** No search engine is to list them, those anyone may read included. */
export function apiJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { ...NOT_CACHED, "x-robots-tag": "noindex" } });
}
