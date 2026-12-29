import type { FileEntry } from "../services/backend";

export type FontField = "ui" | "reading" | "code";
export type SlashMode = "live" | "immersive" | "source";

export const UI_FONT_FALLBACK =
  'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
export const READING_FONT_FALLBACK = 'Georgia, "Songti SC", serif';
export const CODE_FONT_FALLBACK =
  "ui-monospace, SFMono-Regular, Menlo, monospace";

export function customFontStack(
  name: string,
  fallback: string,
): string | null {
  const family = name
    .replace(/["\\;{}]/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  return family === "" ? null : `"${family}", ${fallback}`;
}

export function fileDisplayName(
  entry: Pick<FileEntry, "name" | "isDir">,
  hideMarkdownExtension: boolean,
): string {
  if (entry.isDir || !hideMarkdownExtension) {
    return entry.name;
  }
  return entry.name.replace(/\.md$/i, "");
}

export function visibleTreeEntry(
  entry: FileEntry,
  showAllFiles: boolean,
): boolean {
  return showAllFiles || entry.isDir || entry.isMarkdown;
}
