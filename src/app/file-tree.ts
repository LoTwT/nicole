import type { FileEntry } from "../services/backend";
import { relativeParent } from "./paths";

export { relativeParent as parentPath };

export interface TreeNode extends FileEntry { children: TreeNode[] | null; expanded: boolean; loading: boolean }
export interface TreeSelection { readonly path: string; readonly isDir: boolean }
export interface TreeEditState { id?: number; kind: "create-file" | "create-folder" | "rename"; target: string; value: string }

export const targetDirectoryForSelection = (selection: TreeSelection | null): string =>
  !selection ? "." : selection.isDir ? selection.path : relativeParent(selection.path);

export function editSelectionRange(edit: TreeEditState): [number, number] {
  if (edit.kind === "create-folder") return [0, edit.value.length];
  const dot = edit.value.lastIndexOf(".");
  return [0, dot > 0 ? dot : edit.value.length];
}

const collator = new Intl.Collator("zh-Hans-CN", { numeric: true });

export const sortEntries = (entries: readonly FileEntry[]): FileEntry[] =>
  [...entries].sort((l, r) => (l.isDir !== r.isDir ? (l.isDir ? -1 : 1) : collator.compare(l.name, r.name)));

const makeTreeNode = (entry: FileEntry, expandedSet: ReadonlySet<string>): TreeNode => ({
  ...entry, children: null, expanded: entry.isDir && expandedSet.has(entry.path), loading: false,
});

export const toTreeNodes = (entries: readonly FileEntry[], expandedSet: ReadonlySet<string>): TreeNode[] =>
  sortEntries(entries).map((entry) => makeTreeNode(entry, expandedSet));

export function expandedPaths(nodes: readonly TreeNode[]): string[] {
  const result: string[] = [];
  const walk = (list: readonly TreeNode[]) => {
    for (const node of list) {
      if (!node.isDir || !node.expanded) continue;
      result.push(node.path);
      if (node.children) walk(node.children);
    }
  };
  walk(nodes);
  return result.sort();
}

export function mergeChildren(
  current: readonly TreeNode[], entries: readonly FileEntry[], expandedSet: ReadonlySet<string>,
): TreeNode[] {
  const byPath = new Map(current.map((node) => [node.path, node]));
  return sortEntries(entries).map((entry) => {
    const existing = byPath.get(entry.path);
    return existing && existing.isDir === entry.isDir
      ? Object.assign(existing, {
          name: entry.name, size: entry.size, isMarkdown: entry.isMarkdown,
          previewKind: entry.previewKind, openPolicy: entry.openPolicy,
        })
      : makeTreeNode(entry, expandedSet);
  });
}

export function findNode(nodes: readonly TreeNode[], path: string): TreeNode | null {
  for (const node of nodes) {
    if (node.path === path) return node;
    if (node.children && path.startsWith(`${node.path}/`)) return findNode(node.children, path);
  }
  return null;
}
