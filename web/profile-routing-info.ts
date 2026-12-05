import type { UiProfile } from "./api.ts";

export function profileRoutingInfo(profile: Pick<UiProfile, "engine" | "fingerprintOs">) {
  const os = profile.fingerprintOs;
  const label = os === "macos" ? "macOS" : os === "windows" ? "Windows" : os === "linux" ? "Linux" : undefined;
  return {
    engine: { label: profile.engine === "firefox" ? "Firefox" : "Chromium" },
    ...(label ? { fingerprint: { label } } : {}),
  };
}
