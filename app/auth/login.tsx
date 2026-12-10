import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, TextInput, useWindowDimensions, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { z } from "zod";
import { useZodForm } from "@/lib/ui/use-zod-form";
import { useAuthStore } from "@/lib/auth/store";
import { getEnabledSocialProviders, isEmailAuthFlowsEnabled } from "@/lib/auth/config";
import {
  carryAuthEmail,
  peekAuthHandoffNotice,
  readCarriedAuthEmail,
  takeAuthHandoffNotice,
} from "@/lib/auth/form-handoff";
import { isSupabaseConfigured } from "@/lib/supabase";
import { isQfLoginEnabled } from "@/lib/quran-foundation/config";
import { strings } from "@/lib/i18n/strings";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate, useAppLanguage } from "@/lib/i18n/useStrings";
import { PERSISTENT_SIDEBAR_BREAKPOINT } from "@/lib/ui/viewport";
import { Button } from "@/components/ui/Button";
import { AuthFormNotice, AuthRouteLink, AuthScreenShell, AuthTextLink } from "@/components/auth/AuthScreenShell";
import { OAuthButtons } from "@/components/auth/OAuthButtons";
import {
  AuthEmailField,
  AuthPasswordField,
  authShellDefaults,
  authUnavailableNode,
  PendingLabel,
  formatSeconds,
  useAuthFormError,
} from "@/components/auth/auth-messages";
import { EMAIL_RESEND_COOLDOWN_SECONDS, useCooldown } from "@/components/auth/use-cooldown";
import { useAuthReturn } from "@/components/auth/use-auth-return";
import { useEmailSubmission } from "@/components/auth/use-email-submission";
import type { Direction } from "@/lib/ui/direction";

type LoginForm = {
  email: string;
  password: string;
};

// Login checks only that a password was entered; the server decides whether it is right.
// Signup and reset keep the account's password rules.
function createLoginSchema(s: UIStrings) {
  return z.object({
    email: z.string().trim().toLowerCase().email(s.authValidationInvalidEmail),
    password: z.string().min(1, s.authValidationPasswordRequired),
  });
}

