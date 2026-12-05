import { nextTick, onBeforeUnmount, onMounted, type Ref } from "vue";

const MENU_ITEM_SELECTOR =
  '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled)';

/** True when no live element inside the document currently owns focus. */
export function focusIsLostToPage(): boolean {
  const active = document.activeElement;
  return (
    !(active instanceof HTMLElement) ||
    !active.isConnected ||
    active === document.body ||
    active === document.documentElement
  );
}

/** Moves focus to the first menu item inside a dropdown container. */
export function focusFirstMenuItem(container: HTMLElement | null): void {
  container?.querySelector<HTMLElement>(MENU_ITEM_SELECTOR)?.focus();
}

export interface DropdownMenuOptions {
  container: Ref<HTMLElement | null>;
  isOpen: () => boolean;
  onDismiss: () => void;
  onEscape: () => void;
}

/**
 * Shared dropdown lifecycle: capture outside pointer-down to dismiss,
 * handle Escape with stopPropagation, and manage cancellable nextTick focus
 * restoration so a newer close or focus handoff wins.
 */
export function useDropdownMenu(options: DropdownMenuOptions) {
  let focusRequest = 0;

  function cancelPendingFocusRestore(): number {
    return ++focusRequest;
  }

  function scheduleFocusRestore(restore: () => void): void {
    const request = cancelPendingFocusRestore();
    void nextTick(() => {
      if (request !== focusRequest || options.isOpen()) return;
      restore();
    });
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape" || !options.isOpen()) return;
    event.preventDefault();
    event.stopPropagation();
    options.onEscape();
  }

  function handlePointerDown(event: PointerEvent): void {
    if (!options.isOpen()) return;
    if (
      event.target instanceof Node &&
      options.container.value?.contains(event.target)
    ) {
      return;
    }
    options.onDismiss();
  }

  onMounted(() => {
    document.addEventListener("pointerdown", handlePointerDown, true);
  });

  onBeforeUnmount(() => {
    cancelPendingFocusRestore();
    document.removeEventListener("pointerdown", handlePointerDown, true);
  });

  return {
    handleKeydown,
    cancelPendingFocusRestore,
    scheduleFocusRestore,
  };
}
