/**
 * WP-28 copy packs (D-38, P-16) and WP-15 copy bank lint, deleted keys (8.12), Arabic address forms,
 * rendered review set (copy-rendered.json), and earn-back paths (8.2.9).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { copyTemplate, renderCopy, type CopyValues } from "@/lib/engagement/copy";
import { lintCopy, MOTIF_CAP, motifCounts, RELIGIOUS_TEXT_ALLOWED, type LintLine } from "@/lib/engagement/copy-lint";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
import { activeCopyPackLines, copyMetaOf, copyPackKeys, setCopyPackLines } from "@/lib/engagement/copy-pack-registry";
import { activateCopyPacks, bundledLintLines, checkCopyPack, COPY_PACK_FAMILIES, copyPackKey, parseCopyPackManifest, type CopyPackCheck } from "@/lib/engagement/copy-packs";
import { clearCopyPacks, COPY_PACKS_CACHE_KEY, loadCopyPacks, refreshCopyPacks } from "@/lib/engagement/copy-packs-load";
import { earnBackPathFor, type EarnBackPathKey } from "@/lib/engagement/earn-back-path";
import { readEngagementLog } from "@/lib/engagement/log";
import { sessionEndModel } from "@/lib/engagement/session-end";
import { COPY_PACKS_KEY, ZAYT_TALKS_KEY } from "@/lib/habit/settings";
import { strings } from "@/lib/i18n/strings";
import { chooseTemplate, renderNotification, type TemplateVars } from "@/lib/notifications/templates";
import { sha256Hex } from "@/lib/sha256";
import { buildWidgetTimeline } from "@/lib/widget/timeline";
import { openOutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { SE_TODAY, seContext, seOverview, seResult, seRun } from "@/tests/jest/session-end-fixture";
import { at, D, days, entryAt, widgetInput } from "../jest/widget-input";

const EN = strings.en as Readonly<Record<string, string>>;
const AR = strings.ar as Readonly<Record<string, string>>;
const REVIEW = { en: { reviewedBy: "Test editor", reviewedAt: "2026-12-01" }, ar: { reviewedBy: "Test native reviewer", reviewedAt: "2026-12-01" } };
type Line = Readonly<{ id: string; surface: string; family: string; preds?: readonly string[]; en: string; ar: string; arF?: string }>;
const GOOD: readonly Line[] = [
  { id: "wird-a", surface: "notification", family: "wird", en: "Sample drop for the test. Today: {{step}}.", ar: "قطرة تجريبية للاختبار. اليوم: {{step}}." },
  { id: "open-a", surface: "home", family: "open", en: "A test line for the open day.", ar: "عبارة اختبار ليوم مفتوح." },
  { id: "done-a", surface: "home", family: "done", en: "A test line for a done day.", ar: "عبارة اختبار ليوم تمّ." },
  { id: "session-a", surface: "session", family: "done", en: "A test line after the session.", ar: "عبارة اختبار بعد الجلسة." },
  { id: "wdone-a", surface: "widget", family: "done", en: "Test line, done", ar: "عبارة اختبار، تمّ" },
];
const packText = (lines: readonly Line[], extra: Record<string, unknown> = {}, id = "test") => JSON.stringify({ schema: 1, id, review: REVIEW, lines, ...extra });
const checkPack = (lines: readonly Line[], extra: Record<string, unknown> = {}, id = "test"): CopyPackCheck => {
  const text = packText(lines, extra, id);
  return checkCopyPack(text, { sha256: sha256Hex(text), id });
};
const droppedRules = (r: CopyPackCheck, lineId: string): readonly string[] => {
  if (!r.ok) throw new Error(`pack rejected: ${r.reason}`);
  return r.dropped.find((d) => d.line === lineId)?.rules ?? [];
};

afterEach(() => setCopyPackLines([]));

describe("copy packs (WP-28, D-38, P-16)", () => {
  it("sha256Hex, pack/line/manifest validation, lint drops, repeats, and motif caps", () => {
    for (const s of ["", "abc", "قطرة جديدة ليوم جديد", "x".repeat(55), "y".repeat(56), "z".repeat(64), packText(GOOD).repeat(7)]) {
      expect(sha256Hex(s)).toBe(crypto.createHash("sha256").update(s, "utf8").digest("hex"));
    }

    const ok = checkPack(GOOD);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.dropped).toEqual([]);
      expect(ok.lines.map((l) => l.key)).toEqual(GOOD.map((l) => copyPackKey("test", l.id)));
      expect(ok.lines.every((l) => l.meta.voice === "zayt")).toBe(true);
    }

    const txt = packText(GOOD);
    const broken = txt.slice(0, -1);
    const unrev = JSON.stringify({ schema: 1, id: "test", review: { en: REVIEW.en }, lines: GOOD });
    const blank = JSON.stringify({ schema: 1, id: "test", review: { ...REVIEW, ar: { reviewedBy: " ", reviewedAt: "2026-12-01" } }, lines: GOOD });
    const other = packText(GOOD, {}, "other");
    expect([
      checkCopyPack(txt, { sha256: "0".repeat(64), id: "test" }),
      checkCopyPack(broken, { sha256: sha256Hex(broken), id: "test" }),
      checkCopyPack(unrev, { sha256: sha256Hex(unrev), id: "test" }),
      checkCopyPack(blank, { sha256: sha256Hex(blank), id: "test" }),
      checkPack(GOOD, { schema: 2 }),
      checkCopyPack(other, { sha256: sha256Hex(other), id: "test" }),
    ]).toEqual([{ ok: false, reason: "hash" }, { ok: false, reason: "json" }, { ok: false, reason: "schema" }, { ok: false, reason: "schema" }, { ok: false, reason: "version" }, { ok: false, reason: "id" }]);

    const malformed = checkPack([
      ...GOOD,
      { id: "bad-surface", surface: "settings", family: "open", en: "A line for settings.", ar: "عبارة للإعدادات." },
      { id: "Wird-1", surface: "notification", family: "wird", en: "Upper case id. Today: {{step}}.", ar: "معرّف بحروف كبيرة. اليوم: {{step}}." },
      { id: "long", surface: "home", family: "open", en: "x".repeat(201), ar: "عبارة طويلة." },
      { id: "preds", surface: "home", family: "open", preds: ["am", "pm", "streak", "am", "pm"], en: "Too many preds.", ar: "شروط كثيرة." },
      { id: "family", surface: "home", family: "f".repeat(41), en: "A long family.", ar: "عائلة طويلة." },
      "not a line" as unknown as Line,
    ]);
    expect(malformed.ok).toBe(true);
    if (malformed.ok) {
      expect(malformed.lines.map((l) => l.key)).toEqual(GOOD.map((l) => copyPackKey("test", l.id)));
      expect(malformed.dropped).toEqual([
        { line: "bad-surface", rules: ["schema"] }, { line: "Wird-1", rules: ["schema"] }, { line: "long", rules: ["schema"] },
        { line: "preds", rules: ["schema"] }, { line: "family", rules: ["schema"] }, { line: "#11", rules: ["schema"] },
      ]);
    }

    const contentDrops = checkPack([
      ...GOOD,
      { id: "miss", surface: "home", family: "open", en: "I miss you when you are gone.", ar: "اشتقت إليك كثيرًا اليوم." },
      { id: "fail", surface: "home", family: "done", en: "No fail today. Nice.", ar: "لا فشل اليوم. جميل." },
      { id: "wait", surface: "home", family: "open", en: "I've been waiting all morning.", ar: "انتظرت طوال الصباح." },
      { id: "kept", surface: "session", family: "done", en: "I kept your spot warm.", ar: "أبقيتُ لك مكانك." },
      { id: "faith", surface: "home", family: "open", en: "Allah loves the steady ones.", ar: "الله يحب المداومين." },
      { id: "cite", surface: "session", family: "done", en: "As the hadith says, keep going.", ar: "كما في الحديث، استمر." },
      { id: "verse", surface: "home", family: "done", en: "One more verse in.", ar: "آية أخرى تمّت." },
    ]);
    for (const [id, rule] of [["miss", "banned"], ["fail", "banned"], ["wait", "waiting"], ["kept", "waiting"], ["faith", "religious-text"], ["cite", "religious-text"], ["verse", "religious-text"]] as const) {
      expect(droppedRules(contentDrops, id)).toContain(rule);
    }
    if (contentDrops.ok) expect(contentDrops.lines).toHaveLength(GOOD.length);

    const varDrops = checkPack([
      { id: "buddy", surface: "notification", family: "wird", en: "With {{buddy}} today: {{step}}.", ar: "مع {{buddy}} اليوم: {{step}}." },
      { id: "hours", surface: "notification", family: "gain", en: "Only {{hours}} left: {{step}}.", ar: "بقي {{hours}}: {{step}}." },
      { id: "home-var", surface: "home", family: "open", en: "Today: {{step}}.", ar: "اليوم: {{step}}." },
      { id: "streak", surface: "notification", family: "wird", en: "Streak: {{days}}. Today: {{step}}.", ar: "السلسلة: {{days}}. اليوم: {{step}}." },
      { id: "brace", surface: "home", family: "open", en: "Curly {step} brace.", ar: "قوس {step} ناقص." },
      { id: "long", surface: "widget", family: "calm", en: "This widget line is far too long", ar: "هذه عبارة طويلة جدًا على الأداة" },
      { id: "step", surface: "widget", family: "steady", en: "A rather long prefix: {{step}}", ar: "بادئة طويلة بعض الشيء: {{step}}" },
      { id: "words", surface: "notification", family: "wird", en: "This morning line goes on and on with far too many words before the step: {{step}}.", ar: "عبارة صباحية طويلة جدًا تستمر وتستمر بكلمات كثيرة قبل الخطوة: {{step}}." },
      { id: "stake", surface: "notification", family: "graceStake", en: "Tonight: {{step}}.", ar: "الليلة: {{step}}." },
      { id: "kind", surface: "home", family: "open", preds: ["stake.grace"], en: "A line with a stake.", ar: "عبارة فيها رهان." },
      { id: "html", surface: "home", family: "open", en: "<b>Bold</b> move today.", ar: "<b>خطوة</b> جريئة اليوم." },
      { id: "link", surface: "home", family: "done", en: "Read more at https://example.org now.", ar: "المزيد على https://example.org الآن." },
      { id: "mixed", surface: "home", family: "done", en: "English only. تمّ", ar: "Arabic missing here." },
    ]);
    for (const [id, rule] of [
      ["buddy", "unknown-variable"], ["hours", "unknown-variable"], ["home-var", "unknown-variable"],
      ["streak", "streak-predicate"], ["brace", "placeholder"], ["long", "widget-length"], ["step", "widget-length"],
      ["words", "word-limit"], ["stake", "family"], ["kind", "predicate"], ["html", "unsafe-text"],
      ["link", "unsafe-text"], ["mixed", "language"],
    ] as const) expect(droppedRules(varDrops, id)).toContain(rule);
    if (varDrops.ok) expect(varDrops.lines).toEqual([]);

    const bundledDone = bundledLintLines().find((l) => l.key === "home.z.done1")!;
    const hops = [0, 1, 2].map((i) => ({ id: `hop-${i}`, surface: "home", family: "done", en: `Hop number ${i + 2} for the test.`, ar: `قفزة رقم ${["٢", "٣", "٤"][i]} للاختبار.` }));
    const dupCheck = checkPack([{ id: "repeat", surface: "session", family: "done", en: bundledDone.en, ar: bundledDone.ar }, GOOD[1], { ...GOOD[2], id: GOOD[1].id }, ...hops]);
    expect(droppedRules(dupCheck, "repeat")).toContain("cross-surface-repeat");
    expect(droppedRules(dupCheck, GOOD[1].id)).toContain("duplicate-id");
    expect(MOTIF_CAP).toBe(12);
    for (const h of hops) expect(droppedRules(dupCheck, h.id)).toContain("motif-cap");

    const [p1, p2] = [packText(GOOD, {}, "first"), packText([{ ...GOOD[1], id: "again" }], {}, "second")];
    const later = activateCopyPacks([{ id: "first", sha256: sha256Hex(p1), text: p1 }, { id: "second", sha256: sha256Hex(p2), text: p2 }]).results[1].check;
    expect(later.ok && later.dropped).toEqual([{ line: "again", rules: ["cross-surface-repeat"] }]);

    const entry = { id: "2027-01", file: "2027-01.json", sha256: "a".repeat(64) };
    expect(parseCopyPackManifest(JSON.stringify({ version: 1, packs: [entry] }))).toEqual({ version: 1, packs: [entry] });
    expect([
      parseCopyPackManifest(JSON.stringify({ version: 1, packs: [{ ...entry, file: "../x.json" }] })),
      parseCopyPackManifest(JSON.stringify({ version: 1, packs: [{ ...entry, sha256: "xyz" }] })),
      parseCopyPackManifest("not json"),
    ]).toEqual([null, null, null]);
  });

  it("integrates pack lines into notification, session-end, and widget pools when Zayt talks is on", () => {
    expect(activeCopyPackLines()).toEqual([]);
    for (const [s, fams] of Object.entries(COPY_PACK_FAMILIES)) for (const f of fams ?? []) expect(copyPackKeys(s as never, f)).toEqual([]);
    expect(copyMetaOf(copyPackKey("test", "open-a"))).toBeUndefined();

    const MORNING: TemplateVars = { step: "pages:1", zayt: 1, awake: 1, am: 1, hasPlan: 1, adult: 1 };
    const NOW = new Date("2026-12-07T05:00:00Z");
    const bundledOnly: { templateId: string; at: Date }[] = [];
    for (let i = 0; i < 40; i += 1) {
      const c = chooseTemplate({ type: "wird_reminder", at: NOW, vars: MORNING, history: bundledOnly, random: () => 0 });
      if (!c || c.id.startsWith("pack.")) break;
      bundledOnly.push({ templateId: c.id, at: new Date(NOW.getTime() - 86_400_000) });
    }
    expect(bundledOnly.every((u) => !u.templateId.startsWith("pack."))).toBe(true);

    const text = packText(GOOD);
    activateCopyPacks([{ id: "test", sha256: sha256Hex(text), text }]);
    const key = copyPackKey("test", "wird-a");
    expect(copyMetaOf(key)).toMatchObject({ surface: "notification", family: "wird", voice: "zayt" });
    expect(renderCopy(key, { step: { unit: "pages", pages: 1 } }, { language: "en" })).toBe("Sample drop for the test. Today: 1 page.");
    expect(copyTemplate(key, { language: "ar" })).toBe(GOOD[0].ar);
    expect(copyPackKeys("home", "open")).toEqual([copyPackKey("test", "open-a")]);

    const chosen = chooseTemplate({ type: "wird_reminder", at: NOW, vars: MORNING, history: bundledOnly, random: () => 0 });
    expect(chosen?.id).toBe(key);
    expect(renderNotification({ type: "wird_reminder", templateId: chosen!.id, vars: MORNING }, "ar", () => null).body).toBe("قطرة تجريبية للاختبار. اليوم: صفحة واحدة.");

    const plain = { ...MORNING, zayt: undefined };
    for (let roll = 0; roll < 1; roll += 0.05) expect(chooseTemplate({ type: "wird_reminder", at: NOW, vars: plain, history: [], random: () => roll })?.id.startsWith("pack.")).toBe(false);

    const overview = seOverview([{ localDate: "2026-01-01", status: "done", fullMet: false }, ...seRun(SE_TODAY, 16)]);
    const recent = bundledLintLines().filter((l) => l.key.startsWith("se.z.done")).map((l) => l.key);
    expect(sessionEndModel(seResult(overview), seContext({ speech: { today: {}, recent } })).zayt?.speech?.key).toBe(copyPackKey("test", "session-a"));

    const shown = bundledLintLines().filter((l) => l.key.startsWith("w.done.z")).map((l) => ({ key: l.key, date: "2026-11-22" }));
    const entry = entryAt(buildWidgetTimeline(widgetInput({ days: days("done", "2026-11-11", D), shown, showStreak: false })), at(D, 15));
    expect([entry.state, entry.line]).toEqual(["done", GOOD[4].en]);
  });

  it("checks shipped/draft packs (month 2, month 3, Ramadan seasonal pack)", () => {
    const root = path.resolve(__dirname, "../../content/copy-packs");
    const files = [
      ...fs.readdirSync(root).filter((n) => n.endsWith(".json")).map((n) => path.join(root, n)),
      ...fs.readdirSync(path.join(root, "drafts")).filter((n) => n.endsWith(".json")).map((n) => path.join(root, "drafts", n)),
    ];
    expect(files.map((f) => path.basename(f)).sort()).toEqual(expect.arrayContaining(["2027-01.json", "2027-02.json"]));
    const packs = files.map((file) => {
      const pack = JSON.parse(fs.readFileSync(file, "utf8"));
      const text = JSON.stringify({ ...pack, review: pack.review ?? REVIEW });
      return { id: pack.id as string, sha256: sha256Hex(text), text };
    });
    const { results, lines } = activateCopyPacks(packs);
    for (const { id, check } of results) expect({ id, result: check.ok ? check.dropped : check.reason }).toEqual({ id, result: [] });
    for (const pack of packs) {
      const seasonal = (JSON.parse(pack.text).lines as { preds?: string[] }[]).every((l) => l.preds?.includes("ramadan"));
      for (const [surface, families] of Object.entries(COPY_PACK_FAMILIES)) {
        if (seasonal && surface === "widget") continue;
        for (const family of families ?? []) {
          const count = lines.filter((l) => l.key.startsWith(`pack.${pack.id}.`) && l.meta.surface === surface && l.meta.family === family).length;
          expect({ pack: pack.id, surface, family, enough: count >= 6 }).toEqual({ pack: pack.id, surface, family, enough: true });
        }
      }
    }

    const ramFile = path.resolve(__dirname, "../../content/copy-packs/drafts/ramadan-1448.json");
    const ramPack = JSON.parse(fs.readFileSync(ramFile, "utf8")) as { id: string; review?: unknown; lines: { id: string; surface: string; preds?: string[] }[] };
    expect(ramPack.review).toBeUndefined();
    expect(ramPack.lines.every((l) => l.preds?.includes("ramadan"))).toBe(true);
    expect(ramPack.lines.some((l) => l.surface === "widget")).toBe(false);
    const ramText = JSON.stringify({ ...ramPack, review: REVIEW });
    const ramAct = activateCopyPacks([{ id: ramPack.id, sha256: sha256Hex(ramText), text: ramText }]);
    expect(ramAct.results[0].check.ok && ramAct.results[0].check.dropped).toEqual([]);
    const sess = ramAct.lines.find((l) => l.key === `pack.${ramPack.id}.session-2`)!;
    expect(sess.meta.preds).toEqual(["ramadan"]);
    const overview = seOverview([{ localDate: "2026-01-01", status: "done", fullMet: false }, ...seRun(SE_TODAY, 16)]);
    const speech = { today: { done: sess.key }, recent: [] };
    expect(sessionEndModel(seResult(overview), seContext({ speech, ramadanDay: 12 })).zayt?.speech?.key).toBe(sess.key);
    expect(sessionEndModel(seResult(overview), seContext({ speech, ramadanDay: null })).zayt?.speech?.key).not.toBe(sess.key);

    const vars: TemplateVars = { step: "pages:1", zayt: 1, awake: 1, am: 1, hasPlan: 1, adult: 1 };
    const pool = (extra: TemplateVars) => {
      const ids = new Set<string>();
      for (let r = 0; r < 1; r += 0.02) {
        const c = chooseTemplate({ type: "wird_reminder", at: new Date("2027-02-15T05:00:00Z"), vars: { ...vars, ...extra }, history: [], random: () => r });
        if (c) ids.add(c.id);
      }
      return [...ids];
    };
    expect(pool({}).some((id) => id.startsWith(`pack.${ramPack.id}.`))).toBe(false);
    expect(pool({ ramadan: 1 }).some((id) => id.startsWith(`pack.${ramPack.id}.`))).toBe(true);
  });

  it("downloads, caches, waits a week/day on failure, drops tampered/removed packs, and respects switches", async () => {
    const MANIFEST_URL = "https://site.test/data/copy-packs/manifest.json";
    const DAY = 86_400_000;
    const T0 = new Date("2026-12-01T09:00:00Z");
    const makeServer = (packs: Readonly<Record<string, string>>, manifestOverride?: string) => {
      const requests: string[] = [];
      const manifest = manifestOverride ?? JSON.stringify({ version: 20261201, packs: Object.entries(packs).map(([id, text]) => ({ id, file: `${id}.json`, sha256: sha256Hex(text) })) });
      const fetchText = async (url: string) => {
        requests.push(url);
        if (url === MANIFEST_URL) return manifest;
        const id = url.split("/").pop()!.replace(/\.json$/, "");
        if (packs[id] === undefined) throw new Error("404");
        return packs[id];
      };
      return { requests, fetchText };
    };

    const withStore = async (fn: (s: Awaited<ReturnType<typeof openOutboxDatabase>>) => Promise<void>) => {
      const s = await openOutboxDatabase();
      try { await fn(s); } finally { await s.close(); setCopyPackLines([]); }
    };

    await withStore(async (store) => {
      const site = makeServer({ test: packText(GOOD) });
      const run = (now: Date) => refreshCopyPacks(store.db, { now, fetchText: site.fetchText, origin: "https://site.test" });
      expect(await run(T0)).toBe("updated");
      expect(site.requests).toEqual([MANIFEST_URL, "https://site.test/data/copy-packs/test.json"]);
      expect(copyPackKeys("home", "open")).toEqual([copyPackKey("test", "open-a")]);
      expect(await run(new Date(T0.getTime() + 6 * DAY))).toBe("fresh");
      expect(site.requests).toHaveLength(2);
      expect(await run(new Date(T0.getTime() + 7 * DAY))).toBe("updated");
      expect(site.requests).toEqual([MANIFEST_URL, "https://site.test/data/copy-packs/test.json", MANIFEST_URL]);
      expect(store.sql.prepare("SELECT count(*) AS n FROM sync_queue").get()?.n).toBe(0);
      setCopyPackLines([]);
      await loadCopyPacks(store.db);
      expect(copyPackKeys("widget", "done")).toEqual([copyPackKey("test", "wdone-a")]);
      expect(await refreshCopyPacks(store.db, { now: new Date(T0.getTime() + 15 * DAY), ...makeServer({}), origin: "https://site.test" })).toBe("updated");
      expect(activeCopyPackLines()).toEqual([]);
    });

    await withStore(async (store) => {
      const good = packText([...GOOD, { id: "miss", surface: "home", family: "open", en: "I miss you.", ar: "اشتقت إليك." }]);
      const manifest = JSON.stringify({ version: 1, packs: [{ id: "test", file: "test.json", sha256: sha256Hex(good) }, { id: "tampered", file: "tampered.json", sha256: "b".repeat(64) }] });
      const site = makeServer({ test: good, tampered: packText(GOOD, {}, "tampered") }, manifest);
      expect(await refreshCopyPacks(store.db, { now: T0, fetchText: site.fetchText, origin: "https://site.test" })).toBe("updated");
      expect(activeCopyPackLines().map((l) => l.key)).toEqual(GOOD.map((l) => copyPackKey("test", l.id)));
      const drops = await readEngagementLog(store.db, { kinds: ["copy_pack_drop"] });
      expect(drops.map((e) => [e.key, e.data])).toEqual(expect.arrayContaining([["tampered", { reason: "hash" }], ["test", { lines: [{ line: "miss", rules: ["banned"] }] }]]));
      const cached = JSON.parse((store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(COPY_PACKS_CACHE_KEY) as { value: string }).value);
      expect(cached.packs.map((p: { id: string }) => p.id)).toEqual(["test"]);
    });

    await withStore(async (store) => {
      const fail = async (url: string): Promise<string> => { throw new Error(`offline: ${url}`); };
      expect(await refreshCopyPacks(store.db, { now: T0, fetchText: fail, origin: "https://site.test" })).toBe("failed");
      expect(activeCopyPackLines()).toEqual([]);
      expect(await refreshCopyPacks(store.db, { now: new Date(T0.getTime() + 12 * 3_600_000), fetchText: fail, origin: "https://site.test" })).toBe("waiting");
      expect(await refreshCopyPacks(store.db, { now: new Date(T0.getTime() + DAY), fetchText: makeServer({ test: packText(GOOD) }).fetchText, origin: "https://site.test" })).toBe("updated");
    });

    await withStore(async (store) => {
      const site = makeServer({ test: packText(GOOD) });
      const run = (now: Date) => refreshCopyPacks(store.db, { now, fetchText: site.fetchText, origin: "https://site.test" });
      store.sql.prepare("INSERT INTO user_settings (key, value, updated_at) VALUES (?, 'false', ?)").run(ZAYT_TALKS_KEY, T0.toISOString());
      expect([await run(T0), site.requests]).toEqual(["off", []]);
      store.sql.prepare("DELETE FROM user_settings WHERE key = ?").run(ZAYT_TALKS_KEY);
      expect(await run(T0)).toBe("updated");
      expect(activeCopyPackLines()).toHaveLength(GOOD.length);
      store.sql.prepare("INSERT INTO user_settings (key, value, updated_at) VALUES (?, 'false', ?)").run(COPY_PACKS_KEY, T0.toISOString());
      await clearCopyPacks(store.db);
      expect([activeCopyPackLines(), store.sql.prepare("SELECT count(*) AS n FROM user_settings WHERE key = ?").get(COPY_PACKS_CACHE_KEY)?.n, await run(new Date(T0.getTime() + 30 * DAY)), site.requests.length]).toEqual([[], 0, "off", 2]);
    });
  });
});

describe("copy bank lint, deleted keys, rendering, review fixture, and earn-back paths (WP-15)", () => {
  const bankLines = (): LintLine[] => Object.entries(COPY_META).map(([key, meta]) => ({
    key, en: EN[key], ar: AR[key], ...(AR[`${key}__f`] !== undefined ? { arF: AR[`${key}__f`] } : {}), meta: meta as CopyMeta,
  }));

  it("validates bank keys, lint rules, motif caps, deleted keys, religious allow-list, deployed strings, ar_f, and variable rendering", () => {
    const lines = bankLines();
    expect(lines.filter((l) => !l.en || !l.ar).map((l) => l.key)).toEqual([]);
    expect(lintCopy(lines)).toEqual([]);
    for (const [motif, counts] of Object.entries(motifCounts(lines))) expect({ motif, ok: counts.en <= 12 && counts.ar <= 12 }).toEqual({ motif, ok: true });

    const DELETED_KEYS = [
      "habitMilestoneLine", "habitMilestoneSmall", "habitExtraDone", "habitExtraConnect", "habitEarnBack", "notifTitleRemindLater",
      ...Array.from({ length: 13 }, (_, i) => `notifTWird${i + 1}`), ...Array.from({ length: 12 }, (_, i) => `notifTRisk${i + 1}`),
      ...Array.from({ length: 8 }, (_, i) => `notifTLater${i + 1}`), ...Array.from({ length: 8 }, (_, i) => `notifTLate${i + 1}`),
      ...Array.from({ length: 9 }, (_, i) => `notifTMakeUp${i + 1}`), ...Array.from({ length: 8 }, (_, i) => `notifTGrace${i + 1}`),
      ...Array.from({ length: 8 }, (_, i) => `notifTEarn${i + 1}`), "notifTKahf5", "notifTKahf6", "notifTKahf7", "notifTKahf8",
      ...Array.from({ length: 11 }, (_, i) => `notifTBack${i + 1}`),
      ...["FreshStartHeadline", "OpenHeadline", "MakeUpHeadline", "EarnBackHeadline", "EarnBackHeadlinePlain", "EarnBackDoneHeadline", "EarnBackDoneHeadlinePlain",
        "SafeHeadline", "KeptHeadline", "PausedHeadline", "BeginDetail", "FreshStartDetail", "EveningDetail", "EarnBackDetail", "EarnBackDetailPlain",
        "EarnBackDoneDetail", "EarnBackDoneDetailPlain", "SafeDetail", "KeptDetail", "PausedDetail", "GraceUsedNote", "LineBegin", "LineCalm", "LineDay",
        "LineSteady", "LineNudge", "LineNudgePlain", "LineNudge2", "LineNudge2Plain", "LineUrgent", "LineUrgentPlain", "LineUrgent2", "LineCritical",
        "LineCritical2", "LineCritical2Plain", "LineLast", "LineLast2", "LineLast2Plain", "LineMakeUpLast", "LineFresh", "LineFresh2", "LineSafe", "LineDone"].map((n) => `widget${n}`),
      "habitStreakDays", "habitMinimumProgress", "habitExcuseRemove", "habitWirdComplete", "habitStrengthenNow", "habitCalendarTitle",
      "habitSteadyWeeks", "habitCurrent", "habitWirdDaysMonth", "notifPrayerTimesMissing",
    ];
    expect(DELETED_KEYS.filter((k) => k in EN || k in AR)).toEqual([]);
    expect([...RELIGIOUS_TEXT_ALLOWED].sort()).toEqual(["habitExcuseHadith", "habitExcuseShifa", "habitMenstruationNote", "habitStruggleReward", "se.khatm.dua"].sort());
    for (const k of RELIGIOUS_TEXT_ALLOWED) expect({ k, present: k in EN && k in AR }).toEqual({ k, present: true });

    const deployed = [
      "habitKeptToday", "habitMinimumMet", "habitBreakSubtitle", "habitSettingsMinimumHint", "notifTypeGraceHint",
      "habitMadeUp", "habitMilestoneTitle", "habitExcusedToday", "habitGraceUsed", "habitFreshStart", "habitFreshStartMonday",
      "habitSettingsZaytHint", "habitRestSuggestion", "habitWeakSpotNote", "habitSettingsWeakSpotsHint", "notifTypeRemindLater",
      "notifActionRemindLater", "notifTypeLate", "notifTypeLateHint", "notifPermissionReasonPrayer", "notifPermissionReasonClock",
      "notifLimitsNote", "progressCurrentConsistency", "progressHelpLongestConsistency",
    ].map((key) => ({ key, en: EN[key], ar: AR[key], meta: { surface: "settings", family: key, voice: "plain" } as CopyMeta }));
    expect(lintCopy(deployed, [...lines, ...deployed])).toEqual([]);
    for (const k of ["habitRestSuggestion", "habitWeakSpotNote", "habitSettingsWeakSpotsHint"]) expect(AR[k]).not.toMatch(/تَ/);
    for (const k of ["habitKeptToday", "habitMinimumMet", "habitBreakSubtitle", "habitExcusedToday", "habitGraceUsed"]) expect(AR[k]).not.toMatch(/محفوظة|يحفظ|حفظ/);

    const marked = Object.entries(COPY_META).filter(([, m]) => (m as CopyMeta).feminine).map(([k]) => k).sort();
    expect(Object.keys(AR).filter((k) => k.endsWith("__f")).map((k) => k.slice(0, -3)).sort()).toEqual(marked);
    expect(marked).toEqual(["home.hijri.unsure", "se.z.tier"]);
    expect([
      renderCopy("se.z.tier", {}, { language: "ar", address: "f" }), renderCopy("se.z.tier", {}, { language: "ar", address: "m" }),
      renderCopy("se.z.tier", {}, { language: "ar" }), renderCopy("se.z.tier", {}, { language: "en", address: "f" }),
    ]).toEqual(["حركة جديدة: انظري إليّ الآن.", "حركة جديدة: انظر إليّ الآن.", "حركة جديدة: انظر إليّ الآن.", "New trick unlocked: watch this."]);

    const [ar, en] = [{ language: "ar" } as const, { language: "en" } as const];
    expect([
      renderCopy("se.goal.option", { days: 1 }, ar), renderCopy("se.goal.option", { days: 2 }, ar),
      renderCopy("se.goal.option", { days: 11 }, ar), renderCopy("home.eve", { milestoneDays: 2 }, ar),
      renderCopy("rules.minimum", { minimum: { unit: "pages", pages: 1 } }, ar),
      renderCopy("rules.minimum", { minimum: { unit: "pages", pages: 2 } }, ar),
      renderCopy("rules.minimum", { minimum: { unit: "minutes", minutes: 5 } }, ar),
      renderCopy("rules.minimum", { minimum: { unit: "pages", pages: 0.5 } }, ar),
      renderCopy("notifTEarnP1", { days: 12, path: "Your wird today, and it's back." }, en),
      renderCopy("notifTEarnP1", { days: 12, path: "الوِرد اليوم، وتعود السلسلة." }, ar),
      renderCopy("notifTEarnP1", { days: 12 }, en),
      renderCopy("home.lifetime", { lifetime: 214 }, en), renderCopy("home.lifetime", { lifetime: 1 }, en), renderCopy("home.lifetime", { lifetime: 214 }, ar),
      renderCopy("home.buddy.row", { buddy: "Fatima Abdulrahman Al-Hashimi" }, ar),
      renderCopy("home.reason", { reason: EN["se.reason.s2"] }, en),
      renderCopy("home.reason", { reason: "x".repeat(85) }, en),
      renderCopy("home.month.new", { month: 12, target: 24 }, ar),
      renderCopy("home.month.new", { month: 7, target: 24 }, ar),
      renderCopy("home.month.new", { month: 11, target: 24 }, en),
    ]).toEqual([
      "أنوي المواظبة على وِردي يومًا واحدًا إن شاء الله", "أنوي المواظبة على وِردي يومين إن شاء الله",
      "أنوي المواظبة على وِردي ١١ يومًا إن شاء الله", "غدًا قد تبلغ سلسلتك يومين.",
      "يُحتسب اليوم بصفحةٍ واحدة، والزيادة خير وليست لازمة.", "يُحتسب اليوم بصفحتين، والزيادة خير وليست لازمة.",
      "يُحتسب اليوم بـ٥ دقائق، والزيادة خير وليست لازمة.", "يُحتسب اليوم بنصف صفحة، والزيادة خير وليست لازمة.",
      "Your 12-day streak is on hold. Your wird today, and it's back.", "سلسلتك التي بلغت ١٢ يومًا معلّقة. الوِرد اليوم، وتعود السلسلة.",
      null, "214 wird days", "1 wird day", "أيام الوِرد: ٢١٤",
      "⁨Fatima Abdulrahman A⁩: احتُسب اليوم", "Your reason: \u2068To recite it in my prayer\u2069", `Your reason: \u2068${"x".repeat(80)}\u2069`,
      "يبدأ اليوم شهر ذي الحجة، وهدفه ٢٤ من أيام الوِرد.", "يبدأ اليوم شهر رجب، وهدفه ٢٤ من أيام الوِرد.",
      "Dhul-Qadah starts today. This month's goal: 24 wird days.",
    ]);
  });

  it("matches copy-rendered.json byte for byte and fills every placeholder without stray Latin digits in Arabic", () => {
    const COUNTS = [0, 1, 2, 3, 11, 100, 101];
    const COUNTED = /\{\{(days|nextDays|longestDays|milestoneDays|nextMilestoneDays|kDays|needDays|lifetime|lifetimeN|lifetimeMilestone|lifetimeMilestoneN|n|g|count|need|target|weeks|minutes|lines|dayOrd|togetherDays)(:\w+)?\}\}/;
    const STEP_VAR = /\{\{(step|makeUpStep|lighterStep|fullStep|minimum|pages|left|done|total|strengthened)(:\w+)?\}\}/;
    const NAMES = ["Fatima", "Ahmad", "Maryam bint Abdullah"];
    const LONG_REASON = { en: "To recite it in my prayer and teach my children", ar: "لأقرأ به في صلاتي وأعلّمه أولادي" };
    const STEPS = [{ unit: "pages", pages: 1 }, { unit: "pages", pages: 2 }, { unit: "pages", pages: 0.5 }, { unit: "lessThanPage" }, { unit: "minutes", minutes: 10 }, { unit: "newLines", lines: 3 }, { unit: "fewCards" }] as const;
    const TEXT: Readonly<Record<"en" | "ar", CopyValues>> = {
      en: { surah: "Surah al-Mulk", surahList: ["al-Mulk", "al-Qalam", "al-Haqqah"], prayer: "Maghrib", time: "12:30 PM", cutoff: "12:30 PM", date: "Dec 28", end: "Mar 21", weekday: "Wednesday", season: "Ramadan", range: "al-Mulk 1-5", path: "Your wird today, and it's back.", "path.short": "Today, and it's back", nextSitting: "tomorrow after Maghrib", current: "after Maghrib", anchorEvent: "breakfast", answer: "No", code: "K7Q2MX" },
      ar: { surah: "سورة الملك", surahList: ["الملك", "القلم", "الحاقة"], prayer: "المغرب", time: "١٢:٣٠ م", cutoff: "١٢:٣٠ م", date: "٢٨ ديسمبر", end: "٢١ مارس", weekday: "الأربعاء", season: "رمضان", range: "الملك ١-٥", path: "الوِرد اليوم، وتعود السلسلة.", "path.short": "اليوم وتعود السلسلة", nextSitting: "غدًا بعد المغرب", current: "بعد المغرب", anchorEvent: "الفطور", answer: "لا", code: "K7Q2MX" },
    };
    const valuesFor = (c: number, step: (typeof STEPS)[number], name: string, month: number, l: "en" | "ar", longReason = false): CopyValues => ({
      days: c, nextDays: c + 1, longestDays: c, milestoneDays: c, nextMilestoneDays: c, kDays: c, needDays: c, togetherDays: c,
      lifetime: c, lifetimeMilestone: c, g: c, count: c, target: c, weeks: c, minutes: c, lines: c, dayOrd: Math.min(Math.max(c, 1), 7),
      doneN: c, m: c, k: c, year: 1448, percent: 80, juz: 30, page: 562, covered: c, dayN: c, month,
      step, makeUpStep: step, lighterStep: step, fullStep: step, minimum: step, pages: step, left: step, done: step, total: step, strengthened: step,
      buddy: name, listener: name, reason: longReason ? LONG_REASON[l] : name, ...TEXT[l],
    });

    const out: Record<string, Record<string, string | null>> = {};
    for (const key of Object.keys(COPY_META)) {
      const tpl = EN[key] + AR[key];
      const base = { count: 1, step: STEPS[0] as (typeof STEPS)[number], name: NAMES[0], month: 9 };
      const vars: (typeof base & { label: string; longReason?: boolean })[] = [];
      if (COUNTED.test(tpl)) for (const count of COUNTS) vars.push({ ...base, count, label: `${count}` });
      if (STEP_VAR.test(tpl)) for (const step of STEPS) vars.push({ ...base, step, label: JSON.stringify(step) });
      if (/\{\{(buddy|listener|reason)\}\}/.test(tpl)) for (const name of NAMES) vars.push({ ...base, name, label: name });
      if (/\{\{reason\}\}/.test(tpl)) vars.push({ ...base, longReason: true, label: "long reason" });
      if (/\{\{month(:\w+)?\}\}/.test(tpl)) for (let month = 1; month <= 12; month += 1) vars.push({ ...base, month, label: `month ${month}` });
      if (vars.length === 0) vars.push({ ...base, label: "" });
      const forms: Record<string, string | null> = {};
      for (const { label, count, step, name, month, longReason } of vars) {
        const [ev, av] = [valuesFor(count, step, name, month, "en", longReason), valuesFor(count, step, name, month, "ar", longReason)];
        forms[`en ${label}`.trim()] = renderCopy(key, ev, { language: "en" });
        forms[`ar ${label}`.trim()] = renderCopy(key, av, { language: "ar" });
        if (`${key}__f` in AR) forms[`ar f ${label}`.trim()] = renderCopy(key, av, { language: "ar", address: "f" });
      }
      out[key] = forms;
    }

    const file = path.resolve(__dirname, "../fixtures/engagement-copy/copy-rendered.json");
    const rendered = `${JSON.stringify(out, null, 1)}\n`;
    if (process.env.UPDATE_COPY_FIXTURE) fs.writeFileSync(file, rendered);
    expect(fs.readFileSync(file, "utf8")).toBe(rendered);

    for (const [key, forms] of Object.entries(out)) {
      for (const [form, text] of Object.entries(forms)) {
        expect({ key, form, filled: text !== null && !text.includes("{{") }).toEqual({ key, form, filled: true });
        if (form.startsWith("ar")) expect({ key, form, latin: /[0-9]/.test(text!.replace(/K7Q2MX|\u2068[^\u2069]*\u2069/g, "")) }).toEqual({ key, form, latin: false });
      }
    }
  });

  it("each lint rule catches its violation, and earn-back paths match every reachable state", () => {
    const meta = (o: Partial<CopyMeta> = {}): CopyMeta => ({ surface: "home", family: "test", voice: "zayt", ...o });
    const ln = (key: string, en: string, ar: string, o: Partial<CopyMeta> = {}): LintLine => ({ key, en, ar, meta: meta(o) });
    const rules = (ls: LintLine[]) => [...new Set(lintCopy(ls).map((i) => i.rule))].sort();
    for (const [rule, bad] of [
      ["banned", ln("a", "I miss you.", "مرحبًا.")], ["banned", ln("a", "Hello.", "اشتقت إليك.")],
      ["waiting", ln("a", "I kept your seat warm.", "مرحبًا.")], ["misreading", ln("a", "Hello.", "السماح متاح.")],
      ["misreading", ln("a", "Hello.", "القضاء متاح.")], ["misreading", ln("a", "Hello.", "ذاب الزيت.")],
      ["memorization", ln("a", "Your streak is safe.", "سلسلتك محفوظة.")], ["stake-words", ln("a", "Or it starts over.", "وإلا تبدأ من جديد.")],
      ["grace-words", ln("a", "Your grace day stays.", "يبقى يوم السماح.")], ["english-step-position", ln("a", "{{step}} keeps it going.", "يكفي {{step}}.")],
      ["arabic-step-position", ln("a", "Do {{step}} now.", "في {{step}} الآن.")], ["deadline-word", ln("a", "Do it by {{cutoff}}.", "قبل {{cutoff}}.")],
      ["variable-parity", ln("a", "Streak: {{days}}.", "السلسلة.")], ["word-limit", ln("a", "One two three four five six seven eight nine ten eleven twelve thirteen.", "مرحبًا.")],
      ["character-limit", ln("w.x", "A widget line that is far too long to fit", "قصير", { surface: "widget" })], ["predicate-text", ln("a", "wb: Welcome back.", "مرحبًا.")],
      ["exclamation", ln("a", "Hi! Hello!", "مرحبًا.")], ["second-person-fatha", ln("a", "You reviewed.", "راجعتَ.")],
      ["arabic-digits", ln("a", "Day 4.", "اليوم 4.")], ["religious-text", ln("a", "As in Bukhari 1.", "مرحبًا.")],
      ["feminine-variant", { ...ln("a", "Look.", "انظر."), meta: meta({ feminine: true }) }],
      ["step-before-loss", ln("a", "After that it starts over. Do {{step}}.", "وبعده تبدأ من جديد: {{step}}.", { preds: ["stake.streak"] })],
    ] as const) expect(rules([bad])).toContain(rule);

    expect(rules([ln("a", "Same joke.", "نكتة واحدة."), ln("b", "Same joke!", "نكتة واحدة!")])).toContain("cross-surface-repeat");
    expect(lintCopy(Array.from({ length: 13 }, (_, i) => ln(`h${i}`, `Hop number ${i}.`, `قفزة ${i}.`.replace(/\d+/, "")))).some((i) => i.rule === "motif-cap")).toBe(true);
    expect(rules([
      ln("notifTitleWird", "Today's wird", "وِرد اليوم", { surface: "notificationTitle", voice: "plain" }),
      ln("x", "Today's wird is ready.", "جاهز.", { surface: "notification", family: "wird", voice: "plain" }),
    ])).toContain("title-opening");

    type Action = Readonly<{ offset: number; full: boolean }>;
    const ACTIONS: Readonly<Record<EarnBackPathKey, readonly (readonly Action[])[]>> = {
      "path.either3": [[{ offset: 0, full: false }, { offset: 1, full: false }, { offset: 2, full: false }], [{ offset: 0, full: true }, { offset: 1, full: true }]],
      "path.todayTomorrow": [[{ offset: 0, full: false }, { offset: 1, full: false }]],
      "path.tomorrowNext": [[{ offset: 1, full: false }, { offset: 2, full: false }]],
      "path.today1": [[{ offset: 0, full: false }]], "path.tomorrow1": [[{ offset: 1, full: false }]],
      "path.full2": [[{ offset: 0, full: true }, { offset: 1, full: true }]],
      "path.fullToday": [[{ offset: 0, full: true }]], "path.fullTomorrow": [[{ offset: 1, full: true }]],
    };
    const works = (st: { needed: number; fullNeeded: number; daysLeft: number; todayCounted: boolean; todayFull: boolean }, acts: readonly Action[]) => {
      for (const { offset, full } of acts) if (offset >= st.daysLeft || (offset === 0 && (full ? st.todayFull : st.todayCounted))) return false;
      return acts.filter((a) => !(a.offset === 0 && st.todayCounted)).length >= st.needed || acts.filter((a) => a.full).length >= st.fullNeeded;
    };
    let checked = 0;
    for (const needed of [1, 2, 3]) for (const fullNeeded of [1, 2]) for (const daysLeft of [1, 2, 3])
      for (const todayCounted of [false, true]) for (const todayFull of todayCounted ? [false, true] : [false]) {
        const st = { needed, fullNeeded, daysLeft, todayCounted, todayFull };
        const [past, done, fullDone] = [3 - daysLeft, 3 - needed, 2 - fullNeeded];
        if (!(done <= past + (todayCounted ? 1 : 0) && (!todayCounted || done >= 1) && fullDone <= Math.min(done, past + (todayFull ? 1 : 0)) && (!todayFull || fullDone >= 1))) continue;
        const p = earnBackPathFor(st, "2026-11-23");
        const possible = Object.values(ACTIONS).some((ways) => ways.some((acts) => works(st, acts)));
        if (p === null) expect({ st, possible }).toEqual({ st, possible: false });
        else expect({ st, key: p.key, ok: ACTIONS[p.key].some((acts) => works(st, acts)) }).toEqual({ st, key: p.key, ok: true });
        checked += 1;
      }
    expect(checked).toBeGreaterThan(15);

    const wed = earnBackPathFor({ needed: 2, fullNeeded: 2, daysLeft: 3, todayCounted: true, todayFull: false }, "2026-11-23")!;
    expect(wed).toEqual({ key: "path.tomorrowNext", shortKey: "path.tomorrowNext.short", weekdayDate: "2026-11-25" });
    expect(renderCopy(wed.key, { weekday: "Wednesday" }, { language: "en" })).toBe("Your wird tomorrow and on Wednesday.");
    expect(renderCopy(wed.shortKey, { weekday: "الأربعاء" }, { language: "ar" })).toBe("غدًا ويوم الأربعاء");
    for (const key of Object.keys(ACTIONS) as EarnBackPathKey[]) for (const language of ["en", "ar"] as const) {
      expect(renderCopy(key, { weekday: "x" }, { language })).not.toBeNull();
      expect(renderCopy(`${key}.short`, { weekday: "x" }, { language })).not.toBeNull();
    }
  });
});
