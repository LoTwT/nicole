import { describe, expect, it } from "vitest";

import {
  folderOpenFailureMessage,
  saveFailureMessage,
  saveStatusPresentation,
  selectBanner,
  tabProblem,
} from "./status";

const base = {
  deleted: false,
  externallyModified: false,
  saveError: null,
  mixedLineEndings: false,
  singleFile: false,
};

describe("banner priority", () => {
  it("shows deletion before every other banner", () => {
    const banner = selectBanner({
      ...base,
      deleted: true,
      externallyModified: true,
      saveError: "denied",
      mixedLineEndings: true,
      singleFile: true,
    });
    expect(banner?.kind).toBe("deleted");
    expect(banner?.actions).toEqual(["resave", "close-tab"]);
  });

  it("shows modification before save failure", () => {
    expect(
      selectBanner({ ...base, externallyModified: true, saveError: "denied" })?.kind,
    ).toBe("external-modified");
  });

  it("keeps the backend error only as banner detail", () => {
    const banner = selectBanner({
      ...base,
      saveError: "没有权限保存这个文件",
      saveErrorDetail: 'workspace: permission denied: "a.md"',
    });
    expect(banner?.message).toBe("没有权限保存这个文件");
    expect(banner?.detail).toBe('workspace: permission denied: "a.md"');
  });

  it("maps common save failures to short Chinese messages", () => {
    expect(saveFailureMessage('workspace: file is read-only: "a.md"')).toBe(
      "文件是只读的，无法保存",
    );
    expect(saveFailureMessage("permission denied")).toBe(
      "没有权限保存这个文件",
    );
    expect(saveFailureMessage("no space left on device")).toBe(
      "磁盘空间不足，无法保存",
    );
    expect(saveFailureMessage("no such file or directory")).toBe(
      "文件已被删除或移走，无法保存",
    );
    expect(saveFailureMessage("workspace: path is outside the folder")).toBe(
      "文件路径超出工作区，无法保存",
    );
    expect(saveFailureMessage("something unexpected")).toBe(
      "保存失败，请稍后重试",
    );
  });

  it("maps folder-open failures to short Chinese messages", () => {
    expect(folderOpenFailureMessage("open /blocked: permission denied")).toBe(
      "没有权限打开这个文件夹",
    );
    expect(folderOpenFailureMessage('workspace: not a folder: "/blocked"')).toBe(
      "所选项目不是文件夹",
    );
    expect(
      folderOpenFailureMessage(
        'workspace: folder cannot be opened as a workspace: "/blocked"',
      ),
    ).toBe("不能把这个文件夹作为工作区");
    expect(
      folderOpenFailureMessage(
        'workspace: folder was not chosen by the user: "/blocked"',
      ),
    ).toBe("无法打开这个文件夹");
    expect(
      folderOpenFailureMessage('workspace: folder is not absolute: "blocked"'),
    ).toBe("无法打开这个文件夹");
    expect(folderOpenFailureMessage("boom: unexpected failure")).toBe(
      "打开文件夹失败，请稍后重试",
    );
  });

  it("keeps the single-file notice last", () => {
    expect(selectBanner({ ...base, singleFile: true })?.kind).toBe("single-file");
  });
});

describe("save status", () => {
  it("uses the labels from the interface spec", () => {
    expect(saveStatusPresentation("editing", false)).toEqual({
      label: "编辑中",
      tone: "muted",
    });
    expect(saveStatusPresentation("saving", false)).toEqual({
      label: "保存中",
      tone: "muted",
    });
    expect(saveStatusPresentation("saved", false)).toEqual({
      label: "已保存",
      tone: "success",
    });
    expect(saveStatusPresentation("failed", false)?.tone).toBe("danger");
    expect(saveStatusPresentation("paused", false)).toEqual({
      label: "已暂停自动保存",
      tone: "warning",
    });
    expect(saveStatusPresentation("saved", true)?.label).toBe(
      "换行风格混合，未自动保存",
    );
  });

  it("marks only problem tabs", () => {
    expect(tabProblem(false, false, false)).toBeNull();
    expect(tabProblem(true, false, false)).toBe("danger");
    expect(tabProblem(false, false, true)).toBe("danger");
    expect(tabProblem(false, true, false)).toBe("warning");
  });
});

describe("restored banner", () => {
  it("offers keeping or loading the recovered content", () => {
    const banner = selectBanner({
      deleted: false,
      externallyModified: false,
      saveError: null,
      mixedLineEndings: false,
      singleFile: false,
      restored: true,
    });
    expect(banner?.kind).toBe("restored");
    expect(banner?.actions).toEqual(["keep-restored", "use-disk"]);
  });

  it("lets external and failure banners win", () => {
    expect(
      selectBanner({
        deleted: false,
        externallyModified: true,
        saveError: null,
        mixedLineEndings: false,
        singleFile: false,
        restored: true,
      })?.kind,
    ).toBe("external-modified");
    expect(
      selectBanner({
        deleted: false,
        externallyModified: false,
        saveError: "保存失败",
        mixedLineEndings: false,
        singleFile: false,
        restored: true,
      })?.kind,
    ).toBe("save-failed");
  });
});

describe("large document banners", () => {
  it("places forced-source and soft-warn banners between mixed-line-endings and single-file", () => {
    const forced = {
      reason: "bytes" as const,
      utf8Bytes: 6 * 1024 * 1024,
      maxLineLength: 120,
    };
    const warn = {
      reason: "long-line" as const,
      utf8Bytes: 20_000,
      maxLineLength: 15_000,
    };

    expect(
      selectBanner({
        ...base,
        mixedLineEndings: true,
        largeDocumentForced: forced,
        singleFile: true,
      })?.kind,
    ).toBe("mixed-line-endings");

    const forcedBanner = selectBanner({
      ...base,
      largeDocumentForced: forced,
      largeDocumentWarn: warn,
      singleFile: true,
    });
    expect(forcedBanner?.kind).toBe("large-document-forced");
    expect(forcedBanner?.tone).toBe("warning");
    expect(forcedBanner?.actions).toEqual([]);
    expect(forcedBanner?.message).toContain("6.0 MB");

    const warnBanner = selectBanner({
      ...base,
      largeDocumentWarn: warn,
      singleFile: true,
    });
    expect(warnBanner?.kind).toBe("large-document-warn");
    expect(warnBanner?.tone).toBe("warning");
    expect(warnBanner?.actions).toEqual([
      "switch-source",
      "dismiss-large-warning",
    ]);
    expect(warnBanner?.message).toContain("15,000");
  });
});
