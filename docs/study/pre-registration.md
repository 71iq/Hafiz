# Hafiz engagement study: pre-registration

Status: ready to file. File this document, with its date, on a public registry (for example OSF) before the first enrollment code is made. Recruitment must not start until it is filed. The owner's steps are under Filing steps at the end. Any change after filing is a dated amendment, and a change to the consent field list needs a new consent version in the app (`STUDY_CONSENT_VERSION` in `lib/engagement/experiments.ts`) and in the `study-daily` function.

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
| `fade`       | person | lead, fallback (spec D-49)         | the switch | M-23, M-01, M-16       | non-inferiority margin of 3 percentage points on M-01; M-16 higher         |

Assignment: person-level arms by hash(participant ID, experiment ID), day-level arms by hash(participant ID, local date, experiment ID). The participant ID is the random 32-byte token the device makes at enrollment from the platform's secure generator. The device keeps it until the server confirms, so a retry after a lost reply enrolls the same participant and does not use the code again. Assignment never changes for a participant and needs no network.

Baseline weeks: the app is the v4 release, so the earlier app cannot be restored. Before the switch every randomized factor sits at its control level: calm evenings on every surface, the plain pool instead of Zayt's voice, no sounds, and no fallback-slot offer.

An arm only ever narrows the participant's own choices. It can make an evening calm, Zayt plain or the sounds quiet, or hold back the fallback-slot offer. It never turns on something the participant turned off, and it never changes grace rules, caps, the child profile or any other protection (spec 9.6).

Expressive evening off means the calm evening kind on every surface that day (notifications, the widget and Home), so the mood family agrees across surfaces.

The fade factor (spec D-49) is randomized once per person at the switch, by hash(participant ID, `fade`), for everyone, so assignment never depends on behavior. "Lead" keeps the learned evening cue: Home never offers "Remind me only if I haven't started by {{time}}", whether the offer would come from the person's own evening starts or from the 90-day check (`fadeDueFor` in `lib/engagement/timing-load.ts`). "Fallback" offers it as the release does when its condition holds. A slot the person accepted before the arm applied stays theirs. The analysis compares the arms by intention to treat over everyone in v4, so M-23's effect on M-01 and M-16 is causal; the offer and acceptance counts of M-23 exist only in the fallback arm and are reported descriptively.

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
- `study.field.forms`: the answers to the three in-app questionnaires below, for a participant who chooses to answer them.

Record versions: the daily record is version 2, which adds the fade arm to the arms. The `study-daily` function still accepts version 1 (no fade arm) from an app built before it, and the analysis reads a version 1 record's fade arm as unknown and leaves it out of the models that use it.

Never sent: name, account, email, device ID, install salt, time zone, location, excuse reasons, the listener, or any text the participant typed. The `study-daily` function refuses a record with any other field or with text in the figures.

In the app, three questionnaires (`lib/engagement/questionnaire.ts`, shown by `components/habit/StudyForm.tsx` as a Home card and a sheet, user case WIRD-31) on study days 0, 42 and 84, each open for 14 days. Day 84 is the day after the 12 weeks. Every item can be left out and the whole form can be skipped; a skip is recorded as a skip. The answers go through the `study-daily` function's `survey` action under the same participant token, as a questionnaire record of version 1, and are stored per participant and wave; leaving deletes them with the daily records.

