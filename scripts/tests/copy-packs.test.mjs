import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CopyPackError, publishCopyPacks } from "../publish-copy-packs.mjs";

const REVIEW = {
  en: { reviewedBy: "Editor", reviewedAt: "2026-12-01" },
  ar: { reviewedBy: "Native reviewer", reviewedAt: "2027-01-02" },
};
const LINE = { id: "a", surface: "home", family: "open", en: "Line.", ar: "عبارة." };

function folders(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hafiz-copy-packs-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "content");
  const target = path.join(root, "public");
  fs.mkdirSync(path.join(source, "drafts"), { recursive: true });
  return { source, target };
}

const write = (dir, name, value) => fs.writeFileSync(path.join(dir, name), typeof value === "string" ? value : JSON.stringify(value));

test("publishes reviewed packs byte for byte with their SHA-256, and skips drafts", (t) => {
  const { source, target } = folders(t);
  const text = JSON.stringify({ schema: 1, id: "2027-01", review: REVIEW, lines: [LINE] });
  write(source, "2027-01.json", text);
  write(path.join(source, "drafts"), "2027-02.json", { schema: 1, id: "2027-02", lines: [LINE] });
  const manifest = publishCopyPacks(source, target);
  const sha256 = crypto.createHash("sha256").update(text).digest("hex");
  assert.deepEqual(manifest, { version: 20270102, packs: [{ id: "2027-01", file: "2027-01.json", sha256 }] });
  assert.equal(fs.readFileSync(path.join(target, "2027-01.json"), "utf8"), text);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(target, "manifest.json"), "utf8")), manifest);
  assert.deepEqual(fs.readdirSync(target).sort(), ["2027-01.json", "manifest.json"]);
});

test("refuses a pack without a recorded review in either language", (t) => {
  for (const missing of ["en", "ar"]) {
    const { source, target } = folders(t);
    const review = { ...REVIEW, [missing]: { reviewedBy: "", reviewedAt: "2026-12-01" } };
    write(source, "2027-01.json", { schema: 1, id: "2027-01", review, lines: [LINE] });
    assert.throws(() => publishCopyPacks(source, target), (error) => error instanceof CopyPackError && /review/.test(error.message));
    assert.equal(fs.existsSync(path.join(target, "manifest.json")), false);
  }
});

test("refuses a pack whose id differs from its file name, or that is not JSON", (t) => {
  const { source, target } = folders(t);
  write(source, "2027-01.json", { schema: 1, id: "other", review: REVIEW, lines: [LINE] });
  assert.throws(() => publishCopyPacks(source, target), CopyPackError);
  fs.rmSync(path.join(source, "2027-01.json"));
  write(source, "2027-01.json", "{ not json");
  assert.throws(() => publishCopyPacks(source, target), CopyPackError);
});

test("writes an empty manifest with no reviewed packs and removes packs no longer published", (t) => {
  const { source, target } = folders(t);
  fs.mkdirSync(target, { recursive: true });
  write(target, "2026-11.json", "{}");
  assert.deepEqual(publishCopyPacks(source, target), { version: 0, packs: [] });
  assert.deepEqual(fs.readdirSync(target), ["manifest.json"]);
});
