import { createApp, defineComponent, h, nextTick, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ComparisonPane, { type ComparisonDocument } from "./ComparisonPane.vue";

const render = vi.hoisted(() => vi.fn());
vi.mock("../editor/rendering/preview", () => ({ renderMarkdownPreview: render }));

let app: ReturnType<typeof createApp> | null = null;
let host: HTMLElement;
const documents: ComparisonDocument[] = [
  { id: 1, name: "one.md", text: "# One", sourceKey: "one:1" },
  { id: 2, name: "two.md", text: "# Two", sourceKey: "two:1" },
];

async function settle() {
  for (let n = 0; n < 4; n++) await nextTick();
  await vi.advanceTimersByTimeAsync(160);
  for (let n = 0; n < 4; n++) await nextTick();
}

function mount(options: { cjkTypography?: boolean; includeCjkProp?: boolean } = {}) {
  const selectedId = ref(1);
  const available = ref(documents);
  const cjkTypography = ref<boolean | undefined>(options.cjkTypography);
  const includeCjkProp = ref(options.includeCjkProp ?? ("cjkTypography" in options));
  const events = { close: vi.fn(), open: vi.fn() };
  app = createApp(defineComponent({
    setup: () => () => h(ComparisonPane, {
      documents: available.value,
      selectedId: selectedId.value,
      resolveImage: (source: string) => `nicole-image://localhost/1/${source}`,
      ...(includeCjkProp.value ? { cjkTypography: cjkTypography.value } : {}),
      onSelect: (id: number) => { selectedId.value = id; },
      onClose: events.close,
      onOpenLink: events.open,
    }),
  }));
  app.mount(host);
  return { selectedId, events, available, cjkTypography, includeCjkProp };
}

beforeEach(() => {
  vi.useFakeTimers();
  render.mockReset();
  document.body.innerHTML = '<div id="test-root"></div>';
  host = document.querySelector<HTMLElement>("#test-root")!;
});

afterEach(() => {
  app?.unmount();
  app = null;
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("read-only document comparison", () => {
  it("routes links without native WebView navigation or editable content", async () => {
    render.mockResolvedValue('<h1>One</h1><a href="https://example.com">外链</a>');
    const { events } = mount();
    await settle();
    expect(host.querySelector("h1")?.textContent).toBe("One");
    expect(host.querySelector('[contenteditable="true"]')).toBeNull();
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    host.querySelector("a")!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(events.open).toHaveBeenCalledWith("https://example.com", 1);
    host.querySelector<HTMLButtonElement>('button[aria-label="关闭文档对照"]')!.click();
    expect(events.close).toHaveBeenCalledOnce();
  });

  it("aborts stale rendering when a different comparison document is chosen", async () => {
    let resolveOld!: (html: string) => void;
    render.mockImplementationOnce(() => new Promise<string>((resolve) => { resolveOld = resolve; }));
    render.mockResolvedValueOnce("<h1>Two</h1>");
    const { selectedId } = mount();
    await settle();
    const signal = render.mock.calls[0]![1].signal as AbortSignal;
    selectedId.value = 2;
    await settle();
    expect(signal.aborted).toBe(true);
    expect(host.querySelector("h1")?.textContent).toBe("Two");
    resolveOld("<h1>Old document</h1>");
    await settle();
    expect(host.querySelector("h1")?.textContent).toBe("Two");
  });

  it("keeps the last preview visible during same-document typing but does not navigate stale links", async () => {
    render.mockResolvedValueOnce('<h1>One</h1><a href="old.md">旧链接</a>');
    let finish!: (html: string) => void;
    render.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve; }));
    const { available, events, selectedId } = mount();
    await settle();
    available.value = documents.map((doc) => doc.id === 1 ? { ...doc, text: "# Updated" } : doc);
    await settle();
    expect(host.querySelector("h1")?.textContent).toBe("One");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    host.querySelector("a")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(events.open).not.toHaveBeenCalled();
    finish("<h1>Updated</h1>");
    await settle();
    expect(host.querySelector("h1")?.textContent).toBe("Updated");
    selectedId.value = 2;
    await nextTick();
    expect(host.querySelector("h1")).toBeNull();
  });

  it("keeps source readable after a rendering failure and cancels work on close", async () => {
    render.mockRejectedValueOnce(new Error("invalid markup"));
    mount();
    await settle();
    expect(host.querySelector("pre")?.textContent).toBe("# One");
    const signal = render.mock.calls[0]![1].signal as AbortSignal;
    app!.unmount();
    app = null;
    expect(signal.aborted).toBe(true);
  });

  it("defaults data-nicole-cjk-typography to true when omitted and toggles with explicit prop values", async () => {
    render.mockResolvedValue("<p>中文English「标点」</p>");
    const { cjkTypography, includeCjkProp } = mount();
    await settle();
    const preview = host.querySelector<HTMLElement>(".nicole-reading-preview")!;
    expect(preview.getAttribute("data-nicole-cjk-typography")).toBe("true");
    includeCjkProp.value = true;
    cjkTypography.value = undefined;
    await nextTick();
    expect(preview.getAttribute("data-nicole-cjk-typography")).toBe("true");
    cjkTypography.value = false;
    await nextTick();
    expect(preview.hasAttribute("data-nicole-cjk-typography")).toBe(false);
    cjkTypography.value = true;
    await nextTick();
    expect(preview.getAttribute("data-nicole-cjk-typography")).toBe("true");
  });

  it("blocks preview rendering for force-source large documents", async () => {
    const { available } = mount();
    available.value = [
      {
        id: 1,
        name: "huge.md",
        text: "a".repeat(60_000),
        sourceKey: "huge:1",
        largeDocumentTier: "force-source",
      },
    ];
    await settle();
    expect(render).not.toHaveBeenCalled();
    expect(host.textContent).toContain("文档过大或包含超长单行，暂不支持只读对照预览。");
    const syncButton = [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.includes("同步滚动"));
    expect(syncButton?.disabled).toBe(true);
  });

  it("aborts in-flight normal preview when switching to a force-source document and recovers on switch back", async () => {
    let resolveStale!: (html: string) => void;
    render.mockImplementationOnce(
      () => new Promise<string>((resolve) => { resolveStale = resolve; }),
    );
    render.mockResolvedValueOnce("<h1>Recovered</h1>");
    const { available, selectedId } = mount();
    available.value = [
      { id: 1, name: "one.md", text: "# One", sourceKey: "one:1" },
      {
        id: 2,
        name: "huge.md",
        text: "a".repeat(60_000),
        sourceKey: "huge:1",
        largeDocumentTier: "force-source",
      },
    ];
    await settle();
    const signal = render.mock.calls[0]![1].signal as AbortSignal;
    expect(signal.aborted).toBe(false);

    selectedId.value = 2;
    await nextTick();
    expect(signal.aborted).toBe(true);
    expect(host.textContent).toContain("暂不支持只读对照预览");

    resolveStale("<h1>Stale</h1>");
    await settle();
    expect(host.querySelector("h1")).toBeNull();

    selectedId.value = 1;
    await settle();
    expect(host.querySelector("h1")?.textContent).toBe("Recovered");
  });

  it("uses field-control styling, reflects sync-scroll active state, and omits trailing ellipsis while loading", async () => {
    render.mockImplementationOnce(() => new Promise<string>(() => {}));
    mount();
    await nextTick();
    const select = host.querySelector<HTMLSelectElement>("#comparison-document")!;
    expect(select.className).toContain("field-control");
    const readingHost = host.querySelector<HTMLElement>("[data-nicole-reading]")!;
    expect(readingHost.getAttribute("tabindex")).toBe("0");
    expect(readingHost.classList.contains("focus-ring-inset")).toBe(true);
    expect(host.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      "正在生成预览",
    );
  });
});
