/**
 * @jest-environment node
 */
import crypto from "node:crypto";
import { computeMetrics } from "@/lib/engagement/metrics";
import { studyRecord, summaryPayload } from "@/lib/engagement/report";
import { emptyAnswers, questionnaireRecord } from "@/lib/engagement/questionnaire";
import { deviceClock } from "@/lib/notifications/clock";

/**
 * GR1-04: the six Edge Functions (link-redeem, link-days, study-daily, summary, web-push,
 * web-push-subscribe) against real SQL. PGlite holds the schema migrated as
 * run-learning-consistency.sh migrates it, and a PostgREST-shaped shim (scripts/sql/postgrest-shim.js)
 * calls each RPC as the role the bearer token names. The fetch mocks in link-functions,
 * summary-study-functions and web-push-functions check each function's own checks; this suite checks
 * that what they send is what the database accepts, and what the database answers is what they
 * expect. A fake push service stands in for the browser push services.
 */
const { startPGliteWorker } = require("../../scripts/sql/pglite-worker.js");
const { createShim } = require("../../scripts/sql/postgrest-shim.js");

jest.setTimeout(120_000);

type Db = {
  migrate: (options: { runTests: boolean }) => Promise<void>;
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  exec: (sql: string) => Promise<unknown>;
  close: () => Promise<void>;
};
type Shim = {
  fetch: (url: string, init?: Record<string, unknown>) => Promise<Response>;
  log: { caller: string; path: string; status?: number; rpc?: string; role?: string }[];
  createUser: (user: { id: string; email: string; username: string; displayName: string }) => Promise<{
    access_token: string;
  }>;
  anonKey: string;
  serviceKey: string;
};

const subtle = globalThis.crypto.subtle;
const sha256 = (value: string) => crypto.createHash("sha256").update(value, "utf8").digest("hex");
const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const API = "https://api.example.invalid";
const SERVER_KEY = crypto.randomBytes(32).toString("hex");
const uid = (n: number) => `00000000-0000-4000-8404-${String(n).padStart(12, "0")}`;
const today = () => new Date().toISOString().slice(0, 10);
const dayOffset = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

type PushSend = { endpoint: string; ttl: string | null; authorization: string; body: Uint8Array };

let db: Db;
let shim: Shim;
const pushSends: PushSend[] = [];
const goneEndpoints = new Set<string>();
let browser: Awaited<ReturnType<typeof browserKeys>>;
let sessions: Record<"a" | "b" | "t" | "p", string>;

async function browserKeys() {
  const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const raw = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const auth = new Uint8Array(crypto.randomBytes(16));
  return { pair, raw, auth, p256dh: b64url(raw), authKey: b64url(auth) };
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number) {
  const key = await subtle.importKey("raw", ikm as BufferSource, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: info as BufferSource },
      key,
      length * 8,
    ),
  );
}

/** What the browser reads from one push (RFC 8291), so each send is checked by its content. */
async function readPush(body: Uint8Array): Promise<{ title: string; body: string; tag: string }> {
  const salt = body.slice(0, 16);
  const idLength = body[20]!;
  const senderPublic = body.slice(21, 21 + idLength);
  const senderKey = await subtle.importKey("raw", senderPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(
    await subtle.deriveBits({ name: "ECDH", public: senderKey }, browser.pair.privateKey, 256),
  );
  const enc = new TextEncoder();
  const ikm = await hkdf(
    browser.auth,
    shared,
    new Uint8Array([...enc.encode("WebPush: info\0"), ...browser.raw, ...senderPublic]),
    32,
  );
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const padded = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, body.slice(21 + idLength)));
  return JSON.parse(new TextDecoder().decode(padded.slice(0, -1)));
}

async function vapidKeys() {
  const pair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await subtle.exportKey("jwk", pair.privateKey);
  const raw = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  return { publicKey: b64url(raw), privateKey: jwk.d! };
}

