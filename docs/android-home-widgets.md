# Hafiz Android home-screen widgets

A glance at the home screen should answer two questions. Does today count yet? How long until the streak is lost? The flame beside the number answers the first. Zayt, the sky and one short line answer the second, louder as the deadline nears. The words and tap destination still work with Zayt hidden.

## Concept

The widget is minimal and expressive: the flame and count, one short line, and Zayt, the largest thing on it. Zayt reacts to a deadline only when there is a streak to lose.

Zayt is a golden drop with two leaves and one small green olive on his sprig. The count sits beside the lamp. The background is the sky over an olive grove. While today is open, the sky darkens towards bedtime, the line names today's step, and Zayt shows how close the deadline is when the streak could break. When today counts, the scene turns gold, by night too, Zayt celebrates, and the widget needs no words.

The flame is the only fire in the Zayt system. It never appears on or around Zayt. A bead of oil hovers over a palm during the catch. Zayt never takes a pose that resembles worship. After a lost streak Zayt waves to invite a fresh start; the widget never counts the days away or blames the person.

## What we learned from Duolingo

The signed Android app `com.duolingo` 6.106.5 (2503) declares a 2×1 and a 4×2 streak widget. Static REA inspection found a local rules engine. Each refresh works out a state from the streak, today's practice, a freeze and the local hour, in bands of 0 to 16, 16 to 20, 20 to 22 and 22 to 24. It then picks one of 85 small or 74 medium art presets at random, avoiding presets already shown that day, and holds the pick for 2 hours early in the day and 30 minutes late at night. The count is white until the day's practice and orange after it. Backgrounds are baked gradients that darken towards midnight, and some late scenes loop a 2.1 second eye animation. Its urgency comes from Duo's distress: crying, melting, burning and angry eyes. [Duolingo's account of designing the widget](https://blog.duolingo.com/widget-feature) · [Android app](https://play.google.com/store/apps/details?id=com.duolingo)

Hafiz uses the actual bedtime and make-up cutoff, with a welcome wave after a break. All art comes from the Hafiz Zayt studio. The full study is in the widget research notes outside the repository.

## Picker, placement and resizing

Android offers **Hafiz streak**, a 2×2 tile, and **Hafiz wird** at 4×2. Both use the same data. The streak tile resizes down to a single row. The wird widget keeps enough height for the week. Each layout has an ideal size. From Android 12 the launcher picks the closest ideal size that fits the widget. Earlier versions apply the same rule to the size in the widget options, so one size gets one layout everywhere. Every minimum leaves room for a three-digit count beside the flame.

| Ideal size, dp      | Layout                                                                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 250×210 and 320×210 | Tall wide: the week spans the bottom. Above it, the count and line sit beside a larger Zayt.                                                          |
| 320×170             | Roomy wide: flame and count, one line and the week row at the start; Zayt up to 165 dp wide at the end.                                               |
| 250×170             | Wide: the same with Zayt up to 112 dp wide.                                                                                                           |
| 250×130             | Low wide: the wide layout with a smaller count and line, so a 4×2 on short launcher rows keeps its week row. Hafiz wird is never shorter than 130 dp. |
| 130×130             | Tile: flame and count centred at the top, one line below, and Zayt filling the rest down to its shadow.                                              |
| 110×100             | Small tile: flame, count and Zayt, with no line so Zayt's face is never cut; with Zayt off, the plain tile keeps its line.                            |
| 250×64 and 170×64   | Short: flame, count and line at the start; Zayt fills the height at the end, whole from the twig tip to its shadow.                                   |
| 210×40              | Strip: one row with the line beside the count, and Zayt filling the height.                                                                           |
| 130×48              | Compact: a short 2×1 with the flame and count at the start and Zayt at the end, no line. With Zayt off, the strip's plain card.                       |
| 100×40              | Tiny: the flame with the count, or the line when there is no count. No Zayt, so neither is cut.                                                       |

No layout crops Zayt: each stands the whole figure, shadow included, 6 dp above the bottom of its slot, clear of the rounded corners. Android 12 and later round every widget's corners. Before that, launchers do not, so the renderer draws the sky at the widget's reported size with the card's 16 dp radius.

With **Show Zayt** on, the sun and moon move across the grove in both widget shapes. Dark mode keeps a muted sun in daytime and the moon at night. The gold grove after completion follows the same schedule. A day off keeps its quiet scene. From Android 12 the launcher picks the day or night colors and art each time it draws the widget, so the widget changes with the phone without waking Hafiz; earlier versions pick when Hafiz renders, at the next scheduled refresh. With it off, each layout shows a plain card in the app's theme, the System theme following the launcher's day or night colours. An expired or unreadable timeline gets the neutral text layout.

The launcher picker shows a sample done day. **Settings → General → Home screen widget** uses the current local state for the native pin dialog where the launcher supports it. The one-time, post-session offer keeps its place behind rest, encouragement and reminder prompts.

## Today's page

**Today's page** is a third provider, `HafizPageWidgetProvider`: a calm 2×2 card that resizes to 4×2, with no Zayt, count, lamp or deadline. It names the surah and page today's review starts with (the first page left in `loadTodayWird`), or "Your review is ready" for an ayah plan, for later dates and once more review comes due later today, since no one knows tomorrow's first page until the learning thread ships `firstDuePage` (LR-5). A beginner sees the surah of the first lines. The 4×2 adds a second line: today's pages and the minimum, the next sitting on a done day, "Today counts. Review left" while review is left after the minimum, or "Yesterday still counts" during a make-up. Without a hifz plan it shows the neutral text layout.

`lib/widget/page.ts` builds its entries over the streak widget's timeline, so both widgets agree on the state. It publishes both timelines in one native call (`publishWithPage`). It is its own small contract, version 1, stored as `page.json` beside the main timeline and validated by `PageWidgetTimelineParser`; a failure in either clears both. Its taps use the same `hafiz://widget?to=` links, so a done day or a day off opens Home and every other state the study resolver's step. The one boundary alarm serves the soonest change of any placed widget.

## Count, flame and line

The count is the streak, or wird days with Show streak off; a first day and a fresh start show none, never 0. The lamp beside it follows lifetime wird days and never shrinks: a lit lamp grows through nine stages, gaining a glow, a second tongue, a white-hot core and glints, then a brass lantern ring at 700 wird days and blossoms in place of the glints at 1,000. While today waits, the lamp is an outline with an ember. On an evening when the streak or a grace day is at stake the ember glows, still: no lamp pulses or counts down. A day off shows the plain outline.

The line is short and follows the same urgency. A done day gets a short line of its own, such as "Done today". With Show numbers off the count is hidden and no line names a figure, so a line that needs one falls back to its plain form. The plan and grace notes are spoken by TalkBack only.

The 4×2 widget from 130 dp tall adds a week row: the last seven days with today last, each under its weekday letter. A recited day is a small lit flame, a day kept by grace, an excuse or a pause is a soft dot, today's open day is the ember, and any other day is an empty ring. Nothing marks a day as missed.

While the month goal is on and can still fill, or has filled, the 4×2 widget also shows the month ring (`month`): a ring filled to the month's share beside "This month: 18 of 24", or "18 of 24" where that does not fit on one line at the system font scale. A met month shows the month-ring mark. The 210 dp tall sizes show the ring above the week row; the 170 dp and 130 dp sizes show it in the week row's place, so the column never grows. With Show numbers off there is no ring. The spoken label names the month either way.

## State, sky and Zayt

Each entry uses the same habit projection and review-left rules as Home. **Wird** means the page review for a page plan and the ayah review otherwise. An onboarding or review session already in progress keeps its place.

While today is open, the level follows the real deadline (bedtime, or the make-up cutoff at Dhuhr, or 12:30 without prayer times) and what is at stake that evening. The line always carries the step, what is left of it or the deadline; it never counts hours.

| Level  | When                                                                       | Zayt                             | Line, numbers on                     |
| ------ | -------------------------------------------------------------------------- | -------------------------------- | ------------------------------------ |
| Calm   | From the start of the day                                                  | Stretches, then tilts at noon      | Today: 1 page                        |
| Steady | From 5 hours before bedtime                                                | Small bounce                     | Today: 1 page                        |
| Eager  | From the evening reminder, only when the streak or a grace day is at stake | Bounces on its toes, or leans in | Keep a grace day · 1 page |
| Last   | The last hour before bedtime, only when the streak is at stake             | Ready stance, still              | Keep your streak · 1 page                   |
| Rest   | From bedtime to midnight                                                   | Sits and blinks                  | Tomorrow's make-up time              |

Child profiles keep calm faces and wording on Home and the widget. On adult profiles Zayt looks worried in the last four hours, anxious in the last two and panicked in the last hour when missing the deadline would break the streak or put it on hold. For today, the expressions end at bedtime or midnight, whichever comes first. For yesterday, they end at the make-up cutoff. The usual poses remain on protected days, days off and completed days. They also remain when the learner selects calmer evenings, hides the streak or hides the deadline. The lamp and wording follow the levels above. The line distinguishes keeping a grace day from keeping a streak. Make-up lines name yesterday and give its cutoff when numbers are on. The make-up window keeps its dawn sky.

| State                     | Scene                         | Zayt            | Line                                                              | Tap   |
| ------------------------- | ----------------------------- | --------------- | ----------------------------------------------------------------- | ----- |
| Begin                     | Dawn, or night in the evening | Welcome wave    | First wird: 1 page · Your first wird is ready                     | Study |
| After a lost streak       | Dawn                          | Welcome wave    | Fresh start: 1 page                                               | Study |
| Open day                  | By level                      | By level        | By level                                                          | Study |
| Make-up available         | Dawn, then rose               | By level        | Yesterday counts till 12:30 · Make up till 12:30 in the last hour | Study |
| Earning back, open        | By level                      | By level        | Today and tomorrow · Full wird today                              | Study |
| Earning back, today done  | Sunrise, or gold night        | Happy smile     | Today counts                                                      | Study |
| Done                      | Gold, or gold night           | Happy smile     | Done today · Full wird done!                                      | Study |
| Safe, review left         | Gold, or gold night           | Warm smile      | Today counts. Review left                                         | Study |
| Milestone                 | Gold burst                    | Milestone still | 14 days in a row!                                                 | Study |
| Kept, excused or rest day | Calm                          | Seated          | Streak safe today                                                 | Home  |
| Paused                    | Calm                          | Seated          | Streak safe today                                                 | Home  |

The evening scenes for done and begin start at the evening start or 20:00, whichever comes first. A late finish is one with under 4 hours left before midnight, read from when today's habit day was recorded, or from the review session that earned it when an excuse came first. The widget never displays Quran text, an excuse category or a count of days away. These changes send no notification.

Study opens today's next step, the same one as Home's Study button: the welcome-back review, the plan's review, memorization or a second look, then the daily cards, and Home when nothing is left. The link is `hafiz://widget?to=wird`; Home is `?to=home`. A tap on a session screen whose work would be lost, on onboarding or on plan setup only brings Hafiz forward. From any other pushed screen, including a finished session's summary, the tap first returns to the tabs and then opens the step, so Back lands on Home; a tap that would open the session already on screen, with nothing done there yet, changes nothing. Notification taps follow the same rules (`lib/navigation/entry-route.ts`). MainActivity adds a one-time `launch` number to a fresh widget launch and clears the link of a launch restored from saved state or from Recents, so a launch is acted on once and an old tap never replays.

## Motion and event ownership

On an ordinary 24-hour day the sky has 28 positions. Each hour starts a new scene. Hafiz rounds the saved sunrise and Maghrib times to the nearest local hour and adds a step half an hour before and after each. Without a usable timetable it uses 07:00 and 18:00, with extra steps at 06:30, 07:30, 17:30 and 18:30. The same fallback applies if either event rounds outside hours 1 to 23 or either arc is shorter than four hours. The sky uses no new location access.

Zayt follows his own schedule. Zayt peeks out, balances, leans forward and stretches. At noon he tilts his head and raises one brow. The afternoon pose varies with date and hour. The evening pose takes priority from five hours before bedtime. On a done or milestone day it breathes and blinks. A steady day brings a small bounce, an eager day a double bounce, and a new or returning reader gets a wave. From bedtime Zayt sits and blinks. The ordinary last-hour stance and day-off pose hold still. Each deadline expression has its own short loop. On a live widget the new pose appears while the previous one lifts and fades. Each new pose starts visibly because Android 10 could briefly clear the mascot with its default layout transition. A freshly inflated widget opens on the current pose.

When a locally committed review meets the minimum, makes up a day or earns back a streak, the first background transition consumes the event. A done day can play one hop with sparkles, and a milestone can play a turn. The clip lands on the day's pose and settles into a quiet loop, a slow breath and a blink, so the widget never looks frozen. A done or milestone day shows the same loop whenever no celebration is playing. The existing follow-up refresh retires the event after twelve seconds. A routine publication, pin or resize cannot earn a celebration. Changing accounts or restoring local data discards a pending event.

The first invitation changes from a bashful peek to a wave, a head tilt, a stretch and a sleepy rest. The balance pose on the next open practice day recalls the drop from the first session. These changes use the same anchor, noon and evening boundaries as the timeline. On ordinary days between 07:00 and 08:00, the widget alternates between balancing a bead and tossing it from hand to hand. Home joins in on toss days. A first-day greeting, a learned invitation or a real deadline takes priority.

There are five worried expressions, five anxious expressions and four last-hour expressions. The local date rotates each group independently of refreshes and language. A make-up morning uses the next expression in each group. Both Home and the widget choose from the same group at the same boundary. The worried group includes a sigh with one cheek resting on a palm. In the anxious group, Zayt can lift an hourglass, duck under both hands or spring up and land. Three faint trails follow the last-hour dash. Each loop moves within the first second and rests between gestures. With motion off, the poster holds the defining moment, such as the bead in the air or the raised hourglass. Grace, rest and the existing opt-outs take priority.

Ordinary completions rotate through a hand on the heart, a wink, a laugh and a floating heart. The choice follows lifetime practice. An app restart cannot reroll it. Review remaining, a comeback and milestones retain their own signals. On Home, the second greeting recalls the current lifetime trick once earned.

The launcher plays local frames from Zayt's 3D model. The drop spreads as he lands and settles a moment later. His gold finish stays opaque against every sky. The calm poses pause between glances and blinks. Open days can look thoughtful or focused, bedtime looks sleepy, a counted day gets a quiet breath with one hand over the heart, and stars sparkle around him at a milestone. The wave, hop and turn each play once. The hop and turn settle into the breathing pose until the ordinary loop resumes. System animations off and pin previews select the matching still. A stake evening's lamp glows without a pulse. The widget makes no sound and gives no haptic feedback.

From 10 wird days the 2×2 and the tall 4×2 sizes show a scene prop standing on the ground beside Zayt, clear of Zayt's hand: one per lifetime tier, in order a shelf, an olive sprig in a cup, a second olive, a window onto the grove, a woven rug, a star in the window, a lantern and the grove in bloom. Each is lit for its sky. It follows the lamp's tier, so a lapse never takes it away, and it hides with Zayt. The other 4×2 sizes put Zayt at the end beside the text, with no ground beside it for a prop clear of Zayt's hand; they show none.

## Offline use, privacy and accessibility

For personal profiles, the first qualifying start on each of the previous 42 local dates can guide one invitation. The median gives recent sessions more weight and favors matching weekdays. A prayer anchor uses offsets from that date's prayer. Four supporting starts and at least 60% of the sampled weight within an hour are needed. With a strong pattern the invitation starts up to 30 minutes before the usual start and ends 45 minutes after it, clipped to waking hours. A real deadline, a protected moment or a child profile takes precedence. This never changes credit. Settings > Reminders controls routine use and separately allows flexible notification times on native devices.

The seven-day timeline reserves space for meaningful changes and spends remaining entries on earlier dates first. It can hold up to 16 entries on a date, 64 overall, within 65,536 bytes. Decorative changes can be dropped to protect actions, deadlines and both invitation edges. The launcher still schedules only the next non-waking update.

Hafiz calculates up to seven local days from on-device data and publishes a bounded timeline into Android's app-private, no-backup storage. The widget chooses the current entry from it while the app is closed, and wakes at each urgency step before midnight and before the make-up cutoff, at midnight, the cutoff, the evening start, 20:00 and when later review comes due. The version 7 timeline carries up to seven pairs of daylight hours outside the 64-entry limit. Android sets a single non-waking alarm for the earliest upcoming change, including the next sky position when a streak widget shows Zayt. A late refresh selects the current sky directly. Android may defer scheduled work. A timeline that would pass 64 entries ends early, and the widget asks for Hafiz to be opened at that point. After expiry, unreadable data or a time-zone mismatch, the widget says to open Hafiz and omits personal figures. After the update, the streak widget shows a neutral prompt until Hafiz publishes a version 7 timeline. The separate page widget keeps its timeline. Every Hafiz notification that Android presents also re-renders the widget (the expo-notifications patch broadcasts to `HafizWidgetSystemReceiver`), so a change moved onto a reminder's instant shows when the reminder arrives.

The 4 by 2 sizes offer a **Later** chip in the steady and eager levels of an open day (timeline version 4, `laterChip`). Each reminder run leaves `HafizLaterReceiver` a Later offer for today in the app's `hafiz_later` preferences: the prayer points still ahead and the two-hour fallback marks, with the Later reminder's words. A tap, from the chip or a reminder's Later action, works with Hafiz closed: it schedules the Later reminder through expo-notifications, cancels the reminders today's caps drop for it, holds other wird reminders until 30 minutes after it with the `hafiz_notif_gate` gate, and replaces the chip with "Later: {{time}}". The chip shows only while the offer has a point, never with Show numbers off, and once per day. The next reminder run records the Later in the notification log and keeps its notification.

**Show numbers** controls the streak length, day counts and plan figures in the text and TalkBack label. The flame's stage still shows. A useful cutoff time or pause date can still appear. **Show Zayt** controls the scene and Zayt in every personal render and its pin preview. The launcher's generic catalog artwork is a design sample. English and Arabic use their own strings, digits and reading direction. Arabic moves the text to the right and Zayt to the left, and Zayt still waves with the same hand.

The entire card is one tap target and one TalkBack description, which keeps the full sentences: the streak, the line the screen shows, its detail and the plan or grace note. The scene, Zayt, the frames and the flame are decorative.

## Art and acceptance

Run `node scripts/widget-zayt/skies.mjs` to draw the square and wide olive groves. The generator also writes the Kotlin resource pairs used by the sky clock. The flame vectors still come from `node scripts/render-widget-art.mjs /path/to/studio/zayt/widget/out`. The launcher uses the same 3D model as the app. Run `node scripts/widget-zayt/render.mjs` after studio setup to rebuild the stills and motion lists. The 500 × 600 still sets the size of the player and supplies the reduced-motion and pin previews. Smaller frames keep the player light even when the launcher loads all the hidden layers. `WidgetZayt.kt` maps the timeline's state, level and pose to the correct layer. Keep the fourteen deadline expressions separate from the ordinary bounces. The legacy `hafiz_widget_zayt_*` exports belong to the earlier gallery. `WidgetArt.prop` maps the lifetime tier to its prop, and `scripts/widget-lamp-tiers.mjs` derives lamp tiers 7 and 8 from stage 6. The studio's bitmap widget poses, month mark and notification icons stay in the resources for the surfaces that use them. The retired lonely and frantic poses, pulsing red embers and red dawn remain excluded. `tests/unit/widget-core.test.ts` checks the native catalog against the JavaScript timeline.

Acceptance covers both picker entries, every size in the table above, every state and urgency level, both directions, fixed and System themes with Zayt off, numbers off, reduced motion, expired data and tap routing. On a native widget host, watch the blink, a done hop and a milestone turn settle into their breath and blink, then repeat with reduced motion, which shows the stills. Read the Arabic line and check the start edge at narrow widths. Check that the text, destination and accessible label remain useful with no art.

This specification covers Android home-screen widgets. An iOS WidgetKit implementation and a lock-screen surface would each need a separate product decision.
