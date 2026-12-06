-- WP-21 (engagement spec v4, 6.9, 3.17, D-20, D-51, D-52): one-to-one links between a learner and a
-- buddy, a teacher or a parent. Everything here sits behind the server flag links_enabled, which
-- starts off, because a merge to main applies this file to production. Turning links on is one
-- reviewed statement on the server:
--   UPDATE private.feature_flags SET enabled = true WHERE name = 'links_enabled';
--
-- Roles on a link row:
-- - buddy: a_user invited, b_user joined. Both are accounts.
-- - teacher: a_user is the teacher. The learner is b_user, or a child device holding the link token.
-- - parent: a_user is the parent. The learner is always a child device holding the link token.
-- A child device has no auth identity, so handle_new_user never runs for it and no TO authenticated
-- grant applies to it. It redeems a one-time code at the link-redeem Edge Function and then holds a
-- 32-byte random token. Only the token's SHA-256 is stored (child_token_hash). The child device
-- reaches its links only through the link_child_* functions, which only the service role can run and
-- which touch only the rows of links carrying that hash. Nothing on profiles marks a child:
-- links.kind = 'parent' is the only server fact, and it says nothing about age.
--
-- Clients never read or write the three tables directly. Every read and write goes through the
-- SECURITY DEFINER functions below, which check the caller's side of the link. A linked person sees
-- only "Kept today" (when the other side shares it), "Recited to you today" for a teacher, the days
-- kept together (when both sides share it), a parent's view of the child's streak, and cheers. The
-- raw day states, which would tell a pause from a miss, never leave the server.
--
-- link_days rows are written by each owner's client after its settle pass, because only the client
-- knows its make-up cutoff, pause dates and settled grace (D-52). A row is `final` once its date is
-- settled on that device. The days-kept-together figure counts only dates both sides marked final,
-- so a date that is not final never lowers it. Halaqa's tables were dropped on 2026-11-20 and
-- nothing here reuses them. Safe to run twice.

CREATE SCHEMA IF NOT EXISTS private;

-- ─── Feature flag ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS private.feature_flags (
  name TEXT PRIMARY KEY CHECK (name ~ '^[a-z_]+$'),
  enabled BOOLEAN NOT NULL DEFAULT false
);
REVOKE ALL ON private.feature_flags FROM PUBLIC, anon, authenticated;
INSERT INTO private.feature_flags (name, enabled) VALUES ('links_enabled', false) ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION private.links_on()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE((SELECT f.enabled FROM private.feature_flags AS f WHERE f.name = 'links_enabled'), false);
$$;

-- The apps ask this before showing the link screen. A child device asks it with the anon key.
CREATE OR REPLACE FUNCTION public.links_enabled()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.links_on();
$$;

