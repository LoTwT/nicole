import {
  beginOpeningGuard as defaultBeginOpeningGuard,
  completeOpeningGuard as defaultCompleteOpeningGuard,
} from "../services/backend";

export interface OpeningGuardBackend {
  beginOpeningGuard: (
    kind: "workspace",
    root: string,
    path: string,
  ) => Promise<number>;
  settleOpeningGuard: (token: number) => Promise<void>;
}

export interface BeginOpeningGuardRequest {
  tabId?: number | null;
  kind?: "workspace";
  root: string;
  path: string;
  fallbackMs?: number;
}

export interface OpeningGuardHandle {
  readonly id: number;
  readonly tabId: number | null;
  waitReady(): Promise<boolean>;
  settle(): void;
  cancel(): void;
  scheduleAfterPaint(fallbackMs?: number): void;
  armFallback(fallbackMs?: number): void;
  isCurrent(): boolean;
}

interface GuardSession {
  readonly id: number;
  readonly tabId: number | null;
  token: number | null;
  settled: boolean;
  canceled: boolean;
  completed: boolean;
  frameId: number | null;
  usingTimeoutFrame: boolean;
  timerId: ReturnType<typeof setTimeout> | null;
  ready: Promise<number>;
}

function requestFrame(callback: () => void): { id: number; timeout: boolean } {
  if (typeof requestAnimationFrame === "function") {
    return { id: requestAnimationFrame(callback), timeout: false };
  }
  return {
    id: setTimeout(callback, 16) as unknown as number,
    timeout: true,
  };
}

function cancelFrame(id: number, timeout: boolean) {
  if (timeout) {
    clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
    return;
  }
  if (typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(id);
  }
}

export function useOpeningGuard(backend: Partial<OpeningGuardBackend> = {}) {
  const api: OpeningGuardBackend = {
    beginOpeningGuard:
      backend.beginOpeningGuard ?? defaultBeginOpeningGuard,
    settleOpeningGuard:
      backend.settleOpeningGuard ?? defaultCompleteOpeningGuard,
  };

  let nextId = 1;
  let activeSession: GuardSession | null = null;

  function clearSessionTimers(session: GuardSession) {
    if (session.frameId !== null) {
      cancelFrame(session.frameId, session.usingTimeoutFrame);
      session.frameId = null;
      session.usingTimeoutFrame = false;
    }
    if (session.timerId !== null) {
      clearTimeout(session.timerId);
      session.timerId = null;
    }
  }

  function completeTokenOnce(session: GuardSession, token: number) {
    if (session.completed || token <= 0) {
      return;
    }
    session.completed = true;
    try {
      void api.settleOpeningGuard(token).catch(() => {});
    } catch {}
  }

  function finalizeSession(
    session: GuardSession,
    reason: "settled" | "canceled",
  ) {
    clearSessionTimers(session);
    if (reason === "settled") {
      session.settled = true;
    } else {
      session.canceled = true;
    }
    if (activeSession === session) {
      activeSession = null;
    }
    if (session.token !== null) {
      completeTokenOnce(session, session.token);
    }
  }

  function armSessionFallback(session: GuardSession, fallbackMs: number) {
    if (
      fallbackMs <= 0 ||
      session.settled ||
      session.canceled ||
      activeSession !== session
    ) {
      return;
    }
    if (session.timerId !== null) {
      clearTimeout(session.timerId);
    }
    session.timerId = setTimeout(() => {
      session.timerId = null;
      finalizeSession(session, "settled");
    }, fallbackMs);
  }

  function createInertHandle(tabId: number | null): OpeningGuardHandle {
    return {
      id: 0,
      tabId,
      waitReady: () => Promise.resolve(false),
      settle() {},
      cancel() {},
      scheduleAfterPaint() {},
      armFallback() {},
      isCurrent: () => false,
    };
  }

  function begin(request: BeginOpeningGuardRequest): OpeningGuardHandle {
    if (activeSession !== null) {
      finalizeSession(activeSession, "canceled");
    }
    const tabId = request.tabId ?? null;
    if (request.root === "" || request.path === "") {
      return createInertHandle(tabId);
    }
    const session: GuardSession = {
      id: nextId++,
      tabId,
      token: null,
      settled: false,
      canceled: false,
      completed: false,
      frameId: null,
      usingTimeoutFrame: false,
      timerId: null,
      ready: Promise.resolve(0),
    };
    activeSession = session;

    if (request.fallbackMs !== undefined && request.fallbackMs > 0) {
      armSessionFallback(session, request.fallbackMs);
    }

    let pending: Promise<number>;
    try {
      pending = api.beginOpeningGuard(
        request.kind ?? "workspace",
        request.root,
        request.path,
      );
    } catch {
      pending = Promise.resolve(0);
    }

    session.ready = pending.then(
      (acquired) => {
        if (typeof acquired !== "number" || acquired <= 0) {
          clearSessionTimers(session);
          session.canceled = true;
          if (activeSession === session) {
            activeSession = null;
          }
          return 0;
        }
        if (
          session.settled ||
          session.canceled ||
          activeSession !== session
        ) {
          completeTokenOnce(session, acquired);
          return acquired;
        }
        session.token = acquired;
        return acquired;
      },
      () => {
        clearSessionTimers(session);
        session.canceled = true;
        if (activeSession === session) {
          activeSession = null;
        }
        return 0;
      },
    );

    return {
      get id() {
        return session.id;
      },
      get tabId() {
        return session.tabId;
      },
      waitReady() {
        return session.ready.then(
          () =>
            activeSession === session &&
            !session.canceled &&
            !session.settled,
        );
      },
      settle() {
        finalizeSession(session, "settled");
      },
      cancel() {
        finalizeSession(session, "canceled");
      },
      scheduleAfterPaint(fallbackMs = 2000) {
        if (
          session.settled ||
          session.canceled ||
          activeSession !== session
        ) {
          return;
        }
        clearSessionTimers(session);
        const finish = () => finalizeSession(session, "settled");
        if (fallbackMs > 0) {
          session.timerId = setTimeout(() => {
            session.timerId = null;
            finish();
          }, fallbackMs);
        }
        const first = requestFrame(() => {
          session.frameId = null;
          session.usingTimeoutFrame = false;
          if (
            session.settled ||
            session.canceled ||
            activeSession !== session
          ) {
            return;
          }
          const second = requestFrame(() => {
            session.frameId = null;
            session.usingTimeoutFrame = false;
            finish();
          });
          session.frameId = second.id;
          session.usingTimeoutFrame = second.timeout;
        });
        session.frameId = first.id;
        session.usingTimeoutFrame = first.timeout;
      },
      armFallback(fallbackMs = 4000) {
        if (
          session.settled ||
          session.canceled ||
          activeSession !== session
        ) {
          return;
        }
        clearSessionTimers(session);
        armSessionFallback(session, fallbackMs);
      },
      isCurrent() {
        return (
          activeSession === session && !session.canceled && !session.settled
        );
      },
    };
  }

  function currentId(): number | null {
    return activeSession?.id ?? null;
  }

  function settleTab(tabId: number) {
    if (activeSession !== null && activeSession.tabId === tabId) {
      finalizeSession(activeSession, "settled");
    }
  }

  function cancelCurrent() {
    if (activeSession !== null) {
      finalizeSession(activeSession, "canceled");
    }
  }

  function dispose() {
    cancelCurrent();
  }

  return {
    begin,
    currentId,
    settleTab,
    cancelCurrent,
    dispose,
  };
}
