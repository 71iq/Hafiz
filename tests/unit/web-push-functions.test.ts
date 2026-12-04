/**
 * @jest-environment node
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import {
  base64UrlDecode,
  base64UrlEncode,
  encryptPayload,
  importVapidKey,
  vapidAuthorization,
} from "@/supabase/functions/web-push/push-crypto";

/**
 * WP-29 (engagement spec v4, 3.15, D-41): the web-push-subscribe and web-push Edge Functions, with
 * fixture plans. web-push-subscribe checks every field and forwards the caller's own token, so the
 * database decides whose plan it is. web-push needs the server key, encrypts each reminder for its
 * subscription (RFC 8291) under a VAPID signature (RFC 8292), and deletes a plan whose subscription
 * is gone. The kept-day skip and the window that sends each item once live in web_push_due
 * (supabase/tests/web_push.test.sql, run by run-learning-consistency.sh).
 */
const subtle = globalThis.crypto.subtle;
type Handler = (request: Request) => Promise<Response>;
type Sent = { url: string; headers: Record<string, string>; body: unknown; raw: Uint8Array | string };

function compile(file: string): string {
  return ts.transpileModule(fs.readFileSync(path.join(process.cwd(), file), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

function startFunction(
  name: "web-push" | "web-push-subscribe",
  settings: Record<string, string>,
  answer: (url: string, init: { headers: Record<string, string>; body: unknown }) => Response | unknown,
) {
  let handler: Handler | null = null;
  const sent: Sent[] = [];
  const logged: unknown[] = [];
  const context: Record<string, unknown> = {
    Deno: { serve: (next: Handler) => void (handler = next), env: { get: (key: string) => settings[key] } },
    AbortSignal,
    crypto: crypto.webcrypto,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    DataView,
    URL,
    String,
    Array,
    Object,
    Number,
    Math,
    JSON,
    Date,
    Set,
    Response,
    btoa,
    atob,
    console: {
      log: (...args: unknown[]) => logged.push(args),
      warn: (...args: unknown[]) => logged.push(args),
      error: (...args: unknown[]) => logged.push(args),
    },
    fetch: async (url: string, init: { headers: Record<string, string>; body: Uint8Array | string }) => {
      const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
      sent.push({ url, headers: init.headers, body, raw: init.body });
      const reply = answer(url, { headers: init.headers, body });
      if (reply instanceof Response) return reply;
      return Response.json(reply);
    },
  };
  // web-push imports ./push-crypto.ts; load it into the same sandbox.
  const cryptoModule = { exports: {} as Record<string, unknown> };
  vm.runInNewContext(compile("supabase/functions/web-push/push-crypto.ts"), {
    ...context,
    module: cryptoModule,
    exports: cryptoModule.exports,
  });
  const exports = {};
  vm.runInNewContext(compile(`supabase/functions/${name}/index.ts`), {
    ...context,
    exports,
    require: (id: string) => {
      if (id === "./push-crypto.ts") return cryptoModule.exports;
      throw new Error(`Unexpected import ${id}`);
    },
  });
  const call = async (body: unknown, headers: Record<string, string> = {}, method = "POST") => {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    const lower = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
    const request = {
      method,
      text: async () => text,
      headers: { get: (key: string) => lower[key.toLowerCase()] ?? null },
    };
    const response = await handler!(request as unknown as Request);
    return { status: response.status, body: response.status === 204 ? null : await response.json() };
  };
  return { call, sent, logged };
}

const NOW = Date.now();
const iso = (offsetMinutes: number) => new Date(NOW + offsetMinutes * 60_000).toISOString();
const SUBSCRIPTION = {
  endpoint: "https://fcm.googleapis.com/fcm/send/fixture-token-123",
  keys: { p256dh: `B${"A".repeat(86)}`, auth: "Q".repeat(22) },
};
const item = (overrides: Record<string, unknown> = {}) => ({
  at: iso(60),
  local_date: "2026-12-04",
  title: "Hafiz: today's wird",
  body: "Your step today: 1 page.",
  url: "/home",
  tag: "hafiz-wird_reminder-2026-12-04",
  lang: "en",
  alt_title: "Hafiz: today's wird",
  alt_body: "Today's minimum: 1 page.",
  ...overrides,
});
const USER_TOKEN = "eyJhbGciOiJIUzI1NiJ9.user-session-token-fixture.signature";
const ANON = "anon-key-fixture-aaaaaaaaaaaaaaaaaaaa";

describe("web-push-subscribe", () => {
  const settings = { SUPABASE_URL: "https://api.example.invalid", SUPABASE_ANON_KEY: ANON };
  const start = () => startFunction("web-push-subscribe", settings, () => ({ ok: true }));
  const auth = { Authorization: `Bearer ${USER_TOKEN}` };

  it("forwards a valid plan with the caller's own token, never a server key", async () => {
    const fn = start();
    const result = await fn.call({ action: "put", subscription: SUBSCRIPTION, instants: [item()] }, auth);
    expect(result).toEqual({ status: 200, body: { ok: true } });
    expect(fn.sent).toHaveLength(1);
    expect(fn.sent[0]!.url).toBe("https://api.example.invalid/rest/v1/rpc/web_push_put");
    expect(fn.sent[0]!.headers.Authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(fn.sent[0]!.headers.apikey).toBe(ANON);
    expect(fn.sent[0]!.body).toEqual({ subscription: SUBSCRIPTION, instants: [item()] });
  });

  it("deletes the plan with the caller's token", async () => {
    const fn = start();
    expect((await fn.call({ action: "delete" }, auth)).status).toBe(200);
    expect(fn.sent[0]!.url).toBe("https://api.example.invalid/rest/v1/rpc/web_push_delete");
    expect(fn.sent[0]!.body).toEqual({});
  });

  it("refuses a request with no session or with the anon key as the session", async () => {
    const fn = start();
    expect((await fn.call({ action: "delete" })).status).toBe(401);
    expect((await fn.call({ action: "delete" }, { Authorization: `Bearer ${ANON}` })).status).toBe(401);
    expect(fn.sent).toEqual([]);
  });

  it.each([
    [
      "an endpoint outside the push services",
      { subscription: { ...SUBSCRIPTION, endpoint: "https://attacker.example.com/x" } },
    ],
    ["a look-alike host", { subscription: { ...SUBSCRIPTION, endpoint: "https://fcm.googleapis.com.evil.example/x" } }],
    ["a plain http endpoint", { subscription: { ...SUBSCRIPTION, endpoint: "http://fcm.googleapis.com/fcm/send/x" } }],
    ["a loopback endpoint", { subscription: { ...SUBSCRIPTION, endpoint: "https://127.0.0.1/x" } }],
    ["a short key", { subscription: { ...SUBSCRIPTION, keys: { p256dh: "BAAA", auth: "Q".repeat(22) } } }],
    ["an extra subscription field", { subscription: { ...SUBSCRIPTION, expirationTime: null } }],
    ["an extra item field", { instants: [{ ...item(), stake: true }] }],
    ["markup in the body", { instants: [item({ body: "<img src=x>" })] }],
    ["markup in the steady text", { instants: [item({ alt_body: "<b>x</b>" })] }],
    ["a steady body with no title", { instants: [item({ alt_title: "", alt_body: "x" })] }],
    ["an item with no steady text fields", { instants: [{ ...item(), alt_title: undefined, alt_body: undefined }] }],
    ["a link off the site", { instants: [item({ url: "//evil.example" })] }],
    ["a full address as the link", { instants: [item({ url: "https://evil.example" })] }],
    ["an instant three weeks ahead", { instants: [item({ at: iso(60 * 24 * 21) })] }],
    ["an instant two days ago", { instants: [item({ at: iso(-60 * 48) })] }],
    ["another language", { instants: [item({ lang: "fr" })] }],
    ["65 items", { instants: Array.from({ length: 65 }, (_, index) => item({ at: iso(index + 1) })) }],
    ["an extra top-level field", { userId: "someone-else" }],
  ])("refuses %s before any database call", async (_label, change) => {
    const fn = start();
    const result = await fn.call({ action: "put", subscription: SUBSCRIPTION, instants: [item()], ...change }, auth);
    expect(result.status).toBe(400);
    expect(fn.sent).toEqual([]);
  });

  it("accepts the Firefox, Edge and Safari push services", async () => {
    for (const endpoint of [
      "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
      "https://wns2-db5p.notify.windows.com/w/?token=BQYAAA%2b",
      "https://web.push.apple.com/QGuQyavXutnMH",
    ]) {
      const fn = start();
      expect(
        (await fn.call({ action: "put", subscription: { ...SUBSCRIPTION, endpoint }, instants: [] }, auth)).status,
      ).toBe(200);
    }
  });

  it("logs nothing", async () => {
    const fn = start();
    await fn.call({ action: "put", subscription: SUBSCRIPTION, instants: [item()] }, auth);
    expect(fn.logged).toEqual([]);
  });
});

// ─── Sending ─────────────────────────────────────────────────────────────────

async function vapidFixture() {
  const pair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await subtle.exportKey("jwk", pair.privateKey);
  const raw = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  return { publicKey: base64UrlEncode(raw), privateKey: jwk.d!, verifyKey: pair.publicKey };
}

async function browserFixture() {
  const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const raw = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const auth = crypto.randomBytes(16);
  return {
    pair,
    p256dh: base64UrlEncode(raw),
    auth: base64UrlEncode(new Uint8Array(auth)),
    rawPublic: raw,
    authBytes: new Uint8Array(auth),
  };
}

const bytes = (value: Uint8Array) => value as BufferSource;

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number) {
  const key = await subtle.importKey("raw", bytes(ikm), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: bytes(salt), info: bytes(info) }, key, length * 8),
  );
}

/** The browser's side of RFC 8291, written from the RFC for this test. */
async function decrypt(browser: Awaited<ReturnType<typeof browserFixture>>, body: Uint8Array): Promise<string> {
  const salt = body.slice(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset).getUint32(16);
  const idLength = body[20]!;
  const senderPublic = body.slice(21, 21 + idLength);
  const ciphertext = body.slice(21 + idLength);
  expect(recordSize).toBe(4096);
  expect(idLength).toBe(65);
  const senderKey = await subtle.importKey("raw", senderPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(
    await subtle.deriveBits({ name: "ECDH", public: senderKey }, browser.pair.privateKey, 256),
  );
  const enc = new TextEncoder();
  const info = new Uint8Array([...enc.encode("WebPush: info\0"), ...browser.rawPublic, ...senderPublic]);
  const ikm = await hkdf(browser.authBytes, shared, info, 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const padded = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, ciphertext));
  expect(padded[padded.length - 1]).toBe(2);
  return new TextDecoder().decode(padded.slice(0, -1));
}

describe("push-crypto", () => {
  it("encrypts a message only the subscribed browser can read, with a new key and salt each time", async () => {
    const browser = await browserFixture();
    const message = new TextEncoder().encode(JSON.stringify({ title: "Hafiz", body: "Your step today: 1 page." }));
    const first = await encryptPayload({ p256dh: browser.p256dh, auth: browser.auth }, message);
    const second = await encryptPayload({ p256dh: browser.p256dh, auth: browser.auth }, message);
    expect(await decrypt(browser, first)).toBe('{"title":"Hafiz","body":"Your step today: 1 page."}');
    expect(Buffer.from(first.slice(0, 16)).equals(Buffer.from(second.slice(0, 16)))).toBe(false);
    expect(Buffer.from(first.slice(21, 86)).equals(Buffer.from(second.slice(21, 86)))).toBe(false);
    const other = await browserFixture();
    await expect(decrypt({ ...other, authBytes: browser.authBytes }, first)).rejects.toThrow();
  });

  it("signs a VAPID token for the push service's origin that the public key verifies", async () => {
    const vapid = await vapidFixture();
    const keys = { publicKey: vapid.publicKey, privateKey: vapid.privateKey, subject: "mailto:admin@example.invalid" };
    const header = await vapidAuthorization(await importVapidKey(keys), keys, SUBSCRIPTION.endpoint, 1_800_000_000);
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header)!;
    expect(match[4]).toBe(vapid.publicKey);
    expect(JSON.parse(Buffer.from(base64UrlDecode(match[1]!)).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(Buffer.from(base64UrlDecode(match[2]!)).toString())).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: 1_800_000_000 + 12 * 3600,
      sub: "mailto:admin@example.invalid",
    });
    const valid = await subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      vapid.verifyKey,
      bytes(base64UrlDecode(match[3]!)),
      new TextEncoder().encode(`${match[1]}.${match[2]}`),
    );
    expect(valid).toBe(true);
  });

  it("refuses keys of the wrong shape", async () => {
    await expect(importVapidKey({ publicKey: "AAAA", privateKey: "AAAA", subject: "mailto:a@b.c" })).rejects.toThrow();
    await expect(encryptPayload({ p256dh: "BAAA", auth: "Q".repeat(22) }, new Uint8Array(4))).rejects.toThrow();
  });
});

