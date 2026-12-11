import { Pressable, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import { UserRound, type LucideIcon } from "lucide-react-native";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { isEmailAuthFlowsEnabled } from "@/lib/auth/config";
import { captureAuthReturn } from "@/lib/auth/return-origin";
import { useStrings } from "@/lib/i18n/useStrings";
import { isSupabaseConfigured } from "@/lib/supabase";
import { mirroredRowStyle as mirroredFlexRow } from "@/lib/ui/direction";
import { ProfileStatCard } from "./ProfileStatCard";

export function ProfileActivityStats({
  items,
  numberLocale,
  isDark,
  isWide,
  isRTL,
}: {
  items: { label: string; value: number | string }[];
  numberLocale: string;
  isDark: boolean;
  isWide: boolean;
  isRTL: boolean;
}) {
  return (
    <View
      className="gap-3"
      style={{
        ...mirroredFlexRow(isRTL),
        width: isWide ? 360 : "100%",
        flexWrap: "wrap",
        alignContent: "flex-start",
        justifyContent: "space-between",
      }}
    >
      {items.map((item) => (
        <ProfileStatCard
          key={item.label}
          value={typeof item.value === "number" ? item.value.toLocaleString(numberLocale) : item.value}
          label={item.label}
          isDark={isDark}
          isRTL={isRTL}
          valueSize={18}
          style={{ width: isWide ? 174 : "48%" }}
        />
      ))}
    </View>
  );
}

export function SignedOutProfile({ isDark, onClose }: { isDark: boolean; isRTL: boolean; onClose: () => void }) {
  const router = useRouter();
  const s = useStrings();
  const goAuth = (path: "/auth/login" | "/auth/signup") => {
    onClose();
    captureAuthReturn({ route: "profile" });
    router.push(path as Href);
  };
  return (
    <View className="gap-4">
      <EmptyState icon={UserRound} title={s.profileSignedOutTitle} subtitle={s.profileSignedOutSubtitle} isDark={isDark} />
      {/* Accounts not configured on this build: no entry point that would only reach the unavailable card. */}
      {isSupabaseConfigured() ? (
        <View className="gap-2">
          <Button onPress={() => goAuth("/auth/login")} label={s.authLogin} />
          {isEmailAuthFlowsEnabled() && <Button variant="outline" onPress={() => goAuth("/auth/signup")} label={s.authSignup} />}
        </View>
      ) : null}
    </View>
  );
}

export function ProfileHeaderAction({
  icon: Icon,
  label,
  color,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  color: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className="h-9 w-9 items-center justify-center rounded-full bg-surface-low dark:bg-surface-dark-low"
      style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}
    >
      <Icon size={17} color={color} />
    </Pressable>
  );
}
