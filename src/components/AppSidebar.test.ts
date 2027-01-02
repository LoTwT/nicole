import { h } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../services/backend", () => ({
  listDirectory: vi.fn().mockResolvedValue({ path: ".", entries: [] }),
  createFile: vi.fn(),
  createFolder: vi.fn(),
  renameEntry: vi.fn(),
  trashEntry: vi.fn(),
  openWithDefaultApp: vi.fn(),
  revealEntry: vi.fn(),
  popupNativeMenu: vi.fn(),
}));
vi.mock("../services/clipboard", () => ({ copyText: vi.fn() }));

import { copyText } from "../services/clipboard";
import { createFile, createFolder, listDirectory, popupNativeMenu } from "../services/backend";
import AppSidebar, { DEFAULT_SIDEBAR_WIDTH } from "./AppSidebar.vue";
import { mountComponent, pressKey, setInputValue, settle } from "./test-helpers";

let host: HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listDirectory).mockResolvedValue({ path: ".", entries: [] });
  vi.mocked(copyText).mockResolvedValue(true);
});

function mount(
  width = DEFAULT_SIDEBAR_WIDTH,
  platform: "macos" | "windows" | "linux" = "macos",
  initialExpanded: string[] = [],
) {
  const changes: number[] = [];
  const commits: number[] = [];
  let resets = 0;
  let themes = 0;
  let openFolders = 0;
  let searchAll = 0;
  const runCommands: string[] = [];
  const expandedChanges: string[][] = [];
  ({ host } = mountComponent(() =>
    h(AppSidebar, {
      width,
      mode: "pinned",
      platform,
      rootName: "notes",
      rootPath: "/tmp/notes",
      generation: 1,
      selectedPath: null,
      initialExpanded,
      isDark: false,
      showAllFiles: true,
      hideMarkdownExtension: false,
      onWidthChange: (value: number) => changes.push(value),
      onWidthCommit: (value: number) => commits.push(value),
      onResetWidth: () => {
        resets += 1;
      },
      onToggleTheme: () => {
        themes += 1;
      },
      onOpenFolder: () => {
        openFolders += 1;
      },
      onSearchAll: () => {
        searchAll += 1;
      },
      onRunCommand: (id: string) => runCommands.push(id),
      onExpandedChange: (folders: string[]) => expandedChanges.push(folders),
    }),
  ));
  return {
    changes,
    commits,
    resets: () => resets,
    themes: () => themes,
    openFolders: () => openFolders,
    searchAll: () => searchAll,
    runCommands,
    expandedChanges,
  };
}

describe("AppSidebar", () => {
  it("drags the edge within 200-400 px and reports the committed width", async () => {
    expect(DEFAULT_SIDEBAR_WIDTH).toBe(240);
    const log = mount();
    await settle(6);
    const handle = host.querySelector<HTMLElement>('[role="separator"]')!;
    handle.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, clientX: DEFAULT_SIDEBAR_WIDTH, button: 0 }),
    );
    window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 320 }));
    window.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 620 }));
    window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    expect(log.changes.at(-1)).toBe(400);
    expect(log.commits.at(-1)).toBe(400);
  });

  it("resets the width on double click and with the keyboard", async () => {
    const log = mount(300);
    await settle(6);
    const handle = host.querySelector<HTMLElement>('[role="separator"]')!;
    handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(log.resets()).toBe(1);

    pressKey(handle, "ArrowLeft");
    expect(log.changes.at(-1)).toBe(290);
    expect(log.commits.at(-1)).toBe(290);
  });

  it("names icon-only controls", async () => {
    const log = mount();
    await settle(6);
    expect(host.querySelector('button[aria-label^="隐藏侧栏"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label^="设置"]')).not.toBeNull();
    const search = host.querySelector<HTMLButtonElement>(
      'button[aria-label^="搜索工作区"]',
    );
    expect(search).not.toBeNull();
    expect(search!.querySelectorAll("kbd")).toHaveLength(0);
    expect(search!.textContent?.replace(/\s+/g, "")).toBe("搜索工作区");
    expect(search!.getAttribute("title")).toContain("⇧⌘F");
    expect(search!.getAttribute("aria-label")).toContain("⇧⌘F");
    expect(search!.disabled).toBe(false);
    expect(search!.className).not.toContain("disabled:opacity-50");
    search!.click();
    expect(log.searchAll()).toBe(1);

    const settings = host.querySelector<HTMLButtonElement>('button[aria-label^="设置"]')!;
    expect(settings.disabled).toBe(false);
    expect(settings.className).not.toContain("disabled:opacity-50");
    expect(settings.getAttribute("title")).toContain("⌘,");
    settings.click();
    expect(log.runCommands.at(-1)).toBe("app.settings");
    expect(host.querySelector('button[aria-label="切换到暗色主题"]')).not.toBeNull();
  });

  it("keeps the platform shortcut only in the search tooltip", async () => {
    mount(DEFAULT_SIDEBAR_WIDTH, "windows");
    await settle(6);
    const search = host.querySelector<HTMLButtonElement>(
      'button[aria-label^="搜索工作区"]',
    )!;
    expect(search.querySelectorAll("kbd")).toHaveLength(0);
    expect(search.textContent?.replace(/\s+/g, "")).toBe("搜索工作区");
    expect(search.getAttribute("title")).toContain("Ctrl+Shift+F");
    expect(search.getAttribute("aria-label")).toContain("Ctrl+Shift+F");
  });

  it("switches folders from an icon-only footer button", async () => {
    const log = mount();
    await settle(6);
    const button = host.querySelector<HTMLButtonElement>(
      'button[aria-label="切换文件夹 ⌘O"]',
    );
    expect(button).not.toBeNull();
    expect(button?.textContent?.trim()).toBe("");
    expect(button?.querySelector('svg[viewBox="0 0 24 24"]')).not.toBeNull();
    button!.click();
    expect(log.openFolders()).toBe(1);
  });

  it("toggles the theme from the sidebar footer", async () => {
    const log = mount();
    await settle(6);
    const footer = host
      .querySelector('[data-settings-button="sidebar"]')!
      .closest(".border-t")!;
    const footerLabels = [...footer.querySelectorAll("button")].map((button) =>
      button.getAttribute("aria-label"),
    );
    expect(footerLabels).toEqual(["设置 ⌘,", "切换到暗色主题", "切换文件夹 ⌘O"]);
    host
      .querySelector<HTMLButtonElement>('button[aria-label="切换到暗色主题"]')!
      .click();
    expect(log.themes()).toBe(1);
  });
});

