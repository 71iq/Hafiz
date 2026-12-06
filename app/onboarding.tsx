import { ZaytAnimation } from "@/components/habit/ZaytAnimation";
import { useZaytSettings } from "@/lib/zayt/presentation";
import { Button } from "@/components/ui/Button";
import { DatabaseErrorState } from "@/components/ui/DatabaseErrorState";
import { OnboardingGate } from "@/components/OnboardingGate";
import { LoadingScreen } from "@/components/LoadingScreen";
import { HifzSetupFlow } from "@/components/hifz/HifzSetupFlow";
import { useDatabase, useDatabaseStatus } from "@/lib/database/provider";
import { completeOnboarding } from "@/lib/engagement/onboarding";
import { readAddressForm, type AddressForm } from "@/lib/engagement/address";
import type { HabitProfile } from "@/lib/habit/settings";
import { AddressFormChoice } from "@/components/habit/AddressFormChoice";
import { OnboardingSetupStep } from "@/components/habit/OnboardingSetupStep";
import type { HifzPlan } from "@/lib/hifz/plan";
import { emitHabitChanged } from "@/lib/habit/use-habit-overview";
import { useStrings } from "@/lib/i18n/useStrings";
import { resolveStudy, studyStepHref } from "@/lib/study/resolve";
import { useSettings } from "@/lib/settings/context";
import { SIDEBAR_BREAKPOINT } from "@/lib/ui/viewport";
import { useRouter, type Href } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { ArrowLeft, ArrowRight, Languages } from "lucide-react-native";
import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

/**
 * The first route for a new install (5.1): a welcome, then the hifz setup (goal, memorized portion,
 * review tracks, pace and time), then one optional engagement step (GR1-05: the time read back, the
 * reminder ask, bedtime, the pace note and the reason), then a first short session so the first
 * recitation starts within about 90 seconds (ONB-01). The session is the study resolver's first step, the same
 * one the Study button opens (SPEC 3.1). No account is needed, and every step has "Not now".
 */
