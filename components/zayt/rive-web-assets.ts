import { Asset } from "expo-asset";
import { Alignment, decodeImage, Fit, Layout, Rive, RuntimeLoader, type ImageAsset } from "@rive-app/react-webgl2";

export { Alignment, decodeImage, Fit, Layout, Rive, type ImageAsset };

export const zaytRiveUri = Asset.fromModule(require("@/assets/zayt/zayt.riv")).uri;
RuntimeLoader.setWasmUrl(Asset.fromModule(require("@rive-app/webgl2/rive.wasm")).uri);
RuntimeLoader.setWasmFallbackUrl(Asset.fromModule(require("@rive-app/webgl2/rive_fallback.wasm")).uri);

// Preserve offline remounts while bounding retained ArrayBuffer memory across long sessions.
// Store compressed bytes, never live WebGL textures.
const MAX_CACHED_ASSETS = 6;
const MAX_CACHED_BYTES = 8 * 1024 * 1024;
type CachedAsset = { promise: Promise<ArrayBuffer>; bytes: number };
const cache = new Map<number, CachedAsset>();
let cachedBytes = 0;

function evictExcess(keepKey: number): void {
  for (const [key, entry] of cache) {
    if (cache.size <= MAX_CACHED_ASSETS && cachedBytes <= MAX_CACHED_BYTES) break;
    if (key === keepKey) continue;
    cache.delete(key);
    cachedBytes -= entry.bytes;
  }
}

export function loadZaytBytes(source: number): Promise<ArrayBuffer> {
  const existing = cache.get(source);
  if (existing) {
    // Refresh LRU order.
    cache.delete(source);
    cache.set(source, existing);
    return existing.promise;
  }
  const entry: CachedAsset = {
    bytes: 0,
    promise: fetch(Asset.fromModule(source).uri)
      .then((response) => {
        if (!response.ok) throw new Error(`Zayt asset HTTP ${response.status}`);
        return response.arrayBuffer();
      })
      .then((buffer) => {
        if (cache.get(source) === entry) {
          entry.bytes = buffer.byteLength;
          cachedBytes += entry.bytes;
          evictExcess(source);
        }
        return buffer;
      })
      .catch((error) => {
        if (cache.get(source) === entry) {
          cache.delete(source);
          cachedBytes -= entry.bytes;
        }
        throw error;
      }),
  };
  cache.set(source, entry);
  evictExcess(source);
  return entry.promise;
}
