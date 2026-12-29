import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  interpolateScroll,
  synchronizeReadingScroll,
} from "./scroll-synchronization";

type Listener = (event: Event) => void;

interface FakeScrollBox {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  addEventListener: (type: string, listener: Listener) => void;
  removeEventListener: (type: string, listener: Listener) => void;
  dispatch: (type: string) => void;
  listenerCount: (type: string) => number;
}

function createScrollBox(scrollHeight: number, clientHeight: number): FakeScrollBox {
  const listeners = new Map<string, Set<Listener>>();
  const box: FakeScrollBox = {
    scrollTop: 0,
    scrollHeight,
    clientHeight,
    addEventListener(type, listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type) {
      const current = [...(listeners.get(type) ?? [])];
      const event = { currentTarget: box } as unknown as Event;
      for (const listener of current) {
        listener(event);
      }
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
  return box;
}

interface FakePreviewAnchor {
  line: number;
  offsetTop: number;
  visible?: boolean;
}

function createPreviewHarness(options: {
  scrollHeight?: number;
  clientHeight?: number;
  anchors?: FakePreviewAnchor[];
} = {}) {
  const box = createScrollBox(
    options.scrollHeight ?? 1100,
    options.clientHeight ?? 200,
  );
  let anchorItems = options.anchors ?? [];
  let queryCalls = 0;
  let firstChild: object | null = { tag: "article" };

  const preview = Object.assign(box, {
    get firstElementChild() {
      return firstChild;
    },
    setFirstElementChild(next: object | null) {
      firstChild = next;
    },
    setAnchors(next: FakePreviewAnchor[]) {
      anchorItems = next;
    },
    getQueryCalls() {
      return queryCalls;
    },
    getBoundingClientRect() {
      return { top: 40 };
    },
    querySelectorAll(selector: string) {
      if (selector !== "[data-source-line]") return [];
      queryCalls += 1;
      return anchorItems.map((item) => ({
        dataset: { sourceLine: String(item.line) },
        getClientRects: () => (item.visible === false ? [] : [{}]),
        getBoundingClientRect: () => ({
          top: 40 + item.offsetTop - box.scrollTop,
        }),
      }));
    },
  });

  return preview;
}

function createViewHarness(options: {
  lineCount?: number;
  lineHeight?: number;
  paddingTop?: number;
  scrollHeight?: number;
  clientHeight?: number;
} = {}) {
  const lineCount = options.lineCount ?? 20;
  const lineHeight = options.lineHeight ?? 20;
  const paddingTop = options.paddingTop ?? 10;
  const state = EditorState.create({
    doc: Array.from({ length: lineCount }, (_, index) => `line ${index + 1}`).join(
      "\n",
    ),
  });
  const scrollDOM = createScrollBox(
    options.scrollHeight ?? paddingTop + lineCount * lineHeight,
    options.clientHeight ?? 100,
  );
  const dom = { isConnected: true };

  const view = {
    state,
    dom,
    scrollDOM,
    documentPadding: { top: paddingTop, bottom: 0, left: 0, right: 0 },
    lineBlockAtHeight(height: number) {
      const clamped = Math.max(0, height);
      const lineNum = Math.min(
        state.doc.lines,
        Math.max(1, Math.floor(clamped / lineHeight) + 1),
      );
      const line = state.doc.line(lineNum);
      return {
        from: line.from,
        to: line.to,
        top: (lineNum - 1) * lineHeight,
        height: lineHeight,
        bottom: lineNum * lineHeight,
      };
    },
    lineBlockAt(pos: number) {
      const line = state.doc.lineAt(pos);
      return {
        from: line.from,
        to: line.to,
        top: (line.number - 1) * lineHeight,
        height: lineHeight,
        bottom: line.number * lineHeight,
      };
    },
  };

  return {
    view: view as unknown as EditorView,
    scrollDOM,
    dom,
  };
}

describe("source-aligned scroll positions", () => {
  it("interpolates rendered blocks that have different heights from their source", () => {
    const positions = [
      { source: 1, target: 0 },
      { source: 10, target: 300 },
      { source: 20, target: 900 },
    ];
    expect(interpolateScroll(positions, 15)).toBe(600);
    expect(
      interpolateScroll(
        positions.map((anchor) => ({
          source: anchor.target,
          target: anchor.source,
        })),
        600,
      ),
    ).toBe(15);
    expect(interpolateScroll(positions, 0)).toBe(0);
    expect(interpolateScroll(positions, 100)).toBe(900);
  });
});

describe("synchronizeReadingScroll", () => {
  let pendingFrames: Map<number, FrameRequestCallback>;
  let nextFrameId: number;
  let resizeCallbacks: Array<() => void>;
  let mutationCallbacks: Array<() => void>;
  let resizeDisconnected: number;
  let mutationDisconnected: number;
  let windowBox: FakeScrollBox;

  function flushNextFrame() {
    const entries = [...pendingFrames.entries()];
    pendingFrames.clear();
    for (const [, callback] of entries) {
      callback(16);
    }
  }

  beforeEach(() => {
    pendingFrames = new Map();
    nextFrameId = 1;
    resizeCallbacks = [];
    mutationCallbacks = [];
    resizeDisconnected = 0;
    mutationDisconnected = 0;
    windowBox = createScrollBox(0, 0);

    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = nextFrameId++;
      pendingFrames.set(id, cb);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      pendingFrames.delete(id);
    });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn(() => {
          resizeDisconnected += 1;
        });
        constructor(cb: () => void) {
          resizeCallbacks.push(cb);
        }
      },
    );
    vi.stubGlobal(
      "MutationObserver",
      class {
        observe = vi.fn();
        disconnect = vi.fn(() => {
          mutationDisconnected += 1;
        });
        constructor(cb: () => void) {
          mutationCallbacks.push(cb);
        }
      },
    );
    vi.stubGlobal("window", windowBox);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("synchronizes bidirectionally via [data-source-line] anchors when sameDocument is true and skips hidden blocks", () => {
    const { view, scrollDOM } = createViewHarness({
      lineCount: 20,
      lineHeight: 20,
      paddingTop: 10,
      scrollHeight: 600,
      clientHeight: 100,
    });
    const preview = createPreviewHarness({
      scrollHeight: 1200,
      clientHeight: 200,
      anchors: [
        { line: 1, offsetTop: 0 },
        { line: 5, offsetTop: 9999, visible: false },
        { line: 10, offsetTop: 300 },
        { line: 20, offsetTop: 900 },
      ],
    });

    const dispose = synchronizeReadingScroll(
      view,
      preview as unknown as HTMLElement,
      true,
    );

    scrollDOM.scrollTop = 10 + 14 * 20;
    scrollDOM.dispatch("scroll");
    flushNextFrame();
    expect(preview.scrollTop).toBe(600);

    preview.dispatch("scroll");
    expect(pendingFrames.size).toBe(0);

    preview.scrollTop = 300;
    preview.dispatch("scroll");
    flushNextFrame();
    expect(scrollDOM.scrollTop).toBe(10 + 9 * 20);

    dispose();
  });

  it("synchronizes proportionally in both directions when sameDocument is false", () => {
    const { view, scrollDOM } = createViewHarness({
      scrollHeight: 500,
      clientHeight: 100,
    });
    const preview = createPreviewHarness({
      scrollHeight: 1000,
      clientHeight: 200,
      anchors: [{ line: 10, offsetTop: 100 }],
    });

    const dispose = synchronizeReadingScroll(
      view,
      preview as unknown as HTMLElement,
      false,
    );

    scrollDOM.scrollTop = 100;
    scrollDOM.dispatch("scroll");
    flushNextFrame();
    expect(preview.scrollTop).toBe(200);
    expect(preview.getQueryCalls()).toBe(0);

    preview.dispatch("scroll");
    expect(pendingFrames.size).toBe(0);

    preview.scrollTop = 600;
    preview.dispatch("scroll");
    flushNextFrame();
    expect(scrollDOM.scrollTop).toBe(300);

    dispose();
  });

  it("suppresses echo scroll events to prevent ping-pong loops while allowing subsequent user scroll", () => {
    const { view, scrollDOM } = createViewHarness({
      scrollHeight: 500,
      clientHeight: 100,
    });
    const preview = createPreviewHarness({
      scrollHeight: 900,
      clientHeight: 100,
    });

    const dispose = synchronizeReadingScroll(
      view,
      preview as unknown as HTMLElement,
      false,
    );

    scrollDOM.scrollTop = 200;
    scrollDOM.dispatch("scroll");
    flushNextFrame();
    expect(preview.scrollTop).toBe(400);

    scrollDOM.scrollTop = 205;
    preview.dispatch("scroll");
    flushNextFrame();
    expect(scrollDOM.scrollTop).toBe(205);

    preview.scrollTop = 600;
    preview.dispatch("scroll");
    flushNextFrame();
    expect(scrollDOM.scrollTop).toBe(300);

    dispose();
  });

  it("invalidates cached anchors on MutationObserver and ResizeObserver and stops responding after dispose", () => {
    const { view, scrollDOM } = createViewHarness({
      lineCount: 20,
      lineHeight: 20,
      paddingTop: 0,
      scrollHeight: 600,
      clientHeight: 100,
    });
    const preview = createPreviewHarness({
      scrollHeight: 1200,
      clientHeight: 200,
      anchors: [
        { line: 10, offsetTop: 200 },
        { line: 20, offsetTop: 800 },
      ],
    });

    const dispose = synchronizeReadingScroll(
      view,
      preview as unknown as HTMLElement,
      true,
    );

    scrollDOM.scrollTop = 14 * 20;
    scrollDOM.dispatch("scroll");
    flushNextFrame();
    expect(preview.scrollTop).toBe(500);
    expect(preview.getQueryCalls()).toBe(1);

    scrollDOM.scrollTop = 9 * 20;
    scrollDOM.dispatch("scroll");
    flushNextFrame();
    expect(preview.scrollTop).toBe(200);
    expect(preview.getQueryCalls()).toBe(1);

    preview.setAnchors([
      { line: 10, offsetTop: 400 },
      { line: 20, offsetTop: 800 },
    ]);
    preview.setFirstElementChild({ tag: "article-2" });
    mutationCallbacks[0]!();

    scrollDOM.scrollTop = 14 * 20;
    scrollDOM.dispatch("scroll");
    flushNextFrame();
    expect(preview.scrollTop).toBe(600);
    expect(preview.getQueryCalls()).toBe(2);

    preview.setAnchors([
      { line: 10, offsetTop: 300 },
      { line: 20, offsetTop: 900 },
    ]);
    resizeCallbacks[0]!();

    scrollDOM.scrollTop = 9 * 20;
    scrollDOM.dispatch("scroll");
    flushNextFrame();
    expect(preview.scrollTop).toBe(300);
    expect(preview.getQueryCalls()).toBe(3);

    scrollDOM.scrollTop = 14 * 20;
    scrollDOM.dispatch("scroll");
    expect(pendingFrames.size).toBe(1);

    dispose();
    expect(pendingFrames.size).toBe(0);
    expect(resizeDisconnected).toBe(1);
    expect(mutationDisconnected).toBe(1);
    expect(scrollDOM.listenerCount("scroll")).toBe(0);
    expect(preview.listenerCount("scroll")).toBe(0);
    expect(windowBox.listenerCount("resize")).toBe(0);

    flushNextFrame();
    expect(preview.scrollTop).toBe(300);

    scrollDOM.scrollTop = 0;
    scrollDOM.dispatch("scroll");
    flushNextFrame();
    expect(preview.scrollTop).toBe(300);
  });
});
