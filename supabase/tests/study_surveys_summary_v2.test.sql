-- Checks 20261205120000_study_surveys_summary_v2.sql (GAP-2-GR2-04, engagement spec v4 9.4, 9.5).
-- run-learning-consistency.sh runs this after applying the migration twice. Synthetic participants
-- only, removed at the end. Any failed assertion stops psql.
--
-- - anon and authenticated cannot read study_surveys or call study_post_survey.
-- - study_post_survey stores one row per participant and wave, replaces it on a resend, and refuses a
--   wave outside 0, 42 and 84, a payload whose wave disagrees, a participant not enrolled, and a wave
--   before its study day.
-- - leaving the study deletes the participant's questionnaires.
-- - summary_submit accepts version 1 without signals (apps from 1.0.22) and version 2 with its three
--   signal objects, and refuses any other version, version 1 with signals, and version 2 without them.
\set ON_ERROR_STOP 1
\set QUIET 1
\pset pager off

CREATE SCHEMA hz_survey;
GRANT USAGE ON SCHEMA hz_survey TO anon, authenticated, service_role;
CREATE FUNCTION hz_survey.eq(label TEXT, actual ANYELEMENT, expected ANYELEMENT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'survey/summary v2 %: expected %, got %', label, expected, actual;
  END IF;
END;
$$;
CREATE FUNCTION hz_survey.denied(statement TEXT) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE statement;
  RETURN false;
EXCEPTION WHEN insufficient_privilege OR invalid_schema_name OR undefined_table THEN
  RETURN true;
END;
$$;
CREATE FUNCTION hz_survey.h(value TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(value, 'UTF8')), 'hex')
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA hz_survey TO anon, authenticated, service_role;

CREATE TABLE hz_survey.before AS SELECT count(*) AS n FROM private.summary_reports;

-- s1 enrolled 50 days ago (waves 0 and 42 are open or past), s2 enrolled today.
INSERT INTO private.study_participants (participant_hash, stratum, enrolled_on, consent_version) VALUES
  (hz_survey.h('s1'), 'adult', (now() AT TIME ZONE 'UTC')::DATE - 50, 1),
  (hz_survey.h('s2'), 'scrupulosity', (now() AT TIME ZONE 'UTC')::DATE, 1);

-- ─── No client role reaches anything ────────────────────────────────────────
DO $$
DECLARE
  who TEXT;
BEGIN
  FOREACH who IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', who);
    PERFORM hz_survey.eq(who || ' reads surveys', hz_survey.denied('SELECT * FROM private.study_surveys'), true);
    PERFORM hz_survey.eq(who || ' posts a survey', hz_survey.denied($q$SELECT public.study_post_survey(repeat('b', 64), 0, '{"wave":0}')$q$), true);
    PERFORM hz_survey.eq(who || ' submits', hz_survey.denied($q$SELECT public.summary_submit('{"v":2}')$q$), true);
    RESET ROLE;
  END LOOP;
END;
$$;

-- ─── Questionnaires ─────────────────────────────────────────────────────────
SET ROLE service_role;
SELECT hz_survey.eq('service role reads surveys', hz_survey.denied('SELECT * FROM private.study_surveys'), true);
SELECT hz_survey.eq('wave 0', public.study_post_survey(hz_survey.h('s1'), 0, '{"v":1,"wave":0,"srbai":[4,4,4,4]}'), '{"ok": true}'::JSONB);
SELECT hz_survey.eq('resend wave 0', public.study_post_survey(hz_survey.h('s1'), 0, '{"v":1,"wave":0,"srbai":[5,5,5,5]}'), '{"ok": true}'::JSONB);
SELECT hz_survey.eq('wave 42', public.study_post_survey(hz_survey.h('s1'), 42, '{"v":1,"wave":42,"skipped":true}'), '{"ok": true}'::JSONB);
SELECT hz_survey.eq('wave 84 before its day', public.study_post_survey(hz_survey.h('s1'), 84, '{"v":1,"wave":84}')->>'error', 'bad_request');
SELECT hz_survey.eq('wave 42 on enrollment day', public.study_post_survey(hz_survey.h('s2'), 42, '{"v":1,"wave":42}')->>'error', 'bad_request');
SELECT hz_survey.eq('s2 wave 0', public.study_post_survey(hz_survey.h('s2'), 0, '{"v":1,"wave":0}'), '{"ok": true}'::JSONB);
SELECT hz_survey.eq('unknown wave', public.study_post_survey(hz_survey.h('s1'), 7, '{"v":1,"wave":7}')->>'error', 'bad_request');
SELECT hz_survey.eq('wave mismatch', public.study_post_survey(hz_survey.h('s1'), 0, '{"v":1,"wave":42}')->>'error', 'bad_request');
SELECT hz_survey.eq('not enrolled', public.study_post_survey(hz_survey.h('s9'), 0, '{"v":1,"wave":0}')->>'error', 'not_enrolled');
SELECT hz_survey.eq('array refused', public.study_post_survey(hz_survey.h('s1'), 0, '[0]')->>'error', 'bad_request');
RESET ROLE;
SELECT hz_survey.eq('two waves for s1', (SELECT count(*) FROM private.study_surveys WHERE participant_hash = hz_survey.h('s1')), 2::BIGINT);
SELECT hz_survey.eq('resend replaced', (SELECT payload->'srbai'->>0 FROM private.study_surveys WHERE participant_hash = hz_survey.h('s1') AND wave = 0), '5');

