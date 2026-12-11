import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";
import { GradingButtons } from "@/components/flashcards/GradingButtons";
import { HifzSetupFlow, setupSavedNotice } from "@/components/hifz/HifzSetupFlow";
import { HIDDEN, RecitationPage } from "@/components/hifz/RecitationPage";
import type { AppDatabase } from "@/lib/database/types";
import { Rating } from "@/lib/fsrs/scheduler";
import { buildRecitationPage } from "@/lib/hifz/page-data";
import { applyPreset, DEFAULT_HIFZ_PLAN, type HifzPlan } from "@/lib/hifz/plan";
import { applyHifzSetup } from "@/lib/hifz/setup";
import { strings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { formatClockMinutesForDisplay } from "@/lib/notifications/clock";
import { DirectionProvider } from "@/lib/ui/direction";
import { deferred } from "@/tests/jest/async";
import { makeSettings } from "@/tests/jest/settings";

const mockSettings = makeSettings({ effectiveTheme: "white" });

jest.mock("@/lib/fonts/loader", () => ({
  quranPageFontName: () => "test-page-font",
  quranPageFontPaletteStyle: () => null,
  quranPageMarkerFontPaletteStyle: () => null,
}));
jest.mock("@/lib/fonts/use-quran-page-font", () => ({ useQuranPageFontReady: () => true }));
jest.mock("@/components/notifications/PrayerTimesSetup", () => ({ PrayerTimesSetup: () => null }));
jest.mock("@/lib/hifz/setup", () => ({ applyHifzSetup: jest.fn(async () => ({ declaredPages: 0 })) }));
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return { ...actual, useSettings: () => mockSettings };
});

const s = strings.en;
const emptyDb = { getAllAsync: jest.fn(async () => []) } as unknown as AppDatabase;

async function renderSetup(
  opts: { db?: AppDatabase; initialPlan?: HifzPlan | null; language?: "en" | "ar"; onDone?: jest.Mock; steps?: number } = {},
) {
  const language = opts.language ?? "en";
  const text = strings[language];
  const view = render(
    <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
      <HifzSetupFlow
        db={opts.db ?? emptyDb}
        language={language}
        isDark={false}
        s={text}
        initialPlan={opts.initialPlan ?? null}
        onDone={opts.onDone ?? jest.fn()}
        onCancel={jest.fn()}
      />
    </DirectionProvider>,
  );
  await act(async () => {});
  for (let i = 0; i < (opts.steps ?? 0); i += 1) fireEvent.press(view.getByText(text.hifzContinue));
  return view;
}

async function saveSetup(view: ReturnType<typeof render>, extraContinues = 0) {
  for (let i = 0; i < extraContinues; i += 1) fireEvent.press(view.getByText(s.hifzContinue));
  await act(async () => {
    fireEvent.press(view.getByText(s.hifzSaveMemorized));
  });
  return jest.mocked(applyHifzSetup).mock.calls.at(-1)![1];
}

