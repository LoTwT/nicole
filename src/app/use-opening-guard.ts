import { beginOpeningGuard as defaultBegin, completeOpeningGuard as defaultComplete } from "../services/backend";

export interface OpeningGuardHandle {
  readonly id: number; readonly tabId: number | null;
  waitReady(): Promise<boolean>; settle(): void; cancel(): void;
  scheduleAfterPaint(fallbackMs?: number): void; armFallback(fallbackMs?: number): void; isCurrent(): boolean;
}
interface GuardSession {
  readonly id: number; readonly tabId: number | null;
  token: number | null; settled: boolean; canceled: boolean; completed: boolean;
  frameId: number | null; usingTimeoutFrame: boolean; timerId: ReturnType<typeof setTimeout> | null; ready: Promise<number>;
}

export function useOpeningGuard(backend: {
  beginOpeningGuard?: (kind: "workspace", root: string, path: string) => Promise<number>;
  settleOpeningGuard?: (token: number) => Promise<void>;
} = {}) {
  const beginOpeningGuard = backend.beginOpeningGuard ?? defaultBegin;
  const settleOpeningGuard = backend.settleOpeningGuard ?? defaultComplete;
  let nextId = 1, activeSession: GuardSession | null = null;
  const isActive = (s: GuardSession): boolean => activeSession === s && !s.canceled && !s.settled;

  function clearTimers(s: GuardSession) {
    if (s.frameId !== null) {
      if (s.usingTimeoutFrame) clearTimeout(s.frameId as unknown as ReturnType<typeof setTimeout>);
      else if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(s.frameId);
      s.frameId = null; s.usingTimeoutFrame = false;
    }
    if (s.timerId !== null) { clearTimeout(s.timerId); s.timerId = null; }
  }

  function completeOnce(s: GuardSession, token: number) {
    if (!s.completed && token > 0) { s.completed = true; try { void settleOpeningGuard(token).catch(() => {}); } catch {} }
  }

  function finalize(s: GuardSession, reason: "settled" | "canceled") {
    clearTimers(s);
    if (reason === "settled") s.settled = true; else s.canceled = true;
    if (activeSession === s) activeSession = null;
    if (s.token !== null) completeOnce(s, s.token);
  }

  function armFallbackFor(s: GuardSession, ms: number) {
    if (ms <= 0 || !isActive(s)) return;
    if (s.timerId !== null) clearTimeout(s.timerId);
    s.timerId = setTimeout(() => { s.timerId = null; finalize(s, "settled"); }, ms);
  }

  function begin(req: { tabId?: number | null; kind?: "workspace"; root: string; path: string; fallbackMs?: number }): OpeningGuardHandle {
    if (activeSession !== null) finalize(activeSession, "canceled");
    const tabId = req.tabId ?? null;
    if (!req.root || !req.path) {
      return { id: 0, tabId, waitReady: () => Promise.resolve(false), settle() {}, cancel() {}, scheduleAfterPaint() {}, armFallback() {}, isCurrent: () => false };
    }
    const s: GuardSession = {
      id: nextId++, tabId, token: null, settled: false, canceled: false, completed: false,
      frameId: null, usingTimeoutFrame: false, timerId: null, ready: Promise.resolve(0),
    };
    activeSession = s;
    if (req.fallbackMs && req.fallbackMs > 0) armFallbackFor(s, req.fallbackMs);
    let pending: Promise<number>;
    try { pending = beginOpeningGuard(req.kind ?? "workspace", req.root, req.path); } catch { pending = Promise.resolve(0); }
    const abortUnavailable = () => { clearTimers(s); s.canceled = true; if (activeSession === s) activeSession = null; return 0; };
    s.ready = pending.then((tok) => {
      if (typeof tok !== "number" || tok <= 0) return abortUnavailable();
      if (!isActive(s)) completeOnce(s, tok); else s.token = tok;
      return tok;
    }, abortUnavailable);
    const queueFrame = (cb: () => void) => {
      const run = () => { s.frameId = null; s.usingTimeoutFrame = false; cb(); };
      s.usingTimeoutFrame = typeof requestAnimationFrame !== "function";
      s.frameId = s.usingTimeoutFrame ? (setTimeout(run, 16) as unknown as number) : requestAnimationFrame(run);
    };
    return {
      get id() { return s.id; }, get tabId() { return s.tabId; },
      waitReady: () => s.ready.then(() => isActive(s)),
      settle: () => finalize(s, "settled"), cancel: () => finalize(s, "canceled"),
      scheduleAfterPaint(fallbackMs = 2000) {
        if (!isActive(s)) return;
        clearTimers(s); armFallbackFor(s, fallbackMs);
        queueFrame(() => { if (isActive(s)) queueFrame(() => finalize(s, "settled")); });
      },
      armFallback(fallbackMs = 4000) { if (isActive(s)) { clearTimers(s); armFallbackFor(s, fallbackMs); } },
      isCurrent: () => isActive(s),
    };
  }

  const cancelCurrent = () => { if (activeSession !== null) finalize(activeSession, "canceled"); };
  return {
    begin, currentId: () => activeSession?.id ?? null,
    settleTab: (tabId: number) => { if (activeSession?.tabId === tabId) finalize(activeSession, "settled"); },
    cancelCurrent, dispose: cancelCurrent,
  };
}