-- ─── Tables ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  a_user UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  b_user UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('buddy', 'teacher', 'parent')),
  child_token_hash TEXT CHECK (child_token_hash ~ '^[0-9a-f]{64}$'),
  a_share_kept BOOLEAN NOT NULL DEFAULT true,
  b_share_kept BOOLEAN NOT NULL DEFAULT true,
  a_share_together BOOLEAN NOT NULL DEFAULT true,
  b_share_together BOOLEAN NOT NULL DEFAULT true,
  -- The child's streak, posted by the child device for its parent to see (6.9). Null for accounts.
  b_streak INTEGER CHECK (b_streak IS NULL OR b_streak BETWEEN 0 AND 100000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  CONSTRAINT links_one_learner CHECK ((b_user IS NULL) <> (child_token_hash IS NULL)),
  CONSTRAINT links_two_people CHECK (b_user IS NULL OR b_user <> a_user),
  CONSTRAINT links_buddy_accounts CHECK (kind <> 'buddy' OR b_user IS NOT NULL),
  CONSTRAINT links_parent_child CHECK (kind <> 'parent' OR child_token_hash IS NOT NULL),
  CONSTRAINT links_child_streak CHECK (b_streak IS NULL OR child_token_hash IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_links_a_user ON public.links(a_user) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_links_b_user ON public.links(b_user) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_links_child_token ON public.links(child_token_hash) WHERE ended_at IS NULL;

CREATE TABLE IF NOT EXISTS public.link_days (
  link_id UUID NOT NULL REFERENCES public.links(id) ON DELETE CASCADE,
  side TEXT NOT NULL CHECK (side IN ('a', 'b')),
  -- The account that wrote the row, or null for a child device.
  owner UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL CHECK (
    CASE WHEN local_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      THEN to_char(local_date::DATE, 'YYYY-MM-DD') = local_date
      ELSE false
    END
  ),
  -- kept: a wird, grace, excused, rest, made-up or earned-back day. held: inside a pause. open: not kept.
  state TEXT NOT NULL CHECK (state IN ('kept', 'held', 'open')),
  final BOOLEAN NOT NULL DEFAULT false,
  -- A listener entry naming this teacher link (6.9). Only on a teacher link's learner side.
  recited BOOLEAN NOT NULL DEFAULT false,
  tz TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (link_id, side, local_date)
);

CREATE TABLE IF NOT EXISTS public.cheers (
  link_id UUID NOT NULL REFERENCES public.links(id) ON DELETE CASCADE,
  from_side TEXT NOT NULL CHECK (from_side IN ('a', 'b')),
  -- The sender's local date. One cheer a day per side of a link.
  local_date TEXT NOT NULL CHECK (
    CASE WHEN local_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      THEN to_char(local_date::DATE, 'YYYY-MM-DD') = local_date
      ELSE false
    END
  ),
  kind TEXT NOT NULL CHECK (kind IN ('wave', 'together', 'cheer', 'heard')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (link_id, from_side, local_date)
);
CREATE INDEX IF NOT EXISTS idx_cheers_link_created ON public.cheers(link_id, created_at);

-- One-time codes. Only the SHA-256 of a code is stored. A child's teacher invite is made on the child
-- device (under the parent's settings lock) and carries the device's token hash instead of a creator.
CREATE TABLE IF NOT EXISTS private.link_invites (
  code_hash TEXT PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  purpose TEXT NOT NULL CHECK (purpose IN ('buddy', 'teacher', 'child_parent', 'child_teacher')),
  creator UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  child_token_hash TEXT CHECK (child_token_hash ~ '^[0-9a-f]{64}$'),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT link_invites_owner CHECK ((purpose = 'child_teacher') = (creator IS NULL)),
  CONSTRAINT link_invites_child CHECK ((purpose = 'child_teacher') = (child_token_hash IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_link_invites_creator ON private.link_invites(creator);

-- Wrong codes entered by an account, so a 6-character code cannot be guessed by trying many.
CREATE TABLE IF NOT EXISTS private.link_join_failures (
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_link_join_failures_user ON private.link_join_failures(user_id, at);

ALTER TABLE public.links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.link_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cheers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.links, public.link_days, public.cheers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.link_invites, private.link_join_failures FROM PUBLIC, anon, authenticated;

-- ─── Limits ─────────────────────────────────────────────────────────────────
-- 6.9: at most 3 buddies per account, one teacher per learner and one parent per child device. A
-- teacher may have up to 60 learners and a parent up to 10 child devices. One active link per pair.
CREATE OR REPLACE FUNCTION private.links_check_limits()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  lock_key TEXT;
  person UUID;
BEGIN
  -- Serialize links per person and per child device, in a fixed order, so two joins cannot both pass
  -- a count and two crossing joins cannot deadlock.
  FOR lock_key IN
    SELECT k FROM unnest(ARRAY['hafiz-link:' || NEW.a_user::TEXT, 'hafiz-link:' || NEW.b_user::TEXT,
      'hafiz-link:' || NEW.child_token_hash]) AS k
    WHERE k IS NOT NULL ORDER BY k
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(lock_key, 0));
  END LOOP;

  IF NEW.kind = 'buddy' THEN
    FOREACH person IN ARRAY ARRAY[NEW.a_user, NEW.b_user] LOOP
      IF (SELECT count(*) FROM public.links AS l
          WHERE l.kind = 'buddy' AND l.ended_at IS NULL AND person IN (l.a_user, l.b_user)) >= 3 THEN
        RAISE EXCEPTION 'link_limit';
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM public.links AS l
        WHERE l.kind = 'buddy' AND l.ended_at IS NULL
          AND ((l.a_user = NEW.a_user AND l.b_user = NEW.b_user) OR (l.a_user = NEW.b_user AND l.b_user = NEW.a_user))) THEN
      RAISE EXCEPTION 'link_exists';
    END IF;
  ELSIF NEW.kind = 'teacher' THEN
    IF EXISTS (SELECT 1 FROM public.links AS l
        WHERE l.kind = 'teacher' AND l.ended_at IS NULL
          AND (l.b_user = NEW.b_user OR l.child_token_hash = NEW.child_token_hash)) THEN
      RAISE EXCEPTION 'link_limit';
    END IF;
    IF (SELECT count(*) FROM public.links AS l
        WHERE l.kind = 'teacher' AND l.ended_at IS NULL AND l.a_user = NEW.a_user) >= 60 THEN
      RAISE EXCEPTION 'link_limit';
    END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM public.links AS l
        WHERE l.kind = 'parent' AND l.ended_at IS NULL AND l.child_token_hash = NEW.child_token_hash) THEN
      RAISE EXCEPTION 'link_limit';
    END IF;
    IF (SELECT count(*) FROM public.links AS l
        WHERE l.kind = 'parent' AND l.ended_at IS NULL AND l.a_user = NEW.a_user) >= 10 THEN
      RAISE EXCEPTION 'link_limit';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS links_limits ON public.links;
CREATE TRIGGER links_limits BEFORE INSERT ON public.links
  FOR EACH ROW EXECUTE FUNCTION private.links_check_limits();

-- ─── Helpers ────────────────────────────────────────────────────────────────
-- A code from 32 unambiguous characters (no I, O, 0 or 1). Bytes 6 and 8 of a v4 UUID carry fixed
-- version and variant bits, so they are skipped; every other byte is random and 256 is a multiple
-- of 32, so each character is uniform.
CREATE OR REPLACE FUNCTION private.link_code(len INTEGER)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SET search_path = ''
AS $$
DECLARE
  alphabet CONSTANT TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  picks CONSTANT INTEGER[] := ARRAY[0, 1, 2, 3, 4, 5, 7, 9, 10, 11, 12, 13, 14, 15];
  bytes BYTEA := decode(replace(gen_random_uuid()::TEXT, '-', ''), 'hex');
  result TEXT := '';
BEGIN
  IF len < 1 OR len > array_length(picks, 1) THEN
    RAISE EXCEPTION 'link_code length';
  END IF;
  FOR i IN 1..len LOOP
    result := result || substr(alphabet, (get_byte(bytes, picks[i]) % 32) + 1, 1);
  END LOOP;
  RETURN result;
END;
$$;

-- A typed code as stored: letters and digits only, upper case.
CREATE OR REPLACE FUNCTION private.link_code_hash(code TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT encode(sha256(convert_to(upper(regexp_replace(COALESCE(code, ''), '[^A-Za-z0-9]', '', 'g')), 'UTF8')), 'hex');
$$;

-- A real calendar date in YYYY-MM-DD, or null.
CREATE OR REPLACE FUNCTION private.link_date(value TEXT)
RETURNS DATE
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF value IS NULL OR value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR to_char(value::DATE, 'YYYY-MM-DD') <> value THEN
    RETURN NULL;
  END IF;
  RETURN value::DATE;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

-- A time zone the server knows, so later AT TIME ZONE reads cannot fail.
CREATE OR REPLACE FUNCTION private.link_tz_ok(tz TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
BEGIN
  IF tz IS NULL OR length(tz) > 64 THEN RETURN false; END IF;
  PERFORM now() AT TIME ZONE tz;
  RETURN true;
EXCEPTION WHEN others THEN
  RETURN false;
END;
$$;

-- The caller's side of an active link, or null.
CREATE OR REPLACE FUNCTION private.link_side(link UUID, person UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN l.a_user = person THEN 'a' WHEN l.b_user = person THEN 'b' END
  FROM public.links AS l
  WHERE l.id = link AND l.ended_at IS NULL AND person IS NOT NULL;
$$;

-- The side kept its own local today (by the tz of its row), or logged a listener entry for it.
CREATE OR REPLACE FUNCTION private.link_today(link UUID, which TEXT, recited_only BOOLEAN)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.link_days AS d
    WHERE d.link_id = link AND d.side = which
      AND d.local_date = to_char((now() AT TIME ZONE d.tz)::DATE, 'YYYY-MM-DD')
      AND (CASE WHEN recited_only THEN d.recited ELSE d.state = 'kept' END)
  );
$$;

-- D-52: days kept together, through the last date both sides finalized. Walking forward over dates
-- both sides finalized: both kept adds a day; a pause on either side holds without adding; a date
-- either side left unkept ends the figure, except that a figure of 7 or more goes on hold while that
-- date is within 3 days of the last finalized date, so the person's own earn-back (which rewrites the
-- date as kept) brings it back. A date missing from either side restarts the count, so a figure never
-- rests on a date nobody reported. Dates that are not final are never read, so they cannot lower it.
CREATE OR REPLACE FUNCTION private.link_together_of(link UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  a_last TEXT;
  b_last TEXT;
  through DATE;
  previous DATE;
  r RECORD;
  together INTEGER := 0;
  on_hold BOOLEAN := false;
BEGIN
  SELECT max(d.local_date) FILTER (WHERE d.side = 'a'), max(d.local_date) FILTER (WHERE d.side = 'b')
  INTO a_last, b_last
  FROM public.link_days AS d WHERE d.link_id = link AND d.final;
  IF a_last IS NULL OR b_last IS NULL THEN
    RETURN jsonb_build_object('days', 0, 'through', NULL, 'on_hold', false);
  END IF;
  through := least(a_last, b_last)::DATE;
  FOR r IN
    SELECT d.local_date::DATE AS on_date,
      max(d.state) FILTER (WHERE d.side = 'a') AS state_a,
      max(d.state) FILTER (WHERE d.side = 'b') AS state_b
    FROM public.link_days AS d
    WHERE d.link_id = link AND d.final AND d.local_date <= to_char(through, 'YYYY-MM-DD')
    GROUP BY d.local_date
    ORDER BY d.local_date
  LOOP
    IF previous IS NOT NULL AND r.on_date <> previous + 1 THEN
      together := 0;
    END IF;
    previous := r.on_date;
    IF r.state_a IS NULL OR r.state_b IS NULL THEN
      together := 0;
    ELSIF r.state_a = 'held' OR r.state_b = 'held' THEN
      NULL;
    ELSIF r.state_a = 'kept' AND r.state_b = 'kept' THEN
      together := together + 1;
    ELSIF together >= 7 AND r.on_date >= through - 3 THEN
      on_hold := true;
      EXIT;
    ELSE
      together := 0;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('days', together, 'through', to_char(through, 'YYYY-MM-DD'), 'on_hold', on_hold);
END;
$$;

-- The day rows a client posts: at most 62, each a real date with a known state.
CREATE OR REPLACE FUNCTION private.link_days_ok(day_rows JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  item JSONB;
BEGIN
  IF day_rows IS NULL OR jsonb_typeof(day_rows) <> 'array' OR jsonb_array_length(day_rows) > 62 THEN
    RETURN false;
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(day_rows) LOOP
    IF jsonb_typeof(item) <> 'object'
      OR private.link_date(item ->> 'local_date') IS NULL
      OR COALESCE(item ->> 'state', '') NOT IN ('kept', 'held', 'open')
      OR jsonb_typeof(COALESCE(item -> 'final', 'false'::JSONB)) <> 'boolean'
      OR jsonb_typeof(COALESCE(item -> 'recited', 'false'::JSONB)) <> 'boolean' THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;

-- Writes one side's rows for one link: dates from the day the link was made (in the poster's time
-- zone) to the poster's today, at most 62 days back. A final row stays final and a recited mark
-- stays set. The state only rises (open, then held, then kept), so an earn-back or a later excuse
-- raises a date, while a post from a device whose copy is behind (a new phone before its restore, a
-- stale web tab, a second device that has not synced yesterday) never lowers a date or today's
-- "Kept today" (D-52: a date that is not final never lowers the figure).
CREATE OR REPLACE FUNCTION private.link_write_days(link public.links, which TEXT, writer UUID, day_rows JSONB, tz TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  today DATE := (now() AT TIME ZONE tz)::DATE;
  since DATE := greatest((link.created_at AT TIME ZONE tz)::DATE, today - 62);
  written INTEGER;
BEGIN
  INSERT INTO public.link_days AS d (link_id, side, owner, local_date, state, final, recited, tz, updated_at)
  SELECT link.id, which, writer, r.local_date, r.state, COALESCE(r.final, false),
    COALESCE(r.recited, false) AND link.kind = 'teacher' AND which = 'b', tz, now()
  FROM jsonb_to_recordset(day_rows) AS r(local_date TEXT, state TEXT, final BOOLEAN, recited BOOLEAN)
  WHERE r.local_date::DATE BETWEEN since AND today
  ON CONFLICT (link_id, side, local_date) DO UPDATE SET
    state = CASE
      WHEN array_position(ARRAY['open', 'held', 'kept'], EXCLUDED.state) > array_position(ARRAY['open', 'held', 'kept'], d.state)
      THEN EXCLUDED.state ELSE d.state END,
    final = d.final OR EXCLUDED.final,
    recited = d.recited OR EXCLUDED.recited,
    tz = EXCLUDED.tz,
    updated_at = EXCLUDED.updated_at;
  GET DIAGNOSTICS written = ROW_COUNT;
  RETURN written;
END;
$$;

-- What one side of a link may know about it (6.9).
CREATE OR REPLACE FUNCTION private.link_view_of(link public.links, which TEXT)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', link.id,
    'kind', link.kind,
    'role', CASE
      WHEN link.kind = 'buddy' THEN 'buddy'
      WHEN link.kind = 'teacher' AND which = 'a' THEN 'teacher'
      WHEN link.kind = 'teacher' THEN 'learner'
      ELSE 'parent' END,
    'name', CASE WHEN which = 'a'
      THEN CASE WHEN link.b_user IS NULL THEN NULL ELSE private.member_name(link.b_user) END
      ELSE private.member_name(link.a_user) END,
    'child', link.b_user IS NULL,
    -- A buddy sees the other buddy's; a teacher or parent (side a) sees the learner's or child's. The
    -- learner side never learns whether its teacher or parent kept their own day (6.9).
    'other_kept_today', CASE
      WHEN (link.kind = 'buddy' OR which = 'a')
        AND (CASE WHEN which = 'a' THEN link.b_share_kept ELSE link.a_share_kept END)
      THEN private.link_today(link.id, CASE WHEN which = 'a' THEN 'b' ELSE 'a' END, false) END,
    'recited_today', CASE WHEN link.kind = 'teacher' AND which = 'a' THEN private.link_today(link.id, 'b', true) END,
    'together', CASE WHEN link.kind = 'buddy' AND link.a_share_together AND link.b_share_together
      THEN private.link_together_of(link.id) END,
    'other_streak', CASE WHEN link.kind = 'parent' AND which = 'a' THEN link.b_streak END,
    'share_kept', CASE WHEN which = 'a' THEN link.a_share_kept ELSE link.b_share_kept END,
    'share_together', CASE WHEN which = 'a' THEN link.a_share_together ELSE link.b_share_together END,
    'cheers_in', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('kind', c.kind, 'local_date', c.local_date, 'at', c.created_at) ORDER BY c.created_at)
      FROM public.cheers AS c
      -- A wave waits 3 days, so it can reach someone who has been away (GR1-03); other cheers 36 hours.
      WHERE c.link_id = link.id AND c.from_side <> which
        AND (c.created_at > now() - interval '36 hours' OR (c.kind = 'wave' AND c.created_at > now() - interval '3 days'))), '[]'::JSONB),
    'cheers_sent', COALESCE((
      SELECT jsonb_agg(c.local_date ORDER BY c.local_date)
      FROM public.cheers AS c
      WHERE c.link_id = link.id AND c.from_side = which AND c.created_at > now() - interval '3 days'), '[]'::JSONB),
    'created_at', link.created_at
  );
$$;

-- Ends a link and removes its day rows and cheers, which nothing reads after it ends. A child's
-- teacher invite still waiting dies with the child device's last link.
CREATE OR REPLACE FUNCTION private.link_end(link public.links)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  UPDATE public.links SET ended_at = now() WHERE id = link.id AND ended_at IS NULL;
  DELETE FROM public.link_days WHERE link_id = link.id;
  DELETE FROM public.cheers WHERE link_id = link.id;
  IF link.child_token_hash IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.links AS l WHERE l.child_token_hash = link.child_token_hash AND l.ended_at IS NULL) THEN
    DELETE FROM private.link_invites WHERE child_token_hash = link.child_token_hash;
  END IF;
END;
$$;

-- A new invite code, retried on the rare collision with a code still waiting.
CREATE OR REPLACE FUNCTION private.link_new_invite(want TEXT, creator UUID, child_hash TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  code TEXT;
  expires TIMESTAMPTZ := now() + CASE WHEN want = 'child_parent' THEN interval '15 minutes' ELSE interval '48 hours' END;
BEGIN
  DELETE FROM private.link_invites WHERE expires_at < now();
  FOR attempt IN 1..5 LOOP
    code := private.link_code(CASE WHEN want = 'child_parent' THEN 8 ELSE 6 END);
    BEGIN
      INSERT INTO private.link_invites (code_hash, purpose, creator, child_token_hash, expires_at)
      VALUES (private.link_code_hash(code), want, creator, child_hash, expires);
      RETURN jsonb_build_object('ok', true, 'code', code, 'expires_at', expires);
    EXCEPTION WHEN unique_violation THEN
      NULL;
    END;
  END LOOP;
  RETURN jsonb_build_object('ok', false, 'error', 'busy');
END;
$$;

-- ─── Account RPCs ───────────────────────────────────────────────────────────
-- Invite a buddy, link a teacher (the inviter is the learner), or link a child's device (the inviter
-- is the parent; the code is entered on the child device within 15 minutes). One waiting code per
-- purpose: a new one replaces the last.
CREATE OR REPLACE FUNCTION public.link_invite(want TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  me UUID := auth.uid();
BEGIN
  IF me IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'signed_out'); END IF;
  IF NOT private.links_on() THEN RETURN jsonb_build_object('ok', false, 'error', 'disabled'); END IF;
  IF want IS NULL OR want NOT IN ('buddy', 'teacher', 'child_parent') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  IF want = 'buddy' AND (SELECT count(*) FROM public.links AS l
      WHERE l.kind = 'buddy' AND l.ended_at IS NULL AND me IN (l.a_user, l.b_user)) >= 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'link_limit');
  END IF;
  IF want = 'teacher' AND EXISTS (SELECT 1 FROM public.links AS l
      WHERE l.kind = 'teacher' AND l.ended_at IS NULL AND l.b_user = me) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'link_limit');
  END IF;
  DELETE FROM private.link_invites AS i WHERE i.creator = me AND i.purpose = want;
  RETURN private.link_new_invite(want, me, NULL);
END;
$$;

-- Join with a buddy, teacher or child's-teacher code. A child's parent code works only on the child
-- device (link-redeem). Twenty wrong codes in an hour stop further tries for that hour.
CREATE OR REPLACE FUNCTION public.link_join(code_text TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  me UUID := auth.uid();
  invite private.link_invites;
  made UUID;
BEGIN
  IF me IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'signed_out'); END IF;
  IF NOT private.links_on() THEN RETURN jsonb_build_object('ok', false, 'error', 'disabled'); END IF;
  IF (SELECT count(*) FROM private.link_join_failures AS f WHERE f.user_id = me AND f.at > now() - interval '1 hour') >= 20 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_attempts');
  END IF;
  SELECT * INTO invite FROM private.link_invites AS i
  WHERE i.code_hash = private.link_code_hash(code_text) AND i.expires_at > now() AND i.purpose <> 'child_parent'
  FOR UPDATE;
  IF NOT FOUND THEN
    DELETE FROM private.link_join_failures WHERE at < now() - interval '1 day';
    INSERT INTO private.link_join_failures (user_id) VALUES (me);
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_code');
  END IF;
  IF invite.creator = me THEN RETURN jsonb_build_object('ok', false, 'error', 'own_code'); END IF;
  IF invite.purpose = 'child_teacher' AND NOT EXISTS (SELECT 1 FROM public.links AS l
      WHERE l.child_token_hash = invite.child_token_hash AND l.ended_at IS NULL) THEN
    DELETE FROM private.link_invites WHERE code_hash = invite.code_hash;
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_code');
  END IF;
  BEGIN
    INSERT INTO public.links (a_user, b_user, kind, child_token_hash)
    VALUES (
      CASE WHEN invite.purpose = 'buddy' THEN invite.creator ELSE me END,
      CASE WHEN invite.purpose = 'buddy' THEN me WHEN invite.purpose = 'teacher' THEN invite.creator END,
      CASE WHEN invite.purpose = 'buddy' THEN 'buddy' ELSE 'teacher' END,
      invite.child_token_hash)
    RETURNING id INTO made;
  EXCEPTION WHEN raise_exception OR check_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', CASE WHEN SQLERRM = 'link_exists' THEN 'link_exists' ELSE 'link_limit' END);
  END;
  DELETE FROM private.link_invites WHERE code_hash = invite.code_hash;
  RETURN jsonb_build_object('ok', true, 'link_id', made,
    'kind', CASE WHEN invite.purpose = 'buddy' THEN 'buddy' ELSE 'teacher' END);
END;
$$;

-- The caller's active links, as each side may see them.
CREATE OR REPLACE FUNCTION public.link_view()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  me UUID := auth.uid();
BEGIN
  IF me IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'signed_out'); END IF;
  IF NOT private.links_on() THEN RETURN jsonb_build_object('ok', false, 'error', 'disabled'); END IF;
  RETURN jsonb_build_object('ok', true, 'links', COALESCE((
    SELECT jsonb_agg(private.link_view_of(l, CASE WHEN l.a_user = me THEN 'a' ELSE 'b' END) ORDER BY l.created_at)
    FROM public.links AS l
    WHERE l.ended_at IS NULL AND me IN (l.a_user, l.b_user)), '[]'::JSONB));
