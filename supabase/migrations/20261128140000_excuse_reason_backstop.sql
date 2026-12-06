-- D-29 (engagement spec v4): the excuse syncs, the reason does not. Clients from 1.0.22 upload
-- reason = 'other' and keep the true reason on the device. This trigger is the backstop for 1.0.17
-- to 1.0.21 clients: any reason written from now on is stored as 'other', after the merge, so the
-- excuse's time and the day's status are unchanged ('other' is an excuse like any reason).
--
-- There is no retroactive rewrite: rows already on the server keep their reason until a client
-- writes them again or the user chooses "Remove excuse reasons from my account", which updates the
-- user's own rows under row security and passes through this trigger. A one-time rewrite would
-- destroy reasons a restore can never recover. Old clients that pull 'other' read an excused day.
--
-- Accepted loss: an old client pulls its own upload back as 'other' at the same excuse_updated_at,
-- and its merge keeps the larger string at an equal instant. So an 'illness' or 'menstruation'
-- excuse an old client writes after this deploys shows "Other" on that device after its next sync,
-- and 1.0.22 finds nothing to copy when it updates. 'travel' sorts above 'other' and stays. The
-- excuse and the day's status are kept. Shipping later only shrinks the set of old installs, keeps
-- the server taking health reasons meanwhile, and leaves "Remove excuse reasons" unable to rewrite
-- 'travel', which the merge would keep over 'other'.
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
