-- Checks 20261204120000_links.sql (WP-21, engagement spec v4 6.9, 3.17, D-20, D-52).
-- run-learning-consistency.sh runs this after applying the migration twice. Synthetic users only,
-- deleted at the end, and links_enabled is set back to off. Any failed assertion stops psql.
--
-- - With links_enabled off, every RPC answers 'disabled' and writes nothing.
-- - No client role reads or writes links, link_days, cheers or the invites directly.
-- - Linked users read only their own links; a third user sees and changes nothing.
-- - Limits: 3 buddies, one teacher per learner, one parent per child device, one link per pair.
-- - A child device redeems a parent's code through the service role and holds a token hash. No auth
--   user or profile is created for it, and its token reaches only its own links' rows: no other link,
--   no habit_days, no profile. anon and authenticated cannot call the child functions.
-- - link_together holds through a pause, holds through a 3-day earn-back of a figure of 7 or more and
--   returns with it, ends without it, and never falls for a date that is not final.
-- - One cheer a day per side; "Done for today. Rooting for you." only after the sender kept today; a
--   wave waits 3 days for someone away, any other cheer 36 hours (GR1-03); a learner
--   never cheers a teacher or parent; teacher "Heard you today" reaches the learner.
\set ON_ERROR_STOP 1
\set QUIET 1
\pset pager off

CREATE SCHEMA hz_links;
GRANT USAGE ON SCHEMA hz_links TO anon, authenticated, service_role;
CREATE TABLE hz_links.vars (k TEXT PRIMARY KEY, v TEXT);
GRANT ALL ON hz_links.vars TO anon, authenticated, service_role;

CREATE FUNCTION hz_links.login(uid UUID) RETURNS VOID LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    CASE WHEN uid IS NULL THEN '' ELSE jsonb_build_object('sub', uid, 'role', 'authenticated')::TEXT END, false);
$$;
CREATE FUNCTION hz_links.eq(label TEXT, actual ANYELEMENT, expected ANYELEMENT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'links %: expected %, got %', label, expected, actual;
  END IF;
END;
$$;
CREATE FUNCTION hz_links.uid(n INTEGER) RETURNS UUID LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8211-' || lpad(n::TEXT, 12, '0'))::UUID
$$;
CREATE FUNCTION hz_links.day(offs INTEGER) RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT to_char((now() AT TIME ZONE 'UTC')::DATE + offs, 'YYYY-MM-DD')
$$;
CREATE FUNCTION hz_links.put(k TEXT, v TEXT) RETURNS VOID LANGUAGE sql AS $$
  INSERT INTO hz_links.vars VALUES (k, v) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
$$;
CREATE FUNCTION hz_links.get(key TEXT) RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT v FROM hz_links.vars WHERE k = key
$$;
-- True when the statement fails for lack of a privilege, run as the current role.
CREATE FUNCTION hz_links.denied(statement TEXT) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE statement;
  RETURN false;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN true;
END;
$$;
-- One day row for link_post_days and link-days.
CREATE FUNCTION hz_links.row(offs INTEGER, state TEXT, final BOOLEAN, recited BOOLEAN DEFAULT false) RETURNS JSONB
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('local_date', hz_links.day(offs), 'state', state, 'final', final, 'recited', recited)
$$;
-- The caller's view of one link.
CREATE FUNCTION hz_links.view_of(link TEXT) RETURNS JSONB LANGUAGE sql AS $$
  SELECT item FROM jsonb_array_elements(public.link_view() -> 'links') AS item WHERE item ->> 'id' = link
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA hz_links TO anon, authenticated, service_role;

INSERT INTO auth.users (id, email) SELECT hz_links.uid(i), 'links' || i || '@example.invalid' FROM generate_series(1, 8) AS i;
INSERT INTO public.profiles (id, username, display_name)
SELECT hz_links.uid(i), 'links_user_' || i, 'Linked ' || i FROM generate_series(1, 8) AS i;
SELECT hz_links.put('auth_users', (SELECT count(*)::TEXT FROM auth.users));
SELECT hz_links.put('profiles', (SELECT count(*)::TEXT FROM public.profiles));
SELECT hz_links.put('habit_days', (SELECT count(*)::TEXT FROM public.habit_days));

-- ─── Flag off ───────────────────────────────────────────────────────────────
DO $$ BEGIN
  PERFORM hz_links.eq('every link function pins an empty search_path', (
    SELECT count(*) FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'private') AND (p.proname LIKE 'link%')
      AND NOT (COALESCE(p.proconfig, '{}') @> ARRAY['search_path=""'])), 0::BIGINT);
  PERFORM hz_links.eq('the three tables have row level security and no policy', (
    SELECT count(*) FROM pg_class WHERE oid IN ('public.links'::regclass, 'public.link_days'::regclass, 'public.cheers'::regclass)
      AND relrowsecurity), 3::BIGINT);
  PERFORM hz_links.eq('no client policy on the link tables', (
    SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('links', 'link_days', 'cheers')), 0::BIGINT);
  PERFORM hz_links.eq('the flag starts off', public.links_enabled(), false);