END;
$$;

-- The caller's settled days, written to every active link the caller is on (D-52). A teacher's or
-- parent's own days are not written to that link, since nothing on it may read them (6.9).
CREATE OR REPLACE FUNCTION public.link_post_days(day_rows JSONB, tz TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  me UUID := auth.uid();
  link public.links;
  written INTEGER := 0;
BEGIN
  IF me IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'signed_out'); END IF;
  IF NOT private.links_on() THEN RETURN jsonb_build_object('ok', false, 'error', 'disabled'); END IF;
  IF NOT private.link_tz_ok(tz) OR NOT private.link_days_ok(day_rows) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  FOR link IN SELECT * FROM public.links AS l
      WHERE l.ended_at IS NULL AND (l.b_user = me OR (l.a_user = me AND l.kind = 'buddy')) LOOP
    written := written + private.link_write_days(link, CASE WHEN link.a_user = me THEN 'a' ELSE 'b' END, me, day_rows, tz);
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'written', written);
END;
$$;

-- The caller's own switches on one link: share "Kept today", show days kept together. Null keeps one.
CREATE OR REPLACE FUNCTION public.link_set_share(target_link UUID, share_kept BOOLEAN, share_together BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  me UUID := auth.uid();
  which TEXT;
BEGIN
  IF me IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'signed_out'); END IF;
  IF NOT private.links_on() THEN RETURN jsonb_build_object('ok', false, 'error', 'disabled'); END IF;
  which := private.link_side(target_link, me);
  IF which IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'not_linked'); END IF;
  IF which = 'a' THEN
    UPDATE public.links SET a_share_kept = COALESCE(share_kept, a_share_kept),
      a_share_together = COALESCE(share_together, a_share_together) WHERE id = target_link;
  ELSE
    UPDATE public.links SET b_share_kept = COALESCE(share_kept, b_share_kept),
      b_share_together = COALESCE(share_together, b_share_together) WHERE id = target_link;
  END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- One preset cheer a day per side of a link (8.2.17). Buddies send a wave, "Done for today. Rooting for you."
