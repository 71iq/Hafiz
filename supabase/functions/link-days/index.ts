// WP-21 (engagement spec v4, 6.9): what a child device does with its link token.
//
// The child device has no auth identity; it holds the token link-redeem gave it. Each call hashes
// the token and calls one service-role RPC that touches only the links carrying that hash:
// - post: the device's settled days (local_date, state, final, recited) and its streak;
// - pull: its links (the adult's name and kind) and the cheers sent to it in the last 36 hours;
// - teacher_invite: a code for the child's teacher, made under the parent's settings lock;
// - leave: end one of its links.
// No other table is reachable with a token. Everything is behind the server flag links_enabled.

type Action = "post" | "pull" | "teacher_invite" | "leave";
type DaysError =
  | "bad_request"
  | "disabled"
  | "unknown_device"
  | "not_linked"
  | "link_limit"
  | "not_configured"
  | "upstream";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const RPC_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 32_000;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TZ_PATTERN = /^[A-Za-z0-9_/+:-]{1,64}$/;
const MAX_STREAK = 100_000;
const STATES = new Set(["kept", "held", "open"]);
const MAX_DAYS = 62;
const KNOWN_ERRORS: Readonly<Record<string, number>> = {
  bad_request: 400,
  disabled: 503,
  unknown_device: 404,
  not_linked: 404,
  link_limit: 409,
  busy: 503,
};

type DayRow = { local_date: string; state: string; final: boolean; recited: boolean };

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
  const input = body as Record<string, unknown>;
  const action = input.action as Action;
  const token = input.token;
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return fail("bad_request", 400);
  const tokenHash = await sha256Hex(token);

  let rpc: string;
  let args: Record<string, unknown>;
  switch (action) {
    case "post": {
      const days = parseDays(input.days);
      const tz = typeof input.tz === "string" && TZ_PATTERN.test(input.tz) ? input.tz : null;
      const streak = input.streak === null || input.streak === undefined ? null : input.streak;
      if (
        !days ||
        !tz ||
        (streak !== null && (!Number.isInteger(streak) || (streak as number) < 0 || (streak as number) > MAX_STREAK))
      ) {
        return fail("bad_request", 400);
      }
      rpc = "link_child_post";
      args = { token_hash: tokenHash, day_rows: days, tz, streak };
      break;
    }
    case "pull":
      rpc = "link_child_pull";
      args = { token_hash: tokenHash };
      break;
    case "teacher_invite":
      rpc = "link_child_teacher_invite";
      args = { token_hash: tokenHash };
      break;
    case "leave":
      if (typeof input.link_id !== "string" || !UUID_PATTERN.test(input.link_id)) return fail("bad_request", 400);
      rpc = "link_child_leave";
      args = { token_hash: tokenHash, target_link: input.link_id };
      break;
    default:
      return fail("bad_request", 400);
  }

  let result: Record<string, unknown>;
  try {
    const response = await fetch(`${url}/rest/v1/rpc/${rpc}`, {
      method: "POST",
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!response.ok) return fail("upstream", 502);
    result = await response.json();
  } catch {
    return fail("upstream", 502);
  }
  if (result?.ok !== true) {
    const error =
      typeof result?.error === "string" && Object.hasOwn(KNOWN_ERRORS, result.error) ? result.error : "upstream";
    return json({ ok: false, error }, KNOWN_ERRORS[error] ?? 502);
  }
  return json(result, 200);
});

/** At most 62 day rows, each a dated state with boolean flags. */
function parseDays(value: unknown): DayRow[] | null {
  if (!Array.isArray(value) || value.length > MAX_DAYS) return null;
  const rows: DayRow[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const row = item as Record<string, unknown>;
    if (typeof row.local_date !== "string" || !DATE_PATTERN.test(row.local_date)) return null;
    if (typeof row.state !== "string" || !STATES.has(row.state)) return null;
    if (row.final !== undefined && typeof row.final !== "boolean") return null;
    if (row.recited !== undefined && typeof row.recited !== "boolean") return null;
    rows.push({
      local_date: row.local_date,
      state: row.state,
      final: row.final === true,
      recited: row.recited === true,
    });
  }
  return rows;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fail(error: DaysError, status: number): Response {
  return json({ ok: false, error }, status);
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}