describe("workspace tool row", () => {
  it("shows the workspace name and four labelled icon buttons", async () => {
    mount();
    await settle(6);
    const tools = host.querySelector('[role="group"][aria-label="工作区操作"]')!;
    expect(tools.textContent).toContain("notes");
    const labels = [...tools.querySelectorAll("button")].map((button) =>
      button.getAttribute("aria-label"),
    );
    expect(labels).toEqual([
      "新建文件 ⌘N",
      "新建文件夹 ⇧⌘N",
      "全部折叠",
      "更多",
    ]);
  });

  it("does not steal focus when an empty root creation blurs", async () => {
    mount();
    await settle(6);
    host.querySelector<HTMLButtonElement>('button[aria-label="新建文件 ⌘N"]')!.click();
    await settle(6);
    const input = host.querySelector<HTMLInputElement>('input[aria-label="新建文件"]')!;
    setInputValue(input, "");
    const outside = document.body.appendChild(document.createElement("button"));
    outside.focus();
    await settle(6);
    expect(document.activeElement).toBe(outside);
    expect(input.isConnected).toBe(false);
  });

  it("starts inline creation at the workspace root", async () => {
    mount();
    await settle(6);
    host.querySelector<HTMLButtonElement>('button[aria-label="新建文件 ⌘N"]')!.click();
    await settle(6);
    expect(host.querySelector('input[aria-label="新建文件"]')).not.toBeNull();

    host
      .querySelector<HTMLButtonElement>('button[aria-label="新建文件夹 ⇧⌘N"]')!
      .click();
    await settle(6);
    expect(host.querySelector('input[aria-label="新建文件夹"]')).not.toBeNull();
  });

  it("runs commands from the more menu", async () => {
    vi.mocked(popupNativeMenu).mockResolvedValue("app.close-workspace");
    const log = mount();
    await settle(6);
    host.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!.click();
    await settle(6);
    expect(popupNativeMenu).toHaveBeenCalledOnce();
    const request = vi.mocked(popupNativeMenu).mock.calls[0]![0];
    expect(request.items.map((item) => item.label)).toEqual([
      "在 Finder 中显示",
      "复制路径",
      "",
      "关闭工作区",
    ]);
    expect(log.runCommands).toContain("app.close-workspace");
  });

  it("copies the workspace root from the more menu", async () => {
    vi.mocked(popupNativeMenu).mockResolvedValue("copy-workspace-path");
    const log = mount();
    await settle(6);
    host.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!.click();
    await settle(6);
    expect(vi.mocked(copyText)).toHaveBeenCalledWith("/tmp/notes");
    expect(log.runCommands).toEqual([]);
  });

  it("returns focus to the new-file button when inline creation is cancelled", async () => {
    mount();
    await settle(6);
    const trigger = host.querySelector<HTMLButtonElement>(
      'button[aria-label="新建文件 ⌘N"]',
    )!;
    trigger.click();
    await settle(6);
    pressKey(
      host.querySelector<HTMLInputElement>('input[aria-label="新建文件"]')!,
      "Escape",
    );
    await settle(6);
    expect(document.activeElement).toBe(trigger);
  });
  it("targets the selected folder for toolbar file and folder creation and returns to root after blank click or collapse all", async () => {
    const listing: Record<string, { name: string; path: string; isDir: boolean; isMarkdown: boolean; size: number }[]> = {
      ".": [{ name: "notes", path: "notes", isDir: true, isMarkdown: false, size: 0 }],
      notes: [],
      "notes/2026": [],
    };
    vi.mocked(listDirectory).mockImplementation(async (path: string) => ({
      path,
      entries: listing[path] ?? [],
    }));
    vi.mocked(createFolder).mockImplementation(async (dir: string, name: string) => {
      const created = dir === "." ? name : `${dir}/${name}`;
      listing[dir] = [...(listing[dir] ?? []), { name, path: created, isDir: true, isMarkdown: false, size: 0 }];
      listing[created] = [];
      return created;
    });
    vi.mocked(createFile).mockImplementation(async (dir: string, name: string) => {
      const fileName = name.endsWith(".md") ? name : `${name}.md`;
      const created = dir === "." ? fileName : `${dir}/${fileName}`;
      listing[dir] = [...(listing[dir] ?? []), { name: fileName, path: created, isDir: false, isMarkdown: true, size: 0 }];
      return created;
    });

    mount();
    await settle(6);

    const folderRow = host.querySelector<HTMLElement>('[data-tree-path="notes"]')!;
    folderRow.click();
    await settle(6);
    expect(folderRow.getAttribute("aria-selected")).toBe("true");

    host.querySelector<HTMLButtonElement>('button[aria-label="新建文件夹 ⇧⌘N"]')!.click();
    await settle(6);
    const folderInput = host.querySelector<HTMLInputElement>('input[aria-label="新建文件夹"]')!;
    setInputValue(folderInput, "2026");
    pressKey(folderInput, "Enter");
    await settle(8);
    expect(createFolder).toHaveBeenCalledWith("notes", "2026", 1);
    expect(host.querySelector('[data-tree-path="notes/2026"]')?.getAttribute("aria-selected")).toBe("true");

    host.querySelector<HTMLButtonElement>('button[aria-label="新建文件 ⌘N"]')!.click();
    await settle(6);
    const fileInput = host.querySelector<HTMLInputElement>('input[aria-label="新建文件"]')!;
    setInputValue(fileInput, "draft");
    pressKey(fileInput, "Enter");
    await settle(8);
    expect(createFile).toHaveBeenCalledWith("notes/2026", "draft", 1);

    host.querySelector<HTMLButtonElement>('button[aria-label="全部折叠"]')!.click();
    await settle(6);
    expect(host.querySelector('[aria-selected="true"]')).toBeNull();

    host.querySelector<HTMLButtonElement>('button[aria-label="新建文件 ⌘N"]')!.click();
    await settle(6);
    const rootFileInput = host.querySelector<HTMLInputElement>('input[aria-label="新建文件"]')!;
    setInputValue(rootFileInput, "root-note");
    pressKey(rootFileInput, "Enter");
    await settle(8);
    expect(createFile).toHaveBeenLastCalledWith(".", "root-note", 1);
  });
});

