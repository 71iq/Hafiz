// A test-only, PostgREST-shaped API over PGlite (engagement GR1-04). Never point it at a server.
//
// It answers the subset of the Supabase HTTP API the Hafiz client and Edge Functions use:
// - /rest/v1/rpc/<fn>: POST with named JSON arguments, called as the role the bearer token names
//   (anon, authenticated or service_role) with request.jwt.claims set, inside one transaction, as
//   PostgREST does. A scalar result is returned as JSON, a set as an array.
// - /rest/v1/<table>: GET, POST (insert or upsert), PATCH and DELETE with eq, neq, gt, gte, lt, lte,
//   is, in, like and ilike filters and a flat or=(...), order, limit, offset, on_conflict,
//   Prefer return= and resolution=, and the single-object Accept header. Resource embedding and
//   nested groups are refused with 400 and logged, so a run never treats an unshimmed call as
//   answered.
// - /auth/v1/user, /auth/v1/token?grant_type=refresh_token and /auth/v1/logout: a stub token issuer
//   that signs HS256 tokens with a throwaway secret.
// - /functions/v1/<name>: the Edge Function from supabase/functions, transpiled and run in a
//   sandbox whose fetch reaches this shim (and, for web-push, the push service the caller provides).
//
// Tokens are checked (HS256 over the throwaway secret, exp), so a tampered or expired token is
// refused with 401 like the gateway would. Every request is appended to `log`.
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "../..");
const JWT_SECRET = "gr1-04-throwaway-secret-not-a-real-key-0123456789";
const API_ROLES = new Set(["anon", "authenticated", "service_role"]);

const b64url = (value) => Buffer.from(value).toString("base64url");

function signJwt(claims, secret = JWT_SECRET) {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify(claims));
  const signature = crypto.createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

function verifyJwt(token, secret = JWT_SECRET) {
  const parts = String(token).split(".");
  if (parts.length !== 3) return null;
  const expected = crypto.createHmac("sha256", secret).update(`${parts[0]}.${parts[1]}`).digest();
  const given = Buffer.from(parts[2], "base64url");
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof claims.exp === "number" && claims.exp < Date.now() / 1000) return null;
  if (!API_ROLES.has(claims.role)) return null;
  return claims;
}

const FAR = 4102444800; // 2100-01-01, for the fixed API keys.
const ANON_KEY = signJwt({ role: "anon", iss: "gr1-04", exp: FAR });
const SERVICE_KEY = signJwt({ role: "service_role", iss: "gr1-04", exp: FAR });

/** A session for a synthetic user, shaped like GoTrue's. */
function issueSession(user, ttlSeconds = 3600) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const claims = {
    sub: user.id,
    role: "authenticated",
    aud: "authenticated",
    email: user.email,
    session_id: crypto.randomUUID(),
    exp,
  };
  return {
    access_token: signJwt(claims),
    refresh_token: `refresh-${user.id}-${crypto.randomBytes(8).toString("hex")}`,
    token_type: "bearer",
    expires_in: ttlSeconds,
    expires_at: exp,
    user: gotrueUser(user),
  };
}

function gotrueUser(user) {
  return {
    id: user.id,
    aud: "authenticated",
    role: "authenticated",
    email: user.email,
    email_confirmed_at: "2026-01-01T00:00:00Z",
    app_metadata: { provider: "email", providers: ["email"] },
    user_metadata: user.metadata ?? {},
    identities: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

// ─── Edge Functions ─────────────────────────────────────────────────────────

let ts = null;
function transpile(file) {
  ts = ts ?? require("typescript");
  return ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

/**
 * Loads supabase/functions/<name>/index.ts into a sandbox with Deno.serve and Deno.env, and returns
 * its handler. Relative .ts imports in the same folder are loaded into the same sandbox.
 */
function loadEdgeFunction(name, { env, fetch, now } = {}) {
  const dir = path.join(ROOT, "supabase/functions", name);
  let handler = null;
  const DateImpl = now ? fixedDate(now) : Date;
  const sandbox = {
    Deno: { serve: (next) => void (handler = next), env: { get: (key) => env[key] } },
    AbortSignal,
    crypto: crypto.webcrypto,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    DataView,
    URL,
    String,
    Array,
    Object,
    Number,
    Math,
    JSON,
    Date: DateImpl,
    Set,
    Map,
    Promise,
    Response,
    Headers,
    btoa,
    atob,
    console: { log() {}, warn() {}, error() {} },
    fetch,
  };
  const cache = new Map();
  const load = (file) => {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    vm.runInNewContext(transpile(file), {
      ...sandbox,
      module,
      exports: module.exports,
      require: (id) => {
        if (!id.startsWith("./") || !id.endsWith(".ts")) throw new Error(`${name}: unexpected import ${id}`);
        return load(path.join(dir, id));
      },
    });
    return module.exports;
  };
  load(path.join(dir, "index.ts"));
  if (!handler) throw new Error(`${name} did not call Deno.serve`);
  return handler;
}

function fixedDate(now) {
  const Base = Date;
  return class extends Base {
    constructor(...args) {
      if (args.length === 0) super(now());
      else super(...args);
    }
    static now() {
      return now();
    }
  };
}

// ─── The shim ───────────────────────────────────────────────────────────────

const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function pgArrayLiteral(values) {
  return `{${values.map((v) => (v === null ? "NULL" : `"${String(v).replace(/(["\\])/g, "\\$1")}"`)).join(",")}}`;
}

