/**
 * The Home streak card keeps its last card while the context reloads for a newer overview of the
 * same day (phone check F3: a return to Home blanked the card to its skeleton for about 270 ms).
 */
import { act, renderHook } from "@testing-library/react-native";
import type { AppDatabase } from "@/lib/database/types";
import type { HabitOverview } from "@/lib/habit/queries";
import { buildHomeCard, loadHomeCardContext } from "@/lib/engagement/home-load";
import { emitLinksChanged } from "@/lib/engagement/links-read";
import { useHomeCard, type HomeCardInputs } from "@/lib/engagement/use-home-card";

jest.mock("@/lib/engagement/home-load", () => ({
  HOME_LATER_AVAILABLE: false,
  buildHomeCard: jest.fn(),
  homeNextChange: jest.fn(() => null),
  loadHomeCardContext: jest.fn(),
  markHomeLaterUsed: jest.fn(),
  rememberHomeNotes: jest.fn(async () => {}),
  rememberHomeSpeech: jest.fn(async () => {}),
  saveFinishStrong: jest.fn(),
}));
jest.mock("@/lib/notifications/schedule", () => ({ requestHomeLater: jest.fn() }));
jest.mock("@/lib/habit/queries", () => ({ recordOffAppDay: jest.fn() }));
jest.mock("@/lib/habit/use-habit-overview", () => ({ emitHabitChanged: jest.fn() }));
jest.mock("@/lib/database/user-settings", () => ({ writeUserSetting: jest.fn() }));

type Props = { overview: HabitOverview };

const db = {} as AppDatabase;
const inputs = { language: "en" } as unknown as HomeCardInputs;

function overviewOn(today: string, label: string): HabitOverview {
  return { today, days: [], settings: {}, label } as unknown as HabitOverview;
}

/** A card that names the overview it was built from. */
function cardFor(overview: HabitOverview) {
  return {
    from: (overview as unknown as { label: string }).label,
    times: {},
    view: { deadline: { eagerStartsAt: null } },
    model: { zayt: null, firstShown: [], togetherKeys: [], later: null, earnBack: null, month: null, offApp: null },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  jest.mocked(buildHomeCard).mockImplementation(((build: { snapshot: HabitOverview }) => cardFor(build.snapshot)) as never);
});

function shownFrom(card: unknown): string | null {
  return card ? (card as { from: string }).from : null;
}

test("a reload on the same day keeps the last card until the new context arrives", async () => {
  const first = deferred<object>();
  const second = deferred<object>();
  jest.mocked(loadHomeCardContext).mockReturnValueOnce(first.promise as never).mockReturnValueOnce(second.promise as never);
  const morning = overviewOn("2026-11-29", "first");
  const { result, rerender } = renderHook(({ overview }: Props) => useHomeCard(db, overview, inputs), {
    initialProps: { overview: morning } as Props,
  });
  // The first load has nothing to keep: the skeleton holds the place.
  expect(result.current.card).toBeNull();
  await act(async () => first.resolve({ todaySpeech: {} }));
  expect(shownFrom(result.current.card)).toBe("first");

  // Return to Home: a new overview object for the same day, its context still loading.
  rerender({ overview: overviewOn("2026-11-29", "second") });
  expect(shownFrom(result.current.card)).toBe("first");
  expect(result.current.failed).toBe(false);

  await act(async () => second.resolve({ todaySpeech: {} }));
  expect(shownFrom(result.current.card)).toBe("second");
});

test("a new day waits for its own context instead of showing yesterday's card", async () => {
  const first = deferred<object>();
  const second = deferred<object>();
  jest.mocked(loadHomeCardContext).mockReturnValueOnce(first.promise as never).mockReturnValueOnce(second.promise as never);
  const { result, rerender } = renderHook(({ overview }: Props) => useHomeCard(db, overview, inputs), {
    initialProps: { overview: overviewOn("2026-11-29", "yesterday") } as Props,
  });
  await act(async () => first.resolve({ todaySpeech: {} }));
  expect(shownFrom(result.current.card)).toBe("yesterday");

  rerender({ overview: overviewOn("2026-11-30", "today") });
  expect(result.current.card).toBeNull();

  await act(async () => second.resolve({ todaySpeech: {} }));
  expect(shownFrom(result.current.card)).toBe("today");
});