END $$;
SELECT hz_links.login(hz_links.uid(1));
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM hz_links.eq('invite while off', public.link_invite('buddy') ->> 'error', 'disabled');
  PERFORM hz_links.eq('join while off', public.link_join('ABCDEF') ->> 'error', 'disabled');
  PERFORM hz_links.eq('view while off', public.link_view() ->> 'error', 'disabled');
  PERFORM hz_links.eq('post while off', public.link_post_days('[]'::JSONB, 'UTC') ->> 'error', 'disabled');
END $$;
RESET ROLE;
SET ROLE service_role;
DO $$ BEGIN
  PERFORM hz_links.eq('child redeem while off',
    public.link_child_redeem(repeat('a', 64), repeat('b', 64)) ->> 'error', 'disabled');
END $$;
RESET ROLE;
DO $$ BEGIN
  PERFORM hz_links.eq('nothing written while off', (SELECT count(*) FROM private.link_invites), 0::BIGINT);
END $$;

UPDATE private.feature_flags SET enabled = true WHERE name = 'links_enabled';

-- ─── Direct table access is closed ──────────────────────────────────────────
SET ROLE anon;
DO $$ BEGIN
  PERFORM hz_links.eq('anon reads links', hz_links.denied('SELECT * FROM public.links'), true);
  PERFORM hz_links.eq('anon reads link_days', hz_links.denied('SELECT * FROM public.link_days'), true);
  PERFORM hz_links.eq('anon reads cheers', hz_links.denied('SELECT * FROM public.cheers'), true);
  PERFORM hz_links.eq('anon invites', hz_links.denied($q$SELECT public.link_invite('buddy')$q$), true);
  PERFORM hz_links.eq('anon redeems a child code',
    hz_links.denied($q$SELECT public.link_child_redeem(repeat('a', 64), repeat('b', 64))$q$), true);
  PERFORM hz_links.eq('anon posts child days',
    hz_links.denied($q$SELECT public.link_child_post(repeat('b', 64), '[]'::JSONB, 'UTC', 0)$q$), true);
  PERFORM hz_links.eq('anon pulls child cheers', hz_links.denied($q$SELECT public.link_child_pull(repeat('b', 64))$q$), true);
  PERFORM hz_links.eq('anon reads the flag', public.links_enabled(), true);
END $$;
RESET ROLE;
SELECT hz_links.login(hz_links.uid(1));
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM hz_links.eq('user reads links', hz_links.denied('SELECT * FROM public.links'), true);
  PERFORM hz_links.eq('user writes link_days', hz_links.denied(
    $q$INSERT INTO public.link_days (link_id, side, local_date, state, tz) VALUES (gen_random_uuid(), 'a', '2026-01-01', 'kept', 'UTC')$q$), true);
  PERFORM hz_links.eq('user writes cheers', hz_links.denied(
    $q$INSERT INTO public.cheers (link_id, from_side, local_date, kind) VALUES (gen_random_uuid(), 'a', '2026-01-01', 'wave')$q$), true);
  PERFORM hz_links.eq('user reads invites', hz_links.denied('SELECT * FROM private.link_invites'), true);
  PERFORM hz_links.eq('user reads flags', hz_links.denied('SELECT * FROM private.feature_flags'), true);
  PERFORM hz_links.eq('user calls the child redeem',
    hz_links.denied($q$SELECT public.link_child_redeem(repeat('a', 64), repeat('b', 64))$q$), true);
  PERFORM hz_links.eq('user posts as a child',
    hz_links.denied($q$SELECT public.link_child_post(repeat('b', 64), '[]'::JSONB, 'UTC', 0)$q$), true);
  PERFORM hz_links.eq('user reads private helpers', hz_links.denied($q$SELECT private.link_together_of(gen_random_uuid())$q$), true);
END $$;
RESET ROLE;

-- ─── Buddies ────────────────────────────────────────────────────────────────
-- User 1 invites users 2, 3 and 4. A fourth buddy is refused on both sides.
SELECT hz_links.login(hz_links.uid(1));
SET ROLE authenticated;
DO $$
DECLARE
  invite JSONB := public.link_invite('buddy');
BEGIN
  PERFORM hz_links.eq('buddy invite', invite ->> 'ok', 'true');
  PERFORM hz_links.eq('a 6-character code', invite ->> 'code' ~ '^[A-HJ-NP-Z2-9]{6}$', true);
  PERFORM hz_links.put('code12', invite ->> 'code');
  PERFORM hz_links.eq('own code', public.link_join(invite ->> 'code') ->> 'error', 'own_code');
END $$;
RESET ROLE;
SELECT hz_links.login(hz_links.uid(2));
SET ROLE authenticated;
DO $$
DECLARE
  joined JSONB := public.link_join(lower(hz_links.get('code12')));
BEGIN
  PERFORM hz_links.eq('join is case-blind', joined ->> 'ok', 'true');
  PERFORM hz_links.put('link12', joined ->> 'link_id');
  PERFORM hz_links.eq('a used code is gone', public.link_join(hz_links.get('code12')) ->> 'error', 'invalid_code');
END $$;
RESET ROLE;
DO $$
DECLARE
  inviter INTEGER;
  code TEXT;
  joined JSONB;
