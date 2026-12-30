import { markdownLanguage } from "@codemirror/lang-markdown";
import type { DocumentHeading } from "../editor/headings";
import { readLRU, writeLRU } from "../editor/rendering/text-utils";
import { decodeCharacterReference, decodeLinkDestination } from "../image-url";
import { isVisibleWorkspacePath, resolveWorkspaceRelativePath } from "./paths";

export { decodeLinkDestination };

const CONTROL = /[\u0000-\u001F\u007F]/, SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const SKIP_HEADING_NODES = new Set([
  "HeaderMark", "LinkMark", "LinkLabel", "LinkTitle", "URL", "CodeMark", "EmphasisMark",
  "StrikethroughMark", "QuoteMark", "ListMark", "HTMLTag", "Comment", "ProcessingInstruction",
]);
const decodeOnce = (value: string): string | null => { try { return decodeURIComponent(value); } catch { return null; } };

function isHttpDestination(value: string): boolean {
  if (CONTROL.test(value)) return false;
  try { const p = new URL(value); return (p.protocol === "http:" || p.protocol === "https:") && p.hostname !== ""; }
  catch { return false; }
}

export function classifyLinkDestination(
  source: string, sourceLink: { kind: "workspace" | "single"; path: string; root: string | null },
) {
  const value = decodeLinkDestination(source);
  if (!value.trim()) return { kind: "empty" as const };
  if (isHttpDestination(value)) return { kind: "external" as const, url: value };
  if (SCHEME.test(value)) return { kind: "unsupported" as const, message: "只支持 HTTP(S) 链接或工作区内的文件" };
  if (value.startsWith("#")) {
    const fragment = decodeOnce(value.slice(1));
    return fragment === null ? { kind: "unsupported" as const, message: "链接锚点编码无效" } : { kind: "fragment" as const, fragment };
  }
  if (sourceLink.kind !== "workspace" || sourceLink.root === null) {
    return { kind: "unsupported" as const, message: "单文件标签页只支持当前文档锚点和 HTTP(S) 链接" };
  }
  const at = value.indexOf("#");
  const path = resolveWorkspaceRelativePath(at === -1 ? value : value.slice(0, at), sourceLink.path);
  if (path === null || !isVisibleWorkspacePath(path)) return { kind: "unsupported" as const, message: "只支持工作区可见目录内的文件链接" };
  const fragment = at === -1 ? null : decodeOnce(value.slice(at + 1));
  return at !== -1 && fragment === null
    ? { kind: "unsupported" as const, message: "链接锚点编码无效" }
    : { kind: (/\.md$/i.test(path) ? "workspace" : "workspace-file") as "workspace" | "workspace-file", path, fragment };
}

const HEADING_SYNTAX_CHAR = /[\\&*_`~[\]<>!]/;
const visibleHeadingSourceCache = new Map<string, string>();

function visibleHeadingSource(source: string): string {
  if (!HEADING_SYNTAX_CHAR.test(source)) return source;
  const cached = readLRU(visibleHeadingSourceCache, source);
  if (cached !== undefined) return cached;
  const prefix = "x ", replacements: { from: number; to: number; text: string }[] = [];
  markdownLanguage.parser.parse(prefix + source).iterate({
    enter(node) {
      if (node.to <= prefix.length) return false;
      const from = Math.max(0, node.from - prefix.length), to = node.to - prefix.length;
      if (SKIP_HEADING_NODES.has(node.name)) { replacements.push({ from, to, text: "" }); return false; }
      if (node.name === "Escape") { replacements.push({ from, to, text: source.slice(from + 1, to) }); return false; }
      if (node.name === "Entity") { const raw = source.slice(from, to); replacements.push({ from, to, text: decodeCharacterReference(raw) ?? raw }); return false; }
    },
  });
  let text = "", pos = 0;
  for (const rep of replacements.sort((l, r) => l.from - r.from)) {
    if (rep.from >= pos) { text += source.slice(pos, rep.from) + rep.text; pos = rep.to; }
  }
  text += source.slice(pos);
  writeLRU(visibleHeadingSourceCache, source, text, 1024);
  return text;
}

export const visibleHeadingText = (source: string): string => visibleHeadingSource(source).replace(/\s+/g, " ").trim();

export function headingAnchorIds(headings: readonly DocumentHeading[]): string[] {
  const used = new Set<string>();
  return headings.map((h) => {
    const base = visibleHeadingSource(h.text).toLowerCase().replace(/ /g, "-").replace(/[^\p{L}\p{N}_-]/gu, "");
    if (!base) return "";
    let id = base;
    for (let suffix = 1; used.has(id); suffix++) id = `${base}-${suffix}`;
    used.add(id);
    return id;
  });
}

export function findHeadingByFragment(headings: readonly DocumentHeading[], fragment: string): DocumentHeading | null {
  if (!fragment) return null;
  const idx = headingAnchorIds(headings).indexOf(fragment);
  return idx !== -1 ? (headings[idx] ?? null) : (headings.find((h) => visibleHeadingText(h.text) === fragment) ?? null);
}
