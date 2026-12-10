import { useMemo, useState } from "react";
import { Platform, Text, View } from "react-native";
import { Redirect, useRouter } from "expo-router";
import { z } from "zod";
import { useZodForm } from "@/lib/ui/use-zod-form";
import { getEnabledSocialProviders, isEmailAuthFlowsEnabled } from "@/lib/auth/config";
import { carryAuthEmail, readCarriedAuthEmail } from "@/lib/auth/form-handoff";
import { useAuthStore } from "@/lib/auth/store";
import { isSupabaseConfigured } from "@/lib/supabase";
import { strings } from "@/lib/i18n/strings";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate, useAppLanguage } from "@/lib/i18n/useStrings";
import { Button } from "@/components/ui/Button";
import { AuthFormNotice, AuthScreenShell, AuthTextLink } from "@/components/auth/AuthScreenShell";
import {
  AuthEmailField,
  authShellDefaults,
  authUnavailableNode,
  PendingLabel,
  formatSeconds,
  useAuthFormError,
} from "@/components/auth/auth-messages";
import { EMAIL_RESEND_COOLDOWN_SECONDS, useCooldown } from "@/components/auth/use-cooldown";
import { useAuthReturn } from "@/components/auth/use-auth-return";
import { textStartStyle, type Direction } from "@/lib/ui/direction";

type ForgotPasswordForm = {
  email: string;
};

function createForgotPasswordSchema(s: UIStrings) {
  return z.object({
    email: z.string().trim().toLowerCase().email(s.authValidationInvalidEmail),
  });
}

export default function ForgotPasswordScreen() {
  // The limited-service notice on Login explains that password reset is unavailable.
  if (!isEmailAuthFlowsEnabled()) return <Redirect href="/auth/login" />;
  return <ForgotPasswordFormScreen />;
}

function ForgotPasswordFormScreen() {
  const router = useRouter();
  const locale = useAppLanguage();
  const dir: Direction = locale === "ar" ? "rtl" : "ltr";
  const s = strings[locale];
  const schema = useMemo(() => createForgotPasswordSchema(s), [s]);
  const { sendPasswordReset, isLoading } = useAuthStore();
  const { back, continueOffline } = useAuthReturn({ ownsReturn: false });
  const formError = useAuthFormError(s, locale, "requests");
  const sendCooldown = useCooldown();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const configured = isSupabaseConfigured();

  const { field, handleSubmit, getValues } = useZodForm<ForgotPasswordForm>({
    schema,
    defaultValues: { email: readCarriedAuthEmail() },
  });

  const send = async (email: string) => {
    if (!configured || sending || sendCooldown.active || formError.blocked) return;
    setSending(true);
    formError.clear();
    try {
      await sendPasswordReset(email);
      setSentTo(email.trim().toLowerCase());
      // The provider limits repeated reset mail; wait before allowing another request.
      sendCooldown.start(EMAIL_RESEND_COOLDOWN_SECONDS);
    } catch (err) {
      formError.report(err);
    } finally {
      setSending(false);
    }
  };
  const onSubmit = (data: ForgotPasswordForm) => send(data.email);

  const backToLogin = () => {
    carryAuthEmail(sentTo ?? getValues("email") ?? "");
    if (router.canGoBack()) router.back();
    else router.replace("/auth/login");
  };

  const cooldownLabel = sendCooldown.active
    ? interpolate(s.authSendAgainIn, { seconds: formatSeconds(sendCooldown.remaining, locale) })
    : null;
  const pending = sending || isLoading;

  // A neutral confirmation: it never says whether the address has an account.
  const sentPanel = sentTo ? (
    <View className="w-full">
      <AuthFormNotice
        message={
          interpolate(s.authForgotSent, { email: sentTo }) +
          // Native reset links open the web page; the app cannot finish the reset itself.
          (Platform.OS === "web" ? "" : ` ${s.authForgotSentBrowser}`)
        }
        tone="success"
        dir={dir}
      />
      <AuthFormNotice message={formError.message} dir={dir} />
      <Button onPress={backToLogin} size="lg" dir={dir}>
        <PendingLabel pending={false} label={s.authBackToLogin} pendingLabel={s.authBackToLogin} dir={dir} />
      </Button>
      <View className="h-2" />
      <AuthTextLink
        label={cooldownLabel ?? s.authSendAgain}
        dir={dir}
        align="center"
        disabled={sendCooldown.active || pending}
        onPress={() => void send(sentTo)}
      />
    </View>
  ) : null;

  const form = (
    <View className="w-full">
      <AuthFormNotice message={formError.message} dir={dir} />

      <AuthEmailField
        {...field("email")}
        s={s}
        dir={dir}
        returnKeyType="done"
        onSubmitEditing={handleSubmit(onSubmit)}
      />

      <View className="h-6" />

      <Button
        onPress={handleSubmit(onSubmit)}
        disabled={pending || !configured || sendCooldown.active || formError.blocked}
        size="lg"
        dir={dir}
      >
        <PendingLabel
          pending={pending}
          label={cooldownLabel ?? s.authSendResetLink}
          pendingLabel={s.authSending}
          dir={dir}
        />
      </Button>

      <AuthTextLink label={s.authBackToLogin} dir={dir} align="center" onPress={backToLogin} />

      {getEnabledSocialProviders().length > 0 ? (
        <Text
          className="mt-2 text-warm-600 dark:text-neutral-400"
          style={{
            fontFamily: "Manrope_400Regular",
            fontSize: 13,
            lineHeight: 20,
            ...textStartStyle(dir === "rtl"),
            writingDirection: dir,
          }}
        >
          {s.authForgotSocialNote}
        </Text>
      ) : null}
    </View>
  );

  return (
    <AuthScreenShell
      locale={locale}
      title={s.authForgotPasswordTitle}
      subtitle={s.authForgotPasswordSubtitle}
      {...authShellDefaults(s)}
      onBack={back}
      unavailableContent={authUnavailableNode(configured, s, dir, continueOffline)}
    >
      {sentPanel ?? form}
    </AuthScreenShell>
  );
}
