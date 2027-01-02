import { h, reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listDirectory: vi.fn(),
  createFile: vi.fn(),
  createFolder: vi.fn(),
  renameEntry: vi.fn(),
  trashEntry: vi.fn(),
  openWithDefaultApp: vi.fn(),
  revealEntry: vi.fn(),
  popupNativeMenu: vi.fn(),
  copyText: vi.fn(),
}));

vi.mock("../services/backend", () => ({
  listDirectory: mocks.listDirectory,
  createFile: mocks.createFile,
  createFolder: mocks.createFolder,
  renameEntry: mocks.renameEntry,
  trashEntry: mocks.trashEntry,
  openWithDefaultApp: mocks.openWithDefaultApp,
  revealEntry: mocks.revealEntry,
  popupNativeMenu: mocks.popupNativeMenu,
}));
vi.mock("../services/clipboard", () => ({
  copyText: mocks.copyText,
}));

import FileTree from "./FileTree.vue";
import { RenameCanceledError } from "../app/link-references";
import {
  dispatchComposition,
  dispatchContextMenu,
  findButton,
  mountComponent,
  pressKey,
  setInputValue,
  settle,
} from "./test-helpers";

function entry(
  path: string,
  options: { isDir?: boolean; isMarkdown?: boolean; size?: number } = {},
) {
  const name = path.includes("/") ? path.slice(path.lastIndexOf("/") + 1) : path;
  const isDir = options.isDir ?? false;
  return {
    name,
    path,
    isDir,
    isMarkdown: options.isMarkdown ?? (!isDir && name.endsWith(".md")),
    size: options.size ?? (isDir ? 0 : 10),
  };
}

const rootEntries = [entry("a.md"), entry("notes", { isDir: true })];
const noteEntries = [entry("notes/b.md", { size: 20 })];

let host: HTMLElement;
let treeApi: InstanceType<typeof FileTree> | null = null;
let mountedProps: {
  rootPath: string;
  generation: number;
  showAllFiles: boolean;
  hideMarkdownExtension: boolean;
} | null = null;
let events: {
  select: ReturnType<typeof vi.fn>;
  open: ReturnType<typeof vi.fn>;
  created: ReturnType<typeof vi.fn>;
  renaming: ReturnType<typeof vi.fn>;
  renameFailed: ReturnType<typeof vi.fn>;
  renamed: ReturnType<typeof vi.fn>;
  trash: ReturnType<typeof vi.fn>;
  expanded: ReturnType<typeof vi.fn>;
  runCommand: ReturnType<typeof vi.fn>;
  status: ReturnType<typeof vi.fn>;
};

const flushTree = () => settle(12);

function mountTree(
  initialExpanded: string[] = [],
  platform: "macos" | "windows" | "linux" = "macos",
  selectedPath: string | null = null,
  renameWithReferences?: (path: string, name: string, isDir: boolean) => Promise<string>,
) {
  const props = reactive({
    rootPath: "/tmp/notes",
    generation: 3,
    selectedPath,
    platform,
    initialExpanded,
    showAllFiles: true,
    hideMarkdownExtension: false,
    renameWithReferences,
  });
  mountedProps = props;
  treeApi = null;
  events = {
    select: vi.fn(),
    open: vi.fn(),
    created: vi.fn(),
    renaming: vi.fn(),
    renameFailed: vi.fn(),
    renamed: vi.fn(),
    trash: vi.fn(),
    expanded: vi.fn(),
    runCommand: vi.fn(),
    status: vi.fn(),
  };
  ({ host } = mountComponent(() =>
    h(FileTree, {
      ...props,
      ref: (value: unknown) => {
        treeApi = value as InstanceType<typeof FileTree> | null;
      },
      onSelectEntry: events.select,
      onOpenEntry: events.open,
      onEntryCreated: events.created,
      onEntryRenaming: events.renaming,
      onEntryRenameFailed: events.renameFailed,
      onEntryRenamed: events.renamed,
      onTrashRequest: events.trash,
      onExpandedChange: events.expanded,
      onRunCommand: events.runCommand,
      onStatus: (message: string) => {
        (events.status as unknown as (value: string) => void)(message);
      },
    }),
  ));
}

function row(name: string): HTMLElement {
  const found = [...host.querySelectorAll<HTMLElement>("[data-tree-path]")].find(
    (item) => item.textContent?.includes(name),
  );
  if (!found) throw new Error(`row ${name} not found`);
  return found;
}

function inlineInput(label = "重命名"): HTMLInputElement {
  const found = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!found) throw new Error(`input ${label} not found`);
  return found;
}

