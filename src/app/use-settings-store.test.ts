import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppSettings } from "../services/backend";
import {
  useSettingsStore,
  type SettingsBackend,
  type SettingsStore,
} from "./use-settings-store";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    theme: "system",
    editorMode: "live",
    outlineVisible: false,
    formatToolbarVisible: false,
    uiFont: "",
    readingFont: "",
    codeFont: "",
    showAllFiles: true,
    hideMarkdownExtension: false,
    slashEnabled: { live: true, immersive: true, source: true },
    sidebarWidth: 252,
    recentFolders: [],
    expandedFolders: {},
    workspaceClosed: false,
    ...overrides,
  };
}

function createFakeMatchMedia(initialMatches = false) {
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const mql = {
    get matches() {
      return matches;
    },
    media: "(prefers-color-scheme: dark)",
    addEventListener: vi.fn(
      (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.add(listener);
      },
    ),
    removeEventListener: vi.fn(
      (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
    ),
  } as unknown as MediaQueryList;

  return {
    mql,
    matchMedia: () => mql,
    emit(next: boolean) {
      matches = next;
      const event = { matches: next } as MediaQueryListEvent;
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    listenerCount: () => listeners.size,
  };
}

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: vi.fn((key: string) => map.get(key) ?? null),
    removeItem: vi.fn((key: string) => {
      map.delete(key);
    }),
    has: (key: string) => map.has(key),
  };
}

