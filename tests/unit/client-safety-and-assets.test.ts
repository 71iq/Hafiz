import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readBundledJson } from "@/lib/database/bundled-json.native";
import { selectQpcV4Palette } from "@/lib/fonts/qpc-v4-palette";
import { listReflectionJourneyLevels } from "@/lib/reflection-journey/queries";
import { isSafeExternalUrl, isSafeHttpsUrl, isSafeOAuthUrl } from "@/lib/safe-url";
import { translationRequires } from "@/lib/translations/translation-membership";
import {
  DESKTOP_CONTENT_MAX_WIDTH,
  PERSISTENT_SIDEBAR_BREAKPOINT,
  SIDEBAR_BREAKPOINT,
  VIEWPORT_BREAKPOINTS,
} from "@/lib/ui/viewport";
import {
  getCoverageByPhase,
  getCoverageByStatus,
  uiComponentCoverage,
  uiCoverageItems,
  uiFlowCoverage,
  uiRouteCoverage,
} from "../ui/ui-manual-matrix";
import { expectSource, readSource } from "../jest/source-contract";

const root = process.cwd();
const { datasetFiles } = require("../../scripts/pack-android-content.cjs") as { datasetFiles: () => string[] };
const { mirrorNativeData } = require("../../scripts/native-data-mirror.cjs") as { mirrorNativeData: (r: string) => number };

type MockAsset = { name: string; source: string; localUri: string | null; downloaded: boolean; downloadAsync: () => Promise<void> };
const mockAssets = new Map<number, MockAsset>();
const mockFiles = new Map<string, string>();
const mockDeleted: string[] = [];
const CACHE = "file:///data/user/0/synthetic/cache/";

function mockAsset(id: number, name: string, source: string, cacheUri: string | null) {
  const asset: MockAsset = {
    name,
    source,
    localUri: null,
    downloaded: false,
    async downloadAsync() {
      if (asset.downloaded) return;
      await Promise.resolve();
      if (cacheUri) {
        mockFiles.set(cacheUri, asset.source);
        asset.localUri = cacheUri;
      }
      asset.downloaded = true;
    },
  };
  mockAssets.set(id, asset);
  return asset;
}

jest.mock("expo-asset", () => ({
  Asset: {
    fromModule: (id: number) => {
      const entry = mockAssets.get(id);
      if (!entry) throw new Error(`Unknown asset ${id}`);
      return entry;
    },
  },
}));
jest.mock("expo-file-system", () => ({
  Paths: { cache: { uri: "file:///data/user/0/synthetic/cache/" } },
  File: class {
    constructor(readonly mockUri: string) {}
    async text() {
      await Promise.resolve();
      const text = mockFiles.get(this.mockUri);
      if (text === undefined) throw new Error("missing file");
      return text;
    }
    delete() {
      mockDeleted.push(this.mockUri);
      mockFiles.delete(this.mockUri);
    }
  },
}));

function walkFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(abs));
    else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) files.push(abs);
  }
  return files;
}

