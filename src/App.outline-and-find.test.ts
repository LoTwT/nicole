import {
  appState,
  closePalette,
  defaultSettings,
  deferred,
  dialog,
  dialogButton,
  dispatchKey,
  EditorView,
  editorView,
  findButton,
  findInput,
  findPanel,
  findReplaceInput,
  mocks,
  mountApp,
  mountAppWithApi,
  mountWithSettings,
  nextTask,
  openFile,
  openPath,
  outlineHeadingButtons,
  outlineHeadingTexts,
  outlinePanel,
  outlineToggle,
  paletteInput,
  paletteOffers,
  pressAppShortcut,
  pressEscape,
  pressMod,
  pressPaletteShortcut,
  pressSidebarShortcut,
  pressWindowKey,
  queryPaletteInput,
  replaceEditorText,
  resizeTo,
  selectPaletteOption,
  settle,
  setupAppTestHarness,
  setupWorkspace,
  slashMenuElement,
  startDeadKeyComposition,
  tabNamed,
  typeFind,
  typePalette,
  typeSlashAtEnd,
  withViewportWidth,
} from "./test-app-harness";
import { OUTLINE_FIXED_MIN_WIDTH } from "./app/outline";
import { DEFAULT_SIDEBAR_WIDTH } from "./components/AppSidebar.vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

setupAppTestHarness();

async function openEditorFind() {
  editorView().focus();
  pressMod("f", "KeyF", "macos");
  await settle();
}

const pressOutlineShortcut = (target: EventTarget = window) =>
  dispatchKey(target, "o", { ctrlKey: true, metaKey: true });

async function pointerDownOutside(target: EventTarget) {
  target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
  await settle();
}

async function finishPointerOutside(
  target: EventTarget,
  options: { blurActive?: boolean; focus?: HTMLElement; includeClick?: boolean } = {},
) {
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  if (options.blurActive && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
  options.focus?.focus();
  target.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true }));
  if (options.includeClick !== false) {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  }
  await nextTask();
}

