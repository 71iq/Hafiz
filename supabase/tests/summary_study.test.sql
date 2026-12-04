-- Checks 20261204180000_summary_and_study.sql (WP-23, engagement spec v4 9.4, 9.5).
-- run-learning-consistency.sh runs this after applying the migration twice. Synthetic codes and
-- participants only, removed at the end. Any failed assertion stops psql.
--
-- - anon and authenticated cannot read or write the tables or call the four functions.
-- - summary_submit stores the report with its arrival date and nothing else.
-- - study_enroll takes a known, open code once per use and stores the code's stratum; an unknown,
--   closed or used-up code enrolls no one; a retry for the same participant answers ok and uses
--   nothing.
-- - study_post_day writes one row per participant and date, replaces it on a resend, and refuses a
--   participant that is not enrolled or a date outside the study.
-- - study_leave deletes the participant and every daily row, and a second leave still answers ok.
\set ON_ERROR_STOP 1
\set QUIET 1
\pset pager off

CREATE SCHEMA hz_study;
GRANT USAGE ON SCHEMA hz_study TO anon, authenticated, service_role;
CREATE FUNCTION hz_study.eq(label TEXT, actual ANYELEMENT, expected ANYELEMENT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'summary/study %: expected %, got %', label, expected, actual;
  END IF;
END;
$$;
CREATE FUNCTION hz_study.denied(statement TEXT) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE statement;
  RETURN false;
EXCEPTION WHEN insufficient_privilege OR invalid_schema_name OR undefined_table THEN
  RETURN true;
END;
$$;
CREATE FUNCTION hz_study.h(value TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(value, 'UTF8')), 'hex')
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA hz_study TO anon, authenticated, service_role;

INSERT INTO private.study_codes (code_hash, stratum, closes_on, max_uses) VALUES
  (hz_study.h('OPENCODE10'), 'parent', (now() AT TIME ZONE 'UTC')::DATE + 30, 2),
  (hz_study.h('CLOSED0001'), 'adult', (now() AT TIME ZONE 'UTC')::DATE - 1, 5);

-- ─── No client role reaches anything ────────────────────────────────────────
DO $$
DECLARE
  who TEXT;
BEGIN
  FOREACH who IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', who);
    PERFORM hz_study.eq(who || ' reads summaries', hz_study.denied('SELECT * FROM private.summary_reports'), true);
    PERFORM hz_study.eq(who || ' reads daily rows', hz_study.denied('SELECT * FROM private.study_daily'), true);
    PERFORM hz_study.eq(who || ' reads participants', hz_study.denied('SELECT * FROM private.study_participants'), true);
    PERFORM hz_study.eq(who || ' reads codes', hz_study.denied('SELECT * FROM private.study_codes'), true);
    PERFORM hz_study.eq(who || ' writes a summary', hz_study.denied($q$INSERT INTO private.summary_reports (payload) VALUES ('{}')$q$), true);
    PERFORM hz_study.eq(who || ' submits', hz_study.denied($q$SELECT public.summary_submit('{"v":1}')$q$), true);
    PERFORM hz_study.eq(who || ' enrolls', hz_study.denied($q$SELECT public.study_enroll(repeat('a', 64), repeat('b', 64), 1)$q$), true);
    PERFORM hz_study.eq(who || ' posts', hz_study.denied($q$SELECT public.study_post_day(repeat('b', 64), current_date, '{}')$q$), true);
    PERFORM hz_study.eq(who || ' leaves', hz_study.denied($q$SELECT public.study_leave(repeat('b', 64))$q$), true);
    RESET ROLE;
  END LOOP;
END;
$$;

SET ROLE service_role;
-- The service role runs the functions but reads no table directly either.
SELECT hz_study.eq('service role reads summaries', hz_study.denied('SELECT * FROM private.summary_reports'), true);

-- ─── Summary ────────────────────────────────────────────────────────────────
SELECT hz_study.eq('submit', public.summary_submit('{"v":1,"locale":"en"}'::JSONB), '{"ok": true}'::JSONB);
SELECT hz_study.eq('submit refuses an array', public.summary_submit('[1]'::JSONB)->>'error', 'bad_request');
RESET ROLE;
SELECT hz_study.eq('summary stored', (SELECT count(*) FROM private.summary_reports WHERE payload = '{"v":1,"locale":"en"}'::JSONB), 1::BIGINT);
SELECT hz_study.eq('summary date', (SELECT received_on FROM private.summary_reports WHERE payload = '{"v":1,"locale":"en"}'::JSONB), (now() AT TIME ZONE 'UTC')::DATE);
SELECT hz_study.eq('summary columns',
  (SELECT array_agg(column_name::TEXT ORDER BY column_name) FROM information_schema.columns
   WHERE table_schema = 'private' AND table_name = 'summary_reports'),
  ARRAY['id', 'payload', 'received_on']);