test("a context that fails to load is not covered by the last card", async () => {
  const first = deferred<object>();
  jest.mocked(loadHomeCardContext)
    .mockReturnValueOnce(first.promise as never)
    .mockRejectedValueOnce(new Error("database is locked") as never);
  const { result, rerender } = renderHook(({ overview }: Props) => useHomeCard(db, overview, inputs), {
    initialProps: { overview: overviewOn("2026-11-29", "first") } as Props,
  });
  await act(async () => first.resolve({ todaySpeech: {} }));
  expect(shownFrom(result.current.card)).toBe("first");

  // The minimum was met and the overview reloaded, but its context failed: the pre-session card
  // would keep saying the day is open, with no timer to rebuild it.
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  await act(async () => rerender({ overview: overviewOn("2026-11-29", "second") }));
  expect(result.current.card).toBeNull();
  expect(result.current.failed).toBe(true);
  warn.mockRestore();
});

test("a card that cannot be built is not covered by the last one", async () => {
  const first = deferred<object>();
  jest.mocked(loadHomeCardContext).mockReturnValueOnce(first.promise as never).mockResolvedValueOnce({ todaySpeech: {} } as never);
  const { result, rerender } = renderHook(({ overview }: Props) => useHomeCard(db, overview, inputs), {
    initialProps: { overview: overviewOn("2026-11-29", "first") } as Props,
  });
  await act(async () => first.resolve({ todaySpeech: {} }));
  expect(shownFrom(result.current.card)).toBe("first");

  jest.mocked(buildHomeCard).mockImplementation(() => {
    throw new Error("broken");
  });
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  await act(async () => rerender({ overview: overviewOn("2026-11-29", "second") }));
  expect(result.current.card).toBeNull();
  expect(result.current.failed).toBe(true);
  warn.mockRestore();
});

test("the card waits for the resolver's step instead of naming the minimum while it loads (GR2-01)", async () => {
  jest.mocked(loadHomeCardContext).mockResolvedValue({ todaySpeech: {} } as never);
  const today = overviewOn("2026-12-04", "today");
  const loading = { language: "en", step: null } as unknown as HomeCardInputs;
  const { result, rerender } = renderHook(({ step }: { step: HomeCardInputs }) => useHomeCard(db, today, step), {
    initialProps: { step: loading },
  });
  await act(async () => {});
  expect(result.current.card).toBeNull();
  rerender({ step: { language: "en", step: { kind: "memorize", href: "/hifz/memorize" } } as unknown as HomeCardInputs });
  expect(shownFrom(result.current.card)).toBe("today");
});

test("while the card waits for its step it is pending, so the banner keeps deferring to it (GR2-01 review)", async () => {
  jest.mocked(loadHomeCardContext).mockResolvedValue({ todaySpeech: {} } as never);
  const today = overviewOn("2026-12-05", "today");
  const loading = { language: "en", step: null } as unknown as HomeCardInputs;
  const { result, rerender } = renderHook(({ step }: { step: HomeCardInputs }) => useHomeCard(db, today, step), {
    initialProps: { step: loading },
  });
  await act(async () => {});
  expect(result.current.card).toBeNull();
  expect(result.current.pending).toBe(true);
  rerender({ step: { language: "en", step: { kind: "home", reason: "done" } } as unknown as HomeCardInputs });
  expect(shownFrom(result.current.card)).toBe("today");
  expect(result.current.pending).toBe(false);
});

test("a card that failed is not pending, so the banner may stand in for it", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.mocked(loadHomeCardContext).mockRejectedValueOnce(new Error("database is locked") as never);
  const today = overviewOn("2026-12-05", "today");
  const { result } = renderHook(() => useHomeCard(db, today, inputs));
  await act(async () => {});
  expect(result.current.failed).toBe(true);
  expect(result.current.pending).toBe(false);
  warn.mockRestore();
});

test("a links change while Home is behind another screen waits for focus to reload the card (GR2-02 review)", async () => {
  // A reload behind a session would read an owed khatm that session is about to show and record it.
  jest.mocked(loadHomeCardContext).mockReset().mockResolvedValue({ todaySpeech: {} } as never);
  const today = overviewOn("2026-12-05", "today");
  const focused = { current: true };
  renderHook(() => useHomeCard(db, today, inputs, { focused }));
  await act(async () => {});
  expect(loadHomeCardContext).toHaveBeenCalledTimes(1);

  focused.current = false;
  await act(async () => emitLinksChanged());
  expect(loadHomeCardContext).toHaveBeenCalledTimes(1);

  // Focused, a links change reloads as before.
  focused.current = true;
  await act(async () => emitLinksChanged());
  expect(loadHomeCardContext).toHaveBeenCalledTimes(2);
});