function createMockBackend(
  overrides: Partial<SettingsBackend> = {},
): SettingsBackend {
  return {
    getSettings: vi.fn().mockResolvedValue(makeSettings()),
    migrateLegacyTheme: vi.fn().mockResolvedValue(makeSettings()),
    setTheme: vi.fn().mockResolvedValue(undefined),
    setEditorMode: vi.fn().mockResolvedValue(undefined),
    setOutlineVisible: vi.fn().mockResolvedValue(undefined),
    setFormatToolbarVisible: vi.fn().mockResolvedValue(undefined),
    setFonts: vi.fn().mockResolvedValue(undefined),
    setShowAllFiles: vi.fn().mockResolvedValue(undefined),
    setHideMarkdownExtension: vi.fn().mockResolvedValue(undefined),
    setSlashEnabled: vi.fn().mockResolvedValue(undefined),
    setWritingPreferences: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
}

describe("useSettingsStore", () => {
  let stores: SettingsStore[] = [];

  function createStore(
    options: Partial<Parameters<typeof useSettingsStore>[0]> = {},
  ) {
    const backend = createMockBackend(options.backend);
    const media = createFakeMatchMedia(false);
    const storage = createMemoryStorage();
    const onError = vi.fn();
    const onStartupSettings = vi.fn();
    const onModeApplied = vi.fn();
    const onSlashDisabledForActiveMode = vi.fn();
    const onFormatToolbarShown = vi.fn();
    const store = useSettingsStore({
      matchMedia: media.matchMedia,
      storage,
      icons: { dark: "/dark.png", light: "/light.png" },
      onError,
      onStartupSettings,
      onModeApplied,
      onSlashDisabledForActiveMode,
      onFormatToolbarShown,
      ...options,
      backend,
    });
    stores.push(store);
    return {
      store,
      backend,
      media,
      storage,
      onError,
      onStartupSettings,
      onModeApplied,
      onSlashDisabledForActiveMode,
      onFormatToolbarShown,
    };
  }

  beforeEach(() => {
    stores = [];
    document.documentElement.className = "";
    document.documentElement.removeAttribute("style");
    document.head.innerHTML = '<link id="app-favicon" rel="icon" href="" />';
  });

  afterEach(() => {
    for (const store of stores) {
      store.dispose();
    }
    vi.useRealTimers();
  });

  it("hydrates settings, normalizes invalid values, and notifies startup/mode/slash hooks", async () => {
    const loaded = makeSettings({
      theme: "dark",
      editorMode: "source",
      outlineVisible: true,
      formatToolbarVisible: true,
      showAllFiles: false,
      hideMarkdownExtension: true,
      uiFont: "Inter",
      readingFont: "Georgia",
      codeFont: "JetBrains Mono",
      slashEnabled: { live: true, immersive: true, source: false },
    });
    const {
      store,
      onStartupSettings,
      onModeApplied,
      onSlashDisabledForActiveMode,
    } = createStore({
      backend: { getSettings: vi.fn().mockResolvedValue(loaded) },
    });

    await store.loadSettings();

    expect(store.theme.value).toBe("dark");
    expect(store.isDark.value).toBe(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(
      document.querySelector<HTMLLinkElement>("#app-favicon")?.getAttribute("href"),
    ).toBe("/dark.png");
    expect(store.mode.value).toBe("source");
    expect(store.outlineVisible.value).toBe(true);
    expect(store.formatToolbarVisible.value).toBe(true);
    expect(store.showAllFiles.value).toBe(false);
    expect(store.hideMarkdownExtension.value).toBe(true);
    expect(store.effectiveHideMarkdownExtension.value).toBe(true);
    expect(store.uiFont.value).toBe("Inter");
    expect(store.readingFont.value).toBe("Georgia");
    expect(store.codeFont.value).toBe("JetBrains Mono");
    expect(
      document.documentElement.style.getPropertyValue("--app-font-sans"),
    ).toContain('"Inter"');
    expect(onStartupSettings).toHaveBeenCalledWith(loaded);
    expect(onModeApplied).toHaveBeenCalledWith("source", "hydrate");
    expect(onSlashDisabledForActiveMode).toHaveBeenCalledTimes(1);
  });

  it("reacts to system matchMedia changes only when theme is system and cleans up on dispose", () => {
    const media = createFakeMatchMedia(false);
    const { store } = createStore({ matchMedia: media.matchMedia });
    store.mount();

    expect(media.listenerCount()).toBe(1);
    expect(store.isDark.value).toBe(false);

    media.emit(true);
    expect(store.isDark.value).toBe(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    store.chooseTheme("light");
    expect(store.isDark.value).toBe(false);
    media.emit(false);
    media.emit(true);
    expect(store.isDark.value).toBe(false);

    store.dispose();
    expect(media.listenerCount()).toBe(0);
  });

  it("preserves user choices made before initial hydration completes", async () => {
    const loadGate = deferred<AppSettings>();
    const { store, backend } = createStore({
      backend: { getSettings: vi.fn(() => loadGate.promise) },
    });

    const loading = store.loadSettings();
    store.chooseTheme("dark");
    store.setMode("immersive");
    store.setOutlineVisiblePreference(true);
    store.setFormatToolbarVisible(true);
    // Explicitly choosing the startup default (true) must still beat a late false.
    store.setShowAllFilesPreference(true);
    store.setHideMarkdownExtensionPreference(true);
    store.setSlashEnabledPreference("live", false);
    store.setFontPreference("ui", "Custom Sans");

    loadGate.resolve(
      makeSettings({
        theme: "light",
        editorMode: "source",
        outlineVisible: false,
        formatToolbarVisible: false,
        showAllFiles: false,
        hideMarkdownExtension: false,
        uiFont: "Stored UI",
        readingFont: "Stored Reading",
        codeFont: "Stored Code",
        slashEnabled: { live: true, immersive: false, source: true },
      }),
    );
    await loading;
    await flushMicrotasks();

    expect(store.theme.value).toBe("dark");
    expect(store.mode.value).toBe("immersive");
    expect(store.outlineVisible.value).toBe(true);
    expect(store.formatToolbarVisible.value).toBe(true);
    expect(store.showAllFiles.value).toBe(true);
    expect(store.hideMarkdownExtension.value).toBe(true);
    expect(store.slashEnabled.value).toEqual({
      live: false,
      immersive: false,
      source: true,
    });
    expect(store.uiFont.value).toBe("Custom Sans");
    expect(store.readingFont.value).toBe("Stored Reading");
    expect(store.codeFont.value).toBe("Stored Code");
    expect(backend.setFonts).toHaveBeenCalledWith(
      "Custom Sans",
      "Stored Reading",
      "Stored Code",
    );
  });

  it("migrates legacy localStorage theme and re-syncs if user chose another theme mid-migration", async () => {
    const migrateGate = deferred<AppSettings>();
    const storage = createMemoryStorage({ "nicole-theme": "light" });
    const { store, backend } = createStore({
      storage,
      backend: {
        migrateLegacyTheme: vi.fn(() => migrateGate.promise),
      },
    });

    const loading = store.loadSettings();
    store.chooseTheme("dark");
    migrateGate.resolve(makeSettings({ theme: "light" }));
    await loading;
    await flushMicrotasks();

    expect(backend.migrateLegacyTheme).toHaveBeenCalledWith("light");
    expect(storage.removeItem).toHaveBeenCalledWith("nicole-theme");
    expect(backend.setTheme).toHaveBeenCalledTimes(2);
    expect(backend.setTheme).toHaveBeenLastCalledWith("dark");
    expect(store.theme.value).toBe("dark");
  });

  it("rolls back failed write to saved baseline unless superseded by a newer revision", async () => {
    const firstWrite = deferred<void>();
    const setShowAllFiles = vi.fn().mockReturnValueOnce(firstWrite.promise);
    const { store, onError } = createStore({
      backend: {
        getSettings: vi
          .fn()
          .mockResolvedValue(makeSettings({ showAllFiles: true })),
        setShowAllFiles,
      },
    });

    await store.loadSettings();

    // Case 1: failed write with no newer choice rolls back to baseline.
    store.setShowAllFilesPreference(false);
    expect(store.showAllFiles.value).toBe(false);
    firstWrite.reject(new Error("disk full"));
    await flushMicrotasks();

    expect(store.showAllFiles.value).toBe(true);
    expect(onError).toHaveBeenCalledWith("保存设置失败", "disk full");

    // Case 2: failed write superseded by a newer choice does not roll back.
    const supersededFail = deferred<void>();
    const middleWrite = deferred<void>();
    const newerSuccess = deferred<void>();
    setShowAllFiles
      .mockReturnValueOnce(supersededFail.promise)
      .mockReturnValueOnce(middleWrite.promise)
      .mockReturnValueOnce(newerSuccess.promise);

    store.setShowAllFilesPreference(false);
    store.setShowAllFilesPreference(true);
    store.setShowAllFilesPreference(false);
    expect(store.showAllFiles.value).toBe(false);

    supersededFail.reject(new Error("transient"));
    await flushMicrotasks();
    // Newer revision is still current; value stays at user's latest choice.
    expect(store.showAllFiles.value).toBe(false);

    middleWrite.resolve();
    newerSuccess.resolve();
    await flushMicrotasks();
    expect(store.showAllFiles.value).toBe(false);
  });

  it("defers rollback for a pre-hydration failure until stored baseline arrives", async () => {
    const loadGate = deferred<AppSettings>();
    const setTheme = vi.fn().mockRejectedValue(new Error("read-only"));
    const { store, onError } = createStore({
      backend: {
        getSettings: vi.fn(() => loadGate.promise),
        setTheme,
      },
    });

    const loading = store.loadSettings();
    store.chooseTheme("dark");
    await flushMicrotasks();

    // Baseline is unknown, so preview stays dark until hydration supplies real baseline.
    expect(store.theme.value).toBe("dark");
    expect(onError).toHaveBeenCalledWith("保存设置失败", "read-only");

    loadGate.resolve(makeSettings({ theme: "light" }));
    await loading;

    expect(store.theme.value).toBe("light");
    expect(store.isDark.value).toBe(false);
  });

  it("does not roll back or report error when toggleTheme fails", async () => {
    const { store, onError } = createStore({
      backend: {
        setTheme: vi.fn().mockRejectedValue(new Error("boom")),
      },
    });
    await store.loadSettings();

    store.toggleTheme();
    await flushMicrotasks();

    expect(store.theme.value).toBe("dark");
    expect(onError).not.toHaveBeenCalled();
  });

  it("debounces font edits, shares bounded baseline retries, and rolls back failed font writes", async () => {
    vi.useFakeTimers();
    const retryGate = deferred<AppSettings>();
    const getSettings = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockReturnValueOnce(retryGate.promise);
    const setFonts = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("write failed"));

    const { store, onError, onStartupSettings } = createStore({
      backend: { getSettings, setFonts },
    });

    // Startup load fails; font edit before retry reports baseline unavailable once.
    store.setFontPreference("ui", "First");
    await store.loadSettings();
    expect(onError).toHaveBeenCalledWith("保存设置失败", "设置尚未加载");
    expect(setFonts).not.toHaveBeenCalled();

    // Two concurrent retries share a single getSettings IPC call.
    const r1 = store.retrySettingsBaseline();
    const r2 = store.retrySettingsBaseline();
    expect(r1).toBe(r2);
    expect(getSettings).toHaveBeenCalledTimes(2);

    // Edit during retry wins over loaded value; startup hook is not re-run.
    store.setFontPreference("ui", "Second");
    retryGate.resolve(
      makeSettings({ uiFont: "Old UI", readingFont: "Serif", codeFont: "Mono" }),
    );
    expect(await r1).toBe(true);
    await flushMicrotasks();

    expect(onStartupSettings).not.toHaveBeenCalled();
    expect(setFonts).toHaveBeenCalledTimes(1);
    expect(setFonts).toHaveBeenCalledWith("Second", "Serif", "Mono");

    // Next debounced font edit fails and rolls back to last saved snapshot.
    store.setFontPreference("code", "BrokenMono");
    expect(setFonts).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(350);
    await flushMicrotasks();

    expect(setFonts).toHaveBeenCalledTimes(2);
    expect(store.codeFont.value).toBe("Mono");
    expect(onError).toHaveBeenLastCalledWith("保存设置失败", "write failed");
  });

  it("manages reading typography CSS variables and custom reading style element across mount/dispose", async () => {
    vi.useFakeTimers();
    const { store, backend } = createStore();
    await store.loadSettings();
    store.mount();

    const styleEl = document.head.querySelector("style[data-nicole-custom-reading]");
    expect(styleEl).not.toBeNull();
    expect(
      document.documentElement.style.getPropertyValue("--reading-font-size"),
    ).toBe("18px");

    store.updateWritingPreference({
      fontSize: 22,
      customCss: "p { color: red; }",
    });
    await flushMicrotasks();

    expect(
      document.documentElement.style.getPropertyValue("--reading-font-size"),
    ).toBe("22px");
    expect(styleEl?.textContent).toContain("[data-nicole-reading] p");

    store.dispose();
    await flushMicrotasks();

    expect(backend.setWritingPreferences).toHaveBeenCalledTimes(1);
    expect(
      document.head.querySelector("style[data-nicole-custom-reading]"),
    ).toBeNull();
    expect(
      document.documentElement.style.getPropertyValue("--reading-font-size"),
    ).toBe("");
  });

  it("persists, preserves pre-hydration intent, and rolls back cjkTypography writing preference", async () => {
    vi.useFakeTimers();
    const loadGate = deferred<AppSettings>();
    const setWritingPreferences = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("disk full"));
    const { store, onError } = createStore({
      backend: {
        getSettings: vi.fn(() => loadGate.promise),
        setWritingPreferences,
      },
    });

    expect(store.writingPreference.value.cjkTypography).toBe(true);
    const loading = store.loadSettings();
    store.updateWritingPreference({ cjkTypography: false });
    loadGate.resolve(
      makeSettings({
        writingPreferences: {
          focusMode: false,
          typewriterMode: false,
          cjkTypography: true,
          fontSize: 20,
          lineHeight: 1.8,
          contentWidth: 70,
          keybindings: {},
          customCss: "",
        },
      }),
    );
    await loading;
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();

    expect(store.writingPreference.value.cjkTypography).toBe(false);
    expect(setWritingPreferences).toHaveBeenCalledWith(
      expect.objectContaining({ cjkTypography: false, fontSize: 20 }),
    );

    // Failed subsequent toggle rolls back to last saved baseline (false).
    store.updateWritingPreference({ cjkTypography: true });
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();

    expect(store.writingPreference.value.cjkTypography).toBe(false);
    expect(onError).toHaveBeenCalledWith("保存写作偏好失败", expect.stringContaining("disk full"));
  });
});
