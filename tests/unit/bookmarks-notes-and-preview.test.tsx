import React from "react";
import { ActivityIndicator, I18nManager, Modal, StyleSheet } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { User } from "@supabase/supabase-js";
import type { AyahDetailModal } from "@/components/mushaf/AyahDetailModal";
import { BookmarksSheet } from "@/components/mushaf/BookmarksSheet";
import { PrivateNoteSheet } from "@/components/notes/PrivateNoteSheet";
import { PrivateNotesSection } from "@/components/notes/PrivateNotesSection";
import { JourneyAyahCard } from "@/components/reflection-journey/JourneyAyahCard";
import { OperationNoticeProvider } from "@/components/ui/OperationNoticeProvider";
import { useAuthStore } from "@/lib/auth/store";
import {
  isQuranPageFontLoaded,
  loadQuranPageFont,
  quranPageFontName,
  quranPageFontPaletteStyle,
  quranPageMarkerFontPaletteStyle,
} from "@/lib/fonts/loader";
import { strings } from "@/lib/i18n/strings";
import { createPrivateNote, listPrivateNotesForAyah, updatePrivateNote, type PrivateNote } from "@/lib/notes/queries";
import { textStartStyle } from "@/lib/ui/direction";
import { deferred } from "@/tests/jest/async";
import { makeSettings, type MockSettings } from "@/tests/jest/settings";

type Block = React.ComponentProps<typeof JourneyAyahCard>["block"];
type DetailProps = React.ComponentProps<typeof AyahDetailModal>;
type QuranRow = { surah: number; ayah: number; text_qcf2: string; v2_page: number };
type QueryRow = QuranRow | { surah: number; ayah: number; text: string } | { surah: number; ayah: number; text_en: string };
type AudioFixture = { session: { kind: "range"; target: { surah: number; ayah: number } } | null; playRange: jest.Mock; stop: jest.Mock };

let mockSettings: MockSettings = makeSettings({ effectiveTheme: "white" });
let mockBookmarks: { surah: number; ayah: number; createdAt: string }[] = [];
let mockSimpleOverlay = false;
let mockAudio: AudioFixture | null = null;
let mockDetail: DetailProps | undefined;

const mockLoadIndex = jest.fn();
const mockShowToast = jest.fn();
const mockRefresh = jest.fn();
const mockRemoveBookmark = jest.fn();
const mockOpenMushaf = jest.fn();
const mockDb = {
  getFirstAsync: jest.fn(),
  getAllAsync: jest.fn(),
  runAsync: jest.fn<never, unknown[]>(() => {
    throw new Error("Writes are forbidden in fixture");
  }),
};

jest.mock("react-native-safe-area-context", () => require("react-native-safe-area-context/jest/mock").default);
jest.mock("@/lib/ui/reduced-motion", () => ({ useReducedMotionPreference: () => true }));
jest.mock("@/lib/database/provider", () => ({ useDatabase: () => mockDb }));
jest.mock("@/lib/settings/context", () => ({ useSettings: () => mockSettings }));
jest.mock("@/lib/selection/context", () => ({
  useSelection: () => ({ bookmarksList: mockBookmarks, showToast: mockShowToast, refreshBookmarks: mockRefresh }),
}));
jest.mock("@/lib/selection/queries", () => ({
  ...jest.requireActual("@/lib/selection/queries"),
  removeBookmark: (...args: unknown[]) => mockRemoveBookmark(...args),
  fetchAyahOpenings: () => Promise.resolve(new Map([["2:255", "ٱللَّهُ لَآ إِلَٰهَ"]])),
}));
jest.mock("@/lib/mushaf/position", () => ({ loadMushafIndex: (...args: unknown[]) => mockLoadIndex(...args) }));
jest.mock("@/lib/navigation/open-mushaf", () => ({ useOpenMushaf: () => mockOpenMushaf }));
jest.mock("@/lib/audio/ayah-audio", () => ({ useOptionalAyahAudio: () => mockAudio }));
jest.mock("@/components/mushaf/AyahDetailModal", () => ({
  AyahDetailModal: (props: DetailProps) => {
    mockDetail = props;
    return null;
  },
}));
jest.mock("@/lib/fonts/loader", () => ({
  isQuranPageFontLoaded: jest.fn(),
  loadQuranPageFont: jest.fn(),
  quranPageFontName: jest.fn(),
  quranPageFontPaletteStyle: jest.fn(),
  quranPageMarkerFontPaletteStyle: jest.fn(),
}));
jest.mock("@/lib/notes/queries", () => {
  class DuplicatePrivateNoteError extends Error {}
  return {
    createPrivateNote: jest.fn(),
    updatePrivateNote: jest.fn(),
    listPrivateNotesForAyah: jest.fn(async () => []),
    isDuplicatePrivateNoteError: (error: unknown) => error instanceof DuplicatePrivateNoteError,
    DuplicatePrivateNoteError,
  };
});
jest.mock("@/components/ui/EmptyState", () => {
  const R = jest.requireActual<typeof import("react")>("react");
  const { Pressable, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    EmptyState: ({ title, actionLabel, onAction }: { title: string; actionLabel?: string; onAction?: () => void }) =>
      R.createElement(
        R.Fragment,
        null,
        R.createElement(Text, null, title),
        onAction ? R.createElement(Pressable, { onPress: onAction }, R.createElement(Text, null, actionLabel)) : null,
      ),
  };
});
jest.mock("@/components/ui/ResponsiveOverlay", () => {
  const actual = jest.requireActual("@/components/ui/ResponsiveOverlay");
  const R = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    ResponsiveSheet: (props: { open: boolean; children: React.ReactNode }) =>
      mockSimpleOverlay ? (props.open ? props.children : null) : R.createElement(actual.ResponsiveSheet, props),
    OverlayBody: (props: { children: React.ReactNode }) =>
      mockSimpleOverlay ? props.children : R.createElement(actual.OverlayBody, props),
    OverlayHeader: (props: Record<string, unknown>) => (mockSimpleOverlay ? null : R.createElement(actual.OverlayHeader, props)),
  };
});
jest.mock("@/components/ui/ConfirmDialog", () => {
  const actual = jest.requireActual("@/components/ui/ConfirmDialog");
  const R = jest.requireActual<typeof import("react")>("react");
  const { Pressable, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    ConfirmDialog: (props: {
      visible: boolean;
      title: string;
      message: string;
      confirmLabel: string;
      error?: string | null;
      onConfirm: () => void;
    }) => {
      if (!mockSimpleOverlay) return R.createElement(actual.ConfirmDialog, props);
      if (!props.visible) return null;
      return R.createElement(
        R.Fragment,
        null,
        R.createElement(Text, null, props.title),
        R.createElement(Text, null, props.message),
        props.error ? R.createElement(Text, null, props.error) : null,
        R.createElement(
          Pressable,
          { accessibilityRole: "button", accessibilityLabel: `confirm ${props.confirmLabel}`, onPress: props.onConfirm },
          R.createElement(Text, null, props.confirmLabel),
        ),
      );
    },
  };
});

