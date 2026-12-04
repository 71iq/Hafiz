# Hafiz engagement study: pre-registration

Status: draft for filing. File this document, with its date, on a public registry (for example OSF) before the first enrollment code is made. Recruitment must not start until it is filed. Any change after filing is a dated amendment, and a change to the consent field list needs a new consent version in the app (`STUDY_CONSENT_VERSION` in `lib/engagement/experiments.ts`) and in the `study-daily` function.

This protocol is engagement spec v4 section 9.4 as the app implements it. The registry of experiments is `STUDY_EXPERIMENTS` in `lib/engagement/experiments.ts`, and tests/unit/study-boundaries.test.ts checks that this document matches it.

## Question

Does the v4 engagement design (adaptive reminders, evening kinds, Zayt's voice, the widget, links and the month goal) raise how often people keep their daily wird by its cutoff, without harming anxious or scrupulous users?

## Design

Stepped wedge over 12 weeks from each participant's enrollment date, on participants' own Android phones in the release build. Study mode is turned on by an enrollment code in Settings > Wird > Your rhythm, so participants keep their data and no separate app is distributed.

| Experiment   | Unit   | Arms                               | From       | Pre-registered outcome | Margin or minimum effect                                                   |
| ------------ | ------ | ---------------------------------- | ---------- | ---------------------- | -------------------------------------------------------------------------- |
| `switch`     | person | switch to v4 after 2, 4 or 6 weeks | enrollment | M-01                   | version difference of 10 percentage points (power target)                  |
| `voice`      | person | Zayt's voice, plain pool           | the switch | M-01                   | non-inferiority margin of 3 percentage points                              |
| `expressive` | day    | expressive evening on, off         | the switch | M-01, M-01b            | lower bound above −2 points on M-01; M-01b not worse by more than 3 points |
| `sounds`     | day    | Zayt's sounds on, off              | the switch | M-01                   | day-level difference of 5 percentage points (power target)                 |

Assignment: person-level arms by hash(participant ID, experiment ID), day-level arms by hash(participant ID, local date, experiment ID). The participant ID is the random 32-byte token the device makes at enrollment from the platform's secure generator. The device keeps it until the server confirms, so a retry after a lost reply enrolls the same participant and does not use the code again. Assignment never changes for a participant and needs no network.

Baseline weeks: the app is the v4 release, so the earlier app cannot be restored. Before the switch every randomized factor sits at its control level: calm evenings on every surface, the plain pool instead of Zayt's voice, and no sounds.

An arm only ever narrows the participant's own choices. It can make an evening calm, Zayt plain or the sounds quiet. It never turns on something the participant turned off, and it never changes grace rules, caps, the child profile or any other protection (spec 9.6).

Expressive evening off means the calm evening kind on every surface that day (notifications, the widget and Home), so the mood family agrees across surfaces.

Not randomized in this protocol version: the fade factor (lead against fallback, spec D-49). The fallback slot offer runs as in the release for everyone, and M-23 is reported as observational. A later amendment can add it.

## Sample and strata

60 participants per locale (Arabic and English), 120 in all. Strata come from the enrollment code: `scrupulosity` (at least 20, screened high on a short form of the Penn Inventory of Scrupulosity), `parent` (15 parents of child learners), `hafiz` (15 huffaz in maintenance) and `adult` (the rest).

## Measures

From the device, one record per study day (consent version 1), sent on the fourth day after it, once the day can no longer be made up, excused, covered by grace or earned back, so the record carries the day's final status. A day that another device's sync brings later than that is recorded as it stood. The consent screen lists these fields in plain words:

- `study.field.date`: the date the record is for and the study day (0 to 83).
- `study.field.app`: app version, app language and profile (self, child or hafiz), as they are when the record is sent.
- `study.field.stage`: the lifecycle state on that date (spec 2.6).
- `study.field.arms`: phase, switch week, voice, expressive evening and sounds for that date.
- `study.field.choices`: whether calm evenings, Zayt talks, sounds and the streak were on by the participant's own choice on that date, as the app last saw them that day (it notes them at enrollment, at each start, at each return at most hourly and in the daily background run; a date the app did not run on keeps the last values seen before it).
- `study.field.day`: how the day counted (same day, made up, earned back, grace, excused, paused, rest, not kept).
- `study.field.evening`: the evening kind planned for that date.
- `study.field.counts`: the date's reminders delivered, followed by a session start and by the minimum within 2 hours (M-05), late-night opens (M-10) and settings turned off (M-09).
- `study.field.metrics`: M-01 to M-24 as they stood at the end of the date (spec 9.1), as numbers only.

Never sent: name, account, email, device ID, install salt, time zone, location, excuse reasons, the listener, or any text the participant typed. The `study-daily` function refuses a record with any other field or with text in the figures.

Outside the app, linked by the study number shown in Your rhythm (the first 8 hex digits of the stored participant hash): SRBAI, all four items, at weeks 0, 6 and 12; a six-item autonomous and controlled motivation scale adapted from the Self-Regulation Questionnaire (exploratory); a one-item guilt rating on the evening after a missed day; the rule comprehension task in weeks 1 and 6; Zayt unprompted recall and face acceptance at week 12; an exit interview on Zayt's voice, the widget, links and the month goal.

## Primary outcome and analysis

Primary: M-01, kept by cutoff, as a day-level binary outcome (the date became a wird day by its real cutoff), excluding excused, paused and rest days.

Models: mixed-effects logistic regression with a random intercept per participant, fixed effects for phase, calendar week and stratum, and, within v4 weeks, the voice arm (between-person) and the expressive evening and sounds arms (within-person). Differences are reported in percentage points with 90 percent intervals.

Power, stated plainly: assuming an intraclass correlation near 0.3, 120 people over about 60 v4 days each can detect a within-person day-level difference of about 5 percentage points for each day-level factor, a version difference of about 10 points in M-01, and a between-person voice difference of about 12 points. Each 15 to 20 person stratum can detect only large harms (about 0.8 standard deviations). The study cannot confirm small effects in strata; it can stop harmful ones.

## Harm stops

Harm metrics: the guilt rating after a miss in the `scrupulosity` stratum; M-10 late-night opens; widget removal and notification opt-out (M-07, M-09); M-01; M-01b; M-22.

Each has a one-sided boundary from Lan-DeMets O'Brien-Fleming-type alpha spending over the 12 weekly looks at an overall one-sided 0.05 per metric. Looks use the mixed models above. The boundaries, from `node scripts/study/alpha-spending.cjs 12 0.05`:

| Look (week) | Information fraction | Cumulative alpha | z boundary |
| ----------- | -------------------- | ---------------- | ---------- |
| 1           | 0.083                | 0.000000         | 6.689      |
| 2           | 0.167                | 0.000002         | 4.660      |
| 3           | 0.250                | 0.000089         | 3.751      |
| 4           | 0.333                | 0.000687         | 3.212      |
| 5           | 0.417                | 0.002395         | 2.851      |
| 6           | 0.500                | 0.005575         | 2.589      |
| 7           | 0.583                | 0.010282         | 2.387      |
| 8           | 0.667                | 0.016375         | 2.227      |
| 9           | 0.750                | 0.023625         | 2.094      |
| 10          | 0.833                | 0.031791         | 1.984      |
| 11          | 0.917                | 0.040647         | 1.888      |
| 12          | 1.000                | 0.050000         | 1.805      |

An arm stops when a harm metric's z statistic crosses its boundary at a look, or when its point estimate is past the spec 9.7 harm threshold in two consecutive weekly looks. The guilt metric in the `scrupulosity` stratum is stricter: one look past its threshold with p < 0.05 stops the arm, because a false stop there costs less than a missed harm. A stopped day-level arm is stopped by an app release that holds its factor at the control level; a stopped v4 phase ends the study.

## Decision rules

All margins are fixed here.

- Voice: non-inferiority. Zayt's voice stays the default unless the plain pool is better on M-01 by more than 3 percentage points with the 90 percent interval excluding 0.
- Expressive evenings ship on if the 90 percent interval of the M-01 difference has its lower bound above −2 points and M-01b is not worse by more than 3 points, with no harm stop. Otherwise the calm kind becomes the default and the stake kinds become opt-in.
- Sounds stay as the release default unless M-01 is worse with sounds on by more than 5 points with the 90 percent interval excluding 0, or a harm stop fires.

## Consent, privacy and leaving

The consent screen lists every field above, says what is never sent, says the first 2 to 6 weeks are calm, plain and quiet, that Zayt's voice or the plain wording is then chosen once for the rest of the study while calm evenings and sounds off may change by day, that each record goes 4 days after its day, and that the study never turns on something the participant turned off, and says leaving deletes every record. Records go once a day over HTTPS to the `study-daily` Edge Function with the public key and no account. The server stores only the SHA-256 of the participant token, the stratum and enrollment date, and the daily records, in tables no client can read. Access logging is off for the route in Caddy and the gateway. Leaving deletes the participant and every record; a leave asked offline stops the study on the device at once and finishes when the server can be reached. The study is separate from the opt-in summary (spec 9.5).
