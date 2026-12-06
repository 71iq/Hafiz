-- Checks 20261128140000_excuse_reason_backstop.sql (D-29). run-learning-consistency.sh runs this with
-- -v phase=before on the database the earlier migrations left, applies the migration twice, and runs
-- this again with -v phase=after. Synthetic users only, deleted at the end. Any failed assertion
-- stops psql.
--
-- Before: a 1.0.21 client uploads excused days with their reasons, as production holds them.
-- After: those rows still hold their reasons (no retroactive rewrite); a new upload from an older
-- client is stored as 'other' with its time and status; a v4 upload of the same excuse turns a legacy
-- row into 'other'; "Remove excuse reasons from my account" rewrites only the caller's rows; a
-- withdrawal still removes the excuse; a recited day keeps its status.
\set ON_ERROR_STOP 1
\set QUIET 1
\pset pager off

SELECT :'phase' = 'before' AS before_backstop \gset

\if :before_backstop
CREATE SCHEMA hz_excuse;
GRANT USAGE ON SCHEMA hz_excuse TO anon, authenticated;

CREATE FUNCTION hz_excuse.login(uid UUID) RETURNS VOID LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    CASE WHEN uid IS NULL THEN '' ELSE jsonb_build_object('sub', uid, 'role', 'authenticated')::TEXT END, false);
$$;
CREATE FUNCTION hz_excuse.eq(label TEXT, actual ANYELEMENT, expected ANYELEMENT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'excuse_reason_backstop %: expected %, got %', label, expected, actual;
  END IF;
END;
$$;
CREATE FUNCTION hz_excuse.uid(n INTEGER) RETURNS UUID LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8129-' || lpad(n::TEXT, 12, '0'))::UUID
$$;
-- The client's upload: PostgREST's upsert, as lib/database/sync.ts sends habit_days.
CREATE FUNCTION hz_excuse.upload(uid UUID, day TEXT, earned TEXT, why TEXT, excused_at TIMESTAMPTZ) RETURNS VOID
LANGUAGE sql AS $$
  INSERT INTO public.habit_days (user_id, local_date, status, earned_status, reason, excuse_updated_at, created_at, updated_at)
  VALUES (uid, day, NULL, earned, why, excused_at, excused_at, excused_at)
  ON CONFLICT (user_id, local_date) DO UPDATE SET
    status = EXCLUDED.status, earned_status = EXCLUDED.earned_status, reason = EXCLUDED.reason,
    excuse_updated_at = EXCLUDED.excuse_updated_at, created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at;
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA hz_excuse TO authenticated;

INSERT INTO auth.users (id, email) SELECT hz_excuse.uid(i), 'excuse' || i || '@example.invalid' FROM generate_series(1, 2) AS i;
INSERT INTO public.profiles (id, username, display_name)
SELECT hz_excuse.uid(i), 'excuse_user_' || i, 'Excuse ' || i FROM generate_series(1, 2) AS i;

SELECT hz_excuse.login(hz_excuse.uid(1));
SET ROLE authenticated;
SELECT hz_excuse.upload(hz_excuse.uid(1), '2026-11-01', NULL, 'travel', '2026-11-01T08:00:00Z');
SELECT hz_excuse.upload(hz_excuse.uid(1), '2026-11-02', NULL, 'illness', '2026-11-02T08:00:00Z');
SELECT hz_excuse.upload(hz_excuse.uid(1), '2026-11-03', 'done', 'menstruation', '2026-11-03T08:00:00Z');
RESET ROLE;
SELECT hz_excuse.login(hz_excuse.uid(2));
SET ROLE authenticated;
SELECT hz_excuse.upload(hz_excuse.uid(2), '2026-11-01', NULL, 'travel', '2026-11-01T08:00:00Z');
RESET ROLE;

DO $$
BEGIN
  PERFORM hz_excuse.eq('the old trigger keeps a reason', (
    SELECT reason FROM public.habit_days WHERE user_id = hz_excuse.uid(1) AND local_date = '2026-11-01'), 'travel');
END $$;

\else
DO $$
BEGIN
  -- No retroactive rewrite: the migration changes no stored row.
  PERFORM hz_excuse.eq('legacy reasons stay after the migration', (
    SELECT string_agg(reason, ',' ORDER BY user_id, local_date) FROM public.habit_days
    WHERE user_id IN (hz_excuse.uid(1), hz_excuse.uid(2))), 'travel,illness,menstruation,travel');
END $$;

SELECT hz_excuse.login(hz_excuse.uid(1));
SET ROLE authenticated;
-- A 1.0.21 client uploads a new excuse with its reason.
SELECT hz_excuse.upload(hz_excuse.uid(1), '2026-11-04', NULL, 'travel', '2026-11-04T08:00:00Z');
-- A v4 client uploads 2026-11-01's excuse as 'other' at the same instant.
SELECT hz_excuse.upload(hz_excuse.uid(1), '2026-11-01', NULL, 'other', '2026-11-01T08:00:00Z');
DO $$
DECLARE
  day public.habit_days;
BEGIN
  SELECT * INTO day FROM public.habit_days WHERE user_id = hz_excuse.uid(1) AND local_date = '2026-11-04';
  PERFORM hz_excuse.eq('a new upload is stored as other', day.reason, 'other');
  PERFORM hz_excuse.eq('its status is excused', day.status, 'excused');
  PERFORM hz_excuse.eq('its time is kept', day.excuse_updated_at, '2026-11-04T08:00:00Z'::TIMESTAMPTZ);
  SELECT * INTO day FROM public.habit_days WHERE user_id = hz_excuse.uid(1) AND local_date = '2026-11-01';
  PERFORM hz_excuse.eq('a v4 upload of a legacy excuse stores other', day.reason, 'other');
  PERFORM hz_excuse.eq('and keeps it excused', day.status, 'excused');
  PERFORM hz_excuse.eq('at the same time', day.excuse_updated_at, '2026-11-01T08:00:00Z'::TIMESTAMPTZ);
END $$;

-- "Remove excuse reasons from my account" (lib/habit/excuse-account.ts) as the owner.
UPDATE public.habit_days SET reason = 'other'
WHERE user_id = hz_excuse.uid(1) AND reason IS NOT NULL AND reason <> 'other';
-- Row security: the caller cannot touch another user's rows.
UPDATE public.habit_days SET reason = 'other' WHERE user_id = hz_excuse.uid(2);
DO $$
BEGIN
  PERFORM hz_excuse.eq('every reason of the caller is other', (
    SELECT string_agg(reason, ',' ORDER BY local_date) FROM public.habit_days WHERE user_id = hz_excuse.uid(1)),
    'other,other,other,other');
  PERFORM hz_excuse.eq('statuses are unchanged', (
    SELECT string_agg(status, ',' ORDER BY local_date) FROM public.habit_days WHERE user_id = hz_excuse.uid(1)),
    'excused,excused,done,excused');
  PERFORM hz_excuse.eq('times are unchanged', (
    SELECT excuse_updated_at FROM public.habit_days WHERE user_id = hz_excuse.uid(1) AND local_date = '2026-11-02'),
    '2026-11-02T08:00:00Z'::TIMESTAMPTZ);
END $$;

-- A later withdrawal still removes the excuse, and a recited day keeps its status.
SELECT hz_excuse.upload(hz_excuse.uid(1), '2026-11-02', NULL, NULL, '2026-11-02T09:00:00Z');
DO $$
DECLARE
  day public.habit_days;
BEGIN
  SELECT * INTO day FROM public.habit_days WHERE user_id = hz_excuse.uid(1) AND local_date = '2026-11-02';
  PERFORM hz_excuse.eq('a withdrawal clears the reason', day.reason, NULL::TEXT);
  PERFORM hz_excuse.eq('and the status', day.status, NULL::TEXT);
END $$;
RESET ROLE;

DO $$
BEGIN
  PERFORM hz_excuse.eq('another user keeps their row', (
    SELECT reason FROM public.habit_days WHERE user_id = hz_excuse.uid(2) AND local_date = '2026-11-01'), 'travel');
END $$;

DELETE FROM auth.users WHERE id::TEXT LIKE '00000000-0000-4000-8129-%';
SET client_min_messages = warning;
DROP SCHEMA hz_excuse CASCADE;
RESET client_min_messages;
\endif