describe("web-push", () => {
  const SERVER_KEY = "s".repeat(40);

  async function setup(plans: unknown[], pushStatus: (url: string) => number = () => 201) {
    const vapid = await vapidFixture();
    const settings = {
      SUPABASE_URL: "https://api.example.invalid",
      SUPABASE_SERVICE_ROLE_KEY: "synthetic-service-key",
      WEB_PUSH_SERVER_KEY: SERVER_KEY,
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      VAPID_SUBJECT: "https://hafizquran.app",
    };
    const fn = startFunction("web-push", settings, (url) => {
      if (url.endsWith("/rpc/web_push_due")) return { ok: true, plans };
      if (url.endsWith("/rpc/web_push_gone")) return { ok: true };
      return new Response(null, { status: pushStatus(url) });
    });
    return { fn, vapid };
  }

  it("refuses a call without the server key, and does nothing unconfigured", async () => {
    const { fn } = await setup([]);
    expect((await fn.call({})).status).toBe(403);
    expect((await fn.call({}, { "x-hafiz-webpush-key": "s".repeat(39) })).status).toBe(403);
    expect(fn.sent).toEqual([]);
    const bare = startFunction("web-push", {}, () => ({}));
    expect((await bare.call({}, { "x-hafiz-webpush-key": SERVER_KEY })).status).toBe(503);
    expect(bare.sent).toEqual([]);
  });

  it("sends each due item of a fixture plan, encrypted for its browser and signed", async () => {
    const browser = await browserFixture();
    const subscription = { endpoint: SUBSCRIPTION.endpoint, keys: { p256dh: browser.p256dh, auth: browser.auth } };
    const items = [
      {
        title: "Hafiz: today's wird",
        body: "Your step today: 1 page.",
        url: "/home",
        tag: "hafiz-wird_reminder-2026-12-04",
        lang: "en",
        local_date: "2026-12-04",
      },
      {
        title: "حافظ: وِرد اليوم",
        body: "خطوتك اليوم: صفحة واحدة.",
        url: "/open?surah=18&ayah=1",
        tag: "hafiz-friday_kahf-2026-12-04",
        lang: "ar",
        local_date: "2026-12-04",
      },
    ];
    const { fn, vapid } = await setup([{ user_id: "u1", subscription, items }]);
    const result = await fn.call({}, { "x-hafiz-webpush-key": SERVER_KEY });
    expect(result).toEqual({ status: 200, body: { ok: true, sent: 2, gone: 0, failed: 0 } });
    expect(fn.sent[0]!.url).toBe("https://api.example.invalid/rest/v1/rpc/web_push_due");
    expect(fn.sent[0]!.headers.Authorization).toBe("Bearer synthetic-service-key");
    const pushes = fn.sent.filter((entry) => entry.url === SUBSCRIPTION.endpoint);
    expect(pushes).toHaveLength(2);
    const messages = await Promise.all(
      pushes.map((entry) => decrypt(browser, entry.raw as Uint8Array).then(JSON.parse)),
    );
    // The message carries the text, the link and the tag; never the local date or the account.
    expect(messages).toEqual(items.map(({ title, body, url, tag, lang }) => ({ title, body, url, tag, lang })));
    for (const entry of pushes) {
      expect(entry.headers["Content-Encoding"]).toBe("aes128gcm");
      expect(entry.headers.TTL).toBe(String(4 * 3600));
      expect(entry.headers.Authorization).toContain(`k=${vapid.publicKey}`);
    }
    expect(fn.logged).toEqual([]);
  });

  it("deletes a plan whose subscription is gone and stops sending to it", async () => {
    const browser = await browserFixture();
    const gone = {
      endpoint: "https://updates.push.services.mozilla.com/wpush/v2/gone",
      keys: { p256dh: browser.p256dh, auth: browser.auth },
    };
    const live = { endpoint: SUBSCRIPTION.endpoint, keys: { p256dh: browser.p256dh, auth: browser.auth } };
    const two = [item(), item({ tag: "hafiz-late_reminder-2026-12-04" })];
    const { fn } = await setup(
      [
        { user_id: "u-gone", subscription: gone, items: two },
        { user_id: "u-live", subscription: live, items: [item()] },
      ],
      (url) => (url.includes("mozilla") ? 410 : 201),
    );
    const result = await fn.call({}, { "x-hafiz-webpush-key": SERVER_KEY });
    expect(result.body).toEqual({ ok: true, sent: 1, gone: 1, failed: 0 });
    expect(fn.sent.filter((entry) => entry.url === gone.endpoint)).toHaveLength(1);
    const goneCall = fn.sent.find((entry) => entry.url.endsWith("/rpc/web_push_gone"))!;
    expect(goneCall.body).toEqual({ owner: "u-gone", endpoint: gone.endpoint });
  });

  it("counts a push service error as failed without deleting the plan", async () => {
    const browser = await browserFixture();
    const subscription = { endpoint: SUBSCRIPTION.endpoint, keys: { p256dh: browser.p256dh, auth: browser.auth } };
    const { fn } = await setup([{ user_id: "u1", subscription, items: [item()] }], () => 500);
    expect((await fn.call({}, { "x-hafiz-webpush-key": SERVER_KEY })).body).toEqual({
      ok: true,
      sent: 0,
      gone: 0,
      failed: 1,
    });
    expect(fn.sent.some((entry) => entry.url.endsWith("/rpc/web_push_gone"))).toBe(false);
  });
});

