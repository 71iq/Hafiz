import { useCallback, useState, type ComponentProps } from "react";
import { ActivityIndicator, Pressable, Text } from "react-native";
import { Eye, EyeOff, Lock, Mail } from "lucide-react-native";
import { FormTextField } from "@/components/ui/FormTextField";
import { AuthUnavailableState, useAuthIconColors, useRevealOnFocus } from "@/components/auth/AuthScreenShell";
import { classifyAuthError, type AuthErrorInfo } from "@/lib/auth/errors";
import { formatNumber } from "@/lib/i18n/count";
import type { UIStrings } from "@/lib/i18n/strings";
import { interpolate } from "@/lib/i18n/useStrings";
import type { Direction } from "@/lib/ui/direction";
import { useCooldown } from "@/components/auth/use-cooldown";

type Locale = "en" | "ar";

/** Seconds in the interface's digits. */
export function formatSeconds(seconds: number, locale: Locale): string {
  return formatNumber(seconds, locale);
}

/**
 * A screen's current server error, mapped to localized copy. Rate limits with an actual retry delay
 * count down and block submission until it ends; without one, the copy says to try again shortly.
 * Raw provider messages never reach the screen.
 */
export function useAuthFormError(s: UIStrings, locale: Locale, scope: "attempts" | "requests") {
  const [info, setInfo] = useState<AuthErrorInfo | null>(null);
  const retry = useCooldown();
  const startRetry = retry.start;

  const report = useCallback(
    (error: unknown) => {
      const next = classifyAuthError(error);
      setInfo(next);
      if (next.kind === "rate-limited" && next.retryAfterSeconds) startRetry(next.retryAfterSeconds);
      return next;
    },
    [startRetry],
  );
  const clear = useCallback(() => setInfo(null), []);

  let message: string | null = null;
  if (info) {
    switch (info.kind) {
      case "rate-limited":
        if (info.retryAfterSeconds === null)
          message = scope === "attempts" ? s.authErrorRateLimited : s.authErrorRequestsLimited;
        else if (retry.active)
          message = interpolate(scope === "attempts" ? s.authErrorRateLimitedIn : s.authErrorRequestsLimitedIn, {
            seconds: formatSeconds(retry.remaining, locale),
          });
        break;
      case "invalid-credentials":
        message = s.authInvalidCredentials;
        break;
      case "email-not-confirmed":
        message = s.authErrorEmailNotConfirmed;
        break;
      case "offline":
        message = s.authErrorOffline;
        break;
      case "weak-password":
        message = s.authErrorWeakPassword;
        break;
      case "browser-unsupported":
        message = s.authResetBrowserUnsupported;
        break;
      default:
        message = s.authErrorGeneric;
    }
  }

  return { kind: info?.kind ?? null, message, report, clear, blocked: retry.active };
}

/** Submit button content: a spinner beside a readable pending label. */
export function PendingLabel({
  pending,
  label,
  pendingLabel,
  dir,
  color = "#FFFFFF",
}: {
  pending: boolean;
  label: string;
  pendingLabel: string;
  dir: Direction;
  color?: string;
}) {
  return (
    <>
      {pending ? <ActivityIndicator size="small" color={color} /> : null}
      <Text
        className="text-center text-white"
        style={{ fontFamily: "Manrope_700Bold", fontSize: 16, writingDirection: dir }}
      >
        {pending ? pendingLabel : label}
      </Text>
    </>
  );
}

export function authUnavailableNode(configured: boolean, s: UIStrings, dir: Direction, onContinue: () => void) {
  if (configured) return undefined;
  return (
    <AuthUnavailableState
      title={s.authUnavailableTitle}
      subtitle={s.authUnavailableSubtitle}
      dir={dir}
      continueLabel={s.authContinueOffline}
      onContinue={onContinue}
    />
  );
}

export function authShellDefaults(s: UIStrings) {
  return {
    appName: s.appName,
    brandHeadline: s.authBrandHeadline,
    backLabel: s.authBack,
    languageLabel: s.authLanguage,
  };
}

export function AuthEmailField({
  s,
  dir,
  autoFocus,
  returnKeyType = "next",
  onSubmitEditing,
  blurOnSubmit,
  ...fieldProps
}: Omit<ComponentProps<typeof FormTextField>, "label" | "dir" | "inputProps"> & {
  s: UIStrings;
  dir: Direction;
  autoFocus?: boolean;
  returnKeyType?: "next" | "done";
  onSubmitEditing?: () => void;
  blurOnSubmit?: boolean;
}) {
  const colors = useAuthIconColors();
  const reveal = useRevealOnFocus();
  return (
    <FormTextField
      {...fieldProps}
      label={s.authEmail}
      dir={dir}
      inputProps={{
        placeholder: s.authEmailPlaceholder,
        keyboardType: "email-address",
        autoCapitalize: "none",
        autoCorrect: false,
        autoComplete: "email",
        textContentType: "emailAddress",
        importantForAutofill: "yes",
        autoFocus,
        returnKeyType,
        onSubmitEditing,
        onFocus: reveal,
        blurOnSubmit,
        startIcon: <Mail size={18} color={colors.muted} />,
      }}
    />
  );
}

export function AuthPasswordField({
  s,
  dir,
  visible,
  onToggleVisible,
  placeholder,
  autoComplete,
  textContentType,
  passwordRules,
  returnKeyType = "done",
  onSubmitEditing,
  blurOnSubmit,
  ...fieldProps
}: Omit<ComponentProps<typeof FormTextField>, "dir" | "inputProps"> & {
  s: UIStrings;
  dir: Direction;
  visible: boolean;
  onToggleVisible: () => void;
  placeholder?: string;
  autoComplete: "current-password" | "new-password";
  textContentType: "password" | "newPassword";
  passwordRules?: string;
  returnKeyType?: "next" | "done";
  onSubmitEditing?: () => void;
  blurOnSubmit?: boolean;
}) {
  const colors = useAuthIconColors();
  const reveal = useRevealOnFocus();
  return (
    <FormTextField
      {...fieldProps}
      dir={dir}
      inputProps={{
        placeholder,
        secureTextEntry: !visible,
        autoCapitalize: "none",
        autoCorrect: false,
        autoComplete,
        textContentType,
        passwordRules,
        importantForAutofill: "yes",
        returnKeyType,
        onSubmitEditing,
        onFocus: reveal,
        blurOnSubmit,
        startIcon: <Lock size={18} color={colors.muted} />,
        endIcon: (
          <Pressable
            onPress={onToggleVisible}
            accessibilityRole="button"
            accessibilityLabel={visible ? s.authHidePassword : s.authShowPassword}
            // 20px icon plus 12px on each side reaches the 44px target.
            hitSlop={12}
          >
            {visible ? <EyeOff size={20} color={colors.muted} /> : <Eye size={20} color={colors.muted} />}
          </Pressable>
        ),
      }}
    />
  );
}
