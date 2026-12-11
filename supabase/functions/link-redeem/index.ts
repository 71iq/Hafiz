// WP-21 (engagement spec v4, 6.9): a child device redeems a parent's 8-character link code.
//
// The child device has no auth identity. It calls this function with the public anon key and the
// code; the function makes a 32-byte random link token, stores only its SHA-256 through
// public.link_child_redeem (service role), and returns the token once. A device that already holds a
// token (it has another link) sends it, so all of the device's links share one token and nothing new
// is returned. The token reaches only the device's own link rows, through link-days.
//
// Everything is behind the server flag links_enabled (the RPC answers "disabled" while it is off).

type RedeemError = "bad_request" | "disabled" | "invalid_code" | "link_limit" | "not_configured" | "upstream";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const RPC_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 8_000;
const CODE_PATTERN = /^[A-HJ-NP-Z2-9]{8}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== "POST") return fail("bad_request", 405);
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return fail("not_configured", 503);

  let body: unknown;
  try {
    if (typeof req.text === "function") {
      const text = await req.text();
      if (text.length > MAX_BODY_CHARS) return fail("bad_request", 413);
      body = JSON.parse(text);
    } else {
      body = await req.json();
    }
  } catch {
    return fail("bad_request", 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("bad_request", 400);
  const input = body as { code?: unknown; token?: unknown };
  const code = typeof input.code === "string" ? input.code.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
  if (!CODE_PATTERN.test(code)) return fail("bad_request", 400);
  if (input.token !== undefined && (typeof input.token !== "string" || !TOKEN_PATTERN.test(input.token))) {
    return fail("bad_request", 400);
  }
  const existing = typeof input.token === "string" ? input.token : null;
  const token = existing ?? newToken();

  let result: { ok?: unknown; error?: unknown; link_id?: unknown };
  try {
    const [codeHash, tokenHash] = await Promise.all([sha256Hex(code), sha256Hex(token)]);
    const response = await fetch(`${url}/rest/v1/rpc/link_child_redeem`, {
      method: "POST",
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ code_hash: codeHash, token_hash: tokenHash }),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!response.ok) return fail("upstream", 502);
    result = await response.json();
  } catch {
    return fail("upstream", 502);
  }
  if (result?.ok !== true || typeof result.link_id !== "string") {
    const error = typeof result?.error === "string" ? result.error : "upstream";
    if (error === "disabled") return fail("disabled", 503);
    if (error === "invalid_code") return fail("invalid_code", 404);
    if (error === "link_limit") return fail("link_limit", 409);
    if (error === "bad_request") return fail("bad_request", 400);
    return fail("upstream", 502);
  }
  // A new token is returned once; the server keeps only its hash.
  return json({ ok: true, link_id: result.link_id, ...(existing ? {} : { token }) }, 200);
});

/** 32 random bytes, base64url without padding (43 characters). */
function newToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** The lower-case hex SHA-256 of a string's UTF-8 bytes, as private.link_code_hash stores codes. */
async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fail(error: RedeemError, status: number): Response {
  return json({ ok: false, error }, status);
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