BEGIN
  FOREACH inviter IN ARRAY ARRAY[3, 4] LOOP
    PERFORM hz_links.login(hz_links.uid(1));
    SET LOCAL ROLE authenticated;
    code := public.link_invite('buddy') ->> 'code';
    RESET ROLE;
    PERFORM hz_links.login(hz_links.uid(inviter));
    SET LOCAL ROLE authenticated;
    joined := public.link_join(code);
    RESET ROLE;
    PERFORM hz_links.eq('buddy ' || inviter, joined ->> 'ok', 'true');
    PERFORM hz_links.put('link1' || inviter, joined ->> 'link_id');
  END LOOP;
END $$;
SELECT hz_links.login(hz_links.uid(1));
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM hz_links.eq('a fourth buddy invite', public.link_invite('buddy') ->> 'error', 'link_limit');
END $$;
RESET ROLE;
-- User 5 invites user 1, who already has three.
SELECT hz_links.login(hz_links.uid(5));
SET ROLE authenticated;
SELECT hz_links.put('code51', public.link_invite('buddy') ->> 'code');
RESET ROLE;
SELECT hz_links.login(hz_links.uid(1));
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM hz_links.eq('joining as a fourth buddy', public.link_join(hz_links.get('code51')) ->> 'error', 'link_limit');
END $$;
RESET ROLE;
-- User 2 invites user 1 again: one link per pair.
SELECT hz_links.login(hz_links.uid(2));
SET ROLE authenticated;
SELECT hz_links.put('code21', public.link_invite('buddy') ->> 'code');
RESET ROLE;
SELECT hz_links.login(hz_links.uid(1));
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM hz_links.eq('a second link for the pair', public.link_join(hz_links.get('code21')) ->> 'error', 'link_limit');
END $$;
RESET ROLE;
DO $$ BEGIN
  PERFORM hz_links.eq('active buddy links', (SELECT count(*) FROM public.links WHERE kind = 'buddy' AND ended_at IS NULL), 3::BIGINT);
END $$;

-- Wrong codes stop after 20 in an hour.
SELECT hz_links.login(hz_links.uid(8));
SET ROLE authenticated;
DO $$ BEGIN
  FOR i IN 1..20 LOOP
    PERFORM hz_links.eq('wrong code ' || i, public.link_join('ZZZZZZ') ->> 'error', 'invalid_code');
  END LOOP;
  PERFORM hz_links.eq('the 21st try', public.link_join('ZZZZZZ') ->> 'error', 'too_many_attempts');
END $$;
RESET ROLE;

-- ─── Days kept together (D-52) ──────────────────────────────────────────────
-- The links were made 40 days ago, so earlier dates can be posted.
UPDATE public.links SET created_at = now() - interval '40 days' WHERE a_user = hz_links.uid(1);

-- Ten dates both kept and finalized, from 20 to 11 days ago.
DO $$
DECLARE
  person INTEGER;
BEGIN
  FOREACH person IN ARRAY ARRAY[1, 2] LOOP
    PERFORM hz_links.login(hz_links.uid(person));
    SET LOCAL ROLE authenticated;
    PERFORM hz_links.eq('post ' || person, public.link_post_days(
      (SELECT jsonb_agg(hz_links.row(o, 'kept', true)) FROM generate_series(-20, -11) AS o), 'UTC') ->> 'ok', 'true');
    RESET ROLE;
  END LOOP;
END $$;
SELECT hz_links.login(hz_links.uid(1));
SET ROLE authenticated;
DO $$
DECLARE
  together JSONB := public.link_together(hz_links.get('link12')::UUID);
BEGIN
  PERFORM hz_links.eq('ten days kept together', (together ->> 'days')::INTEGER, 10);
  PERFORM hz_links.eq('through the last date both finalized', together ->> 'through', hz_links.day(-11));
END $$;
RESET ROLE;
-- Day -10: user 1 finalizes it kept; user 2 has posted it open but not final. The figure never falls.
SELECT hz_links.login(hz_links.uid(1));
SET ROLE authenticated;
SELECT public.link_post_days(jsonb_build_array(hz_links.row(-10, 'kept', true)), 'UTC');
RESET ROLE;
SELECT hz_links.login(hz_links.uid(2));
SET ROLE authenticated;
SELECT public.link_post_days(jsonb_build_array(hz_links.row(-10, 'open', false)), 'UTC');
DO $$
DECLARE
  together JSONB := public.link_together(hz_links.get('link12')::UUID);
BEGIN
  PERFORM hz_links.eq('a date not final never lowers it', (together ->> 'days')::INTEGER, 10);
  PERFORM hz_links.eq('through stays at the last final date', together ->> 'through', hz_links.day(-11));
END $$;
-- User 2 settles day -10 inside a pause: the figure holds without adding.
SELECT public.link_post_days(jsonb_build_array(hz_links.row(-10, 'held', true)), 'UTC');
DO $$
DECLARE
  together JSONB := public.link_together(hz_links.get('link12')::UUID);
BEGIN
  PERFORM hz_links.eq('a pause holds the figure', (together ->> 'days')::INTEGER, 10);
  PERFORM hz_links.eq('through moves past the pause', together ->> 'through', hz_links.day(-10));
END $$;
-- Day -9: user 2's day ends unkept. Days -8 and -7 are kept by both. The figure is on hold.
SELECT public.link_post_days(jsonb_build_array(
  hz_links.row(-9, 'open', true), hz_links.row(-8, 'kept', true), hz_links.row(-7, 'kept', true)), 'UTC');
