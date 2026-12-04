import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";
import { ZaytSettingsSection } from "@/components/habit/ZaytSettingsSection";
import { openOutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { strings } from "@/lib/i18n/strings";
import { parseHabitSettings, readHabitSettings } from "@/lib/habit/settings";
import { readEngagementLog } from "@/lib/engagement/log";

let mockPrefs = parseHabitSettings(new Map());
jest.mock("@/lib/zayt/presentation", () => ({ useZaytSettings: () => mockPrefs }));
jest.mock("@/components/habit/ZaytAnimation", () => ({ ZaytStill: () => null }));
jest.mock("@/lib/zayt/reward-sound", () => ({ zaytSoundSupported: true }));
jest.mock("@/lib/settings/context", () => ({
  useSettings: () => ({ isRTL: false, themeColors: { surfaceHigh: "#eee" } }),
}));

it("silences Zayt locally while keeping the character and voice", async () => {
  const store = await openOutboxDatabase();
  try {
    const panel = () => <ZaytSettingsSection db={store.db} language="en" s={strings.en} />;
    const view = render(panel());
    await act(async () => fireEvent.press(view.getByRole("switch", { name: strings.en["set.zayt.sounds"] })));
    mockPrefs = await readHabitSettings(store.db);
    view.rerender(panel());
    expect(mockPrefs).toMatchObject({ showZayt: true, zaytSounds: false, zaytTalks: true });
    expect(view.getByRole("switch", { name: strings.en["set.zayt.sounds"] })).not.toBeChecked();
    expect(store.sql.prepare("SELECT count(*) AS n FROM sync_queue WHERE row_id = 'device_zayt_sounds'").get()?.n).toBe(
      0,
    );
  } finally {
    await store.close();
  }
});

it("logs turning off Zayt's sounds and voice as M-09 opt-outs, and turning them on as nothing", async () => {
  mockPrefs = parseHabitSettings(new Map());
  const store = await openOutboxDatabase();
  try {
    const panel = () => <ZaytSettingsSection db={store.db} language="en" s={strings.en} />;
    const view = render(panel());
    const optOuts = async () => (await readEngagementLog(store.db, { kinds: ["opt_out"] })).map((e) => e.key).sort();
    await act(async () =>
      fireEvent(view.getByRole("switch", { name: strings.en["set.zayt.sounds"] }), "valueChange", false),
    );
    await act(async () =>
      fireEvent(view.getByRole("switch", { name: strings.en["set.zayt.talks"] }), "valueChange", false),
    );
    expect(await optOuts()).toEqual(["zayt_sounds", "zayt_talks"]);
    mockPrefs = await readHabitSettings(store.db);
    view.rerender(panel());
    await act(async () =>
      fireEvent(view.getByRole("switch", { name: strings.en["set.zayt.sounds"] }), "valueChange", true),
    );
    await act(async () =>
      fireEvent(view.getByRole("switch", { name: strings.en["set.zayt.talks"] }), "valueChange", true),
    );
    expect(await optOuts()).toEqual(["zayt_sounds", "zayt_talks"]);
  } finally {
    await store.close();
  }
});

it("offers New Zayt lines while Zayt talks, and turning it off removes downloaded lines and logs an opt-out", async () => {
  mockPrefs = parseHabitSettings(new Map());
  const store = await openOutboxDatabase();
  try {
    store.sql
      .prepare("INSERT INTO user_settings (key, value, updated_at) VALUES ('device_engagement_copy_packs', '{}', 'x')")
      .run();
    const panel = () => <ZaytSettingsSection db={store.db} language="ar" s={strings.ar} />;
    const view = render(panel());
    const toggle = () => view.getByRole("switch", { name: strings.ar["set.copyPacks"] });
    expect(toggle()).toBeChecked();
    expect(view.getByText(strings.ar["set.copyPacksHint"])).toBeTruthy();
    await act(async () => fireEvent(toggle(), "valueChange", false));
    mockPrefs = await readHabitSettings(store.db);
    view.rerender(panel());
    expect(mockPrefs.copyPacks).toBe(false);
    expect(toggle()).not.toBeChecked();
    expect(store.sql.prepare("SELECT count(*) AS n FROM user_settings WHERE key = 'device_engagement_copy_packs'").get()?.n).toBe(0);
    expect(store.sql.prepare("SELECT count(*) AS n FROM sync_queue WHERE row_id = 'device_copy_packs'").get()?.n).toBe(0);
    expect((await readEngagementLog(store.db, { kinds: ["opt_out"] })).map((e) => e.key)).toEqual(["copy_packs"]);

    mockPrefs = parseHabitSettings(new Map([["device_engagement_zayt_talks", "false"]]));
    view.rerender(panel());
    expect(view.queryByRole("switch", { name: strings.ar["set.copyPacks"] })).toBeNull();
  } finally {
    await store.close();
  }
});

it("shows the person's own Zayt talks and sounds choices on a study day that quiets them (WP-23)", async () => {
  // A baseline study day narrows Zayt to plain and silent; the switches still show what the person chose.
  const today = new Date();
  const enrolledOn = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  mockPrefs = parseHabitSettings(
    new Map([["device_engagement_study", JSON.stringify({ token: "A".repeat(43), enrolledOn, consent: 1, uploadedThrough: null })]]),
  );
  expect(mockPrefs).toMatchObject({ zaytTalks: false, zaytSounds: false });
  const store = await openOutboxDatabase();
  try {
    const view = render(<ZaytSettingsSection db={store.db} language="en" s={strings.en} />);
    expect(view.getByRole("switch", { name: strings.en["set.zayt.talks"] })).toBeChecked();
    expect(view.getByRole("switch", { name: strings.en["set.zayt.sounds"] })).toBeChecked();
  } finally {
    await store.close();
  }
});

it("says under a switch that today's study arm sets it, and only then (GR1-01, WP-23)", async () => {
  const store = await openOutboxDatabase();
  try {
    // The person's own choice is talks and sounds on; today's arm keeps the voice plain.
    const own = parseHabitSettings(new Map());
    mockPrefs = { ...own, zaytTalks: false, ownChoices: { calmEvenings: false, zaytTalks: true, zaytSounds: true } };
    for (const language of ["en", "ar"] as const) {
      const view = render(<ZaytSettingsSection db={store.db} language={language} s={strings[language]} />);
      // The switch keeps the person's own choice, with the line under it.
      expect(view.getByRole("switch", { name: strings[language]["set.zayt.talks"] })).toBeChecked();
      expect(view.getAllByText(strings[language]["set.studyToday"])).toHaveLength(1);
      expect(view.getByTestId(`study-today-device_engagement_zayt_talks`)).toBeTruthy();
      view.unmount();
    }
    mockPrefs = own;
    const plain = render(<ZaytSettingsSection db={store.db} language="en" s={strings.en} />);
    expect(plain.queryByText(strings.en["set.studyToday"])).toBeNull();
  } finally {
    await store.close();
  }
});
