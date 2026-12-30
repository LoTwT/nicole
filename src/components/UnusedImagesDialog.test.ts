import { h, reactive } from "vue";
import { describe, expect, it } from "vitest";

import UnusedImagesDialog from "./UnusedImagesDialog.vue";
import { mountComponent, setChecked, settle } from "./test-helpers";

function unusedAsset(name: string, size = 1024, path = `assets/${name}`) {
  return { path, name, size, modifiedAt: "2026-12-01T00:00:00Z" };
}

function loadThumb(img: HTMLImageElement, naturalWidth: number, naturalHeight: number) {
  Object.defineProperty(img, "naturalWidth", { value: naturalWidth });
  Object.defineProperty(img, "naturalHeight", { value: naturalHeight });
  img.dispatchEvent(new Event("load"));
}

async function mountUnusedDialog(overrides: {
  loading?: boolean;
  trashing?: boolean;
  error?: string | null;
  generation?: number;
  trashLabel?: string;
  report: {
    unused: ReturnType<typeof unusedAsset>[];
    totalAssets: number;
    scannedMarkdown: number;
    blockedReason?: string;
  };
}) {
  const confirmed: string[][] = [];
  const props = reactive({
    loading: overrides.loading ?? false,
    trashing: overrides.trashing ?? false,
    error: overrides.error ?? null,
    generation: overrides.generation,
    trashLabel: overrides.trashLabel ?? "移到废纸篓",
    report: overrides.report,
  });
  mountComponent(() =>
    h(UnusedImagesDialog, {
      ...props,
      onConfirm: (paths: string[]) => confirmed.push(paths),
    }),
  );
  await settle(4);
  return { props, confirmed };
}

