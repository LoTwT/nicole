import { createApp, defineComponent, h, nextTick, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CommandPaletteMode } from "../app/command-palette";
import { getCommand } from "../commands/registry";
import type { DocumentHeading } from "../editor/headings";
import CommandPalette from "./CommandPalette.vue";

let app: ReturnType<typeof createApp> | null = null;

async function settle() {
  for (let index = 0; index < 20; index++) {
    await Promise.resolve();
    await nextTick();
  }
}

/** Advances the deliberate clear-before-write announcement delay. */
async function settleAnnouncement() {
  await settle();
  await vi.advanceTimersByTimeAsync(50);
  await settle();
}

function paletteInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('[role="combobox"]');
  if (!input) throw new Error("palette input not found");
  return input;
}

function modeIndicator(): HTMLSpanElement | null {
  return document.querySelector<HTMLSpanElement>(
    '.command-palette-input-row span[aria-hidden="true"]',
  );
}

function modeAnnouncement(): HTMLParagraphElement {
  const region = document.querySelector<HTMLParagraphElement>(
    '[role="dialog"] [role="status"][aria-live="polite"]',
  );
  if (!region) throw new Error("mode announcement region not found");
  return region;
}

/** Records every non-empty value written into the announcement region. */
function recordAnnouncementWrites(region: HTMLElement): string[] {
  const writes: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const text =
        record.type === "characterData"
          ? record.target.textContent
          : [...record.addedNodes]
              .map((node) => node.textContent ?? "")
              .join("");
      if (text) writes.push(text);
    }
  });
  observer.observe(region, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  return writes;
}

function options(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
}

function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function mountPalette(options: {
  mode?: CommandPaletteMode;
  workspaceOpen?: boolean;
  headings?: DocumentHeading[];
  headingsTruncated?: boolean;
  recentFiles?: string[];
  recentCommandIds?: string[];
  loadFiles?: () => Promise<string[]>;
  hasMarkdown?: boolean;
  onRunCommand?: (id: string) => void;
  onClose?: () => void;
  onJump?: (position: number) => void;
  onOpenFile?: (path: string) => void;
}) {
  const host = document.createElement("div");
  host.innerHTML = '<button id="opener">open</button><div id="app"></div>';
  document.body.append(host);
  const opener = host.querySelector<HTMLButtonElement>("#opener")!;
  opener.focus();
  const open = ref(true);
  const palette = ref<InstanceType<typeof CommandPalette> | null>(null);
  const Component = defineComponent({
    setup() {
      return () =>
        h("div", [
          h("button", { id: "opener" }, "open"),
          open.value
            ? h(CommandPalette, {
                ref: palette,
                mode: options.mode ?? "command",
                platform: "macos",
                commands: [
                  getCommand("format.bold")!,
                  getCommand("format.italic")!,
                ],
                workspaceOpen: options.workspaceOpen ?? false,
                recentFiles: options.recentFiles ?? [],
                recentCommandIds: options.recentCommandIds ?? [],
                headings: options.headings ?? [],
                headingsTruncated: options.headingsTruncated ?? false,
                hasMarkdown: options.hasMarkdown ?? false,
                loadFiles: options.loadFiles ?? (async () => []),
                onClose: () => {
                  options.onClose?.();
                  open.value = false;
                },
                onRunCommand: options.onRunCommand,
                onJumpHeading: options.onJump,
                onOpenFile: options.onOpenFile,
              })
            : null,
        ]);
    },
  });
  app = createApp(Component);
  app.mount(host.querySelector("#app")!);
  return { host, opener, palette, close: () => (open.value = false) };
}

function unmountPalette() {
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
}

afterEach(() => {
  unmountPalette();
  vi.useRealTimers();
});

