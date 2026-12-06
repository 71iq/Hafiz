import { useEffect } from "react";
import { useOptionalAyahAudio } from "@/lib/audio/ayah-audio";
import { presentRewardSound, type ZaytSound } from "@/lib/zayt/reward-sound";

/** Only mounted by a completed-session or freshly earned milestone surface. */
export function ZaytRewardSound({
  id,
  kind,
  enabled,
  shown,
}: {
  id: string;
  kind: ZaytSound;
  enabled: boolean;
  shown: boolean;
}) {
  const audio = useOptionalAyahAudio();
  const quiet = !audio?.mainActive && !audio?.session;
  useEffect(() => {
    if (shown) return presentRewardSound(id, kind, enabled && quiet);
  }, [enabled, id, kind, quiet, shown]);
  return null;
}
