import crypto from "node:crypto";
import vm from "node:vm";
import ts from "typescript";
import {
  WEB_PUSH_ACK_MESSAGE,
  WEB_PUSH_OPEN_MESSAGE,
  WEB_PUSH_READY_MESSAGE,
  webPushOpenPath,
  webPushOpenRequest,
} from "@/lib/notifications/web-push";
import { webPushPlatform } from "@/lib/notifications/web-push-platform.web";
import {
  base64UrlDecode,
  base64UrlEncode,
  encryptPayload,
  importVapidKey,
  vapidAuthorization,
} from "@/supabase/functions/web-push/push-crypto";
import { flushMicrotasks } from "@/tests/jest/async";
import { readSource } from "@/tests/jest/source-contract";

const subtle = globalThis.crypto.subtle;
const bytes = (v: Uint8Array) => v as BufferSource;

// ─── Edge Function sandbox & crypto fixtures ─────────────────────────────────

type Handler = (request: Request) => Promise<Response>;
type Sent = { url: string; headers: Record<string, string>; body: unknown; raw: Uint8Array | string };

const compile = (file: string) =>
  ts.transpileModule(readSource(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const COMPILED = {
  crypto: compile("supabase/functions/web-push/push-crypto.ts"),
  "web-push": compile("supabase/functions/web-push/index.ts"),
  "web-push-subscribe": compile("supabase/functions/web-push-subscribe/index.ts"),
};

function startFunction(
  name: "web-push" | "web-push-subscribe",
  settings: Record<string, string>,
  answer: (url: string, init: { headers: Record<string, string>; body: unknown }) => Response | unknown,
) {
  let handler: Handler | null = null;
  const sent: Sent[] = [];
  const logged: unknown[] = [];
  const context: Record<string, unknown> = {
    Deno: { serve: (next: Handler) => void (handler = next), env: { get: (k: string) => settings[k] } },
    AbortSignal, crypto: crypto.webcrypto, TextEncoder, TextDecoder, Uint8Array, DataView, URL,
    String, Array, Object, Number, Math, JSON, Date, Set, Response, btoa, atob,
    console: { log: (...a: unknown[]) => logged.push(a), warn: (...a: unknown[]) => logged.push(a), error: (...a: unknown[]) => logged.push(a) },
    fetch: async (url: string, init: { headers: Record<string, string>; body: Uint8Array | string }) => {
      const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
      sent.push({ url, headers: init.headers, body, raw: init.body });
      const r = answer(url, { headers: init.headers, body });
      return r instanceof Response ? r : Response.json(r);
    },
  };
  const cryptoMod = { exports: {} as Record<string, unknown> };
  vm.runInNewContext(COMPILED.crypto, { ...context, module: cryptoMod, exports: cryptoMod.exports });
  vm.runInNewContext(COMPILED[name], {
    ...context,
    exports: {},
    require: (id: string) => {
      if (id === "./push-crypto.ts") return cryptoMod.exports;
      throw new Error(`Unexpected import ${id}`);
    },
  });
  const call = async (body: unknown, headers: Record<string, string> = {}, method = "POST") => {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const res = await handler!({ method, text: async () => text, headers: { get: (k: string) => lower[k.toLowerCase()] ?? null } } as unknown as Request);
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  return { call, sent, logged };
}

const NOW = Date.now();
const iso = (offsetMinutes: number) => new Date(NOW + offsetMinutes * 60_000).toISOString();
const SUBSCRIPTION = { endpoint: "https://fcm.googleapis.com/fcm/send/fixture-token-123", keys: { p256dh: `B${"A".repeat(86)}`, auth: "Q".repeat(22) } };
const item = (o: Record<string, unknown> = {}) => ({
  at: iso(60), local_date: "2026-12-04", title: "Hafiz: today's wird", body: "Your step today: 1 page.",
  url: "/home", tag: "hafiz-wird_reminder-2026-12-04", lang: "en",
  alt_title: "Hafiz: today's wird", alt_body: "Today's minimum: 1 page.", ...o,
});
const USER_TOKEN = "eyJhbGciOiJIUzI1NiJ9.user-session-token-fixture.signature";
const ANON = "anon-key-fixture-aaaaaaaaaaaaaaaaaaaa";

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
  return { pair, p256dh: base64UrlEncode(raw), auth: base64UrlEncode(new Uint8Array(auth)), rawPublic: raw, authBytes: new Uint8Array(auth) };
}
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number) {
  const key = await subtle.importKey("raw", bytes(ikm), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: bytes(salt), info: bytes(info) }, key, length * 8));
}
async function decrypt(browser: Awaited<ReturnType<typeof browserFixture>>, body: Uint8Array): Promise<string> {
  const salt = body.slice(0, 16);
  expect(new DataView(body.buffer, body.byteOffset).getUint32(16)).toBe(4096);
  const idLength = body[20]!;
  expect(idLength).toBe(65);
  const senderPublic = body.slice(21, 21 + idLength);
  const senderKey = await subtle.importKey("raw", senderPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: senderKey }, browser.pair.privateKey, 256));
  const enc = new TextEncoder();
  const ikm = await hkdf(browser.authBytes, shared, new Uint8Array([...enc.encode("WebPush: info\0"), ...browser.rawPublic, ...senderPublic]), 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const padded = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, body.slice(21 + idLength)));
  expect(padded[padded.length - 1]).toBe(2);
  return new TextDecoder().decode(padded.slice(0, -1));
}

