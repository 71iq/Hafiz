// WP-23 (engagement spec v4, 9.5): the opt-in summary a person sends from Your rhythm.
//
// The app sends one JSON object with the public key and no session. This function keeps only the
// fields 9.5 lists, each checked against a fixed shape: app version, locale, profile, lifecycle state,
// the metric figures (numbers, booleans and nulls under short keys, never text) and the study arms
// with their day counts, and from version 2 (GR2-04) the signals: per-template picks and opens by
// week back (w1 to w4, no dates), Home-card showings and taps, and link outcomes with a band for days
// kept together. Version 1, which apps from 1.0.22 send, stays accepted. Anything else, such as an account, device, time zone or free text, is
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
const TOP_LEVEL_V1 = new Set(["v", "app", "locale", "profile", "lifecycle", "metrics", "arms"]);
const TOP_LEVEL_V2 = new Set([...TOP_LEVEL_V1, "signals"]);
/** lib/engagement/summary-signals.ts HOME_CARD_IDS; a test keeps the two equal. */
const HOME_CARDS = new Set([
  "streak",
  "setup",
  "invite",
  "longTerm",
  "motivation",
  "timing",
  "hijri",
  "reliability",
  "welcomeBack",
  "elsewhere",
  "studyForm",
]);
const WEEK_PATTERN = /^w[1-4]$/;
const TOGETHER_BANDS = new Set([0, 1, 7, 30, 100]);
const LINK_COUNTS = ["cheersSent", "cheersReceived", "wavesSent", "wavesReceived"] as const;
const MAX_TEMPLATES = 400;
const VERSION_PATTERN = /^\d{1,3}\.\d{1,3}\.\d{1,4}$/;
const LIFECYCLE_PATTERN = /^LS-(?:[0-9]|10)$/;
const KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_TREE_DEPTH = 5;
const MAX_TREE_NODES = 4000;
const MAX_NUMBER = 10_000_000;
const ARMS: Readonly<Record<string, ReadonlySet<string>>> = {
  phase: new Set(["baseline", "v4"]),
  voice: new Set(["zayt", "plain"]),
  expressive: new Set(["on", "off"]),
  sounds: new Set(["on", "off"]),
  fade: new Set(["lead", "fallback"]),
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
  if (value.v !== 1 && value.v !== 2) return null;
  const topLevel = value.v === 1 ? TOP_LEVEL_V1 : TOP_LEVEL_V2;
  for (const key of Object.keys(value)) if (!topLevel.has(key)) return null;
  if (typeof value.app !== "string" || !VERSION_PATTERN.test(value.app)) return null;
  if (value.locale !== "en" && value.locale !== "ar") return null;
  if (value.profile !== "self" && value.profile !== "child" && value.profile !== "hafiz") return null;
  if (typeof value.lifecycle !== "string" || !LIFECYCLE_PATTERN.test(value.lifecycle)) return null;
  const metrics = parseTree(value.metrics, 1, { nodes: 0 });
  if (!metrics) return null;
  const arms = parseArms(value.arms);
  if (!arms) return null;
  const base = {
    app: value.app,
    locale: value.locale,
    profile: value.profile,
    lifecycle: value.lifecycle,
    metrics,
    arms,
  };
  if (value.v === 1) return { v: 1, ...base };
  const signals = parseSignals(value.signals);
  if (!signals) return null;
  return { v: 2, ...base, signals };
}

function isCountUpTo(value: unknown, max: number): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max;
}

/** Version 2's signals, each part with its fixed shape: counts only, week buckets only. */
function parseSignals(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 3 || !["templates", "homeCards", "links"].every((key) => keys.includes(key))) return null;
  const { templates, homeCards, links } = value;
  if (!isPlainObject(templates) || Object.keys(templates).length > MAX_TEMPLATES) return null;
  const outTemplates: Record<string, Record<string, { pick: number; open: number }>> = {};
  for (const [key, weeks] of Object.entries(templates)) {
    if (!KEY_PATTERN.test(key) || FORBIDDEN_KEYS.has(key) || !isPlainObject(weeks)) return null;
    const outWeeks: Record<string, { pick: number; open: number }> = {};
    for (const [week, entry] of Object.entries(weeks)) {
      if (!WEEK_PATTERN.test(week) || !isPlainObject(entry)) return null;
      if (Object.keys(entry).length !== 2 || !isCountUpTo(entry.pick, 10_000) || !isCountUpTo(entry.open, 10_000))
        return null;
      outWeeks[week] = { pick: entry.pick, open: entry.open };
    }
    outTemplates[key] = outWeeks;
  }
  if (!isPlainObject(homeCards)) return null;
  const outCards: Record<string, { shown: number; tapped: number }> = {};
  for (const [card, entry] of Object.entries(homeCards)) {
    if (!HOME_CARDS.has(card) || !isPlainObject(entry)) return null;
    if (Object.keys(entry).length !== 2 || !isCountUpTo(entry.shown, 31) || !isCountUpTo(entry.tapped, 10_000))
      return null;
    outCards[card] = { shown: entry.shown, tapped: entry.tapped };
  }
  if (!isPlainObject(links) || Object.keys(links).length !== LINK_COUNTS.length + 1) return null;
  const outLinks: Record<string, number | null> = {};
  for (const key of LINK_COUNTS) {
    if (!isCountUpTo(links[key], 10_000)) return null;
    outLinks[key] = links[key] as number;
  }
  const together = links.together;
  if (together !== null && !TOGETHER_BANDS.has(together as number)) return null;
  outLinks.together = together as number | null;
  return { templates: outTemplates, homeCards: outCards, links: outLinks };
}

/** Figures only: nested objects of numbers, booleans and nulls under short keys. No text, no arrays. */
function parseTree(value: unknown, depth: number, count: { nodes: number }): Tree | null {
  if (!isPlainObject(value) || depth > MAX_TREE_DEPTH) return null;
  const out: Tree = {};
  for (const [key, item] of Object.entries(value)) {
    count.nodes += 1;
    if (count.nodes > MAX_TREE_NODES || !KEY_PATTERN.test(key) || FORBIDDEN_KEYS.has(key)) return null;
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
