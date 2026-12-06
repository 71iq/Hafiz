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
