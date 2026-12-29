import { afterEach, expect, it, vi } from "vitest";
import { createEditor } from "./index";
import { flashJumpLine } from "./jump-highlight";
import { setCommandKeybindings } from "../commands/keybinding-settings";
vi.hoisted(() => {
  Object.defineProperty(navigator, "platform", {
    value: "MacIntel",
    configurable: true,
  });
});
const editors: ReturnType<typeof createEditor>[] = [];
afterEach(() => {
  for (const editor of editors) editor.destroy();
  editors.length = 0;
  document.body.replaceChildren();
  setCommandKeybindings({});
  vi.useRealTimers();
});
function mount() {
  const parent = document.body.appendChild(document.createElement("div"));
  const editor = createEditor({
    parent,
    doc: "第一段\n\n第二段",
    platform: "macos",
  });
  editors.push(editor);
  return editor;
}
it("toggles writing modes without replacing the view or losing undo and selection", () => {
  const editor = mount(),
    view = editor.view;
  view.dispatch({
    changes: { from: 3, insert: "内容" },
    selection: { anchor: 5 },
  });
  editor.setWritingPreferences({ focusMode: true, typewriterMode: true });
  expect(editor.view).toBe(view);
  expect(view.state.doc.toString()).toBe("第一段内容\n\n第二段");
  expect(view.state.selection.main.head).toBe(5);
  expect(view.dom.classList.contains("cm-nicole-focus")).toBe(true);
  expect(
    view.dom.querySelectorAll(".cm-nicole-unfocused").length,
  ).toBeGreaterThan(0);
  expect(editor.undo()).toBe(true);
  expect(view.state.doc.toString()).toBe("第一段\n\n第二段");
  editor.setWritingPreferences({ focusMode: false, typewriterMode: false });
  expect(view.dom.querySelector(".cm-nicole-unfocused")).toBeNull();
});
it("maps focusMode unfocused line decorations during IME composition and rebuilds after composition ends", () => {
  const editor = mount();
  const view = editor.view;
  editor.setWritingPreferences({ focusMode: true, typewriterMode: false });
  view.dispatch({ selection: { anchor: 0 } });
  const linesBefore = [...view.dom.querySelectorAll<HTMLElement>(".cm-line")];
  expect(linesBefore[0]?.classList.contains("cm-nicole-unfocused")).toBe(false);
  expect(linesBefore[2]?.classList.contains("cm-nicole-unfocused")).toBe(true);

  let composing = true;
  Object.defineProperty(view, "compositionStarted", {
    configurable: true,
    get: () => composing,
  });
  view.dispatch({
    changes: { from: 3, insert: "\n\n新段" },
    selection: { anchor: view.state.doc.length + 4 },
  });
  const linesDuring = [...view.dom.querySelectorAll<HTMLElement>(".cm-line")];
  expect(linesDuring[0]?.classList.contains("cm-nicole-unfocused")).toBe(false);
  expect(linesDuring.at(-1)?.classList.contains("cm-nicole-unfocused")).toBe(true);

  composing = false;
  view.dispatch({});
  const linesAfter = [...view.dom.querySelectorAll<HTMLElement>(".cm-line")];
  expect(linesAfter[0]?.classList.contains("cm-nicole-unfocused")).toBe(true);
  expect(linesAfter.at(-1)?.classList.contains("cm-nicole-unfocused")).toBe(false);
});
it("refreshes shortcuts in the existing view and suppresses the former default", () => {
  const editor = mount(),
    view = editor.view;
  setCommandKeybindings({ "format.bold": "Mod-Alt-b" });
  editor.refreshKeybindings();
  view.dispatch({ selection: { anchor: 0, head: 3 } });
  view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "b",
      code: "KeyB",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(view.state.doc.toString()).toBe("第一段\n\n第二段");
  view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "b",
      code: "KeyB",
      metaKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(view.state.doc.toString()).toBe("**第一段**\n\n第二段");
  expect(editor.view).toBe(view);
});

it("keeps typewriter mode still on pointer clicks and double-clicks, then resumes on keyboard input", () => {
  vi.useFakeTimers();
  const editor = mount();
  const view = editor.view;
  view.focus();
  editor.setWritingPreferences({ focusMode: false, typewriterMode: true });
  vi.runAllTimers();

  const dispatchSpy = vi.spyOn(view, "dispatch");
  view.dom.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  vi.advanceTimersByTime(2000);
  view.dispatch({ selection: { anchor: 5 }, userEvent: "select.pointer" });
  dispatchSpy.mockClear();
  vi.runAllTimers();
  expect(dispatchSpy).not.toHaveBeenCalled();

  view.dispatch({ changes: { from: 0, insert: " " } });
  dispatchSpy.mockClear();
  vi.runAllTimers();
  expect(dispatchSpy).not.toHaveBeenCalled();

  view.dispatch({
    changes: { from: 1, insert: "字" },
    selection: { anchor: 2 },
    userEvent: "input.type",
  });
  dispatchSpy.mockClear();
  vi.runAllTimers();
  expect(dispatchSpy).toHaveBeenCalledTimes(1);
});

it("briefly flashes a jumped target line and clears it safely across edits and IME composition", async () => {
  vi.useFakeTimers();
  const editor = mount();
  const view = editor.view;

  flashJumpLine(view, view.state.doc.length);
  const firstLine = view.dom.querySelector<HTMLElement>(".cm-nicole-jump-flash")!;
  expect(firstLine).not.toBeNull();
  const firstVariant = firstLine.classList.contains("cm-nicole-jump-flash-a")
    ? "a"
    : "b";

  flashJumpLine(view, view.state.doc.length);
  const secondLine = view.dom.querySelector<HTMLElement>(".cm-nicole-jump-flash")!;
  expect(secondLine.classList.contains(firstVariant === "a" ? "cm-nicole-jump-flash-b" : "cm-nicole-jump-flash-a")).toBe(true);

  vi.advanceTimersByTime(650);
  expect(view.dom.querySelector(".cm-nicole-jump-flash")).toBeNull();

  flashJumpLine(view, 0);
  expect(view.dom.querySelector(".cm-nicole-jump-flash")).not.toBeNull();
  view.dispatch({ changes: { from: 0, insert: "#" } });
  expect(view.dom.querySelector(".cm-nicole-jump-flash")).toBeNull();

  const dispatchSpy = vi.spyOn(view, "dispatch");
  vi.advanceTimersByTime(650);
  expect(dispatchSpy).not.toHaveBeenCalled();

  flashJumpLine(view, 0);
  view.contentDOM.dispatchEvent(new Event("compositionstart", { bubbles: true }));
  dispatchSpy.mockClear();
  vi.advanceTimersByTime(650);
  expect(dispatchSpy).not.toHaveBeenCalled();
  expect(view.dom.querySelector(".cm-nicole-jump-flash")).not.toBeNull();

  view.contentDOM.dispatchEvent(new Event("compositionend", { bubbles: true }));
  await Promise.resolve();
  expect(view.dom.querySelector(".cm-nicole-jump-flash")).toBeNull();
  dispatchSpy.mockRestore();
});
