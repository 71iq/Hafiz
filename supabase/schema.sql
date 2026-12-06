-- ============================================================
-- Hafiz — Supabase Schema (Phase 6: Authentication & Sync)
-- Run this SQL in your Supabase project's SQL Editor
-- ============================================================

-- ─── Profiles ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username TEXT UNIQUE NOT NULL CHECK (length(username) BETWEEN 3 AND 20),
  display_name TEXT,
  avatar_url TEXT,
  bio TEXT CHECK (bio IS NULL OR char_length(bio) <= 280),
  country TEXT CHECK (country IS NULL OR char_length(country) <= 80),
  created_at TIMESTAMPTZ DEFAULT now()
);

-- ─── Study Cards (synced from local SQLite) ──────────────────
CREATE TABLE IF NOT EXISTS study_cards (
  id TEXT NOT NULL,
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  deck_id TEXT NOT NULL,
  due TIMESTAMPTZ NOT NULL,
  stability REAL NOT NULL,
  difficulty REAL NOT NULL,
  elapsed_days INTEGER NOT NULL,
  scheduled_days INTEGER NOT NULL,
  learning_steps INTEGER NOT NULL,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  state INTEGER NOT NULL DEFAULT 0,
  last_review TIMESTAMPTZ,
  suspended_at TIMESTAMPTZ,
  buried_until TIMESTAMPTZ,
  marked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Cached hifz tier (TIER-01), recomputable from history.
  tier TEXT CHECK (tier IN ('sabaq', 'sabqi', 'manzil', 'manzil.needs_work', 'manzil.unverified')),
  tier_changed_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, id)
);

-- ─── Study Log (synced from local SQLite) ────────────────────
CREATE TABLE IF NOT EXISTS study_log (
  id BIGSERIAL,
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL,
  rating INTEGER NOT NULL,
  state INTEGER NOT NULL,
  due TIMESTAMPTZ NOT NULL,
  stability REAL NOT NULL,
  difficulty REAL NOT NULL,
  elapsed_days INTEGER NOT NULL,
  scheduled_days INTEGER NOT NULL,
  reviewed_at TIMESTAMPTZ NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  session_id TEXT,
  duration_ms INTEGER CHECK (duration_ms >= 0),
  support_level SMALLINT CHECK (support_level BETWEEN 0 AND 4),
  proposed_rating SMALLINT CHECK (proposed_rating BETWEEN 0 AND 4),
  grader TEXT CHECK (grader IN ('self', 'teacher', 'salah', 'asr')),
  -- Nullable: older clients omit it.
  local_date TEXT CHECK (local_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  tz TEXT,
  error_count INTEGER NOT NULL DEFAULT 0 CHECK (error_count >= 0),
  -- STR-08: the missed day a review was graded toward while it could still be made up. The
  -- attribution travels with the review, so every device credits it to the same day.
  makeup_for TEXT CHECK (makeup_for ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  PRIMARY KEY (user_id, id)
);

-- ─── Bookmarks (synced from local SQLite) ────────────────────
CREATE TABLE IF NOT EXISTS bookmarks (
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  surah INTEGER NOT NULL,
  ayah INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  qf_bookmark_id TEXT,
  qf_synced_at TIMESTAMPTZ,
  qf_sync_error TEXT,
  qf_is_in_default_collection BOOLEAN NOT NULL DEFAULT false,
  qf_collections_count INTEGER NOT NULL DEFAULT 0,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, surah, ayah)
);

-- ─── Highlights (synced from local SQLite) ───────────────────
CREATE TABLE IF NOT EXISTS highlights (
  id BIGSERIAL,
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  sync_id TEXT,
  surah INTEGER NOT NULL,
  ayah INTEGER NOT NULL,
  word_start INTEGER,
  word_end INTEGER,
  color TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);

-- ─── User Settings (synced account-level settings) ──────────
CREATE TABLE IF NOT EXISTS user_settings (
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

-- ─── User Word Meanings (custom vocabulary meaning overrides) ─
CREATE TABLE IF NOT EXISTS user_word_meanings (
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  surah INTEGER NOT NULL,
  ayah INTEGER NOT NULL,
  word_pos INTEGER NOT NULL,
  word TEXT,
  meaning TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, surah, ayah, word_pos)
);

-- ============================================================
-- Row Level Security (RLS) Policies
-- ============================================================

-- Enable RLS on all tables
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE study_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE study_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookmarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE highlights ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_word_meanings ENABLE ROW LEVEL SECURITY;

-- ─── Profiles: identity is publicly readable (reflection feed authors), writable only by the owner.
-- Board and visibility choices live in the owner-only profile_privacy table.
CREATE POLICY "Profiles are publicly readable"
  ON profiles FOR SELECT
  USING (true);

CREATE POLICY "Users can update own profile"
  ON profiles FOR UPDATE
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

CREATE POLICY "Users can insert own profile"
  ON profiles FOR INSERT
  WITH CHECK (auth.uid() = id);

-- ─── Study Cards: owner only
CREATE POLICY "Users can read own study cards"
  ON study_cards FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Users can manage own study cards"
  ON study_cards FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- ─── Study Log: owner only
CREATE POLICY "Users can read own study log"
  ON study_log FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Users can manage own study log"
  ON study_log FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- ─── Bookmarks: owner only
CREATE POLICY "Users can read own bookmarks"
  ON bookmarks FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Users can manage own bookmarks"
  ON bookmarks FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- ─── Highlights: owner only
CREATE POLICY "Users can read own highlights"
  ON highlights FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Users can manage own highlights"
  ON highlights FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- ─── User Settings: owner only
CREATE POLICY "Users can read own user settings"
  ON user_settings FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Users can insert own user settings"
  ON user_settings FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update own user settings"
  ON user_settings FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete own user settings"
  ON user_settings FOR DELETE
  USING (auth.uid() = user_id);

-- ─── User Word Meanings: owner only
CREATE POLICY "Users can read own user word meanings"
  ON user_word_meanings FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Users can insert own user word meanings"
  ON user_word_meanings FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update own user word meanings"
  ON user_word_meanings FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete own user word meanings"
  ON user_word_meanings FOR DELETE
  USING (auth.uid() = user_id);

-- ─── Reflections (Community Feature) ────────────────────────
CREATE TABLE IF NOT EXISTS reflections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  surah INTEGER NOT NULL,
  ayah_start INTEGER NOT NULL,
  ayah_end INTEGER NOT NULL,
  juz_start INTEGER NOT NULL,
  juz_end INTEGER NOT NULL,
  content TEXT NOT NULL CHECK (length(content) BETWEEN 10 AND 5000),
  likes_count INTEGER DEFAULT 0,
  comments_count INTEGER DEFAULT 0,
  status TEXT DEFAULT 'active' CHECK (status IN ('active', 'hidden', 'deleted')),
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT reflections_juz_range_check CHECK (
    juz_start BETWEEN 1 AND 30
    AND juz_end BETWEEN 1 AND 30
    AND juz_start <= juz_end
  )
);

-- ─── Reflection Likes ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS reflection_likes (
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  reflection_id UUID REFERENCES reflections(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (user_id, reflection_id)
);

-- ─── Reflection Comments ───────────────────────────────────
CREATE TABLE IF NOT EXISTS reflection_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reflection_id UUID REFERENCES reflections(id) ON DELETE CASCADE,
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 2000),
  likes_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- ─── Reflection Comment Likes ──────────────────────────────
CREATE TABLE IF NOT EXISTS reflection_comment_likes (
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  comment_id UUID REFERENCES reflection_comments(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (user_id, comment_id)
);

-- ─── Reports (moderation queue) ────────────────────────────
CREATE TABLE IF NOT EXISTS reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  reflection_id UUID REFERENCES reflections(id) ON DELETE CASCADE,
  reason TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Enable RLS on reflection tables
ALTER TABLE reflections ENABLE ROW LEVEL SECURITY;
ALTER TABLE reflection_likes ENABLE ROW LEVEL SECURITY;
ALTER TABLE reflection_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE reflection_comment_likes ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON reflection_comment_likes TO anon, authenticated;

-- ─── Reflections, likes and comments: active reflections are publicly readable, and a like or
-- comment follows its parent under the parent's own policy, so one on a hidden reflection or comment
-- is hidden with it. They are created or deleted only through the reflection write RPCs defined with
-- profile privacy below. No client updates them.
CREATE POLICY "Active reflections are publicly readable"
  ON reflections FOR SELECT
  USING (status = 'active');

CREATE POLICY "Likes follow reflection visibility"
  ON reflection_likes FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.reflections AS r WHERE r.id = reflection_id));

CREATE POLICY "Comments follow reflection visibility"
  ON reflection_comments FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.reflections AS r WHERE r.id = reflection_id));

CREATE POLICY "Comment likes follow reflection visibility"
  ON reflection_comment_likes FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.reflection_comments AS c WHERE c.id = comment_id));

-- ─── Reports: only author can see own, insert requires auth
CREATE POLICY "Users can see own reports"
  ON reports FOR SELECT
  USING (auth.uid() = reporter_id);

CREATE POLICY "Users can insert reports"
  ON reports FOR INSERT
  WITH CHECK (auth.uid() = reporter_id);

-- ─── Private Notes (synced from local SQLite) ───────────────
CREATE TABLE IF NOT EXISTS private_notes (
  id TEXT NOT NULL,
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  surah INTEGER NOT NULL,
  ayah_start INTEGER NOT NULL,
  ayah_end INTEGER NOT NULL,
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ,
  qf_note_id TEXT,
  qf_synced_at TIMESTAMPTZ,
  qf_sync_error TEXT,
  qf_ranges_json JSONB,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);

CREATE TABLE IF NOT EXISTS qf_user_connections (
  user_id UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  qf_subject TEXT,
  access_token_ciphertext TEXT NOT NULL,
  refresh_token_ciphertext TEXT,
  expires_at TIMESTAMPTZ,
  scope TEXT[] NOT NULL DEFAULT '{}',
  env TEXT NOT NULL CHECK (env IN ('prelive', 'production')),
  status TEXT NOT NULL CHECK (status IN ('connected', 'needs_reauth', 'disconnected')),
  connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS qf_oauth_states (
  state TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  code_verifier_ciphertext TEXT NOT NULL,
  nonce TEXT,
  redirect_uri TEXT NOT NULL,
  return_to TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ
);

-- ─── Reflection Journey Entries (synced from local SQLite) ──
CREATE TABLE IF NOT EXISTS reflection_journey_entries (
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  level_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'completed')),
  response_text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, level_id)
);

-- ─── Achievement Unlocks (public badges) ────────────────────
CREATE TABLE IF NOT EXISTS achievement_unlocks (
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  achievement_id TEXT NOT NULL,
  unlocked_at TIMESTAMPTZ NOT NULL,
  public_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, achievement_id)
);

CREATE TABLE IF NOT EXISTS public_surah_progress (
  user_id UUID REFERENCES profiles(id) ON DELETE CASCADE,
  surah INTEGER NOT NULL CHECK (surah BETWEEN 1 AND 114),
  total_cards INTEGER NOT NULL DEFAULT 0 CHECK (total_cards >= 0),
  memorized_cards INTEGER NOT NULL DEFAULT 0 CHECK (memorized_cards >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, surah),
  CHECK (memorized_cards <= total_cards)
);

ALTER TABLE private_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE qf_user_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE qf_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE reflection_journey_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE achievement_unlocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_surah_progress ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can read own private notes"
  ON private_notes FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Users can insert own private notes"
  ON private_notes FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update own private notes"
  ON private_notes FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete own private notes"
  ON private_notes FOR DELETE
  USING (auth.uid() = user_id);

CREATE POLICY "Users can read own reflection journey entries"
  ON reflection_journey_entries FOR SELECT
  USING (auth.uid() = user_id);

CREATE POLICY "Users can insert own reflection journey entries"
  ON reflection_journey_entries FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update own reflection journey entries"
  ON reflection_journey_entries FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete own reflection journey entries"
  ON reflection_journey_entries FOR DELETE
  USING (auth.uid() = user_id);

-- Achievement read policies are defined with the activity and progress readers below.

CREATE POLICY "Users can insert own achievement unlocks"
  ON achievement_unlocks FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update own achievement unlocks"
  ON achievement_unlocks FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete own achievement unlocks"
  ON achievement_unlocks FOR DELETE
  USING (auth.uid() = user_id);

CREATE POLICY "Users can read own surah progress"
  ON public.public_surah_progress FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

CREATE POLICY "Users can insert own public surah progress"
  ON public_surah_progress FOR INSERT
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update own public surah progress"
  ON public_surah_progress FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can delete own public surah progress"
  ON public_surah_progress FOR DELETE
  USING (auth.uid() = user_id);

GRANT SELECT ON public_surah_progress TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public_surah_progress TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON user_settings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON user_word_meanings TO authenticated;

-- ─── Storage: profile avatars ────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'avatars',
  'avatars',
  true,
  3145728,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']::text[]
)
ON CONFLICT (id) DO UPDATE
SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE POLICY "Avatar images are publicly readable"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'avatars');