describe("client safety, assets, fonts, and coverage contracts", () => {
  beforeEach(() => {
    mockAssets.clear();
    mockFiles.clear();
    mockDeleted.length = 0;
  });

  it("keeps backend-only secrets out of client code and covers runtime web datasets", () => {
    const forbidden = ["QF_CONTENT_CLIENT_SECRET", "QF_CLIENT_SECRET", "SUPABASE_SERVICE_ROLE", "service_role"];
    const hits: string[] = [];
    for (const rootDir of ["app", "components", "lib"]) {
      for (const file of walkFiles(path.join(root, rootDir))) {
        const rel = path.relative(root, file);
        const src = fs.readFileSync(file, "utf8");
        for (const name of forbidden) if (src.includes(name)) hits.push(`${rel}: ${name}`);
      }
    }
    expect(hits).toEqual([]);

    expectSource(readSource("scripts/prepare-web-data.mjs"), {
      contain: [
        "surah-info.json",
        "wbw-arabic-meanings.json",
        "irab-per-word.json",
        "tajweed-rules-ar.json",
        "tajweed-rules-en.json",
        "page-words.json",
        "page-lines.json",
        "assets/data/translations",
      ],
    });
  });

  it("packs every Android dataset read by native loaders", () => {
    const loaders = readSource("lib/database/native-loaders.native.ts");
    const required = [...loaders.matchAll(/^\s*"([^"]+\.json)":/gm)].map((m) => m[1]);
    expect(required).toEqual(expect.arrayContaining(["quran-data.json", "wbw/wbw.json"]));
    for (let surah = 1; surah <= 114; surah += 1) required.push(`tafseer/${surah}.json`);
    for (const language of Object.keys(translationRequires)) required.push(`translations/${language}.json`);

    const packed = new Set(datasetFiles());
    const readable = /^[a-zA-Z0-9_-]+(\/[a-zA-Z0-9_-]+)?\.json$/;
    expect(required.filter((name) => !packed.has(name) || !readable.test(name))).toEqual([]);
  });

  it("keeps viewport breakpoints, 604 QCF2 pages, native FontFace, and V4 palettes 1/3/4 valid", () => {
    expect(VIEWPORT_BREAKPOINTS).toEqual({
      phoneCompact: 360,
      phoneLarge: 412,
      mediumWindow: 600,
      sidebar: 768,
      sidebarValidation: 1024,
      desktop: 1440,
    });
    expect(SIDEBAR_BREAKPOINT).toBe(768);
    expect(PERSISTENT_SIDEBAR_BREAKPOINT).toBe(1024);
    expect(DESKTOP_CONTENT_MAX_WIDTH).toBe(1040);

    const pageEntries = [...readSource("lib/fonts/qpc-v2-fonts.ts").matchAll(/^\s*(\d+): require/gm)].map((m) => Number(m[1]));
    expect(pageEntries).toHaveLength(604);
    expect([pageEntries[0], pageEntries.at(-1)]).toEqual([1, 604]);

    expectSource(readSource("lib/fonts/register-font.ts"), { contain: ["new FontFace", 'display: "swap"'] });
    expectSource(readSource("lib/fonts/loader.ts"), { contain: ["font-palette"] });

    const failures: string[] = [];
    for (let page = 1; page <= 604; page += 1) {
      if (!fs.existsSync(path.join(root, `assets/fonts/QPC_V2/p${page}.ttf`))) {
        failures.push(`missing QPC_V2/p${page}.ttf`);
      }
      const original = fs.readFileSync(path.join(root, `assets/fonts/QPC_V4_TAJWEED/p${page}.ttf`));
      const table = (buf: Buffer, tag: string) => {
        for (let i = 0; i < buf.readUInt16BE(4); i += 1) {
          const entry = 12 + i * 16;
          if (buf.toString("ascii", entry, entry + 4) === tag) return entry;
        }
        throw new Error(`Page ${page} does not contain a ${tag} table`);
      };
      const cpal = table(original, "CPAL");
      const paletteIndices = original.readUInt32BE(cpal + 8) + 12;
      const adjustment = original.readUInt32BE(table(original, "head") + 8) + 8;
      // Sum all 32-bit big-endian words of the unmodified font once per page; each palette edit
      // mutates only the 3 verified aligned/halfword regions below (proven by Buffer.compare).
      let baseSum = 0;
      for (let offset = 0; offset < original.length; offset += 4) baseSum = (baseSum + original.readUInt32BE(offset)) >>> 0;
      const piWord = paletteIndices & ~3;
      const origWords = [
        original.readUInt32BE(piWord),
        original.readUInt32BE(cpal + 4),
        original.readUInt32BE(adjustment),
      ];
      const font = Buffer.allocUnsafe(original.length);

      for (const palette of [1, 3, 4]) {
        original.copy(font);
        selectQpcV4Palette(font, palette);
        if (font.readUInt16BE(paletteIndices) !== original.readUInt16BE(paletteIndices + palette * 2)) {
          failures.push(`p${page} palette ${palette}: paletteIndices mismatch`);
        }
        const sum =
          (baseSum -
            origWords[0] -
            origWords[1] -
            origWords[2] +
            font.readUInt32BE(piWord) +
            font.readUInt32BE(cpal + 4) +
            font.readUInt32BE(adjustment)) >>>
          0;
        if (sum !== 0xb1b0afba) failures.push(`p${page} palette ${palette}: bad checksum 0x${sum.toString(16)}`);
        original.copy(font, paletteIndices, paletteIndices, paletteIndices + 2);
        original.copy(font, cpal + 4, cpal + 4, cpal + 8);
        original.copy(font, adjustment, adjustment, adjustment + 4);
        if (font.compare(original) !== 0) failures.push(`p${page} palette ${palette}: unexpected byte mutation`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("reads bundled native datasets on Android/iOS, handles concurrency/errors, and mirrors protected files", async () => {
    mockAsset(1, "zilal", '{"surah":1}', `${CACHE}ExponentAsset-abc.hafizdata`);
    await expect(readBundledJson(1)).resolves.toEqual({ surah: 1 });
    expect(mockDeleted).toEqual([`${CACHE}ExponentAsset-abc.hafizdata`]);
    expect(mockFiles.size).toBe(0);

    mockAsset(4, "fr", '{"lang":"fr"}', `${CACHE}ExponentAsset-fr.hafizdata`);
    await expect(readBundledJson(4)).resolves.toEqual({ lang: "fr" });
    await expect(readBundledJson(4)).resolves.toEqual({ lang: "fr" });

    mockAsset(5, "id", '{"lang":"id"}', `${CACHE}ExponentAsset-id.hafizdata`);
    await expect(Promise.all([readBundledJson(5), readBundledJson(5)])).resolves.toEqual([{ lang: "id" }, { lang: "id" }]);
    expect(mockFiles.size).toBe(0);

    mockDeleted.length = 0;
    const bundled = "file:///private/var/containers/Bundle/Application/X/Hafiz.app/assets/zilal.hafizdata";
    const iosAsset = mockAsset(2, "zilal", "[1,2]", null);
    iosAsset.localUri = bundled;
    iosAsset.downloaded = true;
    mockFiles.set(bundled, "[1,2]");
    await expect(readBundledJson(2)).resolves.toEqual([1, 2]);
    expect(mockDeleted).toEqual([]);

    mockAsset(3, "zilal", "{}", null);
    await expect(readBundledJson(3)).rejects.toThrow("Bundled data file zilal is unavailable");

    for (const file of ["lib/database/native-loaders.native.ts", "lib/translations/translation-requires.ts"]) {
      const src = readSource(file);
      expect(src).not.toMatch(/require\("[^"]*assets\/data\/[^"]*\.json"\)/);
      const targets = [...src.matchAll(/require\("\.\.\/\.\.\/assets\/native-data\/([^"]+)\.hafizdata"\)/g)];
      expect(targets.length).toBeGreaterThan(0);
      for (const [, rel] of targets) expect(fs.existsSync(path.join(root, "assets/data", `${rel}.json`))).toBe(true);
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hafiz-mirror-"));
    try {
      fs.mkdirSync(path.join(tmp, "assets/data/tafseer"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "assets/data/tafseer/1.json"), '{"a":1}');
      fs.writeFileSync(path.join(tmp, "assets/data/readme.txt"), "not data");
      expect(mirrorNativeData(tmp)).toBe(1);
      const mirror = path.join(tmp, "assets/native-data/tafseer/1.hafizdata");
      expect(fs.readFileSync(mirror, "utf8")).toBe('{"a":1}');
      expect(fs.existsSync(path.join(tmp, "assets/native-data/readme.hafizdata"))).toBe(false);
      expect(mirrorNativeData(tmp)).toBe(0);
      fs.rmSync(path.join(tmp, "assets/data/tafseer/1.json"));
      fs.writeFileSync(path.join(tmp, "assets/data/tafseer/1.json"), '{"a":2}');
      expect(mirrorNativeData(tmp)).toBe(1);
      expect(fs.readFileSync(mirror, "utf8")).toBe('{"a":2}');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("keeps reflection comment likes schema, API, and UI contract intact", () => {
    expectSource(readSource("supabase/migrations/20260614214500_reflection_comment_likes.sql"), {
      contain: [
        "ADD COLUMN IF NOT EXISTS likes_count",
        "CREATE TABLE IF NOT EXISTS public.reflection_comment_likes",
        "ALTER TABLE public.reflection_comment_likes ENABLE ROW LEVEL SECURITY",
        "GRANT SELECT ON public.reflection_comment_likes TO anon, authenticated",
        'CREATE POLICY "Comment likes are publicly readable"',
        "CREATE OR REPLACE FUNCTION public.update_reflection_comment_likes_count",
        "CREATE TRIGGER trg_reflection_comment_likes_count",
        "idx_reflection_comments_popular",
      ],
    });
    expectSource(readSource("lib/reflections/api.ts"), {
      contain: [
        "attachUserCommentLikes",
        'from("reflection_comment_likes")',
        "comment_id",
        "toggleCommentLike",
        'order("likes_count", { ascending: false })',
      ],
    });
    expectSource(readSource("components/reflections/CommentsSheet.tsx"), {
      contain: ["toggleCommentLike", "useOptimisticLike", "function CommentLikeButton", "<Heart", 'sort === "popular"'],
    });
  });

  it("keeps UI manual coverage matrix consistent across phases and buckets", () => {
    const ids = uiCoverageItems.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const item of uiCoverageItems) {
      expect(item.phase).toMatch(/^[a-z0-9-]+$/);
      expect(item.source).toMatch(/^ui-manual-matrix#/);
      expect(item.tags.length).toBeGreaterThan(0);
    }
    expect(uiRouteCoverage.length).toBeGreaterThanOrEqual(29);
    expect(uiComponentCoverage.length).toBeGreaterThanOrEqual(15);
    expect(uiFlowCoverage.length).toBeGreaterThanOrEqual(25);
    expect(uiRouteCoverage.length + uiComponentCoverage.length + uiFlowCoverage.length).toBe(uiCoverageItems.length);
    for (const id of ["route.mushaf", "route.flashcard-session", "route.profile-public"]) {
      expect(uiRouteCoverage.some((i) => i.id === id)).toBe(true);
    }
    expect(getCoverageByStatus("strict").length).toBeGreaterThan(0);
    expect(getCoverageByStatus("report-only").length).toBeGreaterThan(0);
    for (const phase of [
      "route-smoke",
      "navigation-settings-rtl-theme",
      "mushaf-reader",
      "search-deeplinks-overlays",
      "flashcards-home-progress",
      "community-auth-online",
      "rtl-contract",
    ]) {
      expect(getCoverageByPhase(phase).length).toBeGreaterThan(0);
    }
  });

  it("enforces safe URL schemes, survives localStorage SecurityError, and degrades on corrupt journey JSON", async () => {
    expect(isSafeHttpsUrl("https://oauth2.quran.foundation/oauth2/auth")).toBe(true);
    expect(isSafeOAuthUrl("http://localhost:54321/auth/v1/authorize")).toBe(true);
    expect(isSafeOAuthUrl("http://127.0.0.1:54321/auth/v1/authorize")).toBe(true);
    expect(isSafeExternalUrl("mailto:support@hafizquran.app", { allowMailto: true })).toBe(true);
    expect(isSafeExternalUrl("mailto:support@hafizquran.app")).toBe(false);

    for (const bad of [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "//evil.example/phish",
      "https://user:pass@evil.example/",
      "https://evil.example/\r\nSet-Cookie:a=b",
      "https://evil.example\\path",
      "http://evil.example/insecure",
    ]) {
      expect(isSafeHttpsUrl(bad)).toBe(false);
      expect(isSafeOAuthUrl(bad)).toBe(false);
      if (bad !== "http://evil.example/insecure") {
        expect(isSafeExternalUrl(bad, { allowMailto: true })).toBe(false);
      }
    }

    // Malformed reflection_journey_levels.content_json degrades to empty blocks without throwing
    const fakeDb = {
      getAllAsync: async (sql: string) =>
        sql.includes("reflection_journey_entries")
          ? []
          : [
              {
                id: "lvl-1",
                slug: "s1",
                order_index: 1,
                title_en: "Level 1",
                title_ar: "المستوى 1",
                summary_en: null,
                summary_ar: null,
                response_prompt_en: "Prompt",
                response_prompt_ar: "سؤال",
                estimated_minutes: 5,
                content_json: "{corrupted json",
              },
            ],
    };
    const levels = await listReflectionJourneyLevels(fakeDb as never);
    expect(levels).toHaveLength(1);
    expect(levels[0]!.blocks).toEqual([]);
  });
});
