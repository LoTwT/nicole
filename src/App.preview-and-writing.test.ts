import { readFrontmatter } from "./app/frontmatter";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  appSetupState,
  appState,
  button,
  buttons,
  clickEditorAt,
  deferred,
  dialog,
  dialogButton,
  editorView,
  entry,
  findInput,
  folder,
  mocks,
  mountApp,
  openFile,
  openFolder,
  openPath,
  openSettingsFromShortcut,
  paletteOptions,
  pressAppShortcut,
  pressMod,
  replaceEditorText,
  settle,
  setupAppTestHarness,
  setupWorkspace,
  tabNamed,
  type TestOpenedEntry,
  typePalette,
} from "./test-app-harness";

setupAppTestHarness();

describe("non-markdown and file previews", () => {
  it("opens a non-Markdown file as a placeholder with system actions", async () => {
    await mountApp();
    appState.tree = [
      entry("manual.pdf", "assets/manual.pdf", {
        isMarkdown: false,
        size: 2048,
      }),
    ];
    mocks.listDirectory.mockImplementation(async (path: string) => ({
      path,
      entries: path === "." ? [entry("assets", "assets", { isDir: true })] : appState.tree,
    }));
    await openFolder();
    appState.host
      .querySelector<HTMLElement>('[data-tree-path="assets"]')!
      .click();
    await settle();
    appState.host
      .querySelector<HTMLElement>('[data-tree-path="assets/manual.pdf"]')!
      .click();
    await vi.waitFor(() => {
      expect(appState.host.textContent).toContain("无法预览此类型的文件");
    });
    await settle();

    expect(appState.host.textContent).toContain("manual.pdf · 2.0 KB");
    expect(appState.host.querySelector('[role="tab"]')?.textContent).toContain("manual.pdf");
    expect(button("用默认应用打开").className).toContain("button-secondary");
    expect(buttons("显示")[0]!.className).toContain("button-secondary");

    button("用默认应用打开").click();
    await settle();
    expect(mocks.openWithDefaultApp).toHaveBeenCalledWith(
      "assets/manual.pdf",
      1,
    );
    buttons("显示")[0]!.click();
    await settle();
    expect(mocks.revealEntry).toHaveBeenCalledWith("assets/manual.pdf", 1);
  });

  it("previews text and csv files, honors blocked openPolicy, routes workspace links, and promotes .txt renamed to .md", async () => {
    await mountApp();
    let txtContent = "const answer = 42;\n";
    mocks.readFile.mockImplementation(async (path: string) => {
      if (path === "notes/doc.md") {
        return "[代码](../src/app.ts) [表格](../data/stats.csv) [手册](../docs/manual.pdf#page=2) [缺失](../docs/missing.pdf) [隐藏](../.vscode/tasks.json)\n";
      }
      if (path === "notes/draft.md") {
        return "# Upgraded\n";
      }
      return appState.openFileText;
    });
    mocks.listDirectory.mockImplementation(async (path: string) => {
      if (path === ".") {
        return {
          path,
          entries: [
            entry("notes", "notes", { isDir: true }),
            entry("src", "src", { isDir: true }),
            entry("data", "data", { isDir: true }),
            entry("docs", "docs", { isDir: true }),
          ],
        };
      }
      if (path === "notes") {
        return {
          path,
          entries: [
            entry("doc.md", "notes/doc.md"),
            {
              ...entry("draft.txt", "notes/draft.txt", { isMarkdown: false, size: 12 }),
              previewKind: "text",
              openPolicy: "direct",
            },
          ],
        };
      }
      if (path === "src") {
        return {
          path,
          entries: [
            {
              ...entry("app.ts", "src/app.ts", { isMarkdown: false, size: 20 }),
              previewKind: "text",
              openPolicy: "confirm",
            },
            {
              ...entry("cli.js", "src/cli.js", { isMarkdown: false, size: 20 }),
              previewKind: "text",
              openPolicy: "blocked",
            },
          ],
        };
      }
      if (path === "data") {
        return {
          path,
          entries: [
            {
              ...entry("stats.csv", "data/stats.csv", { isMarkdown: false, size: 30 }),
              previewKind: "table",
              openPolicy: "direct",
            },
          ],
        };
      }
      if (path === "docs") {
        return {
          path,
          entries: [
            {
              ...entry("manual.pdf", "docs/manual.pdf", { isMarkdown: false, size: 1024 }),
              previewKind: "none",
              openPolicy: "direct",
            },
          ],
        };
      }
      return { path, entries: [] };
    });
    mocks.readPreviewText.mockImplementation(async (path: string) => {
      if (path === "src/app.ts") {
        return { status: "ok", size: txtContent.length, openPolicy: "confirm", content: txtContent };
      }
      if (path === "src/cli.js") {
        return { status: "ok", size: 16, openPolicy: "blocked", content: "console.log(1);\n" };
      }
      if (path === "data/stats.csv") {
        return { status: "ok", size: 22, openPolicy: "direct", content: "k,v\na,1\n" };
      }
      if (path === "notes/draft.txt") {
        return { status: "ok", size: 12, openPolicy: "direct", content: "draft body\n" };
      }
      return { status: "unsupported", size: 0, openPolicy: "direct", content: "" };
    });

    await openFolder();
    appState.host.querySelector<HTMLElement>('[data-tree-path="src"]')!.click();
    await settle();
    appState.host.querySelector<HTMLElement>('[data-tree-path="src/cli.js"]')!.click();
    await vi.waitFor(() => {
      expect(appState.host.querySelector("[data-text-preview-code]")).not.toBeNull();
    });
    await settle();
    expect(
      appState.host.querySelector("[data-preview-open-default]")?.getAttribute("aria-disabled"),
    ).toBe("true");

    appState.host.querySelector<HTMLElement>('[data-tree-path="notes"]')!.click();
    await settle();
    appState.host.querySelector<HTMLElement>('[data-tree-path="notes/doc.md"]')!.click();
    await settle();

    const clickLink = (text: string) => {
      const pos = editorView().state.doc.toString().indexOf(text);
      expect(pos).toBeGreaterThanOrEqual(0);
      clickEditorAt(pos, { metaKey: true });
    };

    clickLink("表格");
    await vi.waitFor(() => {
      expect(appState.host.querySelector("[data-table-preview-grid]")).not.toBeNull();
    });
    expect(appState.host.textContent).toContain("2 行 × 2 列");

    tabNamed("doc.md")!.click();
    await settle();
    clickLink("手册");
    await vi.waitFor(() => {
      expect(appState.host.querySelector("[data-non-markdown-placeholder]")).not.toBeNull();
    });
    expect(appState.host.textContent).toContain("manual.pdf");

    tabNamed("doc.md")!.click();
    await settle();
    const tabsBeforeMissing = appState.host.querySelectorAll('[role="tab"]').length;
    clickLink("缺失");
    await settle();
    expect(appState.host.querySelectorAll('[role="tab"]').length).toBe(tabsBeforeMissing);
    expect(appState.host.querySelector("footer")?.textContent).toContain("文件不存在");

    clickLink("隐藏");
    await settle();
    expect(appState.host.querySelectorAll('[role="tab"]').length).toBe(tabsBeforeMissing);
    expect(appState.host.querySelector("footer")?.textContent).toContain("只支持工作区可见目录内的文件链接");

    appState.host.querySelector<HTMLElement>('[data-tree-path="notes/draft.txt"]')!.click();
    await vi.waitFor(() => {
      expect(appState.host.querySelector("[data-text-preview-plain]")).not.toBeNull();
    });
    appState.watchEvents?.([
      { op: "rename", oldPath: "notes/draft.txt", path: "notes/draft.md", isDir: false },
    ]);
    await vi.waitFor(() => {
      expect(appState.host.querySelector(".cm-editor")).not.toBeNull();
    });
    expect(editorView().state.doc.toString()).toBe("# Upgraded\n");

    mocks.readFile.mockImplementation(async (path: string) => {
      if (path === "notes/doc.md") {
        return "# Overwritten By Txt\n";
      }
      return appState.openFileText;
    });
    appState.host.querySelector<HTMLElement>('[data-tree-path="src/cli.js"]')!.click();
    await vi.waitFor(() => {
      expect(appState.host.querySelector("[data-text-preview-code]")).not.toBeNull();
    });
    appState.watchEvents?.([
      { op: "rename", oldPath: "src/cli.js", path: "notes/doc.md", isDir: false },
    ]);
    await vi.waitFor(() => {
      expect(appState.host.querySelector(".cm-editor")).not.toBeNull();
      expect(editorView().state.doc.toString()).toBe("# Overwritten By Txt\n");
    });
    const docTabs = [...appState.host.querySelectorAll('[role="tab"]')].filter((el) =>
      el.textContent?.includes("doc.md"),
    );
    expect(docTabs).toHaveLength(1);
  });

  it("previews visible workspace images in-app, tracks external changes, and keeps hidden/node_modules images on placeholder", async () => {
    await mountApp();
    let assetSize = 2048;
    mocks.listDirectory.mockImplementation(async (path: string) => {
      if (path === ".") {
        return {
          path,
          entries: [
            entry("assets", "assets", { isDir: true }),
            entry(".nicole", ".nicole", { isDir: true }),
            entry("node_modules", "node_modules", { isDir: true }),
          ],
        };
      }
      if (path === "assets") {
        return {
          path,
          entries: [
            entry("cover.png", "assets/cover.png", {
              isMarkdown: false,
              size: assetSize,
            }),
          ],
        };
      }
      if (path === ".nicole") {
        return {
          path,
          entries: [
            entry("hidden.png", ".nicole/hidden.png", {
              isMarkdown: false,
              size: 512,
            }),
          ],
        };
      }
      if (path === "node_modules") {
        return {
          path,
          entries: [
            entry("logo.png", "node_modules/logo.png", {
              isMarkdown: false,
              size: 512,
            }),
          ],
        };
      }
      return { path, entries: [] };
    });
    await openFolder();

    appState.host.querySelector<HTMLElement>('[data-tree-path="assets"]')!.click();
    await settle();
    appState.host
      .querySelector<HTMLElement>('[data-tree-path="assets/cover.png"]')!
      .click();
    await vi.waitFor(() => {
      expect(
        appState.host.querySelector<HTMLImageElement>("[data-image-preview] img"),
      ).not.toBeNull();
    });
    await settle();

    const img = appState.host.querySelector<HTMLImageElement>(
      "[data-image-preview] img",
    );
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe(
      "nicole-image://localhost/1/assets/cover.png",
    );
    expect(mocks.beginOpeningGuard).toHaveBeenCalledWith(
      "workspace",
      "/notes",
      "assets/cover.png",
    );
    expect(document.activeElement).toBe(
      appState.host.querySelector("[data-image-preview-canvas]"),
    );

    button("用默认应用打开").click();
    await settle();
    expect(mocks.openWithDefaultApp).toHaveBeenCalledWith(
      "assets/cover.png",
      1,
    );
    buttons("显示")[0]!.click();
    await settle();
    expect(mocks.revealEntry).toHaveBeenCalledWith("assets/cover.png", 1);

    assetSize = 4096;
    appState.watchEvents?.([
      { op: "rename", oldPath: "assets/tmp.png", path: "assets/cover.png", isDir: false },
    ]);
    await settle();
    expect(
      appState.host
        .querySelector<HTMLImageElement>("[data-image-preview] img")
        ?.getAttribute("src"),
    ).toBe("nicole-image://localhost/1/assets/cover.png?v=1");
    expect(
      appState.host.querySelector("[data-image-size]")?.textContent?.trim(),
    ).toBe("4.0 KB");

    appState.watchEvents?.([
      { op: "remove", path: "assets/cover.png", isDir: false },
    ]);
    await settle();
    expect(appState.host.querySelector("[data-image-missing]")).not.toBeNull();

    appState.host.querySelector<HTMLElement>('[data-tree-path=".nicole"]')!.click();
    await settle();
    appState.host
      .querySelector<HTMLElement>('[data-tree-path=".nicole/hidden.png"]')!
      .click();
    await settle();
    expect(appState.host.textContent).toContain("无法预览此类型的文件");
    expect(appState.host.querySelector("[data-image-preview]")).toBeNull();

    appState.host.querySelector<HTMLElement>('[data-tree-path="node_modules"]')!.click();
    await settle();
    appState.host
      .querySelector<HTMLElement>('[data-tree-path="node_modules/logo.png"]')!
      .click();
    await settle();
    expect(appState.host.textContent).toContain("无法预览此类型的文件");
    expect(appState.host.querySelector("[data-image-preview]")).toBeNull();

    tabNamed("cover.png")!.click();
    await settle();
    appState.host
      .querySelector<HTMLButtonElement>('button[aria-label="关闭 cover.png"]')!
      .click();
    await settle();
    expect(dialog()).toBeNull();
    expect(
      [...appState.host.querySelectorAll('[role="tab"]')].some((el) =>
        el.textContent?.includes("cover.png"),
      ),
    ).toBe(false);
  });

  it("handles pure external rename, 32 MiB overwrite gating, active tab merge, and dir restore for image previews", async () => {
    await mountApp();
    let coverName = "cover.png";
    let coverSize = 2048;
    let subPresent = true;
    let hasTmp = true;
    mocks.listDirectory.mockImplementation(async (path: string) => {
      if (path === ".") {
        return {
          path,
          entries: [entry("assets", "assets", { isDir: true })],
        };
      }
      if (path === "assets") {
        const entries = [
          entry(coverName, `assets/${coverName}`, {
            isMarkdown: false,
            size: coverSize,
          }),
        ];
        if (hasTmp) {
          entries.push(
            entry("tmp.png", "assets/tmp.png", {
              isMarkdown: false,
              size: 1024,
            }),
          );
        }
        if (subPresent) {
          entries.push(entry("sub", "assets/sub", { isDir: true }));
        }
        return { path, entries };
      }
      if (path === "assets/sub") {
        return {
          path,
          entries: subPresent
            ? [
                entry("pic.png", "assets/sub/pic.png", {
                  isMarkdown: false,
                  size: 1024,
                }),
              ]
            : [],
        };
      }
      return { path, entries: [] };
    });
    await openFolder();
    appState.host.querySelector<HTMLElement>('[data-tree-path="assets"]')!.click();
    await settle();
    appState.host
      .querySelector<HTMLElement>('[data-tree-path="assets/cover.png"]')!
      .click();
    await vi.waitFor(() => {
      expect(appState.host.querySelector("[data-image-preview] img")).not.toBeNull();
    });
    await settle();

    coverName = "hero.png";
    appState.watchEvents?.([
      {
        op: "rename",
        oldPath: "assets/cover.png",
        path: "assets/hero.png",
        isDir: false,
      },
    ]);
    await settle();
    expect(
      appState.host
        .querySelector<HTMLImageElement>("[data-image-preview] img")
        ?.getAttribute("src"),
    ).toBe("nicole-image://localhost/1/assets/hero.png");

    coverSize = 40 * 1024 * 1024;
    appState.watchEvents?.([
      { op: "write", path: "assets/hero.png", isDir: false },
    ]);
    await settle();
    expect(appState.host.querySelector("[data-image-large-deferred]")).not.toBeNull();
    expect(appState.host.querySelector("[data-image-preview] img")).toBeNull();

    coverSize = 1024;
    appState.watchEvents?.([
      { op: "write", path: "assets/hero.png", isDir: false },
    ]);
    await settle();
    expect(appState.host.querySelector("[data-image-large-deferred]")).toBeNull();
    expect(
      appState.host
        .querySelector<HTMLImageElement>("[data-image-preview] img")
        ?.getAttribute("src"),
    ).toBe("nicole-image://localhost/1/assets/hero.png?v=2");

    appState.host
      .querySelector<HTMLElement>('[data-tree-path="assets/tmp.png"]')!
      .click();
    await settle();
    expect(document.activeElement).toBe(
      appState.host.querySelector("[data-image-preview-canvas]"),
    );

    mocks.completeOpeningGuard.mockClear();
    mocks.beginOpeningGuard.mockClear();
    hasTmp = false;
    appState.watchEvents?.([
      {
        op: "rename",
        oldPath: "assets/tmp.png",
        path: "assets/hero.png",
        isDir: false,
      },
    ]);
    await settle();
    expect(mocks.completeOpeningGuard).toHaveBeenCalled();
    expect(mocks.beginOpeningGuard).toHaveBeenCalledWith(
      "workspace",
      "/notes",
      "assets/hero.png",
    );
    expect(document.activeElement).toBe(
      appState.host.querySelector("[data-image-preview-canvas]"),
    );
    expect(appState.host.querySelectorAll('[role="tab"]')).toHaveLength(1);

    appState.host.querySelector<HTMLElement>('[data-tree-path="assets/sub"]')!.click();
    await settle();
    appState.host
      .querySelector<HTMLElement>('[data-tree-path="assets/sub/pic.png"]')!
      .click();
    await settle();

    subPresent = false;
    appState.watchEvents?.([{ op: "remove", path: "assets/sub", isDir: true }]);
    await settle();
    expect(appState.host.querySelector("[data-image-missing]")).not.toBeNull();

    subPresent = true;
    appState.watchEvents?.([
      {
        op: "rename",
        oldPath: "assets/backup_sub",
        path: "assets/sub",
        isDir: true,
      },
    ]);
    await settle();
    expect(appState.host.querySelector("[data-image-missing]")).toBeNull();
    expect(
      appState.host
        .querySelector<HTMLImageElement>("[data-image-preview] img")
        ?.getAttribute("src"),
    ).toBe("nicole-image://localhost/1/assets/sub/pic.png?v=1");
  });
});

