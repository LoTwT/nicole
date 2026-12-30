import { beforeEach, describe, expect, it, vi } from "vitest";

const runtimeMocks = vi.hoisted(() => ({
  channels: [] as Array<{
    onmessage: ((value: unknown) => void) | null;
    close: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("mygo-runtime", () => ({
  Channel: class {
    onmessage: ((value: unknown) => void) | null = null;
    close = vi.fn();
    constructor(onmessage?: (value: unknown) => void) {
      this.onmessage = onmessage ?? null;
      runtimeMocks.channels.push(this);
    }
  },
}));

const mygoMocks = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock("./mygo", () => ({ Workspace: { search: mygoMocks.search } }));

import { deferred } from "../test-fixtures";
import type { SearchPart, SearchRequest } from "./mygo";
import { searchWorkspace } from "./search";

const request: SearchRequest = {
  generation: 3,
  query: "needle",
  caseSensitive: false,
  regex: false,
};

const linePart: SearchPart = {
  type: "line",
  path: "notes.md",
  line: 2,
  text: "a needle",
  lineFingerprint: "line-fingerprint",
  matches: [
    {
      column: 2,
      length: 6,
      fingerprint: "match-fingerprint",
      endLine: 2,
      endLineFingerprint: "end-line-fingerprint",
      startsAtDocumentStart: false,
      startsAtLineStart: false,
      endsAtDocumentEnd: false,
      endsAtLineEnd: true,
      highlightStart: 2,
      highlightEnd: 8,
    },
  ],
};

const channel = () => {
  const current = runtimeMocks.channels.at(-1);
  if (!current) throw new Error("channel was not created");
  return current;
};

const promiseState = (promise: Promise<unknown>) =>
  Promise.race([promise.then(() => "settled"), Promise.resolve("pending")]);

beforeEach(() => {
  runtimeMocks.channels.length = 0;
  vi.clearAllMocks();
});

describe("searchWorkspace", () => {
  it("forwards line parts and resolves with the done summary", async () => {
    const call = deferred<void>();
    mygoMocks.search.mockReturnValue(call.promise);
    const lines: SearchPart[] = [];
    const search = searchWorkspace(request, (part) => lines.push(part));
    const parts = channel();

    expect(mygoMocks.search).toHaveBeenCalledWith(request, parts);
    parts.onmessage?.(linePart);
    expect(lines).toEqual([linePart]);

    parts.onmessage?.({ type: "done", fileCount: 2, matchCount: 3, truncated: true });
    await expect(search.result).resolves.toEqual({ files: 2, matches: 3, truncated: true });
    call.resolve();
    await call.promise;
    await vi.waitFor(() => expect(parts.close).toHaveBeenCalled());
  });

  it("rejects with a real search error", async () => {
    mygoMocks.search.mockRejectedValue(new Error("workspace: read failed"));
    const search = searchWorkspace(request, () => {});
    await expect(search.result).rejects.toThrow("workspace: read failed");
  });

  it("rejects when the call ends without a done part", async () => {
    mygoMocks.search.mockResolvedValue(undefined);
    const search = searchWorkspace(request, () => {});
    await expect(search.result).rejects.toThrow("workspace: search ended without a result");
  });

  it("closes the channel and ignores results after cancellation", async () => {
    const call = deferred<void>();
    mygoMocks.search.mockReturnValue(call.promise);
    const lines: SearchPart[] = [];
    const search = searchWorkspace(request, (part) => lines.push(part));
    const parts = channel();

    search.close();
    expect(parts.close).toHaveBeenCalled();
    parts.onmessage?.(linePart);
    parts.onmessage?.({ type: "done", fileCount: 1, matchCount: 1 });
    call.resolve();
    await call.promise;
    expect(lines).toEqual([]);
    await expect(promiseState(search.result)).resolves.toBe("pending");
  });

  it("ignores an old call error after cancellation", async () => {
    const call = deferred<void>();
    mygoMocks.search.mockReturnValue(call.promise);
    const search = searchWorkspace(request, () => {});
    search.close();
    call.reject(new Error("workspace: channel closed"));
    await call.promise.catch(() => {});
    await expect(promiseState(search.result)).resolves.toBe("pending");
  });
});