describe("collapse all", () => {
  it("collapses every folder and saves the empty expansion", async () => {
    vi.mocked(listDirectory).mockImplementation(async (path: string) => {
      if (path === ".") {
        return {
          path: ".",
          entries: [
            { name: "notes", path: "notes", isDir: true, isMarkdown: false, size: 0 },
          ],
        };
      }
      if (path === "notes") {
        return {
          path: "notes",
          entries: [
            {
              name: "a.md",
              path: "notes/a.md",
              isDir: false,
              isMarkdown: true,
              size: 10,
            },
          ],
        };
      }
      return { path, entries: [] };
    });
    const log = mount(DEFAULT_SIDEBAR_WIDTH, "macos", ["notes"]);
    await settle(6);
    const folder = host.querySelector<HTMLElement>('[data-tree-path="notes"]')!;
    expect(folder.getAttribute("aria-expanded")).toBe("true");

    host.querySelector<HTMLButtonElement>('button[aria-label="全部折叠"]')!.click();
    await settle(6);
    expect(folder.getAttribute("aria-expanded")).toBe("false");
    expect(log.expandedChanges.at(-1)).toEqual([]);
  });

  it("exposes resizer active state and locks root resize cursor until pointerup or pointercancel", async () => {
    mount();
    await settle(6);
    const handle = host.querySelector<HTMLElement>('[role="separator"]')!;
    expect(handle.dataset.resizing).toBeUndefined();
    expect(document.documentElement.hasAttribute("data-sidebar-resizing")).toBe(false);

    handle.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, clientX: DEFAULT_SIDEBAR_WIDTH, button: 0 }),
    );
    await settle(6);
    expect(handle.dataset.resizing).toBe("true");
    expect(document.documentElement.hasAttribute("data-sidebar-resizing")).toBe(true);

    window.dispatchEvent(new Event("pointercancel"));
    await settle(6);
    expect(handle.dataset.resizing).toBeUndefined();
    expect(document.documentElement.hasAttribute("data-sidebar-resizing")).toBe(false);
  });
});
