import { useEffect } from "react";
import type { ZaytRigProps } from "./rig-types";

export default function ZaytRig({ onError }: ZaytRigProps) {
  useEffect(onError, [onError]);
  return null;
}
