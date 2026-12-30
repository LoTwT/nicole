import { markdown } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it, vi } from "vitest";

import { forAll, forAllAsync } from "../test-property";
import { readFrontmatter, applyFrontmatter } from "../app/frontmatter";
import {
  classifyLinkDestination,
  findHeadingByFragment,
  headingAnchorIds,
  visibleHeadingText,
} from "../app/link-navigation";
import {
  compileReadingCSS,
  defaultWritingPreferences,
} from "../app/writing-preferences";
import { useSettingsStore } from "../app/use-settings-store";
import {
  planLinkReferenceUpdates,
  renamedReferencePath,
} from "../app/link-references";
import { resolveWorkspaceRelativePath } from "../app/paths";
import { formatCommands } from "../commands/format";
import { createImageInsertion } from "../image-insertion";
import {
  formatImageDestination,
  formatMarkdownDestination,
  parseMarkdownDestination,
  resolveImageUrl,
  resolveLocalImagePath,
  workspaceImageUrl,
} from "../image-url";
import { createEditor } from "./index";
import { escapeMarkdownLinkText, htmlToMarkdown } from "./paste";
import { renderMermaid } from "./rendering/engines";
import { renderMarkdownPreview } from "./rendering/preview";
import { sanitizePreview, sanitizeSvg } from "./rendering/sanitize";

