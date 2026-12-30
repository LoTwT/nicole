function normalizeDriveAndSlashes(value: string): string {
  const slashed = value.replace(/\\/g, "/");
  return /^[a-z]:(?=\/|$)/.test(slashed) ? `${slashed[0]!.toUpperCase()}${slashed.slice(1)}` : slashed;
}

export function displayPath(path: string, homeDir: string): string {
  const cleanHome = homeDir.replace(/[\\/]+$/, "");
  if (!cleanHome || /^[a-zA-Z]:$/.test(cleanHome)) return path;
  const compHome = normalizeDriveAndSlashes(cleanHome), compPath = normalizeDriveAndSlashes(path);
  if (compPath === compHome) return "~";
  if (!compPath.startsWith(`${compHome}/`)) return path;
  const tail = path.slice(cleanHome.length), rest = tail.replace(/^[\\/]+/, "");
  const sep = tail[0] === "\\" || (path.includes("\\") && !tail.includes("/")) ? "\\" : tail[0] || "/";
  return rest === "" ? "~" : `~${sep}${rest}`;
}

export function joinWorkspacePath(root: string, relative: string): string {
  const sep = root.includes("\\") ? "\\" : "/", trimmedRoot = root.replace(/[\\/]+$/, "");
  const cleanRel = relative.replace(/^[\\/]+/, "").replace(/[\\/]+/g, sep);
  if (!cleanRel) return !trimmedRoot && root.startsWith("/") ? "/" : /^[a-zA-Z]:$/.test(trimmedRoot) ? `${trimmedRoot}${sep}` : trimmedRoot;
  return !trimmedRoot ? (root.startsWith("/") ? `/${cleanRel}` : cleanRel) : `${trimmedRoot}${sep}${cleanRel}`;
}

export function absoluteBaseName(path: string): string {
  const clean = path.replace(/[\\/]+$/, ""), idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return idx === -1 ? clean : clean.slice(idx + 1);
}

function comparablePath(value: string): string {
  if (!value) return "";
  const normalized = normalizeDriveAndSlashes(value), trimmed = normalized.replace(/\/+$/, "");
  if (!trimmed && normalized.startsWith("/")) return "/";
  return /^[A-Z]:$/.test(trimmed) && normalized.length > 2 ? `${trimmed}/` : trimmed;
}

export const sameFilePath = (left: string, right: string): boolean =>
  left === right || (Boolean(left && right) && comparablePath(left) === comparablePath(right));

export function absoluteParent(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  if (/^[a-zA-Z]:$/.test(clean)) return `${clean}${path.includes("\\") ? "\\" : "/"}`;
  const index = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  if (index <= 0) return clean.startsWith("/") ? "/" : clean;
  const parent = clean.slice(0, index);
  return /^[a-zA-Z]:$/.test(parent) ? `${parent}${clean[index]!}` : parent;
}

export function isInFolder(root: string, path: string): boolean {
  if (!root) return false;
  const normRoot = normalizeDriveAndSlashes(root).replace(/\/+$/, ""), normPath = normalizeDriveAndSlashes(path).replace(/\/+$/, "");
  return !normRoot ? path.startsWith("/") : normPath === normRoot || normPath.startsWith(`${normRoot}/`);
}

export const relativePath = (root: string, path: string): string =>
  isInFolder(root, path) ? path.slice(normalizeDriveAndSlashes(root).replace(/\/+$/, "").length).replace(/^[\\/]+/, "").replace(/\\/g, "/") : path;
export const relativeParent = (path: string): string => { const i = path.lastIndexOf("/"); return i === -1 ? "." : path.slice(0, i); };
export const containsRelativePath = (folder: string, path: string): boolean => path === folder || path.startsWith(`${folder}/`);
export const remapNestedPath = (path: string, oldPath: string, newPath: string, isDir: boolean): string | null =>
  path === oldPath || (isDir && containsRelativePath(oldPath, path)) ? `${newPath}${path.slice(oldPath.length)}` : null;
