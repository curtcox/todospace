// Local mode's stand-in for devicebasedauth.org (PLAN §6.3), served under /dev/dba: it signs anyone
// in by the name they type, issues credentials for any key, decides their uses, and revokes them, signing with a key
// made on first use. So the real verifier and sign-in run in local mode and tests without an
// account. It answers only in local and test environments (worker/src/dev.ts). This file owns the
// dev_issuer, dev_credentials and dev_approvals tables.
import { actionCatalog, HOUR_MS, CONTENT_TYPE_HEADER, audienceOf, isRecord, parseJson, defined, type ErrorCode, type PrincipalKind } from "@todospace/spec";
import { ACCESS_TYP, CONNECTOR_TYP, CREDENTIAL_TYP, EVENT_TYP, deviceKeyId, evaluateGrants, generateKeyPair, issuerSigner, jwkThumbprint, jwksFor, setBit, sha256b64u, signCredential, signJws, signStatusList, verifyJws, type Signer } from "@devicebasedauth/verify";
import { BODY_LIMIT, readText } from "../body.ts";
import { namespaceOf, type Env } from "../env.ts";
import { ApiError, noRoute } from "../errors.ts";
import { randomDigits } from "../ids.ts";
import { apiJson } from "../respond.ts";

const PREFIX = "/dev/dba";
const CODE_TYP = "dev-code+jwt";
/** DBA's code for a use that waits for an approval. */
export const GATE_PENDING = "gate_pending";
/** Its code for a use no grant allows. */
const NOT_ALLOWED = "forbidden" satisfies ErrorCode;

/** The stand-in's address, as an issuer. */
export const localIssuer = (env: Env): string => new URL(PREFIX, env.PUBLIC_URL).href;

const nowS = () => Math.floor(Date.now() / 1000);

/** The key it signs with, made once and kept, so every isolate has the same one. */
async function signerOf(env: Env): Promise<{ signer: Signer; jwks: object }> {
  const read = () => env.DB.prepare("SELECT key_json FROM dev_issuer WHERE id = 1").first<{ key_json: string }>();
  let row = await read();
  if (!row) {
    const { privateKey } = await generateKeyPair(true);
    const made = { kid: `dev-${randomDigits(10)}`, jwk: await crypto.subtle.exportKey("jwk", privateKey) };
    await env.DB.prepare("INSERT OR IGNORE INTO dev_issuer (id, key_json) VALUES (1, ?)").bind(JSON.stringify(made)).run();
    row = await read();
  }
  const kept = parseJson(row?.key_json ?? "null");
  if (!isRecord(kept) || typeof kept.kid !== "string" || !isRecord(kept.jwk)) throw new Error("dev_issuer keeps no key");
  const key = { kid: kept.kid, jwk: kept.jwk };
  return { signer: await issuerSigner(key), jwks: jwksFor([key]) };
}

/** An account's id, from any name: DBA's allow letters, digits, dash and underscore. */
const accountFor = (name: string): string => `acct_${name.trim().replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 60)}`;

const escaped = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${String(c.charCodeAt(0))};`);

const page = (main: string): Response =>
  new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Pretend devicebasedauth.org</title><body style="font:16px system-ui;max-width:30rem;margin:4rem auto;padding:0 1rem"><h1>Pretend devicebasedauth.org</h1>${main}</body></html>`,
    { headers: { [CONTENT_TYPE_HEADER]: "text/html; charset=utf-8" } },
  );

/** The page that stands for DBA's: it asks only for a name. */
function askWho(params: URLSearchParams): Response {
  const hidden = [...params].map(([k, v]) => `<input type="hidden" name="${escaped(k)}" value="${escaped(v)}">`).join("");
  return page(`<p>Local mode's stand-in. Any name signs in.</p><form>${hidden}<label>Account <input name="account" required autofocus></label> <button>Approve</button></form>`);
}

