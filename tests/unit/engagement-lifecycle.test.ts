/**
 * Engagement lifecycle fixtures and honesty suite (engagement spec v4, 10.1).
 * Checks every fixture in tests/fixtures/engagement/*.json against spec rules and known-defects.json.
 * Regenerate ledger after fixing defects:
 *   ENGAGEMENT_LEDGER=write npm run test:unit -- --runTestsByPath tests/unit/engagement-lifecycle.test.ts
 */
import fs from "node:fs";
import { getAchievementDefinition } from "@/lib/achievements/catalog";
import { celebrationTier } from "@/lib/achievements/celebration";
import { addDays, diffDays, weekdayOf, type LocalDate } from "@/lib/habit/dates";
import { graceBalance } from "@/lib/habit/grace";
import { DEFAULT_HABIT_RULES, planOldRulesThrough, type HabitRules } from "@/lib/habit/rules-date";
import { recapFiguresOf, recapLines, recapShareParts, seasonOnDate } from "@/lib/engagement/long-term";
import { planSettlement } from "@/lib/habit/settle";
import { toDayMap } from "@/lib/habit/streak";
import type { HabitDay } from "@/lib/habit/types";
import { formatNumber } from "@/lib/i18n/count";
import { makeUpCutoff } from "@/lib/notifications/day-times";
import { adjustedHijriDateOf, hijriDateOf, ramadanOfferKey } from "@/lib/notifications/ramadan";
import { engagementClockOf, isSetAsideToday, planNotifications, type DeliveredReminder } from "@/lib/notifications/planner";
import { replayHabit } from "@/lib/notifications/habit-projection";
import { engagementTimes } from "@/lib/engagement/clock";
import { realDeadline, stakeLine } from "@/lib/engagement/deadline";
import { countFullWeeks, deriveFacts, isFullWeek } from "@/lib/engagement/facts";
import { monthGoalForSettings } from "@/lib/engagement/month";
import { effectiveMonthCalendar, parseHabitSettings, readHabitSettings, settleMonthCalendar, studyNarrowedToday } from "@/lib/habit/settings";
import { openOutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { writeUserSetting } from "@/lib/database/user-settings";
import { describeStep, forecastStep, formatStep, fullMinimum, makeUpStep } from "@/lib/engagement/step";
import { DAILY_SESSION_HREF, type StudyStep } from "@/lib/study/resolve";
import { WIRD_TYPES } from "@/lib/notifications/types";
import {
  buildCase, fixtureSleepMinutes, FUTURE_INPUTS, hasKindInput, hhmmOf, KNOWN_DEFECTS_FILE, LANGUAGES,
  loadFixtures, minutesOf, PLACES, poseFamily, renderSlot, WORK_PACKAGES, widgetTexts, wp03HabitInputs,
  type Case, type Fixture, type Language,
} from "@/tests/jest/engagement-lifecycle";
import { BANNED_AR, BANNED_EN, lintCopy, type LintLine } from "@/lib/engagement/copy-lint";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
import { decodeStep, renderNotification, templateById } from "@/lib/notifications/templates";
import { earnBackPath } from "@/lib/engagement/earn-back-path";
import { strings } from "@/lib/i18n/strings";
import { serializeWidgetTimeline } from "@/lib/widget/schema";
import { selectWidgetEntry } from "@/lib/widget/timeline";
import { WIDGET_MAX_DAY_ENTRIES, WIDGET_POSES, WIDGET_SCENES, type WidgetEntry } from "@/lib/widget/types";
import { elsewhereBackShows, welcomeBackFacts, welcomeBackModel, welcomeBackPlacement, type WelcomeBackModel } from "@/lib/engagement/welcome-back";
import { homeZaytHolder, widgetZaytMood } from "@/lib/zayt/presentation";
import { homeNextChange } from "@/lib/engagement/home-load";
import { buddiesKeptToday, cheerChoices, cheersToday, linkDayRows, linkOffers, linksFor, type LinkView } from "@/lib/engagement/links";
import type { Weekday } from "@/lib/habit/rest-days";

const MINUTE = 60_000;
const plain = (text: string) => text.replace(/[ً-ٰٟـ]/g, "");
const BANNED: readonly RegExp[] = [...BANNED_EN, ...BANNED_AR, /\bdon't break\b/i, /\bneeds you\b/i, /فرصة\s*(ال)?أخيرة|وردان|وردين|يشتاق|تحتاجك/];
const COUNTDOWN: readonly RegExp[] = [
  /\b(\d+|one|two|an?)\s*(hours?|minutes?)\s+(left|to go|remaining)\b/i, /\bunder\s+\d+\s*hours?\b/i,
  /\blast hour\b/i, /الساعة الأخيرة|ساعتين|بقي أقل من|ساعات? متبقية|دقائق متبقية/,
];
const LOSS: readonly RegExp[] = [
  /\blose\b|\blosing\b/i, /\bat stake\b/i, /\bbreak (your|the|it)\b/i, /\bstarts? over\b/i,
  /\b(goes|go) on hold\b/i, /\brestarts?\b/i, /\bsave your\b/i, /تخسر|على المحك|تقطع|تنقطع|تبدأ من جديد|من الصفر|تعلق|أنقذ/,
];
const GRACE_STAKE: readonly RegExp[] = [/\b(keeps?|spend|spends|use|uses) your grace day\b/i, /\bgrace day stays\b/i, /يبقى يوم السماح/];
const TODAY_WORD: readonly RegExp[] = [/\btoday('s)?\b/i, /اليوم/];
const matches = (patterns: readonly RegExp[], text: string) => patterns.find((p) => p.test(plain(text))) ?? null;
const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const namedTimes = (text: string) =>
  [...text.replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d))).matchAll(/(\d{1,2})[:：](\d{2})/g)].map(
    (m) => ((Number(m[1]) % 12) * 60 + Number(m[2])) % 720,
  );

type Surface = "widget" | "notification" | "home";
type Rule = Readonly<{ id: string; wp: string; spec: string; check: (c: Case) => string[] }>;
type Text = Readonly<{ surface: Surface; at: Date; language: Language; text: string }>;
const SURFACE_WP = { widget: "WP-04", notification: "WP-10", home: "WP-06" } as const;
const SURFACES: readonly Surface[] = ["widget", "notification", "home"];

function todayTexts(c: Case, surface: Surface): Text[] {
  const texts: Text[] = [];
  if (surface === "widget") {
    for (const language of LANGUAGES) {
      for (const entry of c.widgetToday[language]) {
        const at = new Date(Math.max(entry.startsAt, c.now.getTime()));
        for (const text of widgetTexts(entry)) texts.push({ surface, at, language, text });
      }
    }
  } else if (surface === "notification") {
    for (const { slot, text } of c.todaySlots) for (const language of LANGUAGES) texts.push({ surface, at: slot.at, language, text: text[language] });
  } else {
    for (const at of c.homeInstants) {
      const model = c.home(at);
      for (const language of LANGUAGES) texts.push({ surface, at, language, text: model.message[language] });
    }
  }
  return texts;
}

const atUserAnchorInNight = (c: Case, slot: Case["slots"][number]["slot"]) => slot.at.getTime() === c.times(slot.localDate).anchorAt.getTime();
const describeText = (c: Case, text: Text) => `${text.surface} ${text.language} ${hhmmOf(c.clock, text.at)} "${text.text}"`;
const perSurface = (id: string, spec: string, fn: (surface: Surface) => { wp?: string; check: (c: Case) => string[] }): Rule[] =>
  SURFACES.map((surface) => {
    const { wp, check } = fn(surface);
    return { id: `${id}.${surface}`, wp: wp ?? SURFACE_WP[surface], spec, check };
  });

const RULES: readonly Rule[] = [
  ...perSurface("P-03.banned", "P-03, 8.0 banned list: no guilt, loss of affection, last chance or double wird", (surface) => ({
    check: (c) => todayTexts(c, surface).flatMap((t) => { const h = matches(BANNED, t.text); return h ? [`${describeText(c, t)} matches ${h}`] : []; }),
  })),
  ...perSurface("P-06.countdown", "P-06: deadlines are clock words, never a countdown of hours or minutes", (surface) => ({
    check: (c) => [
      ...todayTexts(c, surface).flatMap((t) => { const h = matches(COUNTDOWN, t.text); return h ? [`${describeText(c, t)} matches ${h}`] : []; }),
      ...(surface === "notification" ? c.slots.filter(({ slot }) => "hours" in slot.vars).map(({ slot }) => `${slot.type} ${slot.localDate} carries {{hours}}`) : []),
    ],
  })),
  ...perSurface("P-06.clock-words", "P-06: the only times named are the make-up cutoff C, today's or tomorrow's", (surface) => ({
    check: (c) => {
      const mins = (at: Date) => (surface === "home" ? at.getHours() * 60 + at.getMinutes() : c.clock.minutesOf(at)) % 720;
      const allowed = new Set([c.oracle.cutoffToday, c.oracle.cutoffTomorrow].map(mins));
      return todayTexts(c, surface).flatMap((t) => namedTimes(t.text).filter((m) => !allowed.has(m)).map(() => `${describeText(c, t)} names a time that is not a cutoff`));
    },
  })),
  ...perSurface("P-04.loss", "P-04: the streak ending is named only when streakAtStake, in last or from C - 90 min; never for a child, in LS-2 or with the streak hidden", (surface) => ({
    wp: surface === "notification" ? "WP-09" : SURFACE_WP[surface],
    check: (c) => todayTexts(c, surface).flatMap((t) => {
      const h = matches(LOSS, t.text);
      if (!h || c.oracle.lossAllowed(t.at)) return [];
      const v = c.oracle.stakeAt(t.at);
      return [`${describeText(c, t)} names a loss (${h}) with target ${v.target} and stake ${v.stake}`];
    }),
  })),
  ...perSurface("P-04.grace-stake", "P-04: a grace day is named as the stake only when graceAtStake and graceStakeReal, from V on a graceStake evening or in make-up", (surface) => ({
    check: (c) => todayTexts(c, surface).flatMap((t) => {
      if (!matches(GRACE_STAKE, t.text) || c.oracle.deadlineAt(t.at).graceStakeWords) return [];
      const v = c.oracle.stakeAt(t.at);
      return [`${describeText(c, t)} names the grace stake with target ${v.target} and stake ${v.stake}`];
    }),
  })),
  {
    id: "5.3.distress-pose.widget", wp: "WP-04",
    spec: "Only an adult with a visible streak that would break or go on hold sees the deadline faces",
    check: (c) => c.widgetToday.en.filter((e) => {
      const family = poseFamily(e.pose);
      if (family !== "deadline") return family === "distress";
      const at = new Date(Math.max(e.startsAt, c.now.getTime()));
      const { afterDeadline } = c.oracle.specStakeAt(at);
      return c.fixture.profile === "child" || !c.fixture.showStreak || (afterDeadline !== "restart" && afterDeadline !== "hold");
    })
      .map((e) => `widget ${hhmmOf(c.clock, new Date(Math.max(e.startsAt, c.now.getTime())))} pose ${e.pose}`),
  },
  {
    id: "2.5.escalation.widget", wp: "WP-04",
    spec: "2.5: with no stake nothing escalates past steady; eager only on stake evening kinds from min(V, R_day - 2 h); nothing after R_day",
    check: (c) => c.widgetToday.en.flatMap((e) => {
      const at = new Date(Math.max(e.startsAt, c.now.getTime()));
      const esc = e.level === "eager" || e.level === "last" || ["eager", "distress"].includes(poseFamily(e.pose) ?? "");
      if (!esc || c.oracle.escalationAllowed(at)) return [];
      return [`widget ${hhmmOf(c.clock, at)} level ${e.level} pose ${e.pose} with stake ${c.oracle.stakeAt(at).stake}, kind ${c.oracle.eveningKind}`];
    }),
  },
  {
    id: "D-48.mood-from-V.widget", wp: "WP-04",
    spec: "2.9.1, D-48: from V the widget is eager on stake evening kinds and warm on every other kind",
    check: (c) => {
      if (c.oracle.eveningKind === null || c.oracle.V === null) return [];
      const from = Math.max(c.oracle.V.getTime(), c.now.getTime());
      const instants = [from, ...c.widgetToday.en.map((e) => e.startsAt).filter((at) => at > from && at < c.oracle.Rday.getTime())];
      const stakeKind = c.oracle.eveningKind === "streakStake" || c.oracle.eveningKind === "graceStake";
      return instants.flatMap((ms) => {
        const at = new Date(ms);
        if (ms >= c.oracle.Rday.getTime() || c.oracle.stakeAt(at).target !== "today") return [];
        const fam = poseFamily(c.widgetAt("en", at)?.pose ?? null);
        if (fam === "deadline") {
          const entry = c.widgetAt("en", at)!;
          return (widgetTone(entry) === "eager") === stakeKind ? [] : ["widget deadline tone differs from evening"];
        }
        return (stakeKind ? fam === "eager" : fam === "warm" || fam === "calm") ? [] : [`widget ${hhmmOf(c.clock, at)} mood ${fam} on a ${c.oracle.eveningKind} evening`];
      });
    },
  },
  {
    id: "2.3.evening-at-V.notification", wp: "WP-09",
    spec: "2.3, 2.5.1: an open evening gets its evening cue at V",
    check: (c) => {
      const { V, eveningKind } = c.oracle;
      if (eveningKind === null || V === null || c.now.getTime() >= V.getTime() || c.fixture.backoff || !c.prefs.types.streak_at_risk || c.fixture.future.elsewhere) return [];
      if (c.todaySlots.some(({ slot }) => Math.abs(slot.at.getTime() - V.getTime()) <= MINUTE)) return [];
      const evening = c.todaySlots.find(({ slot }) => slot.type === "streak_at_risk");
      return [`no cue at V ${hhmmOf(c.clock, V)} on a ${eveningKind} evening; the evening slot is ${evening ? hhmmOf(c.clock, evening.slot.at) : "missing"}`];
    },
  },
  {
    id: "2.3.bedtime.notification", wp: "WP-09",
    spec: "2.3, 2.5: the opt-in bedtime reminder fires at L = R_day - 30 min, only when the streak itself is at stake, never for a child",
    check: (c) => c.todaySlots.filter(({ slot }) => slot.type === "late_reminder").flatMap(({ slot }) => {
      const L = c.oracle.Rday.getTime() - 30 * MINUTE;
      const problems: string[] = [];
      if (slot.at.getTime() !== L) problems.push(`bedtime at ${hhmmOf(c.clock, slot.at)}, L is ${hhmmOf(c.clock, new Date(L))}`);
      if (!c.oracle.bedtimeAllowed(new Date(L))) problems.push(`bedtime planned with stake ${c.oracle.stakeAt(slot.at).stake}${c.oracle.child ? " for a child" : ""}`);
      return problems;
    }),
  },
  {
    id: "2.3.quiet-night.notification", wp: "WP-09",
    spec: "3.6, P-09: nothing is sent in the quiet night from R_day to the next W, except at an anchor the user set inside it",
    check: (c) => c.slots
      .filter(({ slot }) => slot.at.getTime() >= c.oracle.Rday.getTime() && slot.at.getTime() < c.oracle.W.getTime() && !atUserAnchorInNight(c, slot))
      .map(({ slot }) => `${slot.type} at ${slot.localDate} ${hhmmOf(c.clock, slot.at)} falls in the quiet night`),
  },
  {
    id: "2.3.no-today-at-night", wp: "WP-04",
    spec: '2.3: when R is after midnight the night belongs to yesterday, so no line names "today" between E and W',
    check: (c) => {
      if (c.oracle.R.getTime() <= c.oracle.E.getTime()) return [];
      const [from, to] = [c.oracle.E.getTime(), c.oracle.W.getTime()];
      const problems: string[] = [];
      for (const language of LANGUAGES) {
        const entries = c.widget[language].entries;
        entries.forEach((e, i) => {
          const end = entries[i + 1]?.startsAt ?? c.widget[language].expiresAt;
          if (end <= from || e.startsAt >= to) return;
          for (const t of widgetTexts(e)) if (matches(TODAY_WORD, t)) problems.push(`widget ${language} ${hhmmOf(c.clock, new Date(Math.max(e.startsAt, from)))} "${t}"`);
        });
      }
      for (const { slot, text } of c.slots) {
        if (slot.at.getTime() < from || slot.at.getTime() >= to || atUserAnchorInNight(c, slot)) continue;
        for (const language of LANGUAGES) if (matches(TODAY_WORD, text[language])) problems.push(`notification ${language} "${text[language]}"`);
      }
      return problems;
    },
  },
  {
    id: "P-05.count.widget", wp: "WP-04",
    spec: "P-05, 2.9.1: the widget shows the same streak or lifetime wird days as Home at that minute",
    check: (c) => c.widgetToday.en.flatMap((e) => {
      const at = new Date(Math.max(e.startsAt, c.now.getTime()));
      const home = c.fixture.showStreak ? c.home(at).snapshot.streak.length : c.homeCard(at, "en").view.facts.lifetime;
      return e.count === formatNumber(home, "en") ? [] : [`widget ${hhmmOf(c.clock, at)} count ${e.count}, Home ${home}`];
    }),
  },
  {
    id: "P-05.count.notification", wp: "WP-09",
    spec: "P-05: a count in a notification is the projected streak at its instant",
    check: (c) => c.slots.flatMap(({ slot }) => {
      if (slot.vars.n === undefined) return [];
      const snap = c.project(slot.localDate, slot.at).snapshot;
      const expected = snap.headline.kind === "earn_back" ? snap.headline.earnBack.brokenLength : snap.streak.length;
      return Number(slot.vars.n) === expected ? [] : [`${slot.type} ${slot.localDate} n=${slot.vars.n}, projected ${expected}`];
    }),
  },
  {
    id: "2.9.2.done-day-silent", wp: "WP-13",
    spec: "2.9.2, P-08: once today's wird is done no wird notification for today remains",
    check: (c) => c.todaySlots
      .filter(({ slot }) => WIRD_TYPES.has(slot.type) && slot.type !== "makeup_window" && c.project(slot.localDate, slot.at).snapshot.streak.todayStatus !== null)
      .map(({ slot }) => `${slot.type} at ${hhmmOf(c.clock, slot.at)} on a covered day`),
  },
  {
    id: "2.9.1.replan-identical", wp: "WP-10",
    spec: "2.9.1, D-10: two consecutive replans produce identical text on every surface",
    check: (c) => {
      const preferred = new Map(c.plan.slots.map((s) => [`${s.type}|${s.localDate}`, s.templateId]));
      const again = planNotifications({ ...c.planner, random: () => 0.999, preferredTemplates: preferred });
      const fmt = (s: { localDate: LocalDate; at: Date }, t: Record<Language, string>) => `${s.localDate} ${s.at.getTime()} ${t.en} | ${t.ar}`;
      const first = c.slots.map(({ slot, text }) => fmt(slot, text));
      const second = again.slots.map((s) => fmt(s, renderSlot(s)));
      return first.length === second.length && first.every((l, i) => l === second[i]) ? [] : ["the notification plan changed on replan"];
    },
  },
  {
    id: "2.9.1.home-one-line", wp: "WP-06",
    spec: "2.9.1, 8.3: Home opens in one day state and deadline phase show one line",
    check: (c) => {
      const byKind = new Map<string, string>();
      const problems: string[] = [];
      for (const at of c.homeInstants) {
        const model = c.home(at);
        const { view } = model.card.en;
        const key = [
          model.snapshot.headline.kind, model.snapshot.streak.length, view.dayState, view.deadline.phase,
          view.deadline.escalation, view.deadline.lossWords, view.deadline.graceStakeWords, view.evening,
          at.getTime() >= view.deadline.eagerStartsAt.getTime(),
        ].join("|");
        const line = `${model.message.en} | ${model.message.ar}`;
        const seen = byKind.get(key);
        if (seen !== undefined && seen !== line) problems.push(`Home ${hhmmOf(c.clock, at)} "${line}" after "${seen}"`);
        byKind.set(key, line);
      }
      return problems;
    },
  },
  {
    id: "2.9.session.commitment-honest", wp: "WP-08",
    spec: '2.9, STR-20: session end never says "back tomorrow" while today\'s wird is still open',
    check: (c) => {
      if (!c.session || !c.session.todayOpenAfter) return [];
      const problems: string[] = [];
      if (c.session.commitment) problems.push("the commitment line shows while today is open");
      for (const language of LANGUAGES) {
        const intention = c.session.model[language].intention;
        if (intention && intention.forDate !== c.today) problems.push(`the ${language} intention is for tomorrow while today is open`);
        if (intention?.title) problems.push(`the ${language} intention is titled ${intention.title.text}`);
      }
      return problems;
    },
  },
  {
    id: "d55.session.one-offer", wp: "WP-08",
    spec: "D-55: the session end shows at most one offer, and none on a milestone day but the first week's own",
    check: (c) => {
      if (!c.session) return [];
      const problems: string[] = [];
      for (const language of LANGUAGES) {
        const m = c.session.model[language];
        const shown = [m.intention, m.goal, m.listener, m.permission, m.calendar].filter(Boolean).length;
        if (shown > 1) problems.push(`${language}: ${shown} offers on one screen`);
        if (m.offer === null && shown > 0) problems.push(`${language}: an offer card with no offer`);
      }
      return problems;
    },
  },
];

type SimDay = Readonly<{ date: LocalDate; slots: readonly { type: string; templateId: string; text: string; at: Date }[] }>;
function simulate(fixture: Fixture): SimDay[] {
  const sim = fixture.simulate!;
  const base = buildCase(fixture);
  const days: HabitDay[] = [...base.days];
  const delivered: DeliveredReminder[] = [];
  const out: SimDay[] = [];
  for (let offset = 0; offset < sim.days; offset += 1) {
    const date = addDays(fixture.today, offset);
    const doneAt = base.clock.at(date, minutesOf(sim.doneAt));
    const plan = planNotifications({
      ...base.planner, now: base.clock.at(date, 3 * 60), habit: { days, pause: null },
      delivered, horizonDays: 1, showZayt: true, random: undefined, salt: fixture.id,
    });
    const shown = plan.slots.filter((s) => s.localDate === date && s.at.getTime() < doneAt.getTime());
    for (const s of shown) delivered.push({ type: s.type, templateId: s.templateId, localDate: s.localDate, at: s.at });
    out.push({ date, slots: shown.map((s) => ({ type: s.type, templateId: s.templateId, text: renderSlot(s).en, at: s.at })) });
    days.push({ localDate: date, status: "done", fullMet: false });
  }
  return out;
}

const SIM_RULES: readonly Readonly<{ id: string; wp: string; spec: string; applies: (f: Fixture) => boolean; check: (f: Fixture, days: SimDay[]) => string[] }>[] = [
  {
    id: "3.5.sim.evening-every-open-evening", wp: "WP-09",
    spec: "3.5, D-09: no weekly cap; an evening sitter gets the evening cue on every open evening",
    applies: (f) => minutesOf(f.simulate!.doneAt) >= 18 * 60,
    check: (_f, days) => days.filter((d) => !d.slots.some((s) => s.type === "streak_at_risk")).map((d) => `${d.date} had no evening cue`),
  },
  {
    id: "3.9.sim.line-variety", wp: "WP-10",
    spec: "3.9, 8.0: in month 2 no line repeats within 10 days on one surface, and none shows more than 3 times in 30 days",
    applies: (f) => f.simulate!.days >= 60,
    check: (_f, days) => {
      const problems: string[] = [];
      const uses = new Map<string, LocalDate[]>();
      for (const d of days.slice(30, 60)) for (const s of d.slots) uses.set(s.text, [...(uses.get(s.text) ?? []), d.date]);
      for (const [text, dates] of uses) {
        if (dates.length > 3) problems.push(`"${text}" shows ${dates.length} times in 30 days`);
        for (let i = 1; i < dates.length; i += 1) {
          if (diffDays(dates[i - 1], dates[i]) < 10) { problems.push(`"${text}" repeats after ${diffDays(dates[i - 1], dates[i])} days`); break; }
        }
      }
      return problems;
    },
  },
];

const REQUIRED_COVERAGE: readonly string[] = [
  "cp3:day3-starting-grace", "cp3:portion-5-min-1-stake", "cp3:hafiz-juz", "cp3:grace-cap-ordinary",
  "cp3:show-streak-off-grace", "cp3:london-winter-stake", "cp3:london-winter-nonstake", "cp3:child-gap-10",
  "cp3:month-impossible-day-12", "cp3:buddy-pause-60", "cp3:buddy-together-30-break", "cp3:offapp-2345-stake",
  "cp3:day7-session-end", "cp3:feel-bad-answer", "cp3:five-home-opens", "cp3:month-2-no-pack",
  "v4:unmemorized-similar-pair", "v4:mixed-version-grace", "v4:rest-weekday-after-missed-week", "v4:two-replans",
  "cp2:steady-2-grace-open-evening", "cp2:bedtime-grace-month", "cp2:kept-today-after-pause", "cp2:rest-day-paused-row",
  "cp2:day2-evening", "cp2:week-default-cadence", "cp2:week-default-cadence-bedtime", "cp2:buddy-excused-6",
  "cp2:buddy-rest-day", "cp2:buddy-time-zones", "cp2:cheer-after-R", "cp2:cheer-to-finished",
  "cp2:child-parent-link", "cp2:hafiz-full-day", "cp2:hafiz-floor-day", "cp2:multi-device-evening",
  "cp2:offapp-milestone", "cp2:tier5-run-ends", "cp2:arm-off-home-eager", "cp2:hijri-month-8-missed",
  "v2:post-midnight-sitter", "v2:monthly-excuse-week-boundary", "v2:900-day-two-misses", "v2:first-run-breaks-day4",
  "v2:hard-return", "v2:kept-elsewhere", "v2:hijri-offset", "v2:tz-change", "v2:upgrading-user", "v2:declined-earnback",
  ...Array.from({ length: 20 }, (_, i) => `probe:${i + 1}`),
  ...["LS-1", "LS-2", "LS-3", "LS-4", "LS-5", "LS-6", "LS-7", "LS-8", "LS-9", "LS-10", "LS-E", "LS-P"].map((s) => `ls:${s}`),
];

const REQUIRED_TIMES = Object.keys(PLACES).flatMap((p) =>
  ["12-21", "06-21"].flatMap((d) => ["23:00", "00:30", "01:30", "04:00"].map((r) => `${p}|${d}|${r}`)),
);

const networkCalls: string[] = [];
const originalFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = ((input: unknown) => {
    networkCalls.push(String(input));
    return Promise.reject(new Error("The engagement suite runs offline"));
  }) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  expect(networkCalls).toEqual([]);
});

