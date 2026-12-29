import { afterEach, describe, expect, it, vi } from "vitest";

import { useOpeningGuard } from "./use-opening-guard";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

describe("useOpeningGuard", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("settles the previous token immediately when superseded by rapid tab/preview switches or dispose", async () => {
    const firstBegin = deferred<number>();
    const secondBegin = deferred<number>();
    const thirdBegin = deferred<number>();
    const beginOpeningGuard = vi
      .fn()
      .mockReturnValueOnce(firstBegin.promise)
      .mockReturnValueOnce(secondBegin.promise)
      .mockReturnValueOnce(thirdBegin.promise);
    const settleOpeningGuard = vi.fn().mockResolvedValue(undefined);

    const guard = useOpeningGuard({ beginOpeningGuard, settleOpeningGuard });

    const first = guard.begin({ tabId: 1, root: "/ws", path: "a.png" });
    first.armFallback(4000);
    firstBegin.resolve(101);
    await flushMicrotasks();
    expect(settleOpeningGuard).not.toHaveBeenCalled();

    const second = guard.begin({ tabId: 2, root: "/ws", path: "b.png" });
    second.armFallback(4000);
    expect(settleOpeningGuard).toHaveBeenCalledWith(101);
    expect(first.isCurrent()).toBe(false);

    const third = guard.begin({ tabId: 3, root: "/ws", path: "c.md" });
    expect(second.isCurrent()).toBe(false);
    expect(third.isCurrent()).toBe(true);

    secondBegin.resolve(102);
    await flushMicrotasks();
    expect(settleOpeningGuard).toHaveBeenCalledWith(102);

    thirdBegin.resolve(103);
    await flushMicrotasks();
    expect(settleOpeningGuard).toHaveBeenCalledTimes(2);

    guard.dispose();
    expect(settleOpeningGuard).toHaveBeenCalledWith(103);
    expect(settleOpeningGuard).toHaveBeenCalledTimes(3);
  });

  it("settles a late-resolving beginOpeningGuard token immediately when @settled arrived first", async () => {
    const pendingBegin = deferred<number>();
    const beginOpeningGuard = vi.fn(() => pendingBegin.promise);
    const settleOpeningGuard = vi.fn().mockResolvedValue(undefined);

    const guard = useOpeningGuard({ beginOpeningGuard, settleOpeningGuard });

    const handle = guard.begin({ tabId: 7, root: "/ws", path: "fast.txt" });
    handle.armFallback(4000);

    guard.settleTab(7);
    expect(handle.isCurrent()).toBe(false);
    expect(settleOpeningGuard).not.toHaveBeenCalled();

    pendingBegin.resolve(77);
    await flushMicrotasks();

    expect(settleOpeningGuard).toHaveBeenCalledTimes(1);
    expect(settleOpeningGuard).toHaveBeenCalledWith(77);

    handle.settle();
    handle.cancel();
    guard.settleTab(7);
    expect(settleOpeningGuard).toHaveBeenCalledTimes(1);
  });

  it("settles after two animation frames or fallback timeout, and reports waitReady accurately", async () => {
    vi.useFakeTimers();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const beginOpeningGuard = vi
      .fn()
      .mockResolvedValueOnce(501)
      .mockResolvedValueOnce(502);
    const settleOpeningGuard = vi.fn().mockResolvedValue(undefined);
    const guard = useOpeningGuard({ beginOpeningGuard, settleOpeningGuard });

    const first = guard.begin({ tabId: 1, root: "/ws", path: "doc.md" });
    expect(await first.waitReady()).toBe(true);
    first.scheduleAfterPaint(2000);
    expect(frames).toHaveLength(1);

    frames.shift()!(16);
    expect(settleOpeningGuard).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);

    frames.shift()!(32);
    expect(settleOpeningGuard).toHaveBeenCalledWith(501);

    await vi.advanceTimersByTimeAsync(2000);
    expect(settleOpeningGuard).toHaveBeenCalledTimes(1);

    const second = guard.begin({ tabId: 2, root: "/ws", path: "stalled.png" });
    await flushMicrotasks();
    second.armFallback(4000);
    await vi.advanceTimersByTimeAsync(3999);
    expect(settleOpeningGuard).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(settleOpeningGuard).toHaveBeenCalledWith(502);
  });
});
