import React from "react";
import * as ReactNative from "react-native";
import { act, fireEvent, fireEventAsync, render, waitFor, within } from "@testing-library/react-native";
import type { ReactTestInstance } from "react-test-renderer";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { DeckCardsSheet } from "@/components/flashcards/DeckCardsSheet";
import {
  DeckReviewSettingsSheet,
  formatStepText,
  SchedulerOptionsPanel,
} from "@/components/flashcards/DeckReviewSettingsSheet";
import { SmartDeckFilterSheet } from "@/components/flashcards/SmartDeckFilterSheet";
import { OverlayBody, OverlayHeader, ResponsiveSheet } from "@/components/ui/ResponsiveOverlay";
import { formatLocalDateInput, parseDueDateInput } from "@/lib/date";
import { StudyCardDeletedError } from "@/lib/fsrs/card-errors";
import {
  deleteStudyCard,
  getDeckCardsForList,
  putDeckReviewSettings,
  readDeckReviewSettings,
  resetStudyCardProgress,
  setStudyCardBuried,
  setStudyCardDueDate,
  setStudyCardMarked,
  setStudyCardSuspended,
  writeDeckReviewSettings,
} from "@/lib/fsrs/queries";
import { State } from "@/lib/fsrs/scheduler";
import {
  materializeSmartDeckCards,
  putSmartDeckFilter,
  readSmartDeckFilter,
  type SmartDeckId,
} from "@/lib/fsrs/smart-decks";
import type { DeckCardListItem, DeckReviewSettings, StudyCardRow } from "@/lib/fsrs/types";
import { strings, type UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import { DirectionProvider, textStartStyle } from "@/lib/ui/direction";
import { SIDEBAR_BREAKPOINT } from "@/lib/ui/viewport";
import { deferred as createDeferred, type Deferred } from "@/tests/jest/async";
import { makeSettings } from "@/tests/jest/settings";
import { expectWritingDirection, flattenStyle } from "../rtl/rtl-test-utils";

const mockTx = { tx: true };
const mockDatabase = {
  name: "isolated-deck-sheets-fixture",
  getAllAsync: jest.fn<Promise<unknown[]>, [string]>(async () => []),
  withTransactionAsync: jest.fn(async (work: (tx: unknown) => Promise<void>) => work(mockTx)),
};
const mockSettings = makeSettings({ uiLanguage: "ar", effectiveTheme: "beige" });

const originalWindow = ReactNative.Dimensions.get("window");
const originalScreen = ReactNative.Dimensions.get("screen");
const NativeModal = ReactNative.Modal;

jest.mock("@/lib/navigation/open-mushaf", () => ({ useOpenMushaf: () => jest.fn() }));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDatabase }));
jest.mock("@/lib/settings/context", () => {
  const actual = jest.requireActual<typeof import("@/lib/settings/context")>("@/lib/settings/context");
  return { ...actual, useSettings: () => mockSettings };
});
jest.mock("@/lib/fsrs/queries", () => ({
  deleteStudyCard: jest.fn(),
  getDeckCardsForList: jest.fn(),
  resetStudyCardProgress: jest.fn(),
  setStudyCardBuried: jest.fn(),
  setStudyCardDueDate: jest.fn(),
  setStudyCardMarked: jest.fn(),
  setStudyCardSuspended: jest.fn(),
  readDeckReviewSettings: jest.fn(),
  writeDeckReviewSettings: jest.fn(),
  putDeckReviewSettings: jest.fn(),
}));
jest.mock("@/lib/fsrs/smart-decks", () => ({
  SMART_DECK_IDS: {
    retention: "default-retention",
    mutashabihat: "default-mutashabihat",
    similarTails: "default-similar-tails",
    qiraat: "default-qiraat",
    reasonsOfRevelation: "default-reasons-of-revelation",
  },
  readSmartDeckFilter: jest.fn(),
  putSmartDeckFilter: jest.fn(),
  materializeSmartDeckCards: jest.fn(),
}));

type RenderedNode = ReturnType<ReturnType<typeof render>["getByText"]>;
type Locale = "ar" | "en";
type EditorKind = "deck" | "smart";

function configureSettings(language: Locale, isDark: boolean) {
  Object.assign(mockSettings, makeSettings({ uiLanguage: language, effectiveTheme: isDark ? "dark" : "beige" }));
}

function setViewport(width: number, height = 844) {
  ReactNative.Dimensions.set({ window: { width, height, scale: 1, fontScale: 1 }, screen: { width, height, scale: 1, fontScale: 1 } });
}

const localDateWithOffset = (days: number) => {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d;
};

function getTextButton(view: ReturnType<typeof render>, label: string): RenderedNode {
  let cur: RenderedNode | null = view.getByText(label);
  while (cur.parent) {
    cur = cur.parent;
    if (cur.props.accessibilityState && typeof cur.props.accessibilityState === "object") return cur;
  }
  throw new Error(`No rendered button for ${label}`);
}

function dialogButtons(modal: Parameters<typeof within>[0]) {
  const close = new Set([strings.en.genericClose, strings.ar.genericClose]);
  return within(modal).getAllByRole("button").filter((b) => !close.has(b.props.accessibilityLabel));
}

function getVisibleModalForNode(node: RenderedNode): RenderedNode {
  let modal: RenderedNode | null = node;
  while (modal && modal.type !== NativeModal) modal = modal.parent;
  if (!modal) throw new Error("The expected visible NativeModal was not rendered");
  expect(modal.props.visible).toBe(true);
  return modal;
}

async function withDeckWarn<T>(failure: Error, d: Deferred<T>, run: () => Promise<void>) {
  const expected: [string, Error] = ["[DeckCardsSheet] Card action failed:", failure];
  const origWarn = console.warn;
  const spy = jest.spyOn(console, "warn").mockImplementation((...args) => {
    if (!(args.length === 2 && args[0] === expected[0] && args[1] === expected[1])) origWarn(...args);
  });
  try {
    try {
      await run();
    } finally {
      d.reject(failure);
      await act(async () => { await d.promise.catch(() => undefined); });
    }
    expect(spy.mock.calls).toEqual([expected]);
  } finally {
    spy.mockRestore();
  }
}

const rejectDeferred = async <T,>(d: Deferred<T>, failure: Error) => {
  d.reject(failure);
  await act(async () => { await d.promise.catch(() => undefined); });
};

