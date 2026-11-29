import * as fc from "fast-check";
import { notificationsStrings } from "@/lib/i18n/features/notifications";
import { advanceIgnoredTally, findConversions, isFired } from "@/lib/notifications/log";
import { canAskNotificationPermission } from "@/lib/notifications/permission";
import {
  chooseTemplate,
  hasTemplate,
  NOTIFICATION_TEMPLATES,
  renderNotification,
  templateById,
  type TemplateFamily,
  type TemplateUse,
  type TemplateVars,
} from "@/lib/notifications/templates";
import { isReminderData } from "@/lib/notifications/platform-types";
import { NOTIFICATION_TYPES } from "@/lib/notifications/types";
import { parseReminderPrefs, REVIEW_ANCHOR_KEY, reviewAnchorValue, typePrefKey } from "@/lib/notifications/settings";
import { isSyncableUserSetting } from "@/lib/database/user-settings";

jest.mock("@/lib/notifications/platform", () => ({
  reminderPlatform: { supportsScheduling: false },
}));

const DAY = 86_400_000;
const NOW = new Date("2026-11-12T09:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

describe("permission re-ask (8.10, ONB-03)", () => {
  it("asks first at once, then after 2, 7 and 14 days, and never after 4 prompts", () => {
    expect(canAskNotificationPermission(0, null, NOW)).toBe(true);
    expect(canAskNotificationPermission(1, daysAgo(1.9), NOW)).toBe(false);
    expect(canAskNotificationPermission(1, daysAgo(2), NOW)).toBe(true);
    expect(canAskNotificationPermission(2, daysAgo(6.9), NOW)).toBe(false);
    expect(canAskNotificationPermission(2, daysAgo(7), NOW)).toBe(true);
    expect(canAskNotificationPermission(3, daysAgo(13.9), NOW)).toBe(false);
    expect(canAskNotificationPermission(3, daysAgo(14), NOW)).toBe(true);
    expect(canAskNotificationPermission(4, daysAgo(400), NOW)).toBe(false);
  });

  it("allows at most 4 prompts however the user answers", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 30 }), { minLength: 1, maxLength: 20 }), (gaps) => {
        let count = 0;
        let last: Date | null = null;
        let now = NOW.getTime();
        for (const gap of gaps) {
          now += gap * DAY;
          if (canAskNotificationPermission(count, last, new Date(now))) {
            count += 1;
            last = new Date(now);
          }
        }
        expect(count).toBeLessThanOrEqual(4);
      }),
    );
  });
});

