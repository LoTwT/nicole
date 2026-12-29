import { describe, expect, it } from "vitest";

import {
  absoluteBaseName,
  absoluteParent,
  displayPath,
  isInFolder,
  joinWorkspacePath,
  relativePath,
} from "./paths";

describe("path display", () => {
  it("abbreviates the home folder across POSIX and Windows backslash paths", () => {
    expect(displayPath("/Users/me/notes", "/Users/me")).toBe("~/notes");
    expect(displayPath("/Users/me", "/Users/me")).toBe("~");
    expect(displayPath("/tmp/x", "/Users/me")).toBe("/tmp/x");
    expect(displayPath("/Users/me2/notes", "/Users/me")).toBe(
      "/Users/me2/notes",
    );

    expect(displayPath("C:\\Users\\alice\\notes", "C:\\Users\\alice")).toBe(
      "~\\notes",
    );
    expect(displayPath("c:\\Users\\alice\\notes\\a.md", "C:\\Users\\alice\\")).toBe(
      "~\\notes\\a.md",
    );
    expect(displayPath("c:\\Users\\alice", "C:\\Users\\alice")).toBe("~");
    expect(displayPath("C:\\Users\\alice2\\notes", "C:\\Users\\alice")).toBe(
      "C:\\Users\\alice2\\notes",
    );
    expect(displayPath("D:\\Users\\alice\\notes", "C:\\Users\\alice")).toBe(
      "D:\\Users\\alice\\notes",
    );
  });

  it("joins workspace root and relative paths using the root separator without double slashes", () => {
    expect(joinWorkspacePath("/Users/alice/ws", "sub/a.md")).toBe(
      "/Users/alice/ws/sub/a.md",
    );
    expect(joinWorkspacePath("/", "sub/a.md")).toBe("/sub/a.md");
    expect(joinWorkspacePath("C:\\Users\\alice\\ws", "sub/a.md")).toBe(
      "C:\\Users\\alice\\ws\\sub\\a.md",
    );
    expect(joinWorkspacePath("C:\\Users\\alice\\ws\\", "sub/a.md")).toBe(
      "C:\\Users\\alice\\ws\\sub\\a.md",
    );
    expect(joinWorkspacePath("C:\\", "sub/a.md")).toBe("C:\\sub\\a.md");
    expect(joinWorkspacePath("C:\\", "")).toBe("C:\\");
  });

  it("works with absolute paths", () => {
    expect(absoluteBaseName("/tmp/a.md")).toBe("a.md");
    expect(absoluteParent("/tmp/a.md")).toBe("/tmp");
    expect(absoluteParent("/a.md")).toBe("/");
    expect(absoluteBaseName("C:\\Users\\alice\\a.md")).toBe("a.md");
    expect(absoluteParent("C:\\Users\\alice\\a.md")).toBe("C:\\Users\\alice");
  });

  it("checks workspace containment by segment across drive casing", () => {
    expect(isInFolder("/notes", "/notes/a.md")).toBe(true);
    expect(isInFolder("/notes", "/notes-other/a.md")).toBe(false);
    expect(relativePath("/notes", "/notes/a.md")).toBe("a.md");
    expect(isInFolder("C:\\Users\\alice\\ws", "c:\\Users\\alice\\ws\\sub\\a.md")).toBe(
      true,
    );
    expect(
      isInFolder("C:\\Users\\alice\\ws", "C:\\Users\\alice\\ws2\\sub\\a.md"),
    ).toBe(false);
    expect(
      relativePath("C:\\Users\\alice\\ws", "c:\\Users\\alice\\ws\\sub\\a.md"),
    ).toBe("sub/a.md");
  });
});
