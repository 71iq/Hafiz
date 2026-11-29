import { useEffect, useState } from "react";
import { Asset } from "expo-asset";
import { requireNativeViewManager } from "expo-modules-core";
import { StyleSheet, type NativeSyntheticEvent, type ViewProps } from "react-native";
import type { ZaytRigProps, ZaytScene } from "./rig-types";

type FrameEvent = NativeSyntheticEvent<{ token: string }>;
const Surface = requireNativeViewManager<
  ViewProps & {
    scene: Omit<ZaytScene, "source"> & { uri: string };
    playing: boolean;
    onPaint: (event: FrameEvent) => void;
    onEnd: (event: FrameEvent) => void;
    onFailure: (event: FrameEvent) => void;
  }
>("HafizZayt");

export default function ZaytRig({ scene, playing, onPaint, onEnd, onError }: ZaytRigProps) {
  // Retain the painted scene until the next offline asset is available.
  const [display, setDisplay] = useState<(ZaytScene & { uri: string }) | null>(null);
  useEffect(() => {
    let active = true;
    Asset.fromModule(scene.source)
      .downloadAsync()
      .then(
        (asset) => {
          if (!active) return;
          if (asset.localUri) setDisplay({ ...scene, uri: asset.localUri });
          else onError();
        },
        () => {
          if (active) onError();
        },
      );
    return () => {
      active = false;
    };
  }, [scene, onError]);
  return (
    display && (
      <Surface
        style={StyleSheet.absoluteFill}
        scene={display}
        playing={playing}
        onPaint={(e) => onPaint(e.nativeEvent.token)}
        onEnd={(e) => onEnd(e.nativeEvent.token)}
        onFailure={(e) => {
          if (e.nativeEvent.token === scene.token) onError();
        }}
      />
    )
  );
}
