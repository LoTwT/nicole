import { EditorState, Text } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { describe, expect, it } from "vitest";

import { forAll, forAllAsync } from "../test-property";
import { attachCheckboxFocusGuard } from "./checkbox-focus";
import { collectCodeBlocks } from "./code-block";
import { scanFrontmatter, scanFrontmatterLines } from "./frontmatter";
import { extractHeadingsWithStatus } from "./headings";
import {
  advanceHeadingScan,
  createHeadingScanState,
} from "./headings-scanner";
import { createEditor } from "./index";
import { leadingMarkInfo, normalizeImmersiveSelection } from "./immersive-guard";
import { calloutHeading, frontmatterMarkdown, mathMarkdown } from "./rendering/syntax";
import { renderMarkdownPreview } from "./rendering/preview";
import {
  scrollAnchor,
  scrollTopForAnchor,
  visibleTopHeight,
} from "./scroll";
import type { AppPlatform } from "../app/platform";

function mountParent(): HTMLDivElement {
  const parent = document.createElement("div");
  document.body.append(parent);
  return parent;
}

describe("editor historical-bug and invariant properties", () => {
  it("scroll anchor geometry round-trips and respects boundary monotonicity (#23 / 43ba18e)", () => {
    forAll(250, 0x23a1, (rng) => {
      const paddingTop = rng.int(0, 120);
      const lineCount = rng.int(1, 30);
      const tops: number[] = [0];
      for (let i = 1; i < lineCount; i += 1) {
        tops.push(tops[i - 1]! + rng.int(14, 60));
      }
      const maxTop = tops[lineCount - 1]! + 40;
      const scrollTop = rng.int(0, maxTop + paddingTop);
      const visible = visibleTopHeight(scrollTop, paddingTop);
      expect(visible).toBeGreaterThanOrEqual(0);

      let lineIdx = 0;
      for (let i = 0; i < lineCount; i += 1) {
        if (tops[i]! <= visible) lineIdx = i;
      }
      const lineTop = tops[lineIdx]!;
      const anchor = scrollAnchor(scrollTop, paddingTop, lineIdx + 1, lineTop);
      const restored = scrollTopForAnchor(anchor, paddingTop, lineTop);

      if (scrollTop >= paddingTop + lineTop) {
        expect(Math.abs(restored - scrollTop)).toBeLessThan(1e-6);
      } else {
        expect(restored).toBeGreaterThanOrEqual(0);
      }

      const boundary = visibleTopHeight(paddingTop + lineTop, paddingTop);
      expect(boundary).toBeGreaterThan(lineTop);
    });
  });

  it("immersive leading marks preserve block invariants and never hide ordered numbers (#27 / a1f7dfb)", () => {
    const linePool = [
      "# Heading",
      "### Subheading",
      "> Quoted text",
      "> > Nested quote",
      "- Bullet item",
      "* Star item",
      "+ Plus item",
      "1. Ordered item",
      "12) Paren ordered",
      "- [ ] Open task",
      "- [x] Done task",
      "  - Nested bullet",
      "> - [ ] Quoted task",
      "Plain paragraph",
      "    Indented text",
      "",
    ];

    forAll(120, 0x27b2, (rng, run) => {
      const count = rng.int(1, 8);
      const lines = Array.from({ length: count }, () => rng.pick(linePool));
      const doc = lines.join("\n");
      const state = EditorState.create({ doc, extensions: [markdownLanguage] });
      ensureSyntaxTree(state, state.doc.length, 50);

      for (let lineNo = 1; lineNo <= state.doc.lines; lineNo += 1) {
        const line = state.doc.line(lineNo);
        const info = leadingMarkInfo(state, line);
        expect(info.start).toBeGreaterThanOrEqual(line.from);
        expect(info.contentStart).toBeGreaterThanOrEqual(info.start);
        expect(info.contentStart).toBeLessThanOrEqual(line.to);

        if (/^\d+[.)]\s/.test(line.text)) {
          expect(info.start).toBe(line.from);
        }
      }

      if (run >= 25) return;
      const parent = mountParent();
      const handle = createEditor({ parent, doc, mode: "immersive" });
      try {
        const pos = rng.int(0, doc.length);
        handle.view.dispatch({ selection: { anchor: pos } });
        normalizeImmersiveSelection(handle.view);
        const head = handle.view.state.selection.main.head;
        const line = handle.view.state.doc.lineAt(head);
        const info = leadingMarkInfo(handle.view.state, line);
        expect(head).toBeGreaterThanOrEqual(info.start);
      } finally {
        handle.destroy();
        parent.remove();
      }
    });
  });

  it("collectCodeBlocks returns sorted, non-overlapping visible line ranges (#30 / 3acc319)", () => {
    const blocks = [
      "```ts\nconst x = 1;\nconst y = 2;\n```",
      "~~~\nhello\n~~~",
      "> ```js\n> return 42;\n> ```",
      "    indented code\n    line two",
      "Plain paragraph text.",
      "# Heading",
    ];
    forAll(60, 0x30c3, (rng) => {
      const doc = Array.from({ length: rng.int(2, 6) }, () => rng.pick(blocks)).join("\n\n");
      const parent = mountParent();
      const handle = createEditor({ parent, doc, mode: "live" });
      try {
        ensureSyntaxTree(handle.view.state, handle.view.state.doc.length, 50);
        const { chunks } = collectCodeBlocks(handle.view);
        for (let i = 0; i < chunks.length; i += 1) {
          const item = chunks[i]!;
          expect(item.from).toBeGreaterThanOrEqual(0);
          expect(item.to).toBeGreaterThanOrEqual(item.from);
          expect(item.to).toBeLessThanOrEqual(handle.view.state.doc.length);
          if (i > 0) {
            expect(item.from).toBeGreaterThanOrEqual(chunks[i - 1]!.to);
          }
        }
      } finally {
        handle.destroy();
        parent.remove();
      }
    });
  });

  it("balanced link brackets stay symmetric and task checkbox toggles only its own marker (#6, #38, #74)", () => {
    const parents: HTMLDivElement[] = [];
    try {
      forAll(40, 0x74d4, (rng) => {
        const prefix = Array.from({ length: rng.int(0, 3) }, () =>
          rng.pick(["intro", "- [ ] first", "plain line"]),
        ).join("\n");
        const multiLineTail = rng.bool();
        const link = multiLineTail
          ? "[label](\nhttps://example.com)"
          : "[label](https://example.com)";
        const doc = `${prefix}\n\n${link}\n\n- [ ] target task\n- [x] other task`;
        const parent = mountParent();
        parents.push(parent);
        const handle = createEditor({ parent, doc, mode: "live" });
        try {
          ensureSyntaxTree(handle.view.state, handle.view.state.doc.length, 1000);
          handle.view.dispatch({ selection: { anchor: 0 } });
          const text = handle.view.contentDOM.textContent ?? "";
          if (multiLineTail) {
            expect(text).toContain("[label](");
          }
          const boxes = [...handle.view.contentDOM.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
          const targetBox = boxes.find((box) =>
            box.closest(".cm-line")?.textContent?.includes("target task"),
          );
          expect(targetBox).toBeDefined();
          const before = handle.view.state.doc.toString();
          targetBox!.click();
          const after = handle.view.state.doc.toString();
          expect(after).toContain("- [x] target task");
          expect(after.replace("- [x] target task", "- [ ] target task")).toBe(before);
        } finally {
          handle.destroy();
        }
      });
    } finally {
      for (const p of parents) p.remove();
    }
  });

  it("focused task checkbox intercepts non-navigation keys and editing events across platforms (#25 / 646e349)", () => {
    const platforms: readonly AppPlatform[] = ["macos", "windows", "linux"];
    const keys = [" ", "a", "b", "Enter", "Backspace", "Delete", "Tab", "Escape", "x"];
    const parent = mountParent();
    const doc = "- [ ] task one\n\nparagraph";
    const handle = createEditor({ parent, doc, mode: "live" });
    try {
      ensureSyntaxTree(handle.view.state, handle.view.state.doc.length, 1000);
      handle.view.dispatch({ selection: { anchor: doc.length } });
      const checkbox = handle.view.contentDOM.querySelector<HTMLInputElement>("input[type=checkbox]");
      expect(checkbox).not.toBeNull();

      forAll(100, 0x25e5, (rng) => {
        handle.view.dispatch({ selection: { anchor: doc.length } });
        const currentBox = handle.view.contentDOM.querySelector<HTMLInputElement>("input[type=checkbox]")!;
        const platform = rng.pick(platforms);
        const guard = attachCheckboxFocusGuard(handle.view, {
          platform,
          isDestroyed: () => false,
        });
        try {
          currentBox.focus();
          const key = rng.pick(keys);
          const metaKey = rng.bool(0.25);
          const ctrlKey = rng.bool(0.25);
          const altKey = rng.bool(0.2);
          const shiftKey = rng.bool(0.25);
          const event = new KeyboardEvent("keydown", {
            key,
            metaKey,
            ctrlKey,
            altKey,
            shiftKey,
            bubbles: true,
            cancelable: true,
          });
          currentBox.dispatchEvent(event);
          const primaryMod = platform === "macos" ? metaKey : ctrlKey;
          const bareSpace = key === " " && !altKey && !ctrlKey && !metaKey && !shiftKey;
          if (!primaryMod && !bareSpace && key !== "Tab" && key !== "Escape") {
            expect(event.defaultPrevented).toBe(true);
          }
          if (bareSpace) {
            expect(event.defaultPrevented).toBe(false);
          }
          expect(handle.view.state.doc.toString()).toBe(doc);
        } finally {
          guard.destroy();
        }
      });
    } finally {
      handle.destroy();
      parent.remove();
    }
  });

  it("scanFrontmatter and scanFrontmatterLines agree on every generated document (#81 / 07e0e61)", () => {
    const snippets = ["---", "...", "title: hi", "count: 3", "", "# Heading", "body line"];
    const newlines = ["\n", "\r\n", "\r"];
    forAll(200, 0x81f6, (rng) => {
      const nl = rng.pick(newlines);
      const bom = rng.bool(0.2) ? "\uFEFF" : "";
      const lines = Array.from({ length: rng.int(1, 6) }, () => rng.pick(snippets));
      const text = bom + lines.join(nl);
      const byString = scanFrontmatter(text, { requireOpeningNewline: true });
      const rawLines = text.split(/\r\n|\n|\r/);
      const cmDoc = Text.of(rawLines);
      const byLines = scanFrontmatterLines(cmDoc);

      expect(byLines?.closed ?? false).toBe(byString?.closed ?? false);
      if (byString?.closed && byLines?.closed) {
        expect(byLines.endLine).toBe(byString.endLine);
        if (nl === "\r\n") {
          const crlfCount = byString.to > byString.closingEnd
            ? byLines.endLine
            : byLines.endLine - 1;
          expect(byString.to - byLines.to).toBe(crlfCount);
        } else {
          expect(byLines.to).toBe(byString.to);
        }
      }
    });
  });

  it("headings-scanner matches Lezer parser differentially including lazy continuations and blank link labels (A6, A7)", () => {
    const linePool = [
      "# ATX H1",
      "## ATX H2 ##",
      "Paragraph text",
      "===",
      "---",
      "> Quoted line",
      "> ===",
      "> ---",
      "    indented line",
      "  indented two",
      "[",
      "]: /url",
      "[a]: /url",
      "- list item",
      "```",
      "$$",
      "",
    ];
    const extraCases = [
      "> Foo\n    bar\n> ===",
      "> Foo\n    bar\nbaz\n===",
      "[\n]: /url\n---",
      "[   \n  ]: /url\n===",
      "---\n$$\n> ---\n---\n]: /url\n# ATX H1\n]: /url\n## ATX H2 ##\n$$",
    ];

    const checkEquivalence = (docText: string) => {
      const state = EditorState.create({
        doc: docText,
        extensions: [markdown({ extensions: [GFM, frontmatterMarkdown, mathMarkdown] })],
      });
      ensureSyntaxTree(state, state.doc.length, 100);
      const fromLezer = extractHeadingsWithStatus(state).headings;
      const scan = createHeadingScanState(state.doc);
      while (!advanceHeadingScan(state.doc, scan, 1000)) {}
      expect(scan.headings).toEqual(fromLezer);
    };

    for (const c of extraCases) {
      checkEquivalence(c);
    }

    forAll(150, 0x67a7, (rng) => {
      const docText = Array.from({ length: rng.int(2, 10) }, () => rng.pick(linePool)).join("\n");
      checkEquivalence(docText);
    });
  });

  it("calloutHeading never leaks Object.prototype properties and renderMarkdownPreview never crashes (A3)", async () => {
    const protoNames = [
      "constructor",
      "toString",
      "valueOf",
      "hasOwnProperty",
      "isPrototypeOf",
      "propertyIsEnumerable",
      "toLocaleString",
      "note",
      "tip",
      "warning",
      "custom",
    ];
    await forAllAsync(40, 0xa3c3, async (rng) => {
      const name = rng.bool(0.6)
        ? rng.pick(protoNames)
        : rng.string("abcdefghijklmnopqrstuvwxyz", 1, 12);
      const parsed = calloutHeading(`[!${name}]`);
      expect(parsed).not.toBeNull();
      expect(typeof parsed!.label).toBe("string");
      expect(typeof parsed!.type).toBe("string");
      const html = await renderMarkdownPreview(`> [!${name}]\n> body`);
      expect(html).toContain("nicole-callout");
    });
  });
});