describe("RecitationPage accessibility, cloze and web layout", () => {
  const glyphs = "\ue001 \ue002 \ue003";
  const text = "بِسْمِ ٱللَّهِ";
  const page = buildRecitationPage(1, [{ surah: 1, ayah: 1, text_qcf2: glyphs, text_uthmani: text }], [], { "1": glyphs });
  const baseProps = { page, surahNames: new Map<number, string>(), width: 350, isDark: false, wordLabel: () => "1:1" };
  const shown = { ...HIDDEN, all: true };

  it("exposes Unicode for readable lines, respects cues/cloze/unaligned ayahs, and handles word marks", () => {
    const { rerender } = render(<RecitationPage {...baseProps} level={0} reveal={shown} />);
    expect(screen.getByLabelText(text)).toBeOnTheScreen();
    expect(screen.queryByText(glyphs)).toBeNull();
    expect(screen.getByText(glyphs, { includeHiddenElements: true })).toHaveStyle({ fontFamily: "test-page-font" });

    // Cues and cloze privacy across levels.
    rerender(<RecitationPage {...baseProps} level={1} reveal={HIDDEN} />);
    expect(screen.getByLabelText("بِ ٱ")).toBeOnTheScreen();
    const cloze = { surah: 1, ayah: 1, wordPos: 2 };
    rerender(<RecitationPage {...baseProps} level={1} reveal={HIDDEN} cloze={cloze} />);
    expect(screen.getByLabelText("بِ")).toBeOnTheScreen();
    expect(screen.queryByLabelText(/ٱ/)).toBeNull();
    rerender(<RecitationPage {...baseProps} level={0} reveal={HIDDEN} cloze={cloze} />);
    expect(screen.getByLabelText("بِسْمِ")).toBeOnTheScreen();
    expect(screen.queryByLabelText(/ٱ/)).toBeNull();
    rerender(<RecitationPage {...baseProps} level={4} reveal={HIDDEN} />);
    expect(screen.queryByLabelText(/ب|ٱ/)).toBeNull();

    // Word marking via accessibilityTap and visible glyph press.
    const onWordPress = jest.fn();
    const key = "1:1:1:0";
    rerender(<RecitationPage {...baseProps} level={4} reveal={shown} marked={new Set([key])} onWordPress={onWordPress} />);
    const btn = screen.getByRole("button", { name: "بِسْمِ, 1:1", selected: true });
    expect(screen.getAllByRole("button")).toHaveLength(2);
    fireEvent(btn, "accessibilityTap");
    fireEvent.press(screen.getByText("\ue001", { includeHiddenElements: true }));
    expect(onWordPress).toHaveBeenCalledTimes(2);
    expect(onWordPress).toHaveBeenNthCalledWith(1, page.lines[0].tokens[0], key);
    expect(onWordPress).toHaveBeenNthCalledWith(2, page.lines[0].tokens[0], key);

    // Unaligned ayah readable only when whole ayah is visible.
    const unaligned = buildRecitationPage(1, [{ surah: 1, ayah: 1, text_qcf2: glyphs, text_uthmani: "بِسْمِ" }], [], { "1": "\ue001", "2": "\ue002 \ue003" });
    rerender(<RecitationPage {...baseProps} page={unaligned} level={0} reveal={shown} />);
    expect(screen.getByLabelText("بِسْمِ")).toBeOnTheScreen();
    rerender(<RecitationPage {...baseProps} page={unaligned} level={0} reveal={shown} lineNumbers={new Set([1])} />);
    expect(screen.queryByLabelText("بِسْمِ")).toBeNull();
    rerender(<RecitationPage {...baseProps} page={unaligned} level={4} reveal={{ ...HIDDEN, count: 1 }} />);
    expect(screen.queryByLabelText("بِسْمِ")).toBeNull();
  });

  it("keeps neighboring web glyphs in printed positions while revealing only the selected ayah", () => {
    const platform = jest.replaceProperty(Platform, "OS", "web");
    try {
      const nextGlyphs = "\ue004 \ue005";
      const line = `${glyphs} ${nextGlyphs}`;
      const shared = buildRecitationPage(
        1,
        [
          { surah: 1, ayah: 1, text_qcf2: glyphs, text_uthmani: text },
          { surah: 2, ayah: 1, text_qcf2: nextGlyphs, text_uthmani: "الٓمٓ" },
        ],
        [],
        { "1": line },
      );
      render(<RecitationPage {...baseProps} page={shared} level={4} reveal={shown} ayahs={[{ surah: 1, ayah: 1 }]} />);
      const printed = { includeHiddenElements: true };
      expect(screen.getByText(line, printed)).toHaveStyle({ fontFamily: "test-page-font" });
      expect(screen.getByText("\ue001", printed)).not.toHaveStyle({ opacity: 0 });
      for (const glyph of nextGlyphs.split(" ")) expect(screen.getByText(glyph, printed)).toHaveStyle({ opacity: 0 });
      expect(screen.getByText(text)).toBeOnTheScreen();
      expect(screen.queryByText("الٓمٓ")).toBeNull();
    } finally {
      platform.restore();
    }
  });
});

describe("GradingButtons rubric and setupSavedNotice (GRD-02/03, 7.6)", () => {
  it("shows suggested grade and support cap when provided, and omits them for plain flashcards", () => {
    const view = render(<GradingButtons onGrade={jest.fn()} previews={{}} isDark={false} s={s} proposed={Rating.Good} maxRating={Rating.Good} />);
    expect(view.getByText(`${s.hifzSuggestedGrade}: ${s.flashcardsGood}`)).toBeTruthy();
    expect(view.getByText(`With this support, the highest grade is ${s.flashcardsGood}.`)).toBeTruthy();
    expect(view.getByRole("button", { name: s.flashcardsEasy }).props.accessibilityState).toMatchObject({ disabled: true });

    view.rerender(<GradingButtons onGrade={jest.fn()} previews={{}} isDark={false} s={s} />);
    expect(view.queryByText(new RegExp(s.hifzSuggestedGrade))).toBeNull();
    expect(view.queryByText(/highest grade/)).toBeNull();
  });

  it("reports only what a saved plan changes", () => {
    const base = { plan: DEFAULT_HIFZ_PLAN, declaredPages: 0, migratedPages: 0, firstPlan: false, unitSwitched: false, unitChanged: false, repetitionsChanged: false };
    expect(setupSavedNotice({ ...base, firstPlan: true }, s, "en")).toBe(s.hifzPlanSavedFirst);
    expect(setupSavedNotice(base, s, "en")).toBe(s.hifzPlanSavedReview);
    expect(setupSavedNotice({ ...base, repetitionsChanged: true }, s, "en")).toBe(s.hifzPlanSaved);
    expect(setupSavedNotice({ ...base, repetitionsChanged: true, plan: { ...DEFAULT_HIFZ_PLAN, method: "review_only" } }, s, "en")).toBe(s.hifzPlanSavedReview);
    expect(setupSavedNotice({ ...base, unitSwitched: true, migratedPages: 3 }, s, "en")).toBe(
      "Plan saved. 3 pages you reviewed ayah by ayah now review as whole pages. Their schedule is kept.",
    );
    expect(setupSavedNotice({ ...base, unitSwitched: true, plan: { ...DEFAULT_HIFZ_PLAN, unit: "ayah" } }, s, "en")).toBe(s.hifzPlanSavedToAyat);
    expect(setupSavedNotice({ ...base, unitChanged: true, plan: { ...DEFAULT_HIFZ_PLAN, unit: "half" } }, s, "en")).toBe(s.hifzPlanSavedUnitHalf);
  });
});

