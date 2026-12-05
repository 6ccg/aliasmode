import { test, expect } from "bun:test";
import { randomizedLaunchProfile } from "./random-fingerprint.ts";
import { deriveFingerprintFlags } from "./fingerprint.ts";
import { firefoxLaunchConfig, graphicsIdentity } from "./firefox-config.ts";
import { ProfileStore } from "./store.ts";
import { buildNewProfile, defaultScreen } from "./create.ts";

test("opt-in rotation redraws device identity without mutating stored account or network fields", () => {
  const original = buildNewProfile({ name: "Rotation", engine: "chromium", chromiumRuntime: "cloakbrowser" }, () => false);
  expect(randomizedLaunchProfile(original)).toBe(original);

  const enabled = { ...original, randomizeFingerprintOnLaunch: true, hardware: { cores: 255 } };
  const rotated = randomizedLaunchProfile(enabled);
  expect(rotated.fingerprintSeed).not.toBe(enabled.fingerprintSeed);
  expect(rotated.hardware!.cores).not.toBe(255);
  expect(deriveFingerprintFlags(rotated)).toContain(`--fingerprint=${rotated.fingerprintSeed}`);
  expect(defaultScreen(null, () => 0, { width: 1920, height: 1080 })).not.toEqual({ width: 1920, height: 1080 });
});

test("Firefox rotation rebuilds graphics and media config while preserving OS, locale, and timezone", () => {
  const profile = {
    ...buildNewProfile({ name: "Firefox rotation", engine: "firefox", platformOs: "windows" }, () => false),
    randomizeFingerprintOnLaunch: true, hardware: { cores: 255 }, locale: "fr-FR", timezone: "Europe/Paris",
  };
  Object.assign(profile.firefox!.config, { "webGl:renderer": "stale GPU", "mediaDevices:micros": 999 });
  const rotated = randomizedLaunchProfile(profile, "nvidia");
  expect(rotated.hardware).toBeUndefined();
  expect(rotated.firefox!.config["webGl:renderer"]).toBe(graphicsIdentity("windows", rotated.fingerprintSeed, "nvidia")["webGl:renderer"]);
  expect(rotated.firefox!.config.timezone).toBe("Europe/Paris");
  expect(rotated.firefox!.config["navigator.language"]).toBe("fr-FR");
  expect(firefoxLaunchConfig(rotated, undefined, undefined, undefined, undefined, undefined, 64)["mediaDevices:micros"]).not.toBe(999);
});

test("store upsert with replaceDeviceIdentity clears manual hardware overrides and stale verdicts", () => {
  const store = new ProfileStore(":memory:");
  try {
    const p = { ...buildNewProfile({ name: "Roundtrip", engine: "chromium", chromiumRuntime: "aliasmode" }, () => false), randomizeFingerprintOnLaunch: true, hardware: { cores: 255 } };
    store.upsertProfile({ ...p, fpExpected: { canvas: "old" } });
    store.saveObservedFingerprint(p.id, { canvas: "old" }, { verdict: "match", differences: [] });
    const regenerated = randomizedLaunchProfile(store.getProfile(p.id)!);
    store.upsertProfile(regenerated, { replaceDeviceIdentity: true });
    const saved = store.getProfile(p.id)!;
    expect(saved.hardware).toBeUndefined();
    expect(saved.fingerprintSeed).toBe(regenerated.fingerprintSeed);
    expect(saved.fpVerdict).toBeUndefined();
  } finally { store.close(); }
});