class ShimError extends Error {
  constructor(status, body) {
    super(body.message);
    this.status = status;
    this.body = body;
  }
}

/**
 * The shim over a migrated PGlite. `functionEnv` adds Edge Function settings (VAPID keys and the
 * web push server key); `pushService(url, init)` answers web-push's sends to a push endpoint.
 */
function createShim(db, { baseUrl = "https://api.example.invalid", functionEnv = {}, pushService, now } = {}) {
  const log = [];
  let queue = Promise.resolve();
  const serial = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };
  const refreshTokens = new Map();
  const users = new Map();
  const procCache = new Map();
  const tableCache = new Map();

  const env = {
    SUPABASE_URL: baseUrl,
    SUPABASE_ANON_KEY: ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
    ...functionEnv,
  };
  const functions = new Map();

  function claimsOf(headers) {
    const authorization = headers.authorization ?? "";
    const token = /^Bearer (.+)$/.exec(authorization)?.[1] ?? headers.apikey ?? "";
    const claims = verifyJwt(token);
    if (!claims) throw new ShimError(401, { code: "PGRST301", message: "JWT invalid or expired" });
    const apikey = headers.apikey;
    if (apikey && !verifyJwt(apikey)) throw new ShimError(401, { code: "PGRST301", message: "Invalid API key" });
    return claims;
  }

  // db is PGlite or the worker client (pglite-worker.js); both answer query, exec and roleQuery.
  const asRole = db.roleQuery
    ? (claims, sql, params) => db.roleQuery(claims, sql, params)
    : (claims, sql, params) => require("./pglite-supabase.js").roleQuery(db, claims, sql, params);

  function pgError(error, claims) {
    if (error instanceof ShimError) return error;
    const code = error.code ?? "XX000";
    const body = { code, message: error.message, details: error.detail ?? null, hint: error.hint ?? null };
    if (code === "42501") return new ShimError(claims?.role === "anon" ? 401 : 403, body);
    if (code === "23505") return new ShimError(409, body);
    if (code === "23503") return new ShimError(409, body);
    if (code === "P0001" || code.startsWith("22") || code.startsWith("23")) return new ShimError(400, body);
    if (code === "42883" || code === "42P01") return new ShimError(404, body);
    return new ShimError(500, body);
  }

  async function procOf(name) {
    if (!procCache.has(name)) {
      const result = await db.query(
        `SELECT p.proargnames AS names, p.proargmodes AS modes, p.pronargs AS nargs, p.pronargdefaults AS ndefaults,
           p.proretset AS retset, format_type(p.prorettype, NULL) AS rettype,
           ARRAY(SELECT format_type(t, NULL) FROM unnest(p.proargtypes) AS t) AS types
         FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname = $1`,
        [name],
      );
      procCache.set(name, result.rows);
    }
    return procCache.get(name);
  }

  async function rpc(name, args, claims) {
    if (!IDENT.test(name)) throw new ShimError(404, { code: "PGRST202", message: `bad function name ${name}` });
    const overloads = await procOf(name);
    const keys = Object.keys(args ?? {});
    const match = overloads.find((p) => {
      const names = (p.names ?? []).slice(0, p.nargs);
      const required = names.slice(0, p.nargs - p.ndefaults);
      return keys.every((k) => names.includes(k)) && required.every((k) => keys.includes(k));
    });
    if (!match) {
      throw new ShimError(404, {
        code: "PGRST202",
        message: `Could not find the function public.${name}(${keys.join(", ")}) in the schema cache`,
      });
    }
    const names = (match.names ?? []).slice(0, match.nargs);
    const params = [];
    const named = keys.map((key) => {
      const type = match.types[names.indexOf(key)];
      const value = args[key];
      if (value === null || value === undefined) params.push(null);
      else if (type === "jsonb" || type === "json") params.push(JSON.stringify(value));
      else if (type.endsWith("[]")) params.push(pgArrayLiteral(value));
      else if (typeof value === "object") params.push(JSON.stringify(value));
      else params.push(String(value));
      return `${quoteIdent(key)} => $${params.length}::${type}`;
    });
    const call = `public.${quoteIdent(name)}(${named.join(", ")})`;
    const sql = match.retset
      ? `SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) AS result FROM ${call} AS r`
      : match.rettype === "void"
        ? `SELECT ${call}, NULL::jsonb AS result`
        : `SELECT to_jsonb(${call}) AS result`;
    try {
      const result = await asRole(claims, sql, params);
      const row = result.rows[0];
      return match.rettype === "void" ? { status: 204, body: null } : { status: 200, body: row ? row.result : null };
    } catch (error) {
      throw pgError(error, claims);
    }
  }

  async function tableOf(name) {
    if (!IDENT.test(name)) throw new ShimError(404, { code: "42P01", message: `bad relation ${name}` });
    if (!tableCache.has(name)) {
      const cols = await db.query(
        `SELECT a.attname AS name FROM pg_attribute AS a JOIN pg_class AS c ON c.oid = a.attrelid
         JOIN pg_namespace AS n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = $1 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
        [name],
      );
      if (!cols.rows.length)
        throw new ShimError(404, { code: "42P01", message: `relation public.${name} does not exist` });
      const pk = await db.query(
        `SELECT a.attname AS name FROM pg_index AS i JOIN pg_class AS c ON c.oid = i.indrelid
         JOIN pg_namespace AS n ON n.oid = c.relnamespace
         JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attnum = ANY(i.indkey)
         WHERE n.nspname = 'public' AND c.relname = $1 AND i.indisprimary`,
        [name],
      );
      tableCache.set(name, { columns: cols.rows.map((r) => r.name), primaryKey: pk.rows.map((r) => r.name) });
    }
    return tableCache.get(name);
  }

  const OPS = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "LIKE", ilike: "ILIKE" };
  const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);

  /** One filter, `op.value` or `not.op.value`, on one column. */
  function conditionOf(key, raw, table, params) {
    if (!table.columns.includes(key))
      throw new ShimError(400, { code: "42703", message: `column ${key} does not exist` });
    const dot = raw.indexOf(".");
    let op = raw.slice(0, dot);
    let value = raw.slice(dot + 1);
    let negate = false;
    if (op === "not") {
      negate = true;
      const next = value.indexOf(".");
      op = value.slice(0, next);
      value = value.slice(next + 1);
    }
    const col = quoteIdent(key);
    let clause;
    if (OPS[op]) {
      const unquoted = value.replace(/^"(.*)"$/, "$1");
      params.push(op === "like" || op === "ilike" ? unquoted.replace(/\*/g, "%") : unquoted);
      clause =
        op === "like" || op === "ilike"
          ? `${col}::text ${OPS[op]} $${params.length}`
          : `${col} ${OPS[op]} $${params.length}`;
    } else if (op === "is") {
      const v = value.toLowerCase();
      if (!["null", "true", "false", "unknown"].includes(v))
        throw new ShimError(400, { code: "PGRST100", message: `is.${value}` });
      clause = `${col} IS ${v.toUpperCase()}`;
    } else if (op === "in") {
      const inner = /^\((.*)\)$/.exec(value)?.[1];
      if (inner === undefined) throw new ShimError(400, { code: "PGRST100", message: `in.${value}` });
      const items = inner === "" ? [] : splitTop(inner).map((item) => item.replace(/^"(.*)"$/, "$1"));
      params.push(pgArrayLiteral(items));
      clause = `${col}::text = ANY($${params.length}::text[])`;
    } else {
      throw new ShimError(400, { code: "PGRST100", message: `not shimmed: operator ${op}` });
    }
    return negate ? `NOT (${clause})` : clause;
  }

  /** Splits on commas outside double quotes and parentheses. */
  function splitTop(text) {
    const parts = [];
    let depth = 0;
    let quoted = false;
    let current = "";
    for (const ch of text) {
      if (ch === '"') quoted = !quoted;
      if (!quoted && ch === "(") depth += 1;
      if (!quoted && ch === ")") depth -= 1;
      if (!quoted && depth === 0 && ch === ",") {
        parts.push(current);
        current = "";
      } else current += ch;
    }
    parts.push(current);
    return parts;
  }

  /** or=(a.op.v,b.op.v): each part a column filter; nested and/or groups are refused. */
  function orOf(raw, table, params) {
    const inner = /^\((.*)\)$/.exec(raw)?.[1];
    if (inner === undefined) throw new ShimError(400, { code: "PGRST100", message: `or=${raw}` });
    const parts = splitTop(inner).map((part) => {
      if (/^(and|or|not\.and|not\.or)\(/.test(part))
        throw new ShimError(400, { code: "PGRST100", message: `not shimmed: nested ${part}` });
      const dot = part.indexOf(".");
      return conditionOf(part.slice(0, dot), part.slice(dot + 1), table, params);
    });
    return `(${parts.join(" OR ")})`;
  }

  function whereOf(search, table, params) {
    const clauses = [];
    for (const [key, raw] of search) {
      if (RESERVED.has(key)) continue;
      if (key === "or") {
        clauses.push(orOf(raw, table, params));
        continue;
      }
      if (key === "and" || key === "not") {
        throw new ShimError(400, { code: "PGRST100", message: `not shimmed: ${key}=` });
      }
      clauses.push(conditionOf(key, raw, table, params));
    }
    return clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  }

  function selectOf(search, table) {
    const select = search.get("select") ?? "*";
    if (select === "*") return "*";
    if (/[()!]/.test(select))
      throw new ShimError(400, { code: "PGRST100", message: `not shimmed: embedded select ${select}` });
    return select
      .split(",")
      .map((item) => {
        const [alias, column] = item.includes(":") ? item.split(":") : [null, item];
        const name = column.trim();
        if (!table.columns.includes(name))
          throw new ShimError(400, { code: "42703", message: `column ${name} does not exist` });
        return alias ? `${quoteIdent(name)} AS ${quoteIdent(alias.trim())}` : quoteIdent(name);
      })
      .join(", ");
  }

  function orderOf(search, table) {
    const order = search.get("order");
    if (!order) return "";
    return `ORDER BY ${order
      .split(",")
      .map((part) => {
        const [col, ...mods] = part.split(".");
        if (!table.columns.includes(col))
          throw new ShimError(400, { code: "42703", message: `column ${col} does not exist` });
        const dir = mods.includes("desc") ? "DESC" : "ASC";
        const nulls = mods.includes("nullsfirst") ? " NULLS FIRST" : mods.includes("nullslast") ? " NULLS LAST" : "";
        return `${quoteIdent(col)} ${dir}${nulls}`;
      })
      .join(", ")}`;
  }

  async function tableRequest(method, name, search, headers, body, claims) {
    const table = await tableOf(name);
    const prefer = (headers.prefer ?? "").split(",").map((s) => s.trim());
    const wantsRows = method === "GET" || prefer.includes("return=representation");
    const params = [];
    let sql;
    if (method === "GET" || method === "HEAD") {
      const limit = search.get("limit");
      const offset = search.get("offset");
      sql = `SELECT ${selectOf(search, table)} FROM public.${quoteIdent(name)} ${whereOf(search, table, params)} ${orderOf(search, table)}`;
      if (limit) sql += ` LIMIT ${Number.parseInt(limit, 10)}`;
      if (offset) sql += ` OFFSET ${Number.parseInt(offset, 10)}`;
    } else if (method === "POST") {
      const rows = Array.isArray(body) ? body : [body];
      if (!rows.length) return { status: wantsRows ? 201 : 201, body: wantsRows ? [] : null };
      const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
      for (const c of cols)
        if (!table.columns.includes(c))
          throw new ShimError(400, { code: "PGRST204", message: `column ${c} not found` });
      // PostgREST fills a key missing from one object with NULL when objects differ; keep that.
      params.push(JSON.stringify(rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null])))));
      const list = cols.map(quoteIdent).join(", ");
      sql = `INSERT INTO public.${quoteIdent(name)} (${list}) SELECT ${list} FROM jsonb_populate_recordset(NULL::public.${quoteIdent(name)}, $1::jsonb)`;
      const merge = prefer.includes("resolution=merge-duplicates");
      const ignore = prefer.includes("resolution=ignore-duplicates");
      if (merge || ignore) {
        const target = (search.get("on_conflict") ?? table.primaryKey.join(","))
          .split(",")
          .map((s) => quoteIdent(s.trim()));
        const updates = cols.filter((c) => !target.includes(quoteIdent(c)));
        sql +=
          ignore || !updates.length
            ? ` ON CONFLICT (${target.join(", ")}) DO NOTHING`
            : ` ON CONFLICT (${target.join(", ")}) DO UPDATE SET ${updates.map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`).join(", ")}`;
      }
      sql += " RETURNING *";
    } else if (method === "PATCH") {
      const cols = Object.keys(body ?? {});
      if (!cols.length) throw new ShimError(400, { code: "PGRST100", message: "empty PATCH" });
      for (const c of cols)
        if (!table.columns.includes(c))
          throw new ShimError(400, { code: "PGRST204", message: `column ${c} not found` });
      params.push(JSON.stringify(body));
      const list = cols.map(quoteIdent).join(", ");
      const set = cols.length === 1 ? `${list} = (SELECT ${list} FROM r)` : `(${list}) = (SELECT ${list} FROM r)`;
      sql = `WITH r AS (SELECT * FROM jsonb_populate_record(NULL::public.${quoteIdent(name)}, $1::jsonb))
        UPDATE public.${quoteIdent(name)} SET ${set} ${whereOf(search, table, params)} RETURNING *`;
    } else if (method === "DELETE") {
      sql = `DELETE FROM public.${quoteIdent(name)} ${whereOf(search, table, params)} RETURNING *`;
    } else {
      throw new ShimError(405, { code: "PGRST117", message: `method ${method}` });
    }
    let rows;
    try {
      rows = (await asRole(claims, sql, params)).rows;
    } catch (error) {
      throw pgError(error, claims);
    }
    const single = (headers.accept ?? "").includes("application/vnd.pgrst.object+json");
    if (single) {
      if (rows.length !== 1) {
        throw new ShimError(406, {
          code: "PGRST116",
          message: `JSON object requested, multiple (or no) rows returned`,
          details: `${rows.length} rows`,
        });
      }
      return { status: method === "POST" ? 201 : 200, body: rows[0], count: 1 };
    }
    const status = method === "POST" ? 201 : wantsRows ? 200 : 204;
    return { status, body: wantsRows ? rows : null, count: rows.length };
  }

  async function authRequest(method, pathname, search, headers, body) {
    if (pathname === "/auth/v1/user" && method === "GET") {
      const claims = claimsOf(headers);
      if (claims.role !== "authenticated") throw new ShimError(401, { code: "no_authorization", message: "no user" });
      const user = users.get(claims.sub) ?? { id: claims.sub, email: claims.email };
      return { status: 200, body: gotrueUser(user) };
    }
    if (pathname === "/auth/v1/token" && search.get("grant_type") === "refresh_token") {
      const userId = refreshTokens.get(body?.refresh_token);
      if (!userId) throw new ShimError(400, { code: "refresh_token_not_found", message: "Invalid Refresh Token" });
      refreshTokens.delete(body.refresh_token);
      const session = issueSession(users.get(userId));
      refreshTokens.set(session.refresh_token, userId);
      return { status: 200, body: session };
    }
    if (pathname === "/auth/v1/logout") return { status: 204, body: null };
    throw new ShimError(404, { code: "not_shimmed", message: `not shimmed: ${method} ${pathname}` });
  }

  async function functionRequest(name, request) {
    if (!functions.has(name)) {
      functions.set(
        name,
        loadEdgeFunction(name, {
          env,
          now,
          fetch: async (url, init = {}) => {
            if (String(url).startsWith(baseUrl)) return shimFetch(url, init, `fn:${name}`);
            if (pushService) return pushService(String(url), init);
            throw new Error(`${name} fetched ${url}, which no fake answers`);
          },
        }),
      );
    }
    return functions.get(name)(request);
  }

  /** Answers one request. Returns a Response. */
  async function handle(method, url, headers, bodyText, caller) {
    const parsed = new URL(url);
    const search = parsed.searchParams;
    const pathname = parsed.pathname;
    const lower = Object.fromEntries(Object.entries(headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const entry = { at: new Date().toISOString(), caller, method, path: pathname, query: parsed.search };
    log.push(entry);
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
      "access-control-expose-headers": "content-range",
    };
    if (method === "OPTIONS") {
      entry.status = 204;
      return new Response(null, { status: 204, headers: cors });
    }
    try {
      if (pathname.startsWith("/functions/v1/")) {
        const name = pathname.slice("/functions/v1/".length);
        if (!/^[a-z-]+$/.test(name) || !fs.existsSync(path.join(ROOT, "supabase/functions", name, "index.ts"))) {
          throw new ShimError(404, { code: "not_found", message: `no function ${name}` });
        }
        // The gateway checks the API key before a function runs.
        if (!verifyJwt(lower.apikey ?? /^Bearer (.+)$/.exec(lower.authorization ?? "")?.[1] ?? "")) {
          throw new ShimError(401, { code: "PGRST301", message: "Invalid API key" });
        }
        const request = new Request(url, {
          method,
          headers: lower,
          body: bodyText === undefined || method === "GET" ? undefined : bodyText,
        });
        const response = await functionRequest(name, request);
        const text = response.status === 204 ? null : await response.text();
        entry.status = response.status;
        entry.function = name;
        try {
          const json = text ? JSON.parse(text) : null;
          entry.reply = json && typeof json === "object" ? { ok: json.ok, error: json.error } : undefined;
        } catch {}
        const outHeaders = { ...cors, "content-type": response.headers.get("content-type") ?? "application/json" };
        return new Response(text, { status: response.status, headers: outHeaders });
      }
      let result;
      const body = bodyText ? JSON.parse(bodyText) : undefined;
      if (pathname.startsWith("/auth/v1/")) {
        result = await authRequest(method, pathname, search, lower, body);
      } else if (pathname.startsWith("/rest/v1/rpc/")) {
        const claims = claimsOf(lower);
        entry.role = claims.role;
        entry.rpc = pathname.slice("/rest/v1/rpc/".length);
        result = await serial(() => rpc(entry.rpc, body ?? {}, claims));
      } else if (pathname.startsWith("/rest/v1/")) {
        const claims = claimsOf(lower);
        entry.role = claims.role;
        entry.table = pathname.slice("/rest/v1/".length);
        result = await serial(() => tableRequest(method, entry.table, search, lower, body, claims));
      } else {
        throw new ShimError(404, { code: "not_found", message: `not shimmed: ${pathname}` });
      }
      entry.status = result.status;
      const outHeaders = { ...cors, "content-type": "application/json; charset=utf-8" };
      if (result.count !== undefined) outHeaders["content-range"] = `0-${Math.max(0, result.count - 1)}/*`;
      return new Response(result.body === null || result.status === 204 ? null : JSON.stringify(result.body), {
        status: result.status === 204 ? 204 : result.status,
        headers: outHeaders,
      });
    } catch (error) {
      const failure = error instanceof ShimError ? error : new ShimError(500, { code: "shim", message: error.message });
      entry.status = failure.status;
      entry.error = failure.body.message;
      return new Response(JSON.stringify(failure.body), {
        status: failure.status,
        headers: { ...cors, "content-type": "application/json" },
      });
    }
  }

  async function shimFetch(url, init = {}, caller = "client") {
    const headers = init.headers instanceof Headers ? Object.fromEntries(init.headers.entries()) : (init.headers ?? {});
    let bodyText = init.body;
    if (bodyText instanceof Uint8Array) bodyText = Buffer.from(bodyText).toString("utf8");
    return handle(init.method ?? "GET", String(url), headers, bodyText, caller);
  }

  /** Creates a synthetic auth user and profile row, and returns a signed session for it. */
  async function createUser({ id = crypto.randomUUID(), email, username, displayName }) {
    await serial(async () => {
      await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, email]);
      await db.query(
        "INSERT INTO public.profiles (id, username, display_name) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING",
        [id, username, displayName],
      );
    });
    const user = { id, email };
    users.set(id, user);
    const session = issueSession(user);
    refreshTokens.set(session.refresh_token, id);
    return session;
  }

  return { fetch: shimFetch, handle, log, createUser, serial, anonKey: ANON_KEY, serviceKey: SERVICE_KEY, baseUrl };
}

module.exports = { ANON_KEY, SERVICE_KEY, JWT_SECRET, createShim, issueSession, loadEdgeFunction, signJwt, verifyJwt };
