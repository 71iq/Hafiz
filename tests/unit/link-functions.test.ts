import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

/**
 * WP-21 (engagement spec 6.9): the link-redeem and link-days Edge Functions. Each hashes what the
 * child device sends, calls one service-role RPC with only that hash, and never sends the raw token
 * or code to the database. The SQL side (supabase/tests/links.test.sql) checks that the RPCs touch
 * only the hashed token's links.
 */
type Handler = (request: Request) => Promise<Response>;
type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function startFunction(
  name: "link-redeem" | "link-days",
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
    JSON,
    Set,
    Response,
    btoa,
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
    const response = await handler!({ method, json: async () => body } as unknown as Request);
    return { status: response.status, body: response.status === 204 ? null : await response.json() };
  };
  return { call, sent };
}

const sha256 = (value: string) => crypto.createHash("sha256").update(value, "utf8").digest("hex");
const TOKEN = "A".repeat(43);

describe("link-redeem", () => {
  it("hashes the code and a new 32-byte token, and returns the token once", async () => {
    const fn = startFunction("link-redeem", () => ({ ok: true, link_id: "11111111-1111-4111-8111-111111111111" }));

    const reply = await fn.call({ code: "k7q2-mxab" });

    expect(reply.status).toBe(200);
    expect(reply.body.ok).toBe(true);
    expect(reply.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(reply.body.token, "base64url")).toHaveLength(32);
    expect(fn.sent).toHaveLength(1);
    expect(fn.sent[0].url).toBe("https://api.example.invalid/rest/v1/rpc/link_child_redeem");
    expect(fn.sent[0].headers.Authorization).toBe("Bearer synthetic-service-key");
    // Upper case with the separator dropped, as private.link_code_hash normalizes a typed code.
    expect(fn.sent[0].body).toEqual({ code_hash: sha256("K7Q2MXAB"), token_hash: sha256(reply.body.token) });
    expect(JSON.stringify(fn.sent[0].body)).not.toContain(reply.body.token);
  });

  it("reuses a token the device already holds and returns none", async () => {
    const fn = startFunction("link-redeem", () => ({ ok: true, link_id: "11111111-1111-4111-8111-111111111111" }));

    const reply = await fn.call({ code: "K7Q2MXAB", token: TOKEN });

    expect(reply.body).toEqual({ ok: true, link_id: "11111111-1111-4111-8111-111111111111" });
    expect(fn.sent[0].body.token_hash).toBe(sha256(TOKEN));
  });

  it.each([
    [{ code: "SHORT" }, 400],
    [{ code: "K7Q2MXAB", token: "not a token" }, 400],
    [{ code: 12345678 }, 400],
  ])("refuses %j without calling the database", async (body, status) => {
    const fn = startFunction("link-redeem", () => ({ ok: true }));

    expect((await fn.call(body)).status).toBe(status);
    expect(fn.sent).toHaveLength(0);
  });

  it.each([
    ["invalid_code", 404],
    ["link_limit", 409],
    ["disabled", 503],
  ])("passes the database's %s on", async (error, status) => {
    const fn = startFunction("link-redeem", () => ({ ok: false, error }));

    expect(await fn.call({ code: "K7Q2MXAB" })).toEqual({ status, body: { ok: false, error } });
  });

  it("answers upstream when the database fails, and only POST and OPTIONS are served", async () => {
    const fn = startFunction("link-redeem", () => new Response("nope", { status: 500 }));

    expect((await fn.call({ code: "K7Q2MXAB" })).body).toEqual({ ok: false, error: "upstream" });
    expect((await fn.call(null, "GET")).status).toBe(405);
    expect((await fn.call(null, "OPTIONS")).status).toBe(204);
  });
});

