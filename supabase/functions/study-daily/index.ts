// WP-23 (engagement spec v4, 9.4): the study's data path, separate from the opt-in summary.
//
// - enroll: the participant typed an enrollment code and agreed to the consent screen. The device
//   sends a random 32-byte participant token it made and keeps until this succeeds; only its SHA-256
//   is stored, with the code's stratum, and the reply is a study number (the hash's first 8 hex
//   digits). A retry with the same token after a lost reply answers ok without using the code again.
//   Nothing ties the token to an account or a device.
// - post: one day's record for that participant: the day's figures and arm assignments, checked
//   against a fixed shape. Free text, names, reasons, accounts, devices and time zones are refused.
// - survey (GR2-04): one questionnaire wave (study day 0, 42 or 84): item answers on fixed scales,
//   rule answers as right or wrong, and mascot recall already coded on the device to a boolean. No
//   text. Sending a wave again replaces it.
// - leave: deletes the participant and, by cascade, every daily row and questionnaire.
//
// Records are versioned. A daily record of version 1 (no fade arm) and of version 2 (with the fade
// arm) are both accepted, so an app built before the fade arm keeps uploading.
//
// The app calls this with the public key and no session. Access logging is off for this route in
// Caddy and the gateway (deploy/hetzner/), and nothing here logs a request.

type Action = "enroll" | "post" | "survey" | "leave";
type StudyError = "bad_request" | "unknown_code" | "not_enrolled" | "busy" | "not_configured" | "upstream";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const RPC_TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 60_000;
/** The consent screen's version. A new field list needs a new version and a new consent. */
const CONSENT_VERSIONS = new Set([1]);
const CODE_PATTERN = /^[A-Z2-9]{8,12}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const VERSION_PATTERN = /^\d{1,3}\.\d{1,3}\.\d{1,4}$/;
const LIFECYCLE_PATTERN = /^LS-(?:[0-9]|10)$/;
/** lib/engagement/evening.ts EVENING_KINDS, the keys the app logs; a test keeps the two equal. */
const EVENING_KINDS = new Set([
  "firstWeek",
  "calm",
  "streakStake",
  "buddy",
  "milestone",
  "month",
  "graceStake",
  "gain",
]);
const KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const STATUSES = new Set([
  "same_day",
  "made_up",
  "earned_back",
  "grace",
  "excused",
  "paused",
  "rest",
  "missed",
  "open",
]);
const RECORD_KEYS = new Set([
  "v",
  "app",
  "locale",
  "profile",
  "lifecycle",
  "study_day",
  "arms",
  "own",
  "status",
  "evening",
  "day",
  "metrics",
]);
const ARM_KEYS_V1 = new Set(["phase", "switch_week", "voice", "expressive", "sounds"]);
const ARM_KEYS_V2 = new Set([...ARM_KEYS_V1, "fade"]);
const SURVEY_KEYS = [
  "v",
  "wave",
  "study_day",
  "app",
  "locale",
  "profile",
  "skipped",
  "srbai",
  "autonomy",
  "guilt",
  "rules",
  "recall",
] as const;
const OWN_KEYS = new Set(["calm_evenings", "zayt_talks", "zayt_sounds", "show_streak"]);
const MAX_TREE_DEPTH = 5;
const MAX_TREE_NODES = 4000;
const MAX_NUMBER = 10_000_000;
const KNOWN_ERRORS: Readonly<Record<string, number>> = {
  bad_request: 400,
  unknown_code: 404,
  not_enrolled: 404,
  busy: 503,
};

