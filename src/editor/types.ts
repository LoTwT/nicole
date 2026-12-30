import type { EditorView } from "@codemirror/view";
import type { AppPlatform } from "../app/platform";
import type { CommandDefinition } from "../commands/types";
import type { FindReplaceController, FindReplaceOptions } from "./find";
import type { LinkImageEditorSession } from "./link-editor";
import type { TableEditorSession } from "./tables";
import type { WritingModeOptions } from "./writing";

export type EditorMode = "live" | "immersive" | "source";
export type ImageResolver = (src: string) => string | null;
export type PasteImageHandler = (ticket: InsertionTicket) => void;

export interface SavedSelection { ranges: readonly { anchor: number; head?: number }[]; main: number }
interface EditorLayoutSnapshot { selection: SavedSelection | null; scrollTopLine: number | null; scrollTopOffset: number | null }
export interface EditorRestoreState extends EditorLayoutSnapshot { history: unknown }
export interface InsertionTicket { readonly id: number }

export interface CreateEditorOptions {
  linkCompletion?: { getSource: () => string | null; getFiles: () => readonly string[]; getIdentity?: () => unknown };
  writingPreferences?: WritingModeOptions;
  parent: HTMLElement; doc: string; mode?: EditorMode; platform?: AppPlatform;
  commands?: readonly CommandDefinition[]; restore?: EditorRestoreState; find?: FindReplaceOptions;
  resolveImage?: ImageResolver; onPasteImage?: PasteImageHandler; onChange?: (doc: string) => void;
  onCompositionEnd?: () => void; onCompositionStart?: () => void; onSelectionChange?: () => void;
  onEditLinkImage?: (session: LinkImageEditorSession | null) => void;
  onEditTable?: (session: TableEditorSession | null) => void;
  onOpenLink?: (source: string) => void;
}

export interface EditorHandle {
  readonly view: EditorView; readonly mode: EditorMode; readonly search: FindReplaceController;
  setReadOnly(value: boolean): void; setWritingPreferences(value: WritingModeOptions): void;
  refreshKeybindings(): void; setMode(mode: EditorMode): void; replaceDocument(text: string): void;
  undo(): boolean; redo(): boolean; insertPlainText(text: string): boolean;
  containsPoint(x: number, y: number): boolean; createInsertionTicket(x: number, y: number): InsertionTicket | null;
  insertImages(ticket: InsertionTicket, markdown: readonly string[]): void;
  getLayoutSnapshot(): EditorLayoutSnapshot; getRestoreState(): EditorRestoreState;
  focus(): void; destroy(): void;
}
