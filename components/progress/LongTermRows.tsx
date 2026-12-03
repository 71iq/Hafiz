import { View } from "react-native";
import { Card } from "@/components/ui/Card";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Text } from "@/components/ui/Text";
import { renderCopy } from "@/lib/engagement/copy";
import type { LongTermProgress, RoadmapPage } from "@/lib/engagement/roadmap";
import { useSettings } from "@/lib/settings/context";
import { accentIconColor } from "@/lib/ui/theme-icons";

type Props = { progress: LongTermProgress; language: "en" | "ar" };

/**
 * Engagement 6.6 on Progress: the roadmap of the current juz as a row of pages (memorized, in
 * progress, ahead), the pace line, the revision cycle for a hafiz and the surahs ready for prayer.
 * Hidden when none applies. Colors come from the accent and the surface tokens, so every theme reads.
 */
export function LongTermRows({ progress, language }: Props) {
  const { effectiveTheme, isDark } = useSettings();
  const dir = language === "ar" ? "rtl" : "ltr";
  const accent = accentIconColor(effectiveTheme);
  const line = (key: string, values: Parameters<typeof renderCopy>[1] = {}) => renderCopy(key, values, { language });
  const { roadmap, cycle } = progress;
  const roadmapLine = roadmap
    ? line("pr.roadmap", { juz: roadmap.juz, doneN: roadmap.done, total: { unit: "pages", pages: roadmap.total } })
    : null;
  const pace = roadmap?.weeks ? line("pr.pace", { juz: roadmap.juz, weeks: roadmap.weeks }) : null;
  const cycleLine =
    cycle?.kind === "cycle"
      ? line("pr.cycle", { n: cycle.n, covered: cycle.covered, total: { unit: "pages", pages: cycle.total } })
      : cycle?.kind === "week"
        ? line("pr.cycleWeek", { n: cycle.pages })
        : null;
  const ready = progress.prayerReady.length > 0 ? line("pr.prayerReady", { surahList: progress.prayerReady }) : null;
  if (!roadmapLine && !cycleLine && !ready) return null;

  const fill = (state: RoadmapPage["state"]) => {
    if (state === "done") return { backgroundColor: accent };
    if (state === "now") return { backgroundColor: accent, opacity: 0.4 };
    return { backgroundColor: isDark ? "#3f3f46" : "#e7e5e4" };
  };
  const legend: { state: RoadmapPage["state"]; key: string }[] = [
    { state: "done", key: "pr.roadmap.done" },
    { state: "now", key: "pr.roadmap.now" },
    { state: "ahead", key: "pr.roadmap.ahead" },
  ];

  return (
    <Card elevation="low" className="p-5 mb-6" testID="progress-long-term">
      <View style={{ gap: 12 }}>
        {roadmap && roadmapLine ? (
          <View style={{ gap: 10 }}>
            <Text
              dir={dir}
              accessibilityRole="header"
              style={{ fontFamily: "Manrope_700Bold", fontSize: 16 }}
              className="text-charcoal dark:text-neutral-200"
            >
              {roadmapLine}
            </Text>
            {/* Pages in mushaf order, read from the start of the line in each language. */}
            <View
              accessibilityLabel={roadmapLine}
              style={{
                flexDirection: dir === "rtl" ? "row-reverse" : "row",
                direction: "ltr",
                flexWrap: "wrap",
                gap: 4,
              }}
            >
              {roadmap.pages.map((page) => (
                <View key={page.page} style={{ width: 12, height: 16, borderRadius: 3, ...fill(page.state) }} />
              ))}
            </View>
            <MirroredRow dir={dir} className="flex-wrap gap-x-4 gap-y-1">
              {legend.map((item) => (
                <MirroredRow key={item.state} dir={dir} className="items-center gap-1.5">
                  <View style={{ width: 8, height: 8, borderRadius: 2, ...fill(item.state) }} />
                  <Text dir={dir} variant="caption">
                    {line(item.key)}
                  </Text>
                </MirroredRow>
              ))}
            </MirroredRow>
            {pace ? (
              <Text dir={dir} variant="caption">
                {pace}
              </Text>
            ) : null}
          </View>
        ) : null}
        {cycleLine ? (
          <Text
            dir={dir}
            style={{ fontFamily: "Manrope_600SemiBold", fontSize: 14 }}
            className="text-charcoal dark:text-neutral-200"
          >
            {cycleLine}
          </Text>
        ) : null}
        {ready ? (
          <Text
            dir={dir}
            style={{ fontFamily: "Manrope_500Medium", fontSize: 14, lineHeight: 21 }}
            className="text-charcoal dark:text-neutral-200"
          >
            {ready}
          </Text>
        ) : null}
      </View>
    </Card>
  );
}
