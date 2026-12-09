import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StudyFormCard } from "@/components/habit/StudyForm";
import { StudyDecksSettings } from "@/components/settings/StudyDecksSettings";
import { putUserSetting } from "@/lib/database/user-settings";
import { STUDY_KEY } from "@/lib/engagement/experiments";
import { readStoredForms } from "@/lib/engagement/report-load";
import { addDays, localDateOf } from "@/lib/habit/dates";
import { strings } from "@/lib/i18n/strings";
import { MEANINGS_SETTING_KEYS } from "@/lib/meanings/settings";
import { DirectionProvider } from "@/lib/ui/direction";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

jest.mock("@/lib/settings/context", () => ({
  useSettings: () => jest.requireActual<typeof import("@/tests/jest/settings")>("@/tests/jest/settings").makeSettings({ fontSize: 20, lineHeight: 40 }),
}));
jest.mock("@/lib/meanings/check-bank", () => ({
  CHECK_BANK: [{ boundary: 1, language: "en", word: { surah: 1, ayah: 1, pos: 1 }, distractors: [] }],
}));
jest.mock("@/components/hifz/MeaningsLevelCheck", () => {
  const actual = jest.requireActual<typeof import("@/components/hifz/MeaningsLevelCheck")>("@/components/hifz/MeaningsLevelCheck");
  const { Pressable, Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    MeaningsLevelCheck: ({ onDone, centre }: { onDone: (level: number) => void; centre: number }) => (
      <Pressable accessibilityRole="button" onPress={() => onDone(4)}>
        <Text>{`Finish the check from ${centre}`}</Text>
      </Pressable>
    ),
  };
});
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  supabaseUrl: () => "https://api.example.invalid",
  supabaseAnonKey: () => "public-anon-key",
}));
jest.mock("@/lib/app-update/build-info", () => ({ installedAppVersion: () => "1.0.25" }));

const en = strings.en;
const ar = strings.ar;
const TODAY = localDateOf(new Date());
const TOKEN = "F".repeat(43);

let store: OutboxDatabase;
const bodies: Record<string, unknown>[] = [];
const origFetch = global.fetch;

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const pressAsync = async (node: Parameters<typeof fireEvent.press>[0]) => {
  await act(async () => { fireEvent.press(node); });
};

beforeEach(async () => {
  store = await openOutboxDatabase();
  bodies.length = 0;
  global.fetch = jest.fn(async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body) as Record<string, unknown>);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  global.fetch = origFetch;
  await store.close();
});