type Tree = { [key: string]: number | boolean | null | Tree };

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
  let input: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isPlainObject(parsed)) return fail("bad_request", 400);
    input = parsed;
  } catch {
    return fail("bad_request", 400);
  }

  const action = input.action as Action;
  let rpc: string;
  let args: Record<string, unknown>;
  let enrolling = false;
  let participantHash = "";
  switch (action) {
    case "enroll": {
      if (Object.keys(input).some((key) => !["action", "code", "consent", "token"].includes(key)))
        return fail("bad_request", 400);
      const code = typeof input.code === "string" ? input.code.toUpperCase().replace(/[\s-]/g, "") : "";
      if (!CODE_PATTERN.test(code) || !CONSENT_VERSIONS.has(input.consent as number)) return fail("bad_request", 400);
      if (typeof input.token !== "string" || !TOKEN_PATTERN.test(input.token)) return fail("bad_request", 400);
      enrolling = true;
      const [pHash, codeHash] = await Promise.all([sha256Hex(input.token), sha256Hex(code)]);
      participantHash = pHash;
      rpc = "study_enroll";
      args = { code_hash: codeHash, participant_hash: participantHash, consent_version: input.consent };
      break;
    }
    case "post": {
      if (Object.keys(input).some((key) => !["action", "token", "day", "record"].includes(key)))
        return fail("bad_request", 400);
      if (typeof input.token !== "string" || !TOKEN_PATTERN.test(input.token)) return fail("bad_request", 400);
      if (typeof input.day !== "string" || !DATE_PATTERN.test(input.day)) return fail("bad_request", 400);
      const record = parseRecord(input.record);
      if (!record) return fail("bad_request", 400);
      rpc = "study_post_day";
      args = { participant_hash: await sha256Hex(input.token), day: input.day, record };
      break;
    }
    case "survey": {
      if (Object.keys(input).some((key) => !["action", "token", "record"].includes(key)))
        return fail("bad_request", 400);
      if (typeof input.token !== "string" || !TOKEN_PATTERN.test(input.token)) return fail("bad_request", 400);
      const record = parseSurvey(input.record);
      if (!record) return fail("bad_request", 400);
      rpc = "study_post_survey";
      args = { participant_hash: await sha256Hex(input.token), wave: record.wave, answers: record };
      break;
    }
    case "leave": {
      if (Object.keys(input).some((key) => !["action", "token"].includes(key))) return fail("bad_request", 400);
      if (typeof input.token !== "string" || !TOKEN_PATTERN.test(input.token)) return fail("bad_request", 400);
      rpc = "study_leave";
      args = { participant_hash: await sha256Hex(input.token) };
      break;
    }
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
  // The study number is the start of the stored hash, so the researcher can match a participant's
  // questionnaires to their rows without the token ever leaving the device again.
  return json(enrolling ? { ok: true, number: participantHash.slice(0, 8).toUpperCase() } : { ok: true }, 200);
});

/** One day's record rebuilt from its checked fields, or null when anything is missing, extra or wrong. */
function parseRecord(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) return null;
  for (const key of Object.keys(value)) if (!RECORD_KEYS.has(key)) return null;
  if (value.v !== 1 && value.v !== 2) return null;
  const version = value.v;
  if (typeof value.app !== "string" || !VERSION_PATTERN.test(value.app)) return null;
  if (value.locale !== "en" && value.locale !== "ar") return null;
  if (value.profile !== "self" && value.profile !== "child" && value.profile !== "hafiz") return null;
  if (typeof value.lifecycle !== "string" || !LIFECYCLE_PATTERN.test(value.lifecycle)) return null;
  if (!Number.isInteger(value.study_day) || (value.study_day as number) < 0 || (value.study_day as number) > 90)
    return null;
  if (typeof value.status !== "string" || !STATUSES.has(value.status)) return null;
  if (value.evening !== null && (typeof value.evening !== "string" || !EVENING_KINDS.has(value.evening))) return null;
  const arms = parseArms(value.arms, version);
  const own = parseOwn(value.own);
  const day = parseTree(value.day, 1, { nodes: 0 });
  const metrics = parseTree(value.metrics, 1, { nodes: 0 });
  if (!arms || !own || !day || !metrics) return null;
  return {
    v: version,
    app: value.app,
    locale: value.locale,
    profile: value.profile,
    lifecycle: value.lifecycle,
    study_day: value.study_day,
    arms,
    own,
    status: value.status,
    evening: value.evening,
    day,
    metrics,
  };
}

