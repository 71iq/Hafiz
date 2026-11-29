import { Asset } from "expo-asset";
import { RuntimeLoader } from "@rive-app/react-webgl2";

export const zaytRiveUri = Asset.fromModule(require("@/assets/zayt/zayt.riv")).uri;
RuntimeLoader.setWasmUrl(Asset.fromModule(require("@rive-app/webgl2/rive.wasm")).uri);
RuntimeLoader.setWasmFallbackUrl(Asset.fromModule(require("@rive-app/webgl2/rive_fallback.wasm")).uri);

// Preserve offline remounts. Store compressed bytes, never live WebGL textures.
const cache = new Map<number, Promise<ArrayBuffer>>();
export function loadZaytBytes(source: number): Promise<ArrayBuffer> {
  const pending = cache.get(source);
  if (pending) return pending;
  const bytes = fetch(Asset.fromModule(source).uri)
    .then((response) => {
      if (!response.ok) throw new Error(`Zayt asset HTTP ${response.status}`);
      return response.arrayBuffer();
    })
    .catch((error) => {
      cache.delete(source);
      throw error;
    });
  cache.set(source, bytes);
  return bytes;
}