describe("back-off counting (8.11, NOT-09)", () => {
  let nextId = 0;
  const row = (type: string, at: Date, cancelled = false) => ({
    id: `row-${String(nextId++).padStart(3, "0")}`,
    type,
    scheduled_for: at.toISOString(),
    cancelled_at: cancelled ? at.toISOString() : null,
  });
  const tally = (rows: Parameters<typeof advanceIgnoredTally>[1], session: string | null = null) =>
    advanceIgnoredTally(null, rows, session, NOW).count;

  it("counts delivered reminders since the last session once their 2-hour window has passed", () => {
    const rows = [
      row("wird_reminder", daysAgo(3)),
      row("streak_at_risk", daysAgo(2.5)),
      row("wird_reminder", daysAgo(2)),
      row("wird_reminder", daysAgo(1)),
      row("friday_kahf", daysAgo(1)),
      row("streak_at_risk", daysAgo(0.5), true),
      row("wird_reminder", new Date(NOW.getTime() - 60 * 60 * 1000)),
    ];
    expect(tally(rows)).toBe(4);
    expect(tally(rows, daysAgo(2.2).toISOString())).toBe(2);
    expect(tally(rows, NOW.toISOString())).toBe(0);
  });

  it("counts an ignored merged al-Kahf reminder, which stands in for the morning wird reminder (3.4)", () => {
    const merged = { ...row("friday_kahf", daysAgo(2)), template_id: "notifTKahfMerged" };
    const plain = { ...row("friday_kahf", daysAgo(1)), template_id: "notifTKahf1" };
    expect(tally([merged, plain])).toBe(1);
  });

  it("never counts an ignored review reminder, so the second sitting cannot thin the main reminder (REMIND-07)", () => {
    const rows = [row("review_reminder", daysAgo(3)), row("review_reminder", daysAgo(2)), row("review_reminder", daysAgo(1))];
    expect(tally(rows)).toBe(0);
    expect(tally([...rows, row("wird_reminder", daysAgo(1.5))])).toBe(1);
  });

  it("never counts a cancelled reminder as delivered, unless the OS had already shown it", () => {
    const due = daysAgo(1).toISOString();
    expect(isFired({ scheduled_for: due, cancelled_at: null }, NOW)).toBe(true);
    expect(isFired({ scheduled_for: due, cancelled_at: due, delivered_at: null }, NOW)).toBe(false);
    expect(isFired({ scheduled_for: due, cancelled_at: due, delivered_at: due }, NOW)).toBe(true);
    expect(isFired({ scheduled_for: new Date(NOW.getTime() + 60_000).toISOString(), cancelled_at: null }, NOW)).toBe(false);
    const rows = [
      { id: "a", type: "wird_reminder", scheduled_for: due, cancelled_at: due, delivered_at: null },
      { id: "b", type: "wird_reminder", scheduled_for: daysAgo(2).toISOString(), cancelled_at: null, delivered_at: null },
    ];
    expect(tally(rows)).toBe(1);
  });

  it("treats a reminder the OS still holds after its time as late, not delivered", () => {
    const late = { id: "late", scheduled_for: daysAgo(0.2).toISOString(), cancelled_at: null, delivered_at: null };
    expect(isFired(late, NOW, new Set(["late"]))).toBe(false);
    expect(isFired(late, NOW, new Set())).toBe(true);
    expect(isFired({ ...late, delivered_at: NOW.toISOString() }, NOW, new Set(["late"]))).toBe(true);
    // The tally waits for it rather than skipping past it.
    const rows = [{ ...late, type: "wird_reminder" }, row("wird_reminder", daysAgo(0.15))];
    const waiting = advanceIgnoredTally(null, rows, null, NOW, new Set(["late"]));
    expect(waiting).toEqual({ count: 0, since: null, cursor: null });
    expect(advanceIgnoredTally(waiting, rows, null, NOW, new Set()).count).toBe(2);
  });

  it("keeps a running total, so pruning old rows never lowers it and no row counts twice", () => {
    const old = Array.from({ length: 7 }, (_, index) => row("wird_reminder", daysAgo(100 - index)));
    const first = advanceIgnoredTally(null, old, null, NOW);
    expect(first.count).toBe(7);
    expect(advanceIgnoredTally(first, old, null, NOW)).toEqual(first);
    // The seven old rows are pruned and seven new ones are ignored.
    const fresh = Array.from({ length: 7 }, (_, index) => row("wird_reminder", daysAgo(10 - index)));
    expect(advanceIgnoredTally(first, fresh, null, NOW).count).toBe(14);
    // A new session starts over.
    expect(advanceIgnoredTally(first, fresh, daysAgo(6.5).toISOString(), NOW).count).toBe(3);
  });

  it("opens the response window at a delayed delivery, and keeps later rows behind it", () => {
    const at = (time: string) => new Date(`2026-11-12T${time}:00.000Z`);
    // Scheduled for 05:20, shown at 10:00; the 06:00 reminder showed on time.
    const delayed = { id: "delayed", type: "wird_reminder", scheduled_for: at("05:20").toISOString(), cancelled_at: null, delivered_at: at("10:00").toISOString(), converted: 0 };
    const onTime = { id: "on-time", type: "wird_reminder", scheduled_for: at("06:00").toISOString(), cancelled_at: null, delivered_at: at("06:00").toISOString(), converted: 0 };
    const waiting = advanceIgnoredTally(null, [delayed, onTime], null, at("10:01"));
    expect(waiting).toEqual({ count: 0, since: null, cursor: null });
    expect(advanceIgnoredTally(waiting, [delayed, onTime], null, at("11:59")).count).toBe(0);
    expect(advanceIgnoredTally(waiting, [delayed, onTime], null, at("12:00")).count).toBe(2);
    // A session at 10:10 answers the delayed reminder; one at 12:05 is too late.
    expect(findConversions([delayed], [at("10:10").toISOString()], at("10:15"))).toEqual(["delayed"]);
    expect(findConversions([delayed], [at("12:05").toISOString()], at("12:10"))).toEqual([]);
  });

  it("marks a reminder converted when a session starts within 2 hours", () => {
    const rows = [
      { id: "a", scheduled_for: daysAgo(1).toISOString(), cancelled_at: null, converted: 0 },
      { id: "b", scheduled_for: daysAgo(2).toISOString(), cancelled_at: null, converted: 0 },
      { id: "c", scheduled_for: daysAgo(3).toISOString(), cancelled_at: null, converted: 1 },
    ];
    const sessions = [new Date(daysAgo(1).getTime() + 90 * 60 * 1000).toISOString(), new Date(daysAgo(2).getTime() + 3 * 60 * 60 * 1000).toISOString()];
    expect(findConversions(rows, sessions, NOW)).toEqual(["a"]);
  });
});

