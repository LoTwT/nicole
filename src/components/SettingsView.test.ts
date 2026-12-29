import { createApp, defineComponent, h, nextTick, reactive } from "vue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { commandRegistry } from "../commands/registry";
import { shortcutSections } from "../commands/shortcuts";
import SettingsView, { type SettingsCategoryId } from "./SettingsView.vue";

let host: HTMLElement;
let app: ReturnType<typeof createApp> | null = null;

async function settle() {
  for (let index = 0; index < 6; index++) await nextTick();
}

function mount(overrides: Record<string, unknown> = {}) {
  const calls: unknown[][] = [];
  const props = reactive({
    platform: "macos" as const,
    version: "0.0.3" as string | null,
    theme: "system" as const,
    codeTheme: "default" as const,
    uiFont: "",
    readingFont: "",
    codeFont: "",
    showAllFiles: true,
    hideMarkdownExtension: true,
    formatToolbarVisible: false,
    slashEnabled: { live: true, immersive: true, source: true },
    activeCategory: "appearance" as SettingsCategoryId,
    ...overrides,
  });
  const Component = defineComponent({
    setup() {
      return () =>
        h(SettingsView, {
          ...props,
          "onUpdate:active-category": (value: SettingsCategoryId) => {
            props.activeCategory = value;
            calls.push(["active-category", value]);
          },
          onUpdateTheme: (value: unknown) => calls.push(["theme", value]),
          "onUpdate:theme": (value: unknown) => calls.push(["theme", value]),
          "onUpdate:code-theme": (value: unknown) =>
            calls.push(["code-theme", value]),
          onPickBackground: () => calls.push(["pick-background"]),
          onClearBackground: () => calls.push(["clear-background"]),
          "onUpdate:background": (patch: unknown) =>
            calls.push(["background", patch]),
          onUpdateFont: (field: unknown, value: unknown) =>
            calls.push(["font", field, value]),
          "onUpdate:font": (field: unknown, value: unknown) =>
            calls.push(["font", field, value]),
          onUpdateShowAllFiles: (value: unknown) =>
            calls.push(["show-all-files", value]),
          "onUpdate:show-all-files": (value: unknown) =>
            calls.push(["show-all-files", value]),
          onUpdateHideMarkdownExtension: (value: unknown) =>
            calls.push(["hide-markdown-extension", value]),
          "onUpdate:hide-markdown-extension": (value: unknown) =>
            calls.push(["hide-markdown-extension", value]),
          onUpdateFormatToolbarVisible: (value: unknown) =>
            calls.push(["format-toolbar-visible", value]),
          "onUpdate:format-toolbar-visible": (value: unknown) =>
            calls.push(["format-toolbar-visible", value]),
          onUpdateSlashEnabled: (mode: unknown, value: unknown) =>
            calls.push(["slash-enabled", mode, value]),
          "onUpdate:slash-enabled": (mode: unknown, value: unknown) =>
            calls.push(["slash-enabled", mode, value]),
          "onUpdate:writing-preferences": (patch: unknown) =>
            calls.push(["writing-preferences", patch]),
          onCheckForUpdates: () => calls.push(["check-for-updates"]),
          "onShortcut-recording-change": (active: unknown) =>
            calls.push(["shortcut-recording-change", active]),
        });
    },
  });
  app = createApp(Component);
  app.mount(host);
  return { calls, props };
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  host = document.querySelector<HTMLElement>("#app")!;
});

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
});

