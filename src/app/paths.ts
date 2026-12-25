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

export function relativePath(root: string, path: string): string {
  if (!isInFolder(root, path)) {
    return path;
  }
  return path
    .slice(root.replace(/[\\/]+$/, "").length)
    .replace(/^[\\/]+/, "")
    .replace(/\\/g, "/");
}

export function relativeParent(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "." : path.slice(0, index);
}

export function containsRelativePath(folder: string, path: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

export function pathBaseName(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index === -1 ? path : path.slice(index + 1);
}

export function encodePathSegment(part: string): string {
  return encodeURIComponent(part).replace(
    /[!'()*]/g,
    (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function encodeWorkspaceLinkPath(path: string): string {
  return path.split("/").map(encodePathSegment).join("/");
}

const PATH_CONTROL = /[\u0000-\u001F\u007F]/;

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
