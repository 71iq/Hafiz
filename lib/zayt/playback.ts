import { files, performances } from "./performances";
import { isZaytPose, type ZaytRequest, type ZaytTheme } from "./animations";
import { zaytMoment, type ZaytPose } from "./machine";

export type Phase = "event" | "growth" | "arrive" | "idle" | "leave" | "hello";

const sparklePalette = [0xffd676, 0xffe0a5, 0xdaedab, 0xffd0ac, 0xfff3c8, 0xffe0a5];
function sparkleColor(value: number): number {
  if (!value) return 0;
  const index = Math.floor(value),
    a = sparklePalette[index],
    b = sparklePalette[index + 1] ?? a;
  const channel = (shift: number) =>
    Math.round(((a >> shift) & 255) * (1 - value + index) + ((b >> shift) & 255) * (value - index));
  return (255 << 24) | (channel(16) << 16) | (channel(8) << 8) | channel(0);
}

const greetings = ["A17", "A17b", "A17c"] as const;
export const greetingLimit = greetings.length;

export function zaytPlayback(request: ZaytRequest, theme: ZaytTheme, phase: Phase, greeting = 0) {
  const { animation, tier } = request;
  const action = isZaytPose(animation) ? null : zaytMoment(animation, request.firstWeekDay, request.lifetimeTier);
  const pose: ZaytPose = isZaytPose(animation) ? animation : action!.pose;

  let name: string = pose;
  if (phase === "event") name = action?.clip ?? pose;
  if (phase === "growth") name = action?.growthClip ?? pose;
  if (phase === "hello") {
    name = greetings[greeting] ?? greetings[0];
    // A beginner sees the wave before the bead catch makes its debut.
    if (greeting === 1 && request.firstWeekDay !== undefined && request.firstWeekDay < 2) name = "A04";
    // On Home a second hello lets the learner ask for the trick already earned.
    if (!action && greeting === 1 && request.lifetimeTier) {
      name = zaytMoment("A07", undefined, request.lifetimeTier).growthClip ?? name;
    }
  }
  const perf = performances[tier][name] ?? performances.S[name] ?? performances.M[name];
  const bridge = phase === "leave" || phase === "arrive";
  const timeline = bridge ? phase : phase === "idle" || performances[tier][name] ? "Zayt" : tier;
  return {
    rasterHeight: tier === "M" || !performances.S[name] ? 480 : 280,
    source: files[perf[theme === "white" ? "light" : theme]],
    duration: bridge ? 250 : perf.ms,
    timeline,
    tint: perf.glints ? sparkleColor(action?.sparkle ?? 0) : 0,
    fps: phase === "idle" ? 12 : 24,
    idle: phase === "idle",
    token: phase,
    pose,
    growth: !!action?.growthClip,
  } as const;
}