const fixtures = loadFixtures();
const writeLedger = process.env.ENGAGEMENT_LEDGER === "write";
const ledger: Record<string, string[]> = fs.existsSync(KNOWN_DEFECTS_FILE)
  ? (JSON.parse(fs.readFileSync(KNOWN_DEFECTS_FILE, "utf8")) as { rules: Record<string, string[]> }).rules
  : {};
const observed: Record<string, string[]> = {};
const cases = new Map<string, Case>();
const caseOf = (fixture: Fixture): Case => {
  let value = cases.get(fixture.id);
  if (!value) cases.set(fixture.id, (value = buildCase(fixture)));
  return value;
};
const byId = (id: string): Fixture => {
  const found = fixtures.find((entry) => entry.id === id);
  if (!found) throw new Error(`no fixture ${id}`);
  return found;
};
// A widget-specific expression can differ from the shared reminder tone. The original
// tone must still agree with Home and notifications for the same level.
function widgetTone(e: WidgetEntry) {
  if (poseFamily(e.pose) === "deadline") return e.level === "eager" || e.level === "last" ? "eager" : "warm";
  return e.pose ? widgetZaytMood(e.pose) : null;
}

const familyOf = (templateId: string) => templateById(templateId)?.family;

function compareWithLedger(ruleId: string, failures: Map<string, string[]>): void {
  const failing = [...failures.keys()].sort();
  observed[ruleId] = failing;
  if (writeLedger) return;
  const known = new Set(ledger[ruleId] ?? []);
  const lines = [
    ...failing.filter((id) => !known.has(id)).map((id) => `new failure ${id}: ${failures.get(id)!.slice(0, 3).join("; ")}`),
    ...[...known].filter((id) => !failures.has(id)).sort().map((id) => `${id} now passes: remove it from known-defects.json`),
  ];
  if (lines.length > 0) throw new Error(`${ruleId}\n${lines.join("\n")}`);
}