RESET ROLE;
SELECT hz_links.login(hz_links.uid(1));
SET ROLE authenticated;
SELECT public.link_post_days((SELECT jsonb_agg(hz_links.row(o, 'kept', true)) FROM generate_series(-9, -7) AS o), 'UTC');
DO $$
DECLARE
  together JSONB := public.link_together(hz_links.get('link12')::UUID);
BEGIN
  PERFORM hz_links.eq('a miss after 7 or more goes on hold', together ->> 'on_hold', 'true');
  PERFORM hz_links.eq('the held figure', (together ->> 'days')::INTEGER, 10);
END $$;
RESET ROLE;
-- User 2 completes the earn-back: day -9 is rewritten as kept, and the figure returns with every day.
SELECT hz_links.login(hz_links.uid(2));
SET ROLE authenticated;
SELECT public.link_post_days(jsonb_build_array(hz_links.row(-9, 'kept', true)), 'UTC');
DO $$
DECLARE
  together JSONB := public.link_together(hz_links.get('link12')::UUID);
BEGIN
  PERFORM hz_links.eq('the earn-back brings it back', (together ->> 'days')::INTEGER, 13);
  PERFORM hz_links.eq('no longer on hold', together ->> 'on_hold', 'false');
END $$;
RESET ROLE;

-- Link 1-3: 8 days kept, a miss with no earn-back, then 4 kept. After the hold the figure ends and
-- starts again from the days after the miss.
DO $$
DECLARE
  person INTEGER;
BEGIN
  FOREACH person IN ARRAY ARRAY[1, 3] LOOP
    PERFORM hz_links.login(hz_links.uid(person));
    SET LOCAL ROLE authenticated;
    PERFORM public.link_post_days((SELECT jsonb_agg(hz_links.row(o,
      CASE WHEN o = -6 AND person = 3 THEN 'open' ELSE 'kept' END, true)) FROM generate_series(-14, -2) AS o), 'UTC');
    RESET ROLE;
  END LOOP;
END $$;
SELECT hz_links.login(hz_links.uid(3));
SET ROLE authenticated;
DO $$
DECLARE
  together JSONB := public.link_together(hz_links.get('link13')::UUID);
BEGIN
  PERFORM hz_links.eq('without the earn-back it ends', (together ->> 'days')::INTEGER, 4);
  PERFORM hz_links.eq('and is not on hold', together ->> 'on_hold', 'false');
END $$;
RESET ROLE;

-- Link 1-4: 5 days kept, then a miss. Under 7, the figure ends at once.
DO $$
DECLARE
  person INTEGER;
BEGIN
  FOREACH person IN ARRAY ARRAY[1, 4] LOOP
    PERFORM hz_links.login(hz_links.uid(person));
    SET LOCAL ROLE authenticated;
    PERFORM public.link_post_days((SELECT jsonb_agg(hz_links.row(o,
      CASE WHEN o = -1 AND person = 4 THEN 'open' ELSE 'kept' END, true)) FROM generate_series(-6, -1) AS o), 'UTC');
    RESET ROLE;
  END LOOP;
END $$;
SELECT hz_links.login(hz_links.uid(4));
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM hz_links.eq('a short figure ends at a miss', (public.link_together(hz_links.get('link14')::UUID) ->> 'days')::INTEGER, 0);
END $$;
RESET ROLE;

-- ─── What each side sees ────────────────────────────────────────────────────
-- User 2 kept today; user 1 sees it. User 1 hides "Kept today"; user 2 no longer sees user 1's.
SELECT hz_links.login(hz_links.uid(2));
SET ROLE authenticated;
SELECT public.link_post_days(jsonb_build_array(hz_links.row(0, 'kept', false)), 'UTC');
-- A device of user 2's whose copy is behind (a new phone before its restore, a stale web tab) posts
-- today open, day -8 open and not final, and day -7 open and final. None of them lowers a kept date.
SELECT public.link_post_days(jsonb_build_array(
  hz_links.row(0, 'open', false), hz_links.row(-8, 'open', false), hz_links.row(-7, 'open', true)), 'UTC');
RESET ROLE;
DO $$ BEGIN
  PERFORM hz_links.eq('a stale post keeps the final kept dates', (
    SELECT count(*) FROM public.link_days AS d
    WHERE d.link_id = hz_links.get('link12')::UUID AND d.owner = hz_links.uid(2)
      AND d.local_date IN (hz_links.day(-8), hz_links.day(-7)) AND d.state = 'kept' AND d.final), 2::BIGINT);
END $$;
SELECT hz_links.login(hz_links.uid(1));
SET ROLE authenticated;
SELECT public.link_post_days(jsonb_build_array(hz_links.row(0, 'kept', false)), 'UTC');
DO $$
DECLARE
  seen JSONB := hz_links.view_of(hz_links.get('link12'));
