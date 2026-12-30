import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, vi } from "vitest";
import { createEditor, type CreateEditorOptions, type EditorHandle } from "./index";

const cleanups: (() => void)[] = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  if (typeof document !== "undefined") document.documentElement.classList.remove("dark");
  vi.restoreAllMocks();
});

export async function until(predicate: () => boolean, description: string, timeout = 4000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error(`timed out waiting for ${description}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
}

export const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
export const waitMs = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function mountEditorHost(height = "600px"): HTMLDivElement {
  const host = document.createElement("div");
  if (height) host.style.height = height;
  document.body.append(host);
  cleanups.push(() => host.remove());
  return host;
}

export type MountedEditor = EditorHandle & { parent: HTMLElement };

export function mountEditor(
  options: Omit<CreateEditorOptions, "parent" | "doc"> & { doc?: string; parent?: HTMLElement } = {},
): MountedEditor {
  const parent = options.parent ?? mountEditorHost();
  const editor = createEditor({ doc: "", ...options, parent });
  let alive = true;
  const origDestroy = editor.destroy.bind(editor);
  editor.destroy = () => {
    if (!alive) return;
    alive = false;
    origDestroy();
  };
  cleanups.push(() => editor.destroy());
  return Object.assign(editor, { parent });
}

export function setCaret(view: EditorView, pos: number): void {
  view.dispatch({ selection: EditorSelection.cursor(pos) });
}

export function setSelection(view: EditorView, anchor: number, head = anchor): void {
  view.dispatch({ selection: EditorSelection.range(anchor, head) });
}

export function parseCursorDoc(marked: string, marker = "|"): { doc: string; pos: number } {
  const pos = marked.indexOf(marker);
  if (pos < 0) throw new Error(`missing cursor marker ${marker}`);
  return { doc: marked.slice(0, pos) + marked.slice(pos + marker.length), pos };
}

export function createMarkdownState(
  doc: string,
  selection?: EditorSelection | { anchor: number; head?: number },
  extensions: Extension[] = [],
): EditorState {
  const sel = selection instanceof EditorSelection
    ? selection
    : selection ? EditorSelection.single(selection.anchor, selection.head ?? selection.anchor) : undefined;
  return EditorState.create({
    doc,
    selection: sel,
    extensions: [markdown({ base: markdownLanguage }), ...extensions],
  });
}

const PUNCTUATION_CODES: Readonly<Record<string, string>> = {
  " ": "Space", ",": "Comma", ".": "Period", "`": "Backquote", "~": "Backquote",
  "[": "BracketLeft", "{": "BracketLeft", "]": "BracketRight", "}": "BracketRight",
  "-": "Minus", "_": "Minus", "=": "Equal", "+": "Equal", "/": "Slash", "?": "Slash", "*": "Digit8",
};

function deriveKeyCode(key: string): string {
  if (/^[a-zA-Z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^\d$/.test(key)) return `Digit${key}`;
  return PUNCTUATION_CODES[key] ?? key;
}

export function pressKey(
  target: EditorView | EventTarget,
  key: string,
  init: KeyboardEventInit & { keyCode?: number } = {},
): KeyboardEvent {
  const { keyCode, code, ...rest } = init;
  const event = new KeyboardEvent("keydown", {
    key, code: code ?? deriveKeyCode(key), bubbles: true, cancelable: true, ...rest,
  });
  if (keyCode !== undefined) Object.defineProperty(event, "keyCode", { value: keyCode });
  (target instanceof EditorView ? target.contentDOM : target).dispatchEvent(event);
  return event;
}

export function dispatchComposition(
  target: EditorView | EventTarget,
  type: "compositionstart" | "compositionupdate" | "compositionend",
  data = "",
): CompositionEvent {
  const event = new CompositionEvent(type, { data, bubbles: true });
  (target instanceof EditorView ? target.contentDOM : target).dispatchEvent(event);
  return event;
}

export interface DomInputOptions {
  inputType?: string;
  isComposing?: boolean;
  mutateDom?: boolean;
  beforeInput?: boolean;
  beforeKeydown?: boolean | (KeyboardEventInit & { keyCode?: number });
  betweenKeydown?: "none" | "229";
  lateKeydown?: "none" | "229";
  settleMs?: number;
}

export function dispatchDomInput(
  view: EditorView,
  data: string,
  options: DomInputOptions = {},
): Promise<void> {
  const {
    inputType = "insertText", isComposing = false, mutateDom = true, beforeInput = true,
    beforeKeydown, betweenKeydown = "none", lateKeydown = "none", settleMs = 30,
  } = options;
  const shiftKey = data === "*" || data === "~";
  if (beforeKeydown) {
    pressKey(view, data, { shiftKey, ...(typeof beforeKeydown === "object" ? beforeKeydown : {}) });
  }
  if (beforeInput) {
    view.contentDOM.dispatchEvent(
      new InputEvent("beforeinput", { inputType, data, isComposing, bubbles: true, cancelable: true }),
    );
  }
  if (betweenKeydown === "229") pressKey(view, data, { shiftKey, isComposing, keyCode: 229 });
  if (mutateDom) {
    const line = view.contentDOM.querySelector(".cm-line")!;
    let text = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode() as Text | null;
    if (text) text.nodeValue = data;
    else { line.textContent = data; text = line.firstChild as Text; }
    document.getSelection()!.collapse(text, data.length);
  }
  view.contentDOM.dispatchEvent(new InputEvent("input", { inputType, data, isComposing, bubbles: true }));
  const finish = () => {
    if (lateKeydown === "229") pressKey(view, data, { shiftKey, isComposing, keyCode: 229 });
  };
  if (settleMs <= 0) { finish(); return Promise.resolve(); }
  return waitMs(settleMs).then(finish);
}

export interface ClipboardDataOptions {
  plain?: string;
  html?: string;
  items?: Array<{ kind: string; type: string; file?: File }>;
  files?: File[];
}

export function createClipboardData(options: ClipboardDataOptions = {}): DataTransfer {
  const items = (options.items ?? []).map((item) => ({
    kind: item.kind, type: item.type, getAsFile: () => item.file ?? null,
  }));
  return {
    items,
    files: options.files ?? [],
    types: [
      ...(options.html !== undefined ? ["text/html"] : []),
      ...(options.plain !== undefined ? ["text/plain"] : []),
      ...items.map((item) => item.type),
    ],
    getData: (type: string) =>
      type === "text/plain" ? (options.plain ?? "") : type === "text/html" ? (options.html ?? "") : "",
  } as unknown as DataTransfer;
}

export function createPasteEvent(options: ClipboardDataOptions = {}): Event {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: createClipboardData(options) });
  return event;
}

