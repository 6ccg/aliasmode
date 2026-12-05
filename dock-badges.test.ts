import { afterEach, expect, test } from "bun:test";
import {
  DockBadgeCoordinator, dockBadgeLabel, dockBadgesEnabled, sendDockBadge,
  type DockBadgeCommand, type DockBadgeResult,
} from "./dock-badges.ts";

const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(() => { for (const instance of servers.splice(0)) instance.stop(true); });
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("Dock labels accept bounded numbers only and send Browser.setDockTile over loopback CDP", async () => {
  expect(dockBadgeLabel("007", 2)).toBe("007");
  expect(dockBadgeLabel("", 123)).toBe("123");
  expect(dockBadgeLabel("account@example.com", 4)).toBe("4");
  expect(dockBadgeLabel("", null)).toBeNull();
  expect(dockBadgesEnabled(undefined)).toBe(true);
  expect(dockBadgesEnabled(" 0 ")).toBe(false);

  const messages: unknown[] = [];
  let closed = false;
  const instance = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req, srv) { if (srv.upgrade(req)) return; return new Response("no", { status: 400 }); },
    websocket: {
      message(socket, data) {
        const msg = JSON.parse(data.toString());
        messages.push(msg);
        socket.send(JSON.stringify({ id: msg.id, result: {} }));
      },
      close() { closed = true; },
    },
  });
  servers.push(instance);

  const result = await sendDockBadge({
    endpoint: `ws://127.0.0.1:${instance.port}/devtools/browser/test-uuid`,
    port: instance.port!,
    label: "007",
  });
  expect(result).toBe("applied");
  expect(messages).toEqual([{ id: 1, method: "Browser.setDockTile", params: { badgeLabel: "007" } }]);
  await tick();
  expect(closed).toBe(true);
});

test("DockBadgeCoordinator deduplicates active labels, retries transient failures, and skips unsupported endpoints", async () => {
  const calls: DockBadgeCommand[] = [];
  let nextResult: DockBadgeResult = "unavailable";
  const badges = new DockBadgeCoordinator(async (cmd) => { calls.push(cmd); return nextResult; });
  const base: DockBadgeCommand = { endpoint: "ws://127.0.0.1:9333/devtools/browser/a", port: 9333, label: "1" };

  badges.update("p1", base);
  await tick();
  nextResult = "applied";
  badges.update("p1", base);
  badges.update("p1", base);
  await tick();
  expect(calls).toHaveLength(2);

  nextResult = "unsupported";
  badges.update("p1", { ...base, label: "2" });
  await tick();
  badges.update("p1", { ...base, label: "3" });
  await tick();
  expect(calls.map(c => c.label)).toEqual(["1", "1", "2"]);
});