BEGIN
  PERFORM hz_links.eq('a stale post keeps the figure', (seen -> 'together' ->> 'days')::INTEGER, 13);
  PERFORM hz_links.eq('a stale post keeps kept today', seen ->> 'other_kept_today', 'true');
  PERFORM hz_links.eq('three links listed', jsonb_array_length(public.link_view() -> 'links'), 3);
  PERFORM hz_links.eq('the buddy kept today', seen ->> 'other_kept_today', 'true');
  PERFORM hz_links.eq('the buddy name', seen ->> 'name', 'Linked 2');
  PERFORM hz_links.eq('no raw states are shown', seen ? 'state' OR seen ? 'days', false);
  PERFORM hz_links.eq('hide kept today', public.link_set_share(hz_links.get('link12')::UUID, false, NULL) ->> 'ok', 'true');
END $$;
RESET ROLE;
SELECT hz_links.login(hz_links.uid(2));
SET ROLE authenticated;
DO $$
DECLARE
  seen JSONB := hz_links.view_of(hz_links.get('link12'));
BEGIN
  PERFORM hz_links.eq('a hidden kept today is null', seen -> 'other_kept_today', 'null'::JSONB);
  PERFORM hz_links.eq('days together still shown', (seen -> 'together' ->> 'days')::INTEGER, 13);
  PERFORM hz_links.eq('hide days together', public.link_set_share(hz_links.get('link12')::UUID, NULL, false) ->> 'ok', 'true');
  PERFORM hz_links.eq('either side hides days together', public.link_together(hz_links.get('link12')::UUID), NULL::JSONB);
END $$;
RESET ROLE;
-- User 6 is on none of these links.
SELECT hz_links.login(hz_links.uid(6));
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM hz_links.eq('an outsider sees no links', jsonb_array_length(public.link_view() -> 'links'), 0);
  PERFORM hz_links.eq('an outsider reads no figure', public.link_together(hz_links.get('link13')::UUID), NULL::JSONB);
  PERFORM hz_links.eq('an outsider changes no switch',
    public.link_set_share(hz_links.get('link13')::UUID, false, false) ->> 'error', 'not_linked');
  PERFORM hz_links.eq('an outsider sends no cheer',
    public.link_send_cheer(hz_links.get('link13')::UUID, 'wave', hz_links.day(0)) ->> 'error', 'not_linked');
  PERFORM hz_links.eq('an outsider ends no link', public.link_leave(hz_links.get('link13')::UUID) ->> 'error', 'not_linked');
  PERFORM hz_links.eq('an outsider posts to no link', (public.link_post_days(
    jsonb_build_array(hz_links.row(0, 'kept', true)), 'UTC') ->> 'written')::INTEGER, 0);
END $$;
RESET ROLE;
DO $$ BEGIN
  PERFORM hz_links.eq('the outsider wrote no row', (SELECT count(*) FROM public.link_days WHERE owner = hz_links.uid(6)), 0::BIGINT);
END $$;

-- ─── Cheers ─────────────────────────────────────────────────────────────────
SELECT hz_links.login(hz_links.uid(3));
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM hz_links.eq('together needs a kept day',
    public.link_send_cheer(hz_links.get('link13')::UUID, 'together', hz_links.day(0)) ->> 'error', 'not_kept');
  PERFORM hz_links.eq('a buddy cannot say heard',
    public.link_send_cheer(hz_links.get('link13')::UUID, 'heard', hz_links.day(0)) ->> 'error', 'not_allowed');
  PERFORM hz_links.eq('a wave', public.link_send_cheer(hz_links.get('link13')::UUID, 'wave', hz_links.day(0)) ->> 'ok', 'true');
  PERFORM hz_links.eq('one a day', public.link_send_cheer(hz_links.get('link13')::UUID, 'cheer', hz_links.day(0)) ->> 'error', 'already_sent');
  PERFORM hz_links.eq('a date far from today',
    public.link_send_cheer(hz_links.get('link13')::UUID, 'cheer', hz_links.day(-5)) ->> 'error', 'bad_request');
END $$;
RESET ROLE;
SELECT hz_links.login(hz_links.uid(1));
SET ROLE authenticated;
DO $$
DECLARE
  seen JSONB := hz_links.view_of(hz_links.get('link13'));
BEGIN
  PERFORM hz_links.eq('the wave arrives', seen -> 'cheers_in' -> 0 ->> 'kind', 'wave');
  PERFORM hz_links.eq('no cheer on a link nobody cheered', jsonb_array_length(hz_links.view_of(hz_links.get('link12')) -> 'cheers_in'), 0);
  PERFORM hz_links.eq('together after keeping today',
    public.link_send_cheer(hz_links.get('link13')::UUID, 'together', hz_links.day(0)) ->> 'ok', 'true');
END $$;
RESET ROLE;
-- GR1-03: the wave is 50 hours old and an earlier plain cheer from the same side 40 hours old. The
-- wave still reaches user 1, who has been away; the plain cheer does not.
UPDATE public.cheers SET created_at = now() - interval '50 hours'
  WHERE link_id = hz_links.get('link13')::UUID AND kind = 'wave';
INSERT INTO public.cheers (link_id, from_side, local_date, kind, created_at)
  SELECT link_id, from_side, hz_links.day(-2), 'cheer', now() - interval '40 hours'
  FROM public.cheers WHERE link_id = hz_links.get('link13')::UUID AND kind = 'wave';
SELECT hz_links.login(hz_links.uid(1));
SET ROLE authenticated;
DO $$
DECLARE
  seen JSONB := hz_links.view_of(hz_links.get('link13'));