function OnboardingInner() {
  const db = useDatabase();
  const habitSettings = useZaytSettings(db);
  const showZayt = habitSettings?.showZayt;
  const { isDark, isLoaded, isRTL, themeColors, uiLanguage, setUiLanguage } = useSettings();
  const s = useStrings();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const [profile, setProfile] = useState<HabitProfile | null>(null);
  const [address, setAddress] = useState<AddressForm | null>(null);
  const [addressAvailable, setAddressAvailable] = useState(false);
  useEffect(() => {
    let current = true;
    setAddressAvailable(false);
    if (uiLanguage === "ar") {
      void readAddressForm(db).then(({ chosen }) => {
        if (current) setAddressAvailable(!chosen);
      }).catch(() => {});
    }
    return () => { current = false; };
  }, [db, uiLanguage]);
  const [completing, setCompleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Start was pressed on the setup step, and the resolver is choosing the first session. */
  const [resolving, setResolving] = useState(false);
  /**
   * GR1-05 (LR-7 fallback): the plan HifzSetupFlow saved. Onboarding is completed as soon as it
   * saves, so a reload or a killed app on the optional setup step reopens on Home rather than on
   * Welcome over the saved plan; a failed completion retries only the completion, never the plan.
   */
  const [setupPlan, setSetupPlan] = useState<HifzPlan | null>(null);
  const [setupCompleted, setSetupCompleted] = useState(false);

  const isWide = width >= SIDEBAR_BREAKPOINT;
  const dir = isRTL ? "rtl" : "ltr";
  const rowDirection = isRTL ? "row-reverse" : "row";
  // The welcome and retry rows mirror themselves relative to a physical left-to-right canvas.
  const physicalDirection = Platform.OS === "web" ? "ltr" : undefined;
  const accentColor = isDark ? "#2dd4bf" : "#0d9488";
  const textPrimary = isDark ? "#F5F5F5" : "#2D2D2D";
  const textMuted = isDark ? "#A3A3A3" : "#8a7058";
  const softPanelBg = themeColors.surfaceLow;
  const borderColor = isDark ? "rgba(255,255,255,0.08)" : "rgba(45,45,45,0.08)";
  const ForwardIcon = isRTL ? ArrowLeft : ArrowRight;

  /** ONB-05: completion is a synced setting, so a restored account skips onboarding. */
  const saveCompletion = useCallback(async (): Promise<boolean> => {
    if (completing) return false;
    setCompleting(true);
    setError(null);
    try {
      await completeOnboarding(db, profile, address);
      emitHabitChanged();
      return true;
    } catch (e) {
      console.warn("[Onboarding] Failed to complete onboarding:", e);
      setError(s.onboardingSaveFailed);
      return false;
    } finally {
      setCompleting(false);
    }
  }, [address, completing, db, profile, s.onboardingSaveFailed]);

  const complete = async (next: Href) => {
    if (await saveCompletion()) router.replace(next);
  };

  /** The plan saved (or Retry after a failed completion): complete onboarding, then show the setup step. */
  const completeSetup = async () => {
    if (await saveCompletion()) setSetupCompleted(true);
  };

  /**
   * ONB-01, 5.1 step 8: the first session starts right away, on the resolver's first step. It resolves
   * once; a failed read opens Home.
   */
  const finishSetup = () => {
    if (resolving) return;
    setResolving(true);
    void resolveStudy(db)
      .then(studyStepHref)
      .catch((cause: unknown): Href => {
        console.warn("[Onboarding] Could not resolve the first session:", cause);
        return "/(tabs)/home";
      })
      .then((next) => router.replace(next));
  };

  const otherLanguage = uiLanguage === "ar" ? "en" : "ar";
  const renderLanguagePill = () => (
    <View style={{ alignItems: isRTL ? "flex-start" : "flex-end" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={otherLanguage === "ar" ? "العربية" : "English"}
        accessibilityHint={s.setupLanguageHint}
        accessibilityLanguage={otherLanguage}
        onPress={() => setUiLanguage(otherLanguage)}
        style={({ pressed }) => ({
          minHeight: 44,
          borderRadius: 22,
          paddingHorizontal: 16,
          flexDirection: rowDirection,
          alignItems: "center",
          gap: 8,
          backgroundColor: softPanelBg,
          borderWidth: 1,
          borderColor,
          opacity: pressed ? 0.75 : 1,
        })}
      >
        <Languages size={16} color={accentColor} />
        <Text
          style={{
            color: textPrimary,
            fontFamily: "Manrope_600SemiBold",
            fontSize: 14,
            writingDirection: otherLanguage === "ar" ? "rtl" : "ltr",
          }}
        >
          {otherLanguage === "ar" ? "العربية" : "English"}
        </Text>
      </Pressable>
    </View>
  );

  const renderWelcome = () => (
    <View style={{ flex: 1, justifyContent: "center", gap: 28 }}>
      <View style={{ alignItems: "center", gap: 12 }}>
        {showZayt && <ZaytAnimation tier="M" height={144} animation="A04" presentationId="onboarding:welcome" />}
        <Text style={{ color: textPrimary, fontFamily: "Manrope_600SemiBold", fontSize: 16, lineHeight: 24, textAlign: "center", writingDirection: dir }}>
          {showZayt && habitSettings?.zaytTalks !== false ? s["ob.hello"] : s["ob.hello.plain"]}
        </Text>
      </View>
      <View style={{ gap: 12 }}>
        <Text
          style={{
            color: accentColor,
            fontFamily: "NotoSerif_700Bold",
            fontSize: isWide ? 44 : 40,
            lineHeight: isWide ? 52 : 46,
            textAlign: "center",
            writingDirection: dir,
          }}
        >
          {s.onboardingWelcome}
        </Text>
        <Text
          style={{
            color: textMuted,
            fontFamily: "Manrope_400Regular",
            fontSize: 16,
            lineHeight: 24,
            textAlign: "center",
            writingDirection: dir,
          }}
        >
          {s.onboardingSubtitle}
        </Text>
      </View>
    </View>
  );

  // The same boot look as the rest of the app while saved settings load.
  if (!isLoaded) return <LoadingScreen progress={null} />;

  const errorText = (message: string) => (
    <Text
      accessibilityRole="alert"
      style={{ color: isDark ? "#f87171" : "#b91c1c", fontFamily: "Manrope_600SemiBold", fontSize: 13, lineHeight: 19, textAlign: "center", writingDirection: dir }}
    >
      {message}
    </Text>
  );

  // The plan is saved and onboarding is being completed, or Start is choosing the first session.
  if (resolving || (setupPlan !== null && !setupCompleted && !error)) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: themeColors.surface }}>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator size="large" color={accentColor} accessibilityLabel={s.setupSavingAnnouncement} />
        </View>
      </SafeAreaView>
    );
  }
  // The plan is saved but completing onboarding failed: retry the completion alone, so the plan is
  // not written twice.
  if (setupPlan !== null && !setupCompleted) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: themeColors.surface }}>
        <StatusBar style={isDark ? "light" : "dark"} backgroundColor={themeColors.surface} />
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 16, paddingHorizontal: 24 }}>
          {errorText(s.onboardingSaveFailed)}
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ busy: completing, disabled: completing }}
            disabled={completing}
            onPress={() => void completeSetup()}
            style={({ pressed }) => ({
              minHeight: 44,
              borderRadius: 22,
              paddingHorizontal: 20,
              direction: physicalDirection,
              flexDirection: rowDirection,
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              backgroundColor: "#0d9488",
              opacity: completing ? 0.6 : pressed ? 0.85 : 1,
            })}
          >
            {completing ? <ActivityIndicator size="small" color="#FFFFFF" /> : null}
            <Text style={{ color: "#FFFFFF", fontFamily: "Manrope_700Bold", fontSize: 14 }}>{s.setupRetry}</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  // GR1-05: one engagement step between the saved plan and the first session. Its rows are optional,
  // and its primary button starts the session at once (ONB-01).
  if (profile !== null && setupPlan !== null) {
    return (
      <>
        <StatusBar style={isDark ? "light" : "dark"} backgroundColor={themeColors.surface} />
        <OnboardingSetupStep
          db={db}
          plan={setupPlan}
          profile={profile}
          address={address}
          language={uiLanguage}
          isDark={isDark}
          s={s}
          onStart={finishSetup}
        />
      </>
    );
  }

  if (profile !== null) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: themeColors.surface }}>
        <StatusBar style={isDark ? "light" : "dark"} backgroundColor={themeColors.surface} />
        {/* The flow owns its width and its framed card on wide screens, the same as in Settings. */}
        <HifzSetupFlow
          db={db}
          language={uiLanguage}
          isDark={isDark}
          s={s}
          initialPlan={null}
          onCancel={() => setProfile(null)}
          onDone={(result) => {
            setSetupPlan(result.plan);
            void completeSetup();
          }}
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: themeColors.surface }}>
      <StatusBar style={isDark ? "light" : "dark"} backgroundColor={themeColors.surface} />
      <ScrollView
        style={{ flex: 1, backgroundColor: themeColors.surface }}
        contentContainerStyle={{ flexGrow: 1, direction: physicalDirection, alignItems: "center" }}
      >
        <View style={{ flexGrow: 1, width: "100%", maxWidth: 560, paddingHorizontal: isWide ? 32 : 22, paddingTop: 8, paddingBottom: 12, gap: 18 }}>
          {renderLanguagePill()}
          {renderWelcome()}
          <View style={{ gap: 12 }}>
            {error ? errorText(error) : null}
            {uiLanguage === "ar" && addressAvailable && (
              <AddressFormChoice s={s} value={address} onChange={setAddress} />
            )}
            {/* The shared primary button: the label wraps to a second line and the pill grows from 54 px. */}
            <Button
              accessibilityLabel={s.onboardingGetStarted}
              onPress={() => setProfile("self")}
              disabled={completing}
              dir={dir}
              className="h-auto min-h-[54px] rounded-full px-6 py-3"
            >
              <ForwardIcon size={18} color="#FFFFFF" />
              <Text
                className="text-white"
                style={{ flexShrink: 1, fontFamily: "Manrope_700Bold", fontSize: 16, lineHeight: 22, textAlign: "center", writingDirection: dir }}
              >
                {s.onboardingGetStarted}
              </Text>
            </Button>
            <Button
              variant="outline"
              label={s["ob.child"]}
              accessibilityLabel={s["ob.child"]}
              onPress={() => setProfile("child")}
              disabled={completing}
              dir={dir}
              className="h-auto min-h-[44px] rounded-full border px-4 py-2"
              style={{ borderColor }}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ busy: completing, disabled: completing }}
              onPress={() => complete("/(tabs)/home")}
              disabled={completing}
              hitSlop={8}
              style={({ pressed }) => ({ minHeight: 44, alignItems: "center", justifyContent: "center", opacity: completing ? 0.5 : pressed ? 0.72 : 1 })}
            >
              <Text style={{ color: textMuted, fontFamily: "Manrope_600SemiBold", fontSize: 14, textAlign: "center", writingDirection: dir }}>
                {s.onboardingSkipForNow}
              </Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

export default function OnboardingScreen() {
  const { isReady, progress, error } = useDatabaseStatus();
  const s = useStrings();

  if (error) {
    return <DatabaseErrorState title={s.databaseError} message={error} />;
  }

  if (!isReady) {
    return <LoadingScreen progress={progress} />;
  }

  return (
    <OnboardingGate>
      <OnboardingInner />
    </OnboardingGate>
  );
}