-- (only once the sender's own day is kept) or a cheer. A teacher sends a cheer or "Heard you today";
-- a parent sends a cheer. A learner never sends to a teacher or parent, so nothing but a parent or
-- teacher reaches a child.
CREATE OR REPLACE FUNCTION public.link_send_cheer(target_link UUID, cheer_kind TEXT, cheer_date TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  me UUID := auth.uid();
  which TEXT;
  link public.links;
  cheer_day DATE := private.link_date(cheer_date);
  utc_today DATE := (now() AT TIME ZONE 'UTC')::DATE;
BEGIN
  IF me IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'signed_out'); END IF;
  IF NOT private.links_on() THEN RETURN jsonb_build_object('ok', false, 'error', 'disabled'); END IF;
  which := private.link_side(target_link, me);
  IF which IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'not_linked'); END IF;
  SELECT * INTO link FROM public.links WHERE id = target_link;
  -- A local date is at most a day from UTC's.
  IF cheer_day IS NULL OR cheer_day < utc_today - 1 OR cheer_day > utc_today + 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  IF NOT (
    (link.kind = 'buddy' AND cheer_kind IN ('wave', 'together', 'cheer'))
    OR (link.kind = 'teacher' AND which = 'a' AND cheer_kind IN ('cheer', 'heard'))
    OR (link.kind = 'parent' AND which = 'a' AND cheer_kind = 'cheer')
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
  END IF;
  IF cheer_kind = 'together' AND NOT EXISTS (SELECT 1 FROM public.link_days AS d
      WHERE d.link_id = target_link AND d.side = which AND d.local_date = cheer_date AND d.state = 'kept') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_kept');
  END IF;
  -- Nothing reads a cheer after 36 hours, or a wave after 3 days.
  DELETE FROM public.cheers WHERE link_id = target_link AND created_at < now() - interval '7 days';
  INSERT INTO public.cheers (link_id, from_side, local_date, kind)
  VALUES (target_link, which, cheer_date, cheer_kind)
  ON CONFLICT (link_id, from_side, local_date) DO NOTHING;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'already_sent'); END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- Either side may leave. The other side's next pull no longer lists the link.