async function authorize(env: Env, params: URLSearchParams): Promise<Response> {
  const asked = Object.fromEntries(params);
  const back = URL.canParse(asked.redirect_uri ?? "") ? new URL(asked.redirect_uri ?? "") : null;
  if (back?.origin !== new URL(env.PUBLIC_URL).origin) throw new ApiError("validation_failed", "redirect_uri must be on this instance");
  const name = asked.account;
  if (!name) return askWho(params);
  const { signer } = await signerOf(env);
  const code = { acct: accountFor(name), name, nonce: params.get("nonce"), challenge: params.get("code_challenge"), exp: nowS() + 60 };
  back.searchParams.set("code", await signJws({ typ: CODE_TYP, kid: signer.kid }, code, signer.key));
  back.searchParams.set("state", params.get("state") ?? "");
  return new Response(null, { status: 302, headers: { location: back.href } });
}

async function token(env: Env, form: URLSearchParams): Promise<Response> {
  const { signer } = await signerOf(env);
  const code = await verifyJws(form.get("code") ?? "", signer.publicJwk).catch(() => null);
  const c = code?.payload;
  if (!isRecord(c) || typeof c.exp !== "number" || c.exp < nowS() || c.challenge !== (await sha256b64u(form.get("code_verifier") ?? ""))) return apiJson({ error: "invalid_grant" }, 400);
  const claims = { iss: localIssuer(env), aud: form.get("client_id"), sub: c.acct, acct: c.acct, name: c.name, nonce: c.nonce, iat: nowS(), exp: nowS() + 600 };
  return apiJson({ token_type: "Bearer", id_token: await signJws({ typ: "JWT", kid: signer.kid }, claims, signer.key) });
}

const TYPES: Readonly<Record<string, string>> = { device: CREDENTIAL_TYP, access: ACCESS_TYP, connector: CONNECTOR_TYP };

/**
 * Issue a credential: { account, public_jwk, actions?, resources?, grants?, name?, kind?, type?, expires_in_s? }.
 * grants is whole ones, as DBA writes them, in place of actions and resources.
 * type is device (the default), or access or connector for a bearer token, which needs no key.
 */
async function issue(env: Env, body: unknown): Promise<Response> {
  if (!isRecord(body)) throw new ApiError("validation_failed", "send a JSON object");
  const type = body.type ?? "device";
  const typ = typeof type === "string" && Object.hasOwn(TYPES, type) ? TYPES[type] : undefined;
  if (typ === undefined) throw new ApiError("validation_failed", `type must be one of ${Object.keys(TYPES).join(", ")}`);
  if (typeof body.account !== "string" || body.account === "") throw new ApiError("validation_failed", "say which account, as text");
  const account = accountFor(body.account);
  const jkt = isRecord(body.public_jwk) ? await jwkThumbprint(body.public_jwk) : null;
  if (type === "device" && jkt === null) throw new ApiError("validation_failed", "public_jwk must be the device's public key");
  const cid = `crd_${randomDigits(16)}`;
  const exp = nowS() + (typeof body.expires_in_s === "number" ? body.expires_in_s : HOUR_MS / 1000);
  const row = await env.DB.prepare("INSERT INTO dev_credentials (cid, exp) VALUES (?, ?) RETURNING idx").bind(cid, exp).first<{ idx: number }>();
  const { signer } = await signerOf(env);
  const payload = {
    iss: localIssuer(env),
    aud: [audienceOf(env.PUBLIC_URL)],
    acct: account,
    // As DBA does it: the same for each key an account's device has. A connection's is its own.
    sub: `dev_${jkt === null ? randomDigits(16) : (await sha256b64u(`${account} ${jkt}`)).replace(/[^A-Za-z0-9]/g, "")}`,
    cid,
    jti: `${cid}.1`,
    // Earlier for a credential made already expired.
    iat: Math.min(nowS(), exp - 1),
    nbf: Math.min(nowS(), exp - 1),
    exp,
    ver: 1,
    ...(jkt === null ? {} : { dk: deviceKeyId(jkt), ...(type === "device" ? { cnf: { jkt } } : {}) }),
    ...(type === "connector" ? { svc: "connector", client_id: "https://client.example/metadata.json" } : {}),
    device: { name: typeof body.name === "string" ? body.name : "", kind: typeof body.kind === "string" ? body.kind : ("agent" satisfies PrincipalKind), key_protection: "software" },
    grants: body.grants ?? [{ actions: body.actions ?? [`${namespaceOf(env)}:*`], ...defined({ resources: body.resources }) }],
    status: { status_list: { idx: row?.idx ?? 0, uri: `${localIssuer(env)}/status` } },
  };
  const credential = await signCredential(payload, signer, typ).catch((e: unknown) => {
    throw new ApiError("validation_failed", e instanceof Error ? e.message : String(e));
  });
  return apiJson({ credential, credential_id: cid }, 201);
}