- SRBAI, the four-item Self-Report Behavioural Automaticity Index (Gardner et al. 2012), 1 to 7, stem "Doing my daily wird is something...". Its mean is M-16.
- Relative autonomy: six reasons adapted from the Self-Regulation Questionnaire, three autonomous and three controlled, 1 to 7. Autonomous mean minus controlled mean is the relative autonomy index behind M-11 (exploratory).
- State guilt: three items adapted from the guilt subscale of the State Shame and Guilt Scale (Marschall, Sanftner and Tangney 1994), 1 to 5, "Right now, how much do you feel this?". This replaces the one-item rating on the evening after a missed day, which the app cannot ask without a notification tied to the miss.
- Rule comprehension (M-15): the three questions of the rules sheet's quick check, scored right or wrong on the device, at every wave.
- Unprompted mascot recall, day 84 only and first in the form, before any item could name the character: "Is there a character in Hafiz you remember? Write its name, or anything you remember about it." The typed answer is coded on the device to whether it names Zayt (Zayt, Zait, Zeyt, Zayit, Zeit or زيت as a whole word) and is never stored or sent; only the boolean is. زيت is also the Arabic word for oil, so the oil and olive words around it ("قطرة زيت", "زيت زيتون", الزيت, زيتونة) code false, as an English description such as "a drop of oil" does.

The item wording is a draft in both languages until the licence and translation questions in the licences backlog are settled; a change to it before recruitment is part of this filing, after recruitment an amendment.

Outside the app, linked by the study number shown in Your rhythm (the first 8 hex digits of the stored participant hash): Zayt face acceptance at week 12 and an exit interview on Zayt's voice, the widget, links and the month goal.

## Primary outcome and analysis

Primary: M-01, kept by cutoff, as a day-level binary outcome (the date became a wird day by its real cutoff), excluding excused, paused and rest days.

Models (`scripts/study/analysis.py`, Python with statsmodels, pinned in `scripts/study/requirements.txt`, run in a scratch virtual environment outside the repository):

- M-01: mixed-effects logistic regression with a random intercept per participant (statsmodels `BinomialBayesMixedGLM`, posterior mode with Laplace standard errors), fixed effects for phase, study week and stratum, and, within v4 weeks, the voice and fade arms (between-person) and the expressive evening and sounds arms (within-person), each coded 1 for the non-control arm and 0 on baseline days. Odds ratios with 90 percent intervals.
- The decision rules in percentage points: the same terms in a linear probability model fitted by GEE with an exchangeable working correlation within participant and cluster-robust errors, with 90 percent intervals. M-01b uses the v4 days only.
- Questionnaires: linear mixed models of SRBAI, relative autonomy and guilt over the three waves with a random intercept per participant and stratum, and, for the person-level arms, an ANCOVA of the day-84 score on the arm adjusted for the day-0 score and stratum (OLS with HC3 errors). M-15 is the share right at day 42; recall is the share naming Zayt at day 84.

The arm assignments come from `scripts/study/registry.json`, which tests/unit/study-boundaries.test.ts keeps equal to `STUDY_EXPERIMENTS`.

Power, stated plainly: assuming an intraclass correlation near 0.3, 120 people over about 60 v4 days each can detect a within-person day-level difference of about 5 percentage points for each day-level factor, a version difference of about 10 points in M-01, and a between-person voice difference of about 12 points. Each 15 to 20 person stratum can detect only large harms (about 0.8 standard deviations). The study cannot confirm small effects in strata; it can stop harmful ones.

## Harm stops

Harm metrics: state guilt in the `scrupulosity` stratum; M-10 late-night opens; widget removal and notification opt-out (M-07, M-09); M-01; M-01b; M-22. Each factor's own list is its `harm` field in the registry, and the analysis refuses to run if a listed metric has no rule.

M-07 and M-22 are read from each daily record's metrics tree, which holds running counts as they stood at the end of the date; the analysis takes the difference from the person's previous record as the date's own events. M-07 compares the share of widgets kept 28 days by the arm each widget was placed under, and harm is a fall of more than 10 points. A widget is judged only once its 28 days have passed, so M-07 has its first looks about four weeks after the switch. M-22 compares, between arms, the share of off-app entries made late on stake days minus the same share on other days (the interaction of stake day and arm), and harm is a rise of more than 5 points. Spec 9.7 names that threshold for expressive evenings; the switch and the voice are held to the same. Guilt is asked once per wave, so it cannot be set against the arms drawn each day (expressive evenings, sounds); the report marks those pairs as not judged, and those arms answer to guilt through the switch's look.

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