async function submitInlineName(value: string, label = "重命名") {
  const input = inlineInput(label);
  setInputValue(input, value);
  pressKey(input, "Enter");
  await flushTree();
  return input;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listDirectory.mockImplementation(async (path: string) => {
    if (path === ".") return { path: ".", entries: rootEntries };
    if (path === "notes") return { path: "notes", entries: noteEntries };
    return { path, entries: [] };
  });
  mocks.createFile.mockResolvedValue("new.md");
  mocks.createFolder.mockResolvedValue("folder");
  mocks.renameEntry.mockImplementation(async (path: string, name: string) => {
    const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    return parent ? `${parent}/${name}` : name;
  });
  mocks.trashEntry.mockResolvedValue(undefined);
  mocks.openWithDefaultApp.mockResolvedValue(undefined);
  mocks.revealEntry.mockResolvedValue(undefined);
  mocks.popupNativeMenu.mockResolvedValue("");
  mocks.copyText.mockResolvedValue(true);
});

describe("FileTree", () => {
  it("loads the first level and opens Markdown entries", async () => {
    mountTree();
    await flushTree();
    expect(host.querySelector('[role="tree"]')).not.toBeNull();
    expect(host.textContent).toContain("a.md");
    expect(host.textContent).toContain("notes");
    expect(mocks.listDirectory).toHaveBeenCalledWith(".");

    row("a.md").click();
    expect(events.open).toHaveBeenCalledWith(
      expect.objectContaining({ path: "a.md", isMarkdown: true }),
    );
  });

  it("uses the shared selected-row color and the file-tree hover color", async () => {
    mountTree([], "macos", "a.md");
    await flushTree();
    expect(row("a.md").className).toContain("bg-[var(--nicole-selected-row)]");
    expect(row("a.md").className).not.toContain(
      "hover:bg-[var(--nicole-file-tree-hover)]",
    );
    expect(row("notes").className).toContain("hover:bg-[var(--nicole-file-tree-hover)]");
    expect(row("notes").className).not.toContain("hover:bg-[var(--surface-subtle)]");
  });

  it("reads a folder on first expansion and remembers it", async () => {
    mountTree();
    await flushTree();
    row("notes").click();
    await flushTree();
    expect(mocks.listDirectory).toHaveBeenCalledWith("notes");
    expect(host.textContent).toContain("b.md");
    expect(events.expanded).toHaveBeenCalledWith(["notes"]);
  });

  it("restores stored expansion lazily", async () => {
    mountTree(["notes"]);
    await flushTree();
    expect(mocks.listDirectory).toHaveBeenCalledWith("notes");
    expect(host.textContent).toContain("b.md");
  });

  it("expands an empty folder without a placeholder and still starts new files", async () => {
    const emptyFolder = entry("empty", { isDir: true });
    mocks.listDirectory.mockImplementation(async (path: string) => ({
      path,
      entries: path === "." ? [emptyFolder] : [],
    }));
    mountTree();
    await flushTree();

    row("empty").click();
    await flushTree();
    expect(mocks.listDirectory).toHaveBeenCalledWith("empty");
    expect(row("empty").getAttribute("aria-expanded")).toBe("true");
    expect(host.textContent).not.toContain("空文件夹");

    await treeApi!.startCreate("create-file", "empty");
    await flushTree();
    expect(host.querySelector<HTMLInputElement>('input[aria-label="新建文件"]')).not.toBeNull();
  });

  it("uses the native menu for a file and starts an inline rename", async () => {
    mocks.popupNativeMenu.mockResolvedValue("rename");
    mountTree();
    await flushTree();
    dispatchContextMenu(row("a.md"), 20, 30);
    await flushTree();
    expect(mocks.popupNativeMenu).toHaveBeenCalledWith(
      expect.objectContaining({
        x: 20,
        y: 30,
        items: expect.arrayContaining([
          expect.objectContaining({ id: "rename" }),
          expect.objectContaining({ id: "copy-path" }),
        ]),
      }),
    );
    const input = host.querySelector<HTMLInputElement>('input[aria-label="重命名"]');
    expect(input).not.toBeNull();
    expect(input?.value).toBe("a.md");
    expect(input?.selectionStart).toBe(0);
    expect(input?.selectionEnd).toBe(1);

    await submitInlineName("renamed.md");
    expect(mocks.renameEntry).toHaveBeenCalledWith("a.md", "renamed.md", 3);
    expect(events.renamed).toHaveBeenCalledWith("a.md", "renamed.md", false);
  });

  it("announces an expected rename before the backend resolves", async () => {
    mocks.popupNativeMenu.mockResolvedValue("rename");
    let finish!: (value: string) => void;
    mocks.renameEntry.mockReturnValue(
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
    );
    mountTree();
    await flushTree();
    dispatchContextMenu(row("a.md"));
    await flushTree();
    await submitInlineName("renamed.md");

    expect(events.renaming).toHaveBeenCalledWith("a.md", "renamed.md", false);
    expect(events.renamed).not.toHaveBeenCalled();
    finish("renamed.md");
    await flushTree();
    expect(events.renamed).toHaveBeenCalledWith("a.md", "renamed.md", false);
  });

  it("reports a failed rename so the expected path is discarded", async () => {
    mocks.popupNativeMenu.mockResolvedValue("rename");
    mocks.renameEntry.mockRejectedValue(new Error("exists"));
    mountTree();
    await flushTree();
    dispatchContextMenu(row("a.md"));
    await flushTree();
    await submitInlineName("renamed.md");

    expect(events.renaming).toHaveBeenCalledWith("a.md", "renamed.md", false);
    expect(events.renameFailed).toHaveBeenCalledWith("a.md");
    expect(events.renamed).not.toHaveBeenCalled();
  });

  it("creates a file from the blank-area menu", async () => {
    mocks.popupNativeMenu.mockResolvedValue("new-file");
    mountTree();
    await flushTree();
    dispatchContextMenu(host.querySelector('[role="tree"]')!);
    await flushTree();
    expect(inlineInput("新建文件").value).toBe("未命名.md");
    await submitInlineName("post", "新建文件");
    expect(mocks.createFile).toHaveBeenCalledWith(".", "post", 3);
    expect(events.created).toHaveBeenCalledWith("new.md", false);
  });

  it("asks the app to confirm folder deletion and copies paths", async () => {
    mocks.popupNativeMenu.mockResolvedValueOnce("trash");
    mountTree();
    await flushTree();
    dispatchContextMenu(row("notes"));
    await flushTree();
    expect(events.trash).toHaveBeenCalledWith(
      expect.objectContaining({ path: "notes", isDir: true }),
    );

    mocks.popupNativeMenu.mockResolvedValueOnce("copy-path");
    dispatchContextMenu(row("a.md"));
    await flushTree();
    expect(mocks.copyText).toHaveBeenCalledWith("/tmp/notes/a.md");
  });

  it("moves focus with arrow keys and expands with Right", async () => {
    mountTree();
    await flushTree();
    const folder = row("notes");
    folder.focus();
    pressKey(folder, "ArrowDown");
    await flushTree();
    expect(document.activeElement?.textContent).toContain("a.md");

    row("notes").focus();
    pressKey(row("notes"), "ArrowRight");
    await flushTree();
    expect(mocks.listDirectory).toHaveBeenCalledWith("notes");
  });

  it("keeps focus on a first-level item when pressing ArrowLeft", async () => {
    mountTree();
    await flushTree();
    const first = row("a.md");
    first.focus();
    pressKey(first, "ArrowLeft");
    await flushTree();
    expect(document.activeElement).toBe(first);
    expect(first.tabIndex).toBe(0);
  });

  it.each([
    {
      label: "next sibling after removing the focused item",
      expanded: [] as string[],
      focusRow: "a.md",
      removePath: "a.md",
      expectedFocus: "notes",
    },
    {
      label: "previous sibling when no next sibling remains",
      expanded: [] as string[],
      focusRow: "notes",
      removePath: "notes",
      expectedFocus: "a.md",
    },
    {
      label: "parent when no sibling remains",
      expanded: ["notes"],
      focusRow: "b.md",
      removePath: "notes/b.md",
      expectedFocus: "notes",
    },
  ])(
    "moves focus to the $label",
    async ({ expanded, focusRow, removePath, expectedFocus }) => {
      mountTree(expanded);
      await flushTree();
      row(focusRow).focus();
      await treeApi!.removePath(removePath);
      await flushTree();
      expect(document.activeElement).toBe(row(expectedFocus));
    },
  );

  it("falls back to the first visible item when focusedPath is hidden", async () => {
    mountTree([], "macos", "missing.md");
    await flushTree();
    const stops = host.querySelectorAll<HTMLElement>('[role="treeitem"][tabindex="0"]');
    expect(stops).toHaveLength(1);
    expect(stops[0]).toBe(row("notes"));
  });

  it("focuses the first item after collapsing all while the tree has focus", async () => {
    mountTree(["notes"]);
    await flushTree();
    row("b.md").focus();
    await treeApi!.collapseAll();
    await flushTree();
    expect(document.activeElement).toBe(row("notes"));
    expect(host.querySelectorAll('[role="treeitem"][tabindex="0"]')).toHaveLength(1);
  });

  it("returns focus to the tree item when creation started from a menu is cancelled", async () => {
    mocks.popupNativeMenu.mockResolvedValue("new-file");
    mountTree();
    await flushTree();
    const source = row("a.md");
    source.focus();
    dispatchContextMenu(source);
    await flushTree();
    pressKey(inlineInput("新建文件"), "Escape");
    await flushTree();
    expect(document.activeElement).toBe(row("a.md"));
  });

  it("falls back to a visible selected item when focusedPath is hidden", async () => {
    mountTree([], "macos", "notes");
    await flushTree();
    await treeApi!.reveal("missing");
    await flushTree();
    const stops = host.querySelectorAll<HTMLElement>('[role="treeitem"][tabindex="0"]');
    expect(stops).toHaveLength(1);
    expect(stops[0]).toBe(row("notes"));
  });

  it("focuses the empty-folder action after removing the last tree item", async () => {
    mocks.listDirectory.mockImplementation(async (path: string) => ({
      path,
      entries: path === "." ? [rootEntries[0]!] : [],
    }));
    mountTree();
    await flushTree();
    row("a.md").focus();
    await treeApi!.removePath("a.md");
    await flushTree();
    expect(document.activeElement).toBe(findButton(host, "新建文件"));
  });

  it("does not move focus when an empty inline name is submitted by blur", async () => {
    mocks.popupNativeMenu.mockResolvedValue("new-file");
    mountTree();
    await flushTree();
    row("a.md").focus();
    dispatchContextMenu(row("a.md"));
    await flushTree();
    const input = inlineInput("新建文件");
    setInputValue(input, "");
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    await flushTree();
    expect(document.activeElement).toBe(outside);
    expect(input.isConnected).toBe(false);
  });

  it("dispatches macOS file-tree shortcuts from the registry", async () => {
    mountTree();
    await flushTree();

    row("a.md").focus();
    pressKey(row("a.md"), "ArrowDown", { metaKey: true });
    expect(events.open).toHaveBeenCalledWith(expect.objectContaining({ path: "a.md" }));

    row("a.md").focus();
    pressKey(row("a.md"), "Backspace", { metaKey: true });
    expect(events.trash).toHaveBeenCalledWith(expect.objectContaining({ path: "a.md" }));

    row("a.md").focus();
    pressKey(row("a.md"), "Enter");
    await flushTree();
    expect(host.querySelector<HTMLInputElement>('input[aria-label="重命名"]')).not.toBeNull();
  });

  it("selects folders on click, arrow keys, and context menu, and clears selection on blank-area click excluding scrollbar and inline input", async () => {
    mountTree([], "macos", "a.md");
    await flushTree();
    expect(row("a.md").getAttribute("aria-selected")).toBe("true");
    expect(row("notes").getAttribute("aria-selected")).toBe("false");

    row("notes").click();
    await flushTree();
    expect(row("notes").getAttribute("aria-selected")).toBe("true");
    expect(row("notes").className).toContain("bg-[var(--nicole-selected-row)]");
    expect(row("a.md").getAttribute("aria-selected")).toBe("false");
    expect(events.select).toHaveBeenLastCalledWith({ path: "notes", isDir: true });

    row("notes").click();
    await flushTree();
    expect(row("notes").getAttribute("aria-expanded")).toBe("false");
    expect(row("notes").getAttribute("aria-selected")).toBe("true");

    pressKey(row("notes"), "ArrowDown");
    await flushTree();
    expect(row("a.md").getAttribute("aria-selected")).toBe("true");
    expect(events.select).toHaveBeenLastCalledWith({ path: "a.md", isDir: false });

    dispatchContextMenu(row("notes"), 10, 10);
    await flushTree();
    expect(row("notes").getAttribute("aria-selected")).toBe("true");

    const treeEl = host.querySelector<HTMLElement>('[role="tree"]')!;
    Object.defineProperty(treeEl, "clientWidth", { configurable: true, value: 200 });
    Object.defineProperty(treeEl, "clientHeight", { configurable: true, value: 300 });
    vi.spyOn(treeEl, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, right: 212, bottom: 300, width: 212, height: 300, x: 0, y: 0, toJSON: () => ({}),
    });
    treeEl.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 206, clientY: 80 }));
    await flushTree();
    expect(row("notes").getAttribute("aria-selected")).toBe("true");

    treeEl.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 80, clientY: 260 }));
    await flushTree();
    expect(row("notes").getAttribute("aria-selected")).toBe("false");
    expect(row("a.md").getAttribute("aria-selected")).toBe("false");
    expect(events.select).toHaveBeenLastCalledWith(null);

    await treeApi!.startCreate("create-file", ".");
    await flushTree();
    mocks.popupNativeMenu.mockClear();
    const input = inlineInput("新建文件");
    const inputMenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 20 });
    input.dispatchEvent(inputMenu);
    await flushTree();
    expect(inputMenu.defaultPrevented).toBe(false);
    expect(mocks.popupNativeMenu).not.toHaveBeenCalled();
  });

  it("expands multi-level collapsed ancestors on startCreate and isolates stale blur when switching create directories", async () => {
    mocks.listDirectory.mockImplementation(async (path: string) => {
      if (path === ".") return { path: ".", entries: [entry("notes", { isDir: true }), entry("a.md")] };
      if (path === "notes") return { path: "notes", entries: [entry("notes/sub", { isDir: true })] };
      if (path === "notes/sub") return { path: "notes/sub", entries: [entry("notes/sub/leaf.md")] };
      return { path, entries: [] };
    });
    mountTree();
    await flushTree();

    await treeApi!.startCreate("create-folder", "notes/sub");
    await flushTree();
    expect(row("notes").getAttribute("aria-expanded")).toBe("true");
    expect(row("sub").getAttribute("aria-expanded")).toBe("true");
    expect(inlineInput("新建文件夹").value).toBe("未命名文件夹");

    await treeApi!.startCreate("create-file", ".");
    await flushTree();
    expect(mocks.createFolder).not.toHaveBeenCalled();
    expect(mocks.createFile).not.toHaveBeenCalled();
    expect(inlineInput("新建文件").value).toBe("未命名.md");
  });

  it("expands a newly created folder without double-reading its parent, returns focus to the empty-root button on Esc, and preserves root file selection on collapseAll", async () => {
    const emptyListing: Record<string, ReturnType<typeof entry>[]> = { ".": [] };
    mocks.listDirectory.mockImplementation(async (path: string) => ({
      path,
      entries: emptyListing[path] ?? [],
    }));
    mountTree();
    await flushTree();

    const emptyNewBtn = findButton(host, "新建文件");
    emptyNewBtn.click();
    await flushTree();
    pressKey(inlineInput("新建文件"), "Escape");
    await flushTree();
    expect(document.activeElement).toBe(emptyNewBtn);

    const listing: Record<string, ReturnType<typeof entry>[]> = {
      ".": [entry("notes", { isDir: true }), entry("a.md")],
      notes: [],
      "notes/2026": [],
    };
    mocks.listDirectory.mockImplementation(async (path: string) => ({
      path,
      entries: listing[path] ?? [],
    }));
    mocks.createFolder.mockImplementation(async (dir: string, name: string) => {
      const created = dir === "." ? name : `${dir}/${name}`;
      listing[dir] = [...(listing[dir] ?? []), entry(created, { isDir: true })];
      listing[created] = [];
      return created;
    });
    mountedProps!.generation = 5;
    await flushTree();

    await treeApi!.startCreate("create-folder", "notes");
    await flushTree();
    mocks.listDirectory.mockClear();
    await submitInlineName("2026", "新建文件夹");
    expect(
      mocks.listDirectory.mock.calls.filter(([p]) => p === "notes"),
    ).toHaveLength(1);
    expect(row("2026").getAttribute("aria-expanded")).toBe("true");
    expect(row("2026").getAttribute("aria-selected")).toBe("true");
    expect(events.expanded).toHaveBeenLastCalledWith(["notes", "notes/2026"]);

    row("a.md").click();
    await flushTree();
    expect(row("a.md").getAttribute("aria-selected")).toBe("true");
    await treeApi!.collapseAll();
    await flushTree();
    expect(row("notes").getAttribute("aria-expanded")).toBe("false");
    expect(row("a.md").getAttribute("aria-selected")).toBe("true");
  });

  it("clears non-markdown selection when showAllFiles turns off and focuses the empty-root button after renaming the sole visible markdown file to a hidden extension", async () => {
    const listing: Record<string, ReturnType<typeof entry>[]> = {
      ".": [entry("a.md"), entry("cover.png", { isMarkdown: false })],
    };
    mocks.listDirectory.mockImplementation(async (path: string) => ({
      path,
      entries: listing[path] ?? [],
    }));
    mocks.renameEntry.mockImplementation(async (source: string, name: string) => {
      listing["."] = (listing["."] ?? []).map((item) =>
        item.path === source ? entry(name, { isMarkdown: name.endsWith(".md") }) : item,
      );
      return name;
    });
    mountTree();
    await flushTree();

    row("cover.png").click();
    await flushTree();
    expect(row("cover.png").getAttribute("aria-selected")).toBe("true");

    mountedProps!.showAllFiles = false;
    await flushTree();
    expect(host.querySelector('[data-tree-path="cover.png"]')).toBeNull();
    expect(events.select).toHaveBeenLastCalledWith(null);
    expect(treeApi!.resolveCreateTargetDir()).toBe(".");

    row("a.md").focus();
    pressKey(row("a.md"), "Enter");
    await flushTree();
    await submitInlineName("a.txt", "重命名");
    const emptyNewBtn = findButton(host, "新建文件");
    expect(document.activeElement).toBe(emptyNewBtn);
  });

  it("gives inline rename and create inputs the normal row's leading slot", async () => {
    mountTree(["notes"]);
    await flushTree();

    const expectLeadingSlot = (container: Element) => {
      const slot = container.firstElementChild;
      expect(slot?.tagName).toBe("SPAN");
      expect(slot?.classList.contains("w-3")).toBe(true);
    };

    expectLeadingSlot(row("a.md"));

    row("a.md").focus();
    pressKey(row("a.md"), "Enter");
    await flushTree();
    const renameRow = host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!;
    expect(renameRow.querySelector("input")).not.toBeNull();
    expectLeadingSlot(renameRow);
    expect(renameRow.classList.contains("gap-1.5")).toBe(true);

    pressKey(renameRow.querySelector<HTMLInputElement>("input")!, "Escape");
    await flushTree();

    await treeApi!.startCreate("create-file", "notes");
    await flushTree();
    const createRow = inlineInput("新建文件").parentElement!;
    expectLeadingSlot(row("b.md"));
    expectLeadingSlot(createRow);
    expect(createRow.classList.contains("gap-1.5")).toBe(true);

    await treeApi!.startCreate("create-file", ".");
    await flushTree();
    const rootCreateRow = inlineInput("新建文件").parentElement!;
    expectLeadingSlot(rootCreateRow);
    expect(rootCreateRow.classList.contains("gap-1.5")).toBe(true);
  });

  it("disables text selection on rows but keeps inline inputs selectable", async () => {
    mountTree();
    await flushTree();
    expect(row("a.md").classList.contains("select-none")).toBe(true);

    row("a.md").focus();
    pressKey(row("a.md"), "Enter");
    await flushTree();
    const input = inlineInput();
    expect(input.classList.contains("select-text")).toBe(true);
    expect(input.classList.contains("select-none")).toBe(false);
    expect(input.parentElement?.classList.contains("select-none")).toBe(false);
  });

  it("uses Enter, F2 and Delete on Windows", async () => {
    mountTree([], "windows");
    await flushTree();

    row("a.md").focus();
    pressKey(row("a.md"), "Enter");
    expect(events.open).toHaveBeenCalledWith(expect.objectContaining({ path: "a.md" }));

    row("a.md").focus();
    pressKey(row("a.md"), "F2");
    await flushTree();
    const input = host.querySelector<HTMLInputElement>('input[aria-label="重命名"]');
    expect(input).not.toBeNull();

    pressKey(input!, "Escape");
    await flushTree();
    row("notes").focus();
    pressKey(row("notes"), "Delete");
    expect(events.trash).toHaveBeenCalledWith(expect.objectContaining({ path: "notes" }));
  });

  it("keeps Delete and arrow keys inside the Windows rename input", async () => {
    mountTree([], "windows");
    await flushTree();
    row("a.md").focus();
    pressKey(row("a.md"), "F2");
    await flushTree();
    const input = inlineInput();
    expect(document.activeElement).toBe(input);

    const remove = pressKey(input, "Delete");
    await flushTree();
    expect(events.trash).not.toHaveBeenCalled();
    expect(remove.defaultPrevented).toBe(false);

    const down = pressKey(input, "ArrowDown");
    await flushTree();
    expect(document.activeElement).toBe(input);
    expect(down.defaultPrevented).toBe(false);
  });

  it("keeps Cmd+Backspace inside the macOS rename input", async () => {
    mountTree();
    await flushTree();
    row("a.md").focus();
    pressKey(row("a.md"), "Enter");
    await flushTree();
    const input = inlineInput();
    expect(document.activeElement).toBe(input);

    const remove = pressKey(input, "Backspace", { metaKey: true });
    await flushTree();
    expect(events.trash).not.toHaveBeenCalled();
    expect(remove.defaultPrevented).toBe(false);
  });

  it("ignores tree navigation during input-method composition", async () => {
    mountTree();
    await flushTree();
    row("notes").focus();
    const event = pressKey(row("notes"), "ArrowDown", { isComposing: true });
    await flushTree();
    expect(document.activeElement?.textContent).toContain("notes");
    expect(event.defaultPrevented).toBe(false);
  });

  it("ignores Enter and Escape during IME composition in inline file and folder naming and resets composition on blur", async () => {
    mountTree();
    await flushTree();

    await treeApi!.startCreate("create-file", ".");
    await flushTree();
    const createInput = inlineInput("新建文件");
    expect(createInput).not.toBeNull();

    dispatchComposition(createInput, "compositionstart");
    setInputValue(createInput, "biji");

    const composingEnter = pressKey(createInput, "Enter", {
      keyCode: 13,
      isComposing: false,
    });
    expect(composingEnter.defaultPrevented).toBe(false);

    const composingEsc = pressKey(createInput, "Escape", {
      keyCode: 27,
      isComposing: false,
    });
    expect(composingEsc.defaultPrevented).toBe(false);
    await flushTree();
    expect(mocks.createFile).not.toHaveBeenCalled();
    expect(createInput.isConnected).toBe(true);

    dispatchComposition(createInput, "compositionend");

    for (const [key, init] of [
      ["Enter", { isComposing: true }],
      ["Escape", { isComposing: true }],
      ["Enter", { keyCode: 229 }],
      ["Escape", { keyCode: 229 }],
    ] as const) {
      const imeKey = pressKey(createInput, key, init);
      expect(imeKey.defaultPrevented).toBe(false);
    }
    await flushTree();
    expect(mocks.createFile).not.toHaveBeenCalled();
    expect(createInput.isConnected).toBe(true);

    setInputValue(createInput, "笔记");
    const confirmEnter = pressKey(createInput, "Enter");
    expect(confirmEnter.defaultPrevented).toBe(true);
    await flushTree();
    expect(mocks.createFile).toHaveBeenCalledWith(".", "笔记", 3);

    mocks.popupNativeMenu.mockResolvedValue("rename");
    dispatchContextMenu(row("a.md"));
    await flushTree();
    const renameInput = inlineInput();
    dispatchComposition(renameInput, "compositionstart");
    setInputValue(renameInput, "草稿.md");
    renameInput.dispatchEvent(new FocusEvent("blur"));
    await flushTree();
    expect(mocks.renameEntry).toHaveBeenCalledWith("a.md", "草稿.md", 3);
  });
});

