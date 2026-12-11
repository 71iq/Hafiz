export type CredentialCheckResult = "confirmed" | "cancelled" | "unavailable";

export async function confirmDeviceCredential(prompt: string, cancel: string): Promise<CredentialCheckResult> {
  // Expo resolves the native module on first use, including on installations without a credential.
  const auth = require("expo-local-authentication") as typeof import("expo-local-authentication");
  if ((await auth.getEnrolledLevelAsync()) < auth.SecurityLevel.SECRET) return "unavailable";
  const result = await auth.authenticateAsync({
    promptMessage: prompt,
    cancelLabel: cancel,
    disableDeviceFallback: false,
  });
  if (result.success) return "confirmed";
  return ["user_cancel", "system_cancel", "app_cancel"].includes(result.error) ? "cancelled" : "unavailable";
}
