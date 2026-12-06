-- GAP-2-GR2-04 (engagement spec v4, 9.4, 9.5): the study's in-app questionnaires and the opt-in
-- summary's version 2.
--
-- - study_surveys: one row per participant and questionnaire wave (study day 0, 42 or 84), the
--   checked answers from the study-daily function's survey action. It hangs off the participant, so
--   leaving the study deletes it with the daily rows. A resend replaces the wave's row.
-- - summary_submit now checks the summary's schema version: 1 (apps from 1.0.22: no signals) or 2
--   (signals with templates, homeCards and links objects). Anything else is refused. The summary
--   function checks every field; this is the database's own floor, so a version the function does
--   not know can never be stored.
--
-- Nothing here is linked to auth.users. Safe to run twice.

CREATE TABLE IF NOT EXISTS private.study_surveys (
  participant_hash TEXT NOT NULL REFERENCES private.study_participants (participant_hash) ON DELETE CASCADE,
  wave SMALLINT NOT NULL CHECK (wave IN (0, 42, 84)),
  received_on DATE NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::DATE,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::TEXT) <= 8192),
  PRIMARY KEY (participant_hash, wave)
);

ALTER TABLE private.study_surveys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.study_surveys FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.study_post_survey(participant_hash TEXT, wave INTEGER, answers JSONB)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  enrolled DATE;
BEGIN
  IF study_post_survey.participant_hash IS NULL OR study_post_survey.participant_hash !~ '^[0-9a-f]{64}$'
     OR study_post_survey.wave IS NULL OR study_post_survey.wave NOT IN (0, 42, 84)
     OR answers IS NULL OR jsonb_typeof(answers) <> 'object' OR octet_length(answers::TEXT) > 8192
     OR (answers->>'wave') IS DISTINCT FROM study_post_survey.wave::TEXT THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  SELECT p.enrolled_on INTO enrolled FROM private.study_participants AS p
  WHERE p.participant_hash = study_post_survey.participant_hash;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'not_enrolled'); END IF;
  -- A wave opens on its study day and stays open 14 days; the device's date may run a day either side.
  IF (now() AT TIME ZONE 'UTC')::DATE < enrolled + study_post_survey.wave - 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  INSERT INTO private.study_surveys (participant_hash, wave, payload)
  VALUES (study_post_survey.participant_hash, study_post_survey.wave, answers)
  ON CONFLICT ON CONSTRAINT study_surveys_pkey DO UPDATE
    SET payload = EXCLUDED.payload, received_on = EXCLUDED.received_on;
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.summary_submit(report JSONB)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  today DATE := (now() AT TIME ZONE 'UTC')::DATE;
  version TEXT;
BEGIN
  IF report IS NULL OR jsonb_typeof(report) <> 'object' OR octet_length(report::TEXT) > 65536 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  version := CASE WHEN jsonb_typeof(report->'v') = 'number' THEN report->>'v' END;
  IF version = '1' THEN
    IF report ? 'signals' THEN RETURN jsonb_build_object('ok', false, 'error', 'bad_request'); END IF;
  ELSIF version = '2' THEN
    IF jsonb_typeof(report->'signals') IS DISTINCT FROM 'object'
       OR jsonb_typeof(report->'signals'->'templates') IS DISTINCT FROM 'object'
       OR jsonb_typeof(report->'signals'->'homeCards') IS DISTINCT FROM 'object'
       OR jsonb_typeof(report->'signals'->'links') IS DISTINCT FROM 'object' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
    END IF;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  -- One writer at a time, so the daily cap holds under concurrent sends.
  PERFORM pg_advisory_xact_lock(hashtext('summary_submit'));
  IF (SELECT count(*) FROM private.summary_reports AS r WHERE r.received_on = today) >= 5000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'busy');
  END IF;
  INSERT INTO private.summary_reports (payload) VALUES (report);
  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.study_post_survey(TEXT, INTEGER, JSONB), public.summary_submit(JSONB)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.study_post_survey(TEXT, INTEGER, JSONB), public.summary_submit(JSONB)
TO service_role;
