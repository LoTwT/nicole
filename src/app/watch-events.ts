import type { WorkspaceFileEvent } from "../services/watch";
import { containsRelativePath, relativeParent } from "./paths";

export type DocumentWatchResult = "none" | "modified" | "deleted";

export interface WatchClassification {
  document: DocumentWatchResult;
  refreshPaths: string[];
}

export function classifyWatchEvents(
  events: readonly WorkspaceFileEvent[],
  currentPath: string | null,
  isWorkspaceDocument: boolean,
): WatchClassification {
  const refresh = new Set<string>();
  let document: DocumentWatchResult = "none";

  for (const event of events) {
    if (event.op === "hint" || !event.path) {
      continue;
    }
    refresh.add(relativeParent(event.path));
    if (event.oldPath) {
      refresh.add(relativeParent(event.oldPath));
    }

    if (!isWorkspaceDocument || currentPath === null) {
      continue;
    }

    if (event.isDir) {
      const removedFolder =
        event.op === "remove" ||
        (event.op === "rename" &&
          typeof event.oldPath === "string" &&
          event.oldPath !== event.path);
      if (
        removedFolder &&
        (containsRelativePath(event.path, currentPath) ||
          (event.oldPath !== undefined &&
            containsRelativePath(event.oldPath, currentPath)))
      ) {
        document = "deleted";
      }
      continue;
    }

    if (event.op === "remove" && event.path === currentPath) {
      document = "deleted";
      continue;
    }
    if (event.op === "rename") {
      if (event.oldPath === currentPath && event.path !== currentPath) {
        document = "deleted";
        continue;
      }
      if (event.path === currentPath) {
        document = "modified";
        continue;
      }
    }
    if (
      (event.op === "create" || event.op === "write") &&
      event.path === currentPath
    ) {
      document = "modified";
    }
  }

  return {
    document,
    refreshPaths: [...refresh].filter((path) => path !== ""),
  };
}
