import { createApp, h, nextTick, ref, type App as VueApp } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";

import ImagePreview, { type ImageBackdrop } from "./ImagePreview.vue";

let app: VueApp | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
  vi.restoreAllMocks();
});

function mountPreview(overrides: {
  src?: string;
  name?: string;
  size?: number;
  folder?: string;
  relativePath?: string;
  platform?: "macos" | "windows" | "linux";
  missing?: boolean;
  backdrop?: ImageBackdrop;
} = {}) {
  const src = ref(overrides.src ?? "nicole-image://localhost/1/assets/photo.png");
  const name = ref(overrides.name ?? "photo.png");
  const size = ref(overrides.size ?? 2048);
  const folder = ref(overrides.folder ?? "~/notes/assets");
  const relativePath = ref(overrides.relativePath ?? "assets/photo.png");
  const missing = ref(overrides.missing ?? false);
  const backdrop = ref<ImageBackdrop>(overrides.backdrop ?? "checker");
  const onOpenDefault = vi.fn();
  const onReveal = vi.fn();
  const onSettled = vi.fn();
  const onBackdrop = vi.fn((next: ImageBackdrop) => {
    backdrop.value = next;
  });

  host = document.createElement("div");
  document.body.appendChild(host);
  app = createApp({
    render: () =>
      h(ImagePreview, {
        src: src.value,
        name: name.value,
        size: size.value,
        folder: folder.value,
        relativePath: relativePath.value,
        platform: overrides.platform ?? "macos",
        missing: missing.value,
        backdrop: backdrop.value,
        "onOpen-default": onOpenDefault,
        onReveal,
        "onUpdate:backdrop": onBackdrop,
        onSettled,
      }),
  });
  app.mount(host);
  return {
    host,
    src,
    size,
    missing,
    backdrop,
    onOpenDefault,
    onReveal,
    onSettled,
    onBackdrop,
  };
}

function setCanvasMetrics(
  canvas: HTMLElement,
  metrics: {
    clientWidth: number;
    clientHeight: number;
    scrollWidth?: number;
    scrollHeight?: number;
  },
) {
  Object.defineProperty(canvas, "clientWidth", {
    configurable: true,
    value: metrics.clientWidth,
  });
  Object.defineProperty(canvas, "clientHeight", {
    configurable: true,
    value: metrics.clientHeight,
  });
  Object.defineProperty(canvas, "scrollWidth", {
    configurable: true,
    value: metrics.scrollWidth ?? metrics.clientWidth,
  });
  Object.defineProperty(canvas, "scrollHeight", {
    configurable: true,
    value: metrics.scrollHeight ?? metrics.clientHeight,
  });
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: metrics.clientWidth,
    bottom: metrics.clientHeight,
    width: metrics.clientWidth,
    height: metrics.clientHeight,
    toJSON: () => ({}),
  });
}

async function simulateImageLoad(
  img: HTMLImageElement,
  naturalWidth: number,
  naturalHeight: number,
  clientHeight?: number,
) {
  Object.defineProperty(img, "naturalWidth", {
    configurable: true,
    value: naturalWidth,
  });
  Object.defineProperty(img, "naturalHeight", {
    configurable: true,
    value: naturalHeight,
  });
  if (clientHeight !== undefined) {
    Object.defineProperty(img, "clientHeight", {
      configurable: true,
      value: clientHeight,
    });
  }
  img.dispatchEvent(new Event("load"));
  await nextTick();
  await nextTick();
}

