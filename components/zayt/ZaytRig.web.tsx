import { useEffect, useRef, useState } from "react";
import { loadZaytBytes } from "./rive-web-assets";
import { Alignment, Fit, Layout, Rive } from "@rive-app/react-webgl2";
import { ZAYT_MACHINE } from "@/lib/zayt/machine";
import type { ZaytRigProps } from "./rig-types";

const layout = new Layout({ fit: Fit.Contain, alignment: Alignment.Center });

export default function ZaytRig({ onReady, onError }: ZaytRigProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [buffer, setBuffer] = useState<ArrayBuffer | null>(null);
  useEffect(() => {
    let mounted = true;
    loadZaytBytes().then(
      (bytes) => {
        if (mounted) setBuffer(bytes);
      },
      () => {
        if (mounted) onError();
      },
    );
    return () => {
      mounted = false;
    };
  }, [onError]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !buffer) return;
    let active = true;
    let readyFrame = 0;
    let loaded = false;
    const player = new Rive({
      canvas,
      // Embedded image textures can be finalized after this canvas unmounts. Keep their GL context alive.
      useOffscreenRenderer: true,
      shouldDisableRiveListeners: true,
      buffer,
      enableRiveAssetCDN: false,
      layout,
      stateMachines: ZAYT_MACHINE,
      autoplay: true,
      onLoad: () => {
        if (active) {
          player.resizeDrawingSurfaceToCanvas();
          loaded = true;
        }
      },
      onLoadError: () => {
        if (active) onError();
      },
      onAdvance: () => {
        if (!active || !loaded || readyFrame) return;
        readyFrame = requestAnimationFrame(() => {
          if (!active) return;
          const inputs = new Map(player.stateMachineInputs(ZAYT_MACHINE).map((input) => [input.name, input]));
          const input = (name: string) => {
            const found = inputs.get(name);
            if (!found) throw new Error(`Missing Zayt input ${name}`);
            return found;
          };
          onReady({
            setLook(posture, dark, sparkle) {
              input("posture").value = posture;
              input("dark").value = dark;
              input("sparkle").value = sparkle;
            },
            fire: (name) => input(name).fire(),
          });
        });
      },
    });
    const resize = new ResizeObserver(() => {
      if (loaded) player.resizeDrawingSurfaceToCanvas();
    });
    resize.observe(canvas);
    canvas.addEventListener("webglcontextlost", onError);
    return () => {
      active = false;
      cancelAnimationFrame(readyFrame);
      resize.disconnect();
      canvas.removeEventListener("webglcontextlost", onError);
      player.cleanup();
    };
  }, [buffer, onReady, onError]);
  return <canvas ref={canvasRef} aria-hidden style={{ width: "100%", height: "100%", display: "block" }} />;
}
