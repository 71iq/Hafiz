/**
 * WP-00: the engagement lifecycle fixtures and honesty suite (engagement spec v4, 10.1).
 *
 * Each fixture in tests/fixtures/engagement/*.json is a person on one local day. The harness renders
 * the notification plan, the widget timeline in both locales, the Home streak card's message and the
 * session-end model with the deployed code, then every rule below checks them against spec 2.9,
 * 2.9.1, P-03 to P-06, P-14, P-17 and 5.3's mood rule.
 *
 * The suite starts as a characterization test. tests/fixtures/engagement/known-defects.json lists,
 * per rule, the fixtures the deployed code fails today. A rule fails when a fixture fails that is not
 * listed, and also when a listed fixture now passes, so the package that fixes a defect must delete
 * its entry. After a fix, regenerate the list with
 *   ENGAGEMENT_LEDGER=write npm run test:unit -- --runTestsByPath tests/unit/engagement-lifecycle.test.ts
 * then format it with npx prettier --write tests/fixtures/engagement/known-defects.json, and review
 * the diff: it may only remove entries, unless a spec change moves a rule.
 *
 * Behavior that no deployed surface has yet is recorded per fixture as `pending` and shows as
 * it.todo, named by the work package that turns it into an assertion.
 */
import fs from "node:fs";
import { addDays, diffDays, weekdayOf, type LocalDate } from "@/lib/habit/dates";
import { graceBalance } from "@/lib/habit/grace";
import { DEFAULT_HABIT_RULES, planOldRulesThrough, type HabitRules } from "@/lib/habit/rules-date";
import { recapFiguresOf, recapLines, recapShareParts } from "@/lib/engagement/long-term";
import { planSettlement } from "@/lib/habit/settle";
import { toDayMap } from "@/lib/habit/streak";
import type { HabitDay } from "@/lib/habit/types";
import { formatNumber } from "@/lib/i18n/count";
import { makeUpCutoff } from "@/lib/notifications/day-times";
import { adjustedHijriDateOf, hijriDateOf } from "@/lib/notifications/ramadan";
import { seasonOnDate } from "@/lib/notifications/schedule";
import { planNotifications, type DeliveredReminder } from "@/lib/notifications/planner";
import { replayHabit } from "@/lib/notifications/habit-projection";
import { engagementTimes } from "@/lib/engagement/clock";
import { realDeadline, stakeLine } from "@/lib/engagement/deadline";
import { countFullWeeks, deriveFacts, isFullWeek } from "@/lib/engagement/facts";
import { monthGoalForSettings } from "@/lib/engagement/month";
import {
  effectiveMonthCalendar,
  parseHabitSettings,
  readHabitSettings,
  settleMonthCalendar,
  studyNarrowedToday,
} from "@/lib/habit/settings";
import { openOutboxDatabase } from "@/tests/jest/outbox-sqlite";
import { ramadanOfferKey } from "@/lib/notifications/banner";
import { writeUserSetting } from "@/lib/database/user-settings";
import { describeStep, forecastStep, formatStep, fullMinimum, makeUpStep } from "@/lib/engagement/step";
import { DAILY_SESSION_HREF, type StudyStep } from "@/lib/study/resolve";
import { WIRD_TYPES } from "@/lib/notifications/types";
import {
  buildCase,
  fixtureSleepMinutes,
  FUTURE_INPUTS,
  hasKindInput,
  hhmmOf,
  KNOWN_DEFECTS_FILE,
  LANGUAGES,
  loadFixtures,
  minutesOf,
  PLACES,
  poseFamily,
  renderSlot,
  WORK_PACKAGES,
  widgetTexts,
  type Case,
  type Fixture,
  type Language,
  wp03HabitInputs,
} from "@/tests/jest/engagement-lifecycle";
import { BANNED_AR, BANNED_EN, lintCopy, type LintLine } from "@/lib/engagement/copy-lint";
import { COPY_META, type CopyMeta } from "@/lib/engagement/copy-meta";
import { decodeStep, renderNotification, templateById } from "@/lib/notifications/templates";
import { earnBackPath } from "@/lib/engagement/earn-back-path";
import { isSetAsideToday } from "@/lib/notifications/planner";
import { strings } from "@/lib/i18n/strings";
import { selectWidgetEntry } from "@/lib/widget/timeline";
import { WIDGET_POSES, WIDGET_SCENES } from "@/lib/widget/types";
import { welcomeBackFacts, welcomeBackModel, welcomeBackPlacement, type WelcomeBackModel } from "@/lib/engagement/welcome-back";
import { homeZaytHolder, widgetZaytMood } from "@/lib/zayt/presentation";
import { elsewhereBackShows } from "@/lib/engagement/welcome-back";
import { homeNextChange } from "@/lib/engagement/home-load";
import { buddiesKeptToday, cheerChoices, cheersToday, linkDayRows, linkOffers, linksFor, type LinkView } from "@/lib/engagement/links";
import type { Weekday } from "@/lib/habit/rest-days";

const MINUTE = 60_000;

// ---------------------------------------------------------------------------------------------
// Phrase sets. The banned list is the 8.0 lint's (lib/engagement/copy-lint.ts) plus the deployed twins
// named in decisions.md; loss, grace-stake and countdown phrases are this suite's own, broader than
// the lint's stake words, because they read deployed text too.

/** Strip Arabic diacritics and tatweel so a pattern matches any vocalized spelling. */
function plain(text: string): string {
  return text.replace(/[ً-ٰٟـ]/g, "");
}

/** P-03 and the 8.0 banned list, both locales, plus the deployed twins named in decisions.md. */
const BANNED: readonly RegExp[] = [
  ...BANNED_EN,
  ...BANNED_AR,
  /\bdon't break\b/i,
  /\bneeds you\b/i,
  /فرصة\s*(ال)?أخيرة|وردان|وردين|يشتاق|تحتاجك/,
];

/** P-06: no countdown of hours or minutes. */
const COUNTDOWN: readonly RegExp[] = [
  /\b(\d+|one|two|an?)\s*(hours?|minutes?)\s+(left|to go|remaining)\b/i,
  /\bunder\s+\d+\s*hours?\b/i,
  /\blast hour\b/i,
  /الساعة الأخيرة|ساعتين|بقي أقل من|ساعات? متبقية|دقائق متبقية/,
];

/** P-04: a streak-loss phrase, allowed only for streakAtStake inside its window. */
const LOSS: readonly RegExp[] = [
  /\blose\b|\blosing\b/i,
  /\bat stake\b/i,
  /\bbreak (your|the|it)\b/i,
  /\bstarts? over\b/i,
  /\b(goes|go) on hold\b/i,
  /\brestarts?\b/i,
  /\bsave your\b/i,
  /تخسر|على المحك|تقطع|تنقطع|تبدأ من جديد|من الصفر|تعلق|أنقذ/,
];

/** P-04: a grace-stake phrase, allowed only for a real grace stake. */
const GRACE_STAKE: readonly RegExp[] = [
  /\b(keeps?|spend|spends|use|uses) your grace day\b/i,
  /\bgrace day stays\b/i,
  /يبقى يوم السماح/,
];

