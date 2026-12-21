// Run with Node 22.18+ and the unmodified file the annotation publisher identifies:
// https://github.com/cpfair/quran-tajweed/files/7281388/quran-uthmani.txt
// Keep this separately licensed witness outside the checkout.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { tajweedWordSpans } from "../lib/word/tajweed-offsets.ts";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
assert(process.argv[2], "Pass the path to quran-uthmani.txt from the annotation publisher");
const source = readFileSync(process.argv[2]);
assert.equal(hash(source), "abe6447a5d29bb126383ba9120628060cf96dc9ef5b402a506fc251f6ed0b9a2", "Wrong reference file");
const data = readFileSync(new URL("../assets/data/tajweed.json", import.meta.url));
assert.equal(
  hash(data),
  "151d616ad37a4cc21a80f20d5e1104c5b408375107ddd4d71247dea4c05ebf67",
  "Annotation edition changed",
);
const references = new Map();
for (const line of source.toString().split(/\r?\n/)) {
  if (!/^\d+\|/.test(line)) continue;
  const [s, a, text] = line.split("|");
  references.set(s + ":" + a, text);
}
const db = new DatabaseSync(fileURLToPath(new URL("../assets/data/quran.db", import.meta.url)), { readOnly: true });
const verse = db.prepare("SELECT text_uthmani FROM quran_text WHERE surah=? AND ayah=?");
const rules = db.prepare(
  "SELECT rule,start_offset AS start,end_offset AS end FROM tajweed_rules WHERE surah=? AND ayah=? ORDER BY rowid",
);
let words = 0,
  annotations = 0;
const seen = new Set();
for (const row of JSON.parse(data)) {
  const { surah, ayah } = row;
  const key = surah + ":" + ayah;
  assert(!seen.has(key), key);
  seen.add(key);
  const original = references.get(key);
  const text = verse.get(surah, ayah).text_uthmani;
  const actual = tajweedWordSpans(surah, ayah, text);
  // Read the original word boundaries directly. Three old single tokens now span two words.
  const expected = [];
  for (const match of original.matchAll(/\S+/gu)) {
    const start = match.index;
    const end = start + match[0].length;
    if (match[0] === "بَعْدَمَا") {
      const split = start + "بَعْدَ".length;
      expected.push([start, split], [split, end]);
    } else expected.push([start, end]);
  }
  if (ayah === 1 && surah !== 1 && surah !== 9) expected.splice(0, 4);
  assert.deepEqual(actual, expected, key);
  words += actual.length;
  const bundled = rules.all(surah, ayah).map((r) => ({ ...r }));
  assert.deepEqual(bundled, row.annotations, key);
  for (const { start, end } of bundled) {
    assert(
      start >= 0 && start < end && end <= original.length && actual.some(([lo, hi]) => start < hi && end > lo),
      key,
    );
    annotations++;
  }
}
assert.equal(seen.size, 6236);
assert.equal(annotations, 60057);
db.close();
console.log({ verses: seen.size, words, annotations });
