-- D-62 (engagement spec v4): a wird day entered as done away from Hafiz ("I did my wird away from
-- Hafiz", D-16) carries source_session_id '!offapp:<uuid>'. It keeps the owner's streak, so
-- private.habit_streak and the profile streak still count it, but the Board's points and the weekly
-- wird-day row leave it out: a public ranking counts only recitation recorded in Hafiz. The client
-- writes no study_log row for such a day, so public_review_activity already leaves it out.
--
-- A real session id sorts above '!offapp:' in the merge (private.merge_habit_day compares session
-- ids in C collation, and '!' is below every UUID character), so a day done in Hafiz on any device
-- replaces the mark and counts again. Older clients (1.0.17 to 1.0.21) never write the prefix.
-- Replaces two functions only; grants and revokes on them are kept. Safe to run twice.
CREATE OR REPLACE FUNCTION private.board_points(member UUID, week_start DATE)
RETURNS INTEGER
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(sum(LEAST(3, h.minimum_met::INTEGER + h.full_met::INTEGER + h.manzil_cycle_completed::INTEGER)), 0)::INTEGER
  FROM public.habit_days AS h
  WHERE h.user_id = member
    AND h.status IN ('done', 'made_up', 'earned_back')
    AND left(COALESCE(h.source_session_id, ''), 8) <> '!offapp:'
    AND h.local_date >= to_char(week_start, 'YYYY-MM-DD')
    AND h.local_date < to_char(week_start + 7, 'YYYY-MM-DD')
    AND h.local_date <= to_char((now() AT TIME ZONE 'UTC')::DATE + 1, 'YYYY-MM-DD');
$$;

CREATE OR REPLACE FUNCTION private.week_wird_days(member UUID, week_start DATE)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT jsonb_agg(
    EXISTS (
      SELECT 1 FROM public.habit_days AS h
      WHERE h.user_id = member
        AND h.local_date = to_char(week_start + offs, 'YYYY-MM-DD')
        AND h.status IN ('done', 'made_up', 'earned_back')
        AND left(COALESCE(h.source_session_id, ''), 8) <> '!offapp:'
    )
    ORDER BY offs
  )
  FROM generate_series(0, 6) AS offs;
$$;