describe("link-days", () => {
  it("posts the device's days and streak with only the token's hash", async () => {
    const fn = startFunction("link-days", () => ({ ok: true, written: 2 }));
    const days = [
      { local_date: "2026-12-03", state: "kept", final: true },
      { local_date: "2026-12-04", state: "open", final: false, recited: true },
    ];

    const reply = await fn.call({ action: "post", token: TOKEN, days, tz: "Europe/Berlin", streak: 9 });

    expect(reply).toEqual({ status: 200, body: { ok: true, written: 2 } });
    expect(fn.sent[0].url).toMatch(/\/rpc\/link_child_post$/);
    expect(fn.sent[0].body).toEqual({
      token_hash: sha256(TOKEN),
      day_rows: [
        { local_date: "2026-12-03", state: "kept", final: true, recited: false },
        { local_date: "2026-12-04", state: "open", final: false, recited: true },
      ],
      tz: "Europe/Berlin",
      streak: 9,
    });
    expect(JSON.stringify(fn.sent[0].body)).not.toContain(TOKEN);
  });

  it.each([
    ["pull", {}, "link_child_pull", {}],
    ["teacher_invite", {}, "link_child_teacher_invite", {}],
    [
      "leave",
      { link_id: "22222222-2222-4222-8222-222222222222" },
      "link_child_leave",
      { target_link: "22222222-2222-4222-8222-222222222222" },
    ],
  ])("%s calls only its RPC", async (action, extra, rpc, args) => {
    const fn = startFunction("link-days", () => ({ ok: true, links: [] }));

    expect((await fn.call({ action, token: TOKEN, ...extra })).status).toBe(200);
    expect(fn.sent[0].url).toMatch(new RegExp(`/rpc/${rpc}$`));
    expect(fn.sent[0].body).toEqual({ token_hash: sha256(TOKEN), ...args });
  });

  it.each([
    [{ action: "pull", token: "short" }],
    [{ action: "drop_tables", token: TOKEN }],
    [{ action: "post", token: TOKEN, days: [{ local_date: "2026-12-04", state: "excused" }], tz: "UTC" }],
    [
      {
        action: "post",
        token: TOKEN,
        days: Array.from({ length: 63 }, () => ({ local_date: "2026-12-04", state: "kept" })),
        tz: "UTC",
      },
    ],
    [{ action: "post", token: TOKEN, days: [], tz: "UTC", streak: -1 }],
    [{ action: "leave", token: TOKEN, link_id: "1; DROP" }],
  ])("refuses malformed request %# without calling the database", async (body) => {
    const fn = startFunction("link-days", () => ({ ok: true }));

    expect((await fn.call(body)).status).toBe(400);
    expect(fn.sent).toHaveLength(0);
  });

  it("passes known errors on and hides unknown ones", async () => {
    const unknown = startFunction("link-days", () => ({ ok: false, error: "unknown_device" }));
    expect(await unknown.call({ action: "pull", token: TOKEN })).toEqual({
      status: 404,
      body: { ok: false, error: "unknown_device" },
    });
    const odd = startFunction("link-days", () => ({ ok: false, error: "toString" }));
    expect(await odd.call({ action: "pull", token: TOKEN })).toEqual({
      status: 502,
      body: { ok: false, error: "upstream" },
    });
  });
});

describe("Caddy routes for the link functions", () => {
  const caddyfile = fs.readFileSync(path.join(process.cwd(), "deploy/hetzner/Caddyfile"), "utf8");
  const clientApi = caddyfile.split("\n").find((line) => line.trim().startsWith("@client_api path ")) ?? "";
  const routes = clientApi.trim().split(/\s+/).slice(2);

  it("routes the two child-device functions through the gateway with the rest of the client API", () => {
    expect(routes).toEqual(expect.arrayContaining(["/functions/v1/link-redeem", "/functions/v1/link-days"]));
  });

  it("keeps every other function closed, qf-user included", () => {
    expect(routes.filter((route) => route.startsWith("/functions/"))).toEqual([
      "/functions/v1/qf-content",
      "/functions/v1/link-redeem",
      "/functions/v1/link-days",
      // WP-23: the opt-in summary and the study's daily upload (summary-study-functions.test.ts).
      "/functions/v1/summary",
      "/functions/v1/study-daily",
      // WP-29: the browser's web push plan; the sending function has no route (web-push-functions.test.ts).
      "/functions/v1/web-push-subscribe",
    ]);
  });
});
