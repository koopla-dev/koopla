/**
 * Signs the hub's calls to apps and verifies them, as spec README §7
 * describes (ADR-0009 §8).
 *
 * Calls are signed with Standard Webhooks 1.0.0 asymmetric `v2a` signatures:
 * Ed25519 over the SHA-256 of `<endpoint id>.<webhook-id>.<webhook-timestamp>.<body>`.
 * The endpoint id is the app id, and `webhook-id` is the call id. It uses Web
 * Crypto, so it runs wherever `globalThis.crypto.subtle` has Ed25519: Node 24,
 * Deno, Bun, edge runtimes and browsers.
 *
 * @module
 */

/** The headers of a signed call. */
export const Header = {
  /** The call's id, the same on every attempt. */
  Id: "webhook-id",
  /** When the attempt was signed, in whole seconds since the Unix epoch. */
  Timestamp: "webhook-timestamp",
  /** One or more signatures, separated by spaces. */
  Signature: "webhook-signature",
} as const;

/** How far a call's timestamp may be from the app's clock, in seconds. */
export const toleranceSeconds = 300;

/**
 * Why a call failed verification. The list is closed: a new code goes into
 * README §7, the fixtures README and both implementations in one PR.
 */
export const VerifyCode = {
  /** `webhook-id`, `webhook-timestamp` or `webhook-signature` is missing or empty. */
  MissingHeader: "missing_header",
  /** `webhook-timestamp` is not whole seconds since the Unix epoch, in decimal. */
  InvalidTimestamp: "invalid_timestamp",
  /** The timestamp is more than 5 minutes behind the app's clock. */
  TimestampTooOld: "timestamp_too_old",
  /** The timestamp is more than 5 minutes ahead of the app's clock. */
  TimestampTooNew: "timestamp_too_new",
  /** No `v2a` signature in the header verifies with any of the keys. */
  NoMatchingSignature: "no_matching_signature",
} as const;
export type VerifyCode = (typeof VerifyCode)[keyof typeof VerifyCode];

/**
 * The result of verifying a call. When it isn't ok, the app answers 401 and
 * doesn't run the action.
 */
export type VerifyResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: VerifyCode;
      /** For people. It is never compared. */
      readonly message: string;
    };

/** Thrown for a key whose text is not a Standard Webhooks Ed25519 key. */
export class InvalidKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidKeyError";
  }
}

/**
 * Thrown for an endpoint id or call id that can't be signed: an empty one, or
 * an endpoint id with a ".".
 */
export class InvalidMessageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidMessageError";
  }
}

/** A call's body, exactly as sent. A string is its UTF-8 bytes. */
export type Body = string | Uint8Array;

/** The signed call's headers, by lower-case name. */
export type SignedHeaders = Readonly<
  Record<(typeof Header)[keyof typeof Header], string>
>;

export interface SignInput {
  /** The hub's secret key: `whsk_` and the base64 of its 32-byte seed. */
  readonly secretKey: string;
  /** The app id of the app the call goes to. */
  readonly endpoint: string;
  /** The call id. */
  readonly id: string;
  /** When the attempt is signed, in seconds since the Unix epoch. */
  readonly timestamp: number;
  readonly body: Body;
}

/**
 * Signs one attempt of a call to an app and returns its three headers.
 *
 * @throws {InvalidKeyError} if the secret key can't be read.
 * @throws {InvalidMessageError} if the endpoint id, call id or timestamp can't
 *   be signed.
 */
export async function sign(input: SignInput): Promise<SignedHeaders> {
  checkMessage(input.endpoint, input.id);
  const timestamp = Math.floor(input.timestamp);
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new InvalidMessageError(
      `the timestamp ${String(input.timestamp)} is not seconds since the Unix epoch`,
    );
  }
  const seed = decodeKey(input.secretKey, secretPrefix, seedBytes);
  const key = await crypto.subtle.importKey(
    "pkcs8",
    concat(pkcs8Prefix, seed),
    "Ed25519",
    false,
    ["sign"],
  );
  const d = await digest(input.endpoint, input.id, timestamp, input.body);
  const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", key, d));
  return {
    [Header.Id]: input.id,
    [Header.Timestamp]: String(timestamp),
    [Header.Signature]: signaturePrefix + encodeBase64(signature),
  };
}

/** Request headers: a Fetch `Headers`, or an object of names in any case. */
export type RequestHeaders =
  | { get(name: string): string | null }
  | Readonly<Record<string, string | readonly string[] | undefined>>;

export interface VerifyInput {
  /** The hub's public keys, `whpk_…`, from `GET /api/v1/call-keys`. */
  readonly publicKeys: readonly string[];
  /** The app's own id. Never take it from the request. */
  readonly endpoint: string;
  readonly headers: RequestHeaders;
  /** The body exactly as received, before any JSON parsing. */
  readonly body: Body;
  /** The app's clock, in seconds since the Unix epoch. Defaults to now. */
  readonly now?: number;
}

/**
 * Verifies a call an app received. It is ok when any `v2a` signature in the
 * header verifies with any of the keys, and the timestamp is within 5 minutes
 * of the app's clock.
 *
 * @throws {InvalidKeyError} if a public key can't be read.
 * @throws {InvalidMessageError} if the endpoint id can't be signed.
 */
