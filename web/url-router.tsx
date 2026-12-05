import {
  useEffect, useLayoutEffect, useRef, useState,
  type KeyboardEvent, type PointerEvent as ReactPointerEvent,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "./i18n.tsx";

export type Browser = { name: string; path: string; icon?: string | null };
export type RoutingPreferences = { order: string[]; added: string[]; profiles: string[] };
type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
const emptyPreferences: RoutingPreferences = { order: [], added: [], profiles: [] };

export function orderedItems<T>(items: T[], order: string[], key: (item: T) => string): T[] {
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...items].sort((a, b) => (rank.get(key(a)) ?? Infinity) - (rank.get(key(b)) ?? Infinity));
}
export function orderedBrowsers(installed: Browser[], added: Browser[], order: string[]): Browser[] {
  const unique = [...installed, ...added.filter(item => !installed.some(found => found.path === item.path))];
  return orderedItems(unique, order, item => item.path);
}
export function moveTo(items: string[], from: string, target: string): string[] {
  const next = [...items], before = next.indexOf(from), after = next.indexOf(target);
  if (before >= 0 && after >= 0 && before !== after) next.splice(after, 0, next.splice(before, 1)[0]!);
  return next;
}
export function linkSummary(value: string): string {
  try { const url = new URL(value); return url.host + (url.pathname === "/" ? "" : url.pathname); }
  catch { return value; }
}

export function AppIcon({ icon, fallback }: { icon?: string | null; fallback: string }) {
  return <span className="browser-choice-icon" aria-hidden="true">{icon?.startsWith("data:image/png;base64,")
    ? <img src={icon} alt="" draggable={false} /> : <span className="app-icon-fallback">{fallback}</span>}</span>;
}

type SlotBox = { id: string; left: number; top: number; right: number; bottom: number; width: number; height: number };

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Pointer-driven live sorting with FLIP sibling transitions and a floating card preview,
 * plus arrow-key reordering on the drag handle for keyboard users.
 */
