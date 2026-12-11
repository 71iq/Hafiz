export type CredentialCheckResult = "confirmed" | "cancelled" | "unavailable";

// Web has no native biometric/PIN lock module; return unavailable without bundling expo-local-authentication.
export async function confirmDeviceCredential(_prompt: string, _cancel: string): Promise<CredentialCheckResult> {
  return "unavailable";
}
