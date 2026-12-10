import { useEffect, useMemo, useRef, useState } from "react";
import { TextInput, View } from "react-native";
import { Redirect, useRouter, useNavigation } from "expo-router";
import { z } from "zod";
import { useZodForm } from "@/lib/ui/use-zod-form";
import { isSupabaseConfigured } from "@/lib/supabase";
import { isEmailAuthFlowsEnabled } from "@/lib/auth/config";
import { useAuthStore } from "@/lib/auth/store";
import { usePasswordRecovery } from "@/lib/auth/password-recovery";
import { strings } from "@/lib/i18n/strings";
import type { UIStrings } from "@/lib/i18n/strings";
import { useAppLanguage } from "@/lib/i18n/useStrings";
import { classifyAuthError } from "@/lib/auth/errors";
import { Button } from "@/components/ui/Button";
import { AuthFormNotice, AuthScreenShell } from "@/components/auth/AuthScreenShell";
import { AuthPasswordField, authShellDefaults, authUnavailableNode, PendingLabel } from "@/components/auth/auth-messages";
import { useAuthReturn } from "@/components/auth/use-auth-return";
import type { Direction } from "@/lib/ui/direction";

type ResetPasswordForm = {
  password: string;
  confirmPassword: string;
};

function createResetPasswordSchema(s: UIStrings) {
  return z
    .object({
      password: z.string().min(6, s.authValidationPasswordMin),
      confirmPassword: z.string().min(6, s.authValidationPasswordMin),
    })
    .refine((data) => data.password === data.confirmPassword, {
      path: ["confirmPassword"],
      message: s.authValidationPasswordsMismatch,
    });
}

// Provider messages stay out of the notice; each known failure has localized copy.
function passwordResetErrorMessage(error: unknown, strings: UIStrings): string {
  switch (classifyAuthError(error).kind) {
    case "browser-unsupported":
      return strings.authResetBrowserUnsupported;
    case "rate-limited":
      return strings.authErrorRequestsLimited;
    case "offline":
      return strings.authErrorOffline;
    case "weak-password":
      return strings.authErrorWeakPassword;
    default:
      return strings.authErrorGeneric;
  }
}

export default function ResetPasswordScreen() {
  if (!isEmailAuthFlowsEnabled()) return <Redirect href="/auth/login" />;
  return <RecoveryForm />;
}

function RecoveryForm() {
  const { formKey } = usePasswordRecovery();
  return <ResetPasswordFormScreen key={formKey} />;
}

function ResetPasswordFormScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  const locale = useAppLanguage();
  const dir: Direction = locale === "ar" ? "rtl" : "ltr";
  const s = strings[locale];
  const schema = useMemo(() => createResetPasswordSchema(s), [s]);
  const isLoading = useAuthStore((value) => value.isLoading);
  const recovery = usePasswordRecovery();
  const { attach, leave } = recovery;
  useEffect(() => {
    attach();
    return navigation.addListener("beforeRemove", leave);
  }, [navigation, attach, leave]);
  const { back, continueOffline } = useAuthReturn({ ownsReturn: false });
  const ready = recovery.state.kind === "ready";
  const checking = recovery.state.kind === "idle" || recovery.state.kind === "preparing";
  const passwordBusy = ["saving", "signing-out", "finished"].includes(recovery.state.kind);
  const success = recovery.state.kind === "signing-out" || recovery.state.kind === "finished";
  const invalid = recovery.state.kind === "invalid";
  const message =
    recovery.state.kind === "failed"
      ? passwordResetErrorMessage(recovery.state.error, s)
      : recovery.state.kind === "ready" && recovery.state.error
        ? passwordResetErrorMessage(recovery.state.error, s)
        : invalid
          ? s.authResetLinkInvalid
          : success
            ? s.authPasswordUpdated
            : checking
              ? s.authResetChecking
              : null;
  const messageType = success ? "success" : checking ? "info" : "error";
  // An expired or invalid link offers a new one instead of a dead end.
  const requestNewLink =
    invalid || recovery.state.kind === "failed"
      ? { label: s.authResetRequestNew, onPress: () => router.replace("/auth/forgot-password") }
      : null;
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [confirmPasswordVisible, setConfirmPasswordVisible] = useState(false);
  const configured = isSupabaseConfigured();
  const confirmPasswordRef = useRef<TextInput>(null);

  const { field, handleSubmit } = useZodForm<ResetPasswordForm>({
    schema,
    defaultValues: { password: "", confirmPassword: "" },
  });

  const onSubmit = async (data: ResetPasswordForm) => {
    setPasswordVisible(false);
    setConfirmPasswordVisible(false);
    await recovery.submit(data.password);
  };

  return (
    <AuthScreenShell
      locale={locale}
      title={s.authResetPasswordTitle}
      subtitle={configured ? s.authResetPasswordSubtitle : s.authUnavailableSubtitle}
      {...authShellDefaults(s)}
      onBack={back}
      unavailableContent={authUnavailableNode(configured, s, dir, continueOffline)}
    >
      <View className="w-full">
        <AuthFormNotice message={message} tone={messageType} dir={dir} action={requestNewLink} />

        <AuthPasswordField
          {...field("password")}
          s={s}
          label={s.authNewPassword}
          hint={s.authPasswordMinHint}
          dir={dir}
          visible={passwordVisible}
          onToggleVisible={() => setPasswordVisible((current) => !current)}
          autoComplete="new-password"
          textContentType="newPassword"
          passwordRules="minlength: 6;"
          returnKeyType="next"
          onSubmitEditing={() => confirmPasswordRef.current?.focus()}
          blurOnSubmit={false}
        />

        <View className="h-4" />

        <AuthPasswordField
          {...field("confirmPassword")}
          s={s}
          label={s.authConfirmPassword}
          dir={dir}
          inputRef={confirmPasswordRef}
          visible={confirmPasswordVisible}
          onToggleVisible={() => setConfirmPasswordVisible((current) => !current)}
          autoComplete="new-password"
          textContentType="newPassword"
          onSubmitEditing={handleSubmit(onSubmit)}
        />

        <View className="h-7" />

        <Button onPress={handleSubmit(onSubmit)} disabled={isLoading || passwordBusy || !ready} size="lg" dir={dir}>
          <PendingLabel
            pending={isLoading || passwordBusy}
            label={s.authUpdatePassword}
            pendingLabel={s.authSaving}
            dir={dir}
          />
        </Button>
      </View>
    </AuthScreenShell>
  );
}
