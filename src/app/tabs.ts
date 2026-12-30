import { history, historyField, isolateHistory } from "@codemirror/commands";
import { ChangeSet, EditorState, Transaction } from "@codemirror/state";
import type { EditorRestoreState, SavedSelection } from "../editor";
import { assessDocumentSize, type LargeDocumentAssessment } from "../editor/large-document";
import { detectLineEndings, lineStartOffsetExact, normalizeLineEndings, type LineEnding } from "./line-endings";
import type { ReferenceDocumentUpdate } from "./link-references";
import { tabProblem, type SavePhase } from "./status";

export { lineStartOffsetExact };
export type PreviewKind = "image" | "text" | "table" | "none";
export type OpenPolicy = "direct" | "confirm" | "blocked";

export interface DocumentTabModel {
  id: number; kind: "workspace" | "single" | "preview"; path: string; name: string;
  text: string; originalText: string; lineEnding: LineEnding; mixedLineEndings: boolean;
  savePhase: SavePhase; saveError: string | null; saveErrorDetail: string | null;
  externalState: "none" | "modified" | "deleted"; revision: number; generation: number;
  restored: boolean; recoveryId: string | null;
  previewSize?: number; previewFolder?: string; previewMissing?: boolean;
  previewKind?: PreviewKind; previewOpenPolicy?: OpenPolicy;
  largeDocument?: LargeDocumentAssessment; largeWarningDismissed?: boolean;
  snapshot: EditorRestoreState | null;
}
export interface SettingsTabModel { id: number; kind: "settings" }
export type TabModel = DocumentTabModel | SettingsTabModel;

export const isDocumentTab = (tab: TabModel): tab is DocumentTabModel => tab.kind !== "settings";
export const isEditableTab = (tab: TabModel): tab is DocumentTabModel & { kind: "workspace" | "single" } =>
  tab.kind === "workspace" || tab.kind === "single";
export const isDirty = (model: DocumentTabModel): boolean => model.text !== model.originalText;

export function normalizeOpenPolicy(value: string | undefined, fallback: OpenPolicy): OpenPolicy;
export function normalizeOpenPolicy(value: string | undefined, fallback?: OpenPolicy): OpenPolicy | undefined;
export function normalizeOpenPolicy(value: string | undefined, fallback?: OpenPolicy): OpenPolicy | undefined {
  return value === "direct" || value === "confirm" || value === "blocked" ? value : fallback;
}

export function applyMarkdownContent(tab: DocumentTabModel, rawText: string): string {
  const { ending, mixed } = detectLineEndings(rawText), normalized = normalizeLineEndings(rawText);
  Object.assign(tab, {
    text: normalized, originalText: normalized, lineEnding: ending, mixedLineEndings: mixed,
    savePhase: mixed ? "mixed" : "saved", saveError: null, saveErrorDetail: null, externalState: "none",
    previewSize: undefined, previewFolder: undefined, previewMissing: undefined,
    previewKind: undefined, previewOpenPolicy: undefined,
    largeDocument: assessDocumentSize(normalized), largeWarningDismissed: false,
  });
  return normalized;
}

export function applyPreviewMeta(
  tab: DocumentTabModel,
  meta: { size: number; folder: string; kind: PreviewKind; openPolicy?: OpenPolicy; missing?: boolean },
) {
  Object.assign(tab, {
    kind: "preview", text: "", originalText: "", lineEnding: "\n", mixedLineEndings: false,
    savePhase: "idle", saveError: null, saveErrorDetail: null, externalState: "none",
    restored: false, recoveryId: null, largeDocument: undefined, largeWarningDismissed: undefined,
    snapshot: null, previewSize: meta.size, previewFolder: meta.folder,
    previewKind: meta.kind, previewOpenPolicy: meta.openPolicy, previewMissing: meta.missing,
  });
}

export function tabBadge(model: DocumentTabModel): { tone: "danger" | "warning"; label: string } | null {
  const tone = tabProblem(model.externalState === "deleted", model.mixedLineEndings, model.saveError !== null);
  return tone === null
    ? null
    : { tone, label: model.externalState === "deleted" ? "文件已在磁盘上被删除或移走" : model.saveError !== null ? "保存失败" : "换行风格混合" };
}