export function useReorder<T>(items: T[], keyOf: (item: T) => string, save: (ids: string[]) => void, disabled = false) {
  const { t } = useTranslation();
  const ids = items.map(keyOf);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [previewIds, setPreviewIds] = useState<string[] | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const prevBoxes = useRef<Map<string, DOMRect>>(new Map());
  const slotBoxes = useRef<{ scrollTop: number; scrollLeft: number; boxes: SlotBox[] }>({ scrollTop: 0, scrollLeft: 0, boxes: [] });
  const suppressClick = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const latest = useRef({ ids, save, disabled });
  latest.current = { ids, save, disabled };

  const currentIds = previewIds ?? ids;
  const displayed = previewIds ? orderedItems(items, previewIds, keyOf) : items;

  const measureSlots = (animate: boolean) => {
    const container = listRef.current;
    if (!container) return;
    const scroller = container.closest(".browser-chooser-content") as HTMLElement | null;
    const nodes = [...container.querySelectorAll<HTMLElement>("[data-sort-id]")];
    for (const node of nodes) {
      node.style.transition = "none";
      node.style.transform = "";
    }
    const nextMap = new Map<string, DOMRect>();
    const boxes: SlotBox[] = [];
    for (const node of nodes) {
      const id = node.dataset.sortId!;
      const rect = node.getBoundingClientRect();
      nextMap.set(id, rect);
      boxes.push({ id, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height });
    }
    if (animate && prevBoxes.current.size > 0) {
      const moved: HTMLElement[] = [];
      for (const node of nodes) {
        const id = node.dataset.sortId!;
        if (id === activeId) continue;
        const prev = prevBoxes.current.get(id);
        const next = nextMap.get(id);
        if (!prev || !next) continue;
        const dx = prev.left - next.left, dy = prev.top - next.top;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          node.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
          moved.push(node);
        }
      }
      if (moved.length) {
        void container.offsetHeight;
        for (const node of moved) {
          node.style.transition = "transform 180ms cubic-bezier(0.2, 0, 0, 1)";
          node.style.transform = "";
        }
      }
    }
    prevBoxes.current = nextMap;
    slotBoxes.current = {
      scrollTop: scroller?.scrollTop ?? window.scrollY,
      scrollLeft: scroller?.scrollLeft ?? window.scrollX,
      boxes,
    };
  };

  useIsoLayoutEffect(() => {
    measureSlots(true);
  }, [currentIds.join("\0"), activeId]);

  useEffect(() => () => { cleanupRef.current?.(); }, []);

  const beginPointer = (id: string, event: ReactPointerEvent<HTMLElement>, immediate: boolean) => {
    if (latest.current.disabled || event.button !== 0 || latest.current.ids.length < 2) return;
    if (!immediate && event.pointerType !== "mouse") return;
    const target = event.target as HTMLElement | null;
    if (!immediate && target?.closest("a, input, select, textarea, [data-no-drag]")) return;
    const rowEl = (event.currentTarget as HTMLElement).closest<HTMLElement>("[data-sort-id]");
    if (!rowEl) return;
    if (immediate) event.preventDefault();

    cleanupRef.current?.();
    const startX = event.clientX, startY = event.clientY;
    const threshold = immediate ? 2 : 6;
    let started = false;
    let workingIds = [...latest.current.ids];
    let floating: HTMLDivElement | null = null;
    let startRect = rowEl.getBoundingClientRect();

    const startSession = () => {
      started = true;
      suppressClick.current = true;
      window.getSelection()?.removeAllRanges();
      measureSlots(false);
      startRect = rowEl.getBoundingClientRect();
      const host = document.createElement("div");
      const inChooser = !!rowEl.closest(".chooser-root");
      host.className = inChooser ? "chooser-root sort-floating-layer" : "sort-floating-layer";
      const clone = rowEl.cloneNode(true) as HTMLElement;
      clone.removeAttribute("data-sort-id");
      clone.removeAttribute("data-dragging");
      clone.classList.add("sort-floating-card");
      Object.assign(host.style, {
        position: "fixed",
        left: `${startRect.left}px`,
        top: `${startRect.top}px`,
        width: `${startRect.width}px`,
        height: `${startRect.height}px`,
        zIndex: "9999",
        pointerEvents: "none",
        willChange: "transform",
      });
      host.appendChild(clone);
      document.body.appendChild(host);
      document.body.classList.add("is-sorting");
      floating = host;
      setPreviewIds(workingIds);
      setActiveId(id);
    };

    const hitTest = (clientX: number, clientY: number) => {
      const container = listRef.current;
      const scroller = container?.closest(".browser-chooser-content") as HTMLElement | null;
      if (scroller) {
        const bounds = scroller.getBoundingClientRect();
        if (clientY < bounds.top + 32) scroller.scrollTop -= 10;
        else if (clientY > bounds.bottom - 32) scroller.scrollTop += 10;
      }
      const scrollDy = (scroller?.scrollTop ?? window.scrollY) - slotBoxes.current.scrollTop;
      const scrollDx = (scroller?.scrollLeft ?? window.scrollX) - slotBoxes.current.scrollLeft;
      const boxes = slotBoxes.current.boxes;
      if (!boxes.length) return;

      let overId: string | null = null;
      let minTop = Infinity, maxBottom = -Infinity;
      for (const box of boxes) {
        const top = box.top - scrollDy, bottom = box.bottom - scrollDy;
        const left = box.left - scrollDx, right = box.right - scrollDx;
        if (top < minTop) minTop = top;
        if (bottom > maxBottom) maxBottom = bottom;
        const insetX = box.width * 0.15, insetY = box.height * 0.15;
        if (clientX >= left + insetX && clientX <= right - insetX && clientY >= top + insetY && clientY <= bottom - insetY) {
          overId = box.id;
          break;
        }
      }
      if (!overId) {
        if (clientY < minTop) overId = boxes[0]!.id;
        else if (clientY > maxBottom) overId = boxes[boxes.length - 1]!.id;
      }
      if (overId && overId !== id) {
        const next = moveTo(workingIds, id, overId);
        if (next.some((value, idx) => value !== workingIds[idx])) {
          workingIds = next;
          setPreviewIds(next);
        }
      }
    };

    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown, true);
      cleanupRef.current = null;
      document.body.classList.remove("is-sorting");
      if (!started) return;

      const initialIds = latest.current.ids;
      const changed = commit && workingIds.some((value, idx) => value !== initialIds[idx]);
      if (changed) latest.current.save(workingIds);

      const overlay = floating;
      floating = null;
      const slot = listRef.current?.querySelector<HTMLElement>(`[data-sort-id="${CSS.escape(id)}"]`);
      if (overlay && slot && commit) {
        const targetRect = slot.getBoundingClientRect();
        overlay.style.transition = "transform 130ms cubic-bezier(0.2, 0, 0, 1)";
        overlay.style.transform = `translate3d(${targetRect.left - startRect.left}px, ${targetRect.top - startRect.top}px, 0) scale(1)`;
        setTimeout(() => {
          overlay.remove();
          setActiveId(null);
          setPreviewIds(null);
        }, 135);
      } else {
        overlay?.remove();
        setActiveId(null);
        setPreviewIds(null);
      }
      setTimeout(() => { suppressClick.current = false; }, 0);
    };

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX, dy = moveEvent.clientY - startY;
      if (!started) {
        if (Math.hypot(dx, dy) < threshold) return;
        startSession();
      }
      moveEvent.preventDefault();
      if (floating) floating.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.02)`;
      hitTest(moveEvent.clientX, moveEvent.clientY);
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKeyDown = (keyEvent: globalThis.KeyboardEvent) => {
      if (started && keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        finish(false);
      }
    };

    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKeyDown, true);
    cleanupRef.current = () => finish(false);
  };

  const row = (id: string) => ({
    "data-sort-id": id,
    "data-dragging": activeId === id || undefined,
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => beginPointer(id, event, false),
    onClickCapture: (event: { preventDefault(): void; stopPropagation(): void }) => {
      if (suppressClick.current) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
  });

  const handle = (id: string, name: string) => disabled ? null : (
    <button
      type="button"
      className="browser-drag-handle"
      aria-label={t("Reorder {name}", { name })}
      title={t("Drag to reorder; arrow keys also work")}
      onPointerDown={event => { event.stopPropagation(); beginPointer(id, event, true); }}
      onClick={event => event.stopPropagation()}
      onKeyDown={(event: KeyboardEvent) => {
        if (disabled || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const index = currentIds.indexOf(id);
        const delta = ["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1;
        const target = currentIds[index + delta];
        if (target) save(moveTo(currentIds, id, target));
      }}
    ><span aria-hidden="true">⠿</span></button>
  );

  return { items: displayed, listRef, activeId, row, handle };
}

/** Both windows share native preferences and the shell's cached application icons. */
export function useBrowserChoices() {
  const { t } = useTranslation();
  const invoke = typeof window === "undefined" ? undefined : (window as any).__TAURI_INTERNALS__?.invoke as Invoke | undefined;
  const supported = !!invoke && /Mac|Win/.test(navigator.platform);
  const [preferences, setPreferences] = useState<RoutingPreferences>(emptyPreferences);
  const prefsRef = useRef<RoutingPreferences>(emptyPreferences);
  const [browsers, setBrowsers] = useState<Browser[]>([]);
  const [added, setAdded] = useState<Browser[]>([]);
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(false);
  const saveChain = useRef<Promise<void>>(Promise.resolve());

  const applyPreferences = (value: RoutingPreferences) => {
    prefsRef.current = value;
    setPreferences(value);
  };

  const refresh = async (force = false) => {
    if (!invoke) return;
    try {
      const list = await invoke<Browser[]>("installed_browsers", { refresh: force });
      if (active.current) setBrowsers(list);
      void invoke<Array<{ path: string; icon: string | null }>>("browser_icons", { paths: list.map(item => item.path) }).then(icons => {
        if (active.current) setBrowsers(current => current.map(item => ({ ...item, icon: icons.find(icon => icon.path === item.path)?.icon ?? item.icon })));
      }).catch(() => {});
    }
    catch { if (active.current) setError(t("Could not read installed browsers.")); }
    finally { if (active.current) setLoading(false); }
  };

  useEffect(() => {
    if (!supported || !invoke) return;
    active.current = true;
    const load = () => void invoke<RoutingPreferences>("browser_preferences").then(value => {
      if (active.current) { applyPreferences(value); setReady(true); }
    }).catch(() => { if (active.current) setError(t("Could not load browser preferences.")); });
    load();
    void refresh();
    const subscription = listen("browser-preferences-changed", load).catch(() => undefined);
    return () => { active.current = false; void subscription.then(stop => stop?.()); };
  }, [supported, invoke]);

  useEffect(() => {
    if (!invoke || !ready) return;
    let current = true;
    void Promise.all(preferences.added.map(path => invoke<Browser>("validate_browser_application", { path }).catch(() => null)))
      .then(items => { if (current) setAdded(items.filter((item): item is Browser => item !== null)); });
    return () => { current = false; };
  }, [invoke, ready, preferences.added.join("\0")]);

  const save = async (patch: Partial<RoutingPreferences>) => {
    if (!invoke || !ready) return;
    const previous = prefsRef.current;
    applyPreferences({ ...previous, ...patch });
    setError("");
    const task = saveChain.current.then(async () => {
      setSaving(true);
      try {
        const saved = await invoke<RoutingPreferences>("save_routing_preferences", { patch });
        if (active.current) applyPreferences(saved);
      } catch (err) {
        if (active.current) {
          applyPreferences(previous);
          setError(String(err));
        }
      } finally {
        if (active.current) setSaving(false);
      }
    });
    saveChain.current = task.catch(() => {});
    await task;
  };

  return { invoke, supported, preferences, choices: orderedBrowsers(browsers, added, preferences.order), ready, loading, saving, error, save, refresh };
}

type DefaultBrowserStatus = { isDefault: boolean; httpHandler: string | null; httpsHandler: string | null };
export function BrowserRoutingSettings() {
  const { t } = useTranslation();
  const { invoke, supported, preferences, choices, ready, saving, error, save, refresh } = useBrowserChoices();
  const windows = /Win/.test(navigator.platform);
  const [path, setPath] = useState("");
  const [status, setStatus] = useState<DefaultBrowserStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const sorting = useReorder(choices, item => item.path, order => void save({ order }), !ready || busy);

  useEffect(() => {
    if (!supported || !invoke) return;
    let active = true;
    const readStatus = () => void invoke<DefaultBrowserStatus>("default_browser_status").then(value => { if (active) setStatus(value); }).catch(() => {});
    readStatus();
    window.addEventListener("focus", readStatus);
    return () => { active = false; window.removeEventListener("focus", readStatus); };
  }, [supported, invoke]);

  if (!supported || !invoke) return null;
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setActionError("");
    try { await action(); } catch (err) { setActionError(String(err)); } finally { setBusy(false); }
  };

  return <section className="settings-card" aria-label={t("Browser routing")}>
    <header><h2>{t("Browser routing")}</h2></header>
    <div className="card-body">
      <h3>{t("Default web browser")}</h3>
      <p role="status">{t(status?.isDefault ? "AliasMode is your default browser." : "Choose AliasMode as your default to select a browser or Profile for each link.")}</p>
      <p className="muted">{t(windows ? "Windows will open Default apps for your confirmation." : "macOS will ask you to confirm the browser change.")}</p>
      <button type="button" className="btn primary" disabled={busy || status?.isDefault} onClick={() => void run(async () => { setStatus(await invoke("request_default_browser")); })}>
        {t(busy ? "Working…" : "Set AliasMode as default browser")}
      </button>
      <h3>{t("Installed browsers")}</h3>
      <p className="muted">{t("Drag any row to arrange your browsers. The link chooser uses the same order.")}</p>
      <div ref={sorting.listRef} className="browser-settings-list">
        {sorting.items.map((browser, index) => <div className="browser-settings-row" key={browser.path} {...sorting.row(browser.path)}>
          {sorting.handle(browser.path, browser.name)}
          <span className="browser-order-badge" aria-hidden="true">{index + 1}</span>
          <AppIcon icon={browser.icon} fallback={browser.name.slice(0, 1)} />
          <span className="browser-settings-name"><strong>{browser.name}</strong><small title={browser.path}>{browser.path}</small></span>
          {preferences.added.includes(browser.path) && <button type="button" data-no-drag className="btn ghost" disabled={saving}
            onClick={event => { event.stopPropagation(); void save({ added: preferences.added.filter(item => item !== browser.path) }); }}>{t("Remove")}</button>}
        </div>)}
      </div>
      <button type="button" className="btn ghost" onClick={() => void refresh(true)}>{t("Refresh browsers")}</button>
      <label className="fld"><span>{t("Add another browser ({ext} path)", { ext: windows ? ".exe" : ".app" })}</span><input value={path} disabled={busy} placeholder={windows ? "C:\\Program Files\\Mozilla Firefox\\firefox.exe" : "/Applications/Firefox.app"} onChange={event => setPath(event.target.value)} /></label>
      <button type="button" className="btn" disabled={busy || saving || !ready || !path.trim()} onClick={() => void run(async () => {
        const browser = await invoke<Browser>("validate_browser_application", { path: path.trim() });
        await save({ added: [...new Set([...preferences.added, browser.path])] });
        setPath("");
      })}>{t("Add browser")}</button>
      {(error || actionError) && <p role="alert">{error || actionError}</p>}
    </div>
  </section>;
}