-- ─── Enrollment ─────────────────────────────────────────────────────────────
SET ROLE service_role;
SELECT hz_study.eq('unknown code', public.study_enroll(hz_study.h('NOPE000000'), hz_study.h('p1'), 1)->>'error', 'unknown_code');
SELECT hz_study.eq('closed code', public.study_enroll(hz_study.h('CLOSED0001'), hz_study.h('p1'), 1)->>'error', 'unknown_code');
SELECT hz_study.eq('enroll p1', public.study_enroll(hz_study.h('OPENCODE10'), hz_study.h('p1'), 1), '{"ok": true}'::JSONB);
-- A retry after a lost reply carries the same participant and does not use the code again.
SELECT hz_study.eq('retry p1', public.study_enroll(hz_study.h('OPENCODE10'), hz_study.h('p1'), 1), '{"ok": true}'::JSONB);
SELECT hz_study.eq('enroll p2', public.study_enroll(hz_study.h('OPENCODE10'), hz_study.h('p2'), 1), '{"ok": true}'::JSONB);
SELECT hz_study.eq('code used up', public.study_enroll(hz_study.h('OPENCODE10'), hz_study.h('p3'), 1)->>'error', 'unknown_code');
SELECT hz_study.eq('retry p2 after the last use', public.study_enroll(hz_study.h('OPENCODE10'), hz_study.h('p2'), 1), '{"ok": true}'::JSONB);
SELECT hz_study.eq('bad hash', public.study_enroll('xyz', hz_study.h('p4'), 1)->>'error', 'bad_request');
RESET ROLE;
SELECT hz_study.eq('stratum from the code', (SELECT stratum FROM private.study_participants WHERE participant_hash = hz_study.h('p1')), 'parent');
SELECT hz_study.eq('no p3', (SELECT count(*) FROM private.study_participants WHERE participant_hash = hz_study.h('p3')), 0::BIGINT);
SELECT hz_study.eq('two uses for two participants', (SELECT uses FROM private.study_codes WHERE code_hash = hz_study.h('OPENCODE10')), 2);

-- ─── Daily rows ─────────────────────────────────────────────────────────────
SET ROLE service_role;
SELECT hz_study.eq('post day 1', public.study_post_day(hz_study.h('p1'), current_date - 1, '{"status":"same_day"}'), '{"ok": true}'::JSONB);
SELECT hz_study.eq('resend day 1', public.study_post_day(hz_study.h('p1'), current_date - 1, '{"status":"made_up"}'), '{"ok": true}'::JSONB);
SELECT hz_study.eq('post today', public.study_post_day(hz_study.h('p1'), current_date, '{"status":"none"}'), '{"ok": true}'::JSONB);
SELECT hz_study.eq('p2 posts', public.study_post_day(hz_study.h('p2'), current_date, '{"status":"none"}'), '{"ok": true}'::JSONB);
SELECT hz_study.eq('not enrolled', public.study_post_day(hz_study.h('p3'), current_date, '{}')->>'error', 'not_enrolled');
SELECT hz_study.eq('before the study', public.study_post_day(hz_study.h('p1'), current_date - 10, '{}')->>'error', 'bad_request');
SELECT hz_study.eq('a future date', public.study_post_day(hz_study.h('p1'), current_date + 5, '{}')->>'error', 'bad_request');
RESET ROLE;
SELECT hz_study.eq('one row per date', (SELECT count(*) FROM private.study_daily WHERE participant_hash = hz_study.h('p1')), 2::BIGINT);
SELECT hz_study.eq('resend replaced', (SELECT payload->>'status' FROM private.study_daily WHERE participant_hash = hz_study.h('p1') AND local_date = current_date - 1), 'made_up');

-- ─── Leaving deletes rows ───────────────────────────────────────────────────
SET ROLE service_role;
SELECT hz_study.eq('leave', public.study_leave(hz_study.h('p1')), '{"ok": true}'::JSONB);
SELECT hz_study.eq('leave again', public.study_leave(hz_study.h('p1')), '{"ok": true}'::JSONB);
SELECT hz_study.eq('post after leaving', public.study_post_day(hz_study.h('p1'), current_date, '{}')->>'error', 'not_enrolled');
RESET ROLE;
SELECT hz_study.eq('participant gone', (SELECT count(*) FROM private.study_participants WHERE participant_hash = hz_study.h('p1')), 0::BIGINT);
SELECT hz_study.eq('daily rows gone', (SELECT count(*) FROM private.study_daily WHERE participant_hash = hz_study.h('p1')), 0::BIGINT);
SELECT hz_study.eq('other participant kept', (SELECT count(*) FROM private.study_daily WHERE participant_hash = hz_study.h('p2')), 1::BIGINT);

-- ─── Clean up ───────────────────────────────────────────────────────────────
DELETE FROM private.study_participants WHERE participant_hash IN (hz_study.h('p1'), hz_study.h('p2'));
DELETE FROM private.study_codes WHERE code_hash IN (hz_study.h('OPENCODE10'), hz_study.h('CLOSED0001'));
DELETE FROM private.summary_reports WHERE payload = '{"v":1,"locale":"en"}'::JSONB;
DROP SCHEMA hz_study CASCADE;
