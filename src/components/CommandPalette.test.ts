import { h, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CommandPaletteMode } from "../app/command-palette";
import { getCommand } from "../commands/registry";
import type { DocumentHeading } from "../editor/headings";
import CommandPalette from "./CommandPalette.vue";
import {
  cleanupMounted,
  dispatchComposition,
  mountComponent,
  pressKey,
  setInputValue,
  settle,
} from "./test-helpers";

const flushPalette = () => settle(20);

async function settleAnnouncement() {
  await flushPalette();
  await vi.advanceTimersByTimeAsync(50);
  await flushPalette();
}

function paletteInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('[role="combobox"]');
  if (!input) throw new Error("palette input not found");
  return input;
}

const modeIndicator = () =>
  document.querySelector<HTMLSpanElement>('.command-palette-input-row span[aria-hidden="true"]');

function modeAnnouncement(): HTMLParagraphElement {
  const region = document.querySelector<HTMLParagraphElement>(
    '[role="dialog"] [role="status"][aria-live="polite"]',
  );
  if (!region) throw new Error("mode announcement region not found");
  return region;
}

function recordAnnouncementWrites(region: HTMLElement): string[] {
  const writes: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const text =
        record.type === "characterData"
          ? record.target.textContent
          : [...record.addedNodes].map((node) => node.textContent ?? "").join("");
      if (text) writes.push(text);
    }
  });
  observer.observe(region, { childList: true, characterData: true, subtree: true });
  return writes;
}

const options = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];

interface PaletteMountOptions {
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
}

function mountPalette(opts: PaletteMountOptions = {}) {
  cleanupMounted();
  const host = document.createElement("div");
  host.innerHTML = '<button id="opener">open</button><div id="app"></div>';
  document.body.append(host);
  const opener = host.querySelector<HTMLButtonElement>("#opener")!;
  opener.focus();
  const open = ref(true);
  const palette = ref<InstanceType<typeof CommandPalette> | null>(null);
  mountComponent(
    () =>
      h("div", [
        h("button", { id: "opener" }, "open"),
        open.value
          ? h(CommandPalette, {
              ref: palette,
              mode: opts.mode ?? "command",
              platform: "macos",
              commands: [getCommand("format.bold")!, getCommand("format.italic")!],
              workspaceOpen: opts.workspaceOpen ?? false,
              recentFiles: opts.recentFiles ?? [],
              recentCommandIds: opts.recentCommandIds ?? [],
              headings: opts.headings ?? [],
              headingsTruncated: opts.headingsTruncated ?? false,
              hasMarkdown: opts.hasMarkdown ?? false,
              loadFiles: opts.loadFiles ?? (async () => []),
              onClose: () => {
                opts.onClose?.();
                open.value = false;
              },
              onRunCommand: opts.onRunCommand,
              onJumpHeading: opts.onJump,
              onOpenFile: opts.onOpenFile,
            })
          : null,
      ]),
    { host: host.querySelector<HTMLElement>("#app")! },
  );
  return { host, opener, palette, close: () => (open.value = false) };
}

