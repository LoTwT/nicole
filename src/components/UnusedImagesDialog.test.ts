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

  it("renders lazy 24x24 thumbnails with URL encoding, enforces the 8 MiB cap, handles error fallback, and hides zero dimensions", async () => {
    const Comp = defineComponent({
      setup() {
        return () =>
          h(UnusedImagesDialog, {
            open: true,
            loading: false,
            trashing: false,
            error: null,
            generation: 7,
            trashLabel: "移到废纸篓",
            report: {
              unused: [
                {
                  path: "assets/草稿 #1% 100.png",
                  name: "草稿 #1% 100.png",
                  size: 1600,
                  modifiedAt: "2026-12-01T00:00:00Z",
                },
                {
                  path: "assets/huge.png",
                  name: "huge.png",
                  size: 8 * 1024 * 1024 + 1,
                  modifiedAt: "2026-12-01T00:00:00Z",
                },
                {
                  path: "assets/icon.svg",
                  name: "icon.svg",
                  size: 512,
                  modifiedAt: "2026-12-01T00:00:00Z",
                },
                {
                  path: "assets/broken.png",
                  name: "broken.png",
                  size: 1024,
                  modifiedAt: "2026-12-01T00:00:00Z",
                },
              ],
              totalAssets: 4,
              scannedMarkdown: 2,
            },
          });
      },
    });
    app = createApp(Comp);
    app.mount(host);
    await settle();

    const rows = document.body.querySelectorAll<HTMLLIElement>(
      "[data-unused-images-list] li",
    );
    expect(rows).toHaveLength(4);

    const firstImg = rows[0]!.querySelector<HTMLImageElement>(
      "[data-unused-image-thumb]",
    )!;
    expect(firstImg).not.toBeNull();
    expect(firstImg.getAttribute("src")).toBe(
      "nicole-image://localhost/7/assets/%E8%8D%89%E7%A8%BF%20%231%25%20100.png",
    );
    expect(firstImg.getAttribute("loading")).toBe("lazy");
    expect(firstImg.getAttribute("decoding")).toBe("async");
    expect(firstImg.getAttribute("alt")).toBe("");
    expect(firstImg.getAttribute("aria-hidden")).toBe("true");
    Object.defineProperty(firstImg, "naturalWidth", { value: 960 });
    Object.defineProperty(firstImg, "naturalHeight", { value: 540 });
    firstImg.dispatchEvent(new Event("load"));
    await settle();
    expect(
      rows[0]!.querySelector("[data-unused-image-dimensions]")?.textContent?.trim(),
    ).toBe("960×540");

    expect(rows[1]!.querySelector("[data-unused-image-thumb]")).toBeNull();
    expect(rows[1]!.querySelector("[data-unused-image-fallback]")).not.toBeNull();

    const svgImg = rows[2]!.querySelector<HTMLImageElement>(
      "[data-unused-image-thumb]",
    )!;
    Object.defineProperty(svgImg, "naturalWidth", { value: 0 });
    Object.defineProperty(svgImg, "naturalHeight", { value: 0 });
    svgImg.dispatchEvent(new Event("load"));
    await settle();
    expect(rows[2]!.querySelector("[data-unused-image-dimensions]")).toBeNull();

    const brokenImg = rows[3]!.querySelector<HTMLImageElement>(
      "[data-unused-image-thumb]",
    )!;
    brokenImg.dispatchEvent(new Event("error"));
    await settle();
    expect(rows[3]!.querySelector("[data-unused-image-thumb]")).toBeNull();
    expect(rows[3]!.querySelector("[data-unused-image-fallback]")).not.toBeNull();
  });

  it("preserves user exclusions and loaded thumbnail dimensions across partial-failure report refreshes", async () => {
    const confirmed: string[][] = [];
    const props = reactive({
      open: true,
      loading: false,
      trashing: false,
      error: null as string | null,
      generation: 5,
      trashLabel: "移到废纸篓",
      report: {
        unused: [
          {
            path: "assets/a.png",
            name: "a.png",
            size: 1000,
            modifiedAt: "2026-12-01T00:00:00Z",
          },
          {
            path: "assets/b.png",
            name: "b.png",
            size: 2000,
            modifiedAt: "2026-12-01T00:00:00Z",
          },
          {
            path: "assets/c.png",
            name: "c.png",
            size: 3000,
            modifiedAt: "2026-12-01T00:00:00Z",
          },
        ],
        totalAssets: 3,
        scannedMarkdown: 1,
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

    const initialRows = document.body.querySelectorAll<HTMLLIElement>(
      "[data-unused-images-list] li",
    );
    const imgB = initialRows[1]!.querySelector<HTMLImageElement>(
      "[data-unused-image-thumb]",
    )!;
    Object.defineProperty(imgB, "naturalWidth", { value: 640 });
    Object.defineProperty(imgB, "naturalHeight", { value: 480 });
    imgB.dispatchEvent(new Event("load"));
    const boxC = initialRows[2]!.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )!;
    boxC.checked = false;
    boxC.dispatchEvent(new Event("change"));
    await settle();

    props.error = "以下图片未能移到废纸篓：assets/b.png";
    props.report = {
      unused: [
        {
          path: "assets/b.png",
          name: "b.png",
          size: 2000,
          modifiedAt: "2026-12-01T00:00:00Z",
        },
        {
          path: "assets/c.png",
          name: "c.png",
          size: 3000,
          modifiedAt: "2026-12-01T00:00:00Z",
        },
      ],
      totalAssets: 2,
      scannedMarkdown: 1,
    };
    await settle();

    const remainingRows = document.body.querySelectorAll<HTMLLIElement>(
      "[data-unused-images-list] li",
    );
    expect(remainingRows).toHaveLength(2);
    expect(
      remainingRows[0]!.querySelector("[data-unused-image-dimensions]")?.textContent?.trim(),
    ).toBe("640×480");
    expect(
      remainingRows[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
    ).toBe(true);
    expect(
      remainingRows[1]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
    ).toBe(false);

    document.body
      .querySelector<HTMLButtonElement>("[data-unused-images-confirm]")!
      .click();
    await settle();
    expect(confirmed).toEqual([["assets/b.png"]]);
  });

  it("defers mounting offscreen thumbnail images via IntersectionObserver while retaining cached dimensions", async () => {
    const originalIO = globalThis.IntersectionObserver;
    const observed = new Set<Element>();
    let ioCallback: IntersectionObserverCallback | null = null;
    let ioOptions: IntersectionObserverInit | undefined;

    class MockIntersectionObserver implements IntersectionObserver {
      readonly root: Element | Document | null;
      readonly rootMargin: string;
      readonly scrollMargin = "0px";
      readonly thresholds: readonly number[] = [0];
      constructor(
        callback: IntersectionObserverCallback,
        options?: IntersectionObserverInit,
      ) {
        ioCallback = callback;
        ioOptions = options;
        this.root = options?.root ?? null;
        this.rootMargin = options?.rootMargin ?? "0px";
      }
      observe(target: Element) {
        observed.add(target);
      }
      unobserve(target: Element) {
        observed.delete(target);
      }
      disconnect() {
        observed.clear();
      }
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }

    globalThis.IntersectionObserver = MockIntersectionObserver;
    try {
      const Comp = defineComponent({
        setup() {
          return () =>
            h(UnusedImagesDialog, {
              open: true,
              loading: false,
              trashing: false,
              error: null,
              generation: 3,
              trashLabel: "移到废纸篓",
              report: {
                unused: [
                  {
                    path: "assets/top.png",
                    name: "top.png",
                    size: 1000,
                    modifiedAt: "2026-12-01T00:00:00Z",
                  },
                  {
                    path: "assets/far.png",
                    name: "far.png",
                    size: 1000,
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

      const list = document.body.querySelector<HTMLUListElement>(
        "[data-unused-images-list] ul",
      )!;
      const rows = list.querySelectorAll<HTMLLIElement>("li");
      expect(ioOptions?.root).toBe(list);
      expect(observed.size).toBe(2);
      expect(rows[0]!.querySelector("[data-unused-image-thumb]")).toBeNull();
      expect(rows[1]!.querySelector("[data-unused-image-thumb]")).toBeNull();

      ioCallback!(
        [
          { target: rows[0]!, isIntersecting: true } as unknown as IntersectionObserverEntry,
          { target: rows[1]!, isIntersecting: false } as unknown as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
      await settle();
      const topImg = rows[0]!.querySelector<HTMLImageElement>(
        "[data-unused-image-thumb]",
      )!;
      expect(topImg).not.toBeNull();
      expect(rows[1]!.querySelector("[data-unused-image-thumb]")).toBeNull();

      Object.defineProperty(topImg, "naturalWidth", { value: 1024 });
      Object.defineProperty(topImg, "naturalHeight", { value: 768 });
      topImg.dispatchEvent(new Event("load"));
      await settle();
      expect(
        rows[0]!.querySelector("[data-unused-image-dimensions]")?.textContent?.trim(),
      ).toBe("1024×768");

      ioCallback!(
        [
          { target: rows[0]!, isIntersecting: false } as unknown as IntersectionObserverEntry,
          { target: rows[1]!, isIntersecting: true } as unknown as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
      await settle();
      expect(rows[0]!.querySelector("[data-unused-image-thumb]")).toBeNull();
      expect(
        rows[0]!.querySelector("[data-unused-image-dimensions]")?.textContent?.trim(),
      ).toBe("1024×768");
      expect(rows[1]!.querySelector("[data-unused-image-thumb]")).not.toBeNull();
    } finally {
      globalThis.IntersectionObserver = originalIO;
    }
  });

  it("omits trailing ellipsis from the trashing button label", async () => {
    const Comp = defineComponent({
      setup() {
        return () =>
          h(UnusedImagesDialog, {
            open: true,
            loading: false,
            trashing: true,
            error: null,
            trashLabel: "移到废纸篓",
            report: {
              unused: [
                {
                  path: "assets/a.png",
                  name: "a.png",
                  size: 1024,
                  modifiedAt: "2026-12-01T00:00:00Z",
                },
              ],
              totalAssets: 1,
              scannedMarkdown: 1,
            },
          });
      },
    });
    app = createApp(Comp);
    app.mount(host);
    await settle();
    expect(
      document.body
        .querySelector<HTMLButtonElement>("[data-unused-images-confirm]")
        ?.textContent?.trim(),
    ).toBe("正在移除");
  });
});
