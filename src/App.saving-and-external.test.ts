import {
  appState,
  button,
  closeTabNamed,
  deferred,
  dialog,
  dialogButton,
  dispatchComposingKey,
  dispatchKey,
  editorView,
  endComposition,
  entry,
  folder,
  linkImageDialog,
  linkImageInput,
  mockDirectoryTree,
  mocks,
  mountApp,
  mountWithRecovery,
  openFile,
  openPath,
  pressAppShortcut,
  pressMod,
  recoveryItem,
  replaceEditorText,
  runAppCommand,
  setInputValue,
  settle,
  setupAppTestHarness,
  setupWorkspace,
  sidebarButton,
  startComposition,
  tabElements,
  tabNamed,
  treeRow,
  typeLinkImageField,
} from "./test-app-harness";
import { beforeEach, describe, expect, it, vi } from "vitest";

setupAppTestHarness();

const footerText = () => appState.host.querySelector("footer")?.textContent;

describe("saving and status", () => {
  beforeEach(mountApp);

  it("shows editing, delays saving, and then shows saved", async () => {
    vi.useFakeTimers();
    await openFile();
    const write = deferred<void>();
    mocks.writeFile.mockImplementation(() => write.promise);

    replaceEditorText("# Edited\n");
    await settle();
    expect(footerText()).toContain("编辑中");
    await vi.advanceTimersByTimeAsync(999);
    expect(mocks.writeFile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# Edited\n", 1);
    await vi.advanceTimersByTimeAsync(299);
    expect(footerText()).not.toContain("保存中");
    await vi.advanceTimersByTimeAsync(1);
    expect(footerText()).toContain("保存中");

    write.resolve();
    await settle();
    expect(footerText()).toContain("已保存");
  });

  it("shows the save failure banner, tab dot and retries", async () => {
    vi.useFakeTimers();
    await openFile();
    mocks.writeFile.mockRejectedValueOnce(new Error("permission denied"));
    replaceEditorText("# Edited\n");
    await vi.advanceTimersByTimeAsync(1000);
    await settle();

    expect(appState.host.textContent).toContain("没有权限保存这个文件");
    expect(appState.host.textContent).not.toContain("permission denied");
    expect(
      appState.host.querySelector('[role="status"] span[title]')?.getAttribute("title"),
    ).toContain("permission denied");
    expect(appState.host.textContent).toContain("重试");
    expect(appState.host.querySelector('[role="tab"]')?.querySelector('[role="img"]')).not.toBeNull();

    mocks.writeFile.mockResolvedValue(undefined);
    button("重试").click();
    await settle();
    expect(appState.host.textContent).not.toContain("没有权限保存这个文件");
    expect(footerText()).toContain("已保存");
  });

  it("does not autosave a mixed line-ending file", async () => {
    vi.useFakeTimers();
    await openFile("mixed.md", "a\r\nb\nc\r\n");
    expect(appState.host.textContent).toContain("换行风格混合");
    replaceEditorText("a\r\nb\nc\r\nd\r\n");
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("writes the original line-ending style", async () => {
    vi.useFakeTimers();
    await openFile("crlf.md", "a\r\nb\r\n");
    replaceEditorText("a\r\nb\r\nc\r\n");
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).toHaveBeenCalledWith("crlf.md", "a\r\nb\r\nc\r\n", 1);
  });
});

describe("autosave during IME composition", () => {
  async function mountComposingFile(text = "# 拼\n") {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    const view = startComposition();
    replaceEditorText(text);
    return view;
  }

  it("holds a due save while composing and restarts the delay after it ends", async () => {
    await mountComposingFile("# 光X标\n");
    await settle();
    expect(footerText()).toContain("编辑中");

    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4500);
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(footerText()).toContain("编辑中");

    endComposition();
    await settle();
    await vi.advanceTimersByTimeAsync(999);
    expect(mocks.writeFile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# 光X标\n", 1);
    await settle();
    expect(footerText()).toContain("已保存");
  });

  it("does not save when a cancelled composition restores the disk text", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    const view = startComposition();
    const at = view.state.doc.length;
    view.dispatch({
      changes: { from: at, insert: "拼" },
      selection: { anchor: at + 1 },
      userEvent: "input.type.compose",
    });
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    view.dispatch({ changes: { from: at, to: at + 1 }, userEvent: "input.type.compose" });
    await settle();
    endComposition();
    await settle();
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(footerText()).toContain("已保存");
  });

  it("only holds the composing tab, not another tab's autosave", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");

    replaceEditorText("# B changed\n");
    tabNamed("a.md").click();
    await settle();
    startComposition();
    replaceEditorText("# A changed\n");
    await settle();

    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    expect(mocks.writeFile).toHaveBeenCalledWith("b.md", "# B changed\n", 1);

    endComposition();
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# A changed\n", 1);
    expect(mocks.writeFile).toHaveBeenCalledTimes(2);
  });

  it("resumes saving after a tab switch when compositionend never arrives", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    tabNamed("a.md").click();
    await settle();
    startComposition();
    replaceEditorText("# 拼\n");
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    tabNamed("b.md").click();
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# 拼\n", 1);
  });

  it("resumes saving after the editor loses focus without compositionend", async () => {
    const view = await mountComposingFile();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    view.contentDOM.blur();
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# 拼\n", 1);
  });

  it("saves the composing text when the tab closes", async () => {
    await mountComposingFile();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    await closeTabNamed("a.md");
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# 拼\n", 1);
    expect(tabElements()).toHaveLength(0);
  });

  it("saves the composing text when switching folders", async () => {
    await mountComposingFile();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    const pick = deferred<{ path: string; canceled: boolean }>();
    mocks.pickFolder.mockImplementation(() => pick.promise);
    mocks.openFolder.mockResolvedValue(folder("/second", 2));
    sidebarButton("切换文件夹").click();
    await settle();
    pick.resolve({ path: "/second", canceled: false });
    await settle();

    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# 拼\n", 1);
    expect(dialog()?.textContent).toContain("切换到“second”");
    dialogButton("取消").click();
    await settle();
  });

  it("saves the composing text when the page hides", async () => {
    await mountComposingFile();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("pagehide"));
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# 拼\n", 1);
  });

  it("saves the composing text when the window close is requested", async () => {
    await mountComposingFile();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    await appState.closeHandler?.(31);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# 拼\n", 1);
    expect(mocks.finishClose).toHaveBeenCalledWith(31, true);
  });

  it("keeps writing recovery copies with the composing text", async () => {
    await mountComposingFile();
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.saveRecovery).toHaveBeenCalledWith(expect.objectContaining({ text: "# 拼\n" }), 1);
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("keeps external-modification pausing in effect across a composition", async () => {
    await mountComposingFile();
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");

    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.writeFile).not.toHaveBeenCalled();
    endComposition();
    await settle();
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
  });

  it("leaves the global shortcut behavior during composition unchanged", async () => {
    await mountComposingFile();
    dispatchComposingKey(window, "s", { metaKey: true, isComposing: true });
    await settle();
    expect(mocks.writeFile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("holds a timer that was armed before the composition started", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    replaceEditorText("# 已上屏\n");
    await settle();
    startComposition();

    await vi.advanceTimersByTimeAsync(999);
    expect(mocks.writeFile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("rechecks composition before a second write in the same save", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    const first = deferred<void>();
    mocks.writeFile.mockImplementationOnce(() => first.promise);
    replaceEditorText("# 已上屏\n");
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);

    startComposition();
    replaceEditorText("# 已上屏 pin\n");
    await settle();
    first.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await settle();

    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    expect(mocks.writeFile).not.toHaveBeenCalledWith("a.md", "# 已上屏 pin\n", 1);
    expect(footerText()).toContain("编辑中");

    endComposition();
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# 已上屏 pin\n", 1);
    expect(mocks.writeFile).toHaveBeenCalledTimes(2);
  });

  async function queueAutosaveBehindOtherTab() {
    const slow = deferred<void>();
    mocks.writeFile.mockImplementationOnce(() => slow.promise);
    replaceEditorText("# B2\n");
    tabNamed("a.md").click();
    await settle();
    await vi.advanceTimersByTimeAsync(600);
    replaceEditorText("# A2\n");
    await vi.advanceTimersByTimeAsync(400);
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600);
    return slow;
  }

  it("rechecks composition when an autosave was queued behind another tab", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    const slow = await queueAutosaveBehindOtherTab();

    startComposition();
    replaceEditorText("# A2 pin\n");
    await settle();
    slow.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await settle();

    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    expect(mocks.writeFile).not.toHaveBeenCalledWith("a.md", "# A2 pin\n", 1);

    endComposition();
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# A2 pin\n", 1);
    expect(mocks.writeFile).toHaveBeenCalledTimes(2);
  });

  it("treats a plain key as the end of a stale composition", async () => {
    const view = await mountComposingFile();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    for (const key of ["Shift", "Meta", "Alt", "Control", "CapsLock"]) {
      dispatchKey(view.contentDOM, key);
    }
    dispatchComposingKey(view.contentDOM, "a", { keyCode: 229 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    dispatchKey(view.contentDOM, "a");
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# 拼\n", 1);
  });

  it("resumes after refocus with a key and starts a new composition fresh", async () => {
    const view = await mountComposingFile();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    view.contentDOM.blur();
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);

    view.focus();
    replaceEditorText("# 拼 再输入\n");
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    dispatchKey(view.contentDOM, "a");
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# 拼 再输入\n", 1);

    startComposition(view.contentDOM);
    replaceEditorText("# 拼 再输入 pin\n");
    await settle();
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.writeFile).toHaveBeenCalledTimes(2);
  });

  it("waits for a real pause across back-to-back compositions", async () => {
    await mountComposingFile("# 一\n");
    for (let step = 0; step < 6; step++) {
      await vi.advanceTimersByTimeAsync(600);
      endComposition();
      await settle();
      replaceEditorText(`# 一${step}\n`);
      await vi.advanceTimersByTimeAsync(600);
      startComposition();
      replaceEditorText(`# 一${step} pin\n`);
      await settle();
      await vi.advanceTimersByTimeAsync(1200);
      expect(mocks.writeFile).not.toHaveBeenCalled();
    }
    endComposition();
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
  });

  it("keeps refreshing recovery copies during a long composition", async () => {
    await mountComposingFile("# 拼1\n");
    await vi.advanceTimersByTimeAsync(2000);
    replaceEditorText("# 拼2\n");
    await vi.advanceTimersByTimeAsync(5000);
    replaceEditorText("# 拼3\n");
    await vi.advanceTimersByTimeAsync(5000);

    const texts = mocks.saveRecovery.mock.calls.map((call) => call[0].text);
    expect(texts).toContain("# 拼2\n");
    expect(texts).toContain("# 拼3\n");
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("keeps failed and mixed save states when a composition ends unchanged", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n", "mixed.md": "a\r\nb\nc\r\n" });
    await openPath("/notes/a.md");
    mocks.writeFile.mockRejectedValueOnce(new Error("permission denied"));
    replaceEditorText("# A changed\n");
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(footerText()).toContain("保存失败");
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);

    startComposition();
    endComposition();
    await settle();
    expect(footerText()).toContain("保存失败");
    await vi.advanceTimersByTimeAsync(3000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    expect(footerText()).toContain("保存失败");

    await openPath("/notes/mixed.md");
    replaceEditorText("a\r\nb\nc\r\nd\r\n");
    await settle();
    expect(appState.host.textContent).toContain("换行风格混合");
    startComposition();
    endComposition();
    await settle();
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    expect(appState.host.textContent).toContain("换行风格混合");
  });

  it("treats window blur as the end of a composition", async () => {
    await mountComposingFile();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# 拼\n", 1);
    hasFocus.mockRestore();
  });

  it("resumes a queued autosave after a composition with no document change", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    await openPath("/notes/b.md");
    const slow = await queueAutosaveBehindOtherTab();

    startComposition();
    slow.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    expect(footerText()).toContain("编辑中");

    endComposition();
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.writeFile).toHaveBeenLastCalledWith("a.md", "# A2\n", 1);
    expect(mocks.writeFile).toHaveBeenCalledTimes(2);
    expect(footerText()).toContain("已保存");
  });

  it("keeps a failed save failed when a queued autosave is blocked", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/b.md");
    await openPath("/notes/a.md");
    mocks.writeFile.mockRejectedValueOnce(new Error("permission denied"));
    replaceEditorText("# A1\n");
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(footerText()).toContain("保存失败");

    tabNamed("b.md").click();
    await settle();
    const slow = deferred<void>();
    mocks.writeFile.mockImplementationOnce(() => slow.promise);
    replaceEditorText("# B2\n");
    tabNamed("a.md").click();
    await settle();
    await vi.advanceTimersByTimeAsync(600);
    replaceEditorText("# A2\n");
    await vi.advanceTimersByTimeAsync(1000);
    startComposition();
    slow.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await settle();

    expect(mocks.writeFile).toHaveBeenCalledTimes(2);
    expect(footerText()).toContain("保存失败");
  });

  it("keeps a restored paused tab paused after a composition ends", async () => {
    vi.useFakeTimers();
    await mountWithRecovery([recoveryItem()]);
    await vi.waitFor(() => expect(dialogButton("逐个查看")).toBeTruthy(), { timeout: 4000 });
    dialogButton("逐个查看").click();
    await vi.waitFor(() => expect(footerText()).toContain("已暂停自动保存"), { timeout: 4000 });

    startComposition();
    endComposition();
    await settle();
    expect(footerText()).toContain("已暂停自动保存");
    await vi.advanceTimersByTimeAsync(3000);
    expect(footerText()).toContain("已暂停自动保存");
    expect(mocks.writeFile).not.toHaveBeenCalled();
  }, 15000);

  it("does not let one tab's invalidation release another tab's composition", async () => {
    await mountApp();
    vi.useFakeTimers();
    await setupWorkspace({ "a.md": "# A\n", "b.md": "# B\n" });
    await openPath("/notes/a.md");
    const view = startComposition();
    replaceEditorText("# A 拼\n");
    await settle();
    dispatchKey(view.contentDOM, "a");
    await closeTabNamed("a.md");

    await openPath("/notes/b.md");
    startComposition();
    replaceEditorText("# B 拼\n");
    await settle();
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.writeFile).not.toHaveBeenCalledWith("b.md", "# B 拼\n", 1);
  });

  it("follows the measured WKWebView sequence without writing pinyin", async () => {
    await mountApp();
    vi.useFakeTimers();
    await openFile();
    const view = startComposition();

    const update = (data: string) => {
      view.contentDOM.dispatchEvent(new CompositionEvent("compositionupdate", { data, bubbles: true }));
      view.contentDOM.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertCompositionText",
          isComposing: true,
          data,
        }),
      );
    };
    const press = (key: string, composing: boolean, metaKey = false) =>
      dispatchComposingKey(view.contentDOM, key, { isComposing: composing, keyCode: 229, metaKey });

    update("n");
    replaceEditorText("# A n\n");
    press("n", true);
    await settle();

    await vi.advanceTimersByTimeAsync(500);
    update("nihao");
    replaceEditorText("# A nihao\n");
    press("o", true);
    press("s", true, true);
    press("Home", true);
    press("F5", true);
    await settle();
    await vi.advanceTimersByTimeAsync(1500);
    await settle();
    expect(mocks.writeFile).not.toHaveBeenCalled();

    replaceEditorText("# A 你好\n");
    endComposition(view.contentDOM, "你好");
    press(" ", false);
    await settle();
    await vi.advanceTimersByTimeAsync(999);
    expect(mocks.writeFile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# A 你好\n", 1);

    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
  });
});

