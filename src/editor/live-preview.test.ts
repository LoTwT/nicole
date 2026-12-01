import { syntaxTreeAvailable } from "@codemirror/language";
import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createEditor,
  type CreateEditorOptions,
  type EditorHandle,
  type EditorMode,
} from "./index";
import { until } from "./test-helpers";

let parent: HTMLElement;
let editor: EditorHandle | undefined;

async function mount(
  doc: string,
  mode: EditorMode = "live",
  options: Partial<CreateEditorOptions> = {},
) {
  editor?.destroy();
  editor = createEditor({ parent, doc, mode, ...options });
  await until(
    () => syntaxTreeAvailable(editor!.view.state, doc.length),
    "syntax tree to finish parsing",
  );
  return editor;
}

function lineText(view: EditorView, lineIndex = 0) {
  const lines = view.contentDOM.querySelectorAll(".cm-line");
  return lines[lineIndex]?.textContent ?? "";
}

function renderedText(view: EditorView) {
  return view.contentDOM.textContent ?? "";
}

function images(view: EditorView) {
  return view.contentDOM.querySelectorAll<HTMLImageElement>("img.cm-nicole-image");
}

function setCaret(view: EditorView, pos: number) {
  view.dispatch({ selection: EditorSelection.cursor(pos) });
}

function setSelection(view: EditorView, anchor: number, head: number) {
  view.dispatch({ selection: EditorSelection.range(anchor, head) });
}