describe("web-push-subscribe Edge Function (WP-29)", () => {
  const start = () => startFunction("web-push-subscribe", { SUPABASE_URL: "https://api.example.invalid", SUPABASE_ANON_KEY: ANON }, () => ({ ok: true }));
  const auth = { Authorization: `Bearer ${USER_TOKEN}` };

  it("forwards valid put/delete with caller token, supports major push services, logs nothing, and requires user auth", async () => {
    const fn = start();
    expect(await fn.call({ action: "put", subscription: SUBSCRIPTION, instants: [item()] }, auth)).toEqual({ status: 200, body: { ok: true } });
    expect(fn.sent).toHaveLength(1);
    expect(fn.sent[0]).toMatchObject({ url: "https://api.example.invalid/rest/v1/rpc/web_push_put", body: { subscription: SUBSCRIPTION, instants: [item()] } });
    expect(fn.sent[0]!.headers).toMatchObject({ Authorization: `Bearer ${USER_TOKEN}`, apikey: ANON });
    expect(fn.logged).toEqual([]);

    expect((await fn.call({ action: "delete" }, auth)).status).toBe(200);
    expect(fn.sent[1]).toMatchObject({ url: "https://api.example.invalid/rest/v1/rpc/web_push_delete", body: {} });

    for (const endpoint of [
      "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
      "https://wns2-db5p.notify.windows.com/w/?token=BQYAAA%2b",
      "https://web.push.apple.com/QGuQyavXutnMH",
    ]) {
      expect((await start().call({ action: "put", subscription: { ...SUBSCRIPTION, endpoint }, instants: [] }, auth)).status).toBe(200);
    }

    const unauth = start();
    expect((await unauth.call({ action: "delete" })).status).toBe(401);
    expect((await unauth.call({ action: "delete" }, { Authorization: `Bearer ${ANON}` })).status).toBe(401);
    expect(unauth.sent).toEqual([]);
  });

  it.each([
    ["non-push host", { subscription: { ...SUBSCRIPTION, endpoint: "https://attacker.example.com/x" } }],
    ["look-alike host", { subscription: { ...SUBSCRIPTION, endpoint: "https://fcm.googleapis.com.evil.example/x" } }],
    ["userinfo host confusion", { subscription: { ...SUBSCRIPTION, endpoint: "https://fcm.googleapis.com@evil.example/x" } }],
    ["explicit port", { subscription: { ...SUBSCRIPTION, endpoint: "https://fcm.googleapis.com:8443/fcm/send/x" } }],
    ["plain http", { subscription: { ...SUBSCRIPTION, endpoint: "http://fcm.googleapis.com/fcm/send/x" } }],
    ["loopback", { subscription: { ...SUBSCRIPTION, endpoint: "https://127.0.0.1/x" } }],
    ["short key", { subscription: { ...SUBSCRIPTION, keys: { p256dh: "BAAA", auth: "Q".repeat(22) } } }],
    ["extra subscription field", { subscription: { ...SUBSCRIPTION, expirationTime: null } }],
    ["extra item field", { instants: [{ ...item(), stake: true }] }],
    ["markup in body", { instants: [item({ body: "<img src=x>" })] }],
    ["markup in alt_body", { instants: [item({ alt_body: "<b>x</b>" })] }],
    ["alt_body with empty alt_title", { instants: [item({ alt_title: "", alt_body: "x" })] }],
    ["missing alt fields", { instants: [{ ...item(), alt_title: undefined, alt_body: undefined }] }],
    ["protocol-relative url", { instants: [item({ url: "//evil.example" })] }],
    ["absolute url", { instants: [item({ url: "https://evil.example" })] }],
    ["instant 3 weeks ahead", { instants: [item({ at: iso(60 * 24 * 21) })] }],
    ["instant 2 days ago", { instants: [item({ at: iso(-60 * 48) })] }],
    ["unsupported lang", { instants: [item({ lang: "fr" })] }],
    ["65 items", { instants: Array.from({ length: 65 }, (_, i) => item({ at: iso(i + 1) })) }],
    ["extra top-level field", { userId: "someone-else" }],
  ])("refuses %s before calling the database", async (_label, change) => {
    const fn = start();
    expect((await fn.call({ action: "put", subscription: SUBSCRIPTION, instants: [item()], ...change }, auth)).status).toBe(400);
    expect(fn.sent).toEqual([]);
  });
});

