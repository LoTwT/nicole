import type { EditorView } from "@codemirror/view";

import type { AppPlatform } from "../app/platform";
import type { CommandDefinition } from "../commands/types";
import type { FindReplaceController, FindReplaceOptions } from "./find";
import type { LinkImageEditorSession } from "./link-editor";
import type { WritingModeOptions } from "./writing";

export type EditorMode = "live" | "immersive" | "source";

/** JSON form of EditorSelection, kept here so callers need no CodeMirror type. */
export interface SavedSelection {
  ranges: readonly { anchor: number; head?: number }[];
  main: number;
}

/**
 * Everything a background tab keeps besides its text. Selection and history
 * are CodeMirror's JSON forms; the scroll position is the top visible line and
 * the signed pixel offset inside that line. The offset is measured from the
 * line's top, so the document's top padding makes it negative for the first
 * lines at the top of the document.
 */
export interface EditorLayoutSnapshot {
  selection: SavedSelection | null;
  scrollTopLine: number | null;
  scrollTopOffset: number | null;
}

export interface EditorRestoreState extends EditorLayoutSnapshot {
  history: unknown;
}

/** Resolves a Markdown image URL for rendering; return null to keep the source visible. */
export type ImageResolver = (src: string) => string | null;

/**
 * A position that the editor keeps mapped while the document changes. Obtain
 * one from createInsertionTicket or onPasteImage and pass it to insertImages.
 */
export interface InsertionTicket {
  readonly id: number;
}

/**
 * Called when an image is on the clipboard and the editor is about to paste
 * it. The ticket tracks the insertion position until insertImages is called.
 */
export type PasteImageHandler = (ticket: InsertionTicket) => void;

export interface CreateEditorOptions {
  linkCompletion?: { getSource: () => string | null; getFiles: () => readonly string[]; getIdentity?: () => unknown };
  writingPreferences?: WritingModeOptions;
  parent: HTMLElement;
  doc: string;
  mode?: EditorMode;
  platform?: AppPlatform;
  /**
   * Additional commands for this editor. The shared command registry is
   * always included, so editor commands only need to be defined there.
   */
  commands?: readonly CommandDefinition[];
  /** Restores a background tab's selection, scroll position and undo history. */
  restore?: EditorRestoreState;
  /** Global find conditions for the new view; the panel itself stays closed. */
  find?: FindReplaceOptions;
  resolveImage?: ImageResolver;
  onPasteImage?: PasteImageHandler;
  onChange?: (doc: string) => void;
  /**
   * Called on the DOM compositionend event of this view, including a
   * cancellation that leaves no document change. CodeMirror can also finish a
   * composition internally (its Safari dead-key fallback) without dispatching
   * that event, and destroying the view removes this listener; callers that
   * defer work during a composition need their own recovery for those cases.
   */
  onCompositionEnd?: () => void;
  /** Called on the DOM compositionstart event of this view. */
  onCompositionStart?: () => void;
  /**
   * Called after the selection actually changed, including a change produced
   * by mapping the old selection through a document change. The fixed toolbar
   * uses it to read the syntax tree once per material selection change.
   */
  onSelectionChange?: () => void;
  /**
   * Receives the link or image editing session requested by Mod-K, a direct
   * `[`, an immersive click or the slash link command. Null means the target
   * became invalid and the dialog must close without writing.
   */
  onEditLinkImage?: (session: LinkImageEditorSession | null) => void;
  /** Receives the raw destination source of a Mod/Ctrl-clicked link. */
  onOpenLink?: (source: string) => void;
}

export interface EditorHandle {
  setReadOnly(value: boolean): void;
  setWritingPreferences(value: WritingModeOptions): void;
  refreshKeybindings(): void;
  readonly view: EditorView;
  readonly mode: EditorMode;
  /** Nicole's find/replace state for this view; destroyed with the editor. */
  readonly search: FindReplaceController;
  setMode(mode: EditorMode): void;
  /**
   * Applies text loaded from disk as one change. The selection maps through
   * the change, and the visible top line stays at the top when it survives.
   */
  replaceDocument(text: string): void;
  /** Applies the editor's history unless an IME composition is active. */
  undo(): boolean;
  /** Applies the editor's history unless an IME composition is active. */
  redo(): boolean;
  /** Inserts raw plain text at the current selection as one paste step. */
  insertPlainText(text: string): boolean;
  /**
   * Reports whether the viewport point is inside the editor. Native drops
   * carry coordinates; this keeps a drop outside the editor from becoming an
   * insertion at a clamped document position.
   */
  containsPoint(x: number, y: number): boolean;
  /**
   * Creates a ticket at the document position under the given viewport
   * coordinates. Returns null when the point is outside the editor.
   */
  createInsertionTicket(x: number, y: number): InsertionTicket | null;
  /**
   * Inserts Markdown snippets at the ticket's current position as one undo
   * step. During an IME composition the insertion waits, so it cannot
   * interrupt the candidate window. An empty list releases the ticket.
   */
  insertImages(ticket: InsertionTicket, markdown: readonly string[]): void;
  /**
   * Captures selection and top visible scroll anchor without serializing the
   * document text or undo history. Used when persisting tab layout to disk.
   */
  getLayoutSnapshot(): EditorLayoutSnapshot;
  /**
   * Captures what a background tab keeps: selection, top visible line with
   * its pixel offset, and the serialized undo history.
   */
  getRestoreState(): EditorRestoreState;
  focus(): void;
  destroy(): void;
}