function mountFilePalette(overrides: PaletteMountOptions = {}) {
  return mountPalette({
    mode: "file",
    workspaceOpen: true,
    hasMarkdown: true,
    loadFiles: async () => ["a.md"],
    headings: [{ level: 1, text: "标题一", position: 0, line: 1 }],
    ...overrides,
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("CommandPalette", () => {
  it("renders a combobox and listbox with an active option", async () => {
    mountPalette({ recentCommandIds: ["format.italic"] });
    await flushPalette();

    const input = paletteInput();
    expect(input.value).toBe("");
    expect(modeIndicator()?.textContent?.trim()).toBe(">");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    expect(document.activeElement).toBe(input);
    expect(options()[0]?.textContent).toContain("斜体");
    expect(input.getAttribute("aria-activedescendant")).toBe(options()[0]?.id);
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
    expect(options()[0]?.className).toContain("bg-[var(--nicole-selected-row)]");
    expect(options()[0]?.tabIndex).toBe(-1);
    expect(options()[0]?.querySelector("kbd")).toBeNull();
    expect(options()[0]?.textContent).toContain("⌘I");
    expect(options()[0]?.querySelector("span.text-right")?.textContent?.trim()).toBe("⌘I");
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
    await flushPalette();

    const rows = options();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.getAttribute("aria-selected")).toBe("true");
    const selectedDetail = rows[0]!.querySelector<HTMLElement>('span[class*="text-[11px]"]')!;
    const unselectedDetail = rows[1]!.querySelector<HTMLElement>('span[class*="text-[11px]"]')!;
    expect(selectedDetail.className).toContain("text-[var(--text-secondary)]");
    expect(selectedDetail.className).not.toContain("text-[var(--text-muted)]");
    expect(unselectedDetail.className).toContain("text-[var(--text-muted)]");
    expect(unselectedDetail.className).not.toContain("text-[var(--text-secondary)]");
  });

  it("runs the selected command with Enter and leaves IME keys alone", async () => {
    const onRunCommand = vi.fn();
    const { close } = mountPalette({ onRunCommand });
    await flushPalette();
    const input = paletteInput();

    const composingEnter = pressKey(input, "Enter", { isComposing: true });
    expect(onRunCommand).not.toHaveBeenCalled();
    expect(composingEnter.defaultPrevented).toBe(false);

    dispatchComposition(input, "compositionstart");
    pressKey(input, "ArrowDown");
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
    dispatchComposition(input, "compositionend");

    pressKey(input, "Enter");
    expect(onRunCommand).toHaveBeenCalledWith("format.bold");
    close();
    await flushPalette();
  });

  it("switches modes from a prefix typed into an empty query", async () => {
    mountFilePalette({
      headings: [
        { level: 1, text: "标题一", position: 0, line: 1 },
        { level: 2, text: "标题二", position: 10, line: 3 },
      ],
    });
    await flushPalette();
    const input = paletteInput();
    expect(input.value).toBe("");
    expect(modeIndicator()).toBeNull();

    setInputValue(input, "lite");
    await flushPalette();
    expect(input.getAttribute("aria-label")).toContain("文件名");
    setInputValue(input, "lite>");
    await flushPalette();
    expect(input.value).toBe("lite>");
    expect(modeIndicator()).toBeNull();

    setInputValue(input, "");
    await flushPalette();
    setInputValue(input, ">");
    await flushPalette();
    expect(input.value).toBe("");
    expect(modeIndicator()?.textContent?.trim()).toBe(">");
    expect(input.getAttribute("aria-label")).toContain("命令");

    setInputValue(input, "加粗");
    await flushPalette();
    expect(options()[0]?.textContent).toContain("加粗");

    setInputValue(input, "");
    await flushPalette();
    pressKey(input, "Backspace");
    await flushPalette();
    expect(input.value).toBe("");
    expect(modeIndicator()).toBeNull();
    expect(input.getAttribute("aria-label")).toContain("文件名");

    setInputValue(input, "@");
    await flushPalette();
    expect(input.value).toBe("");
    expect(modeIndicator()?.textContent?.trim()).toBe("@");
    expect(input.getAttribute("aria-label")).toContain("标题");
    expect(options()[0]?.textContent).toContain("标题一");
  });

  it("announces prefix mode switches but not opening the panel", async () => {
    vi.useFakeTimers();
    mountFilePalette();
    await flushPalette();
    const region = modeAnnouncement();
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.getAttribute("aria-atomic")).toBe("true");
    await settleAnnouncement();
    expect(region.textContent).toBe("");

    const input = paletteInput();
    setInputValue(input, ">");
    await settleAnnouncement();
    expect(region.textContent).toBe("命令模式");

    setInputValue(input, "");
    await flushPalette();
    input.setSelectionRange(0, 0);
    pressKey(input, "Backspace");
    await settleAnnouncement();
    expect(region.textContent).toBe("文件模式");

    setInputValue(input, "@标题一");
    await settleAnnouncement();
    expect(region.textContent).toBe("标题模式");
    expect(input.value).toBe("标题一");

    setInputValue(input, "");
    await flushPalette();
    input.setSelectionRange(0, 0);
    pressKey(input, "Backspace");
    await settleAnnouncement();
    expect(region.textContent).toBe("文件模式");

    setInputValue(input, ">加粗");
    await settleAnnouncement();
    expect(region.textContent).toBe("命令模式");
    expect(input.value).toBe("加粗");
  });

  it("announces shortcut switches and repeats the same mode", async () => {
    vi.useFakeTimers();
    const { palette } = mountPalette({ mode: "file" });
    await flushPalette();
    const region = modeAnnouncement();
    expect(region.textContent).toBe("");

    palette.value?.switchMode("command");
    await settleAnnouncement();
    expect(region.textContent).toBe("命令模式");

    palette.value?.switchMode("command");
    await flushPalette();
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
    await flushPalette();
    const region = modeAnnouncement();
    const writes = recordAnnouncementWrites(region);

    palette.value?.switchMode("command");
    await flushPalette();
    palette.value?.switchMode("heading");
    await flushPalette();
    await vi.advanceTimersByTimeAsync(50);
    await flushPalette();

    expect(writes).toEqual(["标题模式"]);
    expect(region.textContent).toBe("标题模式");
  });

  it("removes the announcement region when the panel closes", async () => {
    vi.useFakeTimers();
    const { palette, close } = mountPalette({ mode: "command" });
    await flushPalette();
    palette.value?.switchMode("heading");
    await settleAnnouncement();
    expect(modeAnnouncement().textContent).toBe("标题模式");

    close();
    await flushPalette();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector('[role="status"][aria-live="polite"]')).toBeNull();
  });

  it("keeps a prefix as text when the query is not empty", async () => {
    mountPalette({ mode: "file", workspaceOpen: true, loadFiles: async () => ["a.md"] });
    await flushPalette();
    const input = paletteInput();

    setInputValue(input, "abc");
    await flushPalette();
    for (const prefixed of [">abc", "@abc"]) {
      input.setSelectionRange(0, 0);
      setInputValue(input, prefixed);
      await flushPalette();
      expect(input.value).toBe(prefixed);
      expect(modeIndicator()).toBeNull();
      expect(input.getAttribute("aria-label")).toContain("文件名");
    }
  });

  it("adopts a pasted prefix into an empty query", async () => {
    mountPalette({ mode: "file", workspaceOpen: true, loadFiles: async () => ["a.md"] });
    await flushPalette();
    const input = paletteInput();

    setInputValue(input, ">加粗");
    await flushPalette();
    expect(input.value).toBe("加粗");
    expect(modeIndicator()?.textContent?.trim()).toBe(">");
    expect(options()[0]?.textContent).toContain("加粗");
  });

  it("does not switch on Backspace when the query is not empty", async () => {
    mountPalette({ mode: "command" });
    await flushPalette();
    const input = paletteInput();

    setInputValue(input, "abc");
    await flushPalette();
    for (const [start, end] of [[1, 1], [0, 2]] as const) {
      input.setSelectionRange(start, end);
      pressKey(input, "Backspace");
      await flushPalette();
      expect(modeIndicator()?.textContent?.trim()).toBe(">");
    }
  });

  it("waits for composition to end before adopting a prefix", async () => {
    mountFilePalette();
    await flushPalette();
    const input = paletteInput();

    dispatchComposition(input, "compositionstart");
    setInputValue(input, "@标题一");
    await flushPalette();
    expect(modeIndicator()).toBeNull();
    expect(input.value).toBe("@标题一");

    dispatchComposition(input, "compositionend", "@标题一");
    await flushPalette();
    expect(modeIndicator()?.textContent?.trim()).toBe("@");
    expect(input.value).toBe("标题一");
    expect(options()[0]?.textContent).toContain("标题一");
  });

  it("switches modes from Chinese and full-width prefixes on direct input", async () => {
    vi.useFakeTimers();
    mountFilePalette();
    await flushPalette();
    const input = paletteInput();
    const region = modeAnnouncement();

    for (const item of [
      { prefix: "》", indicator: ">", labelPart: "命令", announcement: "命令模式", firstOption: "加粗" },
      { prefix: "＞", indicator: ">", labelPart: "命令", announcement: "命令模式", firstOption: "加粗" },
      { prefix: "＠", indicator: "@", labelPart: "标题", announcement: "标题模式", firstOption: "标题一" },
    ]) {
      setInputValue(input, item.prefix);
      await settleAnnouncement();
      expect(input.value).toBe("");
      expect(modeIndicator()?.textContent?.trim()).toBe(item.indicator);
      expect(input.getAttribute("aria-label")).toContain(item.labelPart);
      expect(region.textContent).toBe(item.announcement);
      expect(options()[0]?.textContent).toContain(item.firstOption);

      input.setSelectionRange(0, 0);
      pressKey(input, "Backspace");
      await settleAnnouncement();
      expect(modeIndicator()).toBeNull();
      expect(region.textContent).toBe("文件模式");
    }
  });

  it.each([
    { pasted: "》加粗", indicator: ">", announcement: "命令模式", remaining: "加粗", expectedOption: "加粗" },
    { pasted: "＞斜体", indicator: ">", announcement: "命令模式", remaining: "斜体", expectedOption: "斜体" },
    { pasted: "＠标题一", indicator: "@", announcement: "标题模式", remaining: "标题一", expectedOption: "标题一" },
    { pasted: "》》", indicator: ">", announcement: "命令模式", remaining: "》", expectedOption: null },
  ])(
    "adopts pasted Chinese/full-width prefix $pasted while keeping remaining query",
    async ({ pasted, indicator, announcement, remaining, expectedOption }) => {
      vi.useFakeTimers();
      mountFilePalette();
      await flushPalette();
      const input = paletteInput();
      const region = modeAnnouncement();

      setInputValue(input, pasted);
      await settleAnnouncement();
      expect(modeIndicator()?.textContent?.trim()).toBe(indicator);
      expect(region.textContent).toBe(announcement);
      expect(input.value).toBe(remaining);
      if (expectedOption) expect(options()[0]?.textContent).toContain(expectedOption);
    },
  );

  it.each([
    { committed: "》加粗", indicator: ">", announcement: "命令模式", remaining: "加粗", expectedOption: "加粗" },
    { committed: "＞斜体", indicator: ">", announcement: "命令模式", remaining: "斜体", expectedOption: "斜体" },
    { committed: "＠标题一", indicator: "@", announcement: "标题模式", remaining: "标题一", expectedOption: "标题一" },
  ])(
    "adopts Chinese/full-width prefix $committed only after IME composition ends",
    async ({ committed, indicator, announcement, remaining, expectedOption }) => {
      vi.useFakeTimers();
      mountFilePalette();
      await flushPalette();
      const input = paletteInput();
      const region = modeAnnouncement();

      dispatchComposition(input, "compositionstart");
      setInputValue(input, committed);
      await settleAnnouncement();
      expect(modeIndicator()).toBeNull();
      expect(input.value).toBe(committed);
      expect(region.textContent).toBe("");

      dispatchComposition(input, "compositionend", committed);
      await settleAnnouncement();
      expect(modeIndicator()?.textContent?.trim()).toBe(indicator);
      expect(region.textContent).toBe(announcement);
      expect(input.value).toBe(remaining);
      expect(options()[0]?.textContent).toContain(expectedOption);
    },
  );

  it("ignores Chinese and full-width prefixes when the query is non-empty or outside file mode", async () => {
    mountFilePalette();
    await flushPalette();
    const input = paletteInput();

    for (const prefix of ["》", "＞", "＠"]) {
      setInputValue(input, "abc");
      await flushPalette();
      setInputValue(input, `${prefix}abc`);
      await flushPalette();
      expect(input.value).toBe(`${prefix}abc`);
      expect(modeIndicator()).toBeNull();
      expect(input.getAttribute("aria-label")).toContain("文件名");

      setInputValue(input, `abc${prefix}`);
      await flushPalette();
      expect(input.value).toBe(`abc${prefix}`);
      expect(modeIndicator()).toBeNull();

      dispatchComposition(input, "compositionstart");
      setInputValue(input, `${prefix}加粗`);
      dispatchComposition(input, "compositionend", `${prefix}加粗`);
      await flushPalette();
      expect(input.value).toBe(`${prefix}加粗`);
      expect(modeIndicator()).toBeNull();
    }

    for (const initialMode of ["command", "heading"] as const) {
      const expectedIndicator = initialMode === "command" ? ">" : "@";
      mountFilePalette({ mode: initialMode });
      await flushPalette();
      const modeInput = paletteInput();

      for (const prefix of ["》", "＞", "＠"]) {
        setInputValue(modeInput, "");
        await flushPalette();
        setInputValue(modeInput, prefix);
        await flushPalette();
        expect(modeInput.value).toBe(prefix);
        expect(modeIndicator()?.textContent?.trim()).toBe(expectedIndicator);
      }
    }
  });

  it("uses no shared focus ring on the palette input", async () => {
    mountPalette();
    await flushPalette();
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
    await flushPalette();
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
    await flushPalette();
    const input = paletteInput();
    expect(document.body.textContent).toContain("当前没有打开的 Markdown 文件");

    pressKey(input, "Tab");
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
    await flushPalette();

    const option = options()[0]!;
    expect(option.textContent).toContain("空标题");
    expect(option.querySelector(".block.truncate")?.className).toContain(
      "text-[var(--text-secondary)]",
    );
    expect(document.body.textContent).toContain("文档较大，部分标题尚未解析");
  });

  it("keeps focus in the input when the panel background is pressed", async () => {
    mountPalette();
    await flushPalette();
    const input = paletteInput();
    const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;

    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    panel.dispatchEvent(mousedown);
    await flushPalette();

    expect(mousedown.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  it("leaves mousedown on the input to the browser for caret placement", async () => {
    mountPalette();
    await flushPalette();
    const input = paletteInput();

    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    input.dispatchEvent(mousedown);

    expect(mousedown.defaultPrevented).toBe(false);
  });

  it("closes on Escape and restores focus to the opener", async () => {
    const onClose = vi.fn();
    const { opener } = mountPalette({ onClose });
    await flushPalette();
    pressKey(paletteInput(), "Escape");
    await flushPalette();
    expect(onClose).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(opener);
  });

  it("virtualizes large lists across pointer scroll, wrap-around keyboard selection, and ARIA position attributes", async () => {
    const files = Array.from({ length: 200 }, (_, i) => `notes/file-${String(i).padStart(3, "0")}.md`);
    const onOpenFile = vi.fn();
    mountPalette({
      mode: "file",
      workspaceOpen: true,
      loadFiles: async () => files,
      onOpenFile,
    });
    await flushPalette();

    const listbox = document.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(options()).toHaveLength(120);
    expect(options()[0]?.getAttribute("aria-setsize")).toBe("200");
    expect(options()[0]?.getAttribute("aria-posinset")).toBe("1");

    listbox.scrollTop = 180 * 44;
    listbox.dispatchEvent(new Event("scroll"));
    await flushPalette();

    const lastRow = options().find((el) => el.textContent?.includes("file-199.md"));
    expect(lastRow).toBeDefined();
    expect(lastRow?.getAttribute("aria-setsize")).toBe("200");
    expect(lastRow?.getAttribute("aria-posinset")).toBe("200");
    expect(paletteInput().getAttribute("aria-activedescendant")).toBeNull();

    lastRow!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onOpenFile).toHaveBeenCalledWith("notes/file-199.md");

    mountPalette({
      mode: "file",
      workspaceOpen: true,
      loadFiles: async () => files,
    });
    await flushPalette();
    pressKey(paletteInput(), "ArrowUp");
    await flushPalette();

    const wrappedLast = options().find((el) => el.textContent?.includes("file-199.md"));
    expect(wrappedLast?.getAttribute("aria-selected")).toBe("true");
    expect(paletteInput().getAttribute("aria-activedescendant")).toBe(wrappedLast?.id);

    const wrappedListbox = document.querySelector<HTMLElement>('[role="listbox"]')!;
    wrappedListbox.scrollTop = 0;
    wrappedListbox.dispatchEvent(new Event("scroll"));
    await flushPalette();

    expect(options().some((el) => el.textContent?.includes("file-000.md"))).toBe(true);
    expect(paletteInput().getAttribute("aria-activedescendant")).toBeNull();
  });
});
