import { EditorState } from "@codemirror/state";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { describe, expect, it } from "vitest";

import { forAll } from "../test-property";
import { readFrontmatter, applyFrontmatter } from "../app/frontmatter";
import { compileReadingCSS } from "../app/writing-preferences";
import {
  planLinkReferenceUpdates,
  renamedReferencePath,
} from "../app/link-references";
import { resolveWorkspaceRelativePath } from "../app/paths";
import { formatCommands } from "../commands/format";
import {
  formatMarkdownDestination,
  parseMarkdownDestination,
  workspaceImageUrl,
} from "../image-url";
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
});