export function tabCloseProblems(model: DocumentTabModel): string[] {
  const problems: string[] = [];
  if (model.externalState === "deleted") problems.push(`${model.name}：文件已在磁盘上被删除或移走`);
  else if (model.externalState === "modified") problems.push(`${model.name}：文件已在 Nicole 之外被修改`);
  if (model.saveError !== null) problems.push(`${model.name}：保存失败`);
  if (model.mixedLineEndings) problems.push(`${model.name}：换行风格混合`);
  if (!problems.length && isDirty(model) && model.externalState === "none") problems.push(`${model.name}：有未保存的更改`);
  return problems;
}

const parentSegments = (path: string): string[] => {
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const folder = slash <= 0 ? "" : path.slice(0, slash);
  return !folder || /^[a-zA-Z]:$/.test(folder) ? [] : folder.split(/[\\/]+/).filter(Boolean);
};

export function distinguishingSuffixes(
  tabs: readonly { id: number; name: string; path: string; kind?: string }[], rootName: string,
): Map<number, string> {
  const groups = new Map<string, (typeof tabs)[number][]>();
  for (const tab of tabs) { const g = groups.get(tab.name) ?? []; if (!g.length) groups.set(tab.name, g); g.push(tab); }
  const suffixes = new Map<number, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    let unresolved = group.map((tab) => ({ tab, segments: parentSegments(tab.path) }));
    const maxDepth = Math.max(1, ...unresolved.map((e) => e.segments.length));
    for (let depth = 1; depth <= maxDepth && unresolved.length > 0; depth++) {
      const byLabel = new Map<string, typeof unresolved>();
      for (const entry of unresolved) {
        const { tab, segments } = entry;
        const label = !segments.length
          ? tab.kind === "single" && tab.path.startsWith("/") ? "/"
          : tab.kind === "single" && /^[a-zA-Z]:[\\/]/.test(tab.path) ? tab.path.slice(0, 3) : rootName
          : segments.slice(-Math.min(depth, segments.length)).join("/");
        const b = byLabel.get(label) ?? []; if (!b.length) byLabel.set(label, b); b.push(entry);
      }
      unresolved = [];
      for (const [label, bucket] of byLabel) {
        if (bucket.length === 1 || depth === maxDepth) for (const entry of bucket) suffixes.set(entry.tab.id, label);
        else unresolved.push(...bucket);
      }
    }
  }
  return suffixes;
}

export const tabTooltip = (model: DocumentTabModel, rootName: string): string =>
  model.kind === "single" ? model.path : `${rootName}/${model.path}`;

export function insertionIndex(tabs: readonly { id: number }[], activeId: number | null): number {
  const index = activeId === null ? -1 : tabs.findIndex((t) => t.id === activeId);
  return index === -1 ? tabs.length : index + 1;
}

const clamp = (value: number, length: number): number => Math.max(0, Math.min(length, value));
const hasSavedSelection = (s: SavedSelection | null | undefined): s is SavedSelection =>
  Boolean(s && Array.isArray(s.ranges) && s.ranges.length > 0);

function lineNumberAt(text: string, position: number): number {
  let line = 1;
  for (let i = 0, limit = clamp(position, text.length); i < limit; i++) if (text[i] === "\n") line++;
  return line;
}

export function normalizeSnapshotSelection(
  selection: SavedSelection | null | undefined, docLength: number,
): { ranges: { anchor: number; head: number }[]; main: number } {
  if (!hasSavedSelection(selection)) return { ranges: [{ anchor: 0, head: 0 }], main: 0 };
  const toOffset = (v: unknown, fb: number) => clamp(typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : fb, docLength);
  const ranges = selection.ranges.map((r) => { const anchor = toOffset(r.anchor, 0); return { anchor, head: toOffset(r.head ?? r.anchor, anchor) }; });
  return { ranges, main: clamp(typeof selection.main === "number" && Number.isInteger(selection.main) ? selection.main : 0, ranges.length - 1) };
}

const isSurrogateSplit = (text: string, index: number): boolean =>
  index > 0 && index < text.length &&
  text.charCodeAt(index - 1) >= 0xd800 && text.charCodeAt(index - 1) <= 0xdbff &&
  text.charCodeAt(index) >= 0xdc00 && text.charCodeAt(index) <= 0xdfff;