describe("StudyDecksSettings (SPEC 3.6)", () => {
  const stored = (key: string) =>
    (store.sql.prepare("SELECT value FROM user_settings WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;

  beforeEach(() => {
    const put = store.sql.prepare("INSERT INTO user_settings (key, value, updated_at) VALUES (?, ?, ?)");
    put.run(MEANINGS_SETTING_KEYS.language, "en", "2026-11-25T08:00:00.000Z");
    put.run(MEANINGS_SETTING_KEYS.level, "2", "2026-11-25T08:00:00.000Z");
  });

  const renderSettings = async () => {
    const view = render(<DirectionProvider dir="ltr"><StudyDecksSettings db={store.db} language="en" s={en} /></DirectionProvider>);
    await act(async () => {});
    return view;
  };

  it("steps level bands, retakes check from stored level, switches language & gates check bank", async () => {
    const v1 = await renderSettings();
    expect(screen.getByText("You know the commonest 400 words.")).toBeTruthy();
    await pressAsync(screen.getByText(en.meaningsLevelHigher));
    expect(stored(MEANINGS_SETTING_KEYS.level)).toBe("3");
    expect(screen.getByText("You know the commonest 700 words.")).toBeTruthy();
    for (let i = 0; i < 3; i += 1) await pressAsync(screen.getByText(en.meaningsLevelLower));
    expect(stored(MEANINGS_SETTING_KEYS.level)).toBe("0");
    expect(screen.getByText(en.meaningsLevelStart)).toBeTruthy();
    expect(screen.getByRole("button", { name: en.meaningsLevelLower }).props.accessibilityState).toMatchObject({ disabled: true });
    v1.unmount();

    store.sql.prepare("UPDATE user_settings SET value = '2' WHERE key = ?").run(MEANINGS_SETTING_KEYS.level);
    const v2 = await renderSettings();
    fireEvent.press(screen.getByText(en.meaningsCheckMyLevel));
    await pressAsync(screen.getByText("Finish the check from 2"));
    expect(stored(MEANINGS_SETTING_KEYS.level)).toBe("4");
    expect(screen.getByText("You know the commonest 1,500 words.")).toBeTruthy();
    await pressAsync(screen.getByText(en.meaningsLanguageArabic));
    expect(stored(MEANINGS_SETTING_KEYS.language)).toBe("ar");
    expect(screen.queryByText(en.meaningsCheckMyLevel)).toBeNull();
    v2.unmount();

    store.sql.exec("DELETE FROM user_settings");
    const v3 = await renderSettings();
    expect(screen.getByText(en.meaningsLevelStart)).toBeTruthy();
    v3.rerender(<DirectionProvider dir="rtl"><StudyDecksSettings db={store.db} language="ar" s={ar} /></DirectionProvider>);
    await act(async () => {});
    expect(screen.queryByText(ar.meaningsLevelStart)).toBeNull();
    await pressAsync(screen.getByText(ar.meaningsLevelHigher));
    expect(stored(MEANINGS_SETTING_KEYS.level)).toBe("4");
  });
});

describe("StudyFormCard (WIRD-31, GR2-04)", () => {
  const enroll = (daysAgo: number) =>
    putUserSetting(store.db, STUDY_KEY, JSON.stringify({ token: TOKEN, enrolledOn: addDays(TODAY, -daysAgo), consent: 1, uploadedThrough: null }));
  const renderCard = (language: "en" | "ar") =>
    render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
          <StudyFormCard db={store.db} language={language} s={strings[language]} today={TODAY} cutoff="12:30" />
        </DirectionProvider>
      </SafeAreaProvider>,
    );

  it("hides without membership or outside an open wave", async () => {
    const v1 = renderCard("en");
    await settle();
    expect(screen.queryByTestId("study-form-card")).toBeNull();
    v1.unmount();

    await enroll(20);
    renderCard("en");
    await settle();
    expect(screen.queryByTestId("study-form-card")).toBeNull();
  });

  it("submits day-84 wave with locally coded recall and no free text", async () => {
    await enroll(85);
    renderCard("en");
    await settle();
    expect(screen.getByText(en["study.form.card.title"])).toBeTruthy();
    fireEvent.press(screen.getByText(en["study.form.answer"]));
    await settle();
    expect(screen.getByText(en["study.form.recall.q"])).toBeTruthy();
    fireEvent.changeText(screen.getByTestId("study-form-recall"), "I think it was Zayt, the olive");
    fireEvent.press(within(screen.getByLabelText(en["study.q.srbai1"])).getByText("6"));
    fireEvent.press(screen.getByText(en["rules.quiz.q3a"]));
    fireEvent.press(screen.getByTestId("study-form-submit"));
    await settle();
    await settle();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.record).toMatchObject({ wave: 84, recall: true, skipped: false, srbai: [6, null, null, null], rules: [null, null, true] });
    expect(JSON.stringify(bodies)).not.toMatch(/olive|Zayt/);
    expect(screen.getByText(en["study.form.sent"])).toBeTruthy();
    expect(await readStoredForms(store.db)).toEqual({ "84": { sent: true } });
  });

  it("renders day-0 Arabic wave with cutoff and skip, and surfaces server refusal plainly", async () => {
    await enroll(0);
    const v1 = renderCard("ar");
    await settle();
    expect(screen.getByText(ar["study.form.card.title"])).toBeTruthy();
    fireEvent.press(screen.getByText(ar["study.form.answer"]));
    await settle();
    expect(screen.getByText(ar["study.form.srbai.lead"])).toBeTruthy();
    expect(screen.getByText(ar["study.q.ctrl3"])).toBeTruthy();
    expect(screen.queryByText(ar["study.form.recall.q"])).toBeNull();
    expect(screen.getByText(ar["rules.quiz.q2a"].replace("{{cutoff}}", "12:30"))).toBeTruthy();
    fireEvent.press(screen.getByText(ar["study.form.notNow"]));
    await settle();
    fireEvent.press(screen.getByText(ar["study.form.skip"]));
    await settle();
    await settle();
    expect(bodies[0]!.record).toMatchObject({ wave: 0, skipped: true, locale: "ar" });
    expect(screen.queryByTestId("study-form-card")).toBeNull();
    v1.unmount();

    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    store.sql.exec("DELETE FROM user_settings");
    global.fetch = jest.fn(async () => new Response(JSON.stringify({ ok: false, error: "bad_request" }), { status: 400 })) as unknown as typeof fetch;
    await enroll(13);
    renderCard("ar");
    await settle();
    fireEvent.press(screen.getByText(ar["study.form.answer"]));
    await settle();
    fireEvent.press(screen.getByTestId("study-form-submit"));
    await settle();
    await settle();
    expect(screen.getByText(ar["study.form.refused"])).toBeTruthy();
    expect(screen.queryByText(ar["study.form.saved"])).toBeNull();
    expect(await readStoredForms(store.db)).toEqual({ "0": { sent: false, refused: true } });
    warn.mockRestore();
  });
});
