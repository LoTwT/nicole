import { selectAll } from "@codemirror/commands";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { isMac, type AppPlatform } from "../app/platform";
import { matchCommand } from "../commands/keybinding";
import { commandRegistry } from "../commands/registry";

const FORWARDABLE_FIND = new Set(["edit.find", "edit.find-replace", "edit.find-next", "edit.find-previous"]);
const isTaskCheckbox = (t: EventTarget | null): t is HTMLInputElement =>
  t instanceof HTMLInputElement && t.classList.contains("cm-nicole-checkbox-input");

export function isTaskCheckboxFocused(view: EditorView): boolean {
  const active = view.root.activeElement;
  return isTaskCheckbox(active) && view.dom.contains(active);
}

export interface CheckboxFocusGuard { onViewUpdate(): void; destroy(): void }

export function attachCheckboxFocusGuard(
  view: EditorView,
  options: { platform: AppPlatform; isDestroyed: () => boolean },
): CheckboxFocusGuard {
  const { platform, isDestroyed } = options;
  const doc = view.contentDOM.ownerDocument;
  let focusedCheckbox: HTMLInputElement | null = null, leftCheckbox = false;

  const focusEditor = () => { if (!isDestroyed()) view.focus(); };
  const recoverRemovedCheckbox = () => {
    if (isDestroyed() || !focusedCheckbox || focusedCheckbox.isConnected) return;
    const active = doc.activeElement;
    if (active && active !== doc.body && active !== doc.documentElement) { focusedCheckbox = null; return; }
    if (!doc.hasFocus()) return;
    focusedCheckbox = null;
    focusEditor();
  };

  const onFocusOut = (event: FocusEvent) => {
    const cb = event.target;
    if (!isTaskCheckbox(cb)) return;
    leftCheckbox = true;
    window.setTimeout(() => {
      if (focusedCheckbox === cb && cb.isConnected && doc.activeElement !== cb) focusedCheckbox = null;
      recoverRemovedCheckbox();
    }, 0);
  };

  const onFocusIn = (event: FocusEvent) => {
    if (event.target === view.contentDOM && leftCheckbox) { leftCheckbox = false; focusEditor(); return; }
    leftCheckbox = false;
    if (!isTaskCheckboxFocused(view)) return;
    if (event.target instanceof HTMLInputElement) focusedCheckbox = event.target;
    doc.getSelection()?.removeAllRanges();
  };

  const onKeydown = (event: KeyboardEvent) => {
    if (!isTaskCheckboxFocused(view) || event.isComposing || event.keyCode === 229) return;
    if (event.key === " ") {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) event.preventDefault();
      return;
    }
    const findCmd = matchCommand(event, platform, commandRegistry, "editor");
    if (findCmd && FORWARDABLE_FIND.has(findCmd.id)) {
      event.preventDefault();
      if (runScopeHandlers(view, event, "editor")) focusEditor();
      return;
    }
    const mac = isMac(platform);
    if (mac ? event.metaKey : event.ctrlKey) {
      if (!(mac ? event.ctrlKey : event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "a") {
        event.preventDefault();
        focusEditor();
        if (!runScopeHandlers(view, event, "editor")) selectAll(view);
      }
      return;
    }
    if (event.key !== "Tab" && event.key !== "Escape") event.preventDefault();
  };

  const onBlockedEdit = (e: Event) => { if (isTaskCheckboxFocused(view)) e.preventDefault(); };
  const onSelectStart = (e: Event) => {
    if (isTaskCheckboxFocused(view) && (e.target === doc.body || e.target === doc.documentElement)) {
      e.preventDefault();
      focusEditor();
      selectAll(view);
    }
  };

  const captureListeners: readonly [EventTarget, string, EventListener][] = [
    [doc, "selectstart", onSelectStart],
    [view.contentDOM, "focusout", onFocusOut as EventListener],
    [view.contentDOM, "focusin", onFocusIn as EventListener],
    [view.contentDOM, "keydown", onKeydown as EventListener],
    [view.contentDOM, "beforeinput", onBlockedEdit],
    [view.contentDOM, "paste", onBlockedEdit],
    [view.contentDOM, "cut", onBlockedEdit],
  ];
  window.addEventListener("focus", recoverRemovedCheckbox);
  for (const [target, type, fn] of captureListeners) target.addEventListener(type, fn, true);

  return {
    onViewUpdate() { if (focusedCheckbox && !focusedCheckbox.isConnected) window.setTimeout(recoverRemovedCheckbox, 0); },
    destroy() {
      window.removeEventListener("focus", recoverRemovedCheckbox);
      for (const [target, type, fn] of captureListeners) target.removeEventListener(type, fn, true);
    },
  };
}
