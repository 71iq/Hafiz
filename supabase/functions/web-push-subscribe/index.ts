// WP-29 (engagement spec v4, 3.15, D-41): the browser's web push plan.
//
// A signed-in browser sends { action: "put", subscription, instants } after each replan, or
// { action: "delete" } when web push is turned off or the account signs out. This function checks
// every field before any database call, then calls web_push_put or web_push_delete with the caller's
// own token, so the database's auth.uid() decides whose plan it is. The database checks the same
// rules again. Push endpoints must belong to a browser push service, so the sending function never
// posts to an address a client chose. Nothing here logs the request.

type SubscribeError = "bad_request" | "signed_out" | "not_configured" | "upstream";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const RPC_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 64_000;
const MAX_ITEMS = 64;
const DAY_MS = 86_400_000;
const ENDPOINT =
  /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com|[a-z0-9-]+\.push\.apple\.com)\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+$/;
const PUSH_EXACT_HOSTS = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
]);
const PUSH_SUBDOMAIN_HOST = /^[a-z0-9-]+\.(?:notify\.windows\.com|push\.apple\.com)$/;

function isAllowedPushEndpoint(endpoint: string): boolean {
  if (endpoint.length > 1024 || !ENDPOINT.test(endpoint)) return false;
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "" || parsed.port !== "") {
    return false;
  }
  return PUSH_EXACT_HOSTS.has(parsed.hostname) || PUSH_SUBDOMAIN_HOST.test(parsed.hostname);
}
const P256DH = /^[A-Za-z0-9_-]{86,88}={0,2}$/;
const AUTH = /^[A-Za-z0-9_-]{22,24}={0,2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;
const URL_PATH = /^\/[A-Za-z0-9/?=&._-]{0,99}$/;
const TAG = /^[a-z0-9_-]{1,64}$/;
// Control characters and markup never belong in a notification's text.
const UNSAFE_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F<>]/;
const ITEM_KEYS = ["alt_body", "alt_title", "at", "body", "lang", "local_date", "tag", "title", "url"];

type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };
type Item = {
  at: string;
  local_date: string;
  title: string;
  body: string;
  alt_title: string;
  alt_body: string;
  url: string;
  tag: string;
  lang: "en" | "ar";
};
type Request_ = { action: "put"; subscription: Subscription; instants: Item[] } | { action: "delete" };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== "POST") return fail("bad_request", 405);
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anonKey) return fail("not_configured", 503);
  const authorization = req.headers.get("authorization") ?? "";
  const token = /^Bearer ([A-Za-z0-9._-]{20,4096})$/.exec(authorization)?.[1];
  // The anon key is not a person: only a user's own session may write a plan.
  if (!token || token === anonKey) return fail("signed_out", 401);

  let text: string;
  try {
    text = await req.text();
  } catch {
    return fail("bad_request", 400);
  }
  if (text.length > MAX_BODY_CHARS) return fail("bad_request", 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail("bad_request", 400);
  }
  const request = parseRequest(body, Date.now());
  if (!request) return fail("bad_request", 400);

  const rpc = request.action === "put" ? "web_push_put" : "web_push_delete";
  const args = request.action === "put" ? { subscription: request.subscription, instants: request.instants } : {};
  let result: Record<string, unknown>;
  try {
    const response = await fetch(`${url}/rest/v1/rpc/${rpc}`, {
      method: "POST",
      headers: { apikey: anonKey, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 403) return fail("signed_out", 401);
    if (!response.ok) return fail("upstream", 502);
    result = await response.json();
  } catch {
    return fail("upstream", 502);
  }
  if (result?.ok !== true) {
    if (result?.error === "signed_out") return fail("signed_out", 401);
    if (result?.error === "bad_request") return fail("bad_request", 400);
    return fail("upstream", 502);
  }
  return json({ ok: true }, 200);
});

/** The request rebuilt from its checked fields, or null when any field is missing, extra or wrong. */
function parseRequest(value: unknown, now: number): Request_ | null {
  if (!isPlainObject(value)) return null;
  if (value.action === "delete") return Object.keys(value).length === 1 ? { action: "delete" } : null;
  if (value.action !== "put") return null;
  if (Object.keys(value).some((key) => !["action", "subscription", "instants"].includes(key))) return null;
  const subscription = parseSubscription(value.subscription);
  if (!subscription) return null;
  if (!Array.isArray(value.instants) || value.instants.length > MAX_ITEMS) return null;
  const instants: Item[] = [];
  for (const raw of value.instants) {
    const item = parseItem(raw, now);
    if (!item) return null;
    instants.push(item);
  }
  return { action: "put", subscription, instants };
}

function parseSubscription(value: unknown): Subscription | null {
  if (!isPlainObject(value)) return null;
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== "endpoint" || keys[1] !== "keys") return null;
  const { endpoint } = value;
  if (typeof endpoint !== "string" || !isAllowedPushEndpoint(endpoint)) return null;
  const pair = value.keys;
  if (!isPlainObject(pair) || Object.keys(pair).length !== 2) return null;
  if (typeof pair.p256dh !== "string" || !P256DH.test(pair.p256dh)) return null;
  if (typeof pair.auth !== "string" || !AUTH.test(pair.auth)) return null;
  return { endpoint, keys: { p256dh: pair.p256dh, auth: pair.auth } };
}

function parseItem(value: unknown, now: number): Item | null {
  if (!isPlainObject(value)) return null;
  const keys = Object.keys(value).sort();
  if (keys.length !== ITEM_KEYS.length || keys.some((key, index) => key !== ITEM_KEYS[index])) return null;
  const { at, local_date, title, body, alt_title, alt_body, url, tag, lang } = value;
  if (typeof at !== "string" || !INSTANT.test(at)) return null;
  const time = Date.parse(at);
  if (!Number.isFinite(time) || time < now - DAY_MS || time > now + 16 * DAY_MS) return null;
  if (typeof local_date !== "string" || !LOCAL_DATE.test(local_date)) return null;
  if (typeof title !== "string" || title.length < 1 || title.length > 120 || UNSAFE_TEXT.test(title)) return null;
  if (typeof body !== "string" || body.length > 400 || UNSAFE_TEXT.test(body)) return null;
  // The text sent instead once a later day was kept elsewhere; empty means skip it then.
  if (typeof alt_title !== "string" || alt_title.length > 120 || UNSAFE_TEXT.test(alt_title)) return null;
  if (typeof alt_body !== "string" || alt_body.length > 400 || UNSAFE_TEXT.test(alt_body)) return null;
  if (alt_title === "" && alt_body !== "") return null;
  if (typeof url !== "string" || !URL_PATH.test(url) || url.startsWith("//")) return null;
  if (typeof tag !== "string" || !TAG.test(tag)) return null;
  if (lang !== "en" && lang !== "ar") return null;
  return { at, local_date, title, body, alt_title, alt_body, url, tag, lang };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(error: SubscribeError, status: number): Response {
  return json({ ok: false, error }, status);
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}
