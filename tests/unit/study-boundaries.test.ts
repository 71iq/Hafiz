import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { STUDY_CONSENT_FIELDS } from "@/components/habit/RhythmReports";
import { STUDY_EXPERIMENTS, STUDY_WEEKS } from "@/lib/engagement/experiments";

type Row = { look: number; fraction: number; spent: number; z: number };

/** Runs the calculator in plain node: the integration takes under a second there and a minute under Jest's transform. */
function boundaries(looks: number, alpha: number): Row[] {
  const output = execFileSync(process.execPath, ["scripts/study/alpha-spending.cjs", String(looks), String(alpha)], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  return output
    .trim()
    .split("\n")
    .map((line) => {
      const [look, fraction, spent, z] = line.split("\t").map(Number);
      return { look, fraction, spent, z };
    });
}

/**
 * WP-23 (engagement spec 9.4): the pre-registration's harm-stop boundaries are one-sided Lan-DeMets
 * O'Brien-Fleming-type alpha spending over the 12 weekly looks at 0.05 per metric. The calculator
 * matches the published 5-look values, and the table in docs/study/pre-registration.md is its output,
 * with the same experiments and consent fields the app uses.
 */
// Prettier pads table cells, so runs of spaces compare as one.
const doc = fs.readFileSync(path.join(process.cwd(), "docs/study/pre-registration.md"), "utf8").replace(/ {2,}/g, " ");

describe("study boundaries (9.4)", () => {
  it("matches the published O'Brien-Fleming-type values for 5 looks at one-sided 0.025", () => {
    const z = boundaries(5, 0.025).map((row) => row.z);
    [4.877, 3.357, 2.68, 2.29, 2.031].forEach((expected, index) => expect(z[index]).toBeCloseTo(expected, 2));
  });

  it("spends the whole alpha by the last look and never lowers it", () => {
    const rows = boundaries(STUDY_WEEKS, 0.05);
    expect(rows.at(-1)!.spent).toBeCloseTo(0.05, 6);
    for (let index = 1; index < rows.length; index += 1) {
      expect(rows[index].spent).toBeGreaterThanOrEqual(rows[index - 1].spent);
      expect(rows[index].z).toBeLessThan(rows[index - 1].z);
    }
  });

  it("puts the calculator's 12-look table in the pre-registration", () => {
    const output = execFileSync(process.execPath, ["scripts/study/alpha-spending.cjs", String(STUDY_WEEKS), "0.05"], {
      cwd: process.cwd(),
      encoding: "utf8",
    });
    for (const line of output.trim().split("\n")) expect(doc).toContain(`| ${line.split("\t").join(" | ")} |`);
  });

  it("gives the analysis the same registry the app assigns arms from", () => {
    const registry = JSON.parse(fs.readFileSync(path.join(process.cwd(), "scripts/study/registry.json"), "utf8"));
    expect(registry).toEqual({
      weeks: STUDY_WEEKS,
      alpha: 0.05,
      experiments: JSON.parse(JSON.stringify(STUDY_EXPERIMENTS)),
    });
  });

  it("names the questionnaires, the fade factor, the analysis and the filing steps", () => {
    for (const text of [
      "scripts/study/analysis.py",
      "scripts/study/synthetic.py",
      "scripts/study/requirements.txt",
      "components/habit/StudyForm.tsx",
      "lib/engagement/questionnaire.ts",
      "Status: ready to file",
      "## Filing steps",
    ])
      expect(doc).toContain(text);
  });

  it("names every randomized experiment with its margin and every consent field", () => {
    for (const entry of STUDY_EXPERIMENTS) expect(doc).toContain(`\`${entry.id}\``);
    expect(doc).toContain("3 percentage points");
    expect(doc).toContain("2 points");
    for (const key of STUDY_CONSENT_FIELDS) expect(doc).toContain(`\`${key}\``);
  });
});