describe("push-crypto & web-push sender + server wiring", () => {
  const SERVER_KEY = "s".repeat(40);
  async function setup(plans: unknown[], pushStatus: (url: string) => number = () => 201) {
    const vapid = await vapidFixture();
    const fn = startFunction(
      "web-push",
      {
        SUPABASE_URL: "https://api.example.invalid", SUPABASE_SERVICE_ROLE_KEY: "synthetic-service-key",
        WEB_PUSH_SERVER_KEY: SERVER_KEY, VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: "https://hafizquran.app",
      },
      (url) => (url.endsWith("/rpc/web_push_due") ? { ok: true, plans } : url.endsWith("/rpc/web_push_gone") ? { ok: true } : new Response(null, { status: pushStatus(url) })),
    );
    return { fn, vapid };
  }

  it("encrypts RFC 8291 payloads with fresh salt/key, signs RFC 8292 VAPID JWT, and rejects malformed keys", async () => {
    const browser = await browserFixture();
    const msg = new TextEncoder().encode(JSON.stringify({ title: "Hafiz", body: "Your step today: 1 page." }));
    const first = await encryptPayload({ p256dh: browser.p256dh, auth: browser.auth }, msg);
    const second = await encryptPayload({ p256dh: browser.p256dh, auth: browser.auth }, msg);
    expect(await decrypt(browser, first)).toBe('{"title":"Hafiz","body":"Your step today: 1 page."}');
    expect(Buffer.from(first.slice(0, 16)).equals(Buffer.from(second.slice(0, 16)))).toBe(false);
    expect(Buffer.from(first.slice(21, 86)).equals(Buffer.from(second.slice(21, 86)))).toBe(false);
    const other = await browserFixture();
    await expect(decrypt({ ...other, authBytes: browser.authBytes }, first)).rejects.toThrow();

    const vapid = await vapidFixture();
    const keys = { publicKey: vapid.publicKey, privateKey: vapid.privateKey, subject: "mailto:admin@example.invalid" };
    const header = await vapidAuthorization(await importVapidKey(keys), keys, SUBSCRIPTION.endpoint, 1_800_000_000);
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header)!;
    expect(m[4]).toBe(vapid.publicKey);
    expect(JSON.parse(Buffer.from(base64UrlDecode(m[1]!)).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(Buffer.from(base64UrlDecode(m[2]!)).toString())).toEqual({ aud: "https://fcm.googleapis.com", exp: 1_800_000_000 + 12 * 3600, sub: "mailto:admin@example.invalid" });
    expect(await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, vapid.verifyKey, bytes(base64UrlDecode(m[3]!)), new TextEncoder().encode(`${m[1]}.${m[2]}`))).toBe(true);

    await expect(importVapidKey({ publicKey: "AAAA", privateKey: "AAAA", subject: "mailto:a@b.c" })).rejects.toThrow();
    await expect(encryptPayload({ p256dh: "BAAA", auth: "Q".repeat(22) }, new Uint8Array(4))).rejects.toThrow();
  });

  it("gates on server key, sends encrypted signed pushes, deletes 410s, and keeps 500s", async () => {
    const { fn: authFn } = await setup([]);
    expect((await authFn.call({})).status).toBe(403);
    expect((await authFn.call({}, { "x-hafiz-webpush-key": "s".repeat(39) })).status).toBe(403);
    expect(authFn.sent).toEqual([]);
    const bare = startFunction("web-push", {}, () => ({}));
    expect((await bare.call({}, { "x-hafiz-webpush-key": SERVER_KEY })).status).toBe(503);
    expect(bare.sent).toEqual([]);

    const browser = await browserFixture();
    const subscription = { endpoint: SUBSCRIPTION.endpoint, keys: { p256dh: browser.p256dh, auth: browser.auth } };
    const items = [
      { title: "Hafiz: today's wird", body: "Your step today: 1 page.", url: "/home", tag: "hafiz-wird_reminder-2026-12-04", lang: "en", local_date: "2026-12-04" },
      { title: "حافظ: وِرد اليوم", body: "خطوتك اليوم: صفحة واحدة.", url: "/open?surah=18&ayah=1", tag: "hafiz-friday_kahf-2026-12-04", lang: "ar", local_date: "2026-12-04" },
    ];
    const { fn, vapid } = await setup([{ user_id: "u1", subscription, items }]);
    expect(await fn.call({}, { "x-hafiz-webpush-key": SERVER_KEY })).toEqual({ status: 200, body: { ok: true, sent: 2, gone: 0, failed: 0 } });
    expect(fn.sent[0]).toMatchObject({ url: "https://api.example.invalid/rest/v1/rpc/web_push_due" });
    expect(fn.sent[0]!.headers.Authorization).toBe("Bearer synthetic-service-key");
    const pushes = fn.sent.filter((e) => e.url === SUBSCRIPTION.endpoint);
    expect(pushes).toHaveLength(2);
    expect(await Promise.all(pushes.map((e) => decrypt(browser, e.raw as Uint8Array).then(JSON.parse)))).toEqual(
      items.map(({ title, body, url, tag, lang }) => ({ title, body, url, tag, lang })),
    );
    for (const p of pushes) {
      expect(p.headers["Content-Encoding"]).toBe("aes128gcm");
      expect(p.headers.TTL).toBe(String(4 * 3600));
      expect(p.headers.Authorization).toContain(`k=${vapid.publicKey}`);
    }
    expect(fn.logged).toEqual([]);

    const goneSub = { endpoint: "https://updates.push.services.mozilla.com/wpush/v2/gone", keys: subscription.keys };
    const { fn: goneFn } = await setup(
      [{ user_id: "u-gone", subscription: goneSub, items: [item(), item({ tag: "hafiz-late_reminder-2026-12-04" })] }, { user_id: "u-live", subscription, items: [item()] }],
      (url) => (url.includes("mozilla") ? 410 : 201),
    );
    expect((await goneFn.call({}, { "x-hafiz-webpush-key": SERVER_KEY })).body).toEqual({ ok: true, sent: 1, gone: 1, failed: 0 });
    expect(goneFn.sent.filter((e) => e.url === goneSub.endpoint)).toHaveLength(1);
    expect(goneFn.sent.find((e) => e.url.endsWith("/rpc/web_push_gone"))!.body).toEqual({ owner: "u-gone", endpoint: goneSub.endpoint });

    const { fn: errFn } = await setup([{ user_id: "u1", subscription, items: [item()] }], () => 500);
    expect((await errFn.call({}, { "x-hafiz-webpush-key": SERVER_KEY })).body).toEqual({ ok: true, sent: 0, gone: 0, failed: 1 });
    expect(errFn.sent.some((e) => e.url.endsWith("/rpc/web_push_gone"))).toBe(false);

    // Defense-in-depth SSRF guard: web-push refuses non-allowlisted endpoints even if returned by DB
    const ssrfPlans = [
      { user_id: "u-ssrf-1", subscription: { ...subscription, endpoint: "http://127.0.0.1/admin" }, items: [item()] },
      { user_id: "u-ssrf-2", subscription: { ...subscription, endpoint: "https://evil.example/steal" }, items: [item()] },
      { user_id: "u-ssrf-3", subscription: { ...subscription, endpoint: "https://fcm.googleapis.com:8443/x" }, items: [item()] },
    ];
    const { fn: ssrfFn } = await setup(ssrfPlans);
    expect((await ssrfFn.call({}, { "x-hafiz-webpush-key": SERVER_KEY })).body).toEqual({ ok: true, sent: 0, gone: 0, failed: 3 });
    expect(ssrfFn.sent.filter((e) => !e.url.endsWith("/rpc/web_push_due"))).toEqual([]);
  });

  it("keeps web-push off public Caddy routes, schedules loopback timer with stdin config, and commits no keys", () => {
    const routes = readSource("deploy/hetzner/Caddyfile").split("\n").find((l) => l.trim().startsWith("@client_api path "))!.trim().split(/\s+/).slice(2);
    expect(routes).toContain("/functions/v1/web-push-subscribe");
    expect(routes.filter((r) => r.startsWith("/functions/v1/web-push") && r !== "/functions/v1/web-push-subscribe")).toEqual([]);
    expect(routes).not.toContain("/functions/v1/*");
    expect(readSource("deploy/hetzner/hafiz-webpush.timer")).toMatch(/OnUnitActiveSec=5min/);
    expect(readSource("deploy/hetzner/hafiz-webpush.service")).toMatch(/ExecStart=\/usr\/local\/sbin\/hafiz-webpush/);
    const script = readSource("deploy/hetzner/webpush.sh");
    expect(script).toContain("http://127.0.0.1:8100/functions/v1/web-push");
    expect(script).toContain("/etc/hafiz/functions.env");
    expect(script).toContain("curl --config -");
    expect(script).not.toMatch(/curl[^\n]*-H/);
    for (const file of ["docs/hetzner-migration.md", "deploy/hetzner/webpush.sh", ".github/workflows/hetzner-deploy.yml"]) {
      expect(readSource(file)).not.toMatch(/VAPID_PRIVATE_KEY=\S|WEB_PUSH_SERVER_KEY=\S/);
    }
  });
});