async function settle() {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

beforeEach(() => {
  document.body.innerHTML = '<div id="host"></div>';
  parent = document.querySelector<HTMLElement>("#host")!;
  parent.style.height = "600px";
});

afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

describe("live preview element-level reveal", () => {
  it("reveals only the touched inline element among multiple elements on the same line", async () => {
    const line = "普通 **加粗** 和 *斜体* 与 `代码` 及 [链接](https://a.com) 还有 ~~删除~~ 末尾";
    const instance = await mount(line);
    const { view } = instance;

    // Caret on plain text keeps every inline element rendered.
    setCaret(view, 1);
    expect(lineText(view)).toBe("普通 加粗 和 斜体 与 代码 及 链接 还有 删除 末尾");

    // Caret inside **加粗** reveals only **加粗**.
    setCaret(view, line.indexOf("加粗") + 1);
    expect(lineText(view)).toBe("普通 **加粗** 和 斜体 与 代码 及 链接 还有 删除 末尾");

    // Caret inside *斜体* reveals only *斜体*.
    setCaret(view, line.indexOf("斜体") + 1);
    expect(lineText(view)).toBe("普通 加粗 和 *斜体* 与 代码 及 链接 还有 删除 末尾");

    // Caret inside `代码` reveals only `代码`.
    setCaret(view, line.indexOf("代码") + 1);
    expect(lineText(view)).toBe("普通 加粗 和 斜体 与 `代码` 及 链接 还有 删除 末尾");

    // Caret inside [链接](https://a.com) reveals only the link.
    setCaret(view, line.indexOf("链接") + 1);
    expect(lineText(view)).toBe("普通 加粗 和 斜体 与 代码 及 [链接](https://a.com) 还有 删除 末尾");

    // Caret inside ~~删除~~ reveals only ~~删除~~.
    setCaret(view, line.indexOf("删除") + 1);
    expect(lineText(view)).toBe("普通 加粗 和 斜体 与 代码 及 链接 还有 ~~删除~~ 末尾");

    // Non-collapsed selection overlapping plain text and **加粗** reveals **加粗** only.
    setSelection(view, 0, line.indexOf("加粗") + 1);
    expect(lineText(view)).toBe("普通 **加粗** 和 斜体 与 代码 及 链接 还有 删除 末尾");
  });

  it("reveals on closed-interval edge boundaries and between adjacent elements", async () => {
    const doc = "前 **a**`b` 后";
    const instance = await mount(doc);
    const { view } = instance;
    const firstStart = doc.indexOf("**a**");
    const boundary = doc.indexOf("`b`");
    const secondEnd = boundary + "`b`".length;

    // One character before **a**: both stay rendered.
    setCaret(view, firstStart - 1);
    expect(lineText(view)).toBe("前 ab 后");

    // Right at opening edge of **a**: reveals **a** only.
    setCaret(view, firstStart);
    expect(lineText(view)).toBe("前 **a**b 后");

    // Right between adjacent **a** and `b`: touches both closed intervals.
    setCaret(view, boundary);
    expect(lineText(view)).toBe("前 **a**`b` 后");

    // Inside `b` only: reveals `b` while keeping **a** rendered.
    setCaret(view, boundary + 1);
    expect(lineText(view)).toBe("前 a`b` 后");

    // Right at closing edge of `b`: reveals `b` only.
    setCaret(view, secondEnd);
    expect(lineText(view)).toBe("前 a`b` 后");

    // One character after `b`: both stay rendered.
    setCaret(view, secondEnd + 1);
    expect(lineText(view)).toBe("前 ab 后");
  });

  it("reveals every element touched by multi-cursor selections while keeping others rendered", async () => {
    const doc = "前 **加粗** 中 `代码` 间 ~~删除~~ 后";
    const instance = await mount(doc);
    const { view } = instance;

    view.dispatch({
      selection: EditorSelection.create([
        EditorSelection.cursor(doc.indexOf("加粗") + 1),
        EditorSelection.cursor(doc.indexOf("删除") + 1),
      ]),
    });

    expect(lineText(view)).toBe("前 **加粗** 中 代码 间 ~~删除~~ 后");
  });

  it("handles nested inline elements without overlapping decorations", async () => {
    const cases = [
      "**[加粗链接](https://a.com)**",
      "[**加粗链接**](https://a.com)",
      "**外层 *内层* 外层**",
      "![*alt*](img.png)",
      "[![alt](img.png)](https://a.com)",
      "[![*alt*](img.png)](https://a.com)",
      "[普通 **加粗**](https://a.com)",
    ];
    const doc = `开头\n${cases.join("\n")}\n结尾`;
    const instance = await mount(doc, "live", {
      resolveImage: (raw) => `https://cdn.example/${raw}`,
    });
    const { view } = instance;

    // Caret on first line: every nested line renders cleanly without overlap errors.
    setCaret(view, 0);
    expect(lineText(view, 1)).toBe("加粗链接");
    expect(lineText(view, 2)).toBe("加粗链接");
    expect(lineText(view, 3)).toBe("外层 内层 外层");
    expect(lineText(view, 7)).toBe("普通 加粗");
    expect(images(view)).toHaveLength(3);

    // **[加粗链接](https://a.com)**: caret on outer `**` reveals StrongEmphasis only;
    // caret inside link reveals both.
    const boldLinkOffset = doc.indexOf("**[加粗链接](https://a.com)**");
    setCaret(view, boldLinkOffset);
    expect(lineText(view, 1)).toBe("**加粗链接**");
    setCaret(view, boldLinkOffset + 4);
    expect(lineText(view, 1)).toBe("**[加粗链接](https://a.com)**");

    // [**加粗链接**](https://a.com): caret on URL reveals Link while keeping ** rendered;
    // caret on text reveals both.
    const linkBoldOffset = doc.indexOf("[**加粗链接**](https://a.com)");
    setCaret(view, linkBoldOffset + "[**加粗链接**](".length + 2);
    expect(lineText(view, 2)).toBe("[加粗链接](https://a.com)");
    setCaret(view, linkBoldOffset + 4);
    expect(lineText(view, 2)).toBe("[**加粗链接**](https://a.com)");

    // **外层 *内层* 外层**: caret on 外层 reveals ** only; caret on 内层 reveals both.
    const nestedEmphOffset = doc.indexOf("**外层 *内层* 外层**");
    setCaret(view, nestedEmphOffset + 3);
    expect(lineText(view, 3)).toBe("**外层 内层 外层**");
    setCaret(view, nestedEmphOffset + "**外层 *".length + 1);
    expect(lineText(view, 3)).toBe("**外层 *内层* 外层**");

    // ![*alt*](img.png): caret touching image reveals raw syntax including `*alt*`.
    const imgAltOffset = doc.indexOf("![*alt*](img.png)");
    setCaret(view, imgAltOffset + 4);
    expect(lineText(view, 4)).toBe("![*alt*](img.png)");
    expect(images(view)).toHaveLength(2);

    // [![alt](img.png)](https://a.com): caret on URL keeps inner ImageWidget rendered;
    // caret inside image reveals full linked-image syntax.
    const linkedImgOffset = doc.indexOf("[![alt](img.png)](https://a.com)");
    setCaret(view, linkedImgOffset + "[![alt](img.png)](".length + 2);
    expect(images(view)).toHaveLength(3);
    expect(lineText(view, 5)).toBe("[](https://a.com)");
    setCaret(view, linkedImgOffset + 4);
    expect(images(view)).toHaveLength(2);
    expect(lineText(view, 5)).toBe("[![alt](img.png)](https://a.com)");

    // [普通 **加粗**](https://a.com): caret on 普通 reveals Link marks while keeping **加粗** rendered.
    const mixedLinkOffset = doc.indexOf("[普通 **加粗**](https://a.com)");
    setCaret(view, mixedLinkOffset + 2);
    expect(lineText(view, 7)).toBe("[普通 加粗](https://a.com)");
    setCaret(view, mixedLinkOffset + "[普通 **".length + 1);
    expect(lineText(view, 7)).toBe("[普通 **加粗**](https://a.com)");
  });

  it("reveals an inline image only when touched while keeping it rendered for text on the same line", async () => {
    const doc = "前文 ![配图](pic.png) 后文";
    const instance = await mount(doc, "live", {
      resolveImage: (raw) => `https://cdn.example/${raw}`,
    });
    const { view } = instance;

    // Caret on surrounding text keeps ImageWidget rendered.
    setCaret(view, 1);
    expect(images(view)).toHaveLength(1);
    expect(images(view)[0]?.getAttribute("alt")).toBe("配图");
    expect(lineText(view)).toBe("前文  后文");

    // Caret at image start boundary reveals raw image syntax.
    setCaret(view, doc.indexOf("![配图]"));
    expect(images(view)).toHaveLength(0);
    expect(lineText(view)).toBe("前文 ![配图](pic.png) 后文");

    // Caret back on trailing text renders ImageWidget again.
    setCaret(view, doc.length);
    expect(images(view)).toHaveLength(1);
    expect(lineText(view)).toBe("前文  后文");
  });

  it("keeps block prefixes line-level while inline elements on those lines remain element-level", async () => {
    const doc = [
      "开头",
      "# 标题 **加粗**",
      "> 引用 **加粗**",
      "",
      "> [!NOTE] 提示 **加粗**",
      "",
      "- 普通 **加粗**",
      "- [ ] 任务 **加粗**",
      "---",
      "```ts",
      "const a = 1;",
      "```",
    ].join("\n");
    const instance = await mount(doc);
    const { view } = instance;

    // Caret on line 0: all block prefixes and inline marks are rendered; fenced code keeps backticks.
    setCaret(view, 0);
    expect(lineText(view, 1)).toBe("标题 加粗");
    expect(lineText(view, 2)).toBe("引用 加粗");
    expect(view.contentDOM.querySelector(".cm-nicole-callout-label")).not.toBeNull();
    expect(view.contentDOM.querySelector(".cm-nicole-bullet")).not.toBeNull();
    expect(view.contentDOM.querySelector(".cm-nicole-checkbox")).not.toBeNull();
    expect(view.contentDOM.querySelector(".cm-nicole-hr")).not.toBeNull();
    expect(lineText(view, 9)).toBe("```ts");
    expect(lineText(view, 11)).toBe("```");

    // Heading: caret on 标题 reveals `# ` while keeping **加粗** rendered.
    setCaret(view, doc.indexOf("标题") + 1);
    expect(lineText(view, 1)).toBe("# 标题 加粗");
    setCaret(view, doc.indexOf("# 标题 **加粗**") + "# 标题 **".length + 1);
    expect(lineText(view, 1)).toBe("# 标题 **加粗**");

    // Blockquote: caret on 引用 reveals `> ` while keeping **加粗** rendered.
    setCaret(view, doc.indexOf("引用") + 1);
    expect(lineText(view, 2)).toBe("> 引用 加粗");
    setCaret(view, doc.indexOf("> 引用 **加粗**") + "> 引用 **".length + 1);
    expect(lineText(view, 2)).toBe("> 引用 **加粗**");

    // Callout header: caret on 提示 reveals `> [!NOTE] ` while keeping **加粗** rendered.
    setCaret(view, doc.indexOf("提示") + 1);
    expect(lineText(view, 4)).toBe("> [!NOTE] 提示 加粗");
    setCaret(view, doc.indexOf("> [!NOTE] 提示 **加粗**") + "> [!NOTE] 提示 **".length + 1);
    expect(lineText(view, 4)).toBe("> [!NOTE] 提示 **加粗**");

    // Bullet list: caret on 普通 reveals `- ` while keeping **加粗** rendered.
    setCaret(view, doc.indexOf("普通") + 1);
    expect(view.contentDOM.querySelector(".cm-nicole-bullet")).toBeNull();
    expect(lineText(view, 6)).toBe("- 普通 加粗");

    // Task item: caret on 任务 reveals `- [ ] ` while keeping **加粗** rendered.
    setCaret(view, doc.indexOf("任务") + 1);
    expect(view.contentDOM.querySelector(".cm-nicole-checkbox")).toBeNull();
    expect(lineText(view, 7)).toBe("- [ ] 任务 加粗");
    setCaret(view, doc.indexOf("- [ ] 任务 **加粗**") + "- [ ] 任务 **".length + 1);
    expect(lineText(view, 7)).toBe("- [ ] 任务 **加粗**");

    // Horizontal rule: caret on rule line reveals `---`.
    setCaret(view, doc.indexOf("---"));
    expect(view.contentDOM.querySelector(".cm-nicole-hr")).toBeNull();
    expect(lineText(view, 8)).toBe("---");
  });

  it("freezes element-level decorations during IME composition and rebuilds afterward", async () => {
    const doc = "前 **加粗** 后";
    const instance = await mount(doc);
    const { view } = instance;

    setCaret(view, 0);
    expect(lineText(view)).toBe("前 加粗 后");

    view.contentDOM.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    expect(view.compositionStarted).toBe(true);

    setCaret(view, doc.indexOf("加粗") + 1);
    await settle();
    // Decorations stay frozen during active IME composition.
    expect(lineText(view)).toBe("前 加粗 后");

    view.contentDOM.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true }),
    );
    expect(view.compositionStarted).toBe(false);

    view.dispatch({});
    await settle();
    expect(lineText(view)).toBe("前 **加粗** 后");
  });

  it("keeps immersive and source modes unchanged when caret touches inline elements", async () => {
    const doc = "# 标题\n\n普通 **加粗** 和 `代码` 与 [链接](https://a.com) 及 ~~删除~~ ![图](a.png)";
    const instance = await mount(doc, "immersive", {
      resolveImage: (raw) => `https://cdn.example/${raw}`,
    });
    const { view } = instance;

    for (const needle of ["标题", "加粗", "代码", "链接", "删除"]) {
      setCaret(view, doc.indexOf(needle) + 1);
      expect(renderedText(view)).not.toContain("# ");
      expect(renderedText(view)).not.toContain("**");
      expect(renderedText(view)).not.toContain("`");
      expect(renderedText(view)).not.toContain("https://a.com");
      expect(renderedText(view)).not.toContain("~~");
      expect(images(view)).toHaveLength(1);
    }

    instance.setMode("source");
    setCaret(view, 0);
    expect(renderedText(view)).toContain("# 标题");
    expect(renderedText(view)).toContain("**加粗**");
    expect(renderedText(view)).toContain("`代码`");
    expect(renderedText(view)).toContain("[链接](https://a.com)");
    expect(renderedText(view)).toContain("~~删除~~");
    expect(renderedText(view)).toContain("![图](a.png)");
    expect(images(view)).toHaveLength(0);
  });

  it("handles multi-line inline elements with balanced link hiding and safe image fallback", async () => {
    const doc = [
      "开头",
      "**line 1",
      "line 2**",
      "",
      "[line 1",
      "line 2](https://a.com)",
      "",
      "[text](https://a.com",
      '"title")',
      "",
      "[text](",
      "https://a.com)",
      "",
      "![alt 1",
      "alt 2](img.png)",
    ].join("\n");
    const instance = await mount(doc, "live", {
      resolveImage: (raw) => `https://cdn.example/${raw}`,
    });
    const { view } = instance;

    // Caret on line 0: multi-line bold and multi-line label link hide their marks;
    // multi-line tail links keep both `[` and `](...)` visible (balanced raw syntax);
    // multi-line image stays raw without emitting a cross-line widget.
    setCaret(view, 0);
    expect(lineText(view, 1)).toBe("line 1");
    expect(lineText(view, 2)).toBe("line 2");
    expect(lineText(view, 4)).toBe("line 1");
    expect(lineText(view, 5)).toBe("line 2");
    expect(lineText(view, 7)).toBe("[text](https://a.com");
    expect(lineText(view, 8)).toBe('"title")');
    expect(lineText(view, 10)).toBe("[text](");
    expect(lineText(view, 11)).toBe("https://a.com)");
    expect(lineText(view, 13)).toBe("![alt 1");
    expect(lineText(view, 14)).toBe("alt 2](img.png)");
    expect(images(view)).toHaveLength(0);

    // Caret inside multi-line **line 1\nline 2** reveals both opening and closing marks.
    setCaret(view, doc.indexOf("**line 1") + 4);
    expect(lineText(view, 1)).toBe("**line 1");
    expect(lineText(view, 2)).toBe("line 2**");

    // Caret inside multi-line label link reveals `[` and `](https://a.com)` together.
    setCaret(view, doc.indexOf("[line 1") + 3);
    expect(lineText(view, 4)).toBe("[line 1");
    expect(lineText(view, 5)).toBe("line 2](https://a.com)");

    // Caret inside multi-line tail links keeps balanced raw syntax intact.
    setCaret(view, doc.indexOf("[text](https://a.com") + 2);
    expect(lineText(view, 7)).toBe("[text](https://a.com");
    expect(lineText(view, 8)).toBe('"title")');
    setCaret(view, doc.indexOf("[text](\n") + 2);
    expect(lineText(view, 10)).toBe("[text](");
    expect(lineText(view, 11)).toBe("https://a.com)");

    // Caret inside multi-line image keeps raw syntax intact with no widget.
    setCaret(view, doc.indexOf("![alt 1") + 3);
    expect(lineText(view, 13)).toBe("![alt 1");
    expect(lineText(view, 14)).toBe("alt 2](img.png)");
    expect(images(view)).toHaveLength(0);
  });

  it("handles foldable callout header marker and element-level inline reveal on the same line", async () => {
    const doc = [
      "开头",
      "> [!NOTE]+ 标题 **加粗**",
      "> 正文",
    ].join("\n");
    const instance = await mount(doc);
    const { view } = instance;

    // Caret off the callout header: foldable toggle + label replace `[!NOTE]+` and **加粗** stays rendered.
    setCaret(view, 0);
    const inactiveToggle = view.contentDOM.querySelector(".cm-nicole-callout-toggle");
    expect(inactiveToggle).not.toBeNull();
    expect(inactiveToggle?.classList.contains("cm-nicole-callout-label")).toBe(true);
    expect(inactiveToggle?.getAttribute("aria-expanded")).toBe("true");
    expect(lineText(view, 1)).not.toContain("[!NOTE]+");
    expect(lineText(view, 1)).toContain("标题 加粗");
    expect(lineText(view, 1)).not.toContain("**");

    // Caret on plain header title: `> ` and `[!NOTE]+` reveal (brackets preserved), while **加粗** stays rendered.
    setCaret(view, doc.indexOf("标题") + 1);
    const activeToggle = view.contentDOM.querySelector(".cm-nicole-callout-toggle");
    expect(activeToggle).not.toBeNull();
    expect(activeToggle?.classList.contains("cm-nicole-callout-label")).toBe(false);
    expect(lineText(view, 1)).toBe("> ▾[!NOTE]+ 标题 加粗");

    // Caret inside **加粗** on the callout header: both callout header syntax and **加粗** are revealed.
    setCaret(view, doc.indexOf("加粗") + 1);
    expect(lineText(view, 1)).toBe("> ▾[!NOTE]+ 标题 **加粗**");
  });
});