BEGIN
  PERFORM hz_links.eq('a wave waits 3 days', seen -> 'cheers_in' -> 0 ->> 'kind', 'wave');
  PERFORM hz_links.eq('a plain cheer waits 36 hours', jsonb_array_length(seen -> 'cheers_in'), 1);
END $$;
RESET ROLE;
UPDATE public.cheers SET created_at = now() - interval '73 hours'
  WHERE link_id = hz_links.get('link13')::UUID AND kind = 'wave';
SELECT hz_links.login(hz_links.uid(1));
SET ROLE authenticated;
DO $$
BEGIN
  PERFORM hz_links.eq('a wave older than 3 days is gone',
    jsonb_array_length(hz_links.view_of(hz_links.get('link13')) -> 'cheers_in'), 0);
END $$;
RESET ROLE;

-- ─── Teacher ────────────────────────────────────────────────────────────────
-- User 2 (learner) links user 7 (teacher). A second teacher is refused.
SELECT hz_links.login(hz_links.uid(2));
SET ROLE authenticated;
SELECT hz_links.put('code_t', public.link_invite('teacher') ->> 'code');
RESET ROLE;
SELECT hz_links.login(hz_links.uid(7));
SET ROLE authenticated;
SELECT hz_links.put('link_t', public.link_join(hz_links.get('code_t')) ->> 'link_id');
RESET ROLE;
SELECT hz_links.login(hz_links.uid(2));
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM hz_links.eq('the teacher link', hz_links.get('link_t') IS NOT NULL, true);
  PERFORM hz_links.eq('a second teacher', public.link_invite('teacher') ->> 'error', 'link_limit');
  PERFORM hz_links.eq('the learner sees a teacher', hz_links.view_of(hz_links.get('link_t')) ->> 'role', 'learner');
  PERFORM hz_links.eq('a learner never cheers the teacher',
    public.link_send_cheer(hz_links.get('link_t')::UUID, 'cheer', hz_links.day(0)) ->> 'error', 'not_allowed');
  -- Today with a listener entry naming the teacher.
  PERFORM public.link_post_days(jsonb_build_array(hz_links.row(0, 'kept', false, true)), 'UTC');
END $$;
RESET ROLE;
SELECT hz_links.login(hz_links.uid(7));
SET ROLE authenticated;
DO $$
DECLARE
  seen JSONB := hz_links.view_of(hz_links.get('link_t'));
BEGIN
  PERFORM hz_links.eq('the teacher role', seen ->> 'role', 'teacher');
  PERFORM hz_links.eq('recited to you today', seen ->> 'recited_today', 'true');
  PERFORM hz_links.eq('kept today', seen ->> 'other_kept_today', 'true');
  PERFORM hz_links.eq('no days together for a teacher', seen -> 'together', 'null'::JSONB);
  PERFORM hz_links.eq('heard you today', public.link_send_cheer(hz_links.get('link_t')::UUID, 'heard', hz_links.day(0)) ->> 'ok', 'true');
  -- The teacher keeps their own day; nothing of it goes on the teacher link.
  PERFORM public.link_post_days(jsonb_build_array(hz_links.row(0, 'kept', false)), 'UTC');
END $$;
RESET ROLE;
DO $$ BEGIN
  PERFORM hz_links.eq('a teacher writes no day row to the teacher link',
    (SELECT count(*) FROM public.link_days WHERE link_id = hz_links.get('link_t')::UUID AND side = 'a'), 0::BIGINT);
END $$;
-- Even with a teacher row in place, the learner never sees whether the teacher kept their day (6.9).
INSERT INTO public.link_days (link_id, side, owner, local_date, state, final, recited, tz, updated_at)
VALUES (hz_links.get('link_t')::UUID, 'a', hz_links.uid(7), hz_links.day(0), 'kept', false, false, 'UTC', now());
SELECT hz_links.login(hz_links.uid(2));
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM hz_links.eq('the learner sees no kept today for the teacher',
    hz_links.view_of(hz_links.get('link_t')) -> 'other_kept_today', 'null'::JSONB);
  PERFORM hz_links.eq('the learner sees the teacher''s cheer',
    hz_links.view_of(hz_links.get('link_t')) -> 'cheers_in' -> 0 ->> 'kind', 'heard');
END $$;
RESET ROLE;
DELETE FROM public.link_days WHERE link_id = hz_links.get('link_t')::UUID AND side = 'a';
DO $$ BEGIN
  PERFORM hz_links.eq('a buddy link never stores recited',
    (SELECT count(*) FROM public.link_days WHERE recited AND link_id <> hz_links.get('link_t')::UUID), 0::BIGINT);
END $$;

-- ─── Child device ───────────────────────────────────────────────────────────
-- User 5 (parent) makes a code; the child device redeems it with a token hash through link-redeem.
SELECT hz_links.login(hz_links.uid(5));
SET ROLE authenticated;
DO $$
DECLARE
  invite JSONB := public.link_invite('child_parent');