/**
 * Decide one use, as DBA's POST /api/v1/authorize does for a site: count it, and wait for an answer
 * where the grant names who approves. One page answers for every kind of gate.
 */
async function decide(env: Env, body: unknown): Promise<Response> {
  if (!isRecord(body) || typeof body.credential !== "string" || typeof body.action !== "string" || !isRecord(body.request)) throw new ApiError("validation_failed", "send credential, action and request");
  const { signer } = await signerOf(env);
  const payload = (await verifyJws(body.credential, signer.publicJwk).catch(() => null))?.payload;
  if (!isRecord(payload) || typeof payload.cid !== "string") return apiJson({ allow: false, code: "invalid_signature", cost_microdollars: 0 });
  const resource = typeof body.resource === "string" ? body.resource : undefined;
  const policy = actionCatalog(namespaceOf(env)).find((a) => a.action === body.action);
  const { allow, reasons, online } = evaluateGrants(payload.grants, { now: nowS(), action: body.action, online: true, ...defined({ policy, resource }) });
  const refused = (code: string, more: Record<string, unknown> = {}) => apiJson({ allow: false, code, reasons: reasons.flat(), cost_microdollars: 0, ...more });
  if (!allow) return refused(NOT_ALLOWED);
  const gated = online.step_up === true || online.gates !== undefined;
  if (gated) {
    const use = JSON.stringify([payload.cid, body.action, resource, body.request.body_sha256]);
    const about = `${String(payload.acct)} asks to use ${body.action}${resource === undefined ? "" : ` on ${resource}`}`;
    await env.DB.prepare("INSERT OR IGNORE INTO dev_approvals (id, use_key, about) VALUES (?, ?, ?)").bind(`gtr_${randomDigits(16)}`, use, about).run();
    const waiting = await env.DB.prepare("SELECT id, answer FROM dev_approvals WHERE use_key = ?").bind(use).first<{ id: string; answer: string | null }>();
    if (!waiting) return refused(NOT_ALLOWED);
    if (waiting.answer === null) return refused(GATE_PENDING, { gate_request: { id: waiting.id, retry_after: 2, approve_url: `${localIssuer(env)}/approvals/${waiting.id}` } });
    // An answer is good for one use.
    await env.DB.prepare("DELETE FROM dev_approvals WHERE id = ?").bind(waiting.id).run();
    if (waiting.answer !== "allow") return refused("gate_denied", { gate_request: { id: waiting.id } });
  }
  if (online.uses !== undefined) {
    const counted = await env.DB.prepare("UPDATE dev_credentials SET uses = uses + 1 WHERE cid = ? AND uses < ? RETURNING uses").bind(payload.cid, online.uses.count).first();
    if (counted === null) return refused("uses_exhausted");
  }
  return apiJson({ allow: true, code: "ok", cost_microdollars: 0, ...(gated ? { gates: [{ kind: "webauthn", by: "answer" }] } : {}) });
}

