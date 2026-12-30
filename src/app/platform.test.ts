// @ts-expect-error
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { appPlatform, lockViewportScroll, revealLabel, trashLabel } from "./platform";

describe("platform labels", () => {
  it("uses the platform wording", () => {
    expect(appPlatform("darwin")).toBe("macos");
    expect(appPlatform("win32")).toBe("windows");
    expect(appPlatform("linux")).toBe("linux");
    expect(revealLabel("windows")).toBe("在资源管理器中显示");
    expect(revealLabel("linux")).toBe("在文件管理器中显示");
    expect(trashLabel("macos")).toBe("移到废纸篓");
    expect(trashLabel("windows")).toBe("移到回收站");
  });
});

describe("lockViewportScroll", () => {
  it("resets pre-existing negative rubber-band viewport scroll on startup, animation frame, and root scroll events", () => {
    let scrollX = 0;
    let scrollY = -8;
    const calls: [number, number][] = [];
    const listeners = new Set<() => void>();
    let frameCallback: (() => void) | null = null;
    const target = {
      get scrollX() { return scrollX; },
      get scrollY() { return scrollY; },
      scrollTo(x: number, y: number) {
        calls.push([x, y]);
        scrollX = x;
        scrollY = y;
      },
      addEventListener(_type: "scroll", listener: () => void) { listeners.add(listener); },
      removeEventListener(_type: "scroll", listener: () => void) { listeners.delete(listener); },
    };

    const dispose = lockViewportScroll(target, (cb) => { frameCallback = cb; });
    expect(calls).toEqual([[0, 0]]);
    expect([scrollX, scrollY]).toEqual([0, 0]);

    scrollY = -5;
    expect(frameCallback).not.toBeNull();
    frameCallback!();
    expect(calls).toEqual([[0, 0], [0, 0]]);
    expect([scrollX, scrollY]).toEqual([0, 0]);

    frameCallback!();
    expect(calls).toHaveLength(2);

    scrollX = 4;
    scrollY = -8;
    for (const fn of listeners) fn();
    expect(calls).toEqual([[0, 0], [0, 0], [0, 0]]);
    expect([scrollX, scrollY]).toEqual([0, 0]);

    dispose();
    scrollY = -8;
    for (const fn of listeners) fn();
    expect(scrollY).toBe(-8);

    const mainTs = readFileSync("src/main.ts", "utf8");
    expect(mainTs).toMatch(/lockViewportScroll\(\);/);
  });
});