describe("CommandPalette", () => {
  it("renders a combobox and listbox with an active option", async () => {
    mountPalette({ recentCommandIds: ["format.italic"] });
    await settle();

    const input = paletteInput();
    expect(input.value).toBe("");
    expect(modeIndicator()?.textContent?.trim()).toBe(">");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    expect(document.activeElement).toBe(input);
    expect(options()[0]?.textContent).toContain("斜体");
    expect(input.getAttribute("aria-activedescendant")).toBe(
      options()[0]?.id,
    );
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
    expect(options()[0]?.className).toContain(
      "bg-[var(--nicole-selected-row)]",
    );
    expect(options()[0]?.tabIndex).toBe(-1);
    expect(options()[0]?.querySelector("kbd")).toBeNull();
    expect(options()[0]?.textContent).toContain("⌘I");
    expect(options()[0]?.querySelector("span.text-right")?.textContent?.trim()).toBe(
      "⌘I",
    );
    expect(options()[0]?.querySelector("span.text-right")?.className).toContain(
      "text-[var(--text-secondary)]",
    );
  });

  it("keeps file details readable on selected and unselected rows", async () => {
    mountPalette({
      mode: "file",
      workspaceOpen: true,
      loadFiles: async () => ["notes/a.md", "notes/b.md"],
    });
    await settle();

    const rows = options();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.getAttribute("aria-selected")).toBe("true");
    const selectedDetail = rows[0]!.querySelector<HTMLElement>(
      'span[class*="text-[11px]"]',
    )!;
    const unselectedDetail = rows[1]!.querySelector<HTMLElement>(
      'span[class*="text-[11px]"]',
    )!;
    expect(selectedDetail.className).toContain(
      "text-[var(--text-secondary)]",
    );
    expect(selectedDetail.className).not.toContain(
      "text-[var(--text-muted)]",
    );
    expect(unselectedDetail.className).toContain("text-[var(--text-muted)]");
    expect(unselectedDetail.className).not.toContain(
      "text-[var(--text-secondary)]",
    );
  });

  it("runs the selected command with Enter and leaves IME keys alone", async () => {
    const onRunCommand = vi.fn();
    const { close } = mountPalette({ onRunCommand });
    await settle();
    const input = paletteInput();

    const composingEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(composingEnter);
    expect(onRunCommand).not.toHaveBeenCalled();
    expect(composingEnter.defaultPrevented).toBe(false);

    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));

    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onRunCommand).toHaveBeenCalledWith("format.bold");
    close();
    await settle();
  });

  it("switches modes from a prefix typed into an empty query", async () => {
    mountPalette({
      mode: "file",
      workspaceOpen: true,
      hasMarkdown: true,
      loadFiles: async () => ["a.md"],
      headings: [
        { level: 1, text: "标题一", position: 0, line: 1 },
        { level: 2, text: "标题二", position: 10, line: 3 },
      ],
    });
    await settle();
    const input = paletteInput();
    expect(input.value).toBe("");
    expect(modeIndicator()).toBeNull();

    type(input, "lite");
    await settle();
    expect(input.getAttribute("aria-label")).toContain("文件名");
    type(input, "lite>");
    await settle();
    expect(input.value).toBe("lite>");
    expect(modeIndicator()).toBeNull();

    type(input, "");
    await settle();
    type(input, ">");
    await settle();
    expect(input.value).toBe("");
    expect(modeIndicator()?.textContent?.trim()).toBe(">");
    expect(input.getAttribute("aria-label")).toContain("命令");

    type(input, "加粗");
    await settle();
    expect(options()[0]?.textContent).toContain("加粗");

    type(input, "");
    await settle();
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Backspace",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(input.value).toBe("");
    expect(modeIndicator()).toBeNull();
    expect(input.getAttribute("aria-label")).toContain("文件名");

    type(input, "@");
    await settle();
    expect(input.value).toBe("");
    expect(modeIndicator()?.textContent?.trim()).toBe("@");
    expect(input.getAttribute("aria-label")).toContain("标题");
    expect(options()[0]?.textContent).toContain("标题一");
  });

  it("announces prefix mode switches but not opening the panel", async () => {
    vi.useFakeTimers();
    mountPalette({
      mode: "file",
      workspaceOpen: true,
      hasMarkdown: true,
      loadFiles: async () => ["a.md"],
      headings: [{ level: 1, text: "标题一", position: 0, line: 1 }],
    });
    await settle();
    const region = modeAnnouncement();
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.getAttribute("aria-atomic")).toBe("true");
    await settleAnnouncement();
    expect(region.textContent).toBe("");

    const input = paletteInput();
    type(input, ">");
    await settleAnnouncement();
    expect(region.textContent).toBe("命令模式");

    type(input, "");
    await settle();
    input.setSelectionRange(0, 0);
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Backspace",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settleAnnouncement();
    expect(region.textContent).toBe("文件模式");

    type(input, "@标题一");
    await settleAnnouncement();
    expect(region.textContent).toBe("标题模式");
    expect(input.value).toBe("标题一");

    type(input, "");
    await settle();
    input.setSelectionRange(0, 0);
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Backspace",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settleAnnouncement();
    expect(region.textContent).toBe("文件模式");

    type(input, ">加粗");
    await settleAnnouncement();
    expect(region.textContent).toBe("命令模式");
    expect(input.value).toBe("加粗");
  });

  it("announces shortcut switches and repeats the same mode", async () => {
    vi.useFakeTimers();
    const { palette } = mountPalette({ mode: "file" });
    await settle();
    const region = modeAnnouncement();
    expect(region.textContent).toBe("");

    palette.value?.switchMode("command");
    await settleAnnouncement();
    expect(region.textContent).toBe("命令模式");

    palette.value?.switchMode("command");
    await settle();
    expect(region.textContent).toBe("");
    await settleAnnouncement();
    expect(region.textContent).toBe("命令模式");

    palette.value?.switchMode("heading");
    await settleAnnouncement();
    expect(region.textContent).toBe("标题模式");

    palette.value?.switchMode("file");
    await settleAnnouncement();
    expect(region.textContent).toBe("文件模式");
  });

  it("writes only the last mode when switches happen within the delay", async () => {
    vi.useFakeTimers();
    const { palette } = mountPalette({ mode: "file" });
    await settle();
    const region = modeAnnouncement();
    const writes = recordAnnouncementWrites(region);

    palette.value?.switchMode("command");
    await settle();
    palette.value?.switchMode("heading");
    await settle();
    await vi.advanceTimersByTimeAsync(50);
    await settle();

    expect(writes).toEqual(["标题模式"]);
    expect(region.textContent).toBe("标题模式");
  });

  it("removes the announcement region when the panel closes", async () => {
    vi.useFakeTimers();
    const { palette, close } = mountPalette({ mode: "command" });
    await settle();
    palette.value?.switchMode("heading");
    await settleAnnouncement();
    expect(modeAnnouncement().textContent).toBe("标题模式");

    close();
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(
      document.querySelector('[role="status"][aria-live="polite"]'),
    ).toBeNull();
  });

  it("keeps a prefix as text when the query is not empty", async () => {
    mountPalette({
      mode: "file",
      workspaceOpen: true,
      loadFiles: async () => ["a.md"],
    });
    await settle();
    const input = paletteInput();

    type(input, "abc");
    await settle();
    input.setSelectionRange(0, 0);
    type(input, ">abc");
    await settle();
    expect(input.value).toBe(">abc");
    expect(modeIndicator()).toBeNull();
    expect(input.getAttribute("aria-label")).toContain("文件名");

    input.setSelectionRange(0, 0);
    type(input, "@abc");
    await settle();
    expect(input.value).toBe("@abc");
    expect(modeIndicator()).toBeNull();
    expect(input.getAttribute("aria-label")).toContain("文件名");
  });

  it("adopts a pasted prefix into an empty query", async () => {
    mountPalette({
      mode: "file",
      workspaceOpen: true,
      loadFiles: async () => ["a.md"],
    });
    await settle();
    const input = paletteInput();

    type(input, ">加粗");
    await settle();
    expect(input.value).toBe("加粗");
    expect(modeIndicator()?.textContent?.trim()).toBe(">");
    expect(options()[0]?.textContent).toContain("加粗");
  });

  it("does not switch on Backspace when the query is not empty", async () => {
    mountPalette({ mode: "command" });
    await settle();
    const input = paletteInput();

    type(input, "abc");
    await settle();
    input.setSelectionRange(1, 1);
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Backspace",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(modeIndicator()?.textContent?.trim()).toBe(">");

    input.setSelectionRange(0, 2);
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Backspace",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(modeIndicator()?.textContent?.trim()).toBe(">");
  });

  it("waits for composition to end before adopting a prefix", async () => {
    mountPalette({
      mode: "file",
      workspaceOpen: true,
      hasMarkdown: true,
      loadFiles: async () => ["a.md"],
      headings: [{ level: 1, text: "标题一", position: 0, line: 1 }],
    });
    await settle();
    const input = paletteInput();

    input.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    type(input, "@标题一");
    await settle();
    expect(modeIndicator()).toBeNull();
    expect(input.value).toBe("@标题一");

    input.dispatchEvent(
      new CompositionEvent("compositionend", {
        bubbles: true,
        data: "@标题一",
      }),
    );
    await settle();
    expect(modeIndicator()?.textContent?.trim()).toBe("@");
    expect(input.value).toBe("标题一");
    expect(options()[0]?.textContent).toContain("标题一");
  });

  it("switches modes from Chinese and full-width prefixes on direct input", async () => {
    vi.useFakeTimers();
    mountPalette({
      mode: "file",
      workspaceOpen: true,
      hasMarkdown: true,
      loadFiles: async () => ["a.md"],
      headings: [{ level: 1, text: "标题一", position: 0, line: 1 }],
    });
    await settle();
    const input = paletteInput();
    const region = modeAnnouncement();

    const cases = [
      {
        prefix: "》",
        indicator: ">",
        labelPart: "命令",
        announcement: "命令模式",
        firstOption: "加粗",
      },
      {
        prefix: "＞",
        indicator: ">",
        labelPart: "命令",
        announcement: "命令模式",
        firstOption: "加粗",
      },
      {
        prefix: "＠",
        indicator: "@",
        labelPart: "标题",
        announcement: "标题模式",
        firstOption: "标题一",
      },
    ];

    for (const item of cases) {
      type(input, item.prefix);
      await settleAnnouncement();
      expect(input.value).toBe("");
      expect(modeIndicator()?.textContent?.trim()).toBe(item.indicator);
      expect(input.getAttribute("aria-label")).toContain(item.labelPart);
      expect(region.textContent).toBe(item.announcement);
      expect(options()[0]?.textContent).toContain(item.firstOption);

      input.setSelectionRange(0, 0);
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Backspace",
          bubbles: true,
          cancelable: true,
        }),
      );
      await settleAnnouncement();
      expect(modeIndicator()).toBeNull();
      expect(region.textContent).toBe("文件模式");
    }
  });

  it("adopts pasted Chinese and full-width prefixes while keeping remaining query", async () => {
    vi.useFakeTimers();
    const cases = [
      {
        pasted: "》加粗",
        indicator: ">",
        announcement: "命令模式",
        remaining: "加粗",
        expectedOption: "加粗",
      },
      {
        pasted: "＞斜体",
        indicator: ">",
        announcement: "命令模式",
        remaining: "斜体",
        expectedOption: "斜体",
      },
      {
        pasted: "＠标题一",
        indicator: "@",
        announcement: "标题模式",
        remaining: "标题一",
        expectedOption: "标题一",
      },
      {
        pasted: "》》",
        indicator: ">",
        announcement: "命令模式",
        remaining: "》",
        expectedOption: null,
      },
    ];

    for (const item of cases) {
      mountPalette({
        mode: "file",
        workspaceOpen: true,
        hasMarkdown: true,
        loadFiles: async () => ["a.md"],
        headings: [{ level: 1, text: "标题一", position: 0, line: 1 }],
      });
      await settle();
      const input = paletteInput();
      const region = modeAnnouncement();

      type(input, item.pasted);
      await settleAnnouncement();
      expect(modeIndicator()?.textContent?.trim()).toBe(item.indicator);
      expect(region.textContent).toBe(item.announcement);
      expect(input.value).toBe(item.remaining);
      if (item.expectedOption) {
        expect(options()[0]?.textContent).toContain(item.expectedOption);
      }

      unmountPalette();
    }
  });

  it("adopts Chinese and full-width prefixes only after IME composition ends", async () => {
    vi.useFakeTimers();
    const cases = [
      {
        committed: "》加粗",
        indicator: ">",
        announcement: "命令模式",
        remaining: "加粗",
        expectedOption: "加粗",
      },
      {
        committed: "＞斜体",
        indicator: ">",
        announcement: "命令模式",
        remaining: "斜体",
        expectedOption: "斜体",
      },
      {
        committed: "＠标题一",
        indicator: "@",
        announcement: "标题模式",
        remaining: "标题一",
        expectedOption: "标题一",
      },
    ];

    for (const item of cases) {
      mountPalette({
        mode: "file",
        workspaceOpen: true,
        hasMarkdown: true,
        loadFiles: async () => ["a.md"],
        headings: [{ level: 1, text: "标题一", position: 0, line: 1 }],
      });
      await settle();
      const input = paletteInput();
      const region = modeAnnouncement();

      input.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true }),
      );
      type(input, item.committed);
      await settleAnnouncement();
      expect(modeIndicator()).toBeNull();
      expect(input.value).toBe(item.committed);
      expect(region.textContent).toBe("");

      input.dispatchEvent(
        new CompositionEvent("compositionend", {
          bubbles: true,
          data: item.committed,
        }),
      );
      await settleAnnouncement();
      expect(modeIndicator()?.textContent?.trim()).toBe(item.indicator);
      expect(region.textContent).toBe(item.announcement);
      expect(input.value).toBe(item.remaining);
      expect(options()[0]?.textContent).toContain(item.expectedOption);

      unmountPalette();
    }
  });

  it("ignores Chinese and full-width prefixes when the query is non-empty or outside file mode", async () => {
    mountPalette({
      mode: "file",
      workspaceOpen: true,
      hasMarkdown: true,
      loadFiles: async () => ["a.md"],
      headings: [{ level: 1, text: "标题一", position: 0, line: 1 }],
    });
    await settle();
    const input = paletteInput();

    for (const prefix of ["》", "＞", "＠"]) {
      type(input, "abc");
      await settle();
      type(input, `${prefix}abc`);
      await settle();
      expect(input.value).toBe(`${prefix}abc`);
      expect(modeIndicator()).toBeNull();
      expect(input.getAttribute("aria-label")).toContain("文件名");

      type(input, `abc${prefix}`);
      await settle();
      expect(input.value).toBe(`abc${prefix}`);
      expect(modeIndicator()).toBeNull();

      input.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true }),
      );
      type(input, `${prefix}加粗`);
      input.dispatchEvent(
        new CompositionEvent("compositionend", {
          bubbles: true,
          data: `${prefix}加粗`,
        }),
      );
      await settle();
      expect(input.value).toBe(`${prefix}加粗`);
      expect(modeIndicator()).toBeNull();
    }

    unmountPalette();

    for (const initialMode of ["command", "heading"] as const) {
      const expectedIndicator = initialMode === "command" ? ">" : "@";
      mountPalette({
        mode: initialMode,
        workspaceOpen: true,
        hasMarkdown: true,
        headings: [{ level: 1, text: "标题一", position: 0, line: 1 }],
      });
      await settle();
      const modeInput = paletteInput();

      for (const prefix of ["》", "＞", "＠"]) {
        type(modeInput, "");
        await settle();
        type(modeInput, prefix);
        await settle();
        expect(modeInput.value).toBe(prefix);
        expect(modeIndicator()?.textContent?.trim()).toBe(expectedIndicator);
      }

      unmountPalette();
    }
  });

  it("uses no shared focus ring on the palette input", async () => {
    mountPalette({});
    await settle();
    const input = paletteInput();

    expect(document.activeElement).toBe(input);
    expect(input.classList.contains("focus-ring")).toBe(false);
    expect(input.classList.contains("command-palette-input")).toBe(true);
  });

  it("puts recent files first and opens the selected file", async () => {
    const onOpenFile = vi.fn();
    mountPalette({
      mode: "file",
      workspaceOpen: true,
      recentFiles: ["notes/b.md"],
      loadFiles: async () => ["a.md", "notes/b.md"],
      onOpenFile,
    });
    await settle();
    const input = paletteInput();
    expect(input.value).toBe("");
    expect(options().map((item) => item.textContent)).toEqual([
      expect.stringContaining("b.md"),
      expect.stringContaining("a.md"),
    ]);

    options()[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onOpenFile).toHaveBeenCalledWith("notes/b.md");
  });

  it("shows the empty heading state and traps Tab in the input", async () => {
    mountPalette({ mode: "heading", hasMarkdown: false });
    await settle();
    const input = paletteInput();
    expect(document.body.textContent).toContain(
      "当前没有打开的 Markdown 文件",
    );

    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.activeElement).toBe(input);
    expect(document.body.textContent).toContain("当前没有打开的 Markdown 文件");
  });

  it("marks empty headings and reports a partial extraction", async () => {
    mountPalette({
      mode: "heading",
      hasMarkdown: true,
      headings: [{ level: 1, text: "", position: 0, line: 1 }],
      headingsTruncated: true,
    });
    await settle();

    const option = options()[0]!;
    expect(option.textContent).toContain("空标题");
    expect(option.querySelector(".block.truncate")?.className).toContain(
      "text-[var(--text-secondary)]",
    );
    expect(document.body.textContent).toContain(
      "文档较大，部分标题尚未解析",
    );
  });

  it("keeps focus in the input when the panel background is pressed", async () => {
    mountPalette({});
    await settle();
    const input = paletteInput();
    const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;

    const mousedown = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    panel.dispatchEvent(mousedown);
    await settle();

    expect(mousedown.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  it("leaves mousedown on the input to the browser for caret placement", async () => {
    mountPalette({});
    await settle();
    const input = paletteInput();

    const mousedown = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(mousedown);

    expect(mousedown.defaultPrevented).toBe(false);
  });

  it("closes on Escape and restores focus to the opener", async () => {
    const onClose = vi.fn();
    const { opener } = mountPalette({ onClose });
    await settle();
    paletteInput().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(onClose).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(opener);
  });
});
