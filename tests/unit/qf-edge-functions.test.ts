import vm from "node:vm";
import ts from "typescript";
import { decodeBase64, decrypt, decryptStoredToken, encodeBase64, encrypt, importEncryptionKey } from "@/supabase/functions/qf-user/token-crypto";
import { readSource } from "../jest/source-contract";

describe("Quran Foundation stored token decryption", () => {
  const randomKey = () => importEncryptionKey(encodeBase64(crypto.getRandomValues(new Uint8Array(32))));

  it("reads a token stored under the current key and requires reconnection for replaced keys or bad formats", async () => {
    const key = await randomKey();
    const markNeedsReauth = jest.fn(async () => {});
    const stored = await encrypt(key, "sample-access-token");
    await expect(decryptStoredToken(key, stored, markNeedsReauth)).resolves.toBe("sample-access-token");
    expect(markNeedsReauth).not.toHaveBeenCalled();

    const newKey = await randomKey();
    await expect(decryptStoredToken(newKey, stored, markNeedsReauth)).rejects.toThrow(/^needs_reauth$/);
    expect(markNeedsReauth).toHaveBeenCalledTimes(1);

    for (const bad of [
      "v0:abc:def",
      "v1:***:***",
      `${stored}:extra`,
      `v1:${encodeBase64(new Uint8Array(8))}:${encodeBase64(new Uint8Array(32))}`,
    ]) {
      const mark = jest.fn(async () => {});
      await expect(decryptStoredToken(key, bad, mark)).rejects.toThrow(/^needs_reauth$/);
      expect(mark).toHaveBeenCalledTimes(1);
    }
  });
});

