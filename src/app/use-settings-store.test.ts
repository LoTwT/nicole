import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppSettings } from "../services/backend";
import { defaultBackgroundSettings } from "./background";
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
    codeTheme: "default",
    background: defaultBackgroundSettings(),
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
    setCodeTheme: vi.fn().mockResolvedValue(undefined),
    pickBackgroundImage: vi.fn().mockResolvedValue({
      canceled: true,
      background: defaultBackgroundSettings(),
    }),
    clearBackgroundImage: vi
      .fn()
      .mockResolvedValue(defaultBackgroundSettings()),
    setBackground: vi.fn().mockResolvedValue(undefined),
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

    store.setShowAllFilesPreference(false);
    expect(store.showAllFiles.value).toBe(false);
    firstWrite.reject(new Error("disk full"));
    await flushMicrotasks();

    expect(store.showAllFiles.value).toBe(true);
    expect(onError).toHaveBeenCalledWith("保存设置失败", "disk full");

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

    store.setFontPreference("ui", "First");
    await store.loadSettings();
    expect(onError).toHaveBeenCalledWith("保存设置失败", "设置尚未加载");
    expect(setFonts).not.toHaveBeenCalled();

    const r1 = store.retrySettingsBaseline();
    const r2 = store.retrySettingsBaseline();
    expect(r1).toBe(r2);
    expect(getSettings).toHaveBeenCalledTimes(2);

    store.setFontPreference("ui", "Second");
    retryGate.resolve(
      makeSettings({ uiFont: "Old UI", readingFont: "Serif", codeFont: "Mono" }),
    );
    expect(await r1).toBe(true);
    await flushMicrotasks();

    expect(onStartupSettings).not.toHaveBeenCalled();
    expect(setFonts).toHaveBeenCalledTimes(1);
    expect(setFonts).toHaveBeenCalledWith("Second", "Serif", "Mono");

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

    store.updateWritingPreference({ cjkTypography: true });
    await vi.advanceTimersByTimeAsync(400);
    await flushMicrotasks();

    expect(store.writingPreference.value.cjkTypography).toBe(false);
    expect(onError).toHaveBeenCalledWith("保存写作偏好失败", expect.stringContaining("disk full"));
  });

  it("follows background image polarity in background theme and lets toggleTheme override", async () => {
    const { store, media, backend } = createStore({
      backend: {
        getSettings: vi.fn().mockResolvedValue(
          makeSettings({
            theme: "background",
            background: {
              imageFile: "background-0123456789abcdef.png",
              detectedTheme: "dark",
              opacity: 0.25,
              fit: "cover",
              position: "center",
            },
          }),
        ),
        pickBackgroundImage: vi.fn().mockResolvedValue({
          canceled: false,
          background: {
            imageFile: "background-fedcba9876543210.png",
            detectedTheme: "light",
            opacity: 0.25,
            fit: "cover",
            position: "center",
          },
        }),
        clearBackgroundImage: vi.fn().mockResolvedValue(
          defaultBackgroundSettings(),
        ),
      },
    });
    store.mount();
    await store.loadSettings();

    expect(store.theme.value).toBe("background");
    expect(store.isDark.value).toBe(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(store.backgroundImageUrl.value).toBe(
      "nicole-image://localhost/app/background/background-0123456789abcdef.png",
    );

    await store.pickBackgroundImage();
    expect(store.isDark.value).toBe(false);
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    await store.clearBackgroundImage();
    expect(store.backgroundImageUrl.value).toBeNull();
    expect(store.isDark.value).toBe(false);

    media.emit(true);
    expect(store.isDark.value).toBe(true);

    store.toggleTheme();
    await flushMicrotasks();
    expect(store.theme.value).toBe("light");
    expect(backend.setTheme).toHaveBeenCalledWith("light");
  });

  it("hydrates, applies, persists, and rolls back code highlight themes", async () => {
    const setCodeTheme = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("read-only"));
    const { store, onError } = createStore({
      backend: {
        getSettings: vi.fn().mockResolvedValue(makeSettings({ codeTheme: "vitesse" })),
        setCodeTheme,
      },
    });
    await store.loadSettings();
    expect(store.codeTheme.value).toBe("vitesse");
    expect(document.documentElement.getAttribute("data-code-theme")).toBe("vitesse");

    store.chooseCodeTheme("catppuccin");
    await flushMicrotasks();
    expect(store.codeTheme.value).toBe("catppuccin");
    expect(document.documentElement.getAttribute("data-code-theme")).toBe("catppuccin");
    expect(setCodeTheme).toHaveBeenCalledWith("catppuccin");

    store.chooseCodeTheme("github");
    await flushMicrotasks();
    expect(store.codeTheme.value).toBe("catppuccin");
    expect(document.documentElement.getAttribute("data-code-theme")).toBe("catppuccin");
    expect(onError).toHaveBeenCalledWith("保存设置失败", "read-only");

    store.dispose();
    expect(document.documentElement.hasAttribute("data-code-theme")).toBe(false);
  });

  it("debounces background display updates and rolls back on persistence failure", async () => {
    vi.useFakeTimers();
    const setBackground = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("disk full"));
    const { store, onError } = createStore({
      backend: {
        getSettings: vi.fn().mockResolvedValue(
          makeSettings({
            background: {
              imageFile: "background-0123456789abcdef.png",
              detectedTheme: "light",
              opacity: 0.18,
              fit: "cover",
              position: "center",
            },
          }),
        ),
        setBackground,
      },
    });
    await store.loadSettings();

    store.updateBackgroundDisplay({ opacity: 0.35 });
    store.updateBackgroundDisplay({ fit: "contain", position: "top-right" });
    await vi.advanceTimersByTimeAsync(200);
    await flushMicrotasks();

    expect(setBackground).toHaveBeenCalledTimes(1);
    expect(setBackground).toHaveBeenCalledWith(0.35, "contain", "top-right");

    store.updateBackgroundDisplay({ opacity: 0.8 });
    await vi.advanceTimersByTimeAsync(200);
    await flushMicrotasks();

    expect(store.background.value.opacity).toBe(0.35);
    expect(onError).toHaveBeenCalledWith("保存设置失败", "disk full");
  });

  it("flushes debounced display edits before pickBackgroundImage and prevents baseline regression", async () => {
    vi.useFakeTimers();
    const events: string[] = [];
    const setBackground = vi.fn().mockImplementation(async (opacity: number) => {
      events.push(`set:${opacity}`);
    });
    const pickGate = deferred<{
      canceled: boolean;
      background: AppSettings["background"];
    }>();
    const pickBackgroundImage = vi.fn().mockImplementation(() => {
      events.push("pick");
      return pickGate.promise;
    });
    const { store } = createStore({
      backend: {
        getSettings: vi.fn().mockResolvedValue(
          makeSettings({
            background: {
              imageFile: "background-0123456789abcdef.png",
              detectedTheme: "light",
              opacity: 0.18,
              fit: "cover",
              position: "center",
            },
          }),
        ),
        setBackground,
        pickBackgroundImage,
      },
    });
    await store.loadSettings();

    store.updateBackgroundDisplay({ opacity: 0.5 });
    const picking = store.pickBackgroundImage();
    expect(store.backgroundBusy.value).toBe(true);
    await store.clearBackgroundImage();

    pickGate.resolve({
      canceled: false,
      background: {
        imageFile: "background-fedcba9876543210.png",
        detectedTheme: "dark",
        opacity: 0.5,
        fit: "cover",
        position: "center",
      },
    });
    await picking;

    expect(store.backgroundBusy.value).toBe(false);
    expect(events).toEqual(["set:0.5", "pick"]);
    expect(store.background.value.imageFile).toBe(
      "background-fedcba9876543210.png",
    );
    expect(store.background.value.opacity).toBe(0.5);
  });

  it("preserves pre-hydration background display edits and reports error when initial load fails", async () => {
    vi.useFakeTimers();
    const loadGate = deferred<AppSettings>();
    const setBackground = vi.fn().mockResolvedValue(undefined);
    const { store, onError } = createStore({
      backend: {
        getSettings: vi.fn(() => loadGate.promise),
        setBackground,
      },
    });

    const loading = store.loadSettings();
    store.updateBackgroundDisplay({ opacity: 0.42 });
    loadGate.resolve(
      makeSettings({
        background: {
          imageFile: "background-0123456789abcdef.png",
          detectedTheme: "light",
          opacity: 0.18,
          fit: "contain",
          position: "top",
        },
      }),
    );
    await loading;
    await flushMicrotasks();

    expect(setBackground).toHaveBeenCalledWith(0.42, "contain", "top");
    expect(onError).not.toHaveBeenCalled();

    const failingStore = createStore({
      backend: {
        getSettings: vi.fn().mockRejectedValue(new Error("offline")),
      },
    });
    await failingStore.store.loadSettings();
    failingStore.store.updateBackgroundDisplay({ opacity: 0.6 });
    await flushMicrotasks();

    expect(failingStore.onError).toHaveBeenCalledWith(
      "保存设置失败",
      "设置尚未加载",
    );
  });

  it("serializes mode, outline, writing, font, and background writes on a single queue and formats non-Error failures", async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    const modeGate = deferred<void>();
    const writingGate = deferred<void>();
    const { store, onError } = createStore({
      backend: {
        setEditorMode: vi.fn(async (nextMode) => {
          order.push(`mode:start:${nextMode}`);
          await modeGate.promise;
          order.push(`mode:end:${nextMode}`);
        }),
        setOutlineVisible: vi.fn(async (visible) => {
          order.push(`outline:${visible}`);
          throw { message: "outline permission denied" };
        }),
        setWritingPreferences: vi.fn(async (prefs) => {
          order.push(`writing:start:${prefs.fontSize}`);
          if (prefs.fontSize === 24) {
            await writingGate.promise;
          }
          order.push(`writing:end:${prefs.fontSize}`);
        }),
        setFonts: vi.fn(async (ui) => {
          order.push(`fonts:${ui}`);
          throw { code: "EROFS" };
        }),
      },
    });
    await store.loadSettings();

    store.setMode("source");
    store.setOutlineVisiblePreference(true);
    store.updateWritingPreference({ fontSize: 24 });
    store.setFontPreference("ui", "Inter");
    const flushing = store.flushPendingWrites();
    await flushMicrotasks();

    expect(order).toEqual(["mode:start:source"]);

    modeGate.reject({ message: "mode write blocked" });
    await flushMicrotasks();

    expect(store.mode.value).toBe("source");
    expect(store.outlineVisible.value).toBe(true);
    expect(order).toEqual([
      "mode:start:source",
      "outline:true",
      "writing:start:24",
    ]);

    store.updateWritingPreference({ fontSize: 28 });
    const flushingSecond = store.flushPendingWrites();
    writingGate.reject({ reason: "disk offline" });
    await Promise.all([flushing, flushingSecond]);

    expect(store.writingPreference.value.fontSize).toBe(28);
    expect(order).toEqual([
      "mode:start:source",
      "outline:true",
      "writing:start:24",
      "fonts:Inter",
      "writing:start:28",
      "writing:end:28",
    ]);
    expect(onError).toHaveBeenNthCalledWith(
      1,
      "保存设置失败",
      "mode write blocked",
    );
    expect(onError).toHaveBeenNthCalledWith(
      2,
      "保存设置失败",
      "outline permission denied",
    );
    expect(onError).toHaveBeenNthCalledWith(
      3,
      "保存设置失败",
      '{"code":"EROFS"}',
    );
    expect(
      onError.mock.calls.some(([, detail]) =>
        String(detail).includes("[object Object]"),
      ),
    ).toBe(false);
  });

  it("retries a failed initial baseline when writing preferences change and flushes merged values", async () => {
    vi.useFakeTimers();
    const retryGate = deferred<AppSettings>();
    const getSettings = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockReturnValueOnce(retryGate.promise);
    const setWritingPreferences = vi.fn().mockResolvedValue(undefined);
    const { store, onError } = createStore({
      backend: { getSettings, setWritingPreferences },
    });

    await store.loadSettings();
    store.updateWritingPreference({ typewriterMode: true });
    expect(getSettings).toHaveBeenCalledTimes(2);
    expect(setWritingPreferences).not.toHaveBeenCalled();

    retryGate.resolve(
      makeSettings({
        writingPreferences: {
          focusMode: false,
          typewriterMode: false,
          cjkTypography: true,
          fontSize: 25,
          lineHeight: 1.7,
          contentWidth: 65,
          keybindings: {},
          customCss: "p { color: red; }",
        },
      }),
    );
    await flushMicrotasks();

    expect(onError).not.toHaveBeenCalled();
    expect(setWritingPreferences).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        typewriterMode: true,
        fontSize: 25,
        customCss: "p { color: red; }",
      }),
    );
  });
});
