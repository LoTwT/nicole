import { createApp, defineComponent, h, nextTick, type App as VueApp, type Component, type VNodeChild } from "vue";
import { afterEach } from "vitest";

export interface MountComponentOptions { host?: HTMLElement }
export interface MountedComponent { app: VueApp; host: HTMLElement; unmount: () => void }

const activeMounts: Array<() => void> = [];
const cleanups: Array<() => void> = [];

export function cleanupMounted(): void {
  while (activeMounts.length > 0) activeMounts.pop()?.();
  document.body.innerHTML = "";
}

afterEach(() => {
  cleanupMounted();
  while (cleanups.length > 0) cleanups.pop()?.();
});

export function mountComponent(render: () => VNodeChild, options?: MountComponentOptions): MountedComponent;
export function mountComponent(
  component: Component,
  propsOrRender?: Record<string, unknown> | (() => VNodeChild),
  options?: MountComponentOptions,
): MountedComponent;
export function mountComponent(
  componentOrRender: Component | (() => VNodeChild),
  propsOrOptions?: Record<string, unknown> | (() => VNodeChild) | MountComponentOptions,
  maybeOptions?: MountComponentOptions,
): MountedComponent {
  const isRenderOnly = typeof componentOrRender === "function";
  const options = (isRenderOnly ? propsOrOptions : maybeOptions) as MountComponentOptions | undefined;
  const render = isRenderOnly
    ? (componentOrRender as () => VNodeChild)
    : typeof propsOrOptions === "function"
      ? (propsOrOptions as () => VNodeChild)
      : () => h(componentOrRender, propsOrOptions ? { ...(propsOrOptions as Record<string, unknown>) } : undefined);

  let host = options?.host;
  if (!host) {
    while (activeMounts.length > 0) activeMounts.pop()?.();
    document.body.innerHTML = '<div id="app"></div>';
    host = document.querySelector<HTMLElement>("#app")!;
  }
  const app = createApp(defineComponent({ render }));
  app.mount(host);

  let mounted = true;
  const unmount = () => {
    if (!mounted) return;
    mounted = false;
    app.unmount();
  };
  activeMounts.push(unmount);
  return { app, host, unmount };
}

export async function settle(ticks = 8): Promise<void> {
  for (let index = 0; index < ticks; index += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

const NAMED_KEY_CODES = new Set([
  "Enter", "Escape", "Backspace", "Tab", "Delete", "F2", "Home", "End",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
]);

export function pressKey(
  target: EventTarget,
  key: string,
  init: KeyboardEventInit & { keyCode?: number } = {},
): KeyboardEvent {
  const { keyCode, ...eventInit } = init;
  const codePatch = NAMED_KEY_CODES.has(key) && eventInit.code === undefined ? { code: key } : {};
  const event = new KeyboardEvent("keydown", { key, ...codePatch, bubbles: true, cancelable: true, ...eventInit });
  if (keyCode !== undefined) Object.defineProperty(event, "keyCode", { value: keyCode });
  target.dispatchEvent(event);
  return event;
}

export function dispatchComposition(
  target: EventTarget,
  type: "compositionstart" | "compositionupdate" | "compositionend",
  data = "",
): CompositionEvent {
  const event = new CompositionEvent(type, { bubbles: true, data });
  target.dispatchEvent(event);
  return event;
}

export function dispatchContextMenu(target: EventTarget, clientX = 0, clientY = 0): MouseEvent {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY });
  target.dispatchEvent(event);
  return event;
}

export function setInputValue(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
  eventType: "input" | "change" = element instanceof HTMLSelectElement ? "change" : "input",
): void {
  element.value = value;
  element.dispatchEvent(new Event(eventType, { bubbles: true }));
}

export function setChecked(element: HTMLInputElement, checked: boolean): void {
  element.checked = checked;
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

export function findButton(root: ParentNode, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.replace(/\s+/g, " ").trim() === label,
  );
  if (!found) throw new Error(`button ${label} not found`);
  return found;
}

export function clickButton(root: ParentNode, label: string): HTMLButtonElement {
  const button = findButton(root, label);
  button.click();
  return button;
}

export interface MockResizeObserverInstance {
  readonly observed: Set<Element>;
  disconnected: boolean;
  trigger: (width?: number) => void;
}

export function installMockResizeObserver() {
  const original = globalThis.ResizeObserver;
  const instances: MockResizeObserverInstance[] = [];
  class MockResizeObserver implements MockResizeObserverInstance {
    readonly observed = new Set<Element>();
    disconnected = false;
    constructor(private readonly callback: ResizeObserverCallback) { instances.push(this); }
    observe(target: Element) { this.observed.add(target); }
    unobserve(target: Element) { this.observed.delete(target); }
    disconnect() { this.disconnected = true; this.observed.clear(); }
    trigger(width = 0) {
      const entries = [...this.observed].map(
        (target) => ({ target, contentRect: { width } as DOMRectReadOnly }) as ResizeObserverEntry,
      );
      this.callback(entries, this as unknown as ResizeObserver);
    }
  }
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  const restore = () => { globalThis.ResizeObserver = original; };
  cleanups.push(restore);
  return {
    instances,
    restore,
    triggerAll(width = 0) {
      for (const instance of instances) if (!instance.disconnected) instance.trigger(width);
    },
  };
}
