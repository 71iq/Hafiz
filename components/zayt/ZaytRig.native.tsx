import { useEffect } from "react";
import { Alignment, Fit, RiveView, useRive, useRiveFile } from "@rive-app/react-native";
import { FRAME_READY, REQUEST_FRAME, ZAYT_MACHINE } from "@/lib/zayt/machine";
import type { ZaytRigProps } from "./rig-types";

const file = require("@/assets/zayt/zayt.riv");

export default function ZaytRig({ onReady, onError }: ZaytRigProps) {
  const { riveFile, error } = useRiveFile(file);
  const { riveViewRef: view, setHybridRef } = useRive();
  useEffect(() => {
    if (error) onError();
  }, [error, onError]);
  useEffect(() => {
    if (!view) return;
    let current = true;
    // A ready native view may still be waiting for its first TextureView frame.
    view.onEventListener((event) => {
      if (!current || event.name !== FRAME_READY) return;
      onReady({
        setLook(posture, dark, sparkle) {
          view.setNumberInputValue("posture", posture);
          view.setBooleanInputValue("dark", dark);
          view.setNumberInputValue("sparkle", sparkle);
        },
        fire: (name) => view.triggerInput(name),
      });
    });
    view.triggerInput(REQUEST_FRAME);
    return () => {
      current = false;
      view.removeEventListeners();
    };
  }, [view, onReady]);
  return riveFile ? (
    <RiveView
      file={riveFile}
      hybridRef={setHybridRef}
      stateMachineName={ZAYT_MACHINE}
      autoPlay
      alignment={Alignment.Center}
      fit={Fit.Contain}
      onError={onError}
      style={{ width: "100%", height: "100%" }}
    />
  ) : null;
}