BEGIN
  PERFORM hz_links.eq('an 8-character child code', invite ->> 'code' ~ '^[A-HJ-NP-Z2-9]{8}$', true);
  PERFORM hz_links.eq('expires in 15 minutes', (invite ->> 'expires_at')::TIMESTAMPTZ <= now() + interval '15 minutes', true);
  PERFORM hz_links.put('code_c', invite ->> 'code');
  PERFORM hz_links.eq('an account cannot join a child code', public.link_join(invite ->> 'code') ->> 'error', 'invalid_code');
END $$;
RESET ROLE;
SELECT hz_links.login(hz_links.uid(6));
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM hz_links.eq('another account cannot join a child code', public.link_join(hz_links.get('code_c')) ->> 'error', 'invalid_code');
END $$;
RESET ROLE;
SELECT hz_links.put('token', encode(sha256('synthetic child token'::BYTEA), 'hex'));
SELECT hz_links.put('code_c_hash', private.link_code_hash(hz_links.get('code_c')));
SELECT hz_links.login(NULL);
SET ROLE service_role;
DO $$
DECLARE
  redeemed JSONB := public.link_child_redeem(hz_links.get('code_c_hash'), hz_links.get('token'));
BEGIN
  PERFORM hz_links.eq('the child redeems', redeemed ->> 'ok', 'true');
  PERFORM hz_links.put('link_c', redeemed ->> 'link_id');
  PERFORM hz_links.eq('a code works once',
    public.link_child_redeem(hz_links.get('code_c_hash'), encode(sha256('another'::BYTEA), 'hex')) ->> 'error', 'invalid_code');
  PERFORM hz_links.eq('the child posts its days', public.link_child_post(hz_links.get('token'),
    jsonb_build_array(hz_links.row(-1, 'kept', true), hz_links.row(0, 'kept', false)), 'UTC', 12) ->> 'ok', 'true');
  PERFORM hz_links.eq('an unknown token', public.link_child_post(encode(sha256('unknown'::BYTEA), 'hex'),
    jsonb_build_array(hz_links.row(0, 'kept', true)), 'UTC', 3) ->> 'error', 'unknown_device');
  PERFORM hz_links.eq('a bad time zone', public.link_child_post(hz_links.get('token'), '[]'::JSONB, 'Mars/Base', 1) ->> 'error', 'bad_request');
END $$;
RESET ROLE;
-- An expired parent code is refused.
INSERT INTO private.link_invites (code_hash, purpose, creator, expires_at)
VALUES (private.link_code_hash('OLDCODE9'), 'child_parent', hz_links.uid(4), now() - interval '1 minute');
-- service_role has no USAGE on the private schema, so the hash is taken before the role switch.
SELECT hz_links.put('old_code_hash', private.link_code_hash('OLDCODE9'));
SET ROLE service_role;
DO $$ BEGIN
  PERFORM hz_links.eq('an expired code', public.link_child_redeem(hz_links.get('old_code_hash'),
    encode(sha256('late'::BYTEA), 'hex')) ->> 'error', 'invalid_code');
END $$;
RESET ROLE;
DO $$ BEGIN
  PERFORM hz_links.eq('no auth user for a child device', (SELECT count(*)::TEXT FROM auth.users), hz_links.get('auth_users'));
  PERFORM hz_links.eq('no profile for a child device', (SELECT count(*)::TEXT FROM public.profiles), hz_links.get('profiles'));
  PERFORM hz_links.eq('the token wrote no habit day', (SELECT count(*)::TEXT FROM public.habit_days), hz_links.get('habit_days'));
  PERFORM hz_links.eq('the token wrote only its link', (SELECT count(*) FROM public.link_days
    WHERE owner IS NULL AND link_id <> hz_links.get('link_c')::UUID), 0::BIGINT);
  PERFORM hz_links.eq('only the hash is stored', (SELECT child_token_hash FROM public.links WHERE id = hz_links.get('link_c')::UUID),
    hz_links.get('token'));
  PERFORM hz_links.eq('nothing on profiles marks a child', (SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name ~ 'child|minor|age'), 0::BIGINT);
END $$;
-- The parent sees "Kept today" and the streak, and sends a cheer.
SELECT hz_links.login(hz_links.uid(5));
SET ROLE authenticated;
DO $$
DECLARE
  seen JSONB := hz_links.view_of(hz_links.get('link_c'));
BEGIN
  PERFORM hz_links.eq('the parent role', seen ->> 'role', 'parent');
  PERFORM hz_links.eq('the child kept today', seen ->> 'other_kept_today', 'true');
  PERFORM hz_links.eq('the child streak', (seen ->> 'other_streak')::INTEGER, 12);
  PERFORM hz_links.eq('a child has no name', seen -> 'name', 'null'::JSONB);
  PERFORM hz_links.eq('a parent sends only a cheer',
    public.link_send_cheer(hz_links.get('link_c')::UUID, 'wave', hz_links.day(0)) ->> 'error', 'not_allowed');
  PERFORM hz_links.eq('a parent cheer', public.link_send_cheer(hz_links.get('link_c')::UUID, 'cheer', hz_links.day(0)) ->> 'ok', 'true');
  PERFORM hz_links.eq('a parent may link a second child device', public.link_invite('child_parent') ->> 'ok', 'true');
END $$;
RESET ROLE;
-- The child pulls the cheer, makes a teacher code under the parent's lock, and user 7 joins it.
SET ROLE service_role;
DO $$
DECLARE
  pulled JSONB := public.link_child_pull(hz_links.get('token'));
  invite JSONB;