export function createDropEvent(
  types = ["Files"],
  files = [new File(["image"], "photo.png", { type: "image/png" })],
): Event {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { files, types } });
  return event;
}

export function domRect(left: number, right: number, top = 0, bottom = 600): DOMRect {
  return {
    left, right, top, bottom, width: right - left, height: bottom - top, x: left, y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

export function cssSpecificity(selector: string): [number, number, number] {
  const counted = selector.replace(/:not\(([^()]*)\)/g, " $1 ");
  const ids = (counted.match(/#[^.#\s>+~:[\],]+/g) ?? []).length;
  const classes =
    (counted.match(/\.[^.#\s>+~:[\],]+/g) ?? []).length +
    (counted.match(/\[[^\]]+\]/g) ?? []).length +
    (counted.match(/:(?!:)[\w-]+/g) ?? []).length;
  const types = (
    counted
      .replace(/#[^.#\s>+~:[\],]+/g, " ")
      .replace(/\.[^.#\s>+~:[\],]+/g, " ")
      .replace(/\[[^\]]+\]/g, " ")
      .replace(/::?[\w-]+(?:\([^)]*\))?/g, " ")
      .match(/[a-zA-Z][\w-]*/g) ?? []
  ).length;
  return [ids, classes, types];
}

export function compareSpecificity(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
