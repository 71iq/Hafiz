// WP-29 (engagement spec v4, 3.15, D-41): sends the web push reminders that are due.
//
// hafiz-webpush.timer runs every 5 minutes on the server and calls this function over the loopback
// gateway with the server key from /etc/hafiz/functions.env (header x-hafiz-webpush-key). Caddy has
// no public route to it. The function takes the due items through web_push_due, which already left
// out every item whose local date the account's synced habit days show as kept or set aside, and
// sends each one to its browser's push service, encrypted for that subscription and signed with the
// server's VAPID key. A push service that answers 404 or 410 has dropped the subscription, and the
// plan is deleted with web_push_gone. Nothing here logs an endpoint, a user or a reminder's text.

import { encryptPayload, importVapidKey, vapidAuthorization, type VapidKeys } from "./push-crypto.ts";

type PushError = "forbidden" | "bad_request" | "not_configured" | "upstream";
type Item = { title: string; body: string; url: string; tag: string; lang: string; local_date: string };
type Plan = {
  user_id: string;
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } };
  items: Item[];
};

const RPC_TIMEOUT_MS = 10_000;
const PUSH_TIMEOUT_MS = 10_000;
const PLAN_CONCURRENCY = 16;
/** A reminder that cannot be delivered within 4 hours is no longer worth showing. */
const TTL_SECONDS = 4 * 3600;
const encoder = new TextEncoder();
const PUSH_EXACT_HOSTS = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
]);
const PUSH_SUBDOMAIN_HOST = /^[a-z0-9-]+\.(?:notify\.windows\.com|push\.apple\.com)$/;

/** Defense-in-depth SSRF guard: only send pushes to allowlisted HTTPS browser push services. */
function isAllowedPushEndpoint(endpoint: string): boolean {
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > 1024) return false;
  if (/[\u0000-\u001F\u007F\\]/.test(endpoint)) return false;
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

let cachedSigningKey: { fingerprint: string; key: CryptoKey } | null = null;

async function getVapidSigningKey(vapid: VapidKeys): Promise<CryptoKey> {
  const fingerprint = `${vapid.publicKey}\0${vapid.privateKey}\0${vapid.subject}`;
  if (cachedSigningKey?.fingerprint === fingerprint) return cachedSigningKey.key;
  const key = await importVapidKey(vapid);
  cachedSigningKey = { fingerprint, key };
  return key;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, error: "bad_request" satisfies PushError }, 405);
  const serverKey = Deno.env.get("WEB_PUSH_SERVER_KEY") ?? "";
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const vapid: VapidKeys = {
    publicKey: Deno.env.get("VAPID_PUBLIC_KEY") ?? "",
    privateKey: Deno.env.get("VAPID_PRIVATE_KEY") ?? "",
    subject: Deno.env.get("VAPID_SUBJECT") ?? "",
  };
  if (serverKey.length < 32 || !url || !serviceKey || !/^(mailto:|https:\/\/)/.test(vapid.subject)) {
    return json({ ok: false, error: "not_configured" satisfies PushError }, 503);
  }
  if (!sameSecret(req.headers.get("x-hafiz-webpush-key") ?? "", serverKey)) {
    return json({ ok: false, error: "forbidden" satisfies PushError }, 403);
  }
  let signingKey: CryptoKey;
  try {
    signingKey = await getVapidSigningKey(vapid);
  } catch {
    return json({ ok: false, error: "not_configured" satisfies PushError }, 503);
  }

  const due = await rpc(url, serviceKey, "web_push_due", { max_plans: 500 });
  if (!due || due.ok !== true || !Array.isArray(due.plans)) {
    return json({ ok: false, error: "upstream" satisfies PushError }, 502);
  }
  let sent = 0;
  let gone = 0;
  let failed = 0;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const plans = due.plans as Plan[];
  // Deliver independent user plans with bounded concurrency while keeping each plan's items
  // sequential so a 404/410 stops immediately and deletes that subscription once.
  let nextPlan = 0;
  const workerCount = Math.min(PLAN_CONCURRENCY, plans.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = nextPlan;
        if (index >= plans.length) return;
        nextPlan += 1;
        const plan = plans[index]!;
        const subscription = plan?.subscription;
        if (!subscription?.endpoint || !subscription.keys || !Array.isArray(plan.items)) {
          failed += 1;
          continue;
        }
        if (plan.items.length === 0) continue;
        if (!isAllowedPushEndpoint(subscription.endpoint)) {
          failed += plan.items.length;
          continue;
        }
        let authorization: string;
        try {
          authorization = await vapidAuthorization(signingKey, vapid, subscription.endpoint, nowSeconds);
        } catch {
          failed += plan.items.length;
          continue;
        }
        for (const item of plan.items) {
          const outcome = await send(authorization, subscription, item);
          if (outcome === "sent") sent += 1;
          else if (outcome === "gone") {
            gone += 1;
            await rpc(url, serviceKey, "web_push_gone", { owner: plan.user_id, endpoint: subscription.endpoint });
            break;
          } else failed += 1;
        }
      }
    }),
  );
  return json({ ok: true, sent, gone, failed }, 200);
});

/** One reminder to one browser: "sent", "gone" (404 or 410), or "failed". */
async function send(
  authorization: string,
  subscription: Plan["subscription"],
  item: Item,
): Promise<"sent" | "gone" | "failed"> {
  try {
    const message = encoder.encode(
      JSON.stringify({ title: item.title, body: item.body, url: item.url, tag: item.tag, lang: item.lang }),
    );
    const body = await encryptPayload(subscription.keys, message);
    const response = await fetch(subscription.endpoint, {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(TTL_SECONDS),
        Urgency: "normal",
      },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
    if (response.status === 404 || response.status === 410) return "gone";
    return response.status >= 200 && response.status < 300 ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

async function rpc(url: string, serviceKey: string, fn: string, args: Record<string, unknown>) {
  try {
    const response = await fetch(`${url}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Compares in time that does not depend on where the strings differ. */
function sameSecret(given: string, expected: string): boolean {
  const a = encoder.encode(given);
  const b = encoder.encode(expected);
  let difference = a.length ^ b.length;
  for (let index = 0; index < b.length; index += 1) difference |= (a[index] ?? 0) ^ b[index]!;
  return difference === 0;
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
