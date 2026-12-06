/**
 * Engagement spec v4 WP-28, D-38 and P-16: copy packs. A downloaded line joins its family's pool only
 * after the hash, schema, pack rules and the 8.0 copy lint pass; hostile packs and lines are dropped
 * and logged; with no pack, or offline, every surface uses the bundled pool.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { copyTemplate, renderCopy } from "@/lib/engagement/copy";
import { MOTIF_CAP } from "@/lib/engagement/copy-lint";
import { copyMetaOf } from "@/lib/engagement/copy-meta";
import { activeCopyPackLines, copyPackKeys, setCopyPackLines } from "@/lib/engagement/copy-pack-registry";
import {
  activateCopyPacks,
  bundledLintLines,
  checkCopyPack,
  COPY_PACK_FAMILIES,
  copyPackKey,
  parseCopyPackManifest,
  type CopyPackCheck,
} from "@/lib/engagement/copy-packs";
import {
  clearCopyPacks,
  COPY_PACKS_CACHE_KEY,
  loadCopyPacks,
  refreshCopyPacks,
} from "@/lib/engagement/copy-packs-load";
import { readEngagementLog } from "@/lib/engagement/log";
import { sessionEndModel } from "@/lib/engagement/session-end";
import { COPY_PACKS_KEY, ZAYT_TALKS_KEY } from "@/lib/habit/settings";
import { chooseTemplate, renderNotification, type TemplateVars } from "@/lib/notifications/templates";
import { sha256Hex } from "@/lib/sha256";
import { buildWidgetTimeline } from "@/lib/widget/timeline";
import { openOutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { SE_TODAY, seContext, seOverview, seResult, seRun } from "@/tests/jest/session-end-fixture";
import { at, D, days, entryAt, widgetInput } from "../jest/widget-input";

const REVIEW = {
  en: { reviewedBy: "Test editor", reviewedAt: "2026-12-01" },
  ar: { reviewedBy: "Test native reviewer", reviewedAt: "2026-12-01" },
};

type Line = Readonly<{
  id: string;
  surface: string;
  family: string;
  preds?: readonly string[];
  en: string;
  ar: string;
  arF?: string;
}>;

const GOOD: readonly Line[] = [
  { id: "wird-a", surface: "notification", family: "wird", en: "Sample drop for the test. Today: {{step}}.", ar: "قطرة تجريبية للاختبار. اليوم: {{step}}." },
  { id: "open-a", surface: "home", family: "open", en: "A test line for the open day.", ar: "عبارة اختبار ليوم مفتوح." },
  { id: "done-a", surface: "home", family: "done", en: "A test line for a done day.", ar: "عبارة اختبار ليوم تمّ." },
  { id: "session-a", surface: "session", family: "done", en: "A test line after the session.", ar: "عبارة اختبار بعد الجلسة." },
  { id: "wdone-a", surface: "widget", family: "done", en: "Test line, done", ar: "عبارة اختبار، تمّ" },
];

function packText(lines: readonly Line[], extra: Record<string, unknown> = {}, id = "test"): string {
  return JSON.stringify({ schema: 1, id, review: REVIEW, lines, ...extra });
}

function check(lines: readonly Line[], extra: Record<string, unknown> = {}, id = "test"): CopyPackCheck {
  const text = packText(lines, extra, id);
  return checkCopyPack(text, { sha256: sha256Hex(text), id });
}

function droppedRules(result: CopyPackCheck, lineId: string): readonly string[] {
  if (!result.ok) throw new Error(`pack rejected: ${result.reason}`);
  return result.dropped.find((drop) => drop.line === lineId)?.rules ?? [];
}

afterEach(() => setCopyPackLines([]));

describe("sha256Hex", () => {
  it("matches node's SHA-256 for ASCII, Arabic, empty and multi-block text", () => {
    const samples = ["", "abc", "قطرة جديدة ليوم جديد", "x".repeat(55), "y".repeat(56), "z".repeat(64), packText(GOOD).repeat(7)];
    for (const sample of samples) {
      expect(sha256Hex(sample)).toBe(crypto.createHash("sha256").update(sample, "utf8").digest("hex"));
    }
  });
});

describe("checking a pack (P-16)", () => {
  it("accepts a reviewed pack and keys its lines under pack.<id>.<line>", () => {
    const result = check(GOOD);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.dropped).toEqual([]);
    expect(result.lines.map((line) => line.key)).toEqual(GOOD.map((line) => copyPackKey("test", line.id)));
    expect(result.lines.every((line) => line.meta.voice === "zayt")).toBe(true);
  });

  it("drops a whole pack with a bad hash, broken JSON, no review, an unknown schema or the wrong id", () => {
    const text = packText(GOOD);
    expect(checkCopyPack(text, { sha256: "0".repeat(64), id: "test" })).toEqual({ ok: false, reason: "hash" });
    const broken = `${text.slice(0, -1)}`;
    expect(checkCopyPack(broken, { sha256: sha256Hex(broken), id: "test" })).toEqual({ ok: false, reason: "json" });
    const unreviewed = JSON.stringify({ schema: 1, id: "test", review: { en: REVIEW.en }, lines: GOOD });
    expect(checkCopyPack(unreviewed, { sha256: sha256Hex(unreviewed), id: "test" })).toEqual({ ok: false, reason: "schema" });
    const blankReviewer = JSON.stringify({ schema: 1, id: "test", review: { ...REVIEW, ar: { reviewedBy: " ", reviewedAt: "2026-12-01" } }, lines: GOOD });
    expect(checkCopyPack(blankReviewer, { sha256: sha256Hex(blankReviewer), id: "test" })).toEqual({ ok: false, reason: "schema" });
    expect(check(GOOD, { schema: 2 })).toEqual({ ok: false, reason: "version" });
    const other = packText(GOOD, {}, "other");
    expect(checkCopyPack(other, { sha256: sha256Hex(other), id: "test" })).toEqual({ ok: false, reason: "id" });
  });

  it("drops a line that fails the line schema on its own and keeps the rest of the pack (P-16)", () => {
    const malformed = [
      { id: "bad-surface", surface: "settings", family: "open", en: "A line for settings.", ar: "عبارة للإعدادات." },
      { id: "Wird-1", surface: "notification", family: "wird", en: "Upper case id. Today: {{step}}.", ar: "معرّف بحروف كبيرة. اليوم: {{step}}." },
      { id: "long", surface: "home", family: "open", en: "x".repeat(201), ar: "عبارة طويلة." },
      { id: "preds", surface: "home", family: "open", preds: ["am", "pm", "streak", "am", "pm"], en: "Too many preds.", ar: "شروط كثيرة." },
      { id: "family", surface: "home", family: "f".repeat(41), en: "A long family.", ar: "عائلة طويلة." },
      "not a line",
    ] as unknown as Line[];
    const result = check([...GOOD, ...malformed]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.lines.map((line) => line.key)).toEqual(GOOD.map((line) => copyPackKey("test", line.id)));
    expect(result.dropped).toEqual([
      { line: "bad-surface", rules: ["schema"] },
      { line: "Wird-1", rules: ["schema"] },
      { line: "long", rules: ["schema"] },
      { line: "preds", rules: ["schema"] },
      { line: "family", rules: ["schema"] },
      { line: "#11", rules: ["schema"] },
    ]);
  });

  it("drops banned words, waiting lines and religious text, and keeps the rest of the pack", () => {
    const result = check([
      ...GOOD,
      { id: "miss", surface: "home", family: "open", en: "I miss you when you are gone.", ar: "اشتقت إليك كثيرًا اليوم." },
      { id: "fail", surface: "home", family: "done", en: "No fail today. Nice.", ar: "لا فشل اليوم. جميل." },
      { id: "wait", surface: "home", family: "open", en: "I've been waiting all morning.", ar: "انتظرت طوال الصباح." },
      { id: "kept", surface: "session", family: "done", en: "I kept your spot warm.", ar: "أبقيتُ لك مكانك." },
      { id: "faith", surface: "home", family: "open", en: "Allah loves the steady ones.", ar: "الله يحب المداومين." },
      { id: "cite", surface: "session", family: "done", en: "As the hadith says, keep going.", ar: "كما في الحديث، استمر." },
      { id: "verse", surface: "home", family: "done", en: "One more verse in.", ar: "آية أخرى تمّت." },
    ]);
    expect(droppedRules(result, "miss")).toContain("banned");
    expect(droppedRules(result, "fail")).toContain("banned");
    expect(droppedRules(result, "wait")).toContain("waiting");
    expect(droppedRules(result, "kept")).toContain("waiting");
    expect(droppedRules(result, "faith")).toContain("religious-text");
    expect(droppedRules(result, "cite")).toContain("religious-text");
    expect(droppedRules(result, "verse")).toContain("religious-text");
    if (result.ok) expect(result.lines).toHaveLength(GOOD.length);
  });

  it("drops unknown variables, streak values without the streak predicate and malformed placeholders", () => {
    const result = check([
      { id: "buddy", surface: "notification", family: "wird", en: "With {{buddy}} today: {{step}}.", ar: "مع {{buddy}} اليوم: {{step}}." },
      { id: "hours", surface: "notification", family: "gain", en: "Only {{hours}} left: {{step}}.", ar: "بقي {{hours}}: {{step}}." },
      { id: "home-var", surface: "home", family: "open", en: "Today: {{step}}.", ar: "اليوم: {{step}}." },
      { id: "streak", surface: "notification", family: "wird", en: "Streak: {{days}}. Today: {{step}}.", ar: "السلسلة: {{days}}. اليوم: {{step}}." },
      { id: "brace", surface: "home", family: "open", en: "Curly {step} brace.", ar: "قوس {step} ناقص." },
    ]);
    expect(droppedRules(result, "buddy")).toContain("unknown-variable");
    expect(droppedRules(result, "hours")).toContain("unknown-variable");
    expect(droppedRules(result, "home-var")).toContain("unknown-variable");
    expect(droppedRules(result, "streak")).toContain("streak-predicate");
    expect(droppedRules(result, "brace")).toContain("placeholder");
    if (result.ok) expect(result.lines).toEqual([]);
  });

  it("drops over-length widget lines at worst-case values, and lines over the notification word limit", () => {
    const result = check([
      { id: "long", surface: "widget", family: "calm", en: "This widget line is far too long", ar: "هذه عبارة طويلة جدًا على الأداة" },
      { id: "step", surface: "widget", family: "steady", en: "A rather long prefix: {{step}}", ar: "بادئة طويلة بعض الشيء: {{step}}" },
      {
        id: "words",
        surface: "notification",
        family: "wird",
        en: "This morning line goes on and on with far too many words before the step: {{step}}.",
        ar: "عبارة صباحية طويلة جدًا تستمر وتستمر بكلمات كثيرة قبل الخطوة: {{step}}.",
      },
    ]);
    expect(droppedRules(result, "long")).toContain("widget-length");
    expect(droppedRules(result, "step")).toContain("widget-length");
    expect(droppedRules(result, "words")).toContain("word-limit");
  });

  it("drops lines in families that take no pack lines, with predicates the surface cannot evaluate, and markup", () => {
    const result = check([
      { id: "stake", surface: "notification", family: "graceStake", en: "Tonight: {{step}}.", ar: "الليلة: {{step}}." },
      { id: "kind", surface: "home", family: "open", preds: ["stake.grace"], en: "A line with a stake.", ar: "عبارة فيها رهان." },
      { id: "html", surface: "home", family: "open", en: "<b>Bold</b> move today.", ar: "<b>خطوة</b> جريئة اليوم." },
      { id: "link", surface: "home", family: "done", en: "Read more at https://example.org now.", ar: "المزيد على https://example.org الآن." },
      { id: "mixed", surface: "home", family: "done", en: "English only. تمّ", ar: "Arabic missing here." },
    ]);
    expect(droppedRules(result, "stake")).toContain("family");
    expect(droppedRules(result, "kind")).toContain("predicate");
    expect(droppedRules(result, "html")).toContain("unsafe-text");
    expect(droppedRules(result, "link")).toContain("unsafe-text");
    expect(droppedRules(result, "mixed")).toContain("language");
  });

  it("drops a repeat of a bundled Zayt line, a repeated line id, and lines past a motif cap", () => {
    const bundledDone = bundledLintLines().find((line) => line.key === "home.z.done1")!;
    const hops = Array.from({ length: 3 }, (_, index) => ({
      id: `hop-${index}`,
      surface: "home",
      family: "done",
      en: `Hop number ${index + 2} for the test.`,
      ar: `قفزة رقم ${["٢", "٣", "٤"][index]} للاختبار.`,
    }));
    const result = check([
      { id: "repeat", surface: "session", family: "done", en: bundledDone.en, ar: bundledDone.ar },
      GOOD[1],
      { ...GOOD[2], id: GOOD[1].id },
      ...hops,
    ]);
    expect(droppedRules(result, "repeat")).toContain("cross-surface-repeat");
    expect(droppedRules(result, GOOD[1].id)).toContain("duplicate-id");
    // The bank already has 12 hop lines in each locale (8.13), so every pack hop is over the cap.
    expect(MOTIF_CAP).toBe(12);
    for (const hop of hops) expect(droppedRules(result, hop.id)).toContain("motif-cap");
  });

  it("drops a line that repeats one from a pack listed earlier", () => {
    const first = packText(GOOD, {}, "first");
    const second = packText([{ ...GOOD[1], id: "again" }], {}, "second");
    const { results } = activateCopyPacks([
      { id: "first", sha256: sha256Hex(first), text: first },
      { id: "second", sha256: sha256Hex(second), text: second },
    ]);
    const later = results[1].check;
    expect(later.ok && later.dropped).toEqual([{ line: "again", rules: ["cross-surface-repeat"] }]);
  });

  it("parses a manifest and rejects one with an unsafe file name or hash", () => {
    const entry = { id: "2027-01", file: "2027-01.json", sha256: "a".repeat(64) };
    expect(parseCopyPackManifest(JSON.stringify({ version: 1, packs: [entry] }))).toEqual({ version: 1, packs: [entry] });
    expect(parseCopyPackManifest(JSON.stringify({ version: 1, packs: [{ ...entry, file: "../x.json" }] }))).toBeNull();
    expect(parseCopyPackManifest(JSON.stringify({ version: 1, packs: [{ ...entry, sha256: "xyz" }] }))).toBeNull();
    expect(parseCopyPackManifest("not json")).toBeNull();
  });
});

describe("pack lines in the pools (3.9, D-38)", () => {
  function activateGood() {
    const text = packText(GOOD);
    activateCopyPacks([{ id: "test", sha256: sha256Hex(text), text }]);
  }

  it("starts offline with the bundled pool only", () => {
    expect(activeCopyPackLines()).toEqual([]);
    for (const [surface, families] of Object.entries(COPY_PACK_FAMILIES)) {
      for (const family of families ?? []) expect(copyPackKeys(surface as never, family)).toEqual([]);
    }
    expect(copyMetaOf(copyPackKey("test", "open-a"))).toBeUndefined();
  });

  it("renders a pack line in both locales and exposes its metadata", () => {
    activateGood();
    const key = copyPackKey("test", "wird-a");
    expect(copyMetaOf(key)).toMatchObject({ surface: "notification", family: "wird", voice: "zayt" });
    expect(renderCopy(key, { step: { unit: "pages", pages: 1 } }, { language: "en" })).toBe("Sample drop for the test. Today: 1 page.");
    expect(copyTemplate(key, { language: "ar" })).toBe(GOOD[0].ar);
    expect(copyPackKeys("home", "open")).toEqual([copyPackKey("test", "open-a")]);
  });

  const MORNING: TemplateVars = { step: "pages:1", zayt: 1, awake: 1, am: 1, hasPlan: 1, adult: 1 };
  const NOW = new Date("2026-12-07T05:00:00Z");

  it("adds a pack line to the morning reminder pool, picked once the bundled lines were all shown", () => {
    const shownAll = (): { templateId: string; at: Date }[] => {
      const history: { templateId: string; at: Date }[] = [];
      for (let index = 0; index < 40; index += 1) {
        const chosen = chooseTemplate({ type: "wird_reminder", at: NOW, vars: MORNING, history, random: () => 0 });
        if (!chosen || chosen.id.startsWith("pack.")) break;
        history.push({ templateId: chosen.id, at: new Date(NOW.getTime() - 86_400_000) });
      }
      return history;
    };
    const bundledOnly = shownAll();
    expect(bundledOnly.every((use) => !use.templateId.startsWith("pack."))).toBe(true);
    activateGood();
    const chosen = chooseTemplate({ type: "wird_reminder", at: NOW, vars: MORNING, history: bundledOnly, random: () => 0 });
    expect(chosen?.id).toBe(copyPackKey("test", "wird-a"));
    const rendered = renderNotification(
      { type: "wird_reminder", templateId: chosen!.id, vars: MORNING },
      "ar",
      () => null,
    );
    expect(rendered.body).toBe("قطرة تجريبية للاختبار. اليوم: صفحة واحدة.");
  });

  it("keeps a pack line out of the pool while Zayt talks is off", () => {
    activateGood();
    const plain = { ...MORNING, zayt: undefined };
    for (let roll = 0; roll < 1; roll += 0.05) {
      const chosen = chooseTemplate({ type: "wird_reminder", at: NOW, vars: plain, history: [], random: () => roll });
      expect(chosen?.id.startsWith("pack.")).toBe(false);
    }
  });

  it("adds a pack line to the session-end done pool", () => {
    activateGood();
    const bundled = bundledLintLines()
      .filter((line) => line.key.startsWith("se.z.done"))
      .map((line) => line.key);
    const overview = seOverview([{ localDate: "2026-01-01", status: "done", fullMet: false }, ...seRun(SE_TODAY, 16)]);
    const model = sessionEndModel(seResult(overview), seContext({ speech: { today: {}, recent: bundled } }));
    expect(model.zayt?.speech?.key).toBe(copyPackKey("test", "session-a"));
  });

  it("adds a pack line to the widget's done pool", () => {
    activateGood();
    const shown = bundledLintLines()
      .filter((line) => line.key.startsWith("w.done.z"))
      .map((line) => ({ key: line.key, date: "2026-11-22" }));
    // Show streak off, so no milestone-eve line takes the done entry.
    const timeline = buildWidgetTimeline(widgetInput({ days: days("done", "2026-11-11", D), shown, showStreak: false }));
    const entry = entryAt(timeline, at(D, 15));
    expect(entry.state).toBe("done");
    expect(entry.line).toBe(GOOD[4].en);
  });
});

describe("the packs written for month 2 and month 3", () => {
  const root = path.resolve(__dirname, "../../content/copy-packs");
  const files = [
    ...fs.readdirSync(root).filter((name) => name.endsWith(".json")).map((name) => path.join(root, name)),
    ...fs.readdirSync(path.join(root, "drafts")).filter((name) => name.endsWith(".json")).map((name) => path.join(root, "drafts", name)),
  ];

  it("exist as drafts", () => {
    expect(files.map((file) => path.basename(file)).sort()).toEqual(expect.arrayContaining(["2027-01.json", "2027-02.json"]));
  });

  it("pass every device check together, with no dropped line, and add at least 6 lines per daily family per locale", () => {
    const packs = files.map((file) => {
      const pack = JSON.parse(fs.readFileSync(file, "utf8"));
      // A draft has no review yet; the check needs one, so a stand-in is added here only.
      const text = JSON.stringify({ ...pack, review: pack.review ?? REVIEW });
      return { id: pack.id as string, sha256: sha256Hex(text), text };
    });
    const { results, lines } = activateCopyPacks(packs);
    for (const { id, check: result } of results) expect({ id, result: result.ok ? result.dropped : result.reason }).toEqual({ id, result: [] });
    for (const pack of packs) {
      // A seasonal pack (GR1-06) keeps every line to its season, and the widget has no Hijri date.
      const seasonal = (JSON.parse(pack.text).lines as { preds?: string[] }[]).every((line) => line.preds?.includes("ramadan"));
      for (const [surface, families] of Object.entries(COPY_PACK_FAMILIES)) {
        if (seasonal && surface === "widget") continue;
        for (const family of families ?? []) {
          const count = lines.filter(
            (line) => line.key.startsWith(`pack.${pack.id}.`) && line.meta.surface === surface && line.meta.family === family,
          ).length;
          expect({ pack: pack.id, surface, family, enough: count >= 6 }).toEqual({ pack: pack.id, surface, family, enough: true });
        }
      }
    }
  });
});

describe("the draft Ramadan pack (GR1-06, D-38 seasonal pack)", () => {
  const file = path.resolve(__dirname, "../../content/copy-packs/drafts/ramadan-1448.json");
  const pack = JSON.parse(fs.readFileSync(file, "utf8")) as { id: string; review?: unknown; lines: { id: string; surface: string; preds?: string[] }[] };

  it("stays a draft with no review, and keeps every line to Ramadan, never on the widget", () => {
    expect(pack.review).toBeUndefined();
    expect(pack.lines.every((line) => line.preds?.includes("ramadan"))).toBe(true);
    expect(pack.lines.some((line) => line.surface === "widget")).toBe(false);
  });

  it("shows its lines only on dates in Ramadan, on Home and at session end", () => {
    const text = JSON.stringify({ ...pack, review: REVIEW });
    const { results, lines } = activateCopyPacks([{ id: pack.id, sha256: sha256Hex(text), text }]);
    expect(results[0].check.ok && results[0].check.dropped).toEqual([]);
    const session = lines.find((line) => line.key === `pack.${pack.id}.session-2`)!;
    expect(session.meta.preds).toEqual(["ramadan"]);

    // Session end: a stored pick of the pack line holds only while the date is in Ramadan.
    const key = session.key;
    const overview = seOverview([{ localDate: "2026-01-01", status: "done", fullMet: false }, ...seRun(SE_TODAY, 16)]);
    const speech = { today: { done: key }, recent: [] };
    expect(sessionEndModel(seResult(overview), seContext({ speech, ramadanDay: 12 })).zayt?.speech?.key).toBe(key);
    expect(sessionEndModel(seResult(overview), seContext({ speech, ramadanDay: null })).zayt?.speech?.key).not.toBe(key);

    // Notifications: the pack's morning lines join the pool only on dates the planner marks as Ramadan.
    const vars: TemplateVars = { step: "pages:1", zayt: 1, awake: 1, am: 1, hasPlan: 1, adult: 1 };
    const pool = (extra: TemplateVars) => {
      const ids = new Set<string>();
      for (let roll = 0; roll < 1; roll += 0.02) {
        const chosen = chooseTemplate({ type: "wird_reminder", at: new Date("2027-02-15T05:00:00Z"), vars: { ...vars, ...extra }, history: [], random: () => roll });
        if (chosen) ids.add(chosen.id);
      }
      return [...ids];
    };
    expect(pool({}).some((id) => id.startsWith(`pack.${pack.id}.`))).toBe(false);
    expect(pool({ ramadan: 1 }).some((id) => id.startsWith(`pack.${pack.id}.`))).toBe(true);
  });
});

describe("downloading packs (D-38)", () => {
  const MANIFEST_URL = "https://site.test/data/copy-packs/manifest.json";

  function server(packs: Readonly<Record<string, string>>, manifestOverride?: string) {
    const requests: string[] = [];
    const manifest =
      manifestOverride ??
      JSON.stringify({
        version: 20261201,
        packs: Object.entries(packs).map(([id, text]) => ({ id, file: `${id}.json`, sha256: sha256Hex(text) })),
      });
    const fetchText = async (url: string) => {
      requests.push(url);
      if (url === MANIFEST_URL) return manifest;
      const id = url.split("/").pop()!.replace(/\.json$/, "");
      if (packs[id] === undefined) throw new Error("404");
      return packs[id];
    };
    return { requests, fetchText };
  }

  const DAY = 86_400_000;
  const T0 = new Date("2026-12-01T09:00:00Z");

  it("downloads, caches and activates a pack, then waits a week before checking again", async () => {
    const store = await openOutboxDatabase();
    try {
      const pack = packText(GOOD);
      const site = server({ test: pack });
      const run = (now: Date) => refreshCopyPacks(store.db, { now, fetchText: site.fetchText, origin: "https://site.test" });
      expect(await run(T0)).toBe("updated");
      expect(site.requests).toEqual([MANIFEST_URL, "https://site.test/data/copy-packs/test.json"]);
      expect(copyPackKeys("home", "open")).toEqual([copyPackKey("test", "open-a")]);
      expect(await run(new Date(T0.getTime() + 6 * DAY))).toBe("fresh");
      expect(site.requests).toHaveLength(2);
      // A week later the manifest is read again; the unchanged pack is not downloaded again.
      expect(await run(new Date(T0.getTime() + 7 * DAY))).toBe("updated");
      expect(site.requests).toEqual([MANIFEST_URL, "https://site.test/data/copy-packs/test.json", MANIFEST_URL]);
      // Nothing synced.
      expect(store.sql.prepare("SELECT count(*) AS n FROM sync_queue").get()?.n).toBe(0);
      // A new process starts from the cache, offline.
      setCopyPackLines([]);
      await loadCopyPacks(store.db);
      expect(copyPackKeys("widget", "done")).toEqual([copyPackKey("test", "wdone-a")]);
    } finally {
      await store.close();
    }
  });

  it("drops and logs a pack whose hash does not match, and a pack's failing lines, keeping the rest", async () => {
    const store = await openOutboxDatabase();
    try {
      const good = packText([...GOOD, { id: "miss", surface: "home", family: "open", en: "I miss you.", ar: "اشتقت إليك." }]);
      const manifest = JSON.stringify({
        version: 1,
        packs: [
          { id: "test", file: "test.json", sha256: sha256Hex(good) },
          { id: "tampered", file: "tampered.json", sha256: "b".repeat(64) },
        ],
      });
      const site = server({ test: good, tampered: packText(GOOD, {}, "tampered") }, manifest);
      expect(await refreshCopyPacks(store.db, { now: T0, fetchText: site.fetchText, origin: "https://site.test" })).toBe("updated");
      expect(activeCopyPackLines().map((line) => line.key)).toEqual(GOOD.map((line) => copyPackKey("test", line.id)));
      const drops = await readEngagementLog(store.db, { kinds: ["copy_pack_drop"] });
      expect(drops.map((event) => [event.key, event.data])).toEqual(
        expect.arrayContaining([
          ["tampered", { reason: "hash" }],
          ["test", { lines: [{ line: "miss", rules: ["banned"] }] }],
        ]),
      );
      const cached = JSON.parse(
        (store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(COPY_PACKS_CACHE_KEY) as { value: string }).value,
      );
      expect(cached.packs.map((pack: { id: string }) => pack.id)).toEqual(["test"]);
    } finally {
      await store.close();
    }
  });

  it("keeps the bundled pool and waits a day after a failed check", async () => {
    const store = await openOutboxDatabase();
    try {
      const failing = async (url: string): Promise<string> => {
        throw new Error(`offline: ${url}`);
      };
      const run = (now: Date, fetchText: (url: string) => Promise<string> = failing) => refreshCopyPacks(store.db, { now, fetchText, origin: "https://site.test" });
      expect(await run(T0)).toBe("failed");
      expect(activeCopyPackLines()).toEqual([]);
      expect(await run(new Date(T0.getTime() + 12 * 3_600_000))).toBe("waiting");
      const site = server({ test: packText(GOOD) });
      expect(await run(new Date(T0.getTime() + DAY), site.fetchText)).toBe("updated");
    } finally {
      await store.close();
    }
  });

  it("drops a pack the manifest no longer lists", async () => {
    const store = await openOutboxDatabase();
    try {
      expect(await refreshCopyPacks(store.db, { now: T0, ...server({ test: packText(GOOD) }), origin: "https://site.test" })).toBe("updated");
      expect(activeCopyPackLines()).toHaveLength(GOOD.length);
      expect(
        await refreshCopyPacks(store.db, { now: new Date(T0.getTime() + 8 * DAY), ...server({}), origin: "https://site.test" }),
      ).toBe("updated");
      expect(activeCopyPackLines()).toEqual([]);
    } finally {
      await store.close();
    }
  });

  it("fetches nothing while the switch or Zayt talks is off, and switching off removes the packs at once", async () => {
    const store = await openOutboxDatabase();
    try {
      const site = server({ test: packText(GOOD) });
      const run = (now: Date) => refreshCopyPacks(store.db, { now, fetchText: site.fetchText, origin: "https://site.test" });
      store.sql.prepare("INSERT INTO user_settings (key, value, updated_at) VALUES (?, 'false', ?)").run(ZAYT_TALKS_KEY, T0.toISOString());
      expect(await run(T0)).toBe("off");
      expect(site.requests).toEqual([]);
      store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(ZAYT_TALKS_KEY);
      expect(await run(T0)).toBe("updated");
      expect(activeCopyPackLines()).toHaveLength(GOOD.length);

      store.sql.prepare("INSERT INTO user_settings (key, value, updated_at) VALUES (?, 'false', ?)").run(COPY_PACKS_KEY, T0.toISOString());
      await clearCopyPacks(store.db);
      expect(activeCopyPackLines()).toEqual([]);
      expect(store.sql.prepare("SELECT count(*) AS n FROM user_settings WHERE key = ?").get(COPY_PACKS_CACHE_KEY)?.n).toBe(0);
      expect(await run(new Date(T0.getTime() + 30 * DAY))).toBe("off");
      expect(site.requests).toHaveLength(2);
    } finally {
      await store.close();
    }
  });
});
