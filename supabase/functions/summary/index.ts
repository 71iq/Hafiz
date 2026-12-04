// WP-23 (engagement spec v4, 9.5): the opt-in summary a person sends from Your rhythm.
//
// The app sends one JSON object with the public key and no session. This function keeps only the
// fields 9.5 lists, each checked against a fixed shape: app version, locale, profile, lifecycle state,
// the metric figures (numbers, booleans and nulls under short keys, never text) and the study arms
// with their day counts. Anything else, such as an account, device, time zone or free text, is
// refused rather than dropped, so a client bug cannot slip an identifier through. The service-role
// function stores the object with its arrival date only. Access logging is off for this route in
// Caddy and the gateway (deploy/hetzner/), and nothing here logs the request.

type SummaryError = "bad_request" | "busy" | "not_configured" | "upstream";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const RPC_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 60_000;
const TOP_LEVEL = new Set(["v", "app", "locale", "profile", "lifecycle", "metrics", "arms"]);
const VERSION_PATTERN = /^\d{1,3}\.\d{1,3}\.\d{1,4}$/;
const LIFECYCLE_PATTERN = /^LS-(?:[0-9]|10)$/;
const KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const MAX_TREE_DEPTH = 5;
const MAX_TREE_NODES = 4000;
const MAX_NUMBER = 10_000_000;
const ARMS: Readonly<Record<string, ReadonlySet<string>>> = {
  phase: new Set(["baseline", "v4"]),
  voice: new Set(["zayt", "plain"]),
  expressive: new Set(["on", "off"]),
  sounds: new Set(["on", "off"]),
};
const MAX_ARM_DAYS = 120;

type Tree = { [key: string]: number | boolean | null | Tree };
type Arm = { experiment: string; arm: string; days: number; kept: number };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== "POST") return fail("bad_request", 405);
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return fail("not_configured", 503);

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
  const report = parseSummary(body);
  if (!report) return fail("bad_request", 400);

  let result: Record<string, unknown>;
  try {
    const response = await fetch(`${url}/rest/v1/rpc/summary_submit`, {
      method: "POST",
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ report }),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!response.ok) return fail("upstream", 502);
    result = await response.json();
  } catch {
    return fail("upstream", 502);
  }
  if (result?.ok !== true)
    return fail(result?.error === "busy" ? "busy" : "upstream", result?.error === "busy" ? 503 : 502);
  return json({ ok: true }, 200);
});

/** The summary rebuilt from its checked fields, or null when any field is missing, extra or wrong. */
function parseSummary(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) return null;
  for (const key of Object.keys(value)) if (!TOP_LEVEL.has(key)) return null;
  if (value.v !== 1) return null;
  if (typeof value.app !== "string" || !VERSION_PATTERN.test(value.app)) return null;
  if (value.locale !== "en" && value.locale !== "ar") return null;
  if (value.profile !== "self" && value.profile !== "child" && value.profile !== "hafiz") return null;
  if (typeof value.lifecycle !== "string" || !LIFECYCLE_PATTERN.test(value.lifecycle)) return null;
  const metrics = parseTree(value.metrics, 1, { nodes: 0 });
  if (!metrics) return null;
  const arms = parseArms(value.arms);
  if (!arms) return null;
  return {
    v: 1,
    app: value.app,
    locale: value.locale,
    profile: value.profile,
    lifecycle: value.lifecycle,
    metrics,
    arms,
  };
}

/** Figures only: nested objects of numbers, booleans and nulls under short keys. No text, no arrays. */
function parseTree(value: unknown, depth: number, count: { nodes: number }): Tree | null {
  if (!isPlainObject(value) || depth > MAX_TREE_DEPTH) return null;
  const out: Tree = {};
  for (const [key, item] of Object.entries(value)) {
    count.nodes += 1;
    if (count.nodes > MAX_TREE_NODES || !KEY_PATTERN.test(key)) return null;
    if (item === null || typeof item === "boolean") out[key] = item;
    else if (typeof item === "number") {
      if (!Number.isFinite(item) || Math.abs(item) > MAX_NUMBER) return null;
      out[key] = item;
    } else {
      const child = parseTree(item, depth + 1, count);
      if (!child) return null;
      out[key] = child;
    }
  }
  return out;
}

function parseArms(value: unknown): Arm[] | null {
  if (!Array.isArray(value) || value.length > 16) return null;
  const arms: Arm[] = [];
  for (const item of value) {
    if (!isPlainObject(item)) return null;
    if (Object.keys(item).some((key) => !["experiment", "arm", "days", "kept"].includes(key))) return null;
    const { experiment, arm, days, kept } = item;
    if (typeof experiment !== "string" || !Object.hasOwn(ARMS, experiment)) return null;
    if (typeof arm !== "string" || !ARMS[experiment]!.has(arm)) return null;
    if (!isCount(days) || !isCount(kept) || (kept as number) > (days as number)) return null;
    arms.push({ experiment, arm, days: days as number, kept: kept as number });
  }
  return arms;
}

function isCount(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_ARM_DAYS;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(error: SummaryError, status: number): Response {
  return json({ ok: false, error }, status);
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}
