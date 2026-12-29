import { encodePathSegment, resolveWorkspaceRelativePath } from "./app/paths";

export const IMAGE_SCHEME = "nicole-image";

const IMAGE_ORIGIN = `${IMAGE_SCHEME}://localhost`;
const ABSOLUTE_URL = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"]);

function imageExtension(name: string): string | null {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const extension = name.slice(dot + 1).toLowerCase();
  return IMAGE_EXTENSIONS.has(extension) ? extension : null;
}

type ImageSource =
  | { kind: "remote"; url: string }
  | { kind: "local"; path: string };

export function hasMarkdownDestinationShell(source: string): boolean {
  const trimmed = source.trim();
  return (
    trimmed.length >= 2 && trimmed.startsWith("<") && trimmed.endsWith(">")
  );
}

export function parseMarkdownDestination(source: string): string {
  const trimmed = source.trim();
  return hasMarkdownDestinationShell(trimmed)
    ? trimmed.slice(1, -1)
    : trimmed;
}

const DESTINATION_SPACE_OR_CONTROL = /[\u0000-\u0020\u007F]/;
const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;

function endsWithOddBackslashes(value: string): boolean {
  let count = 0;
  for (let index = value.length - 1; index >= 0; index--) {
    if (value[index] !== "\\") break;
    count += 1;
  }
  return count % 2 === 1;
}

function hasBalancedDestinationParens(value: string): boolean {
  let depth = 0;
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!;
    if (
      character === "\\" &&
      index + 1 < value.length &&
      ASCII_PUNCTUATION.test(value[index + 1]!)
    ) {
      index += 1;
      continue;
    }
    if (character === "(") depth += 1;
    else if (character === ")") {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function isBareMarkdownDestination(value: string): boolean {
  return (
    value !== "" &&
    !value.startsWith("<") &&
    !DESTINATION_SPACE_OR_CONTROL.test(value) &&
    !endsWithOddBackslashes(value) &&
    hasBalancedDestinationParens(value)
  );
}

function escapeAngleDestination(value: string): string {
  const source = endsWithOddBackslashes(value)
    ? `${value.slice(0, -1)}%5C`
    : value;
  let result = "";
  for (let index = 0; index < source.length; index++) {
    const character = source[index]!;
    if (
      character === "\\" &&
      index + 1 < source.length &&
      ASCII_PUNCTUATION.test(source[index + 1]!)
    ) {
      result += character + source[index + 1]!;
      index += 1;
      continue;
    }
    if (
      character === "<" ||
      character === ">" ||
      character === "\n" ||
      character === "\r" ||
      /[\u0000-\u001F\u007F]/.test(character)
    ) {
      result += `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;
      continue;
    }
    result += character;
  }
  return result;
}

export function formatMarkdownDestination(
  value: string,
  options: { explicitEmpty?: boolean } = {},
): string {
  if (value === "") return options.explicitEmpty ? "<>" : "";
  if (isBareMarkdownDestination(value)) return value;
  return `<${escapeAngleDestination(value)}>`;
}

function resolveImageSource(
  src: string,
  docPath: string | null,
): ImageSource | null {
  const trimmed = parseMarkdownDestination(src);
  if (trimmed === "") return null;

  const scheme = ABSOLUTE_URL.exec(trimmed)?.[1]?.toLowerCase();
  if (scheme !== undefined) {
    if (scheme === "http" || scheme === "https") {
      return { kind: "remote", url: trimmed };
    }
    if (scheme === "data" && /^data:image\//i.test(trimmed)) {
      return { kind: "remote", url: trimmed };
    }
    return null;
  }
  if (trimmed.startsWith("//") || trimmed.includes("#")) return null;
  if (docPath === null || docPath === "") return null;

  const resolved = resolveWorkspaceRelativePath(trimmed, docPath);
  if (resolved === null) return null;
  const segments = resolved.split("/");

  for (let index = 0; index < segments.length - 1; index++) {
    const part = segments[index]!;
    if (part.startsWith(".") || part.toLowerCase() === "node_modules") return null;
  }
  const name = segments[segments.length - 1];
  if (name === undefined || imageExtension(name) === null) return null;

  return { kind: "local", path: resolved };
}

export function workspaceImageUrl(
  workspacePath: string,
  generation: number,
): string | null {
  if (!Number.isSafeInteger(generation) || generation <= 0) return null;
  if (
    workspacePath === "" ||
    workspacePath.startsWith("/") ||
    workspacePath.includes("\\") ||
    workspacePath.includes(":")
  ) {
    return null;
  }
  const segments = workspacePath.split("/");
  for (let index = 0; index < segments.length; index++) {
    const part = segments[index]!;
    if (part === "" || part === "." || part === "..") return null;
    if (
      index < segments.length - 1 &&
      (part.startsWith(".") || part.toLowerCase() === "node_modules")
    ) {
      return null;
    }
  }
  const name = segments[segments.length - 1];
  if (name === undefined || imageExtension(name) === null) return null;
  return `${IMAGE_ORIGIN}/${generation}/${segments
    .map((part) => encodeURIComponent(part))
    .join("/")}`;
}

export function isWorkspacePreviewableImage(workspacePath: string): boolean {
  return workspaceImageUrl(workspacePath, 1) !== null;
}

export function resolveImageUrl(
  src: string,
  docPath: string | null,
  generation: number,
): string | null {
  const source = resolveImageSource(src, docPath);
  if (source === null) return null;
  if (source.kind === "remote") return source.url;
  return workspaceImageUrl(source.path, generation);
}

export function resolveLocalImagePath(
  src: string,
  docPath: string | null,
): string | null {
  const source = resolveImageSource(src, docPath);
  return source?.kind === "local" ? source.path : null;
}

export function formatImageDestination(raw: string): string {
  const trimmed = parseMarkdownDestination(raw);
  if (trimmed === "" || trimmed.startsWith("//") || ABSOLUTE_URL.test(trimmed)) {
    return trimmed;
  }
  const suffixAt = trimmed.search(/[?#]/);
  const pathPart = suffixAt === -1 ? trimmed : trimmed.slice(0, suffixAt);
  const suffix = suffixAt === -1 ? "" : trimmed.slice(suffixAt);
  const segments = pathPart.split("/");
  const encoded: string[] = [];
  for (const part of segments) {
    if (part === "" || part === "." || part === "..") {
      encoded.push(part);
      continue;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      return trimmed;
    }
    if (decoded === "." || decoded === "..") {
      encoded.push(part);
      continue;
    }
    encoded.push(encodePathSegment(decoded));
  }
  return encoded.join("/") + suffix;
}