describe("file display preferences", () => {
  it("filters only files and hides .md labels without changing paths", async () => {
    const withImage = [...rootEntries, entry("cover.png", { size: 4 })];
    mocks.listDirectory.mockImplementation(async (path: string) => {
      if (path === ".") return { path: ".", entries: withImage };
      if (path === "notes") return { path: "notes", entries: noteEntries };
      return { path, entries: [] };
    });
    mountTree();
    await flushTree();
    expect(() => row("cover.png")).not.toThrow();
    expect(() => row("a.md")).not.toThrow();

    mountedProps!.showAllFiles = false;
    await flushTree();
    expect(host.querySelector('[data-tree-path="cover.png"]')).toBeNull();
    expect(host.querySelector('[data-tree-path="a.md"]')).not.toBeNull();
    expect(host.querySelector('[data-tree-path="notes"]')).not.toBeNull();

    mountedProps!.hideMarkdownExtension = true;
    await flushTree();
    const markdown = host.querySelector('[data-tree-path="a.md"]')!;
    expect(markdown.textContent?.trim()).toBe("a");
    expect(markdown.getAttribute("data-tree-path")).toBe("a.md");

    mocks.popupNativeMenu.mockResolvedValue("rename");
    dispatchContextMenu(markdown, 4, 4);
    await flushTree();
    expect(inlineInput().value).toBe("a.md");
  });

  it("uses the image icon in normal and rename states for visible images only", async () => {
    const listing: Record<string, ReturnType<typeof entry>[]> = {
      ".": [
        entry("assets", { isDir: true }),
        entry(".nicole", { isDir: true }),
        entry("node_modules", { isDir: true }),
        entry("manual.pdf"),
      ],
      assets: [entry("assets/cover.png")],
      ".nicole": [entry(".nicole/hidden.png")],
      node_modules: [entry("node_modules/logo.png")],
    };
    mocks.listDirectory.mockImplementation(async (path: string) => ({
      path,
      entries: listing[path] ?? [],
    }));
    mountTree(["assets", ".nicole", "node_modules"]);
    await flushTree();

    const hasImageIcon = (selector: string) =>
      host.querySelector(`${selector} svg circle[cx="9"][cy="9"]`) !== null;

    expect(hasImageIcon('[data-tree-path="assets/cover.png"]')).toBe(true);
    expect(hasImageIcon('[data-tree-path=".nicole/hidden.png"]')).toBe(false);
    expect(hasImageIcon('[data-tree-path="node_modules/logo.png"]')).toBe(false);
    expect(hasImageIcon('[data-tree-path="manual.pdf"]')).toBe(false);

    mocks.popupNativeMenu.mockResolvedValue("rename");
    dispatchContextMenu(host.querySelector('[data-tree-path="assets/cover.png"]')!, 4, 4);
    await flushTree();
    expect(inlineInput().value).toBe("cover.png");
    expect(hasImageIcon('[data-tree-path="assets/cover.png"]')).toBe(true);
  });
});

