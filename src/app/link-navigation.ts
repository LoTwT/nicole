import { markdownLanguage } from "@codemirror/lang-markdown";

import type { DocumentHeading } from "../editor/headings";
import { parseMarkdownDestination } from "../image-url";
import { resolveWorkspaceRelativePath } from "./paths";

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const CHARACTER_REFERENCE =
  /^&(?:#([0-9]+)|#[xX]([0-9A-Fa-f]+)|([A-Za-z][A-Za-z0-9]+));/;
const CONTROL = /[\u0000-\u001F\u007F]/;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const SKIP_HEADING_NODES = new Set([
  "HeaderMark",
  "LinkMark",
  "LinkTitle",
  "URL",
  "CodeMark",
  "EmphasisMark",
  "StrikethroughMark",
  "QuoteMark",
  "ListMark",
  "HTMLTag",
  "Comment",
  "ProcessingInstruction",
]);

export interface LinkSource {
  kind: "workspace" | "single";
  path: string;
  root: string | null;
}

const EXCLUDED_LINK_ENTRIES = new Set([
  ".git",
  ".ds_store",
  "thumbs.db",
  "desktop.ini",
]);
const WORKSPACE_TEMP_FILE = /^\.nicole-[0-9a-f]{16}\.tmp$/i;

function isVisibleWorkspaceLinkPath(rel: string): boolean {
  const parts = rel.split("/");
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    const lower = part.toLowerCase();
    if (
      part === "" ||
      part === "." ||
      part === ".." ||
      EXCLUDED_LINK_ENTRIES.has(lower) ||
      WORKSPACE_TEMP_FILE.test(part)
    ) {
      return false;
    }
    if (
      index < parts.length - 1 &&
      (part.startsWith(".") || lower === "node_modules")
    ) {
      return false;
    }
  }
  return true;
}

export type LinkDestination =
  | { kind: "empty" }
  | { kind: "external"; url: string }
  | { kind: "fragment"; fragment: string }
  | { kind: "workspace"; path: string; fragment: string | null }
  | { kind: "workspace-file"; path: string; fragment: string | null }
  | { kind: "unsupported"; message: string };

function decodeOnce(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

let entityDecoder: HTMLDivElement | null = null;

function decodeCharacterReference(reference: string): string | null {
  const numeric = /^&#(?:([0-9]+)|[xX]([0-9A-Fa-f]+));$/.exec(reference);
  if (numeric !== null) {
    const code = Number.parseInt(numeric[1] ?? numeric[2]!, numeric[1] ? 10 : 16);
    if (
      !Number.isFinite(code) ||
      code === 0 ||
      code > 0x10ffff ||
      (code >= 0xd800 && code <= 0xdfff)
    ) {
      return null;
    }
    return String.fromCodePoint(code);
  }
  if (!/^&[A-Za-z][A-Za-z0-9]+;$/.test(reference)) return null;
  if (typeof document === "undefined") return null;
  entityDecoder ??= document.createElement("div");
  entityDecoder.innerHTML = `<span data-entity="${reference}"></span>`;
  const decoded = entityDecoder.firstElementChild?.getAttribute("data-entity") ?? "";
  return decoded === reference ? null : decoded;
}

export function decodeLinkDestination(source: string): string {
  const value = parseMarkdownDestination(source);
  let result = "";
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!;
    if (
      character === "\\" &&
      index + 1 < value.length &&
      ASCII_PUNCTUATION.test(value[index + 1]!)
    ) {
      result += value[index + 1]!;
      index += 1;
      continue;
    }
    if (character === "&") {
      const match = CHARACTER_REFERENCE.exec(value.slice(index));
      if (match !== null) {
        const decoded = decodeCharacterReference(match[0]);
        if (decoded !== null) {
          result += decoded;
          index += match[0].length - 1;
          continue;
        }
      }
    }
    result += character;
  }
  return result;
}

function isHttpDestination(value: string): boolean {
  if (CONTROL.test(value)) return false;
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.hostname !== ""
    );
  } catch {
    return false;
  }
}

