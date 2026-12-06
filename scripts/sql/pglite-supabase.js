// A Supabase-shaped Postgres in process, for tests only (engagement GR1-04).
//
// PGlite runs Postgres in WASM inside node. It is not the Supabase image: there is no GoTrue,
// PostgREST, storage server, pg_dump or second session. This module adds the pieces the Hafiz
// migrations and SQL tests need from outside core, applies schema.sql at a base commit and the
// migrations in run-learning-consistency.sh order, and runs psql-style test files with the small set
// of psql meta-commands they use. Nothing here connects to a server.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "../..");
const TESTS = path.join(ROOT, "supabase/tests");
const MIGRATIONS = path.join(ROOT, "supabase/migrations");
const DEFAULT_BASE_REF = "1980757e";

// The platform pieces the image ships and the bare Postgres lacks. Roles and grants follow the
// Supabase image: the three API roles, service_role with BYPASSRLS, an authenticator that switches
// into them, and default privileges that give the API roles every new public table, function and
// sequence (migrations revoke what they mean to keep private). auth.uid(), auth.role() and auth.jwt()
// read request.jwt.claims as GoTrue's do. auth.users carries the columns GoTrue fills that any
// Hafiz migration or test reads. The storage tables are the ones run-learning-consistency.sh adds.
const SUPABASE_BASE_SQL = `
CREATE ROLE anon NOLOGIN NOINHERIT;
CREATE ROLE authenticated NOLOGIN NOINHERIT;
CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
CREATE ROLE authenticator NOINHERIT;
GRANT anon, authenticated, service_role TO authenticator;
CREATE ROLE supabase_admin;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;

CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
CREATE TABLE auth.users (
  instance_id UUID,
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  aud TEXT,
  role TEXT,
  email TEXT,
  encrypted_password TEXT,
  email_confirmed_at TIMESTAMPTZ,
  raw_app_meta_data JSONB,
  raw_user_meta_data JSONB,
  is_anonymous BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.sub', true), ''),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim', true), ''),
    NULLIF(current_setting('request.jwt.claims', true), '')
  )::jsonb
$$;
GRANT EXECUTE ON FUNCTION auth.uid(), auth.role(), auth.jwt() TO anon, authenticated, service_role;

CREATE SCHEMA storage;
CREATE TABLE storage.buckets (
  id TEXT PRIMARY KEY, name TEXT, public BOOLEAN, file_size_limit BIGINT, allowed_mime_types TEXT[]
);
CREATE TABLE storage.objects (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id TEXT, name TEXT, owner UUID);
CREATE FUNCTION storage.foldername(name TEXT) RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array(name, '/') $$;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO postgres, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated;
GRANT EXECUTE ON FUNCTION storage.foldername(TEXT) TO anon, authenticated, service_role;
`;

async function loadPGlite() {
  // The package's CommonJS build, so jest and plain node load the same module.
  return require("@electric-sql/pglite").PGlite;
}

/** A fresh PGlite with the Supabase platform pieces. */
async function createSupabaseBase() {
  const PGlite = await loadPGlite();
  const db = await PGlite.create({});
  await db.exec(SUPABASE_BASE_SQL);
  return db;
}

/**
 * Runs one statement as an API role with its JWT claims, in its own transaction, as PostgREST does
 * for each request: SET LOCAL ROLE and request.jwt.claims, then the statement.
 */
async function roleQuery(db, claims, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.query(`SET LOCAL ROLE "${String(claims.role).replace(/"/g, '""')}"`);
    await tx.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    return tx.query(sql, params);
  });
}

// ─── psql-style script execution ────────────────────────────────────────────

const IDENT = /[A-Za-z_][A-Za-z0-9_]*/y;

/**
 * Splits a psql script into items: { kind: "sql", parts, line } with parts that are literal text or
 * variable references, and { kind: "meta", command, args, line } for backslash commands. A \gset or
 * \g after a statement ends that statement. Semicolons inside quotes, dollar quotes, comments and
 * parentheses do not end a statement, as in psql's own lexer.
 */
