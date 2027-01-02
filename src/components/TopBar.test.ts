import { h } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import TopBar, { type TopBarTab } from "./TopBar.vue";
import {
  dispatchContextMenu,
  mountComponent,
  pressKey,
  settle,
} from "./test-helpers";

let host: HTMLElement;
let scrollIntoView: ReturnType<typeof vi.fn>;

function tabs(count: number): TopBarTab[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    name: `note-${index}.md`,
    suffix: null,
    title: `notes/note-${index}.md`,
    problem: null,
    problemLabel: "",
  }));
}

function mount(
  tabList: TopBarTab[],
  activeTabId: number | null,
  options: {
    showOutline?: boolean;
    outlineEnabled?: boolean;
    outlineOn?: boolean;
    mode?: "live" | "immersive" | "source";
    forceSource?: boolean;
  } = {},
) {
  const emitted = {
    activate: [] as number[],
    close: [] as number[],
    menu: [] as [number, number, number][],
    outline: 0,
    reorder: [] as [number, number, boolean][],
    setModes: [] as string[],
  };
  ({ host } = mountComponent(() =>
    h(TopBar, {
      tabs: tabList,
      activeTabId,
      mode: options.mode ?? "live",
      forceSource: options.forceSource,
      platform: "macos",
      compact: false,
      sidebarShown: true,
      showSidebarToggle: false,
      showOpenFolder: false,
      showMode: true,
      showOutline: options.showOutline ?? true,
      outlineEnabled: options.outlineEnabled ?? false,
      outlineOn: options.outlineOn ?? false,
      onActivateTab: (id: number) => emitted.activate.push(id),
      onCloseTab: (id: number) => emitted.close.push(id),
      onTabMenu: (id: number, x: number, y: number) => emitted.menu.push([id, x, y]),
      onSetMode: (next: string) => emitted.setModes.push(next),
      onToggleSidebar: () => {},
      onToggleOutline: () => {
        emitted.outline += 1;
      },
      onOpenFolder: () => {},
      onReorderTab: (source: number, target: number, after: boolean) =>
        emitted.reorder.push([source, target, after]),
    }),
  ));
  return emitted;
}

beforeEach(() => {
  scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollIntoView =
    scrollIntoView as unknown as typeof HTMLElement.prototype.scrollIntoView;
});

