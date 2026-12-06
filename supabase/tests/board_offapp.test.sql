-- Checks 20261129120000_board_excludes_offapp.sql (D-62). run-learning-consistency.sh runs this after
-- applying the migration twice. Synthetic users only, deleted at the end. Any failed assertion stops
-- psql.
--
-- A day entered as done away from Hafiz ('!offapp:' session id, D-16) adds 0 Board points and is
-- false in the weekly wird-day row, made up or done, whatever its flags. It still counts in
-- private.habit_streak. A real session uploaded for the same day by another device wins the merge
-- tie and counts again. A day with no session id (an older client's or reconcile's) still counts.
-- An off-app day that a 1.0.21 client recited in Hafiz keeps the mark, because that client writes no
-- habit row for a day already done and a session-less reconcile row loses the tie, but it counts
-- once a review_sessions row or a study_log row exists for that date, as on the phone's outline.
\set ON_ERROR_STOP 1
\set QUIET 1
\pset pager off

CREATE SCHEMA hz_offapp;
GRANT USAGE ON SCHEMA hz_offapp TO anon, authenticated;

CREATE FUNCTION hz_offapp.login(uid UUID) RETURNS VOID LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    CASE WHEN uid IS NULL THEN '' ELSE jsonb_build_object('sub', uid, 'role', 'authenticated')::TEXT END, false);
$$;
CREATE FUNCTION hz_offapp.eq(label TEXT, actual ANYELEMENT, expected ANYELEMENT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'board_offapp %: expected %, got %', label, expected, actual;
  END IF;
END;
$$;
CREATE FUNCTION hz_offapp.uid(n INTEGER) RETURNS UUID LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8162-' || lpad(n::TEXT, 12, '0'))::UUID
$$;
CREATE FUNCTION hz_offapp.week() RETURNS DATE LANGUAGE sql STABLE AS $$
  SELECT date_trunc('week', (now() AT TIME ZONE 'UTC')::DATE)::DATE
$$;
CREATE FUNCTION hz_offapp.today() RETURNS DATE LANGUAGE sql STABLE AS $$ SELECT (now() AT TIME ZONE 'UTC')::DATE $$;
-- The client's upload: PostgREST's upsert, as lib/database/sync.ts sends habit_days.
CREATE FUNCTION hz_offapp.upload(uid UUID, day DATE, earned TEXT, session TEXT, full_wird BOOLEAN DEFAULT false)
RETURNS VOID LANGUAGE sql AS $$
  INSERT INTO public.habit_days (user_id, local_date, status, earned_status, minimum_met, full_met,
    manzil_cycle_completed, source_session_id, tz, created_at, updated_at)
  VALUES (uid, to_char(day, 'YYYY-MM-DD'), earned, earned, true, full_wird, false, session, 'UTC', now(), now())
  ON CONFLICT (user_id, local_date) DO UPDATE SET
    status = EXCLUDED.status, earned_status = EXCLUDED.earned_status, minimum_met = EXCLUDED.minimum_met,
    full_met = EXCLUDED.full_met, source_session_id = EXCLUDED.source_session_id, tz = EXCLUDED.tz,
    updated_at = EXCLUDED.updated_at;
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA hz_offapp TO authenticated;

INSERT INTO auth.users (id, email) SELECT hz_offapp.uid(i), 'offapp' || i || '@example.invalid' FROM generate_series(1, 3) AS i;
INSERT INTO public.profiles (id, username, display_name)
SELECT hz_offapp.uid(i), 'offapp_user_' || i, 'Off-app ' || i FROM generate_series(1, 3) AS i;

-- User 1, last week (all in the past, so the future-date rule never applies): Monday entered away from Hafiz (with the full wird flag), Tuesday made up away
-- from Hafiz, Wednesday recited in Hafiz, Thursday from an older client with no session id.
SELECT hz_offapp.login(hz_offapp.uid(1));
SET ROLE authenticated;
SELECT hz_offapp.upload(hz_offapp.uid(1), hz_offapp.week() - 7, 'done', '!offapp:6f1c2b9e-0d4a-4c1e-9a77-2f0b5d3c8e10', true);
SELECT hz_offapp.upload(hz_offapp.uid(1), hz_offapp.week() - 6, 'made_up', '!offapp:0a9d7e21-5b3c-4f60-8e14-7c2a9b1d4f33');
SELECT hz_offapp.upload(hz_offapp.uid(1), hz_offapp.week() - 5, 'done', '3b7e9c10-2d4f-4a8b-9c61-5e0f1a2b3c4d');
SELECT hz_offapp.upload(hz_offapp.uid(1), hz_offapp.week() - 4, 'done', NULL);
RESET ROLE;

-- User 2: yesterday and today entered away from Hafiz only.
SELECT hz_offapp.login(hz_offapp.uid(2));
SET ROLE authenticated;
SELECT hz_offapp.upload(hz_offapp.uid(2), hz_offapp.today() - 1, 'done', '!offapp:11111111-2222-4333-8444-555555555555');
SELECT hz_offapp.upload(hz_offapp.uid(2), hz_offapp.today(), 'done', '!offapp:66666666-7777-4888-8999-aaaaaaaaaaaa');
RESET ROLE;

DO $$
BEGIN
  PERFORM hz_offapp.eq('off-app days add 0 points, in-app and session-less days add theirs',
    private.board_points(hz_offapp.uid(1), hz_offapp.week() - 7), 2);
  PERFORM hz_offapp.eq('off-app days are false in the week row',
    private.week_wird_days(hz_offapp.uid(1), hz_offapp.week() - 7),
    '[false, false, true, true, false, false, false]'::JSONB);
  PERFORM hz_offapp.eq('an off-app-only user has 0 points', (
    SELECT sum(private.board_points(hz_offapp.uid(2), w))::INTEGER
    FROM (VALUES (hz_offapp.week()), (hz_offapp.week() - 7)) AS weeks(w)), 0);
  PERFORM hz_offapp.eq('off-app days still count in habit_streak',
    private.habit_streak(hz_offapp.uid(2), hz_offapp.today()), 2);
END $$;

-- A tablet uploads today's session for user 2 after the phone's off-app entry: the real session id
-- wins the tie, so the day counts again. The phone's off-app upload after that changes nothing.
SELECT hz_offapp.login(hz_offapp.uid(2));
SET ROLE authenticated;
SELECT hz_offapp.upload(hz_offapp.uid(2), hz_offapp.today(), 'done', '9e8d7c6b-5a49-4382-8716-05f4e3d2c1b0');
SELECT hz_offapp.upload(hz_offapp.uid(2), hz_offapp.today(), 'done', '!offapp:66666666-7777-4888-8999-aaaaaaaaaaaa');
RESET ROLE;

DO $$
BEGIN
  PERFORM hz_offapp.eq('a real session keeps its id over an off-app entry', (
    SELECT source_session_id FROM public.habit_days
    WHERE user_id = hz_offapp.uid(2) AND local_date = to_char(hz_offapp.today(), 'YYYY-MM-DD')),
    '9e8d7c6b-5a49-4382-8716-05f4e3d2c1b0');
  PERFORM hz_offapp.eq('and the day earns its point', (
    SELECT sum(private.board_points(hz_offapp.uid(2), w))::INTEGER
    FROM (VALUES (hz_offapp.week()), (hz_offapp.week() - 7)) AS weeks(w)), 1);
  PERFORM hz_offapp.eq('the streak is unchanged', private.habit_streak(hz_offapp.uid(2), hz_offapp.today()), 2);
END $$;

-- User 3, last week. Monday: off-app on a 1.0.22 phone, then a 1.0.21 tablet records its session
-- and the reconcile uploads a session-less row that loses the tie. Tuesday: off-app, then reviews in
-- Hafiz with no session row (study_log only). Wednesday: off-app, then a 1.0.21 make-up review for it
-- graded on Thursday (makeup_for). Friday: off-app with a deleted session, which does not count.
SELECT hz_offapp.login(hz_offapp.uid(3));
SET ROLE authenticated;
SELECT hz_offapp.upload(hz_offapp.uid(3), hz_offapp.week() - 7, 'done', '!offapp:aaaaaaaa-0000-4000-8000-000000000001');
INSERT INTO public.review_sessions (user_id, id, kind, started_at, local_date, tz, pages_reviewed, minimum_met,
  created_at, updated_at)
VALUES (hz_offapp.uid(3), 'tablet-session', 'wird', now(), to_char(hz_offapp.week() - 7, 'YYYY-MM-DD'), 'UTC', 1, true,
  now(), now());
SELECT hz_offapp.upload(hz_offapp.uid(3), hz_offapp.week() - 7, 'done', NULL);
SELECT hz_offapp.upload(hz_offapp.uid(3), hz_offapp.week() - 6, 'done', '!offapp:aaaaaaaa-0000-4000-8000-000000000002');
INSERT INTO public.study_log (user_id, card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days,
  reviewed_at, local_date)
VALUES (hz_offapp.uid(3), '1:1', 3, 2, now(), 5, 5, 1, 3, now(), to_char(hz_offapp.week() - 6, 'YYYY-MM-DD'));
SELECT hz_offapp.upload(hz_offapp.uid(3), hz_offapp.week() - 5, 'made_up', '!offapp:aaaaaaaa-0000-4000-8000-000000000003');
INSERT INTO public.study_log (user_id, card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days,
  reviewed_at, local_date, makeup_for)
VALUES (hz_offapp.uid(3), '1:2', 3, 2, now(), 5, 5, 1, 3, now(), to_char(hz_offapp.week() - 4, 'YYYY-MM-DD'),
  to_char(hz_offapp.week() - 5, 'YYYY-MM-DD'));
SELECT hz_offapp.upload(hz_offapp.uid(3), hz_offapp.week() - 3, 'done', '!offapp:aaaaaaaa-0000-4000-8000-000000000005');
INSERT INTO public.review_sessions (user_id, id, kind, started_at, local_date, tz, created_at, updated_at, deleted_at)
VALUES (hz_offapp.uid(3), 'deleted-session', 'wird', now(), to_char(hz_offapp.week() - 3, 'YYYY-MM-DD'), 'UTC',
  now(), now(), now());
RESET ROLE;

DO $$
BEGIN
  PERFORM hz_offapp.eq('the session-less reconcile row keeps the off-app mark', (
    SELECT source_session_id FROM public.habit_days
    WHERE user_id = hz_offapp.uid(3) AND local_date = to_char(hz_offapp.week() - 7, 'YYYY-MM-DD')),
    '!offapp:aaaaaaaa-0000-4000-8000-000000000001');
  PERFORM hz_offapp.eq('off-app days recited in Hafiz count, a deleted session does not',
    private.week_wird_days(hz_offapp.uid(3), hz_offapp.week() - 7),
    '[true, true, true, false, false, false, false]'::JSONB);
  PERFORM hz_offapp.eq('and earn their points',
    private.board_points(hz_offapp.uid(3), hz_offapp.week() - 7), 3);
END $$;

DELETE FROM auth.users WHERE id::TEXT LIKE '00000000-0000-4000-8162-%';
SET client_min_messages = warning;
DROP SCHEMA hz_offapp CASCADE;
RESET client_min_messages;
