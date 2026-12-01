import { describe, expect, it } from "vitest";

import {
  createBacklinksIndex,
  findBacklinks,
  type BacklinkCandidateDocument,
} from "./backlinks";

describe("backlinks engine", () => {
  it("matches standard inline and reference Markdown links with relative, root-relative, fragment, and encoded destinations", () => {
    const docs: BacklinkCandidateDocument[] = [
      {
        path: "notes/a.md",
        content: [
          "Intro line",
          "  See [Guide](../docs/my%20guide.md#intro) here.  ",
          "Also [Root](/docs/my%20guide.md) and [Angle](<../docs/my guide.md>).",
          "Escaped [Parens](../docs/a\\(1\\).md) and entity [Dot](../docs/my&#32;guide.md).",
          "",
          "[ref]: ../docs/my%20guide.md \"Title\"",
        ].join("\n"),
      },
      {
        path: "index.md",
        content: "Direct [link](docs/my%20guide.md) and [parens](docs/a\\(1\\).md).",
      },
    ];

    const result = findBacklinks({
      targetPath: "docs/my guide.md",
      diskCandidates: docs,
      allMarkdownPaths: [
        "index.md",
        "notes/a.md",
        "docs/my guide.md",
        "docs/a(1).md",
      ],
    });

    expect(result.groups.map((g) => g.sourcePath)).toEqual([
      "index.md",
      "notes/a.md",
    ]);
    expect(result.totalMatches).toBe(6);

    const indexMatch = result.groups[0]!.matches[0]!;
    expect(indexMatch).toMatchObject({
      sourcePath: "index.md",
      line: 1,
      column: 8,
      kind: "markdown",
      context: "Direct [link](docs/my%20guide.md) and [parens](docs/a\\(1\\).md).",
    });
    expect(
      indexMatch.context.slice(indexMatch.matchStart, indexMatch.matchEnd),
    ).toBe("[link](docs/my%20guide.md)");

    const notesMatches = result.groups[1]!.matches;
    expect(notesMatches.map((m) => m.line)).toEqual([2, 3, 3, 4, 6]);
    expect(notesMatches[0]!.context).toBe(
      "See [Guide](../docs/my%20guide.md#intro) here.",
    );
    expect(
      notesMatches[0]!.context.slice(
        notesMatches[0]!.matchStart,
        notesMatches[0]!.matchEnd,
      ),
    ).toBe("[Guide](../docs/my%20guide.md#intro)");
    expect(
      notesMatches[4]!.context.slice(
        notesMatches[4]!.matchStart,
        notesMatches[4]!.matchEnd,
      ),
    ).toBe('[ref]: ../docs/my%20guide.md "Title"');

    const escapedResult = findBacklinks({
      targetPath: "docs/a(1).md",
      diskCandidates: docs,
      allMarkdownPaths: [
        "index.md",
        "notes/a.md",
        "docs/my guide.md",
        "docs/a(1).md",
      ],
    });
    expect(escapedResult.groups.map((g) => g.sourcePath)).toEqual([
      "index.md",
      "notes/a.md",
    ]);
    expect(escapedResult.totalMatches).toBe(2);
  });

  it("resolves wiki links with paths, aliases, and headings", () => {
    const docs: BacklinkCandidateDocument[] = [
      {
        path: "notes/a.md",
        content: [
          "Relative [[../docs/guide|My Guide]]",
          "Root [[/docs/guide#section]]",
          "With ext [[../docs/guide.md#s|Alias]]",
          "Same dir [[sibling]]",
        ].join("\n"),
      },
      {
        path: "docs/sub.md",
        content: "Local [[guide|Local Guide]]",
      },
    ];
    const allPaths = ["notes/a.md", "notes/sibling.md", "docs/guide.md", "docs/sub.md"];

    const guideBacklinks = findBacklinks({
      targetPath: "docs/guide.md",
      diskCandidates: docs,
      allMarkdownPaths: allPaths,
    });
    expect(guideBacklinks.groups.map((g) => g.sourcePath)).toEqual([
      "docs/sub.md",
      "notes/a.md",
    ]);
    expect(guideBacklinks.groups[0]!.matches).toHaveLength(1);
    expect(guideBacklinks.groups[0]!.matches[0]!.kind).toBe("wiki");
    expect(guideBacklinks.groups[1]!.matches.map((m) => m.line)).toEqual([1, 2, 3]);
    expect(
      guideBacklinks.groups[1]!.matches[0]!.context.slice(
        guideBacklinks.groups[1]!.matches[0]!.matchStart,
        guideBacklinks.groups[1]!.matches[0]!.matchEnd,
      ),
    ).toBe("[[../docs/guide|My Guide]]");
  });

  it("enforces strict priority for bare wiki links and refuses ambiguous basenames", () => {
    const source: BacklinkCandidateDocument = {
      path: "notes/a.md",
      content: "See [[topic]].",
    };

    // (a) Same directory wins over workspace root and other subdirectories.
    const allWithSameDir = ["notes/a.md", "notes/topic.md", "topic.md", "other/topic.md"];
    expect(
      findBacklinks({
        targetPath: "notes/topic.md",
        diskCandidates: [source],
        allMarkdownPaths: allWithSameDir,
      }).totalMatches,
    ).toBe(1);
    expect(
      findBacklinks({
        targetPath: "topic.md",
        diskCandidates: [source],
        allMarkdownPaths: allWithSameDir,
      }).totalMatches,
    ).toBe(0);
    expect(
      findBacklinks({
        targetPath: "other/topic.md",
        diskCandidates: [source],
        allMarkdownPaths: allWithSameDir,
      }).totalMatches,
    ).toBe(0);

    // (b) Workspace root wins when same-dir does not exist.
    const allWithRoot = ["notes/a.md", "topic.md", "other/topic.md"];
    expect(
      findBacklinks({
        targetPath: "topic.md",
        diskCandidates: [source],
        allMarkdownPaths: allWithRoot,
      }).totalMatches,
    ).toBe(1);
    expect(
      findBacklinks({
        targetPath: "other/topic.md",
        diskCandidates: [source],
        allMarkdownPaths: allWithRoot,
      }).totalMatches,
    ).toBe(0);

    // (c) Unique basename matches when neither same-dir nor root exists.
    const allUnique = ["notes/a.md", "deep/topic.md"];
    expect(
      findBacklinks({
        targetPath: "deep/topic.md",
        diskCandidates: [source],
        allMarkdownPaths: allUnique,
      }).totalMatches,
    ).toBe(1);

    // Ambiguous basename (>1 file shares basename, none in same-dir or root): do NOT guess!
    const allAmbiguous = ["notes/a.md", "deep/topic.md", "other/topic.md"];
    expect(
      findBacklinks({
        targetPath: "deep/topic.md",
        diskCandidates: [source],
        allMarkdownPaths: allAmbiguous,
      }).totalMatches,
    ).toBe(0);
    expect(
      findBacklinks({
        targetPath: "other/topic.md",
        diskCandidates: [source],
        allMarkdownPaths: allAmbiguous,
      }).totalMatches,
    ).toBe(0);
  });

  it("excludes images, code blocks, inline code, HTML, comments, frontmatter, escaped wiki syntax, embeds, and self-links", () => {
    const docs: BacklinkCandidateDocument[] = [
      {
        path: "source.md",
        content: [
          "---",
          "related: [target](target.md)",
          "wiki: [[target]]",
          "---",
          "",
          "Image: ![alt](target.md)",
          "Embed: ![[target]]",
          "Escaped: \\[[target]]",
          "Inline code: `[a](target.md)` and `[[target]]`",
          "",
          "```md",
          "[fenced](target.md)",
          "[[target]]",
          "```",
          "",
          "    [indented](target.md)",
          "    [[target]]",
          "",
          "<div>",
          "[[target]]",
          "</div>",
          "",
          "<!-- [[target]] [c](target.md) -->",
          "Inside link URL: [a]([[target]])",
          'Inside link title: [a](other.md "[[target]]")',
          "",
          "[ref-wiki]: [[target]]",
          "",
          "Valid double-escaped backslash before wiki: \\\\[[target]]",
        ].join("\n"),
      },
      {
        path: "target.md",
        content: "Self [link](target.md) and [[target]].",
      },
    ];

    const result = findBacklinks({
      targetPath: "target.md",
      diskCandidates: docs,
      allMarkdownPaths: ["source.md", "target.md", "other.md"],
    });

    // Only the double-escaped backslash `\\[[target]]` on the final line is valid prose!
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]!.sourcePath).toBe("source.md");
    expect(result.groups[0]!.matches).toHaveLength(1);
    expect(result.groups[0]!.matches[0]!.kind).toBe("wiki");
    expect(result.groups[0]!.matches[0]!.context).toBe(
      "Valid double-escaped backslash before wiki: \\\\[[target]]",
    );
  });

  it("overlays dirty open tabs over disk candidates", () => {
    const index = createBacklinksIndex();
    const diskCandidates: BacklinkCandidateDocument[] = [
      { path: "a.md", content: "Old link [target](target.md)" },
    ];
    const allPaths = ["a.md", "b.md", "target.md"];

    // Dirty tab a.md deletes its link; dirty tab b.md (absent from disk candidates) adds a new link.
    const result = index.findBacklinks({
      targetPath: "target.md",
      diskCandidates,
      allMarkdownPaths: allPaths,
      dirtyTabs: [
        { path: "a.md", content: "No links left" },
        { path: "b.md", content: "Unsaved [[target]] reference" },
      ],
    });

    expect(result.groups.map((g) => g.sourcePath)).toEqual(["b.md"]);
    expect(result.groups[0]!.matches[0]!.kind).toBe("wiki");
  });

  it("caches parsed outgoing links by (path, content) across tab switches", () => {
    const index = createBacklinksIndex();
    const diskCandidates: BacklinkCandidateDocument[] = [
      { path: "a.md", content: "See [b](b.md) and [c](c.md)" },
      { path: "b.md", content: "See [a](a.md)" },
      { path: "c.md", content: "See [a](a.md) and [[b]]" },
    ];
    const allPaths = ["a.md", "b.md", "c.md"];

    // Query for a.md parses b.md and c.md (2 misses, 0 hits).
    const forA = index.findBacklinks({
      targetPath: "a.md",
      diskCandidates,
      allMarkdownPaths: allPaths,
    });
    expect(forA.groups.map((g) => g.sourcePath)).toEqual(["b.md", "c.md"]);
    expect(index.stats()).toEqual({ hits: 0, misses: 2 });

    // Query for b.md parses a.md (1 miss) and hits cache for c.md (1 hit).
    const forB = index.findBacklinks({
      targetPath: "b.md",
      diskCandidates,
      allMarkdownPaths: allPaths,
    });
    expect(forB.groups.map((g) => g.sourcePath)).toEqual(["a.md", "c.md"]);
    expect(index.stats()).toEqual({ hits: 1, misses: 3 });

    // Query back for a.md hits cache for both b.md and c.md (0 new misses!).
    index.findBacklinks({
      targetPath: "a.md",
      diskCandidates,
      allMarkdownPaths: allPaths,
    });
    expect(index.stats()).toEqual({ hits: 3, misses: 3 });

    // Editing c.md invalidates only c.md.
    index.findBacklinks({
      targetPath: "a.md",
      diskCandidates,
      allMarkdownPaths: allPaths,
      dirtyTabs: [{ path: "c.md", content: "Changed [a](a.md)" }],
    });
    expect(index.stats()).toEqual({ hits: 4, misses: 4 });

    index.clear();
    expect(index.stats()).toEqual({ hits: 0, misses: 0 });
  });

  it("handles CRLF line endings and long lines with bounded context snippets", () => {
    const longPrefix = "x".repeat(120);
    const longSuffix = "y".repeat(120);
    const docs: BacklinkCandidateDocument[] = [
      {
        path: "crlf.md",
        content: `first\r\n${longPrefix}[target](target.md)${longSuffix}\r\nthird`,
      },
    ];
    const result = findBacklinks({
      targetPath: "target.md",
      diskCandidates: docs,
      allMarkdownPaths: ["crlf.md", "target.md"],
    });
    expect(result.totalMatches).toBe(1);
    const match = result.groups[0]!.matches[0]!;
    expect(match.line).toBe(2);
    expect(match.column).toBe(121);
    expect(match.context.length).toBeLessThanOrEqual(162);
    expect(match.context.slice(match.matchStart, match.matchEnd)).toBe(
      "[target](target.md)",
    );
  });

  it("resolves path-qualified wiki links containing literal % while enforcing traversal safety", () => {
    const docs: BacklinkCandidateDocument[] = [
      {
        path: "index.md",
        content: [
          "Relative [[docs/100% guide]]",
          "Root [[/docs/100% guide#sec|Full Guide]]",
          "Empty segment [[docs//100% guide]]",
          "Protocol-like [[//docs/100% guide]]",
          "Escape root [[../docs/100% guide]]",
        ].join("\n"),
      },
      {
        path: "notes/sub.md",
        content: [
          "Parent [[../100% guide]]",
          "Sibling dir [[../docs/100% guide]]",
          "Root [[/docs/100% guide]]",
          "Escape root [[../../100% guide]]",
          "Illegal char [[../docs/100% guide?x=1]]",
        ].join("\n"),
      },
    ];
    const allPaths = [
      "index.md",
      "notes/sub.md",
      "100% guide.md",
      "docs/100% guide.md",
    ];

    const docsGuide = findBacklinks({
      targetPath: "docs/100% guide.md",
      diskCandidates: docs,
      allMarkdownPaths: allPaths,
    });
    expect(docsGuide.groups.map((g) => g.sourcePath)).toEqual([
      "index.md",
      "notes/sub.md",
    ]);
    expect(docsGuide.groups[0]!.matches.map((m) => m.line)).toEqual([1, 2]);
    expect(docsGuide.groups[1]!.matches.map((m) => m.line)).toEqual([2, 3]);
    expect(docsGuide.totalMatches).toBe(4);

    const rootGuide = findBacklinks({
      targetPath: "100% guide.md",
      diskCandidates: docs,
      allMarkdownPaths: allPaths,
    });
    expect(rootGuide.groups.map((g) => g.sourcePath)).toEqual(["notes/sub.md"]);
    expect(rootGuide.groups[0]!.matches.map((m) => m.line)).toEqual([1]);
    expect(rootGuide.totalMatches).toBe(1);
  });

  it("excludes leading and trailing synthetic ellipses from truncated long-link match bounds", () => {
    const longLabel = "b".repeat(150);
    const docs: BacklinkCandidateDocument[] = [
      {
        path: "both-ellipses.md",
        content: `${"a".repeat(80)}[${longLabel}](target.md)${"c".repeat(40)}`,
      },
      {
        path: "trailing-ellipsis.md",
        content: `[${"d".repeat(180)}](target.md)`,
      },
    ];

    const result = findBacklinks({
      targetPath: "target.md",
      diskCandidates: docs,
      allMarkdownPaths: ["both-ellipses.md", "trailing-ellipsis.md", "target.md"],
    });
    expect(result.totalMatches).toBe(2);

    const both = result.groups.find((g) => g.sourcePath === "both-ellipses.md")!.matches[0]!;
    expect(both.context.startsWith("…")).toBe(true);
    expect(both.context.endsWith("…")).toBe(true);
    expect(both.matchStart).toBeGreaterThanOrEqual(1);
    expect(both.matchEnd).toBe(both.context.length - 1);
    const bothHighlight = both.context.slice(both.matchStart, both.matchEnd);
    expect(bothHighlight.startsWith("[b")).toBe(true);
    expect(bothHighlight.includes("…")).toBe(false);

    const trailing = result.groups.find((g) => g.sourcePath === "trailing-ellipsis.md")!.matches[0]!;
    expect(trailing.context.startsWith("…")).toBe(false);
    expect(trailing.context.endsWith("…")).toBe(true);
    expect(trailing.matchStart).toBe(0);
    expect(trailing.matchEnd).toBe(trailing.context.length - 1);
    const trailingHighlight = trailing.context.slice(trailing.matchStart, trailing.matchEnd);
    expect(trailingHighlight.startsWith("[d")).toBe(true);
    expect(trailingHighlight.includes("…")).toBe(false);
  });
});