afterEach(() => {
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

describe("TopBar tabs", () => {
  it("reorders dragged tabs without activating or closing a document", async () => {
    const emitted = mount(tabs(3), 1);
    await settle(6);
    const elements = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
    const dataTransfer = { setData: vi.fn(), effectAllowed: "", dropEffect: "" };
    const drag = (type: string, target: HTMLElement) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 1 });
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
      target.dispatchEvent(event);
      return event;
    };
    drag("dragstart", elements[0]!);
    const over = drag("dragover", elements[2]!);
    await settle(6);
    expect(over.defaultPrevented).toBe(true);
    expect(elements[2]!.dataset.dropPosition).toBe("after");
    drag("drop", elements[2]!);
    elements[2]!.click();
    expect(emitted.reorder).toEqual([[1, 3, true]]);
    expect(emitted.activate).toEqual([]);
    expect(emitted.close).toEqual([]);
  });

  it("ignores external drags and allows keyboard tab reordering", async () => {
    const emitted = mount(tabs(3), 1);
    await settle(6);
    const elements = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    elements[2]!.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(false);
    expect(emitted.reorder).toEqual([]);
    pressKey(elements[1]!, "ArrowLeft", { altKey: true, shiftKey: true });
    expect(emitted.reorder).toEqual([[2, 1, false]]);
    expect(emitted.activate).toEqual([]);
  });

  it("keeps fifteen tabs in one horizontally scrollable list", async () => {
    mount(tabs(15), 15);
    await settle(6);

    const elements = host.querySelectorAll<HTMLElement>('[role="tab"]');
    expect(elements.length).toBe(15);
    expect(elements[14]!.getAttribute("aria-selected")).toBe("true");
    expect(elements[0]!.getAttribute("tabindex")).toBe("-1");
    expect(
      host.querySelector('[role="tablist"]')?.className.includes("overflow-x-auto"),
    ).toBe(true);
    expect(host.querySelector('[role="group"][aria-label="编辑模式"]')).not.toBeNull();
    expect(scrollIntoView).toHaveBeenCalled();
  });

  it("keeps tabs out of text selection", async () => {
    mount(tabs(1), 1);
    await settle(6);
    expect(
      host.querySelector<HTMLElement>('[role="tab"]')?.classList.contains("select-none"),
    ).toBe(true);
  });

  it("moves focus with arrows and switches only on Enter or Space", async () => {
    const emitted = mount(tabs(3), 1);
    await settle(6);
    const elements = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
    elements[0]!.focus();
    pressKey(elements[0]!, "ArrowRight");
    await settle(6);
    expect(document.activeElement).toBe(elements[1]);
    expect(emitted.activate).toEqual([]);

    pressKey(elements[1]!, "Enter");
    pressKey(elements[1]!, " ");
    expect(emitted.activate).toEqual([2, 2]);
  });

  it("shows a close button only on the active or hovered tab", async () => {
    const emitted = mount(tabs(2), 2);
    await settle(6);
    const elements = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
    const closeActive = elements[1]!.querySelector<HTMLButtonElement>(
      'button[aria-label="关闭 note-1.md"]',
    );
    const closeInactive = elements[0]!.querySelector<HTMLButtonElement>(
      'button[aria-label="关闭 note-0.md"]',
    );
    expect(closeActive?.className).toContain("opacity-100");
    expect(closeInactive?.className).toContain("opacity-0");
    closeActive!.click();
    expect(emitted.close).toEqual([2]);
  });

  it("keeps active, hovered and idle tabs distinct", async () => {
    mount(tabs(3), 2);
    await settle(6);
    const elements = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
    const active = elements[1]!;
    const idle = elements[0]!;
    expect(active.className).toContain("bg-[var(--surface-muted)]");
    expect(active.className).toContain("text-[var(--text-primary)]");
    expect(active.className).not.toContain("hover:bg-[var(--surface-subtle)]");
    expect(idle.className).toContain("text-[var(--text-muted)]");
    expect(idle.className).toContain("hover:bg-[var(--surface-subtle)]");
    expect(idle.className).not.toContain("bg-[var(--surface-muted)]");

    const activeClose = active.querySelector<HTMLButtonElement>(
      'button[aria-label="关闭 note-1.md"]',
    );
    const idleClose = idle.querySelector<HTMLButtonElement>(
      'button[aria-label="关闭 note-0.md"]',
    );
    expect(activeClose?.className).toContain("hover:bg-[var(--surface-subtle)]");
    expect(idleClose?.className).toContain("hover:bg-[var(--surface-muted)]");
  });

  it("uses the problem dot as the close entry and explains the state", async () => {
    const list = tabs(1);
    list[0] = { ...list[0]!, problem: "danger", problemLabel: "保存失败" };
    const emitted = mount(list, 1);
    await settle(6);
    const dot = host.querySelector<HTMLButtonElement>(
      'button[aria-label="关闭 note-0.md：保存失败"]',
    );
    expect(dot).not.toBeNull();
    expect(dot?.getAttribute("title")).toBe("保存失败");
    expect(dot?.className).toContain("hover:bg-[var(--surface-subtle)]");
    dot!.click();
    expect(emitted.close).toEqual([1]);
  });

  it("requests the native tab menu with the pointer position", async () => {
    const emitted = mount(tabs(1), 1);
    await settle(6);
    dispatchContextMenu(host.querySelector<HTMLElement>('[role="tab"]')!, 42, 17);
    expect(emitted.menu).toEqual([[1, 42, 17]]);
  });

  it("reflects outline availability and pressed state", async () => {
    const disabledEmitted = mount([], null, { showOutline: true });
    await settle(6);
    let toggle = host.querySelector<HTMLButtonElement>(
      'button[aria-label^="显示或隐藏大纲"]',
    )!;
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe("outline-panel");
    expect(toggle.title).not.toContain("后续版本");
    toggle.click();
    expect(disabledEmitted.outline).toBe(0);

    const emitted = mount([], null, {
      showOutline: true,
      outlineEnabled: true,
      outlineOn: true,
    });
    await settle(6);
    toggle = host.querySelector<HTMLButtonElement>(
      'button[aria-label^="显示或隐藏大纲"]',
    )!;
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.className).toContain("bg-[var(--surface-subtle)]");
    toggle.click();
    expect(emitted.outline).toBe(1);
  });

  it("hides the outline toggle when there is no workspace", async () => {
    mount([], null, { showOutline: false });
    await settle(6);
    expect(host.querySelector('button[aria-label^="显示或隐藏大纲"]')).toBeNull();

    mount([], null, { showOutline: true });
    await settle(6);
    expect(host.querySelector('button[aria-label^="显示或隐藏大纲"]')).not.toBeNull();
  });

  it("disables live and immersive mode buttons when forceSource is active", async () => {
    const emitted = mount(tabs(1), 1, {
      mode: "source",
      forceSource: true,
      outlineEnabled: true,
    });
    await settle(6);

    const modeButtons = [
      ...host.querySelectorAll<HTMLButtonElement>(
        '[role="group"][aria-label="编辑模式"] button',
      ),
    ];
    expect(modeButtons).toHaveLength(3);
    expect(modeButtons[0]!.disabled).toBe(true);
    expect(modeButtons[1]!.disabled).toBe(true);
    expect(modeButtons[2]!.disabled).toBe(false);
    expect(modeButtons[0]!.title).toContain("已自动使用源码模式");
    modeButtons[0]!.click();
    modeButtons[1]!.click();
    expect(emitted.setModes).toEqual([]);
    modeButtons[2]!.click();
    expect(emitted.setModes).toEqual(["source"]);
  });

  it("keeps the filename visible and truncates long disambiguating folder suffixes first", async () => {
    mount(
      [
        {
          id: 1,
          name: "index.md",
          suffix: "ai-subscription-and-gacha",
          title: "blog/ai-subscription-and-gacha/index.md",
          problem: null,
          problemLabel: "",
        },
        {
          id: 2,
          name: "standalone-very-long-article-title.md",
          suffix: null,
          title: "blog/standalone-very-long-article-title.md",
          problem: null,
          problemLabel: "",
        },
      ],
      1,
    );
    await settle(6);

    const [withSuffix, withoutSuffix] = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
    const [nameEl, suffixEl] = [...withSuffix!.querySelectorAll<HTMLElement>("span")];
    expect(nameEl!.className).toContain("shrink-0");
    expect(nameEl!.className).toContain("max-w-27");
    expect(nameEl!.className).toContain("truncate");
    expect(suffixEl!.className).toContain("min-w-0");
    expect(suffixEl!.className).toContain("shrink");
    expect(suffixEl!.className).toContain("truncate");
    expect(suffixEl!.className).not.toContain("shrink-0");
    expect(withSuffix!.querySelector("button")!.className).toContain("ml-auto");

    const singleNameEl = withoutSuffix!.querySelector<HTMLElement>("span")!;
    expect(singleNameEl.className).toContain("min-w-0");
    expect(singleNameEl.className).toContain("truncate");
    expect(singleNameEl.className).not.toContain("max-w-27");
  });

  it("tracks tablist overflow mask state and preserves focus-ring clearance", async () => {
    mount(tabs(8), 1);
    await settle(6);
    const list = host.querySelector<HTMLElement>('[role="tablist"]')!;
    expect(list.className).toContain("scroll-px-4");
    expect(list.className).toContain("py-1");
    expect(list.className).toContain("-my-1");

    let scrollLeft = 0;
    Object.defineProperty(list, "clientWidth", { configurable: true, get: () => 200 });
    Object.defineProperty(list, "scrollWidth", { configurable: true, get: () => 500 });
    Object.defineProperty(list, "scrollLeft", {
      configurable: true,
      get: () => scrollLeft,
      set: (value: number) => {
        scrollLeft = value;
      },
    });

    for (const [pos, expected] of [
      [0, "right"],
      [100, "both"],
      [300, "left"],
    ] as const) {
      scrollLeft = pos;
      list.dispatchEvent(new Event("scroll"));
      await settle(6);
      expect(list.dataset.overflow).toBe(expected);
    }
  });
});