An arm stops when a harm metric's z statistic crosses its boundary at a look, or when, from week 7 (the first look at which every participant has switched to v4), its point estimate is past the spec 9.7 harm threshold with one-sided p < 0.05 in two consecutive weekly looks. The guilt metric in the `scrupulosity` stratum is stricter: one look past its threshold with p < 0.05 stops the arm, because a false stop there costs less than a missed harm. Metrics whose threshold is "any increase" (M-10, guilt) are judged by the boundary and the guilt rule, not by the two-look rule. The look at week k uses each participant's records through study week k, and the questionnaire waves answered by then. A stopped arm is stopped by an app release that holds its factor at the control level; a stopped v4 phase ends the study.

Why the two-look rule was narrowed: on the synthetic export with no harm planted, the bare rule stopped Zayt's voice at week 4 on an estimate of −14 points from the week-2 group alone. With one-sided 0.05 per metric and about 25 factor and metric pairs, the synthetic null runs still crossed one or two boundaries per study on five of six seeds; a false stop falls back to the control level, which is safe and costs power, and the report says which metric stopped.

## Decision rules

All margins are fixed here.

- Voice: non-inferiority. Zayt's voice stays the default unless the plain pool is better on M-01 by more than 3 percentage points with the 90 percent interval excluding 0.
- Expressive evenings ship on if the 90 percent interval of the M-01 difference has its lower bound above −2 points and M-01b is not worse by more than 3 points, with no harm stop. Otherwise the calm kind becomes the default and the stake kinds become opt-in.
- Sounds stay as the release default unless M-01 is worse with sounds on by more than 5 points with the 90 percent interval excluding 0, or a harm stop fires.
- Fade: "fallback" becomes the default offer if M-01 is non-inferior by 3 points (the lower bound of the 90 percent interval of fallback minus lead above −3) and M-16 at day 84 is higher (the lower bound of its 90 percent interval above 0), with no harm stop. Otherwise "lead" stays and the offer stays as the release has it. Power, stated plainly: on the synthetic export the between-person difference had a standard error of about 2.2 points, so at a true difference of 0 the M-01 condition passes about 40 percent of the time; this rule will usually keep "lead" unless the fallback slot helps.

## Synthetic run

`scripts/study/synthetic.py` writes an export in the exact shape the server stores (120 participants in the four strata, 84 days, ten of them sending version 1 records) with planted effects, and `--check` runs the analysis and tests each planted value against its 90 percent interval. Planted: v4 phase +0.50 log-odds, expressive evening on +0.20, voice, sounds and fade 0 on M-01, SRBAI +0.40 for everyone by day 84 and +0.60 more in the fallback arm. Seed 20261205:

| Effect                               | Planted | Estimated | 90 percent interval |
| ------------------------------------ | ------- | --------- | ------------------- |
| v4 phase (log-odds)                  | +0.50   | +0.628    | +0.425 to +0.832    |
| expressive on                        | +0.20   | +0.200    | +0.102 to +0.298    |
| voice Zayt                           | 0       | +0.106    | −0.052 to +0.265    |
| sounds on                            | 0       | −0.024    | −0.122 to +0.075    |
| fade fallback                        | 0       | −0.129    | −0.288 to +0.030    |
| person random intercept SD           | 0.9     | 0.823     |                     |
| SRBAI at day 84, fallback minus lead | +0.60   | +0.649    | +0.462 to +0.837    |

In percentage points the version difference was +13.9 (+9.5 to +18.2) and expressive on +3.8 (+2.0 to +5.7); the rules said Zayt's voice stays, expressive evenings ship on, sounds stay and lead stays. With `--harm sounds` (sounds on −0.70 log-odds) the estimate was −0.712 (−0.809 to −0.616) and the harm stop fired at week 4 on the alpha-spending boundary. Five more seeds recovered every planted value inside its interval.

