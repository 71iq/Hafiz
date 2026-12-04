/**
 * @jest-environment node
 */
const { lexPsql, runPsql } = require("../../scripts/sql/pglite-supabase.js");

/**
 * GR1-04: npm run test:sql:local runs supabase/tests/*.test.sql through a small psql translation
 * (scripts/sql/pglite-supabase.js). A statement it split wrongly or a branch it skipped would let a
 * SQL test pass without running, so the translation is checked against a recording database.
 */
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

describe("psql translation for PGlite", () => {
  it("keeps semicolons inside quotes, dollar quotes, comments and parentheses in one statement", () => {
    const script = `CREATE FUNCTION f() RETURNS TEXT LANGUAGE sql AS $$ SELECT 'a;b'; $$;
-- a comment; with a semicolon
SELECT 'it''s; here', $tag$ x; y $tag$, "odd;name" /* c; d */ FROM t WHERE (a = ';');
DO $$ BEGIN PERFORM 1; END $$;`;
    const statements = lexPsql(script).filter((item: { kind: string }) => item.kind === "sql");
    expect(statements).toHaveLength(3);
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

  it("stops at the first failing statement with the file and line, and rolls back a single transaction", async () => {
    const { db, sent } = recorder();
    await expect(
      runPsql(db, "SELECT 1;\nSELECT FAIL;\nSELECT 3;", { label: "x.sql", singleTransaction: true }),
    ).rejects.toThrow(/^x\.sql:2: boom/);
    expect(sent).toEqual(["BEGIN", "SELECT 1;", "SELECT FAIL;", "ROLLBACK"]);
  });

  it("refuses a psql command it does not translate instead of skipping it", async () => {
    const { db } = recorder();
    await expect(runPsql(db, "\\copy t FROM 'x'", { label: "y.sql" })).rejects.toThrow(
      /unsupported psql command \\copy/,
    );
  });
});