describe("qf-content upstream timeout handling", () => {
  const script = ts.transpileModule(readSource("supabase/functions/qf-content/index.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;

  type Handler = (request: Request) => Promise<Response>;
  function startFunction(upstream: (url: string) => Promise<Response> | "stall") {
    let handler: Handler | null = null;
    const timeouts: number[] = [],
      requested: string[] = [];
    const env: Record<string, string> = {
      QF_CONTENT_CLIENT_ID: "synthetic-client",
      QF_CONTENT_CLIENT_SECRET: "synthetic-secret",
      QF_CONTENT_ENV: "prelive",
    };
    vm.runInNewContext(script, {
      Deno: { serve: (next: Handler) => void (handler = next), env: { get: (name: string) => env[name] } },
      AbortSignal: {
        timeout: (ms: number) => {
          timeouts.push(ms);
          return AbortSignal.timeout(20);
        },
      },
      fetch: (url: string, init: { signal?: AbortSignal }) => {
        requested.push(url);
        const answer = upstream(url);
        if (answer !== "stall") return answer;
        return new Promise<Response>((_res, rej) => init.signal?.addEventListener("abort", () => rej(init.signal?.reason)));
      },
      Response,
      URL,
      URLSearchParams,
      btoa,
      console: { warn: () => {} },
      Date,
      JSON,
      Number,
      Promise,
      Error,
      encodeURIComponent,
    });
    return {
      call: async (body: unknown) => {
        const res = await handler!({ method: "POST", json: async () => body } as unknown as Request);
        return { status: res.status, body: await res.json() };
      },
      callRaw: async (raw: string) => {
        const res = await handler!({ method: "POST", text: async () => raw } as unknown as Request);
        return { status: res.status, body: await res.json() };
      },
      timeouts,
      requested,
    };
  }

  const token = () => Promise.resolve(Response.json({ access_token: "synthetic-token", expires_in: 3600 }));

  it("returns 502 on stalled token or content fetch and serves the next request after recovery", async () => {
    const fn1 = startFunction(() => "stall");
    expect(await fn1.call({ action: "audio-reciter-lookup", language: "en" })).toEqual({
      status: 502,
      body: { ok: false, code: "upstream", message: "Quran Foundation content is temporarily unavailable." },
    });
    expect(fn1.timeouts).toEqual([10_000]);

    let stalled = true;
    const fn2 = startFunction((url) => {
      if (url.includes("/oauth2/token")) return token();
      if (stalled) return "stall";
      return Promise.resolve(Response.json({ audio_files: [{ verse_key: "2:255", url: "Alafasy/mp3/002255.mp3", format: "mp3" }] }));
    });
    expect((await fn2.call({ action: "audio-ayah", surah: 2, ayah: 255 })).status).toBe(502);
    stalled = false;
    const second = await fn2.call({ action: "audio-ayah", surah: 2, ayah: 255 });
    expect(second.status).toBe(200);
    expect(second.body.audio.url).toBe("https://verses.quran.foundation/Alafasy/mp3/002255.mp3");
    expect(fn2.timeouts).toEqual([10_000, 10_000, 10_000]);
    expect(fn2.requested).toHaveLength(3);
  });

  it("rejects non-object JSON, oversized bodies, unbounded recitationId, and unsafe upstream audio URLs", async () => {
    const fn = startFunction((url) => {
      if (url.includes("/oauth2/token")) return token();
      if (url.includes("by_ayah/2%3A2")) {
        return Promise.resolve(Response.json({ audio_files: [{ verse_key: "2:2", url: "http://insecure.example/a.mp3" }] }));
      }
      if (url.includes("by_ayah/2%3A3")) {
        return Promise.resolve(Response.json({ audio_files: [{ verse_key: "2:3", url: "javascript:alert(1)" }] }));
      }
      return Promise.resolve(Response.json({ audio_files: [{ verse_key: "2:4", url: "https://verses.quran.foundation/ok.mp3" }] }));
    });
    expect((await fn.call(null)).status).toBe(400);
    expect((await fn.call([])).status).toBe(400);
    expect((await fn.callRaw("x".repeat(20_000))).status).toBe(413);
    expect((await fn.call({ action: "audio-ayah", surah: 2, ayah: 1, recitationId: 100_000 })).status).toBe(503);
    expect((await fn.call({ action: "audio-ayah", surah: 2, ayah: 2 })).status).toBe(502);
    expect((await fn.call({ action: "audio-ayah", surah: 2, ayah: 3 })).status).toBe(502);
    const ok = await fn.call({ action: "audio-ayah", surah: 2, ayah: 4 });
    expect(ok.status).toBe(200);
    expect(ok.body.audio.url).toBe("https://verses.quran.foundation/ok.mp3");
  });
});

describe("qf-user security hardening: atomic OAuth state consumption, bounds, and headers", () => {
  const script = ts.transpileModule(readSource("supabase/functions/qf-user/index.ts"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;

  it("consumes OAuth state atomically before code exchange, sanitizes returnTo, bounds inputs, and sets no-store", async () => {
    const rawKey = encodeBase64(crypto.getRandomValues(new Uint8Array(32)));
    const cryptoKey = await importEncryptionKey(rawKey);
    const encryptedVerifier = await encrypt(cryptoKey, "synthetic-verifier-123");
    let stateConsumed = false;
    const insertedStates: Record<string, unknown>[] = [];
    let tokenExchanges = 0;

    type Handler = (request: Request) => Promise<Response>;
    let handler: Handler | null = null;
    const env: Record<string, string> = {
      QF_USER_CLIENT_ID: "synthetic-client",
      QF_USER_CLIENT_SECRET: "synthetic-secret",
      QF_USER_ENV: "prelive",
      SUPABASE_URL: "https://api.example.invalid",
      SUPABASE_ANON_KEY: "anon-key",
      SUPABASE_SERVICE_ROLE_KEY: "service-key",
      QF_TOKEN_ENCRYPTION_KEY: rawKey,
      QF_USER_REDIRECT_URIS: "https://hafizquran.app/auth/qf-callback",
    };

    const makeMockSupabase = () => ({
      auth: {
        getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }),
      },
      from: (table: string) => {
        if (table === "qf_oauth_states") {
          return {
            insert: async (row: Record<string, unknown>) => {
              insertedStates.push(row);
              return { error: null };
            },
            update: (_patch: Record<string, unknown>) => {
              const filters: Record<string, unknown> = {};
              const chain = {
                eq: (k: string, v: unknown) => { filters[k] = v; return chain; },
                is: (k: string, v: unknown) => { filters[`is:${k}`] = v; return chain; },
                gt: (k: string, v: unknown) => { filters[`gt:${k}`] = v; return chain; },
                select: () => chain,
                maybeSingle: async () => {
                  if (
                    stateConsumed ||
                    filters.state !== "valid-state" ||
                    filters.user_id !== "user-1" ||
                    filters["is:consumed_at"] !== null
                  ) {
                    return { data: null, error: null };
                  }
                  stateConsumed = true;
                  return {
                    data: {
                      state: "valid-state",
                      user_id: "user-1",
                      code_verifier_ciphertext: encryptedVerifier,
                      nonce: null,
                      redirect_uri: "https://hafizquran.app/auth/qf-callback",
                      return_to: null,
                      expires_at: "2099-01-01T00:00:00.000Z",
                      consumed_at: new Date().toISOString(),
                    },
                    error: null,
                  };
                },
              };
              return chain;
            },
          };
        }
        return {
          upsert: async () => ({ error: null }),
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
        };
      },
    });

    const tokenCryptoMod = {
      importEncryptionKey,
      encrypt,
      decrypt,
      decryptStoredToken,
      encodeBase64,
      decodeBase64,
    };

    vm.runInNewContext(script, {
      Deno: { serve: (next: Handler) => void (handler = next), env: { get: (k: string) => env[k] } },
      AbortSignal,
      crypto: globalThis.crypto,
      TextEncoder,
      TextDecoder,
      Uint8Array,
      URL,
      URLSearchParams,
      Response,
      Date,
      JSON,
      Number,
      Math,
      Promise,
      Error,
      Array,
      Object,
      String,
      btoa,
      atob,
      encodeURIComponent,
      console: { warn: () => {} },
      fetch: async (url: string) => {
        if (url.includes("/oauth2/token")) {
          tokenExchanges += 1;
          return Response.json({ access_token: "tok", refresh_token: "ref", expires_in: 3600 });
        }
        return Response.json({});
      },
      require: (id: string) => {
        if (id.includes("@supabase/supabase-js")) return { createClient: makeMockSupabase };
        if (id === "./token-crypto.ts") return tokenCryptoMod;
        throw new Error(`Unexpected require ${id}`);
      },
      exports: {},
    });

    const call = async (body: unknown, raw?: string) => {
      const text = raw ?? JSON.stringify(body);
      const res = await handler!({
        method: "POST",
        headers: new Headers({ Authorization: "Bearer user-jwt" }),
        text: async () => text,
      } as unknown as Request);
      return { status: res.status, headers: res.headers, body: await res.json() };
    };

    // Oversized / non-object JSON rejected
    expect((await call(null)).status).toBe(400);
    expect((await call(undefined, "x".repeat(70_000))).status).toBe(413);

    // Unsafe returnTo stripped to null; safe path kept
    const beginUnsafe = await call({
      action: "begin-oauth",
      redirectUri: "https://hafizquran.app/auth/qf-callback",
      returnTo: "//evil.example/steal",
    });
    expect(beginUnsafe.status).toBe(200);
    expect(beginUnsafe.headers.get("Cache-Control")).toBe("no-store");
    expect(insertedStates[0]?.return_to).toBeNull();

    // Concurrent replay of complete-oauth can succeed at most once
    const [r1, r2] = await Promise.all([
      call({ action: "complete-oauth", code: "c1", state: "valid-state", redirectUri: "https://hafizquran.app/auth/qf-callback" }),
      call({ action: "complete-oauth", code: "c1", state: "valid-state", redirectUri: "https://hafizquran.app/auth/qf-callback" }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 400]);
    expect(tokenExchanges).toBe(1);

    // Input bounds on bookmarks, notes, and connect expiry
    expect((await call({ action: "upsert-bookmark", bookmark: { surah: 115, ayah: 1 } })).status).toBe(400);
    expect((await call({ action: "create-note", note: { body: "123456", ranges: Array.from({ length: 51 }, () => "1:1") } })).status).toBe(400);
    expect((await call({ action: "connect", providerAccessToken: "tok", expiresAt: "not-a-date" })).status).toBe(400);

    // Out-of-range JWT exp does not throw RangeError
    const badExpJwt = `e30.${Buffer.from(JSON.stringify({ exp: 1e20 })).toString("base64url")}.sig`;
    expect((await call({ action: "connect", providerAccessToken: badExpJwt })).status).toBe(200);
  });
});
