import { encodePathSegment, isVisibleWorkspacePath, resolveWorkspaceRelativePath } from "./app/paths";

export const IMAGE_SCHEME = "nicole-image";
const IMAGE_ORIGIN = `${IMAGE_SCHEME}://localhost`;
const ABSOLUTE_URL = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"]);
const DESTINATION_SPACE_OR_CONTROL = /[\u0000-\u0020\u007F]/;
const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const CHARACTER_REFERENCE = /^&(?:#([0-9]+)|#[xX]([0-9A-Fa-f]+)|([A-Za-z][A-Za-z0-9]+));/;
const XML_ENTITIES: Readonly<Record<string, string>> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };

const namedEntityCache = new Map<string, string | null>();
let entityDecoder: HTMLDivElement | null = null;

function hasImageExtension(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 && IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

const isEscapedPunct = (v: string, i: number) => v[i] === "\\" && i + 1 < v.length && ASCII_PUNCTUATION.test(v[i + 1]!);

export function parseMarkdownDestination(source: string): string {
  const t = source.trim();
  return t.length >= 2 && t.startsWith("<") && t.endsWith(">") ? t.slice(1, -1) : t;
}

export function decodeCharacterReference(reference: string): string | null {
  const numeric = /^&#(?:([0-9]+)|[xX]([0-9A-Fa-f]+));$/.exec(reference);
  if (numeric) {
    const code = Number.parseInt(numeric[1] ?? numeric[2]!, numeric[1] ? 10 : 16);
    return !Number.isFinite(code) || code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? null : String.fromCodePoint(code);
  }
  const fast = XML_ENTITIES[reference];
  if (fast !== undefined) return fast;
  if (!/^&[A-Za-z][A-Za-z0-9]+;$/.test(reference)) return null;
  if (namedEntityCache.has(reference)) return namedEntityCache.get(reference)!;
  if (typeof document === "undefined") return null;
  (entityDecoder ??= document.createElement("div")).innerHTML = `<span data-entity="${reference}"></span>`;
  const decoded = entityDecoder.firstElementChild?.getAttribute("data-entity") ?? "";
  const result = decoded === reference ? null : decoded;
  if (namedEntityCache.size >= 1024) namedEntityCache.clear();
  namedEntityCache.set(reference, result);
  return result;
}

export function decodeLinkDestination(source: string): string {
  const value = parseMarkdownDestination(source);
  if (!value.includes("\\") && !value.includes("&")) return value;
  let result = "";
  for (let i = 0; i < value.length; i++) {
    if (isEscapedPunct(value, i)) { result += value[++i]!; continue; }
    if (value[i] === "&") {
      const m = CHARACTER_REFERENCE.exec(value.slice(i));
      const decoded = m ? decodeCharacterReference(m[0]) : null;
      if (m && decoded !== null) { result += decoded; i += m[0].length - 1; continue; }
    }
    result += value[i]!;
  }
  return result;
}

function endsWithOddBackslashes(value: string): boolean {
  let count = 0;
  for (let i = value.length - 1; i >= 0 && value[i] === "\\"; i--) count++;
  return count % 2 === 1;
}

function hasBalancedDestinationParens(value: string): boolean {
  let depth = 0;
  for (let i = 0; i < value.length; i++) {
    if (isEscapedPunct(value, i)) i++;
    else if (value[i] === "(") depth++;
    else if (value[i] === ")" && --depth < 0) return false;
  }
  return depth === 0;
}

function escapeAngleDestination(value: string): string {
  const source = endsWithOddBackslashes(value) ? `${value.slice(0, -1)}%5C` : value;
  let result = "";
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (isEscapedPunct(source, i)) result += ch + source[++i]!;
    else if (ch === "<" || ch === ">" || /[\u0000-\u001F\u007F]/.test(ch)) {
      result += `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;
    } else result += ch;
  }
  return result;
}

export function formatMarkdownDestination(value: string, options: { explicitEmpty?: boolean } = {}): string {
  if (value === "") return options.explicitEmpty ? "<>" : "";
  const isBare = !value.startsWith("<") && !DESTINATION_SPACE_OR_CONTROL.test(value) && !endsWithOddBackslashes(value) && hasBalancedDestinationParens(value);
  return isBare ? value : `<${escapeAngleDestination(value)}>`;
}

function resolveImageSource(src: string, docPath: string | null, decoded = false): { kind: "remote"; url: string } | { kind: "local"; path: string } | null {
  const trimmed = decoded ? src : decodeLinkDestination(src);
  if (!trimmed) return null;
  const scheme = ABSOLUTE_URL.exec(trimmed)?.[1]?.toLowerCase();
  if (scheme !== undefined) {
    return scheme === "http" || scheme === "https" || (scheme === "data" && /^data:image\//i.test(trimmed)) ? { kind: "remote", url: trimmed } : null;
  }
  if (trimmed.startsWith("//") || trimmed.includes("#") || !docPath) return null;
  const resolved = resolveWorkspaceRelativePath(trimmed, docPath);
  return resolved && isVisibleWorkspacePath(resolved) && hasImageExtension(resolved) ? { kind: "local", path: resolved } : null;
}

export function workspaceImageUrl(workspacePath: string, generation: number): string | null {
  if (!Number.isSafeInteger(generation) || generation <= 0 || !isVisibleWorkspacePath(workspacePath) || !hasImageExtension(workspacePath)) {
    return null;
  }
  return `${IMAGE_ORIGIN}/${generation}/${workspacePath.split("/").map(encodeURIComponent).join("/")}`;
}

export const isWorkspacePreviewableImage = (workspacePath: string): boolean => workspaceImageUrl(workspacePath, 1) !== null;

export function resolveImageUrl(
  src: string,
  docPath: string | null,
  generation: number,
  options?: { readonly decoded?: boolean },
): string | null {
  const s = resolveImageSource(src, docPath, options?.decoded === true);
  return !s ? null : s.kind === "remote" ? s.url : workspaceImageUrl(s.path, generation);
}

export function resolveLocalImagePath(src: string, docPath: string | null): string | null {
  const s = resolveImageSource(src, docPath);
  return s?.kind === "local" ? s.path : null;
}

export function formatImageDestination(raw: string): string {
  const trimmed = parseMarkdownDestination(raw);
  if (!trimmed || trimmed.startsWith("//") || ABSOLUTE_URL.test(trimmed)) return trimmed;
  const suffixAt = trimmed.search(/[?#]/);
  const pathPart = suffixAt === -1 ? trimmed : trimmed.slice(0, suffixAt);
  const suffix = suffixAt === -1 ? "" : trimmed.slice(suffixAt);
  const encoded: string[] = [];
  for (const part of pathPart.split("/")) {
    if (part === "" || part === "." || part === "..") { encoded.push(part); continue; }
    try {
      const decoded = decodeURIComponent(part);
      encoded.push(decoded === "." || decoded === ".." ? part : encodePathSegment(decoded));
    } catch { return trimmed; }
  }
  return encoded.join("/") + suffix;
}
