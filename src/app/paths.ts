function normalizeDriveAndSlashes(value: string): string {
  const slashed = value.replace(/\\/g, "/");
  return /^[a-z]:(?=\/|$)/.test(slashed)
    ? `${slashed[0]!.toUpperCase()}${slashed.slice(1)}`
    : slashed;
}

export function displayPath(path: string, homeDir: string): string {
  if (homeDir === "") {
    return path;
  }
  const cleanHome = homeDir.replace(/[\\/]+$/, "");
  if (cleanHome === "" || /^[a-zA-Z]:$/.test(cleanHome)) {
    return path;
  }
  const comparableHome = normalizeDriveAndSlashes(cleanHome);
  const comparablePath = normalizeDriveAndSlashes(path);
  if (comparablePath === comparableHome) {
    return "~";
  }
  if (comparablePath.startsWith(`${comparableHome}/`)) {
    const tail = path.slice(cleanHome.length);
    const sep = tail[0] === "\\" ? "\\" : path.includes("\\") && !tail.includes("/") ? "\\" : tail[0] || "/";
    const rest = tail.replace(/^[\\/]+/, "");
    return rest === "" ? "~" : `~${sep}${rest}`;
  }
  return path;
}

export function joinWorkspacePath(root: string, relative: string): string {
  const sep = root.includes("\\") ? "\\" : "/";
  const trimmedRoot = root.replace(/[\\/]+$/, "");
  const cleanRel = relative.replace(/^[\\/]+/, "").replace(/[\\/]+/g, sep);
  if (cleanRel === "") {
    if (trimmedRoot === "" && root.startsWith("/")) return "/";
    if (/^[a-zA-Z]:$/.test(trimmedRoot)) return `${trimmedRoot}${sep}`;
    return trimmedRoot;
  }
  if (trimmedRoot === "") {
    return root.startsWith("/") ? `/${cleanRel}` : cleanRel;
  }
  return `${trimmedRoot}${sep}${cleanRel}`;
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
  const normalizedRoot = normalizeDriveAndSlashes(root).replace(/\/+$/, "");
  const normalizedPath = normalizeDriveAndSlashes(path).replace(/\/+$/, "");
  if (normalizedRoot === "") {
    return path.startsWith("/");
  }
  if (normalizedPath === normalizedRoot) {
    return true;
  }
  return normalizedPath.startsWith(`${normalizedRoot}/`);
}

export function relativePath(root: string, path: string): string {
  if (!isInFolder(root, path)) {
    return path;
  }
  const normalizedRoot = normalizeDriveAndSlashes(root).replace(/\/+$/, "");
  return path
    .slice(normalizedRoot.length)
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
