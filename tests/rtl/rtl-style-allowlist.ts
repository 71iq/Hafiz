export type RtlStyleAllowlistEntry = {
  file: string;
  pattern: string | RegExp;
  reason: string;
};

export const rtlStyleAllowlist: RtlStyleAllowlistEntry[] = [
  {
    file: "components/habit/ZaytAnimation.tsx",
    pattern: /left: -reach\.x, right: -reach\.x/,
    reason: "The mascot touch target extends equally on both horizontal sides in either direction.",
  },
  {
    file: "components/mushaf/AyahDetailModal.tsx",
    pattern: /^\s*textAlign: "left",$/,
    reason: "The English tafsir paragraph follows its source language in either interface language.",
  },
  {
    file: "app/(tabs)/mushaf.tsx",
    pattern: /left|right|marginLeft|marginRight|borderLeftWidth|borderRightWidth/,
    reason: "Reader route contains full-width overlays, page-spread coordinates, and Quran-specific geometry for later Playwright coverage.",
  },
  {
    file: "components/flashcards/SessionCardViews.tsx",
    pattern: /textAlign: "right"|mr-/,
    reason: "Flashcard Arabic/Quran answer text is intentionally RTL; session layout is deferred to route-level coverage.",
  },
  {
    file: "app/onboarding.tsx",
    pattern: /right|left|textAlign: "right"/,
    reason: "Onboarding has preexisting language-specific positioning that will be covered by the RTL route phase.",
  },
  {
    file: "components/SearchCommand.tsx",
    pattern: /marginLeft|marginRight|textAlign: "left"|textAlign: "right"|ml-/,
    reason: "Search results mix Quran, Arabic, and English text; modal layout is deferred to Playwright RTL checks.",
  },
  {
    file: "components/auth/AuthScreenShell.tsx",
    pattern: /left|right|borderLeftWidth|borderRightWidth/,
    reason: "Auth shell picks the directional ChevronLeft/ChevronRight back icon by locale; rows pin ltr and mirror explicitly.",
  },
  {
    file: "components/mushaf/AyahBlock.tsx",
    pattern: /left|right/,
    reason: "Ayah block uses full-bleed overlays and icon badges around protected Quran text.",
  },
  {
    file: "components/mushaf/FocusModeControls.tsx",
    pattern: /left|right|marginLeft/,
    reason: "Focus controls include full-width phone chrome and progress-thumb coordinates.",
  },
  {
    file: "components/mushaf/MushafSlider.tsx",
    pattern: /paddingLeft|paddingRight/,
    reason: "Slider center padding is symmetric wheel geometry, not semantic inline spacing.",
  },
  {
    file: "components/mushaf/PageMushaf.tsx",
    pattern: /left|right/,
    reason: "Page reader uses horizontal page coordinates and full-width overlays around unmirrored Mushaf content.",
  },
  {
    file: "components/mushaf/SurahHeader.tsx",
    pattern: /left|right/,
    reason: "Surah header has explicit decorative corner offsets that are already direction-branched in source.",
  },
  {
    file: "components/mushaf/WebSelectionMenu.tsx",
    pattern: /left|right/,
    reason: "Web selection menu placement uses measured browser selection coordinates.",
  },
  {
    file: "components/mushaf/WordToken.tsx",
    pattern: /^\s*(?:left: -\(LEFT_INK_EM \* em \+ 1\)|right: -rightGutter|textAlign: "right"),\s*$/,
    reason: "Android ink layer for QCF page glyphs: physical offsets in the font's own geometry inside the reader's fixed LTR word row (RF189).",
  },
  {
    file: "components/mushaf/WordTooltip.tsx",
    pattern: /borderLeft|borderRight/,
    reason: "Tooltip triangle uses transparent physical borders as a CSS drawing technique.",
  },
  {
    file: "components/progress/ActivityHeatmap.tsx",
    pattern: /left|marginLeft|marginRight|paddingLeft|paddingRight/,
    reason:
      "Heatmap cells and month labels use chart coordinates in a row laid out left to right; the weekday labels' gap toward the grid is a physical side for the same reason. Chronology must be checked explicitly later.",
  },
  {
    file: "components/ui/AppNavigation.tsx",
    pattern: /left|right/,
    reason: "Navigation contains direction-branched sidebar offsets plus centered absolute mobile chrome.",
  },
  {
    file: "components/ui/DropdownMenu.tsx",
    pattern: /left/,
    reason: "Dropdown placement uses measured trigger coordinates before internal menu rows mirror.",
  },
  {
    file: "components/ui/ResponsiveOverlay.tsx",
    pattern: /paddingRight/,
    reason: "Body scroll lock pads by the measured document scrollbar width so the page does not shift; it restores the previous value.",
  },
  {
    file: "components/ui/Skeleton.tsx",
    pattern: /pl-/,
    reason: "Skeleton indentation is a placeholder shape to revisit with row-level RTL skeleton tests.",
  },
  {
    file: "components/ui/Switch.tsx",
    pattern: /left/,
    reason: "Switch thumb position is internal control geometry, not page layout.",
  },
  {
    file: "components/ui/ThemeColorSwatch.tsx",
    pattern: /^\s*right:\s*5,\s*$/,
    reason:
      "The selected checkmark is decorative inside the color sample; its fixed right: 5 coordinate stays attached to that sample and does not encode reading order.",
  },
  {
    file: "components/ui/SyncIndicator.tsx",
    pattern: /-right-/,
    reason: "Sync status dot is icon-local and direction-neutral.",
  },
  {
    file: "components/ui/Toast.tsx",
    pattern: /left|right/,
    reason: "Toast is centered with full-width absolute positioning.",
  },
];