describe("writing feature completion", () => {
  beforeEach(mountApp);

  it("applies Frontmatter as one undo step, and cancels stale or composition-owned drafts", async () => {
    const source = "---\ntitle: 原文\nextra: [a, b]\n---\n\n正文\n";
    await setupWorkspace({ "a.md": source });
    await openPath("/notes/a.md");
    const run = () => window.dispatchEvent(new CustomEvent("nicole:run-command", { detail: "document.frontmatter" }));
    run();
    await settle();
    const value = document.querySelector<HTMLTextAreaElement>('[aria-label="字段 1 值"]')!;
    value.value = "新标题";
    value.dispatchEvent(new Event("input", { bubbles: true }));
    expect(editorView().state.doc.toString()).toBe(source);
    dialogButton("应用修改").click();
    await settle();
    expect(readFrontmatter(editorView().state.doc.toString()).fields.find((field) => field.key === "title")?.value).toBe("新标题");
    expect(editorView().state.doc.toString()).toContain("extra: [a, b]");
    window.dispatchEvent(new CustomEvent("nicole:edit-command", { detail: "undo" }));
    expect(editorView().state.doc.toString()).toBe(source);
    run();
    await settle();
    replaceEditorText("外部替换\n");
    await settle();
    expect(document.querySelector("[data-frontmatter-dialog]")).toBeNull();
    expect(editorView().state.doc.toString()).toBe("外部替换\n");
  });

  it("exports only the captured current document and cancels an obsolete result", async () => {
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    window.dispatchEvent(new CustomEvent("nicole:run-command", { detail: "document.export-html" }));
    await vi.waitFor(() => expect(mocks.saveHTMLExport).toHaveBeenCalledWith("export-token", "<html><body>导出</body></html>"));
    await settle();
    const pending = deferred<{ html: string; plainText: string; warnings: string[] }>();
    mocks.prepareDocumentExport.mockImplementationOnce(() => pending.promise);
    window.dispatchEvent(new CustomEvent("nicole:run-command", { detail: "document.export-pdf" }));
    await vi.waitFor(() => expect(mocks.prepareDocumentExport).toHaveBeenCalledTimes(2));
    replaceEditorText("# Changed\n");
    await settle();
    pending.resolve({ html: "obsolete", plainText: "old", warnings: [] });
    await settle();
    expect(mocks.savePDFExport).not.toHaveBeenCalled();
    expect(mocks.cancelDocumentExport).toHaveBeenCalledWith("export-token");
  });

  it("passes cjkTypography: false for rich-text copy while forwarding writingPreference.cjkTypography to HTML and PDF exports", async () => {
    await setupWorkspace({ "a.md": "# 中文English\n" });
    await openPath("/notes/a.md");

    const runExport = async (
      command: "document.copy-rich-text" | "document.export-html" | "document.export-pdf",
      sink: ReturnType<typeof vi.fn>,
    ) => {
      const before = mocks.prepareDocumentExport.mock.calls.length;
      const sinkBefore = sink.mock.calls.length;
      window.dispatchEvent(new CustomEvent("nicole:run-command", { detail: command }));
      await vi.waitFor(() => expect(sink).toHaveBeenCalledTimes(sinkBefore + 1));
      await settle();
      expect(mocks.prepareDocumentExport).toHaveBeenCalledTimes(before + 1);
      return mocks.prepareDocumentExport.mock.calls[before]![0] as {
        style: { cjkTypography: boolean };
      };
    };

    expect((await runExport("document.copy-rich-text", mocks.copyRichDocument)).style.cjkTypography).toBe(false);
    expect((await runExport("document.export-html", mocks.saveHTMLExport)).style.cjkTypography).toBe(true);
    expect((await runExport("document.export-pdf", mocks.savePDFExport)).style.cjkTypography).toBe(true);

    await openSettingsFromShortcut();
    const toggle = appState.host.querySelector<HTMLInputElement>("[data-writing-settings] input[data-cjk-typography]")!;
    expect(toggle.checked).toBe(true);
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change"));
    await settle();
    pressAppShortcut("w");
    await settle();

    expect((await runExport("document.copy-rich-text", mocks.copyRichDocument)).style.cjkTypography).toBe(false);
    expect((await runExport("document.export-html", mocks.saveHTMLExport)).style.cjkTypography).toBe(false);
    expect((await runExport("document.export-pdf", mocks.savePDFExport)).style.cjkTypography).toBe(false);
  });

  it("updates references in dirty background tabs while preserving their edits and history", async () => {
    const files = { "a.md": "# A\n", "b.md": "[A](a.md)\n" };
    await setupWorkspace(files);
    await openPath("/notes/b.md");
    editorView().dispatch({ changes: { from: editorView().state.doc.length, insert: "未保存\n" }, userEvent: "input.type" });
    await openPath("/notes/a.md");
    const task = appSetupState().renameWithDocumentReferences("a.md", "renamed.md", false);
    await settle();
    expect(dialog()?.textContent).toContain("更新 1 个 Markdown 文件");
    expect(editorView().state.readOnly).toBe(true);
    dialogButton("重命名并更新").click();
    await task;
    await settle();
    expect(mocks.renameEntryWithReferences).toHaveBeenCalledWith(expect.objectContaining({ updates: [{ path: "b.md", content: "[A](renamed.md)\n" }] }));
    const model = appSetupState().tabs.find((tab: { path: string }) => tab.path === "b.md");
    expect(model.text).toBe("[A](renamed.md)\n未保存\n");
    expect(model.originalText).toBe("[A](renamed.md)\n");
    expect(editorView().state.readOnly).toBe(false);
    tabNamed("b.md").click();
    await settle();
    window.dispatchEvent(new CustomEvent("nicole:edit-command", { detail: "undo" }));
    expect(editorView().state.doc.toString()).toBe("[A](a.md)\n未保存\n");
  });

  it("reference rename barrier holds an already-taken system-open offer until the batch settles", async () => {
    await setupWorkspace({ "a.md": "# A\n", "b.md": "[A](a.md)\n" });
    await openPath("/notes/b.md");
    await openPath("/notes/a.md");
    const opened = deferred<TestOpenedEntry[]>();
    mocks.takePendingOpenedEntries.mockReturnValueOnce(opened.promise);
    appState.openHandler?.();
    await settle();
    const renamed = deferred<{ path: string; updatedFiles: string[] }>();
    mocks.renameEntryWithReferences.mockReturnValueOnce(renamed.promise);
    const task = appSetupState().renameWithDocumentReferences("a.md", "renamed.md", false);
    await settle();
    dialogButton("重命名并更新").click();
    await settle();
    try {
      expect(mocks.renameEntryWithReferences).toHaveBeenCalledTimes(1);
      opened.resolve([{ path: "/notes/b.md", offerId: "held-reference-offer" }]);
      await settle();
      expect(editorView().state.doc.toString()).toBe("# A\n");
      expect(editorView().state.readOnly).toBe(true);
      expect(mocks.dismissOfferedFile).not.toHaveBeenCalledWith("/notes/b.md", "held-reference-offer");
    } finally {
      renamed.resolve({ path: "renamed.md", updatedFiles: ["b.md"] });
      await task;
      await settle();
    }
    expect(editorView().state.doc.toString()).toBe("[A](renamed.md)\n");
    expect(editorView().state.readOnly).toBe(false);
    expect(mocks.dismissOfferedFile).toHaveBeenCalledWith("/notes/b.md", "held-reference-offer");
  });

  it("reference rename barrier discards a watch read begun before the batch", async () => {
    await setupWorkspace({ "a.md": "# A\n", "b.md": "[A](a.md)\n" });
    await openPath("/notes/b.md");
    const staleRead = deferred<string>();
    mocks.readFile.mockReturnValueOnce(staleRead.promise);
    appState.watchEvents?.([{ op: "write", path: "b.md", isDir: false }]);
    await settle();
    expect(mocks.readFile).toHaveBeenLastCalledWith("b.md");
    const task = appSetupState().renameWithDocumentReferences("a.md", "renamed.md", false);
    await settle();
    dialogButton("重命名并更新").click();
    await task;
    await settle();
    staleRead.resolve("[A](a.md)\n");
    await settle();
    expect(editorView().state.doc.toString()).toBe("[A](renamed.md)\n");
    const model = appSetupState().tabs.find((tab: { path: string }) => tab.path === "b.md");
    expect(model.originalText).toBe("[A](renamed.md)\n");
    expect(model.externalState).toBe("none");
  });

  it("reference rename barrier freezes remounted views and preserves an unexpected late edit at the committed path", async () => {
    await setupWorkspace({ "a.md": "[A](a.md)\n", "b.md": "# B\n" });
    await openPath("/notes/b.md");
    await openPath("/notes/a.md");
    const state = appSetupState();
    const a = state.tabs.find((tab: { path: string }) => tab.path === "a.md");
    const b = state.tabs.find((tab: { path: string }) => tab.path === "b.md");
    const renamed = deferred<{ path: string; updatedFiles: string[] }>();
    mocks.renameEntryWithReferences.mockReturnValueOnce(renamed.promise);
    const task = state.renameWithDocumentReferences("a.md", "renamed.md", false);
    await settle();
    dialogButton("重命名并更新").click();
    await settle();
    try {
      await state.activateTab(b.id);
      expect(editorView().state.readOnly).toBe(true);
      await state.activateTab(a.id);
      expect(editorView().state.readOnly).toBe(true);
      replaceEditorText("[A](a.md)\n异步新编辑\n");
    } finally {
      renamed.resolve({ path: "renamed.md", updatedFiles: ["renamed.md"] });
      await task;
      await settle();
    }
    expect(a.path).toBe("renamed.md");
    expect(a.text).toBe("[A](a.md)\n异步新编辑\n");
    expect(editorView().state.doc.toString()).toBe(a.text);
    expect(a.externalState).toBe("modified");
    expect(a.savePhase).toBe("paused");
    expect(editorView().state.readOnly).toBe(false);
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("reference rename barrier keeps autosave paused after a disk-baseline mismatch", async () => {
    const files = { "a.md": "# A\n", "b.md": "[A](a.md)\n" };
    await setupWorkspace(files);
    await openPath("/notes/b.md");
    vi.useFakeTimers();
    replaceEditorText("[A](a.md)\n本地未保存\n");
    files["b.md"] = "外部新内容\n";
    await expect(appSetupState().renameWithDocumentReferences("a.md", "renamed.md", false))
      .rejects.toThrow("请先处理");
    await settle();
    const model = appSetupState().tabs.find((tab: { path: string }) => tab.path === "b.md");
    expect(model.text).toBe("[A](a.md)\n本地未保存\n");
    expect(model.externalState).toBe("modified");
    expect(mocks.renameEntryWithReferences).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(editorView().state.readOnly).toBe(false);
  });
});

describe("renames", () => {
  beforeEach(mountApp);

  it("keeps a folder rename from looking like an external deletion", async () => {
    mocks.listFiles.mockResolvedValue(["notes/a.md", "root.md"]);
    appState.tree = [
      entry("notes", "notes", { isDir: true }),
      entry("root.md", "root.md"),
    ];
    appState.openFileText = "# A\n";
    mocks.listDirectory.mockImplementation(async (path: string) => {
      if (path === ".") return { path: ".", entries: appState.tree };
      if (path === "notes") {
        return { path: "notes", entries: [entry("a.md", "notes/a.md")] };
      }
      return { path, entries: [] };
    });
    await openFolder();
    appState.host.querySelector<HTMLElement>('[data-tree-path="notes"]')!.click();
    await settle();
    appState.host.querySelector<HTMLElement>('[data-tree-path="notes/a.md"]')!.click();
    await settle();
    expect(editorView().state.doc.toString()).toBe("# A\n");

    const rename = deferred<string>();
    mocks.renameEntry.mockReturnValue(rename.promise);
    mocks.popupNativeMenu.mockResolvedValue("rename");
    appState.host
      .querySelector<HTMLElement>('[data-tree-path="notes"]')!
      .dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 20,
          clientY: 30,
        }),
      );
    await settle();
    const input = appState.host.querySelector<HTMLInputElement>('input[aria-label="重命名"]');
    if (!input) throw new Error("rename input not found");
    input.value = "notes2";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await settle();

    appState.watchEvents?.([
      { op: "rename", oldPath: "notes", path: "notes2", isDir: true },
    ]);
    await settle();
    expect(appState.host.textContent).not.toContain("已在磁盘上被删除或移走");

    rename.resolve("notes2");
    await settle();
    expect(appState.host.textContent).not.toContain("已在磁盘上被删除或移走");
    expect(appState.host.querySelector('[role="tab"]')?.getAttribute("title")).toBe(
      "notes/notes2/a.md",
    );
  });
  it("prunes deleted and non-markdown renamed files from recent files", async () => {
    vi.useFakeTimers();
    await setupWorkspace({
      "a.md": "# A\n",
      "b.md": "# B\n",
      "notes/c.md": "# C\n",
      "notes-old/a.md": "# Old A\n",
    });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    await openPath("/notes/notes/c.md");
    await openPath("/notes/notes-old/a.md");
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(mocks.saveWorkspaceTabs.mock.calls.at(-1)?.[3]).toEqual([
      "notes-old/a.md",
      "notes/c.md",
      "b.md",
      "a.md",
    ]);

    appState.watchEvents?.([{ op: "remove", path: "notes", isDir: true }]);
    await settle();
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(mocks.saveWorkspaceTabs.mock.calls.at(-1)?.[3]).toEqual([
      "notes-old/a.md",
      "b.md",
      "a.md",
    ]);

    appState.watchEvents?.([
      { op: "rename", oldPath: "a.md", path: "a.txt", isDir: false },
    ]);
    await settle();
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(mocks.saveWorkspaceTabs.mock.calls.at(-1)?.[3]).toEqual([
      "notes-old/a.md",
      "b.md",
    ]);

    appState.watchEvents?.([
      { op: "rename", oldPath: "b.md", path: "d.md", isDir: false },
    ]);
    await settle();
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(mocks.saveWorkspaceTabs.mock.calls.at(-1)?.[3]).toEqual([
      "notes-old/a.md",
      "d.md",
    ]);
  });

  it("clears the expected rename when RenameEntry fails", async () => {
    mocks.listFiles.mockResolvedValue(["notes/a.md", "root.md"]);
    appState.tree = [
      entry("notes", "notes", { isDir: true }),
      entry("root.md", "root.md"),
    ];
    appState.openFileText = "# A\n";
    mocks.listDirectory.mockImplementation(async (path: string) => {
      if (path === ".") return { path: ".", entries: appState.tree };
      if (path === "notes") {
        return { path: "notes", entries: [entry("a.md", "notes/a.md")] };
      }
      return { path, entries: [] };
    });
    await openFolder();
    appState.host.querySelector<HTMLElement>('[data-tree-path="notes"]')!.click();
    await settle();
    appState.host.querySelector<HTMLElement>('[data-tree-path="notes/a.md"]')!.click();
    await settle();

    mocks.renameEntry.mockRejectedValue(new Error("exists"));
    mocks.popupNativeMenu.mockResolvedValue("rename");
    appState.host
      .querySelector<HTMLElement>('[data-tree-path="notes"]')!
      .dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 20,
          clientY: 30,
        }),
      );
    await settle();
    const input = appState.host.querySelector<HTMLInputElement>('input[aria-label="重命名"]');
    if (!input) throw new Error("rename input not found");
    input.value = "notes2";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await settle();

    appState.watchEvents?.([
      { op: "rename", oldPath: "notes", path: "notes2", isDir: true },
    ]);
    await settle();
    expect(appState.host.textContent).not.toContain("此文件已在磁盘上被删除或移走");
    expect(appState.host.querySelector('[role="tab"]')?.getAttribute("title")).toBe(
      "notes/notes2/a.md",
    );
  });

  it("saves to the new path when a rename lands during a write", async () => {
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n" });
    await openPath("/notes/a.md");
    replaceEditorText("# Edited\n");

    const firstWrite = deferred<void>();
    let held = true;
    mocks.writeFile.mockImplementation(() => {
      if (held) {
        held = false;
        return firstWrite.promise;
      }
      return Promise.resolve();
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# Edited\n", 1);

    appState.watchEvents?.([{ op: "rename", oldPath: "a.md", path: "b.md", isDir: false }]);
    await settle();
    firstWrite.resolve();
    await settle();

    expect(mocks.writeFile).toHaveBeenCalledWith("b.md", "# Edited\n", 1);
    expect(appState.host.querySelector("footer")?.textContent).toContain("已保存");
    expect(tabNamed("b.md").getAttribute("title")).toBe("notes/b.md");
  });
});