describe("server wiring", () => {
  const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");

  it("routes web-push-subscribe with the client API and gives the sending function no public route", () => {
    const clientApi = read("deploy/hetzner/Caddyfile")
      .split("\n")
      .find((line) => line.trim().startsWith("@client_api path "))!;
    const routes = clientApi.trim().split(/\s+/).slice(2);
    expect(routes).toContain("/functions/v1/web-push-subscribe");
    expect(
      routes.filter(
        (route) => route.startsWith("/functions/v1/web-push") && route !== "/functions/v1/web-push-subscribe",
      ),
    ).toEqual([]);
    expect(routes.some((route) => route === "/functions/v1/*")).toBe(false);
  });

  it("runs the sender every five minutes over the loopback gateway with the key on standard input", () => {
    expect(read("deploy/hetzner/hafiz-webpush.timer")).toMatch(/OnUnitActiveSec=5min/);
    expect(read("deploy/hetzner/hafiz-webpush.service")).toMatch(/ExecStart=\/usr\/local\/sbin\/hafiz-webpush/);
    const script = read("deploy/hetzner/webpush.sh");
    expect(script).toContain("http://127.0.0.1:8100/functions/v1/web-push");
    expect(script).toContain("/etc/hafiz/functions.env");
    expect(script).toContain("curl --config -");
    expect(script).not.toMatch(/curl[^\n]*-H/);
  });

  it("commits no VAPID private key or server key", () => {
    for (const file of [
      "docs/hetzner-migration.md",
      "deploy/hetzner/webpush.sh",
      ".github/workflows/hetzner-deploy.yml",
    ]) {
      expect(read(file)).not.toMatch(/VAPID_PRIVATE_KEY=\S|WEB_PUSH_SERVER_KEY=\S/);
    }
  });
});