The export also carries widgets, off-app entries and opt-outs (M-07, M-22, M-09), drawn from a second random stream so the figures above did not change, and `--check` fails if any factor's harm metric has no looks. With `--harm widget` (Zayt's voice keeps a widget 28 days at 45 percent instead of 85) the voice stopped on M-07 at week 9, and at weeks 8 and 9 on seeds 1 and 2. With `--harm offapp` (expressive evenings raise the late share on stake days from 25 to 60 percent) expressive evenings stopped on M-22 at week 9, and at week 6 on seeds 1 and 2. On four seeds with no harm planted, neither M-07 nor M-22 crossed a boundary. The run's output is kept with the build notes, not in the repository.

## Export

The owner exports the server's rows as JSON lines, one file each, with the stratum joined in, and runs the analysis on them. On the study's database, as the database owner:

```sql
\copy (SELECT json_build_object('participant', d.participant_hash, 'stratum', p.stratum, 'local_date', d.local_date, 'payload', d.payload) FROM private.study_daily d JOIN private.study_participants p USING (participant_hash) ORDER BY d.participant_hash, d.local_date) TO 'study_daily.jsonl'
\copy (SELECT json_build_object('participant', s.participant_hash, 'stratum', p.stratum, 'wave', s.wave, 'payload', s.payload) FROM private.study_surveys s JOIN private.study_participants p USING (participant_hash) ORDER BY s.participant_hash, s.wave) TO 'study_surveys.jsonl'
```

Then, outside the repository: `uv venv /tmp/hafiz-study && uv pip install --python /tmp/hafiz-study -r scripts/study/requirements.txt`, and `/tmp/hafiz-study/bin/python scripts/study/analysis.py --daily study_daily.jsonl --surveys study_surveys.jsonl --json report.json` at each weekly look and at the end. The exported files hold participant hashes and must stay off any shared drive.

## Consent, privacy and leaving

The consent screen lists every field above, says what is never sent, says the first 2 to 6 weeks are calm, plain and quiet, that Zayt's voice or the plain wording is then chosen once for the rest of the study while calm evenings and sounds off may change by day, that each record goes 4 days after its day, and that the study never turns on something the participant turned off, and says leaving deletes every record. Records go once a day over HTTPS to the `study-daily` Edge Function with the public key and no account. The server stores only the SHA-256 of the participant token, the stratum and enrollment date, the daily records, and the questionnaire answers (`private.study_surveys`, one row per participant and wave: the item answers on their fixed scales, the rule answers and, at day 84, whether the recall answer named Zayt, never the typed text), in tables no client can read. Access logging is off for the route in Caddy and the gateway. Leaving deletes the participant, every daily record and every questionnaire row; a leave asked offline stops the study on the device at once and finishes when the server can be reached. The study is separate from the opt-in summary (spec 9.5), whose version 2 adds anonymous counts by template key and week, Home card showings and taps, and link outcomes; it carries no study number and cannot be joined to these records.

## Filing steps

1. Settle the questionnaire licences and wording in the licences backlog (SRBAI, the Self-Regulation Questionnaire adaptation, the State Shame and Guilt Scale adaptation), and have the Arabic items reviewed by a native editor. Replace "draft" in the item text if the wording changes, and update this document to match.
2. Get ethics review or an exemption for the protocol, including the scrupulosity screen and the consent screen as rendered in both languages.
3. Deploy the migrations through `20261205120000_study_surveys_summary_v2.sql` and the `study-daily` and `summary` functions with the release that carries this build, and check that a test enrollment, a daily record, a questionnaire and a leave work end to end on the real server with a throwaway code.
4. Re-read this document against the release build (the experiment table, the consent fields, the margins), then file it on a public registry such as OSF with today's date, and put the registry link and date at the top of this file.
5. Only then make enrollment codes (`private.study_codes`, by stratum) and start recruitment.
6. At each weekly look, export and run the analysis as above, and act on any harm stop with a release that holds the factor at its control level.
