-- D-02 (engagement spec v4): a run that starts on or after the rules date counts wird days only
-- (done and made_up). Grace, excused, paused and earned-back days keep it without adding to it. A run
-- that started earlier, or that starts on or before a day an older client counted (a synced
-- habit_old_rules_run_<date> marker, one key per upgraded device so last-write-wins keeps them all),
-- keeps the deployed weights (every covered day but a paused one) until it ends, so the profile
-- streak matches the phone and never drops on an update. The date literal is HABIT_RULES_FROM in
-- lib/habit/rules-date.ts; both must be the day Android 1.0.25 is published, merged that day. A
-- marker holds a date, or a JSON list of dates (the bare key is read too); dates are matched as text,
-- so a malformed value counts as absent. Grace stays on the clients: there is no server settle
-- function.
CREATE OR REPLACE FUNCTION private.habit_streak(member UUID, today DATE)
RETURNS INTEGER
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH covered AS (
    SELECT h.local_date::DATE AS covered_on, h.status
    FROM public.habit_days AS h
    WHERE h.user_id = member AND h.status IS NOT NULL AND h.local_date <= to_char(today, 'YYYY-MM-DD')
  ),
  islands AS (
    SELECT covered_on, status, covered_on - (row_number() OVER (ORDER BY covered_on))::INTEGER AS run_id
    FROM covered
  ),
  -- The last day of each run the streak counts: today's run when today is covered, yesterday's when
  -- it is not, and the run through the day before yesterday when yesterday is missing.
  ends AS (
    SELECT today AS end_on WHERE EXISTS (SELECT 1 FROM covered WHERE covered_on = today)
    UNION
    SELECT today - 1
    WHERE NOT EXISTS (SELECT 1 FROM covered WHERE covered_on = today)
      AND EXISTS (SELECT 1 FROM covered WHERE covered_on = today - 1)
    UNION
    SELECT today - 2
    WHERE NOT EXISTS (SELECT 1 FROM covered WHERE covered_on = today - 1)
      AND EXISTS (SELECT 1 FROM covered WHERE covered_on = today - 2)
  ),
  counted AS (
    SELECT i.covered_on, i.status
    FROM islands AS i
    WHERE i.run_id IN (SELECT x.run_id FROM islands AS x JOIN ends AS e ON x.covered_on = e.end_on)
  ),
  -- The streak's run starts on its earliest day, as lib/habit/streak.ts computeStreak decides it.
  run_start AS (
    SELECT min(c.covered_on) AS started_on FROM counted AS c
  ),
  -- Old-rule when it started before the rules date, or on or before a day an older client counted:
  -- any date in a habit_old_rules_run_<date> key (one per upgraded device) or the bare key.
  run_rules AS (
    SELECT r.started_on < DATE '2026-12-06' OR EXISTS (
      SELECT 1
      FROM public.user_settings AS s, regexp_matches(s.value, '\d{4}-\d{2}-\d{2}', 'g') AS m(found)
      WHERE s.user_id = member AND s.deleted_at IS NULL
        AND (s.key = 'habit_old_rules_run' OR s.key LIKE 'habit\_old\_rules\_run\_%')
        AND m.found[1] >= to_char(r.started_on, 'YYYY-MM-DD')
    ) AS old_rules
    FROM run_start AS r
  )
  SELECT COALESCE(count(*) FILTER (
    WHERE CASE WHEN r.old_rules THEN c.status <> 'paused' ELSE c.status IN ('done', 'made_up') END
  ), 0)::INTEGER
  FROM counted AS c CROSS JOIN run_rules AS r;
$$;