describe("links, sanitization, frontmatter, and formatting properties", () => {
  it("preview and SVG sanitizers block SVG data URIs, image-set, and CSS comment-in-string/escape smuggling (#56, A1, A2)", async () => {
    const evilPayloads = [
      `![x](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)`,
      `![x](DATA:IMAGE/SVG+XML,<svg/>)`,
      `![x](javascript:alert(1))`,
      `![x](vbscript:msgbox(1))`,
      `![x](file:///etc/passwd)`,
      `![x](//evil.example/a.png)`,
    ];
    for (const md of evilPayloads) {
      const html = await renderMarkdownPreview(md);
      expect(html).not.toMatch(/<img\b/i);
    }

    const cssBypassPayloads = [
      `<div style='--a: "/*"; background-image: url("https://evil.example/a.png"); --b: "*/"'>hi</div>`,
      `<div style="--a: '/*'; background: url(https://evil.example/a.png); --b: '*/'">hi</div>`,
      `<div style='--a: "\\&#13;&#10;/*"; background-image: url("https://evil.example/exfil.png"); --b: "*/"'>hi</div>`,
      `<div style='content: "\\2f\\2a"; background: url("https://evil.example/a.png"); content: "\\2a\\2f"'>hi</div>`,
      `<div style="background-image: image-set('https://evil.example/exfil.png' 1x)">hi</div>`,
      `<div style="background-image: -webkit-image-set('a.png' 1x)">hi</div>`,
      `<div style="background-image: \\69mage-set('a.png' 1x)">hi</div>`,
    ];
    for (const html of cssBypassPayloads) {
      const clean = sanitizePreview(html);
      expect(clean).not.toMatch(/style=/i);
    }

    const svgPayloads = [
      `<svg xmlns="http://www.w3.org/2000/svg"><style>.a{--a:"/*"}@import "https://evil.example/a.css";.b{--b:"*/"}</style><rect/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg"><style>.a{--a:"\\\r\n/*"}@import "https://evil.example/a.css";.b{--b:"*/"}</style><rect/></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill: image-set('https://evil.example/a.png' 1x)"/></svg>`,
    ];
    for (const svg of svgPayloads) {
      const clean = sanitizeSvg(svg);
      expect(clean).not.toMatch(/@import|image-set|evil\.example/i);
    }

    expect(
      compileReadingCSS(`p { --bg: image-set("https://evil.example/a.png" 1x); }`).error,
    ).not.toBeNull();
    expect(
      compileReadingCSS(`p { --bg: -webkit-image-set('a.png' 1x); }`).error,
    ).not.toBeNull();

    for (const badMermaid of [
      'flowchart TD\nA["/*"] --> B["https://evil.example"]\nstyle A fill:red\n%%{init:{"theme":"dark"}}%%\nC["*/"]',
      'flowchart TD\rstyle A fill:red',
    ]) {
      const rendered = await renderMermaid(badMermaid);
      expect(rendered).toContain("nicole-render-error");
    }
  });

  it("workspaceImageUrl enforces path-guard parity and single-segment encoding round-trip (#81 / 07e0e61)", () => {
    const validExts = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"];
    const invalidExts = [".md", ".html", ".txt", ".exe", ""];
    const chars = "abc123-_ 空格%#";

    forAll(250, 0x81b2, (rng) => {
      const gen = rng.bool(0.8) ? rng.int(1, 50) : rng.pick([0, -1, 1.5, Number.NaN]);
      const validGen = Number.isInteger(gen) && gen > 0;
      const badKind = rng.int(0, 6);
      let path: string;
      let shouldBeValid = validGen;

      if (badKind === 0) {
        const seg1 = rng.string(chars, 1, 6).replace(/^\.+$/, "a");
        const seg2 = rng.string(chars, 1, 6).replace(/^\.+$/, "b") + rng.pick(validExts);
        path = `${seg1}/${seg2}`;
        if (seg1.startsWith(".") || seg2.startsWith(".") || seg1.toLowerCase() === "node_modules") {
          shouldBeValid = false;
        }
      } else if (badKind === 1) {
        path = `../secret${rng.pick(validExts)}`;
        shouldBeValid = false;
      } else if (badKind === 2) {
        path = `.hidden/img${rng.pick(validExts)}`;
        shouldBeValid = false;
      } else if (badKind === 3) {
        path = `node_modules/pkg/a${rng.pick(validExts)}`;
        shouldBeValid = false;
      } else if (badKind === 4) {
        path = `assets/file${rng.pick(invalidExts)}`;
        shouldBeValid = false;
      } else if (badKind === 5) {
        path = `/abs/a${rng.pick(validExts)}`;
        shouldBeValid = false;
      } else {
        path = `dir\\img${rng.pick(validExts)}`;
        shouldBeValid = false;
      }

      const url = workspaceImageUrl(path, gen);
      if (!shouldBeValid) {
        expect(url).toBeNull();
      } else {
        expect(url).not.toBeNull();
        const prefix = `nicole-image://localhost/${gen}/`;
        expect(url!.startsWith(prefix)).toBe(true);
        const decoded = url!
          .slice(prefix.length)
          .split("/")
          .map((seg) => decodeURIComponent(seg))
          .join("/");
        expect(decoded).toBe(path);
      }
    });
  });

  it("resolveWorkspaceRelativePath never escapes root and is idempotent (#74 / 64ac7f7)", () => {
    const segments = ["a", "b", "c", ".", "..", "sub", "note.md", "foo%20bar.md", "bad%ZZ.md", "dir\\x.md", ""];
    forAll(250, 0x74c3, (rng) => {
      const source = `${rng.pick(["a", "a/b", "x"])}/src.md`;
      const raw = (rng.bool(0.2) ? "/" : "") +
        Array.from({ length: rng.int(1, 4) }, () => rng.pick(segments)).join("/");
      const resolved = resolveWorkspaceRelativePath(raw, source);
      if (resolved !== null) {
        expect(resolved.startsWith("/")).toBe(false);
        expect(resolved.startsWith("..")).toBe(false);
        expect(resolved.includes("\0")).toBe(false);
        expect(resolved.split("/").every((s) => s.length > 0 && s !== "." && s !== "..")).toBe(true);
        expect(resolveWorkspaceRelativePath(`/${resolved}`, source)).toBe(resolved);
      }
    });
  });

  it("formatMarkdownDestination and parseMarkdownDestination round-trip across special URL characters (#56 / 6bf2e67)", () => {
    const parts = [
      "notes",
      "doc",
      "a b",
      "file(1)",
      "a)b",
      "foo%20bar",
      "中文",
      "sub/dir",
      "#sec",
      "?x=1&y=2",
    ];
    forAll(250, 0x56d4, (rng) => {
      const raw = Array.from({ length: rng.int(1, 4) }, () => rng.pick(parts)).join(
        rng.pick(["/", "-", " ", ""]),
      ).trim();
      if (!raw) return;
      const formatted = formatMarkdownDestination(raw);
      expect(parseMarkdownDestination(formatted)).toBe(raw);
      expect(formatMarkdownDestination(parseMarkdownDestination(formatted))).toBe(formatted);
    });
  });

  it("insertTemplate places cursor accurately with and without prepended newline (#56 / 6bf2e67)", () => {
    const table = formatCommands.find((c) => c.id === "insert.table")!;
    const mathBlock = formatCommands.find((c) => c.id === "insert.math")!;
    const mermaid = formatCommands.find((c) => c.id === "insert.mermaid")!;
    expect(table).toBeDefined();
    expect(mathBlock).toBeDefined();
    expect(mermaid).toBeDefined();
    forAll(90, 0x56e5, (rng) => {
      const lineStart = rng.bool();
      const doc = lineStart ? "first\n" : "first line";
      const pos = lineStart ? doc.length : rng.int(1, doc.length);
      let state = EditorState.create({ doc, selection: { anchor: pos } });
      const cmd = rng.pick([table, mathBlock, mermaid]);
      const ran = cmd.run({
        view: {
          get state() {
            return state;
          },
          dispatch(...specs) {
            state = state.update(...specs).state;
          },
        },
        platform: "macos",
      });
      expect(ran).toBe(true);
      const sel = state.selection.main;
      expect(sel.from).toBeGreaterThanOrEqual(0);
      expect(sel.to).toBeLessThanOrEqual(state.doc.length);
      const selected = state.sliceDoc(sel.from, sel.to);
      if (cmd === table) {
        expect(selected).toBe("列 1");
      } else if (cmd === mathBlock) {
        expect(state.sliceDoc(sel.from - 3, sel.from)).toBe("$$\n");
        expect(state.sliceDoc(sel.to, sel.to + 3)).toBe("\n$$");
      } else {
        expect(state.sliceDoc(sel.from - 11, sel.from)).toBe("```mermaid\n");
      }
    });
  });

  it("planLinkReferenceUpdates rewrites out-and-back folder links and preserves target resolution (A4, P1-B)", () => {
    const direct = planLinkReferenceUpdates(
      [
        { path: "dir/a.md", content: "[sibling](../dir/b.md)\n[in](b.md)" },
        { path: "dir/b.md", content: "# B" },
      ],
      "dir",
      "dir2",
      true,
    );
    const updatedA = direct.find((u) => u.path === "dir/a.md");
    expect(updatedA).toBeDefined();
    expect(updatedA!.updatedContent).toBe("[sibling](b.md)\n[in](b.md)");

    const dirs = ["alpha", "beta", "alpha/sub", "gamma"];
    forAll(100, 0xa4f6, (rng) => {
      const isDir = rng.bool();
      const oldDir = rng.pick(["alpha", "beta"]);
      const newDir = oldDir === "alpha" ? "alpha2" : "beta2";
      const oldPath = isDir ? oldDir : `${oldDir}/target.md`;
      const newPath = isDir ? newDir : `${newDir}/renamed.md`;

      const docs = [
        {
          path: `${oldDir}/a.md`,
          content: `[rel](../${oldDir}/target.md)\n[same](target.md)\n[root](/${oldDir}/target.md)`,
        },
        {
          path: `${oldDir}/target.md`,
          content: "# target",
        },
        {
          path: `${rng.pick(dirs)}/other.md`,
          content: `[toTarget](/${oldDir}/target.md)\n[unrelated](https://example.com)`,
        },
      ];

      const updates = planLinkReferenceUpdates(docs, oldPath, newPath, isDir);
      const byOld = new Map(updates.map((u) => [u.path, u]));

      for (const doc of docs) {
        const movedSource = renamedReferencePath(doc.path, oldPath, newPath, isDir);
        const content = byOld.get(doc.path)?.updatedContent ?? doc.content;
        for (const m of content.matchAll(/\]\(([^)]+)\)/g)) {
          const dest = m[1]!;
          if (dest.startsWith("http")) continue;
          const resolved = resolveWorkspaceRelativePath(dest, movedSource);
          const expectedTarget = renamedReferencePath(`${oldDir}/target.md`, oldPath, newPath, isDir);
          expect(resolved).toBe(expectedTarget);
        }
      }
    });
  });

  it("frontmatter read/apply round-trips cleanly across LF, CRLF, and standalone CR (A5)", () => {
    const newlines = ["\n", "\r\n", "\r"] as const;
    const words = ["hello", "world", "中文标题", "draft-1", "test value"];
    forAll(90, 0xa5b7, (rng) => {
      const nl = rng.pick(newlines);
      const title = rng.pick(words);
      const nextTitle = rng.pick(words.filter((w) => w !== title));
      const source = `---${nl}title: ${title}${nl}---${nl}# Body${nl}`;
      const draft = readFrontmatter(source);
      expect(draft.fields).toEqual([{ id: 0, key: "title", kind: "text", value: title }]);

      const edit = applyFrontmatter(draft, [
        { id: 0, key: "title", kind: "text", value: nextTitle },
        { id: 1, key: "tags", kind: "yaml", value: `- one${nl}- two` },
      ]);
      expect(edit).not.toBeNull();
      const nextSource =
        source.slice(0, edit!.from) + edit!.insert + source.slice(edit!.to);
      const roundTripped = readFrontmatter(nextSource);
      expect(roundTripped.fields[0]).toEqual({
        id: 0,
        key: "title",
        kind: "text",
        value: nextTitle,
      });
      expect(roundTripped.fields[1]?.key).toBe("tags");
      expect(roundTripped.fields[1]?.kind).toBe("yaml");
    });
  });

  it("randomized CSS/SVG/unclosed-url/image() sanitizer fuzzing blocks all external resources (C1, #56c, #109-A1/A2)", async () => {
    const funcs = [
      `url('https://evil.example/leak'`,
      `url("https://evil.example/leak"`,
      `url(https://evil.example/leak`,
      `url('https://evil.example/leak')`,
      `image('https://evil.example/leak')`,
      `image-set('https://evil.example/leak' 1x)`,
      `-webkit-image-set('https://evil.example/leak' 1x)`,
      `@import "https://evil.example/x.css"`,
    ];
    await forAllAsync(60, 0xc1f1, async (rng) => {
      let expr = rng.pick(funcs);
      if (rng.bool(0.4)) expr = expr.toUpperCase();
      const allowedProp = rng.bool() ? "--bg" : "background-color";
      const styleDecl = rng.bool(0.4)
        ? `--a:"/*"; background-image: ${expr}; --b:"*/"`
        : `background-image: ${expr}`;
      const readingDecl = rng.bool(0.4)
        ? `--a:"/*"; ${allowedProp}: ${expr}; --b:"*/"`
        : `${allowedProp}: ${expr}`;

      const htmlOut = sanitizePreview(`<div style='${styleDecl}'>hi</div>`);
      expect(htmlOut).not.toMatch(/style=/i);

      const svgOut = sanitizeSvg(
        `<svg xmlns="http://www.w3.org/2000/svg"><style>rect{${styleDecl}}</style><rect style='${styleDecl}'/></svg>`,
      );
      expect(svgOut).not.toMatch(/<style/i);
      expect(svgOut).not.toMatch(/style=/i);

      expect(compileReadingCSS(`p { ${readingDecl} }`).error).not.toBeNull();
    });

    const dataSvgCases = [
      "data:image/svg+xml,<svg/>",
      "DATA:IMAGE/SVG+XML;base64,PHN2Zz48L3N2Zz4=",
      "  DaTa:ImAgE/sVg+XmL,%3Csvg%3E",
    ];
    for (const uri of dataSvgCases) {
      expect(await renderMarkdownPreview(`![a](${uri})`)).not.toMatch(/<img\b/i);
    }

    const mermaidDirectives = [
      "style A fill:#f00",
      "classDef bad fill:#f00",
      "%%{init: {'theme': 'dark'}}%%",
      "---\ntitle: x\n---",
    ];
    const lineBreaks = ["\n", "\r\n", "\r"];
    await forAllAsync(16, 0xa2f2, async (rng) => {
      const nl = rng.pick(lineBreaks);
      const src = `graph TD${nl}A-->B${nl}${rng.pick(mermaidDirectives)}`;
      const rendered = await renderMermaid(src);
      expect(rendered).toContain("nicole-render-error");
    });
  });

  it("formatImageDestination never decodes %2F or %2e%2e into live path separators or traversals (C4.2)", () => {
    const trickySegments = ["a%2Fb.png", "a%2fb.png", "%2e%2e", "%2E%2E", "my photo.png", "图片 1.png"];
    forAll(100, 0xc402, (rng) => {
      const seg = rng.pick(trickySegments);
      const input = `assets/${seg}`;
      const formatted = formatImageDestination(input);
      const parts = formatted.split("/");
      expect(parts.length).toBe(2);
      expect(parts[0]).toBe("assets");
      expect(parts[1]).not.toBe("..");
      expect(parts[1]).not.toBe(".");
    });
  });

  it("visibleHeadingText and headingAnchorIds preserve leading list/quote/heading prefixes with inline syntax (C8)", () => {
    const prefixes = ["1. ", "2. ", "- ", "> ", "# "];
    const words = ["Introduction", "Overview", "概述", "Setup"];
    const wrappers = [
      (w: string) => `*${w}*`,
      (w: string) => `**${w}**`,
      (w: string) => `\`${w}\``,
      (w: string) => `[${w}](https://example.com)`,
    ];
    forAll(80, 0xc801, (rng) => {
      const prefix = rng.pick(prefixes);
      const word = rng.pick(words);
      const wrap = rng.pick(wrappers);
      const plain = `${prefix}${word}`;
      const styled = `${prefix}${wrap(word)}`;
      expect(visibleHeadingText(styled)).toBe(visibleHeadingText(plain));
      expect(
        headingAnchorIds([{ level: 1, text: styled, position: 0, line: 1 }]),
      ).toEqual(
        headingAnchorIds([{ level: 1, text: plain, position: 0, line: 1 }]),
      );
    });
  });

  it("htmlToMarkdown rejects protocol-relative hrefs (C13.3)", () => {
    forAll(40, 0xc133, (rng) => {
      const host = `${rng.string("abcdef", 3, 8)}.example`;
      const path = rng.string("abcdef0123", 1, 8);
      const html = `<p><a href="//${host}/${path}">click</a></p>`;
      const result = htmlToMarkdown(html);
      expect(result.markdown).not.toContain(`//${host}`);
      expect(result.markdown).toBe("click");
    });
  });

  it("CSS comment-token smuggling is blocked across sanitizePreview, sanitizeSvg, and compileReadingCSS (#120)", () => {
    const smuggled = [
      `background-color: red/**/url("https://evil.example/a.png")`,
      `background: 0/**/image-set("https://evil.example/a.png" 1x)`,
      `background: 0/**/-webkit-image-set("a.png" 1x)`,
      `background-color: red/*x*/image("https://evil.example/a.png")`,
    ];
    for (const decl of smuggled) {
      expect(sanitizePreview(`<div style='${decl}'>x</div>`)).not.toMatch(/style=/i);
      const svg = sanitizeSvg(
        `<svg xmlns="http://www.w3.org/2000/svg"><style>rect{${decl}}</style><rect style='${decl}'/></svg>`,
      );
      expect(svg).not.toMatch(/<style|style=/i);
      expect(compileReadingCSS(`p { ${decl}; }`).error).not.toBeNull();
    }
  });

  it("resolveImageUrl/resolveLocalImagePath match classifyLinkDestination on escaped parens and entities, and heading anchors handle ref-links & emoji (#117, #118)", () => {
    const cases = [
      { raw: String.raw`assets/fig\(1\).png`, expected: "assets/fig(1).png" },
      { raw: "assets/a&amp;b.png", expected: "assets/a&b.png" },
      { raw: "assets/photo%201.png", expected: "assets/photo 1.png" },
      { raw: "<assets/my (1).png>", expected: "assets/my (1).png" },
    ];
    for (const tc of cases) {
      expect(resolveLocalImagePath(tc.raw, "notes/doc.md")).toBe(`notes/${tc.expected}`);
      expect(resolveImageUrl(tc.raw, "doc.md", 3)).toBe(workspaceImageUrl(tc.expected, 3));
      const classified = classifyLinkDestination(tc.raw, {
        kind: "workspace",
        path: "doc.md",
        root: "/ws",
      });
      expect(classified).toEqual({ kind: "workspace-file", path: tc.expected, fragment: null });
    }

    expect(visibleHeadingText("[API][ref] and [Guide][]")).toBe("API and Guide");
    const emojiHeadings = [
      { level: 1 as const, text: "🚀", position: 0, line: 1 },
      { level: 2 as const, text: "🎉", position: 5, line: 2 },
      { level: 2 as const, text: "Intro", position: 10, line: 3 },
    ];
    expect(headingAnchorIds(emojiHeadings)).toEqual(["", "", "intro"]);
    expect(findHeadingByFragment(emojiHeadings, "")).toBeNull();
    expect(findHeadingByFragment(emojiHeadings, "intro")?.line).toBe(3);
  });

  it("escapeMarkdownLinkText preserves valid single Link AST across backslashes, brackets, and inline code, createImageInsertion cleans stale tickets, and settingsWriteQueue guards rollback (#113, #117)", async () => {
    const parts = ["a", "[", "]", "\\", "\\[", "`x]y`", "`a`", "foo(1)", "中文"];
    forAll(150, 0x113e, (rng) => {
      const raw = Array.from({ length: rng.int(1, 5) }, () => rng.pick(parts))
        .join("")
        .replace(/\r|\n/g, "");
      const escaped = escapeMarkdownLinkText(raw);
      const md = `[${escaped}](https://example.com)`;
      const st = EditorState.create({ doc: md, extensions: [markdown()] });
      const tree = ensureSyntaxTree(st, st.doc.length, 1000)!;
      let linkEnd = -1;
      tree.iterate({
        enter(n) {
          if (n.name === "Link" && n.from === 0) linkEnd = n.to;
        },
      });
      expect(linkEnd, `raw=${JSON.stringify(raw)} md=${md}`).toBe(md.length);
    });

    const tableHtml = `<table><tr><th>H</th></tr><tr><td><a href="https://example.com">a|b\\</a></td></tr></table>`;
    const converted = htmlToMarkdown(tableHtml).markdown;
    expect(converted).toContain("\\|");
    expect(converted).toContain("\\\\](https://example.com)");

    const parent = document.createElement("div");
    document.body.append(parent);
    const handle = createEditor({ parent, doc: "hello", mode: "live" });
    try {
      handle.setReadOnly(true);
      expect(handle.createInsertionTicket(0, 0)).toBeNull();
      handle.setReadOnly(false);

      const released: unknown[] = [];
      let gen = 1;
      const fakeEditor = {
        containsPoint: () => true,
        createInsertionTicket: () => ({ id: 1 }) as never,
        insertImages: vi.fn((ticket, imgs) => {
          if (imgs.length === 0) released.push(ticket);
        }),
      } as never;
      const insertion = createImageInsertion({
        getEditor: () => fakeEditor,
        getFile: () => null,
        getGeneration: () => gen,
      });
      insertion.handlePaste({ id: 99 } as never);
      gen = 2;
      expect(released.length).toBe(1);
    } finally {
      handle.destroy();
      parent.remove();
    }

    let failFirst = true;
    const savedThemes: string[] = [];
    const store = useSettingsStore({
      onError: () => {},
      matchMedia: () =>
        ({
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
      storage: { getItem: () => null, removeItem: () => {} },
      backend: {
        getSettings: async () => ({
          writingPreferences: defaultWritingPreferences(),
          theme: "system",
          codeTheme: "default",
          background: { imageFile: "", detectedTheme: "", opacity: 0.18, fit: "cover", position: "center" },
          editorMode: "live",
          outlineVisible: false,
          formatToolbarVisible: false,
          showAllFiles: true,
          hideMarkdownExtension: false,
          uiFont: "",
          readingFont: "",
          codeFont: "",
          slashEnabled: { live: true, immersive: true, source: true },
          sidebarWidth: 252,
          recentFolders: [],
          expandedFolders: {},
        }),
        setTheme: async (next) => {
          await Promise.resolve();
          if (failFirst) {
            failFirst = false;
            throw new Error("transient disk error");
          }
          savedThemes.push(next);
        },
      },
    });
    try {
      await store.loadSettings();
      store.chooseTheme("dark");
      store.chooseTheme("light");
      await store.flushPendingWrites();
      expect(store.theme.value).toBe("light");
      expect(savedThemes).toEqual(["light"]);
    } finally {
      store.dispose();
    }
  });
});
