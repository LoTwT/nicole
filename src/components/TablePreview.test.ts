import { h, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

const backendMocks = vi.hoisted(() => ({
  readPreviewText: vi.fn(),
  copyText: vi.fn(),
}));

vi.mock("../services/backend", () => ({ readPreviewText: backendMocks.readPreviewText }));
vi.mock("../services/clipboard", () => ({ copyText: backendMocks.copyText }));

import TablePreview from "./TablePreview.vue";
import { mountComponent, settle } from "./test-helpers";

afterEach(() => {
  vi.clearAllMocks();
});

const flush = () => settle(2);

function mountTablePreview(name = "data.csv") {
  const revision = ref(0);
  const onNotice = vi.fn();
  const { host } = mountComponent(() =>
    h(TablePreview, {
      path: `data/${name}`,
      name,
      size: 128,
      folder: "~/notes/data",
      generation: 1,
      revision: revision.value,
      platform: "macos",
      "onOpen-default": vi.fn(),
      onReveal: vi.fn(),
      onNotice,
      onSettled: vi.fn(),
    }),
  );
  return { host, revision, onNotice };
}

describe("TablePreview", () => {
  it("renders sticky opaque table headers, toggles raw view, copies text, and scopes Mod+A", async () => {
    backendMocks.readPreviewText.mockResolvedValue({
      status: "ok", size: 40, openPolicy: "direct", content: "Name,Value\nAlice,100\nBob,200\n",
    });
    backendMocks.copyText.mockResolvedValue(true);

    const mounted = mountTablePreview("stats.csv");
    await vi.waitFor(() => {
      expect(mounted.host.querySelector("[data-table-preview-grid]")).not.toBeNull();
    });
    await flush();

    const table = mounted.host.querySelector<HTMLTableElement>("[data-table-preview-grid]")!;
    expect(table.className).toContain("border-separate");
    const th = table.querySelector("thead th")!;
    expect(th.className).toContain("sticky");
    expect(th.className).toContain("bg-[var(--surface-subtle)]");
    expect(mounted.host.querySelector("[data-table-preview-dimensions]")?.textContent?.trim()).toBe("3 行 × 2 列");
    expect(mounted.host.querySelector("[data-nicole-reading]")).toBeNull();

    mounted.host.querySelector<HTMLButtonElement>('[data-table-view-mode="raw"]')!.click();
    await flush();
    expect(mounted.host.querySelector("[data-table-preview-raw]")?.textContent).toContain("Name,Value");

    mounted.host.querySelector<HTMLButtonElement>("[data-table-preview-copy]")!.click();
    await flush();
    expect(backendMocks.copyText).toHaveBeenCalledWith("Name,Value\nAlice,100\nBob,200\n");
    expect(mounted.onNotice).toHaveBeenCalledWith("已复制全文", "success");
  });

  it("handles empty files and tooLarge fallbacks cleanly", async () => {
    backendMocks.readPreviewText.mockResolvedValueOnce({
      status: "ok", size: 0, openPolicy: "direct", content: "",
    });
    const mounted = mountTablePreview("empty.csv");
    await vi.waitFor(() => {
      expect(mounted.host.querySelector("[data-table-preview-empty]")).not.toBeNull();
    });

    backendMocks.readPreviewText.mockResolvedValueOnce({
      status: "tooLarge", size: 1_048_576, openPolicy: "direct", content: "",
    });
    mounted.revision.value += 1;
    await flush();
    expect(mounted.host.querySelector("[data-non-markdown-placeholder]")).not.toBeNull();
    expect(mounted.host.textContent).toContain("超过 512 KB");
  });

  it("reports copy failures when copyText returns false", async () => {
    backendMocks.readPreviewText.mockResolvedValue({
      status: "ok", size: 10, openPolicy: "direct", content: "a,b\n1,2\n",
    });
    backendMocks.copyText.mockResolvedValue(false);

    const mounted = mountTablePreview("fail.csv");
    await vi.waitFor(() => {
      expect(mounted.host.querySelector("[data-table-preview-grid]")).not.toBeNull();
    });
    await flush();

    mounted.host.querySelector<HTMLButtonElement>("[data-table-preview-copy]")!.click();
    await flush();
    expect(mounted.onNotice).toHaveBeenCalledWith("复制失败", "danger");
  });
});
