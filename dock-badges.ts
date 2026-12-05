/** Running Chromium Dock tiles only. No app bundles, page scripts or persistent CDP connection. */
import WebSocket from "ws";

export type DockBadgeResult = "applied" | "unsupported" | "unavailable" | "skipped";

export interface DockBadgeCommand {
  endpoint: string;
  port: number;
  label: string;
}

export type DockBadgeSetter = (command: DockBadgeCommand) => Promise<DockBadgeResult>;

/** Only numbers already shown in the roster are eligible; never use names or account details. */
export function dockBadgeLabel(customNo: string | undefined, serial: number | null): string | null {
  const custom = (customNo ?? "").trim();
  if (/^\d{1,12}$/.test(custom)) return custom;
  return serial !== null && Number.isSafeInteger(serial) && serial > 0 ? String(serial) : null;
}

export function dockBadgesEnabled(value: string | undefined): boolean {
  return value?.trim() !== "0";
}

function isLocalDockEndpoint(endpoint: string, port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535
    && endpoint.startsWith(`ws://127.0.0.1:${port}/devtools/browser/`);
}

/** Short-lived browser-level CDP command. Failure never throws or blocks launch. */
export function sendDockBadge(command: DockBadgeCommand): Promise<DockBadgeResult> {
  const { endpoint, port, label } = command;
  if (!isLocalDockEndpoint(endpoint, port) || !/^\d{1,12}$/.test(label)) return Promise.resolve("skipped");
  return new Promise((resolve) => {
    let socket: WebSocket | undefined;
    let settled = false;
    const finish = (result: DockBadgeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socket) {
        socket.removeAllListeners();
        socket.on("error", () => {});
        try { socket.terminate(); } catch {}
      }
      resolve(result);
    };
    const timer = setTimeout(() => finish("unavailable"), 1500);
    timer.unref?.();
    try {
      socket = new WebSocket(endpoint, { handshakeTimeout: 1500, perMessageDeflate: false });
      socket.on("open", () => {
        try { socket!.send(JSON.stringify({ id: 1, method: "Browser.setDockTile", params: { badgeLabel: label } })); }
        catch { finish("unavailable"); }
      });
      socket.on("message", (data) => {
        try {
          const reply = JSON.parse(data.toString());
          if (reply?.id !== 1) return;
          if (reply.error) return finish(reply.error.code === -32601 ? "unsupported" : "unavailable");
          finish(reply.result && typeof reply.result === "object" ? "applied" : "unavailable");
        } catch { finish("unavailable"); }
      });
      socket.on("error", () => finish("unavailable"));
      socket.on("close", () => finish("unavailable"));
    } catch { finish("unavailable"); }
  });
}

/** Deduplicates badge updates per running browser endpoint and label. */
export class DockBadgeCoordinator {
  private active = new Map<string, string>();
  private unsupported = new Set<string>();

  constructor(
    private setter: DockBadgeSetter = sendDockBadge,
    private log: (message: string) => void = () => {},
  ) {}

  update(profileId: string, command: DockBadgeCommand): void {
    if (this.unsupported.has(command.endpoint)) return;
    const key = `${command.endpoint}|${command.label}`;
    if (this.active.get(profileId) === key) return;
    this.active.set(profileId, key);
    void this.setter(command).catch(() => "unavailable" as const).then((result) => {
      if (result === "unsupported") {
        this.unsupported.add(command.endpoint);
        this.log("Dock badge unsupported; browser keeps running");
      } else if (result === "unavailable" && this.active.get(profileId) === key) {
        this.active.delete(profileId);
      }
    });
  }

  forget(profileId: string): void {
    this.active.delete(profileId);
  }
}