describe("workspace-level tree actions", () => {
  it("removes the root row and keeps blank-area root actions", async () => {
    mocks.popupNativeMenu.mockResolvedValue("app.close-workspace");
    mountTree();
    await flushTree();
    expect(host.querySelector('[role="group"][aria-label^="根目录"]')).toBeNull();

    dispatchContextMenu(host.querySelector('[role="tree"]')!, 10, 20);
    await flushTree();
    const request = vi.mocked(mocks.popupNativeMenu).mock.calls[0]![0];
    expect(request.items.map((item: { label: string }) => item.label)).toEqual([
      "新建文件",
      "新建文件夹",
      "",
      "在 Finder 中显示",
      "",
      "复制路径",
      "",
      "关闭工作区",
    ]);
    expect(events.runCommand).toHaveBeenCalledWith("app.close-workspace");
  });

  it("exits cleanly and restores tree focus without error status when rename confirmation is canceled", async () => {
    mocks.popupNativeMenu.mockResolvedValue("rename");
    const renameWithRefs = vi.fn().mockRejectedValue(new RenameCanceledError());
    mountTree([], "macos", null, renameWithRefs);
    await flushTree();

    dispatchContextMenu(row("a.md"));
    await flushTree();
    await submitInlineName("renamed.md");

    expect(events.renameFailed).toHaveBeenCalledWith("a.md");
    expect(events.status).not.toHaveBeenCalled();
    expect(host.querySelector('input[aria-label="重命名"]')).toBeNull();
    expect(document.activeElement).toBe(row("a.md"));
  });

  it("discards stale async directory reads, edits, and event refreshes across workspace generation changes and resets active inline edits", async () => {
    let resolveExpand!: (value: { path: string; entries: typeof noteEntries }) => void;
    let rejectRefresh!: (reason: unknown) => void;
    let resolveRename!: (value: string) => void;

    mocks.listDirectory.mockImplementation((path: string) => {
      if (path === ".") {
        const entries =
          mountedProps?.generation === 4
            ? [entry("fresh.md", { size: 12 }), entry("notes", { isDir: true })]
            : rootEntries;
        return Promise.resolve({ path: ".", entries });
      }
      if (path === "notes") {
        return new Promise((resolve) => {
          resolveExpand = resolve;
        });
      }
      if (path === "stale-dir") {
        return new Promise((_resolve, reject) => {
          rejectRefresh = reject;
        });
      }
      return Promise.resolve({ path, entries: [] });
    });
    mocks.renameEntry.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveRename = resolve;
        }),
    );

    mountTree();
    await flushTree();

    row("notes").click();
    await flushTree();

    void treeApi!.refreshFromEvents([
      { op: "create", path: "stale-dir/x.md", isDir: false },
    ]);

    mocks.popupNativeMenu.mockResolvedValue("rename");
    dispatchContextMenu(row("a.md"));
    await flushTree();
    await submitInlineName("old-renamed.md");

    await treeApi!.startCreate("create-file", ".");
    await flushTree();
    expect(host.querySelector('input[aria-label="新建文件"]')).not.toBeNull();

    events.expanded.mockClear();
    events.status.mockClear();
    mountedProps!.rootPath = "/tmp/other";
    mountedProps!.generation = 4;
    await flushTree();

    expect(host.querySelector('input[aria-label="新建文件"]')).toBeNull();
    expect(host.textContent).toContain("fresh.md");
    expect(host.textContent).not.toContain("a.md");

    resolveExpand({ path: "notes", entries: noteEntries });
    rejectRefresh?.(new Error("old workspace gone"));
    resolveRename("old-renamed.md");
    await flushTree();

    expect(host.textContent).toContain("fresh.md");
    expect(host.textContent).not.toContain("b.md");
    expect(host.textContent).not.toContain("old-renamed.md");
    expect(events.renamed).not.toHaveBeenCalled();
    expect(events.status).not.toHaveBeenCalled();
  });
});
