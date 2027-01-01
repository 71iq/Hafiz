import { parseDateDays, type LocalDate } from "@/lib/habit/dates";
import type { Phase } from "@/lib/engagement/deadline";

/** The dawn trick alternates daily. It never replaces a first-session or earned pose. */
export function morningTrick(date: LocalDate) {
  return parseDateDays(date) % 2 === 0 ? "balance" : "playful";
}

/** The two surfaces use the same local phase. No new alarms or extra check-ins. */
export function firstHello(phase: Phase | null, hour: number) {
  if (phase === "rest") return "sleepy";
  if (phase === "evening" || phase === "eager" || phase === "last") return "hopeful";
  if (hour >= 12) return "curious";
  return phase === "morning" ? "bashful" : "wave";
}

// A small repertoire tied to days of practice, not the current streak. Each
// group of four includes every reaction. Reloading never rerolls a reward.
const smiles = ["proud", "beaming", "cherish"] as const;
export function completionPose(lifetime: number) {
  const day = Math.max(0, lifetime - 1);
  const index = day % 4;
  if (index === 0) return "content";
  return smiles[(index - 1 + Math.floor(day / 4)) % smiles.length];
}