CREATE POLICY "Users can upload own avatar images"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY "Users can update own avatar images"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY "Users can delete own avatar images"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- ─── Triggers: like and comment counts ──────────────────────
-- The recount helpers they call are defined with profile privacy below. The triggers run once per
-- statement, with the changed rows in `changed`, and as their owner, so a reaction to another
-- author's post still updates its count under RLS. A single like or comment moves its parent's count
-- by one. A statement that changes several rows, such as a cascade from a deleted account or
-- reflection, recounts each parent once instead, in id order. A parent that is being deleted takes
-- its likes and comments with it, so it is skipped.
CREATE OR REPLACE FUNCTION public.update_reflection_likes_count()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  parent UUID;
BEGIN
  IF TG_TABLE_SCHEMA <> 'public' OR TG_TABLE_NAME <> 'reflection_likes' OR TG_LEVEL <> 'STATEMENT' THEN
    RAISE EXCEPTION 'update_reflection_likes_count only maintains public.reflection_likes';
  END IF;
  IF (SELECT count(*) FROM changed) = 1 THEN
    SELECT c.reflection_id INTO parent FROM changed AS c;
    UPDATE public.reflections SET likes_count = likes_count + CASE TG_OP WHEN 'INSERT' THEN 1 ELSE -1 END
    WHERE id = parent;
    RETURN NULL;
  END IF;
  FOR parent IN
    SELECT DISTINCT c.reflection_id FROM changed AS c
    WHERE EXISTS (SELECT 1 FROM public.reflections AS r WHERE r.id = c.reflection_id)
    ORDER BY 1
  LOOP
    PERFORM private.recount_reflection(parent);
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_reflection_comments_count()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  parent UUID;
BEGIN
  IF TG_TABLE_SCHEMA <> 'public' OR TG_TABLE_NAME <> 'reflection_comments' OR TG_LEVEL <> 'STATEMENT' THEN
    RAISE EXCEPTION 'update_reflection_comments_count only maintains public.reflection_comments';
  END IF;
  IF (SELECT count(*) FROM changed) = 1 THEN
    SELECT c.reflection_id INTO parent FROM changed AS c;
    UPDATE public.reflections SET comments_count = comments_count + CASE TG_OP WHEN 'INSERT' THEN 1 ELSE -1 END
    WHERE id = parent;
    RETURN NULL;
  END IF;
  FOR parent IN
    SELECT DISTINCT c.reflection_id FROM changed AS c
    WHERE EXISTS (SELECT 1 FROM public.reflections AS r WHERE r.id = c.reflection_id)
    ORDER BY 1
  LOOP
    PERFORM private.recount_reflection(parent);
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_reflection_comment_likes_count()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  parent UUID;
BEGIN
  IF TG_TABLE_SCHEMA <> 'public' OR TG_TABLE_NAME <> 'reflection_comment_likes' OR TG_LEVEL <> 'STATEMENT' THEN
    RAISE EXCEPTION 'update_reflection_comment_likes_count only maintains public.reflection_comment_likes';
  END IF;
  IF (SELECT count(*) FROM changed) = 1 THEN
    SELECT c.comment_id INTO parent FROM changed AS c;
    UPDATE public.reflection_comments SET likes_count = likes_count + CASE TG_OP WHEN 'INSERT' THEN 1 ELSE -1 END
    WHERE id = parent;
    RETURN NULL;
  END IF;
  FOR parent IN
    SELECT DISTINCT c.comment_id FROM changed AS c
    WHERE EXISTS (SELECT 1 FROM public.reflection_comments AS rc WHERE rc.id = c.comment_id)
    ORDER BY 1
  LOOP
    PERFORM private.recount_comment(parent);
  END LOOP;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_reflection_likes_count ON public.reflection_likes;
DROP TRIGGER IF EXISTS trg_reflection_likes_count_insert ON public.reflection_likes;
DROP TRIGGER IF EXISTS trg_reflection_likes_count_delete ON public.reflection_likes;
CREATE TRIGGER trg_reflection_likes_count_insert AFTER INSERT ON public.reflection_likes
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.update_reflection_likes_count();
CREATE TRIGGER trg_reflection_likes_count_delete AFTER DELETE ON public.reflection_likes
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.update_reflection_likes_count();

DROP TRIGGER IF EXISTS trg_reflection_comments_count ON public.reflection_comments;
DROP TRIGGER IF EXISTS trg_reflection_comments_count_insert ON public.reflection_comments;
DROP TRIGGER IF EXISTS trg_reflection_comments_count_delete ON public.reflection_comments;
CREATE TRIGGER trg_reflection_comments_count_insert AFTER INSERT ON public.reflection_comments
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.update_reflection_comments_count();
CREATE TRIGGER trg_reflection_comments_count_delete AFTER DELETE ON public.reflection_comments
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.update_reflection_comments_count();

DROP TRIGGER IF EXISTS trg_reflection_comment_likes_count ON public.reflection_comment_likes;
DROP TRIGGER IF EXISTS trg_reflection_comment_likes_count_insert ON public.reflection_comment_likes;
DROP TRIGGER IF EXISTS trg_reflection_comment_likes_count_delete ON public.reflection_comment_likes;
CREATE TRIGGER trg_reflection_comment_likes_count_insert AFTER INSERT ON public.reflection_comment_likes
  REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.update_reflection_comment_likes_count();
CREATE TRIGGER trg_reflection_comment_likes_count_delete AFTER DELETE ON public.reflection_comment_likes
  REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.update_reflection_comment_likes_count();

-- Likes are only added or removed, never updated. The counter triggers are never called directly.
REVOKE UPDATE ON public.reflection_likes FROM PUBLIC, anon, authenticated;
REVOKE UPDATE ON public.reflection_comment_likes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_reflection_likes_count() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_reflection_comments_count() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_reflection_comment_likes_count() FROM PUBLIC, anon, authenticated;

-- ============================================================
-- Indexes
-- ============================================================