describe("DeckCardsSheet due-date editor, list states, search and actions", () => {
  const safeAreaMetrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
  const makeCard = (id: string, title: string, due: Date): DeckCardListItem => {
    const dueIso = due.toISOString();
    return {
      id, deck_id: "deck-1", due: dueIso, stability: 0, difficulty: 0, elapsed_days: 0, scheduled_days: 0,
      learning_steps: 0, reps: 0, lapses: 0, state: State.New, last_review: null, suspended_at: null,
      buried_until: null, marked_at: null, created_at: dueIso, updated_at: dueIso, reference: id, title,
      subtitle: `Subtitle for ${title}`, titleAr: title, subtitleAr: `Subtitle for ${title}`,
      preview: `Preview for ${title}`, searchText: `${title} ${id}`, kind: "ayah", isVirtual: false,
    };
  };
  const firstCard = makeCard("card-1", "First card", localDateWithOffset(2));
  const secondCard = makeCard("card-2", "Second card", localDateWithOffset(5));
  const deckCards = [firstCard, secondCard];
  const mockMeasureInWindow = jest.fn((cb: (x: number, y: number, w: number, h: number) => void) => cb(24, 120, 32, 32));

  const renderDeck = (onClose = jest.fn(), onChanged = jest.fn()) =>
    render(
      <SafeAreaProvider initialMetrics={safeAreaMetrics}>
        <DirectionProvider dir={mockSettings.isRTL ? "rtl" : "ltr"}>
          <DeckCardsSheet visible deckId="deck-1" deckTitle="Memorization" onClose={onClose} onChanged={onChanged} />
        </DirectionProvider>
      </SafeAreaProvider>,
      { concurrentRoot: false },
    );

  async function openSecondMenu(view: ReturnType<typeof render>, s: UIStrings) {
    const triggers = view.getAllByRole("button", { name: s.cardActionsTitle });
    expect(triggers).toHaveLength(2);
    const before = mockMeasureInWindow.mock.calls.length;
    fireEvent.press(triggers[1]);
    await waitFor(() => expect(mockMeasureInWindow.mock.calls.length).toBeGreaterThan(before));
    await act(async () => { await new Promise<void>((r) => requestAnimationFrame(() => r())); });
  }

  async function openSecondEditor(view: ReturnType<typeof render>, s: UIStrings) {
    await openSecondMenu(view, s);
    await waitFor(() => expect(view.getByRole("menuitem", { name: s.cardSetDueDate })).toBeTruthy());
    fireEvent.press(view.getByRole("menuitem", { name: s.cardSetDueDate }));
    await waitFor(() => expect(view.getByPlaceholderText(s.cardDueDatePlaceholder)).toBeTruthy());
    return view.getByPlaceholderText(s.cardDueDatePlaceholder);
  }

  async function openSecondConfirm(view: ReturnType<typeof render>, s: UIStrings, action: "delete" | "reset") {
    await openSecondMenu(view, s);
    const label = action === "delete" ? s.cardDelete : s.cardResetProgress;
    const msg = action === "delete" ? s.cardDeleteConfirm : s.cardResetConfirm;
    await waitFor(() => expect(view.getByRole("menuitem", { name: label })).toBeTruthy());
    fireEvent.press(view.getByRole("menuitem", { name: label }));
    await waitFor(() => expect(view.getByText(msg)).toBeTruthy());
    return getVisibleModalForNode(view.getByText(msg));
  }

  beforeEach(() => {
    configureSettings("ar", false);
    jest.resetAllMocks();
    jest.mocked(performance.now).mockImplementation(Date.now);
    mockMeasureInWindow.mockImplementation((cb) => cb(24, 120, 32, 32));
    jest.spyOn(ReactNative.View.prototype, "measureInWindow").mockImplementation((cb) => mockMeasureInWindow(cb));
    setViewport(390);
    jest.mocked(getDeckCardsForList).mockResolvedValue(deckCards);
  });

  afterEach(() => {
    act(() => { ReactNative.Dimensions.set({ window: originalWindow, screen: originalScreen }); });
    jest.restoreAllMocks();
  });

  it("keeps a finite clock, uses phone-pad on Android, and validates/cancels/reopens in Arabic light", async () => {
    expect(Number.isFinite(performance.now())).toBe(true);
    const s = strings.ar;
    const onClose = jest.fn();
    const onChanged = jest.fn();
    const view = renderDeck(onClose, onChanged);
    await waitFor(() => {
      expect(view.getByText(s.deckCardsTitle)).toBeTruthy();
      expect(view.getByText(firstCard.title)).toBeTruthy();
      expect(view.getByText(secondCard.title)).toBeTruthy();
    });
    expect(view.queryByPlaceholderText(s.cardDueDatePlaceholder)).toBeNull();

    const input = await openSecondEditor(view, s);
    expect(input.props).toMatchObject({
      value: formatLocalDateInput(new Date(secondCard.due)), keyboardType: "numbers-and-punctuation",
      placeholder: s.cardDueDatePlaceholder, placeholderTextColor: "#b9a085",
    });
    expect(input.props.autoCapitalize).toBeUndefined();
    expect(input.props.autoCorrect).toBeUndefined();
    expect(input.props.className).toContain("min-h-12 rounded-2xl bg-surface-low dark:bg-surface-dark-low");
    expect(flattenStyle(input.props.style)).toMatchObject({ textAlign: "right", writingDirection: "ltr" });
    expect(view.UNSAFE_getAllByType(ResponsiveSheet).find((n) => n.props.maxWidth === 420)?.props).toMatchObject({ maxWidth: 420, maxHeight: 460, avoidKeyboard: true });
    expect(flattenStyle(view.UNSAFE_getAllByType(ReactNative.Animated.View).find((n) => flattenStyle(n.props.style).maxHeight === 460)?.props.style)).toMatchObject({ width: 390, maxHeight: 460 });
    expect(view.UNSAFE_getAllByType(ReactNative.KeyboardAvoidingView)).not.toHaveLength(0);

    fireEvent.changeText(input, "not-a-date");
    fireEvent.press(getTextButton(view, s.cardSaveDueDate));
    await waitFor(() => expect(view.getByText(s.cardDueDateInvalid)).toBeTruthy());
    fireEvent.changeText(input, formatLocalDateInput(localDateWithOffset(-2)));
    expect(view.getByText(s.cardDueDateInvalid)).toBeTruthy();
    fireEvent.press(getTextButton(view, s.cardSaveDueDate));
    await waitFor(() => expect(view.getByText(s.cardDueDatePast)).toBeTruthy());
    expect(view.queryByText(s.cardDueDateInvalid)).toBeNull();
    expect(setStudyCardDueDate).not.toHaveBeenCalled();

    fireEvent.press(getTextButton(view, s.flashcardsCancel));
    await waitFor(() => expect(view.queryByPlaceholderText(s.cardDueDatePlaceholder)).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();

    const reopened = await openSecondEditor(view, s);
    expect(reopened.props.value).toBe(formatLocalDateInput(new Date(secondCard.due)));
    expect(view.queryByText(s.cardDueDatePast)).toBeNull();
  });

  it("uses phone-pad keyboard on Android", async () => {
    jest.replaceProperty(ReactNative.Platform, "OS", "android");
    const vAndroid = renderDeck();
    await waitFor(() => expect(vAndroid.getByText(secondCard.title)).toBeTruthy());
    expect((await openSecondEditor(vAndroid, strings.ar)).props.keyboardType).toBe("phone-pad");
  });

  it("enforces busy guards, persists card two, handles deleted-elsewhere and virtual cards (RF-183)", async () => {
    configureSettings("en", true);
    const s = strings.en;
    const onClose = jest.fn();
    const onChanged = jest.fn();
    const view = renderDeck(onClose, onChanged);
    await waitFor(() => expect(view.getByText(secondCard.title)).toBeTruthy());
    const input = await openSecondEditor(view, s);
    expect(input.props.placeholderTextColor).toBe("#737373");
    expect(flattenStyle(input.props.style)).toMatchObject({ textAlign: "left", writingDirection: "ltr" });
    expect(input.props.className).toContain("text-charcoal dark:text-neutral-100");

    const saveKey = formatLocalDateInput(localDateWithOffset(9));
    const parsed = parseDueDateInput(saveKey);
    if (!parsed.ok) throw new Error("Valid future date required");
    const d = createDeferred<StudyCardRow>();
    jest.mocked(setStudyCardDueDate).mockReturnValueOnce(d.promise);
    try {
      fireEvent.changeText(input, saveKey);
      fireEvent.press(getTextButton(view, s.cardSaveDueDate));
      await waitFor(() => expect(getTextButton(view, s.cardSaveDueDate).props.accessibilityState.disabled).toBe(true));
      expect(getTextButton(view, s.flashcardsCancel).props.accessibilityState.disabled).toBe(true);
      fireEvent(view.UNSAFE_getAllByType(NativeModal).at(-1)!, "requestClose");
      expect(view.getByPlaceholderText(s.cardDueDatePlaceholder)).toBeTruthy();

      d.resolve(secondCard);
      await act(async () => { await d.promise; });
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(view.queryByPlaceholderText(s.cardDueDatePlaceholder)).toBeNull();
      expect(setStudyCardDueDate).toHaveBeenCalledWith(mockDatabase, "deck-1", secondCard.id, parsed.date, { requireLive: true });
      expect(getDeckCardsForList).toHaveBeenCalledTimes(2);
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      d.resolve(secondCard);
      await act(async () => { await d.promise; });
    }
    view.unmount();

    // Deleted elsewhere refreshes list & shows cardDeletedElsewhere
    configureSettings("ar", false);
    const ar = strings.ar;
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const onChangedDel = jest.fn();
    jest.mocked(getDeckCardsForList).mockReset().mockResolvedValueOnce(deckCards).mockResolvedValueOnce([firstCard]);
    jest.mocked(setStudyCardDueDate).mockRejectedValueOnce(new StudyCardDeletedError());
    const vDel = renderDeck(jest.fn(), onChangedDel);
    await waitFor(() => expect(vDel.getByText(secondCard.title)).toBeTruthy());
    await openSecondEditor(vDel, ar);
    await fireEventAsync.press(getTextButton(vDel, ar.cardSaveDueDate));
    await waitFor(() => expect(vDel.getByText(ar.cardDeletedElsewhere)).toBeTruthy());
    expect(vDel.queryByPlaceholderText(ar.cardDueDatePlaceholder)).toBeNull();
    expect(vDel.queryByText(secondCard.title)).toBeNull();
    expect(vDel.queryByText(ar.cardActionFailed)).toBeNull();
    expect(onChangedDel).toHaveBeenCalledTimes(1);
    vDel.unmount();

    // Virtual card passes requireLive: false
    jest.mocked(getDeckCardsForList).mockResolvedValue([firstCard, { ...secondCard, isVirtual: true }]);
    jest.mocked(setStudyCardDueDate).mockReset().mockResolvedValue(secondCard);
    const vVirt = renderDeck();
    await waitFor(() => expect(vVirt.getByText(secondCard.title)).toBeTruthy());
    await openSecondEditor(vVirt, ar);
    await fireEventAsync.press(getTextButton(vVirt, ar.cardSaveDueDate));
    await waitFor(() => expect(setStudyCardDueDate).toHaveBeenCalledTimes(1));
    expect(jest.mocked(setStudyCardDueDate).mock.calls[0][4]).toEqual({ requireLive: false });
  });

  it("keeps the editor open on rejected date writes, retries in English dark, and clears errors on reopen in Arabic light", async () => {
    // English dark: reject then retry
    configureSettings("en", true);
    const en = strings.en;
    const onClose = jest.fn();
    const onChanged = jest.fn();
    const vEn = renderDeck(onClose, onChanged);
    await waitFor(() => expect(vEn.getByText(secondCard.title)).toBeTruthy());
    const enInput = await openSecondEditor(vEn, en);
    const dEn = createDeferred<StudyCardRow>();
    const errEn = new Error("write failed");
    jest.mocked(setStudyCardDueDate).mockReturnValueOnce(dEn.promise).mockResolvedValueOnce(secondCard);
    await withDeckWarn(errEn, dEn, async () => {
      const dueKey = formatLocalDateInput(new Date(secondCard.due));
      const parsed = parseDueDateInput(dueKey);
      if (!parsed.ok) throw new Error("Valid date");
      fireEvent.press(getTextButton(vEn, en.cardSaveDueDate));
      await waitFor(() => {
        expect(getTextButton(vEn, en.cardSaveDueDate).props.accessibilityState.disabled).toBe(true);
        expect(getTextButton(vEn, en.flashcardsCancel).props.accessibilityState.disabled).toBe(true);
      });
      fireEvent.press(getTextButton(vEn, en.cardSaveDueDate));
      expect(setStudyCardDueDate).toHaveBeenCalledTimes(1);
      fireEvent(getVisibleModalForNode(enInput), "requestClose");
      expect(vEn.getByPlaceholderText(en.cardDueDatePlaceholder)).toBeTruthy();

      await rejectDeferred(dEn, errEn);
      const modal = getVisibleModalForNode(enInput);
      const errNode = within(modal).getByText(en.cardActionFailed);
      expectWritingDirection(errNode, "ltr");
      expect(enInput.props.value).toBe(dueKey);
      expect(getTextButton(vEn, en.cardSaveDueDate).props.accessibilityState.disabled).toBe(false);
      expect(onChanged).not.toHaveBeenCalled();

      await fireEventAsync.press(within(modal).getByRole("button", { name: en.cardSaveDueDate }));
      await waitFor(() => expect(vEn.queryByPlaceholderText(en.cardDueDatePlaceholder)).toBeNull());
      expect(setStudyCardDueDate).toHaveBeenCalledTimes(2);
      expect(setStudyCardDueDate).toHaveBeenNthCalledWith(2, mockDatabase, "deck-1", secondCard.id, parsed.date, { requireLive: true });
      expect(getDeckCardsForList).toHaveBeenCalledTimes(2);
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(onClose).not.toHaveBeenCalled();
    });
    vEn.unmount();

    // Arabic light: reject -> invalid replaces actionFailed -> cancel & reopen clears
    configureSettings("ar", false);
    const ar = strings.ar;
    jest.mocked(getDeckCardsForList).mockClear();
    jest.mocked(setStudyCardDueDate).mockClear();
    const vAr = renderDeck();
    await waitFor(() => expect(vAr.getByText(secondCard.title)).toBeTruthy());
    const arInput = await openSecondEditor(vAr, ar);
    const failedKey = formatLocalDateInput(localDateWithOffset(9));
    const dAr = createDeferred<StudyCardRow>();
    const errAr = new Error("Arabic date write failed");
    jest.mocked(setStudyCardDueDate).mockReturnValueOnce(dAr.promise);
    await withDeckWarn(errAr, dAr, async () => {
      fireEvent.changeText(arInput, failedKey);
      fireEvent.press(getTextButton(vAr, ar.cardSaveDueDate));
      await waitFor(() => expect(getTextButton(vAr, ar.cardSaveDueDate).props.accessibilityState.disabled).toBe(true));
      await rejectDeferred(dAr, errAr);
      const modal = getVisibleModalForNode(arInput);
      expectWritingDirection(within(modal).getByText(ar.cardActionFailed), "rtl");
      expectWritingDirection(arInput, "ltr");
      expect(arInput.props.value).toBe(failedKey);

      fireEvent.changeText(arInput, "not-a-date");
      fireEvent.press(within(modal).getByRole("button", { name: ar.cardSaveDueDate }));
      await waitFor(() => expect(within(getVisibleModalForNode(arInput)).getByText(ar.cardDueDateInvalid)).toBeTruthy());
      expect(within(getVisibleModalForNode(arInput)).queryByText(ar.cardActionFailed)).toBeNull();

      fireEvent.press(within(modal).getByRole("button", { name: ar.flashcardsCancel }));
      await waitFor(() => expect(vAr.queryByPlaceholderText(ar.cardDueDatePlaceholder)).toBeNull());
      const reopened = await openSecondEditor(vAr, ar);
      const reopenedModal = getVisibleModalForNode(reopened);
      expect(reopened.props.value).toBe(formatLocalDateInput(new Date(secondCard.due)));
      expect(within(reopenedModal).queryByText(ar.cardActionFailed)).toBeNull();
      expect(within(reopenedModal).queryByText(ar.cardDueDateInvalid)).toBeNull();
    });
  });

  it.each([
    ["Arabic light invalid-format", "ar", false, "not-a-date", "invalid"],
    ["English dark past-date", "en", true, formatLocalDateInput(localDateWithOffset(-2)), "past"],
  ] as const)("clears stale validation before a rejected valid save for %s", async (_label, language, isDark, invalidInput, kind) => {
    configureSettings(language, isDark);
    const s = strings[language];
    const onClose = jest.fn();
    const onChanged = jest.fn();
    const view = renderDeck(onClose, onChanged);
    await waitFor(() => expect(view.getByText(secondCard.title)).toBeTruthy());
    const input = await openSecondEditor(view, s);
    const modal = getVisibleModalForNode(input);
    const msg = kind === "past" ? s.cardDueDatePast : s.cardDueDateInvalid;
    const other = kind === "past" ? s.cardDueDateInvalid : s.cardDueDatePast;

    fireEvent.changeText(input, invalidInput);
    fireEvent.press(within(modal).getByRole("button", { name: s.cardSaveDueDate }));
    await waitFor(() => expect(within(modal).getByText(msg)).toBeTruthy());
    expect(within(modal).queryByText(other)).toBeNull();

    const validKey = formatLocalDateInput(localDateWithOffset(9));
    const parsed = parseDueDateInput(validKey);
    if (!parsed.ok) throw new Error("Valid future date");
    const d = createDeferred<StudyCardRow>();
    const failure = new Error("deck validation retry write failed");
    jest.mocked(setStudyCardDueDate).mockReturnValueOnce(d.promise);
    await withDeckWarn(failure, d, async () => {
      fireEvent.changeText(input, validKey);
      fireEvent.press(within(modal).getByRole("button", { name: s.cardSaveDueDate }));
      await waitFor(() => {
        expect(within(modal).queryByText(msg)).toBeNull();
        expect(within(modal).queryByText(other)).toBeNull();
        expect(within(modal).queryByText(s.cardActionFailed)).toBeNull();
        expect(getTextButton(view, s.cardSaveDueDate).props.accessibilityState.disabled).toBe(true);
        expect(getTextButton(view, s.flashcardsCancel).props.accessibilityState.disabled).toBe(true);
      });
      expect(setStudyCardDueDate).toHaveBeenCalledWith(mockDatabase, "deck-1", secondCard.id, parsed.date, { requireLive: true });
      fireEvent(modal, "requestClose");
      fireEvent.press(within(modal).getByRole("button", { name: s.cardSaveDueDate }));
      expect(setStudyCardDueDate).toHaveBeenCalledTimes(1);

      await rejectDeferred(d, failure);
      const failedModal = getVisibleModalForNode(input);
      expectWritingDirection(within(failedModal).getByText(s.cardActionFailed), language === "ar" ? "rtl" : "ltr");
      expect(input.props.value).toBe(validKey);
      expect(getTextButton(view, s.cardSaveDueDate).props.accessibilityState.disabled).toBe(false);
      expect(onChanged).not.toHaveBeenCalled();

      fireEvent.press(within(failedModal).getByRole("button", { name: s.flashcardsCancel }));
      await waitFor(() => expect(view.queryByPlaceholderText(s.cardDueDatePlaceholder)).toBeNull());
      const reopened = await openSecondEditor(view, s);
      const reopenedModal = getVisibleModalForNode(reopened);
      expect(reopened.props.value).toBe(formatLocalDateInput(new Date(secondCard.due)));
      for (const m of [s.cardActionFailed, s.cardDueDateInvalid, s.cardDueDatePast]) expect(within(reopenedModal).queryByText(m)).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["Delete Arabic light", "ar", false, "delete"],
    ["Delete English dark", "en", true, "delete"],
    ["Reset Arabic light", "ar", false, "reset"],
    ["Reset English dark", "en", true, "reset"],
  ] as const)("keeps %s confirmation open on rejected write, clears on cancel/reopen, and retries", async (_label, language, isDark, action) => {
    configureSettings(language, isDark);
    const s = strings[language];
    const onClose = jest.fn();
    const onChanged = jest.fn();
    const d = createDeferred<any>();
    const failure = new Error(`${action} card action failed`);
    const targetFn = action === "delete" ? deleteStudyCard : resetStudyCardProgress;
    const otherFn = action === "delete" ? resetStudyCardProgress : deleteStudyCard;
    const confirmMsg = action === "delete" ? s.cardDeleteConfirm : s.cardResetConfirm;
    const confirmBtn = action === "delete" ? s.flashcardsDelete : s.cardResetProgress;
    jest.mocked(targetFn).mockReturnValueOnce(d.promise).mockResolvedValueOnce((action === "delete" ? undefined : secondCard) as never);
    jest.mocked(getDeckCardsForList).mockResolvedValueOnce(deckCards).mockResolvedValueOnce(action === "delete" ? [firstCard] : deckCards);

    await withDeckWarn(failure, d, async () => {
      const view = renderDeck(onClose, onChanged);
      await waitFor(() => { expect(view.getByText(firstCard.title)).toBeTruthy(); expect(view.getByText(secondCard.title)).toBeTruthy(); });
      const modal = await openSecondConfirm(view, s, action);
      fireEvent.press(within(modal).getByRole("button", { name: confirmBtn }));
      await waitFor(() => expect(dialogButtons(getVisibleModalForNode(view.getByText(confirmMsg))).filter((b) => b.props.accessibilityState?.disabled)).toHaveLength(2));
      fireEvent(getVisibleModalForNode(view.getByText(confirmMsg)), "requestClose");
      fireEvent.press(dialogButtons(getVisibleModalForNode(view.getByText(confirmMsg)))[1]);
      expect(targetFn).toHaveBeenCalledTimes(1);

      await rejectDeferred(d, failure);
      const failedModal = getVisibleModalForNode(view.getByText(confirmMsg));
      const err = within(failedModal).getByText(s.cardActionFailed);
      expect(err.props).toMatchObject({ accessibilityRole: "alert", accessibilityLiveRegion: "polite" });
      expectWritingDirection(err, language === "ar" ? "rtl" : "ltr");
      for (const b of dialogButtons(failedModal)) expect(b.props.accessibilityState?.disabled).toBe(false);
      expect(onChanged).not.toHaveBeenCalled();

      fireEvent.press(within(failedModal).getByRole("button", { name: s.flashcardsCancel }));
      await waitFor(() => expect(view.queryByText(confirmMsg)).toBeNull());
      const reopened = await openSecondConfirm(view, s, action);
      expect(within(reopened).queryByText(s.cardActionFailed)).toBeNull();
      fireEvent.press(within(reopened).getByRole("button", { name: s.flashcardsCancel }));
      await waitFor(() => expect(view.queryByText(confirmMsg)).toBeNull());

      const retryModal = await openSecondConfirm(view, s, action);
      await fireEventAsync.press(within(retryModal).getByRole("button", { name: confirmBtn }));
      await waitFor(() => expect(view.queryByText(confirmMsg)).toBeNull());
      if (action === "delete") await waitFor(() => expect(view.queryByText(secondCard.title)).toBeNull());
      else expect(view.getByText(secondCard.title)).toBeTruthy();
      expect(view.getByText(firstCard.title)).toBeTruthy();
      const args = action === "delete" ? [mockDatabase, secondCard.deck_id, secondCard.id] : [mockDatabase, secondCard.deck_id, secondCard.id, { requireLive: true }];
      expect(targetFn).toHaveBeenNthCalledWith(1, ...args);
      expect(targetFn).toHaveBeenNthCalledWith(2, ...args);
      expect(getDeckCardsForList).toHaveBeenCalledTimes(2);
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(onClose).not.toHaveBeenCalled();
      for (const fn of [otherFn, setStudyCardDueDate, setStudyCardMarked, setStudyCardSuspended, setStudyCardBuried]) expect(fn).not.toHaveBeenCalled();
    });
  });

  it("handles search normalization, empty/error states, virtual menu order, named delete, row retry and date preview", async () => {
    configureSettings("en", false);
    setViewport(1024);
    const s = strings.en;

    // Search normalization + due today + subtitle + no match
    const rahman = { ...makeCard("55:1", "55:1", localDateWithOffset(0)), searchText: "55:1 الرَّحْمَٰنُ Ar-Rahman" };
    jest.mocked(getDeckCardsForList).mockResolvedValueOnce([rahman, secondCard]);
    const vSearch = renderDeck();
    await waitFor(() => expect(vSearch.getByText(secondCard.title)).toBeTruthy());
    expect(vSearch.getByText(s.cardDueToday)).toBeTruthy();
    expect(vSearch.getByText(interpolate(s.deckCardsSubtitle, { deck: "Memorization", cards: "2 cards" }))).toBeTruthy();
    fireEvent.changeText(vSearch.getByLabelText(s.deckCardsSearchPlaceholder), "الرحمن");
    expect(vSearch.queryByText(secondCard.title)).toBeNull();
    expect(vSearch.getByText("55:1")).toBeTruthy();
    fireEvent.changeText(vSearch.getByLabelText(s.deckCardsSearchPlaceholder), "AR-RAHMAN");
    expect(vSearch.getByText(interpolate(s.deckCardsShowing, { shown: "1", total: "1" }))).toBeTruthy();
    fireEvent.changeText(vSearch.getByLabelText(s.deckCardsSearchPlaceholder), "nothing like this");
    expect(vSearch.getByText(s.deckCardsNoMatch)).toBeTruthy();
    vSearch.unmount();

    // Empty deck
    jest.mocked(getDeckCardsForList).mockResolvedValueOnce([]);
    const vEmpty = renderDeck();
    await waitFor(() => expect(vEmpty.getByText(s.deckCardsNoCardsYet)).toBeTruthy());
    expect(vEmpty.queryByText(s.deckCardsNoMatch)).toBeNull();
    vEmpty.unmount();

    // Load error with Try again
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.mocked(getDeckCardsForList).mockRejectedValueOnce(new Error("synthetic load failure")).mockResolvedValueOnce(deckCards);
    const vErr = renderDeck();
    await waitFor(() => expect(vErr.getByText(s.deckCardsLoadFailed)).toBeTruthy());
    expect(vErr.queryByText(s.deckCardsNoCardsYet)).toBeNull();
    fireEvent.press(vErr.getByRole("button", { name: s.decksTryAgain }));
    await waitFor(() => expect(vErr.getByText(secondCard.title)).toBeTruthy());
    vErr.unmount();

    // Virtual menu order + named delete + failed row retry + due-date preview
    jest.mocked(getDeckCardsForList).mockResolvedValue([{ ...firstCard, isVirtual: true }, secondCard]);
    const onChanged = jest.fn();
    const vMenu = renderDeck(jest.fn(), onChanged);
    await waitFor(() => expect(vMenu.getByText(secondCard.title)).toBeTruthy());
    fireEvent.press(vMenu.getAllByRole("button", { name: s.cardActionsTitle })[0]);
    await waitFor(() => expect(vMenu.getByRole("menuitem", { name: s.cardMark })).toBeTruthy());
    expect(vMenu.getAllByRole("menuitem").map((i) => i.props.accessibilityLabel)).toEqual([
      s.cardMark, s.cardSuspend, s.cardBury, s.cardSetDueDate, s.cardResetProgress,
    ]);
    vMenu.unmount();

    jest.mocked(getDeckCardsForList).mockResolvedValue(deckCards);
    const vDelName = renderDeck();
    await waitFor(() => expect(vDelName.getByText(secondCard.title)).toBeTruthy());
    await openSecondConfirm(vDelName, s, "delete");
    expect(vDelName.getByText(interpolate(s.cardDeleteNamed, { card: "Subtitle for Second card Second card" }))).toBeTruthy();
    vDelName.unmount();

    jest.mocked(setStudyCardMarked).mockRejectedValueOnce(new Error("synthetic mark failure")).mockResolvedValueOnce({} as StudyCardRow);
    const vRetry = renderDeck(jest.fn(), onChanged);
    await waitFor(() => expect(vRetry.getByText(secondCard.title)).toBeTruthy());
    await openSecondMenu(vRetry, s);
    fireEvent.press(vRetry.getByRole("menuitem", { name: s.cardMark }));
    await waitFor(() => expect(vRetry.getByText(s.cardActionFailed)).toBeTruthy());
    fireEvent.press(vRetry.getByRole("button", { name: s.decksTryAgain }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(jest.mocked(setStudyCardMarked).mock.calls[1].slice(1, 4)).toEqual(["deck-1", "card-2", true]);
    expect(vRetry.queryByText(s.cardActionFailed)).toBeNull();
    vRetry.unmount();

    const vPrev = renderDeck();
    await waitFor(() => expect(vPrev.getByText(secondCard.title)).toBeTruthy());
    const prevInput = await openSecondEditor(vPrev, s);
    fireEvent.changeText(prevInput, "2099-11-19");
    expect(vPrev.getByText("Thursday, 19 November 2099")).toBeTruthy();
    fireEvent.changeText(prevInput, "2099-13-40");
    expect(vPrev.queryByText(s.cardDueDateInvalid)).toBeNull();
    expect(getTextButton(vPrev, s.cardSaveDueDate).props.className).toContain("opacity-50");
    fireEvent(prevInput, "blur");
    expect(vPrev.getByText(s.cardDueDateInvalid)).toBeTruthy();
  });
});

describe("DeckReviewSettingsSheet and SmartDeckFilterSheet", () => {
  const settings: DeckReviewSettings = {
    dailyReviewLimit: 20, newCardsLimit: 10, requestRetention: 0.9, maximumInterval: 36500,
    enableFuzz: true, enableShortTerm: true, learningSteps: ["3m", "17m"], relearningSteps: ["41m"],
    newReviewOrder: "mixed", reviewSortOrder: "random", newCardSortOrder: "random",
    testModes: ["nextAyah"], wordTestModes: ["wordMeaningArabic"],
  };

  const editor = (
    kind: EditorKind,
    width: number,
    language: Locale,
    onClose = jest.fn(),
    onSaved = jest.fn(),
    visible = true,
    smartDeckId: SmartDeckId = "default-retention",
  ) => (
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>
      <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
        {kind === "deck" ? (
          <DeckReviewSettingsSheet visible={visible} deckId="isolated-review-help" deckTitle="Isolated review help" onClose={onClose} onSaved={onSaved} />
        ) : (
          <SmartDeckFilterSheet visible={visible} deckId={smartDeckId} onClose={onClose} onSaved={onSaved} />
        )}
      </DirectionProvider>
    </SafeAreaProvider>
  );

  const openAdvanced = (view: ReturnType<typeof render>, lang: Locale = "en") =>
    fireEvent.press(view.getByRole("button", { name: strings[lang].deckSettingsAdvanced }));
  const loaded = (view: ReturnType<typeof render>, lang: Locale = "en") =>
    waitFor(() => expect(view.getByLabelText(strings[lang].flashcardsDailyLimit).props.value).toBe("20"));
  const panel = (view: ReturnType<typeof render>) =>
    view.UNSAFE_getByType(SchedulerOptionsPanel).props as React.ComponentProps<typeof SchedulerOptionsPanel>;
  const saveBtn = (view: ReturnType<typeof render>, kind: EditorKind, lang: Locale = "en") =>
    view.getByRole("button", { name: kind === "deck" ? strings[lang].deckReviewSettingsSave : strings[lang].deckSettingsSave });
  const savedSettings = (kind: EditorKind) =>
    kind === "deck" ? jest.mocked(writeDeckReviewSettings).mock.calls.at(-1)?.[2] : jest.mocked(putDeckReviewSettings).mock.calls.at(-1)?.[2];

  function findAdjacent(view: ReturnType<typeof render>, title: string, role: "button" | "switch", name?: string): ReactTestInstance {
    let node = view.getByText(title).parent;
    while (node) {
      const matches = name ? within(node).queryAllByRole(role, { name }) : within(node).queryAllByRole(role);
      if (matches.length === 1) return matches[0];
      node = node.parent;
    }
    throw new Error(`No unique ${role} beside ${title}`);
  }

  beforeEach(() => {
    configureSettings("en", false);
    setViewport(390);
    mockDatabase.getAllAsync.mockReset().mockResolvedValue([]);
    mockDatabase.withTransactionAsync.mockReset().mockImplementation(async (work: (tx: unknown) => Promise<void>) => work(mockTx));
    jest.mocked(readDeckReviewSettings).mockReset().mockResolvedValue(settings);
    jest.mocked(readSmartDeckFilter).mockReset().mockResolvedValue({ type: "all" });
    jest.mocked(writeDeckReviewSettings).mockReset().mockResolvedValue(undefined);
    jest.mocked(putDeckReviewSettings).mockReset().mockResolvedValue(undefined);
    jest.mocked(putSmartDeckFilter).mockReset().mockResolvedValue(undefined);
    jest.mocked(materializeSmartDeckCards).mockReset().mockResolvedValue(0);
  });

  afterEach(() => {
    act(() => { ReactNative.Dimensions.set({ window: originalWindow, screen: originalScreen }); });
    jest.restoreAllMocks();
  });

  const helpCases: readonly { width: number; language: Locale; kind: EditorKind }[] = [
    { width: 390, language: "ar", kind: "deck" },
    { width: 390, language: "en", kind: "smart" },
    { width: 768, language: "en", kind: "deck" },
    { width: 1280, language: "ar", kind: "smart" },
  ];

  it.each(helpCases)("$kind $width $language preserves help layout, dismissal and unsaved input", async ({ kind, width, language }) => {
    const isRTL = language === "ar";
    configureSettings(language, !isRTL);
    setViewport(width);
    const s = strings[language];
    const onClose = jest.fn();
    const onSaved = jest.fn();
    const view = render(editor(kind, width, language, onClose, onSaved));
    await loaded(view, language);
    openAdvanced(view, language);
    const initial = formatStepText(settings.learningSteps, isRTL);
    fireEvent.changeText(view.getByDisplayValue(initial), "17m, 29m");
    const body = s.flashcardsLearningStepsInfo;
    const infoLabel = interpolate(s.deckSettingInfoFor, { setting: s.flashcardsLearningSteps });
    const direction = isRTL ? "rtl" : "ltr";

    for (const dismiss of ["header", "backdrop", "back"] as const) {
      await fireEventAsync.press(findAdjacent(view, s.flashcardsLearningSteps, "button", infoLabel));
      const modal = view.UNSAFE_getAllByType(NativeModal).find((n) => n.props.visible && within(n).queryByText(body))!;
      expect(flattenStyle(within(modal).getByText(s.flashcardsLearningSteps).props.style)).toMatchObject({ ...textStartStyle(isRTL), writingDirection: direction });
      const text = within(modal).getByText(body);
      expect(text.props.className).toBe("text-charcoal dark:text-neutral-200");
      expect(flattenStyle(text.props.style)).toMatchObject({ fontFamily: "Manrope_400Regular", fontSize: 14, lineHeight: 23, ...textStartStyle(isRTL), writingDirection: direction });
      expect(view.UNSAFE_getAllByType(ResponsiveSheet).find((n) => n.props.maxWidth === 440)?.props).toMatchObject({
        open: true, maxWidth: 440, maxHeight: width < SIDEBAR_BREAKPOINT ? "70%" : 360, dir: direction,
      });
      expect(view.UNSAFE_getAllByType(OverlayHeader).find((n) => n.props.title === s.flashcardsLearningSteps)?.props.showHandle).toBeFalsy();
      const panelNode = modal.findAll((n) => typeof n.props.className === "string" && n.props.className.includes("shadow-2xl"))[0];
      expect(flattenStyle(panelNode.props.style)).toMatchObject({ width: width < SIDEBAR_BREAKPOINT ? width : 440, maxHeight: width < SIDEBAR_BREAKPOINT ? "70%" : 360, direction });

      if (dismiss === "back") await fireEventAsync(modal, "requestClose");
      else {
        const cls = dismiss === "header" ? "h-11 w-11" : "absolute inset-0";
        await fireEventAsync.press(modal.findAll((n) => typeof n.props.className === "string" && n.props.className.includes(cls) && typeof n.props.onPress === "function")[0]);
      }
      await waitFor(() => expect(view.queryByText(body)).toBeNull());
      expect(view.getByDisplayValue("17m, 29m")).toBeTruthy();
      for (const fn of [onClose, onSaved, writeDeckReviewSettings, putSmartDeckFilter, materializeSmartDeckCards]) expect(fn).not.toHaveBeenCalled();
    }

    await fireEventAsync.press(findAdjacent(view, s.flashcardsLearningSteps, "button", infoLabel));
    await act(async () => view.rerender(editor(kind, width, language, onClose, onSaved, false)));
    expect(view.queryByText(body)).toBeNull();
    await act(async () => view.rerender(editor(kind, width, language, onClose, onSaved)));
    await loaded(view, language);
    expect(view.queryByDisplayValue(initial)).toBeNull();
    openAdvanced(view, language);
    expect(view.getByDisplayValue(initial)).toBeTruthy();
  });

  const draftCases: readonly { kind: EditorKind; language: Locale }[] = [
    { kind: "deck", language: "ar" },
    { kind: "smart", language: "en" },
  ];

  it.each(draftCases)("$kind $language hydrates, clamps, commits, and discards unsaved drafts on reopen", async ({ kind, language }) => {
    configureSettings(language, false);
    const s = strings[language];
    const close = jest.fn();
    const saved = jest.fn();
    const view = render(editor(kind, 390, language, close, saved));
    await loaded(view, language);
    expect(panel(view).draft).toMatchObject({ dailyLimitText: "20", newCardsLimit: 10, requestRetention: 0.9, maximumInterval: 36500 });
    expect(saveBtn(view, kind, language).props.accessibilityState.disabled).toBe(true);

    act(() => panel(view).onChange({ requestRetention: 9, maximumInterval: 99999 }));
    expect(panel(view).draft).toMatchObject({ requestRetention: 0.99, maximumInterval: 3650 });
    act(() => panel(view).onChange({ newCardsLimit: -99, requestRetention: -99, maximumInterval: -99, enableFuzz: false, enableShortTerm: false, newReviewOrder: "reviewsFirst", reviewSortOrder: "newest", newCardSortOrder: "created" }));
    expect(panel(view).draft).toMatchObject({ newCardsLimit: 0, requestRetention: 0.8, maximumInterval: 30 });
    fireEvent.changeText(view.getByLabelText(s.flashcardsDailyLimit), language === "ar" ? "٧٥٠" : "750");
    openAdvanced(view, language);
    fireEvent.changeText(view.getByDisplayValue(language === "ar" ? "٣ دقائق، ١٧ دقائق" : "3m, 17m"), language === "ar" ? "١ دقيقة، ٢ ساعات" : "1m, 2h");
    fireEvent.changeText(view.getByDisplayValue(language === "ar" ? "٤١ دقائق" : "41m"), "");
    expect(view.getByText(s.deckStepsNone)).toBeTruthy();
    fireEvent.press(saveBtn(view, kind, language));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    const expected = { ...settings, dailyReviewLimit: 750, newCardsLimit: 0, requestRetention: 0.8, maximumInterval: 30, enableFuzz: false, enableShortTerm: false, learningSteps: ["1m", "2h"], relearningSteps: [], newReviewOrder: "reviewsFirst", reviewSortOrder: "newest", newCardSortOrder: "created" };
    expect(close).toHaveBeenCalledTimes(1);
    if (kind === "smart") {
      expect(mockDatabase.withTransactionAsync).toHaveBeenCalledTimes(1);
      expect(putSmartDeckFilter).toHaveBeenCalledWith(mockTx, "default-retention", { type: "all" });
      expect(putDeckReviewSettings).toHaveBeenCalledWith(mockTx, "default-retention", expected);
      expect(materializeSmartDeckCards).toHaveBeenCalledWith(mockDatabase, "default-retention", 750, 0);
      expect(saved).toHaveBeenCalledWith(interpolate(s.deckSettingsSavedNamed, { deck: s.smartDeckRetentionTitle }));
    } else {
      expect(writeDeckReviewSettings).toHaveBeenCalledWith(mockDatabase, "isolated-review-help", expected);
      expect(saved).toHaveBeenCalledWith(interpolate(s.deckSettingsSavedNamed, { deck: "Isolated review help" }));
    }

    // Reopen discards unsaved draft and rehydrates updated settings
    fireEvent.changeText(view.getByDisplayValue(language === "ar" ? "١ دقيقة، ٢ ساعات" : "1m, 2h"), "unsaved");
    jest.mocked(readDeckReviewSettings).mockResolvedValue({ ...settings, dailyReviewLimit: 42, learningSteps: ["1h"] });
    view.rerender(editor(kind, 390, language, close, saved, false));
    view.rerender(editor(kind, 390, language, close, saved));
    await waitFor(() => expect(panel(view).draft.dailyLimitText).toBe("42"));
    expect(panel(view).draft.learningStepsText).toBe(language === "ar" ? "١ ساعة" : "1h");
    expect(view.queryByDisplayValue("unsaved")).toBeNull();
  });

  it.each(["deck", "smart"] as const)("%s validates steps, confirms dirty close, retries failed writes, and recovers from load failure", async (kind) => {
    const s = strings.en;
    const close = jest.fn();
    const saved = jest.fn();
    const view = render(editor(kind, 390, "en", close, saved));
    await loaded(view);

    // Clean close immediately, dirty close prompts
    const header = view.UNSAFE_getAllByType(OverlayHeader)[0];
    act(() => header.props.onClose());
    expect(close).toHaveBeenCalledTimes(1);
    fireEvent.changeText(view.getByLabelText(s.flashcardsDailyLimit), "40");
    act(() => header.props.onClose());
    await waitFor(() => expect(view.getByText(s.discardChangesTitle)).toBeTruthy());
    fireEvent.press(view.getByText(s.discardChangesKeepEditing));
    await waitFor(() => expect(view.queryByText(s.discardChangesTitle)).toBeNull());
    expect(view.getByLabelText(s.flashcardsDailyLimit).props.value).toBe("40");
    act(() => header.props.onClose());
    fireEvent.press(await waitFor(() => view.getByText(s.discardChangesConfirm)));
    expect(close).toHaveBeenCalledTimes(2);

    // Invalid step text blocks save and keeps Advanced open
    openAdvanced(view);
    fireEvent.changeText(view.getByDisplayValue("3m, 17m"), "1m, bad, 2h");
    expect(view.getByText(s.deckStepsInvalid)).toBeTruthy();
    expect(saveBtn(view, kind).props.accessibilityState.disabled).toBe(true);
    fireEvent.press(saveBtn(view, kind));
    expect(writeDeckReviewSettings).not.toHaveBeenCalled();
    expect(putDeckReviewSettings).not.toHaveBeenCalled();
    openAdvanced(view);
    expect(view.getByDisplayValue("1m, bad, 2h")).toBeTruthy();
    fireEvent.changeText(view.getByDisplayValue("1m, bad, 2h"), "1m 10m");
    expect(view.getByText(interpolate(s.deckStepsWillUse, { steps: "1 min, 10 min" }))).toBeTruthy();
    expect(saveBtn(view, kind).props.accessibilityState.disabled).toBe(false);

    // Failed write keeps draft and retries
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    if (kind === "deck") jest.mocked(writeDeckReviewSettings).mockRejectedValueOnce(new Error("fail"));
    else jest.mocked(putDeckReviewSettings).mockRejectedValueOnce(new Error("fail"));
    fireEvent.changeText(view.getByDisplayValue("1m 10m"), "19m");
    fireEvent.press(saveBtn(view, kind));
    const msg = kind === "deck" ? s.deckSettingsSaveFailed : s.deckFilterSaveFailed;
    await waitFor(() => expect(view.getByText(msg)).toBeTruthy());
    expect(materializeSmartDeckCards).not.toHaveBeenCalled();
    fireEvent.press(saveBtn(view, kind));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(view.queryByText(msg)).toBeNull();
    expect(savedSettings(kind)?.learningSteps).toEqual(["19m"]);
    view.unmount();

    // Load failure recovers with Try again
    jest.mocked(readDeckReviewSettings).mockRejectedValueOnce(new Error("synthetic load failure"));
    const vErr = render(editor(kind, 390, "en", jest.fn(), jest.fn()));
    await waitFor(() => expect(vErr.getByText(s.genericActionFailed)).toBeTruthy());
    expect(saveBtn(vErr, kind).props.accessibilityState.disabled).toBe(true);
    if (kind === "smart") expect(vErr.getByRole("tab", { name: s.deckScopeBySurah })).toBeDisabled();
    fireEvent.press(vErr.getByRole("button", { name: s.decksTryAgain }));
    await loaded(vErr);
    expect(vErr.queryByText(s.genericActionFailed)).toBeNull();
  });

  it("validates typed daily limits, enforces one word side, and handles materialize failure as saved", async () => {
    const s = strings.en;
    const saved = jest.fn();
    const vDeck = render(editor("deck", 390, "en", jest.fn(), saved));
    await loaded(vDeck);

    expect(vDeck.getByText(s.deckWordSideArabicDesc)).toBeTruthy();
    expect(vDeck.getByText(s.deckWordSideTranslationDesc)).toBeTruthy();
    fireEvent.press(findAdjacent(vDeck, s.flashcardsModeWordMeaningArabic, "switch"));
    expect(vDeck.getByText(s.deckKeepOneSide)).toBeTruthy();
    expect(saveBtn(vDeck, "deck").props.accessibilityState.disabled).toBe(true);
    fireEvent.press(findAdjacent(vDeck, s.flashcardsModeWordMeaningTranslation, "switch"));
    expect(vDeck.queryByText(s.deckKeepOneSide)).toBeNull();
    fireEvent.press(findAdjacent(vDeck, s.flashcardsModeWordMeaningArabic, "switch"));

    for (const bad of ["9", "12.5", "-20", "", "2O"]) {
      fireEvent.changeText(vDeck.getByLabelText(s.flashcardsDailyLimit), bad);
      expect(vDeck.getByText(interpolate(s.deckDailyLimitInvalid, { min: "10" }))).toBeTruthy();
      expect(saveBtn(vDeck, "deck").props.accessibilityState.disabled).toBe(true);
    }
    fireEvent.press(vDeck.getByRole("button", { name: `${s.flashcardsDailyLimit} +` }));
    expect(vDeck.getByLabelText(s.flashcardsDailyLimit).props.value).toBe("30");
    expect(vDeck.queryByText(interpolate(s.deckDailyLimitInvalid, { min: "10" }))).toBeNull();

    fireEvent.press(saveBtn(vDeck, "deck"));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(savedSettings("deck")).toMatchObject({ testModes: ["nextAyah"], wordTestModes: ["wordMeaningTranslation"] });
    vDeck.unmount();

    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.mocked(materializeSmartDeckCards).mockRejectedValueOnce(new Error("synthetic later stage failure"));
    const closeSmart = jest.fn();
    const savedSmart = jest.fn();
    const vSmart = render(editor("smart", 390, "en", closeSmart, savedSmart));
    await loaded(vSmart);
    fireEvent.changeText(vSmart.getByLabelText(s.flashcardsDailyLimit), "30");
    fireEvent.press(saveBtn(vSmart, "smart"));
    await waitFor(() => expect(savedSmart).toHaveBeenCalledTimes(1));
    expect(closeSmart).toHaveBeenCalledTimes(1);
    expect(vSmart.queryByText(s.deckFilterSaveFailed)).toBeNull();
  });

  it("handles surah range with Arabic-Indic digits, surah search/empty selection, stale load race, and Arabic juz chips", async () => {
    const en = strings.en;
    mockDatabase.getAllAsync.mockImplementation(async (sql) =>
      sql.includes("FROM juz_map")
        ? [
            { juz: 1, surah: 1, ayah_start: 1, ayah_end: 7 },
            { juz: 1, surah: 2, ayah_start: 1, ayah_end: 141 },
            { juz: 2, surah: 2, ayah_start: 142, ayah_end: 252 },
          ]
        : [
            { number: 1, name_arabic: "الفاتحة", name_english: "The Opening", ayah_count: 7 },
            { number: 2, name_arabic: "البقرة", name_english: "The Cow", ayah_count: 286 },
            { number: 36, name_arabic: "يس", name_english: "Ya Sin", ayah_count: 83 },
          ],
    );

    // Surah range with Arabic-Indic digits
    jest.mocked(readSmartDeckFilter).mockResolvedValueOnce({ type: "surah", surahs: [2] });
    const vRange = render(editor("smart", 390, "en"));
    await loaded(vRange);
    expect(vRange.getByText("1 surah · 286 ayahs")).toBeTruthy();
    fireEvent.press(vRange.getByRole("button", { name: en.deckChangeSurahs }));
    fireEvent.press(await waitFor(() => vRange.getByLabelText(`${en.deckSpecifyAyahRange}: ${en.deckScopeFullSurah}`)), { stopPropagation: jest.fn() });
    const from = await waitFor(() => vRange.getByLabelText(`${en.flashcardsFrom} ${en.reflectionAyahLabel}`));
    const to = vRange.getByLabelText(`${en.flashcardsTo} ${en.reflectionAyahLabel}`);
    fireEvent.changeText(from, "٣٠");
    fireEvent.changeText(to, "۲۰");
    expect(vRange.getByText(en.deckScopeRangeOrder)).toBeTruthy();
    expect(vRange.getByText(interpolate(en.deckScopeCheckRange, { surah: "Al-Baqara" }))).toBeTruthy();
    expect(saveBtn(vRange, "smart").props.accessibilityState.disabled).toBe(true);
    fireEvent.changeText(from, "١٠");
    expect(vRange.queryByText(en.deckScopeRangeOrder)).toBeNull();
    expect(vRange.getByText(interpolate(en.deckScopeRangeHelper, { n: "286" }))).toBeTruthy();
    fireEvent.press(saveBtn(vRange, "smart"));
    await waitFor(() => expect(putSmartDeckFilter).toHaveBeenCalledWith(mockTx, "default-retention", { type: "surah", surahs: [2], ranges: [{ surah: 2, ayahStart: 10, ayahEnd: 20 }] }));
    vRange.unmount();

    // Empty surah selection disables Save; search by number & Arabic name + Select All / Clear
    jest.mocked(putSmartDeckFilter).mockClear();
    jest.mocked(readSmartDeckFilter).mockResolvedValue({ type: "surah", surahs: [] });
    const vSearch = render(editor("smart", 390, "en"));
    await loaded(vSearch);
    expect(vSearch.getByText(en.deckScopeSelectSurah)).toBeTruthy();
    expect(saveBtn(vSearch, "smart").props.accessibilityState.disabled).toBe(true);
    fireEvent.press(saveBtn(vSearch, "smart"));
    expect(putSmartDeckFilter).not.toHaveBeenCalled();
    fireEvent.press(vSearch.getByRole("button", { name: en.flashcardsSelectSurahs }));
    const search = await waitFor(() => vSearch.getByLabelText(en.deckScopeSearchSurahs));
    fireEvent.changeText(search, "36");
    expect(vSearch.queryByText("The Cow")).toBeNull();
    fireEvent.changeText(search, "يس");
    expect(vSearch.getByText("Ya Sin")).toBeTruthy();
    fireEvent.press(vSearch.getAllByRole("button", { name: en.deckScopeSelectAll })[0]);
    fireEvent.changeText(search, "");
    expect(vSearch.getByText("1 surah · 83 ayahs")).toBeTruthy();
    fireEvent.press(vSearch.getAllByRole("button", { name: en.deckScopeClear })[0]);
    expect(vSearch.getByText(en.deckScopeSelectSurah)).toBeTruthy();
    vSearch.unmount();

    // Stale deck load race
    jest.mocked(readSmartDeckFilter).mockResolvedValue({ type: "all" });
    const show = (id: SmartDeckId) => editor("smart", 390, "en", jest.fn(), jest.fn(), true, id);
    const vRace = render(show("default-retention"));
    await loaded(vRace);
    fireEvent.press(vRace.getByText(en.deckScopeBySurah));
    fireEvent.press(vRace.getByRole("button", { name: en.flashcardsSelectSurahs }));
    const slow = createDeferred<DeckReviewSettings>();
    jest.mocked(readDeckReviewSettings).mockReturnValueOnce(slow.promise);
    vRace.rerender(show("default-mutashabihat"));
    expect(vRace.getByRole("tab", { name: en.deckScopeBySurah })).toBeDisabled();
    fireEvent.press(vRace.getByText(en.deckScopeBySurah));
    expect(vRace.queryByLabelText(en.deckScopeSearchSurahs)).toBeNull();
    expect(vRace.queryByLabelText(en.flashcardsDailyLimit)).toBeNull();
    expect(saveBtn(vRace, "smart")).toBeDisabled();
    vRace.rerender(show("default-qiraat"));
    await loaded(vRace);
    fireEvent.press(vRace.getByText(en.deckScopeBySurah));
    fireEvent.press(vRace.getByRole("button", { name: en.flashcardsSelectSurahs }));
    fireEvent.press(vRace.getByRole("checkbox", { name: /The Opening/ }));
    fireEvent.press(vRace.getByLabelText(`${en.deckSpecifyAyahRange}: ${en.deckScopeFullSurah}`), { stopPropagation: jest.fn() });
    fireEvent.changeText(vRace.getByLabelText(`${en.flashcardsFrom} ${en.reflectionAyahLabel}`), "2");
    fireEvent.changeText(vRace.getByLabelText(`${en.flashcardsTo} ${en.reflectionAyahLabel}`), "4");
    await act(async () => slow.resolve(settings));
    fireEvent.press(vRace.getAllByText(en.deckAyahRangeDone).at(-1)!);
    fireEvent.press(vRace.getByText(en.deckAyahRangeDone));
    expect(saveBtn(vRace, "smart")).toBeEnabled();
    fireEvent.press(saveBtn(vRace, "smart"));
    await waitFor(() => expect(putSmartDeckFilter).toHaveBeenCalledWith(mockTx, "default-qiraat", { type: "surah", surahs: [1], ranges: [{ surah: 1, ayahStart: 2, ayahEnd: 4 }] }));
    vRace.unmount();

    // Arabic Juz chips save in ascending Quran order; range editor stays scrollable & mirrors under RTL
    configureSettings("ar", false);
    const ar = strings.ar;
    jest.mocked(putSmartDeckFilter).mockClear();
    jest.mocked(readSmartDeckFilter).mockResolvedValue({ type: "juz", juzNumbers: [2] });
    const vJuz = render(editor("smart", 390, "ar"));
    await loaded(vJuz, "ar");
    expect(vJuz.getByText("٣٠")).toBeTruthy();
    expect(vJuz.getByText("البقرة ١٤٢-٢٥٢")).toBeTruthy();
    fireEvent.press(vJuz.getByLabelText(interpolate(ar.deckScopeJuzLabel, { n: "١" })));
    expect(vJuz.getByText("الفاتحة، البقرة ١-٢٥٢")).toBeTruthy();
    fireEvent.press(saveBtn(vJuz, "smart", "ar"));
    await waitFor(() => expect(putSmartDeckFilter).toHaveBeenCalledWith(mockTx, "default-retention", { type: "juz", juzNumbers: [1, 2] }));
    fireEvent.press(vJuz.getByRole("button", { name: ar.deckScopeClear }));
    expect(vJuz.getByText(ar.deckScopeSelectJuz)).toBeTruthy();
    fireEvent.press(vJuz.getByRole("button", { name: ar.deckScopeSelectAll }));
    expect(vJuz.queryByText(ar.deckScopeSelectJuz)).toBeNull();
    vJuz.unmount();

    jest.mocked(readSmartDeckFilter).mockResolvedValue({ type: "surah", surahs: [2] });
    const vRangeRtl = render(editor("smart", 390, "ar"));
    await loaded(vRangeRtl, "ar");
    fireEvent.press(vRangeRtl.getByRole("button", { name: ar.deckChangeSurahs }));
    fireEvent.press(await waitFor(() => vRangeRtl.getByLabelText(`${ar.deckSpecifyAyahRange}: ${ar.deckScopeFullSurah}`)), { stopPropagation: jest.fn() });
    const rangeSheet = vRangeRtl.UNSAFE_getAllByType(ResponsiveSheet).find((n) => n.props.maxWidth === 420 && n.props.maxHeight === 420);
    expect(rangeSheet?.props.avoidKeyboard).toBe(true);
    const rangeBody = rangeSheet?.findAllByType(OverlayBody)[0];
    expect(rangeBody?.props.scrollEnabled).not.toBe(false);
    const rangeRow = rangeBody?.findAllByType(ReactNative.View).find((v) => flattenStyle(v.props.style).flexDirection === "row-reverse");
    expect(flattenStyle(rangeRow?.props.style)).toMatchObject({ direction: "ltr", flexDirection: "row-reverse" });
    vRangeRtl.unmount();
  });
});
