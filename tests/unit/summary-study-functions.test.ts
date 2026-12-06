import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { EVENING_KINDS } from "@/lib/engagement/evening";
import { STUDY_CONSENT_VERSION, type StudyState } from "@/lib/engagement/experiments";
import { computeMetrics } from "@/lib/engagement/metrics";
import { studyRecord, summaryPayload } from "@/lib/engagement/report";
import { emptyAnswers, questionnaireRecord } from "@/lib/engagement/questionnaire";
import { HOME_CARD_IDS, type SummarySignals } from "@/lib/engagement/summary-signals";
import { deviceClock } from "@/lib/notifications/clock";

const yaml = require("js-yaml") as { load: (text: string) => unknown };

/**
 * WP-23 (engagement spec 9.4, 9.5): the summary and study-daily Edge Functions. Each keeps only the
 * fields the spec lists, refuses anything else instead of dropping it, and calls one service-role
 * function. The study's participant token reaches the database only as its SHA-256. The SQL side
 * (supabase/tests/summary_study.test.sql) checks that no client role reads the rows and that leaving
 * deletes them.
 */
type Handler = (request: Request) => Promise<Response>;
type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function startFunction(
  name: "summary" | "study-daily",
  answer: (rpc: string, body: Record<string, unknown>) => unknown,
) {
  const source = fs.readFileSync(path.join(process.cwd(), `supabase/functions/${name}/index.ts`), "utf8");
  const script = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  let handler: Handler | null = null;
  const sent: Sent[] = [];
  const settings: Record<string, string> = {
    SUPABASE_URL: "https://api.example.invalid",
    SUPABASE_SERVICE_ROLE_KEY: "synthetic-service-key",
  };
  const logged: unknown[] = [];
  const context = {
    Deno: { serve: (next: Handler) => void (handler = next), env: { get: (key: string) => settings[key] } },
    AbortSignal,
    crypto: crypto.webcrypto,
    TextEncoder,
    Uint8Array,
    String,
    Array,
    Object,
    Number,
    Math,
    JSON,
    Set,
    Response,
    btoa,
    console: {
      log: (...args: unknown[]) => logged.push(args),
      warn: (...args: unknown[]) => logged.push(args),
      error: (...args: unknown[]) => logged.push(args),
    },
    fetch: async (url: string, init: { headers: Record<string, string>; body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      sent.push({ url, headers: init.headers, body });
      const reply = answer(url.split("/rpc/")[1] ?? "", body);
      if (reply instanceof Response) return reply;
      return Response.json(reply);
    },
  };
  vm.runInNewContext(script, context);
  const call = async (body: unknown, method = "POST") => {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    const response = await handler!({ method, text: async () => text } as unknown as Request);
    return { status: response.status, body: response.status === 204 ? null : await response.json() };
  };
  return { call, sent, logged };
}

const sha256 = (value: string) => crypto.createHash("sha256").update(value, "utf8").digest("hex");
const TOKEN = "Q".repeat(43);
const NOW = new Date(2026, 11, 20, 10, 0, 0);
const STATE: StudyState = { token: TOKEN, enrolledOn: "2026-12-01", consent: 1, uploadedThrough: null };

function metrics() {
  return computeMetrics({
    now: NOW,
    clock: deviceClock,
    days: [
      { localDate: "2026-12-18", status: "done", fullMet: false },
      { localDate: "2026-12-19", status: "made_up", fullMet: false },
    ],
    setupDate: "2026-12-01",
    sessions: [{ startedAt: new Date(2026, 11, 18, 20, 0).toISOString(), localDate: "2026-12-18", minimumMet: true }],
    notifications: [],
    events: [],
    sleepMinutes: 23 * 60,
  });
}

const SIGNALS: SummarySignals = {
  templates: {
    notifTWirdZ1: { w1: { pick: 6, open: 2 }, w3: { pick: 23, open: 0 } },
    "se.done": { w2: { pick: 3, open: 0 } },
  },
  homeCards: { streak: { shown: 26, tapped: 4 }, timing: { shown: 1, tapped: 1 } },
  links: { cheersSent: 2, cheersReceived: 5, wavesSent: 1, wavesReceived: 0, together: 7 },
};

function summary() {
  return summaryPayload({
    version: "1.0.25",
    locale: "ar",
    profile: "self",
    lifecycle: "LS-3",
    metrics: metrics(),
    arms: [{ experiment: "phase", arm: "baseline", days: 14, kept: 9 }],
    signals: SIGNALS,
  });
}

/** What an app from 1.0.22 sends: version 1, no signals, no fade arm. */
function summaryV1() {
  const { signals: _signals, ...rest } = summary();
  return { ...rest, v: 1 };
}

function record(date = "2026-12-19", evening = "gain") {
  return studyRecord({
    state: STATE,
    date,
    version: "1.0.25",
    locale: "en",
    profile: "child",
    lifecycle: "LS-2",
    own: { calmEvenings: false, zaytTalks: true, zaytSounds: true },
    showStreak: true,
    status: "made_up",
    evening,
    day: { m05: { delivered: 1, started: 1, minimum: 0 } },
    metrics: metrics(),
  })!;
}

describe("summary function (9.5)", () => {
  it("accepts the summary the app builds and stores it through one service-role call", async () => {
    const fn = startFunction("summary", () => ({ ok: true }));
    const payload = summary();

    const reply = await fn.call(payload);

    expect(reply).toEqual({ status: 200, body: { ok: true } });
    expect(fn.sent).toHaveLength(1);
    expect(fn.sent[0].url).toBe("https://api.example.invalid/rest/v1/rpc/summary_submit");
    expect(fn.sent[0].headers.Authorization).toBe("Bearer synthetic-service-key");
    expect(fn.sent[0].body).toEqual({ report: JSON.parse(JSON.stringify(payload)) });
    expect(fn.logged).toEqual([]);
  });

  it.each([
    ["an account ID", { user_id: "00000000-0000-4000-8000-000000000001" }],
    ["a device ID", { device: "abc" }],
    ["a time zone", { tz: "Asia/Riyadh" }],
    ["the install salt", { salt: "salt_123" }],
  ])("refuses a summary that carries %s at the top level", async (_label, extra) => {
    const fn = startFunction("summary", () => ({ ok: true }));
    const reply = await fn.call({ ...summary(), ...extra });
    expect(reply).toEqual({ status: 400, body: { ok: false, error: "bad_request" } });
    expect(fn.sent).toEqual([]);
  });

  it("refuses text inside the figures, an unknown arm, and a bad version", async () => {
    const fn = startFunction("summary", () => ({ ok: true }));
    const base = summary();
    const withText = { ...base, metrics: { ...base.metrics, m01: { count: 1, of: 2, note: "my reason" } } };
    const withArray = { ...base, metrics: { ...base.metrics, m10: [1, 2] } };
    const badKey = { ...base, metrics: { "user@example.com": 1 } };
    const badArm = { ...base, arms: [{ experiment: "voice", arm: "loud", days: 1, kept: 0 }] };
    const keptOverDays = { ...base, arms: [{ experiment: "voice", arm: "zayt", days: 1, kept: 2 }] };
    const badVersion = { ...base, app: "1.0.25 (Pixel 8)" };
    for (const body of [withText, withArray, badKey, badArm, keptOverDays, badVersion]) {
      expect((await fn.call(body)).status).toBe(400);
    }
    expect((await fn.call("not json")).status).toBe(400);
    expect((await fn.call({ big: "x".repeat(70_000) })).status).toBe(413);
    expect(fn.sent).toEqual([]);
  });

  it("keeps accepting a version 1 summary from 1.0.22 and later, unchanged", async () => {
    const fn = startFunction("summary", () => ({ ok: true }));
    const old = summaryV1();
    expect(await fn.call(old)).toEqual({ status: 200, body: { ok: true } });
    expect(fn.sent[0].body).toEqual({ report: JSON.parse(JSON.stringify(old)) });
    // Version 1 never carries signals, and version 2 always does.
    expect((await fn.call({ ...old, signals: summary().signals })).status).toBe(400);
    const { signals: _signals, ...noSignals } = summary();
    expect((await fn.call(noSignals)).status).toBe(400);
    expect((await fn.call({ ...summary(), v: 3 })).status).toBe(400);
  });

  it("stores version 2's signals: template counts by week, Home cards, link outcomes and the together band", async () => {
    const fn = startFunction("summary", () => ({ ok: true }));
    const payload = summary();
    // Counts above 20 are rounded to the nearest 5, as every summary count is; the band is not.
    expect(payload.signals).toEqual({
      templates: {
        notifTWirdZ1: { w1: { pick: 6, open: 2 }, w3: { pick: 25, open: 0 } },
        "se.done": { w2: { pick: 3, open: 0 } },
      },
      homeCards: { streak: { shown: 25, tapped: 4 }, timing: { shown: 1, tapped: 1 } },
      links: { cheersSent: 2, cheersReceived: 5, wavesSent: 1, wavesReceived: 0, together: 7 },
    });
    expect(await fn.call(payload)).toEqual({ status: 200, body: { ok: true } });
    expect(fn.sent[0].body).toEqual({ report: JSON.parse(JSON.stringify(payload)) });
    // The function keeps its own copy of the Home card list; it must name the same cards.
    const source = fs.readFileSync(path.join(process.cwd(), "supabase/functions/summary/index.ts"), "utf8");
    const listed = /const HOME_CARDS = new Set\(\[([^\]]*)\]\)/.exec(source)![1].match(/"[^"]+"/g)!;
    expect(listed.map((entry) => JSON.parse(entry))).toEqual([...HOME_CARD_IDS]);
  });

  it("refuses signals with a date, text, an unknown card, an extra field or a band that is not one of the five", async () => {
    const fn = startFunction("summary", () => ({ ok: true }));
    const base = summary();
    const signals = base.signals as unknown as SummarySignals;
    const bad = [
      { ...signals, templates: { notifTWirdZ1: { "2026-12-14": { pick: 1, open: 0 } } } },
      { ...signals, templates: { notifTWirdZ1: { w5: { pick: 1, open: 0 } } } },
      { ...signals, templates: { "Assalamu alaikum, Amina": { w1: { pick: 1, open: 0 } } } },
      { ...signals, templates: { notifTWirdZ1: { w1: { pick: 1, open: 0, text: 1 } } } },
      { ...signals, templates: { notifTWirdZ1: { w1: { pick: 1.5, open: 0 } } } },
      { ...signals, homeCards: { promo: { shown: 1, tapped: 0 } } },
      { ...signals, links: { ...signals.links, together: 12 } },
      { ...signals, links: { ...signals.links, buddy: 1 } },
      { ...signals, extra: {} },
    ];
    for (const next of bad) expect((await fn.call({ ...base, signals: next })).status).toBe(400);
    expect(fn.sent).toEqual([]);
  });

  it("answers busy when the daily cap is reached, and upstream on any other failure", async () => {
    expect((await startFunction("summary", () => ({ ok: false, error: "busy" })).call(summary())).body).toEqual({
      ok: false,
      error: "busy",
    });
    const broken = startFunction("summary", () => new Response("no", { status: 500 }));
    expect(await broken.call(summary())).toEqual({ status: 502, body: { ok: false, error: "upstream" } });
  });
});