/** The page where a use is approved, and its answer. */
async function approval(env: Env, id: string, answer: string | null): Promise<Response> {
  if (answer === "allow" || answer === "deny") await env.DB.prepare("UPDATE dev_approvals SET answer = ? WHERE id = ?").bind(answer, id).run();
  const row = await env.DB.prepare("SELECT about, answer FROM dev_approvals WHERE id = ?").bind(id).first<{ about: string; answer: string | null }>();
  if (!row) throw new ApiError("not_found", `nothing waits as ${id}`);
  return page(
    row.answer === null
      ? `<p>${escaped(row.about)}.</p><form method="post"><button name="answer" value="allow">Approve</button> <button name="answer" value="deny">Deny</button></form>`
      : `<p>Answered. You can close this page.</p>`,
  );
}

/** Revoke a credential, answering the event DBA would send to the site's webhook. */
async function revoke(env: Env, cid: string): Promise<Response> {
  const row = await env.DB.prepare("UPDATE dev_credentials SET revoked = 1 WHERE cid = ? RETURNING idx, exp").bind(cid).first<{ idx: number; exp: number }>();
  if (!row) throw new ApiError("not_found", `no credential ${cid}`);
  const { signer } = await signerOf(env);
  const revoked = { cid, jti: `${cid}.1`, exp: row.exp, revoked_at: nowS(), status: { idx: row.idx, uri: `${localIssuer(env)}/status` } };
  const event = { iss: localIssuer(env), aud: audienceOf(env.PUBLIC_URL), iat: nowS(), jti: `evt_${randomDigits(16)}`, type: "credentials.revoked", credentials: [revoked] };
  return apiJson({ event: await signJws({ typ: EVENT_TYP, kid: signer.kid }, event, signer.key) });
}

async function statusList(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare("SELECT idx FROM dev_credentials WHERE revoked = 1").all<{ idx: number }>();
  const bytes = results.reduce<Uint8Array>((list, { idx }) => setBit(list, idx), new Uint8Array(16));
  const { signer } = await signerOf(env);
  return new Response(await signStatusList({ uri: `${localIssuer(env)}/status`, bytes, issuer: localIssuer(env) }, signer));
}

/** A form as sent. Request.text() has the runtime warn of it. */
const formOf = async (request: Request): Promise<URLSearchParams> => new URLSearchParams(await readText(request, BODY_LIMIT.event));

/** Answer a request to the stand-in, whether a browser's or the Worker's own. */
export async function answerLocally(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.slice(PREFIX.length);
  const issuer = localIssuer(env);
  // A path that ends in an id, as its kind's.
  const [, kind, id = ""] = /^\/(credentials|approvals)\/(\w+)$/.exec(path) ?? [];
  switch (`${request.method} ${kind === undefined ? path : `/${kind}/{id}`}`) {
    case "GET /.well-known/openid-configuration":
      return apiJson({ issuer, authorization_endpoint: `${issuer}/oauth/authorize`, token_endpoint: `${issuer}/oauth/token`, jwks_uri: `${issuer}/.well-known/jwks.json` });
    case "GET /.well-known/jwks.json":
      return apiJson((await signerOf(env)).jwks);
    case "GET /status":
      return statusList(env);
    case "GET /oauth/authorize":
      return authorize(env, url.searchParams);
    case "POST /oauth/token":
      return token(env, await formOf(request));
    case "POST /credentials":
      return issue(env, await request.json().catch(() => null));
    case "DELETE /credentials/{id}":
      return revoke(env, id);
    case "POST /api/v1/authorize":
      return decide(env, await request.json().catch(() => null));
    case "GET /approvals/{id}":
      return approval(env, id, null);
    case "POST /approvals/{id}":
      return approval(env, id, (await formOf(request)).get("answer"));
    default:
      throw noRoute(`the pretend devicebasedauth.org has no ${request.method} ${path}`);
  }
}