describe("SettingsView", () => {
  it("renders the five category tabs with centered reading column and focuses the active tab", async () => {
    mount();
    await settle();
    const view = host.querySelector<HTMLElement>("[data-settings-view]")!;
    expect(view).not.toBeNull();
    expect(view.querySelector(".max-w-\\[660px\\]")).not.toBeNull();
    const tabs = [
      ...host.querySelectorAll<HTMLButtonElement>('[role="tab"][data-settings-tab]'),
    ];
    expect(tabs.map((item) => item.textContent?.trim())).toEqual([
      "外观",
      "文件树",
      "编辑与写作",
      "快捷键",
      "关于",
    ]);
    expect(tabs.map((item) => item.tabIndex)).toEqual([0, -1, -1, -1, -1]);
    expect(document.activeElement).toBe(
      host.querySelector("#settings-tab-appearance"),
    );
  });

  it("keeps the stored .md preference visible but disabled while all files show", async () => {
    mount({ hideMarkdownExtension: true, showAllFiles: true });
    await settle();
    const checkboxes = host.querySelectorAll<HTMLInputElement>(
      '[data-settings-group="file-tree"] input[type=checkbox]',
    );
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0]!.checked).toBe(true);
    expect(checkboxes[1]!.checked).toBe(true);
    expect(checkboxes[1]!.disabled).toBe(true);
  });

  it("emits immediate theme, font, tree and editing changes", async () => {
    const { calls } = mount({ showAllFiles: false });
    await settle();
    const darkRadio = host.querySelector<HTMLInputElement>(
      '[data-theme-option="dark"] input[type="radio"]',
    )!;
    darkRadio.checked = true;
    darkRadio.dispatchEvent(new Event("change"));
    const font = host.querySelector<HTMLInputElement>("#settings-reading-font")!;
    font.value = "Songti SC";
    font.dispatchEvent(new Event("input"));
    const showAll = host.querySelectorAll<HTMLInputElement>(
      '[data-settings-group="file-tree"] input[type=checkbox]',
    )[0]!;
    showAll.checked = false;
    showAll.dispatchEvent(new Event("change"));
    const hide = host.querySelectorAll<HTMLInputElement>(
      '[data-settings-group="file-tree"] input[type=checkbox]',
    )[1]!;
    hide.checked = true;
    hide.dispatchEvent(new Event("change"));
    const slash = host.querySelector<HTMLInputElement>(
      '[data-slash-mode="immersive"]',
    )!;
    slash.checked = false;
    slash.dispatchEvent(new Event("change"));
    expect(calls).toEqual(
      expect.arrayContaining([
        ["theme", "dark"],
        ["font", "reading", "Songti SC"],
        ["show-all-files", false],
        ["hide-markdown-extension", true],
        ["slash-enabled", "immersive", false],
      ]),
    );
  });

  it("resets a font field to the built-in stack", async () => {
    const { calls } = mount({ readingFont: "Songti SC" });
    await settle();
    const reset = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "系统默认",
    )!;
    expect(reset).toBeTruthy();
    reset.click();
    expect(calls).toContainEqual(["font", "ui", ""]);
  });

  it("lists every command in the unified shortcuts group, keeping fixed bindings read-only and customizable commands interactive", async () => {
    mount();
    await settle();
    const shortcutsGroup = host.querySelector<HTMLElement>(
      '[data-settings-group="shortcuts"]',
    )!;
    expect(shortcutsGroup).not.toBeNull();
    expect(
      host.querySelector('[data-writing-settings] [data-shortcut-recorder]'),
    ).toBeNull();

    const next = shortcutsGroup.querySelector('[data-shortcut-id="tab.next"]')!;
    expect(next.textContent).toContain("⌃Tab");
    expect(next.textContent).toContain("⇧⌘]");
    expect(next.querySelector("[data-shortcut-command]")).toBeNull();
    expect(
      shortcutsGroup.querySelector('[data-shortcut-id="app.settings"]'),
    ).not.toBeNull();
    expect(
      shortcutsGroup.querySelector('[data-shortcut-command="app.settings"]'),
    ).toBeNull();
    expect(
      shortcutsGroup.querySelector('[data-shortcut-id="edit.undo"]'),
    ).not.toBeNull();
    expect(
      shortcutsGroup.querySelector('[data-shortcut-id="general.escape"]'),
    ).not.toBeNull();
    const headings = [...shortcutsGroup.querySelectorAll("h2")].map((item) =>
      item.textContent?.trim(),
    );
    for (const label of ["编辑", "文件", "导航", "标签页", "查找", "格式", "段落", "插入"]) {
      expect(headings).toContain(label);
    }
    const sections = shortcutSections(commandRegistry, "macos", {
      includeUnbound: true,
    });
    const expected = sections.flatMap((section) =>
      section.entries.map((entry) => entry.id),
    );
    const rendered = [
      ...shortcutsGroup.querySelectorAll<HTMLElement>("[data-shortcut-id]"),
    ]
      .map((item) => item.dataset.shortcutId)
      .filter((id) => id !== "general.escape");
    expect(rendered).toEqual(expected);
  });

  it("scopes writing-typography reset without wiping custom keybindings or CSS and uses unified controls", async () => {
    const { calls } = mount({
      writingPreferences: {
        fontSize: 22,
        lineHeight: 2.0,
        contentWidth: 80,
        focusMode: true,
        typewriterMode: true,
        cjkTypography: false,
        customCss: ".cm-content { color: #333; }",
        keybindings: { "format.bold": "Mod-Alt-b" },
      },
    });
    await settle();

    const writing = host.querySelector<HTMLElement>("[data-writing-settings]")!;
    const checkboxes = writing.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    expect(checkboxes).toHaveLength(3);
    for (const box of checkboxes) {
      expect(box.classList.contains("focus-ring")).toBe(true);
      expect(box.classList.contains("size-4")).toBe(true);
    }

    const resetTypography = writing.querySelector<HTMLButtonElement>(
      "[data-reset-writing-typography]",
    )!;
    expect(resetTypography).not.toBeNull();
    expect(resetTypography.classList.contains("button-secondary")).toBe(true);
    resetTypography.click();
    await settle();

    const lastPatch = [...calls]
      .reverse()
      .find((entry) => entry[0] === "writing-preferences")?.[1] as
      | Record<string, unknown>
      | undefined;
    expect(lastPatch).toEqual({
      focusMode: false,
      typewriterMode: false,
      cjkTypography: true,
      fontSize: 18,
      lineHeight: 1.7,
      contentWidth: 65,
    });
    expect("keybindings" in (lastPatch ?? {})).toBe(false);
    expect("customCss" in (lastPatch ?? {})).toBe(false);
  });

  it("renders the CJK visual typography toggle with scope description and emits updates", async () => {
    const { calls } = mount();
    await settle();
    const checkbox = host.querySelector<HTMLInputElement>(
      "[data-writing-settings] input[data-cjk-typography]",
    )!;
    expect(checkbox).not.toBeNull();
    expect(checkbox.checked).toBe(true);
    const sectionText =
      host.querySelector("[data-writing-settings]")?.textContent ?? "";
    expect(sectionText).toContain("中文排版优化");
    expect(sectionText).toContain(
      "在只读对照预览和导出 HTML/PDF 中启用中英文视觉间距与上下文标点挤压，不改写 Markdown 源码",
    );
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event("change"));
    expect(calls).toContainEqual([
      "writing-preferences",
      { cjkTypography: false },
    ]);
  });

  it("renders the About group with version, unknown fallback, and check-for-updates action", async () => {
    const { calls, props } = mount({ version: "0.0.3" });
    await settle();
    const about = host.querySelector<HTMLElement>(
      '[data-settings-group="about"]',
    )!;
    expect(about).not.toBeNull();
    expect(
      about.querySelector("[data-settings-version]")?.textContent?.trim(),
    ).toBe("0.0.3");
    const button = about.querySelector<HTMLButtonElement>(
      "[data-check-for-updates]",
    )!;
    expect(button.type).toBe("button");
    expect(button.textContent?.trim()).toBe("检查更新");
    expect(button.classList.contains("button-secondary")).toBe(true);
    expect(button.disabled).toBe(false);

    button.click();
    expect(calls).toContainEqual(["check-for-updates"]);

    props.version = null;
    await settle();
    expect(
      about.querySelector("[data-settings-version]")?.textContent?.trim(),
    ).toBe("未知");
    expect(button.disabled).toBe(false);

    props.version = "   ";
    await settle();
    expect(
      about.querySelector("[data-settings-version]")?.textContent?.trim(),
    ).toBe("未知");
  });

  it("records shortcuts in place in the unified shortcuts group, offers conflict replacement, and shows reset only for customized rows", async () => {
    const { calls } = mount();
    await settle();

    expect(
      host.querySelector('[data-shortcut-reset="format.bold"]'),
    ).toBeNull();

    const boldRecorder = host.querySelector<HTMLButtonElement>(
      '[data-shortcut-command="format.bold"]',
    )!;
    expect(boldRecorder.textContent?.trim()).toBe("⌘B");
    boldRecorder.click();
    await settle();
    expect(boldRecorder.dataset.shortcutRecording).toBe("true");
    expect(boldRecorder.textContent?.trim()).toBe("按下快捷键");

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "i",
        code: "KeyI",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    const conflict = host.querySelector("[data-shortcut-conflict]")!;
    expect(conflict).not.toBeNull();
    expect(conflict.textContent).toContain("斜体");

    boldRecorder.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        code: "Tab",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(host.querySelector("[data-shortcut-conflict]")).not.toBeNull();

    boldRecorder.dispatchEvent(new FocusEvent("blur", { relatedTarget: null }));
    await settle();
    const replaceBtn = host.querySelector<HTMLButtonElement>(
      "[data-shortcut-conflict-replace]",
    )!;
    expect(replaceBtn).not.toBeNull();
    replaceBtn.click();
    await settle();
    expect(calls).toContainEqual([
      "writing-preferences",
      { keybindings: { "format.bold": "Mod-i", "format.italic": "" } },
    ]);

    boldRecorder.click();
    await settle();
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Backspace",
        code: "Backspace",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(calls).toContainEqual([
      "writing-preferences",
      { keybindings: { "format.bold": "" } },
    ]);
  });

  it("prompts for conflict replacement when resetting a displaced command", async () => {
    const { calls } = mount({
      writingPreferences: {
        fontSize: 18,
        lineHeight: 1.7,
        contentWidth: 65,
        focusMode: false,
        typewriterMode: false,
        cjkTypography: true,
        customCss: "",
        keybindings: { "format.bold": "Mod-i", "format.italic": "" },
      },
    });
    await settle();
    const resetItalic = host.querySelector<HTMLButtonElement>(
      '[data-shortcut-reset="format.italic"]',
    )!;
    resetItalic.click();
    await settle();
    expect(host.querySelector("[data-shortcut-conflict]")?.textContent).toContain(
      "加粗",
    );
    host
      .querySelector<HTMLButtonElement>("[data-shortcut-conflict-replace]")!
      .click();
    await settle();
    expect(calls).toContainEqual([
      "writing-preferences",
      { keybindings: { "format.bold": "" } },
    ]);
  });

  it("cancels conflict recording when focus moves to another row instead of committing replacement on Enter", async () => {
    const { calls } = mount();
    await settle();
    const boldRecorder = host.querySelector<HTMLButtonElement>(
      '[data-shortcut-command="format.bold"]',
    )!;
    const italicRecorder = host.querySelector<HTMLButtonElement>(
      '[data-shortcut-command="format.italic"]',
    )!;
    boldRecorder.click();
    await settle();
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "i",
        code: "KeyI",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(host.querySelector("[data-shortcut-conflict]")).not.toBeNull();

    italicRecorder.focus();
    italicRecorder.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    await settle();
    expect(host.querySelector("[data-shortcut-conflict]")).toBeNull();

    italicRecorder.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(
      calls.filter((entry) => entry[0] === "writing-preferences"),
    ).toHaveLength(0);
  });

  it("displays all default Linux bindings for redo and updates through rebind, clear, and reset", async () => {
    const writingPreferences = reactive({
      fontSize: 18,
      lineHeight: 1.7,
      contentWidth: 65,
      focusMode: false,
      typewriterMode: false,
      cjkTypography: true,
      customCss: "",
      keybindings: {} as Record<string, string>,
    });
    mount({
      platform: "linux",
      writingPreferences,
    });
    await settle();
    const redoBtn = () =>
      host.querySelector<HTMLButtonElement>(
        '[data-shortcut-command="edit.redo"]',
      )!;
    expect(redoBtn().textContent?.trim()).toBe("Ctrl+Y / Ctrl+Shift+Z");

    writingPreferences.keybindings = { "edit.redo": "Mod-Shift-y" };
    await settle();
    expect(redoBtn().textContent?.trim()).toBe("Ctrl+Shift+Y");

    writingPreferences.keybindings = { "edit.redo": "" };
    await settle();
    expect(redoBtn().textContent?.trim()).toBe("未设置");
    expect(redoBtn().className).toContain("border-[var(--border-strong)]");
    expect(host.querySelector('[data-shortcut-reset="edit.redo"]')).not.toBeNull();

    writingPreferences.keybindings = {};
    await settle();
    expect(redoBtn().textContent?.trim()).toBe("Ctrl+Y / Ctrl+Shift+Z");
  });

  it("supports background theme option and progressive background image controls", async () => {
    const { calls, props } = mount({
      theme: "background",
    });
    await settle();

    const themeRadios = [
      ...host.querySelectorAll<HTMLInputElement>(
        '[data-settings-theme] input[type="radio"]',
      ),
    ];
    expect(themeRadios.map((radio) => radio.value)).toEqual([
      "system",
      "light",
      "dark",
      "background",
    ]);
    expect(
      host.querySelector("[data-background-theme-hint]")?.textContent?.trim(),
    ).toBe("未设置背景图时跟随系统外观");
    expect(host.querySelector("[data-background-clear]")).toBeNull();
    expect(host.querySelector("#settings-background-opacity")).toBeNull();

    host.querySelector<HTMLButtonElement>("[data-background-pick]")!.click();
    await settle();
    expect(calls).toContainEqual(["pick-background"]);

    (props as Record<string, unknown>).background = {
      imageFile: "background-0123456789abcdef.png",
      detectedTheme: "dark",
      opacity: 0.25,
      fit: "cover",
      position: "center",
    };
    await settle();

    expect(
      host.querySelector("[data-background-theme-hint]")?.textContent?.trim(),
    ).toBe("已按背景图亮度自动切换为暗色主题");
    expect(
      host.querySelector("[data-background-detected-theme]")?.textContent?.trim(),
    ).toBe("检测到深色背景图 · 亮暗主题共用");
    expect(
      host.querySelector("[data-background-opacity-value]")?.textContent?.trim(),
    ).toBe("25%");

    const opacityInput = host.querySelector<HTMLInputElement>(
      "#settings-background-opacity",
    )!;
    const opacityReset = host.querySelector<HTMLButtonElement>(
      "[data-background-opacity-reset]",
    )!;
    expect(opacityReset.disabled).toBe(false);
    opacityReset.click();
    await settle();
    expect(calls).toContainEqual(["background", { opacity: 0.18 }]);
    expect(document.activeElement).toBe(opacityInput);

    (props as Record<string, unknown>).background = {
      imageFile: "background-0123456789abcdef.png",
      detectedTheme: "dark",
      opacity: 0.18,
      fit: "cover",
      position: "center",
    };
    await settle();
    expect(opacityReset.disabled).toBe(true);

    opacityInput.value = "40";
    opacityInput.dispatchEvent(new Event("input"));

    const fitSelect = host.querySelector<HTMLSelectElement>(
      "#settings-background-fit",
    )!;
    fitSelect.value = "repeat";
    fitSelect.dispatchEvent(new Event("change"));

    const posSelect = host.querySelector<HTMLSelectElement>(
      "#settings-background-position",
    )!;
    posSelect.value = "top-right";
    posSelect.dispatchEvent(new Event("change"));

    host.querySelector<HTMLButtonElement>("[data-background-clear]")!.click();
    await settle();

    expect(calls).toContainEqual(["background", { opacity: 0.4 }]);
    expect(calls).toContainEqual(["background", { fit: "repeat" }]);
    expect(calls).toContainEqual(["background", { position: "top-right" }]);
    expect(calls).toContainEqual(["clear-background"]);

    (props as Record<string, unknown>).background = {
      imageFile: "",
      detectedTheme: "",
      opacity: 0.4,
      fit: "repeat",
      position: "top-right",
    };
    await settle();
    expect(document.activeElement).toBe(
      host.querySelector("[data-background-pick]"),
    );

    (props as Record<string, unknown>).backgroundBusy = true;
    await settle();
    expect(
      host.querySelector<HTMLButtonElement>("[data-background-pick]")!.disabled,
    ).toBe(true);
  });

  it("navigates categories via keyboard, preserves unsaved CSS drafts, and filters shortcuts with recording cleanup", async () => {
    mount();
    await settle();

    const nav = host.querySelector<HTMLElement>("[data-settings-nav]")!;
    const appearanceTab = host.querySelector<HTMLButtonElement>(
      "#settings-tab-appearance",
    )!;
    expect(document.activeElement).toBe(appearanceTab);

    nav.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(document.activeElement).toBe(
      host.querySelector("#settings-tab-file-tree"),
    );

    host.querySelector<HTMLButtonElement>("#settings-tab-editing")!.click();
    await settle();
    const textarea = host.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="自定义阅读 CSS"]',
    )!;
    textarea.value = ".cm-content { color: #544b48; }";
    textarea.dispatchEvent(new Event("input"));
    await settle();

    host.querySelector<HTMLButtonElement>("#settings-tab-shortcuts")!.click();
    await settle();

    const boldRecorder = host.querySelector<HTMLButtonElement>(
      '[data-shortcut-command="format.bold"]',
    )!;
    boldRecorder.click();
    await settle();
    expect(boldRecorder.dataset.shortcutRecording).toBe("true");

    const search = host.querySelector<HTMLInputElement>(
      "[data-shortcut-search]",
    )!;
    search.value = "加粗";
    search.dispatchEvent(new Event("input"));
    await settle();
    expect(
      host.querySelectorAll('[data-settings-group="shortcuts"] [data-shortcut-row]'),
    ).toHaveLength(1);
    expect(boldRecorder.dataset.shortcutRecording).toBe("true");

    search.value = "导出 PDF";
    search.dispatchEvent(new Event("input"));
    await settle();
    expect(
      host.querySelector('[data-shortcut-recording="true"]'),
    ).toBeNull();

    search.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(search.value).toBe("");

    host.querySelector<HTMLButtonElement>("#settings-tab-editing")!.click();
    await settle();
    expect(
      host.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="自定义阅读 CSS"]',
      )!.value,
    ).toBe(".cm-content { color: #544b48; }");
  });

  it("collapses to compact horizontal tabs below 720px while preserving DOM node and focus", async () => {
    const originalResizeObserver = globalThis.ResizeObserver;
    let observerCallback: ResizeObserverCallback | null = null;
    let observedTarget: Element | null = null;
    let currentWidth = 840;

    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        observerCallback = callback;
      }
      observe(target: Element) {
        observedTarget = target;
      }
      unobserve() {}
      disconnect() {}
    }

    globalThis.ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      mount();
      await settle();

      const view = host.querySelector<HTMLElement>("[data-settings-view]")!;
      Object.defineProperty(view, "clientWidth", {
        configurable: true,
        get: () => currentWidth,
      });

      const triggerResize = (width: number) => {
        currentWidth = width;
        observerCallback?.(
          [
            {
              target: observedTarget ?? view,
              contentRect: { width } as DOMRectReadOnly,
            } as ResizeObserverEntry,
          ],
          {} as ResizeObserver,
        );
      };

      triggerResize(840);
      await settle();
      expect(view.dataset.settingsLayout).toBe("split");
      const nav = host.querySelector<HTMLElement>("[data-settings-nav]")!;
      expect(nav.getAttribute("aria-orientation")).toBe("vertical");

      const appearanceTab = host.querySelector<HTMLButtonElement>(
        "#settings-tab-appearance",
      )!;
      appearanceTab.focus();
      expect(document.activeElement).toBe(appearanceTab);

      triggerResize(640);
      await settle();
      expect(view.dataset.settingsLayout).toBe("compact");
      expect(nav.getAttribute("aria-orientation")).toBe("horizontal");
      expect(
        host.querySelector<HTMLButtonElement>("#settings-tab-appearance"),
      ).toBe(appearanceTab);
      expect(document.activeElement).toBe(appearanceTab);

      nav.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowRight",
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();
      const fileTreeTab = host.querySelector<HTMLButtonElement>(
        "#settings-tab-file-tree",
      )!;
      expect(document.activeElement).toBe(fileTreeTab);

      nav.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "End",
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();
      expect(document.activeElement).toBe(
        host.querySelector("#settings-tab-about"),
      );

      nav.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Home",
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();
      expect(document.activeElement).toBe(appearanceTab);

      nav.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowLeft",
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();
      const aboutTab = host.querySelector<HTMLButtonElement>(
        "#settings-tab-about",
      )!;
      expect(document.activeElement).toBe(aboutTab);

      triggerResize(900);
      await settle();
      expect(view.dataset.settingsLayout).toBe("split");
      expect(nav.getAttribute("aria-orientation")).toBe("vertical");
      expect(document.activeElement).toBe(aboutTab);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });

  it("stops active shortcut recording immediately when switching categories and emits paired recording-change events", async () => {
    const { calls } = mount();
    await settle();

    host.querySelector<HTMLButtonElement>("#settings-tab-shortcuts")!.click();
    await settle();

    const boldRecorder = host.querySelector<HTMLButtonElement>(
      '[data-shortcut-command="format.bold"]',
    )!;
    boldRecorder.click();
    await settle();
    expect(boldRecorder.dataset.shortcutRecording).toBe("true");
    expect(
      calls.filter((call) => call[0] === "shortcut-recording-change"),
    ).toEqual([["shortcut-recording-change", true]]);

    host.querySelector<HTMLButtonElement>("#settings-tab-appearance")!.click();
    await settle();
    expect(boldRecorder.dataset.shortcutRecording).toBeUndefined();
    expect(
      calls.filter((call) => call[0] === "shortcut-recording-change"),
    ).toEqual([
      ["shortcut-recording-change", true],
      ["shortcut-recording-change", false],
    ]);
  });

  it("matches modifier aliases, plus separators, unordered modifiers, and lazy-loaded pinyin in shortcut search", async () => {
    mount({ platform: "macos" });
    await settle();

    host.querySelector<HTMLButtonElement>("#settings-tab-shortcuts")!.click();
    await settle();

    const search = host.querySelector<HTMLInputElement>(
      "[data-shortcut-search]",
    )!;
    expect(search.type).toBe("text");

    for (const query of ["cmd+b", "⌘+B"]) {
      search.value = query;
      search.dispatchEvent(new Event("input"));
      await settle();
      expect(
        host.querySelector('[data-shortcut-command="format.bold"]'),
      ).not.toBeNull();
    }

    for (const query of ["cmd+shift+p", "⌘⇧P"]) {
      search.value = query;
      search.dispatchEvent(new Event("input"));
      await settle();
      expect(
        host.querySelector('[data-shortcut-command="nav.command-palette"]'),
      ).not.toBeNull();
    }

    search.value = "jc";
    search.dispatchEvent(new Event("input"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    await settle();
    expect(
      host.querySelector('[data-shortcut-command="format.bold"]'),
    ).not.toBeNull();

    search.value = "jiacu";
    search.dispatchEvent(new Event("input"));
    await settle();
    expect(
      host.querySelector('[data-shortcut-command="format.bold"]'),
    ).not.toBeNull();

    app?.unmount();
    app = null;
    mount({ platform: "windows" });
    await settle();

    host.querySelector<HTMLButtonElement>("#settings-tab-shortcuts")!.click();
    await settle();

    const winSearch = host.querySelector<HTMLInputElement>(
      "[data-shortcut-search]",
    )!;
    winSearch.value = "shift+ctrl+p";
    winSearch.dispatchEvent(new Event("input"));
    await settle();
    expect(
      host.querySelector('[data-shortcut-command="nav.command-palette"]'),
    ).not.toBeNull();
  });

  it("renders all 8 code highlight theme options with live preview and emits updates", async () => {
    const { calls } = mount({ codeTheme: "vitesse" });
    await settle();

    const select = host.querySelector<HTMLSelectElement>(
      "[data-settings-code-theme]",
    )!;
    expect(select).not.toBeNull();
    expect(select.value).toBe("vitesse");
    expect([...select.options].map((option) => option.value)).toEqual([
      "default",
      "vitesse",
      "github",
      "one",
      "catppuccin",
      "rose-pine",
      "tokyo-night",
      "monochrome",
    ]);

    const preview = host.querySelector("[data-code-theme-preview]")!;
    expect(preview).not.toBeNull();
    expect(preview.querySelector(".tok-keyword")).not.toBeNull();
    expect(preview.querySelector(".tok-typeName")).not.toBeNull();
    expect(preview.querySelector(".tok-tagName")).not.toBeNull();
    expect(preview.querySelector(".tok-string")).not.toBeNull();

    select.value = "tokyo-night";
    select.dispatchEvent(new Event("change"));
    await settle();
    expect(calls).toContainEqual(["code-theme", "tokyo-night"]);
  });
});
