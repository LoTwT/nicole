import { createApp, defineComponent, h, nextTick, reactive } from "vue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { commandRegistry } from "../commands/registry";
import { shortcutSections } from "../commands/shortcuts";
import SettingsView from "./SettingsView.vue";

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
    uiFont: "",
    readingFont: "",
    codeFont: "",
    showAllFiles: true,
    hideMarkdownExtension: true,
    formatToolbarVisible: false,
    slashEnabled: { live: true, immersive: true, source: true },
    ...overrides,
  });
  const Component = defineComponent({
    setup() {
      return () =>
        h(SettingsView, {
          ...props,
          onUpdateTheme: (value: unknown) => calls.push(["theme", value]),
          "onUpdate:theme": (value: unknown) => calls.push(["theme", value]),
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
  it("renders the five groups at the reading width and focuses the first control", async () => {
    mount();
    await settle();
    const view = host.querySelector<HTMLElement>("[data-settings-view]")!;
    expect(view).not.toBeNull();
    expect(view.querySelector(".max-w-\\[720px\\]")).not.toBeNull();
    const headings = [...host.querySelectorAll("h2")].map((item) =>
      item.textContent?.trim(),
    );
    expect(headings).toEqual(["外观", "文件树", "编辑", "快捷键", "关于"]);
    expect(document.activeElement).toBe(
      host.querySelector("#settings-theme"),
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
    const theme = host.querySelector<HTMLSelectElement>("#settings-theme")!;
    theme.value = "dark";
    theme.dispatchEvent(new Event("change"));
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

  it("lists every platform binding, including second bindings and history help", async () => {
    mount();
    await settle();
    const next = host.querySelector('[data-shortcut-id="tab.next"]')!;
    expect(next.textContent).toContain("⌃Tab");
    expect(next.textContent).toContain("⇧⌘]");
    expect(host.querySelector('[data-shortcut-id="app.settings"]')).not.toBeNull();
    expect(host.querySelector('[data-shortcut-id="edit.undo"]')).not.toBeNull();
    expect(host.querySelector('[data-shortcut-id="general.escape"]')).not.toBeNull();
    const headings = [...host.querySelectorAll("h3")].map((item) =>
      item.textContent?.trim(),
    );
    for (const label of ["编辑", "文件", "导航", "标签页", "查找", "格式", "段落"]) {
      expect(headings).toContain(label);
    }
    const sections = shortcutSections(commandRegistry, "macos");
    const expected = sections.flatMap((section) =>
      section.entries.map((entry) => entry.id),
    );
    const rendered = [
      ...host.querySelectorAll<HTMLElement>("[data-shortcut-id]"),
    ]
      .map((item) => item.dataset.shortcutId)
      .filter((id) => id !== "general.escape");
    expect(rendered).toEqual(expected);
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

  it("records shortcuts in place, offers one-click conflict replacement, and supports clearing", async () => {
    const { calls } = mount();
    await settle();
    const details = host.querySelector<HTMLDetailsElement>(
      "[data-writing-settings] details",
    )!;
    details.open = true;
    await settle();

    const boldRecorder = host.querySelector<HTMLButtonElement>(
      '[data-shortcut-command="format.bold"]',
    )!;
    expect(boldRecorder.textContent?.trim()).toBe("⌘B");
    boldRecorder.click();
    await settle();
    expect(boldRecorder.dataset.shortcutRecording).toBe("true");
    expect(boldRecorder.textContent?.trim()).toBe("按下快捷键");

    // Pressing Mod-i conflicts with format.italic and offers inline Replace/Cancel.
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

    // Pressing Tab while the conflict banner is shown must keep the banner open.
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

    // Even if WebKit blurs the recorder with relatedTarget=null before click,
    // clicking Replace must still commit atomically.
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

    // Backspace while recording clears the binding.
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
});
