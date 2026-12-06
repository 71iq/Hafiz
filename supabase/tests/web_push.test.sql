-- Checks 20261204200000_web_push.sql (WP-29, engagement spec v4 3.15, D-41, D-59).
-- run-learning-consistency.sh runs this after applying the migration twice. Synthetic users only,
-- deleted at the end. Any failed assertion stops psql.
--
-- - RLS: a user reads only their own plan; nobody writes the table directly; anon reads nothing.
-- - web_push_put refuses a push endpoint outside the browser push services, extra fields, markup,
--   an instant outside the window, and more than 64 items; it replaces the plan whole.
-- - web_push_due sends each due item once, skips a date with minimum_met or any status, drops items
--   more than 30 minutes late, sends the alt text (or nothing) once an earlier day was kept after
--   the plan went up, deletes a plan not replaced in 14 days or one a phone was named over after it
--   went up, and only service_role may call it.
-- - web_push_delete and web_push_gone delete the plan and release a "browser" reminder device as a
--   soft delete with newer timestamps, and leave a device key that names a phone alone.
\set ON_ERROR_STOP 1
\set QUIET 1
\pset pager off

CREATE SCHEMA hz_push;
GRANT USAGE ON SCHEMA hz_push TO anon, authenticated, service_role;

CREATE FUNCTION hz_push.login(uid UUID) RETURNS VOID LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    CASE WHEN uid IS NULL THEN '' ELSE jsonb_build_object('sub', uid, 'role', 'authenticated')::TEXT END, false);
$$;
CREATE FUNCTION hz_push.eq(label TEXT, actual ANYELEMENT, expected ANYELEMENT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'web push %: expected %, got %', label, expected, actual;
  END IF;
END;
$$;
CREATE FUNCTION hz_push.uid(n INTEGER) RETURNS UUID LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8229-' || lpad(n::TEXT, 12, '0'))::UUID
$$;
CREATE FUNCTION hz_push.denied(statement TEXT) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE statement;
  RETURN false;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN true;
END;
$$;
CREATE FUNCTION hz_push.sub(endpoint TEXT) RETURNS JSONB LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('endpoint', endpoint, 'keys', jsonb_build_object(
    'p256dh', 'B' || repeat('A', 86), 'auth', repeat('Q', 22)))
$$;
-- One item `minutes` from now, for the local date `day_offset` days from today (UTC).
CREATE FUNCTION hz_push.item(minutes INTEGER, day_offset INTEGER DEFAULT 0, tag TEXT DEFAULT 'hafiz-wird_reminder') RETURNS JSONB
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'at', to_char((now() + make_interval(mins => minutes)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'local_date', to_char((now() AT TIME ZONE 'UTC')::DATE + day_offset, 'YYYY-MM-DD'),
    'title', 'Hafiz: today''s wird', 'body', 'Your step today: 1 page.', 'url', '/home', 'tag', tag, 'lang', 'en',
    'alt_title', 'Hafiz: today''s wird', 'alt_body', 'Today''s minimum: 1 page.')
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA hz_push TO anon, authenticated, service_role;

INSERT INTO auth.users (id, email) SELECT hz_push.uid(i), 'push' || i || '@example.invalid' FROM generate_series(1, 3) AS i;
INSERT INTO public.profiles (id, username, display_name)
SELECT hz_push.uid(i), 'push_user_' || i, 'Push ' || i FROM generate_series(1, 3) AS i;

DO $$ BEGIN
  PERFORM hz_push.eq('every web push function pins an empty search_path', (
    SELECT count(*) FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'private') AND p.proname LIKE 'web_push%'
      AND NOT (COALESCE(p.proconfig, '{}') @> ARRAY['search_path=""'])), 0::BIGINT);
  PERFORM hz_push.eq('RLS on', (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.web_push_plan'::REGCLASS), true);
END $$;

-- ─── Writes through web_push_put only ───────────────────────────────────────
SET ROLE authenticated;
SELECT hz_push.login(hz_push.uid(1));
DO $$ BEGIN
  PERFORM hz_push.eq('direct insert denied', hz_push.denied(format(
    'INSERT INTO public.web_push_plan (user_id, subscription, instants) VALUES (%L, %L, %L)',
    hz_push.uid(1), hz_push.sub('https://fcm.googleapis.com/fcm/send/abc'), '[]')), true);
  PERFORM hz_push.eq('stranger endpoint refused',
    public.web_push_put(hz_push.sub('https://attacker.example.com/push'), '[]'::JSONB) ->> 'error', 'bad_request');
  PERFORM hz_push.eq('http endpoint refused',
    public.web_push_put(hz_push.sub('http://fcm.googleapis.com/fcm/send/abc'), '[]'::JSONB) ->> 'error', 'bad_request');
  PERFORM hz_push.eq('look-alike host refused',
    public.web_push_put(hz_push.sub('https://fcm.googleapis.com.evil.example/x'), '[]'::JSONB) ->> 'error', 'bad_request');
  PERFORM hz_push.eq('extra item field refused', public.web_push_put(hz_push.sub('https://fcm.googleapis.com/fcm/send/abc'),
    jsonb_build_array(hz_push.item(10) || '{"stake": true}')) ->> 'error', 'bad_request');
  PERFORM hz_push.eq('markup refused', public.web_push_put(hz_push.sub('https://fcm.googleapis.com/fcm/send/abc'),
    jsonb_build_array(hz_push.item(10) || '{"body": "<b>x</b>"}')) ->> 'error', 'bad_request');
  PERFORM hz_push.eq('outside link refused', public.web_push_put(hz_push.sub('https://fcm.googleapis.com/fcm/send/abc'),
    jsonb_build_array(hz_push.item(10) || '{"url": "//evil.example"}')) ->> 'error', 'bad_request');
  PERFORM hz_push.eq('far future refused', public.web_push_put(hz_push.sub('https://fcm.googleapis.com/fcm/send/abc'),
    jsonb_build_array(hz_push.item(60 * 24 * 20))) ->> 'error', 'bad_request');
  PERFORM hz_push.eq('65 items refused', public.web_push_put(hz_push.sub('https://fcm.googleapis.com/fcm/send/abc'),
    (SELECT jsonb_agg(hz_push.item(10 + i)) FROM generate_series(1, 65) AS i)) ->> 'error', 'bad_request');
  -- A past item (sent before the plan existed) and two later today, one of them due in a moment.
  PERFORM hz_push.eq('plan accepted', public.web_push_put(hz_push.sub('https://fcm.googleapis.com/fcm/send/abc'),
    jsonb_build_array(hz_push.item(-5), hz_push.item(1, 0), hz_push.item(600, 1, 'hafiz-streak_at_risk'))) ->> 'ok', 'true');
  PERFORM hz_push.eq('owner reads own plan', (SELECT count(*) FROM public.web_push_plan), 1::BIGINT);
END $$;

SELECT hz_push.login(hz_push.uid(2));
DO $$ BEGIN
  PERFORM hz_push.eq('another user reads no plan', (SELECT count(*) FROM public.web_push_plan), 0::BIGINT);
  PERFORM hz_push.eq('another user cannot delete it', hz_push.denied(
    'DELETE FROM public.web_push_plan'), true);
  PERFORM hz_push.eq('another user cannot take due items', hz_push.denied('SELECT public.web_push_due(10)'), true);
  PERFORM hz_push.eq('another user cannot drop a subscription',
    hz_push.denied(format('SELECT public.web_push_gone(%L, %L)', hz_push.uid(1), 'https://fcm.googleapis.com/fcm/send/abc')), true);
  PERFORM public.web_push_delete();
END $$;
RESET ROLE;
DO $$ BEGIN
  PERFORM hz_push.eq('a stranger''s delete leaves the plan', (SELECT count(*) FROM public.web_push_plan WHERE user_id = hz_push.uid(1)), 1::BIGINT);
END $$;

SET ROLE anon;
SELECT hz_push.login(NULL);
DO $$ BEGIN
  PERFORM hz_push.eq('anon reads nothing', hz_push.denied('SELECT * FROM public.web_push_plan'), true);
  PERFORM hz_push.eq('anon cannot write', hz_push.denied(format('SELECT public.web_push_put(%L, %L)',
    hz_push.sub('https://fcm.googleapis.com/fcm/send/abc'), '[]')), true);
END $$;
RESET ROLE;

-- ─── Sending: due once, done days skipped ───────────────────────────────────
-- User 3's plan: one item due now for today, which is already kept, and one due now for tomorrow's
-- date (a late-evening slot in a zone ahead of UTC) that is still open.
SET ROLE authenticated;
SELECT hz_push.login(hz_push.uid(3));
SELECT public.web_push_put(hz_push.sub('https://updates.push.services.mozilla.com/wpush/v2/xyz'),
  jsonb_build_array(hz_push.item(1, 0, 'hafiz-wird_reminder'), hz_push.item(1, 1, 'hafiz-late_reminder')));
RESET ROLE;
INSERT INTO public.habit_days (user_id, local_date, status, earned_status, minimum_met, created_at, updated_at)
VALUES (hz_push.uid(3), to_char((now() AT TIME ZONE 'UTC')::DATE, 'YYYY-MM-DD'), 'done', 'done', true, now(), now());
-- Make the items due within the next 5 minutes due a minute ago, and move every window back 3 minutes.
UPDATE public.web_push_plan SET sent_through = now() - INTERVAL '3 minutes';
UPDATE public.web_push_plan SET instants = (
  SELECT jsonb_agg(jsonb_set(item, '{at}', to_jsonb(to_char((now() - INTERVAL '1 minute') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))))
  FROM jsonb_array_elements(instants) AS item
  WHERE (item ->> 'at')::TIMESTAMPTZ BETWEEN now() AND now() + INTERVAL '5 minutes'
) || COALESCE((
  SELECT jsonb_agg(item) FROM jsonb_array_elements(instants) AS item
  WHERE NOT (item ->> 'at')::TIMESTAMPTZ BETWEEN now() AND now() + INTERVAL '5 minutes'), '[]'::JSONB);

SET ROLE service_role;
DO $$
DECLARE
  due JSONB := public.web_push_due(100);
  mine JSONB;
  theirs JSONB;
BEGIN
  SELECT p INTO mine FROM jsonb_array_elements(due -> 'plans') AS p WHERE (p ->> 'user_id')::UUID = hz_push.uid(1);
  SELECT p INTO theirs FROM jsonb_array_elements(due -> 'plans') AS p WHERE (p ->> 'user_id')::UUID = hz_push.uid(3);
  PERFORM hz_push.eq('user 1 gets the item due now only', jsonb_array_length(mine -> 'items'), 1);
  PERFORM hz_push.eq('the past item before the plan is not sent', mine #>> '{items,0,tag}', 'hafiz-wird_reminder');
  PERFORM hz_push.eq('a kept day is skipped, an open one sent', jsonb_array_length(theirs -> 'items'), 1);
  PERFORM hz_push.eq('the open day''s item', theirs #>> '{items,0,tag}', 'hafiz-late_reminder');
  PERFORM hz_push.eq('the subscription goes with it', theirs #>> '{subscription,endpoint}', 'https://updates.push.services.mozilla.com/wpush/v2/xyz');
  PERFORM hz_push.eq('nothing twice', jsonb_array_length(public.web_push_due(100) -> 'plans'), 0);
END $$;
RESET ROLE;

-- An item 40 minutes late (the timer was down) is passed over, not sent late.
UPDATE public.web_push_plan SET sent_through = now() - INTERVAL '2 hours',
  instants = jsonb_build_array(jsonb_set(hz_push.item(0), '{at}',
    to_jsonb(to_char((now() - INTERVAL '40 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))))
WHERE user_id = hz_push.uid(1);
SET ROLE service_role;
DO $$ BEGIN
  PERFORM hz_push.eq('a late item is dropped', jsonb_array_length(public.web_push_due(100) -> 'plans'), 0);
END $$;
RESET ROLE;

-- A day kept on a phone after the plan went up: the plan's lines assumed it was missed, so the
-- steady alt text goes instead, and an item with no alt text is skipped.
SET ROLE authenticated;
SELECT hz_push.login(hz_push.uid(2));
SELECT public.web_push_put(hz_push.sub('https://web.push.apple.com/QGuQyavXutnMH'), jsonb_build_array(
  hz_push.item(1, 0, 'hafiz-comeback') || '{"title": "Hafiz", "body": "A new streak can start today."}',
  hz_push.item(2, 0, 'hafiz-season') || '{"alt_title": "", "alt_body": ""}'));
RESET ROLE;
UPDATE public.web_push_plan SET updated_at = now() - INTERVAL '10 minutes', sent_through = now() - INTERVAL '10 minutes',
  instants = (SELECT jsonb_agg(jsonb_set(item, '{at}', to_jsonb(to_char((now() - INTERVAL '1 minute') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))))
              FROM jsonb_array_elements(instants) AS item)
WHERE user_id = hz_push.uid(2);
INSERT INTO public.habit_days (user_id, local_date, status, earned_status, minimum_met, created_at, updated_at, synced_at)
VALUES (hz_push.uid(2), to_char((now() AT TIME ZONE 'UTC')::DATE - 1, 'YYYY-MM-DD'), 'done', 'done', true, now(), now(), now());
SET ROLE service_role;
DO $$
DECLARE
  plan JSONB := (SELECT p FROM jsonb_array_elements(public.web_push_due(100) -> 'plans') AS p
                 WHERE (p ->> 'user_id')::UUID = hz_push.uid(2));
BEGIN
  PERFORM hz_push.eq('a stale plan sends one item', jsonb_array_length(plan -> 'items'), 1);
  PERFORM hz_push.eq('with the steady text', plan #>> '{items,0,body}', 'Today''s minimum: 1 page.');
  PERFORM hz_push.eq('not the forecast line', plan #>> '{items,0,tag}', 'hafiz-comeback');
END $$;
RESET ROLE;

-- ─── A phone named after the plan went up takes the reminders back (D-59) ───
-- User 2's plan went up 10 minutes ago and a phone's "Remind me on this device" synced now: the plan
-- goes, though that browser was never opened again. User 3's phone name synced a day before its plan
-- went up, and user 1's names the browser: both plans stay.
INSERT INTO public.user_settings (user_id, key, value, created_at, updated_at, synced_at)
VALUES (hz_push.uid(1), 'habit_reminder_device', 'browser', now() - INTERVAL '1 day', now() - INTERVAL '1 day', now() - INTERVAL '1 day'),
       (hz_push.uid(2), 'habit_reminder_device', 'e5f6a7b8-phone', now(), now(), now()),
       (hz_push.uid(3), 'habit_reminder_device', 'a1b2c3d4-phone', now() - INTERVAL '1 day', now() - INTERVAL '1 day', now() - INTERVAL '1 day');
SET ROLE service_role;
SELECT public.web_push_due(100);
RESET ROLE;
DO $$ BEGIN
  PERFORM hz_push.eq('a phone named after the plan deletes it', (SELECT count(*) FROM public.web_push_plan WHERE user_id = hz_push.uid(2)), 0::BIGINT);
  PERFORM hz_push.eq('a phone named before the plan leaves it', (SELECT count(*) FROM public.web_push_plan WHERE user_id = hz_push.uid(3)), 1::BIGINT);
  PERFORM hz_push.eq('the browser named leaves it', (SELECT count(*) FROM public.web_push_plan WHERE user_id = hz_push.uid(1)), 1::BIGINT);
  PERFORM hz_push.eq('the phone''s name is untouched', (SELECT deleted_at IS NULL FROM public.user_settings
    WHERE user_id = hz_push.uid(2) AND key = 'habit_reminder_device'), true);
END $$;

-- ─── Deletion releases a browser reminder device ────────────────────────────
SET ROLE authenticated;
SELECT hz_push.login(hz_push.uid(1));
DO $$ BEGIN
  PERFORM hz_push.eq('delete answers ok', public.web_push_delete() ->> 'ok', 'true');
END $$;
RESET ROLE;
DO $$ BEGIN
  PERFORM hz_push.eq('plan deleted', (SELECT count(*) FROM public.web_push_plan WHERE user_id = hz_push.uid(1)), 0::BIGINT);
  PERFORM hz_push.eq('browser device released as a soft delete', (SELECT deleted_at IS NOT NULL AND updated_at > now() - INTERVAL '1 minute'
    AND synced_at > now() - INTERVAL '1 minute' FROM public.user_settings WHERE user_id = hz_push.uid(1) AND key = 'habit_reminder_device'), true);
END $$;

-- A different endpoint leaves user 3's plan; the right one deletes it and leaves a phone's name alone.
-- service_role holds no privilege on the table itself, so each count runs after RESET ROLE.
SET ROLE service_role;
SELECT public.web_push_gone(hz_push.uid(3), 'https://updates.push.services.mozilla.com/wpush/v2/other');
RESET ROLE;
DO $$ BEGIN
  PERFORM hz_push.eq('other endpoint keeps the plan', (SELECT count(*) FROM public.web_push_plan WHERE user_id = hz_push.uid(3)), 1::BIGINT);
END $$;
SET ROLE service_role;
SELECT public.web_push_gone(hz_push.uid(3), 'https://updates.push.services.mozilla.com/wpush/v2/xyz');
RESET ROLE;
DO $$ BEGIN
  PERFORM hz_push.eq('gone deletes the plan', (SELECT count(*) FROM public.web_push_plan WHERE user_id = hz_push.uid(3)), 0::BIGINT);
  PERFORM hz_push.eq('a phone named as reminder device stays', (SELECT deleted_at IS NULL FROM public.user_settings
    WHERE user_id = hz_push.uid(3) AND key = 'habit_reminder_device'), true);
END $$;

-- A plan not replaced in 14 days has run out: it is deleted and the browser device released.
UPDATE public.user_settings SET value = 'browser', deleted_at = NULL, updated_at = now() - INTERVAL '20 days'
WHERE user_id = hz_push.uid(1) AND key = 'habit_reminder_device';
INSERT INTO public.web_push_plan (user_id, subscription, instants, sent_through, updated_at)
VALUES (hz_push.uid(1), hz_push.sub('https://fcm.googleapis.com/fcm/send/abc'), '[]', now() - INTERVAL '15 days', now() - INTERVAL '15 days');
SET ROLE service_role;
SELECT public.web_push_due(100);
RESET ROLE;
DO $$ BEGIN
  PERFORM hz_push.eq('a run-out plan is deleted', (SELECT count(*) FROM public.web_push_plan WHERE user_id = hz_push.uid(1)), 0::BIGINT);
  PERFORM hz_push.eq('and its browser device released', (SELECT deleted_at IS NOT NULL FROM public.user_settings
    WHERE user_id = hz_push.uid(1) AND key = 'habit_reminder_device'), true);
END $$;

-- ─── Clean up ───────────────────────────────────────────────────────────────
DELETE FROM public.habit_days WHERE user_id IN (SELECT hz_push.uid(i) FROM generate_series(1, 3) AS i);
DELETE FROM public.user_settings WHERE user_id IN (SELECT hz_push.uid(i) FROM generate_series(1, 3) AS i);
DELETE FROM public.profiles WHERE id IN (SELECT hz_push.uid(i) FROM generate_series(1, 3) AS i);
DELETE FROM auth.users WHERE id IN (SELECT hz_push.uid(i) FROM generate_series(1, 3) AS i);
DROP SCHEMA hz_push CASCADE;
