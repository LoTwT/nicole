import { createApp, h, nextTick, ref, type App as VueApp } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenPolicy } from "../app/tabs";

const backendMocks = vi.hoisted(() => ({
  readPreviewText: vi.fn(),
  copyText: vi.fn(),
}));

vi.mock("../services/backend", () => ({
  readPreviewText: backendMocks.readPreviewText,
}));
vi.mock("../services/clipboard", () => ({
  copyText: backendMocks.copyText,
}));

import TextPreview from "./TextPreview.vue";

let app: VueApp | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
  vi.clearAllMocks();
});

async function flush() {
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

function mountTextPreview(overrides: {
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
} = {}) {
  const path = ref(overrides.path ?? "src/app.ts");
  const name = ref(overrides.name ?? "app.ts");
  const size = ref(overrides.size ?? 120);
  const folder = ref(overrides.folder ?? "~/notes/src");
  const revision = ref(overrides.revision ?? 0);
  const missing = ref(overrides.missing ?? false);
  const wordWrap = ref(overrides.wordWrap ?? false);
  const onOpenDefault = vi.fn();
  const onReveal = vi.fn();
  const onNotice = vi.fn();
  const onSettled = vi.fn();
  const onMetaUpdate = vi.fn();

  host = document.createElement("div");
  document.body.appendChild(host);
  app = createApp({
    render: () =>
      h(TextPreview, {
        path: path.value,
        name: name.value,
        size: size.value,
        folder: folder.value,
        generation: overrides.generation ?? 1,
        revision: revision.value,
        platform: overrides.platform ?? "macos",
        missing: missing.value,
        openPolicy: overrides.openPolicy,
        wordWrap: wordWrap.value,
        "onUpdate:word-wrap": (next: boolean) => {
          wordWrap.value = next;
        },
        "onOpen-default": onOpenDefault,
        onReveal,
        onNotice,
        onSettled,
        "onMeta-update": onMetaUpdate,
      }),
  });
  app.mount(host);
  return {
    host,
    path,
    name,
    size,
    revision,
    missing,
    wordWrap,
    onOpenDefault,
    onReveal,
    onNotice,
    onSettled,
    onMetaUpdate,
  };
}

describe("TextPreview", () => {
  it("highlights code lines, keeps line numbers in data-line attributes, supports copy and Mod+A", async () => {
    backendMocks.readPreviewText.mockResolvedValue({
      status: "ok",
      size: 64,
      openPolicy: "confirm",
      content: "const x = 1;\nexport const y = x + 2;",
    });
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
    expect(backendMocks.copyText).toHaveBeenCalledWith(
      "const x = 1;\nexport const y = x + 2;",
    );
    expect(mounted.onNotice).toHaveBeenCalledWith("已复制全文", "success");

    const selectAllChildren = vi.fn();
    vi.spyOn(window, "getSelection").mockReturnValue({
      selectAllChildren,
    } as unknown as Selection);
    const root = mounted.host.querySelector<HTMLElement>("[data-text-preview]")!;
    root.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", metaKey: true, bubbles: true, cancelable: true }),
    );
    expect(selectAllChildren).toHaveBeenCalledWith(
      mounted.host.querySelector("[data-text-preview-code]"),
    );
  });

  it("escapes HTML files as source, skips highlighting on long single lines, and respects blocked openPolicy", async () => {
    backendMocks.readPreviewText.mockResolvedValue({
      status: "ok",
      size: 5000,
      openPolicy: "blocked",
      content: `<script>window.pwn=1</script>${"a".repeat(4100)}`,
    });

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
    expect(mounted.onNotice).toHaveBeenCalledWith(
      "此文件为可执行或脚本类型，已禁用直接打开",
      "muted",
    );
  });

  it("renders plain text without line numbers and falls back to placeholder for tooLarge/binary/invalidUtf8", async () => {
    backendMocks.readPreviewText.mockResolvedValueOnce({
      status: "ok",
      size: 10,
      openPolicy: "direct",
      content: "第一段\n第二段",
    });

    const mounted = mountTextPreview({ path: "notes.txt", name: "notes.txt" });
    await vi.waitFor(() => {
      expect(mounted.host.querySelector("[data-text-preview-plain]")).not.toBeNull();
    });
    expect(mounted.host.querySelector(".text-preview-line")).toBeNull();

    backendMocks.readPreviewText.mockResolvedValueOnce({
      status: "tooLarge",
      size: 900_000,
      openPolicy: "direct",
      content: "",
    });
    mounted.revision.value += 1;
    await flush();
    expect(mounted.host.querySelector("[data-non-markdown-placeholder]")).not.toBeNull();
    expect(mounted.host.textContent).toContain("超过 512 KB");

    backendMocks.readPreviewText.mockResolvedValueOnce({
      status: "invalidUtf8",
      size: 64,
      openPolicy: "direct",
      content: "",
    });
    mounted.revision.value += 1;
    await flush();
    expect(mounted.host.textContent).toContain("非 UTF-8");
  });

  it("strips POSIX trailing newline from line counts, reports copy failures, and keeps unwrapped w-max", async () => {
    backendMocks.readPreviewText.mockResolvedValueOnce({
      status: "ok",
      size: 3,
      openPolicy: "confirm",
      content: "22\n",
    });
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

    backendMocks.readPreviewText.mockResolvedValueOnce({
      status: "ok",
      size: 1,
      openPolicy: "confirm",
      content: "\n",
    });
    mounted.revision.value += 1;
    await flush();
    expect(mounted.host.querySelector("[data-text-preview-empty]")).toBeNull();
    expect(mounted.host.querySelectorAll(".text-preview-line")).toHaveLength(1);
  });
});