describe("ImagePreview", () => {
  it("fits large images without upscaling small ones and supports zoom controls and shortcuts", async () => {
    const mounted = mountPreview({ size: 2048 });
    const canvas = mounted.host.querySelector<HTMLElement>(
      "[data-image-preview-canvas]",
    )!;
    const img = mounted.host.querySelector<HTMLImageElement>("img")!;
    expect(img.getAttribute("draggable")).toBe("false");
    expect(canvas.getAttribute("tabindex")).toBe("0");

    setCanvasMetrics(canvas, { clientWidth: 848, clientHeight: 648 });
    await simulateImageLoad(img, 1600, 800);

    expect(mounted.onSettled).toHaveBeenCalledTimes(1);
    expect(
      mounted.host.querySelector("[data-image-resolution]")?.textContent?.trim(),
    ).toBe("1600 × 800");
    expect(
      mounted.host.querySelector("[data-image-size]")?.textContent?.trim(),
    ).toBe("2.0 KB");
    expect(
      mounted.host.querySelector("[data-image-scale]")?.textContent?.trim(),
    ).toBe("50%");
    expect(img.style.width).toBe("798px");
    expect(img.style.height).toBe("399px");
    expect(
      mounted.host.querySelector('button[aria-label="缩小 -"]'),
    ).not.toBeNull();
    expect(
      mounted.host.querySelector('button[aria-label="放大 +"]'),
    ).not.toBeNull();

    mounted.host
      .querySelector<HTMLButtonElement>('button[aria-label="放大 +"]')!
      .click();
    await nextTick();
    expect(
      mounted.host.querySelector("[data-image-scale]")?.textContent?.trim(),
    ).toBe("75%");
    expect(img.style.width).toBe("1200px");

    const root = mounted.host.querySelector<HTMLElement>("[data-image-preview]")!;
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
    await nextTick();
    expect(
      mounted.host.querySelector("[data-image-scale]")?.textContent?.trim(),
    ).toBe("100%");
    expect(img.style.width).toBe("1600px");

    root.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true }));
    await nextTick();
    expect(
      mounted.host.querySelector("[data-image-scale]")?.textContent?.trim(),
    ).toBe("50%");

    root.dispatchEvent(
      new KeyboardEvent("keydown", { key: "+", metaKey: true, bubbles: true }),
    );
    root.dispatchEvent(
      new KeyboardEvent("keydown", { key: "1", shiftKey: true, bubbles: true }),
    );
    await nextTick();
    expect(
      mounted.host.querySelector("[data-image-scale]")?.textContent?.trim(),
    ).toBe("50%");

    img.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await nextTick();
    expect(
      mounted.host.querySelector("[data-image-scale]")?.textContent?.trim(),
    ).toBe("100%");
  });

  it("keeps small images at 100% in fit mode and toggles to 200% on double click", async () => {
    const mounted = mountPreview();
    const canvas = mounted.host.querySelector<HTMLElement>(
      "[data-image-preview-canvas]",
    )!;
    const img = mounted.host.querySelector<HTMLImageElement>("img")!;
    setCanvasMetrics(canvas, { clientWidth: 848, clientHeight: 648 });
    await simulateImageLoad(img, 120, 80);

    expect(
      mounted.host.querySelector("[data-image-scale]")?.textContent?.trim(),
    ).toBe("100%");
    expect(img.style.width).toBe("120px");
    expect(img.style.height).toBe("80px");

    img.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await nextTick();
    expect(
      mounted.host.querySelector("[data-image-scale]")?.textContent?.trim(),
    ).toBe("200%");
    expect(img.style.width).toBe("240px");
  });

  it("handles wheel and WebKit gesture zooming with mutual exclusion", async () => {
    const mounted = mountPreview();
    const canvas = mounted.host.querySelector<HTMLElement>(
      "[data-image-preview-canvas]",
    )!;
    const img = mounted.host.querySelector<HTMLImageElement>("img")!;
    setCanvasMetrics(canvas, { clientWidth: 848, clientHeight: 648 });
    await simulateImageLoad(img, 400, 400);

    const plainWheel = new WheelEvent("wheel", {
      deltaY: -40,
      cancelable: true,
    });
    canvas.dispatchEvent(plainWheel);
    expect(plainWheel.defaultPrevented).toBe(false);

    const ctrlWheel = new WheelEvent("wheel", {
      deltaY: -60,
      ctrlKey: true,
      cancelable: true,
    });
    canvas.dispatchEvent(ctrlWheel);
    await nextTick();
    expect(ctrlWheel.defaultPrevented).toBe(true);
    expect(
      Number.parseInt(
        mounted.host.querySelector("[data-image-scale]")?.textContent ?? "0",
        10,
      ),
    ).toBeGreaterThan(100);

    const startEvent = Object.assign(new Event("gesturestart", { cancelable: true }), {
      scale: 1,
    });
    canvas.dispatchEvent(startEvent);
    expect(startEvent.defaultPrevented).toBe(true);

    const changeEvent = Object.assign(new Event("gesturechange", { cancelable: true }), {
      scale: 0.5,
    });
    canvas.dispatchEvent(changeEvent);
    await nextTick();
    const afterGesture = Number.parseInt(
      mounted.host.querySelector("[data-image-scale]")?.textContent ?? "0",
      10,
    );
    expect(afterGesture).toBeLessThan(100);

    const blockedWheel = new WheelEvent("wheel", {
      deltaY: -80,
      ctrlKey: true,
      cancelable: true,
    });
    canvas.dispatchEvent(blockedWheel);
    await nextTick();
    expect(
      Number.parseInt(
        mounted.host.querySelector("[data-image-scale]")?.textContent ?? "0",
        10,
      ),
    ).toBe(afterGesture);

    canvas.dispatchEvent(new Event("gestureend", { cancelable: true }));

    canvas.dispatchEvent(
      Object.assign(new Event("gesturestart", { cancelable: true }), {
        scale: 1,
      }),
    );
    window.dispatchEvent(new Event("blur"));
    const afterBlurWheel = new WheelEvent("wheel", {
      deltaY: -60,
      ctrlKey: true,
      cancelable: true,
    });
    canvas.dispatchEvent(afterBlurWheel);
    await nextTick();
    expect(
      Number.parseInt(
        mounted.host.querySelector("[data-image-scale]")?.textContent ?? "0",
        10,
      ),
    ).toBeGreaterThan(afterGesture);
  });

  it("clamps wheel and WebKit gesture zooming strictly within 25%–400%", async () => {
    const mounted = mountPreview();
    const canvas = mounted.host.querySelector<HTMLElement>(
      "[data-image-preview-canvas]",
    )!;
    const img = mounted.host.querySelector<HTMLImageElement>("img")!;
    setCanvasMetrics(canvas, { clientWidth: 848, clientHeight: 648 });
    await simulateImageLoad(img, 400, 400);

    const scaleText = () =>
      mounted.host.querySelector("[data-image-scale]")?.textContent?.trim();
    const zoomOutBtn = () =>
      mounted.host.querySelector<HTMLButtonElement>('button[aria-label="缩小 -"]')!;
    const zoomInBtn = () =>
      mounted.host.querySelector<HTMLButtonElement>('button[aria-label="放大 +"]')!;

    for (let index = 0; index < 8; index++) {
      canvas.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: 100,
          metaKey: true,
          cancelable: true,
        }),
      );
      await nextTick();
    }
    expect(scaleText()).toBe("25%");
    expect(img.style.width).toBe("100px");
    expect(zoomOutBtn().disabled).toBe(true);

    for (let index = 0; index < 12; index++) {
      canvas.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -100,
          ctrlKey: true,
          cancelable: true,
        }),
      );
      await nextTick();
    }
    expect(scaleText()).toBe("400%");
    expect(img.style.width).toBe("1600px");
    expect(zoomInBtn().disabled).toBe(true);

    canvas.dispatchEvent(
      Object.assign(new Event("gesturestart", { cancelable: true }), {
        scale: 1,
      }),
    );
    canvas.dispatchEvent(
      Object.assign(new Event("gesturechange", { cancelable: true }), {
        scale: 0.01,
      }),
    );
    await nextTick();
    expect(scaleText()).toBe("25%");
    expect(img.style.width).toBe("100px");

    canvas.dispatchEvent(
      Object.assign(new Event("gesturechange", { cancelable: true }), {
        scale: 50,
      }),
    );
    await nextTick();
    expect(scaleText()).toBe("400%");
    expect(img.style.width).toBe("1600px");
    canvas.dispatchEvent(new Event("gestureend", { cancelable: true }));
  });

  it("pans only when clicking inside the scroll viewport and not on scrollbars", async () => {
    const mounted = mountPreview();
    const canvas = mounted.host.querySelector<HTMLElement>(
      "[data-image-preview-canvas]",
    )!;
    const img = mounted.host.querySelector<HTMLImageElement>("img")!;
    setCanvasMetrics(canvas, {
      clientWidth: 400,
      clientHeight: 300,
      scrollWidth: 1200,
      scrollHeight: 900,
    });
    await simulateImageLoad(img, 1200, 900);
    canvas.scrollLeft = 100;
    canvas.scrollTop = 100;

    const scrollbarDown = new PointerEvent("pointerdown", {
      button: 0,
      pointerId: 1,
      clientX: 405,
      clientY: 120,
      cancelable: true,
    });
    canvas.dispatchEvent(scrollbarDown);
    expect(scrollbarDown.defaultPrevented).toBe(false);

    const viewportDown = new PointerEvent("pointerdown", {
      button: 0,
      pointerId: 2,
      clientX: 200,
      clientY: 150,
      cancelable: true,
    });
    canvas.dispatchEvent(viewportDown);
    expect(viewportDown.defaultPrevented).toBe(true);

    canvas.dispatchEvent(
      new PointerEvent("pointermove", {
        pointerId: 2,
        clientX: 160,
        clientY: 120,
      }),
    );
    expect(canvas.scrollLeft).toBe(140);
    expect(canvas.scrollTop).toBe(130);

    canvas.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 2 }));
    canvas.dispatchEvent(
      new PointerEvent("pointermove", {
        pointerId: 2,
        clientX: 100,
        clientY: 100,
      }),
    );
    expect(canvas.scrollLeft).toBe(140);
  });

  it("cycles transparent backdrops cleanly using semantic classes", async () => {
    const mounted = mountPreview({ backdrop: "checker" });
    const frame = () =>
      mounted.host.querySelector<HTMLElement>("[data-image-frame]")!;
    const toggle = mounted.host.querySelector<HTMLButtonElement>(
      "[data-image-backdrop-toggle]",
    )!;

    expect(frame().classList.contains("image-backdrop-checker")).toBe(true);
    toggle.click();
    await nextTick();
    expect(mounted.onBackdrop).toHaveBeenLastCalledWith("light");
    expect(frame().classList.contains("image-backdrop-light")).toBe(true);

    toggle.click();
    await nextTick();
    expect(mounted.onBackdrop).toHaveBeenLastCalledWith("dark");
    expect(frame().classList.contains("image-backdrop-dark")).toBe(true);

    toggle.click();
    await nextTick();
    expect(mounted.onBackdrop).toHaveBeenLastCalledWith("checker");
    expect(frame().classList.contains("image-backdrop-checker")).toBe(true);
  });

  it("handles unsized viewBox SVGs and falls back to 480px height when clientHeight is 0", async () => {
    const mounted = mountPreview({
      src: "nicole-image://localhost/1/assets/diagram.svg",
      name: "diagram.svg",
      relativePath: "assets/diagram.svg",
    });
    const canvas = mounted.host.querySelector<HTMLElement>(
      "[data-image-preview-canvas]",
    )!;
    const img = mounted.host.querySelector<HTMLImageElement>("img")!;
    setCanvasMetrics(canvas, { clientWidth: 848, clientHeight: 648 });
    await simulateImageLoad(img, 0, 0, 320);

    expect(mounted.host.querySelector("[data-image-resolution]")).toBeNull();
    expect(img.style.width).toBe("640px");
    expect(img.style.height).toBe("auto");

    mounted.src.value = "nicole-image://localhost/1/assets/bare.svg";
    await nextTick();
    const bareImg = mounted.host.querySelector<HTMLImageElement>("img")!;
    await simulateImageLoad(bareImg, 0, 0, 0);
    expect(bareImg.style.width).toBe("640px");
    expect(bareImg.style.height).toBe("480px");
  });

  it("accounts for the 2px frame border when fitting 4:3 images so fit mode never overflows", async () => {
    const mounted = mountPreview();
    const canvas = mounted.host.querySelector<HTMLElement>(
      "[data-image-preview-canvas]",
    )!;
    const img = mounted.host.querySelector<HTMLImageElement>("img")!;
    setCanvasMetrics(canvas, { clientWidth: 848, clientHeight: 648 });
    await simulateImageLoad(img, 1600, 1200);

    expect(Number.parseInt(img.style.width, 10)).toBeLessThanOrEqual(798);
    expect(Number.parseInt(img.style.height, 10)).toBeLessThanOrEqual(598);
  });

  it("defers decoding for very large images and reacts cleanly when size crosses 32 MiB", async () => {
    const mounted = mountPreview({ size: 40 * 1024 * 1024 });
    expect(mounted.host.querySelector("img")).toBeNull();
    expect(mounted.host.querySelector("[data-image-large-deferred]")).not.toBeNull();
    expect(mounted.onSettled).toHaveBeenCalledTimes(1);

    mounted.size.value = 512 * 1024;
    await nextTick();
    expect(mounted.host.querySelector("[data-image-large-deferred]")).toBeNull();
    expect(mounted.host.querySelector("img")).not.toBeNull();

    mounted.size.value = 40 * 1024 * 1024;
    await nextTick();
    expect(mounted.host.querySelector("[data-image-large-deferred]")).not.toBeNull();
    expect(mounted.host.querySelector("img")).toBeNull();

    const loadButton = [...mounted.host.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("仍要加载"),
    )!;
    loadButton.click();
    await nextTick();
    expect(mounted.host.querySelector("img")).not.toBeNull();

    mounted.size.value = 42 * 1024 * 1024;
    await nextTick();
    expect(mounted.host.querySelector("img")).not.toBeNull();
  });

  it("renders graceful fallbacks for error and missing states and cleans src on unmount", async () => {
    const mounted = mountPreview();
    const img = mounted.host.querySelector<HTMLImageElement>("img")!;
    img.dispatchEvent(new Event("error"));
    await nextTick();
    expect(mounted.host.querySelector("[data-image-error]")).not.toBeNull();
    expect(mounted.host.textContent).toContain("无法加载这张图片");

    mounted.missing.value = true;
    await nextTick();
    expect(mounted.host.querySelector("[data-image-missing]")).not.toBeNull();
    expect(mounted.host.textContent).toContain("图片已不在磁盘上");

    mounted.missing.value = false;
    mounted.src.value = "nicole-image://localhost/1/assets/renamed.png";
    await nextTick();
    const nextImg = mounted.host.querySelector<HTMLImageElement>("img")!;
    expect(nextImg.getAttribute("src")).toBe(
      "nicole-image://localhost/1/assets/renamed.png",
    );

    app?.unmount();
    app = null;
    expect(nextImg.hasAttribute("src")).toBe(false);
  });
});