/** Calls an Edge Function through the shim's gateway, as the app or the server timer would. */
async function callFunction(name: string, body: unknown, headers: Record<string, string> = {}) {
  const response = await shim.fetch(`${API}/functions/v1/${name}`, {
    method: "POST",
    headers: {
      apikey: shim.anonKey,
      authorization: `Bearer ${shim.anonKey}`,
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: response.status === 204 ? null : await response.json() };
}

/** Calls an account RPC with a user's session, as supabase-js would. */
async function rpcAs(token: string, fn: string, args: Record<string, unknown>) {
  const response = await shim.fetch(`${API}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: shim.anonKey, authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  return { status: response.status, body: response.status === 204 ? null : await response.json() };
}

const pushPlan = async () =>
  (await db.query("SELECT count(*)::int AS n FROM public.web_push_plan WHERE user_id = $1", [uid(1)])).rows[0]!.n;

beforeAll(async () => {
  db = await startPGliteWorker();
  await db.migrate({ runTests: false });
  await db.exec("UPDATE private.feature_flags SET enabled = true WHERE name = 'links_enabled'");
  const vapid = await vapidKeys();
  browser = await browserKeys();
  shim = createShim(db, {
    baseUrl: API,
    functionEnv: {
      WEB_PUSH_SERVER_KEY: SERVER_KEY,
      VAPID_PUBLIC_KEY: vapid.publicKey,
      VAPID_PRIVATE_KEY: vapid.privateKey,
      VAPID_SUBJECT: "mailto:qa@example.invalid",
    },
    pushService: async (url: string, init: { headers: Record<string, string>; body: Uint8Array }) => {
      if (goneEndpoints.has(url)) return new Response(null, { status: 410 });
      pushSends.push({
        endpoint: url,
        ttl: init.headers.TTL ?? null,
        authorization: init.headers.Authorization,
        body: init.body,
      });
      return new Response(null, { status: 201 });
    },
  });
  const make = (n: number, name: string) =>
    shim.createUser({ id: uid(n), email: `gr104-${n}@example.invalid`, username: `gr104_${name}`, displayName: name });
  sessions = {
    a: (await make(1, "Amina")).access_token,
    b: (await make(2, "Bilal")).access_token,
    t: (await make(3, "Teacher")).access_token,
    p: (await make(4, "Parent")).access_token,
  };
});

afterAll(async () => {
  await db?.close();
});

describe("links over real SQL", () => {
  it("links two buddies and shows kept today and days kept together to both", async () => {
    const invite = await rpcAs(sessions.a, "link_invite", { want: "buddy" });
    expect(invite.body).toMatchObject({ ok: true, code: expect.stringMatching(/^[A-Z2-9]{6}$/) });
    const joined = await rpcAs(sessions.b, "link_join", { code_text: invite.body.code });
    expect(joined.body).toMatchObject({ ok: true });

    // Both kept the last three days (final) and today (not yet final).
    const rows = [-3, -2, -1].map((o) => ({ local_date: dayOffset(o), state: "kept", final: true, recited: false }));
    rows.push({ local_date: today(), state: "kept", final: false, recited: false });
    for (const token of [sessions.a, sessions.b]) {
      expect((await rpcAs(token, "link_post_days", { day_rows: rows, tz: "UTC" })).body).toMatchObject({ ok: true });
    }
    const viewA = (await rpcAs(sessions.a, "link_view", {})).body;
    const link = viewA.links.find((l: { kind: string }) => l.kind === "buddy");
    expect(link).toMatchObject({ role: "buddy", name: "Bilal", other_kept_today: true });
    // The link was made today, so only today's row is inside its window; the figure counts final
    // dates only, and today is not final yet.
    expect(link.together).toEqual({ days: 0, through: null, on_hold: false });
  });

  it("counts days kept together once both sides finalize the dates since the link was made", async () => {
    // Back-date the link so the earlier rows fall inside its window, as a link made 4 days ago.
    await db.exec("UPDATE public.links SET created_at = now() - interval '4 days' WHERE kind = 'buddy'");
    const rows = [-3, -2, -1].map((o) => ({ local_date: dayOffset(o), state: "kept", final: true, recited: false }));
    for (const token of [sessions.a, sessions.b]) await rpcAs(token, "link_post_days", { day_rows: rows, tz: "UTC" });
    const link = (await rpcAs(sessions.b, "link_view", {})).body.links[0];
    expect(link.together).toEqual({ days: 3, through: dayOffset(-1), on_hold: false });
  });

  it("delivers a wave to the other side only, and refuses a second cheer the same day", async () => {
    const link = (await rpcAs(sessions.b, "link_view", {})).body.links[0];
    const sent = await rpcAs(sessions.b, "link_send_cheer", {
      target_link: link.id,
      cheer_kind: "wave",
      cheer_date: today(),
    });
    expect(sent.body).toMatchObject({ ok: true });
    const again = await rpcAs(sessions.b, "link_send_cheer", {
      target_link: link.id,
      cheer_kind: "wave",
      cheer_date: today(),
    });
    expect(again.body.ok).toBe(false);
    const forA = (await rpcAs(sessions.a, "link_view", {})).body.links[0];
    expect(forA.cheers_in).toEqual([expect.objectContaining({ kind: "wave", local_date: today() })]);
    expect((await rpcAs(sessions.b, "link_view", {})).body.links[0].cheers_in).toEqual([]);
  });

  it("shows the teacher 'Recited to you today' only after the learner marks it", async () => {
    const invite = await rpcAs(sessions.a, "link_invite", { want: "teacher" });
    expect((await rpcAs(sessions.t, "link_join", { code_text: invite.body.code })).body).toMatchObject({ ok: true });
    const teacherLink = () =>
      rpcAs(sessions.t, "link_view", {}).then((r) => r.body.links.find((l: { role: string }) => l.role === "teacher"));
    expect((await teacherLink()).recited_today).toBe(false);
    await rpcAs(sessions.a, "link_post_days", {
      day_rows: [{ local_date: today(), state: "kept", final: false, recited: true }],
      tz: "UTC",
    });
    expect(await teacherLink()).toMatchObject({ name: "Amina", recited_today: true, other_kept_today: true });
  });

  it("a stranger's session cannot read or post to someone else's link", async () => {
    const stranger = await shim.createUser({
      id: uid(9),
      email: "gr104-9@example.invalid",
      username: "gr104_x",
      displayName: "X",
    });
    expect((await rpcAs(stranger.access_token, "link_view", {})).body.links).toEqual([]);
    const denied = await shim.fetch(`${API}/rest/v1/links?select=*`, {
      headers: { apikey: shim.anonKey, authorization: `Bearer ${stranger.access_token}` },
    });
    expect(denied.status).toBe(403);
    const tampered = sessions.a.slice(0, -2) + (sessions.a.endsWith("AA") ? "BB" : "AA");
    expect((await rpcAs(tampered, "link_view", {})).status).toBe(401);
  });
});

describe("link-redeem and link-days on a child device", () => {
  let token: string;
  let linkId: string;

  it("redeems a parent's code with the public key and holds only the token's hash", async () => {
    const invite = await rpcAs(sessions.p, "link_invite", { want: "child_parent" });
    expect(invite.body.code).toMatch(/^[A-Z2-9]{8}$/);
    const typed = `${invite.body.code.slice(0, 4).toLowerCase()}-${invite.body.code.slice(4)}`;
    const redeemed = await callFunction("link-redeem", { code: typed });
    expect(redeemed.status).toBe(200);
    token = redeemed.body.token;
    linkId = redeemed.body.link_id;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await db.query("SELECT child_token_hash, b_user FROM public.links WHERE id = $1", [linkId]);
    expect(stored.rows[0]).toEqual({ child_token_hash: sha256(token), b_user: null });
    expect(JSON.stringify((await db.query("SELECT * FROM public.links")).rows)).not.toContain(token);
    // The code works once.
    expect((await callFunction("link-redeem", { code: invite.body.code })).body).toEqual({
      ok: false,
      error: "invalid_code",
    });
  });

  it("hides the child's streak from the parent until the child's Show my streak sends it", async () => {
    const days = [{ local_date: today(), state: "kept", final: false, recited: false }];
    const parentLink = () =>
      rpcAs(sessions.p, "link_view", {}).then((r) => r.body.links.find((l: { id: string }) => l.id === linkId));

    // Show my streak off: the device sends streak null.
    expect(
      (await callFunction("link-days", { action: "post", token, days, tz: "UTC", streak: null })).body,
    ).toMatchObject({ ok: true });
    expect(await parentLink()).toMatchObject({
      role: "parent",
      child: true,
      other_streak: null,
      other_kept_today: true,
    });

    expect(
      (await callFunction("link-days", { action: "post", token, days, tz: "UTC", streak: 12 })).body,
    ).toMatchObject({ ok: true });
    expect((await parentLink()).other_streak).toBe(12);

    // Turned off again: null clears what the parent sees.
    await callFunction("link-days", { action: "post", token, days, tz: "UTC", streak: null });
    expect((await parentLink()).other_streak).toBeNull();
  });

  it("pulls the parent's cheer, refuses an unknown token, and leaves the link", async () => {
    expect(
      (await rpcAs(sessions.p, "link_send_cheer", { target_link: linkId, cheer_kind: "cheer", cheer_date: today() }))
        .body,
    ).toMatchObject({ ok: true });
    const pulled = await callFunction("link-days", { action: "pull", token });
    expect(pulled.status).toBe(200);
    expect(JSON.stringify(pulled.body)).toContain('"kind":"cheer"');
    // A parent may only send a cheer; a wave is a buddy's.
    expect(
      (
        await rpcAs(sessions.p, "link_send_cheer", {
          target_link: linkId,
          cheer_kind: "wave",
          cheer_date: dayOffset(-1),
        })
      ).body,
    ).toEqual({ ok: false, error: "not_allowed" });
    expect(await callFunction("link-days", { action: "pull", token: "Z".repeat(43) })).toEqual({
      status: 404,
      body: { ok: false, error: "unknown_device" },
    });
    expect((await callFunction("link-days", { action: "leave", token, link_id: linkId })).body).toMatchObject({
      ok: true,
    });
    expect(
      (await db.query("SELECT ended_at IS NOT NULL AS ended FROM public.links WHERE id = $1", [linkId])).rows[0],
    ).toEqual({
      ended: true,
    });
  });

  it("answers disabled while links_enabled is off", async () => {
    await db.exec("UPDATE private.feature_flags SET enabled = false WHERE name = 'links_enabled'");
    try {
      expect(await callFunction("link-redeem", { code: "K7Q2MXAB" })).toEqual({
        status: 503,
        body: { ok: false, error: "disabled" },
      });
    } finally {
      await db.exec("UPDATE private.feature_flags SET enabled = true WHERE name = 'links_enabled'");
    }
  });
});

describe("summary and study-daily", () => {
  const metrics = () =>
    computeMetrics({
      now: new Date(),
      clock: deviceClock,
      days: [{ localDate: dayOffset(-1), status: "done", fullMet: false }],
      setupDate: dayOffset(-10),
      sessions: [],
      notifications: [],
      events: [],
      sleepMinutes: 23 * 60,
    });

  it("stores the summary the app builds, with its arrival date and nothing else", async () => {
    const payload = summaryPayload({
      version: "1.0.25",
      locale: "en",
      profile: "self",
      lifecycle: "LS-3",
      metrics: metrics(),
      arms: [{ experiment: "phase", arm: "v4", days: 10, kept: 8 }],
      signals: {
        templates: { notifTWirdZ1: { w1: { pick: 5, open: 2 } } },
        homeCards: { streak: { shown: 9, tapped: 2 } },
        links: { cheersSent: 1, cheersReceived: 3, wavesSent: 0, wavesReceived: 1, together: 30 },
      },
    });
    expect(await callFunction("summary", payload)).toEqual({ status: 200, body: { ok: true } });
    const rows = (await db.query("SELECT payload, received_on::text AS on_date FROM private.summary_reports")).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.on_date).toBe(today());
    expect(rows[0]!.payload).toEqual(JSON.parse(JSON.stringify(payload)));

    // GR2-04: a version 1 summary from an app built before the signals still goes through to SQL.
    const { signals: _signals, ...rest } = payload;
    expect(await callFunction("summary", { ...rest, v: 1 })).toEqual({ status: 200, body: { ok: true } });
    const versions = (await db.query("SELECT payload->>'v' AS v FROM private.summary_reports ORDER BY v")).rows;
    expect(versions.map((row) => row.v)).toEqual(["1", "2"]);
  });

  it("enrolls with a code, posts a day, refuses an unknown code, and leaving deletes the rows", async () => {
    const code = "GRSTUDYQ4";
    await db.query(
      "INSERT INTO private.study_codes (code_hash, stratum, closes_on) VALUES ($1, 'adult', current_date + 30)",
      [sha256(code)],
    );
    const token = crypto.randomBytes(32).toString("base64url");
    const enrolled = await callFunction("study-daily", { action: "enroll", code, token, consent: 1 });
    expect(enrolled).toEqual({ status: 200, body: { ok: true, number: sha256(token).slice(0, 8).toUpperCase() } });
    // A retry with the same token after a lost reply answers ok; a new token with an unknown code does not.
    expect((await callFunction("study-daily", { action: "enroll", code, token, consent: 1 })).body).toMatchObject({
      ok: true,
    });
    const stranger = crypto.randomBytes(32).toString("base64url");
    expect(
      await callFunction("study-daily", { action: "enroll", code: "NQSUCHCQDE", token: stranger, consent: 1 }),
    ).toEqual({
      status: 404,
      body: { ok: false, error: "unknown_code" },
    });

    const record = studyRecord({
      state: { token, enrolledOn: today(), consent: 1, uploadedThrough: null },
      date: today(),
      version: "1.0.25",
      locale: "ar",
      profile: "self",
      lifecycle: "LS-2",
      own: { calmEvenings: false, zaytTalks: true, zaytSounds: true },
      showStreak: true,
      status: "same_day",
      evening: "gain",
      day: {},
      metrics: metrics(),
    })!;
    expect(await callFunction("study-daily", { action: "post", token, day: today(), record })).toEqual({
      status: 200,
      body: { ok: true },
    });
    const count = async () =>
      (
        await db.query("SELECT count(*)::int AS n FROM private.study_daily WHERE participant_hash = $1", [
          sha256(token),
        ])
      ).rows[0]!.n;
    expect(await count()).toBe(1);

    // GR2-04: the day-0 questionnaire through the survey action, and a version 1 record (no fade arm).
    const form = questionnaireRecord({
      wave: 0,
      studyDay: 0,
      version: "1.0.25",
      locale: "ar",
      profile: "self",
      answers: { ...emptyAnswers(), srbai: [3, 4, 4, null], rules: [true, true, false] },
    });
    expect(await callFunction("study-daily", { action: "survey", token, record: form })).toEqual({
      status: 200,
      body: { ok: true },
    });
    // Wave 42 cannot arrive on the enrollment day.
    const early = { ...form, wave: 42, study_day: 42 };
    expect((await callFunction("study-daily", { action: "survey", token, record: early })).body).toEqual({
      ok: false,
      error: "bad_request",
    });
    const surveys = async () =>
      (
        await db.query("SELECT count(*)::int AS n FROM private.study_surveys WHERE participant_hash = $1", [
          sha256(token),
        ])
      ).rows[0]!.n;
    expect(await surveys()).toBe(1);
    const { fade: _fade, ...oldArms } = record.arms;
    const yesterday = { ...record, v: 1, arms: oldArms };
    expect(
      (await callFunction("study-daily", { action: "post", token, day: dayOffset(-1), record: yesterday })).body,
    ).toEqual({ ok: true });
    expect(await count()).toBe(2);

    expect((await callFunction("study-daily", { action: "leave", token })).body).toEqual({ ok: true });
    expect(await count()).toBe(0);
    expect(await surveys()).toBe(0);
    expect(
      (
        await db.query("SELECT count(*)::int AS n FROM private.study_participants WHERE participant_hash = $1", [
          sha256(token),
        ])
      ).rows[0]!.n,
    ).toBe(0);
  });
});

describe("web-push-subscribe and web-push with a fake push service", () => {
  const endpoint = "https://fcm.googleapis.com/fcm/send/gr104-browser";
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const item = (minutes: number, localDate: string, tag: string, title = "Hafiz: today's wird") => ({
    at: at(minutes),
    local_date: localDate,
    title,
    body: "Your step today: 1 page.",
    alt_title: "",
    alt_body: "",
    url: "/home",
    tag,
    lang: "en",
  });
  const timer = () => callFunction("web-push", {}, { "x-hafiz-webpush-key": SERVER_KEY });

  it("stores the plan under the caller's own session only", async () => {
    const subscription = { endpoint, keys: { p256dh: browser.p256dh, auth: browser.authKey } };
    // The anon key is not a person.
    expect((await callFunction("web-push-subscribe", { action: "put", subscription, instants: [] })).status).toBe(401);
    expect(
      await callFunction(
        "web-push-subscribe",
        { action: "put", subscription, instants: [] },
        { authorization: `Bearer ${sessions.a}` },
      ),
    ).toEqual({ status: 200, body: { ok: true } });
    expect(await pushPlan()).toBe(1);
  });

  it("sends each due item once, skips a kept day and drops an item more than 30 minutes late", async () => {
    const tomorrow = dayOffset(1);
    const subscription = { endpoint, keys: { p256dh: browser.p256dh, auth: browser.authKey } };
    // Due at -40 (over 30 minutes late), -5 (due), -3 on a kept date, and +30 (not yet due).
    const instants = [
      item(-40, tomorrow, "late", "Late reminder"),
      item(-5, tomorrow, "due", "Due reminder"),
      item(-3, today(), "kept", "Kept-day reminder"),
      item(30, tomorrow, "later", "Later reminder"),
    ];
    // Today is kept, through the synced habit_days table the app writes with its own session, before
    // this plan goes up (a day synced after the plan would switch later lines to their alt text).
    const kept = await shim.fetch(`${API}/rest/v1/habit_days?on_conflict=user_id,local_date`, {
      method: "POST",
      headers: {
        apikey: shim.anonKey,
        authorization: `Bearer ${sessions.a}`,
        "content-type": "application/json",
        prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify([
        {
          user_id: uid(1),
          local_date: today(),
          status: "done",
          minimum_met: true,
          created_at: at(-60),
          updated_at: at(-60),
        },
      ]),
    });
    expect(kept.status).toBe(201);
    const put = await callFunction(
      "web-push-subscribe",
      { action: "put", subscription, instants },
      { authorization: `Bearer ${sessions.a}` },
    );
    expect(put.body).toEqual({ ok: true });
    // The same subscription keeps what was already sent; the last run was 45 minutes ago.
    await db.exec(
      `UPDATE public.web_push_plan SET sent_through = now() - interval '45 minutes' WHERE user_id = '${uid(1)}'`,
    );

    pushSends.length = 0;
    const first = await timer();
    expect(first.body).toEqual({ ok: true, sent: 1, gone: 0, failed: 0 });
    expect(pushSends).toHaveLength(1);
    expect(pushSends[0]!.endpoint).toBe(endpoint);
    expect(pushSends[0]!.ttl).toBe(String(4 * 3600));
    expect(pushSends[0]!.authorization).toMatch(/^vapid t=.+, k=.+$/);
    expect(await readPush(pushSends[0]!.body)).toMatchObject({ title: "Due reminder", tag: "due" });

    // The next run sends nothing again.
    expect((await timer()).body).toEqual({ ok: true, sent: 0, gone: 0, failed: 0 });
    expect(pushSends).toHaveLength(1);
  });

  it("reads the app's own rows with a flat or= filter and RLS, as the sync's conditional calls do", async () => {
    const read = await shim.fetch(
      `${API}/rest/v1/habit_days?select=local_date,minimum_met&user_id=eq.${uid(1)}&or=(local_date.eq.${today()},local_date.eq.2000-01-01)`,
      { headers: { apikey: shim.anonKey, authorization: `Bearer ${sessions.a}` } },
    );
    expect(await read.json()).toEqual([{ local_date: today(), minimum_met: true }]);
    // Another account's session reads none of them.
    const other = await shim.fetch(`${API}/rest/v1/habit_days?select=local_date&user_id=eq.${uid(1)}`, {
      headers: { apikey: shim.anonKey, authorization: `Bearer ${sessions.b}` },
    });
    expect(await other.json()).toEqual([]);
  });

  it("refuses the timer without the server key", async () => {
    expect((await callFunction("web-push", {}, { "x-hafiz-webpush-key": "wrong" })).status).toBe(403);
  });

  it("deletes the plan and releases the browser reminder device when the push service says gone", async () => {
    const write = await shim.fetch(`${API}/rest/v1/user_settings?on_conflict=user_id,key`, {
      method: "POST",
      headers: {
        apikey: shim.anonKey,
        authorization: `Bearer ${sessions.a}`,
        "content-type": "application/json",
        prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify([{ user_id: uid(1), key: "habit_reminder_device", value: "browser", updated_at: at(-60) }]),
    });
    expect(write.status).toBe(201);
    await db.exec(
      `UPDATE public.web_push_plan SET sent_through = now() - interval '45 minutes' WHERE user_id = '${uid(1)}'`,
    );
    // The "later" item is now due, at its own time 30 minutes from the plan's original upload.
    await db.exec(
      `UPDATE public.web_push_plan SET instants = jsonb_build_array(jsonb_set(instants -> 3, '{at}', to_jsonb(to_char((now() - interval '1 minute') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))) WHERE user_id = '${uid(1)}'`,
    );
    goneEndpoints.add(endpoint);
    expect((await timer()).body).toEqual({ ok: true, sent: 0, gone: 1, failed: 0 });
    expect(await pushPlan()).toBe(0);
    const device = (
      await db.query(
        "SELECT deleted_at IS NOT NULL AS released FROM public.user_settings WHERE user_id = $1 AND key = $2",
        [uid(1), "habit_reminder_device"],
      )
    ).rows[0];
    expect(device).toEqual({ released: true });
  });

  it("logged every database call from a function under the service role or the caller's session", () => {
    const fromFunctions = shim.log.filter((entry) => entry.caller.startsWith("fn:") && entry.rpc);
    expect(fromFunctions.length).toBeGreaterThan(5);
    for (const entry of fromFunctions) {
      const expected = entry.caller === "fn:web-push-subscribe" ? "authenticated" : "service_role";
      expect([entry.caller, entry.role]).toEqual([entry.caller, expected]);
    }
  });
});