describe("paste-plain and unused images cleanup", () => {
  it("pastes plain clipboard text via the native paste-plain edit command", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "hello " });
    await openPath("/notes/a.md");
    editorView().focus();
    editorView().dispatch({ selection: { anchor: 6 } });
    mocks.readClipboardText.mockResolvedValueOnce("**raw**");

    window.dispatchEvent(
      new CustomEvent("nicole:edit-command", { detail: "paste-plain" }),
    );
    await settle();

    expect(editorView().state.doc.toString()).toBe("hello **raw**");
  });

  it("scans and trashes unused assets through the explicit cleanup command", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "正文\n" });
    mocks.scanUnusedImages.mockResolvedValueOnce({
      unused: [
        {
          path: "assets/orphan.png",
          name: "orphan.png",
          size: 1024,
          modifiedAt: "2026-12-01T00:00:00Z",
        },
      ],
      totalAssets: 1,
      scannedMarkdown: 1,
    });
    mocks.trashUnusedImages.mockResolvedValueOnce({
      trashed: ["assets/orphan.png"],
      failed: [],
    });

    pressAppShortcut("p", true);
    await settle();
    typePalette("清理未引用图片");
    await settle();
    const option = paletteOptions().find((item) =>
      item.textContent?.includes("清理未引用图片"),
    );
    expect(option).toBeDefined();
    option!.click();
    await settle();

    expect(mocks.scanUnusedImages).toHaveBeenCalledTimes(1);
    const confirm = document.body.querySelector<HTMLButtonElement>(
      "[data-unused-images-confirm]",
    )!;
    expect(confirm).not.toBeNull();
    confirm.click();
    await settle();

    expect(mocks.trashUnusedImages).toHaveBeenCalledWith(
      ["assets/orphan.png"],
      expect.any(Number),
    );
    expect(appState.host.querySelector("footer")?.textContent).toContain(
      "已将 1 张未引用图片",
    );
  });

  it("collects overrides from dirty, externally deleted or modified workspace tabs and in-root single tabs without losing coexisting edits", async () => {
    await mountApp();
    await setupWorkspace({
      "dirty.md": "![](assets/old.png)\n",
      "deleted.md": "![](assets/from-deleted.png)\n",
      "modified.md": "![](assets/from-modified.png)\n",
      "sub/shared.md": "![](assets/from-disk.png)\n",
    });
    await openPath("/notes/dirty.md");
    replaceEditorText("![](assets/from-dirty.png)\n");
    await settle();

    await openPath("/notes/deleted.md");
    appState.watchEvents?.([
      { op: "remove", path: "deleted.md", isDir: false },
    ]);
    await settle();

    await openPath("/notes/modified.md");
    await openPath("/notes/sub/shared.md");
    replaceEditorText("![](../assets/from-ws-shared.png)\n");
    await settle();

    const state = appSetupState();
    const modifiedTab = state.tabs.find(
      (tab: { kind: string; path: string }) =>
        tab.kind === "workspace" && tab.path === "modified.md",
    );
    expect(modifiedTab).toBeDefined();
    modifiedTab.externalState = "modified";

    state.tabs.push(
      {
        ...modifiedTab,
        id: 9001,
        kind: "single",
        path: "/notes//sub/./single-only.md",
        name: "single-only.md",
        text: "![](../assets/from-single-only.png)\n",
        originalText: "# Clean\n",
        externalState: "none",
      },
      {
        ...modifiedTab,
        id: 9002,
        kind: "single",
        path: "/notes/sub/shared.md",
        name: "shared.md",
        text: "![](../assets/from-single-shared.png)\n",
        originalText: "![](assets/from-disk.png)\n",
        externalState: "none",
      },
      {
        ...modifiedTab,
        id: 9003,
        kind: "single",
        path: "/notes/sub/ext-single.md",
        name: "ext-single.md",
        text: "![](../assets/from-ext-single.png)\n",
        originalText: "![](../assets/from-ext-single.png)\n",
        externalState: "deleted",
      },
      {
        ...modifiedTab,
        id: 9004,
        kind: "single",
        path: "/notes-other/outside.md",
        name: "outside.md",
        text: "![](assets/from-outside.png)\n",
        originalText: "",
        externalState: "none",
      },
      {
        ...modifiedTab,
        id: 9005,
        kind: "single",
        path: "/notes/clean-single.md",
        name: "clean-single.md",
        text: "![](assets/clean.png)\n",
        originalText: "![](assets/clean.png)\n",
        externalState: "none",
      },
    );

    mocks.scanUnusedImages.mockResolvedValueOnce({
      unused: [],
      totalAssets: 6,
      scannedMarkdown: 6,
    });

    window.dispatchEvent(
      new CustomEvent("nicole:run-command", {
        detail: "workspace.cleanup-unused-images",
      }),
    );
    await settle();

    expect(mocks.scanUnusedImages).toHaveBeenCalledTimes(1);
    expect(mocks.scanUnusedImages).toHaveBeenCalledWith(1, {
      "dirty.md": "![](assets/from-dirty.png)\n",
      "deleted.md": "![](assets/from-deleted.png)\n",
      "modified.md": "![](assets/from-modified.png)\n",
      "sub/shared.md": "![](../assets/from-ws-shared.png)\n",
      "sub/single-only.md": "![](../assets/from-single-only.png)\n",
      "single:1:sub/shared.md": "![](../assets/from-single-shared.png)\n",
      "sub/ext-single.md": "![](../assets/from-ext-single.png)\n",
    });
  });

  it("keeps failed images retryable when trashUnusedImages partially fails", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "正文\n" });
    mocks.scanUnusedImages.mockResolvedValueOnce({
      unused: [
        {
          path: "assets/ok.png",
          name: "ok.png",
          size: 512,
          modifiedAt: "2026-12-01T00:00:00Z",
        },
        {
          path: "assets/locked.png",
          name: "locked.png",
          size: 512,
          modifiedAt: "2026-12-01T00:00:00Z",
        },
      ],
      totalAssets: 2,
      scannedMarkdown: 1,
    });
    mocks.trashUnusedImages.mockResolvedValueOnce({
      trashed: ["assets/ok.png"],
      failed: [{ path: "assets/locked.png", reason: "permission denied" }],
    });

    pressAppShortcut("p", true);
    await settle();
    typePalette("清理未引用图片");
    await settle();
    paletteOptions()
      .find((item) => item.textContent?.includes("清理未引用图片"))!
      .click();
    await settle();

    document.body
      .querySelector<HTMLButtonElement>("[data-unused-images-confirm]")!
      .click();
    await settle();

    const errorBanner = document.body.querySelector("[data-unused-images-error]");
    expect(errorBanner?.textContent).toContain("assets/locked.png");
    const remaining = document.body.querySelectorAll(
      '[data-unused-images-list] input[type="checkbox"]',
    );
    expect(remaining).toHaveLength(1);
    expect(
      document.body.querySelector("[data-unused-images-list]")?.textContent,
    ).toContain("assets/locked.png");
  });

  it("blocks paste-plain on a focused task checkbox and pastes plain text into regular inputs", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "- [ ] todo\n\nsecond line\n" });
    await openPath("/notes/a.md");
    editorView().dispatch({ selection: { anchor: 15 } });
    await settle();

    const checkbox = editorView().dom.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )!;
    expect(checkbox).not.toBeNull();
    checkbox.focus();
    mocks.readClipboardText.mockClear();

    window.dispatchEvent(
      new CustomEvent("nicole:edit-command", { detail: "paste-plain" }),
    );
    await settle();
    expect(mocks.readClipboardText).not.toHaveBeenCalled();
    expect(editorView().state.doc.toString()).toBe(
      "- [ ] todo\n\nsecond line\n",
    );

    editorView().focus();
    pressMod("f", "KeyF", "macos");
    await settle();
    const search = findInput();
    search.focus();
    search.value = "ab";
    search.setSelectionRange(1, 1);
    mocks.readClipboardText.mockResolvedValueOnce("X");

    window.dispatchEvent(
      new CustomEvent("nicole:edit-command", { detail: "paste-plain" }),
    );
    await settle();
    expect(search.value).toBe("aXb");
  });

  it("pauses and restores the native paste-plain accelerator while recording shortcuts", async () => {
    await mountApp();
    await openFile("a.md", "hello\n");
    await openSettingsFromShortcut();
    mocks.setPastePlainAccelerator.mockClear();

    const button = appState.host.querySelector<HTMLButtonElement>(
      '[data-shortcut-command="edit.paste-plain"]',
    )!;
    button.click();
    await settle();
    expect(mocks.setPastePlainAccelerator).toHaveBeenCalledWith("");

    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "v",
        code: "KeyV",
        metaKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(mocks.setPastePlainAccelerator.mock.calls.at(-1)?.[0]).toBe(
      "Alt+Cmd+v",
    );
  });

  it("blocks native undo, redo, and paste-plain from mutating CodeMirror while Frontmatter, Table, or App modals are open", async () => {
    await mountApp();
    const initial = "---\ntitle: 原文\n---\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n";
    await setupWorkspace({ "a.md": initial });
    await openPath("/notes/a.md");

    const view = editorView();
    view.focus();
    view.dispatch({
      changes: { from: 0, insert: "" },
      selection: { anchor: initial.length },
    });
    type appendFn = () => void;
    const appendBang: appendFn = () => {
      view.dispatch({
        changes: { from: view.state.doc.length, insert: "!\n" },
        userEvent: "input.type",
      });
    };
    appendBang();
    const editedDoc = view.state.doc.toString();
    mocks.readClipboardText.mockResolvedValue("CLIPBOARD");

    window.dispatchEvent(
      new CustomEvent("nicole:run-command", { detail: "document.frontmatter" }),
    );
    await settle();
    expect(document.querySelector("[data-frontmatter-dialog]")).not.toBeNull();
    document.body.focus();
    for (const detail of ["undo", "redo", "paste-plain"] as const) {
      window.dispatchEvent(new CustomEvent("nicole:edit-command", { detail }));
    }
    await settle();
    expect(view.state.doc.toString()).toBe(editedDoc);
    dialogButton("取消").click();
    await settle();

    const editTableBtn = [
      ...appState.host.querySelectorAll<HTMLButtonElement>(".cm-nicole-table button"),
    ].find((btn) => btn.textContent === "编辑表格")!;
    editTableBtn.click();
    await settle();
    expect(document.querySelector("[data-nicole-table-dialog]")).not.toBeNull();
    document.body.focus();
    for (const detail of ["undo", "redo", "paste-plain"] as const) {
      window.dispatchEvent(new CustomEvent("nicole:edit-command", { detail }));
    }
    await settle();
    expect(view.state.doc.toString()).toBe(editedDoc);
    dialogButton("取消").click();
    await settle();

    appState.pendingFiles = ["/outside/modal-check.md"];
    appState.openHandler?.();
    await settle();
    expect(dialog()?.textContent).toContain("这个文件不在已打开的文件夹中");
    for (const detail of ["undo", "redo", "paste-plain"] as const) {
      window.dispatchEvent(new CustomEvent("nicole:edit-command", { detail }));
    }
    await settle();
    expect(view.state.doc.toString()).toBe(editedDoc);
    dialogButton("取消").click();
    await settle();
  });

  it("settles late-resolving opening guard tokens when a preview tab emits settled before beginOpeningGuard resolves", async () => {
    await mountApp();
    appState.tree = [
      entry("manual.pdf", "manual.pdf", { isMarkdown: false, size: 1024 }),
    ];
    await openFolder();

    const slowBegin = deferred<number>();
    mocks.beginOpeningGuard.mockReturnValueOnce(slowBegin.promise);
    mocks.completeOpeningGuard.mockClear();

    appState.host
      .querySelector<HTMLElement>('[data-tree-path="manual.pdf"]')!
      .click();
    await settle();
    expect(appState.host.textContent).toContain("无法预览此类型的文件");
    expect(mocks.completeOpeningGuard).not.toHaveBeenCalled();

    slowBegin.resolve(314);
    await settle();
    expect(mocks.completeOpeningGuard).toHaveBeenCalledWith(314);
  });

});
