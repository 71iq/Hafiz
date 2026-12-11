import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import type { Rive } from "@rive-app/react-webgl2";
import { ZAYT_MACHINE } from "@/lib/zayt/machine";
import type { ZaytRivePreviewProps } from "./types";
import { ZaytPreviewError, ZaytPreviewLoading } from "./ZaytPreviewStates";

export function ZaytRivePreview({
  loadingLabel,
  errorLabel,
  retryLabel,
  isDark,
  playing,
  onReady,
  onError,
  onRetry,
}: ZaytRivePreviewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<Rive | null>(null);
  const callbacksRef = useRef({ onReady, onError });
  callbacksRef.current = { onReady, onError };

  const [isReady, setIsReady] = useState(false);
  const [hasError, setHasError] = useState(false);
  // Reduced motion starts on the first frame instead of autoplaying.
  const autoplay = useRef(playing).current;

  useEffect(() => {
    if (hasError) return;
    const parent = hostRef.current;
    if (!parent) return;

    let active = true;
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "width:100%;height:100%;display:block";
    parent.replaceChildren(canvas);

    const resize = () => {
      const box = parent.getBoundingClientRect();
      const width = Math.round(box.width * devicePixelRatio);
      const height = Math.round(box.height * devicePixelRatio);
      if (canvas.width !== width || canvas.height !== height) {
        if (playerRef.current) playerRef.current.resizeDrawingSurfaceToCanvas();
        else {
          canvas.width = width;
          canvas.height = height;
        }
      }
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(parent);

    const handleError = () => {
      if (!active) return;
      setHasError(true);
      callbacksRef.current.onError?.();
    };

    import("./rive-web-assets")
      .then((riveAssets) => {
        if (!active) return;
        const { Alignment, Fit, Layout, Rive: RiveCtor, zaytRiveUri } = riveAssets;
        playerRef.current = new RiveCtor({
          canvas,
          src: zaytRiveUri,
          useOffscreenRenderer: true,
          stateMachines: ZAYT_MACHINE,
          autoplay,
          layout: new Layout({ fit: Fit.Contain, alignment: Alignment.Center }),
          onLoad: () => {
            if (!active) return;
            playerRef.current?.resizeDrawingSurfaceToCanvas();
            setIsReady(true);
            callbacksRef.current.onReady?.();
          },
          onLoadError: handleError,
        });
      })
      .catch(handleError);

    return () => {
      active = false;
      observer.disconnect();
      playerRef.current?.cleanup();
      playerRef.current = null;
      canvas.width = 0;
      canvas.height = 0;
      canvas.remove();
    };
  }, [autoplay, hasError]);

  useEffect(() => {
    if (!playerRef.current || !isReady) return;
    if (playing) playerRef.current.play();
    else playerRef.current.pause();
  }, [isReady, playing]);

  if (hasError) return <ZaytPreviewError label={errorLabel} retryLabel={retryLabel} isDark={isDark} onRetry={onRetry} />;

  return (
    <View className="flex-1">
      {!isReady && (
        <View className="absolute inset-0 z-10">
          <ZaytPreviewLoading label={loadingLabel} isDark={isDark} />
        </View>
      )}
      <div ref={hostRef} style={{ width: "100%", height: "100%" }} />
    </View>
  );
}
