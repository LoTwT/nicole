import type { FileEntry } from "../services/backend";
import { relativeParent } from "./paths";

export { relativeParent as parentPath };

export interface TreeNode extends FileEntry {
  children: TreeNode[] | null;
  expanded: boolean;
  loading: boolean;
}

export interface TreeEditState {
  kind: "create-file" | "create-folder" | "rename";
  target: string;
  value: string;
}

export function editSelectionRange(edit: TreeEditState): [number, number] {
  if (edit.kind === "create-folder") {
    return [0, edit.value.length];
  }
  const dot = edit.value.lastIndexOf(".");
  return dot > 0 ? [0, dot] : [0, edit.value.length];
}

const collator = new Intl.Collator("zh-Hans-CN", { numeric: true });

export function sortEntries(entries: readonly FileEntry[]): FileEntry[] {
  return [...entries].sort((left, right) => {
    if (left.isDir !== right.isDir) {
      return left.isDir ? -1 : 1;
    }
    return collator.compare(left.name, right.name);
  });
}

export function toTreeNodes(
  entries: readonly FileEntry[],
  expandedPaths: ReadonlySet<string>,
): TreeNode[] {
  return sortEntries(entries).map((entry) => ({
    ...entry,
    children: null,
    expanded: entry.isDir && expandedPaths.has(entry.path),
    loading: false,
  }));
}

export function expandedPaths(nodes: readonly TreeNode[]): string[] {
  const result: string[] = [];
  const walk = (list: readonly TreeNode[]) => {
    for (const node of list) {
      if (!node.isDir || !node.expanded) {
        continue;
      }
      result.push(node.path);
      if (node.children) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return result.sort();
}

export function mergeChildren(
  current: readonly TreeNode[],
  entries: readonly FileEntry[],
  expandedSet: ReadonlySet<string>,
): TreeNode[] {
  const byPath = new Map(current.map((node) => [node.path, node]));
  return sortEntries(entries).map((entry) => {
    const existing = byPath.get(entry.path);
    if (existing && existing.isDir === entry.isDir) {
      existing.name = entry.name;
      existing.size = entry.size;
      existing.isMarkdown = entry.isMarkdown;
      existing.previewKind = entry.previewKind;
      existing.openPolicy = entry.openPolicy;
      return existing;
    }
    return {
      ...entry,
      children: null,
      expanded: entry.isDir && expandedSet.has(entry.path),
      loading: false,
    };
  });
}

export function findNode(
  nodes: readonly TreeNode[],
  path: string,
): TreeNode | null {
  for (const node of nodes) {
    if (node.path === path) {
      return node;
    }
    if (
      node.children &&
      path.length > node.path.length &&
      path.charCodeAt(node.path.length) === 47 &&
      path.startsWith(node.path)
    ) {
      return findNode(node.children, path);
    }
  }
  return null;
}
