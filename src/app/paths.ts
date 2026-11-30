/** Shows the home folder as ~ and leaves other absolute paths alone. */
export function displayPath(path: string, homeDir: string): string {
  if (homeDir === "") {
    return path;
  }
  const normalizedHome = homeDir.replace(/[\\/]+$/, "");
  if (path === normalizedHome) {
    return "~";
  }
  const prefix = `${normalizedHome}/`;
  if (path.startsWith(prefix)) {
    return `~/${path.slice(prefix.length)}`;
  }
  return path;
}

export function absoluteBaseName(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  const index = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return index === -1 ? clean : clean.slice(index + 1);
}

export function absoluteParent(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  const index = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  if (index <= 0) {
    return clean.startsWith("/") ? "/" : clean;
  }
  return clean.slice(0, index);
}

/** Whether an absolute file path is inside a workspace root. */
export function isInFolder(root: string, path: string): boolean {
  if (root === "") {
    return false;
  }
  const normalizedRoot = root.replace(/[\\/]+$/, "");
  if (path === normalizedRoot) {
    return true;
  }
  return path.startsWith(`${normalizedRoot}/`) || path.startsWith(`${normalizedRoot}\\`);
}

/** Converts a workspace-root child to a slash-separated relative path. */
export function relativePath(root: string, path: string): string {
  if (!isInFolder(root, path)) {
    return path;
  }
  return path
    .slice(root.replace(/[\\/]+$/, "").length)
    .replace(/^[\\/]+/, "")
    .replace(/\\/g, "/");
}

/** Returns the folder that contains a slash-separated workspace path (`"."` at root). */
export function relativeParent(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "." : path.slice(0, index);
}

/** Whether a slash-separated workspace path is `folder` itself or inside it. */
export function containsRelativePath(folder: string, path: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

/** Final segment of a relative or absolute path using `/` or `\` separators. */
export function pathBaseName(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index === -1 ? path : path.slice(index + 1);
}

/** Encodes one URL path segment, including Markdown-significant punctuation. */
export function encodePathSegment(part: string): string {
  return encodeURIComponent(part).replace(
    /[!'()*]/g,
    (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** A link path is URL data: separators stay literal, punctuation is encoded. */
export function encodeWorkspaceLinkPath(path: string): string {
  return path.split("/").map(encodePathSegment).join("/");
}

const PATH_CONTROL = /[\u0000-\u001F\u007F]/;

/**
 * Resolves a relative or root-relative URL path against a workspace-relative
 * document path. Rejects protocol-relative paths, queries, backslashes,
 * colons, control characters, encoded separators (%2f/%5c), empty segments,
 * and traversal above the workspace root.
 */
export function resolveWorkspaceRelativePath(
  rawPath: string,
  sourcePath: string,
): string | null {
  if (
    rawPath === "" ||
    rawPath.startsWith("//") ||
    rawPath.includes("\\") ||
    rawPath.includes("?") ||
    rawPath.includes(":") ||
    PATH_CONTROL.test(rawPath)
  ) {
    return null;
  }
  const rootRelative = rawPath.startsWith("/");
  const rawSegments = (rootRelative ? rawPath.slice(1) : rawPath).split("/");
  if (rawSegments.length === 0 || rawSegments.some((part) => part === "")) {
    return null;
  }
  const segments = rootRelative
    ? []
    : sourcePath.split("/").slice(0, -1).filter(Boolean);
  for (const part of rawSegments) {
    if (/%2f|%5c/i.test(part)) return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (
      decoded === "" ||
      PATH_CONTROL.test(decoded) ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      decoded.includes(":")
    ) {
      return null;
    }
    if (decoded === ".") continue;
    if (decoded === "..") {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(decoded);
  }
  return segments.length > 0 ? segments.join("/") : null;
}