CREATE OR REPLACE FUNCTION public.link_leave(target_link UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  me UUID := auth.uid();
  link public.links;
BEGIN
  IF me IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'signed_out'); END IF;
  IF NOT private.links_on() THEN RETURN jsonb_build_object('ok', false, 'error', 'disabled'); END IF;
  IF private.link_side(target_link, me) IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'not_linked'); END IF;
  SELECT * INTO link FROM public.links WHERE id = target_link FOR UPDATE;
  PERFORM private.link_end(link);
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- D-52 for one buddy link the caller is on: {days, through, on_hold}, or null when either side hides it.
CREATE OR REPLACE FUNCTION public.link_together(target_link UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  link public.links;
BEGIN
  IF NOT private.links_on() OR private.link_side(target_link, auth.uid()) IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO link FROM public.links WHERE id = target_link;
  IF link.kind <> 'buddy' OR NOT (link.a_share_together AND link.b_share_together) THEN RETURN NULL; END IF;
  RETURN private.link_together_of(target_link);
END;
$$;

-- ─── Child device RPCs (service role only, called by the Edge Functions) ────
-- link-redeem: a parent's 8-character code and the device's token hash make the parent link. A
-- device that already holds a token sends that token's hash, so all its links share one token.
CREATE OR REPLACE FUNCTION public.link_child_redeem(code_hash TEXT, token_hash TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  invite private.link_invites;
  made UUID;
BEGIN
  IF NOT private.links_on() THEN RETURN jsonb_build_object('ok', false, 'error', 'disabled'); END IF;
  IF code_hash IS NULL OR code_hash !~ '^[0-9a-f]{64}$' OR token_hash IS NULL OR token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  SELECT * INTO invite FROM private.link_invites AS i
  WHERE i.code_hash = link_child_redeem.code_hash AND i.purpose = 'child_parent' AND i.expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'invalid_code'); END IF;
  BEGIN
    INSERT INTO public.links (a_user, kind, child_token_hash)
    VALUES (invite.creator, 'parent', link_child_redeem.token_hash)
    RETURNING id INTO made;
  EXCEPTION WHEN raise_exception OR check_violation THEN
    RETURN jsonb_build_object('ok', false, 'error', 'link_limit');
  END;
  DELETE FROM private.link_invites AS i WHERE i.code_hash = invite.code_hash;
  RETURN jsonb_build_object('ok', true, 'link_id', made);
END;
$$;

-- link-days: the child device's settled days and streak, written to each of its links.
CREATE OR REPLACE FUNCTION public.link_child_post(token_hash TEXT, day_rows JSONB, tz TEXT, streak INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  link public.links;
  found_link BOOLEAN := false;
  written INTEGER := 0;
BEGIN
  IF NOT private.links_on() THEN RETURN jsonb_build_object('ok', false, 'error', 'disabled'); END IF;
  IF token_hash IS NULL OR token_hash !~ '^[0-9a-f]{64}$' OR NOT private.link_tz_ok(tz)
    OR NOT private.link_days_ok(day_rows) OR (streak IS NOT NULL AND (streak < 0 OR streak > 100000)) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  FOR link IN SELECT * FROM public.links AS l
      WHERE l.child_token_hash = link_child_post.token_hash AND l.ended_at IS NULL LOOP
    found_link := true;
    written := written + private.link_write_days(link, 'b', NULL, day_rows, tz);
    IF link.kind = 'parent' THEN
      UPDATE public.links SET b_streak = streak WHERE id = link.id;
    END IF;
  END LOOP;
  IF NOT found_link THEN RETURN jsonb_build_object('ok', false, 'error', 'unknown_device'); END IF;
  RETURN jsonb_build_object('ok', true, 'written', written);
END;
$$;

-- link-days: the child device's links (the adult's name and kind) and the cheers sent to it.
CREATE OR REPLACE FUNCTION public.link_child_pull(token_hash TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  result JSONB;
BEGIN
  IF NOT private.links_on() THEN RETURN jsonb_build_object('ok', false, 'error', 'disabled'); END IF;
  IF token_hash IS NULL OR token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  SELECT jsonb_agg(jsonb_build_object(
      'id', l.id,
      'kind', l.kind,
      'role', CASE WHEN l.kind = 'teacher' THEN 'learner' ELSE 'child' END,
      'name', private.member_name(l.a_user),
      'cheers_in', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('kind', c.kind, 'local_date', c.local_date, 'at', c.created_at) ORDER BY c.created_at)
        FROM public.cheers AS c
        WHERE c.link_id = l.id AND c.from_side = 'a' AND c.created_at > now() - interval '36 hours'), '[]'::JSONB),
      'created_at', l.created_at) ORDER BY l.created_at)
  INTO result
  FROM public.links AS l
  WHERE l.child_token_hash = link_child_pull.token_hash AND l.ended_at IS NULL;
  IF result IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'unknown_device'); END IF;
  RETURN jsonb_build_object('ok', true, 'links', result);
