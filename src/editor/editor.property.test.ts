import { EditorState, Text } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { ensureSyntaxTree, forceParsing } from "@codemirror/language";
import { describe, expect, it } from "vitest";

import { forAll, forAllAsync } from "../test-property";
import { attachCheckboxFocusGuard } from "./checkbox-focus";
import { collectCodeBlocks } from "./code-block";
import { scanFrontmatter, scanFrontmatterLines } from "./frontmatter";
import { extractHeadingsWithStatus, readHeadingsFromTree } from "./headings";
import {
  advanceHeadingScan,
  createHeadingScanState,
} from "./headings-scanner";
import { createEditor } from "./index";
import { leadingMarkInfo, normalizeImmersiveSelection } from "./immersive-guard";
import { inExcludedContext } from "./markdown-context";
import { calloutHeading, frontmatterMarkdown, mathMarkdown } from "./rendering/syntax";
import { renderMarkdownPreview } from "./rendering/preview";
import {
  scrollAnchor,
  scrollTopForAnchor,
  visibleTopHeight,
} from "./scroll";
import { splitTableRow } from "./tables/model";
import { splitEdgeWhitespace } from "./whitespace";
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
        forceParsing(handle.view, handle.view.state.doc.length, 50);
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
          forceParsing(handle.view, handle.view.state.doc.length, 1000);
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
      forceParsing(handle.view, handle.view.state.doc.length, 1000);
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
      '[a]: /url "t1',
      't2"',
      "- list item",
      "1. first",
      "2. # List Heading",
      "```",
      "$$",
      "$$　",
      ">\t$$",
      ">\t# Quoted Math",
      "",
    ];
    const extraCases = [
      "> Foo\n    bar\n> ===",
      "> Foo\n    bar\nbaz\n===",
      "[\n]: /url\n---",
      "[   \n  ]: /url\n===",
      "---\n$$\n> ---\n---\n]: /url\n# ATX H1\n]: /url\n## ATX H2 ##\n$$",
      "1. a\n2. # Heading",
      "- a\n  1. b\n  2. # Heading",
      '[a]: /url "t1\nt2"\n===',
      '[a]: /url\n"unclosed title\n===',
      '[a]: /url\n"t1\nt2" extra\n===',
      '[a]: /url\n"t1\nt2"\n===',
      "$$　\n# Heading\n$$",
      ">\t$$\n>\t# Heading\n>\t$$",
      ">\tFoo\n>\t===",
      '[a]: /url\nParagraph\n"title"\n===',
      "| a | b |\n| --- | --- |",
      `${"- ".repeat(9000)}\n# After Huge Thematic Break`,
    ];

    const checkEquivalence = (docText: string) => {
      const state = EditorState.create({
        doc: docText,
        extensions: [markdown({ extensions: [GFM, frontmatterMarkdown, mathMarkdown] })],
      });
      const fullTree = ensureSyntaxTree(state, state.doc.length, 5000)!;
      const fromLezer = readHeadingsFromTree(state, fullTree);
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

  it("frontmatter isolates Markdown syntax inside closed YAML from headings, code blocks, and leading marks (A11 / #109)", () => {
    const fmLines = [
      "title: # Not a heading",
      "quote: > not a quote",
      "task: - [ ] not a task",
      "code: ```ts",
      "table: | a | b |",
      "math: $$x^2$$",
    ];
    const bodyBlocks = [
      "# Real Heading",
      "## Real Subheading",
      "```js\nconst x = 1;\n```",
      "- [ ] Real task",
      "> Real quote",
    ];
    forAll(80, 0xa11f, (rng) => {
      const opener = rng.bool(0.3) ? "\uFEFF---" : "---";
      const closer = rng.bool() ? "---" : "...";
      const fmBody = Array.from({ length: rng.int(1, 4) }, () => rng.pick(fmLines)).join("\n");
      const body = Array.from({ length: rng.int(1, 3) }, () => rng.pick(bodyBlocks)).join("\n\n");
      const doc = `${opener}\n${fmBody}\n${closer}\n\n${body}`;
      const fm = scanFrontmatter(doc);
      expect(fm?.closed).toBe(true);
      const fmEnd = fm!.to;

      const state = EditorState.create({
        doc,
        extensions: [markdown({ extensions: [GFM, frontmatterMarkdown, mathMarkdown] })],
      });
      ensureSyntaxTree(state, state.doc.length, 5000);
      for (const h of extractHeadingsWithStatus(state).headings) {
        expect(h.position).toBeGreaterThanOrEqual(fmEnd);
      }
      const scan = createHeadingScanState(state.doc);
      while (!advanceHeadingScan(state.doc, scan, 1000)) {}
      expect(scan.headings).toEqual(extractHeadingsWithStatus(state).headings);
    });
  });

  it("task checkbox DOM node is reused across prefix edits and toggles the exact shifted marker (#6, #60)", () => {
    const parent = mountParent();
    try {
      forAll(25, 0x606b, (rng) => {
        const doc = "intro\n\n- [ ] task item\nfooter";
        const handle = createEditor({ parent, doc, mode: "live" });
        try {
          handle.view.dispatch({ selection: { anchor: 0 } });
          const beforeBox = parent.querySelector<HTMLInputElement>(".cm-nicole-checkbox-input");
          expect(beforeBox).not.toBeNull();

          const prefixInsert = `${rng.string("abc ", 1, 10)}\n`.repeat(rng.int(1, 3));
          handle.view.dispatch({ changes: { from: 0, to: 0, insert: prefixInsert } });

          const afterBox = parent.querySelector<HTMLInputElement>(".cm-nicole-checkbox-input");
          expect(afterBox).toBe(beforeBox);
          afterBox!.click();
          const lines = handle.view.state.doc.toString().split("\n");
          expect(lines.some((l) => l === "- [x] task item")).toBe(true);
        } finally {
          handle.destroy();
        }
      });
    } finally {
      parent.remove();
    }
  });

  it("splitTableRow never drops a lone pipe row to zero cells (C13.2)", () => {
    expect(splitTableRow("|")).toEqual([""]);
    expect(splitTableRow(" | ")).toEqual([""]);
    expect(splitTableRow("||")).toEqual([""]);
    forAll(100, 0xc132, (rng) => {
      const cols = rng.int(1, 6);
      const cells = Array.from({ length: cols }, () => rng.string("abc ", 0, 5).trim());
      const row = `| ${cells.join(" | ")} |`;
      expect(splitTableRow(row)).toEqual(cells);
    });
  });

  it("incremental Find match cache matches fresh full scan across arbitrary edits and boundaries", () => {
    const parent = mountParent();
    try {
      const checkCase = (
        initialDoc: string,
        query: string,
        caseSensitive: boolean,
        edits: readonly { from: number; to: number; insert: string }[],
      ) => {
        const inc = createEditor({ parent, doc: initialDoc, mode: "source" });
        try {
          inc.search.open(false);
          inc.search.setCaseSensitive(caseSensitive);
          inc.search.setQuery(query);
          for (const edit of edits) {
            inc.view.dispatch({ changes: edit });
            const curDoc = inc.view.state.doc.toString();
            const fresh = createEditor({ parent, doc: curDoc, mode: "source" });
            try {
              fresh.search.open(false);
              fresh.search.setCaseSensitive(caseSensitive);
              fresh.search.setQuery(query);
              const total = fresh.search.snapshot().total;
              expect(inc.search.snapshot().total).toBe(total);
              const incHasHighlight =
                inc.view.contentDOM.querySelector(".cm-searchMatch") !== null;
              const freshHasHighlight =
                fresh.view.contentDOM.querySelector(".cm-searchMatch") !== null;
              expect(incHasHighlight).toBe(freshHasHighlight);
              if (total > 0 && total <= 10) {
                inc.view.dispatch({ selection: { anchor: 0 } });
                fresh.view.dispatch({ selection: { anchor: 0 } });
                for (let step = 0; step < total; step += 1) {
                  inc.search.next();
                  fresh.search.next();
                  expect(inc.view.state.selection.main.from).toBe(
                    fresh.view.state.selection.main.from,
                  );
                  expect(inc.view.state.selection.main.to).toBe(
                    fresh.view.state.selection.main.to,
                  );
                  expect(inc.search.snapshot().current).toBe(
                    fresh.search.snapshot().current,
                  );
                }
              }
            } finally {
              fresh.destroy();
            }
          }
        } finally {
          inc.destroy();
        }
      };

      checkCase("foo b foo", "foo", true, [{ from: 5, to: 5, insert: "X" }]);
      checkCase("foo\nfoo", "\\n", true, [{ from: 3, to: 4, insert: "\n\n" }]);
      checkCase("aaa", "aa", false, [
        { from: 1, to: 1, insert: "a" },
        { from: 0, to: 2, insert: "" },
      ]);

      const alphabet = "fooabXFOO\n ";
      const queries = ["foo", "aa", "o b", "F", "\\n"];
      forAll(35, 0xf1d1, (rng) => {
        const initial = rng.string(alphabet, 0, 24);
        const query = rng.pick(queries);
        const cs = rng.bool();
        let len = initial.length;
        const edits: { from: number; to: number; insert: string }[] = [];
        for (let step = 0; step < 3; step += 1) {
          const from = rng.int(0, len);
          const to = rng.int(from, Math.min(len, from + 5));
          const insert = rng.string(alphabet, 0, 4);
          edits.push({ from, to, insert });
          len = len - (to - from) + insert.length;
        }
        checkCase(initial, query, cs, edits);
      });
    } finally {
      parent.remove();
    }
  });

  it("splitEdgeWhitespace runs in linear time and matches exact Unicode whitespace oracle", () => {
    const oracleSplit = (text: string) => {
      let start = 0;
      while (start < text.length && /\s/.test(text[start]!)) start++;
      let end = text.length;
      while (end > start && /\s/.test(text[end - 1]!)) end--;
      return {
        leading: text.slice(0, start),
        core: text.slice(start, end),
        trailing: text.slice(end),
      };
    };
    const chars = [" ", "\t", "\n", "\u00a0", "\u3000", "a", "中", "😀", ""];
    forAll(200, 0xe1d9, (rng) => {
      const sample = Array.from({ length: rng.int(0, 24) }, () => rng.pick(chars)).join("");
      expect(splitEdgeWhitespace(sample)).toEqual(oracleSplit(sample));
    });

    const adversarial = `${" ".repeat(30_000)}x`;
    const t0 = performance.now();
    const got = splitEdgeWhitespace(adversarial);
    expect(performance.now() - t0).toBeLessThan(20);
    expect(got.core).toBe("x");
    expect(got.trailing).toBe("");
  });

  it("Find incremental cache handles NFKD ligatures, astral emoji, and disjoint multi-range ChangeSet edits (#120)", () => {
    const parent = mountParent();
    try {
      const doc = "ﬁrst 😀 alpha\nmiddle\nomega ﬀ end";
      const inc = createEditor({ parent, doc, mode: "source" });
      try {
        inc.search.open(false);
        inc.search.setCaseSensitive(false);
        for (const q of ["fi", "ff", "😀", "a"]) {
          inc.search.setQuery(q);
          inc.view.dispatch({
            changes: [
              { from: 0, to: 0, insert: "fi " },
              { from: doc.length, to: doc.length, insert: " ff 😀" },
            ],
          });
          const fresh = createEditor({
            parent,
            doc: inc.view.state.doc.toString(),
            mode: "source",
          });
          try {
            fresh.search.open(false);
            fresh.search.setCaseSensitive(false);
            fresh.search.setQuery(q);
            expect(inc.search.snapshot().total).toBe(fresh.search.snapshot().total);
          } finally {
            fresh.destroy();
          }
        }
      } finally {
        inc.destroy();
      }
    } finally {
      parent.remove();
    }
  });

  it("20k math cap 3-way parity, GFM task trailing-whitespace parity, Live link/callout/image decorations, and inExcludedContext hold (#116, #120)", async () => {
    const overCapInline = `$${"x".repeat(20_005)}$`;
    const overCapState = EditorState.create({
      doc: overCapInline,
      extensions: [markdown({ extensions: [GFM, frontmatterMarkdown, mathMarkdown] })],
    });
    ensureSyntaxTree(overCapState, overCapState.doc.length, 2000);
    let hasMathNode = false;
    ensureSyntaxTree(overCapState, overCapState.doc.length, 2000)!.iterate({
      enter(n) {
        if (n.name === "InlineMath" || n.name === "BlockMath") hasMathNode = true;
      },
    });
    expect(hasMathNode).toBe(false);
    const overCapHtml = await renderMarkdownPreview(overCapInline);
    expect(overCapHtml).not.toContain("katex");

    const parent = mountParent();
    try {
      const richDoc = [
        "- [x]   ",
        "",
        "[empty]() and [titled](https://example.com \"Title\") and [ref][id]",
        "",
        "[id]: https://example.com",
        "",
        ">   [!NOTE] Padded Callout",
        "> Body",
        "",
        "<!-- comment block -->",
        "",
        "Inline $a + b$ math",
      ].join("\n");
      const handle = createEditor({ parent, doc: richDoc, mode: "live" });
      try {
        forceParsing(handle.view, handle.view.state.doc.length, 2000);
        handle.view.dispatch({ selection: { anchor: richDoc.length } });
        expect(handle.view.contentDOM.querySelectorAll("input[type=checkbox]").length).toBe(1);
        const renderedText = handle.view.contentDOM.textContent ?? "";
        expect(renderedText).not.toContain("](");
        expect(renderedText).not.toContain("][id]");
        expect(handle.view.contentDOM.querySelector(".cm-nicole-callout-label")).not.toBeNull();

        const commentPos = richDoc.indexOf("comment block");
        const mathPos = richDoc.indexOf("a + b");
        expect(inExcludedContext(handle.view.state, commentPos)).toBe(true);
        expect(inExcludedContext(handle.view.state, mathPos)).toBe(true);
      } finally {
        handle.destroy();
      }
    } finally {
      parent.remove();
    }
  });
});
