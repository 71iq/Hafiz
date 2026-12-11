import { isQfContentEnabled } from "@/lib/quran-foundation/config";
import { fetchQfAyahAudio, fetchQfReciters } from "@/lib/quran-foundation/content";
import {
  beginQfOAuthConnection,
  completeQfOAuthConnection,
  getQfConnectionStatus,
  getQfLinkedIdentityState,
  invokeQfUser,
} from "@/lib/quran-foundation/user";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";

const mockGetUserIdentities = jest.fn();
jest.mock("@/lib/quran-foundation/config", () => ({ isQfContentEnabled: jest.fn() }));
jest.mock("@/lib/quran-foundation/recitations", () => ({ DEFAULT_RECITATION_ID: 42 }));
jest.mock("@/lib/supabase", () => ({
  isSupabaseConfigured: jest.fn(),
  supabase: {
    functions: { invoke: jest.fn() },
    auth: { getUserIdentities: () => mockGetUserIdentities() },
  },
}));

const enabled = jest.mocked(isQfContentEnabled);
const configured = jest.mocked(isSupabaseConfigured);
const invoke = jest.mocked(supabase.functions.invoke);

beforeEach(() => {
  jest.clearAllMocks();
  configured.mockReturnValue(true);
  enabled.mockReturnValue(false);
});

describe("Quran Foundation content feature gate", () => {
  it.each([
    ["audio", () => fetchQfAyahAudio(2, 255)],
    ["reciters", () => fetchQfReciters("ar")],
  ])("returns not_configured for disabled %s content without invoking Supabase", async (_name, request) => {
    await expect(request()).resolves.toMatchObject({ ok: false, code: "not_configured" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("invokes qf-content when enabled and serves known public recitations from CDN when disabled", async () => {
    await expect(fetchQfAyahAudio(2, 255, 7)).resolves.toMatchObject({
      ok: true,
      recitationId: 7,
      verseKey: "2:255",
      audio: { url: "https://verses.quran.foundation/Alafasy/mp3/002255.mp3" },
    });
    await expect(fetchQfAyahAudio(1, 1, 6)).resolves.toMatchObject({
      audio: { url: "https://mirrors.quranicaudio.com/everyayah/Husary_64kbps/001001.mp3" },
    });
    expect(invoke).not.toHaveBeenCalled();

    enabled.mockReturnValue(true);
    invoke.mockResolvedValue({
      data: {
        ok: true,
        recitationId: 42,
        verseKey: "2:255",
        audio: { url: "https://cdn.example/audio.mp3" },
        fetchedAt: "2026-10-14T00:00:00.000Z",
      },
      error: null,
    });
    await expect(fetchQfAyahAudio(2, 255)).resolves.toMatchObject({ ok: true, recitationId: 42 });
    expect(invoke).toHaveBeenCalledWith("qf-content", {
      body: { action: "audio-ayah", surah: 2, ayah: 255, recitationId: 42 },
    });

    for (const badAudioUrl of ["javascript:alert(1)", "http://insecure.example/a.mp3", "//evil.example/a.mp3"]) {
      invoke.mockResolvedValueOnce({
        data: { ok: true, recitationId: 42, verseKey: "2:256", audio: { url: badAudioUrl }, fetchedAt: "2026-10-14T00:00:00.000Z" },
        error: null,
      });
      await expect(fetchQfAyahAudio(2, 256)).resolves.toMatchObject({ ok: false, code: "upstream" });
    }
  });
});

describe("RF-193 Quran Foundation user responses", () => {
  const UPSTREAM = { ok: false, code: "upstream", message: "Quran Foundation sync is unavailable." };
  const reply = (data: unknown, error: unknown = null) => invoke.mockResolvedValueOnce({ data, error } as never);

  it("passes valid replies and failed-call error bodies through unchanged and reads linked identities", async () => {
    const status = { ok: true, status: "connected", env: "production", connectedAt: "2026-01-01T00:00:00Z" };
    reply(status);
    await expect(getQfConnectionStatus()).resolves.toEqual(status);

    for (const valid of [
      { ok: true, status: "disconnected" },
      { ok: true, status: "needs_reauth", env: "prelive", connectedAt: null, updatedAt: null },
      { ok: false, code: "needs_reauth", message: "Reconnect Quran Foundation." },
    ]) {
      reply(valid);
      await expect(getQfConnectionStatus()).resolves.toEqual(valid);
    }

    const begin = { ok: true, authorizationUrl: "https://auth.example.invalid/x", expiresAt: "2026-01-01T00:10:00Z" };
    reply(begin);
    await expect(beginQfOAuthConnection("hafiz://auth/qf-callback")).resolves.toEqual(begin);

    const complete = { ok: true, status: "connected", connectedAt: "2026-01-01T00:00:00Z" };
    reply(complete);
    await expect(completeQfOAuthConnection("code", "state", "hafiz://auth/qf-callback")).resolves.toEqual(complete);

    const errBody = { ok: false, code: "not_connected", message: "Connect Quran Foundation first." };
    invoke.mockResolvedValueOnce({ data: null, error: { context: { json: async () => errBody } } });
    await expect(invokeQfUser({ action: "status" })).resolves.toEqual(errBody);

    mockGetUserIdentities.mockResolvedValueOnce({
      data: { identities: [{ provider: "google" }, { provider: "custom:quran-foundation" }] },
      error: null,
    });
    await expect(getQfLinkedIdentityState()).resolves.toEqual({ linked: true });
    mockGetUserIdentities.mockResolvedValueOnce({ data: null, error: { message: "expired" } });
    await expect(getQfLinkedIdentityState()).resolves.toEqual({ linked: false });
  });

  it("replaces malformed status, begin, complete, and error payloads with UPSTREAM", async () => {
    for (const badStatus of [
      { ok: true, status: "paused" },
      { ok: true },
      { ok: true, status: "connected", connectedAt: 5 },
    ]) {
      reply(badStatus);
      await expect(getQfConnectionStatus()).resolves.toEqual(UPSTREAM);
    }

    reply({ ok: true, authorizationUrl: 5, expiresAt: "2026-01-01T00:10:00Z" });
    await expect(beginQfOAuthConnection("hafiz://auth/qf-callback")).resolves.toEqual(UPSTREAM);
    for (const badUrl of [
      "javascript:alert(1)",
      "data:text/html,<h1>x</h1>",
      "http://oauth.example.invalid/auth",
      "//evil.example/auth",
      "https://user:pass@oauth.example.invalid/auth",
    ]) {
      reply({ ok: true, authorizationUrl: badUrl, expiresAt: "2026-01-01T00:10:00Z" });
      await expect(beginQfOAuthConnection("hafiz://auth/qf-callback")).resolves.toEqual(UPSTREAM);
    }

    reply({ ok: true, status: "connected" });
    await expect(completeQfOAuthConnection("code", "state", "hafiz://auth/qf-callback")).resolves.toEqual(UPSTREAM);

    for (const badErr of [{ ok: false, code: "teapot", message: "x" }, { ok: false, code: "forbidden" }]) {
      reply(badErr);
      await expect(invokeQfUser({ action: "status" })).resolves.toEqual(UPSTREAM);
      invoke.mockResolvedValueOnce({ data: null, error: { context: { json: async () => badErr } } });
      await expect(invokeQfUser({ action: "status" })).resolves.toEqual(UPSTREAM);
    }
  });
});
