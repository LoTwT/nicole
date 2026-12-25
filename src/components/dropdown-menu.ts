import { nextTick, onBeforeUnmount, onMounted, type Ref } from "vue";

const MENU_ITEM_SELECTOR =
  '[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled)';

export function focusIsLostToPage(): boolean {
  const active = document.activeElement;
  return (
    !(active instanceof HTMLElement) ||
    !active.isConnected ||
    active === document.body ||
    active === document.documentElement
  );
}

export function focusFirstMenuItem(container: HTMLElement | null): void {
  container?.querySelector<HTMLElement>(MENU_ITEM_SELECTOR)?.focus();
}

export interface DropdownMenuOptions {
  container: Ref<HTMLElement | null>;
  isOpen: () => boolean;
  onDismiss: () => void;
  onEscape: () => void;
}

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