describe("outline panel", () => {
  it("enables the outline only for an active Markdown tab", async () => {
    const assertOutlineOffered = async (expected: boolean) => {
      pressPaletteShortcut("P");
      await settle();
      expect(paletteOffers("显示或隐藏大纲")).toBe(expected);
      await closePalette();
    };

    await mountApp();
    expect(outlineToggle()).toBeNull();
    await assertOutlineOffered(false);

    await setupWorkspace({ "a.md": "# A\n\n## 一\n", "cover.png": "" });
    expect(outlineToggle()).not.toBeNull();
    expect(outlineToggle()!.disabled).toBe(true);
    expect(outlineToggle()!.getAttribute("aria-expanded")).toBe("false");
    await assertOutlineOffered(false);

    await openPath("/notes/cover.png");
    await vi.waitFor(() =>
      expect(appState.host.querySelector("[data-image-preview]")).not.toBeNull(),
    );
    await settle();
    expect(outlineToggle()!.disabled).toBe(true);
    expect(outlinePanel()).toBeNull();
    await assertOutlineOffered(false);

    await openPath("/notes/a.md");
    expect(outlineToggle()!.disabled).toBe(false);
    await assertOutlineOffered(true);
  });

  it("restores a fixed outline and persists wide-layout toggles", async () => {
    await withViewportWidth(1100, async () => {
      await mountWithSettings({ outlineVisible: true });
      await openFile("a.md", "# 文章\n\n## 一\n\n### 二\n");

      const toggle = outlineToggle()!;
      expect(toggle.disabled).toBe(false);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(outlinePanel()?.dataset.placement).toBe("fixed");
      expect(outlinePanel()?.getAttribute("aria-label")).toBe("大纲");
      expect(outlineHeadingTexts()).toEqual(["一", "二"]);
      expect(mocks.setOutlineVisible).not.toHaveBeenCalled();

      toggle.click();
      await settle();
      expect(outlinePanel()).toBeNull();
      expect(mocks.setOutlineVisible).toHaveBeenLastCalledWith(false);
      expect(outlineToggle()!.getAttribute("aria-expanded")).toBe("false");

      outlineToggle()!.click();
      await settle();
      expect(outlinePanel()?.dataset.placement).toBe("fixed");
      expect(mocks.setOutlineVisible).toHaveBeenLastCalledWith(true);
    });
  });

  it("refreshes a remounted fixed outline after a real dead-key composition", async () => {
    await withViewportWidth(1100, async () => {
      await mountWithSettings({ outlineVisible: true });
      await openFile("a.md", "# 文章\n\n## 第一节\n");
      expect(outlineHeadingTexts()).toEqual(["第一节"]);

      vi.useFakeTimers();
      await resizeTo(1000);
      expect(outlinePanel()).toBeNull();

      const view = editorView();
      startDeadKeyComposition(view);
      expect(view.compositionStarted).toBe(true);
      expect(view.composing).toBe(false);
      view.dispatch({ changes: { from: view.state.doc.length, insert: "\n## 第二节\n" } });
      await settle();
      await resizeTo(1100);
      expect(outlinePanel()?.dataset.placement).toBe("fixed");
      expect(outlineHeadingTexts()).toEqual([]);

      await vi.advanceTimersByTimeAsync(20);
      expect(view.compositionStarted).toBe(false);
      expect(view.composing).toBe(false);
      await vi.advanceTimersByTimeAsync(279);
      await settle();
      expect(outlineHeadingTexts()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await settle();
      expect(outlineHeadingTexts()).toEqual(["第一节", "第二节"]);
    });
  });

  it("keeps a fixed outline open beside find", async () => {
    await withViewportWidth(1100, async () => {
      await mountWithSettings({ outlineVisible: true });
      await openFile("a.md", "# 文章\n\n## 一\n");
      expect(outlinePanel()?.dataset.placement).toBe("fixed");

      await openEditorFind();
      expect(findPanel()).not.toBeNull();
      expect(outlinePanel()?.dataset.placement).toBe("fixed");

      pressEscape(findInput());
      await settle();
      expect(findPanel()).toBeNull();
      expect(outlinePanel()?.dataset.placement).toBe("fixed");
    });
  });

  it("keeps the floating outline and find mutually exclusive", async () => {
    await mountApp();
    await openFile("a.md", "# A\n\n## 一\n");
    await withViewportWidth(800, async () => {
      await openEditorFind();
      expect(findPanel()).not.toBeNull();

      outlineToggle()!.click();
      await settle();
      expect(findPanel()).toBeNull();
      expect(outlinePanel()).not.toBeNull();
      expect(outlinePanel()?.contains(document.activeElement)).toBe(true);

      pressEscape();
      await settle();
      expect(outlinePanel()).toBeNull();

      outlineToggle()!.click();
      await settle();
      expect(outlinePanel()).not.toBeNull();
      await openEditorFind();
      expect(outlinePanel()).toBeNull();
      expect(findPanel()).not.toBeNull();

      pressEscape(findInput());
      await settle();
      expect(findPanel()).toBeNull();
      expect(outlinePanel()).toBeNull();
    });
  });

  it("hands Esc from slash to find without reopening the floating outline", async () => {
    await mountApp();
    await openFile("a.md", "hello\n");
    await withViewportWidth(800, async () => {
      outlineToggle()!.click();
      await settle();
      expect(outlinePanel()).not.toBeNull();

      await openEditorFind();
      expect(findPanel()).not.toBeNull();
      expect(outlinePanel()).toBeNull();

      editorView().focus();
      typeSlashAtEnd();
      await settle();
      expect(slashMenuElement()).not.toBeNull();
      expect(outlinePanel()).toBeNull();

      pressEscape(editorView().contentDOM);
      await settle();
      expect(slashMenuElement()).toBeNull();
      expect(findPanel()).not.toBeNull();

      pressEscape(editorView().contentDOM);
      await settle();
      expect(findPanel()).toBeNull();
      expect(outlinePanel()).toBeNull();
    });
  });

  it("uses content width for the breakpoint and keeps the overlay temporary", async () => {
    await withViewportWidth(1100, async () => {
      await mountWithSettings();
      await openFile("a.md", "# 文章\n\n## 一\n\n### 二\n");

      outlineToggle()!.click();
      await settle();
      expect(outlinePanel()?.dataset.placement).toBe("fixed");
      expect(mocks.setOutlineVisible).toHaveBeenLastCalledWith(true);

      await resizeTo(DEFAULT_SIDEBAR_WIDTH + OUTLINE_FIXED_MIN_WIDTH - 2);
      expect(outlinePanel()).toBeNull();
      expect(mocks.setOutlineVisible).toHaveBeenCalledTimes(1);

      outlineToggle()!.click();
      await settle();
      expect(outlinePanel()?.dataset.placement).toBe("floating");
      expect(outlinePanel()?.contains(document.activeElement)).toBe(true);
      expect(mocks.setOutlineVisible).toHaveBeenCalledTimes(1);
      expect(outlineToggle()!.getAttribute("aria-expanded")).toBe("true");

      pressEscape();
      await settle();
      expect(outlinePanel()).toBeNull();
      expect(editorView().dom.contains(document.activeElement)).toBe(true);
      expect(mocks.setOutlineVisible).toHaveBeenCalledTimes(1);

      outlineToggle()!.click();
      await settle();
      await pointerDownOutside(document.body);
      await finishPointerOutside(document.body, { includeClick: false });
      expect(outlinePanel()).toBeNull();

      outlineToggle()!.click();
      await settle();
      expect(outlinePanel()?.dataset.placement).toBe("floating");
      await resizeTo(1100);
      expect(outlinePanel()?.dataset.placement).toBe("fixed");
      expect(mocks.setOutlineVisible).toHaveBeenCalledTimes(1);

      await resizeTo(1000);
      expect(outlinePanel()).toBeNull();
      outlineToggle()!.click();
      await settle();
      expect(outlinePanel()?.dataset.placement).toBe("floating");
      pressSidebarShortcut();
      await settle();
      expect(appState.host.querySelector('aside[aria-label="侧栏"]')).toBeNull();
      expect(outlinePanel()?.dataset.placement).toBe("floating");
      expect(mocks.setOutlineVisible).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps the compact mode menu and floating outline mutually exclusive", async () => {
    await mountApp();
    await openFile("a.md", "# A\n\n## 一\n");
    await withViewportWidth(700, async () => {
      const modeButton = appState.host.querySelector<HTMLButtonElement>(
        'button[aria-haspopup="menu"]',
      )!;
      expect(modeButton).not.toBeNull();
      const modeMenu = () => appState.host.querySelector('[role="menu"]');
      modeButton.click();
      await settle();
      expect(modeMenu()).not.toBeNull();
      appState.host
        .querySelector<HTMLButtonElement>('[role="menu"] [role="menuitemradio"]')!
        .focus();

      pressOutlineShortcut();
      await settle();
      expect(modeMenu()).toBeNull();
      expect(outlinePanel()).not.toBeNull();
      expect(outlinePanel()!.contains(document.activeElement)).toBe(true);

      pressEscape();
      await settle();
      expect(outlinePanel()).toBeNull();
      expect(document.activeElement).toBe(outlineToggle());

      modeButton.click();
      await settle();
      expect(modeMenu()).not.toBeNull();
      outlineToggle()!.click();
      await settle();
      expect(modeMenu()).toBeNull();
      expect(outlinePanel()).not.toBeNull();

      modeButton.click();
      await settle();
      expect(modeMenu()).not.toBeNull();
      pressPaletteShortcut("P");
      await settle();
      expect(modeMenu()).toBeNull();
      typePalette("大纲");
      await settle();
      await selectPaletteOption("显示或隐藏大纲");
      expect(queryPaletteInput()).toBeNull();
      expect(modeMenu()).toBeNull();
      expect(outlinePanel()).not.toBeNull();

      modeButton.click();
      await settle();
      expect(modeMenu()).not.toBeNull();
      expect(outlinePanel()).toBeNull();
    });
  });

  it("settles focus after the full outside mouse sequence", async () => {
    await mountApp();
    await openFile("a.md", "# A\n\n## 一\n");

    const footer = appState.host.querySelector("footer")!;
    outlineToggle()!.click();
    await settle();
    expect(outlinePanel()).not.toBeNull();
    await pointerDownOutside(footer);
    expect(outlinePanel()).toBeNull();
    expect(editorView().dom.contains(document.activeElement)).toBe(false);
    await finishPointerOutside(footer, { blurActive: true });
    expect(editorView().dom.contains(document.activeElement)).toBe(true);

    const focusTarget = document.createElement("button");
    focusTarget.textContent = "外部控件";
    document.body.append(focusTarget);
    outlineToggle()!.click();
    await settle();
    expect(outlinePanel()).not.toBeNull();
    await pointerDownOutside(focusTarget);
    expect(outlinePanel()).toBeNull();
    expect(editorView().dom.contains(document.activeElement)).toBe(false);
    await finishPointerOutside(focusTarget, { focus: focusTarget });
    expect(document.activeElement).toBe(focusTarget);

    outlineToggle()!.click();
    await settle();
    pressEscape();
    await settle();
    expect(outlinePanel()).toBeNull();
    expect(document.activeElement).toBe(focusTarget);

    outlineToggle()!.click();
    await settle();
    outlineHeadingButtons()[0]!.click();
    await settle();
    expect(outlinePanel()).toBeNull();
    expect(editorView().dom.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(focusTarget);
  });

  it("cancels a pending focus restore when another owner appears", async () => {
    await mountApp();
    await openFile("a.md", "# A\n\n## 一\n");
    const footer = appState.host.querySelector("footer")!;

    outlineToggle()!.click();
    await settle();
    await pointerDownOutside(footer);
    expect(outlinePanel()).toBeNull();
    pressPaletteShortcut("P");
    await settle();
    const input = paletteInput();
    expect(document.activeElement).toBe(input);
    await finishPointerOutside(footer);
    expect(document.activeElement).toBe(input);
    await closePalette();

    outlineToggle()!.click();
    await settle();
    await pointerDownOutside(footer);
    outlineToggle()!.click();
    await settle();
    expect(outlinePanel()).not.toBeNull();
    await finishPointerOutside(footer, { blurActive: true });
    expect(outlinePanel()).not.toBeNull();
    expect(editorView().dom.contains(document.activeElement)).toBe(false);

    await pointerDownOutside(footer);
    appState.app?.unmount();
    appState.app = null;
    await finishPointerOutside(footer, { includeClick: false });
    expect(document.activeElement).toBe(document.body);
  });

  it("jumps from the temporary outline and closes it", async () => {
    await mountApp();
    const doc = "# 文章\n\n## 第一节\n\n正文\n\n### 第二节\n";
    await openFile("a.md", doc);
    outlineToggle()!.click();
    await settle();
    const scroll = vi.spyOn(EditorView, "scrollIntoView");

    outlineHeadingButtons()[1]!.click();
    await settle();

    const position = doc.indexOf("### 第二节");
    expect(editorView().state.selection.main.head).toBe(position);
    expect(scroll).toHaveBeenCalledWith(position, { y: "start", yMargin: 24 });
    expect(outlinePanel()).toBeNull();
    expect(editorView().dom.contains(document.activeElement)).toBe(true);
  });

  it("refreshes on tab switches and external loads without stale timers", async () => {
    await mountApp();
    await setupWorkspace({ "a.md": "# A\n\n## A1\n", "b.md": "# B\n\n## B1\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    tabNamed("a.md").click();
    await settle();
    outlineToggle()!.click();
    await settle();
    expect(outlineHeadingTexts()).toEqual(["A1"]);

    vi.useFakeTimers();
    const view = editorView();
    view.dispatch({ changes: { from: view.state.doc.length, insert: "\n## A2\n" } });
    await settle();
    tabNamed("b.md").click();
    await settle();
    expect(outlineHeadingTexts()).toEqual(["B1"]);

    await vi.advanceTimersByTimeAsync(350);
    await settle();
    expect(outlineHeadingTexts()).toEqual(["B1"]);

    appState.openFileText = "# B2 前言\n\n## B2\n";
    mocks.readFile.mockResolvedValue(appState.openFileText);
    appState.watchEvents?.([{ op: "write", path: "b.md", isDir: false }]);
    await settle();
    expect(outlineHeadingTexts()).toEqual(["B1"]);
    const beforeStaleClick = editorView().state.selection.main;
    outlineHeadingButtons()[0]!.click();
    await settle();
    expect(editorView().state.selection.main.eq(beforeStaleClick)).toBe(true);
    expect(outlinePanel()).not.toBeNull();

    await vi.advanceTimersByTimeAsync(350);
    await settle();
    expect(outlineHeadingTexts()).toEqual(["B2"]);
    outlineHeadingButtons()[0]!.click();
    await settle();
    expect(editorView().state.selection.main.head).toBe(appState.openFileText.indexOf("## B2"));
  });

  it("closes the temporary outline before other overlays and dialogs", async () => {
    await mountApp();
    await openFile("a.md", "# A\n\n## 一\n");
    await withViewportWidth(800, async () => {
      const aside = () => appState.host.querySelector('aside[aria-label="侧栏"]');
      outlineToggle()!.click();
      await settle();
      expect(outlinePanel()).not.toBeNull();
      pressPaletteShortcut("P");
      await settle();
      expect(paletteInput()).not.toBeNull();
      expect(outlinePanel()).toBeNull();
      await closePalette();
      expect(document.activeElement).toBe(outlineToggle());

      outlineToggle()!.click();
      await settle();
      pressSidebarShortcut();
      await settle();
      expect(aside()).not.toBeNull();
      expect(outlinePanel()).toBeNull();

      outlineToggle()!.click();
      await settle();
      expect(outlinePanel()).not.toBeNull();
      pressEscape();
      await settle();
      expect(outlinePanel()).toBeNull();
      expect(aside()).not.toBeNull();

      pressEscape();
      await settle();
      expect(aside()).toBeNull();

      outlineToggle()!.click();
      await settle();
      expect(outlinePanel()).not.toBeNull();
      await openPath("/tmp/offered.md");
      expect(dialog()).not.toBeNull();
      expect(outlinePanel()).toBeNull();
      dialogButton("取消").click();
      await settle();
    });
  });

  it("keeps an outline choice made while settings are still loading", async () => {
    await withViewportWidth(1200, async () => {
      const settings = deferred<Record<string, unknown>>();
      mocks.getSettings.mockImplementation(() => settings.promise);
      await mountAppWithApi();

      mocks.readSingleFile.mockResolvedValue("# Late\n\n## 一\n");
      await appState.exposedApp!.value.openSingleFile("/tmp/late.md", "late.md");
      await settle();
      outlineToggle()!.click();
      await settle();
      expect(outlinePanel()?.dataset.placement).toBe("fixed");
      expect(mocks.setOutlineVisible).toHaveBeenCalledWith(true);

      settings.resolve(
        defaultSettings({
          theme: "dark",
          editorMode: "source",
          outlineVisible: false,
          sidebarWidth: 300,
        }),
      );
      await settle();

      expect(outlinePanel()?.dataset.placement).toBe("fixed");
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(
        (appState.host.firstElementChild as HTMLElement).style.getPropertyValue("--sidebar-width"),
      ).toBe("300px");
      expect(mocks.setOutlineVisible).toHaveBeenCalledTimes(1);
    });
  });

  it("toggles from the palette and beats select-same-word on Windows", async () => {
    mocks.getAppInfo.mockResolvedValue({
      version: "0.0.1",
      os: "windows",
      arch: "x64",
      goVersion: "go1.27",
      homeDir: "C:\\Users\\tester",
    });
    await mountWithSettings();
    await openFile("a.md", "alpha alpha\n\n## 一\n");

    pressWindowKey({ key: "p", ctrlKey: true, shiftKey: true });
    await settle();
    typePalette("大纲");
    await settle();
    await selectPaletteOption("显示或隐藏大纲");
    expect(outlinePanel()).not.toBeNull();
    expect(mocks.setOutlineVisible).not.toHaveBeenCalled();

    pressEscape();
    await settle();
    expect(outlinePanel()).toBeNull();

    const view = editorView();
    view.dispatch({ selection: { anchor: 0 } });
    const selectSameWord = dispatchKey(view.contentDOM, "l", {
      code: "KeyL",
      ctrlKey: true,
      shiftKey: true,
    });
    await settle();

    expect(selectSameWord.defaultPrevented).toBe(true);
    expect(view.state.selection.main.empty).toBe(true);
    expect(view.state.selection.main.head).toBe(0);
    expect(outlinePanel()).not.toBeNull();
  });

  it("toggles the outline from the registered macOS shortcut", async () => {
    await mountApp();
    await openFile("a.md", "# A\n\n## 一\n");
    const first = pressOutlineShortcut();
    await settle();
    expect(first.defaultPrevented).toBe(true);
    expect(outlinePanel()).not.toBeNull();
    expect(outlineToggle()!.getAttribute("aria-expanded")).toBe("true");

    const second = pressOutlineShortcut();
    await settle();
    expect(second.defaultPrevented).toBe(true);
    expect(outlinePanel()).toBeNull();
    expect(outlineToggle()!.getAttribute("aria-expanded")).toBe("false");
  });

  it("offsets the floating outline below the fixed format toolbar so buttons stay unobstructed", async () => {
    await mountWithSettings({
      formatToolbarVisible: true,
      outlineVisible: true,
      showAllFiles: true,
      hideMarkdownExtension: false,
      slashEnabled: { live: true, immersive: true, source: true },
      writingPreferences: {},
    });
    await setupWorkspace({ "a.md": "# 标题\n\n## 第一节\n" });
    await openPath("/notes/a.md");
    await withViewportWidth(640, async () => {
      outlineToggle()!.click();
      await settle();

      const outline = outlinePanel()!;
      expect(outline).not.toBeNull();
      expect(outline.dataset.placement).toBe("floating");
      expect(outline.classList.contains("top-[44px]")).toBe(true);
      expect(outline.classList.contains("top-2")).toBe(false);
    });
  });
});

describe("find and replace", () => {
  beforeEach(mountApp);

  it("opens only the find row, reveals replace and saves the replaced model", async () => {
    vi.useFakeTimers();
    await openFile("a.md", "foo foo\n");
    await openEditorFind();
    expect(findPanel()).not.toBeNull();
    expect(appState.host.querySelector(".cm-panel input")).toBeNull();
    expect(document.activeElement).toBe(findInput());
    expect(findPanel()?.querySelector('input[aria-label="替换为"]')).toBeNull();

    typeFind(findInput(), "foo");
    await settle();
    expect(findPanel()?.textContent).toContain("0/2");
    findButton("下一个匹配").click();
    await settle();
    expect(findPanel()?.textContent).toContain("1/2");

    dispatchKey(findInput(), "f", { code: "KeyF", altKey: true, metaKey: true });
    await settle();
    typeFind(findReplaceInput(), "bar");
    await settle();
    findButton("全部替换").click();
    await settle();
    expect(editorView().state.doc.toString()).toBe("bar bar\n");
    expect(findPanel()?.textContent).toContain("0/0");

    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "bar bar\n", 1);

    pressEscape(findInput());
    await settle();
    expect(findPanel()).toBeNull();
    expect(document.activeElement).toBe(editorView().contentDOM);
  });

  it("closes only the slash menu before the find panel on Escape", async () => {
    await openFile("a.md", "hello\n");
    await openEditorFind();
    expect(findPanel()).not.toBeNull();

    editorView().focus();
    await settle();
    typeSlashAtEnd();
    await settle();
    expect(slashMenuElement()).not.toBeNull();
    expect(findPanel()).not.toBeNull();

    pressEscape(editorView().contentDOM);
    await settle();
    expect(slashMenuElement()).toBeNull();
    expect(findPanel()).not.toBeNull();

    pressEscape(editorView().contentDOM);
    await settle();
    expect(findPanel()).toBeNull();
  });

  it("destroys the panel and its query when switching tabs", async () => {
    await setupWorkspace({ "a.md": "one one\n", "b.md": "two\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    tabNamed("a.md").click();
    await settle();
    await openEditorFind();
    typeFind(findInput(), "one");
    await settle();
    expect(findPanel()?.textContent).toContain("0/2");

    tabNamed("b.md").click();
    await settle();
    expect(findPanel()).toBeNull();
    expect(editorView().contentDOM.querySelectorAll(".cm-searchMatch")).toHaveLength(0);

    await openEditorFind();
    expect(findInput().value).toBe("one");
    expect(findPanel()?.textContent).toContain("0/0");
  });

  it("closes find when the compact mode menu opens and restores its toggle on Escape", async () => {
    await openFile("a.md", "# A\n");
    await withViewportWidth(700, async () => {
      editorView().focus();
      pressSidebarShortcut();
      await settle();
      expect(
        appState.host.querySelector("aside")?.classList.contains("sidebar--overlay"),
      ).toBe(true);
      expect(document.activeElement).toBe(editorView().contentDOM);

      pressMod("f", "KeyF", "macos");
      await settle();
      expect(findPanel()).not.toBeNull();

      const toggle = appState.host.querySelector<HTMLButtonElement>('[aria-label^="编辑模式："]')!;
      toggle.click();
      await settle();

      expect(findPanel()).toBeNull();
      const menu = appState.host.querySelector<HTMLElement>('[role="menu"]');
      expect(menu).not.toBeNull();
      const firstItem = menu!.querySelector<HTMLElement>('[role="menuitemradio"]')!;
      expect(document.activeElement).toBe(firstItem);

      const escape = pressEscape(firstItem);
      await settle();

      expect(escape.defaultPrevented).toBe(true);
      expect(appState.host.querySelector('[role="menu"]')).toBeNull();
      expect(document.activeElement).toBe(toggle);
      expect(appState.host.querySelector("aside")).not.toBeNull();
      expect(findPanel()).toBeNull();

      pressMod("f", "KeyF", "macos");
      await settle();
      expect(appState.host.querySelector('[role="menu"]')).toBeNull();
      expect(findPanel()).not.toBeNull();
      expect(document.activeElement).toBe(findInput());
    });
  });

  it("opens the command, file and heading palettes from the find inputs", async () => {
    await openFile("a.md", "foo\n");
    for (const [key, shiftKey, source] of [
      ["p", false, "find"],
      ["P", true, "replace"],
      ["O", true, "find"],
    ] as const) {
      await openEditorFind();
      let target = findInput();
      if (source === "replace") {
        dispatchKey(target, "f", { code: "KeyF", altKey: true, metaKey: true });
        await settle();
        target = findReplaceInput();
      }
      target.focus();
      dispatchKey(target, key, { metaKey: true, shiftKey });
      await settle();

      expect(findPanel()).toBeNull();
      expect(paletteInput()).toBeInstanceOf(HTMLInputElement);
      expect(document.activeElement).toBe(paletteInput());
      await closePalette();
    }
  });

  it("closes find when the command palette opens", async () => {
    await openFile("a.md", "foo\n");
    await openEditorFind();
    expect(findPanel()).not.toBeNull();

    pressAppShortcut("P", true);
    await settle();
    expect(findPanel()).toBeNull();
    expect(paletteInput()).toBeInstanceOf(HTMLInputElement);
  });

  it("does not run editor find without an active Markdown editor", async () => {
    pressWindowKey({ key: "f", code: "KeyF", metaKey: true });
    await settle();
    expect(findPanel()).toBeNull();
    expect(appState.host.querySelector(".cm-editor")).toBeNull();
  });

  async function focusTaskCheckboxAndOpenFind() {
    await openFile("a.md", "- [ ] 待办\n");
    const view = editorView();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    await vi.waitFor(
      () => expect(appState.host.querySelector(".cm-nicole-checkbox-input")).not.toBeNull(),
      { interval: 1, timeout: 4000 },
    );
    const checkbox = appState.host.querySelector<HTMLInputElement>(".cm-nicole-checkbox-input")!;
    checkbox.focus();
    dispatchKey(checkbox, "f", { code: "KeyF", metaKey: true });
    await settle();
    expect(findPanel()).not.toBeNull();
    return checkbox;
  }

  it("forwards Mod-f from a focused task box into the find input", async () => {
    const checkbox = await focusTaskCheckboxAndOpenFind();
    const input = findInput();
    expect(document.activeElement).toBe(input);

    dispatchKey(input, "f", { code: "KeyF", metaKey: true });
    await settle();
    expect(document.activeElement).toBe(findInput());

    pressEscape(input);
    await settle();
    expect(findPanel()).toBeNull();
    expect(document.activeElement).toBe(checkbox);
  });

  it("falls back to the editor when the find opener was removed", async () => {
    await focusTaskCheckboxAndOpenFind();

    replaceEditorText("# 普通标题\n");
    await settle();
    expect(appState.host.querySelector(".cm-nicole-checkbox-input")).toBeNull();

    pressEscape(findInput());
    await settle();
    expect(findPanel()).toBeNull();
    expect(document.activeElement).toBe(editorView().contentDOM);
  });
});
