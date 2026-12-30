import { h, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenPolicy } from "../app/tabs";

const backendMocks = vi.hoisted(() => ({
  readPreviewText: vi.fn(),
  copyText: vi.fn(),
}));

vi.mock("../services/backend", () => ({ readPreviewText: backendMocks.readPreviewText }));
vi.mock("../services/clipboard", () => ({ copyText: backendMocks.copyText }));

import TextPreview from "./TextPreview.vue";
import { mountComponent, pressKey, settle } from "./test-helpers";

afterEach(() => {
  vi.clearAllMocks();
});

const flush = () => settle(2);

function previewPayload(
  content: string,
  options: { status?: string; size?: number; openPolicy?: OpenPolicy } = {},
) {
  return {
    status: options.status ?? "ok",
    size: options.size ?? content.length,
    openPolicy: options.openPolicy ?? "confirm",
    content,
  };
}

function mountTextPreview(
  overrides: {
    path?: string;
    name?: string;
    size?: number;
    folder?: string;
    generation?: number;
    revision?: number;
    platform?: "macos" | "windows" | "linux";
    missing?: boolean;
    openPolicy?: OpenPolicy;
    wordWrap?: boolean;
  } = {},
) {
  const path = ref(overrides.path ?? "src/app.ts");
  const name = ref(overrides.name ?? "app.ts");
  const size = ref(overrides.size ?? 120);
  const revision = ref(overrides.revision ?? 0);
  const missing = ref(overrides.missing ?? false);
  const wordWrap = ref(overrides.wordWrap ?? false);
  const onOpenDefault = vi.fn();
  const onReveal = vi.fn();
  const onNotice = vi.fn();
  const onSettled = vi.fn();
  const onMetaUpdate = vi.fn();

  const { host } = mountComponent(() =>
    h(TextPreview, {
      path: path.value,
      name: name.value,
      size: size.value,
      folder: overrides.folder ?? "~/notes/src",
      generation: overrides.generation ?? 1,
      revision: revision.value,
      platform: overrides.platform ?? "macos",
      missing: missing.value,
      openPolicy: overrides.openPolicy,
      wordWrap: wordWrap.value,
      "onUpdate:word-wrap": (next: boolean) => { wordWrap.value = next; },
      "onOpen-default": onOpenDefault,
      onReveal,
      onNotice,
      onSettled,
      "onMeta-update": onMetaUpdate,
    }),
  );
  return { host, path, name, size, revision, missing, wordWrap, onOpenDefault, onNotice };
}