describe("engagement fixtures", () => {
  it("parse, have unique IDs, valid WPs/future inputs, cover all 10.1 states/times and valid ledger entries", () => {
    expect(fixtures.length).toBeGreaterThan(100);
    expect(new Set(fixtures.map((f) => f.id)).size).toBe(fixtures.length);
    for (const f of fixtures) {
      for (const p of f.pending) expect(WORK_PACKAGES).toContain(p.wp);
      for (const k of Object.keys(f.future)) expect(Object.keys(FUTURE_INPUTS)).toContain(k);
    }
    const covered = new Set(fixtures.flatMap((f) => f.covers));
    expect(REQUIRED_COVERAGE.filter((k) => !covered.has(k))).toEqual([]);
    const childStates = new Set(fixtures.filter((f) => f.profile === "child").flatMap((f) => f.covers.filter((k) => k.startsWith("ls:"))));
    expect(REQUIRED_COVERAGE.filter((k) => k.startsWith("ls:") && !childStates.has(k))).toEqual([]);
    for (const kind of ["stake", "nonstake"]) {
      const seen = new Set(
        fixtures.filter((f) => f.covers.includes(`2.3:${kind}`)).map((f) => `${f.place}|${f.today.slice(5)}|${f.sleepTime ?? "23:00"}`),
      );
      expect(REQUIRED_TIMES.filter((k) => !seen.has(k))).toEqual([]);
    }
    const ruleIds = new Set([...RULES, ...SIM_RULES].map((r) => r.id));
    const ids = new Set(fixtures.map((f) => f.id));
    for (const [rule, listed] of Object.entries(ledger)) {
      expect(ruleIds.has(rule)).toBe(true);
      for (const id of listed) expect(ids.has(id)).toBe(true);
    }
    for (const rule of [...RULES, ...SIM_RULES]) expect(WORK_PACKAGES).toContain(rule.wp);
  });
});

describe("each fixture means what it says", () => {
  const fixtureFiles = [...new Set(fixtures.map((f) => f.file))];
  it.each(fixtureFiles)("%s", (file) => {
    for (const fixture of fixtures.filter((f) => f.file === file)) {
      const c = caseOf(fixture);
      const snapshot = c.home(c.now).snapshot;
      const { expect: want } = fixture;
      expect([
        fixture.id,
        {
          headline: snapshot.headline.kind,
          ...(want.streak !== undefined ? { streak: snapshot.streak.length } : {}),
          ...(want.graceHeld !== undefined ? { graceHeld: snapshot.graceHeld } : {}),
          ...(want.todayStatus !== undefined ? { todayStatus: snapshot.streak.todayStatus } : {}),
          ...(want.eveningKind !== undefined ? { eveningKind: hasKindInput(fixture) ? c.oracle.eveningKind : c.oracle.derivedKind } : {}),
          ...(want.graceStakeReal !== undefined ? { graceStakeReal: hasKindInput(fixture) ? c.oracle.graceStakeReal : c.oracle.derivedGraceStakeReal } : {}),
        },
      ]).toEqual([fixture.id, want]);
      for (const language of LANGUAGES) expect([fixture.id, language, c.widget[language].entries.length > 0]).toEqual([fixture.id, language, true]);
    }
    expect(networkCalls).toEqual([]);
  });
});

describe("honesty rules", () => {
  it.each(RULES.map((r) => [r.id, r] as const))("%s", (_id, rule) => {
    const failures = new Map<string, string[]>();
    for (const fixture of fixtures) {
      const problems = rule.check(caseOf(fixture));
      if (problems.length > 0) failures.set(fixture.id, problems);
    }
    compareWithLedger(rule.id, failures);
  });

  const simFixtures = fixtures.filter((f) => f.simulate);
  it.each(SIM_RULES.map((r) => [r.id, r] as const))("%s", (_id, rule) => {
    const failures = new Map<string, string[]>();
    for (const fixture of simFixtures.filter(rule.applies)) {
      const problems = rule.check(fixture, simulate(fixture));
      if (problems.length > 0) failures.set(fixture.id, problems);
    }
    compareWithLedger(rule.id, failures);
  });

  afterAll(() => {
    if (!writeLedger) return;
    const rules: Record<string, string[]> = {};
    const owners: Record<string, string> = {};
    for (const rule of [...RULES, ...SIM_RULES]) {
      if ((observed[rule.id] ?? []).length > 0) {
        rules[rule.id] = observed[rule.id];
        owners[rule.id] = `${rule.wp}: ${rule.spec}`;
      }
    }
    fs.writeFileSync(
      KNOWN_DEFECTS_FILE,
      `${JSON.stringify({
        description: "Fixtures the deployed code fails today, per honesty rule in tests/unit/engagement-lifecycle.test.ts. The owning package deletes entries as it fixes them; a fixed entry left here fails the suite.",
        owners, rules,
      }, null, 2)}\n`,
    );
  });
});

describe("rule regressions", () => {
  const rule = (id: string) => RULES.find((r) => r.id === id)!;

  it("derives full-portion behavior from revision fixtures and caps child widget all evening", () => {
    const portion = caseOf(byId("cp3-hafiz-juz"));
    expect(portion.homeCard(portion.now, "en").model.message.text).toMatch(/20 pages.*minimum/);
    const full = caseOf(byId("cp2-hafiz-full-day")).session!.model.en;
    expect(full.keys).toContain("se.fullHz");
    expect(full.zayt?.clip).toBe("A06c");
    const floor = caseOf(byId("cp2-hafiz-floor-day")).session!.model.en;
    expect(floor.keys).not.toContain("se.fullHz");
    expect(floor.zayt?.clip).not.toBe("A06c");
    const child = caseOf(fixtures.find((f) => f.id.startsWith("ls3-building-") && f.profile === "child")!);
    for (const mins of [17 * 60, 19 * 60, 21 * 60, 23 * 60]) {
      const at = child.clock.at(child.today, mins);
      expect(["rest", "calm", "steady"]).toContain(child.widgetAt("en", at)?.level);
      expect(["calm", null]).toContain(child.homeCard(at, "en").view.evening);
    }
  });

  it("3.6 quiet night anchor passes while +1min fails; 2.9 make-up commitment & D-55 day-7 offer", () => {
    const c = caseOf(byId("times-stake-london-0621-r0130"));
    const night = c.slots.filter(({ slot }) => slot.at.getTime() >= c.oracle.Rday.getTime() && slot.at.getTime() < c.oracle.W.getTime());
    expect(night.length).toBeGreaterThan(0);
    expect(night.every(({ slot }) => slot.at.getTime() === c.times(slot.localDate).anchorAt.getTime())).toBe(true);
    expect(rule("2.3.quiet-night.notification").check(c)).toEqual([]);
    const moved: Case = { ...c, slots: night.map((item) => ({ ...item, slot: { ...item.slot, at: new Date(item.slot.at.getTime() + MINUTE) } })) };
    expect(rule("2.3.quiet-night.notification").check(moved)).toHaveLength(night.length);

    const mu = caseOf(byId("ls5-make-up-short-self"));
    expect(mu.session).toMatchObject({ commitment: false, todayOpenAfter: true });
    expect(rule("2.9.session.commitment-honest").check(mu)).toEqual([]);
    expect(rule("2.9.session.commitment-honest").check({ ...mu, session: { ...mu.session!, commitment: true } })).toEqual(["the commitment line shows while today is open"]);

    const d7 = caseOf(byId("cp3-day7-session-end"));
    expect(d7.session?.prompt).toBe("goal");
    expect(d7.session?.model.en.card?.title.key).toBe("se.first7");
    expect(d7.session?.zayt).toBe("A07");
    expect(rule("d55.session.one-offer").check(d7)).toEqual([]);
  });

  it("4.4 poses, evening-kind derivation without kind inputs, and 30-day Hijri month layout", () => {
    expect(poseFamily("antsy")).toBe("eager");
    for (const pose of WIDGET_POSES) expect([pose, poseFamily(pose)]).not.toEqual([pose, "distress"]);
    const late = caseOf(byId("ls-done-late-self"));
    expect(late.widgetToday.en).toEqual(expect.arrayContaining([expect.objectContaining({ scene: "radiant_night", pose: "proud" })]));
    expect(rule("5.3.distress-pose.widget").check(late)).toEqual([]);

    const base = byId("times-nonstake-none-1221-r2300");
    const wrong = buildCase({ ...base, expect: { ...base.expect, eveningKind: "graceStake", graceStakeReal: true } });
    expect([wrong.oracle.derivedKind, wrong.oracle.eveningKind, wrong.oracle.derivedGraceStakeReal]).toEqual(["gain", "gain", false]);
    const capped = byId("cp3-grace-cap-2-in-7");
    expect(hasKindInput(capped)).toBe(false);
    expect(caseOf(capped).oracle.derivedKind).toBe("gain");
    expect(buildCase({ ...capped, id: "scratch-no-history", future: {} }).oracle.derivedKind).toBe("graceStake");

    const hijriFix = byId("cp2-hijri-month-8-missed");
    const hc = caseOf(hijriFix);
    const today = hijriDateOf(hijriFix.today);
    const first = hijriDateOf(addDays(hijriFix.today, -29));
    if (today && first) {
      expect(first).toMatchObject({ year: today.year, month: today.month, day: 1 });
      expect(today.day).toBe(30);
      expect(hijriDateOf(addDays(hijriFix.today, 1))?.day).toBe(1);
      expect(hc.days.filter((d) => d.localDate >= addDays(hijriFix.today, -29)).length).toBe(22);
      expect(hc.days.length).toBe(22);
    }
  });
});

describe("WP-01 rules date, run-start gate and per-run grace (D-02, D-05, P-13)", () => {
  const newRules = (entry: Fixture, marks: Partial<HabitRules> = {}): HabitRules => ({ from: addDays(entry.today, -2000), oldRulesThrough: null, ...marks });
  const snapOf = (entry: Fixture, rules?: HabitRules) => (rules ? buildCase(entry, { rules }) : caseOf(entry)).home(caseOf(entry).now).snapshot;

  it("checks grace counting, starting grace, mixed-version settle, 900-day old run, and upgrading user", () => {
    const missed = byId("probe-missed1-after-cutoff");
    expect(snapOf(missed, newRules(missed))).toMatchObject({ headline: { kind: "at_risk", length: 10 }, streak: { length: 10 }, recentGraceDay: addDays(missed.today, -1) });
    expect(snapOf(missed).streak.length).toBe(11);

    const day3 = byId("cp3-day3-starting-grace");
    expect(snapOf(day3, newRules(day3))).toMatchObject({ graceHeld: 1, streak: { length: 2 } });
    expect(snapOf(day3).graceHeld).toBe(0);

    const mixed = byId("v4-mixed-version-grace");
    const mc = caseOf(mixed);
    const mr = newRules(mixed);
    const deployed = graceBalance(toDayMap(mc.days), addDays(mixed.today, 1), { from: "9999-12-31", oldRulesThrough: null });
    expect(snapOf(mixed, mr).graceHeld).toBeGreaterThanOrEqual(Math.max(1, deployed));
    const tomorrow = addDays(mixed.today, 1);
    expect(planSettlement({
      days: mc.days, today: tomorrow, now: mc.clock.at(tomorrow, 15 * 60),
      makeUpCutoffFor: (m) => makeUpCutoff({ clock: mc.clock, prayers: () => null }, m), pause: null, rules: mr,
    })).toContainEqual({ localDate: mixed.today, status: "grace" });

    const run900 = byId("v2-900-day-two-misses");
    expect(snapOf(run900, { from: addDays(run900.today, -100), oldRulesThrough: null }).streak.length).toBe(900);
    expect(snapOf(run900, newRules(run900)).streak.length).toBe(898);

    const up = byId("v2-upgrading-user");
    const before = snapOf(up).streak.length;
    expect(before).toBeGreaterThanOrEqual(40);
    const base = newRules(up);
    const marked = planOldRulesThrough({ dates: caseOf(up).days.map((d) => d.localDate), today: up.today, rules: base });
    expect(marked).not.toBeNull();
    expect(snapOf(up, { ...base, oldRulesThrough: marked }).streak.length).toBeGreaterThanOrEqual(before);
    expect(snapOf(up, base).streak.length).toBe(before - 1);
  });
});