export function classifyLinkDestination(
  source: string,
  sourceLink: LinkSource,
): LinkDestination {
  const value = decodeLinkDestination(source);
  if (value.trim() === "") return { kind: "empty" };

  if (isHttpDestination(value)) return { kind: "external", url: value };

  if (SCHEME.test(value)) {
    return {
      kind: "unsupported",
      message: "只支持 HTTP(S) 链接或工作区内的文件",
    };
  }

  if (value.startsWith("#")) {
    const fragment = decodeOnce(value.slice(1));
    return fragment === null
      ? { kind: "unsupported", message: "链接锚点编码无效" }
      : { kind: "fragment", fragment };
  }

  if (sourceLink.kind !== "workspace" || sourceLink.root === null) {
    return {
      kind: "unsupported",
      message: "单文件标签页只支持当前文档锚点和 HTTP(S) 链接",
    };
  }

  const fragmentAt = value.indexOf("#");
  const rawPath = fragmentAt === -1 ? value : value.slice(0, fragmentAt);
  const rawFragment = fragmentAt === -1 ? null : value.slice(fragmentAt + 1);
  const path = resolveWorkspaceRelativePath(rawPath, sourceLink.path);
  if (path === null || !isVisibleWorkspaceLinkPath(path)) {
    return {
      kind: "unsupported",
      message: "只支持工作区可见目录内的文件链接",
    };
  }
  const fragment = rawFragment === null ? null : decodeOnce(rawFragment);
  if (rawFragment !== null && fragment === null) {
    return { kind: "unsupported", message: "链接锚点编码无效" };
  }
  if (/\.md$/i.test(path)) {
    return { kind: "workspace", path, fragment };
  }
  return { kind: "workspace-file", path, fragment };
}

function decodeHeadingEntity(source: string, node: {
  name: string;
  from: number;
  to: number;
}): string | null {
  if (node.name !== "Entity") return null;
  return decodeCharacterReference(source.slice(node.from, node.to));
}

const HEADING_SYNTAX_CHAR = /[\\&*_`~[\]<>!]/;

function visibleHeadingSource(source: string): string {
  if (!HEADING_SYNTAX_CHAR.test(source)) return source;
  const prefix = "x ";
  const wrapped = prefix + source;
  const replacements: { from: number; to: number; text: string }[] = [];
  markdownLanguage.parser.parse(wrapped).iterate({
    enter(node) {
      if (node.to <= prefix.length) return false;
      const from = Math.max(0, node.from - prefix.length);
      const to = node.to - prefix.length;
      if (SKIP_HEADING_NODES.has(node.name)) {
        replacements.push({ from, to, text: "" });
        return false;
      }
      if (node.name === "Escape") {
        replacements.push({
          from,
          to,
          text: source.slice(from + 1, to),
        });
        return false;
      }
      if (node.name === "Entity") {
        replacements.push({
          from,
          to,
          text:
            decodeHeadingEntity(source, { name: node.name, from, to }) ??
            source.slice(from, to),
        });
        return false;
      }
    },
  });
  replacements.sort((left, right) => left.from - right.from);
  let text = "";
  let position = 0;
  for (const replacement of replacements) {
    if (replacement.from < position) continue;
    text += source.slice(position, replacement.from);
    text += replacement.text;
    position = replacement.to;
  }
  text += source.slice(position);
  return text;
}

export function visibleHeadingText(source: string): string {
  return visibleHeadingSource(source).replace(/\s+/g, " ").trim();
}

function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/ /g, "-")
    .replace(/[^\p{L}\p{N}_-]/gu, "");
}

export function headingAnchorIds(
  headings: readonly DocumentHeading[],
): string[] {
  const used = new Set<string>();
  return headings.map((heading) => {
    const base = slugifyHeading(visibleHeadingSource(heading.text));
    let id = base;
    let suffix = 1;
    while (used.has(id)) {
      id = `${base}-${suffix}`;
      suffix += 1;
    }
    used.add(id);
    return id;
  });
}

export function findHeadingByFragment(
  headings: readonly DocumentHeading[],
  fragment: string,
): DocumentHeading | null {
  const ids = headingAnchorIds(headings);
  const index = ids.indexOf(fragment);
  if (index !== -1) return headings[index] ?? null;
  return (
    headings.find((heading) => visibleHeadingText(heading.text) === fragment) ??
    null
  );
}