describe("study-daily function (9.4)", () => {
  it("enrolls the device's token under its hash with the code's hash, and returns only the study number", async () => {
    const fn = startFunction("study-daily", () => ({ ok: true }));

    const reply = await fn.call({
      action: "enroll",
      code: "ab3k-7mqx-p2",
      consent: STUDY_CONSENT_VERSION,
      token: TOKEN,
    });

    expect(reply).toEqual({ status: 200, body: { ok: true, number: sha256(TOKEN).slice(0, 8).toUpperCase() } });
    expect(fn.sent[0].url).toBe("https://api.example.invalid/rest/v1/rpc/study_enroll");
    expect(fn.sent[0].body).toEqual({
      code_hash: sha256("AB3K7MQXP2"),
      participant_hash: sha256(TOKEN),
      consent_version: 1,
    });
    expect(JSON.stringify(fn.sent)).not.toContain(TOKEN);
  });

  it("sends a retry with the same token as the same participant, so the server can answer it without a second use", async () => {
    const fn = startFunction("study-daily", () => ({ ok: true }));
    const enroll = { action: "enroll", code: "AB3K7MQX", consent: 1, token: TOKEN };
    const first = await fn.call(enroll);
    const retry = await fn.call(enroll);
    expect(retry).toEqual(first);
    expect(fn.sent[1].body).toEqual(fn.sent[0].body);
  });

  it("refuses an enrollment without a known consent version, without a valid token, or with extra fields", async () => {
    const fn = startFunction("study-daily", () => ({ ok: true }));
    expect((await fn.call({ action: "enroll", code: "AB3K7MQX", consent: 2, token: TOKEN })).status).toBe(400);
    expect(
      (await fn.call({ action: "enroll", code: "AB3K7MQX", consent: 1, token: TOKEN, email: "a@b.c" })).status,
    ).toBe(400);
    expect((await fn.call({ action: "enroll", code: "short", consent: 1, token: TOKEN })).status).toBe(400);
    expect((await fn.call({ action: "enroll", code: "AB3K7MQX", consent: 1 })).status).toBe(400);
    expect((await fn.call({ action: "enroll", code: "AB3K7MQX", consent: 1, token: "short" })).status).toBe(400);
    expect(fn.sent).toEqual([]);
  });

  it("maps an unknown code to unknown_code", async () => {
    const fn = startFunction("study-daily", () => ({ ok: false, error: "unknown_code" }));
    expect(await fn.call({ action: "enroll", code: "AB3K7MQX", consent: 1, token: TOKEN })).toEqual({
      status: 404,
      body: { ok: false, error: "unknown_code" },
    });
  });

  it("posts the record the app builds under the token's hash", async () => {
    const fn = startFunction("study-daily", () => ({ ok: true }));
    const day = record();

    const reply = await fn.call({ action: "post", token: TOKEN, day: "2026-12-19", record: day });

    expect(reply).toEqual({ status: 200, body: { ok: true } });
    expect(fn.sent[0].url).toBe("https://api.example.invalid/rest/v1/rpc/study_post_day");
    expect(fn.sent[0].body).toEqual({
      participant_hash: sha256(TOKEN),
      day: "2026-12-19",
      record: JSON.parse(JSON.stringify(day)),
    });
    expect(JSON.stringify(fn.sent)).not.toContain(TOKEN);
  });

  it("keeps every evening kind the planner logs, camelCase ones included, and the function accepts each", async () => {
    const fn = startFunction("study-daily", () => ({ ok: true }));
    for (const kind of EVENING_KINDS) {
      const day = record("2026-12-19", kind);
      expect(day.evening).toBe(kind);
      expect((await fn.call({ action: "post", token: TOKEN, day: "2026-12-19", record: day })).status).toBe(200);
    }
    expect(fn.sent.map((sent) => (sent.body.record as { evening: string }).evening)).toEqual([...EVENING_KINDS]);
    expect(record("2026-12-19", "Gain Evening").evening).toBeNull();
    expect(record("2026-12-19", "unknown_kind").evening).toBeNull();
    // The function keeps its own copy of the list; it must name the same kinds.
    const source = fs.readFileSync(path.join(process.cwd(), "supabase/functions/study-daily/index.ts"), "utf8");
    const listed = /const EVENING_KINDS = new Set\(\[([^\]]*)\]\)/.exec(source)![1].match(/"[^"]+"/g)!;
    expect(listed.map((entry) => JSON.parse(entry))).toEqual([...EVENING_KINDS]);
  });

  it("refuses a record with an identifier, text, or v4 arms before the switch", async () => {
    const fn = startFunction("study-daily", () => ({ ok: true }));
    const day = record();
    const bad = [
      { ...day, user_id: "u1" },
      { ...day, tz: "Europe/London" },
      { ...day, evening: "Gain Evening" },
      { ...day, evening: "streak_stake" },
      { ...day, status: "felt bad" },
      { ...day, own: { ...day.own, listener: true } },
      { ...day, arms: { ...day.arms, phase: "baseline", voice: "zayt" } },
      { ...day, day: { note: "text" } },
    ];
    for (const body of bad) {
      expect((await fn.call({ action: "post", token: TOKEN, day: "2026-12-19", record: body })).status).toBe(400);
    }
    expect((await fn.call({ action: "post", token: "short", day: "2026-12-19", record: day })).status).toBe(400);
    expect(fn.sent).toEqual([]);
  });

  it("keeps accepting a version 1 record without the fade arm, and needs the fade arm in version 2", async () => {
    const fn = startFunction("study-daily", () => ({ ok: true }));
    const day = record();
    expect(day.v).toBe(2);
    expect(day.arms).toHaveProperty("fade");
    const { fade: _fade, ...oldArms } = day.arms;
    const old = { ...day, v: 1, arms: oldArms };
    expect((await fn.call({ action: "post", token: TOKEN, day: "2026-12-19", record: old })).status).toBe(200);
    expect(fn.sent[0].body.record).toEqual(JSON.parse(JSON.stringify(old)));
    // Version 1 with a fade key, version 2 without one, and a v4 fade before the switch are refused.
    const bad = [
      { ...old, arms: day.arms },
      { ...day, arms: oldArms },
      { ...day, arms: { ...day.arms, phase: "baseline", voice: null, expressive: null, sounds: null, fade: "lead" } },
      { ...day, arms: { ...day.arms, fade: "sometimes" } },
    ];
    for (const body of bad) {
      expect((await fn.call({ action: "post", token: TOKEN, day: "2026-12-19", record: body })).status).toBe(400);
    }
    expect(fn.sent).toHaveLength(1);
  });

  it("posts a questionnaire wave under the token's hash, with recall only as a boolean at day 84", async () => {
    const fn = startFunction("study-daily", () => ({ ok: true }));
    const answers = {
      ...emptyAnswers(),
      srbai: [5, 6, null, 4],
      guilt: [1, 2, 1],
      rules: [true, false, null],
      recall: true,
    };
    const form = questionnaireRecord({
      wave: 84,
      studyDay: 86,
      version: "1.0.25",
      locale: "ar",
      profile: "self",
      answers,
    });

    expect(await fn.call({ action: "survey", token: TOKEN, record: form })).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(fn.sent[0].url).toBe("https://api.example.invalid/rest/v1/rpc/study_post_survey");
    expect(fn.sent[0].body).toEqual({
      participant_hash: sha256(TOKEN),
      wave: 84,
      answers: JSON.parse(JSON.stringify(form)),
    });
    expect(JSON.stringify(fn.sent)).not.toContain(TOKEN);

    const skipped = questionnaireRecord({
      wave: 0,
      studyDay: 0,
      version: "1.0.25",
      locale: "en",
      profile: "child",
      answers: null,
    });
    expect((await fn.call({ action: "survey", token: TOKEN, record: skipped })).status).toBe(200);
  });

  it("refuses a questionnaire with text, an answer off its scale, recall before day 84 or a late study day", async () => {
    const fn = startFunction("study-daily", () => ({ ok: true }));
    const form = questionnaireRecord({
      wave: 42,
      studyDay: 43,
      version: "1.0.25",
      locale: "en",
      profile: "self",
      answers: emptyAnswers(),
    });
    const bad = [
      { ...form, recall: "Zayt" },
      { ...form, recall: true },
      { ...form, srbai: [8, null, null, null] },
      { ...form, guilt: [6, null, null] },
      { ...form, autonomy: [1, 2, 3] },
      { ...form, rules: ["a", null, null] },
      { ...form, wave: 7 },
      { ...form, study_day: 60 },
      { ...form, note: "felt tired" },
      { ...form, skipped: true, srbai: [3, null, null, null] },
    ];
    for (const body of bad) expect((await fn.call({ action: "survey", token: TOKEN, record: body })).status).toBe(400);
    expect((await fn.call({ action: "survey", token: TOKEN, record: form, extra: 1 })).status).toBe(400);
    expect(fn.sent).toEqual([]);
  });

  it("leaves with the token's hash and passes not_enrolled through", async () => {
    const fn = startFunction("study-daily", () => ({ ok: true }));
    expect(await fn.call({ action: "leave", token: TOKEN })).toEqual({ status: 200, body: { ok: true } });
    expect(fn.sent[0]).toMatchObject({
      url: "https://api.example.invalid/rest/v1/rpc/study_leave",
      body: { participant_hash: sha256(TOKEN) },
    });
    const gone = startFunction("study-daily", () => ({ ok: false, error: "not_enrolled" }));
    expect((await gone.call({ action: "post", token: TOKEN, day: "2026-12-19", record: record() })).body).toEqual({
      ok: false,
      error: "not_enrolled",
    });
  });
});