function mapEditorSnapshot(
  snapshot: EditorRestoreState, oldText: string, newText: string, changes: ChangeSet, recordInHistory: boolean,
): EditorRestoreState {
  const hadSelection = hasSavedSelection(snapshot.selection), normalized = normalizeSnapshotSelection(snapshot.selection, oldText.length);
  const scrollTopLine = snapshot.scrollTopLine === null
    ? null
    : lineNumberAt(newText, changes.mapPos(Math.min(lineStartOffsetExact(oldText, Math.max(1, snapshot.scrollTopLine)) ?? oldText.length, oldText.length), 1));
  const fallbackSelection: SavedSelection | null = hadSelection
    ? {
        ranges: normalized.ranges.map((r) => ({ anchor: clamp(changes.mapPos(r.anchor), newText.length), head: clamp(changes.mapPos(r.head ?? r.anchor), newText.length) })),
        main: normalized.main,
      }
    : null;
  if (!recordInHistory && snapshot.history == null) {
    return { selection: fallbackSelection, history: null, scrollTopLine, scrollTopOffset: snapshot.scrollTopOffset };
  }
  try {
    const state = EditorState.fromJSON(
      { doc: oldText, selection: normalized, ...(snapshot.history != null ? { history: snapshot.history } : {}) },
      { extensions: [history(), EditorState.allowMultipleSelections.of(true)] },
      { history: historyField },
    );
    const next = state.update(
      recordInHistory
        ? { changes, annotations: isolateHistory.of("full"), userEvent: "input.references" }
        : { changes, annotations: Transaction.addToHistory.of(false) },
    ).state;
    return {
      selection: recordInHistory ? (hadSelection ? (next.selection.toJSON() as SavedSelection) : null) : fallbackSelection,
      history: next.toJSON({ history: historyField }).history ?? null, scrollTopLine, scrollTopOffset: snapshot.scrollTopOffset,
    };
  } catch {
    return { selection: fallbackSelection, history: null, scrollTopLine, scrollTopOffset: snapshot.scrollTopOffset };
  }
}

export function mapSnapshotForReplacement(
  snapshot: EditorRestoreState | null, oldText: string, newText: string,
): EditorRestoreState | null {
  if (snapshot === null || oldText === newText) return snapshot;
  let prefix = 0, suffix = 0;
  const limit = Math.min(oldText.length, newText.length);
  while (prefix < limit && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) prefix++;
  if (isSurrogateSplit(oldText, prefix) || isSurrogateSplit(newText, prefix)) prefix--;
  while (suffix < limit - prefix && oldText.charCodeAt(oldText.length - 1 - suffix) === newText.charCodeAt(newText.length - 1 - suffix)) suffix++;
  if (isSurrogateSplit(oldText, oldText.length - suffix) || isSurrogateSplit(newText, newText.length - suffix)) suffix--;
  return mapEditorSnapshot(
    snapshot, oldText, newText,
    ChangeSet.of({ from: prefix, to: oldText.length - suffix, insert: newText.slice(prefix, newText.length - suffix) }, oldText.length),
    false,
  );
}

export function reorderTabs<T extends { id: number }>(
  tabs: readonly T[], sourceId: number, targetId: number, after: boolean,
): readonly T[] {
  if (sourceId === targetId) return tabs;
  const source = tabs.find((t) => t.id === sourceId);
  if (!source || !tabs.some((t) => t.id === targetId)) return tabs;
  const next = tabs.filter((t) => t.id !== sourceId);
  next.splice(next.findIndex((t) => t.id === targetId) + (after ? 1 : 0), 0, source);
  return next;
}

export function referenceUpdatedSnapshot(
  snapshot: EditorRestoreState | null, update: ReferenceDocumentUpdate,
): EditorRestoreState | null {
  if (!snapshot || !update.edits.length) return snapshot;
  try {
    const changes = ChangeSet.of(update.edits.map((e) => ({ from: e.from, to: e.to, insert: e.after })), update.content.length);
    return mapEditorSnapshot(snapshot, update.content, update.updatedContent, changes, true);
  } catch {
    return mapSnapshotForReplacement({ ...snapshot, history: null }, update.content, update.updatedContent);
  }
}
