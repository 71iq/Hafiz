import React from "react";
import { putUserSetting } from "@/lib/database/user-settings";
import { readLongTermState } from "@/lib/engagement/long-term-load";
import { Platform } from "react-native";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { MotivationCheckCard } from "@/components/habit/MotivationCheckCard";
import { addDays, atLocalTime, localDateOf } from "@/lib/habit/dates";
import { makeUpCutoffFor } from "@/lib/habit/cutoff";
import { DEFAULT_WIRD_MINIMUM } from "@/lib/habit/minimum";
import type { HabitOverview } from "@/lib/habit/queries";
import { DEFAULT_HABIT_RULES } from "@/lib/habit/rules-date";
import { parseHabitSettings, readHabitSettings } from "@/lib/habit/settings";
import { buildHabitSnapshot } from "@/lib/habit/snapshot";
import type { HabitDay } from "@/lib/habit/types";
import { logEngagement, readEngagementLog, type EngagementEvent } from "@/lib/engagement/log";
import {
  motivationCheckDue,
  motivationCheckToday,
  motivationOffer,
  motivationOfferCopyKey,
} from "@/lib/engagement/motivation";
import { strings } from "@/lib/i18n/strings";
import { DirectionProvider } from "@/lib/ui/direction";
import { openOutboxDatabase, type OutboxDatabase } from "@/tests/jest/outbox-sqlite";

const TODAY = localDateOf(new Date());
const SELF = { profile: "self" as const, calmEvenings: false, showStreak: true };

function event(kind: EngagementEvent["kind"], localDate: string): EngagementEvent {
  return { id: localDate, kind, localDate, at: `${localDate}T10:00:00.000Z`, surface: null, slot: null, key: null, data: {} };
}

describe("the 90-day check (9.3, D-53)", () => {
  const base = { today: "2026-12-01", lifetime: 30, doneToday: true, settings: SELF, events: [] as EngagementEvent[] };

  it("is due from lifetime 30 on a done day, then 90 days after the last answer or skip", () => {
    expect(motivationCheckDue(base)).toBe(true);
    expect(motivationCheckDue({ ...base, lifetime: 29 })).toBe(false);
    expect(motivationCheckDue({ ...base, doneToday: false })).toBe(false);
    expect(motivationCheckDue({ ...base, settings: { ...SELF, profile: "child" } })).toBe(false);
    expect(motivationCheckDue({ ...base, events: [event("motivation", addDays("2026-12-01", -89))] })).toBe(false);
    expect(motivationCheckDue({ ...base, events: [event("motivation_skip", addDays("2026-12-01", -90))] })).toBe(true);
  });

  it("counts as on Home today while due and on the day it was answered or skipped", () => {
    expect(motivationCheckToday(base)).toBe(true);
    expect(motivationCheckToday({ ...base, events: [event("motivation", "2026-12-01")] })).toBe(true);
    expect(motivationCheckToday({ ...base, events: [event("motivation_skip", "2026-11-30")] })).toBe(false);
    expect(motivationCheckToday({ ...base, doneToday: false })).toBe(false);
  });

  it("offers calm evenings for 'I'd feel bad', and nothing it cannot do yet", () => {
    expect(motivationOffer("a2", SELF, true)).toEqual({ key: "calm", calm: true, hideStreak: true });
    expect(motivationOffer("a2", { ...SELF, showStreak: false }, true)).toEqual({ key: "calm", calm: true, hideStreak: false });
    expect(motivationOffer("a2", { ...SELF, calmEvenings: true, showStreak: false }, true)).toBeNull();
    for (const answer of ["a1", "a3", "a4", "a5", null] as const) expect(motivationOffer(answer, SELF, true)).toBeNull();
  });

  it("shows the saved reason back for 'Others expect it of me', and nothing without one (6.6, D-53)", () => {
    expect(motivationOffer("a4", SELF, true, " For my teacher ")).toEqual({ key: "reason", reason: "For my teacher" });
    expect(motivationOffer("a4", SELF, true, "  ")).toBeNull();
    expect(motivationOffer("a1", SELF, true, "For my teacher")).toBeNull();
  });

  it("offers only the changes that are not made already, with a heading that names just those", () => {
    const calm = (offer: ReturnType<typeof motivationOffer>) => {
      if (offer?.key !== "calm") throw new Error("not a calm offer");
      return offer;
    };
    const both = calm(motivationOffer("a2", SELF, true));
    const calmOnly = calm(motivationOffer("a2", { ...SELF, showStreak: false }, true));
    const hideOnly = calm(motivationOffer("a2", { ...SELF, calmEvenings: true }, true));
    expect(hideOnly).toEqual({ key: "calm", calm: false, hideStreak: true });
    expect(motivationOfferCopyKey(both)).toBe("home.motivation.calmOffer");
    expect(motivationOfferCopyKey(calmOnly)).toBe("home.motivation.calmOnly");
    expect(motivationOfferCopyKey(hideOnly)).toBe("home.motivation.hideOffer");
    // The streak is named only where its button shows, and calm evenings only where theirs does.
    expect(strings.en["home.motivation.calmOnly"]).not.toMatch(/streak/);
    expect(strings.ar["home.motivation.calmOnly"]).not.toMatch(/السلسلة/);
    expect(strings.en["home.motivation.hideOffer"]).not.toMatch(/evening/);
    expect(strings.ar["home.motivation.hideOffer"]).not.toMatch(/الأمسيات/);
  });

  it("does not offer calm evenings where they cannot take effect (web before a 1.0.22 Android app)", () => {
    expect(motivationOffer("a2", SELF, false)).toEqual({ key: "calm", calm: false, hideStreak: true });
    expect(motivationOffer("a2", { ...SELF, showStreak: false }, false)).toBeNull();
  });
});