END;
$$;

-- link-days: a code for the child's teacher, made on the child device under the settings lock. The
-- teacher enters it with "Join with a code" within 48 hours.
CREATE OR REPLACE FUNCTION public.link_child_teacher_invite(token_hash TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT private.links_on() THEN RETURN jsonb_build_object('ok', false, 'error', 'disabled'); END IF;
  IF token_hash IS NULL OR token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.links AS l
      WHERE l.child_token_hash = link_child_teacher_invite.token_hash AND l.ended_at IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unknown_device');
  END IF;
  IF EXISTS (SELECT 1 FROM public.links AS l
      WHERE l.child_token_hash = link_child_teacher_invite.token_hash AND l.kind = 'teacher' AND l.ended_at IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'link_limit');
  END IF;
  DELETE FROM private.link_invites AS i WHERE i.child_token_hash = link_child_teacher_invite.token_hash;
  RETURN private.link_new_invite('child_teacher', NULL, token_hash);
END;
$$;

-- link-days: the child device leaves one of its links (under the settings lock).
CREATE OR REPLACE FUNCTION public.link_child_leave(token_hash TEXT, target_link UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  link public.links;
BEGIN
  IF NOT private.links_on() THEN RETURN jsonb_build_object('ok', false, 'error', 'disabled'); END IF;
  SELECT * INTO link FROM public.links AS l
  WHERE l.id = target_link AND l.child_token_hash = link_child_leave.token_hash AND l.ended_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'not_linked'); END IF;
  PERFORM private.link_end(link);
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- ─── Grants ─────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION
  private.links_on(),
  private.links_check_limits(),
  private.link_code(INTEGER),
  private.link_code_hash(TEXT),
  private.link_date(TEXT),
  private.link_tz_ok(TEXT),
  private.link_side(UUID, UUID),
  private.link_today(UUID, TEXT, BOOLEAN),
  private.link_together_of(UUID),
  private.link_days_ok(JSONB),
  private.link_write_days(public.links, TEXT, UUID, JSONB, TEXT),
  private.link_view_of(public.links, TEXT),
  private.link_end(public.links),
  private.link_new_invite(TEXT, UUID, TEXT)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  public.links_enabled(),
  public.link_invite(TEXT),
  public.link_join(TEXT),
  public.link_view(),
  public.link_post_days(JSONB, TEXT),
  public.link_set_share(UUID, BOOLEAN, BOOLEAN),
  public.link_send_cheer(UUID, TEXT, TEXT),
  public.link_leave(UUID),
  public.link_together(UUID),
  public.link_child_redeem(TEXT, TEXT),
  public.link_child_post(TEXT, JSONB, TEXT, INTEGER),
  public.link_child_pull(TEXT),
  public.link_child_teacher_invite(TEXT),
  public.link_child_leave(TEXT, UUID)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.links_enabled() TO anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.link_invite(TEXT),
  public.link_join(TEXT),
  public.link_view(),
  public.link_post_days(JSONB, TEXT),
  public.link_set_share(UUID, BOOLEAN, BOOLEAN),
  public.link_send_cheer(UUID, TEXT, TEXT),
  public.link_leave(UUID),
  public.link_together(UUID)
TO authenticated;

GRANT EXECUTE ON FUNCTION
  public.link_child_redeem(TEXT, TEXT),
  public.link_child_post(TEXT, JSONB, TEXT, INTEGER),
  public.link_child_pull(TEXT),
  public.link_child_teacher_invite(TEXT),
  public.link_child_leave(TEXT, UUID)
TO service_role;
