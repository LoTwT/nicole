import { markdownLanguage } from "@codemirror/lang-markdown";

import { scanFrontmatter } from "../editor/frontmatter";
import { decodeLinkDestination } from "./link-navigation";
import {
  containsRelativePath,
  encodeWorkspaceLinkPath,
  resolveWorkspaceRelativePath,
} from "./paths";

export { encodeWorkspaceLinkPath };

export interface ReferenceDocument {
  path: string;
  content: string;
}

export interface ReferenceTextEdit {
  from: number;
  to: number;
  before: string;
  after: string;
}

export interface ReferenceDocumentUpdate extends ReferenceDocument {
  newPath: string;
  edits: ReferenceTextEdit[];
  updatedContent: string;
}

export class RenameCanceledError extends Error {
  readonly renameCanceled = true;

  constructor(message = "已取消重命名。") {
    super(message);
    this.name = "RenameCanceledError";
  }
}

export function isRenameCanceledError(error: unknown): boolean {
  return (
    (typeof error === "object" &&
      error !== null &&
      "renameCanceled" in error &&
      (error as { renameCanceled?: unknown }).renameCanceled === true) ||
    (error instanceof Error && error.message === "已取消重命名。")
  );
}

const EXCLUDED_WORKSPACE_ENTRY_NAMES = new Set([
  ".git",
  ".ds_store",
  "thumbs.db",
  "desktop.ini",
]);
const WORKSPACE_TEMP_FILE_PATTERN = /^\.nicole-[0-9a-f]{16}\.tmp$/i;
const REFERENCE_BACKUP_PREFIX = ".nicole-reference-backup-";

export function isExcludedWorkspaceEntryName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    EXCLUDED_WORKSPACE_ENTRY_NAMES.has(lower) ||
    lower.startsWith(REFERENCE_BACKUP_PREFIX) ||
    WORKSPACE_TEMP_FILE_PATTERN.test(name)
  );
}

export function hasExcludedWorkspaceEntrySegment(path: string): boolean {
  return path.split("/").some(isExcludedWorkspaceEntryName);
}

export function isHiddenDirectorySegment(segment: string): boolean {
  return segment.startsWith(".");
}

export function isNodeModulesSegment(segment: string): boolean {
  return segment.toLowerCase() === "node_modules";
}

export function isIgnoredDirectorySegment(segment: string): boolean {
  return isHiddenDirectorySegment(segment) || isNodeModulesSegment(segment);
}

export function hasHiddenParentDirectory(path: string): boolean {
  return path.split("/").slice(0, -1).some(isHiddenDirectorySegment);
}

export function hasNodeModulesParentDirectory(path: string): boolean {
  return path.split("/").slice(0, -1).some(isNodeModulesSegment);
}

export function hasIgnoredParentDirectory(path: string): boolean {
  return path.split("/").slice(0, -1).some(isIgnoredDirectorySegment);
}

export function renamedReferencePath(
  source: string,
  oldPath: string,
  newPath: string,
  isDir: boolean,
): string {
  return source === oldPath || (isDir && containsRelativePath(oldPath, source))
    ? newPath + source.slice(oldPath.length)
    : source;
}

export function relativeWorkspaceLinkPath(
  source: string,
  target: string,
): string {
  const parent = source.split("/").slice(0, -1);
  const destination = target.split("/");
  while (parent.length > 0 && parent[0] === destination[0]) {
    parent.shift();
    destination.shift();
  }
  return [...parent.map(() => ".."), ...destination].join("/");
}

export function frontmatterEnd(source: string): number {
  const block = scanFrontmatter(source, { requireOpeningNewline: true });
  return block ? block.to : 0;
}

