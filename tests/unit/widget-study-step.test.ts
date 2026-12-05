import type { WidgetBuildInput } from "@/lib/widget/timeline";
import type { StudyStep } from "@/lib/study/resolve";
import { readStudyStep } from "@/lib/engagement/today-step";
import { addDays } from "@/lib/habit/dates";
import { deviceClock } from "@/lib/notifications/clock";
import { loadWidgetInput } from "@/lib/widget/load";
import { publishWidget, setWidgetPublishOptions } from "@/lib/widget/publish";
import { knownStudyStep, WIDGET_STUDY_STEP_KEY } from "@/lib/widget/study-step";

const mockStore = new Map<string, unknown>();
const mockPublish = jest.fn(async (_json: string, _celebrate?: boolean, _pageJson?: string | null) => ({ small: 1, medium: 0 }));

jest.mock("@/lib/widget/platform", () => ({
  widgetPlatform: {
    get supported() {
      return true;
    },
    publish: (json: string, celebrate?: boolean, pageJson?: string | null) => mockPublish(json, celebrate, pageJson),
    clear: jest.fn(async () => undefined),
  },
}));
jest.mock("@/lib/widget/load", () => ({ loadWidgetInput: jest.fn() }));
jest.mock("@/lib/engagement/log", () => ({ storePick: jest.fn(async () => undefined) }));
jest.mock("@/lib/engagement/today-step", () => ({ readStudyStep: jest.fn() }));
jest.mock("@/lib/notifications/settings", () => ({
  readLocalSetting: jest.fn(async (_db: unknown, key: string, schema: { parse: (value: unknown) => unknown }) =>
    mockStore.has(key) ? schema.parse(mockStore.get(key)) : null,
  ),
  writeLocalSetting: jest.fn(async (_db: unknown, key: string, value: unknown) => {
    mockStore.set(key, value);
  }),
}));

const db = { name: "synthetic" } as never;
const MEMORIZE: StudyStep = { kind: "memorize", href: "/hifz/memorize" };

/** A begin-state input for the real builder; the step itself is not under test here. */
function stubInput(now: Date): WidgetBuildInput {
  const clock = {
    at: (date: string, minutes: number) => new Date(Date.parse(`${date}T00:00:00Z`) + minutes * 60_000),
    dateOf: (at: Date) => at.toISOString().slice(0, 10),
    minutesOf: (at: Date) => at.getUTCHours() * 60 + at.getUTCMinutes(),
    weekdayOf: (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay(),
  };
  return {
    now,
    clockInput: {
      clock,
      prayers: () => null,
      anchor: { kind: "clock", minutes: 6 * 60 },
      reviewAnchor: null,
      ramadanAnchor: null,
      isRamadan: () => false,
      sleepMinutes: 23 * 60,
    },
    timeZone: "UTC",
    habit: { days: [], pause: null },
    plan: { date: clock.dateOf(now), plan: "none", reviewLeft: false, pagesLeft: 0, minutesLeft: 0, moreDueAt: null },
    language: "en",
    appearance: { colorMode: "system" },
    showZayt: true,
    showNumbers: true,
  } as WidgetBuildInput;
}

/** Lets the background read and the publish it may queue run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** The step each load worded: the one kept for today, as the real loadWidgetInput reads it. */
let loaded: (StudyStep | null)[] = [];
const steps = () => loaded;

beforeEach(() => {
  mockStore.clear();
  mockPublish.mockClear();
  jest.mocked(loadWidgetInput).mockReset();
  loaded = [];
  jest.mocked(loadWidgetInput).mockImplementation(async (database, options) => {
    loaded.push(await knownStudyStep(database, deviceClock.dateOf(options.now)));
    return stubInput(options.now);
  });
  jest.mocked(readStudyStep).mockReset();
  setWidgetPublishOptions({ language: "en", themeMode: "white", effectiveTheme: "white" });
});

describe("the widget's step (GR3 review)", () => {
  it("publishes without waiting for the resolver, then republishes once with its step", async () => {
    const read = deferred<StudyStep | null>();
    jest.mocked(readStudyStep).mockReturnValueOnce(read.promise).mockResolvedValue(MEMORIZE);
    // The publish lands while the resolver is still reading.
    await expect(publishWidget(db)).resolves.toMatchObject({ status: "published" });
    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(steps()).toEqual([null]);
    expect(readStudyStep).toHaveBeenCalledTimes(1);
    // The resolver answers: the step is kept for today and the widget republishes with it.
    read.resolve(MEMORIZE);
    await settle();
    expect(mockStore.get(WIDGET_STUDY_STEP_KEY)).toEqual({ date: deviceClock.dateOf(new Date()), kind: "memorize" });
    expect(mockPublish).toHaveBeenCalledTimes(2);
    expect(steps()[1]).toMatchObject({ kind: "memorize" });
    // The read after that republish finds the same step, so nothing more is published.
    expect(readStudyStep).toHaveBeenCalledTimes(2);
    // The next publish words the kept step at once.
    await publishWidget(db);
    expect(steps()[2]).toMatchObject({ kind: "memorize" });
    await settle();
    expect(mockPublish).toHaveBeenCalledTimes(3);
  });

  it("ignores a step kept on an earlier date and keeps nothing from a failed read", async () => {
    mockStore.set(WIDGET_STUDY_STEP_KEY, { date: addDays(deviceClock.dateOf(new Date()), -1), kind: "memorize" });
    jest.mocked(readStudyStep).mockResolvedValue(null);
    await publishWidget(db);
    await settle();
    expect(steps()).toEqual([null]);
    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(mockStore.get(WIDGET_STUDY_STEP_KEY)).toMatchObject({ kind: "memorize" });
  });

  it("reads again after a publish that came in while a read ran", async () => {
    const first = deferred<StudyStep | null>();
    jest.mocked(readStudyStep).mockReturnValueOnce(first.promise).mockResolvedValue({ kind: "review", href: "/" });
    await publishWidget(db);
    // A grade publishes while the first read, which may predate it, still runs.
    await publishWidget(db);
    expect(readStudyStep).toHaveBeenCalledTimes(1);
    first.resolve(MEMORIZE);
    await settle();
    expect(jest.mocked(readStudyStep).mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(mockStore.get(WIDGET_STUDY_STEP_KEY)).toMatchObject({ kind: "review" });
    expect(steps().at(-1)).toMatchObject({ kind: "review" });
  });
});
