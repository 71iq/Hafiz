import { supabase } from "@/lib/supabase";
import { SHARED_EXCUSE_REASON } from "@/lib/habit/excuse-privacy";

/**
 * D-29 "Remove excuse reasons from my account": the signed-in user's own server rows that still
 * hold a reason an older client uploaded are rewritten to 'other'. Row security limits the update
 * to the user's rows. The server merge keeps each excuse's time and status, and its backstop trigger
 * stores 'other' for any reason, so the excuse itself is unchanged on every device. This device keeps
 * its own copy in excuse_detail. Needs the network; nothing is queued when it fails.
 */
export async function removeAccountExcuseReasons(userId: string): Promise<void> {
  const { error } = await supabase
    .from("habit_days")
    .update({ reason: SHARED_EXCUSE_REASON })
    .eq("user_id", userId)
    .not("reason", "is", null)
    .neq("reason", SHARED_EXCUSE_REASON);
  if (error) throw error;
}
