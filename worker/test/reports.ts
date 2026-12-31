// The operator's side of problem reports, for tests: a key pair, a small SubEtha that takes reports as REPORTS_PLAN.md
// there has it, and opening one (a compact JWE: ECDH-ES, A256GCM).
const CURVE = { name: "ECDH", namedCurve: "P-256" } as const;
const bytesOf = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const utf8 = new TextEncoder();
const uint32 = (n: number) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);

async function open(privateKey: CryptoKey, sealed: string): Promise<Record<string, unknown>> {
  const [header = "", , iv = "", body = "", tag = ""] = sealed.split(".");
  const { epk } = JSON.parse(new TextDecoder().decode(bytesOf(header))) as { epk: JsonWebKey };
  const theirs = await crypto.subtle.importKey("jwk", epk, CURVE, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: theirs } as unknown as SubtleCryptoDeriveKeyAlgorithm, privateKey, 256));
  const alg = utf8.encode("A256GCM");
  const hashed = await crypto.subtle.digest("SHA-256", new Uint8Array([...uint32(1), ...shared, ...uint32(alg.length), ...alg, ...uint32(0), ...uint32(0), ...uint32(256)]));
  const key = await crypto.subtle.importKey("raw", hashed, "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytesOf(iv), additionalData: utf8.encode(header) }, key, new Uint8Array([...bytesOf(body), ...bytesOf(tag)]));
  return JSON.parse(new TextDecoder().decode(plain)) as Record<string, unknown>;
}

interface Report {
  app: string;
  version: string;
  note: string;
  steps: { what: string; detail: Record<string, unknown> }[];
  errors: { name: string; message: string; request_id?: string }[];
}

/** An operator who takes reports, and what has come. */
export async function operator() {
  const pair = (await crypto.subtle.generateKey(CURVE, true, ["deriveBits"])) as CryptoKeyPair;
  const { x = "", y = "" } = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  const settings = { topic: "@op/todospace-reports", key: { kty: "EC", crv: "P-256", x, y }, days: 30 } as const;
  const relay = { tried: 0, down: false, came: [] as { device: string; request: Request; report: Report }[] };
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    relay.tried++;
    if (relay.down) return new Response("<h1>Bad gateway</h1>", { status: 502 });
    const { topic, id, device, sealed } = (await request.json()) as Record<"topic" | "id" | "device" | "sealed", string>;
    if (request.url !== "https://subetha.us/v1/reports" || topic !== settings.topic || !/^R-/.test(id) || !/^[\w-]{43}$/.test(device)) return Response.json({ error: "bad" }, { status: 400 });
    relay.came.push({ device, request, report: (await open(pair.privateKey, sealed)) as unknown as Report });
    return Response.json({ id, expires: 2_000_000_000 });
  };
  return { settings, relay, fetch };
}
