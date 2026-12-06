import type { ReliabilitySignals } from "@/lib/engagement/reliability";

/**
 * Engagement 3.13: where there is no Android reliability bridge (web, iOS), nothing is known, and the
 * exact-alarm page does not exist. Callers treat null as "no signal".
 */
export async function readReliability(): Promise<ReliabilitySignals | null> {
  return null;
}

export async function openExactAlarmSettings(): Promise<boolean> {
  return false;
}
