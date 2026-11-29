-- D-62 (engagement spec v4): a wird day entered as done away from Hafiz ("I did my wird away from
-- Hafiz", D-16) carries source_session_id '!offapp:<uuid>'. It keeps the owner's streak, so
-- private.habit_streak and the profile streak still count it, but the Board's points and the weekly
-- wird-day row leave it out: a public ranking counts only recitation recorded in Hafiz. The client
-- writes no study_log row for such a day, so public_review_activity already leaves it out.
--
-- A real session id sorts above '!offapp:' in the merge (private.merge_habit_day compares session
-- ids in C collation, and '!' is below every UUID character), so a 1.0.22 session that meets the
-- minimum replaces the mark. Older clients (1.0.17 to 1.0.21) never write the prefix, and they write
-- nothing to habit_days for a day that already reads done, so the mark can outlive their session.
-- The day therefore counts again whenever a study_log row (its date or make-up date) or an undeleted
-- review_sessions row exists for it, from any client. That is the rule the phone's outline uses
-- (readSelfReportedDates).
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
    AND (left(COALESCE(h.source_session_id, ''), 8) <> '!offapp:'
      OR EXISTS (SELECT 1 FROM public.study_log AS l
        WHERE l.user_id = member AND (l.local_date = h.local_date OR l.makeup_for = h.local_date))
      OR EXISTS (SELECT 1 FROM public.review_sessions AS r
        WHERE r.user_id = member AND r.local_date = h.local_date AND r.deleted_at IS NULL))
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
        AND (left(COALESCE(h.source_session_id, ''), 8) <> '!offapp:'
          OR EXISTS (SELECT 1 FROM public.study_log AS l
            WHERE l.user_id = member AND (l.local_date = h.local_date OR l.makeup_for = h.local_date))
          OR EXISTS (SELECT 1 FROM public.review_sessions AS r
            WHERE r.user_id = member AND r.local_date = h.local_date AND r.deleted_at IS NULL))
    )
    ORDER BY offs
  )
  FROM generate_series(0, 6) AS offs;
$$;
