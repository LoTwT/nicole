import type { DocumentTabModel } from "./app/tabs";
import type { RecoveryItem } from "./services/backend";

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

export async function flushMicrotasks(ticks = 20) {
  for (let i = 0; i < ticks; i += 1) await Promise.resolve();
}

let nextDocTabId = 1;
export function makeDocTab(overrides: Partial<DocumentTabModel> = {}): DocumentTabModel {
  const path = overrides.path ?? "a.md";
  return {
    id: overrides.id ?? nextDocTabId++,
    kind: "workspace",
    path,
    name: overrides.name ?? (path.split("/").pop() || path),
    text: "# A\n",
    originalText: "# A\n",
    lineEnding: "\n",
    mixedLineEndings: false,
    savePhase: "saved",
    saveError: null,
    saveErrorDetail: null,
    externalState: "none",
    revision: 0,
    generation: 1,
    restored: false,
    recoveryId: null,
    snapshot: null,
    ...overrides,
  };
}

export function makeRecoveryItem(overrides: Partial<RecoveryItem> = {}): RecoveryItem {
  const path = overrides.path ?? "a.md";
  return {
    id: "0123456789abcdef",
    kind: "workspace",
    root: "/notes",
    path,
    name: overrides.name ?? (path.split("/").pop() || path),
    savedAt: "2026-01-01T00:00:00.000Z",
    lineEnding: "\n",
    text: "# A\nmore\n",
    diskText: "# A\n",
    diskState: "same",
    restorable: true,
    ...overrides,
  };
}
