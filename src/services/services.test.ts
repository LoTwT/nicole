import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  appOpenFileOn: vi.fn(),
  assetsFileDropOn: vi.fn(),
  saveBeforeCloseOn: vi.fn(),
  watch: vi.fn(),
  channels: [] as {
    onmessage: ((part: unknown) => void) | null;
    close: ReturnType<typeof vi.fn>;
  }[],
}));

vi.mock("mygo-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("mygo-runtime")>()),
  Channel: class MockChannel {
    onmessage: ((part: unknown) => void) | null = null;
    close = vi.fn();
    constructor() {
      mocks.channels.push(this);
    }
  },
}));

vi.mock("./mygo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mygo")>();
  return {
    ...actual,
    Workspace: {
      ...actual.Workspace,
      watch: mocks.watch,
    },
    events: {
      ...actual.events,
      appOpenFile: { ...actual.events.appOpenFile, on: mocks.appOpenFileOn },
      assetsFileDrop: {
        ...actual.events.assetsFileDrop,
        on: mocks.assetsFileDropOn,
      },
      workspaceSaveBeforeClose: {
        ...actual.events.workspaceSaveBeforeClose,
        on: mocks.saveBeforeCloseOn,
      },
    },
  };
});

import type { Runtime } from "mygo-runtime";
import {
  onOpenFile,
  onSaveBeforeClose,
  onWindowFileDrop,
  readFile,
  setTheme,
} from "./backend";
import { copyText } from "./clipboard";
import { watchWorkspace } from "./watch";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.channels.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("backend event adapters", () => {
  it("returns a no-op unsubscribe when native file drop bridge is unavailable", () => {
    mocks.assetsFileDropOn.mockImplementation(() => {
      throw new Error("no bridge");
    });
    const off = onWindowFileDrop(vi.fn());
    expect(() => off()).not.toThrow();
  });

  it("forwards native file drops when the bridge is active", () => {
    const off = vi.fn();
    mocks.assetsFileDropOn.mockReturnValue(off);
    const handler = vi.fn();
    const unsubscribe = onWindowFileDrop(handler);
    expect(mocks.assetsFileDropOn).toHaveBeenCalledWith(handler);
    unsubscribe();
    expect(off).toHaveBeenCalledOnce();
  });

  it("drops the raw signal payload when forwarding app:open-file", () => {
    const off = vi.fn();
    mocks.appOpenFileOn.mockReturnValue(off);
    const handler = vi.fn();
    const unsubscribe = onOpenFile(handler);
    const registered = mocks.appOpenFileOn.mock.calls[0]?.[0] as (
      signal: boolean,
    ) => void;
    registered(true);
    expect(handler).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledWith();
    unsubscribe();
    expect(off).toHaveBeenCalledOnce();
  });

  it("forwards the close token to the async save-before-close handler", () => {
    const off = vi.fn();
    mocks.saveBeforeCloseOn.mockReturnValue(off);
    const handler = vi.fn().mockResolvedValue(undefined);
    const unsubscribe = onSaveBeforeClose(handler);
    const registered = mocks.saveBeforeCloseOn.mock.calls[0]?.[0] as (
      token: number,
    ) => void;
    registered(42);
    expect(handler).toHaveBeenCalledWith(42);
    unsubscribe();
    expect(off).toHaveBeenCalledOnce();
  });

  it("preserves .with call options on bound method re-exports", async () => {
    const previous = window.mygo;
    const callWith = vi.fn().mockResolvedValue("content");
    window.mygo = { callWith } as unknown as Runtime;
    try {
      const controller = new AbortController();
      await expect(
        readFile.with({ signal: controller.signal })("notes/a.md"),
      ).resolves.toBe("content");
      expect(callWith).toHaveBeenCalledWith(
        "Workspace.ReadFile",
        ["notes/a.md"],
        { signal: controller.signal },
      );

      callWith.mockResolvedValueOnce(undefined);
      await setTheme.with({ signal: controller.signal })("dark");
      expect(callWith).toHaveBeenLastCalledWith(
        "Settings.SetTheme",
        ["dark"],
        { signal: controller.signal },
      );
    } finally {
      window.mygo = previous;
    }
  });
});

describe("copyText", () => {
  it("uses navigator.clipboard.writeText when available", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    await expect(copyText("/notes/a.md")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("/notes/a.md");
  });

  it("falls back to textarea + execCommand when async clipboard fails", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
      configurable: true,
    });
    const execCommand = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, "execCommand", {
      value: execCommand,
      configurable: true,
    });
    await expect(copyText("hello")).resolves.toBe(true);
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("returns false when neither clipboard API nor execCommand is available", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });
    Object.defineProperty(document, "execCommand", {
      value: undefined,
      configurable: true,
    });
    await expect(copyText("hello")).resolves.toBe(false);
  });
});

describe("watchWorkspace", () => {
  it("resolves ready, streams event batches, and closes the channel on finish", async () => {
    let finish!: () => void;
    mocks.watch.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const received: unknown[] = [];
    const watcher = watchWorkspace(3, (events) => received.push(events));
    expect(mocks.watch).toHaveBeenCalledWith(3, mocks.channels[0]);
    const channel = mocks.channels[0]!;

    channel.onmessage?.({ type: "ready" });
    await expect(watcher.ready).resolves.toBeUndefined();

    const batch = [{ op: "write", path: "a.md", isDir: false }];
    channel.onmessage?.({ type: "events", events: batch });
    expect(received).toEqual([batch]);

    finish();
    await expect(watcher.closed).resolves.toBeUndefined();
    expect(channel.close).toHaveBeenCalledOnce();
  });

  it("rejects both ready and closed when the backend watch fails", async () => {
    mocks.watch.mockRejectedValue(new Error("watch failed"));
    const watcher = watchWorkspace(1, vi.fn());
    await expect(watcher.ready).rejects.toThrow("watch failed");
    await expect(watcher.closed).rejects.toThrow("watch failed");
    expect(mocks.channels[0]!.close).toHaveBeenCalledOnce();
  });
});
