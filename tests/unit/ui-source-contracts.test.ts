import fs from "node:fs";
import path from "node:path";
import { strings } from "@/lib/i18n/strings";
import { rtlComponentRegistry } from "../rtl/rtl-component-registry";
import { rtlStyleAllowlist, type RtlStyleAllowlistEntry } from "../rtl/rtl-style-allowlist";
import { expectSource, readSource } from "../jest/source-contract";

const root = process.cwd();
const MIRRORED_ROW = ['direction: "ltr"', 'flexDirection: isRTL ? "row-reverse" : "row"'] as const;
const MIRROR_TRANSFORMS = [
  /\bscaleX\s*\(\s*-1\s*\)/,
  /\bscaleX\s*:\s*-1\b/,
  /\brotateY\s*\(\s*["']?180deg["']?\s*\)/,
  /\bmatrix\s*\(\s*-1\s*,/,
] as const;

function sliceBetween(source: string, startToken: string, endToken?: string): string {
  const start = source.indexOf(startToken);
  expect(start).toBeGreaterThan(-1);
  if (!endToken) return source.slice(start);
  const end = source.indexOf(endToken, start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

function walkTsFiles(directory: string, filter: RegExp): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const abs = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkTsFiles(abs, filter));
    else if (filter.test(entry.name)) files.push(path.relative(root, abs).split(path.sep).join("/"));
  }
  return files;
}

describe("UI, settings, and RTL source contracts", () => {
  const fileContracts: readonly [
    name: string,
    file: string,
    checks: { contain?: readonly (string | RegExp)[]; notContain?: readonly (string | RegExp)[] },
  ][] = [
    [
      "AyahBlock horizontal action row and chrome-toggle isolation",
      "components/mushaf/AyahBlock.tsx",
      {
        contain: [
          "ScrollView",
          "horizontal",
          "showsHorizontalScrollIndicator={false}",
          'direction: isRTL ? "rtl" : "ltr",\n            flexDirection: "row",',
          "gap: 8",
          "flexShrink: 0",
          "numberOfLines={1}",
          "function stopReaderChromeToggle",
          "event?.stopPropagation?.()",
          'dataSet: { hafizReaderInteraction: "true" }',
          "onPointerDown: stopReaderChromeToggle",
          "onTouchStart: stopReaderChromeToggle",
        ],
        notContain: ['className="mt-1 flex-wrap gap-2"'],
      },
    ],
    [
      "DetailTabRow horizontal text-labelled tab bar",
      "components/mushaf/DetailTabRow.tsx",
      {
        contain: [
          "<ScrollView",
          "horizontal",
          "showsHorizontalScrollIndicator={false}",
          /direction: isRTL \? "rtl" : "ltr",\s+flexDirection: "row",\s+gap: 8/,
          "flexShrink: 0",
          "numberOfLines={1}",
          'whiteSpace: "nowrap"',
          'accessibilityRole="tab"',
          "minHeight: 44",
        ],
      },
    ],
    [
      "AyahDetailModal uses DetailTabRow without legacy teal/icon",
      "components/mushaf/AyahDetailModal.tsx",
      { contain: ["<DetailTabRow"], notContain: ["EqualApproximately", "#0d9488"] },
    ],
    ["WordDetailSheet uses DetailTabRow", "components/mushaf/WordDetailSheet.tsx", { contain: ["<DetailTabRow"] }],
    [
      "BookmarksSheet RTL row mirroring",
      "components/mushaf/BookmarksSheet.tsx",
      {
        contain: [
          'direction: "ltr",',
          'flexDirection: isRTL ? "row-reverse" : "row",',
          'justifyContent: "space-between",',
          "gap: 10,",
          "gap: 12,",
          "...textStartStyle(isRTL),",
        ],
      },
    ],
    [
      "DeckCardsSheet RTL mirroring and full-width table",
      "components/flashcards/DeckCardsSheet.tsx",
      {
        contain: [
          "const rowFlexStyle: ViewStyle = {",
          'direction: "ltr",',
          'flexDirection: isRTL ? "row-reverse" : "row",',
          'style={{ ...rowFlexStyle, flexWrap: "wrap" }}',
          "<DeckCardsHeader isRTL={isRTL} s={s} rowFlexStyle={rowFlexStyle} />",
          "rowFlexStyle={rowFlexStyle}",
          'style={{ width: "100%" }}',
          'contentContainerStyle={{ flexGrow: 1, minWidth: "100%" }}',
          'style={{ minWidth: 320, width: "100%" }}',
        ],
      },
    ],
    [
      "Mushaf vertical page layout avoids viewport-height centering",
      "components/mushaf/PageMushaf.tsx",
      {
        notContain: [
          "centerVerticalOnPhone",
          "minPageHeight",
          "effectiveContainerHeight - (index < pageData.length - 1 ? SEPARATOR_HEIGHT : 0)",
        ],
      },
    ],
    [
      "Mushaf route guards reader interactions and avoids vertical phone centering",
      "app/(tabs)/mushaf.tsx",
      { contain: ['[data-hafiz-reader-interaction="true"]'], notContain: ["centerVerticalOnPhone"] },
    ],
    [
      "PrivateNotesSection RTL mirroring",
      "components/notes/PrivateNotesSection.tsx",
      {
        contain: [
          'className="mb-3 items-center justify-between"',
          'style={{ direction: "ltr", flexDirection: isRTL ? "row-reverse" : "row" }}',
          'className="items-center gap-1 rounded-full bg-primary-accent px-3 py-1.5"',
          'className="items-start gap-3"',
          "...textStartStyle(isRTL)",
          'writingDirection: isRTL ? "rtl" : "ltr"',
        ],
      },
    ],
    [
      "ProfileModalContent edit modal layout, RTL mirroring, and compact heatmap",
      "components/profile/ProfileModalContent.tsx",
      {
        contain: [
          "const EDIT_PROFILE_MODAL_MAX_WIDTH = 780;",
          "const EDIT_PROFILE_AVATAR_SIZE = 118;",
          "maxWidth={EDIT_PROFILE_MODAL_MAX_WIDTH}",
          "surfaceColor={isDark ? themeColors.surfaceLow : themeColors.surfaceBright}",
          "ProfileEditActionButton",
          "ProfileEditFieldLabel",
          "profileEditIntroSubtitle",
          "const mirroredRowStyle = {",
          "const rowFlexStyle = {",
          'direction: "ltr" as const',
          'flexDirection: isWideActivity ? (isRTL ? "row-reverse" as const : "row" as const) : "column" as const',
          "style={mirroredRowStyle}",
        ],
        notContain: ['size="expanded"'],
      },
    ],
    [
      "Profile edit bilingual strings",
      "lib/i18n/strings.ts",
      {
        contain: [
          'profileEditIntroSubtitle: "Update how your profile appears"',
          'profileEditIntroSubtitle: "حدّث طريقة ظهور ملفك"',
          'profileCountryPlaceholder: "Select your country"',
          'profileCountryPlaceholder: "اختر بلدك"',
          'profileRemovePhoto: "Remove"',
          'profileRemovePhoto: "إزالة"',
        ],
      },
    ],
    [
      "ActivityHeatmap expanded sizing, explicit chronology, and no mirror transforms",
      "components/progress/ActivityHeatmap.tsx",
      {
        contain: [
          'size?: "compact" | "expanded"',
          'size = "compact"',
          "isDesktopWidth\n      ? 42",
          "const renderedWeeks = isRTL ? [...weeks].reverse() : weeks;",
          'style={{ direction: "ltr", alignItems: showSummary ? "stretch" : "center", width: "100%" }}',
          'flexDirection: showSummary ? (isRTL ? "row-reverse" : "row") : "column"',
          "marginLeft: isRTL ? 0 : DAY_LABEL_WIDTH",
          "marginRight: isRTL ? DAY_LABEL_WIDTH : 0",
          "...textStartStyle(isRTL)",
          'writingDirection: isRTL ? "rtl" : "ltr"',
        ],
        notContain: MIRROR_TRANSFORMS.slice(0, 3),
      },
    ],
    ["Progress route uses expanded heatmap", "app/(tabs)/progress.tsx", { contain: ['size="expanded"'] }],
    [
      "ResponsiveOverlay phone sheet height and 92% cap",
      "components/ui/ResponsiveOverlay.tsx",
      {
        contain: [
          'phoneSheetHeight = "content"',
          "maxHeight: computedMaxHeight",
          'height: isPhoneSheet && phoneSheetHeight === "max" ? computedMaxHeight : undefined',
          "...(isPhoneSheet ? { flexShrink: 1, minHeight: 0 } : null)",
          "Math.min(height - (isPhone ? insets.top + 8 : 48), isPhone ? height * 0.92 : 720)",
        ],
      },
    ],
    [
      "ScreenContent centralized shell defaults",
      "components/ui/ScreenContent.tsx",
      {
        contain: [
          "export function Screen",
          "export function ScreenScrollView",
          "export const TAB_SCREEN_BOTTOM_INSET = 100;",
          "export const COMPACT_SCREEN_BOTTOM_INSET = 48;",
          'contentInsetAdjustmentBehavior = "automatic"',
          'keyboardShouldPersistTaps = "handled"',
          "showsVerticalScrollIndicator = false",
        ],
      },
    ],
    [
      "Settings preview marker, content rows, category tabs, theme swatches, and no donor placeholder",
      "app/(tabs)/settings.tsx",
      {
        contain: [
          "const isMarker = index === quranPreview.tokens.length - 1;",
          "fontFamily: previewFontFamily",
          "...(isMarker ? previewMarkerFontPaletteStyle : previewFontPaletteStyle)",
          "{token}",
          "const CONTENT_SETTINGS_MAX_WIDTH = 720;",
          "const CONTENT_SETTINGS_ROW_HEIGHT = 60;",
          "maxWidth: CONTENT_SETTINGS_MAX_WIDTH",
          "borderRadius: 16",
          "borderBottomWidth: showDivider ? StyleSheet.hairlineWidth : 0",
          ...MIRRORED_ROW,
          "...textStartStyle(isRTL)",
          "...textEndStyle(isRTL)",
          "function SettingsCategoryTabs({",
          "<ToggleGroup<SettingsCategoryId>",
          'dir={isRTL ? "rtl" : "ltr"}',
          "<ThemeColorSwatch theme={option.value} systemTheme={systemTheme} selected={isActive}",
          'flexDirection: "row"',
          "accessibilityLabel={option.label}",
          "aria-checked={isActive}",
          'className={`mb-4 items-center gap-3 rounded-3xl bg-surface p-4 dark:bg-surface-dark ${isRTL ? "flex-row-reverse" : "flex-row"}`}',
          'className="h-6 w-6 shrink-0 items-center justify-center"',
          '<TranslationChevron size={18} color={isDark ? "#525252" : "#DFD9D1"} />',
        ],
        notContain: [
          "settingsBecomeDonor",
          "donorModalVisible",
          "localizedAyahMarker",
          "usesLocalizedMarker",
          "displayToken",
          "Math.max(14, fontSize * 0.62)",
        ],
      },
    ],
    [
      "Settings context theme resolution",
      "lib/settings/context.tsx",
      {
        contain: [
          "backgroundColor: THEME_COLORS[palette].surface",
          'const palette = theme === "system" ? systemTheme : theme;',
        ],
      },
    ],
    [
      "ReciterPicker horizontal mirrored row without ID badge",
      "components/settings/ReciterPicker.tsx",
      {
        contain: [
          "<Pressable",
          ...MIRRORED_ROW,
          'width: "100%",',
          'className={`min-w-0 flex-1 gap-0.5 ${isRTL ? "items-end" : "items-start"}`}',
          'className="mx-1 h-11 w-11 shrink-0 items-center justify-center rounded-full"',
        ],
        notContain: ["toArabicNumber(reciter.id)"],
      },
    ],
    [
      "Disclosure chevrons in pickers, search, word tooltip, and flashcard session",
      "components/settings/TranslationLanguagePicker.tsx",
      {
        contain: [
          'import { DisclosureRow } from "@/components/ui/MirroredRow";',
          "const DisclosureChevron = isRTL ? ChevronLeft : ChevronRight;",
          "<DisclosureRow",
          'dir={isRTL ? "rtl" : "ltr"}',
          "trailing={",
        ],
      },
    ],
    [
      "TafsirSourcePicker disclosure chevron",
      "components/settings/TafsirSourcePicker.tsx",
      {
        contain: [
          'import { DisclosureRow } from "@/components/ui/MirroredRow";',
          "const DisclosureChevron = isRTL ? ChevronLeft : ChevronRight;",
          "<DisclosureRow",
          'dir={isRTL ? "rtl" : "ltr"}',
          "trailing={",
        ],
      },
    ],
    [
      "SearchCommand lemma disclosure chevron",
      "components/SearchCommand.tsx",
      {
        contain: [
          "const LemmaDisclosureChevron = isRTL ? ChevronLeft : ChevronRight;",
          "<LemmaDisclosureChevron size={14} color={tealColor} />",
          'style={{ direction: "ltr", flexDirection: isRTL ? "row-reverse" : "row" }}',
        ],
      },
    ],
    [
      "WordTooltip directional chevron",
      "components/mushaf/WordTooltip.tsx",
      {
        contain: [
          "const TooltipChevron = isRTL ? ChevronLeft : ChevronRight;",
          "<TooltipChevron size={12} color={colors.muted} />",
          'flexDirection: isRTL ? "row-reverse" : "row",',
        ],
      },
    ],
    [
      "Flashcard session forward control chevron",
      "app/flashcards/session.tsx",
      {
        contain: [
          "const NextIcon = isRTL ? ChevronLeft : ChevronRight;",
          '<NextIcon size={18} color="#fff" />',
          'style={{ direction: "ltr", flexDirection: isRTL ? "row-reverse" : "row" }}',
        ],
      },
    ],
    [
      "DropdownMenu coordinate placement and internal RTL mirroring",
      "components/ui/DropdownMenu.tsx",
      {
        contain: [
          "left: menuPosition?.left ?? MENU_MARGIN",
          ...MIRRORED_ROW,
          "...textStartStyle(isRTL)",
          'writingDirection: isRTL ? "rtl" : "ltr"',
        ],
      },
    ],
    [
      "DefaultDeckProgressChart explicit RTL rows",
      "components/progress/DefaultDeckProgressChart.tsx",
      {
        contain: [
          "const rowFlexStyle = {",
          'direction: "ltr" as const',
          'flexDirection: isRTL ? "row-reverse" as const : "row" as const',
          "style={rowFlexStyle}",
          'alignSelf: isRTL ? "flex-end" : "flex-start"',
        ],
      },
    ],
    [
      "SurahProgressList explicit RTL rows and language ordering",
      "components/progress/SurahProgressList.tsx",
      {
        contain: [
          "const rowFlexStyle = {",
          'direction: "ltr" as const',
          'flexDirection: isRTL ? "row-reverse" as const : "row" as const',
          "const primaryName = isRTL ? item.nameArabic || item.nameEnglish : item.nameEnglish || item.nameArabic;",
          "const secondaryName = isRTL",
          'const primaryDirection = isRTL ? "rtl" : "ltr";',
          'const secondaryDirection = isRTL ? "ltr" : "rtl";',
          'contentContainerStyle={{ gap: 8, direction: isRTL ? "rtl" : "ltr", flexDirection: "row", paddingHorizontal: 1 }}',
          'alignSelf: isRTL ? "flex-end" : "flex-start"',
        ],
      },
    ],
    [
      "SocialControls and BoardStandings shared mirrored row style",
      "components/social/SocialControls.tsx",
      {
        contain: [
          "export function socialRowStyle(isRTL: boolean): ViewStyle {",
          'return { direction: "ltr", flexDirection: isRTL ? "row-reverse" : "row" };',
        ],
      },
    ],
    [
      "BoardStandings uses socialRowStyle",
      "components/social/BoardStandings.tsx",
      { contain: ["style={socialRowStyle(isRTL)}"] },
    ],
    [
      "PublicBadgesGrid explicit RTL row",
      "components/achievements/PublicBadgesGrid.tsx",
      { contain: ['style={{ direction: "ltr", flexDirection: isRTL ? "row-reverse" : "row" }}'] },
    ],
    [
      "AchievementBadge explicit RTL row",
      "components/achievements/AchievementBadge.tsx",
      { contain: ['style={{ direction: "ltr", flexDirection: isRTL ? "row-reverse" : "row" }}'] },
    ],
    [
      "AchievementUnlockToast uses MirroredRow and manropeStyle without flex-wrap clipping",
      "components/achievements/AchievementUnlockToast.tsx",
      {
        contain: [
          "<MirroredRow dir={dir}",
          'className="flex-shrink text-charcoal dark:text-neutral-100"',
          'manropeStyle(14, "bold", { lineHeight: 20 })',
        ],
        notContain: ["flex-wrap"],
      },
    ],
    [
      "Progress logical-start alignment without mirror transforms",
      "components/ui/Progress.tsx",
      {
        contain: [
          "useUIDirection",
          'alignItems: dir === "rtl" ? "flex-end" : "flex-start"',
          "width: `${Math.min(100, Math.max(0, value))}%`",
        ],
        notContain: MIRROR_TRANSFORMS.slice(0, 3),
      },
    ],
    [
      "AchievementProgressBar logical-start alignment without mirror transforms",
      "components/achievements/AchievementProgressBar.tsx",
      {
        contain: [
          "const { isRTL, themeColors } = useSettings();",
          'alignItems: isRTL ? "flex-end" : "flex-start"',
          "width: `${pct}%`",
        ],
        notContain: MIRROR_TRANSFORMS.slice(0, 3),
      },
    ],
  ];

  it.each(fileContracts)("%s", (_name, file, checks) => {
    expectSource(readSource(file), checks);
  });

  it("wires readerControlProps on all AyahBlock controls", () => {
    expect(
      readSource("components/mushaf/AyahBlock.tsx").match(/\.\.\.readerControlProps/g)?.length,
    ).toBeGreaterThanOrEqual(4);
  });

  it("keeps section-scoped UI/RTL contracts intact", () => {
    const ayahModal = readSource("components/mushaf/AyahDetailModal.tsx");
    expectSource(sliceBetween(ayahModal, 'shownTab === "tafsir"', "{tafsirFailed ?"), {
      contain: [
        'style={{ direction: "ltr", flexDirection: isRTL ? "row-reverse" : "row" }}',
        'className="items-center gap-1.5 rounded-full bg-surface dark:bg-surface-dark px-3 py-2"',
        ...MIRRORED_ROW,
        "...textStartStyle(isRTL),",
      ],
    });

    const readingSheet = readSource("components/mushaf/ReadingSettingsSheet.tsx");
    expectSource(readingSheet, {
      contain: MIRRORED_ROW,
      notContain: [
        "BookOpen",
        "BookOpenText",
        "Info",
        "Monitor",
        "Moon",
        "Palette",
        "Sun",
        "Type",
        "LucideIcon",
        "function ThemeTile",
        "icon={<",
        "icon={",
      ],
    });
    expectSource(sliceBetween(readingSheet, "function ThemeSegmentedControl", "function SettingsSectionLabel"), {
      contain: [
        "options.map",
        "accessibilityLabel={option.label}",
        "aria-checked={option.active}",
        "<ThemeColorSwatch theme={option.value} systemTheme={systemTheme} selected={option.active}",
        'flexDirection: "row"',
      ],
      notContain: ["getThemeChoiceVisual", "border", "<Text", "<Check", "Icon"],
    });
    expectSource(sliceBetween(readingSheet, "function SettingsActionRow", "function Divider"), {
      contain: ["title: string", "trailing: React.ReactNode"],
      notContain: ["icon:", "{icon}"],
    });

    const recSheet = readSource("components/mushaf/RecitationRangeSheet.tsx");
    expectSource(recSheet, {
      contain: [
        'import { DisclosureRow, MirroredRow } from "@/components/ui/MirroredRow";',
        "const DisclosureChevron = isRTL ? ChevronLeft : ChevronRight;",
        "<DisclosureRow",
        'dir={isRTL ? "rtl" : "ltr"}',
        "leading={",
        "trailing={",
      ],
    });
    expectSource(sliceBetween(recSheet, "function LoopControl", "function parseAyahReference"), {
      contain: [
        "<MirroredRow",
        'dir={isRTL ? "rtl" : "ltr"}',
        'className="items-center gap-3"',
        'className="items-center rounded-full bg-surface p-1 dark:bg-surface-dark"',
        "<Pressable onPress={onDecrease}",
        "<Minus size={15} color={iconColor} />",
        "<Pressable onPress={onIncrease}",
        "<Plus size={15} color={iconColor} />",
      ],
    });

    expectSource(sliceBetween(readSource("components/settings/SettingsLinkRow.tsx"), "function SettingsLinkRow"), {
      contain: [
        '${isRTL ? "flex-row-reverse" : "flex-row"}',
        "style={({ pressed }) => ({",
        ...MIRRORED_ROW,
        'className="h-9 w-9 shrink-0 items-center justify-center rounded-full',
        'className="min-w-0 flex-1"',
        "numberOfLines={1}",
        'className="h-6 w-6 shrink-0 items-center justify-center"',
      ],
    });

    const settings = readSource("app/(tabs)/settings.tsx");
    expectSource(sliceBetween(settings, '{activeCategory === "account"', '{activeCategory === "about"'), {
      contain: [
        '${isRTL ? "flex-row-reverse" : "flex-row"}',
        ...MIRRORED_ROW,
        "<ProfileIdentity",
        "avatarSize={52}",
        'className="h-6 w-6 shrink-0 items-center justify-center"',
        "<TranslationChevron size={18}",
      ],
    });
    expectSource(sliceBetween(settings, '{activeCategory === "content"', '{activeCategory === "account"'), {
      contain: [
        "<ContentSettingsPanel isRTL={isRTL}>",
        "<ContentSettingsTitle isRTL={isRTL}>{s.readingContentSettingsLabel}</ContentSettingsTitle>",
        "<ContentSettingsRow",
      ],
      notContain: ["sectionInlineContent", "<Card", "<SectionLabel", "ChevronDown"],
    });
    expectSource(
      sliceBetween(settings, "<SectionLabel>{s.sectionReading}</SectionLabel>", '{activeCategory === "content"'),
      {
        contain: ['<View className="gap-4">'],
        notContain: ['className="h-4"', 'className="my-4'],
      },
    );
    const themeOptions = sliceBetween(settings, "const THEME_OPTIONS:", "const settingsCategories");
    expectSource(themeOptions, { notContain: ["icon:", "Moon", "Sun", "Clock3", "Smartphone"] });
    expect([...themeOptions.matchAll(/\{ value: "([^"]+)", label:/g)].map((m) => m[1])).toEqual([
      "white",
      "beige",
      "system",
      "dark",
      "amoled",
    ]);
    for (const locale of [strings.en, strings.ar]) {
      expect(Object.keys(locale).some((key) => key.startsWith("settingsBecomeDonor"))).toBe(false);
    }
  });

  it("keeps main non-reader tab routes on the shared Screen / SocialScreen shell", () => {
    for (const route of [
      "app/(tabs)/home.tsx",
      "app/(tabs)/progress.tsx",
      "app/(tabs)/settings.tsx",
      "components/social/SocialScreen.tsx",
    ]) {
      expectSource(readSource(route), {
        contain: ['from "@/components/ui/ScreenContent"', "<Screen>"],
        notContain: ["react-native-safe-area-context", 'className="flex-1 bg-surface dark:bg-surface-dark"'],
      });
    }
    expectSource(readSource("app/(tabs)/leaderboard.tsx"), {
      contain: ['from "@/components/social/SocialScreen"', "<SocialScreen"],
      notContain: ["react-native-safe-area-context", 'className="flex-1 bg-surface dark:bg-surface-dark"'],
    });
  });

  it("keeps Quran display containers, page fonts, v2_page mapping, and Uthmani copy invariants", () => {
    for (const file of [
      "components/mushaf/MushafPage.tsx",
      "components/mushaf/AyahBlock.tsx",
      "components/flashcards/Qcf2AyahText.tsx",
    ]) {
      expectSource(readSource(file), {
        contain: [
          'direction: "ltr"',
          'flexDirection: "row-reverse"',
          "quranPageFontName",
          "quranPageFontPaletteStyle",
          "quranPageMarkerFontPaletteStyle",
          file.endsWith("Qcf2AyahText.tsx") ? "fontFamily," : "fontFamily={fontFamily}",
        ],
        notContain: MIRROR_TRANSFORMS,
      });
    }
    expectSource(readSource("components/mushaf/PageMushaf.tsx"), {
      contain: [
        "Build page data using v2_page assignments.",
        "SELECT surah, ayah, text_qcf2, text_uthmani, v2_page FROM quran_text ORDER BY surah, ayah",
        "if (!a.v2_page) continue;",
        "ayahsByPage.get(a.v2_page)",
        'textQcf2: a.text_qcf2 ?? ""',
        "<MushafPage",
      ],
      notContain: MIRROR_TRANSFORMS,
    });
    expectSource(readSource("components/mushaf/AyahBlock.tsx"), {
      contain: ["buildAyahCopyText(db, surah, ayah, ayah, uiLanguage)"],
      notContain: [/formatQuranCopy\([^)]*(textQcf2|text_qcf2|wordTokens)/],
    });
    expectSource(readSource("lib/selection/queries.ts"), {
      contain: ["SELECT ayah, text_uthmani FROM quran_text WHERE surah = ? AND ayah >= ? AND ayah <= ? ORDER BY ayah"],
      notContain: [
        /formatQuranCopy\([^)]*(textQcf2|text_qcf2|wordTokens)/,
        /buildAyahCopyText[\s\S]*?text_qcf2[\s\S]*?fetchAyahOpenings/,
      ],
    });
    expectSource(readSource("lib/selection/format.ts"), {
      notContain: [/formatQuranCopy\([^)]*(textQcf2|text_qcf2|wordTokens)/],
    });
  });

  it("enforces static RTL physical-direction rules, allowlist freshness, and component registry coverage", () => {
    const physicalPatterns = [
      /\bmarginLeft\b/,
      /\bmarginRight\b/,
      /\bpaddingLeft\b/,
      /\bpaddingRight\b/,
      /\bborderLeft\b/,
      /\bborderRight\b/,
      /\bleft\s*:/,
      /\bright\s*:/,
      /\btextAlign\s*:\s*["']left["']/,
      /\btextAlign\s*:\s*["']right["']/,
      /(^|[\s"'`])(?:ml|mr|pl|pr|left|right)-/,
      /(^|[\s"'`])(?:text-left|text-right|rounded-l|rounded-r|border-l|border-r|origin-left|origin-right)(?:\s|["'`}]|$)/,
    ];
    const matches = (pattern: RtlStyleAllowlistEntry["pattern"], line: string) =>
      typeof pattern === "string" ? line.includes(pattern) : pattern.test(line);

    const sources = new Map<string, string[]>();
    const violations: string[] = [];
    for (const scannedRoot of ["components", "app", "lib/ui"]) {
      for (const rel of walkTsFiles(path.join(root, scannedRoot), /\.(ts|tsx)$/)) {
        const lines = readSource(rel).split("\n");
        sources.set(rel, lines);
        lines.forEach((line, index) => {
          const trimmed = line.trim();
          if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
          if (!physicalPatterns.some((p) => p.test(line))) return;
          const ctx = lines.slice(Math.max(0, index - 2), Math.min(lines.length, index + 3)).join("\n");
          if (
            /\bisRTL\b|\bdir\b|uiLanguage\s*===\s*["']ar["']|locale\s*===\s*["']ar["']|writingDirection\s*:\s*["']rtl["']|row-reverse|(left|right)-0/.test(
              ctx,
            ) ||
            (/left\s*:\s*0/.test(ctx) && /right\s*:\s*0/.test(ctx)) ||
            rtlStyleAllowlist.some((e) => e.file === rel && matches(e.pattern, line))
          ) {
            return;
          }
          violations.push(`${rel}:${index + 1} ${trimmed}`);
        });
      }
    }
    expect(violations).toEqual([]);

    for (const entry of rtlStyleAllowlist) {
      const lines = sources.get(entry.file);
      if (!lines) throw new Error(`${entry.file} should exist in scanned roots`);
      expect(entry.reason.trim().length).toBeGreaterThan(20);
      if (!lines.some((line) => matches(entry.pattern, line))) {
        throw new Error(`${entry.file} allowlist pattern should match current source: ${entry.pattern}`);
      }
    }

    const componentFiles = walkTsFiles(path.join(root, "components"), /^[A-Z].*\.tsx$/).sort();
    const registryPaths = rtlComponentRegistry.map((item) => item.path);
    const sortedRegistry = [...registryPaths].sort();
    expect(sortedRegistry).toEqual(componentFiles);
    expect(new Set(registryPaths).size).toBe(registryPaths.length);
    expect(registryPaths).toEqual(sortedRegistry);
    for (const item of rtlComponentRegistry) {
      expect(fs.existsSync(path.join(root, item.path))).toBe(true);
      expect(item.notes.trim().length).toBeGreaterThan(12);
      expect(item.path).toMatch(/^components\/.+\.tsx$/);
    }
  });
});
