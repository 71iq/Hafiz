import type { Session, User } from "@supabase/supabase-js";

export function makeSession(
  index: number,
  revision = 0,
  seconds = 3600,
  providerTokens?: { accessToken: string; refreshToken?: string },
): Session & { provider_token?: string; provider_refresh_token?: string } {
  const user: User = {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    created_at: "2026-01-01",
  };
  const exp = Math.floor(Date.now() / 1000) + seconds;
  const payload = {
    sub: user.id,
    session_id: `10000000-0000-4000-8000-${String(index + revision * 100).padStart(12, "0")}`,
    exp,
  };
  return {
    user,
    access_token: [{ alg: "HS256" }, payload, "synthetic"]
      .map((value) => Buffer.from(JSON.stringify(value)).toString("base64url"))
      .join("."),
    refresh_token: `synthetic-refresh-${index}-${revision}`,
    token_type: "bearer",
    expires_in: seconds,
    expires_at: exp,
    ...(providerTokens
      ? { provider_token: providerTokens.accessToken, provider_refresh_token: providerTokens.refreshToken }
      : {}),
  };
}

export function sameSessionRefresh(initial: Session): Session {
  const parts = initial.access_token.split(".");
  const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString());
  payload.exp = Math.floor(Date.now() / 1000) + 3600;
  payload.rotation = 1;
  parts[1] = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return {
    ...initial,
    access_token: parts.join("."),
    refresh_token: "synthetic-rotated-refresh",
    expires_in: 3600,
    expires_at: payload.exp,
  };
}

export function makeProfile(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    username: id,
    display_name: null,
    avatar_url: null,
    bio: null,
    country: null,
    created_at: "2026-01-01",
    ...overrides,
  };
}