describe("templates (engagement 8.1, 8.2, NOT-12)", () => {
  const placeholders = (text: string) =>
    [...new Set([...text.matchAll(/\{\{([^}:]+)(?::\w+)?\}\}/g)].map((match) => ({ n: "days", lifetimeN: "lifetime", milestone: "milestoneDays", lifetimeMilestoneN: "lifetimeMilestone", k: "kDays" } as Record<string, string>)[match[1]] ?? match[1]))].sort();
  const PLAIN_ALWAYS = { step: "pages:1", makeUpStep: "pages:2", cutoff: "dhuhr", awake: 1 } as const;

  it("gives every deployed type a pool, in both languages, with matching values after the alias table", () => {
    for (const type of NOTIFICATION_TYPES) {
      const templates = NOTIFICATION_TEMPLATES.filter((template) => template.type === type);
      expect({ type, count: templates.length > 0 }).toEqual({ type, count: true });
      for (const template of templates) {
        const en = notificationsStrings.en[template.key];
        const ar = notificationsStrings.ar[template.key];
        expect(en.trim().length).toBeGreaterThan(0);
        expect(ar.trim().length).toBeGreaterThan(0);
        expect({ key: template.key, ar: placeholders(ar) }).toEqual({ key: template.key, ar: placeholders(en) });
      }
    }
  });

  it("keeps template ids unique and leaves out lines whose predicate the planner cannot prove", () => {
    const ids = NOTIFICATION_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const key of ["notifTWirdZ5", "notifTWirdZ10", "notifTGsP5", "notifTBackSZ5", "notifTBack7Z2", "notifTBack14Z2"]) {
      expect({ key, planned: templateById(key) !== undefined }).toEqual({ key, planned: false });
    }
  });

  it("plans stake lines only with the deadline's proof, and adult lines only for an adult (P-04, 8.0)", () => {
    for (const key of ["notifTLateZ2", "notifTLateP2", "notifTMakeUpZ5", "notifTMakeUpZ11"]) {
      expect({ key, needs: templateById(key)?.needs }).toEqual({ key, needs: expect.arrayContaining(["lossWords", "restart", "adult"]) });
    }
    for (const key of ["notifTLateZ3", "notifTMakeUpZ6"]) {
      expect({ key, needs: templateById(key)?.needs }).toEqual({ key, needs: expect.arrayContaining(["lossWords", "hold", "adult"]) });
    }
    for (const key of ["notifTMakeUpZ8", "notifTMakeUpZ13"]) {
      expect({ key, needs: templateById(key)?.needs }).toEqual({ key, needs: expect.arrayContaining(["graceStakeWords", "graceCovers"]) });
    }
    for (const template of NOTIFICATION_TEMPLATES.filter((item) => item.family === "graceStake" || item.family === "streakEvening")) {
      expect({ id: template.id, adult: template.needs.includes("adult") }).toEqual({ id: template.id, adult: true });
    }
  });

  it("never quotes religious text, and names a loss only in a line that needs the deadline's proof", () => {
    for (const language of ["en", "ar"] as const) {
      for (const template of NOTIFICATION_TEMPLATES) {
        const text = notificationsStrings[language][template.key];
        expect(text).not.toMatch(/Bukhari|Muslim \d|Abu Dawud|Tirmidhi|رواه|﴿|«|hasanat|حسنات/i);
        if (template.needs.includes("lossWords")) continue;
        expect({ id: template.id, text }).not.toEqual({ id: template.id, text: expect.stringMatching(/starts over|goes on hold|\blose\b|تبدأ من جديد|تُعلَّق|تخسر/i) });
      }
    }
  });

  it("picks among templates not used for 15 days, then the least recently used", () => {
    const at = NOW;
    const kahf = NOTIFICATION_TEMPLATES.filter((template) => template.type === "friday_kahf" && template.needs.length === 0);
    const recent: TemplateUse[] = kahf.slice(1).map((template, index) => ({ templateId: template.id, at: daysAgo(index + 1) }));
    expect(chooseTemplate({ type: "friday_kahf", at, vars: {}, history: recent, random: () => 0.99 })?.id).toBe(kahf[0].id);

    const allRecent: TemplateUse[] = kahf.map((template, index) => ({ templateId: template.id, at: daysAgo(index + 1) }));
    expect(chooseTemplate({ type: "friday_kahf", at, vars: {}, history: allRecent, random: () => 0 })?.id).toBe(kahf[kahf.length - 1].id);
  });

  it("never repeats a template within 15 days while a fresh one is eligible", () => {
    fc.assert(
      fc.property(fc.array(fc.double({ min: 0, max: 0.999999, noNaN: true }), { minLength: 1, maxLength: 30 }), (rolls) => {
        const history: TemplateUse[] = [];
        rolls.forEach((roll, index) => {
          const at = new Date(NOW.getTime() + index * DAY);
          const chosen = chooseTemplate({ type: "comeback", at, vars: PLAIN_ALWAYS, history, random: () => roll })!;
          const fresh = NOTIFICATION_TEMPLATES.filter(
            (template) =>
              template.family === "comebackShort" &&
              template.needs.every((name) => name in PLAIN_ALWAYS) &&
              !history.some((use) => use.templateId === template.id && at.getTime() - use.at.getTime() < 15 * DAY),
          );
          if (fresh.length > 0) expect(fresh.map((template) => template.id)).toContain(chosen.id);
          history.push({ templateId: chosen.id, at });
        });
      }),
    );
  });

  it("only picks lines whose values and predicates hold, and Zayt lines only with Show Zayt", () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 0.999999, noNaN: true }), fc.boolean(), (roll, zayt) => {
        const vars = { ...PLAIN_ALWAYS, ...(zayt ? { zayt: 1 } : {}) };
        const chosen = chooseTemplate({ type: "wird_reminder", at: NOW, vars, history: [], random: () => roll })!;
        expect(chosen.needs.every((name) => name in vars)).toBe(true);
        if (!zayt) expect(chosen.zayt).toBe(false);
      }),
    );
    expect(chooseTemplate({ type: "season", family: "season", at: NOW, vars: { ...PLAIN_ALWAYS, season: "ramadan" }, history: [], random: () => 0.5 })?.id).toBe(
      "notifTSeasonRamadan",
    );
    expect(
      chooseTemplate({ type: "wird_reminder", at: NOW, vars: { ...PLAIN_ALWAYS, surah: 67 }, history: [], random: () => 0, preferredId: "notifTWirdP2" })?.id,
    ).toBe("notifTWirdP2");
  });

  it("uses only grace lines on a make-up a grace day covers, and none of them on one it does not (8.2.6)", () => {
    for (let roll = 0; roll < 1; roll += 0.05) {
      const covered = chooseTemplate({ type: "makeup_window", at: NOW, vars: { ...PLAIN_ALWAYS, graceCovers: 1 }, history: [], random: () => roll })!;
      expect(notificationsStrings.en[covered.key]).toMatch(/grace day|today's first session counts for yesterday/i);
      const open = chooseTemplate({ type: "makeup_window", at: NOW, vars: PLAIN_ALWAYS, history: [], random: () => roll })!;
      expect(notificationsStrings.en[open.key]).not.toMatch(/grace/i);
    }
  });

  it("renders Arabic with Arabic digits, prayer names, surah names and the step in its case", () => {
    const surahNames = (surah: number, language: "en" | "ar") => (surah === 67 ? (language === "ar" ? "سورة الملك" : "Surah Al-Mulk") : null);
    const slot = { type: "makeup_window" as const, templateId: "notifTMakeUpZ4", vars: { days: 12, cutoff: "dhuhr", zayt: 1, streakShown: 1 } };
    expect(renderNotification(slot, "ar", surahNames)).toEqual({
      title: "قضاء وِرد الأمس",
      body: "وِرد الأمس مفتوح حتى الظهر، وبه تستمر سلسلتك التي بلغت ١٢ يومًا.",
    });
    expect(renderNotification(slot, "en", surahNames).body).toBe("Yesterday's open until Dhuhr, and your streak of 12 days rides on it.");
    expect(renderNotification({ type: "wird_reminder", templateId: "notifTWirdP2", vars: { surah: 67 } }, "en", surahNames).body).toBe(
      "Surah Al-Mulk is first in today's review.",
    );
    const bedtime = { type: "late_reminder" as const, templateId: "notifTLateP1", vars: { step: "pages:1", makeUpStep: "pages:2", cutoff: "12:30" } };
    expect(renderNotification(bedtime, "ar", surahNames).body).toBe("إن لم يتمّ وِرد اليوم: صفحة واحدة قبل النوم، أو صفحتان غدًا قبل ١٢:٣٠ م.");
    const grace = { type: "streak_at_risk" as const, templateId: "notifTGainP1", vars: { step: "minutes:5", nextDays: 13, days: 12, streakShown: 1 } };
    expect(renderNotification(grace, "ar", surahNames)).toEqual({
      title: "سلسلتك: ١٢ يومًا",
      body: "يكفي ٥ دقائق الليلة لتبلغ سلسلتك ١٣ يومًا.",
    });
    expect(renderNotification({ ...grace, vars: { ...grace.vars, streakShown: undefined as unknown as number } }, "en", surahNames).title).toBe(
      "Tonight's wird",
    );
  });

  it("keeps a line for every family under every combination of the values the planner may leave out (8.0 `*`)", () => {
    // Values a slot may lack: Show streak, Show Zayt, a surah, a prayer anchor, a plan, before W, and so on.
    const optional = ["streakShown", "days", "nextDays", "surah", "prayer", "lifetime", "hasPlan", "awake", "zayt", "am", "pm", "graceCovers", "reviewLeft"] as const;
    // What the planner always sets for a family: the step, and each family's own facts.
    const always: Readonly<Record<TemplateFamily, TemplateVars>> = {
      wird: {}, start: {}, gain: {}, later: {}, comebackShort: {}, comeback7: {}, comeback14: {}, comeback30: {}, kahf: {}, review: {},
      kahfMerged: {}, calm: {},
      // The LS-1 stop note says the plan is ready; without a plan the planner stops without a note.
      quiet: { hasPlan: 1 },
      // Each evening kind's own values: the first-week day, the grace balance and tomorrow's cutoff,
      // the adult profile the stake kinds need, and a milestone's distance and target. A kind with no
      // line for a date falls back to gain in the planner, but each has its own `*` line here.
      firstWeekEvening: { dayOrd: 4 },
      graceStake: { g: 1, cutoff: "dhuhr", adult: 1, graceStakeWords: 1 },
      streakEvening: { cutoff: "dhuhr", adult: 1 },
      milestone: { kDays: 2, lifetimeMilestone: 100 },
      earnBackDay: { path: "path.full2", dayOrd: 2 },
      // Only an adult gets the bedtime reminder (2.1).
      bedtime: { cutoff: "dhuhr", adult: 1 },
      makeUp: { cutoff: "dhuhr" },
      earnBack: { path: "path.either3" },
      season: { season: "ramadan" },
      // 2.6: the first-week morning names the next wird day, the returning morning the day back,
      // and the month evening the ring's need, count and target.
      firstWeekMorning: { dayOrd: 4 },
      returning: { dayOrd: 3 },
      monthEvening: { needDays: 3, count: 5, target: 8 },
      // The planner sends the grace note only when one of its lines holds; the `*` line needs "yesterday".
      graceUsed: { g: 1, graceYesterday: 1 },
    };
    const missing: string[] = [];
    for (const [family, own] of Object.entries(always) as [TemplateFamily, TemplateVars][]) {
      const type = NOTIFICATION_TEMPLATES.find((template) => template.family === family)!.type;
      for (let mask = 0; mask < 1 << optional.length; mask += 1) {
        const vars: Record<string, string | number> = { step: "pages:1", makeUpStep: "pages:2", ...own };
        optional.forEach((name, bit) => {
          if (mask & (1 << bit)) vars[name] = name === "surah" ? 67 : name === "prayer" ? "fajr" : 1;
        });
        if (!hasTemplate(type, family, vars)) {
          missing.push(`${family} {${Object.keys(vars).join(",")}}`);
          break;
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("falls back to an always-true line of the family for a template an older plan stored", () => {
    const old = renderNotification({ type: "wird_reminder", templateId: "wird_reminder.4", vars: { step: "pages:1" } }, "en", () => null);
    expect(old.title).toBe("Today's wird");
    expect(old.body.length).toBeGreaterThan(0);
    expect(old.body).not.toContain("{{");
  });
});

describe("reminder settings keys (7.6)", () => {
  it("syncs notif_pref_ keys and keeps location, prompts and back-off on the device", () => {
    expect(isSyncableUserSetting(typePrefKey("wird_reminder"))).toBe(true);
    expect(isSyncableUserSetting("notif_pref_anchor")).toBe(true);
    for (const key of ["notif_prayer_location", "notif_optin_prompts", "notif_backoff", "notif_remind_later", "notif_group_pending"]) {
      expect(isSyncableUserSetting(key)).toBe(false);
    }
  });

  it("parses preferences with spec defaults and ignores invalid values", () => {
    const prefs = parseReminderPrefs(
      new Map([
        ["notif_pref_late_reminder", "on"],
        ["notif_pref_wird_reminder", "off"],
        ["notif_pref_anchor", JSON.stringify({ kind: "prayer", prayer: "isha", offsetMinutes: 500 })],
        ["notif_pref_ramadan_anchor", "before_suhoor"],
      ]),
    );
    expect(prefs.types.late_reminder).toBe(true);
    expect(prefs.types.wird_reminder).toBe(false);
    expect(prefs.types.streak_at_risk).toBe(true);
    expect(prefs.types.friday_kahf).toBe(false);
    expect(prefs.anchor).toEqual({ kind: "prayer", prayer: "fajr", offsetMinutes: 20 });
    expect(prefs.ramadanAnchor).toBe("before_suhoor");
    expect(prefs.enabled).toBe(true);
  });

  it("keeps the second sitting in its own synced key, off unless a valid time is saved (REMIND-07)", () => {
    const maghrib = { kind: "prayer", prayer: "maghrib", offsetMinutes: 20 } as const;
    expect(isSyncableUserSetting(REVIEW_ANCHOR_KEY)).toBe(true);
    expect(parseReminderPrefs(new Map()).reviewAnchor).toBeNull();
    expect(parseReminderPrefs(new Map([[REVIEW_ANCHOR_KEY, "off"]])).reviewAnchor).toBeNull();
    expect(parseReminderPrefs(new Map([[REVIEW_ANCHOR_KEY, "{broken"]])).reviewAnchor).toBeNull();
    expect(parseReminderPrefs(new Map([[REVIEW_ANCHOR_KEY, reviewAnchorValue(maghrib)]])).reviewAnchor).toEqual(maghrib);
    expect(reviewAnchorValue(null)).toBe("off");
    // The pref is the only switch: a stray per-type value is never read, and no type key exists for it.
    const prefs = parseReminderPrefs(new Map([["notif_pref_review_reminder", "off"], [REVIEW_ANCHOR_KEY, reviewAnchorValue(maghrib)]]));
    expect(prefs.reviewAnchor).toEqual(maghrib);
    expect(Object.keys(prefs.types)).not.toContain("review_reminder");
  });

  it("accepts a tap on a review reminder as Hafiz reminder data", () => {
    const data = { source: "hafiz-reminder", logId: "l", type: "review_reminder", localDate: "2026-11-12", route: "wird", at: 0, contentKey: "k" };
    expect(isReminderData(data)).toBe(true);
    expect(isReminderData({ ...data, type: "unknown_type" })).toBe(false);
  });
});

/**
 * WP-09: the line rules behind the CP3 section 5 notification states (spec 2.9.3, 2.9.5, 3.17,
 * 3.18, 8.2.15): which lines a slot may draw from in each state.
 */
describe("lines by CP3 state (WP-09)", () => {
  const AT = new Date("2026-11-12T18:00:00.000Z");
  const base = { step: "pages:1", makeUpStep: "pages:2", cutoff: "dhuhr", awake: 1, zayt: 1 } as const;
  const pool = (type: (typeof NOTIFICATION_TYPES)[number], family: TemplateFamily, vars: TemplateVars) =>
    NOTIFICATION_TEMPLATES.filter((template) => template.family === family).filter((template) =>
      Array.from({ length: 40 }, (_, roll) =>
        chooseTemplate({ type, family, at: AT, vars, history: [], random: () => roll / 40 })?.id,
      ).includes(template.id),
    );

  it("multi-device: the evening, bedtime, make-up and earn-back families draw only cond lines (2.9.3)", () => {
    const rows: readonly [(typeof NOTIFICATION_TYPES)[number], TemplateFamily, TemplateVars][] = [
      ["streak_at_risk", "gain", { days: 12, streakShown: 1, nextDays: 13 }],
      ["streak_at_risk", "graceStake", { g: 1, adult: 1, graceStakeWords: 1 }],
      ["streak_at_risk", "streakEvening", { days: 12, streakShown: 1, adult: 1 }],
      ["streak_at_risk", "firstWeekEvening", { dayOrd: 4 }],
      ["streak_at_risk", "monthEvening", { needDays: 3, count: 5, target: 8 }],
      ["makeup_window", "makeUp", {}],
      ["earnback_open", "earnBack", { path: "path.either3" }],
    ];
    for (const [type, family, own] of rows) {
      const chosen = pool(type, family, { ...base, ...own, multiDevice: 1 });
      expect([family, chosen.length > 0]).toEqual([family, true]);
      expect([family, chosen.every((template) => template.cond)]).toEqual([family, true]);
    }
    // One device alone draws from the whole family.
    expect(pool("streak_at_risk", "gain", { ...base, days: 12, streakShown: 1, nextDays: 13 }).some((template) => !template.cond)).toBe(true);
  });

  it("a child: no stake family line, no bedtime and no adult line is eligible (2.9.5)", () => {
    for (const family of ["graceStake", "streakEvening", "bedtime"] as const) {
      const type = family === "bedtime" ? "late_reminder" : "streak_at_risk";
      expect([family, hasTemplate(type, family, { ...base, g: 1, days: 12, streakShown: 1, graceStakeWords: 1 })]).toEqual([family, false]);
    }
    for (const family of ["firstWeekEvening", "calm", "comeback7", "returning"] as const) {
      const type = NOTIFICATION_TEMPLATES.find((template) => template.family === family)!.type;
      const chosen = pool(type, family, { ...base, dayOrd: 4 });
      expect([family, chosen.length > 0, chosen.some((template) => template.needs.includes("adult"))]).toEqual([family, true, false]);
    }
  });

  it("a season line names only its own season (8.2.15)", () => {
    expect(pool("season", "season", { ...base, season: "ramadan" }).map((template) => template.id)).toEqual(["notifTSeasonRamadan"]);
    expect(pool("season", "season", { ...base, season: "muharram" }).map((template) => template.id)).toEqual(["notifTSeasonMuharram"]);
    expect(hasTemplate("season", "season", base)).toBe(false);
  });

  it("a month evening line that prints the ring needs its need, count and target (8.2.4)", () => {
    expect(pool("streak_at_risk", "monthEvening", base).map((template) => template.id)).toEqual(["notifTMonthZ4"]);
    expect(hasTemplate("streak_at_risk", "monthEvening", { ...base, needDays: 2, count: 20, target: 22 })).toBe(true);
  });

  it("a cheer keeps the slot's clause, and the body falls back to the slot's line without a name (3.17)", () => {
    const slot = { type: "streak_at_risk" as const, templateId: "notifTGsP1", vars: { step: "pages:1", g: 1 } };
    const cheered = renderNotification({ ...slot, cheer: { kind: "cheer", buddy: "Ahmad", clause: "clause.grace" } }, "en", () => null);
    expect(cheered).toEqual({ title: "Your grace day", body: "A cheer from ⁨Ahmad⁩. Do 1 page tonight to keep your grace day." });
    const nameless = renderNotification({ ...slot, cheer: { kind: "cheer", buddy: " ", clause: "clause.grace" } }, "en", () => null);
    expect(nameless.body).toBe(renderNotification(slot, "en", () => null).body);
    const together = renderNotification({ ...slot, cheer: { kind: "together", buddy: "Ahmad", clause: "clause.grace" } }, "ar", () => null);
    expect(together.body).toBe("من ⁨Ahmad⁩: «يومي احتُسب، فماذا عن يومك؟» يكفي صفحة واحدة الليلة ليبقى يوم السماح.");
  });

  it("carries the patch's fields through the reminder data check (3.1, 3.18)", () => {
    const data = { source: "hafiz-reminder", logId: "n1", type: "makeup_window", localDate: "2026-11-12", route: "wird", at: 1, contentKey: "k" };
    expect(isReminderData({ ...data, gate: "wird:2026-11-12", largeIcon: "zayt_n_warm", sensitive: true, publicTitle: "Hafiz: today's wird" })).toBe(true);
    expect(isReminderData({ ...data, type: "season" })).toBe(true);
  });
});
