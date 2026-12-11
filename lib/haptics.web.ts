// Web never vibrates; keep the module contract without pulling expo-haptics into web bundles.
export function setHapticsEnabled(_enabled: boolean) {}

export function hapticLight() {}

export function hapticMedium() {}

export function hapticSuccess() {}