function lexPsql(text) {
  const items = [];
  let parts = [];
  let literal = "";
  let line = 1;
  let startLine = 1;
  let depth = 0;
  let i = 0;
  const pushLiteral = (s) => {
    if (literal === "" && parts.length === 0 && /^\s*$/.test(s)) {
      startLine = line;
      return;
    }
    literal += s;
  };
  const flushLiteral = () => {
    if (literal) parts.push({ text: literal });
    literal = "";
  };
  const endStatement = () => {
    flushLiteral();
    const hasText = parts.some((p) => (p.text ? p.text.trim() !== "" : true));
    if (hasText) items.push({ kind: "sql", parts, line: startLine });
    parts = [];
    depth = 0;
    startLine = line;
  };
  const advance = (s) => {
    for (const ch of s) if (ch === "\n") line += 1;
  };
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    // Line comment.
    if (ch === "-" && next === "-") {
      const end = text.indexOf("\n", i);
      const stop = end === -1 ? text.length : end;
      if (literal !== "" || parts.length) literal += text.slice(i, stop);
      i = stop;
      continue;
    }
    // Block comment, nested as in Postgres.
    if (ch === "/" && next === "*") {
      let level = 0;
      let j = i;
      while (j < text.length) {
        if (text[j] === "/" && text[j + 1] === "*") {
          level += 1;
          j += 2;
        } else if (text[j] === "*" && text[j + 1] === "/") {
          level -= 1;
          j += 2;
          if (level === 0) break;
        } else j += 1;
      }
      const chunk = text.slice(i, j);
      advance(chunk);
      if (literal !== "" || parts.length) literal += chunk;
      i = j;
      continue;
    }
    // Quoted string (standard_conforming_strings on, so only E'' treats backslashes).
    if (ch === "'") {
      const escaped = i > 0 && /[eE]/.test(text[i - 1]) && !/[A-Za-z0-9_]/.test(text[i - 2] ?? "");
      let j = i + 1;
      while (j < text.length) {
        if (escaped && text[j] === "\\") j += 2;
        else if (text[j] === "'" && text[j + 1] === "'") j += 2;
        else if (text[j] === "'") break;
        else j += 1;
      }
      const chunk = text.slice(i, j + 1);
      advance(chunk);
      pushLiteral(chunk);
      i = j + 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '"' && text[j + 1] === '"') j += 2;
        else if (text[j] === '"') break;
        else j += 1;
      }
      const chunk = text.slice(i, j + 1);
      advance(chunk);
      pushLiteral(chunk);
      i = j + 1;
      continue;
    }
    // Dollar quote.
    if (ch === "$") {
      const match = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i, i + 64));
      if (match && !/[A-Za-z0-9_]/.test(text[i - 1] ?? "")) {
        const tag = match[0];
        const end = text.indexOf(tag, i + tag.length);
        if (end === -1) throw new Error(`unterminated dollar quote at line ${line}`);
        const chunk = text.slice(i, end + tag.length);
        advance(chunk);
        pushLiteral(chunk);
        i = end + tag.length;
        continue;
      }
    }
    // psql variable references: :'name', :"name", :name (not a :: cast).
    if (ch === ":" && next !== ":" && text[i - 1] !== ":") {
      if (next === "'" || next === '"') {
        IDENT.lastIndex = i + 2;
        const m = IDENT.exec(text);
        if (m && text[i + 2 + m[0].length] === next) {
          flushLiteral();
          parts.push({ variable: m[0], quote: next === "'" ? "literal" : "identifier" });
          i += 3 + m[0].length;
          continue;
        }
      } else {
        IDENT.lastIndex = i + 1;
        const m = IDENT.exec(text);
        if (m) {
          flushLiteral();
          parts.push({ variable: m[0], quote: "raw" });
          i += 1 + m[0].length;
          continue;
        }
      }
    }
    // Backslash meta-command, to the end of the line.
    if (ch === "\\") {
      const end = text.indexOf("\n", i);
      const stop = end === -1 ? text.length : end;
      const body = text.slice(i + 1, stop).trim();
      const [command, ...rest] = body.split(/\s+/);
      const args = body.slice(command.length).trim();
      if (command === "gset" || command === "g") {
        flushLiteral();
        const statement = {
          kind: "sql",
          parts,
          line: startLine,
          gset: command === "gset" ? { prefix: rest[0] ?? "" } : null,
        };
        items.push(statement);
        parts = [];
        depth = 0;
      } else {
        endStatement();
        items.push({ kind: "meta", command, args, line });
      }
      i = stop;
      startLine = line;
      continue;
    }
    if (ch === "(") depth += 1;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === ";" && depth === 0) {
      literal += ";";
      i += 1;
      endStatement();
      continue;
    }
    if (ch === "\n") line += 1;
    pushLiteral(ch);
    i += 1;
  }
  endStatement();
  return items;
}

function quoteLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function quoteIdent(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function render(parts, vars) {
  return parts
    .map((part) => {
      if (part.text !== undefined) return part.text;
      if (!Object.hasOwn(vars, part.variable)) {
        if (part.quote === "raw") return `:${part.variable}`;
        throw new Error(`psql variable ${part.variable} is not set`);
      }
      const value = vars[part.variable];
      if (part.quote === "literal") return quoteLiteral(value);
      if (part.quote === "identifier") return quoteIdent(value);
      return value;
    })
    .join("");
}

function psqlBoolean(value) {
  const v = String(value).trim().toLowerCase();
  if (["t", "true", "on", "1", "yes", "y"].includes(v)) return true;
  if (["f", "false", "off", "0", "no", "n"].includes(v)) return false;
  throw new Error(`unrecognized value "${value}" for \\if expression`);
}

function asText(value) {
  if (value === null || value === undefined) return "";
  if (value === true) return "t";
  if (value === false) return "f";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * The psql meta-commands the Hafiz SQL tests use: \set (with `cat /tmp/<file>` read from
 * supabase/tests), \pset (ignored), \if / \elif / \else / \endif, \gset and \g. Any other command
 * fails loudly so a new one is not silently skipped.
 */
function shellValue(args) {
  const match = /^`cat \/tmp\/([A-Za-z0-9._-]+)`$/.exec(args);
  if (!match) throw new Error(`unsupported backtick command in \\set: ${args}`);
  return fs.readFileSync(path.join(TESTS, match[1]), "utf8").replace(/\n$/, "");
}

/**
 * Runs a psql script statement by statement, as psql -v ON_ERROR_STOP=1 does. With
 * singleTransaction the whole file runs between BEGIN and COMMIT, as with --single-transaction, and
 * any error rolls it back. Returns the notices raised, in order.
 */
async function runPsql(db, text, { vars = {}, singleTransaction = false, label = "script", onNotice } = {}) {
  const items = lexPsql(text);
  const scope = { ...vars };
  const notices = [];
  const conditions = [];
  const active = () => conditions.every((c) => c.active);
  const options = {
    onNotice: (notice) => {
      notices.push(notice);
      if (onNotice) onNotice(notice);
    },
  };
  if (singleTransaction) await db.exec("BEGIN");
  try {
    for (const item of items) {
      if (item.kind === "meta") {
        const { command, args } = item;
        if (command === "if") {
          const parent = active();
          const value = parent && psqlBoolean(render(lexArgs(args), scope));
          conditions.push({ active: parent && value, taken: value, parent });
        } else if (command === "elif") {
          const top = conditions[conditions.length - 1];
          const value = top.parent && !top.taken && psqlBoolean(render(lexArgs(args), scope));
          top.active = value;
          top.taken = top.taken || value;
        } else if (command === "else") {
          const top = conditions[conditions.length - 1];
          top.active = top.parent && !top.taken;
          top.taken = true;
        } else if (command === "endif") {
          conditions.pop();
        } else if (!active()) {
          continue;
        } else if (command === "set") {
          const [name, ...rest] = args.split(/\s+/);
          const value = rest.join(" ");
          scope[name] = value.startsWith("`") ? shellValue(value) : value;
        } else if (command === "pset" || command === "echo") {
          continue;
        } else {
          throw new Error(`${label}:${item.line}: unsupported psql command \\${command}`);
        }
        continue;
      }
      if (!active()) continue;
      const sql = render(item.parts, scope);
      let results;
      try {
        results = await db.exec(sql, options);
      } catch (error) {
        const where = `${label}:${item.line}`;
        const wrapped = new Error(`${where}: ${error.message}\n  in: ${sql.trim().slice(0, 400)}`);
        wrapped.cause = error;
        wrapped.code = error.code;
        throw wrapped;
      }
      if (item.gset) {
        const last = results[results.length - 1];
        if (!last || last.rows.length !== 1) {
          throw new Error(`${label}:${item.line}: \\gset needs exactly one row, got ${last ? last.rows.length : 0}`);
        }
        for (const field of last.fields) scope[item.gset.prefix + field.name] = asText(last.rows[0][field.name]);
      }
    }
    if (singleTransaction) await db.exec("COMMIT");
  } catch (error) {
    if (singleTransaction) await db.exec("ROLLBACK").catch(() => {});
    throw error;
  }
  return { notices, vars: scope };
}

function lexArgs(args) {
  const items = lexPsql(args);
  return items.length ? items[0].parts : [{ text: "" }];
}

// ─── The migration path ─────────────────────────────────────────────────────

function migration(name) {
  return fs.readFileSync(path.join(MIGRATIONS, name), "utf8");
}

function testFile(name) {
  return fs.readFileSync(path.join(TESTS, name), "utf8");
}

function baseSchema(baseRef = DEFAULT_BASE_REF) {
  return execFileSync("git", ["-C", ROOT, "show", `${baseRef}:supabase/schema.sql`], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * Builds the database run-learning-consistency.sh builds, in its order, with every migration applied
 * twice (the second run must change nothing). With runTests, each *.test.sql runs where the shell
 * script runs it; without, only the migrations are applied (for the Edge Function shim). `step`
 * receives one record per migration run and test file.
 */
async function migrate(db, { baseRef = DEFAULT_BASE_REF, runTests = false, step = () => {} } = {}) {
  const timed = async (name, kind, fn) => {
    const started = Date.now();
    try {
      const outcome = await fn();
      step({ name, kind, ok: true, ms: Date.now() - started, notices: outcome?.notices?.length ?? 0 });
      return outcome;
    } catch (error) {
      step({ name, kind, ok: false, ms: Date.now() - started, error: error.message });
      throw error;
    }
  };
  const apply = (name, run, singleTransaction) =>
    timed(`${name} (${run} run)`, "migration", () => runPsql(db, migration(name), { label: name, singleTransaction }));
  const twice = async (name, singleTransaction = true) => {
    await apply(name, "first", singleTransaction);
    await apply(name, "second", singleTransaction);
  };
  const test = (name, vars) =>
    runTests
      ? timed(`${name}${vars?.phase ? ` (${vars.phase})` : ""}`, "test", () =>
          runPsql(db, testFile(name), { label: name, vars }),
        )
      : null;

  await timed(`schema.sql at ${baseRef}`, "migration", () => runPsql(db, baseSchema(baseRef), { label: "schema.sql" }));
  // run-learning-consistency.sh applies these four once, without --single-transaction.
  for (const name of [
    "20260614181311_public_profile_review_activity_from_study_log.sql",
    "20260614182342_count_distinct_public_review_events.sql",
    "20261014104500_serialize_public_aggregate_refresh.sql",
    "20261113120000_learning_consistency.sql",
  ]) {
    await twice(name, false);
  }

  await test("drop_halaqa.test.sql", { phase: "before" });
  await twice("20261120120000_drop_halaqa.sql");
  await test("drop_halaqa.test.sql", { phase: "after" });

  const minor = "20261120200000_remove_minor_setting.sql";
  await test("remove_minor_setting.test.sql", { phase: "before" });
  if (runTests) {
    await timed(`${minor} refuses a row written privately`, "test", async () => {
      const inserted = await db.query(`INSERT INTO public.reflections (user_id, surah, ayah_start, ayah_end, juz_start,
        juz_end, content, is_private) SELECT id, 4, 9, 9, 4, 4, 'Written privately by a minor', true FROM public.profiles
        WHERE username = 'remove_user_4' RETURNING id`);
      const privateRow = inserted.rows[0].id;
      let refused = null;
      try {
        await runPsql(db, migration(minor), { label: minor, singleTransaction: true });
      } catch (error) {
        refused = error;
      }
      if (!refused) throw new Error("remove_minor_setting ran over a row written privately");
      if (!/written privately/.test(refused.message)) throw new Error(`failed for another reason: ${refused.message}`);
      const state = await db.query(`SELECT (SELECT count(*) FROM public.reflections WHERE is_private) || '/' ||
        (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('is_minor', 'is_private'))
        || '/' || (SELECT count(*) FROM pg_namespace WHERE nspname = 'rls') AS state`);
      if (state.rows[0].state !== "1/5/1") {
        throw new Error(`the refused migration changed the database (${state.rows[0].state}, expected 1/5/1)`);
      }
      await db.query("DELETE FROM public.reflections WHERE id = $1", [privateRow]);
    });
  }
  await twice(minor);
  await test("remove_minor_setting.test.sql", { phase: "after" });

  await twice("20261128120000_habit_rules_from.sql");

  await test("excuse_reason_backstop.test.sql", { phase: "before" });
  await twice("20261128140000_excuse_reason_backstop.sql");
  await test("excuse_reason_backstop.test.sql", { phase: "after" });

  await twice("20261129120000_board_excludes_offapp.sql");
  await test("board_offapp.test.sql");

  await twice("20261204120000_links.sql");
  await test("links.test.sql");

  await twice("20261204180000_summary_and_study.sql");
  await test("summary_study.test.sql");

  await twice("20261204200000_web_push.sql");
  await test("web_push.test.sql");
  await twice("20261205120000_study_surveys_summary_v2.sql");
  await test("study_surveys_summary_v2.test.sql");

  await test("learning_consistency.test.sql");
}

/** Every *.test.sql in supabase/tests, so a new file cannot be left out of the run unnoticed. */
function listTestFiles() {
  return fs
    .readdirSync(TESTS)
    .filter((name) => name.endsWith(".test.sql"))
    .sort();
}

module.exports = {
  DEFAULT_BASE_REF,
  ROOT,
  SUPABASE_BASE_SQL,
  createSupabaseBase,
  lexPsql,
  listTestFiles,
  migrate,
  roleQuery,
  runPsql,
};
