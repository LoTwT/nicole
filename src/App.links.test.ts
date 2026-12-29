import { EditorSelection } from "@codemirror/state";
import { nextTick } from "vue";
import { describe, expect, it, vi } from "vitest";

const headingMocks = vi.hoisted(() => ({
  extract: vi.fn(),
  pending: vi.fn<() => Promise<void> | null>(() => null),
  actualExtract: null as
    | null
    | typeof import("./editor/headings").extractHeadingsWithStatus,
  actualPending: null as
    | null
    | typeof import("./editor/headings").pendingHeadingScanner,
}));

vi.mock("./editor/headings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./editor/headings")>();
  headingMocks.actualExtract = actual.extractHeadingsWithStatus;
  headingMocks.actualPending = actual.pendingHeadingScanner;
  headingMocks.extract.mockImplementation(actual.extractHeadingsWithStatus);
  headingMocks.pending.mockImplementation(actual.pendingHeadingScanner);
  return {
    ...actual,
    extractHeadingsWithStatus: (
      ...args: Parameters<typeof actual.extractHeadingsWithStatus>
    ) => headingMocks.extract(...args),
    pendingHeadingScanner: () => headingMocks.pending(),
  };
});

import {
  appSetupState,
  appState,
  button,
  clickEditorAt,
  clickEditorSequenceAt,
  clickElementAt,
  deferred,
  dialog,
  dialogButton,
  editorView,
  entry,
  findInput,
  findPanel,
  folder,
  linkImageDialog,
  linkImageInput,
  mocks,
  mountApp,
  mountWithSettings,
  nextTask,
  openFile,
  openFolder,
  openPath,
  paletteInput,
  pressAppShortcut,
  pressEnter,
  pressEscape,
  pressMod,
  replaceEditorText,
  settle,
  setupAppTestHarness,
  setupWorkspace,
  sidebarButton,
  slashMenuElement,
  startDeadKeyComposition,
  tabNamed,
  typeDirect,
  typeIntoEditor,
  typeLinkImageField,
  typeSlashAtEnd,
  withViewportWidth,
} from "./test-app-harness";

setupAppTestHarness();