const { DuplicatePrivateNoteError } = jest.requireMock<{ DuplicatePrivateNoteError: new () => Error }>("@/lib/notes/queries");
const en = strings.en;

describe("BookmarksSheet loading, search, order, and removal", () => {
  const index = {
    surahByNumber: new Map([
      [2, { number: 2, name_arabic: "البقرة", name_english: "Al-Baqarah" }],
      [18, { number: 18, name_arabic: "الكهف", name_english: "Al-Kahf" }],
    ]),
  };
  const many = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      surah: i % 2 === 0 ? 18 : 2,
      ayah: i + 1,
      createdAt: `2026-01-${String(i + 1).padStart(2, "0")}T00:00:00Z`,
    }));

  beforeEach(() => {
    mockSimpleOverlay = true;
    mockSettings = makeSettings({ effectiveTheme: "white", bookmarksOrder: "recent" });
    mockLoadIndex.mockReset().mockResolvedValue(index);
    mockRemoveBookmark.mockReset();
    mockShowToast.mockReset();
    mockBookmarks = [{ surah: 2, ayah: 255, createdAt: "2026-01-01T00:00:00Z" }];
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("renders the ayah chip at once, fills surah names on load, and handles empty/error states", async () => {
    const pending = deferred<typeof index>();
    mockLoadIndex.mockReturnValueOnce(pending.promise);
    render(<BookmarksSheet visible onClose={jest.fn()} onNavigate={jest.fn()} />);
    expect(screen.queryByText(en.noBookmarks)).toBeNull();
    expect(screen.getByText("2:255")).toBeTruthy();
    await act(async () => {
      pending.resolve(index);
    });
    expect(screen.getByText("ٱللَّهُ لَآ إِلَٰهَ")).toBeTruthy();
    expect(screen.getByText("Al-Baqarah")).toBeTruthy();
    expect(screen.getByText("2:255")).toBeTruthy();
  });

  it("shows an error with a retry when surah names fail to load", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    mockLoadIndex.mockRejectedValueOnce(new Error("db closed")).mockResolvedValueOnce(index);
    render(<BookmarksSheet visible onClose={jest.fn()} onNavigate={jest.fn()} />);
    expect(await screen.findByText(en.bookmarksLoadFailed)).toBeTruthy();
    fireEvent.press(screen.getByText(en.errorTryAgain));
    expect(await screen.findByText("Al-Baqarah")).toBeTruthy();
  });

  it("shows the empty state without loading index when there are no bookmarks", () => {
    mockBookmarks = [];
    render(<BookmarksSheet visible onClose={jest.fn()} onNavigate={jest.fn()} />);
    expect(screen.getByText(en.noBookmarks)).toBeTruthy();
    expect(mockLoadIndex).not.toHaveBeenCalled();
  });

  it("hides search for 10 bookmarks and filters by surah name or number for 11+ across rerenders", async () => {
    mockBookmarks = many(10);
    const view = render(<BookmarksSheet visible onClose={jest.fn()} onNavigate={jest.fn()} />);
    await act(async () => {});
    expect(screen.queryByPlaceholderText(en.searchBookmarks)).toBeNull();

    mockBookmarks = many(11);
    view.rerender(<BookmarksSheet visible onClose={jest.fn()} onNavigate={jest.fn()} />);
    await act(async () => {});
    const field = screen.getByPlaceholderText(en.searchBookmarks);
    fireEvent.changeText(field, "kahf");
    expect(screen.queryByText("2:2")).toBeNull();
    expect(screen.getByText("18:1")).toBeTruthy();
    fireEvent.changeText(field, "2");
    expect(screen.getByText("2:2")).toBeTruthy();
    expect(screen.queryByText("18:1")).toBeNull();
    view.rerender(<BookmarksSheet visible onClose={jest.fn()} onNavigate={jest.fn()} />);
    expect(screen.getByPlaceholderText(en.searchBookmarks)).toBeTruthy();
  });

  it("orders by Quran position when remembered and toggles back to recent", async () => {
    mockSettings = makeSettings({ effectiveTheme: "white", bookmarksOrder: "quran" });
    mockBookmarks = [
      { surah: 18, ayah: 10, createdAt: "2026-01-03T00:00:00Z" },
      { surah: 2, ayah: 255, createdAt: "2026-01-02T00:00:00Z" },
      { surah: 2, ayah: 1, createdAt: "2026-01-01T00:00:00Z" },
    ];
    render(<BookmarksSheet visible onClose={jest.fn()} onNavigate={jest.fn()} />);
    await act(async () => {});
    expect(screen.getAllByText(/^\d+:\d+$/).map((n) => n.props.children)).toEqual(["2:1", "2:255", "18:10"]);
    fireEvent.press(screen.getByText(en.bookmarksOrderRecent));
    expect(mockSettings.setBookmarksOrder).toHaveBeenCalledWith("recent");
  });

  it("asks a named confirmation and keeps the dialog with an error when removal fails", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    mockRemoveBookmark.mockRejectedValueOnce(new Error("queue full")).mockResolvedValueOnce(undefined);
    render(<BookmarksSheet visible onClose={jest.fn()} onNavigate={jest.fn()} />);
    await act(async () => {});
    fireEvent.press(screen.getByLabelText("Remove bookmark for Al-Baqarah 2:255"));
    expect(screen.getByText("Al-Baqarah 2:255 will be removed from your bookmarks.")).toBeTruthy();
    expect(screen.queryByText(/ask again/i)).toBeNull();
    expect(mockRemoveBookmark).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.press(screen.getByLabelText(`confirm ${en.removeBookmark}`));
    });
    expect(screen.getByText(en.bookmarkActionFailed)).toBeTruthy();
    expect(screen.getByText("2:255")).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByLabelText(`confirm ${en.removeBookmark}`));
    });
    expect(mockRemoveBookmark).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(en.removeBookmarkConfirmTitle)).toBeNull();
    expect(mockShowToast).toHaveBeenCalledWith(en.bookmarkRemoved);
  });
});

