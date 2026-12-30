import type { FileEntry } from "../services/backend";

export type FontField = "ui" | "reading" | "code";
export type SlashMode = "live" | "immersive" | "source";

export const UI_FONT_FALLBACK =
  'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
export const READING_FONT_FALLBACK = 'Georgia, "Songti SC", serif';
export const CODE_FONT_FALLBACK = "ui-monospace, SFMono-Regular, Menlo, monospace";

export function customFontStack(name: string, fallback: string): string | null {
  const family = name.replace(/["\\;{}\u0000-\u001f\u007f]/g, "").trim();
  return family === "" ? null : `"${family}", ${fallback}`;
}

export const fileDisplayName = (
  entry: Pick<FileEntry, "name" | "isDir">,
  hideMarkdownExtension: boolean,
): string => (entry.isDir || !hideMarkdownExtension ? entry.name : entry.name.replace(/\.md$/i, ""));

export const visibleTreeEntry = (entry: FileEntry, showAllFiles: boolean): boolean =>
  showAllFiles || entry.isDir || entry.isMarkdown;
