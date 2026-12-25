import { Channel } from "mygo-runtime";

import {
  Workspace,
  type FileWatchPart,
  type WorkspaceFileEvent,
} from "./mygo";

export type { WorkspaceFileEvent };

export interface WorkspaceWatcher {
  ready: Promise<void>;
  closed: Promise<void>;
  close(): void;
}

export function watchWorkspace(
  generation: number,
  onEvents: (events: WorkspaceFileEvent[]) => void,
): WorkspaceWatcher {
  const parts = new Channel<FileWatchPart>();
  let resolveReady!: () => void;
  let rejectReady!: (reason?: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const closed = Workspace.watch(generation, parts)
    .catch((error: unknown) => {
      rejectReady(error);
      throw error;
    })
    .finally(() => parts.close());

  parts.onmessage = (part) => {
    if (part.type === "ready") {
      resolveReady();
      return;
    }
    if (part.type === "events") {
      onEvents(part.events ?? []);
    }
  };

  return {
    ready,
    closed,
    close: () => parts.close(),
  };
}
