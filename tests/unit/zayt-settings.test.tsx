import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native";
import { ZaytSettingsSection } from "@/components/habit/ZaytSettingsSection";
import { openOutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { strings } from "@/lib/i18n/strings";
import { parseHabitSettings, readHabitSettings } from "@/lib/habit/settings";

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
