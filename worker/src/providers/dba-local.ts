// Local mode's stand-in for devicebasedauth.org (PLAN §6.3), served under /dev/dba: it signs anyone
// in by the name they type, issues credentials for any key, and revokes them, signing with a key
// made on first use. So the real verifier and sign-in run in local mode and tests without an
// account. It answers only in local and test environments (worker/src/dev.ts). This file owns the
// dev_issuer and dev_credentials tables.
import { CONTENT_TYPE_HEADER, NAMESPACE, audienceOf, isRecord, parseJson, type PrincipalKind } from "@todospace/spec";
import { ACCESS_TYP, CONNECTOR_TYP, CREDENTIAL_TYP, EVENT_TYP, deviceKeyId, generateKeyPair, issuerSigner, jwkThumbprint, jwksFor, setBit, sha256b64u, signCredential, signJws, signStatusList, verifyJws, type Signer } from "@devicebasedauth/verify";
import type { Env } from "../env.ts";
import { ApiError, noRoute } from "../errors.ts";
import { randomDigits } from "../ids.ts";
import { apiJson } from "../respond.ts";

const PREFIX = "/dev/dba";
const CODE_TYP = "dev-code+jwt";
const HOUR_S = 3600;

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

const accountOf = (v: unknown): string => {
  if (typeof v !== "string" || v === "") throw new ApiError("validation_failed", "say which account, as text");
  return accountFor(v);
};

/** An account's id, from any name: DBA's allow letters, digits, dash and underscore. */
const accountFor = (name: string): string => `acct_${name.trim().replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 60)}`;

const escaped = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${String(c.charCodeAt(0))};`);

/** The page that stands for DBA's: it asks only for a name. */
function askWho(params: URLSearchParams): Response {
  const hidden = [...params].map(([k, v]) => `<input type="hidden" name="${escaped(k)}" value="${escaped(v)}">`).join("");
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Pretend devicebasedauth.org</title><body style="font:16px system-ui;max-width:30rem;margin:4rem auto;padding:0 1rem"><h1>Pretend devicebasedauth.org</h1><p>Local mode's stand-in. Any name signs in.</p><form>${hidden}<label>Account <input name="account" required autofocus></label> <button>Approve</button></form></body></html>`,
    { headers: { [CONTENT_TYPE_HEADER]: "text/html; charset=utf-8" } },
  );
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
 * Issue a credential: { account, public_jwk, actions?, resources?, name?, kind?, type?, expires_in_s? }.
 * type is device (the default), or access or connector for a bearer token, which needs no key.
 */
async function issue(env: Env, body: unknown): Promise<Response> {
  if (!isRecord(body)) throw new ApiError("validation_failed", "send a JSON object");
  const type = body.type ?? "device";
  const typ = typeof type === "string" && Object.hasOwn(TYPES, type) ? TYPES[type] : undefined;
  if (typ === undefined) throw new ApiError("validation_failed", `type must be one of ${Object.keys(TYPES).join(", ")}`);
  const account = accountOf(body.account);
  const jkt = isRecord(body.public_jwk) ? await jwkThumbprint(body.public_jwk) : null;
  if (type === "device" && jkt === null) throw new ApiError("validation_failed", "public_jwk must be the device's public key");
  const cid = `crd_${randomDigits(16)}`;
  const exp = nowS() + (typeof body.expires_in_s === "number" ? body.expires_in_s : HOUR_S);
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
    grants: [{ actions: body.actions ?? [`${NAMESPACE}:*`], ...(body.resources === undefined ? {} : { resources: body.resources }) }],
    status: { status_list: { idx: row?.idx ?? 0, uri: `${localIssuer(env)}/status` } },
  };
  const credential = await signCredential(payload, signer, typ).catch((e: unknown) => {
    throw new ApiError("validation_failed", e instanceof Error ? e.message : String(e));
  });
  return apiJson({ credential, credential_id: cid }, 201);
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

/** Answer a request to the stand-in, whether a browser's or the Worker's own. */
export async function answerLocally(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.slice(PREFIX.length);
  const issuer = localIssuer(env);
  const revoking = /^\/credentials\/(\w+)$/.exec(path)?.[1];
  switch (`${request.method} ${revoking === undefined ? path : "/credentials/{cid}"}`) {
    case "GET /.well-known/openid-configuration":
      return apiJson({ issuer, authorization_endpoint: `${issuer}/oauth/authorize`, token_endpoint: `${issuer}/oauth/token`, jwks_uri: `${issuer}/.well-known/jwks.json` });
    case "GET /.well-known/jwks.json":
      return apiJson((await signerOf(env)).jwks);
    case "GET /status":
      return statusList(env);
    case "GET /oauth/authorize":
      return authorize(env, url.searchParams);
    case "POST /oauth/token":
      return token(env, new URLSearchParams(await request.text()));
    case "POST /credentials":
      return issue(env, await request.json().catch(() => null));
    case "DELETE /credentials/{cid}":
      return revoke(env, revoking ?? "");
    default:
      throw noRoute(`the pretend devicebasedauth.org has no ${request.method} ${path}`);
  }
}
