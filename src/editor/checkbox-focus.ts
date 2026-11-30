import { selectAll } from "@codemirror/commands";
import { EditorView, runScopeHandlers } from "@codemirror/view";

import { isMac, type AppPlatform } from "../app/platform";
import { matchCommand } from "../commands/keybinding";
import { commandRegistry } from "../commands/registry";

const forwardableFindCommands = new Set([
  "edit.find",
  "edit.find-replace",
  "edit.find-next",
  "edit.find-previous",
]);

const checkboxBlockedEvents = ["beforeinput", "paste", "cut"] as const;

function isTaskCheckbox(
  target: EventTarget | null,
): target is HTMLInputElement {
  return (
    target instanceof HTMLInputElement &&
    target.classList.contains("cm-nicole-checkbox-input")
  );
}

/** Returns whether keyboard focus currently rests on a task checkbox in `view`. */
export function isTaskCheckboxFocused(view: EditorView): boolean {
  const active = view.root.activeElement;
  return isTaskCheckbox(active) && view.dom.contains(active);
}

export interface CheckboxFocusGuard {
  onViewUpdate(): void;
  destroy(): void;
}

/**
 * A focused task checkbox owns the keyboard. WebKit can keep its native
 * selection in the contentEditable underneath, so stopping CodeMirror alone
 * is not enough: IME text and native editing commands still target the old
 * caret. Clear that selection when the box takes focus; CodeMirror keeps its
 * own selection in state, so focusing the editor restores the caret.
 */
export function attachCheckboxFocusGuard(
  view: EditorView,
  options: {
    platform: AppPlatform;
    isDestroyed: () => boolean;
  },
): CheckboxFocusGuard {
  const { platform, isDestroyed } = options;
  const editorDocument = view.contentDOM.ownerDocument;
  let focusedCheckbox: HTMLInputElement | null = null;
  let leftCheckbox = false;

  const focusEditor = () => {
    if (isDestroyed()) return;
    view.focus();
  };

  const recoverRemovedCheckbox = () => {
    if (
      isDestroyed() ||
      focusedCheckbox === null ||
      focusedCheckbox.isConnected
    ) {
      return;
    }
    const active = editorDocument.activeElement;
    if (
      active !== null &&
      active !== editorDocument.body &&
      active !== editorDocument.documentElement
    ) {
      focusedCheckbox = null;
      return;
    }
    // A blurred window cannot take focus; the window focus listener retries.
    if (!editorDocument.hasFocus()) return;
    focusedCheckbox = null;
    focusEditor();
  };

  const onCheckboxFocusOut = (event: FocusEvent) => {
    const checkbox = event.target;
    if (!isTaskCheckbox(checkbox)) return;
    leftCheckbox = true;
    window.setTimeout(() => {
      if (
        focusedCheckbox === checkbox &&
        checkbox.isConnected &&
        editorDocument.activeElement !== checkbox
      ) {
        focusedCheckbox = null;
      }
      recoverRemovedCheckbox();
    }, 0);
  };

  const onCheckboxFocusIn = (event: FocusEvent) => {
    if (event.target === view.contentDOM && leftCheckbox) {
      leftCheckbox = false;
      // WebKit focuses a cleared contentEditable at the start and scrolls
      // there before CodeMirror can write its selection back.
      focusEditor();
      return;
    }
    leftCheckbox = false;
    if (!isTaskCheckboxFocused(view)) return;
    if (event.target instanceof HTMLInputElement) {
      focusedCheckbox = event.target;
    }
    editorDocument.getSelection()?.removeAllRanges();
  };

  const onCheckboxKeydown = (event: KeyboardEvent) => {
    if (!isTaskCheckboxFocused(view)) return;
    // The IME owns every key while composing; forwarding a candidate key would
    // navigate or replace instead of committing text.
    if (event.isComposing || event.keyCode === 229) return;
    // A bare Space toggles the checkbox natively. Any modified Space is an
    // editing/IME/system shortcut, not a task toggle.
    if (event.key === " ") {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        event.preventDefault();
      }
      return;
    }
    // Forward every registry find shortcut (including Alt+Mod-F, Ctrl+H and
    // F3/Shift-F3) before focus leaves the checkbox. Controller.open() records
    // the checkbox as the opener so closing the panel can return there.
    const findCommand = matchCommand(
      event,
      platform,
      commandRegistry,
      "editor",
    );
    if (findCommand !== null && forwardableFindCommands.has(findCommand.id)) {
      event.preventDefault();
      runScopeHandlers(view, event, "editor");
      focusEditor();
      return;
    }
    const primaryModifier = isMac(platform) ? event.metaKey : event.ctrlKey;
    if (primaryModifier) {
      // Select-all and any additional editor commands without a registry find
      // binding keep the existing forwarding behavior.
      const key = event.key.toLowerCase();
      if (
        !event.altKey &&
        (key === "f" || key === "a" || key === "g") &&
        (key === "g" || !event.shiftKey)
      ) {
        event.preventDefault();
        focusEditor();
        runScopeHandlers(view, event, "editor");
      }
      return;
    }
    // Tab and Escape stay native. Everything else is blocked; on macOS the
    // control modifier is not the primary modifier and must not reach CodeMirror.
    if (event.key === "Tab" || event.key === "Escape") return;
    // Do not stop propagation: the window-level composition guard still needs
    // to see the key. Application shortcuts do not run for this event because
    // the target is an INPUT and the event is defaultPrevented.
    event.preventDefault();
  };

  const onCheckboxEditing = (event: Event) => {
    if (!isTaskCheckboxFocused(view)) return;
    event.preventDefault();
  };

  // macOS routes the native Select All menu action to selectstart on the page
  // background while keyboard focus is still on the checkbox. The cleared
  // native selection gives that action nothing to select, so run the editor
  // command explicitly. A selectstart after focus leaves the checkbox is left
  // to the browser, so clicking blank page space does not select the document.
  const onSelectStart = (event: Event) => {
    if (!isTaskCheckboxFocused(view)) return;
    const target = event.target;
    if (
      target !== editorDocument.body &&
      target !== editorDocument.documentElement
    ) {
      return;
    }
    event.preventDefault();
    focusEditor();
    selectAll(view);
  };

  editorDocument.addEventListener("selectstart", onSelectStart, true);
  window.addEventListener("focus", recoverRemovedCheckbox);
  view.contentDOM.addEventListener("focusout", onCheckboxFocusOut, true);
  view.contentDOM.addEventListener("focusin", onCheckboxFocusIn, true);
  view.contentDOM.addEventListener("keydown", onCheckboxKeydown, true);
  for (const type of checkboxBlockedEvents) {
    view.contentDOM.addEventListener(type, onCheckboxEditing, true);
  }

  return {
    onViewUpdate() {
      if (focusedCheckbox !== null && !focusedCheckbox.isConnected) {
        window.setTimeout(recoverRemovedCheckbox, 0);
      }
    },
    destroy() {
      editorDocument.removeEventListener("selectstart", onSelectStart, true);
      window.removeEventListener("focus", recoverRemovedCheckbox);
      view.contentDOM.removeEventListener("focusout", onCheckboxFocusOut, true);
      view.contentDOM.removeEventListener("focusin", onCheckboxFocusIn, true);
      view.contentDOM.removeEventListener("keydown", onCheckboxKeydown, true);
      for (const type of checkboxBlockedEvents) {
        view.contentDOM.removeEventListener(type, onCheckboxEditing, true);
      }
    },
  };
}