describe("routes and access logging (9.5: access logging for these routes is off)", () => {
  const caddyfile = fs.readFileSync(path.join(process.cwd(), "deploy/hetzner/Caddyfile"), "utf8");
  const lines = caddyfile.split("\n").map((line) => line.trim());
  const pathsOf = (prefix: string) => (lines.find((line) => line.startsWith(prefix)) ?? "").split(/\s+/).slice(2);

  it("routes both functions with the client API and skips them in Caddy's access log", () => {
    expect(pathsOf("@client_api path ")).toEqual(
      expect.arrayContaining(["/functions/v1/summary", "/functions/v1/study-daily"]),
    );
    expect(pathsOf("@private_reports path ")).toEqual([
      "/functions/v1/summary",
      "/functions/v1/summary/*",
      "/functions/v1/study-daily",
      "/functions/v1/study-daily/*",
    ]);
    expect(lines).toContain("log_skip @private_reports");
  });

  it("filters both routes out of the gateway's access log and logs every other path", () => {
    const template = yaml.load(
      fs.readFileSync(path.join(process.cwd(), "deploy/hetzner/envoy-lds.template.yaml"), "utf8"),
    ) as { resources: { filter_chains: { filters: { typed_config: { access_log: unknown[] } }[] }[] }[] };
    const logs = template.resources[0].filter_chains[0].filters[0].typed_config.access_log as {
      filter: { and_filter: { filters: { header_filter: { header: Record<string, unknown> } }[] } };
    }[];
    expect(logs).toHaveLength(1);
    const headers = logs[0].filter.and_filter.filters.map((entry) => entry.header_filter.header);
    expect(headers.map((header) => header.name)).toEqual(["x-envoy-original-path", ":path"]);
    // Envoy logs a request only when every header filter matches; each is inverted, so a request is
    // logged only when neither its original nor its current path is one of the two routes.
    const logged = (original: string, current: string) =>
      headers.every((header) => {
        const value = header.name === ":path" ? current : original;
        const regex = (header.string_match as { safe_regex: { regex: string } }).safe_regex.regex;
        const matches = new RegExp(`^(?:${regex})$`).test(value);
        return header.invert_match === true && header.treat_missing_header_as_empty === true ? !matches : matches;
      });
    expect(logged("/functions/v1/summary", "/summary")).toBe(false);
    expect(logged("/functions/v1/study-daily", "/study-daily")).toBe(false);
    expect(logged("/functions/v1/study-daily?x=1", "/study-daily?x=1")).toBe(false);
    expect(logged("", "/functions/v1/summary")).toBe(false);
    expect(logged("/functions/v1/qf-content", "/qf-content")).toBe(true);
    expect(logged("/functions/v1/summaryx", "/summaryx")).toBe(true);
    expect(logged("", "/rest/v1/profiles")).toBe(true);
  });

  it("mounts the filtered template over the upstream one in the private compose file", () => {
    const compose = fs.readFileSync(path.join(process.cwd(), "deploy/hetzner/docker-compose.private.yml"), "utf8");
    const gateway = compose.slice(compose.indexOf("  api-gw:"), compose.indexOf("\n  db:"));
    expect(gateway).toContain(
      "    volumes:\n      - /etc/hafiz/envoy-lds.template.yaml:/etc/envoy/lds.template.yaml:ro\n",
    );
  });
});