describe("UnusedImagesDialog", () => {
  it("lists unreferenced images, allows toggling, and submits selected paths", async () => {
    const { confirmed } = await mountUnusedDialog({
      report: {
        unused: [unusedAsset("a.png", 2048), unusedAsset("b.jpg", 4096)],
        totalAssets: 3,
        scannedMarkdown: 5,
      },
    });

    const boxes = document.body.querySelectorAll<HTMLInputElement>(
      '[data-unused-images-list] input[type="checkbox"]',
    );
    expect(boxes).toHaveLength(2);
    expect(boxes[0]!.checked).toBe(true);

    setChecked(boxes[0]!, false);
    await settle(4);

    document.body.querySelector<HTMLButtonElement>("[data-unused-images-confirm]")!.click();
    await settle(4);
    expect(confirmed).toEqual([["assets/b.jpg"]]);
  });

  it("shows blocked reason without offering a trash button", async () => {
    await mountUnusedDialog({
      report: {
        unused: [],
        totalAssets: 2,
        scannedMarkdown: 0,
        blockedReason: "无法完整读取 broken.md，为避免误删已取消扫描",
      },
    });

    expect(document.body.querySelector("[data-unused-images-blocked]")?.textContent).toContain("broken.md");
    expect(document.body.querySelector("[data-unused-images-confirm]")).toBeNull();
  });

  it("renders inline error banner above remaining items so partial failures can be retried", async () => {
    await mountUnusedDialog({
      error: "以下图片未能移到废纸篓：assets/locked.png",
      report: { unused: [unusedAsset("locked.png")], totalAssets: 2, scannedMarkdown: 1 },
    });

    expect(document.body.querySelector("[data-unused-images-error]")?.textContent).toContain(
      "assets/locked.png",
    );
    expect(
      document.body.querySelectorAll('[data-unused-images-list] input[type="checkbox"]'),
    ).toHaveLength(1);
    expect(document.body.querySelector("[data-unused-images-confirm]")).not.toBeNull();
  });

  it("renders lazy 24x24 thumbnails with URL encoding, enforces the 8 MiB cap, handles error fallback, and hides zero dimensions", async () => {
    await mountUnusedDialog({
      generation: 7,
      report: {
        unused: [
          unusedAsset("草稿 #1% 100.png", 1600),
          unusedAsset("huge.png", 8 * 1024 * 1024 + 1),
          unusedAsset("icon.svg", 512),
          unusedAsset("broken.png", 1024),
        ],
        totalAssets: 4,
        scannedMarkdown: 2,
      },
    });

    const rows = document.body.querySelectorAll<HTMLLIElement>("[data-unused-images-list] li");
    expect(rows).toHaveLength(4);

    const firstImg = rows[0]!.querySelector<HTMLImageElement>("[data-unused-image-thumb]")!;
    expect(firstImg).not.toBeNull();
    expect(firstImg.getAttribute("src")).toBe(
      "nicole-image://localhost/7/assets/%E8%8D%89%E7%A8%BF%20%231%25%20100.png",
    );
    expect(firstImg.getAttribute("loading")).toBe("lazy");
    expect(firstImg.getAttribute("decoding")).toBe("async");
    expect(firstImg.getAttribute("alt")).toBe("");
    expect(firstImg.getAttribute("aria-hidden")).toBe("true");
    loadThumb(firstImg, 960, 540);
    await settle(4);
    expect(rows[0]!.querySelector("[data-unused-image-dimensions]")?.textContent?.trim()).toBe("960×540");

    expect(rows[1]!.querySelector("[data-unused-image-thumb]")).toBeNull();
    expect(rows[1]!.querySelector("[data-unused-image-fallback]")).not.toBeNull();

    loadThumb(rows[2]!.querySelector<HTMLImageElement>("[data-unused-image-thumb]")!, 0, 0);
    await settle(4);
    expect(rows[2]!.querySelector("[data-unused-image-dimensions]")).toBeNull();

    rows[3]!.querySelector<HTMLImageElement>("[data-unused-image-thumb]")!.dispatchEvent(new Event("error"));
    await settle(4);
    expect(rows[3]!.querySelector("[data-unused-image-thumb]")).toBeNull();
    expect(rows[3]!.querySelector("[data-unused-image-fallback]")).not.toBeNull();
  });

  it("preserves user exclusions and loaded thumbnail dimensions across partial-failure report refreshes", async () => {
    const assetB = unusedAsset("b.png", 2000);
    const assetC = unusedAsset("c.png", 3000);
    const { props, confirmed } = await mountUnusedDialog({
      generation: 5,
      report: {
        unused: [unusedAsset("a.png", 1000), assetB, assetC],
        totalAssets: 3,
        scannedMarkdown: 1,
      },
    });

    const initialRows = document.body.querySelectorAll<HTMLLIElement>("[data-unused-images-list] li");
    loadThumb(initialRows[1]!.querySelector<HTMLImageElement>("[data-unused-image-thumb]")!, 640, 480);
    setChecked(initialRows[2]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!, false);
    await settle(4);

    props.error = "以下图片未能移到废纸篓：assets/b.png";
    props.report = { unused: [assetB, assetC], totalAssets: 2, scannedMarkdown: 1 };
    await settle(4);

    const remainingRows = document.body.querySelectorAll<HTMLLIElement>("[data-unused-images-list] li");
    expect(remainingRows).toHaveLength(2);
    expect(remainingRows[0]!.querySelector("[data-unused-image-dimensions]")?.textContent?.trim()).toBe("640×480");
    expect(remainingRows[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
    expect(remainingRows[1]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);

    document.body.querySelector<HTMLButtonElement>("[data-unused-images-confirm]")!.click();
    await settle(4);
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
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        ioCallback = callback;
        ioOptions = options;
        this.root = options?.root ?? null;
        this.rootMargin = options?.rootMargin ?? "0px";
      }
      observe(target: Element) { observed.add(target); }
      unobserve(target: Element) { observed.delete(target); }
      disconnect() { observed.clear(); }
      takeRecords(): IntersectionObserverEntry[] { return []; }
    }

    globalThis.IntersectionObserver = MockIntersectionObserver;
    try {
      await mountUnusedDialog({
        generation: 3,
        report: {
          unused: [unusedAsset("top.png", 1000), unusedAsset("far.png", 1000)],
          totalAssets: 2,
          scannedMarkdown: 1,
        },
      });

      const list = document.body.querySelector<HTMLUListElement>("[data-unused-images-list] ul")!;
      const rows = list.querySelectorAll<HTMLLIElement>("li");
      expect(ioOptions?.root).toBe(list);
      expect(observed.size).toBe(2);
      expect(rows[0]!.querySelector("[data-unused-image-thumb]")).toBeNull();
      expect(rows[1]!.querySelector("[data-unused-image-thumb]")).toBeNull();

      const triggerIntersection = (firstVisible: boolean, secondVisible: boolean) => {
        ioCallback!(
          [
            { target: rows[0]!, isIntersecting: firstVisible } as unknown as IntersectionObserverEntry,
            { target: rows[1]!, isIntersecting: secondVisible } as unknown as IntersectionObserverEntry,
          ],
          {} as IntersectionObserver,
        );
      };

      triggerIntersection(true, false);
      await settle(4);
      const topImg = rows[0]!.querySelector<HTMLImageElement>("[data-unused-image-thumb]")!;
      expect(topImg).not.toBeNull();
      expect(rows[1]!.querySelector("[data-unused-image-thumb]")).toBeNull();

      loadThumb(topImg, 1024, 768);
      await settle(4);
      expect(rows[0]!.querySelector("[data-unused-image-dimensions]")?.textContent?.trim()).toBe("1024×768");

      triggerIntersection(false, true);
      await settle(4);
      expect(rows[0]!.querySelector("[data-unused-image-thumb]")).toBeNull();
      expect(rows[0]!.querySelector("[data-unused-image-dimensions]")?.textContent?.trim()).toBe("1024×768");
      expect(rows[1]!.querySelector("[data-unused-image-thumb]")).not.toBeNull();
    } finally {
      globalThis.IntersectionObserver = originalIO;
    }
  });

  it("omits trailing ellipsis from the trashing button label", async () => {
    await mountUnusedDialog({
      trashing: true,
      report: { unused: [unusedAsset("a.png")], totalAssets: 1, scannedMarkdown: 1 },
    });
    expect(
      document.body.querySelector<HTMLButtonElement>("[data-unused-images-confirm]")?.textContent?.trim(),
    ).toBe("正在移除");
  });
});