describe("external changes", () => {
  beforeEach(mountApp);

  async function beginInFlightWrite(text = "# Mine\n") {
    vi.useFakeTimers();
    await openFile();
    const write = deferred<void>();
    mocks.writeFile.mockImplementation(() => write.promise);
    replaceEditorText(text);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    return write;
  }

  async function beginResaveAfterRemoval() {
    vi.useFakeTimers();
    await openFile();
    appState.watchEvents?.([{ op: "remove", path: "a.md", isDir: false }]);
    await settle();
    expect(appState.host.textContent).toContain("此文件已在磁盘上被删除或移走");

    const write = deferred<void>();
    mocks.writeFile.mockImplementation(() => write.promise);
    button("重新保存").click();
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    return write;
  }

  it("reloads an unedited file and ignores image create events for the document", async () => {
    mockDirectoryTree({
      ".": [entry("a.md", "a.md")],
      assets: [entry("cover.png", "assets/cover.png", { isMarkdown: false })],
    });
    await openFile();
    const initialReads = mocks.readFile.mock.calls.length;

    appState.openFileText = "# A\n\nimage\n";
    mocks.readFile.mockResolvedValue(appState.openFileText);
    appState.watchEvents?.([{ op: "create", path: "assets/cover.png", isDir: false }]);
    await settle();
    expect(mocks.readFile).toHaveBeenCalledTimes(initialReads);
    expect(appState.host.textContent).not.toContain("已在 Nicole 之外被修改");

    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    expect(mocks.readFile).toHaveBeenCalledTimes(initialReads + 1);
    expect(editorView().state.doc.toString()).toBe(appState.openFileText);
    expect(footerText()).toContain("已载入磁盘上的新内容");
  });

  it("keeps an external change that arrives during a write", async () => {
    const write = await beginInFlightWrite();

    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    write.resolve();
    await settle();

    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
    replaceEditorText("# After\n");
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
  });

  it("does not replace input typed while an external version is loading", async () => {
    vi.useFakeTimers();
    await openFile();
    const reading = deferred<string>();
    mocks.readFile.mockImplementationOnce(() => reading.promise);

    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    replaceEditorText("# Typed while reading\n");
    reading.resolve("# Disk version\n");
    await settle();

    expect(editorView().state.doc.toString()).toBe("# Typed while reading\n");
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("keeps autosave paused when typing continues after an external change", async () => {
    vi.useFakeTimers();
    await openFile();
    replaceEditorText("# Mine\n");
    await settle();
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");

    replaceEditorText("# Mine again\n");
    await settle();
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.writeFile).not.toHaveBeenCalled();

    pressAppShortcut("s");
    await settle();
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it("does not write queued edits after a write-time external change", async () => {
    const write = await beginInFlightWrite("# First\n");

    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    replaceEditorText("# Second\n");
    await settle();
    write.resolve();
    await settle();

    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
  });

  it("does not recreate a file removed during a write", async () => {
    const write = await beginInFlightWrite("# First\n");

    appState.watchEvents?.([{ op: "remove", path: "a.md", isDir: false }]);
    await settle();
    replaceEditorText("# Second\n");
    await settle();
    write.resolve();
    await settle();

    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    expect(appState.host.textContent).toContain("此文件已在磁盘上被删除或移走");
    await vi.advanceTimersByTimeAsync(2000);
    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
  });

  it("stops a forced save after a newer external event", async () => {
    const write = await beginResaveAfterRemoval();

    replaceEditorText("# Typed during forced save\n");
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    write.resolve();
    await settle();

    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
  });

  it("uses the revision from when keep-mine was clicked", async () => {
    const write = await beginInFlightWrite();
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    button("保留我的版本").click();
    await settle();

    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    write.resolve();
    await settle();

    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
    expect(footerText()).toContain("已暂停自动保存");
  });

  it("does not accept a forced resave that raced an external rebuild", async () => {
    const write = await beginResaveAfterRemoval();

    appState.watchEvents?.([{ op: "create", path: "a.md", isDir: false }]);
    await settle();
    write.resolve();
    await settle();

    expect(mocks.writeFile).toHaveBeenCalledTimes(1);
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
    expect(footerText()).toContain("已暂停自动保存");

    pressAppShortcut("w");
    await settle();
    expect(dialog()?.textContent).toContain("关闭");
  });

  it("maps the selection through an external insertion", async () => {
    await openFile("a.md", "one\ntwo\nthree\n");
    const view = editorView();
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf("three") + 2 } });

    mocks.readFile.mockResolvedValue("zero\none\ntwo\nthree\n");
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    expect(view.state.sliceDoc(view.state.selection.main.from - 2, view.state.selection.main.from)).toBe(
      "th",
    );
  });

  it("pauses autosave and offers both versions when local edits exist", async () => {
    vi.useFakeTimers();
    await openFile();
    replaceEditorText("# Mine\n");
    await settle();
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
    expect(appState.host.textContent).toContain("载入磁盘版本");
    expect(appState.host.textContent).toContain("保留我的版本");

    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.writeFile).not.toHaveBeenCalled();
    button("保留我的版本").click();
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# Mine\n", 1);
  });

  it("shows the deletion banner and puts the recreated file back in the tree", async () => {
    await openFile();
    appState.tree = [];
    appState.watchEvents?.([{ op: "remove", path: "a.md", isDir: false }]);
    await settle();
    expect(appState.host.textContent).toContain("此文件已在磁盘上被删除或移走");
    expect(appState.host.querySelector('[data-tree-path="a.md"]')).toBeNull();

    appState.tree = [entry("a.md", "a.md")];
    button("重新保存").click();
    await settle();
    expect(mocks.writeFile).toHaveBeenCalledWith("a.md", "# A\n", 1);
    expect(appState.host.textContent).not.toContain("此文件已在磁盘上被删除或移走");
    expect(treeRow("a.md")).not.toBeNull();
  });

  it("protects open TableDialog, FrontmatterDialog, and dirty LinkImageEditor drafts against silent external replacement", async () => {
    const initial =
      "---\ntitle: 原文\n---\n\n[链接](https://example.com)\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n";
    await openFile("a.md", initial);
    mocks.readFile.mockResolvedValue("# Disk Overwrite\n");

    const reloadBaseline = async () => {
      dialogButton("取消").click();
      await settle();
      mocks.readFile.mockResolvedValueOnce(initial);
      button("载入磁盘版本").click();
      await settle();
    };

    [...appState.host.querySelectorAll<HTMLButtonElement>(".cm-nicole-table button")]
      .find((btn) => btn.textContent === "编辑表格")!
      .click();
    await settle();
    const tableCell = document.querySelector<HTMLInputElement>(
      '[data-nicole-table-dialog] input[data-table-row="1"][data-table-column="0"]',
    )!;
    setInputValue(tableCell, "表格草稿");

    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    expect(document.querySelector("[data-nicole-table-dialog]")).not.toBeNull();
    expect(tableCell.value).toBe("表格草稿");
    expect(editorView().state.doc.toString()).toBe(initial);
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");

    await reloadBaseline();
    expect(appState.host.textContent).not.toContain("此文件已在 Nicole 之外被修改");

    await runAppCommand("document.frontmatter");
    const fmValue = document.querySelector<HTMLTextAreaElement>(
      '[data-frontmatter-dialog] [aria-label="字段 1 值"]',
    )!;
    setInputValue(fmValue, "Frontmatter 草稿");

    mocks.readFile.mockResolvedValue("# Disk Overwrite 2\n");
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    expect(document.querySelector("[data-frontmatter-dialog]")).not.toBeNull();
    expect(fmValue.value).toBe("Frontmatter 草稿");
    expect(editorView().state.doc.toString()).toBe(initial);
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");

    await reloadBaseline();

    editorView().focus();
    editorView().dispatch({ selection: { anchor: initial.indexOf("链接") } });
    pressMod("k", "KeyK", "macos");
    await settle();
    expect(linkImageDialog()).not.toBeNull();
    typeLinkImageField("文本", "未提交链接草稿");
    await settle();

    mocks.readFile.mockResolvedValue("# Disk Overwrite 3\n");
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    expect(linkImageDialog()).not.toBeNull();
    expect(linkImageInput("文本").value).toBe("未提交链接草稿");
    expect(editorView().state.doc.toString()).toBe(initial);
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
  });

  it("reloads silently when LinkImageEditor is untouched, but protects first-time IME composition drafts before compositionend", async () => {
    const initial = "# 标题\n\n[链接](https://example.com)\n";
    const reloaded = "# 标题（磁盘更新）\n\n[链接](https://example.com)\n";
    await openFile("a.md", initial);

    const openLinkEditor = async (doc: string) => {
      editorView().focus();
      editorView().dispatch({ selection: { anchor: doc.indexOf("链接") } });
      pressMod("k", "KeyK", "macos");
      await settle();
    };

    await openLinkEditor(initial);
    expect(linkImageDialog()).not.toBeNull();

    mocks.readFile.mockResolvedValueOnce(reloaded);
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    expect(linkImageDialog()).toBeNull();
    expect(editorView().state.doc.toString()).toBe(reloaded);
    expect(appState.host.textContent).not.toContain("此文件已在 Nicole 之外被修改");

    await openLinkEditor(reloaded);
    const textInput = linkImageInput("文本");
    startComposition(textInput);
    textInput.value = "zhongwen";
    textInput.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));

    mocks.readFile.mockResolvedValueOnce("# Disk Overwrite During IME\n");
    appState.watchEvents?.([{ op: "write", path: "a.md", isDir: false }]);
    await settle();
    expect(linkImageDialog()).not.toBeNull();
    expect(linkImageInput("文本").value).toBe("zhongwen");
    expect(editorView().state.doc.toString()).toBe(reloaded);
    expect(appState.host.textContent).toContain("此文件已在 Nicole 之外被修改");
  });
});
