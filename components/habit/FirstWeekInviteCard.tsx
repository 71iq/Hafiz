import { useEffect, useState } from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Text } from "@/components/ui/Text";
import { useAuthStore } from "@/lib/auth/store";
import type { AppDatabase } from "@/lib/database/types";
import { renderCopy } from "@/lib/engagement/copy";
import {
  answerInvite,
  inviteDue,
  otherOfferShownToday,
  readInviteRecord,
  recordInviteShown,
  type InviteAnswer,
} from "@/lib/engagement/invite";
import { linksFor } from "@/lib/engagement/links";
import { linksEnabled } from "@/lib/engagement/links-load";
import { readLinkCache } from "@/lib/engagement/links-read";
import type { LocalDate } from "@/lib/habit/dates";

type Props = {
  db: AppDatabase;
  language: "en" | "ar";
  today: LocalDate;
  /** 2.4 firstWeekDay from the Home card's facts. */
  firstWeekDay: number | null;
  child: boolean;
  /** Another Home offer is on screen (the setup offer), so today's one offer is taken. */
  otherOfferShown: boolean;
  /** Opens the link sheet and starts that invite. */
  onInvite: (want: "buddy" | "teacher") => void;
};

/**
 * GR1-03: the first-week invite (lib/engagement/invite.ts). It reads its state once per date, takes
 * the day's one offer when it shows, and closes for good on any answer.
 */
export function FirstWeekInviteCard({ db, language, today, firstWeekDay, child, otherOfferShown, onInvite }: Props) {
  const dir = language === "ar" ? "rtl" : "ltr";
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const [shownOn, setShownOn] = useState<LocalDate | null>(null);
  const [answered, setAnswered] = useState(false);
  const t = (key: string) => renderCopy(key, {}, { language }) ?? "";

  // Cheap local checks first; the server flag is asked only when the rest allows the card.
  const eligibleLocally = !child && userId !== null && firstWeekDay !== null && !otherOfferShown;
  useEffect(() => {
    if (!eligibleLocally) return;
    let current = true;
    void (async () => {
      const [record, otherOffer, cache] = await Promise.all([
        readInviteRecord(db),
        otherOfferShownToday(db, today),
        readLinkCache(db),
      ]);
      if (record && record.shown !== today) return;
      const linksOn = await linksEnabled();
      const due = inviteDue({
        today,
        firstWeekDay,
        child,
        signedIn: userId !== null,
        linksOn,
        linked: linksFor(cache, { userId, child }).length > 0,
        record,
        otherOfferToday: otherOffer,
      });
      if (!current || !due) return;
      await recordInviteShown(db, today);
      if (current) setShownOn(today);
    })().catch((error: unknown) => console.warn("[Engagement] First-week invite failed to load:", error));
    return () => {
      current = false;
    };
  }, [db, today, firstWeekDay, child, userId, eligibleLocally]);

  if (shownOn !== today || answered) return null;

  const answer = (choice: InviteAnswer) => {
    setAnswered(true);
    answerInvite(db, today, choice).catch((error: unknown) =>
      console.warn("[Engagement] First-week invite answer failed to save:", error),
    );
    if (choice !== "later") onInvite(choice);
  };

  return (
    <Card elevation="low" className="mb-6 p-5 rounded-4xl" testID="first-week-invite">
      <View style={{ gap: 6 }}>
        <Text
          dir={dir}
          accessibilityRole="header"
          style={{ fontFamily: "Manrope_700Bold", fontSize: 15, lineHeight: 21 }}
          className="text-charcoal dark:text-neutral-100"
        >
          {t("home.invite.title")}
        </Text>
        <Text dir={dir} variant="body-sm">
          {t("home.invite.body")}
        </Text>
      </View>
      <View className="mt-4" style={{ gap: 8 }}>
        <Button dir={dir} onPress={() => answer("buddy")} label={t("link.inviteBuddy")} />
        <Button
          dir={dir}
          variant="outline"
          className="border border-warm-300 dark:border-neutral-700"
          onPress={() => answer("teacher")}
          label={t("link.inviteTeacher")}
        />
        <Button dir={dir} variant="ghost" onPress={() => answer("later")} label={t("home.invite.later")} />
      </View>
    </Card>
  );
}
