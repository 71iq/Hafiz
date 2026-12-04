-- WP-23 (engagement spec v4, 9.4, 9.5, D-21, P-01, P-02): the opt-in summary and the study's daily
-- upload. Both arrive through Edge Functions (supabase/functions/summary and study-daily) that call
-- the service-role functions below. No client role can read or write these tables, and the tables
-- sit in the private schema, which the REST API does not expose.
--
-- - summary_reports: one anonymous summary a person chose to send from Your rhythm. It holds the
--   validated JSON and the date it arrived, nothing else: no account, device, address or time.
-- - study_codes: enrollment codes an administrator makes for recruited participants. Only the
--   SHA-256 of a code is stored; its stratum label is what the study needs from recruitment.
-- - study_participants and study_daily: a participant is the SHA-256 of a random 32-byte token the
--   device made and sent at enrollment. Daily rows hang off it and go with it: leaving the study
--   deletes the participant and, by cascade, every daily row. Enrolling again with the same token
--   answers ok without using the code again, so a reply lost after the commit costs nothing.
--
-- Nothing here is linked to auth.users. Safe to run twice.

CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE IF NOT EXISTS private.summary_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  received_on DATE NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::DATE,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::TEXT) <= 65536)
);
CREATE INDEX IF NOT EXISTS summary_reports_received_on ON private.summary_reports (received_on);

CREATE TABLE IF NOT EXISTS private.study_codes (
  code_hash TEXT PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  stratum TEXT NOT NULL CHECK (stratum IN ('adult', 'scrupulosity', 'parent', 'hafiz')),
  closes_on DATE NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 200),
  uses INTEGER NOT NULL DEFAULT 0 CHECK (uses >= 0)
);

CREATE TABLE IF NOT EXISTS private.study_participants (
  participant_hash TEXT PRIMARY KEY CHECK (participant_hash ~ '^[0-9a-f]{64}$'),
  stratum TEXT NOT NULL,
  enrolled_on DATE NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::DATE,
  consent_version INTEGER NOT NULL CHECK (consent_version >= 1)
);

CREATE TABLE IF NOT EXISTS private.study_daily (
  participant_hash TEXT NOT NULL REFERENCES private.study_participants (participant_hash) ON DELETE CASCADE,
  local_date DATE NOT NULL,
  received_on DATE NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::DATE,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::TEXT) <= 65536),
  PRIMARY KEY (participant_hash, local_date)
);

ALTER TABLE private.summary_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.study_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.study_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.study_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.summary_reports, private.study_codes, private.study_participants, private.study_daily
  FROM PUBLIC, anon, authenticated, service_role;

-- The most summaries the server keeps per arrival date. A summary carries nothing to rate-limit a
-- sender by, so this bounds what a flood can store; the app sends at most one per 30 days.
CREATE OR REPLACE FUNCTION public.summary_submit(report JSONB)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  today DATE := (now() AT TIME ZONE 'UTC')::DATE;
BEGIN
  IF report IS NULL OR jsonb_typeof(report) <> 'object' OR octet_length(report::TEXT) > 65536 THEN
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

CREATE OR REPLACE FUNCTION public.study_enroll(code_hash TEXT, participant_hash TEXT, consent_version INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  code private.study_codes;
  known BOOLEAN;
BEGIN
  IF study_enroll.code_hash IS NULL OR study_enroll.code_hash !~ '^[0-9a-f]{64}$'
     OR study_enroll.participant_hash IS NULL OR study_enroll.participant_hash !~ '^[0-9a-f]{64}$'
     OR study_enroll.consent_version IS NULL OR study_enroll.consent_version < 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  SELECT * INTO code FROM private.study_codes AS c WHERE c.code_hash = study_enroll.code_hash FOR UPDATE;
  known := FOUND;
  -- The device makes the participant token and keeps it until enrollment succeeds, so a retry after
  -- a lost reply carries the same participant. It is already enrolled: answer ok and leave the code
  -- alone, even when that retry used up its last use. Checked after the code's lock, so a retry
  -- running beside the first request sees its row.
  IF EXISTS (SELECT 1 FROM private.study_participants AS p WHERE p.participant_hash = study_enroll.participant_hash) THEN
    RETURN jsonb_build_object('ok', true);
  END IF;
  IF NOT known OR code.closes_on < (now() AT TIME ZONE 'UTC')::DATE OR code.uses >= code.max_uses THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unknown_code');
  END IF;
  INSERT INTO private.study_participants (participant_hash, stratum, consent_version)
  VALUES (study_enroll.participant_hash, code.stratum, study_enroll.consent_version);
  UPDATE private.study_codes AS c SET uses = c.uses + 1 WHERE c.code_hash = study_enroll.code_hash;
  RETURN jsonb_build_object('ok', true);
EXCEPTION WHEN unique_violation THEN
  -- The same participant enrolled at the same moment through another code: it is enrolled.
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.study_post_day(participant_hash TEXT, day DATE, record JSONB)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  enrolled DATE;
BEGIN
  IF study_post_day.participant_hash IS NULL OR study_post_day.participant_hash !~ '^[0-9a-f]{64}$'
     OR study_post_day.day IS NULL OR record IS NULL OR jsonb_typeof(record) <> 'object'
     OR octet_length(record::TEXT) > 65536 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  SELECT p.enrolled_on INTO enrolled FROM private.study_participants AS p
  WHERE p.participant_hash = study_post_day.participant_hash;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'not_enrolled'); END IF;
  -- The device's local date may run a day either side of the server's, and the study lasts 12 weeks.
  IF study_post_day.day < enrolled - 1 OR study_post_day.day > (now() AT TIME ZONE 'UTC')::DATE + 1
     OR study_post_day.day > enrolled + 90 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  INSERT INTO private.study_daily (participant_hash, local_date, payload)
  VALUES (study_post_day.participant_hash, study_post_day.day, record)
  ON CONFLICT ON CONSTRAINT study_daily_pkey DO UPDATE
    SET payload = EXCLUDED.payload, received_on = EXCLUDED.received_on;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- 9.4: leaving the study deletes the participant's rows. Answers ok for a participant already gone,
-- so a retry after a lost reply still ends with nothing stored.
CREATE OR REPLACE FUNCTION public.study_leave(participant_hash TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF study_leave.participant_hash IS NULL OR study_leave.participant_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  DELETE FROM private.study_participants AS p WHERE p.participant_hash = study_leave.participant_hash;
  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION
  public.summary_submit(JSONB),
  public.study_enroll(TEXT, TEXT, INTEGER),
  public.study_post_day(TEXT, DATE, JSONB),
  public.study_leave(TEXT)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.summary_submit(JSONB),
  public.study_enroll(TEXT, TEXT, INTEGER),
  public.study_post_day(TEXT, DATE, JSONB),
  public.study_leave(TEXT)
TO service_role;
