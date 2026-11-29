import { Asset } from "expo-asset";
import { RuntimeLoader } from "@rive-app/react-webgl2";

// Expo exports all three at content-hashed, same-origin URLs, including the WASM fallback.
export const zaytRiveUri = Asset.fromModule(require("@/assets/zayt/zayt.riv")).uri;
RuntimeLoader.setWasmUrl(Asset.fromModule(require("@rive-app/webgl2/rive.wasm")).uri);
RuntimeLoader.setWasmFallbackUrl(Asset.fromModule(require("@rive-app/webgl2/rive_fallback.wasm")).uri);

// A second card can mount after connectivity has gone away. Keep the downloaded file
// for the page lifetime while each Rive view owns its own artboard and input state.
let rigBytes: Promise<ArrayBuffer> | undefined;
export function loadZaytBytes(): Promise<ArrayBuffer> {
  return (rigBytes ??= fetch(zaytRiveUri)
    .then((response) => {
      if (!response.ok) throw new Error(`Zayt asset HTTP ${response.status}`);
      return response.arrayBuffer();
    })
    .catch((error) => {
      rigBytes = undefined;
      throw error;
    }));
}
