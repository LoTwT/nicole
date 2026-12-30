import { undo } from "@codemirror/commands";
import { describe, expect, it, vi } from "vitest";

import type { CreateEditorOptions, EditorHandle } from "./index";
import {
  createDropEvent,
  createPasteEvent,
  dispatchComposition,
  mountEditor,
  nextFrame,
  setCaret,
} from "./test-helpers";

const doc = "# 标题\n\n正文\n";

function mount(options: Partial<Omit<CreateEditorOptions, "parent">> = {}) {
  return mountEditor({ doc, ...options });
}

function ticketAt(instance: EditorHandle, at: number) {
  vi.spyOn(instance.view, "posAtCoords").mockReturnValue(at);
  const ticket = instance.createInsertionTicket(0, 0);
  if (!ticket) throw new Error("ticket was not created");
  return ticket;
}

describe("image insertion", () => {
  it("reports an image paste ticket and blocks the default paste", () => {
    const onPasteImage = vi.fn();
    const instance = mount({ onPasteImage });
    const { view } = instance;
    setCaret(view, 3);

    const event = createPasteEvent({ items: [{ kind: "file", type: "image/png" }] });
    view.contentDOM.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(onPasteImage).toHaveBeenCalledTimes(1);
    instance.insertImages(onPasteImage.mock.calls[0]![0], ["![](a.png)"]);
    expect(view.state.doc.toString()).toBe("# 标![](a.png)题\n\n正文\n");
  });

  it("leaves text-only paste to the editor", () => {
    const onPasteImage = vi.fn();
    const instance = mount({ onPasteImage });

    instance.view.contentDOM.dispatchEvent(
      createPasteEvent({ items: [{ kind: "string", type: "text/plain" }] }),
    );

    expect(onPasteImage).not.toHaveBeenCalled();
  });

  it("blocks the browser default for file drops", () => {
    const instance = mount();
    const event = createDropEvent(["Files"]);
    instance.view.contentDOM.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("detects whether a point is inside the editor", () => {
    const instance = mount();
    const inside = document.createElement("span");
    instance.view.dom.appendChild(inside);
    const elementFromPoint = vi.spyOn(document, "elementFromPoint").mockReturnValue(inside);

    expect(instance.containsPoint(10, 20)).toBe(true);

    const outside = document.createElement("div");
    document.body.appendChild(outside);
    try {
      elementFromPoint.mockReturnValue(outside);
      expect(instance.containsPoint(10, 20)).toBe(false);
    } finally {
      outside.remove();
    }
  });

  it("creates a ticket only for points inside the editor", () => {
    const instance = mount();
    vi.spyOn(instance.view, "posAtCoords").mockReturnValue(null);
    expect(instance.createInsertionTicket(1, 2)).toBeNull();
  });

  it("inserts Markdown as one undo step", () => {
    const instance = mount();
    const { view } = instance;
    instance.insertImages(ticketAt(instance, 0), ["![](a.png)", "![](b.png)"]);

    expect(view.state.doc.toString()).toBe("![](a.png)\n![](b.png)\n" + doc);
    undo(view);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("puts an image above a block when the ticket is at its content start", () => {
    const instance = mount({ doc: "- [ ] 文本\n", mode: "immersive" });
    setCaret(instance.view, 6);
    instance.insertImages(ticketAt(instance, 6), ["![](a.png)"]);

    expect(instance.view.state.doc.toString()).toBe("![](a.png)\n- [ ] 文本\n");
    expect(instance.view.state.selection.main.head).toBe(17);
  });

  it.each([
    ["task", "- [ ] 甲\n", 1],
    ["quote list", "> - 甲\n", 2],
    ["nested quote", "> > 甲\n", 2],
  ] as const)("puts an image above a %s when the point is inside its marker", (_, source, at) => {
    const instance = mount({ doc: source, mode: "immersive" });
    instance.insertImages(ticketAt(instance, at), ["![](a.png)"]);
    expect(instance.view.state.doc.toString()).toBe(`![](a.png)\n${source}`);
  });

  it("puts an image above an ordered-list block at the content start", () => {
    const instance = mount({ doc: "1. 文本\n", mode: "immersive" });
    instance.insertImages(ticketAt(instance, 3), ["![](a.png)"]);

    expect(instance.view.state.doc.toString()).toBe("![](a.png)\n1. 文本\n");
    expect(instance.view.state.selection.main.head).toBe(14);
  });

  it.each(["live", "source"] as const)("keeps baseline image placement in %s mode", (mode) => {
    const instance = mount({ doc: "- 文本\n", mode });
    instance.insertImages(ticketAt(instance, 2), ["![](a.png)"]);
    expect(instance.view.state.doc.toString()).toBe("- ![](a.png)文本\n");
  });

  it.each([
    ["a loose continuation list item", "- 甲\n\n- 乙\n", 3, 2, "- 甲\n\n- ![](a.png)乙\n"],
    ["a continuation quote line", "> 甲\n>\n> 乙\n", 3, 2, "> 甲\n>\n> ![](a.png)乙\n"],
    ["an indented continuation list item", "- 甲\n  - 乙\n", 2, 4, "- 甲\n  - ![](a.png)乙\n"],
  ] as const)("keeps baseline image placement on %s", (_, source, lineNumber, offset, expected) => {
    const instance = mount({ doc: source, mode: "immersive" });
    const line = instance.view.state.doc.line(lineNumber);
    instance.insertImages(ticketAt(instance, line.from + offset), ["![](a.png)"]);
    expect(instance.view.state.doc.toString()).toBe(expected);
  });

  it.each([
    ["an ordered continuation item at the line left", "1. 甲\n2. 乙\n", 2, 0, "1. 甲\n2. ![](a.png)乙\n"],
    ["an ordered continuation item inside its number", "1. 甲\n12. 乙\n", 2, 1, "1. 甲\n12. ![](a.png)乙\n"],
    ["a bullet continuation item at the line left", "- 甲\n- 乙\n", 2, 0, "- 甲\n- ![](a.png)乙\n"],
  ] as const)("does not split %s when placing an image", (_, source, lineNumber, offset, expected) => {
    const instance = mount({ doc: source, mode: "immersive" });
    const line = instance.view.state.doc.line(lineNumber);
    instance.insertImages(ticketAt(instance, line.from + offset), ["![](a.png)"]);
    expect(instance.view.state.doc.toString()).toBe(expected);
  });

  it("inserts an image inside an empty block instead of above it", () => {
    const instance = mount({ doc: "- \n" });
    instance.insertImages(ticketAt(instance, 2), ["![](a.png)"]);

    expect(instance.view.state.doc.toString()).toBe("- ![](a.png)\n");
    expect(instance.view.state.selection.main.head).toBe(12);
  });

  it("maps a ticket through edits before the image arrives", () => {
    const instance = mount();
    const { view } = instance;
    const ticket = ticketAt(instance, 6);

    view.dispatch({ changes: { from: 0, insert: "XY" } });
    instance.insertImages(ticket, ["![](a.png)"]);

    expect(view.state.doc.toString()).toBe("XY# 标题\n\n![](a.png)\n正文\n");
  });

  it("keeps image insertion separate from typing before it", () => {
    const instance = mount();
    const { view } = instance;

    view.dispatch({ changes: { from: 0, insert: "输入" }, selection: { anchor: 2 } });
    const ticket = ticketAt(instance, 2);
    view.dispatch({ changes: { from: 0, insert: "前缀" } });
    instance.insertImages(ticket, ["![](a.png)"]);

    undo(view);
    expect(view.state.doc.toString()).toBe("前缀输入" + doc);
  });

  it("maps a queued ticket through edits during an IME composition", async () => {
    const instance = mount();
    const { view } = instance;
    dispatchComposition(view, "compositionstart");
    const ticket = ticketAt(instance, 6);

    view.dispatch({ changes: { from: 0, insert: "XY" } });
    instance.insertImages(ticket, ["![](a.png)"]);
    expect(view.state.doc.toString()).toBe("XY" + doc);

    dispatchComposition(view, "compositionend");
    await nextFrame();

    expect(view.state.doc.toString()).toBe("XY# 标题\n\n![](a.png)\n正文\n");
  });

  it("maps the second of two queued insertions", async () => {
    const instance = mount();
    const { view } = instance;
    dispatchComposition(view, "compositionstart");
    const first = ticketAt(instance, 6);
    const second = ticketAt(instance, 6);

    instance.insertImages(first, ["![](a.png)"]);
    instance.insertImages(second, ["![](b.png)"]);
    dispatchComposition(view, "compositionend");
    await nextFrame();

    expect(view.state.doc.toString()).toBe("# 标题\n\n![](a.png)\n![](b.png)\n正文\n");
  });

  it("waits for an IME composition before inserting", async () => {
    const instance = mount();
    const { view } = instance;
    dispatchComposition(view, "compositionstart");
    const ticket = ticketAt(instance, 0);

    instance.insertImages(ticket, ["![](a.png)"]);
    expect(view.state.doc.toString()).toBe(doc);

    dispatchComposition(view, "compositionend");
    await nextFrame();

    expect(view.state.doc.toString()).toBe("![](a.png)\n" + doc);
  });

  it("releases a ticket for an empty insertion", () => {
    const instance = mount();
    const ticket = ticketAt(instance, 0);

    instance.insertImages(ticket, []);
    instance.insertImages(ticket, ["![](a.png)"]);

    expect(instance.view.state.doc.toString()).toBe(doc);
  });
});