function rewriteDestination(
  raw: string,
  source: string,
  movedSource: string,
  oldPath: string,
  newPath: string,
  isDir: boolean,
): string | null {
  const decoded = decodeLinkDestination(raw);
  if (decoded.startsWith("#")) return null;
  const fragmentAt = decoded.indexOf("#");
  const destination = fragmentAt < 0 ? decoded : decoded.slice(0, fragmentAt);
  const target = resolveWorkspaceRelativePath(destination, source);
  if (!target) return null;
  const movedTarget = renamedReferencePath(target, oldPath, newPath, isDir);
  const movedTargetName = movedTarget.slice(movedTarget.lastIndexOf("/") + 1);
  if (
    hasExcludedWorkspaceEntrySegment(movedTarget) ||
    hasIgnoredParentDirectory(movedTarget) ||
    (isDir &&
      movedTarget === newPath &&
      isIgnoredDirectorySegment(movedTargetName))
  ) {
    return null;
  }
  if (
    destination.startsWith("/")
      ? movedTarget === target
      : resolveWorkspaceRelativePath(destination, movedSource) === movedTarget
  )
    return null;
  const nextPath = destination.startsWith("/")
    ? `/${encodeWorkspaceLinkPath(movedTarget)}`
    : encodeWorkspaceLinkPath(
        relativeWorkspaceLinkPath(movedSource, movedTarget),
      );
  const shell = raw.startsWith("<") && raw.endsWith(">");
  const address = shell ? raw.slice(1, -1) : raw;
  let rawFragmentAt = -1;
  for (let index = 0; index < address.length; index++) {
    const token =
      address[index] === "\\"
        ? address.slice(index, index + 2)
        : address[index] === "&"
          ? /^&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]+);/.exec(
              address.slice(index),
            )?.[0]
          : undefined;
    if (token) {
      if (decodeLinkDestination(token).includes("#")) {
        rawFragmentAt = index;
        break;
      }
      index += token.length - 1;
    } else if (address[index] === "#") {
      rawFragmentAt = index;
      break;
    }
  }
  const fragment = rawFragmentAt < 0 ? "" : address.slice(rawFragmentAt);
  const rewritten = nextPath + fragment;
  return shell ? `<${rewritten}>` : rewritten;
}

function destinationWindowMayMatch(
  content: string,
  targetSegment: string,
): boolean {
  const checkFrom = (marker: string): boolean => {
    let offset = 0;
    for (;;) {
      const idx = content.indexOf(marker, offset);
      if (idx < 0) return false;
      const start = idx + 2;
      let nl = content.indexOf("\n", start);
      if (nl >= 0) {
        const nl2 = content.indexOf("\n", nl + 1);
        nl = nl2 >= 0 ? nl2 : content.length;
      } else {
        nl = content.length;
      }
      const slice = content.slice(start, nl);
      if (
        slice.includes(targetSegment) ||
        slice.includes("%") ||
        slice.includes("\\") ||
        slice.includes("&")
      ) {
        return true;
      }
      offset = start;
    }
  };
  return checkFrom("](") || checkFrom("]:");
}

export function planLinkReferenceUpdates(
  documents: readonly ReferenceDocument[],
  oldPath: string,
  newPath: string,
  isDir: boolean,
): ReferenceDocumentUpdate[] {
  const updates: ReferenceDocumentUpdate[] = [];
  const targetSegment = oldPath.slice(oldPath.lastIndexOf("/") + 1);
  for (const document of documents) {
    const movedSource = renamedReferencePath(
      document.path,
      oldPath,
      newPath,
      isDir,
    );
    const hasLinkSyntax =
      document.content.includes("](") || document.content.includes("]:");
    if (!hasLinkSyntax) {
      if (movedSource !== document.path) {
        updates.push({
          ...document,
          newPath: movedSource,
          edits: [],
          updatedContent: document.content,
        });
      }
      continue;
    }
    if (
      movedSource === document.path &&
      targetSegment.length > 0 &&
      !destinationWindowMayMatch(document.content, targetSegment)
    ) {
      continue;
    }
    const edits: ReferenceTextEdit[] = [];
    const metadataEnd = frontmatterEnd(document.content);
    const parseInput =
      metadataEnd === 0 ? document.content : document.content.slice(metadataEnd);
    markdownLanguage.parser.parse(parseInput).iterate({
      enter(node) {
        if (node.name !== "URL") return;
        const parentName = node.node.parent?.name;
        if (
          parentName !== "Link" &&
          parentName !== "Image" &&
          parentName !== "LinkReference"
        )
          return;
        const from = node.from + metadataEnd;
        const to = node.to + metadataEnd;
        const before = document.content.slice(from, to);
        const after = rewriteDestination(
          before,
          document.path,
          movedSource,
          oldPath,
          newPath,
          isDir,
        );
        if (after !== null && after !== before)
          edits.push({ from, to, before, after });
      },
    });
    if (!edits.length && movedSource === document.path) continue;
    let updatedContent = document.content;
    if (edits.length > 0) {
      const parts: string[] = [];
      let cursor = 0;
      for (const edit of edits) {
        parts.push(document.content.slice(cursor, edit.from), edit.after);
        cursor = edit.to;
      }
      parts.push(document.content.slice(cursor));
      updatedContent = parts.join("");
    }
    updates.push({ ...document, newPath: movedSource, edits, updatedContent });
  }
  return updates;
}