export default function LoginScreen() {
  const router = useRouter();
  const locale = useAppLanguage();
  const dir: Direction = locale === "ar" ? "rtl" : "ltr";
  const s = strings[locale];
  const schema = useMemo(() => createLoginSchema(s), [s]);
  const { signIn, resendSignupConfirmation, isLoading, sessionEnded } = useAuthStore();
  const { acquire } = useEmailSubmission();
  const { complete, back, continueOffline } = useAuthReturn();
  const formError = useAuthFormError(s, locale, "attempts");
  const resendCooldown = useCooldown();
  const [resendState, setResendState] = useState<"idle" | "sending" | "sent">("idle");
  const [passwordVisible, setPasswordVisible] = useState(false);
  // A result from the previous auth screen (a saved password) is shown once.
  const [handoffNotice] = useState(peekAuthHandoffNotice);
  useEffect(() => {
    takeAuthHandoffNotice();
  }, []);
  const configured = isSupabaseConfigured();
  const emailFlowsEnabled = isEmailAuthFlowsEnabled();
  // Matches OAuthButtons: the notice shows only when no provider button does.
  const oauthAvailable = getEnabledSocialProviders().length > 0 || isQfLoginEnabled();
  const { width } = useWindowDimensions();
  const passwordRef = useRef<TextInput>(null);

  const { field, handleSubmit, getValues } = useZodForm<LoginForm>({
    schema,
    defaultValues: { email: readCarriedAuthEmail(), password: "" },
  });

  // The password is hidden again whenever the screen loses focus.
  useFocusEffect(useCallback(() => () => setPasswordVisible(false), []));

  // Leaving for another auth screen carries only the typed email, in memory.
  const carryEmail = () => carryAuthEmail(getValues("email") ?? "");

  const onSubmit = async (data: LoginForm) => {
    setPasswordVisible(false);
    if (formError.blocked) return;
    const lease = acquire();
    if (!lease) return;
    let flow: ReturnType<typeof signIn> | null = null;
    try {
      formError.clear();
      setResendState("idle");
      if (!configured) return;
      flow = signIn(data.email, data.password);
      const result = await flow.result;
      if (!lease.isCurrent() || !flow.isCurrent() || result.status !== "completed" || !result.owner.isCurrent()) return;
      // A verified session for this screen: replace auth history with the captured context or Home.
      // Restore consent and sync stay with the sync owner; signing in is not synced progress.
      complete();
    } catch (err: unknown) {
      if (!lease.isCurrent() || (flow && !flow.isCurrent())) return;
      formError.report(err);
    } finally {
      lease.release();
    }
  };
  const submit = handleSubmit(onSubmit, () => setPasswordVisible(false));

  const resendConfirmation = async () => {
    if (resendCooldown.active || resendState === "sending") return;
    const email = getValues("email")?.trim();
    if (!email) return;
    setResendState("sending");
    try {
      await resendSignupConfirmation(email);
      setResendState("sent");
      resendCooldown.start(EMAIL_RESEND_COOLDOWN_SECONDS);
    } catch (err) {
      setResendState("idle");
      formError.report(err);
    }
  };

  const serverNotice = formError.message;
  const resendAction =
    formError.kind === "email-not-confirmed" && emailFlowsEnabled
      ? {
          label: resendCooldown.active
            ? interpolate(s.authResendIn, { seconds: formatSeconds(resendCooldown.remaining, locale) })
            : s.authResendConfirmation,
          onPress: resendConfirmation,
          disabled: resendCooldown.active,
          busy: resendState === "sending",
        }
      : null;

  const form = configured ? (
    <View className="w-full">
      {handoffNotice === "password-updated" ? (
        <AuthFormNotice message={s.authPasswordUpdated} tone="success" dir={dir} />
      ) : sessionEnded ? (
        <AuthFormNotice message={s.authSessionEnded} tone="info" dir={dir} />
      ) : null}
      {!emailFlowsEnabled ? <AuthFormNotice message={s.authTemporarilyLimited} tone="info" dir={dir} /> : null}
      {!oauthAvailable ? <AuthFormNotice message={s.authSocialOff} tone="info" dir={dir} /> : null}
      <AuthFormNotice message={serverNotice} dir={dir} action={resendAction} />
      {resendState === "sent" ? <AuthFormNotice message={s.authConfirmationResent} tone="success" dir={dir} /> : null}

      <AuthEmailField
        {...field("email")}
        s={s}
        dir={dir}
        // Desktop browsers start in Email; phones wait for a tap so the keyboard does not cover the form.
        autoFocus={Platform.OS === "web" && width >= PERSISTENT_SIDEBAR_BREAKPOINT}
        onSubmitEditing={() => passwordRef.current?.focus()}
        blurOnSubmit={false}
      />

      <View className="h-4" />

      <AuthPasswordField
        {...field("password")}
        s={s}
        label={s.authPassword}
        dir={dir}
        inputRef={passwordRef}
        placeholder={s.authPasswordPlaceholder}
        visible={passwordVisible}
        onToggleVisible={() => setPasswordVisible((current) => !current)}
        autoComplete="current-password"
        textContentType="password"
        onSubmitEditing={submit}
      />

      {emailFlowsEnabled ? (
        <AuthTextLink
          label={s.authForgotPassword}
          dir={dir}
          onPress={() => {
            carryEmail();
            router.push("/auth/forgot-password");
          }}
        />
      ) : (
        <View className="h-3" />
      )}

      <View className="h-4" />

      <Button onPress={submit} disabled={isLoading || formError.blocked} size="lg" dir={dir}>
        <PendingLabel pending={isLoading} label={s.authLogin} pendingLabel={s.authLoggingIn} dir={dir} />
      </Button>
    </View>
  ) : null;

  const footer = configured ? (
    <>
      <OAuthButtons strings={s} onSignedIn={complete} />
      {emailFlowsEnabled && (
        <AuthRouteLink
          prompt={s.authNoAccount}
          action={s.authSignup}
          dir={dir}
          onPress={() => {
            carryEmail();
            router.replace("/auth/signup");
          }}
        />
      )}
    </>
  ) : null;

  return (
    <AuthScreenShell
      locale={locale}
      title={s.authLogin}
      subtitle={s.authLoginSubtitle}
      {...authShellDefaults(s)}
      onBack={back}
      footer={footer}
      unavailableContent={authUnavailableNode(configured, s, dir, continueOffline)}
    >
      {form}
    </AuthScreenShell>
  );
}