describe("HifzSetupFlow when step, second sitting, default pace and Not now (START-02, REMIND-07)", () => {
  const MAGHRIB = { kind: "prayer", prayer: "maghrib", offsetMinutes: 20 };
  const morning = interpolate(s.hifzWhenMorning, { time: formatClockMinutesForDisplay(8 * 60, "en") });
  const evening = interpolate(s.hifzWhenEvening, { time: formatClockMinutesForDisplay(20 * 60, "en") });
  const dbWith = (saved: string | null = null) =>
    ({
      getAllAsync: jest.fn(async (sql: string) =>
        sql.includes("user_settings") && saved !== null ? [{ key: "notif_pref_review_anchor", value: saved }] : [],
      ),
    }) as unknown as AppDatabase;
  const reviewSwitch = (v: ReturnType<typeof render>) => v.getByRole("switch", { name: s.notifReviewTitle });
  const mainChip = (v: ReturnType<typeof render>, name: string) => v.getAllByRole("radio", { name })[0];
  const reviewChip = (v: ReturnType<typeof render>, name: string) => {
    const chips = v.getAllByRole("radio", { name });
    expect(chips).toHaveLength(2);
    return chips[1];
  };

  beforeEach(() => jest.mocked(applyHifzSetup).mockClear());

  it("drops skipped step edits on Not now and updates intention line with chosen time", async () => {
    const view = await renderSetup({ steps: 1 });
    fireEvent.press(view.getByLabelText("Juz 30"));
    expect(view.getByLabelText("Juz 30").props.accessibilityState).toMatchObject({ checked: true });
    fireEvent.press(view.getByText(s.hifzNotNow));
    fireEvent.press(view.getByText(s.hifzUnitAyah));
    fireEvent.press(view.getByText(s.hifzNotNow));
    fireEvent.press(view.getByText(s.hifzBack));
    expect(view.getByRole("radio", { name: new RegExp(s.hifzUnitPage) }).props.accessibilityState).toMatchObject({ checked: true });
    expect(view.getByRole("radio", { name: new RegExp(s.hifzUnitAyah) }).props.accessibilityState).toMatchObject({ checked: false });
    fireEvent.press(view.getByText(s.hifzBack));
    expect(view.getByLabelText("Juz 30").props.accessibilityState).toMatchObject({ checked: false });
    for (let i = 0; i < 4; i += 1) fireEvent.press(view.getByText(s.hifzContinue));
    expect(view.getByText(/^I'll start my wird after Fajr\. A fixed time makes the habit easier/)).toBeTruthy();
    fireEvent.press(view.getByText(evening));
    expect(view.getByText(/^I'll start my wird in the evening\./)).toBeTruthy();
  });

  it("handles second sitting defaults, prayer/clock constraints, disabled states and prayer-times row", async () => {
    const view = await renderSetup({ db: dbWith(), steps: 5 });
    expect(view.getByText(s.hifzWhenTitle)).toBeTruthy();
    expect(view.getByText(s.hifzWhenAfterPrayerGroup)).toBeTruthy();
    expect(view.getByText(s.hifzWhenSetTimeGroup)).toBeTruthy();
    expect(view.getByText(morning)).toBeTruthy();
    expect(mainChip(view, "After Fajr").props.accessibilityState).toMatchObject({ checked: true });
    expect(reviewSwitch(view).props.accessibilityState).toMatchObject({ checked: false });
    expect(view.getByText(s.notifReviewHint)).toBeTruthy();
    expect("reviewAnchor" in (await saveSetup(view))).toBe(false);

    // Turning on after Fajr -> Maghrib checked, Fajr disabled, morning enabled, picking Isha saves it.
    fireEvent.press(reviewSwitch(view));
    expect(reviewSwitch(view).props.accessibilityState).toMatchObject({ checked: true });
    expect(reviewChip(view, "After Maghrib").props.accessibilityState).toMatchObject({ checked: true });
    expect(reviewChip(view, "After Fajr").props.accessibilityState).toMatchObject({ disabled: true });
    expect(reviewChip(view, morning).props.accessibilityState).toMatchObject({ disabled: false });
    expect(view.getByText(s.notifReviewSkipNote)).toBeTruthy();
    fireEvent.press(reviewChip(view, "After Isha"));
    expect((await saveSetup(view)).reviewAnchor).toEqual({ kind: "prayer", prayer: "isha", offsetMinutes: 20 });
    view.unmount();

    // Clock main hides prayer-times row; turning second sitting on brings it back.
    const cView = await renderSetup({ db: dbWith(), steps: 5 });
    fireEvent.press(mainChip(cView, morning));
    expect(cView.queryByText(s.notifPrayerTimesOptional)).toBeNull();
    fireEvent.press(reviewSwitch(cView));
    expect(reviewChip(cView, "After Maghrib").props.accessibilityState).toMatchObject({ checked: true });
    expect(cView.getByText(s.notifPrayerTimesOptional)).toBeTruthy();
    cView.unmount();

    // Maghrib main allows only After Isha (evening disabled).
    const mView = await renderSetup({ db: dbWith(), steps: 5 });
    fireEvent.press(mainChip(mView, "After Maghrib"));
    fireEvent.press(reviewSwitch(mView));
    expect(reviewChip(mView, "After Isha").props.accessibilityState).toMatchObject({ checked: true, disabled: false });
    const rChips = mView.getAllByRole("radio").slice(7);
    expect(rChips).toHaveLength(7);
    expect(rChips.filter((c) => !c.props.accessibilityState.disabled)).toHaveLength(1);
    expect(reviewChip(mView, evening).props.accessibilityState).toMatchObject({ disabled: true });
    mView.unmount();

    // Isha or evening main disables switch with reason.
    for (const label of ["After Isha", evening]) {
      const v = await renderSetup({ db: dbWith(), steps: 5 });
      fireEvent.press(mainChip(v, label));
      expect(reviewSwitch(v).props.accessibilityState).toMatchObject({ checked: false, disabled: true });
      expect(v.getByText(s.notifReviewNeedsEarlier)).toBeTruthy();
      v.unmount();
    }
  });

  it("loads saved second sitting values, handles load failures, custom clock, main moving past it, and Arabic RTL", async () => {
    const view = await renderSetup({ db: dbWith(JSON.stringify(MAGHRIB)), steps: 5 });
    expect(reviewSwitch(view).props.accessibilityState).toMatchObject({ checked: true });
    expect(reviewChip(view, "After Maghrib").props.accessibilityState).toMatchObject({ checked: true });
    expect("reviewAnchor" in (await saveSetup(view))).toBe(false);
    // Moving main past saved Maghrib keeps it with skip note, and turning off saves null.
    fireEvent.press(mainChip(view, "After Isha"));
    expect(reviewSwitch(view).props.accessibilityState).toMatchObject({ checked: true, disabled: false });
    expect(reviewChip(view, "After Maghrib").props.accessibilityState).toMatchObject({ checked: true, disabled: true });
    expect(view.getByText(s.notifReviewSkipNote)).toBeTruthy();
    expect("reviewAnchor" in (await saveSetup(view))).toBe(false);
    fireEvent.press(reviewSwitch(view));
    expect((await saveSetup(view)).reviewAnchor).toBeNull();
    view.unmount();

    const off = await renderSetup({ db: dbWith("off"), steps: 5 });
    expect(reviewSwitch(off).props.accessibilityState).toMatchObject({ checked: false });
    expect("reviewAnchor" in (await saveSetup(off))).toBe(false);
    off.unmount();

    const clock = await renderSetup({ db: dbWith(JSON.stringify({ kind: "clock", minutes: 21 * 60 + 15 })), steps: 5 });
    expect(reviewSwitch(clock).props.accessibilityState).toMatchObject({ checked: true });
    expect(clock.getByText(interpolate(s.notifClockValue, { time: formatClockMinutesForDisplay(21 * 60 + 15, "en") }))).toBeTruthy();
    clock.unmount();

    // Failed settings load: untouched omits reviewAnchor; toggled saves MAGHRIB.
    const failing = () =>
      ({ getAllAsync: jest.fn(async (sql: string) => { if (sql.includes("user_settings")) throw new Error("locked"); return []; }) }) as unknown as AppDatabase;
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const untouched = await renderSetup({ db: failing(), steps: 5 });
      expect("reviewAnchor" in (await saveSetup(untouched))).toBe(false);
      untouched.unmount();
      const toggled = await renderSetup({ db: failing(), steps: 5 });
      fireEvent.press(reviewSwitch(toggled));
      expect((await saveSetup(toggled)).reviewAnchor).toEqual(MAGHRIB);
      toggled.unmount();
    } finally {
      warn.mockRestore();
    }

    // Arabic RTL copy.
    const arView = await renderSetup({ db: dbWith(), language: "ar", steps: 5 });
    expect(arView.getByText("متى تجلس لوِردك؟")).toBeTruthy();
    expect(arView.getByText(/^سأبدأ وِردي بعد الفجر\. الوقت الثابت يجعل العادة أيسر/)).toBeTruthy();
    expect(arView.getByText("جلسة ثانية للمراجعة")).toBeTruthy();
    expect(arView.getByText("بعد الصلاة")).toBeTruthy();
    expect(arView.getByText("في وقت محدد")).toBeTruthy();
  });

  it("defaults new setups to beginner pace, restores it from Keep->Both, and preserves stored pace on edits", async () => {
    const paceOf = (p: HifzPlan) => ({ newPerDay: p.newPerDay, recentEvery: p.recentEvery, dailyBudgetMin: p.dailyBudgetMin });
    const beginner = { newPerDay: 0.25, recentEvery: 2, dailyBudgetMin: 20 };

    const v1 = await renderSetup({ steps: 5 });
    expect(paceOf((await saveSetup(v1)).plan)).toEqual(beginner);
    v1.unmount();

    const v2 = await renderSetup();
    fireEvent.press(v2.getByText(s.hifzGoalKeep));
    fireEvent.press(v2.getByText(s.hifzGoalBoth));
    const p2 = (await saveSetup(v2, 5)).plan;
    expect(p2.method).toBe("standard");
    expect(paceOf(p2)).toEqual(beginner);
    v2.unmount();

    const v3 = await renderSetup({ initialPlan: applyPreset(DEFAULT_HIFZ_PLAN, "part_time_adult"), steps: 5 });
    expect(paceOf((await saveSetup(v3)).plan)).toEqual({ newPerDay: 0.5, recentEvery: 1, dailyBudgetMin: 30 });
  });
});

describe("HifzSetupFlow pace, repetitions, surah picker, save recovery and meanings (SBQ-01, SPEC 3.6)", () => {
  const savedPlan: HifzPlan = { ...DEFAULT_HIFZ_PLAN, newPerDay: 1 };
  const surahRows = [
    { number: 1, name_arabic: "الفاتحة", name_english: "The Opening", ayah_count: 7 },
    { number: 67, name_arabic: "الملك", name_english: "The Sovereignty", ayah_count: 30 },
    { number: 68, name_arabic: "القلم", name_english: "The Pen", ayah_count: 52 },
  ];
  const radio = (v: ReturnType<typeof render>, name: string) => v.getByRole("radio", { name: new RegExp(name) });
  const checked = (v: ReturnType<typeof render>, name: string) => radio(v, name).props.accessibilityState?.checked;

  beforeEach(() => jest.mocked(applyHifzSetup).mockReset().mockResolvedValue({ declaredPages: 0 } as never));

  it("handles repetition visibility, presets, custom bounds, unit restoration, and Arabic digits (SBQ-01)", async () => {
    // Onboarding & review-only hide repetitions.
    const onb = await renderSetup({ initialPlan: null, steps: 4 });
    expect(onb.queryByText(s.hifzRepsTitle)).toBeNull();
    onb.unmount();

    const maint = await renderSetup({ initialPlan: applyPreset(savedPlan, "maintenance"), steps: 4 });
    expect(checked(maint, s.hifzPresetMaintenance)).toBe(true);
    expect(maint.queryByText(s.hifzRepsTitle)).toBeNull();
    maint.unmount();

    const keepGoal = await renderSetup({ initialPlan: savedPlan });
    fireEvent.press(keepGoal.getByText(s.hifzGoalKeep));
    for (let i = 0; i < 4; i += 1) fireEvent.press(keepGoal.getByText(s.hifzContinue));
    expect(keepGoal.getByText(s.hifzPaceTitle)).toBeTruthy();
    expect(keepGoal.queryByText(s.hifzRepsTitle)).toBeNull();
    keepGoal.unmount();

    // Skipped tracks step drops chosen ayah; short_surahs -> full_time restores page unit.
    const skipTracks = await renderSetup({ initialPlan: { ...savedPlan, unit: "page" }, steps: 2 });
    fireEvent.press(radio(skipTracks, s.hifzUnitAyah));
    fireEvent.press(skipTracks.getByText(s.hifzNotNow));
    expect(skipTracks.getByText(s.meaningsStepTitle)).toBeTruthy();
    fireEvent.press(skipTracks.getByText(s.hifzContinue));
    fireEvent.press(radio(skipTracks, s.hifzPresetFullTime));
    expect((await saveSetup(skipTracks, 1)).plan.unit).toBe("page");
    skipTracks.unmount();

    const restoreUnit = await renderSetup({ initialPlan: { ...savedPlan, unit: "page" }, steps: 4 });
    fireEvent.press(radio(restoreUnit, s.hifzPresetShort));
    expect(restoreUnit.getByText(new RegExp(s.hifzPresetAyahByAyah.replace(".", "\\.")))).toBeTruthy();
    fireEvent.press(radio(restoreUnit, s.hifzPresetFullTime));
    expect((await saveSetup(restoreUnit, 1)).plan.unit).toBe("page");
    restoreUnit.unmount();

    // 20-times preset + radiogroup labels + attribution.
    const presetView = await renderSetup({ initialPlan: savedPlan, steps: 4 });
    const groups = presetView.UNSAFE_getAllByProps({ accessibilityRole: "radiogroup" }).map((n) => n.props.accessibilityLabel);
    expect(groups).toEqual(expect.arrayContaining([s.hifzPaceTitle, s.hifzRepsTitle]));
    expect(checked(presetView, s.hifzRepsLookingThenMemory)).toBe(true);
    expect(presetView.getByText(/Attributed to Shaykh 'Abd al-Muhsin al-Qasim\. We have not verified its exact wording\./)).toBeTruthy();
    fireEvent.press(radio(presetView, s.hifzRepsTwentyTimes));
    expect([checked(presetView, s.hifzRepsTwentyTimes), checked(presetView, s.hifzRepsLookingThenMemory)]).toEqual([true, false]);
    const p20 = (await saveSetup(presetView, 1)).plan;
    expect(p20.memorizeRepetitions).toEqual({ listen: 3, looking: 20, cleanInARow: 3 });
    expect(p20.newPerDay).toBe(1);
    presetView.unmount();

    // Custom steppers and bounds.
    const customView = await renderSetup({ initialPlan: savedPlan, steps: 4 });
    expect(customView.queryByLabelText("More: Reads while looking")).toBeNull();
    fireEvent.press(radio(customView, s.hifzRepsCustom));
    expect(checked(customView, s.hifzRepsCustom)).toBe(true);
    for (let i = 0; i < 5; i += 1) fireEvent.press(customView.getByLabelText("More: Reads while looking"));
    expect(customView.getByText("15")).toBeTruthy();
    for (let i = 0; i < 3; i += 1) fireEvent.press(customView.getByLabelText("Fewer: Clean recitations"));
    expect(customView.getByLabelText("Fewer: Clean recitations").props.accessibilityState).toMatchObject({ disabled: true });
    for (let i = 0; i < 3; i += 1) fireEvent.press(customView.getByLabelText("More: Listens"));
    expect(customView.getByLabelText("More: Listens").props.accessibilityState).toMatchObject({ disabled: true });
    expect((await saveSetup(customView, 1)).plan.memorizeRepetitions).toEqual({ listen: 5, looking: 15, cleanInARow: 1 });
    customView.unmount();

    // Existing custom counts replaced by preset; Arabic custom counts show Arabic digits.
    const existing = await renderSetup({ initialPlan: { ...savedPlan, memorizeRepetitions: { listen: 2, looking: 12, cleanInARow: 4 } }, steps: 4 });
    expect(checked(existing, s.hifzRepsCustom)).toBe(true);
    expect(existing.getByText("12")).toBeTruthy();
    fireEvent.press(radio(existing, s.hifzRepsLookingThenMemory));
    expect(existing.queryByLabelText("More: Reads while looking")).toBeNull();
    expect((await saveSetup(existing, 1)).plan.memorizeRepetitions).toEqual({ listen: 3, looking: 10, cleanInARow: 3 });
    existing.unmount();

    const ar = strings.ar;
    const arView = await renderSetup({ initialPlan: { ...savedPlan, memorizeRepetitions: { listen: 2, looking: 12, cleanInARow: 4 } }, language: "ar", steps: 4 });
    expect(arView.getByText(ar.hifzRepsTitle)).toBeTruthy();
    expect(arView.getByText("١٢")).toBeTruthy();
    expect(arView.getByLabelText(`أكثر: ${ar.hifzRepsLooking}`)).toBeTruthy();
  });

  it("handles save failure/retry, surah list retry, search/chips, +N collapse and Juz inclusion", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Save lock, failure recovery, and single retry preserving Juz 30 draft.
      const saveGate = deferred<never>();
      const onDone = jest.fn();
      jest.mocked(applyHifzSetup).mockReturnValueOnce(saveGate.promise);
      const saveView = await renderSetup({ db: { getAllAsync: jest.fn(async () => surahRows) } as unknown as AppDatabase, onDone, steps: 1 });
      fireEvent.press(saveView.getByLabelText("Juz 30"));
      for (let i = 0; i < 4; i += 1) fireEvent.press(saveView.getByText(s.hifzContinue));
      fireEvent.press(saveView.getByText(s.hifzSaveMemorized));
      expect(saveView.getByText(s.hifzSaving)).toBeTruthy();
      expect(saveView.getByRole("button", { name: s.hifzBack }).props.accessibilityState).toMatchObject({ busy: true, disabled: true });
      await act(async () => saveGate.reject(new Error("synthetic save failure")));
      expect(saveView.getByText(s.hifzSaveFailedGeneric)).toBeTruthy();
      expect(saveView.getByText(s.hifzWhenTitle)).toBeTruthy();
      expect(onDone).not.toHaveBeenCalled();
      jest.mocked(applyHifzSetup).mockResolvedValueOnce({ declaredPages: 20, migratedPages: 0 } as never);
      await act(async () => fireEvent.press(saveView.getByText(s.hifzSaveMemorized)));
      expect(applyHifzSetup).toHaveBeenCalledTimes(2);
      expect(jest.mocked(applyHifzSetup).mock.calls[1][1].memorizedJuz).toEqual([30]);
      expect(onDone).toHaveBeenCalledTimes(1);
      saveView.unmount();

      // Surah list retry, filter/select results, empty query, chips order/removal.
      const getAllAsync = jest.fn().mockRejectedValueOnce(new Error("load failure")).mockResolvedValue(surahRows);
      const surahView = await renderSetup({ db: { getAllAsync } as unknown as AppDatabase, steps: 1 });
      fireEvent.press(surahView.getByText(s.hifzBySurah));
      expect(surahView.getByText(s.setupSurahsLoadFailed)).toBeTruthy();
      await act(async () => fireEvent.press(surahView.getByText(s.setupRetry)));
      expect(surahView.queryByText(s.setupSurahsLoadFailed)).toBeNull();
      expect(surahView.getByText("67. Al-Mulk")).toBeTruthy();
      expect(surahView.getByText("30 ayahs")).toBeTruthy();

      fireEvent.press(surahView.getByText("1. Al-Fatiha"));
      fireEvent.changeText(surahView.getByPlaceholderText(s.setupSurahSearchPlaceholder), "Mulk");
      fireEvent.press(surahView.getByText(s.setupSelectResults));
      fireEvent.changeText(surahView.getByPlaceholderText(s.setupSurahSearchPlaceholder), "zzz");
      expect(surahView.getByText(s.setupNoSurahMatches.replace("{{query}}", "zzz"))).toBeTruthy();
      fireEvent.press(surahView.getByText(s.homeSearchClear));
      expect(surahView.getByText("2 surahs")).toBeTruthy();
      expect(surahView.getByLabelText("Remove Al-Fatiha")).toBeTruthy();
      expect(surahView.getByLabelText("Remove Al-Mulk")).toBeTruthy();
      surahView.unmount();
    } finally {
      warn.mockRestore();
    }

    // Selection order, removal, +N chip collapse.
    const chipView = await renderSetup({ db: { getAllAsync: jest.fn(async () => surahRows) } as unknown as AppDatabase, steps: 1 });
    fireEvent.press(chipView.getByLabelText("Juz 30"));
    fireEvent.press(chipView.getByText(s.hifzBySurah));
    fireEvent.press(chipView.getByText("68. Al-Qalam"));
    fireEvent.press(chipView.getByText("1. Al-Fatiha"));
    const tree = JSON.stringify(chipView.toJSON());
    expect(tree.indexOf("1 juz · 2 surahs")).toBeGreaterThan(-1);
    expect(tree.indexOf("1 juz · 2 surahs")).toBeLessThan(tree.indexOf("1. Al-Fatiha"));
    expect(chipView.getAllByLabelText(/^Remove /).map((c) => c.props.accessibilityLabel)).toEqual(["Remove Juz 30", "Remove Al-Fatiha", "Remove Al-Qalam"]);
    fireEvent.press(chipView.getByLabelText("Remove Al-Qalam"));
    expect(chipView.queryByLabelText("Remove Al-Qalam")).toBeNull();
    expect(chipView.getByRole("checkbox", { name: /68\. Al-Qalam/ }).props.accessibilityState).toMatchObject({ checked: false });
    fireEvent.press(chipView.getByLabelText("Remove Juz 30"));
    expect(chipView.getByText("1 surah")).toBeTruthy();
    chipView.unmount();

    const collapseView = await renderSetup({ db: { getAllAsync: jest.fn(async () => surahRows) } as unknown as AppDatabase, steps: 1 });
    for (const juz of [1, 2, 3, 4, 5, 6, 7, 8]) fireEvent.press(collapseView.getByLabelText(`Juz ${juz}`));
    expect(collapseView.getAllByLabelText(/^Remove /)).toHaveLength(6);
    fireEvent.press(collapseView.getByText("+2"));
    expect(collapseView.getAllByLabelText(/^Remove /)).toHaveLength(8);
    expect(collapseView.getByLabelText(s.sharedShowLess)).toBeTruthy();
    collapseView.unmount();

    // Included in Juz 30 + preserving surah tab across Continue & Back.
    const withPages = [
      { ...surahRows[0], first_page: 1, last_page: 1 },
      { ...surahRows[1], first_page: 562, last_page: 564 },
      { number: 78, name_arabic: "النبأ", name_english: "The Tidings", ayah_count: 40, first_page: 582, last_page: 583 },
    ];
    const juzView = await renderSetup({ db: { getAllAsync: jest.fn(async () => withPages) } as unknown as AppDatabase, steps: 1 });
    fireEvent.press(juzView.getByLabelText("Juz 30"));
    fireEvent.press(juzView.getByText(s.hifzBySurah));
    expect(juzView.getByRole("checkbox", { name: /78\. An-Naba/ })).toBeTruthy();
    expect(juzView.getAllByText("Included in Juz 30")).toHaveLength(1);
    fireEvent.press(juzView.getByText(s.hifzContinue));
    fireEvent.press(juzView.getByText(s.hifzBack));
    expect(juzView.getByPlaceholderText(s.setupSurahSearchPlaceholder)).toBeTruthy();
  });

  it("handles word meanings step rating, Not now, async stored load and load failure (SPEC 3.6)", async () => {
    const mView = await renderSetup({ steps: 3 });
    expect(mView.getByText(s.meaningsStepTitle)).toBeTruthy();
    fireEvent.press(mView.getByRole("radio", { name: new RegExp(`^${s.meaningsRateArabic2}`) }));
    fireEvent.press(mView.getByRole("radio", { name: new RegExp(`^${s.meaningsRateRecited2}`) }));
    fireEvent.press(mView.getByRole("radio", { name: new RegExp(`^${s.meaningsChooseForMe}`) }));
    expect(mView.getByText("You know the commonest 700 words.")).toBeTruthy();
    expect((await saveSetup(mView, 2)).meanings).toEqual({ inDailyStudy: true, language: "ar", languagePicked: false, level: 3 });
    mView.unmount();

    const dropView = await renderSetup({ steps: 3 });
    fireEvent.press(dropView.getByRole("switch", { name: s.studyDecksMeaningsHint }));
    fireEvent.press(dropView.getByText(s.hifzNotNow));
    expect((await saveSetup(dropView, 1)).meanings).toEqual({ inDailyStudy: true, language: "en", languagePicked: false, level: null });
    dropView.unmount();

    // Async stored choices arriving after goal step survive an earlier skipped step.
    const gate = deferred<void>();
    const stored = [
      { key: "habit_study_meanings", value: "false" },
      { key: "habit_meanings_language", value: "ar" },
      { key: "habit_meanings_level", value: "2" },
    ];
    const asyncDb = {
      getAllAsync: jest.fn(async (sql: string) => {
        if (!sql.includes("user_settings")) return [];
        await gate.promise;
        return stored;
      }),
    } as unknown as AppDatabase;
    const asyncView = await renderSetup({ db: asyncDb, initialPlan: DEFAULT_HIFZ_PLAN });
    fireEvent.press(asyncView.getByText(s.hifzContinue));
    await act(async () => gate.resolve());
    fireEvent.press(asyncView.getByText(s.hifzNotNow));
    fireEvent.press(asyncView.getByText(s.hifzContinue));
    expect(asyncView.getByText(s.meaningsStepTitle)).toBeTruthy();
    expect(asyncView.getByRole("switch", { name: s.studyDecksMeaningsHint }).props.accessibilityState).toMatchObject({ checked: false });
    expect((await saveSetup(asyncView, 2)).meanings).toEqual({ inDailyStudy: false, language: "ar", languagePicked: false, level: null });
    asyncView.unmount();

    // Failed settings load + Not now leaves meanings undefined.
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const failDb = { getAllAsync: jest.fn(async (sql: string) => { if (sql.includes("user_settings")) throw new Error("fail"); return []; }) } as unknown as AppDatabase;
      const failView = await renderSetup({ db: failDb, steps: 3 });
      fireEvent.press(failView.getByRole("switch", { name: s.studyDecksMeaningsHint }));
      fireEvent.press(failView.getByText(s.hifzNotNow));
      expect((await saveSetup(failView, 1)).meanings).toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });
});
