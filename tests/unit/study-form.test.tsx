import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StudyFormCard } from "@/components/habit/StudyForm";
import { putUserSetting } from "@/lib/database/user-settings";
import { STUDY_KEY } from "@/lib/engagement/experiments";
import { readStoredForms } from "@/lib/engagement/report-load";
import { addDays, localDateOf } from "@/lib/habit/dates";
import { strings } from "@/lib/i18n/strings";
import { DirectionProvider } from "@/lib/ui/direction";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

/**
 * GR2-04 (engagement spec 9.4): Home's questionnaire card and sheet. Only a study participant sees
 * it, in an open wave; every item is optional; the recall text never leaves the component, only its
 * code; Arabic renders right to left with its own strings.
 */
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  supabaseUrl: () => "https://api.example.invalid",
  supabaseAnonKey: () => "public-anon-key",
}));
jest.mock("@/lib/app-update/build-info", () => ({ installedAppVersion: () => "1.0.25" }));

const bodies: Record<string, unknown>[] = [];
beforeEach(() => {
  bodies.length = 0;
  global.fetch = jest.fn(async (_url: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body) as Record<string, unknown>);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as unknown as typeof fetch;
});

const TODAY = localDateOf(new Date());
const TOKEN = "F".repeat(43);

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("Home's study questionnaire (WIRD-31)", () => {
  let store: OutboxDatabase;
  beforeEach(async () => {
    store = await openOutboxDatabase();
  });
  afterEach(async () => {
    await store.close();
  });

  const enroll = (daysAgo: number) =>
    putUserSetting(
      store.db,
      STUDY_KEY,
      JSON.stringify({ token: TOKEN, enrolledOn: addDays(TODAY, -daysAgo), consent: 1, uploadedThrough: null }),
    );

  const renderCard = (language: "en" | "ar") =>
    render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
          <StudyFormCard db={store.db} language={language} s={strings[language]} today={TODAY} cutoff="12:30" />
        </DirectionProvider>
      </SafeAreaProvider>,
    );

  it("shows nothing without a membership or outside a wave", async () => {
    renderCard("en");
    await settle();
    expect(screen.queryByTestId("study-form-card")).toBeNull();
    await enroll(20);
    renderCard("en");
    await settle();
    expect(screen.queryByTestId("study-form-card")).toBeNull();
  });

  it("collects the day-84 wave with recall coded on the device, and sends only item answers", async () => {
    await enroll(85);
    renderCard("en");
    await settle();
    expect(screen.getByText(strings.en["study.form.card.title"])).toBeTruthy();
    fireEvent.press(screen.getByText(strings.en["study.form.answer"]));
    await settle();
    expect(screen.getByText(strings.en["study.form.recall.q"])).toBeTruthy();
    fireEvent.changeText(screen.getByTestId("study-form-recall"), "I think it was Zayt, the olive");
    // SRBAI item 1: 6 of 7.
    const srbai1 = screen.getByLabelText(strings.en["study.q.srbai1"]);
    fireEvent.press(within(srbai1).getByText("6"));
    // Rule question 3 ("Can wird days ever go down?"): the right answer, "No".
    fireEvent.press(screen.getByText(strings.en["rules.quiz.q3a"]));
    fireEvent.press(screen.getByTestId("study-form-submit"));
    await settle();
    await settle();

    expect(bodies).toHaveLength(1);
    const record = bodies[0]!.record as Record<string, unknown>;
    expect(record).toMatchObject({
      wave: 84,
      recall: true,
      skipped: false,
      srbai: [6, null, null, null],
      rules: [null, null, true],
    });
    expect(JSON.stringify(bodies)).not.toMatch(/olive|Zayt/);
    expect(screen.getByText(strings.en["study.form.sent"])).toBeTruthy();
    expect(await readStoredForms(store.db)).toEqual({ "84": { sent: true } });
  });

  it("renders the day-0 wave in Arabic without the recall question, and records a skip", async () => {
    await enroll(0);
    renderCard("ar");
    await settle();
    expect(screen.getByText(strings.ar["study.form.card.title"])).toBeTruthy();
    fireEvent.press(screen.getByText(strings.ar["study.form.answer"]));
    await settle();
    expect(screen.getByText(strings.ar["study.form.srbai.lead"])).toBeTruthy();
    expect(screen.getByText(strings.ar["study.q.ctrl3"])).toBeTruthy();
    expect(screen.queryByText(strings.ar["study.form.recall.q"])).toBeNull();
    // The rule question names the make-up cutoff, as the rules sheet does.
    expect(screen.getByText(strings.ar["rules.quiz.q2a"].replace("{{cutoff}}", "12:30"))).toBeTruthy();
    fireEvent.press(screen.getByText(strings.ar["study.form.notNow"]));
    await settle();
    fireEvent.press(screen.getByText(strings.ar["study.form.skip"]));
    await settle();
    await settle();
    expect(bodies[0]!.record).toMatchObject({ wave: 0, skipped: true, locale: "ar" });
    expect(screen.queryByTestId("study-form-card")).toBeNull();
  });

  it("says plainly when the study refuses the answers, instead of promising to send them later", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    global.fetch = jest.fn(
      async () => new Response(JSON.stringify({ ok: false, error: "bad_request" }), { status: 400 }),
    ) as unknown as typeof fetch;
    await enroll(13);
    renderCard("ar");
    await settle();
    fireEvent.press(screen.getByText(strings.ar["study.form.answer"]));
    await settle();
    fireEvent.press(screen.getByTestId("study-form-submit"));
    await settle();
    await settle();
    expect(screen.getByText(strings.ar["study.form.refused"])).toBeTruthy();
    expect(screen.queryByText(strings.ar["study.form.saved"])).toBeNull();
    expect(await readStoredForms(store.db)).toEqual({ "0": { sent: false, refused: true } });
    warn.mockRestore();
  });
});
