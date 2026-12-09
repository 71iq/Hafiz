/**
 * @jest-environment node
 */
import crypto from "node:crypto";
import { computeMetrics } from "@/lib/engagement/metrics";
import { studyRecord, summaryPayload } from "@/lib/engagement/report";
import { emptyAnswers, questionnaireRecord } from "@/lib/engagement/questionnaire";
import { deviceClock } from "@/lib/notifications/clock";

const { lexPsql, runPsql } = require("../../scripts/sql/pglite-supabase.js");
const { startPGliteWorker } = require("../../scripts/sql/pglite-worker.js");
const { createShim } = require("../../scripts/sql/postgrest-shim.js");

jest.setTimeout(120_000);

describe("psql translation for PGlite", () => {
  type Result = { fields: { name: string }[]; rows: Record<string, unknown>[] };
  function recorder(answers: Record<string, Result> = {}) {
    const sent: string[] = [];
    const db = {
      async exec(sql: string): Promise<Result[]> {
        sent.push(sql.trim());
        const key = Object.keys(answers).find((k) => sql.includes(k));
        if (sql.includes("FAIL")) throw Object.assign(new Error("boom"), { code: "P0001" });
        return [key ? answers[key]! : { fields: [], rows: [] }];
      },
    };
    return { db, sent };
  }

  it("keeps semicolons inside quotes, dollar quotes, comments and parentheses in one statement", () => {
    const script = `CREATE FUNCTION f() RETURNS TEXT LANGUAGE sql AS $$ SELECT 'a;b'; $$;
-- a comment; with a semicolon
SELECT 'it''s; here', $tag$ x; y $tag$, "odd;name" /* c; d */ FROM t WHERE (a = ';');
DO $$ BEGIN PERFORM 1; END $$;`;
    expect(lexPsql(script).filter((item: { kind: string }) => item.kind === "sql")).toHaveLength(3);
  });

  it("substitutes :'name' as a literal and leaves :: casts and := alone", async () => {
    const { db, sent } = recorder();
    await runPsql(db, "SELECT :'phase' = 'before', x::TEXT, $$ BEGIN y := 1; END $$;", { vars: { phase: "it's" } });
    expect(sent).toEqual(["SELECT 'it''s' = 'before', x::TEXT, $$ BEGIN y := 1; END $$;"]);
  });

  it("runs only the \\if branch \\gset chose, and reads \\set from a backtick cat of a test file", async () => {
    const { db, sent } = recorder({ "AS before_x": { fields: [{ name: "before_x" }], rows: [{ before_x: false }] } });
    const script = `\\set ON_ERROR_STOP 1
\\pset pager off
SELECT :'phase' = 'before' AS before_x \\gset
\\if :before_x
SELECT 'before branch';
\\else
SELECT 'after branch';
\\endif
\\set cases \`cat /tmp/habit-merge-cases.json\`
SELECT length(:'cases') > 10;`;
    await runPsql(db, script, { vars: { phase: "after" } });
    expect(sent[1]).toBe("SELECT 'after branch';");
    expect(sent).not.toContain("SELECT 'before branch';");
    expect(sent[2]).toMatch(/^SELECT length\('\[/);
  });

  it("stops on first error with file/line + rollback, and refuses unsupported psql commands", async () => {
    const { db, sent } = recorder();
    await expect(
      runPsql(db, "SELECT 1;\nSELECT FAIL;\nSELECT 3;", { label: "x.sql", singleTransaction: true }),
    ).rejects.toThrow(/^x\.sql:2: boom/);
    expect(sent).toEqual(["BEGIN", "SELECT 1;", "SELECT FAIL;", "ROLLBACK"]);
    await expect(runPsql(db, "\\copy t FROM 'x'", { label: "y.sql" })).rejects.toThrow(
      /unsupported psql command \\copy/,
    );
  });
});

describe("server half over PGlite", () => {
  type Db = {
    migrate: (options: { runTests: boolean }) => Promise<void>;
    query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
    exec: (sql: string) => Promise<unknown>;
    close: () => Promise<void>;
  };
  type Shim = {
    fetch: (url: string, init?: Record<string, unknown>) => Promise<Response>;
    log: { caller: string; path: string; status?: number; rpc?: string; role?: string }[];
    createUser: (user: {
      id: string;
      email: string;
      username: string;
      displayName: string;
    }) => Promise<{ access_token: string }>;
    anonKey: string;
    serviceKey: string;
  };
  type PushSend = { endpoint: string; ttl: string | null; authorization: string; body: Uint8Array };

  const subtle = globalThis.crypto.subtle;
  const sha256 = (value: string) => crypto.createHash("sha256").update(value, "utf8").digest("hex");
  const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
  const API = "https://api.example.invalid";
  const SERVER_KEY = crypto.randomBytes(32).toString("hex");
  const uid = (n: number) => `00000000-0000-4000-8404-${String(n).padStart(12, "0")}`;
  const today = () => new Date().toISOString().slice(0, 10);
  const dayOffset = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

  let db: Db;
  let shim: Shim;
  const pushSends: PushSend[] = [];
  const goneEndpoints = new Set<string>();
  let browser: { pair: CryptoKeyPair; raw: Uint8Array; auth: Uint8Array; p256dh: string; authKey: string };
  let sessions: Record<"a" | "b" | "t" | "p", string>;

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

  async function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
    const response = await shim.fetch(`${API}${path}`, {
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
  const callFunction = (name: string, body: unknown, headers?: Record<string, string>) =>
    postJson(`/functions/v1/${name}`, body, headers);
  const rpcAs = (token: string, fn: string, args: Record<string, unknown>) =>
    postJson(`/rest/v1/rpc/${fn}`, args, { authorization: `Bearer ${token}` });
  const countWhere = async (table: string, col: string, val: string) =>
    (await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${col} = $1`, [val])).rows[0]!.n;

  beforeAll(async () => {
    db = await startPGliteWorker();
    await db.migrate({ runTests: false });
    await db.exec("UPDATE private.feature_flags SET enabled = true WHERE name = 'links_enabled'");
    const vapidPair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const vapid = {
      publicKey: b64url(new Uint8Array(await subtle.exportKey("raw", vapidPair.publicKey))),
      privateKey: (await subtle.exportKey("jwk", vapidPair.privateKey)).d!,
    };
    const bPair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const bRaw = new Uint8Array(await subtle.exportKey("raw", bPair.publicKey));
    const bAuth = new Uint8Array(crypto.randomBytes(16));
    browser = { pair: bPair, raw: bRaw, auth: bAuth, p256dh: b64url(bRaw), authKey: b64url(bAuth) };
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
    it("links buddies, counts kept together once final, handles waves/cheers, teacher recite, and isolates strangers", async () => {
      const invite = await rpcAs(sessions.a, "link_invite", { want: "buddy" });
      expect(invite.body).toMatchObject({ ok: true, code: expect.stringMatching(/^[A-Z2-9]{6}$/) });
      expect((await rpcAs(sessions.b, "link_join", { code_text: invite.body.code })).body).toMatchObject({ ok: true });

      const finalRows = [-3, -2, -1].map((o) => ({ local_date: dayOffset(o), state: "kept", final: true, recited: false }));
      const rows = [...finalRows, { local_date: today(), state: "kept", final: false, recited: false }];
      for (const token of [sessions.a, sessions.b]) {
        expect((await rpcAs(token, "link_post_days", { day_rows: rows, tz: "UTC" })).body).toMatchObject({ ok: true });
      }
      const buddyA = (await rpcAs(sessions.a, "link_view", {})).body.links.find((l: { kind: string }) => l.kind === "buddy");
      expect(buddyA).toMatchObject({ role: "buddy", name: "Bilal", other_kept_today: true });
      expect(buddyA.together).toEqual({ days: 0, through: null, on_hold: false });

      await db.exec("UPDATE public.links SET created_at = now() - interval '4 days' WHERE kind = 'buddy'");
      for (const token of [sessions.a, sessions.b]) await rpcAs(token, "link_post_days", { day_rows: finalRows, tz: "UTC" });
      const buddyB = (await rpcAs(sessions.b, "link_view", {})).body.links[0];
      expect(buddyB.together).toEqual({ days: 3, through: dayOffset(-1), on_hold: false });

      expect(
        (await rpcAs(sessions.b, "link_send_cheer", { target_link: buddyB.id, cheer_kind: "wave", cheer_date: today() }))
          .body,
      ).toMatchObject({ ok: true });
      expect(
        (await rpcAs(sessions.b, "link_send_cheer", { target_link: buddyB.id, cheer_kind: "wave", cheer_date: today() }))
          .body.ok,
      ).toBe(false);
      expect((await rpcAs(sessions.a, "link_view", {})).body.links[0].cheers_in).toEqual([
        expect.objectContaining({ kind: "wave", local_date: today() }),
      ]);
      expect((await rpcAs(sessions.b, "link_view", {})).body.links[0].cheers_in).toEqual([]);

      const tInvite = await rpcAs(sessions.a, "link_invite", { want: "teacher" });
      expect((await rpcAs(sessions.t, "link_join", { code_text: tInvite.body.code })).body).toMatchObject({ ok: true });
      const teacherLink = () =>
        rpcAs(sessions.t, "link_view", {}).then((r) => r.body.links.find((l: { role: string }) => l.role === "teacher"));
      expect((await teacherLink()).recited_today).toBe(false);
      await rpcAs(sessions.a, "link_post_days", {
        day_rows: [{ local_date: today(), state: "kept", final: false, recited: true }],
        tz: "UTC",
      });
      expect(await teacherLink()).toMatchObject({ name: "Amina", recited_today: true, other_kept_today: true });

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

    it("redeems once, hashes token, toggles streak visibility, pulls cheers, leaves, and respects feature flag", async () => {
      const invite = await rpcAs(sessions.p, "link_invite", { want: "child_parent" });
      expect(invite.body.code).toMatch(/^[A-Z2-9]{8}$/);
      const typed = `${invite.body.code.slice(0, 4).toLowerCase()}-${invite.body.code.slice(4)}`;
      const redeemed = await callFunction("link-redeem", { code: typed });
      expect(redeemed.status).toBe(200);
      ({ token, link_id: linkId } = redeemed.body);
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const stored = await db.query("SELECT child_token_hash, b_user FROM public.links WHERE id = $1", [linkId]);
      expect(stored.rows[0]).toEqual({ child_token_hash: sha256(token), b_user: null });
      expect(JSON.stringify((await db.query("SELECT * FROM public.links")).rows)).not.toContain(token);
      expect((await callFunction("link-redeem", { code: invite.body.code })).body).toEqual({
        ok: false,
        error: "invalid_code",
      });

      const days = [{ local_date: today(), state: "kept", final: false, recited: false }];
      const parentLink = () =>
        rpcAs(sessions.p, "link_view", {}).then((r) => r.body.links.find((l: { id: string }) => l.id === linkId));
      expect((await callFunction("link-days", { action: "post", token, days, tz: "UTC", streak: null })).body).toMatchObject({
        ok: true,
      });
      expect(await parentLink()).toMatchObject({ role: "parent", child: true, other_streak: null, other_kept_today: true });
      expect((await callFunction("link-days", { action: "post", token, days, tz: "UTC", streak: 12 })).body).toMatchObject({
        ok: true,
      });
      expect((await parentLink()).other_streak).toBe(12);
      await callFunction("link-days", { action: "post", token, days, tz: "UTC", streak: null });
      expect((await parentLink()).other_streak).toBeNull();

      expect(
        (await rpcAs(sessions.p, "link_send_cheer", { target_link: linkId, cheer_kind: "cheer", cheer_date: today() })).body,
      ).toMatchObject({ ok: true });
      const pulled = await callFunction("link-days", { action: "pull", token });
      expect(pulled.status).toBe(200);
      expect(JSON.stringify(pulled.body)).toContain('"kind":"cheer"');
      expect(
        (await rpcAs(sessions.p, "link_send_cheer", { target_link: linkId, cheer_kind: "wave", cheer_date: dayOffset(-1) }))
          .body,
      ).toEqual({ ok: false, error: "not_allowed" });
      expect(await callFunction("link-days", { action: "pull", token: "Z".repeat(43) })).toEqual({
        status: 404,
        body: { ok: false, error: "unknown_device" },
      });
      expect((await callFunction("link-days", { action: "leave", token, link_id: linkId })).body).toMatchObject({ ok: true });
      expect((await db.query("SELECT ended_at IS NOT NULL AS ended FROM public.links WHERE id = $1", [linkId])).rows[0]).toEqual({
        ended: true,
      });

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

    it("stores v2 and v1 summaries, and handles study enrollment, daily posts, surveys, and leave cleanup", async () => {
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
      const { signals: _signals, ...rest } = payload;
      expect(await callFunction("summary", { ...rest, v: 1 })).toEqual({ status: 200, body: { ok: true } });
      const versions = (await db.query("SELECT payload->>'v' AS v FROM private.summary_reports ORDER BY v")).rows;
      expect(versions.map((row) => row.v)).toEqual(["1", "2"]);

      const code = "GRSTUDYQ4";
      await db.query(
        "INSERT INTO private.study_codes (code_hash, stratum, closes_on) VALUES ($1, 'adult', current_date + 30)",
        [sha256(code)],
      );
      const token = crypto.randomBytes(32).toString("base64url");
      const hash = sha256(token);
      expect(await callFunction("study-daily", { action: "enroll", code, token, consent: 1 })).toEqual({
        status: 200,
        body: { ok: true, number: hash.slice(0, 8).toUpperCase() },
      });
      expect((await callFunction("study-daily", { action: "enroll", code, token, consent: 1 })).body).toMatchObject({ ok: true });
      expect(
        await callFunction("study-daily", {
          action: "enroll",
          code: "NQSUCHCQDE",
          token: crypto.randomBytes(32).toString("base64url"),
          consent: 1,
        }),
      ).toEqual({ status: 404, body: { ok: false, error: "unknown_code" } });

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
      expect(await countWhere("private.study_daily", "participant_hash", hash)).toBe(1);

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
      expect((await callFunction("study-daily", { action: "survey", token, record: { ...form, wave: 42, study_day: 42 } })).body).toEqual({
        ok: false,
        error: "bad_request",
      });
      expect(await countWhere("private.study_surveys", "participant_hash", hash)).toBe(1);
      const { fade: _fade, ...oldArms } = record.arms;
      expect(
        (await callFunction("study-daily", { action: "post", token, day: dayOffset(-1), record: { ...record, v: 1, arms: oldArms } }))
          .body,
      ).toEqual({ ok: true });
      expect(await countWhere("private.study_daily", "participant_hash", hash)).toBe(2);

      expect((await callFunction("study-daily", { action: "leave", token })).body).toEqual({ ok: true });
      expect(await countWhere("private.study_daily", "participant_hash", hash)).toBe(0);
      expect(await countWhere("private.study_surveys", "participant_hash", hash)).toBe(0);
      expect(await countWhere("private.study_participants", "participant_hash", hash)).toBe(0);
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
    const restUpsert = (path: string, body: unknown) =>
      shim.fetch(`${API}/rest/v1/${path}`, {
        method: "POST",
        headers: {
          apikey: shim.anonKey,
          authorization: `Bearer ${sessions.a}`,
          "content-type": "application/json",
          prefer: "resolution=merge-duplicates,return=minimal",
        },
        body: JSON.stringify(body),
      });

    it("enforces session ownership, sends due items once, honors RLS/server key, cleans up 410s, and logs roles", async () => {
      const subscription = { endpoint, keys: { p256dh: browser.p256dh, auth: browser.authKey } };
      expect((await callFunction("web-push-subscribe", { action: "put", subscription, instants: [] })).status).toBe(401);
      expect(
        await callFunction(
          "web-push-subscribe",
          { action: "put", subscription, instants: [] },
          { authorization: `Bearer ${sessions.a}` },
        ),
      ).toEqual({ status: 200, body: { ok: true } });
      expect(await countWhere("public.web_push_plan", "user_id", uid(1))).toBe(1);

      const tomorrow = dayOffset(1);
      const instants = [
        item(-40, tomorrow, "late", "Late reminder"),
        item(-5, tomorrow, "due", "Due reminder"),
        item(-3, today(), "kept", "Kept-day reminder"),
        item(30, tomorrow, "later", "Later reminder"),
      ];
      expect(
        (
          await restUpsert("habit_days?on_conflict=user_id,local_date", [
            {
              user_id: uid(1),
              local_date: today(),
              status: "done",
              minimum_met: true,
              created_at: at(-60),
              updated_at: at(-60),
            },
          ])
        ).status,
      ).toBe(201);
      expect(
        (
          await callFunction(
            "web-push-subscribe",
            { action: "put", subscription, instants },
            { authorization: `Bearer ${sessions.a}` },
          )
        ).body,
      ).toEqual({ ok: true });
      await db.exec(
        `UPDATE public.web_push_plan SET sent_through = now() - interval '45 minutes' WHERE user_id = '${uid(1)}'`,
      );

      pushSends.length = 0;
      expect((await timer()).body).toEqual({ ok: true, sent: 1, gone: 0, failed: 0 });
      expect(pushSends).toHaveLength(1);
      expect(pushSends[0]!.endpoint).toBe(endpoint);
      expect(pushSends[0]!.ttl).toBe(String(4 * 3600));
      expect(pushSends[0]!.authorization).toMatch(/^vapid t=.+, k=.+$/);
      expect(await readPush(pushSends[0]!.body)).toMatchObject({ title: "Due reminder", tag: "due" });
      expect((await timer()).body).toEqual({ ok: true, sent: 0, gone: 0, failed: 0 });
      expect(pushSends).toHaveLength(1);

      const read = await shim.fetch(
        `${API}/rest/v1/habit_days?select=local_date,minimum_met&user_id=eq.${uid(1)}&or=(local_date.eq.${today()},local_date.eq.2000-01-01)`,
        { headers: { apikey: shim.anonKey, authorization: `Bearer ${sessions.a}` } },
      );
      expect(await read.json()).toEqual([{ local_date: today(), minimum_met: true }]);
      const other = await shim.fetch(`${API}/rest/v1/habit_days?select=local_date&user_id=eq.${uid(1)}`, {
        headers: { apikey: shim.anonKey, authorization: `Bearer ${sessions.b}` },
      });
      expect(await other.json()).toEqual([]);

      expect((await callFunction("web-push", {}, { "x-hafiz-webpush-key": "wrong" })).status).toBe(403);

      expect(
        (
          await restUpsert("user_settings?on_conflict=user_id,key", [
            { user_id: uid(1), key: "habit_reminder_device", value: "browser", updated_at: at(-60) },
          ])
        ).status,
      ).toBe(201);
      await db.exec(
        `UPDATE public.web_push_plan SET sent_through = now() - interval '45 minutes' WHERE user_id = '${uid(1)}'`,
      );
      await db.exec(
        `UPDATE public.web_push_plan SET instants = jsonb_build_array(jsonb_set(instants -> 3, '{at}', to_jsonb(to_char((now() - interval '1 minute') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))) WHERE user_id = '${uid(1)}'`,
      );
      goneEndpoints.add(endpoint);
      expect((await timer()).body).toEqual({ ok: true, sent: 0, gone: 1, failed: 0 });
      expect(await countWhere("public.web_push_plan", "user_id", uid(1))).toBe(0);
      expect(
        (
          await db.query(
            "SELECT deleted_at IS NOT NULL AS released FROM public.user_settings WHERE user_id = $1 AND key = $2",
            [uid(1), "habit_reminder_device"],
          )
        ).rows[0],
      ).toEqual({ released: true });

      const fromFunctions = shim.log.filter((entry) => entry.caller.startsWith("fn:") && entry.rpc);
      expect(fromFunctions.length).toBeGreaterThan(5);
      for (const entry of fromFunctions) {
        const expected = entry.caller === "fn:web-push-subscribe" ? "authenticated" : "service_role";
        expect([entry.caller, entry.role]).toEqual([entry.caller, expected]);
      }
    });
  });
});