export const pathBaseName = (path: string): string => { const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")); return i === -1 ? path : path.slice(i + 1); };
export const encodePathSegment = (part: string): string =>
  encodeURIComponent(part).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
export const encodeWorkspaceLinkPath = (path: string): string => path.split("/").map(encodePathSegment).join("/");

export function relativeWorkspaceLinkPath(source: string, target: string): string {
  const parent = source.split("/").slice(0, -1), destination = target.split("/");
  while (parent.length > 0 && parent[0] === destination[0]) { parent.shift(); destination.shift(); }
  return [...parent.map(() => ".."), ...destination].join("/");
}

const PATH_CONTROL = /[\u0000-\u001F\u007F]/;

export function resolveWorkspaceRelativePath(rawPath: string, sourcePath: string): string | null {
  if (!rawPath || rawPath.startsWith("//") || /[\\?:]/.test(rawPath) || PATH_CONTROL.test(rawPath)) return null;
  const rootRelative = rawPath.startsWith("/");
  const rawSegments = (rootRelative ? rawPath.slice(1) : rawPath).split("/");
  if (!rawSegments.length || rawSegments.includes("")) return null;
  const segments = rootRelative ? [] : sourcePath.split("/").slice(0, -1).filter(Boolean);
  for (const part of rawSegments) {
    if (/%2f|%5c/i.test(part)) return null;
    let decoded: string;
    try { decoded = decodeURIComponent(part); } catch { return null; }
    if (!decoded || PATH_CONTROL.test(decoded) || /[\\/:]/.test(decoded)) return null;
    if (decoded === "..") { if (!segments.length) return null; segments.pop(); }
    else if (decoded !== ".") segments.push(decoded);
  }
  return segments.length ? segments.join("/") : null;
}

export class RenameCanceledError extends Error {
  readonly renameCanceled = true;
  constructor(message = "已取消重命名。") { super(message); this.name = "RenameCanceledError"; }
}
export const isRenameCanceledError = (error: unknown): boolean =>
  (typeof error === "object" && error !== null && (error as { renameCanceled?: unknown }).renameCanceled === true) ||
  (error instanceof Error && error.message === "已取消重命名。");

const EXCLUDED_NAMES = new Set([".git", ".ds_store", "thumbs.db", "desktop.ini"]);
const isExcludedEntry = (name: string): boolean => {
  const lower = name.toLowerCase();
  return EXCLUDED_NAMES.has(lower) || lower.startsWith(".nicole-reference-backup-") || /^\.nicole-[0-9a-f]{16}\.tmp$/i.test(name);
};

export const hasExcludedWorkspaceEntrySegment = (path: string): boolean => path.split("/").some(isExcludedEntry);
export const isIgnoredDirectorySegment = (s: string): boolean => s.startsWith(".") || s.toLowerCase() === "node_modules";
export const hasHiddenParentDirectory = (path: string): boolean => path.split("/").slice(0, -1).some((s) => s.startsWith("."));
export const hasNodeModulesParentDirectory = (path: string): boolean => path.split("/").slice(0, -1).some((s) => s.toLowerCase() === "node_modules");
export const hasIgnoredParentDirectory = (path: string): boolean => path.split("/").slice(0, -1).some(isIgnoredDirectorySegment);
export const isVisibleMarkdownWorkspacePath = (path: string): boolean =>
  /\.md$/i.test(path) && !hasIgnoredParentDirectory(path) && !hasExcludedWorkspaceEntrySegment(path);

export function isVisibleWorkspacePath(rel: string): boolean {
  if (!rel || rel.startsWith("/") || /[\\:]/.test(rel)) return false;
  const parts = rel.split("/");
  return parts.every((p, i) => p !== "" && p !== "." && p !== ".." && !isExcludedEntry(p) && (i === parts.length - 1 || !isIgnoredDirectorySegment(p)));
}