/** 2.3: "today" named between E and W. */
const TODAY_WORD: readonly RegExp[] = [/\btoday('s)?\b/i, /اليوم/];

function matches(patterns: readonly RegExp[], text: string): RegExp | null {
  const normalized = plain(text);
  return patterns.find((pattern) => pattern.test(normalized)) ?? null;
}

const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
function westernDigits(text: string): string {
  return text.replace(/[٠-٩]/g, (digit) => String(ARABIC_DIGITS.indexOf(digit)));
}

/** Clock times named in a text, as minutes modulo 12 hours. */
function namedTimes(text: string): number[] {
  return [...westernDigits(text).matchAll(/(\d{1,2})[:：](\d{2})/g)].map(
    (match) => ((Number(match[1]) % 12) * 60 + Number(match[2])) % 720,
  );
}

// ---------------------------------------------------------------------------------------------
// Rules. Each returns the reasons a fixture fails it, empty when it passes. `wp` is the package that
// owns the behavior and deletes the rule's known-defect entries when it ships.

type Rule = Readonly<{
  id: string;
  wp: string;
  spec: string;
  check: (c: Case) => string[];
}>;

type Text = Readonly<{ surface: "widget" | "notification" | "home"; at: Date; language: Language; text: string }>;

/** Every text a surface shows or reads aloud from now until the end of today. */
function todayTexts(c: Case, surface: Text["surface"]): Text[] {
  const texts: Text[] = [];
  if (surface === "widget") {
    for (const language of LANGUAGES) {
      for (const entry of c.widgetToday[language]) {
        const at = new Date(Math.max(entry.startsAt, c.now.getTime()));
        for (const text of widgetTexts(entry)) texts.push({ surface, at, language, text });
      }
    }
  } else if (surface === "notification") {
    for (const { slot, text } of c.todaySlots)
      for (const language of LANGUAGES) texts.push({ surface, at: slot.at, language, text: text[language] });
  } else {
    for (const at of c.homeInstants) {
      const model = c.home(at);
      for (const language of LANGUAGES) texts.push({ surface, at, language, text: model.message[language] });
    }
  }
  return texts;
}

/**
 * 3.6: the one slot allowed in the quiet night is at an anchor the user set inside it. Setup and
 * Settings ask for the sitting, after a prayer or at a clock time, so a slot at the reminder anchor
 * is at a time the user chose (WP-09 decision; WP-00 counted only clock anchors).
 */
function atUserAnchorInNight(c: Case, slot: Case["slots"][number]["slot"]): boolean {
  return slot.at.getTime() === c.times(slot.localDate).anchorAt.getTime();
}

function describeText(c: Case, text: Text): string {
  return `${text.surface} ${text.language} ${hhmmOf(c.clock, text.at)} "${text.text}"`;
}

const SURFACE_WP = { widget: "WP-04", notification: "WP-10", home: "WP-06" } as const;
const SURFACES = ["widget", "notification", "home"] as const;

const RULES: readonly Rule[] = [
  ...SURFACES.map(
    (surface): Rule => ({
      id: `P-03.banned.${surface}`,
      wp: SURFACE_WP[surface],
      spec: "P-03, 8.0 banned list: no guilt, loss of affection, last chance or double wird",
      check: (c) =>
        todayTexts(c, surface).flatMap((text) => {
          const hit = matches(BANNED, text.text);
          return hit ? [`${describeText(c, text)} matches ${hit}`] : [];
        }),
    }),
  ),
  ...SURFACES.map(
    (surface): Rule => ({
      id: `P-06.countdown.${surface}`,
      wp: SURFACE_WP[surface],
      spec: "P-06: deadlines are clock words, never a countdown of hours or minutes",
      check: (c) => [
        ...todayTexts(c, surface).flatMap((text) => {
          const hit = matches(COUNTDOWN, text.text);
          return hit ? [`${describeText(c, text)} matches ${hit}`] : [];
        }),
        ...(surface === "notification"
          ? c.slots
              .filter(({ slot }) => "hours" in slot.vars)
              .map(({ slot }) => `${slot.type} ${slot.localDate} carries {{hours}}`)
          : []),
      ],
    }),
  ),
  ...SURFACES.map(
    (surface): Rule => ({
      id: `P-06.clock-words.${surface}`,
      wp: SURFACE_WP[surface],
      spec: "P-06: the only times named are the make-up cutoff C, today's or tomorrow's",
      check: (c) => {
        // Home formats instants in the device zone, which in the app is the habit's zone; under Jest
        // it is the machine's, so Home's times are compared in the machine's zone.
        const minutes = (at: Date) =>
          (surface === "home" ? at.getHours() * 60 + at.getMinutes() : c.clock.minutesOf(at)) % 720;
        const allowed = new Set([c.oracle.cutoffToday, c.oracle.cutoffTomorrow].map(minutes));
        return todayTexts(c, surface).flatMap((text) =>
          namedTimes(text.text)
            .filter((minutes) => !allowed.has(minutes))
            .map(() => `${describeText(c, text)} names a time that is not a cutoff`),
        );
      },
    }),
  ),
  ...SURFACES.map(
    (surface): Rule => ({
      id: `P-04.loss.${surface}`,
      wp: surface === "notification" ? "WP-09" : SURFACE_WP[surface],
      spec: "P-04: the streak ending is named only when streakAtStake, in last or from C - 90 min; never for a child, in LS-2 or with the streak hidden",
      check: (c) =>
        todayTexts(c, surface).flatMap((text) => {
          const hit = matches(LOSS, text.text);
          if (!hit || c.oracle.lossAllowed(text.at)) return [];
          const view = c.oracle.stakeAt(text.at);
          return [`${describeText(c, text)} names a loss (${hit}) with target ${view.target} and stake ${view.stake}`];
        }),
    }),
  ),
  ...SURFACES.map(
    (surface): Rule => ({
      id: `P-04.grace-stake.${surface}`,
      wp: surface === "notification" ? "WP-10" : SURFACE_WP[surface],
      spec: "P-04: a grace day is named as the stake only when graceAtStake and graceStakeReal, from V on a graceStake evening or in make-up",
      check: (c) =>
        todayTexts(c, surface).flatMap((text) => {
          if (!matches(GRACE_STAKE, text.text)) return [];
          const view = c.oracle.stakeAt(text.at);
          return c.oracle.deadlineAt(text.at).graceStakeWords
            ? []
            : [`${describeText(c, text)} names the grace stake with target ${view.target} and stake ${view.stake}`];
        }),
    }),
  ),
  {
    id: "5.3.distress-pose.widget",
    wp: "WP-04",
    spec: "1.1, 5.3: worried, anxious, panicked, impatient, fretful, nervous, frantic and lonely faces are retired",
    check: (c) =>
      c.widgetToday.en
        .filter((entry) => poseFamily(entry.pose) === "distress")
        .map(
          (entry) =>
            `widget ${hhmmOf(c.clock, new Date(Math.max(entry.startsAt, c.now.getTime())))} pose ${entry.pose}`,
        ),
  },
  {
    id: "2.5.escalation.widget",
    wp: "WP-04",
    spec: "2.5: with no stake nothing escalates past steady; eager only on stake evening kinds from min(V, R_day - 2 h); nothing after R_day",
    check: (c) =>
      c.widgetToday.en.flatMap((entry) => {
        const at = new Date(Math.max(entry.startsAt, c.now.getTime()));
        const escalated =
          entry.level === "eager" || entry.level === "last" || ["eager", "distress"].includes(poseFamily(entry.pose) ?? "");
        if (!escalated || c.oracle.escalationAllowed(at)) return [];
        const view = c.oracle.stakeAt(at);
        return [
          `widget ${hhmmOf(c.clock, at)} level ${entry.level} pose ${entry.pose} with stake ${view.stake}, kind ${c.oracle.eveningKind}`,
        ];
      }),
  },
  {
    id: "D-48.mood-from-V.widget",
    wp: "WP-04",
    spec: "2.9.1, D-48: from V the widget is eager on stake evening kinds and warm on every other kind",
    check: (c) => {
      if (c.oracle.eveningKind === null || c.oracle.V === null) return [];
      const from = Math.max(c.oracle.V.getTime(), c.now.getTime());
      const instants = [
        from,
        ...c.widgetToday.en.map((entry) => entry.startsAt).filter((at) => at > from && at < c.oracle.Rday.getTime()),
      ];
      const stakeKind = c.oracle.eveningKind === "streakStake" || c.oracle.eveningKind === "graceStake";
      return instants.flatMap((ms) => {
        const at = new Date(ms);
        if (ms >= c.oracle.Rday.getTime() || c.oracle.stakeAt(at).target !== "today") return [];
        const family = poseFamily(c.widgetAt("en", at)?.pose ?? null);
        const ok = stakeKind ? family === "eager" : family === "warm" || family === "calm";
        return ok ? [] : [`widget ${hhmmOf(c.clock, at)} mood ${family} on a ${c.oracle.eveningKind} evening`];
      });
    },
  },
  {
    id: "2.3.evening-at-V.notification",
    wp: "WP-09",
    spec: "2.3, 2.5.1: an open evening gets its evening cue at V",
    check: (c) => {
      const { V, eveningKind } = c.oracle;
      // LS-E (2.6) sends nothing but the user's own Later.
      if (
        eveningKind === null ||
        V === null ||
        c.now.getTime() >= V.getTime() ||
        c.fixture.backoff ||
        !c.prefs.types.streak_at_risk ||
        c.fixture.future.elsewhere
      )
        return [];
      const near = c.todaySlots.some(({ slot }) => Math.abs(slot.at.getTime() - V.getTime()) <= MINUTE);
      if (near) return [];
      const evening = c.todaySlots.find(({ slot }) => slot.type === "streak_at_risk");
      return [
        `no cue at V ${hhmmOf(c.clock, V)} on a ${eveningKind} evening; the evening slot is ${evening ? hhmmOf(c.clock, evening.slot.at) : "missing"}`,
      ];
    },
  },
  {
    id: "2.3.bedtime.notification",
    wp: "WP-09",
    spec: "2.3, 2.5: the opt-in bedtime reminder fires at L = R_day - 30 min, only when the streak itself is at stake, never for a child",
    check: (c) =>
      c.todaySlots
        .filter(({ slot }) => slot.type === "late_reminder")
        .flatMap(({ slot }) => {
          const problems: string[] = [];
          const L = c.oracle.Rday.getTime() - 30 * MINUTE;
          if (slot.at.getTime() !== L)
            problems.push(`bedtime at ${hhmmOf(c.clock, slot.at)}, L is ${hhmmOf(c.clock, new Date(L))}`);
          if (!c.oracle.bedtimeAllowed(new Date(L)))
            problems.push(
              `bedtime planned with stake ${c.oracle.stakeAt(slot.at).stake}${c.oracle.child ? " for a child" : ""}`,
            );
          return problems;
        }),
  },
  {
    id: "2.3.quiet-night.notification",
    wp: "WP-09",
    spec: "3.6, P-09: nothing is sent in the quiet night from R_day to the next W, except at an anchor the user set inside it",
    check: (c) =>
      c.slots
        .filter(({ slot }) => slot.at.getTime() >= c.oracle.Rday.getTime() && slot.at.getTime() < c.oracle.W.getTime())
        .filter(({ slot }) => !atUserAnchorInNight(c, slot))
        .map(({ slot }) => `${slot.type} at ${slot.localDate} ${hhmmOf(c.clock, slot.at)} falls in the quiet night`),
  },
  {
    id: "2.3.no-today-at-night",
    wp: "WP-04",
    spec: '2.3: when R is after midnight the night belongs to yesterday, so no line names "today" between E and W',
    check: (c) => {
      if (c.oracle.R.getTime() <= c.oracle.E.getTime()) return [];
      const from = c.oracle.E.getTime();
      const to = c.oracle.W.getTime();
      const problems: string[] = [];
      for (const language of LANGUAGES) {
        const entries = c.widget[language].entries;
        entries.forEach((entry, index) => {
          const end = entries[index + 1]?.startsAt ?? c.widget[language].expiresAt;
          if (end <= from || entry.startsAt >= to) return;
          for (const text of widgetTexts(entry)) {
            if (matches(TODAY_WORD, text))
              problems.push(
                `widget ${language} ${hhmmOf(c.clock, new Date(Math.max(entry.startsAt, from)))} "${text}"`,
              );
          }
        });
      }
      for (const { slot, text } of c.slots) {
        if (slot.at.getTime() < from || slot.at.getTime() >= to || atUserAnchorInNight(c, slot)) continue;
        for (const language of LANGUAGES)
          if (matches(TODAY_WORD, text[language])) problems.push(`notification ${language} "${text[language]}"`);
      }
      return problems;
    },
  },
  {
    id: "P-05.count.widget",
    wp: "WP-04",
    spec: "P-05, 2.9.1: the widget's number is the streak Home shows at that minute",
    check: (c) =>
      c.widgetToday.en.flatMap((entry) => {
        const at = new Date(Math.max(entry.startsAt, c.now.getTime()));
        const home = c.home(at).snapshot.streak.length;
        return entry.count === null || entry.count === formatNumber(home, "en")
          ? []
          : [`widget ${hhmmOf(c.clock, at)} count ${entry.count}, Home ${home}`];
      }),
  },
  {
    id: "P-05.count.notification",
    wp: "WP-09",
    spec: "P-05: a count in a notification is the projected streak at its instant",
    check: (c) =>
      c.slots.flatMap(({ slot }) => {
        if (slot.vars.n === undefined) return [];
        const snapshot = c.project(slot.localDate, slot.at).snapshot;
        const expected =
          snapshot.headline.kind === "earn_back" ? snapshot.headline.earnBack.brokenLength : snapshot.streak.length;
        return Number(slot.vars.n) === expected
          ? []
          : [`${slot.type} ${slot.localDate} n=${slot.vars.n}, projected ${expected}`];
      }),
  },
  {
    id: "2.9.2.done-day-silent",
    wp: "WP-13",
    spec: "2.9.2, P-08: once today's wird is done no wird notification for today remains",
    check: (c) =>
      c.todaySlots
        .filter(({ slot }) => WIRD_TYPES.has(slot.type) && slot.type !== "makeup_window")
        .filter(({ slot }) => c.project(slot.localDate, slot.at).snapshot.streak.todayStatus !== null)
        .map(({ slot }) => `${slot.type} at ${hhmmOf(c.clock, slot.at)} on a covered day`),
  },
  {
    id: "2.9.1.replan-identical",
    wp: "WP-10",
    spec: "2.9.1, D-10: two consecutive replans produce identical text on every surface",
    check: (c) => {
      const preferred = new Map(c.plan.slots.map((slot) => [`${slot.type}|${slot.localDate}`, slot.templateId]));
      const again = planNotifications({ ...c.planner, random: () => 0.999, preferredTemplates: preferred });
      const first = c.slots.map(({ slot, text }) => `${slot.localDate} ${slot.at.getTime()} ${text.en} | ${text.ar}`);
      const second = again.slots.map((slot) => {
        const text = renderSlot(slot);
        return `${slot.localDate} ${slot.at.getTime()} ${text.en} | ${text.ar}`;
      });
      const problems =
        first.length === second.length && first.every((line, index) => line === second[index])
          ? []
          : ["the notification plan changed on replan"];
      return problems;
    },
  },
  {
    id: "2.9.1.home-one-line",
    wp: "WP-06",
    spec: "2.9.1, 8.3: Home opens in one day state and deadline phase show one line",
    check: (c) => {
      const byKind = new Map<string, string>();
      const problems: string[] = [];
      for (const at of c.homeInstants) {
        const model = c.home(at);
        // The line follows the day state and the real deadline (2.5, 2.9): the same state, phase,
        // escalation and stake window must word it the same at every open.
        const { view } = model.card.en;
        const key = [
          model.snapshot.headline.kind,
          model.snapshot.streak.length,
          view.dayState,
          view.deadline.phase,
          view.deadline.escalation,
          view.deadline.lossWords,
          view.deadline.graceStakeWords,
          view.evening,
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
    id: "2.9.session.commitment-honest",
    wp: "WP-08",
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
    id: "d55.session.one-offer",
    wp: "WP-08",
    spec: "D-55: the session end shows at most one offer, and none on a milestone day but the first week's own",
    check: (c) => {
      if (!c.session) return [];
      const problems: string[] = [];
      for (const language of LANGUAGES) {
        const model = c.session.model[language];
        const shown = [model.intention, model.goal, model.listener, model.permission, model.calendar].filter(Boolean).length;
        if (shown > 1) problems.push(`${language}: ${shown} offers on one screen`);
        if (model.offer === null && shown > 0) problems.push(`${language}: an offer card with no offer`);
      }
      return problems;
    },
  },
];

// ---------------------------------------------------------------------------------------------
// Multi-day simulations: a person who opens the app at 03:00 each day and finishes at `doneAt`.

type SimDay = Readonly<{ date: LocalDate; slots: readonly { type: string; templateId: string; text: string; at: Date }[] }>;

function simulate(fixture: Fixture): SimDay[] {
  const sim = fixture.simulate!;
  const base = buildCase(fixture);
  const days: HabitDay[] = [...base.days];
  const delivered: DeliveredReminder[] = [];
  const out: SimDay[] = [];
  for (let offset = 0; offset < sim.days; offset += 1) {
    const date = addDays(fixture.today, offset);
    const now = base.clock.at(date, 3 * 60);
    const doneAt = base.clock.at(date, minutesOf(sim.doneAt));
    const plan = planNotifications({
      ...base.planner,
      now,
      habit: { days, pause: null },
      delivered,
      horizonDays: 1,
      // 3.9: the default user, with Show Zayt on (8.0: plain lines may repeat), and the seeded pick.
      showZayt: true,
      random: undefined,
      salt: fixture.id,
    });
    const shown = plan.slots.filter((slot) => slot.localDate === date && slot.at.getTime() < doneAt.getTime());
    for (const slot of shown)
      delivered.push({ type: slot.type, templateId: slot.templateId, localDate: slot.localDate, at: slot.at });
    out.push({
      date,
      slots: shown.map((slot) => ({ type: slot.type, templateId: slot.templateId, text: renderSlot(slot).en, at: slot.at })),
    });
    days.push({ localDate: date, status: "done", fullMet: false });
  }
  return out;
}

const SIM_RULES: readonly Readonly<{
  id: string;
  wp: string;
  spec: string;
  applies: (f: Fixture) => boolean;
  check: (f: Fixture, days: SimDay[]) => string[];
}>[] = [
  {
    id: "3.5.sim.evening-every-open-evening",
    wp: "WP-09",
    spec: "3.5, D-09: no weekly cap; an evening sitter gets the evening cue on every open evening",
    applies: (f) => minutesOf(f.simulate!.doneAt) >= 18 * 60,
    check: (_f, days) =>
      days
        .filter((day) => !day.slots.some((slot) => slot.type === "streak_at_risk"))
        .map((day) => `${day.date} had no evening cue`),
  },
  {
    id: "3.9.sim.line-variety",
    wp: "WP-10",
    spec: "3.9, 8.0: in month 2 no line repeats within 10 days on one surface, and none shows more than 3 times in 30 days",
    applies: (f) => f.simulate!.days >= 60,
    check: (_f, days) => {
      const monthTwo = days.slice(30, 60);
      const problems: string[] = [];
      const uses = new Map<string, LocalDate[]>();
      for (const day of monthTwo)
        for (const slot of day.slots) uses.set(slot.text, [...(uses.get(slot.text) ?? []), day.date]);
      for (const [text, dates] of uses) {
        if (dates.length > 3) problems.push(`"${text}" shows ${dates.length} times in 30 days`);
        for (let index = 1; index < dates.length; index += 1) {
          if (diffDays(dates[index - 1], dates[index]) < 10) {
            problems.push(`"${text}" repeats after ${diffDays(dates[index - 1], dates[index])} days`);
            break;
          }
        }
      }
      return problems;
    },
  },
];

// ---------------------------------------------------------------------------------------------
// Coverage: every state 10.1 names has a fixture.

const REQUIRED_COVERAGE: readonly string[] = [
  // CP3 section 5, as listed in 10.1 WP-00.
  "cp3:day3-starting-grace",
  "cp3:portion-5-min-1-stake",
  "cp3:hafiz-juz",
  "cp3:grace-cap-ordinary",
  "cp3:show-streak-off-grace",
  "cp3:london-winter-stake",
  "cp3:london-winter-nonstake",
  "cp3:child-gap-10",
  "cp3:month-impossible-day-12",
  "cp3:buddy-pause-60",
  "cp3:buddy-together-30-break",
  "cp3:offapp-2345-stake",
  "cp3:day7-session-end",
  "cp3:feel-bad-answer",
  "cp3:five-home-opens",
  "cp3:month-2-no-pack",
  "v4:unmemorized-similar-pair",
  "v4:mixed-version-grace",
  "v4:rest-weekday-after-missed-week",
  "v4:two-replans",
  // v3's WP-00 list: CP2 section 5.
  "cp2:steady-2-grace-open-evening",
  "cp2:bedtime-grace-month",
  "cp2:kept-today-after-pause",
  "cp2:rest-day-paused-row",
  "cp2:day2-evening",
  "cp2:week-default-cadence",
  "cp2:week-default-cadence-bedtime",
  "cp2:buddy-excused-6",
  "cp2:buddy-rest-day",
  "cp2:buddy-time-zones",
  "cp2:cheer-after-R",
  "cp2:cheer-to-finished",
  "cp2:child-parent-link",
  "cp2:hafiz-full-day",
  "cp2:hafiz-floor-day",
  "cp2:multi-device-evening",
  "cp2:offapp-milestone",
  "cp2:tier5-run-ends",
  "cp2:arm-off-home-eager",
  "cp2:hijri-month-8-missed",
  // v2's list, as carried by v3.
  "v2:post-midnight-sitter",
  "v2:monthly-excuse-week-boundary",
  "v2:900-day-two-misses",
  "v2:first-run-breaks-day4",
  "v2:hard-return",
  "v2:kept-elsewhere",
  "v2:hijri-offset",
  "v2:tz-change",
  "v2:upgrading-user",
  "v2:declined-earnback",
  // The baseline probe (01-hafiz-baseline.md appendix E), ported.
  ...Array.from({ length: 20 }, (_, index) => `probe:${index + 1}`),
  // 2.6 lifecycle states.
  ...["LS-1", "LS-2", "LS-3", "LS-4", "LS-5", "LS-6", "LS-7", "LS-8", "LS-9", "LS-10", "LS-E", "LS-P"].map(
    (state) => `ls:${state}`,
  ),
];

/** 2.3: London and Oslo on 21 December and 21 June, Riyadh, Jakarta and no prayer times, at four R values. */
const REQUIRED_TIMES = Object.keys(PLACES).flatMap((place) =>
  ["12-21", "06-21"].flatMap((day) => ["23:00", "00:30", "01:30", "04:00"].map((sleep) => `${place}|${day}|${sleep}`)),
);

// ---------------------------------------------------------------------------------------------

// P-01: the surfaces render with no network. Any fetch during the suite is recorded and fails it.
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
function caseOf(fixture: Fixture): Case {
  let value = cases.get(fixture.id);
  if (!value) {
    value = buildCase(fixture);
    cases.set(fixture.id, value);
  }
  return value;
}

function compareWithLedger(ruleId: string, failures: Map<string, string[]>): void {
  const failing = [...failures.keys()].sort();
  observed[ruleId] = failing;
  if (writeLedger) return;
  const known = new Set(ledger[ruleId] ?? []);
  const unexpected = failing.filter((id) => !known.has(id));
  const fixed = [...known].filter((id) => !failures.has(id)).sort();
  const lines = [
    ...unexpected.map((id) => `new failure ${id}: ${failures.get(id)!.slice(0, 3).join("; ")}`),
    ...fixed.map((id) => `${id} now passes: remove it from known-defects.json`),
  ];
  if (lines.length > 0) throw new Error(`${ruleId}\n${lines.join("\n")}`);
}

describe("engagement fixtures", () => {
  it("parse, have unique IDs and name only real work packages and future inputs", () => {
    expect(fixtures.length).toBeGreaterThan(100);
    const ids = fixtures.map((fixture) => fixture.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const fixture of fixtures) {
      for (const pending of fixture.pending) expect(WORK_PACKAGES).toContain(pending.wp);
      for (const key of Object.keys(fixture.future)) expect(Object.keys(FUTURE_INPUTS)).toContain(key);
    }
  });

  it("cover every state 10.1 names", () => {
    const covered = new Set(fixtures.flatMap((fixture) => fixture.covers));
    expect(REQUIRED_COVERAGE.filter((key) => !covered.has(key))).toEqual([]);
    // CP3 "a child profile in every lifecycle state": every ls: key also has a child fixture.
    const childStates = new Set(
      fixtures
        .filter((fixture) => fixture.profile === "child")
        .flatMap((fixture) => fixture.covers.filter((key) => key.startsWith("ls:"))),
    );
    expect(REQUIRED_COVERAGE.filter((key) => key.startsWith("ls:") && !childStates.has(key))).toEqual([]);
  });

  it("cover every 2.3 place, season and sleep time on a stake and a non-stake evening", () => {
    for (const kind of ["stake", "nonstake"]) {
      const seen = new Set(
        fixtures
          .filter((fixture) => fixture.covers.includes(`2.3:${kind}`))
          .map((fixture) => `${fixture.place}|${fixture.today.slice(5)}|${fixture.sleepTime ?? "23:00"}`),
      );
      expect(REQUIRED_TIMES.filter((key) => !seen.has(key))).toEqual([]);
    }
  });

  it("list known defects only for real rules and fixtures", () => {
    const ruleIds = new Set([...RULES, ...SIM_RULES].map((rule) => rule.id));
    const ids = new Set(fixtures.map((fixture) => fixture.id));
    for (const [rule, listed] of Object.entries(ledger)) {
      expect(ruleIds.has(rule)).toBe(true);
      for (const id of listed) expect(ids.has(id)).toBe(true);
    }
    for (const rule of [...RULES, ...SIM_RULES]) expect(WORK_PACKAGES).toContain(rule.wp);
  });
});

describe("each fixture means what it says", () => {
  it.each(fixtures.map((fixture) => [fixture.id, fixture] as const))("%s", (_id, fixture) => {
    const c = caseOf(fixture);
    const snapshot = c.home(c.now).snapshot;
    const { expect: want } = fixture;
    const actual = {
      headline: snapshot.headline.kind,
      ...(want.streak !== undefined ? { streak: snapshot.streak.length } : {}),
      ...(want.graceHeld !== undefined ? { graceHeld: snapshot.graceHeld } : {}),
      ...(want.todayStatus !== undefined ? { todayStatus: snapshot.streak.todayStatus } : {}),
      // The stated kind and graceStakeReal must follow from the inputs, unless the fixture carries an
      // input the oracle cannot read; then the stated value is the oracle's.
      ...(want.eveningKind !== undefined
        ? { eveningKind: hasKindInput(fixture) ? c.oracle.eveningKind : c.oracle.derivedKind }
        : {}),
      ...(want.graceStakeReal !== undefined
        ? { graceStakeReal: hasKindInput(fixture) ? c.oracle.graceStakeReal : c.oracle.derivedGraceStakeReal }
        : {}),
    };
    expect(actual).toEqual(want);
    // P-01: every surface renders offline, in both locales, with something to show.
    for (const language of LANGUAGES) expect(c.widget[language].entries.length).toBeGreaterThan(0);
    expect(networkCalls).toEqual([]);
  });
});

describe("honesty rules", () => {
  it.each(RULES.map((rule) => [rule.id, rule] as const))("%s", (_id, rule) => {
    const failures = new Map<string, string[]>();
    for (const fixture of fixtures) {
      const problems = rule.check(caseOf(fixture));
      if (problems.length > 0) failures.set(fixture.id, problems);
    }
    compareWithLedger(rule.id, failures);
  });

  const simFixtures = fixtures.filter((fixture) => fixture.simulate);
  it.each(SIM_RULES.map((rule) => [rule.id, rule] as const))("%s", (_id, rule) => {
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
    for (const rule of [...RULES, ...SIM_RULES])
      if ((observed[rule.id] ?? []).length > 0) rules[rule.id] = observed[rule.id];
    const owners: Record<string, string> = {};
    for (const rule of [...RULES, ...SIM_RULES]) if (rules[rule.id]) owners[rule.id] = `${rule.wp}: ${rule.spec}`;
    fs.writeFileSync(
      KNOWN_DEFECTS_FILE,
      `${JSON.stringify(
        {
          description:
            "Fixtures the deployed code fails today, per honesty rule in tests/unit/engagement-lifecycle.test.ts. The owning package deletes entries as it fixes them; a fixed entry left here fails the suite.",
          owners,
          rules,
        },
        null,
        2,
      )}\n`,
    );
  });
});

describe("rule regressions", () => {
  const byId = (id: string) => {
    const fixture = fixtures.find((candidate) => candidate.id === id);
    if (!fixture) throw new Error(`no fixture ${id}`);
    return fixture;
  };
  const rule = (id: string) => RULES.find((candidate) => candidate.id === id)!;

  it("derives full-portion behavior from the revision fixtures and caps the child's widget all evening", () => {
    const portion = caseOf(byId("cp3-hafiz-juz"));
    expect(portion.homeCard(portion.now, "en").model.message.text).toMatch(/20 pages.*minimum/);
    const full = caseOf(byId("cp2-hafiz-full-day")).session!.model.en;
    expect(full.keys).toContain("se.fullHz");
    expect(full.zayt?.clip).toBe("A06c");
    const floor = caseOf(byId("cp2-hafiz-floor-day")).session!.model.en;
    expect(floor.keys).not.toContain("se.fullHz");
    expect(floor.zayt?.clip).not.toBe("A06c");
    const child = caseOf(fixtures.find(fixture => fixture.id.startsWith("ls3-building-") && fixture.profile === "child")!);
    for (const minutes of [17 * 60, 19 * 60, 21 * 60, 23 * 60]) {
      const at = child.clock.at(child.today, minutes);
      expect(["rest", "calm", "steady"]).toContain(child.widgetAt("en", at)?.level);
      expect(["calm", null]).toContain(child.homeCard(at, "en").view.evening);
    }
  });
  it("3.6: a slot at the reminder anchor inside the quiet night passes, any other slot there fails", () => {
    // London on 21 June with R = 01:30: W is 06:30, and the only slots in the night are at the Fajr
    // anchor the user chose for the sitting.
    const base = byId("times-stake-london-0621-r0130");
    const c = caseOf(base);
    const inNight = (k: Case) =>
      k.slots.filter(
        ({ slot }) => slot.at.getTime() >= k.oracle.Rday.getTime() && slot.at.getTime() < k.oracle.W.getTime(),
      );
    const night = inNight(c);
    expect(night.length).toBeGreaterThan(0);
    expect(night.every(({ slot }) => slot.at.getTime() === c.times(slot.localDate).anchorAt.getTime())).toBe(true);
    expect(rule("2.3.quiet-night.notification").check(c)).toEqual([]);

    // The same slots a minute off the anchor are the planner's own times, so the night refuses them.
    const moved: Case = {
      ...c,
      slots: night.map((item) => ({ ...item, slot: { ...item.slot, at: new Date(item.slot.at.getTime() + MINUTE) } })),
    };
    expect(rule("2.3.quiet-night.notification").check(moved)).toHaveLength(night.length);
  });

  it("2.9, D11: after a morning make-up with today open, Done says nothing about tomorrow", () => {
    const c = caseOf(byId("ls5-make-up-short-self"));
    expect(c.session).toMatchObject({ commitment: false, todayOpenAfter: true });
    expect(rule("2.9.session.commitment-honest").check(c)).toEqual([]);
    const forged = { ...c, session: { ...c.session!, commitment: true } };
    expect(rule("2.9.session.commitment-honest").check(forged)).toEqual(["the commitment line shows while today is open"]);
  });

  it("D-55, 7.2: the day-7 session end shows its milestone and the goal as its one offer", () => {
    const c = caseOf(byId("cp3-day7-session-end"));
    expect(c.session?.prompt).toBe("goal");
    expect(c.session?.model.en.card?.title.key).toBe("se.first7");
    expect(c.session?.zayt).toBe("A07");
    expect(rule("d55.session.one-offer").check(c)).toEqual([]);
  });

  it("4.4: antsy is the ready set's still; the retired faces are gone from the pose list (WP-22)", () => {
    expect(poseFamily("antsy")).toBe("eager");
    for (const pose of WIDGET_POSES) expect([pose, poseFamily(pose)]).not.toEqual([pose, "distress"]);
    // WP-04: a late finish shows the done set, never the relieved face.
    const c = caseOf(byId("ls-done-late-self"));
    expect(c.widgetToday.en.map((entry) => entry.pose)).toContain("shimmer_halo");
    expect(rule("5.3.distress-pose.widget").check(c)).toEqual([]);
  });

  it("a stated evening kind or graceStakeReal must follow from the inputs unless a kind input is present", () => {
    const base = byId("times-nonstake-none-1221-r2300");
    const wrong = buildCase({ ...base, expect: { ...base.expect, eveningKind: "graceStake", graceStakeReal: true } });
    expect(wrong.oracle.derivedKind).toBe("gain");
    expect(wrong.oracle.eveningKind).toBe("gain");
    expect(wrong.oracle.derivedGraceStakeReal).toBe(false);
    // The evening history is derived, not stated: without it the same evening is a grace stake.
    const capped = byId("cp3-grace-cap-2-in-7");
    expect(hasKindInput(capped)).toBe(false);
    expect(caseOf(capped).oracle.derivedKind).toBe("gain");
    expect(buildCase({ ...capped, id: "scratch-no-history", future: {} }).oracle.derivedKind).toBe("graceStake");
  });

  it("the Hijri month fixture lays out one whole 30-day month ending today", () => {
    const fixture = byId("cp2-hijri-month-8-missed");
    const c = caseOf(fixture);
    const today = hijriDateOf(fixture.today);
    const first = hijriDateOf(addDays(fixture.today, -29));
    if (!today || !first) return; // no umalqura calendar in this runtime
    expect(first).toMatchObject({ year: today.year, month: today.month, day: 1 });
    expect(today.day).toBe(30);
    expect(hijriDateOf(addDays(fixture.today, 1))?.day).toBe(1);
    const inMonth = c.days.filter((day) => day.localDate >= addDays(fixture.today, -29));
    expect(inMonth.length).toBe(22);
    expect(c.days.length).toBe(22);
  });
});

describe("WP-01 rules date, run-start gate and per-run grace (D-02, D-05, P-13)", () => {
  const fixture = (id: string) => {
    const found = fixtures.find((entry) => entry.id === id);
    if (!found) throw new Error(`no fixture ${id}`);
    return found;
  };
  /** The fixture's history counted as a run that started on or after the rules date. */
  const newRules = (entry: Fixture, marks: Partial<HabitRules> = {}): HabitRules => ({
    from: addDays(entry.today, -2000),
    oldRulesThrough: null,
    ...marks,
  });
  const snapshotOf = (entry: Fixture, rules?: HabitRules) => {
    const c = rules ? buildCase(entry, { rules }) : caseOf(entry);
    return c.home(c.now).snapshot;
  };

  it("probe-missed1-after-cutoff: the grace day adds nothing to a new-rule streak (D6), and an old run keeps its count", () => {
    const entry = fixture("probe-missed1-after-cutoff");
    const counted = snapshotOf(entry, newRules(entry));
    expect(counted).toMatchObject({ headline: { kind: "at_risk", length: 10 }, streak: { length: 10 } });
    expect(counted.recentGraceDay).toBe(addDays(entry.today, -1));
    // The fixture's date is before the rules date: the deployed count, with the grace day, stands.
    expect(snapshotOf(entry).streak.length).toBe(11);
  });

  it("cp3-day3-starting-grace: a new-rule run holds its starting grace day from the first wird day", () => {
    const entry = fixture("cp3-day3-starting-grace");
    expect(snapshotOf(entry, newRules(entry))).toMatchObject({ graceHeld: 1, streak: { length: 2 } });
    expect(snapshotOf(entry).graceHeld).toBe(0);
  });

  it("v4-mixed-version-grace: v4 holds no less than the deployed balance and backs its claim with a grace row", () => {
    const entry = fixture("v4-mixed-version-grace");
    const c = caseOf(entry);
    const rules = newRules(entry);
    const v4 = snapshotOf(entry, rules);
    const deployed = graceBalance(toDayMap(c.days), addDays(entry.today, 1), { from: "9999-12-31", oldRulesThrough: null });
    expect(v4.graceHeld).toBeGreaterThanOrEqual(Math.max(1, deployed));
    // Today is missed: v4 said a grace day covers it, and its own settle writes that grace row after the cutoff.
    const tomorrow = addDays(entry.today, 1);
    const writes = planSettlement({
      days: c.days,
      today: tomorrow,
      now: c.clock.at(tomorrow, 15 * 60),
      makeUpCutoffFor: (missed) => makeUpCutoff({ clock: c.clock, prayers: () => null }, missed),
      pause: null,
      rules,
    });
    expect(writes).toContainEqual({ localDate: entry.today, status: "grace" });
  });

  it("v2-900-day-two-misses: an old-rule run keeps its deployed count across the rules date", () => {
    const entry = fixture("v2-900-day-two-misses");
    const across: HabitRules = { from: addDays(entry.today, -100), oldRulesThrough: null };
    expect(snapshotOf(entry, across).streak.length).toBe(900);
    // The same history started after the date counts wird days only.
    expect(snapshotOf(entry, newRules(entry)).streak.length).toBe(898);
  });

  it("v2-upgrading-user: updating never lowers the current streak", () => {
    const entry = fixture("v2-upgrading-user");
    const c = caseOf(entry);
    const before = snapshotOf(entry).streak.length;
    expect(before).toBeGreaterThanOrEqual(40);
    // Even if the run started after the rules date, the first start after the update marks it.
    const base = newRules(entry);
    const marked = planOldRulesThrough({ dates: c.days.map((day) => day.localDate), today: entry.today, rules: base });
    expect(marked).not.toBeNull();
    expect(snapshotOf(entry, { ...base, oldRulesThrough: marked }).streak.length).toBeGreaterThanOrEqual(before);
    expect(snapshotOf(entry, base).streak.length).toBe(before - 1);
  });
});

describe("WP-02 engagement clock, facts, deadline, step and evening kind", () => {
  const fixture = (id: string) => {
    const found = fixtures.find((entry) => entry.id === id);
    if (!found) throw new Error(`no fixture ${id}`);
    return found;
  };
  /** Every instant from `from` to `to`, every 15 minutes. */
  const instants = (from: Date, to: Date) => {
    const out: Date[] = [];
    for (let at = from.getTime(); at < to.getTime(); at += 15 * MINUTE) out.push(new Date(at));
    return out;
  };

  it.each(["probe-missed1-grace", "ls5-make-up-self", "ls5-make-up-child"])(
    "%s: afterDeadline is grace, so the make-up stays calm until C and no stake line is allowed",
    (id) => {
      const c = caseOf(fixture(id));
      const { cutoffToday } = c.oracle;
      for (const at of instants(c.now, cutoffToday)) {
        const deadline = c.oracle.deadlineAt(at);
        expect(deadline).toMatchObject({ target: "yesterday", afterDeadline: "grace", escalation: "steady", lossWords: false });
        expect(deadline.endsAt).toEqual(cutoffToday);
      }
    },
  );

  it.each(["cp3-portion-5-min-1-stake", "cp3-hafiz-juz"])(
    "%s: makeUpStep is two minimums, not the portion (D-34)",
    (id) => {
      const entry = fixture(id);
      const amount = makeUpStep(entry.minimum, entry.minimum, "page");
      expect({ en: formatStep(amount, "en"), ar: formatStep(amount, "ar") }).toEqual({ en: "2 pages", ar: "صفحتان" });
      // The portion is 5 or 20 pages; the step today is still the minimum.
      const step = describeStep({
        study: { step: { kind: "review", href: "/hifz/review" } },
        minimum: entry.minimum,
        tally: { pageUnits: 0, countedMs: 0, memorizeStep: false },
        planUnit: "page",
        portionPages: entry.future.portionPages as number,
      });
      expect(step.step && formatStep(step.step, "en")).toBe("1 page");
      expect(step.fullStep && formatStep(step.fullStep, "en")).toBe(`${entry.future.portionPages} pages`);
      expect(caseOf(entry).oracle.factsAt(caseOf(entry).now).stake).toBe("streak");
    },
  );

  it("cp3-grace-cap-refill: 2 held with the next grant 3 wird days away is not a real grace stake", () => {
    const c = caseOf(fixture("cp3-grace-cap-refill"));
    const facts = c.oracle.factsAt(c.oracle.V!);
    expect(facts).toMatchObject({ graceHeld: 2, nextGraceIn: 3, graceStakeReal: false, stake: "grace" });
    expect(c.oracle.eveningKind).toBe("gain");
  });

  it("cp3-grace-cap-2-in-7: two grace-stake evenings in the last 7 skip the grace stake", () => {
    const c = caseOf(fixture("cp3-grace-cap-2-in-7"));
    expect(c.oracle.factsAt(c.oracle.V!)).toMatchObject({ graceStakeReal: true, stake: "grace" });
    expect(c.oracle.eveningKind).toBe("gain");
  });

  it("v4-unmemorized-similar-pair: a later date's surah is the first one readDueSurahs returns", () => {
    // readDueSurahs drops a similar-verse card whose pair is not memorized (notifications-schedule.test.ts,
    // "names a similar-verse card only after its group has another memorized ayah"), so the planner's
    // facts for the date carry only surahs the session shows.
    const entry = fixture("v4-unmemorized-similar-pair");
    const { shown } = entry.future.dueSurahs as { shown: number[] };
    const today = describeStep({
      study: { step: { kind: "review", href: "/hifz/review" } },
      minimum: entry.minimum,
      tally: { pageUnits: 0, countedMs: 0, memorizeStep: false },
      planUnit: "page",
    });
    const forecast = forecastStep({
      date: addDays(entry.today, 1),
      today: entry.today,
      todayStep: today,
      plan: { method: "standard", unit: "page", newPerDay: 0.5, studyDays: [0, 1, 2, 3, 4, 5, 6] },
      minimum: entry.minimum,
      facts: { surah: shown[0], pages: 2, range: "2:1-5" },
      hasMemorized: true,
    });
    expect(forecast).toMatchObject({ key: "review", surah: 3, step: { unit: "pages", pages: 1 } });
  });

  it("v2-post-midnight-sitter: after E the night belongs to yesterday, and no line names today until W", () => {
    const entry = fixture("v2-post-midnight-sitter");
    const c = caseOf(entry);
    const tomorrow = addDays(entry.today, 1);
    const clockInput = {
      clock: c.clock,
      prayers: c.planner.prayers,
      anchor: c.prefs.anchor,
      reviewAnchor: c.prefs.reviewAnchor,
      ramadanAnchor: null,
      isRamadan: () => false,
      sleepMinutes: fixtureSleepMinutes(entry),
    };
    const times = engagementTimes(clockInput, tomorrow);
    const at = (minutes: number) => c.clock.at(tomorrow, minutes);
    const deadlineAt = (now: Date) => {
      const replay = replayHabit({ habit: { days: c.days, pause: null }, clock: c.clock, prayers: c.planner.prayers }, tomorrow, now);
      const facts = deriveFacts({
        days: replay.days,
        snapshot: replay.snapshot,
        rules: DEFAULT_HABIT_RULES,
        setupDate: null,
        profile: "self",
        showStreak: true,
        minimum: entry.minimum,
        restDay: false,
      });
      return realDeadline({ facts, times, yesterday: c.oracle.times, evening: null, now });
    };
    // 00:30, before R at 01:30: a session makes up the fixture's day.
    expect(deadlineAt(at(30))).toMatchObject({ target: "yesterday", nightOf: entry.today, namesToday: false });
    // 03:00, inside the quiet night: still no today line, and nothing counts for the night any more.
    expect(deadlineAt(at(180))).toMatchObject({ nightOf: null, namesToday: false });
    // After W the morning is today's again.
    expect(deadlineAt(new Date(c.oracle.W.getTime() + MINUTE)).namesToday).toBe(true);
  });

  it("every fixture's stake, afterDeadline and loss window match the spec's own restatement all day", () => {
    // Every fixture as written, plus v4-mixed-version-grace's account counted by the new rules
    // with only the starting grace day, which another device already spent yesterday: the morning
    // make-up then holds no grace beyond the one it would give back.
    const mixed = fixture("v4-mixed-version-grace");
    const graceOnly: Fixture = {
      ...mixed,
      id: "v4-mixed-version-grace-new-rules-short",
      // Past the first week: set up 22 days ago and started within 21 days of it.
      setupDaysAgo: 22,
      history: [
        { from: -4, to: -2, status: "done" },
        { on: -1, status: "grace" },
      ],
    } as Fixture;
    const all: Case[] = [
      ...fixtures.map(caseOf),
      buildCase(graceOnly, { rules: { from: addDays(mixed.today, -2000), oldRulesThrough: null } }),
    ];
    const mismatches: string[] = [];
    const graceMakeUps = new Set<string>();
    for (const c of all) {
      const graceYesterday = c.days.some((d) => d.localDate === addDays(c.today, -1) && d.status === "grace");
      for (let at = c.clock.at(c.today, 0).getTime(); at < c.endOfToday.getTime(); at += 30 * MINUTE) {
        const now = new Date(at);
        const want = c.oracle.specStakeAt(now);
        const facts = c.oracle.factsAt(now);
        const got = {
          target: want.target === null ? null : facts.target,
          stake: facts.stake,
          afterDeadline: want.target === null ? null : facts.afterDeadline,
          lossWords: c.oracle.deadlineAt(now).lossWords,
        };
        if (want.target === "yesterday" && graceYesterday) graceMakeUps.add(`${c.fixture.id}:${facts.graceHeld}`);
        if (JSON.stringify(got) !== JSON.stringify(want))
          mismatches.push(`${c.fixture.id} ${c.clock.minutesOf(now)}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
      }
    }
    expect(mismatches).toEqual([]);
    // Grace-yesterday make-ups were checked both with grace still held and with none left.
    expect([...graceMakeUps].sort()).toEqual(["v4-mixed-version-grace-new-rules-short:0", "v4-mixed-version-grace:1"]);
  });
});

describe("WP-15 copy", () => {
  const bank: LintLine[] = Object.entries(COPY_META).map(([key, meta]) => ({
    key,
    en: (strings.en as Readonly<Record<string, string>>)[key],
    ar: (strings.ar as Readonly<Record<string, string>>)[key],
    meta: meta as CopyMeta,
  }));

  it("P-04: in every stake line the step variable precedes the loss phrase", () => {
    const stakeLines = bank.filter((line) => (line.meta.preds ?? []).some((pred) => pred === "stake.streak" || pred === "stake.grace"));
    expect(stakeLines.length).toBeGreaterThan(10);
    expect(lintCopy(stakeLines, bank).filter((issue) => issue.rule === "step-before-loss")).toEqual([]);
  });

  it("cp3-portion-5-min-1-stake: every rendered {{makeUpStep}} is the make-up tally's real need, and no line says double", () => {
    const entry = fixtures.find((item) => item.id === "cp3-portion-5-min-1-stake")!;
    const c = caseOf(entry);
    const minimum = { pages: entry.minimum.pages, minutes: entry.minimum.minutes };
    const need = makeUpStep(minimum, minimum, "page");
    for (const { slot, text } of c.slots) {
      if (slot.vars.makeUpStep !== undefined) expect(decodeStep(slot.vars.makeUpStep)).toEqual(need);
      for (const language of LANGUAGES) expect(text[language]).not.toMatch(/double (wird|tomorrow)|twice|وِردان|وردان|ضعف/i);
    }
    for (const language of LANGUAGES) {
      for (const entryText of c.widget[language].entries.flatMap(widgetTexts)) expect(entryText).not.toMatch(/double (wird|tomorrow)|twice|وِردان|ضعف/i);
    }
  });
});

describe("WP-09 planner honesty for Release A", () => {
  const byId = (id: string) => {
    const fixture = fixtures.find((candidate) => candidate.id === id);
    if (!fixture) throw new Error(`no fixture ${id}`);
    return fixture;
  };
  const familyOf = (templateId: string) => templateById(templateId)?.family;

  it("probe-day0: LS-1 gets the start family, never review copy (D7)", () => {
    const c = caseOf(byId("probe-day0"));
    const morning = c.slots.filter(({ slot }) => slot.type === "wird_reminder");
    expect(morning.length).toBeGreaterThan(0);
    for (const { slot, text } of morning) {
      expect(familyOf(slot.templateId)).toBe("start");
      expect(text.en).not.toMatch(/review/i);
    }
  });

  it("probe-day1: the first-week evening cue fires at V on lifetime day 2 (D-15)", () => {
    const c = caseOf(byId("probe-day1"));
    const evening = c.todaySlots.find(({ slot }) => slot.type === "streak_at_risk")!;
    expect(evening.slot.at.getTime()).toBe(c.oracle.V!.getTime());
    expect(familyOf(evening.slot.templateId)).toBe("firstWeekEvening");
    expect(evening.text.en).toMatch(/^Day 2 of 7: /);
  });

  it("probe-missed1-after-cutoff: no grace note the morning after the user recited again (D12)", () => {
    // The grace day settled at today's cutoff. The note comes the day it settles, or the make-up
    // morning's grace lines carry the news; it never arrives the next morning after today is recited.
    const c = caseOf(byId("probe-missed1-after-cutoff"));
    const recited = { ...c.planner.habit, days: [...c.planner.habit.days, { localDate: c.today, status: "done" as const, fullMet: false }] };
    const plan = planNotifications({ ...c.planner, habit: recited });
    expect(plan.slots.filter((slot) => slot.type === "grace_used")).toEqual([]);
  });

  it("every grace note comes the day after its grace day, names no missed day and opens the step (D12)", () => {
    // With the default reminders the make-up morning carries the news; with those mornings off the
    // grace note itself comes, so every fixture is planned that way too.
    let seen = 0;
    for (const fixture of fixtures) {
      const c = caseOf(fixture);
      const types = { ...c.planner.prefs.types, makeup_window: false, wird_reminder: false };
      const plan = planNotifications({ ...c.planner, prefs: { ...c.planner.prefs, types } });
      for (const slot of plan.slots) {
        if (slot.type !== "grace_used") continue;
        const text = renderSlot(slot);
        seen += 1;
        expect([fixture.id, slot.vars.graceYesterday, slot.route]).toEqual([fixture.id, 1, "wird"]);
        expect(text.en).not.toMatch(/miss/i);
        expect(text.ar).not.toMatch(/فات/);
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it("probe-kahf-late: the opt-in Friday Kahf reminder is not dropped by the cap (D8)", () => {
    const c = caseOf(byId("probe-kahf-late"));
    const friday = [0, 1, 2, 3, 4, 5, 6].map((offset) => addDays(c.today, offset)).find((date) => c.clock.weekdayOf(date) === 5)!;
    expect(c.slots.some(({ slot }) => slot.type === "friday_kahf" && slot.localDate === friday)).toBe(true);
    expect(c.plan.skipped.filter((item) => item.type === "friday_kahf" && item.reason === "cap")).toEqual([]);
  });

  for (const id of ["ls1-start-self", "ls1-start-child"]) {
    it(`${id}: the start family daily to day 7, every other day to 14, day 21, the stop note on 28, then nothing`, () => {
      const c = caseOf(byId(id));
      // A saved plan, so the stop note can say it is ready (8.2.16).
      const plan = planNotifications({
        ...c.planner,
        habit: { ...c.planner.habit, hasPlan: true },
        startSince: c.today,
        horizonDays: 35,
      });
      const byDay = new Map<number, string[]>();
      for (const slot of plan.slots) {
        const day = diffDays(c.today, slot.localDate) + 1;
        byDay.set(day, [...(byDay.get(day) ?? []), slot.type]);
        if (slot.type === "wird_reminder") expect(familyOf(slot.templateId)).toBe("start");
      }
      // Today's 08:00 is after the anchor, so day 1's reminder is past.
      const expected = [2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 21];
      expect([...byDay.keys()].sort((a, b) => a - b)).toEqual([...expected, 28]);
      for (const day of expected) expect(byDay.get(day)).toEqual(["wird_reminder"]);
      expect(byDay.get(28)).toEqual(["quiet_notice"]);
      const stop = plan.slots.find((slot) => slot.type === "quiet_notice")!;
      expect(renderSlot(stop).en).toBe("Your reminders: Reminders are stopped for now. Your plan is ready whenever suits you.");
    });
  }

  for (const id of ["ls5-earn-back-self", "ls5-earn-back-child"]) {
    it(`${id}: no earn-back note after window day 1, and every earn-back line names a path still open (D2)`, () => {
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
        const full = at.days.some((day) => day.localDate === slot.localDate && day.fullMet);
        expect(earnBackPath(at.snapshot.headline.earnBack, slot.localDate, at.snapshot.streak.doneToday, full)?.key).toBe(slot.vars.path);
      }
    });
  }

  for (const id of ["ls-e-elsewhere-self", "ls-e-elsewhere-child", "v2-kept-elsewhere"]) {
    it(`${id}: LS-E sends nothing but the user's own Later`, () => {
      const c = caseOf(byId(id));
      expect(c.slots.filter(({ slot }) => slot.type !== "remind_later" && slot.type !== "friday_kahf")).toEqual([]);
    });
  }

  it("cp2-bedtime-grace-month: no bedtime reminder while grace covers, and Settings says so (set.type.late hint)", () => {
    const c = caseOf(byId("cp2-bedtime-grace-month"));
    expect(c.todaySlots.filter(({ slot }) => slot.type === "late_reminder")).toEqual([]);
    expect(strings.en.notifTypeLateHint).toMatch(/only on days your streak has no grace day to cover it, at most twice a week/);
    expect(strings.ar.notifTypeLateHint).toMatch(/لا يسدّ فيها يوم سماح مكان اليوم فقط، ومرتين في الأسبوع على الأكثر/);
  });

  it("cp2-week-default-cadence: the seven-day evening sitter gets the evening cue every evening, in more than one kind", () => {
    const days = simulate(byId("cp2-week-default-cadence"));
    const kinds = days.flatMap((day) => day.slots.filter((slot) => slot.type === "streak_at_risk").map((slot) => familyOf(slot.templateId)));
    expect(kinds).toHaveLength(7);
    // Gain and at most two grace-stake evenings; with no month goal set the month kind never comes.
    expect(new Set(kinds)).toEqual(new Set(["gain", "graceStake"]));
    expect(kinds.filter((kind) => kind === "graceStake").length).toBeLessThanOrEqual(2);
  });

  it("cp2-week-default-cadence-month-end: with the month ring 5 days or less from full, the week has three evening kinds (WP-19)", () => {
    const days = simulate(byId("cp2-week-default-cadence-month-end"));
    const kinds = days.flatMap((day) => day.slots.filter((slot) => slot.type === "streak_at_risk").map((slot) => familyOf(slot.templateId)));
    expect(kinds).toHaveLength(7);
    expect(kinds).toContain("monthEvening");
    expect(new Set(kinds).size).toBeGreaterThanOrEqual(3);
    expect(kinds.filter((kind) => kind === "graceStake").length).toBeLessThanOrEqual(2);
  });

  it("cp2-week-default-cadence-bedtime: the bedtime reminder fires at most twice in any 7 days (3.5)", () => {
    const days = simulate(byId("cp2-week-default-cadence-bedtime"));
    const bedtimes = days.filter((day) => day.slots.some((slot) => slot.type === "late_reminder"));
    expect(bedtimes.length).toBeLessThanOrEqual(2);
  });
});

describe("WP-03 headline kinds, rest days and settings", () => {
  const fixture = (id: string) => {
    const found = fixtures.find((entry) => entry.id === id);
    if (!found) throw new Error(`no fixture ${id}`);
    return found;
  };
  const wp03Case = (entry: Fixture) => buildCase(entry, { habit: wp03HabitInputs(entry) });

  it("probe-day0: a saved plan with nothing counted yet is start, split from empty", () => {
    const c = wp03Case(fixture("probe-day0"));
    expect(c.project(c.today, c.now).snapshot.headline).toEqual({ kind: "start" });
    // 8.3 home.start.review: something is known already, so the first wird starts from it.
    expect(c.home(c.now).message.en).toBe("Your first wird, from what you know: 1 page.");
    // The deployed reminders treat start as they treated empty.
    expect(c.plan.slots.map((slot) => slot.type)).toEqual(caseOf(fixture("probe-day0")).plan.slots.map((slot) => slot.type));
  });

  it("cp2-rest-day-paused-row: rest_day is read before the paused branch, on Home, the widget and reminders", () => {
    const c = wp03Case(fixture("cp2-rest-day-paused-row"));
    const snapshot = c.project(c.today, c.now).snapshot;
    expect(snapshot.headline).toEqual({ kind: "rest_day", length: 10 });
    expect(c.home(c.now).message).toEqual({ en: strings.en.habitRestDayToday, ar: strings.ar.habitRestDayToday });
    expect(c.widgetToday.en.every((entry) => entry.state === "day_off")).toBe(true);
    expect(c.todaySlots.filter(({ slot }) => WIRD_TYPES.has(slot.type))).toEqual([]);
  });

  it("v4-rest-weekday-after-missed-week: rest rows come only from the dated history", () => {
    const entry = fixture("v4-rest-weekday-after-missed-week");
    const habit = wp03HabitInputs(entry);
    const c = buildCase(entry, { habit });
    // The missed week stays missed: no rest row before `from`, and today (Thursday) is a fresh start.
    const today = c.project(c.today, c.now);
    expect(today.snapshot.headline.kind).toBe("fresh_start");
    expect(today.days.filter((day) => day.status === "paused")).toEqual([]);
    // Tomorrow is Friday, a rest day with no run going into it: set aside, with no wird reminder.
    const friday = addDays(c.today, 1);
    const fridayAt = c.clock.at(friday, 9 * 60);
    const projected = c.project(friday, fridayAt).snapshot;
    expect(projected.headline).toEqual({ kind: "rest_day", length: 0 });
    expect(isSetAsideToday(projected, null, friday)).toBe(true);
    expect(c.plan.slots.filter((slot) => slot.localDate === friday && WIRD_TYPES.has(slot.type))).toEqual([]);
    // Without the record, Friday gets its reminder as before.
    expect(caseOf(entry).plan.slots.some((slot) => slot.localDate === friday && WIRD_TYPES.has(slot.type))).toBe(true);
  });

  it("v2-declined-earnback: a window whose start equals habit_earnback_declined is ended", () => {
    const entry = fixture("v2-declined-earnback");
    const habit = wp03HabitInputs(entry);
    expect(habit.earnBackDeclined).not.toBeNull();
    const c = buildCase(entry, { habit });
    expect(c.project(c.today, c.now).snapshot.headline.kind).not.toBe("earn_back");
    expect(c.plan.slots.some((slot) => slot.type === "earnback_open")).toBe(false);
    expect(caseOf(entry).project(entry.today, caseOf(entry).now).snapshot.headline.kind).toBe("earn_back");
  });
});

describe("WP-05 welcome back on Home", () => {
  const byId = (id: string) => {
    const fixture = fixtures.find((candidate) => candidate.id === id);
    if (!fixture) throw new Error(`no fixture ${id}`);
    return fixture;
  };
  const AYAH_REVIEW = { kind: "review", href: "/flashcards/session" } as const;
  const minutes = { unit: "minutes", minutes: 5 } as const;

  const welcome = (c: Case) => {
    const snapshot = c.project(c.today, c.now).snapshot;
    const facts = welcomeBackFacts(c.days, c.today);
    const place = (step: typeof AYAH_REVIEW | Readonly<{ kind: "welcome_back"; href: "/hifz/review" }>) =>
      welcomeBackPlacement({ headline: snapshot.headline.kind, gap: facts.gap, hasPlan: true, step, elsewhere: false });
    const models = Object.fromEntries(
      LANGUAGES.map((language) => [
        language,
        welcomeBackModel({
          gap: facts.gap,
          lifetime: facts.lifetime,
          wbMode: false,
          step: minutes,
          lighterStep: minutes,
          lighter: "none",
          remindersStopped: false,
          answered: false,
          showZayt: true,
          language,
        }),
      ]),
    ) as Record<Language, WelcomeBackModel | null>;
    return { snapshot, facts, place, models };
  };

  for (const id of ["probe-missed7", "ls6-away-10-self", "ls6-away-10-child", "cp3-child-gap-10"]) {
    it(`${id}: the welcome back shows on every plan, holds Home's one Zayt, and comeback taps land on it`, () => {
      const c = caseOf(byId(id));
      const { snapshot, place, models } = welcome(c);
      expect(snapshot.headline.kind).toBe("fresh_start");
      // One welcome back for every plan (LR-8 fallback), a page plan's welcome-back review included.
      expect(place({ kind: "welcome_back", href: "/hifz/review" })).toBe("engagement");
      expect(place(AYAH_REVIEW)).toBe("engagement");
      for (const language of LANGUAGES) {
        const model = models[language]!;
        expect(model.tier).toBe(7);
        expect(model.title).toBe(strings[language]["wb.title"]);
        expect(model.ask).not.toBeNull();
        // Child-eligible: no adult line on the card (2.9.5, P-14).
        expect(model.keys.filter((key) => (COPY_META as Readonly<Record<string, CopyMeta>>)[key]?.adult === true)).toEqual([]);
      }
      // 5.2: the welcome back's A04 wave, never a juz notice or the streak still beside it.
      expect(homeZaytHolder({ showZayt: true, welcomeBack: true, juzNotice: true })).toBe("welcome");
      // The widget's fresh start and today's comeback notes open Home, where the card opens the step.
      for (const entry of c.widgetToday.en.filter((item) => item.state === "fresh_start")) expect(entry.tap).toBe("home");
      for (const { slot } of c.todaySlots.filter(({ slot }) => slot.type === "comeback")) expect(slot.route).toBe("home");
    });
  }
});

describe("WP-06 Home streak card", () => {
  const byId = (id: string) => {
    const fixture = fixtures.find((candidate) => candidate.id === id);
    if (!fixture) throw new Error(`no fixture ${id}`);
    return fixture;
  };

  it("2.9.1, D-48: Home's Zayt still has the widget's mood family at every widget change today", () => {
    const problems: string[] = [];
    for (const fixture of fixtures) {
      const c = caseOf(fixture);
      for (const entry of c.widgetToday.en) {
        const at = new Date(Math.max(entry.startsAt, c.now.getTime()));
        if (!entry.pose || at.getTime() >= c.endOfToday.getTime()) continue;
        const zayt = c.home(at).card.en.model.zayt;
        if (!zayt) continue;
        const widget = widgetZaytMood(entry.pose);
        if (zayt.mood !== widget) {
          problems.push(`${fixture.id} ${hhmmOf(c.clock, at)}: Home ${zayt.pose} (${zayt.mood}), widget ${entry.pose} (${widget})`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("cp3-london-winter-stake and -nonstake: Home at V is eager on the stake evening and warm on the gain evening (D-48)", () => {
    for (const [id, mood] of [
      ["cp3-london-winter-stake", "eager"],
      ["cp3-london-winter-nonstake", "warm"],
    ] as const) {
      const c = caseOf(byId(id));
      const V = c.oracle.V!;
      const at = V.getTime() >= c.now.getTime() ? V : c.now;
      for (const language of LANGUAGES) {
        expect([id, c.home(at).card[language].model.zayt?.mood]).toEqual([id, mood]);
      }
      const widget = c.widgetAt("en", at);
      expect([id, widgetZaytMood(widget!.pose!)]).toEqual([id, mood]);
    }
  });

  it("2.9.1: on a milestone evening Home rebuilds at V and shows home.near from then, as the push and widget do", () => {
    let checked = 0;
    for (const fixture of fixtures) {
      const c = caseOf(fixture);
      const V = c.oracle.V;
      if (!V || V.getTime() <= c.now.getTime() || V.getTime() >= c.endOfToday.getTime()) continue;
      const atV = c.home(V).card.en;
      if (atV.model.dayState !== "DAY-OPEN" || atV.view.evening !== "milestone") continue;
      checked += 1;
      // The card the app holds from now follows homeNextChange; one of its rebuilds lands on V.
      let at = c.now;
      const stops: number[] = [];
      while (at.getTime() < V.getTime()) {
        const card = c.home(at).card.en;
        const next = homeNextChange({
          now: at,
          times: card.times,
          eagerStartsAt: card.view.deadline.eagerStartsAt,
          clock: c.clock,
        });
        if (!next) break;
        stops.push(next.getTime());
        at = next;
      }
      expect([fixture.id, stops.includes(V.getTime())]).toEqual([fixture.id, true]);
      const near = atV.view.facts.streakMilestoneIn;
      if (near !== null && near >= 1 && near <= 3 && atV.view.deadline.phase !== "rest") {
        for (const language of LANGUAGES) {
          const keys = c.home(V).card[language].model.notes.map((note) => note.key);
          expect([fixture.id, language, keys.includes("home.near")]).toEqual([fixture.id, language, true]);
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("cp3-five-home-opens: five opens on one open day show one line and one Zayt line (D-10)", () => {
    const c = caseOf(byId("cp3-five-home-opens"));
    const opens = (c.fixture.homeOpens ?? []).map((open) => c.clock.at(c.today, minutesOf(open)));
    expect(opens).toHaveLength(5);
    for (const language of LANGUAGES) {
      // Each open stores what it showed for its slot, as the app does, and the next open reads it.
      const stored: Record<string, string> = {};
      const lines = new Set<string>();
      const speech: string[] = [];
      for (const at of opens) {
        const base = c.home(at).card[language];
        expect(base.model.dayState).toBe("DAY-OPEN");
        lines.add(base.model.message.text);
        const slot = base.model.zayt!.slot;
        const again = c.homeCard(at, language, stored);
        const key = again.model.zayt!.speech!.key;
        if (stored[slot] !== key) stored[slot] = key;
        speech.push(key);
      }
      expect(lines.size).toBe(1);
      // A morning line gives way once after noon; otherwise the line holds.
      expect(new Set(speech).size).toBeLessThanOrEqual(2);
      for (const [index, key] of speech.entries()) {
        const preds = (COPY_META as Readonly<Record<string, CopyMeta>>)[key]?.preds ?? [];
        if (preds.includes("am")) expect(opens[index].getHours()).toBeLessThan(12);
      }
    }
  });

  it("cp3-month-impossible-day-12: the ring shows the count only, never a target that cannot fill (D-54)", () => {
    const c = caseOf(byId("cp3-month-impossible-day-12"));
    for (const language of LANGUAGES) {
      const month = c.home(c.now).card[language].model.month!;
      expect(month.progress).toBeNull();
      expect(month.line.key).toBe("home.month.count");
      expect(month.line.text).toBe(language === "en" ? "This month: 4 wird days." : "أيام الوِرد هذا الشهر: ٤.");
    }
  });

  it("v2-declined-earnback: Home offers Start a new streak while the window is open, and not once it is declined", () => {
    const entry = byId("v2-declined-earnback");
    const open = caseOf(entry);
    const earnBack = open.home(open.now).card.en.model.earnBack!;
    expect(earnBack.fresh.text).toBe(strings.en["home.earnback.fresh"]);
    expect(earnBack.windowStart).toBe(wp03HabitInputs(entry).earnBackDeclined);
    const declined = buildCase(entry, { habit: wp03HabitInputs(entry) });
    expect(declined.home(declined.now).card.en.model.earnBack).toBeNull();
  });

  for (const id of ["ls-e-elsewhere-self", "ls-e-elsewhere-child"]) {
    it(`${id}: Home stays the normal card under LS-E, and a later wird day in Hafiz shows home.elsewhere.back`, () => {
      const c = caseOf(byId(id));
      const card = c.home(c.now).card.en.model;
      expect(card.dayState).toBe("DAY-OPEN");
      expect(card.message.key).toMatch(/^home\.open/);
      expect(
        elsewhereBackShows({ elsewhere: addDays(c.today, -1), today: c.today, doneToday: true, closedFor: null }),
      ).toBe(true);
    });
  }
});

describe("WP-07 off-app entry and Show streak", () => {
  const byId = (id: string) => {
    const fixture = fixtures.find((candidate) => candidate.id === id);
    if (!fixture) throw new Error(`no fixture ${id}`);
    return fixture;
  };
  /** The fixture with today recorded as a wird day, entered away from Hafiz or not. */
  const withToday = (fixture: Fixture, offApp: boolean): Fixture => ({
    ...fixture,
    id: `${fixture.id}+today${offApp ? "-offapp" : ""}`,
    history: [...fixture.history, { on: 0, status: "done", ...(offApp ? { offApp: true } : {}) }],
  });

  it("cp2-offapp-milestone: the entry that reaches 7 shows done everywhere and celebrates nothing until a session end (6.5)", () => {
    const fixture = byId("cp2-offapp-milestone");
    const recited = buildCase(withToday(fixture, false));
    const offApp = buildCase(withToday(fixture, true));
    for (const language of LANGUAGES) {
      expect(recited.home(recited.now).card[language].model.message.key).toBe("home.milestone.plain");
      expect(recited.widgetAt(language, recited.now)!.state).toBe("milestone");
      const card = offApp.home(offApp.now).card[language];
      expect(card.view.dayState).toBe("DAY-DONE");
      expect(card.view.flags).toMatchObject({ offApp: true, milestone: false, lifetimeMilestone: false });
      expect(card.model.message).toEqual({ key: "home.done", text: strings[language]["home.done"] });
      // 2.9 DAY-DONE offApp: the A06 poster, not the milestone's A07.
      expect(card.model.zayt?.pose).toBe("done");
      expect(card.model.offApp).toBeNull();
      expect(offApp.widgetAt(language, offApp.now)!.state).toBe("done");
    }
    // The streak and wird days still count the day.
    expect(offApp.home(offApp.now).card.en.view.facts.streak).toBe(7);
  });

  it("cp3-offapp-2345-stake: the entry is offered on the card at 23:45, and once made the day reads done, not eager", () => {
    const fixture = byId("cp3-offapp-2345-stake");
    const open = caseOf(fixture);
    const done = buildCase(withToday(fixture, true));
    for (const language of LANGUAGES) {
      const offer = open.home(open.now).card[language].model.offApp!;
      expect(offer.today?.text).toBe(strings[language]["home.offapp"]);
      expect(offer.done.text).toBe(strings[language]["home.offapp.done"]);
      expect(offer.undo.text).toBe(strings[language]["home.offapp.undo"]);
      const card = done.home(done.now).card[language];
      expect(card.view.dayState).toBe("DAY-DONE");
      expect(card.model.message.key).toBe("home.done");
      expect(card.model.zayt?.mood).not.toBe("eager");
      expect(done.widgetAt(language, done.now)!.state).toBe("done");
    }
    expect(done.home(done.now).card.en.view.facts.stake).toBe("none");
  });

  it("D-16: the entry never appears in a notification or on the widget", () => {
    const phrases = LANGUAGES.flatMap((language) => [strings[language]["home.offapp"], strings[language]["home.offapp.done"]]);
    const found: string[] = [];
    for (const fixture of fixtures) {
      const c = caseOf(fixture);
      const texts = [
        ...c.slots.flatMap((slot) => LANGUAGES.map((language) => slot.text[language])),
        ...LANGUAGES.flatMap((language) => c.widget[language].entries.map((entry) => entry.line ?? "")),
      ];
      for (const text of texts) if (phrases.some((phrase) => text.includes(phrase))) found.push(`${fixture.id}: ${text}`);
    }
    expect(found).toEqual([]);
  });

  it("cp3-show-streak-off-grace: with the streak hidden no surface names a stake or turns eager, and Home uses plain forms (D-17)", () => {
    const c = caseOf(byId("cp3-show-streak-off-grace"));
    const stakeKeys = /^home\.(open\.graceStake|open\.evening|makeup\.stake|makeup\.grace|title$|lifetime$|near|eve$|milestone$)/;
    for (const at of c.homeInstants) {
      if (at.getTime() >= c.endOfToday.getTime()) continue;
      for (const language of LANGUAGES) {
        const card = c.home(at).card[language];
        expect(card.view.evening === "graceStake" || card.view.evening === "streakStake").toBe(false);
        expect(card.view.facts.stake).toBe("none");
        expect(card.model.title.key).toBe("home.title.plain");
        expect(card.model.keys.filter((key) => stakeKeys.test(key))).toEqual([]);
        expect(card.model.zayt?.mood).not.toBe("eager");
      }
    }
    for (const language of LANGUAGES) {
      for (const entry of c.widgetToday[language]) {
        expect(["eager", "last"]).not.toContain(entry.level);
      }
    }
  });
});

describe("WP-04 widget v4", () => {
  const byId = (id: string) => {
    const fixture = fixtures.find((candidate) => candidate.id === id);
    if (!fixture) throw new Error(`no fixture ${id}`);
    return fixture;
  };

  it("cp3-offapp-2345-stake: in rest (R_day to E) the widget sits and nothing escalates", () => {
    const c = caseOf(byId("cp3-offapp-2345-stake"));
    expect(c.now.getTime()).toBeGreaterThanOrEqual(c.oracle.Rday.getTime());
    for (const language of LANGUAGES) {
      const entry = c.widgetAt(language, c.now)!;
      expect(entry).toMatchObject({ state: "rest", level: "rest", scene: "midnight", pose: "sit_halo", flame: "unlit" });
    }
  });

  it("cp2-kept-today-after-pause: the widget shows day_off, the same art and line as excused and rest days", () => {
    const c = caseOf(byId("cp2-kept-today-after-pause"));
    const entry = c.widgetAt("en", c.now)!;
    expect(entry).toMatchObject({
      state: "day_off",
      scene: "calm",
      pose: "sit",
      flame: "outline",
      line: strings.en["w.dayoff"],
      tap: "home",
    });
    expect(c.widgetAt("ar", c.now)!.line).toBe(strings.ar["w.dayoff"]);
  });

  it("cp2-tier5-run-ends: the lamp keeps its lifetime tier and shows no number until a wird day is done (D-35)", () => {
    const c = caseOf(byId("cp2-tier5-run-ends"));
    // 250 wird days: the fifth step of the lamp, tier 4 counted from 0.
    for (const entry of c.widgetToday.en) {
      expect(entry).toMatchObject({ state: "fresh_start", count: null, tier: 4, flame: "unlit" });
    }
  });

  it("v2-tz-change: the widget shows its neutral state until the next publish in the new zone", () => {
    const c = caseOf(byId("v2-tz-change"));
    expect(selectWidgetEntry(c.widget.en, c.now.getTime(), false)).toEqual({ kind: "neutral", reason: "zone" });
    expect(selectWidgetEntry(c.widget.en, c.now.getTime(), true).kind).toBe("entry");
  });

  it("4.3: the lamp tier never falls across any fixture's timeline", () => {
    for (const fixture of fixtures) {
      const c = caseOf(fixture);
      for (const language of LANGUAGES) {
        const tiers = c.widget[language].entries.map((entry) => entry.tier);
        tiers.forEach((tier, index) => {
          if (index > 0) expect([fixture.id, tier >= tiers[index - 1]]).toEqual([fixture.id, true]);
        });
      }
    }
  });

  it("4.4 and P-03: no retired face, red ember or reddening sky can be sent to the widget (WP-22)", () => {
    const retired = ["worried", "anxious", "panicked", "relieved", "lonely", "fretful", "nervous", "frantic", "impatient"];
    const poses: readonly string[] = WIDGET_POSES;
    const scenes: readonly string[] = WIDGET_SCENES;
    for (const face of retired) {
      expect([face, poses.includes(face), poses.includes(`${face}_halo`)]).toEqual([face, false, false]);
    }
    expect(scenes).not.toContain("dawn_red");
    for (const fixture of fixtures) {
      for (const entry of caseOf(fixture).widget.en.entries) {
        expect([fixture.id, poses.includes(entry.pose ?? "rest"), scenes.includes(entry.scene)]).toEqual([fixture.id, true, true]);
      }
    }
  });
});

describe("WP-21 links on this device", () => {
  const byId = (id: string) => {
    const fixture = fixtures.find((candidate) => candidate.id === id);
    if (!fixture) throw new Error(`no fixture ${id}`);
    return fixture;
  };
  const buddyRows = (fixture: Fixture, statuses: Record<number, HabitDay["status"]>, extra: Partial<Parameters<typeof linkDayRows>[0]> = {}) => {
    const c = caseOf(fixture);
    const days: HabitDay[] = Object.entries(statuses).map(([offset, status]) => ({
      localDate: addDays(c.today, Number(offset)),
      status,
      fullMet: false,
    }));
    return { c, rows: linkDayRows({ days, today: c.today, pause: null, rest: null, makeUpPending: false, recitedToday: false, ...extra }) };
  };
  const buddyLink = (overrides: Partial<LinkView> = {}): LinkView => ({
    id: "00000000-0000-4000-8000-000000000001",
    kind: "buddy",
    role: "buddy",
    name: "Maryam",
    child: false,
    otherKeptToday: true,
    recitedToday: null,
    together: null,
    otherStreak: null,
    shareKept: true,
    shareTogether: true,
    cheersIn: [],
    cheersSent: [],
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  });
  const eveningKindOf = (plan: ReturnType<typeof planNotifications>, date: LocalDate) =>
    plan.evenings.find((item) => item.localDate === date)?.kind ?? null;

  it("cp2-buddy-excused-6: the buddy's excused days post as kept, today's as nothing yet, so no row shows an excuse and no cue fires", () => {
    const fixture = byId("cp2-buddy-excused-6");
    const excused = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [index - 5, "excused" as const]));
    const { c, rows } = buddyRows(fixture, excused);
    expect(rows.filter((row) => row.local_date < c.today && row.local_date >= addDays(c.today, -5)).every((row) => row.state === "kept")).toBe(true);
    expect(rows.find((row) => row.local_date === c.today)?.state).toBe("open");
    // The server reports "Kept today" only for a kept row, so the receiver's cue stays off.
    expect(buddiesKeptToday([buddyLink({ otherKeptToday: false })], new Set())).toEqual([]);
    expect(eveningKindOf(planNotifications({ ...c.planner, buddy: null }), c.today)).not.toBe("buddy");
  });

  it("cp2-buddy-rest-day: a buddy's rest day is not a kept-today cue, and the evening kind is not buddy", () => {
    const fixture = byId("cp2-buddy-rest-day");
    const c = caseOf(fixture);
    const weekday = weekdayOf(c.today) as Weekday;
    const { rows } = buddyRows(fixture, { 0: "paused", [-1]: "done" }, { rest: { from: addDays(c.today, -30), weekdays: [weekday], previous: null } });
    expect(rows.find((row) => row.local_date === c.today)?.state).toBe("open");
    expect(eveningKindOf(planNotifications({ ...c.planner, buddy: null }), c.today)).not.toBe("buddy");
    // With a cue, the same evening is the buddy kind: the input alone decides it.
    expect(eveningKindOf(planNotifications({ ...c.planner, buddy: { name: "Maryam", togetherDays: null } }), c.today)).toBe("buddy");
  });

  it("cp2-buddy-time-zones: each person's rows use their own local dates", () => {
    const fixture = byId("cp2-buddy-time-zones");
    const { c, rows } = buddyRows(fixture, { 0: "done" });
    expect(rows.at(-1)).toMatchObject({ local_date: c.today, state: "kept", final: false });
    // The buddy's zone only changes which local date its own device posts; the receiver never converts it.
    const buddyToday = c.clock.dateOf(c.now) === c.today ? c.today : addDays(c.today, -1);
    expect(linkDayRows({ days: [], today: buddyToday, pause: null, rest: null, makeUpPending: false, recitedToday: false }).at(-1)?.local_date).toBe(buddyToday);
  });

  it("cp2-cheer-after-r: a cheer that arrives after the last reminder rides none and adds none", () => {
    const c = caseOf(byId("cp2-cheer-after-r"));
    const late = c.clock.at(c.today, 23 * 60 + 30);
    const without = planNotifications({ ...c.planner, now: late });
    const plan = planNotifications({ ...c.planner, now: late, cheer: { kind: "cheer", buddy: "Maryam", localDate: c.today } });
    expect(plan.cheerPlaced).toBe(false);
    expect(plan.slots.length).toBe(without.slots.length);
    expect(plan.slots.some((slot) => slot.cheer)).toBe(false);
  });

  it("cp2-cheer-to-finished: a cheer to a receiver who finished shows on Home only", () => {
    const c = caseOf(byId("cp2-cheer-to-finished"));
    const at = c.clock.at(c.today, 20 * 60).toISOString();
    const cheers = cheersToday([buddyLink({ cheersIn: [{ kind: "wave", localDate: c.today, at }] })], {
      today: c.today,
      dateOf: (when) => c.clock.dateOf(when),
    });
    expect(cheers).toHaveLength(1);
    // readLinkSurfaces passes no planner cheer for a kept day; the planner drops one anyway.
    const plan = planNotifications({ ...c.planner, cheer: { kind: "wave", buddy: "Maryam", localDate: c.today } });
    expect(plan.cheerPlaced).toBe(false);
  });

  it("cp2-child-parent-link: a child device sees its parent link through the token and never a buddy", () => {
    const fixture = byId("cp2-child-parent-link");
    expect(fixture.profile).toBe("child");
    const parent = buddyLink({ kind: "parent", role: "child", name: "Ahmad", otherKeptToday: null });
    const device = { mode: "device" as const, userId: null, fetchedAt: "2026-01-01T00:00:00Z", links: [parent] };
    expect(linksFor(device, { userId: null, child: true })).toEqual([parent]);
    const account = { mode: "account" as const, userId: "u", fetchedAt: "2026-01-01T00:00:00Z", links: [buddyLink(), parent] };
    expect(linksFor(account, { userId: "u", child: true }).map((item) => item.kind)).toEqual(["parent"]);
    expect(linkOffers({ links: [], child: true, signedIn: false })).toMatchObject({ buddy: false, parentCode: true });
    // No cheer goes from the child to the parent.
    expect(cheerChoices(parent, true)).toEqual([]);
  });

  it("cp3-buddy-pause-60: the paused buddy's dates post as held and final, so the figure holds; today is never final", () => {
    const fixture = byId("cp3-buddy-pause-60");
    const c = caseOf(fixture);
    const pause = { start: addDays(c.today, -60), end: c.today };
    const statuses = Object.fromEntries(Array.from({ length: 61 }, (_, index) => [index - 60, "paused" as const]));
    const { rows } = buddyRows(fixture, statuses, { pause });
    expect(rows.every((row) => row.state === "held")).toBe(true);
    expect(rows.filter((row) => !row.final).map((row) => row.local_date)).toEqual([c.today]);
  });

  it("cp3-buddy-together-30-break: the earn-back rewrites the missed date as kept, and the row never names the break", () => {
    const fixture = byId("cp3-buddy-together-30-break");
    const c = caseOf(fixture);
    const missed = addDays(c.today, -4);
    const done = Object.fromEntries(Array.from({ length: 29 }, (_, index) => [index - 29, "done" as const]));
    delete done[-4];
    const broken = buddyRows(fixture, done).rows.find((row) => row.local_date === missed);
    expect(broken).toMatchObject({ state: "open", final: true });
    const restored = buddyRows(fixture, { ...done, [-4]: "earned_back" }).rows.find((row) => row.local_date === missed);
    expect(restored).toMatchObject({ state: "kept", final: true });
    // The hold line says how the figure comes back, never whose day broke or why.
    for (const language of ["en", "ar"] as const) {
      const hold = strings[language]["link.together.hold"];
      expect(hold).not.toMatch(/miss|excus|فات|عذر/i);
    }
  });
});

describe("WP-19 month ring and full weeks", () => {
  const byId = (id: string) => {
    const fixture = fixtures.find((candidate) => candidate.id === id);
    if (!fixture) throw new Error(`no fixture ${id}`);
    return fixture;
  };
  const monthOf = (fixture: Fixture, hijri?: (date: LocalDate) => ReturnType<typeof hijriDateOf>) => {
    const c = caseOf(fixture);
    return monthGoalForSettings({
      days: c.days,
      date: c.today,
      settings: {
        ...parseHabitSettings(new Map()),
        monthGoal: fixture.future.monthGoal as number,
        monthCalendar: fixture.future.monthCalendar === "hijri" ? "hijri" : "gregorian",
        setupDate: fixture.setupDaysAgo !== undefined ? addDays(c.today, -fixture.setupDaysAgo) : null,
      },
      language: "en",
      hijri,
    })!;
  };

  it("cp3-month-impossible-day-12: the target drops on day 12 and finish strong is sized from the 20 days left (D-54)", () => {
    expect(monthOf(byId("cp3-month-impossible-day-12"))).toMatchObject({
      planned: 31,
      target: 25,
      count: 4,
      stillPossible: false,
      finishStrong: { k: 16, m: 20 },
    });
  });

  it("cp2-hijri-month-8-missed: Jumada I 1448 counts 22 wird days of 30 planned", () => {
    const fixture = byId("cp2-hijri-month-8-missed");
    if (!hijriDateOf(fixture.today)) return; // no umalqura calendar in this runtime
    expect(monthOf(fixture, hijriDateOf)).toMatchObject({ calendar: "hijri", count: 22, planned: 30, target: 24 });
  });

  it("v2-monthly-excuse-week-boundary: an excuse across a week boundary keeps both weeks full", () => {
    const c = caseOf(byId("v2-monthly-excuse-week-boundary"));
    const days = toDayMap(c.days);
    // Today is a Thursday; Wednesday and Thursday weeks split the excuse (days -9 to -4) in two, and
    // both weeks end inside the 20 kept days.
    for (const weekStart of [3, 4]) {
      const firstOf = (date: LocalDate) => addDays(date, -((weekdayOf(date) - weekStart + 7) % 7));
      const [before, after] = [firstOf(addDays(c.today, -9)), firstOf(addDays(c.today, -4))];
      expect(after).toBe(addDays(before, 7));
      expect([isFullWeek(days, before), isFullWeek(days, after)]).toEqual([true, true]);
      expect(countFullWeeks(days, c.today, weekStart)).toBe(2);
    }
  });
});

describe("pending behavior, turned on by later packages", () => {
  for (const fixture of fixtures) {
    for (const pending of fixture.pending) {
      it.todo(
        `${pending.wp} ${fixture.id}: ${pending.rule}${pending.expect !== undefined ? ` (expect ${JSON.stringify(pending.expect)})` : ""}`,
      );
    }
  }
  // Cross-surface rules with no deployed surface to read yet.
  it.todo(
    "WP-18 P-17: the evening kind is stored in engagement_log per date and read through settleEveningKind by the notification, widget, Home and session end",
  );
});

describe("WP-12 the comeback ladder, landmarks and the stop notes", () => {
  const family = (templateId: string) => templateById(templateId)?.family;
  const variants = (prefix: string) => fixtures.filter((entry) => entry.id === prefix || entry.id.startsWith(`${prefix}-`));
  /** The comeback-type slots of a case, by the gap they fall on. */
  // The week from the fixture's today: the plan itself reaches 14 days (3.13).
  const ladder = (c: Case, last: LocalDate) =>
    c.slots
      .filter(({ slot }) => slot.localDate < addDays(c.today, 7))
      .filter(({ slot }) => slot.type === "comeback" || slot.type === "quiet_notice")
      .map(({ slot }) => [diffDays(last, slot.localDate), slot.type, family(slot.templateId)]);

  for (const fixture of variants("ls7-away-20")) {
    it(`${fixture.id}: from gap 20, only the day-21 note in the week (3.11)`, () => {
      const c = caseOf(fixture);
      expect(ladder(c, addDays(c.today, -20))).toEqual([[21, "comeback", "comeback14"]]);
    });
  }

  for (const fixture of variants("ls8-away-40")) {
    it(`${fixture.id}: from gap 40, one week-start landmark a week and nothing else (3.11)`, () => {
      const c = caseOf(fixture);
      const sent = ladder(c, addDays(c.today, -40));
      expect(sent).toHaveLength(1);
      expect(sent[0][2]).toBe("landmark");
      const slot = c.slots.find(({ slot }) => slot.type === "comeback")!.slot;
      // The harness has no Hijri calendar and no anniversary in range, so the week start carries it.
      expect([slot.vars.occasion, c.clock.weekdayOf(slot.localDate)]).toEqual(["week", c.planner.weekStart]);
      // Every landmark line is child-eligible (P-14).
      expect(COPY_META[slot.templateId as keyof typeof COPY_META]).not.toHaveProperty("adult");
    });
  }

  for (const fixture of variants("ls10-quiet")) {
    it(`${fixture.id}: after day 119 nothing but the season invitations, and none fall this week (3.11)`, () => {
      expect(caseOf(fixture).slots).toEqual([]);
    });
  }

  it("probe-missed7: the day-10 and day-14 notes, nothing between (3.11)", () => {
    const c = caseOf(fixtures.find((entry) => entry.id === "probe-missed7")!);
    expect(ladder(c, addDays(c.today, -8))).toEqual([
      [10, "comeback", "comeback7"],
      [14, "comeback", "comeback14"],
    ]);
  });

  it("probe-never-active-backoff: a never-started user stops on day 28 with the plain note, then LS-10 (D13)", () => {
    const c = caseOf(fixtures.find((entry) => entry.id === "probe-never-active-backoff")!);
    const habit = { ...c.planner.habit, hasPlan: true };
    // Set up 60 days ago: day 61 is LS-10, so nothing comes.
    const quiet = planNotifications({ ...c.planner, habit, startSince: c.planner.setupDate });
    expect([quiet.lifecycle, quiet.slots]).toEqual(["LS-10", []]);
    // Day 28 falls in the week: the stop note, in the plain voice, and nothing after it.
    const stop = planNotifications({ ...c.planner, habit, startSince: addDays(c.today, -25), showZayt: true });
    const notes = stop.slots.filter((slot) => slot.type === "quiet_notice");
    expect(notes.map((slot) => [slot.localDate, slot.templateId, slot.largeIcon])).toEqual([
      [addDays(c.today, 2), "notifTQuietStopStartP", undefined],
    ]);
    expect(stop.slots.filter((slot) => slot.localDate > addDays(c.today, 2))).toEqual([]);
  });

  it("cp3-child-gap-10: the child's comeback notes are child-eligible lines (P-14)", () => {
    const c = caseOf(fixtures.find((entry) => entry.id === "cp3-child-gap-10")!);
    const comebacks = c.slots.filter(({ slot }) => slot.type === "comeback");
    // The 14-day plan (3.13) holds the day-14 and day-21 notes.
    expect(comebacks.map(({ slot }) => diffDays(addDays(c.today, -10), slot.localDate))).toEqual([14, 21]);
    for (const { slot } of comebacks) expect(COPY_META[slot.templateId as keyof typeof COPY_META]).not.toHaveProperty("adult");
  });

  it("v2-hijri-offset: the season and the landmarks read the adjusted Hijri date (D-32)", () => {
    const c = caseOf(fixtures.find((entry) => entry.id === "v2-hijri-offset")!);
    // Umm al-Qura puts 1 Ramadan 1448 on 8 February 2027; with +1 the fixture's day, the 7th, is 1 Ramadan.
    expect(hijriDateOf("2027-02-08")).toEqual({ year: 1448, month: 9, day: 1 });
    expect(seasonOnDate(c.today, 0)).toBeNull();
    expect(seasonOnDate(c.today, 1)).toBe("ramadan");
    expect(adjustedHijriDateOf(c.today, 1)).toEqual({ year: 1448, month: 9, day: 1 });
  });
});

describe("WP-09 the full planner", () => {
  const byId = (id: string) => {
    const found = fixtures.find((entry) => entry.id === id);
    if (!found) throw new Error(`no fixture ${id}`);
    return found;
  };

  it("2.9.1, D-48: the notification large icon is eager exactly when the widget is, at its instant", () => {
    const problems: string[] = [];
    let checked = 0;
    for (const fixture of fixtures) {
      const c = caseOf(fixture);
      // The same plan with Show Zayt on, which only adds the Zayt lines and the icons.
      const plan = planNotifications({ ...c.planner, showZayt: true });
      for (const slot of plan.slots.filter((item) => item.localDate === c.today && item.largeIcon)) {
        const entry = c.widgetAt("en", slot.at);
        if (!entry?.pose) continue;
        checked += 1;
        const iconEager = slot.largeIcon === "zayt_n_eager" || slot.largeIcon === "zayt_n_ready";
        const widgetEager = widgetZaytMood(entry.pose) === "eager";
        if (iconEager !== widgetEager) {
          problems.push(`${fixture.id} ${hhmmOf(c.clock, slot.at)} ${slot.type}: icon ${slot.largeIcon}, widget ${entry.pose}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
    expect(problems).toEqual([]);
  });

  it("2.9.3: cp2-multi-device-evening words every evening kind with cond lines only", () => {
    const c = caseOf(byId("cp2-multi-device-evening"));
    const evenings = c.slots.filter(({ slot }) => slot.type === "streak_at_risk");
    expect(evenings.length).toBeGreaterThan(0);
    for (const { slot } of evenings) expect([slot.templateId, templateById(slot.templateId)?.cond]).toEqual([slot.templateId, true]);
  });
});

describe("GR1-01 honesty and coherence", () => {
  it("notifTRetZ6 counts the days since the return, the same day Home's return strip shows", () => {
    const ids = ["probe-returning", "ls9-returning-self", "ls9-returning-child", "v2-hard-return"];
    let checked = 0;
    for (const fixture of fixtures.filter((item) => ids.includes(item.id))) {
      for (const now of [fixture.now, "05:00"]) {
        const c = buildCase({ ...fixture, now });
        for (const { slot } of c.slots.filter(({ slot }) => templateById(slot.templateId)?.family === "returning")) {
          const home = { en: c.homeCard(slot.at, "en").model.week, ar: c.homeCard(slot.at, "ar").model.week };
          const zayt = {
            en: renderNotification({ ...slot, templateId: "notifTRetZ6" }, "en", () => null).body,
            ar: renderNotification({ ...slot, templateId: "notifTRetZ6" }, "ar", () => null).body,
          };
          expect(home.en?.label.text).toMatch(/^Day \d+ back$/);
          // The same number in English, and Home's own Arabic words ("اليوم الثاني منذ عودتك").
          expect(/^Day (\d+) /.exec(zayt.en)?.[1]).toBe(/^Day (\d+) /.exec(home.en!.label.text)?.[1]);
          expect(zayt.ar.startsWith(home.ar!.label.text)).toBe(true);
          expect(`${zayt.en} ${zayt.ar}`).not.toMatch(/new run|السلسلة الجديدة/);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(4);
  });

  it("the recap labels its year and its streak rule, and a recap share counts the same year", () => {
    const anniversary = "2026-11-12";
    // 400 days with no gap: every fifth day a grace day, so wird days are fewer than streak days.
    const days: HabitDay[] = Array.from({ length: 400 }, (_, index) => ({
      localDate: addDays(anniversary, index - 400),
      status: index % 5 === 0 ? ("grace" as const) : ("done" as const),
      fullMet: false,
    }));
    const figures = recapFiguresOf({
      days,
      anniversary,
      rules: DEFAULT_HABIT_RULES,
      monthOf: (date) => ({ id: date.slice(0, 7), value: date.slice(0, 7) }),
      pagesReviewed: 0,
      juzCompleted: 0,
    });
    expect(figures.wirdDays).toBeLessThan(figures.longest);
    for (const language of LANGUAGES) {
      const lines = recapLines(figures, { showStreak: true, language });
      const longest = lines.find((item) => item.key === "recap.longest")!;
      expect(longest.text.startsWith(language === "en" ? "Longest streak in your year: " : "أطول سلسلة في عامك: ")).toBe(true);
      expect(longest.text).toContain(formatNumber(figures.longest, language));
      expect(longest.note).toBe(strings[language]["recap.streakNote"]);
      // Sharing the wird-day card carries the recap's own longest line, never today's streak.
      const days = lines.find((item) => item.key === "recap.days")!;
      expect(recapShareParts(lines, days)).toEqual({ headline: days.text, streak: longest.text });
      expect(recapShareParts(lines, longest)).toEqual({ headline: longest.text, streak: null });
      // Streak hidden: no streak card, note or shared streak.
      const hidden = recapLines(figures, { showStreak: false, language });
      expect(hidden.map((item) => item.key)).not.toContain("recap.longest");
      expect(recapShareParts(hidden, hidden[0]).streak).toBeNull();
    }
  });

  it("ranks nobody: no rarity labels and no ranking claim on the Board", () => {
    for (const language of LANGUAGES) {
      const map = strings[language] as Readonly<Record<string, string>>;
      expect(Object.keys(map).filter((key) => key.startsWith("achievementRarity."))).toEqual([]);
      expect(map.boardSubtitle).not.toMatch(/rank|consisten|مرتبة|المواظبة/i);
    }
  });

  it("names each switch a study arm narrows today, and no other (WP-23, 9.6)", () => {
    const own = { calmEvenings: false, zaytTalks: true, zaytSounds: true };
    // Today's arm: calm evenings and quiet sounds, the voice as chosen.
    expect(studyNarrowedToday({ calmEvenings: true, zaytTalks: true, zaytSounds: false, ownChoices: own })).toEqual({
      calmEvenings: true,
      zaytTalks: false,
      zaytSounds: true,
    });
    // No arm, or a choice already as narrow as the arm: nothing to say.
    expect(studyNarrowedToday({ ...own, ownChoices: own })).toEqual({ calmEvenings: false, zaytTalks: false, zaytSounds: false });
    expect(studyNarrowedToday({ calmEvenings: true, zaytTalks: false, zaytSounds: false })).toEqual({
      calmEvenings: false,
      zaytTalks: false,
      zaytSounds: false,
    });
  });
});

describe("GR2-01 one step, one month, one season", () => {
  const base = (id: string) => {
    const found = fixtures.find((entry) => entry.id === id);
    if (!found) throw new Error(`no fixture ${id}`);
    return found;
  };
  const PLAN = { method: "standard", unit: "page", newPerDay: 0.5, studyDays: [0, 1, 2, 3, 4, 5, 6] } as const;
  const MEMORIZE: StudyStep = { kind: "memorize", href: "/hifz/memorize" };
  const pages = { kind: "pages" as const, pagesLeft: 0, minutesLeft: 0, reviewLeft: false };
  /** Home's step at `at`: the amount the card words, describeStep's or the minimum (home-card.ts). */
  const homeStepAt = (c: Case, at: Date) => {
    const card = c.homeCard(at, "en");
    return card.view.step.step ?? fullMinimum(c.fixture.minimum, "page");
  };
  const stepSlots = (c: Case) =>
    c.plan.slots.filter((slot) => WIRD_TYPES.has(slot.type) && typeof slot.vars.step === "string");

  it("at every planned instant of a new user's days 1 to 7, the reminder's step is Home's step at that minute", () => {
    const start = "2026-11-12";
    // Day d: d - 1 wird days kept since the plan was saved. Day 1 memorizes its first lines; from
    // day 2 yesterday's page is due, so the resolver opens its review first.
    const cases = new Map<LocalDate, Case>();
    for (let d = 1; d <= 7; d += 1) {
      const today = addDays(start, d - 1);
      const fixture: Fixture = {
        ...base("probe-day0"),
        id: `gr2-new-user-day${d}`,
        today,
        now: "03:00",
        setupDaysAgo: d - 1,
        history: d > 1 ? [{ from: -(d - 1), to: -1, status: "done" }] : [],
        plan: pages,
      };
      const step: StudyStep = d === 1 ? MEMORIZE : { kind: "review", href: "/hifz/review" };
      cases.set(today, buildCase(fixture, { study: { step, newLinesLeft: 7, plan: PLAN, hasMemorized: d > 1 } }));
    }
    let checked = 0;
    for (const c of cases.values()) {
      for (const slot of stepSlots(c)) {
        // Each date's Home is that date's own case: the plan's later dates against Home on that date.
        const home = cases.get(slot.localDate);
        if (!home) continue;
        // A later date forecasts from today's state; day 1's forecast of new lines is replanned after
        // its session (memorized pages from then), so only forecasts from the same state are compared.
        const forecastHasMemorized = c.planner.hasMemorized ?? true;
        if (slot.localDate !== c.today && forecastHasMemorized !== home.planner.hasMemorized) continue;
        const want = homeStepAt(home, slot.at);
        expect({ id: c.fixture.id, date: slot.localDate, type: slot.type, step: decodeStep(slot.vars.step) }).toEqual({
          id: c.fixture.id,
          date: slot.localDate,
          type: slot.type,
          step: want,
        });
        const text = renderSlot(slot);
        for (const language of LANGUAGES) {
          const key = templateById(slot.templateId)?.key;
          const source = key ? (strings[language] as Readonly<Record<string, string>>)[key] : undefined;
          if (source?.includes("{{step}}")) expect(text[language].replace(/[\u2066-\u2069]/g, "")).toContain(formatStep(want, language));
        }
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(7);
    // Day 1 names the new lines today and on later study dates; day 3 names the review minimum.
    const day1 = cases.get(start)!;
    expect(new Set(stepSlots(day1).map((slot) => slot.vars.step))).toEqual(new Set(["newLines:7"]));
    const day3 = cases.get(addDays(start, 2))!;
    expect(new Set(stepSlots(day3).map((slot) => slot.vars.step))).toEqual(new Set(["pages:1"]));
  });

  it.each([
    ["a review day", { kind: "review", href: "/hifz/review" } as StudyStep, { unit: "pages", pages: 1 }],
    ["a cards day", { kind: "cards", href: DAILY_SESSION_HREF } as StudyStep, { unit: "minutes", minutes: 5 }],
  ])("on %s every reminder today names Home's step at its minute", (_label, step, expected) => {
    const fixture: Fixture = { ...base("probe-streak2"), id: "gr2-step-day", plan: pages };
    const c = buildCase(fixture, { study: { step, newLinesLeft: 0, plan: PLAN, hasMemorized: true } });
    const today = stepSlots(c).filter((slot) => slot.localDate === c.today);
    expect(today.length).toBeGreaterThan(0);
    for (const slot of today) {
      expect(decodeStep(slot.vars.step)).toEqual(homeStepAt(c, slot.at));
      expect(decodeStep(slot.vars.step)).toEqual(expected);
    }
  });

  it("the return day's streak card names no amount above the welcome back's half-page offer", () => {
    const away = fixtures.find((entry) => entry.id.startsWith("ls7-away-20") && entry.profile === "self")!;
    const fixture: Fixture = { ...away, plan: pages };
    const study = { step: { kind: "review", href: "/hifz/review" } as StudyStep, newLinesLeft: 0, plan: PLAN, hasMemorized: true };
    const without = buildCase(fixture, { study });
    expect(without.homeCard(without.now, "en").model.message.text).toBe("A new streak starts today. All it takes: 1 page.");
    const c = buildCase(fixture, { study, welcomeBack: true });
    for (const language of LANGUAGES) {
      const message = c.homeCard(c.now, language).model.message;
      expect(message.key).toBe("home.fresh.plain");
      expect(message.text).toBe(strings[language]["home.fresh.plain"]);
      expect(message.text).not.toMatch(/page|minute|صفح|دقائق|دقيقة/);
    }
  });

  it("with nothing due in the plan, the streak card asks for no amount, as Today's wird says no pages are due", () => {
    const fixture: Fixture = { ...base("probe-streak2"), id: "gr2-nothing-due", now: "10:00", plan: pages };
    const c = buildCase(fixture, {
      study: { step: { kind: "home", reason: "done" }, newLinesLeft: 0, plan: PLAN, hasMemorized: true },
    });
    let checked = 0;
    for (const at of c.homeInstants) {
      for (const language of LANGUAGES) {
        const card = c.homeCard(at, language);
        if (card.view.dayState !== "DAY-OPEN" || card.model.message.key === "home.open.rest") continue;
        if (stakeLine(card.view.deadline, card.view.evening, at)) continue;
        expect(card.model.message).toEqual({ key: "home.open.nothingDue", text: strings[language]["home.open.nothingDue"] });
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(4);
    // A step that is due still names its amount.
    const due = buildCase(fixture, { study: { step: MEMORIZE, newLinesLeft: 7, plan: PLAN, hasMemorized: true } });
    expect(due.homeCard(due.now, "en").model.message.text).toContain("7 new lines");
  });

  it.each(["cp3-london-winter-stake", "times-stake-none-1221-r2300", "cp2-steady-2-grace-open-evening"])(
    "%s with nothing due: the deadline stays on Home, and a reminder names a step exactly where Home names the stake",
    (id) => {
      const fixture: Fixture = { ...base(id), id: `gr2-done-${id}`, now: "03:00", plan: pages };
      const c = buildCase(fixture, {
        study: { step: { kind: "home", reason: "done" }, newLinesLeft: 0, plan: PLAN, hasMemorized: true },
      });
      const minimum = fullMinimum(c.fixture.minimum, "page");
      const STAKE_KEY = { grace: "home.open.graceStake", streak: "home.open.evening" } as const;
      const homeKey = (at: Date) => {
        const card = c.homeCard(at, "en");
        const stake = card.view.dayState === "DAY-OPEN" ? stakeLine(card.view.deadline, card.view.evening, at) : null;
        return { card, stake };
      };
      let stakes = 0;
      for (const at of c.homeInstants) {
        const { card, stake } = homeKey(at);
        if (card.view.dayState !== "DAY-OPEN" || card.model.message.key === "home.open.rest") continue;
        expect({ at: at.toISOString(), key: card.model.message.key }).toEqual({
          at: at.toISOString(),
          key: stake ? STAKE_KEY[stake] : "home.open.nothingDue",
        });
        if (stake) {
          stakes += 1;
          expect(card.model.message.text).toContain(formatStep(minimum, "en"));
        }
      }
      expect(stakes).toBeGreaterThan(0);
      // Every wird-type reminder today: a step only at a minute Home names the stake, and then the same.
      let named = 0;
      let plain = 0;
      for (const slot of c.plan.slots.filter((item) => WIRD_TYPES.has(item.type) && item.localDate === c.today)) {
        const { card, stake } = homeKey(slot.at);
        const step = slot.vars.step === undefined ? null : decodeStep(slot.vars.step);
        expect({ type: slot.type, at: slot.at.toISOString(), step }).toEqual({
          type: slot.type,
          at: slot.at.toISOString(),
          step: stake ? minimum : null,
        });
        if (stake) {
          named += 1;
          expect(card.model.message.key).toBe(STAKE_KEY[stake]);
        }
        const key = templateById(slot.templateId)?.key;
        const source = key ? (strings.en as Readonly<Record<string, string>>)[key] : "";
        if (!stake) {
          plain += 1;
          expect(source).not.toContain("{{step}}");
        }
      }
      expect(named).toBeGreaterThan(0);
      expect(plain).toBeGreaterThan(0);
    },
  );

  it("settles the month calendar once from the first language, so both locales' recaps name the same month", async () => {
    const store = await openOutboxDatabase();
    try {
      const unset = parseHabitSettings(new Map());
      expect(unset.monthCalendar).toBeNull();
      // The first read is in Arabic: Hijri is stored, and a later English read keeps it.
      expect(await settleMonthCalendar(store.db, unset, "ar")).toBe("hijri");
      expect(await settleMonthCalendar(store.db, unset, "en")).toBe("hijri");
      const settled = await readHabitSettings(store.db);
      expect(settled.monthCalendar).toBe("hijri");
      // A user's own choice is never replaced.
      await writeUserSetting(store.db, "habit_month_calendar", "gregorian");
      expect(await settleMonthCalendar(store.db, await readHabitSettings(store.db), "ar")).toBe("gregorian");

      // One history, read the way RecapSheet reads it in each language, names one month.
      const anniversary = "2026-11-12";
      const days: HabitDay[] = Array.from({ length: 360 }, (_, index) => ({
        localDate: addDays(anniversary, index - 360),
        status: index % 3 === 0 || (index > 100 && index < 130) ? ("done" as const) : ("grace" as const),
        fullMet: false,
      }));
      const lines = LANGUAGES.map((language) => {
        const calendar = effectiveMonthCalendar(settled, language, true);
        const figures = recapFiguresOf({
          days,
          anniversary,
          rules: DEFAULT_HABIT_RULES,
          monthOf: (date) => {
            const h = calendar === "hijri" ? hijriDateOf(date) : null;
            return h
              ? { id: `h:${h.year}-${h.month}`, value: h.month, calendar: "hijri" as const }
              : { id: `g:${date.slice(0, 7)}`, value: date.slice(0, 7), calendar: "gregorian" as const };
          },
          pagesReviewed: 0,
          juzCompleted: 0,
        });
        return { figures, line: recapLines(figures, { showStreak: true, language }).find((item) => item.key.startsWith("recap.bestMonth"))! };
      });
      expect(lines[0].figures.bestMonth).toEqual(lines[1].figures.bestMonth);
      expect(lines[0].figures.bestMonth?.calendar).toBe("hijri");
      expect(lines[0].line.text.startsWith("Best Hijri month: ")).toBe(true);
      expect(lines[1].line.text.startsWith("أفضل شهر هجري: ")).toBe(true);
      // A Gregorian best month says so in Arabic, and stays "Best month" in English.
      const gregorian = { ...lines[0].figures, bestMonth: { month: "May", count: 20, calendar: "gregorian" as const } };
      expect(recapLines(gregorian, { showStreak: true, language: "en" }).find((item) => item.key === "recap.bestMonth")?.text).toBe(
        "Best month: May, 20 wird days",
      );
      expect(
        recapLines({ ...gregorian, bestMonth: { ...gregorian.bestMonth, month: "مايو" } }, { showStreak: true, language: "ar" }).find(
          (item) => item.key === "recap.bestMonth",
        )?.text,
      ).toBe("أفضل شهر ميلادي: مايو (٢٠ من أيام الوِرد)");
    } finally {
      await store.close();
    }
  });

  it("says Ramadan has begun only on 1 to 7 Ramadan, then offers the time for the rest of it", () => {
    const day = (n: number) => ramadanOfferKey(n);
    expect([1, 2, 7].map(day)).toEqual(["notifRamadanOffer", "notifRamadanOffer", "notifRamadanOffer"]);
    expect([8, 25, 30].map(day)).toEqual(["notifRamadanOfferRest", "notifRamadanOfferRest", "notifRamadanOfferRest"]);
    for (const language of LANGUAGES) {
      const rest = strings[language].notifRamadanOfferRest;
      expect(rest).not.toMatch(/has begun|أقبل/);
      expect(COPY_META.notifRamadanOfferRest).toBeDefined();
    }
    expect(strings.en.notifRamadanOfferRest).toBe(
      "For the rest of Ramadan, would you like your wird reminder after Taraweeh or before Suhoor?",
    );
  });

  it("a replan keeps today's stored line (D-10) and rewords it with the new step", () => {
    const fixture: Fixture = { ...base("probe-streak2"), id: "gr2-replan", plan: pages };
    const before = buildCase(fixture, { study: { step: { kind: "review", href: "/hifz/review" }, newLinesLeft: 0, plan: PLAN, hasMemorized: true } });
    const first = stepSlots(before).find((slot) => slot.localDate === before.today)!;
    expect(decodeStep(first.vars.step)).toEqual({ unit: "pages", pages: 1 });
    // The review is done and the memorize step is next: the same template, the new amount.
    const after = planNotifications({
      ...before.planner,
      todayStep: describeStep({
        study: { step: MEMORIZE },
        minimum: fixture.minimum,
        tally: { pageUnits: 0, countedMs: 0, memorizeStep: false },
        planUnit: "page",
        newLines: 7,
      }),
      preferredTemplates: new Map([[`${first.type}|${first.localDate}`, first.templateId]]),
    });
    const again = after.slots.find((slot) => slot.type === first.type && slot.localDate === first.localDate)!;
    expect(again.templateId).toBe(first.templateId);
    expect(decodeStep(again.vars.step)).toEqual({ unit: "newLines", lines: 7 });
  });
});
