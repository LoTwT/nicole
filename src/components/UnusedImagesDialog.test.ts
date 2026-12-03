import { createApp, defineComponent, h, nextTick, reactive } from "vue";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import UnusedImagesDialog from "./UnusedImagesDialog.vue";

let host: HTMLElement;
let app: ReturnType<typeof createApp> | null = null;

async function settle() {
  for (let i = 0; i < 4; i++) await nextTick();
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  host = document.querySelector<HTMLElement>("#app")!;
});

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
});

describe("UnusedImagesDialog", () => {
  it("lists unreferenced images, allows toggling, and submits selected paths", async () => {
    const confirmed: string[][] = [];
    const props = reactive({
      open: true,
      loading: false,
      trashing: false,
      error: null as string | null,
      trashLabel: "移到废纸篓",
      report: {
        unused: [
          {
            path: "assets/a.png",
            name: "a.png",
            size: 2048,
            modifiedAt: "2026-12-01T00:00:00Z",
          },
          {
            path: "assets/b.jpg",
            name: "b.jpg",
            size: 4096,
            modifiedAt: "2026-12-01T00:00:00Z",
          },
        ],
        totalAssets: 3,
        scannedMarkdown: 5,
      },
    });
    const Comp = defineComponent({
      setup() {
        return () =>
          h(UnusedImagesDialog, {
            ...props,
            onConfirm: (paths: string[]) => confirmed.push(paths),
          });
      },
    });
    app = createApp(Comp);
    app.mount(host);
    await settle();

    const boxes = document.body.querySelectorAll<HTMLInputElement>(
      '[data-unused-images-list] input[type="checkbox"]',
    );
    expect(boxes).toHaveLength(2);
    expect(boxes[0]!.checked).toBe(true);

    // Uncheck first image and confirm
    boxes[0]!.checked = false;
    boxes[0]!.dispatchEvent(new Event("change"));
    await settle();

    const confirmBtn = document.body.querySelector<HTMLButtonElement>(
      "[data-unused-images-confirm]",
    )!;
    confirmBtn.click();
    await settle();
    expect(confirmed).toEqual([["assets/b.jpg"]]);
  });

  it("shows blocked reason without offering a trash button", async () => {
    const Comp = defineComponent({
      setup() {
        return () =>
          h(UnusedImagesDialog, {
            open: true,
            loading: false,
            trashing: false,
            error: null,
            trashLabel: "移到废纸篓",
            report: {
              unused: [],
              totalAssets: 2,
              scannedMarkdown: 0,
              blockedReason: "无法完整读取 broken.md，为避免误删已取消扫描",
            },
          });
      },
    });
    app = createApp(Comp);
    app.mount(host);
    await settle();

    expect(
      document.body.querySelector("[data-unused-images-blocked]")?.textContent,
    ).toContain("broken.md");
    expect(
      document.body.querySelector("[data-unused-images-confirm]"),
    ).toBeNull();
  });

  it("renders inline error banner above remaining items so partial failures can be retried", async () => {
    const Comp = defineComponent({
      setup() {
        return () =>
          h(UnusedImagesDialog, {
            open: true,
            loading: false,
            trashing: false,
            error: "以下图片未能移到废纸篓：assets/locked.png",
            trashLabel: "移到废纸篓",
            report: {
              unused: [
                {
                  path: "assets/locked.png",
                  name: "locked.png",
                  size: 1024,
                  modifiedAt: "2026-12-01T00:00:00Z",
                },
              ],
              totalAssets: 2,
              scannedMarkdown: 1,
            },
          });
      },
    });
    app = createApp(Comp);
    app.mount(host);
    await settle();

    expect(
      document.body.querySelector("[data-unused-images-error]")?.textContent,
    ).toContain("assets/locked.png");
    expect(
      document.body.querySelectorAll('[data-unused-images-list] input[type="checkbox"]'),
    ).toHaveLength(1);
    expect(
      document.body.querySelector("[data-unused-images-confirm]"),
    ).not.toBeNull();
  });
});
