import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Compass } from "lucide-react-native";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { MirroredRow } from "@/components/ui/MirroredRow";
import { Text } from "@/components/ui/Text";
import type { SessionEndModel } from "@/lib/engagement/session-end";

export const OFFER_OUTLINE = "border border-warm-300 dark:border-neutral-700";
export const OFFER_TITLE_STYLE = { fontFamily: "Manrope_700Bold", fontSize: 15 } as const;
export const OFFER_BODY_STYLE = { fontFamily: "Manrope_500Medium", fontSize: 13, lineHeight: 19 } as const;
const CHOICE_TEXT = { fontFamily: "Manrope_600SemiBold", fontSize: 13 } as const;

export function OfferChoice({ label, onPress, dir }: { label: string; onPress: () => void; dir: "ltr" | "rtl" }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className="min-h-[44px] justify-center rounded-full bg-primary-accent/10 dark:bg-primary-bright/15 px-4 py-2"
    >
      <Text dir={dir} className="text-primary-muted dark:text-primary-bright" style={CHOICE_TEXT}>
        {label}
      </Text>
    </Pressable>
  );
}

export function OfferNotNow({ label, onPress, dir }: { label: string; onPress: () => void; dir: "ltr" | "rtl" }) {
  return (
    <MirroredRow dir={dir}>
      <Pressable accessibilityRole="button" onPress={onPress} className="mt-1 min-h-[44px] justify-center px-1">
        <Text className="text-warm-600 dark:text-neutral-400" style={CHOICE_TEXT}>
          {label}
        </Text>
      </Pressable>
    </MirroredRow>
  );
}

export function OfferShell({
  dir,
  icon,
  title,
  bodyTone = false,
  children,
}: {
  dir: "ltr" | "rtl";
  icon: ReactNode;
  title?: string | null;
  bodyTone?: boolean;
  children?: ReactNode;
}) {
  return (
    <Card elevation="low" className="px-5 py-4">
      {title ? (
        <MirroredRow dir={dir} className="items-center gap-2">
          {icon}
          <Text
            dir={dir}
            className={`flex-1 ${bodyTone ? "text-charcoal dark:text-neutral-200" : "text-charcoal dark:text-neutral-100"}`}
            style={bodyTone ? OFFER_BODY_STYLE : OFFER_TITLE_STYLE}
          >
            {title}
          </Text>
        </MirroredRow>
      ) : null}
      {children}
    </Card>
  );
}

/** 7.1: a few words on why this matters, kept on this device. A starter fills the field. The setup step (GR1-05) shows it too. */
const REASON_MAX_LENGTH = 80;

export function ReasonCard({
  reason,
  onSave,
  onSkip,
  dir,
  accent,
  saveLabel,
}: {
  reason: NonNullable<SessionEndModel["reason"]>;
  onSave: (text: string) => void;
  onSkip: () => void;
  dir: "ltr" | "rtl";
  accent: string;
  saveLabel: string;
}) {
  const [text, setText] = useState("");
  return (
    <OfferShell dir={dir} icon={<Compass size={16} color={accent} />} title={reason.title.text}>
      <Text dir={dir} variant="caption" className="mt-1.5">
        {reason.hint.text}
      </Text>
      <MirroredRow dir={dir} className="mt-3 flex-wrap gap-2">
        {reason.starters.map((starter) => (
          <OfferChoice key={starter.key} dir={dir} label={starter.text} onPress={() => setText(starter.text)} />
        ))}
      </MirroredRow>
      <Input
        dir={dir}
        containerClassName="mt-3"
        accessibilityLabel={reason.title.text}
        value={text}
        maxLength={REASON_MAX_LENGTH}
        onChangeText={setText}
      />
      <View className="mt-3" style={{ gap: 6 }}>
        <Button
          variant="outline"
          dir={dir}
          className={OFFER_OUTLINE}
          label={saveLabel}
          disabled={!text.trim()}
          onPress={() => onSave(text)}
        />
        <OfferNotNow dir={dir} label={reason.skip.text} onPress={onSkip} />
      </View>
    </OfferShell>
  );
}
