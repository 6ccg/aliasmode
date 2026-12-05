import { test, expect } from "bun:test";
import { profileRoutingInfo } from "./profile-routing-info.ts";
import { orderedBrowsers, moveTo, linkSummary } from "./url-router.tsx";

const safari = { name: "Safari", path: "/Applications/Safari.app" };
const chrome = { name: "Chrome", path: "/Applications/Chrome.app" };
const brave = { name: "Brave", path: "/Applications/Brave.app" };

test("browser ordering deduplicates apps, honors saved order, and appends new apps", () => {
  expect(orderedBrowsers([safari, chrome], [safari, brave], []).map(item => item.path)).toEqual([safari.path, chrome.path, brave.path]);
  expect(orderedBrowsers([safari, chrome], [brave], [chrome.path, "/missing.app", safari.path]).map(item => item.path)).toEqual([chrome.path, safari.path, brave.path]);
});

test("moveTo shifts an item directly to the target slot without mutating input", () => {
  const ids = ["first", "second", "third", "fourth"];
  expect(moveTo(ids, "first", "fourth")).toEqual(["second", "third", "fourth", "first"]);
  expect(moveTo(ids, "fourth", "second")).toEqual(["first", "fourth", "second", "third"]);
  expect(moveTo(ids, "missing", "second")).toEqual(ids);
  expect(ids).toEqual(["first", "second", "third", "fourth"]);
});

test("link summary strips query and fragment while routing info formats engine and OS", () => {
  expect(linkSummary("https://one.google.com/ai-student?token=private#secret")).toBe("one.google.com/ai-student");
  expect(linkSummary("https://example.com/")).toBe("example.com");
  expect(profileRoutingInfo({ engine: "firefox", fingerprintOs: "macos" })).toEqual({
    engine: { label: "Firefox" },
    fingerprint: { label: "macOS" },
  });
});