-- ─── Leaving deletes the questionnaires ─────────────────────────────────────
SET ROLE service_role;
SELECT hz_survey.eq('leave', public.study_leave(hz_survey.h('s1')), '{"ok": true}'::JSONB);
RESET ROLE;
SELECT hz_survey.eq('s1 surveys gone', (SELECT count(*) FROM private.study_surveys WHERE participant_hash = hz_survey.h('s1')), 0::BIGINT);
SELECT hz_survey.eq('s2 survey kept', (SELECT count(*) FROM private.study_surveys WHERE participant_hash = hz_survey.h('s2')), 1::BIGINT);

-- ─── Summary versions ───────────────────────────────────────────────────────
SET ROLE service_role;
SELECT hz_survey.eq('version 1 still accepted', public.summary_submit('{"v":1,"locale":"en","hz":"v1"}'), '{"ok": true}'::JSONB);
SELECT hz_survey.eq('version 2 accepted', public.summary_submit('{"v":2,"hz":"v2","signals":{"templates":{"notifTWirdZ1":{"w1":{"pick":3,"open":1}}},"homeCards":{"streak":{"shown":20,"tapped":4}},"links":{"cheersSent":1,"cheersReceived":2,"wavesSent":0,"wavesReceived":1,"together":7}}}'), '{"ok": true}'::JSONB);
SELECT hz_survey.eq('version 3 refused', public.summary_submit('{"v":3,"signals":{}}')->>'error', 'bad_request');
SELECT hz_survey.eq('no version refused', public.summary_submit('{"locale":"en"}')->>'error', 'bad_request');
SELECT hz_survey.eq('text version refused', public.summary_submit('{"v":"2","signals":{"templates":{},"homeCards":{},"links":{}}}')->>'error', 'bad_request');
SELECT hz_survey.eq('version 1 with signals refused', public.summary_submit('{"v":1,"signals":{}}')->>'error', 'bad_request');
SELECT hz_survey.eq('version 2 without signals refused', public.summary_submit('{"v":2}')->>'error', 'bad_request');
SELECT hz_survey.eq('version 2 missing links refused', public.summary_submit('{"v":2,"signals":{"templates":{},"homeCards":{}}}')->>'error', 'bad_request');
SELECT hz_survey.eq('version 2 with links as an array refused', public.summary_submit('{"v":2,"signals":{"templates":{},"homeCards":{},"links":[]}}')->>'error', 'bad_request');
RESET ROLE;
SELECT hz_survey.eq('both versions stored', (SELECT count(*) FROM private.summary_reports WHERE payload->>'hz' IN ('v1', 'v2')), 2::BIGINT);
SELECT hz_survey.eq('nothing refused was stored', (SELECT count(*) FROM private.summary_reports), (SELECT n + 2 FROM hz_survey.before));

-- ─── Clean up ───────────────────────────────────────────────────────────────
DELETE FROM private.study_participants WHERE participant_hash IN (hz_survey.h('s1'), hz_survey.h('s2'));
DELETE FROM private.summary_reports WHERE payload->>'hz' IN ('v1', 'v2');
DROP SCHEMA hz_survey CASCADE;
