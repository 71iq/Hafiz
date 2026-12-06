#!/usr/bin/env node
// npm run test:sql:local: the server half's SQL checks on in-process Postgres (PGlite), for a host
// with no Docker or Postgres. It builds the Supabase-shaped base, applies schema.sql at BASE_REF and
// the migrations in run-learning-consistency.sh order (each twice), and runs every
// supabase/tests/*.test.sql where that script runs it. Synthetic users only; nothing leaves the
// process. This does not replace run-learning-consistency.sh on the Supabase image: the races script
// needs two sessions and the parity check needs pg_dump, so both are listed as not run.
//
// Usage: npm run test:sql:local [-- --json <file>]
//   BASE_REF  commit whose schema.sql predates the migrations (default 1980757e)
import { createRequire } from "node:module";
import fs from "node:fs";

const require = createRequire(import.meta.url);
const { createSupabaseBase, listTestFiles, migrate, DEFAULT_BASE_REF } = require("./pglite-supabase.js");

const baseRef = process.env.BASE_REF || DEFAULT_BASE_REF;
const jsonIndex = process.argv.indexOf("--json");
const jsonPath = jsonIndex === -1 ? null : process.argv[jsonIndex + 1];

const steps = [];
const started = Date.now();
const db = await createSupabaseBase();
const version = (await db.query("SELECT version() AS v")).rows[0].v;
console.log(`== PGlite: ${version}`);
console.log(`== migration path: schema.sql at ${baseRef}, then each migration twice`);
let failure = null;
try {
  await migrate(db, {
    baseRef,
    runTests: true,
    step: (record) => {
      steps.push(record);
      const mark = record.ok ? "ok  " : "FAIL";
      const extra = record.ok ? `${record.ms} ms${record.notices ? `, ${record.notices} notices` : ""}` : record.error;
      console.log(`${mark} ${record.kind === "test" ? "test" : "apply"} ${record.name}: ${extra}`);
    },
  });
} catch (error) {
  failure = error;
}

const ran = new Set(
  steps
    .filter((s) => s.kind === "test" && s.ok)
    .map((s) => s.name.split(" ")[0])
    .filter((n) => n.endsWith(".test.sql")),
);
const notRunScripts = [
  { name: "learning_consistency_races.sh", reason: "needs two concurrent sessions; PGlite is single-connection" },
  { name: "schema.sql parity dump", reason: "needs pg_dump against two databases; PGlite ships no pg_dump here" },
];
const missing = failure ? [] : listTestFiles().filter((name) => !ran.has(name));
console.log("== not run");
for (const item of notRunScripts) console.log(`skip ${item.name}: ${item.reason}`);
for (const name of missing) console.log(`MISSING ${name}: not wired into the migration path`);

const summary = {
  pglite: version,
  base_ref: baseRef,
  ok: !failure && missing.length === 0,
  ms: Date.now() - started,
  steps,
  not_run: notRunScripts,
  missing,
  error: failure ? failure.message : null,
};
if (jsonPath) fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2) + "\n");
await db.close();
if (!summary.ok) {
  if (failure) console.error(`\n${failure.message}`);
  process.exit(1);
}
console.log(`== all ${ran.size} SQL test files passed in ${Math.round(summary.ms / 1000)} s`);
