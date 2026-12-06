// WP-29: the two pieces of the Web Push protocol the web-push function needs, written on WebCrypto
// alone so they run in Deno and in Jest (tests/unit/web-push-functions.test.ts) with no third-party
// code:
// - a VAPID JWT (RFC 8292), signed with ES256 by the server's P-256 key;
// - the message encryption for one subscription (RFC 8291, aes128gcm from RFC 8188), one record.

const encoder = new TextEncoder();

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(value: string): Uint8Array {
  const clean = value.replace(/=+$/, "");
  if (!/^[A-Za-z0-9_-]*$/.test(clean)) throw new Error("Not base64url");
  const padded = clean
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(clean.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export type VapidKeys = Readonly<{ publicKey: string; privateKey: string; subject: string }>;

/**
 * The server's signing key from VAPID_PUBLIC_KEY (65-byte uncompressed point) and VAPID_PRIVATE_KEY
 * (32-byte scalar), both base64url. Throws for a key of the wrong shape.
 */
export async function importVapidKey(keys: VapidKeys): Promise<CryptoKey> {
  const point = base64UrlDecode(keys.publicKey);
  const scalar = base64UrlDecode(keys.privateKey);
  if (point.length !== 65 || point[0] !== 4 || scalar.length !== 32) throw new Error("VAPID key has the wrong shape");
  return crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: base64UrlEncode(point.slice(1, 33)),
      y: base64UrlEncode(point.slice(33, 65)),
      d: base64UrlEncode(scalar),
      ext: false,
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

/** The Authorization header value for one push service origin, valid for 12 hours. */
export async function vapidAuthorization(
  signingKey: CryptoKey,
  keys: VapidKeys,
  endpoint: string,
  nowSeconds: number,
): Promise<string> {
  const audience = new URL(endpoint).origin;
  const header = base64UrlEncode(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = base64UrlEncode(
    encoder.encode(JSON.stringify({ aud: audience, exp: nowSeconds + 12 * 3600, sub: keys.subject })),
  );
  const unsigned = `${header}.${claims}`;
  // WebCrypto's ECDSA signature is r || s, which is the JWS ES256 form.
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signingKey, encoder.encode(unsigned)),
  );
  return `vapid t=${unsigned}.${base64UrlEncode(signature)}, k=${keys.publicKey.replace(/=+$/, "")}`;
}

/** Byte arrays as WebCrypto takes them; newer TypeScript lib types tell buffer kinds apart. */
const bytes = (value: Uint8Array) => value as BufferSource;

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", bytes(ikm), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: bytes(salt), info: bytes(info) },
      key,
      length * 8,
    ),
  );
}

/** The record size written in the header. One record holds the whole message. */
const RECORD_SIZE = 4096;

/**
 * RFC 8291: the body for one subscription. `p256dh` and `auth` are the subscription's keys. The
 * sender's key pair and the salt are new for every message, as the RFC requires; tests pass their own.
 */
export async function encryptPayload(
  subscription: Readonly<{ p256dh: string; auth: string }>,
  plaintext: Uint8Array,
  fixed?: Readonly<{ senderKeys: CryptoKeyPair; salt: Uint8Array }>,
): Promise<Uint8Array> {
  const receiverPublic = base64UrlDecode(subscription.p256dh);
  const authSecret = base64UrlDecode(subscription.auth);
  if (receiverPublic.length !== 65 || receiverPublic[0] !== 4 || authSecret.length !== 16) {
    throw new Error("Subscription keys have the wrong shape");
  }
  if (plaintext.length > RECORD_SIZE - 17 - 86) throw new Error("Message too long");
  const senderKeys =
    fixed?.senderKeys ??
    ((await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const senderPublic = new Uint8Array(await crypto.subtle.exportKey("raw", senderKeys.publicKey));
  const receiverKey = await crypto.subtle.importKey(
    "raw",
    bytes(receiverPublic),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: receiverKey }, senderKeys.privateKey, 256),
  );
  const keyInfo = concat(encoder.encode("WebPush: info\0"), receiverPublic, senderPublic);
  const ikm = await hkdf(authSecret, shared, keyInfo, 32);
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);
  const aesKey = await crypto.subtle.importKey("raw", bytes(cek), "AES-GCM", false, ["encrypt"]);
  // The last (and only) record ends with the 0x02 delimiter and no further padding.
  const record = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: bytes(nonce) },
      aesKey,
      bytes(concat(plaintext, new Uint8Array([2]))),
    ),
  );
  const header = new Uint8Array(16 + 4 + 1 + senderPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = senderPublic.length;
  header.set(senderPublic, 21);
  return concat(header, record);
}