// ─── Service worker & page open handshake (REMIND-11, GR1-05, GR2-03) ────────

describe("web-push service worker & page open handshake", () => {
  const ORIGIN = "https://hafizquran.app";
  const SW_SOURCE = readSource("public/web-push-sw.js");
  type Tab = { url: string; focus: jest.Mock; postMessage: jest.Mock };
  const makeTab = (url: string): Tab => ({ url, focus: jest.fn(async () => null), postMessage: jest.fn() });

  const activeTimers = new Set<ReturnType<typeof setTimeout>>();
  afterEach(() => {
    for (const timer of activeTimers) clearTimeout(timer);
    activeTimers.clear();
  });

  function loadWorker(tabs: Tab[]) {
    const handlers: Record<string, (e: unknown) => void> = {};
    const openWindow = jest.fn(async () => null);
    const self = {
      location: { origin: ORIGIN },
      addEventListener: (type: string, h: (e: unknown) => void) => { handlers[type] = h; },
      skipWaiting: jest.fn(),
      registration: { showNotification: jest.fn(async () => {}) },
      clients: { matchAll: jest.fn(async () => tabs), openWindow, claim: jest.fn(async () => {}) },
    };
    const trackedSetTimeout: typeof setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      const handle = setTimeout((...cbArgs: unknown[]) => {
        activeTimers.delete(handle);
        fn(...cbArgs);
      }, ms, ...args);
      activeTimers.add(handle);
      return handle;
    }) as typeof setTimeout;
    const trackedClearTimeout: typeof clearTimeout = ((handle?: ReturnType<typeof setTimeout>) => {
      if (handle !== undefined) activeTimers.delete(handle);
      clearTimeout(handle);
    }) as typeof clearTimeout;
    vm.runInNewContext(SW_SOURCE, {
      self,
      URL,
      setTimeout: trackedSetTimeout,
      clearTimeout: trackedClearTimeout,
      Date,
      Math,
      String,
      Promise,
    });
    const held: Promise<unknown>[][] = [];
    const tap = async (url: string) => {
      const ext: Promise<unknown>[] = [];
      held.push(ext);
      handlers.notificationclick!({ notification: { data: { url }, close: jest.fn() }, waitUntil: (p: Promise<unknown>) => ext.push(p) });
      await ext[0];
    };
    const push = async (data: unknown) => {
      let done: Promise<unknown> = Promise.resolve();
      handlers.push!({ data: { json: () => data }, waitUntil: (p: Promise<unknown>) => { done = p; } });
      await done;
    };
    return { tap, push, message: (data: unknown, source: Tab | null) => handlers.message!({ data, source }), held, openWindow, showNotification: self.registration.showNotification };
  }

  it("handles notification clicks, Zayt icon extraction, and path/request validation", async () => {
    const search = makeTab(`${ORIGIN}/search`);
    const w1 = loadWorker([makeTab("https://other.example/page"), search]);
    await w1.tap("/open?surah=18&ayah=1");
    expect(search.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: WEB_PUSH_OPEN_MESSAGE, url: "/open?surah=18&ayah=1" }));
    expect(search.focus).toHaveBeenCalledTimes(1);
    expect(w1.openWindow).not.toHaveBeenCalled();

    const session = makeTab(`${ORIGIN}/hifz/review`);
    await loadWorker([session]).tap("/home");
    expect(session.postMessage).not.toHaveBeenCalled();
    expect(session.focus).toHaveBeenCalledTimes(1);

    const empty = loadWorker([]);
    await empty.tap("/open?surah=18&ayah=1");
    expect(empty.openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/open?surah=18&ayah=1`);
    await empty.tap("//evil.example/x");
    expect(empty.openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/home`);
    // Backslash and control-char WHATWG URL bypasses must never escape same-origin or break clicks
    await empty.tap("/\\evil.example/phish");
    expect(empty.openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/home`);
    await empty.tap("/\t/evil.example/phish");
    expect(empty.openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/home`);
    await empty.tap("/reminder");
    expect(empty.openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/reminder`);

    // Malformed / null push payloads must never crash the service worker; oversized fields are bounded
    await empty.push(null);
    expect(empty.showNotification).toHaveBeenLastCalledWith("Hafiz", expect.objectContaining({ body: "", data: { url: "/home" } }));
    await empty.push({ title: "T".repeat(200), body: "B".repeat(600), url: "/\\evil.example/x", tag: "g".repeat(100), lang: "en" });
    const [boundedTitle, boundedOpts] = empty.showNotification.mock.calls.at(-1) as unknown as [
      string,
      { body: string; tag: string; data: { url: string } },
    ];
    expect([boundedTitle.length, boundedOpts.body.length, boundedOpts.tag.length, boundedOpts.data.url]).toEqual([120, 400, 64, "/home"]);

    // Cross-origin message events cannot harvest pending open requests; malformed client URLs are skipped
    const evilTab = makeTab("https://evil.example/");
    const validTab = makeTab(`${ORIGIN}/home`);
    const badClientWorker = loadWorker([makeTab("not-a-valid-url"), validTab]);
    await badClientWorker.tap("/reminder");
    expect(validTab.postMessage).toHaveBeenCalledTimes(1);
    badClientWorker.message({ type: WEB_PUSH_READY_MESSAGE }, evilTab);
    expect(evilTab.postMessage).toHaveBeenCalledTimes(1);
    // Explicit cross-origin event.origin is ignored
    const crossOriginHandlers: Record<string, (e: unknown) => void> = {};
    vm.runInNewContext(SW_SOURCE, {
      self: {
        location: { origin: ORIGIN },
        addEventListener: (type: string, h: (e: unknown) => void) => { crossOriginHandlers[type] = h; },
        skipWaiting: jest.fn(),
        registration: { showNotification: jest.fn(async () => {}) },
        clients: { matchAll: jest.fn(async () => [validTab]), openWindow: jest.fn(), claim: jest.fn() },
      },
      URL,
      setTimeout: (fn: (...a: unknown[]) => void, ms?: number) => { const h = setTimeout(fn, ms); activeTimers.add(h); return h; },
      clearTimeout: (h?: ReturnType<typeof setTimeout>) => { if (h !== undefined) activeTimers.delete(h); clearTimeout(h); },
      Date, Math, String, Promise,
    });
    const extCross: Promise<unknown>[] = [];
    crossOriginHandlers.notificationclick!({ notification: { data: { url: "/reminder" }, close: jest.fn() }, waitUntil: (p: Promise<unknown>) => extCross.push(p) });
    await extCross[0];
    evilTab.postMessage.mockClear();
    crossOriginHandlers.message!({ origin: "https://evil.example", data: { type: WEB_PUSH_READY_MESSAGE }, source: evilTab });
    expect(evilTab.postMessage).not.toHaveBeenCalled();

    const home = makeTab(`${ORIGIN}/home`);
    await loadWorker([home]).tap("/reminder?icon=warm");
    expect(home.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: WEB_PUSH_OPEN_MESSAGE, url: "/reminder" }));

    await empty.push({ title: "Today's wird", body: "Today's minimum: 1 page.", url: "/reminder?icon=eager", tag: "t", lang: "en" });
    expect(empty.showNotification).toHaveBeenLastCalledWith("Today's wird", expect.objectContaining({ icon: "/notification/zayt-eager.png", data: { url: "/reminder" } }));
    await empty.push({ title: "Al-Kahf", body: "x", url: "/open?surah=18&ayah=1", tag: "k", lang: "ar" });
    expect(empty.showNotification).toHaveBeenLastCalledWith("Al-Kahf", expect.objectContaining({ icon: "/icon.png", dir: "rtl", data: { url: "/open?surah=18&ayah=1" } }));
    await empty.push({ title: "T", body: "", url: "/home?icon=../../x", tag: "h", lang: "en" });
    expect(empty.showNotification).toHaveBeenLastCalledWith("T", expect.objectContaining({ icon: "/icon.png", data: { url: "/home" } }));

    expect(webPushOpenPath({ type: WEB_PUSH_OPEN_MESSAGE, url: "/open?surah=18&ayah=1" })).toBe("/open?surah=18&ayah=1");
    for (const bad of [
      { type: WEB_PUSH_OPEN_MESSAGE, url: "//evil.example/x" },
      { type: WEB_PUSH_OPEN_MESSAGE, url: "https://evil.example/" },
      { type: WEB_PUSH_OPEN_MESSAGE, url: '/x"><script>' },
      { type: "other", url: "/home" },
      null,
    ]) expect(webPushOpenPath(bad)).toBeNull();
    expect(webPushOpenRequest({ type: WEB_PUSH_OPEN_MESSAGE, url: "/reminder" })).toEqual({ path: "/reminder", id: null });
    expect(webPushOpenRequest({ type: WEB_PUSH_OPEN_MESSAGE, url: "/reminder", id: "17-abc" })).toEqual({ path: "/reminder", id: "17-abc" });
    expect(webPushOpenRequest({ type: WEB_PUSH_OPEN_MESSAGE, url: "/reminder", id: "<x>" })?.id).toBeNull();
    expect(webPushOpenRequest({ type: WEB_PUSH_OPEN_MESSAGE, url: "//evil.example" })).toBeNull();
  });

  it("holds open requests until ack, expires after 2 min, keeps only latest, and drops on /home (GR2-03)", async () => {
    jest.useFakeTimers();
    try {
      const starting = makeTab(`${ORIGIN}/home`);
      const w = loadWorker([starting]);
      await w.tap("/reminder?icon=warm");
      const sent = starting.postMessage.mock.calls[0][0] as { id: string };
      expect(webPushOpenRequest(sent)).toEqual({ path: "/reminder", id: sent.id });
      starting.postMessage.mockClear();
      w.message({ type: WEB_PUSH_READY_MESSAGE }, starting);
      expect(starting.postMessage).toHaveBeenCalledWith({ type: WEB_PUSH_OPEN_MESSAGE, url: "/reminder", id: sent.id });
      let released = false;
      void Promise.all(w.held[0]).then(() => (released = true));
      await flushMicrotasks();
      expect(released).toBe(false);
      w.message({ type: WEB_PUSH_ACK_MESSAGE, id: "other" }, starting);
      w.message({ type: WEB_PUSH_READY_MESSAGE }, starting);
      expect(starting.postMessage).toHaveBeenCalledTimes(2);
      w.message({ type: WEB_PUSH_ACK_MESSAGE, id: sent.id }, starting);
      await flushMicrotasks(2);
      expect(released).toBe(true);
      starting.postMessage.mockClear();
      w.message({ type: WEB_PUSH_READY_MESSAGE }, starting);
      expect(starting.postMessage).not.toHaveBeenCalled();

      const open = makeTab(`${ORIGIN}/home`);
      const w2 = loadWorker([open]);
      await w2.tap("/open?surah=18&ayah=1");
      await w2.tap("/reminder");
      open.postMessage.mockClear();
      w2.message({ type: WEB_PUSH_READY_MESSAGE }, open);
      expect(open.postMessage).toHaveBeenCalledTimes(1);
      expect(open.postMessage).toHaveBeenCalledWith(expect.objectContaining({ url: "/reminder" }));
      let r1 = false;
      void Promise.all(w2.held[0]).then(() => (r1 = true));
      await flushMicrotasks(2);
      expect(r1).toBe(true);
      jest.advanceTimersByTime(2 * 60 * 1000 - 1);
      open.postMessage.mockClear();
      w2.message({ type: WEB_PUSH_READY_MESSAGE }, open);
      expect(open.postMessage).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1);
      open.postMessage.mockClear();
      w2.message({ type: WEB_PUSH_READY_MESSAGE }, open);
      expect(open.postMessage).not.toHaveBeenCalled();
      await w2.tap("/home");
      w2.message({ type: WEB_PUSH_READY_MESSAGE }, open);
      expect(open.postMessage).not.toHaveBeenCalled();

      const t3 = makeTab(`${ORIGIN}/home`);
      const w3 = loadWorker([t3]);
      await w3.tap("/reminder");
      await w3.tap("/home");
      let r3 = false;
      void Promise.all(w3.held[0]).then(() => (r3 = true));
      await flushMicrotasks(2);
      expect(r3).toBe(true);
      t3.postMessage.mockClear();
      w3.message({ type: WEB_PUSH_READY_MESSAGE }, t3);
      expect(t3.postMessage).not.toHaveBeenCalled();
      expect(t3.focus).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it("page handshake: posts ready, deduplicates live+ready requests, acks on done, and skips ready after unmount", async () => {
    type Listener = (e: { data: unknown; source: unknown }) => void;
    const listeners = new Set<Listener>();
    const worker = { postMessage: jest.fn() };
    const container = {
      addEventListener: (_t: string, l: Listener) => listeners.add(l),
      removeEventListener: (_t: string, l: Listener) => listeners.delete(l),
      getRegistration: jest.fn(async () => ({ active: worker })),
    };
    const origWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const origServiceWorker = Object.getOwnPropertyDescriptor(globalThis.navigator, "serviceWorker");
    Object.defineProperty(globalThis, "window", { value: globalThis, configurable: true, writable: true });
    Object.defineProperty(globalThis.navigator, "serviceWorker", { value: container, configurable: true });
    Object.assign(globalThis as Record<string, unknown>, { PushManager: function PushManager() {}, Notification: { permission: "granted" } });
    const post = (data: unknown) => { for (const l of [...listeners]) l({ data, source: worker }); };
    try {
      const open = jest.fn();
      const stop = webPushPlatform.onOpenRequest(open);
      await flushMicrotasks(2);
      expect(container.getRegistration).toHaveBeenCalledWith("/web-push-sw.js");
      expect(worker.postMessage).toHaveBeenCalledWith({ type: WEB_PUSH_READY_MESSAGE });
      worker.postMessage.mockClear();

      const req = { type: WEB_PUSH_OPEN_MESSAGE, url: "/reminder", id: "1-kept" };
      post(req);
      post(req);
      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith("/reminder", expect.any(Function));
      expect(worker.postMessage).not.toHaveBeenCalled();
      (open.mock.calls[0][1] as () => void)();
      expect(worker.postMessage).toHaveBeenCalledWith({ type: WEB_PUSH_ACK_MESSAGE, id: "1-kept" });

      worker.postMessage.mockClear();
      post({ type: WEB_PUSH_OPEN_MESSAGE, url: "/open?surah=18&ayah=1" });
      expect(open).toHaveBeenLastCalledWith("/open?surah=18&ayah=1");
      expect(worker.postMessage).not.toHaveBeenCalled();
      post({ type: WEB_PUSH_OPEN_MESSAGE, url: "//evil.example/x", id: "2-x" });
      expect(open).toHaveBeenCalledTimes(2);
      stop();
      expect(listeners.size).toBe(0);

      worker.postMessage.mockClear();
      const stopNow = webPushPlatform.onOpenRequest(jest.fn());
      stopNow();
      await flushMicrotasks(2);
      expect(worker.postMessage).not.toHaveBeenCalled();

      // VAPID key comparison must not prefix-match a shorter or empty existing applicationServerKey
      const unsubscribe = jest.fn(async () => true);
      const freshSub = {
        toJSON: () => ({ endpoint: SUBSCRIPTION.endpoint, keys: SUBSCRIPTION.keys }),
      };
      const subscribe = jest.fn(async () => freshSub);
      const shortExisting = {
        options: { applicationServerKey: new Uint8Array(0).buffer },
        unsubscribe,
        toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/old", keys: SUBSCRIPTION.keys }),
      };
      const ready = Promise.resolve({
        pushManager: {
          getSubscription: jest.fn(async () => shortExisting),
          subscribe,
        },
      });
      Object.assign(container, { register: jest.fn(async () => ({})), ready });
      const res = await webPushPlatform.subscribe(`B${"A".repeat(86)}`);
      expect(res.ok).toBe(true);
      expect(unsubscribe).toHaveBeenCalledTimes(1);
      expect(subscribe).toHaveBeenCalledTimes(1);
    } finally {
      if (origWindow) Object.defineProperty(globalThis, "window", origWindow);
      else delete (globalThis as Record<string, unknown>).window;
      if (origServiceWorker) Object.defineProperty(globalThis.navigator, "serviceWorker", origServiceWorker);
      else delete (globalThis.navigator as unknown as Record<string, unknown>).serviceWorker;
      delete (globalThis as Record<string, unknown>).PushManager;
      delete (globalThis as Record<string, unknown>).Notification;
    }
  });
});
