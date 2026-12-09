import { Platform } from "react-native";
import { startAppOAuth } from "@/lib/auth/oauth";
import { buildInsertUsername, getPasswordResetRedirectTo, useAuthStore } from "@/lib/auth/store";
import { signUpOwnedPassword, supabase } from "@/lib/supabase";
import { readSource } from "../jest/source-contract";

jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: () => true,
  signUpOwnedPassword: jest.fn(),
  supabase: {
    auth: {
      signUp: jest.fn(),
      resend: jest.fn(),
      resetPasswordForEmail: jest.fn(),
      signInWithOAuth: jest.fn(),
    },
  },
}));
jest.mock("expo-web-browser", () => ({ openAuthSessionAsync: jest.fn() }));
jest.mock("expo-linking", () => ({ createURL: () => "hafiz://auth/callback" }));
jest.mock("@/lib/quran-foundation/user", () => ({
  connectQfFromSession: jest.fn(),
  connectQfProviderTokens: jest.fn(),
}));

describe("temporarily disabled account flows", () => {
  const originalEmailFlag = process.env.EXPO_PUBLIC_EMAIL_AUTH_FLOWS_ENABLED;
  const originalSocialFlag = process.env.EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.EXPO_PUBLIC_EMAIL_AUTH_FLOWS_ENABLED = "false";
    process.env.EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS = "none";
  });
  afterAll(() => {
    if (originalEmailFlag === undefined) delete process.env.EXPO_PUBLIC_EMAIL_AUTH_FLOWS_ENABLED;
    else process.env.EXPO_PUBLIC_EMAIL_AUTH_FLOWS_ENABLED = originalEmailFlag;
    if (originalSocialFlag === undefined) delete process.env.EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS;
    else process.env.EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS = originalSocialFlag;
  });

  it("rejects signup, confirmation resend, and recovery without a request", async () => {
    const store = useAuthStore.getState();
    await expect(store.signUp("qa@example.invalid", "password", "qauser", "QA").result).rejects.toThrow(
      "temporarily unavailable",
    );
    await expect(store.resendSignupConfirmation("qa@example.invalid")).rejects.toThrow("temporarily unavailable");
    await expect(store.sendPasswordReset("qa@example.invalid")).rejects.toThrow("temporarily unavailable");
    expect(supabase.auth.signUp).not.toHaveBeenCalled();
    expect(signUpOwnedPassword).not.toHaveBeenCalled();
    expect(supabase.auth.resend).not.toHaveBeenCalled();
    expect(supabase.auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("rejects Google sign-in/linking and providers excluded from the enabled list without a request", async () => {
    await expect(startAppOAuth("google", "sign-in", useAuthStore.getState).result).rejects.toThrow(
      "temporarily unavailable",
    );
    await expect(startAppOAuth("google", "link", useAuthStore.getState).result).rejects.toThrow(
      "temporarily unavailable",
    );
    process.env.EXPO_PUBLIC_SOCIAL_AUTH_PROVIDERS = "google";
    await expect(startAppOAuth("apple", "sign-in", useAuthStore.getState).result).rejects.toThrow(
      "temporarily unavailable",
    );
    await expect(startAppOAuth("facebook", "sign-in", useAuthStore.getState).result).rejects.toThrow(
      "temporarily unavailable",
    );
    expect(supabase.auth.signInWithOAuth).not.toHaveBeenCalled();
  });
});

describe("password reset redirect and provider signup username fallback", () => {
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  afterEach(() => {
    jest.restoreAllMocks();
    if (originalLocation) Object.defineProperty(globalThis, "location", originalLocation);
    else Reflect.deleteProperty(globalThis, "location");
  });

  it.each(["android", "ios"] as const)("sends %s users to the web reset page", (platform) => {
    jest.replaceProperty(Platform, "OS", platform);
    expect(getPasswordResetRedirectTo()).toBe("https://hafizquran.app/auth/reset-password");
  });

  it("keeps the current web origin for password reset redirects", () => {
    jest.replaceProperty(Platform, "OS", "web");
    Object.defineProperty(globalThis, "location", { configurable: true, value: { origin: "http://localhost:8081" } });
    expect(getPasswordResetRedirectTo()).toBe("http://localhost:8081/auth/reset-password");
  });

  it("matches the DB trigger fallback username (user_ + 8 hex digits) when provider handle is absent", () => {
    const migration = readSource("supabase/migrations/20261117213000_provider_signup_username.sql");
    expect(migration).toContain("account_hex text := replace(NEW.id::text, '-', '');");
    expect(migration).toContain("'user_' || left(account_hex, 8)");
    const user = {
      id: "11111111-2222-3333-4444-555555555555",
      email: "someone@example.com",
      user_metadata: { full_name: "Real Name", email: "someone@example.com" },
    } as unknown as Parameters<typeof buildInsertUsername>[0];
    expect(buildInsertUsername(user)).toBe("user_11111111");
  });
});
