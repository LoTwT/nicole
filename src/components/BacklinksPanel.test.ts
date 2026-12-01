import { createApp, defineComponent, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BacklinkGroup, BacklinkMatch } from "../app/backlinks";
import BacklinksPanel from "./BacklinksPanel.vue";

let host: HTMLElement;
let app: ReturnType<typeof createApp> | null = null;

function mountPanel(
  props: {
    isSingleFile?: boolean;
    loading?: boolean;
    error?: string | null;
    groups?: readonly BacklinkGroup[];
    skippedCount?: number;
    truncated?: boolean;
    hideMarkdownExtension?: boolean;
  },
  onNavigate = vi.fn(),
) {
  host = document.createElement("div");
  document.body.append(host);
  let exposed: InstanceType<typeof BacklinksPanel> | null = null;
  const Wrapper = defineComponent({
    setup() {
      return () =>
        h(BacklinksPanel, {
          ref: (instance) => {
            exposed = instance as InstanceType<typeof BacklinksPanel> | null;
          },
          isSingleFile: props.isSingleFile ?? false,
          loading: props.loading ?? false,
          error: props.error ?? null,
          groups: props.groups ?? [],
          skippedCount: props.skippedCount ?? 0,
          truncated: props.truncated ?? false,
          hideMarkdownExtension: props.hideMarkdownExtension ?? false,
          onNavigate,
        });
    },
  });
  app = createApp(Wrapper);
  app.mount(host);
  return { onNavigate, getExposed: () => exposed };
}

beforeEach(() => {
  document.body.innerHTML = "";
  app = null;
});

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
});

describe("BacklinksPanel", () => {
  it("shows single-file empty state without notices", async () => {
    mountPanel({ isSingleFile: true, skippedCount: 2, truncated: true });
    await nextTick();
    expect(host.querySelector('[data-backlinks-empty="single-file"]')?.textContent?.trim()).toBe(
      "工作区外的单个文件无法查看反向链接",
    );
    expect(host.querySelector("[data-backlinks-notice]")).toBeNull();
  });

  it("shows empty, loading, and error states", async () => {
    mountPanel({ loading: true });
    await nextTick();
    expect(host.querySelector("[data-backlinks-loading]")?.textContent?.trim()).toBe(
      "正在查找反向链接",
    );

    app?.unmount();
    document.body.innerHTML = "";
    mountPanel({ loading: false, groups: [] });
    await nextTick();
    expect(host.querySelector('[data-backlinks-empty="none"]')?.textContent?.trim()).toBe(
      "暂无其他文档链接到此文档",
    );

    app?.unmount();
    document.body.innerHTML = "";
    mountPanel({ error: "无法加载反向链接：boom" });
    await nextTick();
    expect(host.querySelector("[data-backlinks-error]")?.textContent?.trim()).toBe(
      "无法加载反向链接：boom",
    );
  });

  it("renders grouped backlinks with highlights, emits navigate on click, and exposes focusFirstMatch", async () => {
    const match: BacklinkMatch = {
      sourcePath: "notes/guide.md",
      line: 12,
      column: 5,
      offset: 100,
      context: "See [Target](../target.md) now",
      matchStart: 4,
      matchEnd: 26,
      kind: "markdown",
    };
    const { onNavigate, getExposed } = mountPanel({
      groups: [{ sourcePath: "notes/guide.md", matches: [match] }],
      hideMarkdownExtension: true,
    });
    await nextTick();

    const group = host.querySelector("[data-backlink-group]");
    expect(group?.textContent).toContain("guide");
    expect(group?.textContent).not.toContain("guide.md");
    expect(group?.textContent).toContain("notes");
    expect(group?.querySelector("mark")?.textContent).toBe("[Target](../target.md)");

    const button = host.querySelector<HTMLButtonElement>("[data-backlink-match]")!;
    expect(button.dataset.line).toBe("12");
    getExposed()?.focusFirstMatch();
    expect(document.activeElement).toBe(button);

    button.click();
    expect(onNavigate).toHaveBeenCalledWith(match);
  });

  it("shows muted notices when files are skipped or truncated", async () => {
    mountPanel({ skippedCount: 3, truncated: false });
    await nextTick();
    expect(host.querySelector("[data-backlinks-notice]")?.textContent?.trim()).toBe(
      "已跳过 3 个无法读取或过大的文件",
    );

    app?.unmount();
    document.body.innerHTML = "";
    mountPanel({ skippedCount: 0, truncated: true });
    await nextTick();
    expect(host.querySelector("[data-backlinks-notice]")?.textContent?.trim()).toBe(
      "工作区文件较多，仅显示部分反向链接",
    );

    app?.unmount();
    document.body.innerHTML = "";
    mountPanel({ skippedCount: 2, truncated: true });
    await nextTick();
    expect(host.querySelector("[data-backlinks-notice]")?.textContent?.trim()).toBe(
      "已跳过 2 个无法读取或过大的文件，且结果已达上限",
    );
  });
});