CREATE INDEX IF NOT EXISTS idx_study_cards_user_due ON study_cards(user_id, due);
CREATE INDEX IF NOT EXISTS idx_study_cards_user_buried ON study_cards(user_id, buried_until);
CREATE INDEX IF NOT EXISTS idx_study_cards_user_marked ON study_cards(user_id, marked_at);
CREATE INDEX IF NOT EXISTS idx_study_cards_user_synced ON study_cards(user_id, synced_at);
CREATE INDEX IF NOT EXISTS idx_study_log_user_reviewed ON study_log(user_id, reviewed_at);
CREATE INDEX IF NOT EXISTS idx_study_log_user_synced ON study_log(user_id, synced_at);
CREATE INDEX IF NOT EXISTS idx_bookmarks_user ON bookmarks(user_id);
CREATE INDEX IF NOT EXISTS idx_bookmarks_user_updated ON bookmarks(user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_bookmarks_qf_id ON bookmarks(user_id, qf_bookmark_id);
CREATE INDEX IF NOT EXISTS idx_bookmarks_user_synced ON bookmarks(user_id, synced_at);
CREATE INDEX IF NOT EXISTS idx_highlights_user ON highlights(user_id);
CREATE INDEX IF NOT EXISTS idx_highlights_user_synced ON highlights(user_id, synced_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_highlights_user_sync_id ON highlights(user_id, sync_id);
CREATE INDEX IF NOT EXISTS idx_user_settings_user_synced ON user_settings(user_id, synced_at);
CREATE INDEX IF NOT EXISTS idx_user_word_meanings_user_synced ON user_word_meanings(user_id, synced_at);
CREATE INDEX IF NOT EXISTS idx_reflections_ayah ON reflections(surah, ayah_start, ayah_end);
CREATE INDEX IF NOT EXISTS idx_reflections_user ON reflections(user_id);
CREATE INDEX IF NOT EXISTS idx_reflections_feed_created ON reflections(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reflections_feed_likes ON reflections(status, likes_count DESC, comments_count DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reflections_surah_feed ON reflections(status, surah, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reflections_juz_feed ON reflections(status, juz_start, juz_end, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reflection_likes_reflection ON reflection_likes(reflection_id);
CREATE INDEX IF NOT EXISTS idx_reflection_comments_reflection ON reflection_comments(reflection_id);
-- Account deletion finds the comments an account wrote (private.lock_account_activity).
CREATE INDEX IF NOT EXISTS idx_reflection_comments_user ON reflection_comments(user_id);
CREATE INDEX IF NOT EXISTS idx_reflection_comment_likes_comment ON reflection_comment_likes(comment_id);
CREATE INDEX IF NOT EXISTS idx_reflection_comments_popular ON reflection_comments(reflection_id, likes_count DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_reflection ON reports(reflection_id);
CREATE INDEX IF NOT EXISTS idx_private_notes_user_updated ON private_notes(user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_private_notes_ayah ON private_notes(user_id, surah, ayah_start, ayah_end);
CREATE INDEX IF NOT EXISTS idx_private_notes_qf_id ON private_notes(user_id, qf_note_id);
CREATE INDEX IF NOT EXISTS idx_private_notes_user_synced ON private_notes(user_id, synced_at);
CREATE INDEX IF NOT EXISTS idx_qf_user_connections_status ON qf_user_connections(status, env);
CREATE INDEX IF NOT EXISTS idx_qf_oauth_states_user ON qf_oauth_states(user_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_reflection_journey_entries_user_updated ON reflection_journey_entries(user_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_reflection_journey_entries_user_synced ON reflection_journey_entries(user_id, synced_at);
CREATE INDEX IF NOT EXISTS idx_achievement_unlocks_user_unlocked ON achievement_unlocks(user_id, unlocked_at);
CREATE INDEX IF NOT EXISTS idx_achievement_unlocks_public_unlocked ON achievement_unlocks(unlocked_at);
CREATE INDEX IF NOT EXISTS idx_achievement_unlocks_user_synced ON achievement_unlocks(user_id, synced_at);
CREATE INDEX IF NOT EXISTS idx_public_surah_progress_user_updated ON public_surah_progress(user_id, updated_at DESC);

-- ─── Public Surah Progress aggregate maintenance ─────────────
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.hafiz_public_surah_from_card(card_id TEXT, deck_id TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  ayah_key TEXT;
  surah_text TEXT;
  surah_num INTEGER;
BEGIN
  IF card_id IS NULL OR deck_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF card_id LIKE 'word:%' THEN
    RETURN NULL;
  END IF;

  IF deck_id IN (
    'default-mutashabihat',
    'default-similar-tails',
    'default-qiraat',
    'default-reasons-of-revelation'
  ) THEN
    RETURN NULL;
  END IF;

  ayah_key := CASE
    WHEN deck_id = 'mutashabihat' AND card_id LIKE 'mutashabihat:%'
      THEN substring(card_id FROM length('mutashabihat') + 2)
    ELSE card_id
  END;

  IF position(':' IN ayah_key) <= 1 THEN
    RETURN NULL;
  END IF;

  surah_text := split_part(ayah_key, ':', 1);
  IF surah_text !~ '^[0-9]+$' THEN
    RETURN NULL;
  END IF;

  surah_num := surah_text::INTEGER;
  IF surah_num < 1 OR surah_num > 114 THEN
    RETURN NULL;
  END IF;

  RETURN surah_num;
END;
$$;

-- Serialized per account across concurrent clients (migration 20261014104500).
CREATE OR REPLACE FUNCTION private.refresh_public_surah_progress_for_user(target_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF target_user_id IS NULL THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('hafiz:public-aggregates:' || target_user_id::TEXT, 0)
  );

  DELETE FROM public.public_surah_progress
  WHERE user_id = target_user_id;

  INSERT INTO public.public_surah_progress (
    user_id,
    surah,
    total_cards,
    memorized_cards,
    updated_at
  )
  SELECT
    user_id,
    surah,
    COUNT(*)::INTEGER AS total_cards,
    COALESCE(SUM(CASE WHEN reps > 0 OR last_review IS NOT NULL THEN 1 ELSE 0 END), 0)::INTEGER AS memorized_cards,
    now() AS updated_at
  FROM (
    SELECT
      sc.user_id,
      private.hafiz_public_surah_from_card(sc.id, sc.deck_id) AS surah,
      sc.reps,
      sc.last_review
    FROM public.study_cards sc
    WHERE sc.user_id = target_user_id
      AND sc.deleted_at IS NULL
  ) card_surahs
  WHERE surah IS NOT NULL
  GROUP BY user_id, surah
  ON CONFLICT (user_id, surah) DO UPDATE SET
    total_cards = EXCLUDED.total_cards,
    memorized_cards = EXCLUDED.memorized_cards,
    updated_at = EXCLUDED.updated_at;
END;
$function$;

CREATE OR REPLACE FUNCTION private.refresh_public_surah_progress_after_study_card_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  target_user_id UUID;
BEGIN
  FOR target_user_id IN
    SELECT DISTINCT user_id FROM new_rows WHERE user_id IS NOT NULL
  LOOP
    PERFORM private.refresh_public_surah_progress_for_user(target_user_id);
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.refresh_public_surah_progress_after_study_card_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  target_user_id UUID;
BEGIN
  FOR target_user_id IN
    SELECT DISTINCT user_id
    FROM (
      SELECT user_id FROM new_rows
      UNION
      SELECT user_id FROM old_rows
    ) touched
    WHERE user_id IS NOT NULL
  LOOP
    PERFORM private.refresh_public_surah_progress_for_user(target_user_id);
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.refresh_public_surah_progress_after_study_card_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  target_user_id UUID;
BEGIN
  FOR target_user_id IN
    SELECT DISTINCT user_id FROM old_rows WHERE user_id IS NOT NULL
  LOOP
    PERFORM private.refresh_public_surah_progress_for_user(target_user_id);
  END LOOP;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.hafiz_public_surah_from_card(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.refresh_public_surah_progress_for_user(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.refresh_public_surah_progress_after_study_card_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.refresh_public_surah_progress_after_study_card_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.refresh_public_surah_progress_after_study_card_delete() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS study_cards_public_surah_progress_insert ON public.study_cards;
CREATE TRIGGER study_cards_public_surah_progress_insert
  AFTER INSERT ON public.study_cards
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refresh_public_surah_progress_after_study_card_insert();

DROP TRIGGER IF EXISTS study_cards_public_surah_progress_update ON public.study_cards;
CREATE TRIGGER study_cards_public_surah_progress_update
  AFTER UPDATE ON public.study_cards
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refresh_public_surah_progress_after_study_card_update();

DROP TRIGGER IF EXISTS study_cards_public_surah_progress_delete ON public.study_cards;
CREATE TRIGGER study_cards_public_surah_progress_delete
  AFTER DELETE ON public.study_cards
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refresh_public_surah_progress_after_study_card_delete();

-- ─── Sync conflict guard (RF169) ─────────────────────────────
-- Skip an update whose row time is strictly older than the stored row (see migration 20261107200000).

CREATE OR REPLACE FUNCTION public.sync_keep_newer_row()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  old_row JSONB := to_jsonb(OLD);
  new_row JSONB := to_jsonb(NEW);
  old_at TIMESTAMPTZ;
  new_at TIMESTAMPTZ;
  col TEXT;
BEGIN
  FOREACH col IN ARRAY TG_ARGV LOOP
    old_at := COALESCE(old_at, (old_row ->> col)::TIMESTAMPTZ);
    new_at := COALESCE(new_at, (new_row ->> col)::TIMESTAMPTZ);
  END LOOP;
  IF old_at IS NOT NULL AND new_at IS NOT NULL AND old_at > new_at THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_keep_newer_row() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sync_keep_newer_row ON public.study_cards;
CREATE TRIGGER sync_keep_newer_row BEFORE UPDATE ON public.study_cards
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_row('updated_at', 'created_at', 'synced_at');

DROP TRIGGER IF EXISTS sync_keep_newer_row ON public.bookmarks;
CREATE TRIGGER sync_keep_newer_row BEFORE UPDATE ON public.bookmarks
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_row('updated_at', 'created_at', 'synced_at');

DROP TRIGGER IF EXISTS sync_keep_newer_row ON public.highlights;
CREATE TRIGGER sync_keep_newer_row BEFORE UPDATE ON public.highlights
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_row('updated_at', 'created_at', 'synced_at');

DROP TRIGGER IF EXISTS sync_keep_newer_row ON public.user_settings;
CREATE TRIGGER sync_keep_newer_row BEFORE UPDATE ON public.user_settings
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_row('updated_at', 'created_at', 'synced_at');

DROP TRIGGER IF EXISTS sync_keep_newer_row ON public.user_word_meanings;
CREATE TRIGGER sync_keep_newer_row BEFORE UPDATE ON public.user_word_meanings
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_row('updated_at', 'created_at', 'synced_at');

DROP TRIGGER IF EXISTS sync_keep_newer_row ON public.private_notes;
CREATE TRIGGER sync_keep_newer_row BEFORE UPDATE ON public.private_notes
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_row('updated_at', 'created_at', 'synced_at');

DROP TRIGGER IF EXISTS sync_keep_newer_row ON public.reflection_journey_entries;
CREATE TRIGGER sync_keep_newer_row BEFORE UPDATE ON public.reflection_journey_entries
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_row('updated_at', 'created_at', 'synced_at');

DROP TRIGGER IF EXISTS sync_keep_newer_row ON public.achievement_unlocks;
CREATE TRIGGER sync_keep_newer_row BEFORE UPDATE ON public.achievement_unlocks
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_row('unlocked_at', 'synced_at');

-- ============================================================
-- Learning and consistency (migration 20261113120000)
-- ============================================================
-- Wird-day sync with a server-side merge, private-by-default social data and the weekly board.
-- Board tables have no client policies: every read and write goes through the SECURITY DEFINER RPCs
-- below. Board points come only from synced habit_days. Halaqa (study groups) and review_partners
-- were dropped by migration 20261120120000.

CREATE SCHEMA IF NOT EXISTS private;

-- ─── Wird days (DB-02) ────────────────────────────────────────────────────
-- One row per user-local day. The earned status only rises in precedence; the excuse is a separate
-- last-write-wins register so a withdrawn excuse never comes back. There is no deleted_at.
CREATE TABLE IF NOT EXISTS public.habit_days (
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  -- A real calendar date, so server date arithmetic on these rows can never fail.
  local_date TEXT NOT NULL CHECK (
    CASE WHEN local_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      THEN to_char(local_date::DATE, 'YYYY-MM-DD') = local_date
      ELSE false
    END
  ),
  status TEXT CHECK (status IN ('done', 'made_up', 'earned_back', 'excused', 'paused', 'grace')),
  earned_status TEXT CHECK (earned_status IN ('done', 'made_up', 'earned_back', 'paused', 'grace')),
  reason TEXT CHECK (reason IN ('illness', 'travel', 'menstruation', 'other')),
  excuse_updated_at TIMESTAMPTZ,
  minimum_met BOOLEAN NOT NULL DEFAULT false,
  full_met BOOLEAN NOT NULL DEFAULT false,
  manzil_cycle_completed BOOLEAN NOT NULL DEFAULT false,
  source_session_id TEXT,
  credited_through TIMESTAMPTZ,
  tz TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, local_date)
);

-- ─── Review sessions and recitation errors (DB-03, last write wins) ───────
CREATE TABLE IF NOT EXISTS public.review_sessions (
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'cards', 'wird', 'sabaq', 'mistakes', 'juz_check', 'portion_check', 'welcome_back', 'seams',
    'mutashabihat', 'listening', 'full_juz', 'salah'
  )),
  deck_id TEXT,
  started_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ,
  duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  local_date TEXT NOT NULL CHECK (local_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  tz TEXT NOT NULL,
  cards_reviewed INTEGER NOT NULL DEFAULT 0 CHECK (cards_reviewed >= 0),
  pages_reviewed INTEGER NOT NULL DEFAULT 0 CHECK (pages_reviewed >= 0),
  new_lines INTEGER NOT NULL DEFAULT 0 CHECK (new_lines >= 0),
  clean_pages INTEGER NOT NULL DEFAULT 0 CHECK (clean_pages >= 0),
  errors INTEGER NOT NULL DEFAULT 0 CHECK (errors >= 0),
  minimum_met BOOLEAN NOT NULL DEFAULT false,
  full_met BOOLEAN NOT NULL DEFAULT false,
  source TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'salah', 'listener')),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);

CREATE TABLE IF NOT EXISTS public.recitation_errors (
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  card_id TEXT NOT NULL,
  session_id TEXT,
  surah INTEGER NOT NULL CHECK (surah > 0),
  ayah INTEGER CHECK (ayah > 0),
  word INTEGER CHECK (word > 0),
  type TEXT NOT NULL CHECK (type IN (
    'skip_word', 'wrong_word', 'added_word', 'harakah', 'skip_ayah', 'seam', 'mutashabih_drift',
    'hesitation', 'tajweed', 'waqf_ibtida'
  )),
  severity TEXT NOT NULL CHECK (severity IN ('jali', 'khafi')),
  corrected TEXT NOT NULL CHECK (corrected IN ('self', 'tanbih', 'fath', 'none')),
  sibling_ref TEXT,
  local_date TEXT NOT NULL CHECK (local_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  clean_count INTEGER NOT NULL DEFAULT 0 CHECK (clean_count >= 0),
  last_clean_date TEXT CHECK (last_clean_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);

ALTER TABLE public.habit_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recitation_errors ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage own habit days" ON public.habit_days;
CREATE POLICY "Users can manage own habit days"
  ON public.habit_days FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can manage own review sessions" ON public.review_sessions;
CREATE POLICY "Users can manage own review sessions"
  ON public.review_sessions FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can manage own recitation errors" ON public.recitation_errors;
CREATE POLICY "Users can manage own recitation errors"
  ON public.recitation_errors FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

REVOKE ALL ON public.habit_days, public.review_sessions, public.recitation_errors FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.habit_days, public.review_sessions, public.recitation_errors
  TO authenticated;

CREATE INDEX IF NOT EXISTS idx_habit_days_user_synced ON public.habit_days(user_id, synced_at);
CREATE INDEX IF NOT EXISTS idx_review_sessions_user_synced ON public.review_sessions(user_id, synced_at);
CREATE INDEX IF NOT EXISTS idx_recitation_errors_user_synced ON public.recitation_errors(user_id, synced_at);
CREATE INDEX IF NOT EXISTS idx_recitation_errors_user_open
  ON public.recitation_errors(user_id, local_date) WHERE resolved_at IS NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_study_log_user_local_date ON public.study_log(user_id, local_date);

DROP TRIGGER IF EXISTS sync_keep_newer_row ON public.review_sessions;
CREATE TRIGGER sync_keep_newer_row BEFORE UPDATE ON public.review_sessions
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_row('updated_at', 'created_at', 'synced_at');

DROP TRIGGER IF EXISTS sync_keep_newer_row ON public.recitation_errors;
CREATE TRIGGER sync_keep_newer_row BEFORE UPDATE ON public.recitation_errors
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_row('updated_at', 'created_at', 'synced_at');

-- ─── Wird-day merge, identical to lib/habit/merge.ts mergeHabitDays ──────
-- DB-02 precedence: done > made_up > earned_back > excused > paused > grace.
CREATE OR REPLACE FUNCTION private.habit_status_rank(status TEXT)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE status
    WHEN 'done' THEN 6
    WHEN 'made_up' THEN 5
    WHEN 'earned_back' THEN 4
    WHEN 'excused' THEN 3
    WHEN 'paused' THEN 2
    WHEN 'grace' THEN 1
    ELSE 0
  END;
$$;

-- effectiveStatus in lib/habit/types.ts: an excuse ranks between earned_back and paused.
CREATE OR REPLACE FUNCTION private.effective_habit_status(earned TEXT, reason TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN reason IS NULL THEN earned
    WHEN earned IS NULL THEN 'excused'
    WHEN private.habit_status_rank(earned) > private.habit_status_rank('excused') THEN earned
    ELSE 'excused'
  END;
$$;

-- Every part is a maximum over a total order or an OR, so the merge is commutative, associative and
-- idempotent. Ties keep `a`, as the TypeScript merge does. String ties compare bytes (C collation),
-- which matches JavaScript's code-unit order for the ASCII session ids and IANA zone names stored here.
CREATE OR REPLACE FUNCTION private.merge_habit_day(a public.habit_days, b public.habit_days)
RETURNS public.habit_days
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  earned_cmp INTEGER;
  excuse_cmp INTEGER;
  earned public.habit_days;
  excuse public.habit_days;
  merged public.habit_days;
  left_text TEXT;
  right_text TEXT;
BEGIN
  IF a.user_id IS DISTINCT FROM b.user_id OR a.local_date IS DISTINCT FROM b.local_date THEN
    RAISE EXCEPTION 'Cannot merge different habit days';
  END IF;

  -- Earned part: precedence, then session id, then zone.
  earned_cmp := sign(private.habit_status_rank(a.earned_status) - private.habit_status_rank(b.earned_status));
  IF earned_cmp = 0 THEN
    left_text := COALESCE(a.source_session_id, '');
    right_text := COALESCE(b.source_session_id, '');
    IF left_text COLLATE "C" < right_text COLLATE "C" THEN
      earned_cmp := -1;
    ELSIF left_text COLLATE "C" > right_text COLLATE "C" THEN
      earned_cmp := 1;
    ELSE
      left_text := COALESCE(a.tz, '');
      right_text := COALESCE(b.tz, '');
      earned_cmp := CASE
        WHEN left_text COLLATE "C" < right_text COLLATE "C" THEN -1
        WHEN left_text COLLATE "C" > right_text COLLATE "C" THEN 1
        ELSE 0
      END;
    END IF;
  END IF;

  -- Excuse register: a written excuse beats none, then the later write, then the reason spelling.
  IF a.excuse_updated_at IS NULL OR b.excuse_updated_at IS NULL THEN
    excuse_cmp := (CASE WHEN a.excuse_updated_at IS NULL THEN 0 ELSE 1 END)
      - (CASE WHEN b.excuse_updated_at IS NULL THEN 0 ELSE 1 END);
  ELSIF a.excuse_updated_at < b.excuse_updated_at THEN
    excuse_cmp := -1;
  ELSIF a.excuse_updated_at > b.excuse_updated_at THEN
    excuse_cmp := 1;
  ELSE
    left_text := COALESCE(a.reason, '');
    right_text := COALESCE(b.reason, '');
    excuse_cmp := CASE
      WHEN left_text COLLATE "C" < right_text COLLATE "C" THEN -1
      WHEN left_text COLLATE "C" > right_text COLLATE "C" THEN 1
      ELSE 0
    END;
  END IF;

  earned := CASE WHEN earned_cmp >= 0 THEN a ELSE b END;
  excuse := CASE WHEN excuse_cmp >= 0 THEN a ELSE b END;

  merged := a;
  merged.earned_status := earned.earned_status;
  merged.source_session_id := earned.source_session_id;
  merged.tz := earned.tz;
  merged.reason := excuse.reason;
  merged.excuse_updated_at := excuse.excuse_updated_at;
  merged.status := private.effective_habit_status(earned.earned_status, excuse.reason);
  merged.minimum_met := COALESCE(a.minimum_met, false) OR COALESCE(b.minimum_met, false);
  merged.full_met := COALESCE(a.full_met, false) OR COALESCE(b.full_met, false);
  merged.manzil_cycle_completed := COALESCE(a.manzil_cycle_completed, false) OR COALESCE(b.manzil_cycle_completed, false);
  -- GREATEST and LEAST skip nulls, which is laterOptional for credited_through.
  merged.credited_through := GREATEST(a.credited_through, b.credited_through);
  merged.created_at := LEAST(a.created_at, b.created_at);
  merged.updated_at := GREATEST(a.updated_at, b.updated_at);
  merged.synced_at := GREATEST(a.synced_at, b.synced_at);
  RETURN merged;
END;
$$;

-- Inserts store the effective status of their own parts. An upload that meets an existing row (the
-- client's INSERT ... ON CONFLICT DO UPDATE) merges with it instead of replacing it, so an older or
-- concurrent upload still contributes. Runs as owner only to reach the private helpers.
-- D-29: the reason a 1.0.17 to 1.0.21 client uploads is stored as 'other' (migration 20261128140000).
CREATE OR REPLACE FUNCTION private.habit_days_before_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.minimum_met := COALESCE(NEW.minimum_met, false);
  NEW.full_met := COALESCE(NEW.full_met, false);
  NEW.manzil_cycle_completed := COALESCE(NEW.manzil_cycle_completed, false);
  IF TG_OP = 'UPDATE' THEN
    NEW := private.merge_habit_day(OLD, NEW);
  ELSE
    NEW.status := private.effective_habit_status(NEW.earned_status, NEW.reason);
  END IF;
  -- D-29 backstop: the stored reason is 'other' whenever there is one.
  IF NEW.reason IS NOT NULL THEN
    NEW.reason := 'other';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS habit_days_merge ON public.habit_days;
CREATE TRIGGER habit_days_merge BEFORE INSERT OR UPDATE ON public.habit_days
  FOR EACH ROW EXECUTE FUNCTION private.habit_days_before_write();

-- ─── Card schedule merge ─────────────────────────────────────
-- A card's schedule comes from the version reviewed later and every other column from the version
-- written later, as upsertStudyCard in lib/database/sync.ts does. Runs before sync_keep_newer_row
-- (BEFORE triggers fire in name order); see migration 20261113120000 for each case.
CREATE OR REPLACE FUNCTION private.study_cards_merge_schedule()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.last_review IS NOT DISTINCT FROM OLD.last_review THEN
    RETURN NEW;
  END IF;
  IF NEW.last_review IS NOT NULL AND (OLD.last_review IS NULL OR NEW.last_review > OLD.last_review) THEN
    IF NEW.updated_at < OLD.updated_at THEN
      NEW.deck_id := OLD.deck_id;
      NEW.suspended_at := OLD.suspended_at;
      NEW.buried_until := OLD.buried_until;
      NEW.marked_at := OLD.marked_at;
      NEW.tier := OLD.tier;
      NEW.tier_changed_at := OLD.tier_changed_at;
      NEW.created_at := OLD.created_at;
      NEW.deleted_at := OLD.deleted_at;
      NEW.updated_at := OLD.updated_at;
    END IF;
  ELSE
    NEW.due := OLD.due;
    NEW.stability := OLD.stability;
    NEW.difficulty := OLD.difficulty;
    NEW.elapsed_days := OLD.elapsed_days;
    NEW.scheduled_days := OLD.scheduled_days;
    NEW.learning_steps := OLD.learning_steps;
    NEW.reps := OLD.reps;
    NEW.lapses := OLD.lapses;
    NEW.state := OLD.state;
    NEW.last_review := OLD.last_review;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS study_cards_merge_schedule ON public.study_cards;
CREATE TRIGGER study_cards_merge_schedule BEFORE UPDATE ON public.study_cards
  FOR EACH ROW EXECUTE FUNCTION private.study_cards_merge_schedule();

-- ─── Profile privacy (SOC-01) ───────────────────────────────
-- The visibility choices and the board nickname live here, owner-only, never next to the profile's
-- identity.
CREATE TABLE IF NOT EXISTS public.profile_privacy (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  board_joined BOOLEAN NOT NULL DEFAULT false,
  board_nickname TEXT CHECK (
    board_nickname IS NULL OR (
      char_length(board_nickname) BETWEEN 3 AND 20
      AND board_nickname = btrim(board_nickname)
      AND board_nickname !~ '[[:cntrl:]]'
    )
  ),
  show_streak BOOLEAN NOT NULL DEFAULT false,
  show_juz_completions BOOLEAN NOT NULL DEFAULT false,
  -- The board's matching inputs as the user last reported them (8.13, STR-28), so a weekly pass can
  -- place users who keep studying without opening the Board tab. 0 is Sunday, as in JavaScript.
  board_week_start SMALLINT CHECK (board_week_start BETWEEN 0 AND 6),
  board_level_band TEXT CHECK (board_level_band IN ('starting', 'juz_amma', 'juz_4_15', 'juz_16_29', 'hafiz')),
  board_pace_band TEXT CHECK (board_pace_band IN ('maintenance', 'light', 'half_page', 'page_plus')),
  board_utc_offset_minutes INTEGER CHECK (board_utc_offset_minutes BETWEEN -720 AND 840),
  -- The latest board week this user was considered for, by their own read or another user's pass.
  board_enrolled_week DATE,
  -- A pass found no recent wird day and left this user unplaced for board_enrolled_week. Their next
  -- synced wird day returns them to the queue (private.requeue_board_after_wird_day).
  board_waiting BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT profile_privacy_board_inputs CHECK (
    NOT board_joined OR (
      board_week_start IS NOT NULL AND board_level_band IS NOT NULL AND board_pace_band IS NOT NULL
      AND board_utc_offset_minutes IS NOT NULL AND board_enrolled_week IS NOT NULL
    )
  )
);

-- Users a board pass still has to place, by week start and the last week they were considered for.
CREATE INDEX IF NOT EXISTS idx_profile_privacy_board_pending
  ON public.profile_privacy(board_week_start, board_enrolled_week, user_id) WHERE board_joined;

ALTER TABLE public.profile_privacy ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can read own profile privacy" ON public.profile_privacy;
CREATE POLICY "Users can read own profile privacy"
  ON public.profile_privacy FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);
REVOKE ALL ON public.profile_privacy FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.profile_privacy TO authenticated;

-- Like and comment counts are public and count every like and comment. A recount locks its row
-- first, in its own statement, so it reads every like and comment committed before it, and a later
-- change waits for this one. The counter triggers that call these are defined with the reflection
-- tables above.
CREATE OR REPLACE FUNCTION private.recount_reflection(target UUID)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM public.reflections WHERE id = target FOR NO KEY UPDATE;
  UPDATE public.reflections SET
    likes_count = (SELECT count(*) FROM public.reflection_likes AS l WHERE l.reflection_id = target),
    comments_count = (SELECT count(*) FROM public.reflection_comments AS c WHERE c.reflection_id = target)
  WHERE id = target;
END;
$$;

CREATE OR REPLACE FUNCTION private.recount_comment(target UUID)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM public.reflection_comments WHERE id = target FOR NO KEY UPDATE;
  UPDATE public.reflection_comments SET likes_count = (
    SELECT count(*) FROM public.reflection_comment_likes AS cl WHERE cl.comment_id = target
  )
  WHERE id = target;
END;
$$;


-- Deleting an account deletes the person's reflections, likes and comments with it, and the counter
-- triggers recount what they touched. The profiles row is locked before this trigger runs, so it takes
-- the rest in the order every other path uses: each reflection the cascade deletes or recounts, in id
-- order, then each such comment, in id order. Reached one table at a time, the cascade could lock a
-- comment before its reflection, or reflections out of order, and deadlock with a reflection write.
CREATE OR REPLACE FUNCTION private.lock_account_activity()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- Each branch reads only this account's rows through an index, so the cost follows the account's
  -- own activity, not the size of the community.
  PERFORM 1 FROM public.reflections AS r
  WHERE r.id IN (
    SELECT own.id FROM public.reflections AS own WHERE own.user_id = OLD.id
    UNION SELECT l.reflection_id FROM public.reflection_likes AS l WHERE l.user_id = OLD.id
    UNION SELECT c.reflection_id FROM public.reflection_comments AS c WHERE c.user_id = OLD.id
  )
  ORDER BY r.id
  FOR NO KEY UPDATE;
  PERFORM 1 FROM public.reflection_comments AS c
  WHERE c.id IN (
    SELECT own.id FROM public.reflection_comments AS own WHERE own.user_id = OLD.id
    UNION SELECT cl.comment_id FROM public.reflection_comment_likes AS cl WHERE cl.user_id = OLD.id
    UNION SELECT under.id FROM public.reflection_comments AS under
      JOIN public.reflections AS parent ON parent.id = under.reflection_id
      WHERE parent.user_id = OLD.id
  )
  ORDER BY c.id
  FOR NO KEY UPDATE;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS profiles_lock_activity ON public.profiles;
CREATE TRIGGER profiles_lock_activity BEFORE DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.lock_account_activity();

-- Reflection writes. Clients add and remove reflections, comments and likes only through the RPCs
-- below, which lock in the order account deletion uses: the writer's profiles row FOR SHARE, then the
-- reflection, then the comment, then the row itself. A direct write could take these locks in another
-- order and deadlock with an account deletion.
REVOKE INSERT, DELETE ON public.reflections, public.reflection_likes, public.reflection_comments,
  public.reflection_comment_likes FROM PUBLIC, anon, authenticated;
-- The app never edits a stored reflection. An owner who could update the row could also set its like
-- and comment counts, or show a post that moderation hid.
REVOKE UPDATE ON public.reflections, public.reflection_likes, public.reflection_comments,
  public.reflection_comment_likes FROM PUBLIC, anon, authenticated;

-- The signed-in writer. Their profiles row stays locked FOR SHARE until commit, so an account deletion
-- either commits first and the write finds no account, or waits for the write. The client names the
-- account it writes for, so a request that arrives after an account switch is refused instead of
-- being written for the other account.
CREATE OR REPLACE FUNCTION private.lock_activity_writer(expected UUID)
RETURNS UUID
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  uid UUID := private.require_user();
BEGIN
  IF expected IS DISTINCT FROM uid THEN
    RAISE EXCEPTION 'account_mismatch';
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = uid FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;
  RETURN uid;
END;
$$;

-- Locks a reflection the caller may react to, which is one the read policy shows: an active one.
CREATE OR REPLACE FUNCTION private.lock_readable_reflection(target UUID)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM public.reflections AS r WHERE r.id = target AND r.status = 'active' FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reflection_not_found';
  END IF;
END;
$$;

-- Locks a comment the caller may like, which is one on an active reflection. A comment like changes
-- only the comment's count, so the reflection is read without a lock.
CREATE OR REPLACE FUNCTION private.lock_readable_comment(target UUID)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  parent UUID;
BEGIN
  SELECT c.reflection_id INTO parent FROM public.reflection_comments AS c WHERE c.id = target FOR NO KEY UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.reflections AS r WHERE r.id = parent AND r.status = 'active') THEN
    RAISE EXCEPTION 'comment_not_found';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_reflection(
  p_user_id UUID,
  p_surah INTEGER,
  p_ayah_start INTEGER,
  p_ayah_end INTEGER,
  p_juz_start INTEGER,
  p_juz_end INTEGER,
  p_content TEXT
)
RETURNS public.reflections
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid UUID := private.lock_activity_writer(p_user_id);
  created public.reflections;
BEGIN
  INSERT INTO public.reflections (user_id, surah, ayah_start, ayah_end, juz_start, juz_end, content)
  VALUES (uid, p_surah, p_ayah_start, p_ayah_end, p_juz_start, p_juz_end, p_content)
  RETURNING * INTO created;
  RETURN created;
END;
$$;

CREATE OR REPLACE FUNCTION public.add_reflection_comment(
  p_user_id UUID,
  p_reflection_id UUID,
  p_content TEXT
)
RETURNS public.reflection_comments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid UUID := private.lock_activity_writer(p_user_id);
  created public.reflection_comments;
BEGIN
  PERFORM private.lock_readable_reflection(p_reflection_id);
  INSERT INTO public.reflection_comments (reflection_id, user_id, content)
  VALUES (p_reflection_id, uid, p_content)
  RETURNING * INTO created;
  RETURN created;
END;
$$;

-- Likes and unlikes are idempotent: the result is the state the caller asked for.
CREATE OR REPLACE FUNCTION public.set_reflection_like(p_user_id UUID, p_reflection_id UUID, p_liked BOOLEAN)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid UUID := private.lock_activity_writer(p_user_id);
BEGIN
  IF p_liked IS NULL THEN
    RAISE EXCEPTION 'invalid_like';
  END IF;
  IF p_liked THEN
    PERFORM private.lock_readable_reflection(p_reflection_id);
    INSERT INTO public.reflection_likes (user_id, reflection_id)
    VALUES (uid, p_reflection_id) ON CONFLICT DO NOTHING;
  ELSE
    PERFORM 1 FROM public.reflections WHERE id = p_reflection_id FOR NO KEY UPDATE;
    DELETE FROM public.reflection_likes WHERE user_id = uid AND reflection_id = p_reflection_id;
  END IF;
  RETURN p_liked;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_reflection_comment_like(p_user_id UUID, p_comment_id UUID, p_liked BOOLEAN)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid UUID := private.lock_activity_writer(p_user_id);
BEGIN
  IF p_liked IS NULL THEN
    RAISE EXCEPTION 'invalid_like';
  END IF;
  IF p_liked THEN
    PERFORM private.lock_readable_comment(p_comment_id);
    INSERT INTO public.reflection_comment_likes (user_id, comment_id)
    VALUES (uid, p_comment_id) ON CONFLICT DO NOTHING;
  ELSE
    PERFORM 1 FROM public.reflection_comments WHERE id = p_comment_id FOR NO KEY UPDATE;
    DELETE FROM public.reflection_comment_likes WHERE user_id = uid AND comment_id = p_comment_id;
  END IF;
  RETURN p_liked;
END;
$$;

-- Deletes the caller's own comment, with its likes. False when there is no such comment.
CREATE OR REPLACE FUNCTION public.delete_reflection_comment(p_user_id UUID, p_comment_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid UUID := private.lock_activity_writer(p_user_id);
  parent UUID;
BEGIN
  SELECT c.reflection_id INTO parent FROM public.reflection_comments AS c WHERE c.id = p_comment_id AND c.user_id = uid;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM public.reflections WHERE id = parent FOR NO KEY UPDATE;
  DELETE FROM public.reflection_comments WHERE id = p_comment_id AND user_id = uid;
  RETURN FOUND;
END;
$$;

-- Deletes the caller's own reflection with its comments and likes. The comments it deletes are
-- locked first, in id order, as an account deletion would lock them.
CREATE OR REPLACE FUNCTION public.delete_reflection(p_user_id UUID, p_reflection_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid UUID := private.lock_activity_writer(p_user_id);
BEGIN
  PERFORM 1 FROM public.reflections WHERE id = p_reflection_id AND user_id = uid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM public.reflection_comments WHERE reflection_id = p_reflection_id ORDER BY id FOR UPDATE;
  DELETE FROM public.reflections WHERE id = p_reflection_id;
  RETURN true;
END;
$$;

-- ─── Board (5.7.2) ────────────────────────────────────────────────────────
-- week_start is the first date of the members' week (BRD-01, STR-28); its weekday is their week start.
CREATE TABLE IF NOT EXISTS public.board_cohorts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  week_start DATE NOT NULL,
  level_band TEXT NOT NULL CHECK (level_band IN ('starting', 'juz_amma', 'juz_4_15', 'juz_16_29', 'hafiz')),
  pace_band TEXT NOT NULL CHECK (pace_band IN ('maintenance', 'light', 'half_page', 'page_plus')),
  utc_offset_band INTEGER NOT NULL CHECK (utc_offset_band BETWEEN -6 AND 7),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.board_members (
  cohort_id UUID NOT NULL REFERENCES public.board_cohorts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  week_start DATE NOT NULL,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  left_at TIMESTAMPTZ,
  PRIMARY KEY (cohort_id, user_id),
  -- One cohort per user per week (SB-04): rejoining returns to the same cohort while it has room,
  -- and otherwise moves this row to another cohort of the week.
  UNIQUE (user_id, week_start)
);

CREATE INDEX IF NOT EXISTS idx_board_cohorts_week ON public.board_cohorts(week_start, level_band);
CREATE INDEX IF NOT EXISTS idx_board_members_cohort_active ON public.board_members(cohort_id) WHERE left_at IS NULL;

ALTER TABLE public.board_cohorts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.board_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.board_cohorts, public.board_members FROM PUBLIC, anon, authenticated;

-- ─── Activity and progress readers ────────────────────────────────────────
-- Achievement unlocks, juz completions included, and per-surah counts (policy above) are read by
-- their owner only. A profile shows juz completions to others through get_profile_summary.
DROP POLICY IF EXISTS "Users can read own achievement unlocks" ON public.achievement_unlocks;
CREATE POLICY "Users can read own achievement unlocks"
  ON public.achievement_unlocks FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);
REVOKE ALL ON public.achievement_unlocks FROM anon;
REVOKE ALL ON public.public_surah_progress FROM anon;


-- ─── Shared helpers ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION private.require_user()
RETURNS UUID
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  uid UUID := auth.uid();
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;
  RETURN uid;
END;
$$;

-- The caller's local date. Every zone is within a day of UTC, so anything further is rejected.
CREATE OR REPLACE FUNCTION private.checked_local_date(value TEXT)
RETURNS DATE
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  parsed DATE;
  utc_today DATE := (now() AT TIME ZONE 'UTC')::DATE;
BEGIN
  IF value IS NULL OR value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RAISE EXCEPTION 'invalid_local_date';
  END IF;
  BEGIN
    parsed := value::DATE;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'invalid_local_date';
  END;
  IF parsed < utc_today - 1 OR parsed > utc_today + 1 OR to_char(parsed, 'YYYY-MM-DD') <> value THEN
    RAISE EXCEPTION 'invalid_local_date';
  END IF;
  RETURN parsed;
END;
$$;

-- Today in a stored IANA zone, or in UTC when the zone is missing or unknown.
CREATE OR REPLACE FUNCTION private.local_today(zone TEXT)
RETURNS DATE
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
BEGIN
  IF zone IS NULL OR zone = '' THEN
    RETURN (now() AT TIME ZONE 'UTC')::DATE;
  END IF;
  RETURN (now() AT TIME ZONE zone)::DATE;
EXCEPTION WHEN OTHERS THEN
  RETURN (now() AT TIME ZONE 'UTC')::DATE;
END;
$$;

-- A member's own today, from the zone of their latest recorded wird day.
CREATE OR REPLACE FUNCTION private.member_today(member UUID)
RETURNS DATE
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT private.local_today((
    SELECT h.tz FROM public.habit_days AS h
    WHERE h.user_id = member AND h.tz IS NOT NULL
    ORDER BY h.local_date DESC
    LIMIT 1
  ));
$$;

-- Current streak: consecutive covered dates ending today or yesterday. Days after today are ignored.
-- STR-07: a missed yesterday can still be made up today before Dhuhr, and the app keeps the streak
-- meanwhile, with today's own run added when today is covered (lib/habit/streak.ts computeStreak).
-- The cutoff comes from prayer times the server never sees (ETH-11), so on the make-up day the run
-- through the day before yesterday stands all day; the next day it is gone unless made up.
-- D-02: a run that starts on or after 2026-12-06 (HABIT_RULES_FROM in lib/habit/rules-date.ts) counts
-- wird days only (done, made_up). An earlier run, or one that starts on or before a date in a
-- habit_old_rules_run_<date> marker, keeps the deployed weights: every covered day but a paused one (8.2).
CREATE OR REPLACE FUNCTION private.habit_streak(member UUID, today DATE)
RETURNS INTEGER
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH covered AS (
    SELECT h.local_date::DATE AS covered_on, h.status
    FROM public.habit_days AS h
    WHERE h.user_id = member AND h.status IS NOT NULL AND h.local_date <= to_char(today, 'YYYY-MM-DD')
  ),
  islands AS (
    SELECT covered_on, status, covered_on - (row_number() OVER (ORDER BY covered_on))::INTEGER AS run_id
    FROM covered
  ),
  -- The last day of each run the streak counts: today's run when today is covered, yesterday's when
  -- it is not, and the run through the day before yesterday when yesterday is missing.
  ends AS (
    SELECT today AS end_on WHERE EXISTS (SELECT 1 FROM covered WHERE covered_on = today)
    UNION
    SELECT today - 1
    WHERE NOT EXISTS (SELECT 1 FROM covered WHERE covered_on = today)
      AND EXISTS (SELECT 1 FROM covered WHERE covered_on = today - 1)
    UNION
    SELECT today - 2
    WHERE NOT EXISTS (SELECT 1 FROM covered WHERE covered_on = today - 1)
      AND EXISTS (SELECT 1 FROM covered WHERE covered_on = today - 2)
  ),
  counted AS (
    SELECT i.covered_on, i.status
    FROM islands AS i
    WHERE i.run_id IN (SELECT x.run_id FROM islands AS x JOIN ends AS e ON x.covered_on = e.end_on)
  ),
  -- The streak's run starts on its earliest day, as lib/habit/streak.ts computeStreak decides it.
  run_start AS (
    SELECT min(c.covered_on) AS started_on FROM counted AS c
  ),
  -- Old-rule when it started before the rules date, or on or before a day an older client counted:
  -- any date in a habit_old_rules_run_<date> key (one per upgraded device) or the bare key.
  run_rules AS (
    SELECT r.started_on < DATE '2026-12-06' OR EXISTS (
      SELECT 1
      FROM public.user_settings AS s, regexp_matches(s.value, '\d{4}-\d{2}-\d{2}', 'g') AS m(found)
      WHERE s.user_id = member AND s.deleted_at IS NULL
        AND (s.key = 'habit_old_rules_run' OR s.key LIKE 'habit\_old\_rules\_run\_%')
        AND m.found[1] >= to_char(r.started_on, 'YYYY-MM-DD')
    ) AS old_rules
    FROM run_start AS r
  )
  SELECT COALESCE(count(*) FILTER (
    WHERE CASE WHEN r.old_rules THEN c.status <> 'paused' ELSE c.status IN ('done', 'made_up') END
  ), 0)::INTEGER
  FROM counted AS c CROSS JOIN run_rules AS r;
$$;

-- PTS-02: per wird day, 1 for the minimum, +1 for the full wird, +1 for a completed manzil cycle, at
-- most 3. Only recited days count; excused, paused and grace days add nothing (SB-03). Dates more
-- than a day ahead of UTC cannot have been recited yet, so they never count. A day entered as done
-- away from Hafiz ('!offapp:' session id) adds nothing either (D-62), though it keeps the streak,
-- unless reviews or a session in Hafiz exist for that date: a 1.0.21 client records its session but
-- never replaces the mark, and the phone's outline (readSelfReportedDates) follows the same rule.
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

-- Wird days in a week, Monday first, as seven booleans. Excused, paused and grace days are false
-- like any other day without a wird, so no reason or excuse is ever visible (SB-03). So are days
-- entered as done away from Hafiz with no reviews or session in Hafiz that date (D-62).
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

CREATE OR REPLACE FUNCTION private.juz_completions(member UUID)
RETURNS INTEGER
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT count(*)::INTEGER FROM public.achievement_unlocks AS a
  WHERE a.user_id = member AND a.achievement_id ~ '^juz_[0-9]{2}_completed$';
$$;

-- 8.13 matching bands.
CREATE OR REPLACE FUNCTION private.level_band_rank(band TEXT)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE band
    WHEN 'starting' THEN 0
    WHEN 'juz_amma' THEN 1
    WHEN 'juz_4_15' THEN 2
    WHEN 'juz_16_29' THEN 3
    WHEN 'hafiz' THEN 4
  END;
$$;

-- offsetBand in lib/social/bands.ts: Math.round(minutes / 120), where halves round up.
CREATE OR REPLACE FUNCTION private.offset_band(utc_offset_minutes INTEGER)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT floor(utc_offset_minutes / 120.0 + 0.5)::INTEGER;
$$;

CREATE OR REPLACE FUNCTION private.check_bands(level_band TEXT, pace_band TEXT, utc_offset_minutes INTEGER)
RETURNS VOID
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF private.level_band_rank(level_band) IS NULL
    OR pace_band IS NULL OR pace_band NOT IN ('maintenance', 'light', 'half_page', 'page_plus')
    OR utc_offset_minutes IS NULL OR utc_offset_minutes NOT BETWEEN -720 AND 840 THEN
    RAISE EXCEPTION 'invalid_bands';
  END IF;
END;
$$;

-- STR-28: the user's week start, 0 (Sunday) to 6 (Saturday), as lib/habit/settings.ts effectiveWeekStart.
CREATE OR REPLACE FUNCTION private.check_week_start(week_start_day INTEGER)
RETURNS VOID
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF week_start_day IS NULL OR week_start_day NOT BETWEEN 0 AND 6 THEN
    RAISE EXCEPTION 'invalid_week_start';
  END IF;
END;
$$;

-- The first date of the week holding `day` for a week that starts on week_start_day (BRD-01).
CREATE OR REPLACE FUNCTION private.board_week(day DATE, week_start_day INTEGER)
RETURNS DATE
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT day - ((extract(dow FROM day)::INTEGER - week_start_day + 7) % 7);
$$;

-- MAT-03: a pure, replayable match rule for board cohorts. Returns the
-- preference tier of a group for a user, or NULL when the user may not join it:
--   1. same level, pace and 2-hour offset band, while the group has room;
--   2. same level and pace, offset within 3 hours;
--   3. same level, any pace, offset within 3 hours;
--   4. one level band either way, offset within 3 hours.
-- Tiers 2 to 4 widen the match (BRD-08) and only fill groups still under 10 people, so a group that
-- already has enough close matches is not diluted.
CREATE OR REPLACE FUNCTION private.match_tier(
  group_level TEXT,
  group_pace TEXT,
  group_offset_band INTEGER,
  group_size INTEGER,
  capacity INTEGER,
  user_level TEXT,
  user_pace TEXT,
  user_offset_minutes INTEGER
)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN group_size >= capacity THEN NULL
    WHEN group_level = user_level AND group_pace = user_pace
      AND group_offset_band = private.offset_band(user_offset_minutes) THEN 1
    WHEN group_size >= 10 THEN NULL
    WHEN abs(group_offset_band * 120 - user_offset_minutes) > 180 THEN NULL
    WHEN group_level = user_level AND group_pace = user_pace THEN 2
    WHEN group_level = user_level THEN 3
    WHEN abs(private.level_band_rank(group_level) - private.level_band_rank(user_level)) = 1 THEN 4
  END;
$$;

CREATE OR REPLACE FUNCTION private.member_name(member UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(NULLIF(btrim(p.display_name), ''), p.username) FROM public.profiles AS p WHERE p.id = member;
$$;

-- ─── Profile visibility RPCs ─────────────────────────────────────────────
-- is_minor stays in the result, always false, because released apps (1.0.8 and earlier) refuse a
-- privacy without it.
CREATE OR REPLACE FUNCTION public.get_profile_privacy()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid UUID := private.require_user();
  row_data public.profile_privacy;
BEGIN
  SELECT * INTO row_data FROM public.profile_privacy WHERE user_id = uid;
  RETURN jsonb_build_object(
    'board_joined', COALESCE(row_data.board_joined, false),
    'board_nickname', row_data.board_nickname,
    'show_streak', COALESCE(row_data.show_streak, false),
    'show_juz_completions', COALESCE(row_data.show_juz_completions, false),
    'is_minor', false
  );
END;
$$;

-- The profiles row is key-shared first, as in get_board and leave_board, so an account deletion in
-- progress finishes before this reaches the privacy row it cascades to.
CREATE OR REPLACE FUNCTION public.set_profile_privacy(
  p_show_streak BOOLEAN,
  p_show_juz_completions BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid UUID := private.require_user();
BEGIN
  IF p_show_streak IS NULL OR p_show_juz_completions IS NULL THEN
    RAISE EXCEPTION 'invalid_privacy';
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = uid FOR KEY SHARE;
  INSERT INTO public.profile_privacy (user_id, show_streak, show_juz_completions, updated_at)
  VALUES (uid, p_show_streak, p_show_juz_completions, now())
  ON CONFLICT (user_id) DO UPDATE SET
    show_streak = EXCLUDED.show_streak,
    show_juz_completions = EXCLUDED.show_juz_completions,
    updated_at = EXCLUDED.updated_at;
  RETURN public.get_profile_privacy();
END;
$$;

-- What a viewer may see of another person's consistency: the owner always, and anyone when the
-- person turned it on for their profile. Null fields are hidden.
CREATE OR REPLACE FUNCTION public.get_profile_summary(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  viewer UUID := auth.uid();
  privacy public.profile_privacy;
  is_owner BOOLEAN := viewer IS NOT NULL AND viewer = p_user_id;
BEGIN
  IF p_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO privacy FROM public.profile_privacy WHERE user_id = p_user_id;
  RETURN jsonb_build_object(
    'streak', CASE WHEN is_owner OR COALESCE(privacy.show_streak, false)
      THEN private.habit_streak(p_user_id, private.member_today(p_user_id)) END,
    'juz_completed', CASE WHEN is_owner OR COALESCE(privacy.show_juz_completions, false) THEN (
      SELECT COALESCE(jsonb_agg(substring(a.achievement_id FROM 5 FOR 2)::INTEGER ORDER BY a.achievement_id), '[]'::JSONB)
      FROM public.achievement_unlocks AS a
      WHERE a.user_id = p_user_id AND a.achievement_id ~ '^juz_[0-9]{2}_completed$'
    ) END
  );
END;
$$;

-- ─── Board RPCs ──────────────────────────────────────────────────────────
-- Active members of a cohort who are still on the board. Leaving the board also closes the
-- membership, so the join only matters while a leave is still committing.
CREATE OR REPLACE FUNCTION private.board_cohort_size(cohort UUID)
RETURNS INTEGER
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT count(*)::INTEGER
  FROM public.board_members AS bm
  JOIN public.profile_privacy AS pp ON pp.user_id = bm.user_id AND pp.board_joined
  WHERE bm.cohort_id = cohort AND bm.left_at IS NULL;
$$;

-- MAT-03, BRD-08: the best cohort of a board week for these bands, or NULL when none has room.
CREATE OR REPLACE FUNCTION private.board_choose_cohort(
  board_week DATE,
  user_level TEXT,
  user_pace TEXT,
  user_offset_minutes INTEGER,
  excluded UUID
)
RETURNS UUID
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT c.id
  FROM (
    SELECT bc.id, bc.created_at, sizes.size,
      private.match_tier(bc.level_band, bc.pace_band, bc.utc_offset_band, sizes.size, 30,
        user_level, user_pace, user_offset_minutes) AS tier
    FROM public.board_cohorts AS bc
    CROSS JOIN LATERAL (SELECT private.board_cohort_size(bc.id) AS size) AS sizes
    WHERE bc.week_start = board_week
      AND bc.id IS DISTINCT FROM excluded
      AND abs(private.level_band_rank(bc.level_band) - private.level_band_rank(user_level)) <= 1
  ) AS c
  WHERE c.tier IS NOT NULL
  ORDER BY c.tier, c.size DESC, c.created_at, c.id
  LIMIT 1;
$$;

-- Places a user in a board week's cohort, idempotently. Every change runs under the week's advisory
-- lock, so cohort choice and the capacity of 30 see committed sizes. A returning member goes back to
-- their cohort while it has room (SB-04). Otherwise their row moves to another cohort of the week by
-- the normal rules, so a user never holds two. An active membership in an overlapping week, left
-- from before the user changed their week start, is closed. Callers hold the member's
-- profile_privacy row lock and have checked board_joined under it.
CREATE OR REPLACE FUNCTION private.board_place(
  member UUID,
  board_week DATE,
  user_level TEXT,
  user_pace TEXT,
  user_offset_minutes INTEGER
)
RETURNS UUID
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  existing public.board_members;
  returning_member BOOLEAN;
  chosen UUID;
BEGIN
  SELECT cohort_id INTO chosen FROM public.board_members
  WHERE user_id = member AND week_start = board_week AND left_at IS NULL;
  IF FOUND THEN
    RETURN chosen;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('hafiz:board:' || board_week::TEXT, 0));
  SELECT * INTO existing FROM public.board_members WHERE user_id = member AND week_start = board_week;
  returning_member := FOUND;
  IF returning_member AND existing.left_at IS NULL THEN
    RETURN existing.cohort_id;
  END IF;

  IF returning_member AND private.board_cohort_size(existing.cohort_id) < 30 THEN
    chosen := existing.cohort_id;
  ELSE
    chosen := private.board_choose_cohort(board_week, user_level, user_pace, user_offset_minutes, existing.cohort_id);
  END IF;
  IF chosen IS NULL THEN
    INSERT INTO public.board_cohorts (week_start, level_band, pace_band, utc_offset_band)
    VALUES (board_week, user_level, user_pace, private.offset_band(user_offset_minutes))
    RETURNING id INTO chosen;
  END IF;

  IF returning_member THEN
    UPDATE public.board_members
    SET cohort_id = chosen, left_at = NULL, joined_at = CASE WHEN cohort_id = chosen THEN joined_at ELSE now() END
    WHERE user_id = member AND week_start = board_week;
  ELSE
    INSERT INTO public.board_members (cohort_id, user_id, week_start) VALUES (chosen, member, board_week);
  END IF;
  UPDATE public.board_members SET left_at = now()
  WHERE user_id = member AND left_at IS NULL AND week_start <> board_week
    AND week_start > board_week - 7 AND week_start < board_week + 7;
  RETURN chosen;
END;
$$;

-- The weekly placement (BRD-01, MAT-03) without cron. Each board read continues it for the reader's
-- week: up to 100 joined users who share that week start and were not yet considered for the week
-- are placed from the bands they last reported. Users with no synced wird day in the two weeks
-- before are marked as waiting, so people who stopped using the app do not fill cohorts; their next
-- synced wird day returns them to the queue (private.requeue_board_after_wird_day), and their own
-- board read places them anyway. Rows another transaction holds (that user reading, joining or
-- leaving the board, or syncing a wird day) are skipped and left for a later pass.
-- idx_profile_privacy_board_pending serves the scan in this order, so a pass reads at most 100
-- candidates. Each candidate's profiles row is key-shared before their privacy row, as get_board
-- does, and skipped while an account deletion holds it.
CREATE OR REPLACE FUNCTION private.board_enroll_pending(board_week DATE)
RETURNS INTEGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  pending UUID;
  candidate public.profile_privacy;
  active BOOLEAN;
  placed INTEGER := 0;
BEGIN
  FOR pending IN
    SELECT pp.user_id FROM public.profile_privacy AS pp
    WHERE pp.board_joined
      AND pp.board_week_start = extract(dow FROM board_week)::INTEGER
      AND pp.board_enrolled_week < board_week
    ORDER BY pp.board_enrolled_week, pp.user_id
    LIMIT 100
  LOOP
    PERFORM 1 FROM public.profiles WHERE id = pending FOR KEY SHARE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    SELECT * INTO candidate FROM public.profile_privacy AS pp
    WHERE pp.user_id = pending
      AND pp.board_joined
      AND pp.board_week_start = extract(dow FROM board_week)::INTEGER
      AND pp.board_enrolled_week < board_week
    FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN NOT FOUND;
    active := EXISTS (
      SELECT 1 FROM public.habit_days AS h
      WHERE h.user_id = candidate.user_id
        AND h.status IS NOT NULL
        AND h.local_date >= to_char(board_week - 14, 'YYYY-MM-DD')
    );
    IF active THEN
      PERFORM private.board_place(candidate.user_id, board_week, candidate.board_level_band,
        candidate.board_pace_band, candidate.board_utc_offset_minutes);
      placed := placed + 1;
    END IF;
    UPDATE public.profile_privacy SET board_enrolled_week = board_week, board_waiting = NOT active
    WHERE user_id = candidate.user_id;
  END LOOP;
  RETURN placed;
END;
$$;

-- A waiting board user who records a wird day returns to the queue: their considered week moves back
-- a week, so the next pass of the current week places them from their latest bands. The trigger is
-- deferred to commit and first locks the user's privacy row, so a pass considering them at the same
-- time either finishes first (and is undone here) or skips the locked row and sees this day later.
-- Runs as owner because the client writes habit_days and has no access to profile_privacy.
-- It takes no profiles lock first, unlike the board paths: the sync that fires it already holds its
-- habit_days rows, and an account deletion waits on those rows, so waiting here for that deletion's
-- profile lock would deadlock. The deletion's cascade reaches habit_days before profile_privacy, so
-- it waits on the sync's rows before it can hold the privacy row this locks.
CREATE OR REPLACE FUNCTION private.requeue_board_after_wird_day()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM public.profile_privacy WHERE user_id = NEW.user_id AND board_joined FOR NO KEY UPDATE;
  IF FOUND THEN
    UPDATE public.profile_privacy SET board_waiting = false, board_enrolled_week = board_enrolled_week - 7
    WHERE user_id = NEW.user_id AND board_waiting;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS habit_days_board_requeue ON public.habit_days;
CREATE CONSTRAINT TRIGGER habit_days_board_requeue AFTER INSERT OR UPDATE ON public.habit_days
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.status IS NOT NULL) EXECUTE FUNCTION private.requeue_board_after_wird_day();

-- BRD-05, BRD-08: standings show only when the cohort has at least 5 people. Each row has a nickname
-- or display name, weekly points and current streak. The avatar is never shown under a nickname,
-- since a photo would identify the person behind it. No user ids are returned. Only members still on
-- the board are listed.
CREATE OR REPLACE FUNCTION private.board_view(member UUID, board_week DATE, cohort UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  size INTEGER := private.board_cohort_size(cohort);
BEGIN
  IF size < 5 THEN
    RETURN jsonb_build_object(
      'status', 'gathering',
      'week_start', to_char(board_week, 'YYYY-MM-DD'),
      'member_count', size,
      'min_members', 5
    );
  END IF;
  RETURN jsonb_build_object(
    'status', 'ready',
    'week_start', to_char(board_week, 'YYYY-MM-DD'),
    'member_count', size,
    'min_members', 5,
    'standings', (
      SELECT jsonb_agg(jsonb_build_object(
        'rank', rank,
        'name', name,
        'uses_nickname', uses_nickname,
        'avatar_url', avatar_url,
        'points', points,
        'streak', streak,
        'is_me', is_me
      ) ORDER BY rank, name)
      FROM (
        SELECT
          rank() OVER (ORDER BY s.points DESC) AS rank,
          s.*
        FROM (
          SELECT
            COALESCE(pp.board_nickname, private.member_name(p.id)) AS name,
            pp.board_nickname IS NOT NULL AS uses_nickname,
            CASE WHEN pp.board_nickname IS NULL THEN p.avatar_url END AS avatar_url,
            private.board_points(p.id, board_week) AS points,
            private.habit_streak(p.id, private.member_today(p.id)) AS streak,
            p.id = member AS is_me
          FROM public.board_members AS bm
          JOIN public.profiles AS p ON p.id = bm.user_id
          JOIN public.profile_privacy AS pp ON pp.user_id = bm.user_id AND pp.board_joined
          WHERE bm.cohort_id = cohort AND bm.left_at IS NULL
        ) AS s
      ) AS ranked
    )
  );
END;
$$;

-- Called when the Board tab opens. The client sends its bands and offset (8.13), its local date and
-- its week start (STR-28); the server picks the cohort and computes every score. The caller's
-- profile_privacy row lock is the one leave_board and join_board take, so the consent read here
-- holds until this placement commits. The caller's profiles row is key-shared before it: deleting
-- the account locks that row and then cascades to profile_privacy, so a placement that held the
-- privacy row and only key-shared the profile at its board_members insert would deadlock with it.
CREATE OR REPLACE FUNCTION public.get_board(
  p_level_band TEXT,
  p_pace_band TEXT,
  p_utc_offset_minutes INTEGER,
  p_today TEXT,
  p_week_start INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid UUID := private.require_user();
  today DATE := private.checked_local_date(p_today);
  board_week DATE;
  privacy public.profile_privacy;
  cohort UUID;
BEGIN
  PERFORM private.check_bands(p_level_band, p_pace_band, p_utc_offset_minutes);
  PERFORM private.check_week_start(p_week_start);
  board_week := private.board_week(today, p_week_start);
  PERFORM 1 FROM public.profiles WHERE id = uid FOR KEY SHARE;
  SELECT * INTO privacy FROM public.profile_privacy WHERE user_id = uid FOR UPDATE;
  IF NOT COALESCE(privacy.board_joined, false) THEN
    RETURN jsonb_build_object('status', 'not_joined', 'week_start', to_char(board_week, 'YYYY-MM-DD'));
  END IF;
  UPDATE public.profile_privacy SET
    board_week_start = p_week_start,
    board_level_band = p_level_band,
    board_pace_band = p_pace_band,
    board_utc_offset_minutes = p_utc_offset_minutes,
    board_enrolled_week = GREATEST(board_enrolled_week, board_week),
    board_waiting = false
  WHERE user_id = uid
    AND (board_week_start, board_level_band, board_pace_band, board_utc_offset_minutes, board_enrolled_week, board_waiting)
      IS DISTINCT FROM (p_week_start, p_level_band, p_pace_band, p_utc_offset_minutes, GREATEST(board_enrolled_week, board_week), false);
  cohort := private.board_place(uid, board_week, p_level_band, p_pace_band, p_utc_offset_minutes);
  PERFORM private.board_enroll_pending(board_week);
  RETURN private.board_view(uid, board_week, cohort);
END;
$$;

-- 8.13: the app reports its bands when they change and at most once a day otherwise
-- (lib/board/refresh.ts), so a weekly pass places a joined user who has not opened the Board tab
-- from their current bands. A new week start is a new board week, so the user returns to the queue
-- for it. Users who are not on the board are left alone.
CREATE OR REPLACE FUNCTION public.refresh_board_bands(
  p_level_band TEXT,
  p_pace_band TEXT,
  p_utc_offset_minutes INTEGER,
  p_today TEXT,
  p_week_start INTEGER
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid UUID := private.require_user();
  today DATE := private.checked_local_date(p_today);
BEGIN
  PERFORM private.check_bands(p_level_band, p_pace_band, p_utc_offset_minutes);
  PERFORM private.check_week_start(p_week_start);
  UPDATE public.profile_privacy SET
    board_level_band = p_level_band,
    board_pace_band = p_pace_band,
    board_utc_offset_minutes = p_utc_offset_minutes,
    board_week_start = p_week_start,
    board_enrolled_week = CASE WHEN board_week_start = p_week_start THEN board_enrolled_week
      ELSE LEAST(board_enrolled_week, private.board_week(today, p_week_start) - 7) END,
    board_waiting = board_waiting AND board_week_start = p_week_start
  WHERE user_id = uid AND board_joined
    AND (board_level_band, board_pace_band, board_utc_offset_minutes, board_week_start)
      IS DISTINCT FROM (p_level_band, p_pace_band, p_utc_offset_minutes, p_week_start::SMALLINT);
END;
$$;

-- BRD-04: opt-in from the Board tab, optionally under a nickname. The profiles row is key-shared
-- before the profile_privacy row that this upsert and the placement in get_board hold, as in
-- get_board.
CREATE OR REPLACE FUNCTION public.join_board(
  p_nickname TEXT,
  p_level_band TEXT,
  p_pace_band TEXT,
  p_utc_offset_minutes INTEGER,
  p_today TEXT,
  p_week_start INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid UUID := private.require_user();
  today DATE := private.checked_local_date(p_today);
  clean_nickname TEXT := NULLIF(btrim(COALESCE(p_nickname, '')), '');
BEGIN
  PERFORM private.check_bands(p_level_band, p_pace_band, p_utc_offset_minutes);
  PERFORM private.check_week_start(p_week_start);
  IF clean_nickname IS NOT NULL AND (char_length(clean_nickname) NOT BETWEEN 3 AND 20 OR clean_nickname ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION 'invalid_nickname';
  END IF;
  PERFORM 1 FROM public.profiles WHERE id = uid FOR KEY SHARE;
  INSERT INTO public.profile_privacy (user_id, board_joined, board_nickname, board_week_start,
    board_level_band, board_pace_band, board_utc_offset_minutes, board_enrolled_week, updated_at)
  VALUES (uid, true, clean_nickname, p_week_start, p_level_band, p_pace_band, p_utc_offset_minutes,
    private.board_week(today, p_week_start), now())
  ON CONFLICT (user_id) DO UPDATE SET
    board_joined = true,
    board_nickname = EXCLUDED.board_nickname,
    board_week_start = EXCLUDED.board_week_start,
    board_level_band = EXCLUDED.board_level_band,
    board_pace_band = EXCLUDED.board_pace_band,
    board_utc_offset_minutes = EXCLUDED.board_utc_offset_minutes,
    board_enrolled_week = GREATEST(public.profile_privacy.board_enrolled_week, EXCLUDED.board_enrolled_week),
    board_waiting = false,
    updated_at = EXCLUDED.updated_at;
  RETURN public.get_board(p_level_band, p_pace_band, p_utc_offset_minutes, p_today, p_week_start);
END;
$$;

-- One tap: off the board and out of every cohort. The first update takes the caller's
-- profile_privacy row lock, which a board read holds while it places, so a read in flight either
-- commits its placement first, which the second update then closes, or reads board_joined = false.
-- The profiles row is key-shared first, as in get_board, since this holds the privacy row while it
-- closes board_members rows, both of which an account deletion removes after the profile.
CREATE OR REPLACE FUNCTION public.leave_board()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid UUID := private.require_user();
BEGIN
  PERFORM 1 FROM public.profiles WHERE id = uid FOR KEY SHARE;
  UPDATE public.profile_privacy SET board_joined = false, updated_at = now() WHERE user_id = uid;
  UPDATE public.board_members SET left_at = now() WHERE user_id = uid AND left_at IS NULL;
END;
$$;

-- ─── Old signatures for released apps ────────────────────────────────────
-- Apps released up to 1.0.8 send an under-18 or private value with these calls. Drop these wrappers
-- once no supported app sends them.

-- p_private is whether the old app showed the post as visible only to its author. That promise can
-- no longer be kept, so such a post is refused and the old app reloads the privacy.
CREATE OR REPLACE FUNCTION public.create_reflection(
  p_user_id UUID,
  p_surah INTEGER,
  p_ayah_start INTEGER,
  p_ayah_end INTEGER,
  p_juz_start INTEGER,
  p_juz_end INTEGER,
  p_content TEXT,
  p_private BOOLEAN
)
RETURNS public.reflections
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_private IS NULL THEN
    RAISE EXCEPTION 'invalid_visibility';
  END IF;
  IF p_private THEN
    RAISE EXCEPTION 'privacy_changed';
  END IF;
  RETURN public.create_reflection(p_user_id, p_surah, p_ayah_start, p_ayah_end, p_juz_start, p_juz_end, p_content);
END;
$$;

CREATE OR REPLACE FUNCTION public.add_reflection_comment(
  p_user_id UUID,
  p_reflection_id UUID,
  p_content TEXT,
  p_private BOOLEAN
)
RETURNS public.reflection_comments
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_private IS NULL THEN
    RAISE EXCEPTION 'invalid_visibility';
  END IF;
  IF p_private THEN
    RAISE EXCEPTION 'privacy_changed';
  END IF;
  RETURN public.add_reflection_comment(p_user_id, p_reflection_id, p_content);
END;
$$;

-- The under-18 values are ignored. left_board is always false, since saving never leaves the Board.
CREATE OR REPLACE FUNCTION public.set_profile_privacy(
  p_show_streak BOOLEAN,
  p_show_juz_completions BOOLEAN,
  p_is_minor BOOLEAN,
  p_expected_minor BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
SET search_path = ''
AS $$
  SELECT public.set_profile_privacy(p_show_streak, p_show_juz_completions) || jsonb_build_object('left_board', false);
$$;

CREATE OR REPLACE FUNCTION public.join_board(
  p_nickname TEXT,
  p_is_minor BOOLEAN,
  p_expected_minor BOOLEAN,
  p_level_band TEXT,
  p_pace_band TEXT,
  p_utc_offset_minutes INTEGER,
  p_today TEXT,
  p_week_start INTEGER
)
RETURNS JSONB
LANGUAGE sql
SET search_path = ''
AS $$
  SELECT public.join_board(p_nickname, p_level_band, p_pace_band, p_utc_offset_minutes, p_today, p_week_start);
$$;

-- ─── Function privileges ─────────────────────────────────────────────────
REVOKE ALL ON FUNCTION
  private.habit_status_rank(TEXT),
  private.effective_habit_status(TEXT, TEXT),
  private.merge_habit_day(public.habit_days, public.habit_days),
  private.habit_days_before_write(),
  private.study_cards_merge_schedule(),
  private.recount_reflection(UUID),
  private.recount_comment(UUID),
  private.lock_account_activity(),
  private.lock_activity_writer(UUID),
  private.lock_readable_reflection(UUID),
  private.lock_readable_comment(UUID),
  private.require_user(),
  private.checked_local_date(TEXT),
  private.local_today(TEXT),
  private.member_today(UUID),
  private.habit_streak(UUID, DATE),
  private.board_points(UUID, DATE),
  private.week_wird_days(UUID, DATE),
  private.juz_completions(UUID),
  private.level_band_rank(TEXT),
  private.offset_band(INTEGER),
  private.check_bands(TEXT, TEXT, INTEGER),
  private.check_week_start(INTEGER),
  private.board_week(DATE, INTEGER),
  private.match_tier(TEXT, TEXT, INTEGER, INTEGER, INTEGER, TEXT, TEXT, INTEGER),
  private.member_name(UUID),
  private.board_cohort_size(UUID),
  private.board_choose_cohort(DATE, TEXT, TEXT, INTEGER, UUID),
  private.board_place(UUID, DATE, TEXT, TEXT, INTEGER),
  private.board_enroll_pending(DATE),
  private.requeue_board_after_wird_day(),
  private.board_view(UUID, DATE, UUID)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  public.create_reflection(UUID, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, TEXT),
  public.create_reflection(UUID, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, BOOLEAN),
  public.add_reflection_comment(UUID, UUID, TEXT),
  public.add_reflection_comment(UUID, UUID, TEXT, BOOLEAN),
  public.set_reflection_like(UUID, UUID, BOOLEAN),
  public.set_reflection_comment_like(UUID, UUID, BOOLEAN),
  public.delete_reflection_comment(UUID, UUID),
  public.delete_reflection(UUID, UUID),
  public.get_profile_privacy(),
  public.set_profile_privacy(BOOLEAN, BOOLEAN),
  public.set_profile_privacy(BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN),
  public.get_profile_summary(UUID),
  public.get_board(TEXT, TEXT, INTEGER, TEXT, INTEGER),
  public.refresh_board_bands(TEXT, TEXT, INTEGER, TEXT, INTEGER),
  public.join_board(TEXT, TEXT, TEXT, INTEGER, TEXT, INTEGER),
  public.join_board(TEXT, BOOLEAN, BOOLEAN, TEXT, TEXT, INTEGER, TEXT, INTEGER),
  public.leave_board()
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.create_reflection(UUID, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, TEXT),
  public.create_reflection(UUID, INTEGER, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, BOOLEAN),
  public.add_reflection_comment(UUID, UUID, TEXT),
  public.add_reflection_comment(UUID, UUID, TEXT, BOOLEAN),
  public.set_reflection_like(UUID, UUID, BOOLEAN),
  public.set_reflection_comment_like(UUID, UUID, BOOLEAN),
  public.delete_reflection_comment(UUID, UUID),
  public.delete_reflection(UUID, UUID),
  public.get_profile_privacy(),
  public.set_profile_privacy(BOOLEAN, BOOLEAN),
  public.set_profile_privacy(BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN),
  public.get_profile_summary(UUID),
  public.get_board(TEXT, TEXT, INTEGER, TEXT, INTEGER),
  public.refresh_board_bands(TEXT, TEXT, INTEGER, TEXT, INTEGER),
  public.join_board(TEXT, TEXT, TEXT, INTEGER, TEXT, INTEGER),
  public.join_board(TEXT, BOOLEAN, BOOLEAN, TEXT, TEXT, INTEGER, TEXT, INTEGER),
  public.leave_board()
TO authenticated;

-- A profile's opted-in streak and juz completions are public (SOC-01), so signed-out viewers may ask.
GRANT EXECUTE ON FUNCTION public.get_profile_summary(UUID) TO anon;

-- ============================================================
-- Links: buddy, teacher and parent (migration 20261204120000, engagement WP-21)
-- ============================================================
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

-- ============================================================
-- Opt-in summary and study (migration 20261204180000, engagement WP-23)
-- ============================================================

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

-- ============================================================
-- Web push (migration 20261204200000, engagement WP-29)
-- ============================================================

-- WP-29 (engagement spec v4, 3.15, D-41, D-59): web push for signed-in web users.
--
-- A browser that turned on "Get reminders in this browser" keeps one row here: its push subscription
-- and the next 14 days of reminders, already worded in the plain voice with no stake line. The row is
-- replaced at every web replan and deleted when the person turns web push off, signs out, or the push
-- service says the subscription is gone, or once a phone or tablet is named as the reminder device. The web-push Edge Function, called every 5 minutes by
-- hafiz-webpush.timer with a server key, takes the due items through web_push_due, which skips any
-- item whose local date the synced habit_days already show as kept or set aside.
--
-- - RLS is on. A signed-in user can read only their own row, and nobody writes it directly: the
--   browser writes through web_push_put and web_push_delete (via the web-push-subscribe Edge
--   Function), which check every field. Only service_role may take due items or drop a gone
--   subscription.
-- - Subscription endpoints must be https addresses of the browser push services, so the server never
--   posts to an address a client chose.
-- - Deleting a plan also releases a synced habit_reminder_device of "browser" for that account, as a
--   soft delete with fresh timestamps, so the phones plan the wird reminders again at their next sync
--   even when the browser that made the change can no longer sync it (sign-out). Clients 1.0.17 to
--   1.0.21 ignore that key.
--
-- Safe to run twice.

CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE IF NOT EXISTS public.web_push_plan (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  subscription JSONB NOT NULL CHECK (jsonb_typeof(subscription) = 'object' AND octet_length(subscription::TEXT) <= 2048),
  instants JSONB NOT NULL CHECK (jsonb_typeof(instants) = 'array' AND jsonb_array_length(instants) <= 64),
  -- Items due at or before this moment were already sent or passed over.
  sent_through TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.web_push_plan ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.web_push_plan FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.web_push_plan TO authenticated;
DROP POLICY IF EXISTS "Users read their own web push plan" ON public.web_push_plan;
CREATE POLICY "Users read their own web push plan"
  ON public.web_push_plan FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

-- The push services a browser subscription may point at: Chrome, Edge, Firefox and Safari.
CREATE OR REPLACE FUNCTION private.web_push_subscription_ok(subscription JSONB)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT subscription IS NOT NULL
    AND jsonb_typeof(subscription) = 'object'
    AND (SELECT count(*) FROM jsonb_object_keys(subscription)) = 2
    AND jsonb_typeof(subscription -> 'endpoint') = 'string'
    AND jsonb_typeof(subscription -> 'keys') = 'object'
    AND (SELECT count(*) FROM jsonb_object_keys(subscription -> 'keys')) = 2
    AND length(subscription ->> 'endpoint') <= 1024
    AND (subscription ->> 'endpoint') ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com|[a-z0-9-]+\.push\.apple\.com)/[A-Za-z0-9._~:/?#\[\]@!$&''()*+,;=%-]+$'
    AND COALESCE(subscription #>> '{keys,p256dh}', '') ~ '^[A-Za-z0-9_-]{86,88}={0,2}$'
    AND COALESCE(subscription #>> '{keys,auth}', '') ~ '^[A-Za-z0-9_-]{22,24}={0,2}$'
$$;

-- One planned reminder: exactly these fields, plain text of bounded length, a path on this site.
CREATE OR REPLACE FUNCTION private.web_push_item_ok(item JSONB, now_at TIMESTAMPTZ)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  at_value TIMESTAMPTZ;
BEGIN
  IF item IS NULL OR jsonb_typeof(item) <> 'object' THEN RETURN false; END IF;
  IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(item) AS k)
      IS DISTINCT FROM ARRAY['alt_body', 'alt_title', 'at', 'body', 'lang', 'local_date', 'tag', 'title', 'url'] THEN
    RETURN false;
  END IF;
  IF jsonb_typeof(item -> 'at') <> 'string' OR jsonb_typeof(item -> 'title') <> 'string'
      OR jsonb_typeof(item -> 'body') <> 'string' OR jsonb_typeof(item -> 'url') <> 'string'
      OR jsonb_typeof(item -> 'tag') <> 'string' OR jsonb_typeof(item -> 'local_date') <> 'string'
      OR jsonb_typeof(item -> 'lang') <> 'string' OR jsonb_typeof(item -> 'alt_title') <> 'string'
      OR jsonb_typeof(item -> 'alt_body') <> 'string' THEN
    RETURN false;
  END IF;
  IF (item ->> 'at') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$' THEN RETURN false; END IF;
  BEGIN
    at_value := (item ->> 'at')::TIMESTAMPTZ;
    PERFORM (item ->> 'local_date')::DATE;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;
  RETURN (item ->> 'local_date') ~ '^\d{4}-\d{2}-\d{2}$'
    AND at_value BETWEEN now_at - INTERVAL '1 day' AND now_at + INTERVAL '16 days'
    AND length(item ->> 'title') BETWEEN 1 AND 120
    AND length(item ->> 'body') <= 400
    AND (item ->> 'title') !~ '[\x01-\x08\x0B\x0C\x0E-\x1F<>]'
    AND (item ->> 'body') !~ '[\x01-\x08\x0B\x0C\x0E-\x1F<>]'
    AND length(item ->> 'alt_title') <= 120
    AND length(item ->> 'alt_body') <= 400
    AND NOT ((item ->> 'alt_title') = '' AND (item ->> 'alt_body') <> '')
    AND (item ->> 'alt_title') !~ '[\x01-\x08\x0B\x0C\x0E-\x1F<>]'
    AND (item ->> 'alt_body') !~ '[\x01-\x08\x0B\x0C\x0E-\x1F<>]'
    AND (item ->> 'url') ~ '^/[A-Za-z0-9/?=&._-]{0,99}$'
    AND (item ->> 'url') !~ '^//'
    AND (item ->> 'tag') ~ '^[a-z0-9_-]{1,64}$'
    AND (item ->> 'lang') IN ('en', 'ar');
END;
$$;

-- D-59: give the wird reminders back to the phones. Only a value of "browser" is released, as a soft
-- delete whose timestamps move forward, so every device pulls it.
CREATE OR REPLACE FUNCTION private.web_push_release_device(owner UUID)
RETURNS VOID
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
  UPDATE public.user_settings AS s
  SET deleted_at = now(), updated_at = GREATEST(now(), s.updated_at + INTERVAL '1 millisecond'), synced_at = now()
  WHERE s.user_id = owner AND s.key = 'habit_reminder_device' AND s.value = 'browser' AND s.deleted_at IS NULL;
$$;

-- The browser's plan, replaced whole. Answers {ok} or {ok: false, error}.
CREATE OR REPLACE FUNCTION public.web_push_put(subscription JSONB, instants JSONB)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid UUID := auth.uid();
  now_at TIMESTAMPTZ := now();
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'signed_out'); END IF;
  IF NOT private.web_push_subscription_ok(web_push_put.subscription) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  IF web_push_put.instants IS NULL OR jsonb_typeof(web_push_put.instants) <> 'array'
      OR jsonb_array_length(web_push_put.instants) > 64
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(web_push_put.instants) AS item
                 WHERE NOT private.web_push_item_ok(item, now_at)) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles AS p WHERE p.id = uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_profile');
  END IF;
  INSERT INTO public.web_push_plan AS w (user_id, subscription, instants, sent_through, updated_at)
  VALUES (uid, web_push_put.subscription, web_push_put.instants, now_at, now_at)
  ON CONFLICT (user_id) DO UPDATE
    SET subscription = EXCLUDED.subscription,
        instants = EXCLUDED.instants,
        updated_at = EXCLUDED.updated_at,
        -- A new subscription starts from now; the same one keeps what was already sent.
        sent_through = CASE WHEN w.subscription ->> 'endpoint' = EXCLUDED.subscription ->> 'endpoint'
                            THEN w.sent_through ELSE EXCLUDED.sent_through END;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- Off or sign-out: the plan goes, and a "browser" reminder device is released.
CREATE OR REPLACE FUNCTION public.web_push_delete()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  uid UUID := auth.uid();
BEGIN
  IF uid IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'signed_out'); END IF;
  DELETE FROM public.web_push_plan AS w WHERE w.user_id = uid;
  PERFORM private.web_push_release_device(uid);
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- For the web-push Edge Function (service role): every item due since the last run and at most 30
-- minutes late, leaving out any whose local date the account's synced habit_days show as kept
-- (minimum_met) or settled in any other way (a status: made up, excused, paused, grace). The plan's
-- lines were written assuming no day was kept after it went up, so when a day before the item's date
-- (within 30 days) was kept or settled and synced after the plan, the item's alt text goes instead,
-- or nothing when that is empty. The window moves forward for every plan read, so a timer run that
-- fails part way sends nothing twice. A plan not replaced in 14 days has run out (it held 14 days),
-- so it is deleted and a "browser" reminder device released, as the apps also stop counting a
-- browser unseen for 14 days. A plan is also deleted once a phone or tablet was named as the
-- reminder device after it went up (D-59): the phone plans the wird reminders from then on, and the
-- browser that made the plan may not be opened again to remove it. Its own replan deletes it too
-- once it has synced the name.
CREATE OR REPLACE FUNCTION public.web_push_due(max_plans INTEGER DEFAULT 500)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  now_at TIMESTAMPTZ := now();
  result JSONB := '[]'::JSONB;
  plan RECORD;
  run_out RECORD;
  due JSONB;
BEGIN
  FOR run_out IN
    DELETE FROM public.web_push_plan AS w WHERE w.updated_at < now_at - INTERVAL '14 days' RETURNING w.user_id
  LOOP
    PERFORM private.web_push_release_device(run_out.user_id);
  END LOOP;
  -- Compared with synced_at, so a browser's own put made just before its "browser" name syncs is kept.
  DELETE FROM public.web_push_plan AS w
  WHERE EXISTS (
    SELECT 1 FROM public.user_settings AS s
    WHERE s.user_id = w.user_id AND s.key = 'habit_reminder_device' AND s.deleted_at IS NULL
      AND s.value <> 'browser' AND s.synced_at > w.updated_at
  );
  FOR plan IN
    SELECT w.user_id, w.subscription, w.instants, w.sent_through, w.updated_at
    FROM public.web_push_plan AS w
    WHERE w.sent_through < now_at
    ORDER BY w.sent_through
    LIMIT GREATEST(1, LEAST(COALESCE(max_plans, 500), 2000))
    FOR UPDATE SKIP LOCKED
  LOOP
    WITH due_items AS (
      SELECT item, EXISTS (
          SELECT 1 FROM public.habit_days AS h
          WHERE h.user_id = plan.user_id
            AND h.local_date < item ->> 'local_date'
            AND h.local_date >= to_char((item ->> 'local_date')::DATE - 30, 'YYYY-MM-DD')
            AND h.synced_at > plan.updated_at
            AND (h.minimum_met OR h.status IS NOT NULL)
        ) AS stale
      FROM jsonb_array_elements(plan.instants) AS item
      WHERE (item ->> 'at')::TIMESTAMPTZ <= now_at
        AND (item ->> 'at')::TIMESTAMPTZ > GREATEST(plan.sent_through, now_at - INTERVAL '30 minutes')
        AND NOT EXISTS (
          SELECT 1 FROM public.habit_days AS h
          WHERE h.user_id = plan.user_id AND h.local_date = item ->> 'local_date'
            AND (h.minimum_met OR h.status IS NOT NULL)
        )
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'title', CASE WHEN d.stale THEN d.item ->> 'alt_title' ELSE d.item ->> 'title' END,
             'body', CASE WHEN d.stale THEN d.item ->> 'alt_body' ELSE d.item ->> 'body' END,
             'url', d.item ->> 'url', 'tag', d.item ->> 'tag', 'lang', d.item ->> 'lang',
             'local_date', d.item ->> 'local_date')
             ORDER BY (d.item ->> 'at')::TIMESTAMPTZ), '[]'::JSONB)
    INTO due
    FROM due_items AS d
    WHERE NOT (d.stale AND d.item ->> 'alt_title' = '');
    UPDATE public.web_push_plan AS w SET sent_through = now_at WHERE w.user_id = plan.user_id;
    IF jsonb_array_length(due) > 0 THEN
      result := result || jsonb_build_array(jsonb_build_object(
        'user_id', plan.user_id, 'subscription', plan.subscription, 'items', due));
    END IF;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'plans', result);
END;
$$;

-- The push service answered 404 or 410: that subscription is gone. Only a plan still holding the same
-- endpoint is deleted, so a browser that subscribed again in the meantime keeps its new plan.
CREATE OR REPLACE FUNCTION public.web_push_gone(owner UUID, endpoint TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF owner IS NULL OR endpoint IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', 'bad_request'); END IF;
  DELETE FROM public.web_push_plan AS w WHERE w.user_id = owner AND w.subscription ->> 'endpoint' = web_push_gone.endpoint;
  IF FOUND THEN PERFORM private.web_push_release_device(owner); END IF;
  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION
  private.web_push_subscription_ok(JSONB),
  private.web_push_item_ok(JSONB, TIMESTAMPTZ),
  private.web_push_release_device(UUID),
  public.web_push_put(JSONB, JSONB),
  public.web_push_delete(),
  public.web_push_due(INTEGER),
  public.web_push_gone(UUID, TEXT)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.web_push_put(JSONB, JSONB), public.web_push_delete() TO authenticated;
GRANT EXECUTE ON FUNCTION public.web_push_due(INTEGER), public.web_push_gone(UUID, TEXT) TO service_role;

-- GR2-04 (engagement spec v4, 9.4, 9.5): the study's in-app questionnaires and the opt-in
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
