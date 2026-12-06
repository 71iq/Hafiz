import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { ZAYT_MACHINE } from "@/lib/zayt/machine";
import { zaytRiveUri } from "./rive-web-assets";
import { Alignment, Fit, Layout, useRive } from "@rive-app/react-webgl2";
import type { ZaytRivePreviewProps } from "./types";
import { ZaytPreviewError, ZaytPreviewLoading } from "./ZaytPreviewStates";

const riveLayout = new Layout({ fit: Fit.Contain, alignment: Alignment.Center });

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
  const [isReady, setIsReady] = useState(false);
  const [hasError, setHasError] = useState(false);
  // Reduced motion starts on the first frame instead of autoplaying.
  const autoplay = useRef(playing).current;

  const handleError = useCallback(() => {
    setHasError(true);
    onError?.();
  }, [onError]);

  const riveParams = useMemo(
    () =>
      !hasError
        ? {
            src: zaytRiveUri,
            useOffscreenRenderer: true,
            stateMachines: ZAYT_MACHINE,
            autoplay,
            layout: riveLayout,
            onLoad: () => {
              setIsReady(true);
              onReady?.();
            },
            onLoadError: handleError,
          }
        : null,
    [autoplay, handleError, hasError, onReady],
  );

  const { rive, RiveComponent } = useRive(riveParams, { shouldResizeCanvasToContainer: true });

  useEffect(() => {
    if (!rive || !isReady) return;
    if (playing) rive.play();
    else rive.pause();
  }, [isReady, playing, rive]);

  if (hasError) return <ZaytPreviewError label={errorLabel} retryLabel={retryLabel} isDark={isDark} onRetry={onRetry} />;

  return (
    <View className="flex-1">
      {!isReady && (
        <View className="absolute inset-0 z-10">
          <ZaytPreviewLoading label={loadingLabel} isDark={isDark} />
        </View>
      )}
      <RiveComponent style={{ width: "100%", height: "100%" }} />
    </View>
  );
}
