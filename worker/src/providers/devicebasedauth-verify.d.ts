// Types for the parts of @devicebasedauth/verify used here: the package ships none.
declare module "@devicebasedauth/verify" {
  /** A verified credential's claims (DBA's specification, credential §3). */
  export interface CredentialPayload {
    acct: string;
    sub: string;
    cid: string;
    /** Seconds since the epoch, as all of DBA's times are. */
    exp: number;
    svc?: string;
    device?: { name?: string; kind?: string };
    /** What it allows: conditions besides these are for `decide`. */
    grants: { actions: string[]; resources?: string[] }[];
    status: { status_list: StatusEntry };
  }
  export interface StatusEntry {
    idx: number;
    uri: string;
  }

  type Refusal = { ok: false; status: number; code: string; message?: string };
  /** What came with a verified credential, which deciding what it allows may need. */
  export interface Evidence {
    proof: unknown;
    confirmation: unknown;
    clientCert: unknown;
  }
  type Authenticated = Evidence & { ok: true; kind: "device" | "access" | "connector"; payload: CredentialPayload };

  export type DbaEvent = { type: string; credentials?: { cid: string; exp: number; status: StatusEntry }[] };

  export interface Verifier {
    authenticateRequest(request: Request): Promise<Refusal | Authenticated>;
    /** Look up what the grants name outside themselves (lists, roles). */
    lookUp(payload: CredentialPayload): Promise<Record<string, unknown>>;
    decide(payload: CredentialPayload, check: { action: string; resource?: string }, evidence: Evidence & { request: Request; resolved: Record<string, unknown> }): { allow: boolean; /** Nothing stands in the way but what only the issuer can tell. */ online_required: boolean };
    /**
     * Ask the issuer to decide, which counts limited uses and waits for approvals. An approval is for this body_sha256 only.
     * It throws when the issuer can't be reached. An answer without a cost is no decision, but a refusal of the site's own key or question.
     */
    verifyOnline(request: Request, check: { action: string; resource?: string; body_sha256?: string }): Promise<OnlineAnswer>;
    /** Throws a VerificationError when it cannot be told. */
    isRevoked(payload: Pick<CredentialPayload, "status">): Promise<boolean>;
    handleEvent(body: string): Promise<Refusal | { ok: true; payload: DbaEvent }>;
  }
  export interface OnlineAnswer {
    allow: boolean;
    status: number;
    code?: string;
    message?: string;
    reasons?: unknown[];
    cost_microdollars?: number;
    /** The approval it waits for, or which was refused. */
    gate_request?: { id: string; retry_after?: number; approve_url?: string };
    step_up?: { approve_url?: string };
    /** How each approval of an allowed use was given. */
    gates?: { kind: string; by: "answer" | "timeout" }[];
  }
  export interface ReplayCheck {
    check(key: string, now: number): Promise<boolean>;
  }
  type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
  export interface VerifierOptions {
    audience: string;
    issuer: string;
    fetch: Fetcher;
    replay: ReplayCheck;
    statusTtl: number;
    jwksCooldown?: number;
    failureBackoff?: number;
    acceptConnectorTokens: boolean;
    online?: { apiKey: string };
  }
  export function createVerifier(options: VerifierOptions): Verifier;
  export class VerificationError extends Error {
    readonly code: string;
  }

  export class ReplayCacheDO implements DurableObject {
    constructor(state: DurableObjectState);
    fetch(request: Request): Promise<Response>;
    alarm(): Promise<void>;
  }
  export function durableReplayCache(namespace: DurableObjectNamespace): ReplayCheck;

  export function isWorkload(payload: CredentialPayload): boolean;
  /** The device's lasting id, or null for a token that names no device key. */
  export function credentialDeviceKeyId(payload: CredentialPayload): string | null;

  /** What a sign-in needs again at its end. */
  export interface OidcState {
    state: string;
    nonce: string;
    verifier: string;
  }
  export function createOidcClient(options: { clientId: string; redirectUri: string; issuer: string; fetch: Fetcher }): {
    begin(options: { scope: string }): Promise<{ url: string; state: OidcState }>;
    finish(params: URLSearchParams, state: OidcState): Promise<{ sub: string; acct?: string; cid?: string; name?: string }>;
  };

  // ---- Signing, for local mode's issuer and the tests. Keys are checked where they are used.
  export interface Signer {
    kid: string;
    key: CryptoKey;
    publicJwk: JsonWebKey;
  }
  export function issuerSigner(key: { kid: string; jwk: object }): Promise<Signer>;
  export function jwksFor(keys: readonly { kid: string; jwk: object }[]): { keys: object[] };
  export function signCredential(payload: object, signer: Signer, typ?: string): Promise<string>;
  export function signStatusList(list: { uri: string; bytes: Uint8Array; issuer: string }, signer: Signer): Promise<string>;
  export function signJws(header: object, payload: object, key: CryptoKey): Promise<string>;
  export function verifyJws(jws: string, key: JsonWebKey): Promise<{ header: unknown; payload: unknown } | null>;
  /** The evaluator the issuer's own decisions use. */
  export function evaluateGrants(
    grants: unknown,
    context: { now: number; action: string; resource?: string; online: boolean; policy?: { gates?: { require: boolean; fail_open: boolean } }; /** The kinds of gates by id; owner's is known. */ gate_kinds?: Record<string, string> },
  ): { allow: boolean; reasons: string[][]; online: { uses?: { count: number }; step_up?: boolean; gates?: unknown[] } };
  export function setBit(bytes: Uint8Array, index: number): Uint8Array;
  export function sha256b64u(value: string): Promise<string>;
  export function jwkThumbprint(jwk: object): Promise<string>;
  export function deviceKeyId(thumbprint: string): string;
  export function generateKeyPair(extractable?: boolean): Promise<CryptoKeyPair>;
  export function exportPublicJwk(key: CryptoKey): Promise<JsonWebKey>;
  export function createProof(request: { privateKey: CryptoKey; publicJwk: JsonWebKey; method: string; url: string; credential: string; now?: number; jti?: string }): Promise<string>;
  export const CREDENTIAL_TYP: string;
  export const ACCESS_TYP: string;
  export const CONNECTOR_TYP: string;
  export const EVENT_TYP: string;
}
