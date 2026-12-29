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

export function isTaskCheckboxFocused(view: EditorView): boolean {
  const active = view.root.activeElement;
  return isTaskCheckbox(active) && view.dom.contains(active);
}

export interface CheckboxFocusGuard {
  onViewUpdate(): void;
  destroy(): void;
}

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
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === " ") {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        event.preventDefault();
      }
      return;
    }
    const findCommand = matchCommand(
      event,
      platform,
      commandRegistry,
      "editor",
    );
    if (findCommand !== null && forwardableFindCommands.has(findCommand.id)) {
      event.preventDefault();
      if (runScopeHandlers(view, event, "editor")) {
        focusEditor();
      }
      return;
    }
    const primaryModifier = isMac(platform) ? event.metaKey : event.ctrlKey;
    if (primaryModifier) {
      const secondaryModifier = isMac(platform) ? event.ctrlKey : event.metaKey;
      if (
        !secondaryModifier &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "a"
      ) {
        event.preventDefault();
        focusEditor();
        if (!runScopeHandlers(view, event, "editor")) {
          selectAll(view);
        }
      }
      return;
    }
    if (event.key === "Tab" || event.key === "Escape") return;
    event.preventDefault();
  };

  const onCheckboxEditing = (event: Event) => {
    if (!isTaskCheckboxFocused(view)) return;
    event.preventDefault();
  };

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