describe("WP-02 engagement clock, facts, deadline, step and evening kind", () => {
  it.each(["probe-missed1-grace", "ls5-make-up-self", "ls5-make-up-child"])("%s: make-up stays calm until C", (id) => {
    const c = caseOf(byId(id));
    for (let at = c.now.getTime(); at < c.oracle.cutoffToday.getTime(); at += 15 * MINUTE) {
      const deadline = c.oracle.deadlineAt(new Date(at));
      expect(deadline).toMatchObject({ target: "yesterday", afterDeadline: "grace", escalation: "steady", lossWords: false });
      expect(deadline.endsAt).toEqual(c.oracle.cutoffToday);
    }
  });

  it("checks makeUpStep D-34, grace caps, similar-pair forecast, and post-midnight sitter", () => {
    for (const id of ["cp3-portion-5-min-1-stake", "cp3-hafiz-juz"]) {
      const entry = byId(id);
      const amount = makeUpStep(entry.minimum, entry.minimum, "page");
      expect({ en: formatStep(amount, "en"), ar: formatStep(amount, "ar") }).toEqual({ en: "2 pages", ar: "صفحتان" });
      const step = describeStep({
        study: { step: { kind: "review", href: "/hifz/review" } }, minimum: entry.minimum,
        tally: { pageUnits: 0, countedMs: 0, memorizeStep: false }, planUnit: "page", portionPages: entry.future.portionPages as number,
      });
      expect(step.step && formatStep(step.step, "en")).toBe("1 page");
      expect(step.fullStep && formatStep(step.fullStep, "en")).toBe(`${entry.future.portionPages} pages`);
      expect(caseOf(entry).oracle.factsAt(caseOf(entry).now).stake).toBe("streak");
    }

    const refill = caseOf(byId("cp3-grace-cap-refill"));
    expect(refill.oracle.factsAt(refill.oracle.V!)).toMatchObject({ graceHeld: 2, nextGraceIn: 3, graceStakeReal: false, stake: "grace" });
    expect(refill.oracle.eveningKind).toBe("gain");
    const cap2 = caseOf(byId("cp3-grace-cap-2-in-7"));
    expect(cap2.oracle.factsAt(cap2.oracle.V!)).toMatchObject({ graceStakeReal: true, stake: "grace" });
    expect(cap2.oracle.eveningKind).toBe("gain");

    const sim = byId("v4-unmemorized-similar-pair");
    const todayStep = describeStep({ study: { step: { kind: "review", href: "/hifz/review" } }, minimum: sim.minimum, tally: { pageUnits: 0, countedMs: 0, memorizeStep: false }, planUnit: "page" });
    expect(forecastStep({
      date: addDays(sim.today, 1), today: sim.today, todayStep,
      plan: { method: "standard", unit: "page", newPerDay: 0.5, studyDays: [0, 1, 2, 3, 4, 5, 6] },
      minimum: sim.minimum, facts: { surah: (sim.future.dueSurahs as { shown: number[] }).shown[0], pages: 2, range: "2:1-5" }, hasMemorized: true,
    })).toMatchObject({ key: "review", surah: 3, step: { unit: "pages", pages: 1 } });

    const night = byId("v2-post-midnight-sitter");
    const nc = caseOf(night);
    const tomorrow = addDays(night.today, 1);
    const times = engagementTimes({
      clock: nc.clock, prayers: nc.planner.prayers, anchor: nc.prefs.anchor, reviewAnchor: nc.prefs.reviewAnchor,
      ramadanAnchor: null, isRamadan: () => false, sleepMinutes: fixtureSleepMinutes(night),
    }, tomorrow);
    const dlAt = (now: Date) => {
      const replay = replayHabit({ habit: { days: nc.days, pause: null }, clock: nc.clock, prayers: nc.planner.prayers }, tomorrow, now);
      const facts = deriveFacts({ days: replay.days, snapshot: replay.snapshot, rules: DEFAULT_HABIT_RULES, setupDate: null, profile: "self", showStreak: true, minimum: night.minimum, restDay: false });
      return realDeadline({ facts, times, yesterday: nc.oracle.times, evening: null, now });
    };
    expect(dlAt(nc.clock.at(tomorrow, 30))).toMatchObject({ target: "yesterday", nightOf: night.today, namesToday: false });
    expect(dlAt(nc.clock.at(tomorrow, 180))).toMatchObject({ nightOf: null, namesToday: false });
    expect(dlAt(new Date(nc.oracle.W.getTime() + MINUTE)).namesToday).toBe(true);
  });

  it("every fixture's stake, afterDeadline and loss window match the spec's own restatement all day", () => {
    const mixed = byId("v4-mixed-version-grace");
    const graceOnly: Fixture = {
      ...mixed, id: "v4-mixed-version-grace-new-rules-short", setupDaysAgo: 22,
      history: [{ from: -4, to: -2, status: "done" }, { on: -1, status: "grace" }],
    } as Fixture;
    const all: Case[] = [...fixtures.map(caseOf), buildCase(graceOnly, { rules: { from: addDays(mixed.today, -2000), oldRulesThrough: null } })];
    const mismatches: string[] = [];
    const graceMakeUps = new Set<string>();
    for (const c of all) {
      const graceYesterday = c.days.some((d) => d.localDate === addDays(c.today, -1) && d.status === "grace");
      for (let at = c.clock.at(c.today, 0).getTime(); at < c.endOfToday.getTime(); at += 30 * MINUTE) {
        const now = new Date(at);
        const want = c.oracle.specStakeAt(now);
        const facts = c.oracle.factsAt(now);
        const got = {
          target: want.target === null ? null : facts.target, stake: facts.stake,
          afterDeadline: want.target === null ? null : facts.afterDeadline, lossWords: c.oracle.deadlineAt(now).lossWords,
        };
        if (want.target === "yesterday" && graceYesterday) graceMakeUps.add(`${c.fixture.id}:${facts.graceHeld}`);
        if (JSON.stringify(got) !== JSON.stringify(want)) mismatches.push(`${c.fixture.id} ${c.clock.minutesOf(now)}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
      }
    }
    expect(mismatches).toEqual([]);
    expect([...graceMakeUps].sort()).toEqual(["v4-mixed-version-grace-new-rules-short:0", "v4-mixed-version-grace:1"]);
  });
});

describe("WP-15 copy", () => {
  it("enforces step-before-loss on stake lines and real makeUpStep without 'double'", () => {
    const bank: LintLine[] = Object.entries(COPY_META).map(([key, meta]) => ({
      key, en: (strings.en as Readonly<Record<string, string>>)[key], ar: (strings.ar as Readonly<Record<string, string>>)[key], meta: meta as CopyMeta,
    }));
    const stakeLines = bank.filter((l) => (l.meta.preds ?? []).some((p) => p === "stake.streak" || p === "stake.grace"));
    expect(stakeLines.length).toBeGreaterThan(10);
    expect(lintCopy(stakeLines, bank).filter((i) => i.rule === "step-before-loss")).toEqual([]);

    const entry = byId("cp3-portion-5-min-1-stake");
    const c = caseOf(entry);
    const need = makeUpStep(entry.minimum, entry.minimum, "page");
    for (const { slot, text } of c.slots) {
      if (slot.vars.makeUpStep !== undefined) expect(decodeStep(slot.vars.makeUpStep)).toEqual(need);
      for (const language of LANGUAGES) expect(text[language]).not.toMatch(/double (wird|tomorrow)|twice|وِردان|وردان|ضعف/i);
    }
    for (const language of LANGUAGES) {
      for (const t of c.widget[language].entries.flatMap(widgetTexts)) expect(t).not.toMatch(/double (wird|tomorrow)|twice|وِردان|ضعف/i);
    }
  });
});

describe("WP-09 planner honesty & full planner", () => {
  it("checks LS-1 start, day-2 evening, grace notes, Kahf cap, LS-E, bedtime, cadences, and multi-device cond", () => {
    const day0 = caseOf(byId("probe-day0"));
    const morning = day0.slots.filter(({ slot }) => slot.type === "wird_reminder");
    expect(morning.length).toBeGreaterThan(0);
    for (const { slot, text } of morning) {
      expect(familyOf(slot.templateId)).toBe("start");
      expect(text.en).not.toMatch(/review/i);
    }

    const day1 = caseOf(byId("probe-day1"));
    const ev = day1.todaySlots.find(({ slot }) => slot.type === "streak_at_risk")!;
    expect(ev.slot.at.getTime()).toBe(day1.oracle.V!.getTime());
    expect(familyOf(ev.slot.templateId)).toBe("firstWeekEvening");
    expect(ev.text.en).toMatch(/^Day 2 of 7: /);

    const missed = caseOf(byId("probe-missed1-after-cutoff"));
    const recited = { ...missed.planner.habit, days: [...missed.planner.habit.days, { localDate: missed.today, status: "done" as const, fullMet: false }] };
    expect(planNotifications({ ...missed.planner, habit: recited }).slots.filter((s) => s.type === "grace_used")).toEqual([]);

    let graceSeen = 0;
    for (const fixture of fixtures) {
      const c = caseOf(fixture);
      const plan = planNotifications({ ...c.planner, prefs: { ...c.planner.prefs, types: { ...c.planner.prefs.types, makeup_window: false, wird_reminder: false } } });
      for (const slot of plan.slots.filter((s) => s.type === "grace_used")) {
        const text = renderSlot(slot);
        graceSeen += 1;
        expect([fixture.id, slot.vars.graceYesterday, slot.route]).toEqual([fixture.id, 1, "wird"]);
        expect(text.en).not.toMatch(/miss/i);
        expect(text.ar).not.toMatch(/فات/);
      }
    }
    expect(graceSeen).toBeGreaterThan(0);

    const kahf = caseOf(byId("probe-kahf-late"));
    const friday = [0, 1, 2, 3, 4, 5, 6].map((o) => addDays(kahf.today, o)).find((d) => kahf.clock.weekdayOf(d) === 5)!;
    expect(kahf.slots.some(({ slot }) => slot.type === "friday_kahf" && slot.localDate === friday)).toBe(true);
    expect(kahf.plan.skipped.filter((i) => i.type === "friday_kahf" && i.reason === "cap")).toEqual([]);

    for (const id of ["ls-e-elsewhere-self", "ls-e-elsewhere-child", "v2-kept-elsewhere"]) {
      expect(caseOf(byId(id)).slots.filter(({ slot }) => slot.type !== "remind_later" && slot.type !== "friday_kahf")).toEqual([]);
    }

    expect(caseOf(byId("cp2-bedtime-grace-month")).todaySlots.filter(({ slot }) => slot.type === "late_reminder")).toEqual([]);
    expect(strings.en.notifTypeLateHint).toMatch(/only on days your streak has no grace day to cover it, at most twice a week/);
    expect(strings.ar.notifTypeLateHint).toMatch(/لا يسدّ فيها يوم سماح مكان اليوم فقط، ومرتين في الأسبوع على الأكثر/);

    const weekKinds = simulate(byId("cp2-week-default-cadence")).flatMap((d) => d.slots.filter((s) => s.type === "streak_at_risk").map((s) => familyOf(s.templateId)));
    expect(weekKinds).toHaveLength(7);
    expect(new Set(weekKinds)).toEqual(new Set(["gain", "graceStake"]));
    expect(weekKinds.filter((k) => k === "graceStake").length).toBeLessThanOrEqual(2);

    const monthEndKinds = simulate(byId("cp2-week-default-cadence-month-end")).flatMap((d) => d.slots.filter((s) => s.type === "streak_at_risk").map((s) => familyOf(s.templateId)));
    expect(monthEndKinds).toHaveLength(7);
    expect(monthEndKinds).toContain("monthEvening");
    expect(new Set(monthEndKinds).size).toBeGreaterThanOrEqual(3);
    expect(monthEndKinds.filter((k) => k === "graceStake").length).toBeLessThanOrEqual(2);

    expect(simulate(byId("cp2-week-default-cadence-bedtime")).filter((d) => d.slots.some((s) => s.type === "late_reminder")).length).toBeLessThanOrEqual(2);

    const multi = caseOf(byId("cp2-multi-device-evening")).slots.filter(({ slot }) => slot.type === "streak_at_risk");
    expect(multi.length).toBeGreaterThan(0);
    for (const { slot } of multi) expect([slot.templateId, templateById(slot.templateId)?.cond]).toEqual([slot.templateId, true]);
  });

  it.each(["ls1-start-self", "ls1-start-child"])("%s: start family cadence to day 28 stop note", (id) => {
    const c = caseOf(byId(id));
    const plan = planNotifications({ ...c.planner, habit: { ...c.planner.habit, hasPlan: true }, startSince: c.today, horizonDays: 35 });
    const byDay = new Map<number, string[]>();
    for (const slot of plan.slots) {
      const day = diffDays(c.today, slot.localDate) + 1;
      byDay.set(day, [...(byDay.get(day) ?? []), slot.type]);
      if (slot.type === "wird_reminder") expect(familyOf(slot.templateId)).toBe("start");
    }
    const expected = [2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 21];
    expect([...byDay.keys()].sort((a, b) => a - b)).toEqual([...expected, 28]);
    for (const d of expected) expect(byDay.get(d)).toEqual(["wird_reminder"]);
    expect(byDay.get(28)).toEqual(["quiet_notice"]);
    expect(renderSlot(plan.slots.find((s) => s.type === "quiet_notice")!).en).toBe("Your reminders: Reminders are stopped for now. Your plan is ready whenever suits you.");
  });

  it.each(["ls5-earn-back-self", "ls5-earn-back-child"])("%s: earn-back note only on day 1 and paths stay open", (id) => {
    const c = caseOf(byId(id));
    const open = c.project(c.today, c.now).snapshot.headline;
    expect(open.kind).toBe("earn_back");
    if (open.kind !== "earn_back") return;
    for (const { slot } of c.slots) {
      if (slot.type === "earnback_open") expect(slot.localDate).toBe(open.earnBack.windowStart);
      if (typeof slot.vars.path !== "string") continue;
      const at = c.project(slot.localDate, slot.at);
      expect(at.snapshot.headline.kind).toBe("earn_back");
      if (at.snapshot.headline.kind !== "earn_back") continue;
      const full = at.days.some((d) => d.localDate === slot.localDate && d.fullMet);
      expect(earnBackPath(at.snapshot.headline.earnBack, slot.localDate, at.snapshot.streak.doneToday, full)?.key).toBe(slot.vars.path);
    }
  });

  it("2.9.1, D-48: notification largeIcon is eager exactly when the widget is", () => {
    const problems: string[] = [];
    let checked = 0;
    for (const fixture of fixtures) {
      const c = caseOf(fixture);
      const plan = planNotifications({ ...c.planner, showZayt: true, horizonDays: 1 });
      for (const slot of plan.slots.filter((i) => i.localDate === c.today && i.largeIcon)) {
        const entry = c.widgetAt("en", slot.at);
        if (!entry?.pose) continue;
        checked += 1;
        if ((slot.largeIcon === "zayt_n_eager" || slot.largeIcon === "zayt_n_ready") !== (widgetTone(entry) === "eager")) {
          problems.push(`${fixture.id} ${hhmmOf(c.clock, slot.at)} ${slot.type}: icon ${slot.largeIcon}, widget ${entry.pose}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
    expect(problems).toEqual([]);
  });
});

describe("WP-03 headline kinds, rest days, WP-05 welcome back, WP-06 Home, WP-07 off-app, WP-04 widget", () => {
  it("WP-03: start vs empty, rest_day over paused, dated rest history, declined earn-back", () => {
    const day0 = byId("probe-day0");
    const c0 = buildCase(day0, { habit: wp03HabitInputs(day0) });
    expect(c0.project(c0.today, c0.now).snapshot.headline).toEqual({ kind: "start" });
    expect(c0.home(c0.now).message.en).toBe("Your first wird, from what you know: 1 page.");
    expect(c0.plan.slots.map((s) => s.type)).toEqual(caseOf(day0).plan.slots.map((s) => s.type));

    const rest = buildCase(byId("cp2-rest-day-paused-row"), { habit: wp03HabitInputs(byId("cp2-rest-day-paused-row")) });
    expect(rest.project(rest.today, rest.now).snapshot.headline).toEqual({ kind: "rest_day", length: 10 });
    expect(rest.home(rest.now).message).toEqual({ en: strings.en.habitRestDayToday, ar: strings.ar.habitRestDayToday });
    expect(rest.widgetToday.en.every((e) => e.state === "day_off")).toBe(true);
    expect(rest.todaySlots.filter(({ slot }) => WIRD_TYPES.has(slot.type))).toEqual([]);

    const missedWeek = byId("v4-rest-weekday-after-missed-week");
    const mw = buildCase(missedWeek, { habit: wp03HabitInputs(missedWeek) });
    const mwToday = mw.project(mw.today, mw.now);
    expect(mwToday.snapshot.headline.kind).toBe("fresh_start");
    expect(mwToday.days.filter((d) => d.status === "paused")).toEqual([]);
    const fri = addDays(mw.today, 1);
    const projFri = mw.project(fri, mw.clock.at(fri, 9 * 60)).snapshot;
    expect(projFri.headline).toEqual({ kind: "rest_day", length: 0 });
    expect(isSetAsideToday(projFri, null, fri)).toBe(true);
    expect(mw.plan.slots.filter((s) => s.localDate === fri && WIRD_TYPES.has(s.type))).toEqual([]);
    expect(caseOf(missedWeek).plan.slots.some((s) => s.localDate === fri && WIRD_TYPES.has(s.type))).toBe(true);

    const dec = byId("v2-declined-earnback");
    const decHabit = wp03HabitInputs(dec);
    expect(decHabit.earnBackDeclined).not.toBeNull();
    const decCase = buildCase(dec, { habit: decHabit });
    expect(decCase.project(decCase.today, decCase.now).snapshot.headline.kind).not.toBe("earn_back");
    expect(decCase.plan.slots.some((s) => s.type === "earnback_open")).toBe(false);
    expect(caseOf(dec).project(dec.today, caseOf(dec).now).snapshot.headline.kind).toBe("earn_back");
  });

  it.each(["probe-missed7", "ls6-away-10-self", "ls6-away-10-child", "cp3-child-gap-10"])("WP-05 %s: welcome back holds Home's Zayt and comeback taps land on it", (id) => {
    const c = caseOf(byId(id));
    const snap = c.project(c.today, c.now).snapshot;
    const facts = welcomeBackFacts(c.days, c.today);
    const min = { unit: "minutes", minutes: 5 } as const;
    expect(snap.headline.kind).toBe("fresh_start");
    expect(welcomeBackPlacement({ headline: snap.headline.kind, gap: facts.gap, hasPlan: true, step: { kind: "welcome_back", href: "/hifz/review" }, elsewhere: false })).toBe("engagement");
    expect(welcomeBackPlacement({ headline: snap.headline.kind, gap: facts.gap, hasPlan: true, step: { kind: "review", href: "/flashcards/session" }, elsewhere: false })).toBe("engagement");
    for (const language of LANGUAGES) {
      const m = welcomeBackModel({ gap: facts.gap, lifetime: facts.lifetime, wbMode: false, step: min, lighterStep: min, lighter: "none", remindersStopped: false, answered: false, showZayt: true, language }) as WelcomeBackModel;
      expect([m.tier, m.title]).toEqual([7, strings[language]["wb.title"]]);
      expect(m.ask).not.toBeNull();
      expect(m.keys.filter((k) => (COPY_META as Readonly<Record<string, CopyMeta>>)[k]?.adult === true)).toEqual([]);
    }
    expect(homeZaytHolder({ showZayt: true, welcomeBack: true, juzNotice: true })).toBe("welcome");
    for (const e of c.widgetToday.en.filter((i) => i.state === "fresh_start")) expect(e.tap).toBe("home");
    for (const { slot } of c.todaySlots.filter(({ slot }) => slot.type === "comeback")) expect(slot.route).toBe("home");
  });

  it("respects a hidden streak across breaks, make-up, earn-back and returning to practice", () => {
    const leaks = new Set<string>();
    for (const id of [
      "probe-missed1-grace", "probe-missed3-long", "probe-missed3-short", "ls5-earn-back-self",
      "ls-p-paused-self", "ls-excused-self", "cp2-rest-day-paused-row", "cp2-kept-today-after-pause",
    ]) {
      const f = byId(id);
      const c = buildCase({ ...f, showStreak: false }, { habit: wp03HabitInputs(f) });
      for (const surface of SURFACES) {
        for (const { text } of todayTexts(c, surface)) {
          if (/streak|grace day|سلسل|يوم السماح/i.test(plain(text))) leaks.add(surface + " " + text);
        }
      }
      for (const at of c.homeInstants) {
        for (const language of LANGUAGES) {
          const m = c.home(at).card[language].model;
          if (m.earnBack) leaks.add(m.earnBack.fresh.text);
          if (m.zayt?.speech && /streak|grace day|سلسل|يوم السماح/i.test(plain(m.zayt.speech.text))) leaks.add(m.zayt.speech.text);
        }
      }
    }
    expect([...leaks]).toEqual([]);
  });

  it("changes Home expressions at the widget's exact risk windows and clears concern at the cutoff", () => {
    const active = caseOf(byId("probe-streak2"));
    const missed = caseOf(byId("probe-missed1-short"));
    for (const c of [active, missed]) {
      const times = c.home(c.now).card.en.times;
      const cutoff = c === active ? times.sleepDayAt : times.cutoffToday;
      for (const [hours, pair] of [[4, ["worried", "wistful"]], [2, ["anxious", "startled"]], [1, ["panicked", "flustered"]]] as const) {
        const at = new Date(cutoff.getTime() - hours * 60 * MINUTE);
        const prior = new Date(at.getTime() - 1000);
        const earlier = c.home(prior).card.en;
        const face = c.home(at).card.en.model.zayt?.art;
        expect(pair).toContain(face);
        expect(pair).not.toContain(earlier.model.zayt?.art);
        expect(homeNextChange({
          now: prior, times, eagerStartsAt: earlier.view.deadline.eagerStartsAt, clock: c.clock,
        })).toEqual(at);
        for (const language of LANGUAGES) {
          expect(c.widgetAt(language, at)?.pose).toBe(face);
          expect(c.home(at).card[language].model.zayt?.art).toBe(face);
        }
      }
      expect(["worried", "anxious", "panicked", "wistful", "startled", "flustered"]).not.toContain(c.home(cutoff).card.en.model.zayt?.art);
    }
    const child = buildCase({ ...byId("probe-streak2"), profile: "child" });
    const late = new Date(child.home(child.now).card.en.times.sleepDayAt.getTime() - 30 * MINUTE);
    expect(["worried", "anxious", "panicked", "wistful", "startled", "flustered"]).not.toContain(child.home(late).card.en.model.zayt?.art);
  });

  it("WP-06: Home Zayt mood matches widget, London winter stake/nonstake, milestone homeNextChange, 5 opens, month impossible, earnback & LS-E", () => {
    const moodProblems: string[] = [];
    for (const fixture of fixtures) {
      const c = caseOf(fixture);
      for (const e of c.widgetToday.en) {
        const at = new Date(Math.max(e.startsAt, c.now.getTime()));
        if (!e.pose || at.getTime() >= c.endOfToday.getTime()) continue;
        const zayt = c.home(at).card.en.model.zayt;
        const mood = widgetTone(e);
        if (zayt && zayt.mood !== mood) moodProblems.push(`${fixture.id} ${hhmmOf(c.clock, at)}: Home ${zayt.pose} (${zayt.mood}), widget ${e.pose}`);
      }
    }
    expect(moodProblems).toEqual([]);

    for (const [id, mood] of [["cp3-london-winter-stake", "eager"], ["cp3-london-winter-nonstake", "warm"]] as const) {
      const c = caseOf(byId(id));
      const at = c.oracle.V!.getTime() >= c.now.getTime() ? c.oracle.V! : c.now;
      for (const l of LANGUAGES) expect([id, c.home(at).card[l].model.zayt?.mood]).toEqual([id, mood]);
      const widget = c.widgetAt("en", at)!;
      expect([id, widgetTone(widget)]).toEqual([id, mood]);
    }

    let milestoneChecked = 0;
    for (const fixture of fixtures) {
      const c = caseOf(fixture);
      const V = c.oracle.V;
      if (!V || V.getTime() <= c.now.getTime() || V.getTime() >= c.endOfToday.getTime()) continue;
      const atV = c.home(V).card.en;
      if (atV.model.dayState !== "DAY-OPEN" || atV.view.evening !== "milestone") continue;
      milestoneChecked += 1;
      let at = c.now;
      const stops: number[] = [];
      while (at.getTime() < V.getTime()) {
        const card = c.home(at).card.en;
        const next = homeNextChange({ now: at, times: card.times, eagerStartsAt: card.view.deadline.eagerStartsAt, clock: c.clock });
        if (!next) break;
        stops.push(next.getTime());
        at = next;
      }
      expect([fixture.id, stops.includes(V.getTime())]).toEqual([fixture.id, true]);
      const near = atV.view.facts.streakMilestoneIn;
      if (near !== null && near >= 1 && near <= 3 && atV.view.deadline.phase !== "rest") {
        for (const l of LANGUAGES) expect([fixture.id, l, c.home(V).card[l].model.notes.map((n) => n.key).includes("home.near")]).toEqual([fixture.id, l, true]);
      }
    }
    expect(milestoneChecked).toBeGreaterThan(0);

    const five = caseOf(byId("cp3-five-home-opens"));
    const opens = (five.fixture.homeOpens ?? []).map((o) => five.clock.at(five.today, minutesOf(o)));
    expect(opens).toHaveLength(5);
    for (const l of LANGUAGES) {
      const stored: Record<string, string> = {};
      const lines = new Set<string>();
      const speech: string[] = [];
      for (const at of opens) {
        const base = five.home(at).card[l];
        expect(base.model.dayState).toBe("DAY-OPEN");
        lines.add(base.model.message.text);
        const key = five.homeCard(at, l, stored).model.zayt!.speech!.key;
        if (stored[base.model.zayt!.slot] !== key) stored[base.model.zayt!.slot] = key;
        speech.push(key);
      }
      expect(lines.size).toBe(1);
      expect(new Set(speech).size).toBeLessThanOrEqual(2);
      speech.forEach((key, idx) => {
        if (((COPY_META as Readonly<Record<string, CopyMeta>>)[key]?.preds ?? []).includes("am")) expect(opens[idx].getHours()).toBeLessThan(12);
      });
    }

    const imp = caseOf(byId("cp3-month-impossible-day-12"));
    for (const l of LANGUAGES) {
      const month = imp.home(imp.now).card[l].model.month!;
      expect(month.progress).toBeNull();
      expect(month.line).toEqual({ key: "home.month.count", text: l === "en" ? "This month: 4 wird days." : "أيام الوِرد هذا الشهر: ٤." });
    }

    const decEntry = byId("v2-declined-earnback");
    const decOpen = caseOf(decEntry);
    expect(decOpen.home(decOpen.now).card.en.model.earnBack).toMatchObject({ fresh: { text: strings.en["home.earnback.fresh"] }, windowStart: wp03HabitInputs(decEntry).earnBackDeclined });
    expect(buildCase(decEntry, { habit: wp03HabitInputs(decEntry) }).home(decOpen.now).card.en.model.earnBack).toBeNull();

    for (const id of ["ls-e-elsewhere-self", "ls-e-elsewhere-child"]) {
      const c = caseOf(byId(id));
      expect(c.home(c.now).card.en.model.dayState).toBe("DAY-OPEN");
      expect(c.home(c.now).card.en.model.message.key).toMatch(/^home\.open/);
      expect(elsewhereBackShows({ elsewhere: addDays(c.today, -1), today: c.today, doneToday: true, closedFor: null })).toBe(true);
    }
  });

  it("WP-07 off-app & Show streak; WP-04 widget rest, day_off, tier, tz, monotonic tier, and retired faces", () => {
    const withToday = (f: Fixture, offApp: boolean): Fixture => ({ ...f, id: `${f.id}+today${offApp ? "-offapp" : ""}`, history: [...f.history, { on: 0, status: "done", ...(offApp ? { offApp: true } : {}) }] });
    const mileFix = byId("cp2-offapp-milestone");
    const recited = buildCase(withToday(mileFix, false));
    const offApp = buildCase(withToday(mileFix, true));
    for (const l of LANGUAGES) {
      expect(recited.home(recited.now).card[l].model.message.key).toBe("home.milestone.plain");
      expect(recited.widgetAt(l, recited.now)!.state).toBe("milestone");
      const card = offApp.home(offApp.now).card[l];
      expect(card.view).toMatchObject({ dayState: "DAY-DONE", flags: { offApp: true, milestone: false, lifetimeMilestone: false } });
      expect(card.model.message).toEqual({ key: "home.done", text: strings[l]["home.done"] });
      expect([card.model.zayt?.pose, card.model.offApp, offApp.widgetAt(l, offApp.now)!.state]).toEqual(["done", null, "done"]);
    }
    expect(offApp.home(offApp.now).card.en.view.facts.streak).toBe(7);

    const lateFix = byId("cp3-offapp-2345-stake");
    const lateOpen = caseOf(lateFix);
    const lateDone = buildCase(withToday(lateFix, true));
    expect(lateOpen.now.getTime()).toBeGreaterThanOrEqual(lateOpen.oracle.Rday.getTime());
    for (const l of LANGUAGES) {
      expect(lateOpen.widgetAt(l, lateOpen.now)!).toMatchObject({ state: "rest", level: "rest", scene: "midnight", pose: "sit_halo", flame: "unlit" });
      const offer = lateOpen.home(lateOpen.now).card[l].model.offApp!;
      expect([offer.today?.text, offer.done.text, offer.undo.text]).toEqual([strings[l]["home.offapp"], strings[l]["home.offapp.done"], strings[l]["home.offapp.undo"]]);
      const card = lateDone.home(lateDone.now).card[l];
      expect([card.view.dayState, card.model.message.key, lateDone.widgetAt(l, lateDone.now)!.state]).toEqual(["DAY-DONE", "home.done", "done"]);
      expect(card.model.zayt?.mood).not.toBe("eager");
    }
    expect(lateDone.home(lateDone.now).card.en.view.facts.stake).toBe("none");

    const phrases = LANGUAGES.flatMap((l) => [strings[l]["home.offapp"], strings[l]["home.offapp.done"]]);
    const found: string[] = [];
    for (const f of fixtures) {
      const c = caseOf(f);
      for (const t of [...c.slots.flatMap((s) => LANGUAGES.map((l) => s.text[l])), ...LANGUAGES.flatMap((l) => c.widget[l].entries.map((e) => e.line ?? ""))]) {
        if (phrases.some((p) => t.includes(p))) found.push(`${f.id}: ${t}`);
      }
    }
    expect(found).toEqual([]);

    const hidden = caseOf(byId("cp3-show-streak-off-grace"));
    const stakeKeys = /^home\.(open\.graceStake|open\.evening|makeup\.stake|makeup\.grace|title$|lifetime$|near|eve$|milestone$)/;
    for (const at of hidden.homeInstants.filter((t) => t.getTime() < hidden.endOfToday.getTime())) {
      for (const l of LANGUAGES) {
        const card = hidden.home(at).card[l];
        expect(card.view.evening === "graceStake" || card.view.evening === "streakStake").toBe(false);
        expect([card.view.facts.stake, card.model.title.key]).toEqual(["none", "home.title.plain"]);
        expect(card.model.keys.filter((k) => stakeKeys.test(k))).toEqual([]);
        expect(card.model.zayt?.mood).not.toBe("eager");
      }
    }
    for (const l of LANGUAGES) for (const e of hidden.widgetToday[l]) expect(["eager", "last"]).not.toContain(e.level);

    const paused = caseOf(byId("cp2-kept-today-after-pause"));
    expect(paused.widgetAt("en", paused.now)!).toMatchObject({ state: "day_off", scene: "calm", pose: "sit", flame: "outline", line: strings.en["w.dayoff"], tap: "home" });
    expect(paused.widgetAt("ar", paused.now)!.line).toBe(strings.ar["w.dayoff"]);

    for (const e of caseOf(byId("cp2-tier5-run-ends")).widgetToday.en) expect(e).toMatchObject({ state: "fresh_start", count: "0", tier: 4, flame: "unlit" });

    const tz = caseOf(byId("v2-tz-change"));
    expect(selectWidgetEntry(tz.widget.en, tz.now.getTime(), false)).toEqual({ kind: "neutral", reason: "zone" });
    expect(selectWidgetEntry(tz.widget.en, tz.now.getTime(), true).kind).toBe("entry");

    const poses: readonly string[] = WIDGET_POSES;
    const scenes: readonly string[] = WIDGET_SCENES;
    for (const face of ["worried", "anxious", "panicked", "wistful", "startled", "flustered"] as const) {
      expect(poses).toContain(face);
      expect(poseFamily(face)).toBe("deadline");
    }
    for (const face of ["relieved", "lonely", "fretful", "nervous", "frantic", "impatient"]) {
      expect([face, poses.includes(face), poses.includes(`${face}_halo`)]).toEqual([face, false, false]);
    }
    expect(scenes).not.toContain("dawn_red");
    const widgetProblems: string[] = [];
    const HOUR = 60 * MINUTE;
    for (const f of fixtures) {
      const c = caseOf(f);
      const kind = c.oracle.eveningKind;
      const stakeKind = kind === "streakStake" || kind === "graceStake";
      const times = engagementTimes(engagementClockOf(c.planner), c.today);
      const eagerStart = Math.min(times.eveningAt?.getTime() ?? Infinity, times.sleepDayAt.getTime() - 2 * HOUR);
      const capped = f.profile === "child" || f.showStreak === false;
      for (const l of LANGUAGES) {
        const timeline = c.widget[l];
        try {
          serializeWidgetTimeline(timeline);
        } catch (err) {
          widgetProblems.push(`${f.id} ${l}: serializeWidgetTimeline threw ${String(err)}`);
        }
        const perDay = new Map<string, number>();
        const entries = timeline.entries;
        for (let i = 0; i < entries.length; i += 1) {
          const e = entries[i];
          const dayKey = c.clock.dateOf(new Date(e.startsAt));
          perDay.set(dayKey, (perDay.get(dayKey) ?? 0) + 1);
          if (i > 0 && e.tier < entries[i - 1].tier) widgetProblems.push(`${f.id} ${l}: non-monotonic tier`);
          if (l === "en" && (!poses.includes(e.pose ?? "rest") || !scenes.includes(e.scene))) {
            widgetProblems.push(`${f.id}: invalid pose/scene ${e.pose}/${e.scene}`);
          }
          if (capped && l === "en" && (e.level === "eager" || e.level === "last")) {
            widgetProblems.push(`${f.id}: capped fixture escalated to ${e.level}`);
          }
        }
        if (Math.max(...perDay.values()) > WIDGET_MAX_DAY_ENTRIES) {
          widgetProblems.push(`${f.id} ${l}: exceeded WIDGET_MAX_DAY_ENTRIES`);
        }
        for (const entry of c.widgetToday[l]) {
          if (entry.level !== "eager") continue;
          const where = `${f.id} ${l} ${new Date(entry.startsAt).toISOString()}`;
          if (!(stakeKind || entry.state === "make_up")) widgetProblems.push(`${where}: unexpected eager`);
          if (entry.state !== "make_up" && !(entry.startsAt >= Math.min(eagerStart, c.now.getTime()))) {
            widgetProblems.push(`${where}: eager before start`);
          }
        }
      }
      if (stakeKind && c.now.getTime() < eagerStart && eagerStart < times.sleepDayAt.getTime() - HOUR) {
        const entry = c.widgetAt("en", new Date(eagerStart))!;
        if (entry.level !== "eager" || entry.state !== "open_evening") {
          widgetProblems.push(`${f.id}: expected eager open_evening, got ${entry.level} ${entry.state}`);
        }
      }
    }
    expect(widgetProblems).toEqual([]);
  });
});

describe("WP-21 links, WP-19 month ring & WP-12 comeback ladder", () => {
  const buddyRows = (f: Fixture, statuses: Record<number, HabitDay["status"]>, extra: Partial<Parameters<typeof linkDayRows>[0]> = {}) => {
    const c = caseOf(f);
    const days: HabitDay[] = Object.entries(statuses).map(([o, status]) => ({ localDate: addDays(c.today, Number(o)), status, fullMet: false }));
    return { c, rows: linkDayRows({ days, today: c.today, pause: null, rest: null, makeUpPending: false, recitedToday: false, ...extra }) };
  };
  const buddyLink = (o: Partial<LinkView> = {}): LinkView => ({
    id: "00000000-0000-4000-8000-000000000001", kind: "buddy", role: "buddy", name: "Maryam", child: false,
    otherKeptToday: true, recitedToday: null, together: null, otherStreak: null, shareKept: true, shareTogether: true,
    cheersIn: [], cheersSent: [], createdAt: "2026-01-01T00:00:00Z", ...o,
  });
  const evKind = (plan: ReturnType<typeof planNotifications>, date: LocalDate) => plan.evenings.find((i) => i.localDate === date)?.kind ?? null;

  it("WP-21: excused, rest-day, time-zones, cheers, child-parent, pause-60, together-30 break", () => {
    const excused = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [i - 5, "excused" as const]));
    const ex = buddyRows(byId("cp2-buddy-excused-6"), excused);
    expect(ex.rows.filter((r) => r.local_date < ex.c.today && r.local_date >= addDays(ex.c.today, -5)).every((r) => r.state === "kept")).toBe(true);
    expect(ex.rows.find((r) => r.local_date === ex.c.today)?.state).toBe("open");
    expect(buddiesKeptToday([buddyLink({ otherKeptToday: false })], new Set())).toEqual([]);
    expect(evKind(planNotifications({ ...ex.c.planner, buddy: null }), ex.c.today)).not.toBe("buddy");

    const rdFix = byId("cp2-buddy-rest-day");
    const rdc = caseOf(rdFix);
    expect(buddyRows(rdFix, { 0: "paused", [-1]: "done" }, { rest: { from: addDays(rdc.today, -30), weekdays: [weekdayOf(rdc.today) as Weekday], previous: null } }).rows.find((r) => r.local_date === rdc.today)?.state).toBe("open");
    expect(evKind(planNotifications({ ...rdc.planner, buddy: null }), rdc.today)).not.toBe("buddy");
    expect(evKind(planNotifications({ ...rdc.planner, buddy: { name: "Maryam", togetherDays: null } }), rdc.today)).toBe("buddy");

    const tz = buddyRows(byId("cp2-buddy-time-zones"), { 0: "done" });
    expect(tz.rows.at(-1)).toMatchObject({ local_date: tz.c.today, state: "kept", final: false });
    const buddyToday = tz.c.clock.dateOf(tz.c.now) === tz.c.today ? tz.c.today : addDays(tz.c.today, -1);
    expect(linkDayRows({ days: [], today: buddyToday, pause: null, rest: null, makeUpPending: false, recitedToday: false }).at(-1)?.local_date).toBe(buddyToday);

    const late = caseOf(byId("cp2-cheer-after-r"));
    const atLate = late.clock.at(late.today, 23 * 60 + 30);
    const cheerPlan = planNotifications({ ...late.planner, now: atLate, cheer: { kind: "cheer", buddy: "Maryam", localDate: late.today } });
    expect([cheerPlan.cheerPlaced, cheerPlan.slots.length, cheerPlan.slots.some((s) => s.cheer)]).toEqual([false, planNotifications({ ...late.planner, now: atLate }).slots.length, false]);

    const fin = caseOf(byId("cp2-cheer-to-finished"));
    expect(cheersToday([buddyLink({ cheersIn: [{ kind: "wave", localDate: fin.today, at: fin.clock.at(fin.today, 20 * 60).toISOString() }] })], { today: fin.today, dateOf: (w) => fin.clock.dateOf(w) })).toHaveLength(1);
    expect(planNotifications({ ...fin.planner, cheer: { kind: "wave", buddy: "Maryam", localDate: fin.today } }).cheerPlaced).toBe(false);

    expect(byId("cp2-child-parent-link").profile).toBe("child");
    const parent = buddyLink({ kind: "parent", role: "child", name: "Ahmad", otherKeptToday: null });
    expect(linksFor({ mode: "device", userId: null, fetchedAt: "2026-01-01T00:00:00Z", links: [parent] }, { userId: null, child: true })).toEqual([parent]);
    expect(linksFor({ mode: "account", userId: "u", fetchedAt: "2026-01-01T00:00:00Z", links: [buddyLink(), parent] }, { userId: "u", child: true }).map((i) => i.kind)).toEqual(["parent"]);
    expect(linkOffers({ links: [], child: true, signedIn: false })).toMatchObject({ buddy: false, parentCode: true });
    expect(cheerChoices(parent, true)).toEqual([]);

    const p60Fix = byId("cp3-buddy-pause-60");
    const p60c = caseOf(p60Fix);
    const p60 = buddyRows(p60Fix, Object.fromEntries(Array.from({ length: 61 }, (_, i) => [i - 60, "paused" as const])), { pause: { start: addDays(p60c.today, -60), end: p60c.today } });
    expect(p60.rows.every((r) => r.state === "held")).toBe(true);
    expect(p60.rows.filter((r) => !r.final).map((r) => r.local_date)).toEqual([p60c.today]);

    const t30Fix = byId("cp3-buddy-together-30-break");
    const t30c = caseOf(t30Fix);
    const missed = addDays(t30c.today, -4);
    const done = Object.fromEntries(Array.from({ length: 29 }, (_, i) => [i - 29, "done" as const]));
    delete done[-4];
    expect(buddyRows(t30Fix, done).rows.find((r) => r.local_date === missed)).toMatchObject({ state: "open", final: true });
    expect(buddyRows(t30Fix, { ...done, [-4]: "earned_back" }).rows.find((r) => r.local_date === missed)).toMatchObject({ state: "kept", final: true });
    for (const l of LANGUAGES) expect(strings[l]["link.together.hold"]).not.toMatch(/miss|excus|فات|عذر/i);
  });

  it("WP-19: impossible month target, Hijri month count, monthly excuse across week boundary", () => {
    const monthOf = (f: Fixture, hijri?: (d: LocalDate) => ReturnType<typeof hijriDateOf>) => {
      const c = caseOf(f);
      return monthGoalForSettings({
        days: c.days, date: c.today, language: "en", hijri,
        settings: { ...parseHabitSettings(new Map()), monthGoal: f.future.monthGoal as number, monthCalendar: f.future.monthCalendar === "hijri" ? "hijri" : "gregorian", setupDate: f.setupDaysAgo !== undefined ? addDays(c.today, -f.setupDaysAgo) : null },
      })!;
    };
    expect(monthOf(byId("cp3-month-impossible-day-12"))).toMatchObject({ planned: 31, target: 25, count: 4, stillPossible: false, finishStrong: { k: 16, m: 20 } });
    const hf = byId("cp2-hijri-month-8-missed");
    if (hijriDateOf(hf.today)) expect(monthOf(hf, hijriDateOf)).toMatchObject({ calendar: "hijri", count: 22, planned: 30, target: 24 });

    const wc = caseOf(byId("v2-monthly-excuse-week-boundary"));
    const days = toDayMap(wc.days);
    for (const ws of [3, 4]) {
      const firstOf = (d: LocalDate) => addDays(d, -((weekdayOf(d) - ws + 7) % 7));
      const [before, after] = [firstOf(addDays(wc.today, -9)), firstOf(addDays(wc.today, -4))];
      expect(after).toBe(addDays(before, 7));
      expect([isFullWeek(days, before), isFullWeek(days, after), countFullWeeks(days, wc.today, ws)]).toEqual([true, true, 2]);
    }
  });

  it("WP-12: comeback ladder, landmarks, stop notes, child-eligible notes, and Hijri offset", () => {
    const variants = (prefix: string) => fixtures.filter((e) => e.id === prefix || e.id.startsWith(`${prefix}-`));
    const ladder = (c: Case, last: LocalDate) =>
      c.slots.filter(({ slot }) => slot.localDate < addDays(c.today, 7) && (slot.type === "comeback" || slot.type === "quiet_notice"))
        .map(({ slot }) => [diffDays(last, slot.localDate), slot.type, familyOf(slot.templateId)]);

    for (const f of variants("ls7-away-20")) expect(ladder(caseOf(f), addDays(f.today, -20))).toEqual([[21, "comeback", "comeback14"]]);
    for (const f of variants("ls8-away-40")) {
      const c = caseOf(f);
      const sent = ladder(c, addDays(c.today, -40));
      expect(sent).toHaveLength(1);
      expect(sent[0][2]).toBe("landmark");
      const slot = c.slots.find(({ slot }) => slot.type === "comeback")!.slot;
      expect([slot.vars.occasion, c.clock.weekdayOf(slot.localDate)]).toEqual(["week", c.planner.weekStart]);
      expect(COPY_META[slot.templateId as keyof typeof COPY_META]).not.toHaveProperty("adult");
    }
    for (const f of variants("ls10-quiet")) expect(caseOf(f).slots).toEqual([]);

    const m7 = caseOf(byId("probe-missed7"));
    expect(ladder(m7, addDays(m7.today, -8))).toEqual([[10, "comeback", "comeback7"], [14, "comeback", "comeback14"]]);

    const never = caseOf(byId("probe-never-active-backoff"));
    const habit = { ...never.planner.habit, hasPlan: true };
    const quiet = planNotifications({ ...never.planner, habit, startSince: never.planner.setupDate });
    expect([quiet.lifecycle, quiet.slots]).toEqual(["LS-10", []]);
    const stop = planNotifications({ ...never.planner, habit, startSince: addDays(never.today, -25), showZayt: true });
    expect(stop.slots.filter((s) => s.type === "quiet_notice").map((s) => [s.localDate, s.templateId, s.largeIcon])).toEqual([[addDays(never.today, 2), "notifTQuietStopStartP", undefined]]);
    expect(stop.slots.filter((s) => s.localDate > addDays(never.today, 2))).toEqual([]);

    const childGap = caseOf(byId("cp3-child-gap-10"));
    const cbs = childGap.slots.filter(({ slot }) => slot.type === "comeback");
    expect(cbs.map(({ slot }) => diffDays(addDays(childGap.today, -10), slot.localDate))).toEqual([14, 21]);
    for (const { slot } of cbs) expect(COPY_META[slot.templateId as keyof typeof COPY_META]).not.toHaveProperty("adult");

    const ho = caseOf(byId("v2-hijri-offset"));
    expect(hijriDateOf("2027-02-08")).toEqual({ year: 1448, month: 9, day: 1 });
    expect([seasonOnDate(ho.today, 0), seasonOnDate(ho.today, 1)]).toEqual([null, "ramadan"]);
    expect(adjustedHijriDateOf(ho.today, 1)).toEqual({ year: 1448, month: 9, day: 1 });
  });
});

describe("pending behavior, turned on by later packages", () => {
  for (const fixture of fixtures) {
    for (const pending of fixture.pending) {
      it.todo(`${pending.wp} ${fixture.id}: ${pending.rule}${pending.expect !== undefined ? ` (expect ${JSON.stringify(pending.expect)})` : ""}`);
    }
  }
  it.todo("WP-18 P-17: the evening kind is stored in engagement_log per date and read through settleEveningKind by the notification, widget, Home and session end");
});

describe("GR1-01 honesty and coherence & GR2-01 one step, one month, one season", () => {
  const PLAN = { method: "standard", unit: "page", newPerDay: 0.5, studyDays: [0, 1, 2, 3, 4, 5, 6] } as const;
  const MEMORIZE: StudyStep = { kind: "memorize", href: "/hifz/memorize" };
  const pages = { kind: "pages" as const, pagesLeft: 0, minutesLeft: 0, reviewLeft: false };
  const homeStepAt = (c: Case, at: Date) => c.homeCard(at, "en").view.step.step ?? fullMinimum(c.fixture.minimum, "page");
  const stepSlots = (c: Case) => c.plan.slots.filter((s) => WIRD_TYPES.has(s.type) && typeof s.vars.step === "string");

  it("keeps the half-Quran and year badges tied to mastered juz and streak days in both languages", () => {
    for (const [id, target] of [["fifteen_juz_completed", 15], ["streak_365", 365]] as const) {
      const badge = getAchievementDefinition(id)!;
      expect(badge.target).toBe(target);
      expect(celebrationTier(id)).toBe("special");
      for (const language of LANGUAGES) {
        const copy: Readonly<Record<string, string>> = strings[language];
        expect(copy[badge.descriptionKey]).toContain(formatNumber(target, language));
      }
    }
  });

  it("shows a zero longest streak for an empty recap year, including on its share card", () => {
    const figures = recapFiguresOf({
      days: [],
      anniversary: "2026-11-12",
      rules: DEFAULT_HABIT_RULES,
      monthOf: (d) => ({ id: d.slice(0, 7), value: d.slice(0, 7) }),
      pagesReviewed: 0,
      juzCompleted: 0,
    });
    for (const language of LANGUAGES) {
      const lines = recapLines(figures, { showStreak: true, language });
      const longest = lines.find((item) => item.key === "recap.longest");
      expect(longest?.text).toContain(formatNumber(0, language));
      expect(recapShareParts(lines, lines[0]).streak).toBe(longest?.text);
      expect(recapLines(figures, { showStreak: false, language }).map((item) => item.key)).toEqual(["recap.days"]);
    }
  });

  it("GR1-01: return strip parity, recap year/share rules, no rankings, and studyNarrowedToday", () => {
    const ids = ["probe-returning", "ls9-returning-self", "ls9-returning-child", "v2-hard-return"];
    let checked = 0;
    for (const fixture of fixtures.filter((i) => ids.includes(i.id))) {
      for (const now of [fixture.now, "05:00"]) {
        const c = buildCase({ ...fixture, now });
        for (const { slot } of c.slots.filter(({ slot }) => familyOf(slot.templateId) === "returning")) {
          const home = { en: c.homeCard(slot.at, "en").model.week, ar: c.homeCard(slot.at, "ar").model.week };
          const zayt = { en: renderNotification({ ...slot, templateId: "notifTRetZ6" }, "en", () => null).body, ar: renderNotification({ ...slot, templateId: "notifTRetZ6" }, "ar", () => null).body };
          expect(home.en?.label.text).toMatch(/^Day \d+ back$/);
          expect(/^Day (\d+) /.exec(zayt.en)?.[1]).toBe(/^Day (\d+) /.exec(home.en!.label.text)?.[1]);
          expect(zayt.ar.startsWith(home.ar!.label.text)).toBe(true);
          expect(`${zayt.en} ${zayt.ar}`).not.toMatch(/new run|السلسلة الجديدة/);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(4);

    const anniv = "2026-11-12";
    const days: HabitDay[] = Array.from({ length: 400 }, (_, i) => ({ localDate: addDays(anniv, i - 400), status: i % 5 === 0 ? "grace" : "done", fullMet: false }));
    const figures = recapFiguresOf({ days, anniversary: anniv, rules: DEFAULT_HABIT_RULES, monthOf: (d) => ({ id: d.slice(0, 7), value: d.slice(0, 7) }), pagesReviewed: 0, juzCompleted: 0 });
    expect(figures.wirdDays).toBeLessThan(figures.longest);
    for (const l of LANGUAGES) {
      const lines = recapLines(figures, { showStreak: true, language: l });
      const longest = lines.find((i) => i.key === "recap.longest")!;
      expect(longest.text.startsWith(l === "en" ? "Longest streak in your year: " : "أطول سلسلة في عامك: ")).toBe(true);
      expect(longest.text).toContain(formatNumber(figures.longest, l));
      expect(longest.note).toBe(strings[l]["recap.streakNote"]);
      const dLine = lines.find((i) => i.key === "recap.days")!;
      expect(recapShareParts(lines, dLine)).toEqual({ headline: dLine.text, streak: longest.text });
      expect(recapShareParts(lines, longest)).toEqual({ headline: longest.text, streak: null });
      const hidden = recapLines(figures, { showStreak: false, language: l });
      expect(hidden.map((i) => i.key)).not.toContain("recap.longest");
      expect(recapShareParts(hidden, hidden[0]).streak).toBeNull();

      const map = strings[l] as Readonly<Record<string, string>>;
      expect(Object.keys(map).filter((k) => k.startsWith("achievementRarity."))).toEqual([]);
      expect(map.boardSubtitle).not.toMatch(/rank|consisten|مرتبة|المواظبة/i);
    }

    const own = { calmEvenings: false, zaytTalks: true, zaytSounds: true };
    expect(studyNarrowedToday({ calmEvenings: true, zaytTalks: true, zaytSounds: false, ownChoices: own })).toEqual({ calmEvenings: true, zaytTalks: false, zaytSounds: true });
    expect(studyNarrowedToday({ ...own, ownChoices: own })).toEqual({ calmEvenings: false, zaytTalks: false, zaytSounds: false });
    expect(studyNarrowedToday({ calmEvenings: true, zaytTalks: false, zaytSounds: false })).toEqual({ calmEvenings: false, zaytTalks: false, zaytSounds: false });
  });

  it("GR2-01: new user days 1..7 step parity, review/cards step parity, welcomeBack, nothing due, Ramadan offer, replan", () => {
    const start = "2026-11-12";
    const map = new Map<LocalDate, Case>();
    for (let d = 1; d <= 7; d += 1) {
      const today = addDays(start, d - 1);
      const f: Fixture = { ...byId("probe-day0"), id: `gr2-new-user-day${d}`, today, now: "03:00", setupDaysAgo: d - 1, history: d > 1 ? [{ from: -(d - 1), to: -1, status: "done" }] : [], plan: pages };
      map.set(today, buildCase(f, { study: { step: d === 1 ? MEMORIZE : { kind: "review", href: "/hifz/review" }, newLinesLeft: 7, plan: PLAN, hasMemorized: d > 1 } }));
    }
    let checked = 0;
    for (const c of map.values()) {
      for (const slot of stepSlots(c)) {
        const home = map.get(slot.localDate);
        if (!home || (slot.localDate !== c.today && (c.planner.hasMemorized ?? true) !== home.planner.hasMemorized)) continue;
        const want = homeStepAt(home, slot.at);
        expect({ id: c.fixture.id, date: slot.localDate, type: slot.type, step: decodeStep(slot.vars.step) }).toEqual({ id: c.fixture.id, date: slot.localDate, type: slot.type, step: want });
        const text = renderSlot(slot);
        for (const l of LANGUAGES) {
          const key = templateById(slot.templateId)?.key;
          if (key && (strings[l] as Readonly<Record<string, string>>)[key]?.includes("{{step}}")) expect(text[l].replace(/[\u2066-\u2069]/g, "")).toContain(formatStep(want, l));
        }
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(7);
    expect(new Set(stepSlots(map.get(start)!).map((s) => s.vars.step))).toEqual(new Set(["newLines:7"]));
    expect(new Set(stepSlots(map.get(addDays(start, 2))!).map((s) => s.vars.step))).toEqual(new Set(["pages:1"]));

    for (const [step, expected] of [
      [{ kind: "review", href: "/hifz/review" } as StudyStep, { unit: "pages", pages: 1 }],
      [{ kind: "cards", href: DAILY_SESSION_HREF } as StudyStep, { unit: "minutes", minutes: 5 }],
    ] as const) {
      const c = buildCase({ ...byId("probe-streak2"), id: "gr2-step-day", plan: pages }, { study: { step, newLinesLeft: 0, plan: PLAN, hasMemorized: true } });
      const today = stepSlots(c).filter((s) => s.localDate === c.today);
      expect(today.length).toBeGreaterThan(0);
      for (const s of today) expect([decodeStep(s.vars.step), homeStepAt(c, s.at)]).toEqual([expected, expected]);
    }

    const awayFix: Fixture = { ...fixtures.find((e) => e.id.startsWith("ls7-away-20") && e.profile === "self")!, plan: pages };
    const study = { step: { kind: "review", href: "/hifz/review" } as StudyStep, newLinesLeft: 0, plan: PLAN, hasMemorized: true };
    const without = buildCase(awayFix, { study });
    expect(without.homeCard(without.now, "en").model.message.text).toBe("A new streak starts today. All it takes: 1 page.");
    const withWb = buildCase(awayFix, { study, welcomeBack: true });
    for (const l of LANGUAGES) {
      expect(withWb.homeCard(withWb.now, l).model.message).toEqual({ key: "home.fresh.plain", text: strings[l]["home.fresh.plain"] });
      expect(withWb.homeCard(withWb.now, l).model.message.text).not.toMatch(/page|minute|صفح|دقائق|دقيقة/);
    }

    const ndFix: Fixture = { ...byId("probe-streak2"), id: "gr2-nothing-due", now: "10:00", plan: pages };
    const nd = buildCase(ndFix, { study: { step: { kind: "home", reason: "done" }, newLinesLeft: 0, plan: PLAN, hasMemorized: true } });
    let ndChecked = 0;
    for (const at of nd.homeInstants) {
      for (const l of LANGUAGES) {
        const card = nd.homeCard(at, l);
        if (card.view.dayState !== "DAY-OPEN" || card.model.message.key === "home.open.rest" || stakeLine(card.view.deadline, card.view.evening, at)) continue;
        expect(card.model.message).toEqual({ key: "home.open.nothingDue", text: strings[l]["home.open.nothingDue"] });
        ndChecked += 1;
      }
    }
    expect(ndChecked).toBeGreaterThan(4);
    expect(buildCase(ndFix, { study: { step: MEMORIZE, newLinesLeft: 7, plan: PLAN, hasMemorized: true } }).homeCard(nd.now, "en").model.message.text).toContain("7 new lines");

    expect([1, 2, 7].map(ramadanOfferKey)).toEqual(["notifRamadanOffer", "notifRamadanOffer", "notifRamadanOffer"]);
    expect([8, 25, 30].map(ramadanOfferKey)).toEqual(["notifRamadanOfferRest", "notifRamadanOfferRest", "notifRamadanOfferRest"]);
    for (const l of LANGUAGES) {
      expect(strings[l].notifRamadanOfferRest).not.toMatch(/has begun|أقبل/);
      expect(COPY_META.notifRamadanOfferRest).toBeDefined();
    }
    expect(strings.en.notifRamadanOfferRest).toBe("For the rest of Ramadan, would you like your wird reminder after Taraweeh or before Suhoor?");

    const repFix: Fixture = { ...byId("probe-streak2"), id: "gr2-replan", plan: pages };
    const repBefore = buildCase(repFix, { study: { step: { kind: "review", href: "/hifz/review" }, newLinesLeft: 0, plan: PLAN, hasMemorized: true } });
    const first = stepSlots(repBefore).find((s) => s.localDate === repBefore.today)!;
    expect(decodeStep(first.vars.step)).toEqual({ unit: "pages", pages: 1 });
    const repAfter = planNotifications({
      ...repBefore.planner,
      todayStep: describeStep({ study: { step: MEMORIZE }, minimum: repFix.minimum, tally: { pageUnits: 0, countedMs: 0, memorizeStep: false }, planUnit: "page", newLines: 7 }),
      preferredTemplates: new Map([[`${first.type}|${first.localDate}`, first.templateId]]),
    });
    const again = repAfter.slots.find((s) => s.type === first.type && s.localDate === first.localDate)!;
    expect([again.templateId, decodeStep(again.vars.step)]).toEqual([first.templateId, { unit: "newLines", lines: 7 }]);
  });

  it.each(["cp3-london-winter-stake", "times-stake-none-1221-r2300", "cp2-steady-2-grace-open-evening"])(
    "%s with nothing due: deadline stays on Home and reminders name a step iff Home names the stake",
    (id) => {
      const c = buildCase({ ...byId(id), id: `gr2-done-${id}`, now: "03:00", plan: pages }, { study: { step: { kind: "home", reason: "done" }, newLinesLeft: 0, plan: PLAN, hasMemorized: true } });
      const minimum = fullMinimum(c.fixture.minimum, "page");
      const STAKE_KEY = { grace: "home.open.graceStake", streak: "home.open.evening" } as const;
      const homeKey = (at: Date) => { const card = c.homeCard(at, "en"); return { card, stake: card.view.dayState === "DAY-OPEN" ? stakeLine(card.view.deadline, card.view.evening, at) : null }; };
      let stakes = 0;
      for (const at of c.homeInstants) {
        const { card, stake } = homeKey(at);
        if (card.view.dayState !== "DAY-OPEN" || card.model.message.key === "home.open.rest") continue;
        expect({ at: at.toISOString(), key: card.model.message.key }).toEqual({ at: at.toISOString(), key: stake ? STAKE_KEY[stake] : "home.open.nothingDue" });
        if (stake) { stakes += 1; expect(card.model.message.text).toContain(formatStep(minimum, "en")); }
      }
      expect(stakes).toBeGreaterThan(0);
      let [named, plain] = [0, 0];
      for (const slot of c.plan.slots.filter((i) => WIRD_TYPES.has(i.type) && i.localDate === c.today)) {
        const { card, stake } = homeKey(slot.at);
        expect({ type: slot.type, at: slot.at.toISOString(), step: slot.vars.step === undefined ? null : decodeStep(slot.vars.step) }).toEqual({ type: slot.type, at: slot.at.toISOString(), step: stake ? minimum : null });
        if (stake) { named += 1; expect(card.model.message.key).toBe(STAKE_KEY[stake]); }
        else { plain += 1; const k = templateById(slot.templateId)?.key; expect(k ? (strings.en as Readonly<Record<string, string>>)[k] : "").not.toContain("{{step}}"); }
      }
      expect(named).toBeGreaterThan(0);
      expect(plain).toBeGreaterThan(0);
    },
  );

  it("settles month calendar once from first language so both locales' recaps name the same month", async () => {
    const store = await openOutboxDatabase();
    try {
      const unset = parseHabitSettings(new Map());
      expect(unset.monthCalendar).toBeNull();
      expect(await settleMonthCalendar(store.db, unset, "ar")).toBe("hijri");
      expect(await settleMonthCalendar(store.db, unset, "en")).toBe("hijri");
      const settled = await readHabitSettings(store.db);
      expect(settled.monthCalendar).toBe("hijri");
      await writeUserSetting(store.db, "habit_month_calendar", "gregorian");
      expect(await settleMonthCalendar(store.db, await readHabitSettings(store.db), "ar")).toBe("gregorian");

      const anniv = "2026-11-12";
      const days: HabitDay[] = Array.from({ length: 360 }, (_, i) => ({ localDate: addDays(anniv, i - 360), status: i % 3 === 0 || (i > 100 && i < 130) ? "done" : "grace", fullMet: false }));
      const lines = LANGUAGES.map((language) => {
        const cal = effectiveMonthCalendar(settled, language, true);
        const figures = recapFiguresOf({
          days, anniversary: anniv, rules: DEFAULT_HABIT_RULES, pagesReviewed: 0, juzCompleted: 0,
          monthOf: (d) => { const h = cal === "hijri" ? hijriDateOf(d) : null; return h ? { id: `h:${h.year}-${h.month}`, value: h.month, calendar: "hijri" as const } : { id: `g:${d.slice(0, 7)}`, value: d.slice(0, 7), calendar: "gregorian" as const }; },
        });
        return { figures, line: recapLines(figures, { showStreak: true, language }).find((i) => i.key.startsWith("recap.bestMonth"))! };
      });
      expect(lines[0].figures.bestMonth).toEqual(lines[1].figures.bestMonth);
      expect(lines[0].figures.bestMonth?.calendar).toBe("hijri");
      expect(lines[0].line.text.startsWith("Best Hijri month: ")).toBe(true);
      expect(lines[1].line.text.startsWith("أفضل شهر هجري: ")).toBe(true);
      const gregorian = { ...lines[0].figures, bestMonth: { month: "May", count: 20, calendar: "gregorian" as const } };
      expect(recapLines(gregorian, { showStreak: true, language: "en" }).find((i) => i.key === "recap.bestMonth")?.text).toBe("Best month: May, 20 wird days");
      expect(recapLines({ ...gregorian, bestMonth: { ...gregorian.bestMonth, month: "مايو" } }, { showStreak: true, language: "ar" }).find((i) => i.key === "recap.bestMonth")?.text).toBe("أفضل شهر ميلادي: مايو (٢٠ من أيام الوِرد)");
    } finally {
      await store.close();
    }
  });
});
