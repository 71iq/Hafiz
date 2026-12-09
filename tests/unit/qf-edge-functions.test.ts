/**
 * @jest-environment node
 */
import vm from "node:vm";
import ts from "typescript";
import { decryptStoredToken, encodeBase64, encrypt, importEncryptionKey } from "@/supabase/functions/qf-user/token-crypto";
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

    for (const bad of ["v0:abc:def", "v1:***:***"]) {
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
});
