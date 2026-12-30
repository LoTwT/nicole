import { markdownLanguage } from "@codemirror/lang-markdown";
import { scanFrontmatter } from "../editor/frontmatter";
import { decodeLinkDestination } from "../image-url";
import {
  RenameCanceledError, encodeWorkspaceLinkPath, hasExcludedWorkspaceEntrySegment,
  hasIgnoredParentDirectory, isIgnoredDirectorySegment, relativeWorkspaceLinkPath,
  remapNestedPath, resolveWorkspaceRelativePath,
} from "./paths";

export { RenameCanceledError };
export interface ReferenceDocumentUpdate {
  path: string; content: string; newPath: string;
  edits: { from: number; to: number; before: string; after: string }[]; updatedContent: string;
}

export const renamedReferencePath = (source: string, oldPath: string, newPath: string, isDir: boolean): string =>
  remapNestedPath(source, oldPath, newPath, isDir) ?? source;
export const frontmatterEnd = (source: string): number =>
  scanFrontmatter(source, { requireOpeningNewline: true })?.to ?? 0;

function rewriteDestination(
  raw: string, source: string, movedSource: string, oldPath: string, newPath: string, isDir: boolean,
): string | null {
  const decoded = decodeLinkDestination(raw);
  if (decoded.startsWith("#")) return null;
  const at = decoded.indexOf("#"), destination = at < 0 ? decoded : decoded.slice(0, at);
  const target = resolveWorkspaceRelativePath(destination, source);
  if (!target) return null;
  const movedTarget = renamedReferencePath(target, oldPath, newPath, isDir);
  if (
    hasExcludedWorkspaceEntrySegment(movedTarget) || hasIgnoredParentDirectory(movedTarget) ||
    (isDir && movedTarget === newPath && isIgnoredDirectorySegment(movedTarget.slice(movedTarget.lastIndexOf("/") + 1))) ||
    (destination.startsWith("/") ? movedTarget === target : resolveWorkspaceRelativePath(destination, movedSource) === movedTarget)
  ) return null;
  const nextPath = destination.startsWith("/")
    ? `/${encodeWorkspaceLinkPath(movedTarget)}`
    : encodeWorkspaceLinkPath(relativeWorkspaceLinkPath(movedSource, movedTarget));
  const shell = raw.startsWith("<") && raw.endsWith(">"), address = shell ? raw.slice(1, -1) : raw;
  let rawFragAt = -1;
  for (let i = 0; i < address.length; i++) {
    const token = address[i] === "\\" ? address.slice(i, i + 2)
      : address[i] === "&" ? /^&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]+);/.exec(address.slice(i))?.[0] : undefined;
    if (token) { if (decodeLinkDestination(token).includes("#")) { rawFragAt = i; break; } i += token.length - 1; }
    else if (address[i] === "#") { rawFragAt = i; break; }
  }
  const rewritten = nextPath + (rawFragAt < 0 ? "" : address.slice(rawFragAt));
  return shell ? `<${rewritten}>` : rewritten;
}

function destinationWindowMayMatch(content: string, seg: string): boolean {
  return ["](", "]:"].some((marker) => {
    for (let offset = 0; ; ) {
      const idx = content.indexOf(marker, offset);
      if (idx < 0) return false;
      const start = idx + 2, nl1 = content.indexOf("\n", start), nl2 = nl1 >= 0 ? content.indexOf("\n", nl1 + 1) : -1;
      const s = content.slice(start, nl1 < 0 ? content.length : nl2 >= 0 ? nl2 : content.length);
      if (s.includes(seg) || s.includes("%") || s.includes("\\") || s.includes("&")) return true;
      offset = start;
    }
  });
}

export function planLinkReferenceUpdates(
  documents: readonly { path: string; content: string }[], oldPath: string, newPath: string, isDir: boolean,
): ReferenceDocumentUpdate[] {
  const updates: ReferenceDocumentUpdate[] = [], seg = oldPath.slice(oldPath.lastIndexOf("/") + 1);
  for (const doc of documents) {
    const movedSource = renamedReferencePath(doc.path, oldPath, newPath, isDir);
    if (!doc.content.includes("](") && !doc.content.includes("]:")) {
      if (movedSource !== doc.path) updates.push({ ...doc, newPath: movedSource, edits: [], updatedContent: doc.content });
      continue;
    }
    if (movedSource === doc.path && seg && !destinationWindowMayMatch(doc.content, seg)) continue;
    const edits: ReferenceDocumentUpdate["edits"] = [], metaEnd = frontmatterEnd(doc.content);
    markdownLanguage.parser.parse(metaEnd === 0 ? doc.content : doc.content.slice(metaEnd)).iterate({
      enter(node) {
        const parent = node.node.parent?.name;
        if (node.name !== "URL" || (parent !== "Link" && parent !== "Image" && parent !== "LinkReference")) return;
        const from = node.from + metaEnd, to = node.to + metaEnd, before = doc.content.slice(from, to);
        const after = rewriteDestination(before, doc.path, movedSource, oldPath, newPath, isDir);
        if (after !== null && after !== before) edits.push({ from, to, before, after });
      },
    });
    if (!edits.length && movedSource === doc.path) continue;
    let updatedContent = doc.content;
    if (edits.length) {
      let cursor = 0;
      updatedContent = edits.map((e) => { const chunk = doc.content.slice(cursor, e.from) + e.after; cursor = e.to; return chunk; }).join("") + doc.content.slice(cursor);
    }
    updates.push({ ...doc, newPath: movedSource, edits, updatedContent });
  }
  return updates;
}