describe("link and image editing", () => {
  it("opens a new link from Mod-K in all three modes and cancels with Escape", async () => {
    for (const stored of ["live", "immersive", "source"] as const) {
      await mountWithSettings({ editorMode: stored });
      await openFile("a.md", "text\n");
      const view = editorView();
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      view.focus();
      pressMod("k", "KeyK", "macos");
      await settle();

      expect(linkImageDialog()).not.toBeNull();
      expect(document.activeElement).toBe(linkImageInput("文本"));
      expect(view.state.doc.toString()).toBe("text\n");

      pressEscape(linkImageInput("文本"));
      await settle();
      expect(linkImageDialog()).toBeNull();
      expect(view.state.doc.toString()).toBe("text\n");
      expect(document.activeElement).toBe(view.contentDOM);
    }
  });

  it("opens an immersive [ dialog and restores selected text on Escape", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    await openFile("a.md", "文字\n");
    const view = editorView();
    view.dispatch({ selection: { anchor: 0, head: 2 } });
    view.focus();
    expect(typeDirect("[")).toBe(true);
    await settle();
    expect(linkImageDialog()).not.toBeNull();
    expect(view.state.doc.toString()).toBe("文字\n");

    pressEscape(linkImageInput("文本"));
    await settle();
    expect(linkImageDialog()).toBeNull();
    expect(view.state.doc.toString()).toBe("文字\n");
    expect(view.state.doc.toString()).not.toContain("[文字]()");
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it("completes a new link once and undoes it as one step", async () => {
    await mountApp();
    await openFile("a.md", "text\n");
    const view = editorView();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    view.focus();
    pressMod("k", "KeyK", "macos");
    await settle();

    typeLinkImageField("文本", "链接");
    typeLinkImageField("链接", "https://example.com");
    pressEnter(linkImageInput("链接"));
    await settle();
    expect(linkImageDialog()).toBeNull();
    expect(view.state.doc.toString()).toBe("text\n[链接](https://example.com)");
    expect(document.activeElement).toBe(view.contentDOM);

    pressMod("z", "KeyZ", "macos");
    await settle();
    expect(view.state.doc.toString()).toBe("text\n");
  });

  it("keeps body focus on an immersive click and enters the dialog with Tab", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    await openFile("a.md", "[文字](url)\n");
    const view = editorView();
    view.focus();
    clickEditorAt(view.state.doc.toString().indexOf("文字"));
    await settle();

    expect(linkImageDialog()).not.toBeNull();
    expect(document.activeElement).toBe(view.contentDOM);
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        code: "Tab",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(document.activeElement).toBe(linkImageInput("文本"));

    pressEscape(linkImageInput("文本"));
    await settle();
    expect(linkImageDialog()).toBeNull();
    expect(view.state.doc.toString()).toBe("[文字](url)\n");
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it("does not open the dialog from a click in live or source mode", async () => {
    for (const stored of ["live", "source"] as const) {
      await mountWithSettings({ editorMode: stored });
      await openFile("a.md", "[文字](url)\n");
      const view = editorView();
      view.focus();
      clickEditorAt(view.state.doc.toString().indexOf("文字"));
      await settle();
      expect(linkImageDialog()).toBeNull();
    }
  });

  it("leaves modifier-click link behavior pending without opening the dialog", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    await openFile("a.md", "[文字](url)\n");
    const view = editorView();
    view.focus();
    clickEditorAt(view.state.doc.toString().indexOf("文字"), {
      metaKey: true,
    });
    await settle();
    expect(linkImageDialog()).toBeNull();
  });

  it("keeps body edits across Esc, undo and redo while a draft stays virtual", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    await openFile("a.md", "[文字](url)\nend\n");
    const view = editorView();
    view.focus();
    clickEditorAt(view.state.doc.toString().indexOf("文字"));
    await settle();
    expect(linkImageDialog()).not.toBeNull();

    vi.useFakeTimers();
    const at = view.state.doc.length;
    view.dispatch({
      changes: { from: at, insert: "X" },
      selection: { anchor: at + 1 },
      userEvent: "input.type",
    });
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith(
      "a.md",
      "[文字](url)\nend\nX",
      1,
    );

    pressEscape(view.contentDOM);
    await settle();
    expect(linkImageDialog()).toBeNull();
    expect(view.state.doc.toString()).toBe("[文字](url)\nend\nX");
    expect(view.state.doc.toString()).not.toContain("[]()");

    pressMod("z", "KeyZ", "macos");
    await settle();
    expect(view.state.doc.toString()).toBe("[文字](url)\nend\n");
    pressMod("z", "KeyZ", "macos", true);
    await settle();
    expect(view.state.doc.toString()).toBe("[文字](url)\nend\nX");

    const next = view.state.doc.length;
    view.dispatch({
      changes: { from: next, insert: "Y" },
      selection: { anchor: next + 1 },
      userEvent: "input.type",
    });
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenLastCalledWith(
      "a.md",
      "[文字](url)\nend\nXY",
      1,
    );
  });

  it("closes the dialog when a body edit invalidates its target", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    await openFile("a.md", "before [文字](url) after\n");
    const view = editorView();
    view.focus();
    clickEditorAt(view.state.doc.toString().indexOf("文字") + 1);
    await settle();
    expect(linkImageDialog()).not.toBeNull();

    view.dispatch({
      changes: { from: view.state.doc.toString().indexOf("文字"), insert: "X" },
      selection: { anchor: view.state.doc.toString().indexOf("文字") + 1 },
      userEvent: "input.type",
    });
    await settle();
    expect(linkImageDialog()).toBeNull();
    expect(view.state.doc.toString()).toBe("before [X文字](url) after\n");
  });

  it("closes the dialog when the target tab is switched", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    await setupWorkspace({
      "a.md": "[文字](url)\n",
      "b.md": "second\n",
    });
    await openPath("/notes/a.md");
    const view = editorView();
    view.focus();
    clickEditorAt(view.state.doc.toString().indexOf("文字"));
    await settle();
    expect(linkImageDialog()).not.toBeNull();

    await openPath("/notes/b.md");
    tabNamed("b.md").click();
    await settle();
    expect(linkImageDialog()).toBeNull();
  });

  it("closes the dialog when an external replacement changes the active document", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    await openFile("a.md", "[文字](url)\n");
    const view = editorView();
    view.focus();
    clickEditorAt(view.state.doc.toString().indexOf("文字"));
    await settle();
    expect(linkImageDialog()).not.toBeNull();

    appState.openFileText = "[新文字](new)\n";
    mocks.readFile.mockResolvedValue(appState.openFileText);
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    expect(linkImageDialog()).toBeNull();
    expect(view.state.doc.toString()).toBe("[新文字](new)\n");
  });

  it("lets the slash menu replace the link dialog without stacking popovers", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    await openFile("a.md", "[文字](url)\n");
    const view = editorView();
    view.focus();
    clickEditorAt(view.state.doc.toString().indexOf("文字"));
    await settle();
    expect(linkImageDialog()).not.toBeNull();

    typeSlashAtEnd();
    await settle();
    expect(linkImageDialog()).toBeNull();
    expect(slashMenuElement()).not.toBeNull();
  });

  it("reports a rejected image reveal without closing the dialog", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    await openFile("a.md", "![图](assets/a.png)\n");
    const view = editorView();
    view.focus();
    clickEditorAt(0);
    await settle();
    mocks.revealImage.mockRejectedValue(new Error("workspace: unsupported image"));
    const reveal = [...linkImageDialog()!.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "在 Finder 中显示",
    )!;
    reveal.click();
    await settle();
    expect(linkImageDialog()).not.toBeNull();
    expect(appState.host.querySelector("footer")?.textContent).toContain(
      "显示图片失败",
    );
  });

  it("edits multiple immersive link drafts in one atomic dialog", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    await openFile("a.md", "甲 乙");
    const view = editorView();
    view.dispatch({
      selection: EditorSelection.create([
        EditorSelection.range(0, 1),
        EditorSelection.range(2, 3),
      ]),
    });
    view.focus();
    expect(typeDirect("[")).toBe(true);
    await settle();
    expect(view.state.doc.toString()).toBe("甲 乙");
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(linkImageDialog()?.dataset.batch).toBe("");
    expect(linkImageInput("文本 1").value).toBe("甲");
    expect(linkImageInput("文本 2").value).toBe("乙");
    expect(document.activeElement).toBe(linkImageInput("文本 1"));

    typeLinkImageField("文本 1", "甲一");
    typeLinkImageField("链接 1", "a");
    typeLinkImageField("文本 2", "乙二");
    typeLinkImageField("链接 2", "b");
    pressEnter(linkImageInput("链接 2"));
    await settle();
    expect(linkImageDialog()).toBeNull();
    expect(view.state.doc.toString()).toBe("[甲一](a) [乙二](b)");

    pressMod("z", "KeyZ", "macos");
    await settle();
    expect(view.state.doc.toString()).toBe("甲 乙");

    view.dispatch({
      selection: EditorSelection.create([
        EditorSelection.range(0, 1),
        EditorSelection.range(2, 3),
      ]),
    });
    view.focus();
    expect(typeDirect("[")).toBe(true);
    await settle();
    expect(linkImageInput("文本 1").value).toBe("甲");
    pressEscape(linkImageInput("文本 1"));
    await settle();
    expect(linkImageDialog()).toBeNull();
    expect(view.state.doc.toString()).toBe("甲 乙");
  });

  it("lets the focused find input consume Escape while the link draft remains", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    await openFile("a.md", "[文字](url)\n");
    const view = editorView();
    view.focus();
    clickEditorAt(view.state.doc.toString().indexOf("文字"));
    await settle();
    expect(linkImageDialog()).not.toBeNull();

    pressMod("f", "KeyF", "macos");
    await settle();
    expect(findPanel()).not.toBeNull();
    expect(linkImageDialog()).not.toBeNull();
    expect(document.activeElement).toBe(findInput());

    pressEscape(findInput());
    await settle();
    expect(findPanel()).toBeNull();
    expect(linkImageDialog()).not.toBeNull();
    expect(view.state.doc.toString()).toBe("[文字](url)\n");

    expect(document.activeElement).toBe(view.contentDOM);
    pressEscape(view.contentDOM);
    await settle();
    expect(linkImageDialog()).toBeNull();
  });

  it("closes the link dialog when the command palette opens", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    await openFile("a.md", "[文字](url)\n");
    const view = editorView();
    view.focus();
    clickEditorAt(view.state.doc.toString().indexOf("文字"));
    await settle();
    expect(linkImageDialog()).not.toBeNull();

    pressAppShortcut("p", true);
    await settle();
    expect(linkImageDialog()).toBeNull();
    expect(paletteInput()).not.toBeNull();
  });

  it("reveals only images the current workspace can resolve", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    const doc =
      "![图](assets/a.png)\n\n![远程](https://example.com/a.png)\n";
    await openFile("a.md", doc);
    const view = editorView();
    view.focus();
    const images = [
      ...view.contentDOM.querySelectorAll<HTMLImageElement>(".cm-nicole-image"),
    ];
    clickElementAt(images[0]!, doc.indexOf("图"));
    await settle();
    expect(linkImageDialog()).not.toBeNull();
    expect(linkImageInput("路径").value).toBe("assets/a.png");
    const reveal = [...linkImageDialog()!.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "在 Finder 中显示",
    )!;
    expect(reveal.disabled).toBe(false);
    reveal.click();
    await settle();
    expect(mocks.revealImage).toHaveBeenCalledWith("assets/a.png", 1);

    pressEscape(view.contentDOM);
    await settle();
    clickElementAt(images[1]!, doc.indexOf("远程"));
    await settle();
    expect(linkImageDialog()).not.toBeNull();
    expect(linkImageInput("路径").value).toBe("https://example.com/a.png");
    const remoteReveal = [...linkImageDialog()!.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "在 Finder 中显示",
    )!;
    expect(remoteReveal.disabled).toBe(true);
    remoteReveal.click();
    await settle();
    expect(mocks.revealImage).toHaveBeenCalledOnce();
  });

  it("keeps the link dialog inside the editor host beside a fixed outline", async () => {
    await mountWithSettings({ editorMode: "source", outlineVisible: true });
    await openFile("a.md", "# Heading\n[文字](url)\n");
    await withViewportWidth(1200, async () => {
      const view = editorView();
      const rect = {
        left: 252,
        right: 980,
        top: 60,
        bottom: 700,
        x: 252,
        y: 60,
        width: 728,
        height: 640,
        toJSON() {
          return {};
        },
      };
      const elements = [
        appState.host.querySelector<HTMLElement>("[data-editor-host]")!,
        appState.host.querySelector<HTMLElement>('[aria-label="Markdown 编辑器"]')!,
        view.dom,
        view.scrollDOM,
      ];
      for (const element of elements) {
        vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
          rect as unknown as DOMRect,
        );
      }
      vi.spyOn(view, "coordsAtPos").mockReturnValue({
        left: 950,
        right: 960,
        top: 100,
        bottom: 120,
      });
      view.dispatch({
        selection: { anchor: view.state.doc.toString().indexOf("文字") },
      });
      view.focus();
      pressMod("k", "KeyK", "macos");
      await settle();
      const popup = linkImageDialog()!;
      expect(popup).not.toBeNull();
      expect(popup.style.display).not.toBe("none");
      expect(Number.parseFloat(popup.style.left) + 340).toBeLessThanOrEqual(
        rect.right - 8,
      );
      expect(popup.style.maxWidth).toBe("712px");

      rect.right = 900;
      window.dispatchEvent(new Event("resize"));
      await settle();
      expect(Number.parseFloat(popup.style.left) + 340).toBeLessThanOrEqual(
        rect.right - 8,
      );
      expect(popup.style.maxWidth).toBe("632px");
    });
  });

  it("opens HTTP(S) links from a full Mod-click gesture in every mode without adding a selection", async () => {
    const doc = "[链接](https://example.com/a?x=1&amp;y=2)\n";
    for (const editorMode of ["source", "live", "immersive"] as const) {
      await mountWithSettings({ editorMode });
      await openFile("a.md", doc);
      const view = editorView();
      view.dispatch({ selection: { anchor: 0 } });
      const before = view.state.selection.ranges.length;
      mocks.openExternalURL.mockClear();
      clickEditorSequenceAt(doc.indexOf("链接"), { metaKey: true });
      await settle();
      expect(mocks.openExternalURL).toHaveBeenCalledTimes(1);
      expect(mocks.openExternalURL).toHaveBeenCalledWith(
        "https://example.com/a?x=1&y=2",
      );
      expect(linkImageDialog()).toBeNull();
      expect(view.state.selection.ranges).toHaveLength(before);
      expect(view.state.doc.toString()).toBe(doc);
    }
  });

  it("opens the current link field without committing the draft", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    const doc = "[链接](https://example.com/a)\n";
    await openFile("a.md", doc);
    const view = editorView();
    clickEditorAt(doc.indexOf("链接"));
    await settle();
    expect(linkImageDialog()).not.toBeNull();
    typeLinkImageField("链接", "https://example.com/b?x=1&amp;y=2");
    const open = [...linkImageDialog()!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "打开",
    );
    expect(open).toBeDefined();
    open!.click();
    await settle();
    expect(mocks.openExternalURL).toHaveBeenCalledWith(
      "https://example.com/b?x=1&y=2",
    );
    expect(view.state.doc.toString()).toBe(doc);
    expect(linkImageDialog()).not.toBeNull();
  });

  it("jumps to a current-document heading from the link dialog", async () => {
    await mountWithSettings({ editorMode: "source" });
    const doc = "# 第一节\n\n[跳](#第一节)\n";
    await openFile("a.md", doc);
    const view = editorView();
    view.dispatch({ selection: { anchor: doc.indexOf("跳") } });
    view.focus();
    pressMod("k", "KeyK", "macos");
    await settle();
    const open = [...linkImageDialog()!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "打开",
    )!;
    open.click();
    await settle();
    expect(linkImageDialog()).toBeNull();
    expect(view.state.selection.main.head).toBe(0);
  });

  it("jumps to a workspace heading from the link dialog", async () => {
    await mountWithSettings({ editorMode: "source" });
    await setupWorkspace({
      "a.md": "prefix [跳](b.md#目标) end\n",
      "b.md": "prefix\n\n# 目标\n\nend\n",
    });
    await openPath("/notes/a.md");
    const view = editorView();
    view.dispatch({
      selection: { anchor: view.state.doc.toString().indexOf("跳") },
    });
    view.focus();
    pressMod("k", "KeyK", "macos");
    await settle();
    const open = [...linkImageDialog()!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "打开",
    )!;
    open.click();
    await settle();
    expect(linkImageDialog()).toBeNull();
    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.selection.main.head).toBe(8);
  });

  it("does not open an empty link field", async () => {
    await mountWithSettings({ editorMode: "immersive" });
    const doc = "[链接](https://example.com/a)\n";
    await openFile("a.md", doc);
    clickEditorAt(doc.indexOf("链接"));
    await settle();
    typeLinkImageField("链接", "");
    const open = [...linkImageDialog()!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "打开",
    )!;
    open.click();
    await settle();
    expect(mocks.openExternalURL).not.toHaveBeenCalled();
    expect(linkImageDialog()).not.toBeNull();
    expect(appState.host.textContent).toContain("链接地址为空");
  });

  it("does not open a link during composition and retries after it ends", async () => {
    await mountWithSettings({ editorMode: "source" });
    const doc = "[链接](https://example.com/a)\n";
    await openFile("a.md", doc);
    const view = editorView();
    startDeadKeyComposition(view);
    clickEditorAt(doc.indexOf("链接"), { metaKey: true });
    await settle();
    expect(mocks.openExternalURL).not.toHaveBeenCalled();
    view.contentDOM.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true }),
    );
    await settle();
    clickEditorAt(doc.indexOf("链接"), { metaKey: true });
    await settle();
    expect(mocks.openExternalURL).toHaveBeenCalledWith(
      "https://example.com/a",
    );
  });

  it("keeps a missing-heading dialog open with a clear notice", async () => {
    await mountWithSettings({ editorMode: "source" });
    const doc = "# 目标\n\n[跳](#不存在)\n";
    await openFile("a.md", doc);
    const view = editorView();
    view.dispatch({ selection: { anchor: doc.indexOf("跳") } });
    view.focus();
    pressMod("k", "KeyK", "macos");
    await settle();
    const open = [...linkImageDialog()!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "打开",
    )!;
    open.click();
    await settle();
    expect(linkImageDialog()).not.toBeNull();
    expect(appState.host.textContent).toContain("找不到标题");
  });

  it("keeps a dialog open when heading parsing remains incomplete", async () => {
    await mountWithSettings({ editorMode: "source" });
    const doc = "# 目标\n\n[跳](#目标)\n";
    await openFile("a.md", doc);
    const view = editorView();
    view.dispatch({ selection: { anchor: doc.indexOf("跳") } });
    view.focus();
    pressMod("k", "KeyK", "macos");
    await settle();
    headingMocks.extract
      .mockReturnValueOnce({ headings: [], complete: false })
      .mockReturnValueOnce({ headings: [], complete: false });
    const open = [...linkImageDialog()!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "打开",
    )!;
    open.click();
    await settle();
    await nextTask();
    expect(linkImageDialog()).not.toBeNull();
    expect(appState.host.textContent).toContain("标题仍在解析，请稍后重试");
  });

  it("keeps a full modifier-click gesture on ordinary prose as a multi-selection", async () => {
    await mountWithSettings({ editorMode: "source" });
    await openFile("a.md", "alpha beta\n");
    const view = editorView();
    view.dispatch({ selection: { anchor: 0 } });
    view.focus();
    clickEditorSequenceAt(6, { metaKey: true });
    await settle();
    expect(mocks.openExternalURL).not.toHaveBeenCalled();
    expect(linkImageDialog()).toBeNull();
    expect(view.state.selection.ranges).toHaveLength(2);
  });

  it("drops a late workspace link result after the source document changes", async () => {
    await mountApp();
    await setupWorkspace({
      "a.md": "[去](b.md)\n",
      "b.md": "# B\n",
    });
    await openPath("/notes/a.md");
    const view = editorView();
    const read = deferred<string>();
    mocks.readFile.mockImplementationOnce(() => read.promise);
    clickEditorAt(view.state.doc.toString().indexOf("去"), { metaKey: true });
    await settle();
    view.dispatch({ changes: { from: 0, insert: "X" } });
    read.resolve("# B\n");
    await settle();
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
    expect(
      [...appState.host.querySelectorAll('[role="tab"]')].some((tab) =>
        tab.textContent?.includes("b.md"),
      ),
    ).toBe(false);
  });

  it("opens a workspace Markdown target and its heading", async () => {
    await mountApp();
    await setupWorkspace({
      "a.md": "[去](b.md#目标)\n",
      "b.md": "# 目标\n\nold\n",
    });
    await openPath("/notes/a.md");
    const view = editorView();
    clickEditorAt(view.state.doc.toString().indexOf("去"), { metaKey: true });
    await settle();
    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe("# 目标\n\nold\n");
    expect(editorView().state.selection.main.head).toBe(0);
    expect(mocks.openExternalURL).not.toHaveBeenCalled();
  });

  it("reuses a dirty target tab and finds the heading in its in-memory document", async () => {
    await mountApp();
    await setupWorkspace({
      "a.md": "[去](b.md#目标)\n",
      "b.md": "# 目标\n\nold\n",
    });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    const targetView = editorView();
    targetView.dispatch({
      selection: { anchor: targetView.state.doc.length },
    });
    typeIntoEditor("dirty");
    tabNamed("a.md").click();
    await settle();
    const view = editorView();
    clickEditorAt(view.state.doc.toString().indexOf("去"), { metaKey: true });
    await settle();
    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe("# 目标\n\nold\ndirty");
    expect(editorView().state.selection.main.head).toBe(0);
  });

  it("reuses an authorized dirty single target and finds its heading", async () => {
    await mountApp();
    mocks.acceptSingleFile.mockResolvedValue({
      path: "/notes/b.md",
      name: "b.md",
    });
    mocks.readSingleFile.mockResolvedValue("# B\n\nend\n");
    appState.pendingFiles = ["/notes/b.md"];
    appState.openHandler?.();
    await settle();
    dialogButton("只打开这个文件").click();
    await settle();
    const singleView = editorView();
    singleView.dispatch({ selection: { anchor: singleView.state.doc.length } });
    typeIntoEditor("dirty");
    await setupWorkspace({
      "a.md": "[去](b.md#b)\n",
      "b.md": "# disk\n",
    });
    const row = appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]');
    if (!row) throw new Error("workspace a.md row not found");
    row.click();
    await settle();
    const readCount = mocks.readFile.mock.calls.length;
    const view = editorView();
    clickEditorAt(view.state.doc.toString().indexOf("去"), { metaKey: true });
    await settle();
    expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
    expect(editorView().state.doc.toString()).toBe("# B\n\nend\ndirty");
    expect(mocks.readFile.mock.calls.length).toBe(readCount);
    expect(editorView().state.selection.main.head).toBe(0);
  });

  it("does not activate a pending workspace link after the dialog is cancelled", async () => {
    await mountApp();
    await setupWorkspace({
      "a.md": "[去](b.md)\n",
      "b.md": "# B\n",
    });
    await openPath("/notes/a.md");
    const view = editorView();
    view.dispatch({ selection: { anchor: 2 } });
    view.focus();
    pressMod("k", "KeyK", "macos");
    await settle();
    const read = deferred<string>();
    mocks.readFile.mockImplementationOnce(() => read.promise);
    const open = [...linkImageDialog()!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "打开",
    )!;
    open.click();
    expect(mocks.readFile).toHaveBeenLastCalledWith("b.md");
    pressEscape(linkImageInput("链接"));
    await settle();
    expect(linkImageDialog()).toBeNull();
    read.resolve("# B\n");
    await settle();
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
    expect(
      [...appState.host.querySelectorAll('[role="tab"]')].some((tab) =>
        tab.textContent?.includes("b.md"),
      ),
    ).toBe(false);
  });

  it("does not activate a pending workspace link after its dialog field changes", async () => {
    await mountApp();
    await setupWorkspace({
      "a.md": "[去](b.md)\n",
      "b.md": "# B\n",
    });
    await openPath("/notes/a.md");
    const view = editorView();
    view.dispatch({ selection: { anchor: 2 } });
    view.focus();
    pressMod("k", "KeyK", "macos");
    await settle();
    const read = deferred<string>();
    mocks.readFile.mockImplementationOnce(() => read.promise);
    const open = [...linkImageDialog()!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "打开",
    )!;
    open.click();
    typeLinkImageField("链接", "different.md");
    read.resolve("# B\n");
    await settle();
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
    expect(linkImageDialog()).not.toBeNull();
    expect(
      [...appState.host.querySelectorAll('[role="tab"]')].some((tab) =>
        tab.textContent?.includes("b.md"),
      ),
    ).toBe(false);
  });

  it("does not close a replacement dialog when an older pending link resolves", async () => {
    await mountApp();
    await setupWorkspace({
      "a.md": "[去](b.md)\n",
      "b.md": "# B\n",
    });
    await openPath("/notes/a.md");
    const view = editorView();
    view.dispatch({ selection: { anchor: 2 } });
    view.focus();
    pressMod("k", "KeyK", "macos");
    await settle();
    const read = deferred<string>();
    mocks.readFile.mockImplementationOnce(() => read.promise);
    [...linkImageDialog()!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "打开",
    )!.click();
    pressEscape(linkImageInput("链接"));
    await settle();
    pressMod("k", "KeyK", "macos");
    await settle();
    const replacement = linkImageDialog()!;
    read.resolve("# B\n");
    await settle();
    expect(linkImageDialog()).toBe(replacement);
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
  });

  it("does not publish a stale external-link error after tab navigation", async () => {
    await mountApp();
    await setupWorkspace({
      "a.md": "[去](https://example.com)\n",
      "b.md": "# B\n",
    });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    tabNamed("a.md").click();
    await settle();
    const pending = deferred<void>();
    mocks.openExternalURL.mockImplementationOnce(() => pending.promise);
    clickEditorAt(2, { metaKey: true });
    tabNamed("b.md").click();
    await settle();
    tabNamed("a.md").click();
    await settle();
    pending.reject(new Error("stale external failure"));
    await settle();
    expect(appState.host.textContent).not.toContain("stale external failure");
  });

  it("does not activate an older pending link after a newer navigation", async () => {
    await mountApp();
    await setupWorkspace({
      "a.md": "[旧](b.md) [新](https://example.com)\n",
      "b.md": "# B\n",
    });
    await openPath("/notes/a.md");
    const view = editorView();
    view.dispatch({ selection: { anchor: 0 } });
    view.focus();
    const read = deferred<string>();
    mocks.readFile.mockImplementationOnce(() => read.promise);
    mocks.openExternalURL.mockClear();
    clickEditorAt(view.state.doc.toString().indexOf("旧"), { metaKey: true });
    await settle();
    expect(mocks.readFile).toHaveBeenLastCalledWith("b.md");
    clickEditorAt(view.state.doc.toString().indexOf("新"), { metaKey: true });
    await settle();
    expect(mocks.openExternalURL).toHaveBeenCalledWith(
      "https://example.com",
    );
    read.resolve("# B\n");
    await settle();
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
    expect(
      [...appState.host.querySelectorAll('[role="tab"]')].some((tab) =>
        tab.textContent?.includes("b.md"),
      ),
    ).toBe(false);
  });

  it("does not publish a stale external-link error after the root changes", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "[去](https://example.com)\n" });
    await openPath("/notes/a.md");
    const view = editorView();
    const pending = deferred<void>();
    mocks.openExternalURL.mockImplementationOnce(() => pending.promise);
    clickEditorAt(view.state.doc.toString().indexOf("去"), { metaKey: true });
    mocks.pickFolder.mockResolvedValue({ path: "/other", canceled: false });
    mocks.openFolder.mockResolvedValue(folder("/other", 2));
    sidebarButton("切换文件夹").click();
    await settle();
    dialogButton("切换").click();
    await settle();
    pending.reject(new Error("stale root failure"));
    await settle();
    expect(appState.host.textContent).not.toContain("stale root failure");
  });

  it("does not move the caret after cancelling a heading retry", async () => {
    await mountWithSettings({ editorMode: "source" });
    const doc = "# 目标\n\n[跳](#目标)\n";
    await openFile("a.md", doc);
    const view = editorView();
    const caret = doc.indexOf("跳");
    view.dispatch({ selection: { anchor: caret } });
    view.focus();
    pressMod("k", "KeyK", "macos");
    await settle();
    headingMocks.extract.mockReturnValueOnce({
      headings: [],
      complete: false,
    });
    [...linkImageDialog()!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "打开",
    )!.click();
    pressEscape(linkImageInput("链接"));
    await settle();
    await nextTask();
    expect(view.state.selection.main.head).toBe(caret);
    expect(appState.host.textContent).not.toContain("找不到标题");
  });

  it("keeps a replacement popup and caret after a non-dialog heading retry", async () => {
    await mountWithSettings({ editorMode: "source" });
    const doc = "# 目标\n\n[跳](#目标)\n";
    await openFile("a.md", doc);
    const view = editorView();
    const caret = doc.indexOf("跳");
    view.dispatch({ selection: { anchor: caret } });
    view.focus();
    headingMocks.extract.mockReturnValueOnce({
      headings: [],
      complete: false,
    });
    clickEditorSequenceAt(caret, { metaKey: true });
    pressMod("k", "KeyK", "macos");
    await settle();
    const replacement = linkImageDialog();
    expect(replacement).not.toBeNull();
    typeLinkImageField("链接", "https://example.com/new-draft");
    await nextTask();
    await settle();
    expect(view.state.selection.main.head).toBe(caret);
    expect(linkImageDialog()).toBe(replacement);
    expect(linkImageInput("链接").value).toBe(
      "https://example.com/new-draft",
    );
  });

  it("drops a non-dialog file read after the source editor view is rebuilt", async () => {
    await mountApp();
    await setupWorkspace({
      "a.md": "[去](b.md)\n",
      "b.md": "# B\n",
    });
    await openPath("/notes/a.md");
    const view = editorView();
    const read = deferred<string>();
    mocks.readFile.mockImplementationOnce(() => read.promise);
    clickEditorSequenceAt(2, { metaKey: true });
    expect(mocks.readFile).toHaveBeenLastCalledWith("b.md");
    await appSetupState().mountActive(false);
    await settle();
    expect(editorView()).not.toBe(view);
    expect(editorView().state.doc.toString()).toBe(view.state.doc.toString());
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
    read.resolve("# B\n");
    await settle();
    expect(tabNamed("a.md").getAttribute("aria-selected")).toBe("true");
    expect(
      [...appState.host.querySelectorAll('[role="tab"]')].some((tab) =>
        tab.textContent?.includes("b.md"),
      ),
    ).toBe(false);
  });

  it.each(["popup-cycle", "source-rebuild"])(
    "drops a stale heading intent when an ordinary open joins its pending read: %s",
    async (invalidate) => {
      await mountWithSettings({ editorMode: "source" });
      const target = "prefix\n\n# 目标\n\nend\n";
      await setupWorkspace({
        "a.md": "[去](b.md#目标)\n",
        "b.md": target,
      });
      await openPath("/notes/a.md");
      const source = editorView();
      source.focus();
      const read = deferred<string>();
      mocks.readFile.mockImplementationOnce(() => read.promise);
      clickEditorSequenceAt(2, { metaKey: true });
      expect(mocks.readFile).toHaveBeenLastCalledWith("b.md");
      if (invalidate === "popup-cycle") {
        pressMod("k", "KeyK", "macos");
        await settle();
        expect(linkImageDialog()).not.toBeNull();
        typeLinkImageField("链接", "https://example.com/new-owner");
        pressEscape(linkImageInput("链接"));
        await settle();
        expect(linkImageDialog()).toBeNull();
      } else {
        await appSetupState().mountActive(false);
        await settle();
        expect(editorView()).not.toBe(source);
        expect(editorView().state.doc.toString()).toBe(
          source.state.doc.toString(),
        );
      }
      const targetRow = appState.host.querySelector<HTMLElement>(
        '[data-tree-path="b.md"]',
      );
      expect(targetRow).not.toBeNull();
      targetRow!.click();
      await settle();
      expect(
        mocks.readFile.mock.calls.filter(([path]) => path === "b.md"),
      ).toHaveLength(1);
      read.resolve(target);
      await settle();
      expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
      expect(editorView().state.doc.toString()).toBe(target);
      expect(editorView().state.selection.main.head).toBe(0);
    },
  );

  it.each(["existing", "pending"] as const)(
    "allows an owned deferred heading handoff: %s",
    async (mode) => {
      await mountWithSettings({ editorMode: "source" });
      const target = "prefix\n\n# 目标\n\nend\n";
      await setupWorkspace({
        "a.md": "[去](b.md#目标)\n",
        "b.md": target,
      });
      await openPath("/notes/a.md");
      if (mode === "existing") {
        await openPath("/notes/b.md");
        tabNamed("a.md").click();
        await settle();
      }
      const read = deferred<string>();
      if (mode === "pending") {
        mocks.readFile.mockImplementationOnce(() => read.promise);
      }
      clickEditorSequenceAt(2, { metaKey: true });
      if (mode === "pending") read.resolve(target);
      await settle();
      expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
      expect(editorView().state.selection.main.head).toBe(8);
    },
  );

  it.each(["existing", "pending"] as const)(
    "keeps a newer ordinary same-file open after handoff: %s",
    async (mode) => {
      await mountWithSettings({ editorMode: "source" });
      const target = "prefix\n\n# 目标\n\nend\n";
      await setupWorkspace({
        "a.md": "[去](b.md#目标)\n",
        "b.md": target,
      });
      await openPath("/notes/a.md");
      if (mode === "existing") {
        await openPath("/notes/b.md");
        tabNamed("a.md").click();
        await settle();
      }
      const read = deferred<string>();
      if (mode === "pending") {
        mocks.readFile.mockImplementationOnce(() => read.promise);
      }
      clickEditorSequenceAt(2, { metaKey: true });
      if (mode === "pending") {
        read.resolve(target);
        await Promise.resolve();
      }
      await nextTick();
      expect(tabNamed("b.md").getAttribute("aria-selected")).toBe("true");
      expect(editorView().state.selection.main.head).toBe(0);
      appState.host.querySelector<HTMLElement>('[data-tree-path="b.md"]')!.click();
      await settle();
      expect(editorView().state.selection.main.head).toBe(0);
    },
  );

  it.each(["popup-cycle", "view-rebuild", "target-edit"] as const)(
    "drops a changed target after handoff: %s",
    async (change) => {
      await mountWithSettings({ editorMode: "source" });
      const target = "prefix\n\n# 目标\n\nend\n";
      await setupWorkspace({
        "a.md": "[去](b.md#目标)\n",
        "b.md": target,
      });
      await openPath("/notes/a.md");
      await openPath("/notes/b.md");
      tabNamed("a.md").click();
      await settle();
      clickEditorSequenceAt(2, { metaKey: true });
      await nextTick();
      expect(editorView().state.selection.main.head).toBe(0);
      if (change === "popup-cycle") {
        pressMod("k", "KeyK", "macos");
        expect(appSetupState().linkImageEditor).not.toBeNull();
        pressEscape(editorView().contentDOM);
        expect(appSetupState().linkImageEditor).toBeNull();
      } else if (change === "view-rebuild") {
        await appSetupState().mountActive(false);
      } else {
        typeIntoEditor("X");
      }
      await settle();
      expect(editorView().state.selection.main.head).toBe(
        change === "target-edit" ? 1 : 0,
      );
    },
  );

  it("retries an incomplete heading parse once before declaring it missing", async () => {
    await mountWithSettings({ editorMode: "source" });
    const doc = "# 目标\n\n[跳](#目标)\n";
    await openFile("a.md", doc);
    const view = editorView();
    view.dispatch({ selection: { anchor: doc.indexOf("跳") } });
    view.focus();
    pressMod("k", "KeyK", "macos");
    await settle();
    headingMocks.extract
      .mockReturnValueOnce({ headings: [], complete: false })
      .mockReturnValueOnce({
        headings: [{ level: 1, text: "目标", position: 0, line: 1 }],
        complete: true,
      });
    const open = [...linkImageDialog()!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "打开",
    )!;
    open.click();
    await settle();
    await nextTask();
    expect(linkImageDialog()).toBeNull();
    expect(view.state.selection.main.head).toBe(0);
  });

  it("cancels a pending fragment jump if IME composition starts before the scanner loads", async () => {
    await mountApp();
    const doc = "# 目标\n\n[跳](#目标)\n";
    await openFile("a.md", doc);
    const view = editorView();
    const caret = doc.indexOf("跳");
    view.dispatch({ selection: { anchor: caret } });
    view.focus();
    const pendingLoad = deferred<void>();
    headingMocks.pending.mockReturnValue(pendingLoad.promise);
    headingMocks.extract.mockReturnValueOnce({ headings: [], complete: false });
    try {
      clickEditorSequenceAt(caret, { metaKey: true });
      await settle();
      view.contentDOM.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true }),
      );
      headingMocks.pending.mockReturnValue(null);
      pendingLoad.resolve();
      await settle();

      expect(view.state.selection.main.head).toBe(caret);
    } finally {
      if (headingMocks.actualExtract) {
        headingMocks.extract.mockImplementation(headingMocks.actualExtract);
      }
      if (headingMocks.actualPending) {
        headingMocks.pending.mockImplementation(headingMocks.actualPending);
      }
    }
  });

  it("exits cleanly and restores tree focus without error status when canceling the reference rename dialog", async () => {
    await mountApp();
    mocks.listFiles.mockResolvedValue(["a.md", "b.md"]);
    appState.tree = [entry("a.md", "a.md"), entry("b.md", "b.md")];
    const contents: Record<string, string> = {
      "a.md": "# A\n",
      "b.md": "[A](a.md)\n",
    };
    mocks.readFile.mockImplementation(async (rel: string) => contents[rel] ?? "");
    await openFolder();

    mocks.popupNativeMenu.mockResolvedValue("rename");
    const rowA = appState.host.querySelector<HTMLElement>('[data-tree-path="a.md"]')!;
    rowA.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    await settle();
    const input = appState.host.querySelector<HTMLInputElement>('input[aria-label="重命名"]')!;
    input.value = "renamed.md";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    pressEnter(input);
    await settle();

    expect(dialog()?.textContent).toContain("重命名并更新引用");
    dialogButton("取消").click();
    await settle();

    expect(mocks.renameEntryWithReferences).not.toHaveBeenCalled();
    expect(appState.host.querySelector('input[aria-label="重命名"]')).toBeNull();
    expect(appState.host.textContent).not.toContain("操作失败：已取消重命名");
    expect(document.activeElement).toBe(
      appState.host.querySelector('[data-tree-path="a.md"]'),
    );
  });

  it("guards dirty tabs before renaming into hidden or node_modules directories and suppresses link rewrites to hidden directories", async () => {
    await mountApp();
    mocks.listFiles.mockResolvedValue(["notes/a.md", "b.md"]);
    appState.tree = [
      entry("notes", "notes", { isDir: true }),
      entry("b.md", "b.md"),
    ];
    const contents: Record<string, string> = {
      "notes/a.md": "# A\n",
      "b.md": "[A](notes/a.md)\n",
    };
    mocks.readFile.mockImplementation(async (rel: string) => contents[rel] ?? "");
    mocks.listDirectory.mockImplementation(async (rel: string) => ({
      path: rel,
      entries:
        rel === "."
          ? appState.tree
          : rel === "notes"
            ? [entry("a.md", "notes/a.md")]
            : [],
    }));
    await openFolder();

    await openPath("/notes/notes/a.md");
    replaceEditorText("# A dirty\n");

    mocks.popupNativeMenu.mockResolvedValue("rename");
    const treeRow = () =>
      appState.host.querySelector<HTMLElement>('[data-tree-path="notes"]')!;
    treeRow().dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    await settle();
    let input = appState.host.querySelector<HTMLInputElement>('input[aria-label="重命名"]')!;
    input.value = ".notes";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    pressEnter(input);
    await settle();

    expect(dialog()?.textContent).toContain("未保存的更改将被丢弃");
    pressEscape(document);
    await settle();

    expect(mocks.renameEntryWithReferences).not.toHaveBeenCalled();
    expect(appState.host.textContent).not.toContain("操作失败");
    expect(appState.host.querySelector('input[aria-label="重命名"]')).toBeNull();
    expect(document.activeElement).toBe(treeRow());
    expect(editorView().state.doc.toString()).toBe("# A dirty\n");

    mocks.popupNativeMenu.mockResolvedValue("rename");
    treeRow().dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    await settle();
    input = appState.host.querySelector<HTMLInputElement>('input[aria-label="重命名"]')!;
    input.value = "NODE_MODULES";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    pressEnter(input);
    await settle();

    dialogButton("放弃更改并重命名").click();
    await settle();

    expect(dialog()).toBeNull();
    expect(mocks.renameEntryWithReferences).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "notes",
        name: "NODE_MODULES",
        updates: [],
      }),
    );
    expect(appSetupState().tabs).toHaveLength(0);
  });

  it("keeps dotfile markdown tabs editable with unsaved edits and rewrites references when renaming a visible parent folder or file to dotfile markdown", async () => {
    vi.useFakeTimers();
    await mountApp();
    mocks.listFiles.mockResolvedValue(["notes/.draft.md", "a.md", "index.md"]);
    appState.tree = [
      entry("notes", "notes", { isDir: true }),
      entry("a.md", "a.md"),
      entry("index.md", "index.md"),
    ];
    const contents: Record<string, string> = {
      "notes/.draft.md": "# Draft\n",
      "a.md": "# A\n",
      "index.md": "[Draft](notes/.draft.md) [A](a.md)\n",
    };
    mocks.readFile.mockImplementation(async (rel: string) => contents[rel] ?? "");
    mocks.listDirectory.mockImplementation(async (rel: string) => ({
      path: rel,
      entries:
        rel === "."
          ? appState.tree
          : rel === "notes"
            ? [entry(".draft.md", "notes/.draft.md")]
            : rel === "archive"
              ? [entry(".draft.md", "archive/.draft.md")]
              : [],
    }));
    await openFolder();

    await openPath("/notes/notes/.draft.md");
    replaceEditorText("# Draft unsaved\n");

    mocks.popupNativeMenu.mockResolvedValue("rename");
    appState.host
      .querySelector<HTMLElement>('[data-tree-path="notes"]')!
      .dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    await settle();
    let input = appState.host.querySelector<HTMLInputElement>('input[aria-label="重命名"]')!;
    input.value = "archive";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    pressEnter(input);
    await settle();

    expect(dialog()?.textContent).toContain("重命名并更新引用");
    expect(dialog()?.textContent).not.toContain("未保存的更改将被丢弃");
    appState.tree = [
      entry("archive", "archive", { isDir: true }),
      entry("a.md", "a.md"),
      entry("index.md", "index.md"),
    ];
    contents["archive/.draft.md"] = "# Draft\n";
    delete contents["notes/.draft.md"];
    contents["index.md"] = "[Draft](archive/.draft.md) [A](a.md)\n";
    mocks.listFiles.mockResolvedValue(["archive/.draft.md", "a.md", "index.md"]);
    dialogButton("重命名并更新").click();
    await settle();

    expect(mocks.renameEntryWithReferences).toHaveBeenLastCalledWith(
      expect.objectContaining({
        source: "notes",
        name: "archive",
        updates: [
          {
            path: "index.md",
            content: "[Draft](archive/.draft.md) [A](a.md)\n",
          },
        ],
      }),
    );
    const draftTab = appSetupState().tabs.find(
      (tab: { path: string }) => tab.path === "archive/.draft.md",
    );
    expect(draftTab?.kind).toBe("workspace");
    expect(draftTab?.text).toBe("# Draft unsaved\n");
    expect(editorView().state.doc.toString()).toBe("# Draft unsaved\n");

    await openPath("/notes/a.md");
    replaceEditorText("# A unsaved\n");
    mocks.popupNativeMenu.mockResolvedValue("rename");
    appState.host
      .querySelector<HTMLElement>('[data-tree-path="a.md"]')!
      .dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    await settle();
    input = appState.host.querySelector<HTMLInputElement>('input[aria-label="重命名"]')!;
    input.value = ".a.md";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    pressEnter(input);
    await settle();

    expect(dialog()?.textContent).toContain("重命名并更新引用");
    expect(dialog()?.textContent).not.toContain("未保存的更改将被丢弃");
    appState.tree = [
      entry("archive", "archive", { isDir: true }),
      entry(".a.md", ".a.md"),
      entry("index.md", "index.md"),
    ];
    contents[".a.md"] = "# A\n";
    delete contents["a.md"];
    contents["index.md"] = "[Draft](archive/.draft.md) [A](.a.md)\n";
    mocks.listFiles.mockResolvedValue(["archive/.draft.md", ".a.md", "index.md"]);
    dialogButton("重命名并更新").click();
    await settle();

    expect(mocks.renameEntryWithReferences).toHaveBeenLastCalledWith(
      expect.objectContaining({
        source: "a.md",
        name: ".a.md",
        updates: [
          {
            path: "index.md",
            content: "[Draft](archive/.draft.md) [A](.a.md)\n",
          },
        ],
      }),
    );
    const dotATab = appSetupState().tabs.find(
      (tab: { path: string }) => tab.path === ".a.md",
    );
    expect(dotATab?.kind).toBe("workspace");
    expect(dotATab?.text).toBe("# A unsaved\n");

    await vi.advanceTimersByTimeAsync(1_500);
    await settle();
    expect(mocks.saveWorkspaceTabs.mock.calls.at(-1)?.[3]).toEqual([
      ".a.md",
      "archive/.draft.md",
    ]);
  });
});