describe("PrivateNoteSheet editor behavior", () => {
  const note = (content: string, id = "note-1"): PrivateNote => ({
    id,
    surah: 2,
    ayahStart: 2,
    ayahEnd: 2,
    content,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
    qfNoteId: null,
    qfSyncedAt: null,
    qfSyncError: null,
    qfRangesJson: null,
  });

  const setup = (props: Partial<React.ComponentProps<typeof PrivateNoteSheet>> = {}) => {
    const onClose = jest.fn();
    const onSaved = jest.fn();
    const view = render(
      <OperationNoticeProvider ready>
        <PrivateNoteSheet open surah={2} ayahStart={2} ayahEnd={2} onClose={onClose} onSaved={onSaved} {...props} />
      </OperationNoticeProvider>,
    );
    const input = () => view.getByPlaceholderText(strings[mockSettings.uiLanguage].privateNotePlaceholder);
    return { view, onClose, onSaved, input };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockSimpleOverlay = false;
    mockSettings = makeSettings({ uiLanguage: "en", effectiveTheme: "white" });
    mockDb.getFirstAsync.mockReset().mockResolvedValue({ name_arabic: "البقرة", name_english: "Al-Baqarah" });
    mockDb.getAllAsync.mockReset().mockResolvedValue([{ text_uthmani: "ذَٰلِكَ ٱلْكِتَٰبُ لَا رَيْبَ ۛ فِيهِ" }]);
    act(() => {
      useAuthStore.setState({ user: { id: "user-1" } as User });
    });
  });
  afterEach(() => {
    act(() => {
      useAuthStore.setState({ user: null });
    });
  });

  it("closes an untouched editor or whitespace-only edit immediately", () => {
    const { view, onClose } = setup();
    fireEvent.press(view.getByText(en.flashcardsCancel));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(view.queryByText(en.noteDiscardTitle)).toBeNull();
  });

  it("does not count whitespace-only edits of a saved note as changes", () => {
    const { view, onClose, input } = setup({ note: note("Saved text") });
    fireEvent.changeText(input(), "  Saved text \n");
    fireEvent.press(view.getByText(en.flashcardsCancel));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("asks before Cancel or Android Back discards typed text and supports Keep editing", () => {
    const { view, onClose, input } = setup();
    fireEvent.changeText(input(), "Remember the guidance here");
    fireEvent.press(view.getByText(en.flashcardsCancel));
    expect(view.getByText(en.noteDiscardTitle)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.press(view.getByText(en.discardChangesKeepEditing));
    expect(view.queryByText(en.noteDiscardTitle)).toBeNull();
    expect(input().props.value).toBe("Remember the guidance here");

    act(() => {
      view.UNSAFE_getAllByType(Modal)[0].props.onRequestClose();
    });
    expect(view.getByText(en.noteDiscardTitle)).toBeTruthy();
    fireEvent.press(view.getByText(en.discardChangesConfirm));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("clears the draft and closes without asking when the account changes", () => {
    const { view, onClose, input } = setup();
    fireEvent.changeText(input(), "A private draft for this account");
    act(() => {
      useAuthStore.setState({ user: { id: "user-2" } as User });
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(view.queryByText(en.noteDiscardTitle)).toBeNull();
    expect(input().props.value).toBe("");
  });

  it("keeps the draft and dirty state after a failed save, then retries", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      jest.mocked(createPrivateNote).mockRejectedValueOnce(new Error("disk full"));
      const { view, onClose, onSaved, input } = setup();
      fireEvent.changeText(input(), "Keep this after the failure");
      await act(async () => {
        fireEvent.press(view.getByText(en.privateNoteSave));
      });
      expect(view.getByText(en.privateNoteSaveFailed)).toBeTruthy();
      expect(input().props.value).toBe("Keep this after the failure");
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.press(view.getByText(en.flashcardsCancel));
      expect(view.getByText(en.noteDiscardTitle)).toBeTruthy();
      fireEvent.press(view.getByText(en.discardChangesKeepEditing));

      jest.mocked(createPrivateNote).mockResolvedValueOnce(note("Keep this after the failure"));
      await act(async () => {
        fireEvent.press(view.getByText(en.sharedTryAgain));
      });
      expect(createPrivateNote).toHaveBeenCalledTimes(2);
      expect(onSaved).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(view.getByText(en.privateNoteSaved)).toBeTruthy();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("offers the existing note after a duplicate and switches the editor to it", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const existing = note("Same words", "note-existing");
      jest.mocked(createPrivateNote).mockRejectedValueOnce(new DuplicatePrivateNoteError());
      jest.mocked(listPrivateNotesForAyah).mockResolvedValueOnce([existing]);
      const { view, onClose, input } = setup();
      fireEvent.changeText(input(), "Same words ");
      await act(async () => {
        fireEvent.press(view.getByText(en.privateNoteSave));
      });
      await waitFor(() => expect(view.getByText(en.noteOpenExisting)).toBeTruthy());
      fireEvent.press(view.getByText(en.noteOpenExisting));
      expect(view.getByText(en.privateNoteEdit)).toBeTruthy();
      expect(input().props.value).toBe("Same words");
      jest.mocked(updatePrivateNote).mockResolvedValueOnce(undefined);
      fireEvent.press(view.getByText(en.flashcardsCancel));
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("shows Arabic minimum and counter past 9000 characters", () => {
    mockSettings = makeSettings({ uiLanguage: "ar", effectiveTheme: "white" });
    const { view, input } = setup();
    expect(view.getByText("٦ أحرف على الأقل")).toBeTruthy();
    fireEvent.changeText(input(), "ا".repeat(9000));
    expect(view.queryByText(/١٠٠٠٠/)).toBeNull();
    fireEvent.changeText(input(), "ا".repeat(9001));
    expect(view.getByText("٩٠٠١ / ١٠٠٠٠")).toBeTruthy();
  });

  it("shows the ayah's Unicode text and localized reference", async () => {
    const { view } = setup();
    await waitFor(() => expect(view.getAllByText("ذَٰلِكَ ٱلْكِتَٰبُ لَا رَيْبَ ۛ فِيهِ").length).toBeGreaterThan(0));
    expect(view.getByText("Al-Baqarah ⁦2⁩")).toBeTruthy();
    expect(mockDb.getAllAsync.mock.calls[0][0]).toContain("text_uthmani");
  });

  it("prevents rapid double-tap on Save from creating duplicate notes", async () => {
    const saveGate = deferred<PrivateNote>();
    jest.mocked(createPrivateNote).mockImplementationOnce(() => saveGate.promise);
    const { view, onSaved, onClose, input } = setup();
    fireEvent.changeText(input(), "Only save this note once");
    const saveButton = view.getByText(en.privateNoteSave);
    act(() => {
      fireEvent.press(saveButton);
      fireEvent.press(saveButton);
    });
    expect(createPrivateNote).toHaveBeenCalledTimes(1);
    await act(async () => {
      saveGate.resolve(note("Only save this note once"));
      await saveGate.promise;
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores stale note loads when PrivateNotesSection switches ayahs rapidly", async () => {
    const firstAyah = deferred<PrivateNote[]>();
    const secondAyah = deferred<PrivateNote[]>();
    jest
      .mocked(listPrivateNotesForAyah)
      .mockImplementationOnce(() => firstAyah.promise)
      .mockImplementationOnce(() => secondAyah.promise);

    const view = render(
      <OperationNoticeProvider ready>
        <PrivateNotesSection surah={2} ayah={1} />
      </OperationNoticeProvider>,
    );
    view.rerender(
      <OperationNoticeProvider ready>
        <PrivateNotesSection surah={2} ayah={2} />
      </OperationNoticeProvider>,
    );

    await act(async () => {
      secondAyah.resolve([note("Note for ayah 2", "n2")]);
      await secondAyah.promise;
    });
    expect(view.getByText("Note for ayah 2")).toBeTruthy();

    await act(async () => {
      firstAyah.resolve([note("Stale note for ayah 1", "n1")]);
      await firstAyah.promise;
    });
    expect(view.getByText("Note for ayah 2")).toBeTruthy();
    expect(view.queryByText("Stale note for ayah 1")).toBeNull();
  });
});

describe.each(["en", "ar"] as const)("JourneyAyahCard in %s", (language) => {
  const literal = "نص تجريبي <b>literal</b>\n e\u0301  ";
  const range = { surah: 7, ayahStart: 3, ayahEnd: 5 };
  const quranRows: QuranRow[] = [
    { surah: 7, ayah: 3, text_qcf2: " glyph-a  glyph-b marker-a ", v2_page: 9 },
    { surah: 7, ayah: 4, text_qcf2: "glyph-c marker-b", v2_page: 9 },
    { surah: 7, ayah: 5, text_qcf2: "marker-c", v2_page: 10 },
  ];
  let frames: FrameRequestCallback[];

  const detail = () => {
    if (!mockDetail) throw new Error("Detail modal did not receive props");
    return mockDetail;
  };
  const settle = async () => {
    await act(async () => {});
  };
  const finishFrames = () => {
    act(() => {
      frames.splice(0).forEach((cb) => cb(0));
    });
  };
  const expectQuery = (table: string, values: unknown[]) => {
    expect(mockDb.getAllAsync).toHaveBeenCalledTimes(1);
    const [sql, params] = mockDb.getAllAsync.mock.calls[0];
    expect(sql).toContain("FROM " + table);
    expect(sql).toContain("WHERE surah = ? AND ayah BETWEEN ? AND ?");
    expect(sql).toContain("ORDER BY ayah ASC");
    expect(params).toEqual(values);
  };
  const expectTarget = (
    view: ReturnType<typeof render>,
    reference: string,
    target: NonNullable<DetailProps["target"]>,
    tab: DetailProps["initialTab"],
  ) => {
    expect(detail().target).toBeNull();
    const label = view.getByText(reference);
    expect(StyleSheet.flatten(label.props.style)).toEqual({ fontFamily: "Manrope_600SemiBold", fontSize: 11 });
    expect(label.props.className).toBe("text-warm-400 dark:text-neutral-500 mb-2");
    let control = label.parent;
    while (control && !(typeof control.props.onPress === "function" && typeof control.props.style === "function")) {
      control = control.parent;
    }
    if (!control) throw new Error("Missing pressable preview row");
    expect(control.props.className).toBe("rounded-3xl px-4 py-4");
    expect(control.props.style({ pressed: false })).toEqual({ flex: 1, minWidth: 0, transform: [{ scale: 1 }] });
    expect(control.props.style({ pressed: true })).toEqual({ flex: 1, minWidth: 0, transform: [{ scale: 0.99 }] });
    fireEvent.press(label);
    expect(detail().target).toEqual(target);
    expect(detail().initialTab).toBe(tab);
    act(() => {
      detail().onClose();
    });
    expect(detail().target).toBeNull();
    fireEvent.press(view.getByLabelText(strings[language].journeyOpenInMushaf.replace("{{ref}}", reference)));
    expect(mockOpenMushaf).toHaveBeenLastCalledWith(target);
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockSimpleOverlay = false;
    mockDetail = undefined;
    mockAudio = null;
    frames = [];
    mockSettings = makeSettings({
      uiLanguage: language,
      effectiveTheme: "white",
      translationLanguage: "en",
      tafseerSource: "zilal",
      quranFontStyle: "qcf2",
      quranRenderFontStyle: "qcf2",
      quranMarkerStyle: "auto",
      recitationId: 7,
    });
    jest.replaceProperty(I18nManager, "isRTL", language === "ar");
    mockDb.getAllAsync.mockReset().mockResolvedValue([]);
    jest.mocked(isQuranPageFontLoaded).mockReturnValue(true);
    jest.mocked(loadQuranPageFont).mockResolvedValue(undefined);
    jest.mocked(quranPageFontName).mockImplementation((style, page) => `Fixture-${style}-${page}`);
    jest.mocked(quranPageFontPaletteStyle).mockReturnValue({ color: "#123456" });
    jest.mocked(quranPageMarkerFontPaletteStyle).mockReturnValue({ color: "#654321" });
    jest.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    if (typeof globalThis.fetch === "function") {
      jest.spyOn(globalThis, "fetch").mockImplementation(() => {
        throw new Error("Remote access is forbidden in the journey fixture");
      });
    }
  });
  afterEach(() => {
    expect(mockDb.runAsync).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  it("keeps Quran font readiness, page deduplication, marker styling, and row-specific modal targets", async () => {
    const font = deferred<void>();
    mockDb.getAllAsync.mockResolvedValue(quranRows);
    jest.mocked(isQuranPageFontLoaded).mockImplementation((_s, page) => page === 10);
    jest.mocked(loadQuranPageFont).mockReturnValue(font.promise);
    const view = render(<JourneyAyahCard block={{ type: "ayah_range", ...range }} />);
    expect(view.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(1);
    await settle();
    expectQuery("quran_text", [7, 3, 5]);
    expect(view.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
    expect(view.getAllByTestId("journey-quran-line-placeholder")).toHaveLength(3);
    expect(view.queryByText("glyph-a")).toBeNull();
    expect(isQuranPageFontLoaded).toHaveBeenCalledTimes(2);
    expect(isQuranPageFontLoaded).toHaveBeenNthCalledWith(1, "qcf2", 9);
    expect(isQuranPageFontLoaded).toHaveBeenNthCalledWith(2, "qcf2", 10);
    expect(loadQuranPageFont).toHaveBeenCalledTimes(1);
    expect(loadQuranPageFont).toHaveBeenCalledWith("qcf2", 9);
    await act(async () => {
      font.resolve(undefined);
    });
    expect(frames).toHaveLength(1);
    expect(view.queryByText("glyph-a")).toBeNull();
    finishFrames();
    expect(view.queryAllByTestId("journey-quran-line-placeholder")).toHaveLength(0);
    for (const token of ["glyph-a", "glyph-b", "glyph-c", "marker-a", "marker-b", "marker-c"]) {
      const marker = token.startsWith("marker");
      const page = token === "marker-c" ? 10 : 9;
      expect(StyleSheet.flatten(view.getByText(token).props.style)).toEqual({
        fontFamily: `Fixture-qcf2-${page}`,
        color: marker ? "#654321" : "#123456",
        fontSize: 28,
        lineHeight: 54,
        paddingHorizontal: 2,
        writingDirection: marker ? "rtl" : undefined,
      });
    }
    expect(quranPageFontPaletteStyle).toHaveBeenCalledWith("qcf2", 9, "white");
    expect(quranPageMarkerFontPaletteStyle).toHaveBeenCalledWith("qcf2", 10, "white", "auto");
    expectTarget(view, "7:4", { surah: 7, ayah: 4 }, "tafsir");
    expect(view.getByText(strings[language].reflectionJourneyBlockHint)).toBeTruthy();
  });

  it.each(["qcf2", "v4", "v4-tajweed"] as const)("uses cached %s glyphs and chosen marker palette without loading", async (fontStyle) => {
    mockSettings = makeSettings({
      ...mockSettings,
      quranFontStyle: fontStyle,
      quranRenderFontStyle: fontStyle,
      quranMarkerStyle: "sepia",
      effectiveTheme: "dark",
    });
    mockDb.getAllAsync.mockResolvedValue([quranRows[0]]);
    const view = render(<JourneyAyahCard block={{ type: "ayah_range", ...range }} />);
    await settle();
    expect(frames).toHaveLength(1);
    expect(view.queryByText("glyph-a")).toBeNull();
    finishFrames();
    expect(loadQuranPageFont).not.toHaveBeenCalled();
    expect(isQuranPageFontLoaded).toHaveBeenCalledWith(fontStyle, 9);
    expect(quranPageFontName).toHaveBeenCalledWith(fontStyle, 9);
    expect(quranPageFontPaletteStyle).toHaveBeenCalledWith(fontStyle, 9, "dark");
    expect(quranPageMarkerFontPaletteStyle).toHaveBeenCalledWith(fontStyle, 9, "dark", "sepia");
    expect(StyleSheet.flatten(view.getByText("glyph-a").props.style).fontFamily).toBe(`Fixture-${fontStyle}-9`);
  });

  it.each([
    { code: "en", table: "translations", direction: "ltr" },
    { code: "ur", table: "translation_active", direction: "rtl" },
  ])("preserves $code translation content, query, and direction independently of UI language", async ({ code, table, direction }) => {
    mockSettings.translationLanguage = code;
    mockDb.getAllAsync.mockResolvedValue([code === "en" ? { surah: 7, ayah: 4, text_en: literal } : { surah: 7, ayah: 4, text: literal }]);
    const view = render(<JourneyAyahCard block={{ type: "translation", ...range }} />);
    await settle();
    expectQuery(table, code === "en" ? [7, 3, 5] : [7, 3, 5, code]);
    const text = view.getByText(literal, { normalizer: (v) => v });
    expect(text.props.children).toBe(literal);
    expect(StyleSheet.flatten(text.props.style)).toEqual({
      fontFamily: "Manrope_400Regular",
      fontSize: 15,
      lineHeight: 26,
      ...textStartStyle(direction === "rtl"),
      writingDirection: direction,
    });
    expect(loadQuranPageFont).not.toHaveBeenCalled();
    expectTarget(view, "7:4", { surah: 7, ayah: 4 }, "translation");
  });

  it.each(["settings", "muyassar"] as const)("preserves %s tafsir source selection and unconditional RTL text", async (source) => {
    mockDb.getAllAsync.mockResolvedValue([{ surah: 7, ayah: 5, text: literal }]);
    const view = render(<JourneyAyahCard block={{ type: "tafseer", source, ...range }} />);
    await settle();
    expectQuery("tafseer", [7, 3, 5, source === "settings" ? "zilal" : "muyassar"]);
    expect(mockDb.getAllAsync.mock.calls[0][0]).toContain("AND source = ?");
    const text = view.getByText(literal, { normalizer: (v) => v });
    expect(text.props.children).toBe(literal);
    expect(StyleSheet.flatten(text.props.style)).toEqual({
      fontFamily: "Manrope_400Regular",
      fontSize: 15,
      lineHeight: 26,
      ...textStartStyle(true),
      writingDirection: "rtl",
    });
    expect(loadQuranPageFont).not.toHaveBeenCalled();
    expectTarget(view, "7:5", { surah: 7, ayah: 5 }, "tafsir");
  });

  it("keeps localized recitation copy and single-ayah reference without querying or opening detail", async () => {
    const block: Block = {
      type: "recitation_placeholder",
      surah: 7,
      ayahStart: 4,
      ayahEnd: 4,
      title: { en: "Fixture title", ar: "عنوان تجريبي" },
      body: { en: literal, ar: "نص تجريبي عربي" },
    };
    const view = render(<JourneyAyahCard block={block} />);
    await settle();
    expect(view.getByText(block.title?.[language] ?? "")).toBeTruthy();
    const text = view.getByText(block.body?.[language] ?? "", { normalizer: (v) => v });
    expect(StyleSheet.flatten(text.props.style)).toEqual({
      fontFamily: "Manrope_400Regular",
      fontSize: 14,
      lineHeight: 24,
      ...textStartStyle(language === "ar"),
      writingDirection: language === "ar" ? "rtl" : "ltr",
    });
    expect(view.getAllByText("7:4")).toHaveLength(2);
    fireEvent.press(text);
    expect(detail().target).toBeNull();
    expect(view.queryByText(strings[language].reflectionJourneyBlockHint)).toBeNull();
    expect(mockDb.getAllAsync).not.toHaveBeenCalled();
    expect(loadQuranPageFont).not.toHaveBeenCalled();
  });

  it.each([
    { type: "ayah_range", title: "reflectionJourneyAyahBlock" },
    { type: "translation", title: "reflectionJourneyTranslationBlock" },
    { type: "tafseer", title: "reflectionJourneyTafseerBlock" },
    { type: "recitation_placeholder", title: "reflectionJourneyRecitationBlock" },
  ] satisfies { type: Block["type"]; title: keyof typeof strings.en }[])(
    "keeps fallback title and empty $type presentation",
    async ({ type, title }) => {
      const common = { ...range, title: { en: "", ar: "" } };
      const block: Block = type === "tafseer" ? { ...common, type, source: "settings" } : { ...common, type };
      const view = render(<JourneyAyahCard block={block} />);
      await settle();
      expect(view.getByText(strings[language][title])).toBeTruthy();
      expect(view.getAllByText("7:3-5")).toHaveLength(type === "recitation_placeholder" ? 2 : 1);
      expect(view.queryByText(strings[language].loading)).toBeNull();
      expect(view.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
      expect(Boolean(view.queryByText(strings[language].reflectionJourneyBlockHint))).toBe(type !== "recitation_placeholder");
      if (type === "recitation_placeholder") expect(view.getByText(strings[language].reflectionJourneyRecitationPlaceholder)).toBeTruthy();
      expect(loadQuranPageFont).not.toHaveBeenCalled();
      expect(detail().target).toBeNull();
    },
  );

  it("ignores a late old query after changing content branch and ayah range", async () => {
    const old = deferred<QueryRow[]>();
    mockDb.getAllAsync.mockReturnValueOnce(old.promise).mockResolvedValueOnce([{ surah: 8, ayah: 2, text: literal }]);
    const view = render(<JourneyAyahCard block={{ type: "translation", ...range }} />);
    view.rerender(<JourneyAyahCard block={{ type: "tafseer", source: "muyassar", surah: 8, ayahStart: 2, ayahEnd: 3 }} />);
    await settle();
    expect(view.getByText(literal, { normalizer: (v) => v })).toBeTruthy();
    await act(async () => {
      old.resolve([{ surah: 7, ayah: 3, text_en: "stale fixture" }]);
    });
    expect(view.queryByText("stale fixture")).toBeNull();
    expect(mockDb.getAllAsync.mock.calls[1][1]).toEqual([8, 2, 3, "muyassar"]);
    expectTarget(view, "8:2", { surah: 8, ayah: 2 }, "tafsir");
  });

  it("shows a section failure with Retry inside the card and reloads on Retry", async () => {
    const failure = new Error("Synthetic database read failure");
    const warning = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    mockDb.getAllAsync.mockRejectedValueOnce(failure);
    const view = render(<JourneyAyahCard block={{ type: "translation", ...range }} />);
    await settle();
    expect(warning).toHaveBeenCalledWith("[JourneyAyahCard] Failed to load block:", failure);
    expect(view.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
    expect(view.getByText(strings[language].journeySectionLoadFailed)).toBeTruthy();
    expect(view.queryByText(strings[language].reflectionJourneyBlockHint)).toBeNull();

    mockDb.getAllAsync.mockResolvedValueOnce([{ surah: 7, ayah: 4, text_en: literal }]);
    fireEvent.press(view.getByText(strings[language].reflectionJourneyRetry));
    await settle();
    expect(view.queryByText(strings[language].journeySectionLoadFailed)).toBeNull();
    expect(view.getByText(literal, { normalizer: (v) => v })).toBeTruthy();
    expect(detail().target).toBeNull();
  });

  it.each([
    { block: { type: "translation", ...range } as Block, code: "en", name: "Saheeh International", direction: "ltr" },
    { block: { type: "translation", ...range } as Block, code: "ur", name: "اردو", direction: "rtl" },
    { block: { type: "tafseer", source: "settings", ...range } as Block, code: "en", name: "في ظلال القرآن", direction: "rtl" },
    { block: { type: "tafseer", source: "muyassar", ...range } as Block, code: "en", name: "التفسير الميسر", direction: "rtl" },
  ])("names the $block.type source $name in its own direction", async ({ block, code, name, direction }) => {
    mockSettings.translationLanguage = code;
    mockDb.getAllAsync.mockResolvedValue([{ surah: 7, ayah: 4, text: literal, text_en: literal }]);
    const view = render(<JourneyAyahCard block={block} />);
    await settle();
    expect(StyleSheet.flatten(view.getByText(name).props.style)).toMatchObject({
      fontSize: 12,
      ...textStartStyle(direction === "rtl"),
      writingDirection: direction,
    });
  });

  it("plays and stops range recitation and explains offline failure inline", async () => {
    mockAudio = { session: null, playRange: jest.fn(async () => ({ ok: true })), stop: jest.fn() };
    const block: Block = { type: "recitation_placeholder", surah: 7, ayahStart: 3, ayahEnd: 5 };
    const view = render(<JourneyAyahCard block={block} />);
    await settle();
    expect(mockAudio.playRange).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.press(view.getByText(strings[language].journeyPlay));
    });
    expect(mockAudio.playRange).toHaveBeenCalledWith({
      ayahs: [{ surah: 7, ayah: 3 }, { surah: 7, ayah: 4 }, { surah: 7, ayah: 5 }],
      recitationId: 7,
    });
    mockAudio.session = { kind: "range", target: { surah: 7, ayah: 4 } };
    view.rerender(<JourneyAyahCard block={block} />);
    fireEvent.press(view.getByText(strings[language].journeyStop));
    expect(mockAudio.stop).toHaveBeenCalledTimes(1);
  });

  it("explains an offline recitation failure inline", async () => {
    mockAudio = { session: null, playRange: jest.fn(async () => ({ ok: false, failure: "offline" })), stop: jest.fn() };
    const view = render(<JourneyAyahCard block={{ type: "recitation_placeholder", surah: 7, ayahStart: 4, ayahEnd: 4 }} />);
    await settle();
    await act(async () => {
      fireEvent.press(view.getByText(strings[language].journeyPlay));
    });
    expect(view.getByRole("alert")).toBeTruthy();
  });

  it("preserves font-rejection fallback and ignores post-unmount font or query completion", async () => {
    const failure = new Error("Synthetic font failure");
    const warning = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    mockDb.getAllAsync.mockResolvedValue(quranRows);
    jest.mocked(isQuranPageFontLoaded).mockReturnValue(false);
    jest.mocked(loadQuranPageFont).mockRejectedValue(failure);
    const view = render(<JourneyAyahCard block={{ type: "ayah_range", ...range }} />);
    await settle();
    expect(warning).toHaveBeenCalledWith("[JourneyAyahCard] Failed to load Quran fonts:", failure);
    expect(view.getByText("glyph-a")).toBeTruthy();
    expect(view.queryByText(strings[language].loading)).toBeNull();
    expectTarget(view, "7:3", { surah: 7, ayah: 3 }, "tafsir");
  });

  it("does not queue a readiness frame for a font that resolves after unmount", async () => {
    const font = deferred<void>();
    mockDb.getAllAsync.mockResolvedValue([quranRows[0]]);
    jest.mocked(isQuranPageFontLoaded).mockReturnValue(false);
    jest.mocked(loadQuranPageFont).mockReturnValue(font.promise);
    const view = render(<JourneyAyahCard block={{ type: "ayah_range", ...range }} />);
    await settle();
    expect(loadQuranPageFont).toHaveBeenCalledTimes(1);
    view.unmount();
    await act(async () => {
      font.resolve(undefined);
    });
    expect(frames).toHaveLength(0);
  });

  it("does not start font work for a query that resolves after unmount", async () => {
    const query = deferred<QueryRow[]>();
    mockDb.getAllAsync.mockReturnValue(query.promise);
    const view = render(<JourneyAyahCard block={{ type: "ayah_range", ...range }} />);
    view.unmount();
    await act(async () => {
      query.resolve(quranRows);
    });
    expect(loadQuranPageFont).not.toHaveBeenCalled();
    expect(isQuranPageFontLoaded).not.toHaveBeenCalled();
    expect(frames).toHaveLength(0);
  });
});
