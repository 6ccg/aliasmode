import { test, expect } from "bun:test";
import { ProfileStore } from "./store.ts";
import { parseExport } from "./parse.ts";
import { handleUiRequest } from "./ui.ts";

function setup() {
  const store = new ProfileStore(":memory:");
  const profile = parseExport("id=route1\nname=Routing\nua=Mozilla/5.0\n******************").profiles[0]!;
  store.upsertProfile({ ...profile, platformOs: "linux", randomizeFingerprintOnLaunch: true });
  store.recordLaunch({ profileId: "route1", pid: 1, debugPort: 1234, startedAt: 1, ws: "firefox://127.0.0.1:1234/test" });
  const opened: unknown[] = [];
  const launcher = {
    certifiedActive: async () => true,
    navigate: async (...args: unknown[]) => { opened.push(args); },
    browserIconPaths: () => ({ firefox: "/runtime/Firefox.app" }),
    reconcileOrphans: () => { throw Error("Chooser must not scan processes"); },
  } as any;
  const openUrl = (url: unknown, headers: Record<string, string> = {}, options = {}, remote: any = null) =>
    handleUiRequest(new Request("http://localhost/ui/api/profiles/route1/open-url", {
      method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ url }),
    }), launcher, store, remote, options);
  return { store, opened, openUrl, launcher };
}

test("chooser endpoint returns lightweight local metadata without scanning processes", async () => {
  const { store, launcher } = setup();
  try {
    const res = await handleUiRequest(new Request("http://localhost/ui/api/browser-chooser"), launcher, store, null, {});
    expect(await res!.json()).toMatchObject({
      local: true,
      profiles: [{ id: "route1", fingerprintOs: "linux" }],
      iconPaths: { firefox: "/runtime/Firefox.app" },
    });
    const cloud = await handleUiRequest(new Request("http://localhost/ui/api/browser-chooser"), launcher, store, null, { runtimeMode: "cloud" });
    expect(await cloud!.json()).toEqual({ local: false, profiles: [], iconPaths: {} });
  } finally { store.close(); }
});

test("open-url routes valid HTTP(S) links to active local profiles and rejects unsafe or inactive targets", async () => {
  const { store, opened, openUrl, launcher } = setup();
  try {
    const before = store.getProfile("route1");
    expect((await openUrl("https://example.com/a?q=1#b"))!.status).toBe(200);
    expect(opened).toEqual([["firefox://127.0.0.1:1234/test", ["https://example.com/a?q=1#b"], false]]);
    expect(store.getProfile("route1")).toEqual(before);

    for (const bad of ["javascript:alert(1)", "file:///tmp/a", "https://user:pass@example.com", null]) {
      expect((await openUrl(bad))!.status).toBe(400);
    }
    expect((await openUrl("https://example.com", { origin: "https://evil.example" }))!.status).toBe(403);
    expect((await openUrl("https://example.com", {}, { cloudBrowser: {} } as any))!.status).toBe(400);
    launcher.certifiedActive = async () => false;
    expect((await openUrl("https://example.com"))!.status).toBe(409);
    expect(opened).toHaveLength(1);
  } finally { store.close(); }
});
