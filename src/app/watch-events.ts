import type { WorkspaceFileEvent } from "../services/watch";
import { containsRelativePath, relativeParent } from "./paths";

export function classifyWatchEvents(
  events: readonly WorkspaceFileEvent[], currentPath: string | null, isWorkspaceDocument: boolean,
): { document: "none" | "modified" | "deleted"; refreshPaths: string[] } {
  const refresh = new Set<string>();
  let document: "none" | "modified" | "deleted" = "none";
  for (const e of events) {
    if (e.op === "hint" || !e.path) continue;
    refresh.add(relativeParent(e.path));
    if (e.oldPath) refresh.add(relativeParent(e.oldPath));
    if (!isWorkspaceDocument || currentPath === null) continue;
    if (e.isDir) {
      const removed = e.op === "remove" || (e.op === "rename" && typeof e.oldPath === "string" && e.oldPath !== e.path);
      if (removed && (containsRelativePath(e.path, currentPath) || (e.oldPath !== undefined && containsRelativePath(e.oldPath, currentPath)))) {
        document = "deleted";
      }
    } else if ((e.op === "remove" && e.path === currentPath) || (e.op === "rename" && e.oldPath === currentPath && e.path !== currentPath)) {
      document = "deleted";
    } else if (e.path === currentPath && (e.op === "rename" || e.op === "create" || e.op === "write")) {
      document = "modified";
    }
  }
  return { document, refreshPaths: [...refresh].filter(Boolean) };
}