function parseArms(value: unknown, version: 1 | 2): Record<string, unknown> | null {
  if (!isPlainObject(value)) return null;
  const keys = version === 1 ? ARM_KEYS_V1 : ARM_KEYS_V2;
  for (const key of Object.keys(value)) if (!keys.has(key)) return null;
  if (Object.keys(value).length !== keys.size) return null;
  const { phase, switch_week: week, voice, expressive, sounds, fade } = value;
  if (phase !== "baseline" && phase !== "v4") return null;
  if (week !== 2 && week !== 4 && week !== 6) return null;
  // The v4 factors exist only after the switch; before it every one is null.
  const v4 = phase === "v4";
  if (v4 ? voice !== "zayt" && voice !== "plain" : voice !== null) return null;
  if (v4 ? expressive !== "on" && expressive !== "off" : expressive !== null) return null;
  if (v4 ? sounds !== "on" && sounds !== "off" : sounds !== null) return null;
  if (version === 1) return { phase, switch_week: week, voice, expressive, sounds };
  if (v4 ? fade !== "lead" && fade !== "fallback" : fade !== null) return null;
  return { phase, switch_week: week, voice, expressive, sounds, fade };
}

/** One questionnaire wave rebuilt from its checked fields, or null when anything is missing, extra or wrong. */
function parseSurvey(value: unknown): (Record<string, unknown> & { wave: number }) | null {
  if (!isPlainObject(value)) return null;
  if (Object.keys(value).length !== SURVEY_KEYS.length) return null;
  for (const key of SURVEY_KEYS) if (!Object.hasOwn(value, key)) return null;
  if (value.v !== 1) return null;
  const wave = value.wave;
  if (wave !== 0 && wave !== 42 && wave !== 84) return null;
  // A form opens on its study day and stays open 14 days.
  const day = value.study_day;
  if (!Number.isInteger(day) || (day as number) < wave || (day as number) > wave + 13) return null;
  if (typeof value.app !== "string" || !VERSION_PATTERN.test(value.app)) return null;
  if (value.locale !== "en" && value.locale !== "ar") return null;
  if (value.profile !== "self" && value.profile !== "child" && value.profile !== "hafiz") return null;
  if (typeof value.skipped !== "boolean") return null;
  const scale = (items: unknown, length: number, max: number) =>
    Array.isArray(items) &&
    items.length === length &&
    items.every((item) => item === null || (Number.isInteger(item) && item >= 1 && item <= max));
  if (!scale(value.srbai, 4, 7) || !scale(value.autonomy, 6, 7) || !scale(value.guilt, 3, 5)) return null;
  const rules = value.rules;
  if (!Array.isArray(rules) || rules.length !== 3 || !rules.every((item) => item === null || typeof item === "boolean"))
    return null;
  // Recall is asked only at day 84, and arrives already coded to a boolean.
  if (value.recall !== null && (wave !== 84 || typeof value.recall !== "boolean")) return null;
  const lists = [value.srbai, value.autonomy, value.guilt, rules] as unknown[][];
  if (value.skipped && (value.recall !== null || lists.some((list) => list.some((item) => item !== null)))) return null;
  return {
    v: 1,
    wave,
    study_day: day,
    app: value.app,
    locale: value.locale,
    profile: value.profile,
    skipped: value.skipped,
    srbai: value.srbai,
    autonomy: value.autonomy,
    guilt: value.guilt,
    rules,
    recall: value.recall,
  };
}

function parseOwn(value: unknown): Record<string, boolean> | null {
  if (!isPlainObject(value)) return null;
  const out: Record<string, boolean> = {};
  for (const key of OWN_KEYS) {
    if (typeof value[key] !== "boolean") return null;
    out[key] = value[key] as boolean;
  }
  return Object.keys(value).length === OWN_KEYS.size ? out : null;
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

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(error: StudyError, status: number): Response {
  return json({ ok: false, error }, status);
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}