describe("TextPreview", () => {
  it("highlights code lines, keeps line numbers in data-line attributes, supports copy and Mod+A", async () => {
    backendMocks.readPreviewText.mockResolvedValue(
      previewPayload("const x = 1;\nexport const y = x + 2;", { size: 64 }),
    );
    backendMocks.copyText.mockResolvedValue(true);

    const mounted = mountTextPreview({ path: "src/demo.ts", name: "demo.ts" });
    await vi.waitFor(() => {
      expect(mounted.host.querySelector("[data-text-preview-code]")).not.toBeNull();
    });
    await flush();

    const lines = mounted.host.querySelectorAll(".text-preview-line");
    expect(lines).toHaveLength(2);
    expect(lines[0]!.getAttribute("data-line")).toBe("1");
    expect(lines[1]!.getAttribute("data-line")).toBe("2");
    expect(mounted.host.querySelector("[data-text-preview-lines]")?.textContent?.trim()).toBe("2 行");
    expect(mounted.host.querySelector("[data-text-preview-code]")).not.toBeNull();
    expect(mounted.host.querySelector("[data-nicole-reading]")).toBeNull();

    mounted.host.querySelector<HTMLButtonElement>("[data-text-preview-copy]")!.click();
    await flush();
    expect(backendMocks.copyText).toHaveBeenCalledWith("const x = 1;\nexport const y = x + 2;");
    expect(mounted.onNotice).toHaveBeenCalledWith("已复制全文", "success");

    const selectAllChildren = vi.fn();
    vi.spyOn(window, "getSelection").mockReturnValue({ selectAllChildren } as unknown as Selection);
    pressKey(mounted.host.querySelector<HTMLElement>("[data-text-preview]")!, "a", { metaKey: true });
    expect(selectAllChildren).toHaveBeenCalledWith(mounted.host.querySelector("[data-text-preview-code]"));
  });

  it("escapes HTML files as source, skips highlighting on long single lines, and respects blocked openPolicy", async () => {
    backendMocks.readPreviewText.mockResolvedValue(
      previewPayload(`<script>window.pwn=1</script>${"a".repeat(4100)}`, {
        size: 5000,
        openPolicy: "blocked",
      }),
    );

    const mounted = mountTextPreview({ path: "src/index.html", name: "index.html", openPolicy: "blocked" });
    await vi.waitFor(() => {
      expect(mounted.host.querySelector("[data-text-preview-code]")).not.toBeNull();
    });
    await flush();

    expect(mounted.host.querySelector("script")).toBeNull();
    expect(mounted.host.textContent).toContain("<script>window.pwn=1</script>");

    const openBtn = mounted.host.querySelector<HTMLButtonElement>("[data-preview-open-default]")!;
    expect(openBtn.getAttribute("aria-disabled")).toBe("true");
    openBtn.click();
    await flush();
    expect(mounted.onOpenDefault).not.toHaveBeenCalled();
    expect(mounted.onNotice).toHaveBeenCalledWith("此文件为可执行或脚本类型，已禁用直接打开", "muted");
  });

  it("renders plain text without line numbers and falls back to placeholder for tooLarge/binary/invalidUtf8", async () => {
    backendMocks.readPreviewText.mockResolvedValueOnce(
      previewPayload("第一段\n第二段", { size: 10, openPolicy: "direct" }),
    );

    const mounted = mountTextPreview({ path: "notes.txt", name: "notes.txt" });
    await vi.waitFor(() => {
      expect(mounted.host.querySelector("[data-text-preview-plain]")).not.toBeNull();
    });
    expect(mounted.host.querySelector(".text-preview-line")).toBeNull();

    backendMocks.readPreviewText.mockResolvedValueOnce(
      previewPayload("", { status: "tooLarge", size: 900_000, openPolicy: "direct" }),
    );
    mounted.revision.value += 1;
    await flush();
    expect(mounted.host.querySelector("[data-non-markdown-placeholder]")).not.toBeNull();
    expect(mounted.host.textContent).toContain("超过 512 KB");

    backendMocks.readPreviewText.mockResolvedValueOnce(
      previewPayload("", { status: "invalidUtf8", size: 64, openPolicy: "direct" }),
    );
    mounted.revision.value += 1;
    await flush();
    expect(mounted.host.textContent).toContain("非 UTF-8");
  });

  it("strips POSIX trailing newline from line counts, reports copy failures, and keeps unwrapped w-max", async () => {
    backendMocks.readPreviewText.mockResolvedValueOnce(previewPayload("22\n", { size: 3 }));
    backendMocks.copyText.mockResolvedValueOnce(false);

    const mounted = mountTextPreview({ path: ".nvmrc", name: ".nvmrc" });
    await vi.waitFor(() => {
      expect(mounted.host.querySelector("[data-text-preview-code]")).not.toBeNull();
    });
    await flush();

    expect(mounted.host.querySelectorAll(".text-preview-line")).toHaveLength(1);
    expect(mounted.host.querySelector("[data-text-preview-lines]")?.textContent?.trim()).toBe("1 行");
    expect(mounted.host.querySelector("[data-text-preview-code]")?.className).toContain("w-max");

    mounted.host.querySelector<HTMLButtonElement>("[data-text-preview-copy]")!.click();
    await flush();
    expect(backendMocks.copyText).toHaveBeenCalledWith("22\n");
    expect(mounted.onNotice).toHaveBeenCalledWith("复制失败", "danger");

    backendMocks.readPreviewText.mockResolvedValueOnce(previewPayload("\n", { size: 1 }));
    mounted.revision.value += 1;
    await flush();
    expect(mounted.host.querySelector("[data-text-preview-empty]")).toBeNull();
    expect(mounted.host.querySelectorAll(".text-preview-line")).toHaveLength(1);
  });
});