describe("MotivationCheckCard (WIRD-14)", () => {
  let store: OutboxDatabase;

  beforeEach(async () => {
    store = await openOutboxDatabase();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(async () => {
    await store.db.getFirstAsync("SELECT 1");
    await store.close();
    jest.restoreAllMocks();
  });

  function overview(lifetime: number, doneToday = true): HabitOverview {
    const days: HabitDay[] = Array.from({ length: lifetime }, (_, i) => ({
      localDate: addDays(TODAY, -(doneToday ? lifetime - 1 - i : lifetime - i)),
      status: "done",
      fullMet: false,
    }));
    const snapshot = buildHabitSnapshot({
      days,
      today: TODAY,
      now: atLocalTime(TODAY, 15 * 60),
      makeUpCutoff: makeUpCutoffFor(addDays(TODAY, -1)),
      pause: null,
      goal: null,
    });
    return {
      ...snapshot,
      settings: { ...parseHabitSettings(new Map()), minimum: DEFAULT_WIRD_MINIMUM, rules: DEFAULT_HABIT_RULES },
      days,
      minimumProgressToday: 1,
    };
  }

  /** The card's writes go through the database owner; a read behind them lets them finish. */
  const settled = () => store.db.getFirstAsync("SELECT 1");
  /** Press a control whose handler saves, and let the save and its re-render finish. */
  async function pressAndSettle(node: Parameters<typeof fireEvent.press>[0]) {
    await act(async () => {
      fireEvent.press(node);
      await settled();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  function renderCard(value: HabitOverview, language: "en" | "ar" = "en") {
    return render(
      <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
        <MotivationCheckCard db={store.db} overview={value} language={language} s={strings[language]} />
      </DirectionProvider>,
    );
  }

  it("shows the saved reason after 'Others expect it of me', and hides it for good on request (D-53, 6.6)", async () => {
    const s = strings.en;
    await putUserSetting(store.db, "device_engagement_reason", "For my teacher");
    const view = renderCard(overview(30));
    fireEvent.press(await view.findByRole("radio", { name: s["home.motivation.a4"] }));
    fireEvent.press(view.getByText(s["home.motivation.done"]));
    await view.findByText(/Your reason: .*For my teacher/);
    await pressAndSettle(view.getByText(s["home.reason.hide"]));
    expect((await readLongTermState(store.db)).reasonEcho).toEqual({ hidden: true, shownOn: TODAY });
    expect(view.queryByText(/Your reason/)).toBeNull();
  });

  it("does not repeat the reason when Home's long-term card showed it today (one reason card a day)", async () => {
    const s = strings.en;
    await putUserSetting(store.db, "device_engagement_reason", "For my teacher");
    await putUserSetting(store.db, "device_engagement_reason_echo", JSON.stringify({ hidden: false, shownOn: TODAY }));
    const view = renderCard(overview(30));
    fireEvent.press(await view.findByRole("radio", { name: s["home.motivation.a4"] }));
    await pressAndSettle(view.getByText(s["home.motivation.done"]));
    expect(view.queryByText(/Your reason/)).toBeNull();
    expect(view.queryByText(s["home.motivation.q"])).toBeNull();
  });

  it("asks on a done day at lifetime 30, then offers calmer evenings once and stores the choice", async () => {
    const s = strings.en;
    const view = renderCard(overview(30));
    fireEvent.press(await view.findByRole("radio", { name: s["home.motivation.a2"] }));
    fireEvent.press(view.getByRole("radio", { name: `1, ${s["home.motivation.m16Low"]}` }));
    expect(view.getByText(s["home.motivation.note"])).toBeTruthy();
    fireEvent.press(view.getByText(s["home.motivation.done"]));
    await view.findByText(s["home.motivation.calmOffer"]);
    expect(view.getByText(s["home.motivation.hideStreak"])).toBeTruthy();
    expect(view.getByText(s["home.motivation.keep"])).toBeTruthy();
    await pressAndSettle(view.getByText(s["home.motivation.calmYes"]));
    expect(view.queryByText(s["home.motivation.calmOffer"])).toBeNull();
    expect((await readHabitSettings(store.db)).calmEvenings).toBe(true);
    const log = await readEngagementLog(store.db);
    expect(log.map((row) => [row.kind, row.key, row.data])).toEqual([
      ["motivation", null, { answer: "a2", automaticity: 1 }],
      ["offer", "calm", { choice: null, source: "motivation" }],
      ["offer", "calm", { choice: "accept", source: "motivation" }],
    ]);
  });

  it("keeps the offer on screen when the overview reloads after the answer", async () => {
    const s = strings.en;
    const first = overview(30);
    const view = renderCard(first);
    fireEvent.press(await view.findByRole("radio", { name: s["home.motivation.a2"] }));
    await pressAndSettle(view.getByText(s["home.motivation.done"]));
    expect(view.getByText(s["home.motivation.calmOffer"])).toBeTruthy();
    // A sync, focus or resume reload: a new overview whose settings object is new, after today's answer.
    view.rerender(
      <DirectionProvider dir="ltr">
        <MotivationCheckCard db={store.db} overview={{ ...first, settings: { ...first.settings } }} language="en" s={s} />
      </DirectionProvider>,
    );
    await act(async () => {
      await settled();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(view.getByText(s["home.motivation.calmOffer"])).toBeTruthy();
    await pressAndSettle(view.getByText(s["home.motivation.calmYes"]));
    expect((await readHabitSettings(store.db)).calmEvenings).toBe(true);
  });

  it("on web, offers only hiding the streak until a 1.0.22 Android app has run on the account", async () => {
    jest.replaceProperty(Platform, "OS", "web");
    const s = strings.en;
    const view = renderCard(overview(30));
    fireEvent.press(await view.findByRole("radio", { name: s["home.motivation.a2"] }));
    await pressAndSettle(view.getByText(s["home.motivation.done"]));
    expect(view.getByText(s["home.motivation.hideOffer"])).toBeTruthy();
    expect(view.queryByText(s["home.motivation.calmYes"])).toBeNull();
    expect(view.getByText(s["home.motivation.hideStreak"])).toBeTruthy();
    view.unmount();

    await store.db.runAsync("DELETE FROM engagement_log");
    const honoring = overview(30);
    const again = renderCard({ ...honoring, settings: { ...honoring.settings, clientMin: "1.0.22" } });
    fireEvent.press(await again.findByRole("radio", { name: s["home.motivation.a2"] }));
    await pressAndSettle(again.getByText(s["home.motivation.done"]));
    expect(again.getByText(s["home.motivation.calmOffer"])).toBeTruthy();
    expect(again.getByText(s["home.motivation.calmYes"])).toBeTruthy();
  });

  it("names only the remaining change when the streak is already hidden or calm evenings are on", async () => {
    const s = strings.en;
    const hidden = overview(30);
    const view = renderCard({ ...hidden, settings: { ...hidden.settings, showStreak: false } });
    fireEvent.press(await view.findByRole("radio", { name: s["home.motivation.a2"] }));
    await pressAndSettle(view.getByText(s["home.motivation.done"]));
    expect(view.getByText(s["home.motivation.calmOnly"])).toBeTruthy();
    expect(view.queryByText(s["home.motivation.hideStreak"])).toBeNull();
    view.unmount();

    await store.db.runAsync("DELETE FROM engagement_log");
    const calm = overview(30);
    const own = { calmEvenings: true, zaytTalks: true, zaytSounds: true };
    const again = renderCard({ ...calm, settings: { ...calm.settings, calmEvenings: true, ownChoices: own } });
    fireEvent.press(await again.findByRole("radio", { name: s["home.motivation.a2"] }));
    await pressAndSettle(again.getByText(s["home.motivation.done"]));
    expect(again.getByText(s["home.motivation.hideOffer"])).toBeTruthy();
    expect(again.queryByText(s["home.motivation.calmYes"])).toBeNull();
    again.unmount();

    // WP-23: a study day that is calm by its arm is not the person's choice, so calm is still offered.
    await store.db.runAsync("DELETE FROM engagement_log");
    const studyDay = overview(30);
    const arm = renderCard({
      ...studyDay,
      settings: { ...studyDay.settings, calmEvenings: true, ownChoices: { ...own, calmEvenings: false } },
    });
    fireEvent.press(await arm.findByRole("radio", { name: s["home.motivation.a2"] }));
    await pressAndSettle(arm.getByText(s["home.motivation.done"]));
    expect(arm.getByText(s["home.motivation.calmYes"])).toBeTruthy();
  });

  it("hides the streak number from the offer without turning on calm evenings", async () => {
    const s = strings.en;
    const view = renderCard(overview(40));
    fireEvent.press(await view.findByRole("radio", { name: s["home.motivation.a2"] }));
    fireEvent.press(view.getByText(s["home.motivation.done"]));
    fireEvent.press(await view.findByText(s["home.motivation.hideStreak"]));
    await waitFor(async () => expect((await readHabitSettings(store.db)).showStreak).toBe(false));
    expect((await readHabitSettings(store.db)).calmEvenings).toBe(false);
  });

  it("closes after an answer with no offer, and after Skip, and stays away for 90 days", async () => {
    const s = strings.en;
    const view = renderCard(overview(30));
    fireEvent.press(await view.findByRole("radio", { name: s["home.motivation.a5"] }));
    await pressAndSettle(view.getByText(s["home.motivation.done"]));
    expect(view.queryByText(s["home.motivation.q"])).toBeNull();
    view.unmount();
    const again = renderCard(overview(31));
    await waitFor(async () => expect((await readEngagementLog(store.db)).length).toBe(1));
    expect(again.queryByText(s["home.motivation.q"])).toBeNull();
  });

  it("can be skipped, and Done waits for an answer", async () => {
    const s = strings.en;
    const view = renderCard(overview(30));
    await view.findByText(s["home.motivation.q"]);
    expect(view.getByRole("button", { name: s["home.motivation.done"] }).props.accessibilityState).toMatchObject({ disabled: true });
    await pressAndSettle(view.getByText(s["home.motivation.skip"]));
    expect(view.queryByText(s["home.motivation.q"])).toBeNull();
    expect((await readEngagementLog(store.db)).map((row) => row.kind)).toEqual(["motivation_skip"]);
  });

  it("stays hidden before the wird is done, below lifetime 30 and within 90 days of the last check", async () => {
    const s = strings.en;
    expect(renderCard(overview(30, false)).queryByText(s["home.motivation.q"])).toBeNull();
    const young = renderCard(overview(29));
    await waitFor(() => expect(young.queryByText(s["home.motivation.q"])).toBeNull());
    await logEngagement(store.db, { kind: "motivation_skip", now: new Date() });
    const recent = renderCard(overview(60));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(recent.queryByText(s["home.motivation.q"])).toBeNull();
  });

  it("asks in Arabic with Arabic digits on the scale", async () => {
    const ar = strings.ar;
    const view = renderCard(overview(30), "ar");
    expect(await view.findByText(ar["home.motivation.q"])).toBeTruthy();
    expect(view.getByRole("radio", { name: ar["home.motivation.a1"] })).toBeTruthy();
    expect(view.getByText("٧")).toBeTruthy();
    expect(view.getByText(ar["home.motivation.note"])).toBeTruthy();
  });
});