BEGIN
  PERFORM hz_links.eq('one link for the child', jsonb_array_length(pulled -> 'links'), 1);
  PERFORM hz_links.eq('the parent name', pulled -> 'links' -> 0 ->> 'name', 'Linked 5');
  PERFORM hz_links.eq('the cheer reaches the child', pulled -> 'links' -> 0 -> 'cheers_in' -> 0 ->> 'kind', 'cheer');
  invite := public.link_child_teacher_invite(hz_links.get('token'));
  PERFORM hz_links.eq('a child teacher code', invite ->> 'code' ~ '^[A-HJ-NP-Z2-9]{6}$', true);
  PERFORM hz_links.put('code_ct', invite ->> 'code');
  PERFORM hz_links.eq('an unknown device makes no code',
    public.link_child_teacher_invite(encode(sha256('unknown'::BYTEA), 'hex')) ->> 'error', 'unknown_device');
END $$;
RESET ROLE;
SELECT hz_links.login(hz_links.uid(7));
SET ROLE authenticated;
DO $$
DECLARE
  joined JSONB := public.link_join(hz_links.get('code_ct'));
BEGIN
  PERFORM hz_links.eq('the teacher joins the child', joined ->> 'kind', 'teacher');
  PERFORM hz_links.put('link_ct', joined ->> 'link_id');
END $$;
RESET ROLE;
SET ROLE service_role;
DO $$ BEGIN
  PERFORM hz_links.eq('one teacher for the child',
    public.link_child_teacher_invite(hz_links.get('token')) ->> 'error', 'link_limit');
  PERFORM hz_links.eq('the child posts to both links', (public.link_child_post(hz_links.get('token'),
    jsonb_build_array(hz_links.row(0, 'kept', false, true)), 'UTC', 12) ->> 'written')::INTEGER, 2);
END $$;
RESET ROLE;
DO $$ BEGIN
  PERFORM hz_links.eq('recited only on the teacher link',
    (SELECT count(*) FROM public.link_days WHERE recited AND link_id = hz_links.get('link_c')::UUID), 0::BIGINT);
  PERFORM hz_links.eq('the teacher link has no child streak',
    (SELECT b_streak FROM public.links WHERE id = hz_links.get('link_ct')::UUID), NULL::INTEGER);
END $$;

-- ─── Leaving ────────────────────────────────────────────────────────────────
SELECT hz_links.login(hz_links.uid(4));
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM hz_links.eq('either side leaves', public.link_leave(hz_links.get('link14')::UUID) ->> 'ok', 'true');
  PERFORM hz_links.eq('the leaver sees nothing', jsonb_array_length(public.link_view() -> 'links'), 0);
END $$;
RESET ROLE;
SELECT hz_links.login(hz_links.uid(1));
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM hz_links.eq('the other side no longer lists it', hz_links.view_of(hz_links.get('link14')), NULL::JSONB);
  PERFORM hz_links.eq('a buddy slot opens', public.link_invite('buddy') ->> 'ok', 'true');
END $$;
RESET ROLE;
SET ROLE service_role;
DO $$ BEGIN
  PERFORM hz_links.eq('the child leaves its teacher',
    public.link_child_leave(hz_links.get('token'), hz_links.get('link_ct')::UUID) ->> 'ok', 'true');
  PERFORM hz_links.eq('a token cannot end another link',
    public.link_child_leave(hz_links.get('token'), hz_links.get('link12')::UUID) ->> 'error', 'not_linked');
END $$;
RESET ROLE;
DO $$ BEGIN
  PERFORM hz_links.eq('a left link keeps no days or cheers', (SELECT count(*) FROM public.link_days
    WHERE link_id IN (hz_links.get('link14')::UUID, hz_links.get('link_ct')::UUID)) +
    (SELECT count(*) FROM public.cheers WHERE link_id IN (hz_links.get('link14')::UUID, hz_links.get('link_ct')::UUID)), 0::BIGINT);
  PERFORM hz_links.eq('link 1-2 untouched by the token', (SELECT ended_at FROM public.links WHERE id = hz_links.get('link12')::UUID), NULL::TIMESTAMPTZ);
END $$;

-- ─── Cleanup ────────────────────────────────────────────────────────────────
DELETE FROM private.link_invites WHERE creator IN (SELECT hz_links.uid(i) FROM generate_series(1, 8) AS i)
  OR child_token_hash = hz_links.get('token') OR code_hash = private.link_code_hash('OLDCODE9');
DELETE FROM private.link_join_failures WHERE user_id IN (SELECT hz_links.uid(i) FROM generate_series(1, 8) AS i);
DELETE FROM public.links WHERE a_user IN (SELECT hz_links.uid(i) FROM generate_series(1, 8) AS i);
DELETE FROM public.profiles WHERE id IN (SELECT hz_links.uid(i) FROM generate_series(1, 8) AS i);
DELETE FROM auth.users WHERE id IN (SELECT hz_links.uid(i) FROM generate_series(1, 8) AS i);
UPDATE private.feature_flags SET enabled = false WHERE name = 'links_enabled';
DROP SCHEMA hz_links CASCADE;