export async function verify(input: VerifyInput): Promise<VerifyResult> {
  checkMessage(input.endpoint, "-");
  const keys = await Promise.all(
    input.publicKeys.map((text) =>
      crypto.subtle.importKey(
        "raw",
        decodeKey(text, publicPrefix, publicKeyBytes),
        "Ed25519",
        false,
        ["verify"],
      ),
    ),
  );

  const id = header(input.headers, Header.Id);
  const timestampText = header(input.headers, Header.Timestamp);
  const signatures = header(input.headers, Header.Signature);
  for (const [name, value] of [
    [Header.Id, id],
    [Header.Timestamp, timestampText],
    [Header.Signature, signatures],
  ] as const) {
    if (value === "") {
      return refuse(VerifyCode.MissingHeader, `the request has no ${name}`);
    }
  }

  if (!timestampPattern.test(timestampText)) {
    return refuse(
      VerifyCode.InvalidTimestamp,
      `${Header.Timestamp} "${timestampText}" is not whole seconds since the Unix epoch`,
    );
  }
  const timestamp = Number(timestampText);
  const now = Math.floor(input.now ?? Date.now() / 1000);
  if (now - timestamp > toleranceSeconds) {
    return refuse(
      VerifyCode.TimestampTooOld,
      `signed ${String(now - timestamp)} seconds ago`,
    );
  }
  if (timestamp - now > toleranceSeconds) {
    return refuse(
      VerifyCode.TimestampTooNew,
      `signed ${String(timestamp - now)} seconds from now`,
    );
  }

  const d = await digest(input.endpoint, id, timestamp, input.body);
  for (const versioned of signatures.split(" ")) {
    if (!versioned.startsWith(signaturePrefix)) {
      continue;
    }
    const signature = decodeBase64(versioned.slice(signaturePrefix.length));
    if (signature?.length !== signatureBytes) {
      continue;
    }
    for (const key of keys) {
      if (await crypto.subtle.verify("Ed25519", key, signature, d)) {
        return { ok: true };
      }
    }
  }
  return refuse(
    VerifyCode.NoMatchingSignature,
    `no v2a signature verifies with the ${String(keys.length)} keys`,
  );
}

const secretPrefix = "whsk_";
const publicPrefix = "whpk_";
const signaturePrefix = "v2a,";
const seedBytes = 32;
const publicKeyBytes = 32;
const signatureBytes = 64;
// The PKCS #8 encoding of an Ed25519 private key, up to its 32-byte seed
// (RFC 8410). Web Crypto imports a seed only in this form.
const pkcs8Prefix = Uint8Array.of(
  0x30,
  0x2e,
  0x02,
  0x01,
  0x00,
  0x30,
  0x05,
  0x06,
  0x03,
  0x2b,
  0x65,
  0x70,
  0x04,
  0x22,
  0x04,
  0x20,
);
// Decimal digits, with no sign and no leading zero, small enough to be exact
// as a number.
const timestampPattern = /^(0|[1-9][0-9]{0,14})$/;

function refuse(code: VerifyCode, message: string): VerifyResult {
  return { ok: false, code, message };
}

function checkMessage(endpoint: string, id: string): void {
  if (endpoint === "") {
    throw new InvalidMessageError("the endpoint id is empty");
  }
  if (endpoint.includes(".")) {
    throw new InvalidMessageError(`the endpoint id "${endpoint}" has a "."`);
  }
  if (id === "") {
    throw new InvalidMessageError("the call id is empty");
  }
}

/** What v2a signs: the SHA-256 of `<endpoint>.<id>.<timestamp>.<body>`. */
async function digest(
  endpoint: string,
  id: string,
  timestamp: number,
  body: Body,
): Promise<Uint8Array<ArrayBuffer>> {
  const encoder = new TextEncoder();
  const prefix = encoder.encode(`${endpoint}.${id}.${String(timestamp)}.`);
  const bytes = typeof body === "string" ? encoder.encode(body) : body;
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", concat(prefix, bytes)),
  );
}

/** Reads a header by name, in any case. Absent is "". */
function header(headers: RequestHeaders, name: string): string {
  if (isFetchHeaders(headers)) {
    return headers.get(name) ?? "";
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) {
      return (typeof value === "string" ? value : value?.[0]) ?? "";
    }
  }
  return "";
}

function isFetchHeaders(
  headers: RequestHeaders,
): headers is { get(name: string): string | null } {
  return typeof (headers as { get?: unknown }).get === "function";
}

function decodeKey(
  text: string,
  prefix: string,
  size: number,
): Uint8Array<ArrayBuffer> {
  if (!text.startsWith(prefix)) {
    throw new InvalidKeyError(`the key doesn't start with "${prefix}"`);
  }
  const raw = decodeBase64(text.slice(prefix.length));
  if (raw === undefined) {
    throw new InvalidKeyError(`the key isn't "${prefix}" and base64`);
  }
  if (raw.length !== size) {
    throw new InvalidKeyError(
      `the key is ${String(raw.length)} bytes, want ${String(size)}`,
    );
  }
  return raw;
}

const base64Pattern =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Decodes padded, canonical base64, or returns undefined. */
function decodeBase64(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!base64Pattern.test(text)) {
    return undefined;
  }
  const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  return encodeBase64(bytes) === text ? bytes : undefined;
}

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}
