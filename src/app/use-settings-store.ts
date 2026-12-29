import { computed, ref, watch, type ComputedRef, type Ref } from "vue";

import darkIcon from "../assets/icon-dark.png";
import lightIcon from "../assets/icon-light.png";
import { errorText } from "./format";
import type { EditorMode } from "../editor";
import {
  clearBackgroundImage,
  getSettings,
  migrateLegacyTheme,
  pickBackgroundImage,
  setBackground,
  setCodeTheme,
  setEditorMode,
  setFonts,
  setFormatToolbarVisible as persistFormatToolbarVisible,
  setHideMarkdownExtension,
  setOutlineVisible,
  setShowAllFiles,
  setSlashEnabled,
  setTheme,
  setWritingPreferences,
  type AppSettings,
  type BackgroundPickResult,
  type BackgroundSettings,
  type CodeThemeSetting,
  type ThemeSetting,
} from "../services/backend";
import { normalizeCodeTheme } from "./code-themes";
import {
  backgroundImageUrl as resolveBackgroundImageUrl,
  backgroundLayerStyle,
  clampBackgroundOpacity,
  defaultBackgroundSettings,
  normalizeBackgroundSettings,
  type BackgroundFit,
  type BackgroundPosition,
  type NormalizedBackgroundSettings,
} from "./background";
import {
  CODE_FONT_FALLBACK,
  customFontStack,
  READING_FONT_FALLBACK,
  UI_FONT_FALLBACK,
  type FontField,
  type SlashMode,
} from "./settings-display";
import {
  compileReadingCSS,
  useWritingPreferences,
  type WritingPreferences,
} from "./writing-preferences";

const FONT_WRITE_DEBOUNCE_MS = 350;
const BACKGROUND_WRITE_DEBOUNCE_MS = 180;
const LEGACY_THEME_STORAGE_KEY = "nicole-theme";
const READING_STYLE_VARIABLES = [
  "--reading-font-size",
  "--reading-line-height",
  "--reading-measure",
] as const;

export interface SettingsBackend {
  getSettings: () => Promise<AppSettings>;
  migrateLegacyTheme: (legacy: string) => Promise<AppSettings>;
  setTheme: (theme: ThemeSetting) => Promise<void>;
  setCodeTheme: (theme: CodeThemeSetting) => Promise<void>;
  pickBackgroundImage: () => Promise<BackgroundPickResult>;
  clearBackgroundImage: () => Promise<BackgroundSettings>;
  setBackground: (
    opacity: number,
    fit: string,
    position: string,
  ) => Promise<void>;
  setEditorMode: (mode: EditorMode) => Promise<void>;
  setOutlineVisible: (visible: boolean) => Promise<void>;
  setFormatToolbarVisible: (visible: boolean) => Promise<void>;
  setFonts: (
    uiFont: string,
    readingFont: string,
    codeFont: string,
  ) => Promise<void>;
  setShowAllFiles: (visible: boolean) => Promise<void>;
  setHideMarkdownExtension: (hidden: boolean) => Promise<void>;
  setSlashEnabled: (mode: SlashMode, enabled: boolean) => Promise<void>;
  setWritingPreferences: (value: WritingPreferences) => Promise<void>;
}

export interface SettingsStoreOptions {
  backend?: Partial<SettingsBackend>;
  onStartupSettings?: (loaded: AppSettings) => void;
  onModeApplied?: (mode: EditorMode, source: "hydrate" | "user") => void;
  onSlashDisabledForActiveMode?: () => void;
  onFormatToolbarShown?: () => void;
  onError: (message: string, detail: string) => void;
  matchMedia?: (query: string) => MediaQueryList;
  storage?: Pick<Storage, "getItem" | "removeItem">;
  icons?: { dark: string; light: string };
}

export type SettingsStore = ReturnType<typeof useSettingsStore>;

interface PreferenceField<T> {
  isChosen: () => boolean;
  hydrate: (loadedValue: T) => void;
  set: (
    next: T,
    options?: { reportFailure?: boolean; forceWrite?: boolean },
  ) => void;
}

function isEditorMode(value: unknown): value is EditorMode {
  return value === "live" || value === "immersive" || value === "source";
}

function normalizeTheme(value: unknown): ThemeSetting {
  return value === "light" || value === "dark" || value === "background"
    ? value
    : "system";
}

export function useSettingsStore(options: SettingsStoreOptions) {
  const api: SettingsBackend = {
    getSettings,
    migrateLegacyTheme,
    setTheme,
    setCodeTheme,
    pickBackgroundImage,
    clearBackgroundImage,
    setBackground,
    setEditorMode,
    setOutlineVisible,
    setFormatToolbarVisible: persistFormatToolbarVisible,
    setFonts,
    setShowAllFiles,
    setHideMarkdownExtension,
    setSlashEnabled,
    setWritingPreferences,
    ...options.backend,
  };
  const icons = options.icons ?? { dark: darkIcon, light: lightIcon };
  const storage = options.storage ?? localStorage;
  const systemTheme = (options.matchMedia ?? window.matchMedia.bind(window))(
    "(prefers-color-scheme: dark)",
  );

  const theme = ref<ThemeSetting>("system");
  const codeTheme = ref<CodeThemeSetting>("default");
  const background = ref<NormalizedBackgroundSettings>(
    defaultBackgroundSettings(),
  );
  const backgroundImageUrl = computed(() =>
    resolveBackgroundImageUrl(background.value.imageFile),
  );
  const backgroundStyle = computed(() =>
    backgroundLayerStyle(background.value),
  );
  const backgroundBusy = ref(false);
  const systemPrefersDark = ref(systemTheme.matches);
  const isDark = computed(() => {
    if (theme.value === "dark") return true;
    if (theme.value === "light") return false;
    if (theme.value === "background") {
      if (
        background.value.imageFile &&
        (background.value.detectedTheme === "light" ||
          background.value.detectedTheme === "dark")
      ) {
        return background.value.detectedTheme === "dark";
      }
      return systemPrefersDark.value;
    }
    return systemPrefersDark.value;
  });
  const mode = ref<EditorMode>("live");
  const outlineVisible = ref(false);
  const formatToolbarVisible = ref(false);
  const showAllFiles = ref(true);
  const hideMarkdownExtension = ref(false);
  const effectiveHideMarkdownExtension = computed(
    () => !showAllFiles.value && hideMarkdownExtension.value,
  );
  const uiFont = ref("");
  const readingFont = ref("");
  const codeFont = ref("");
  const slashEnabled = ref<Record<SlashMode, boolean>>({
    live: true,
    immersive: true,
    source: true,
  });

  let settingsWriteQueue: Promise<void> = Promise.resolve();
  let initialSettingsLoadFinished = false;
  let settingsBaselineRetry: Promise<boolean> | null = null;
  let baselineFailureReported = false;
  let backgroundImageChosen = false;

  interface DebouncedGroup<T extends Record<string, unknown>> {
    readonly chosen: Record<keyof T, boolean>;
    isReady(): boolean;
    isPending(): boolean;
    revision(): number;
    hydrate(loaded: T): void;
    markReady(saved?: T): void;
    update(patch: Partial<T>): void;
    flush(): Promise<void>;
    flushScheduled(): Promise<void>;
  }

  function createDebouncedGroup<T extends Record<string, unknown>>(config: {
    keys: readonly (keyof T)[];
    debounceMs: number;
    read: () => T;
    write: (next: T) => void;
    persist: (snapshot: T) => Promise<unknown>;
    onAfterWrite?: () => void;
    initialSaved: T;
  }): DebouncedGroup<T> {
    const chosen = Object.fromEntries(config.keys.map((k) => [k, false])) as Record<keyof T, boolean>;
    let ready = false;
    let pending = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastSaved: T = { ...config.initialSaved };
    let rev = 0;

    function flush(): Promise<void> {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pending = true;
      if (!ready) return settingsWriteQueue.catch(() => {});
      pending = false;
      const expectedRev = rev;
      const snapshot = config.read();
      enqueueSettingsWrite(() => config.persist(snapshot), {
        onSuccess: () => {
          lastSaved = snapshot;
        },
        onError: (error) => {
          if (expectedRev !== rev) return;
          config.write({ ...lastSaved });
          config.onAfterWrite?.();
          reportSettingsFailure(error);
        },
      });
      return settingsWriteQueue.catch(() => {});
    }

    return {
      chosen,
      isReady: () => ready,
      isPending: () => pending,
      revision: () => rev,
      hydrate(loaded) {
        const current = config.read();
        const merged = { ...current };
        for (const key of config.keys) {
          if (!chosen[key]) merged[key] = loaded[key];
        }
        config.write(merged);
        if (!ready) {
          lastSaved = { ...loaded };
          ready = true;
        }
      },
      markReady(saved) {
        if (saved) lastSaved = { ...saved };
        ready = true;
        if (pending) void flush();
      },
      update(patch) {
        const next = { ...config.read() };
        for (const key of config.keys) {
          if (patch[key] !== undefined) {
            chosen[key] = true;
            next[key] = patch[key] as T[keyof T];
          }
        }
        config.write(next);
        config.onAfterWrite?.();
        rev += 1;
        pending = true;
        void retrySettingsBaseline();
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          void flush();
        }, config.debounceMs);
      },
      flush,
      flushScheduled: () =>
        timer !== null ? flush() : settingsWriteQueue.catch(() => {}),
    };
  }

  const fontsGroup = createDebouncedGroup<{ ui: string; reading: string; code: string }>({
    keys: ["ui", "reading", "code"],
    debounceMs: FONT_WRITE_DEBOUNCE_MS,
    read: () => ({ ui: uiFont.value, reading: readingFont.value, code: codeFont.value }),
    write: (next) => {
      uiFont.value = next.ui;
      readingFont.value = next.reading;
      codeFont.value = next.code;
    },
    persist: (s) => api.setFonts(s.ui, s.reading, s.code),
    onAfterWrite: () => applyFontPreferences(),
    initialSaved: { ui: "", reading: "", code: "" },
  });

  const bgDefaults = defaultBackgroundSettings();
  const backgroundGroup = createDebouncedGroup<{
    opacity: number;
    fit: BackgroundFit;
    position: BackgroundPosition;
  }>({
    keys: ["opacity", "fit", "position"],
    debounceMs: BACKGROUND_WRITE_DEBOUNCE_MS,
    read: () => ({
      opacity: background.value.opacity,
      fit: background.value.fit,
      position: background.value.position,
    }),
    write: (next) => {
      background.value = { ...background.value, ...next };
    },
    persist: (s) => api.setBackground(s.opacity, s.fit, s.position),
    initialSaved: {
      opacity: bgDefaults.opacity,
      fit: bgDefaults.fit,
      position: bgDefaults.position,
    },
  });

  let readingStyle: HTMLStyleElement | null = null;
  let mounted = false;

  function enqueueSettingsWrite(
    persist: () => Promise<unknown>,
    handlers: { onSuccess?: () => void; onError: (error: unknown) => void },
  ) {
    settingsWriteQueue = settingsWriteQueue
      .catch(() => {})
      .then(async () => {
        try {
          await persist();
          handlers.onSuccess?.();
        } catch (error) {
          handlers.onError(error);
        }
      });
  }

  function reportSettingsFailure(error: unknown) {
    options.onError("保存设置失败", errorText(error));
  }

  function createPreferenceField<T>(config: {
    initialBaseline: T;
    get: () => T;
    set: (value: T) => void;
    persist: (value: T) => Promise<unknown>;
    rollbackOnError: boolean;
    onApplied?: (value: T, source: "hydrate" | "user") => void;
  }): PreferenceField<T> {
    let chosen = false;
    let hasBaseline = false;
    let baseline: T = config.initialBaseline;
    let revision = 0;
    let pendingRestore: { revision: number; restore: () => void } | null = null;

    return {
      isChosen: () => chosen,
      hydrate(loadedValue: T) {
        if (!chosen) {
          config.set(loadedValue);
          config.onApplied?.(loadedValue, "hydrate");
        }
        if (!hasBaseline) {
          baseline = loadedValue;
          hasBaseline = true;
        }
        if (pendingRestore !== null) {
          const pending = pendingRestore;
          pendingRestore = null;
          if (pending.revision === revision) {
            pending.restore();
          }
        }
      },
      set(
        next: T,
        setOptions: { reportFailure?: boolean; forceWrite?: boolean } = {},
      ) {
        chosen = true;
        if (!setOptions.forceWrite && config.get() === next) {
          return;
        }
        config.set(next);
        config.onApplied?.(next, "user");

        if (!config.rollbackOnError) {
          void config.persist(next).catch(() => {});
          return;
        }

        const reportFailure = setOptions.reportFailure ?? true;
        pendingRestore = null;
        const currentRevision = ++revision;
        enqueueSettingsWrite(() => config.persist(next), {
          onSuccess: () => {
            baseline = next;
            hasBaseline = true;
          },
          onError: (error) => {
            if (!reportFailure) return;
            const restore = () => {
              if (revision !== currentRevision) return;
              if (config.get() !== next) return;
              config.set(baseline);
            };
            if (hasBaseline) {
              restore();
            } else {
              pendingRestore = { revision: currentRevision, restore };
            }
            reportSettingsFailure(error);
          },
        });
      },
    };
  }

  function createRefPreferenceField<T>(
    target: Ref<T>,
    initialBaseline: T,
    persist: (value: T) => Promise<unknown>,
    rollbackOnError: boolean,
    onApplied?: (value: T, source: "hydrate" | "user") => void,
  ): PreferenceField<T> {
    return createPreferenceField<T>({
      initialBaseline,
      get: () => target.value,
      set: (value) => {
        target.value = value;
      },
      persist,
      rollbackOnError,
      onApplied,
    });
  }

  const themeField = createRefPreferenceField(theme, "system", (v) => api.setTheme(v), true);
  const codeThemeField = createRefPreferenceField(codeTheme, "default", (v) => api.setCodeTheme(v), true);
  const editorModeField = createRefPreferenceField(
    mode,
    "live",
    (v) => api.setEditorMode(v),
    false,
    (value, source) => {
      options.onModeApplied?.(value, source);
      if (source === "user" && !slashEnabled.value[value]) {
        options.onSlashDisabledForActiveMode?.();
      }
    },
  );
  const outlineField = createRefPreferenceField(outlineVisible, false, (v) => api.setOutlineVisible(v), false);
  const formatToolbarField = createRefPreferenceField(
    formatToolbarVisible,
    false,
    (v) => api.setFormatToolbarVisible(v),
    true,
    (value, source) => {
      if (source === "user" && value) {
        options.onFormatToolbarShown?.();
      }
    },
  );
  const showAllFilesField = createRefPreferenceField(showAllFiles, true, (v) => api.setShowAllFiles(v), true);
  const hideMarkdownExtensionField = createRefPreferenceField(
    hideMarkdownExtension,
    false,
    (v) => api.setHideMarkdownExtension(v),
    true,
  );

  function createSlashModeField(slashMode: SlashMode): PreferenceField<boolean> {
    return createPreferenceField<boolean>({
      initialBaseline: true,
      get: () => slashEnabled.value[slashMode],
      set: (value) => {
        slashEnabled.value = { ...slashEnabled.value, [slashMode]: value };
      },
      persist: (value) => api.setSlashEnabled(slashMode, value),
      rollbackOnError: true,
      onApplied: (value, source) => {
        if (source === "user" && !value && mode.value === slashMode) {
          options.onSlashDisabledForActiveMode?.();
        }
      },
    });
  }

  const slashFields: Record<SlashMode, PreferenceField<boolean>> = {
    live: createSlashModeField("live"),
    immersive: createSlashModeField("immersive"),
    source: createSlashModeField("source"),
  };

  let themeSwitchFrame: number | null = null;

  function applyTheme(dark = isDark.value) {
    const root = document.documentElement;
    const changed = root.classList.contains("dark") !== dark;
    if (changed && typeof requestAnimationFrame === "function") {
      root.setAttribute("data-theme-switching", "");
      if (themeSwitchFrame !== null) {
        cancelAnimationFrame(themeSwitchFrame);
      }
      themeSwitchFrame = requestAnimationFrame(() => {
        themeSwitchFrame = null;
        root.removeAttribute("data-theme-switching");
      });
    }
    root.classList.toggle("dark", dark);
    const favicon = document.querySelector<HTMLLinkElement>("#app-favicon");
    if (favicon !== null) {
      favicon.href = dark ? icons.dark : icons.light;
    }
  }

  const stopThemeWatch = watch(isDark, applyTheme, {
    immediate: true,
    flush: "sync",
  });

  function applyCodeTheme(next = codeTheme.value) {
    const root = document.documentElement;
    if (next === "default") {
      root.removeAttribute("data-code-theme");
    } else {
      root.setAttribute("data-code-theme", next);
    }
  }

  const stopCodeThemeWatch = watch(codeTheme, applyCodeTheme, {
    immediate: true,
    flush: "sync",
  });

  function applyFontPreferences() {
    const root = document.documentElement;
    const fonts: [string, string, string][] = [
      ["--app-font-sans", uiFont.value, UI_FONT_FALLBACK],
      ["--app-font-reading", readingFont.value, READING_FONT_FALLBACK],
      ["--app-font-mono", codeFont.value, CODE_FONT_FALLBACK],
    ];
    for (const [property, name, fallback] of fonts) {
      const stack = customFontStack(name, fallback);
      if (stack === null) {
        root.style.removeProperty(property);
      } else {
        root.style.setProperty(property, stack);
      }
    }
  }

  const writing = useWritingPreferences({
    load: async () => {
      const retry = retrySettingsBaseline();
      if (retry !== null) {
        if (!(await retry)) throw new Error("设置尚未加载");
        return writingPreference.value;
      }
      const loaded = await api.getSettings();
      applySettings(loaded, { startup: false });
      return loaded.writingPreferences;
    },
    save: (value) => api.setWritingPreferences(value),
    canRetry: () => initialSettingsLoadFinished,
    onError: (error) => options.onError("保存写作偏好失败", String(error)),
  });
  const writingPreference = writing.value;

  function applyReadingStyle() {
    const value = writingPreference.value;
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--reading-font-size", `${value.fontSize}px`);
    rootStyle.setProperty("--reading-line-height", String(value.lineHeight));
    rootStyle.setProperty("--reading-measure", `${value.contentWidth}ch`);
    const css = compileReadingCSS(value.customCss);
    if (readingStyle === null) {
      readingStyle = document.createElement("style");
      readingStyle.dataset.nicoleCustomReading = "";
      document.head.append(readingStyle);
    }
    readingStyle.textContent = css.css;
  }

  const stopReadingWatch = watch(writingPreference, applyReadingStyle, {
    deep: true,
  });

  function reportUnavailableBaseline() {
    if ((!fontsGroup.isPending() && !backgroundGroup.isPending()) || baselineFailureReported)
      return;
    baselineFailureReported = true;
    options.onError("保存设置失败", "设置尚未加载");
  }

  function applySettings(
    loaded: AppSettings,
    applyOptions: { startup?: boolean } = {},
  ) {
    writing.hydrate(loaded.writingPreferences);
    themeField.hydrate(normalizeTheme(loaded.theme));
    codeThemeField.hydrate(normalizeCodeTheme(loaded.codeTheme));
    const loadedBackground = normalizeBackgroundSettings(loaded.background);
    if (!backgroundImageChosen) {
      background.value = {
        ...background.value,
        imageFile: loadedBackground.imageFile,
        detectedTheme: loadedBackground.detectedTheme,
      };
    }
    backgroundGroup.hydrate({
      opacity: loadedBackground.opacity,
      fit: loadedBackground.fit,
      position: loadedBackground.position,
    });
    editorModeField.hydrate(
      isEditorMode(loaded.editorMode) ? loaded.editorMode : "live",
    );
    outlineField.hydrate(loaded.outlineVisible === true);
    formatToolbarField.hydrate(loaded.formatToolbarVisible === true);
    showAllFilesField.hydrate(loaded.showAllFiles !== false);
    hideMarkdownExtensionField.hydrate(loaded.hideMarkdownExtension === true);
    fontsGroup.hydrate({
      ui: loaded.uiFont ?? "",
      reading: loaded.readingFont ?? "",
      code: loaded.codeFont ?? "",
    });
    const slash = loaded.slashEnabled;
    slashFields.live.hydrate(slash?.live !== false);
    slashFields.immersive.hydrate(slash?.immersive !== false);
    slashFields.source.hydrate(slash?.source !== false);
    if (!slashEnabled.value[mode.value]) {
      options.onSlashDisabledForActiveMode?.();
    }
    baselineFailureReported = false;
    if (applyOptions.startup !== false) {
      options.onStartupSettings?.(loaded);
    }
    applyFontPreferences();
    if (fontsGroup.isPending()) void fontsGroup.flush();
    if (backgroundGroup.isPending()) void backgroundGroup.flush();
  }

  async function loadSettings() {
    try {
      const legacy = storage.getItem(LEGACY_THEME_STORAGE_KEY);
      if (legacy !== null) {
        try {
          applySettings(await api.migrateLegacyTheme(legacy));
          if (themeField.isChosen()) {
            chooseTheme(theme.value, false);
          }
          storage.removeItem(LEGACY_THEME_STORAGE_KEY);
          return;
        } catch {}
      }
      try {
        applySettings(await api.getSettings());
      } catch {
        reportUnavailableBaseline();
      }
    } finally {
      initialSettingsLoadFinished = true;
    }
  }

  function retrySettingsBaseline(): Promise<boolean> | null {
    if (
      (fontsGroup.isReady() && backgroundGroup.isReady()) ||
      !initialSettingsLoadFinished
    )
      return null;
    if (settingsBaselineRetry !== null) return settingsBaselineRetry;
    if (fontsGroup.isPending() || backgroundGroup.isPending())
      baselineFailureReported = false;
    let task: Promise<boolean> | null = null;
    const started = (async () => {
      try {
        applySettings(await api.getSettings(), { startup: false });
        return true;
      } catch {
        reportUnavailableBaseline();
        return false;
      } finally {
        if (settingsBaselineRetry === task) {
          settingsBaselineRetry = null;
        }
      }
    })();
    task = started;
    settingsBaselineRetry = started;
    return started;
  }

  function handleSystemThemeChange(event: MediaQueryListEvent) {
    systemPrefersDark.value = event.matches;
  }

  function chooseTheme(next: ThemeSetting, reportFailure = true) {
    themeField.set(next, { reportFailure, forceWrite: true });
  }

  function chooseCodeTheme(next: CodeThemeSetting) {
    codeThemeField.set(normalizeCodeTheme(next));
  }

  function toggleTheme() {
    chooseTheme(isDark.value ? "light" : "dark", false);
  }

  const flushBackgroundPreferences = () => backgroundGroup.flush();
  const flushScheduledBackground = () => backgroundGroup.flushScheduled();

  function flushPendingWrites(): Promise<void> {
    void fontsGroup.flushScheduled();
    return backgroundGroup.flushScheduled();
  }

  function updateBackgroundDisplay(
    patch: Partial<{
      opacity: number;
      fit: BackgroundFit;
      position: BackgroundPosition;
    }>,
  ) {
    backgroundGroup.update({
      ...(patch.opacity !== undefined
        ? { opacity: clampBackgroundOpacity(patch.opacity) }
        : {}),
      ...(patch.fit !== undefined ? { fit: patch.fit } : {}),
      ...(patch.position !== undefined ? { position: patch.position } : {}),
    });
  }

  async function pickBackgroundImageAction() {
    if (backgroundBusy.value) return;
    backgroundBusy.value = true;
    try {
      await backgroundGroup.flushScheduled();
      const revisionBeforeCall = backgroundGroup.revision();
      const result = await api.pickBackgroundImage();
      if (result.canceled) return;
      backgroundImageChosen = true;
      const normalized = normalizeBackgroundSettings(result.background);
      const displayChanged = backgroundGroup.revision() !== revisionBeforeCall;
      background.value = {
        imageFile: normalized.imageFile,
        detectedTheme: normalized.detectedTheme,
        opacity:
          displayChanged || backgroundGroup.chosen.opacity
            ? background.value.opacity
            : normalized.opacity,
        fit:
          displayChanged || backgroundGroup.chosen.fit
            ? background.value.fit
            : normalized.fit,
        position:
          displayChanged || backgroundGroup.chosen.position
            ? background.value.position
            : normalized.position,
      };
      backgroundGroup.markReady(
        !displayChanged && !backgroundGroup.isPending()
          ? {
              opacity: normalized.opacity,
              fit: normalized.fit,
              position: normalized.position,
            }
          : undefined,
      );
    } catch (error) {
      options.onError("设置背景图片失败", errorText(error));
    } finally {
      backgroundBusy.value = false;
    }
  }

  async function clearBackgroundImageAction() {
    if (backgroundBusy.value) return;
    backgroundBusy.value = true;
    try {
      await backgroundGroup.flushScheduled();
      const normalized = normalizeBackgroundSettings(
        await api.clearBackgroundImage(),
      );
      backgroundImageChosen = true;
      background.value = {
        ...background.value,
        imageFile: normalized.imageFile,
        detectedTheme: normalized.detectedTheme,
      };
      backgroundGroup.markReady();
    } catch (error) {
      options.onError("清除背景图片失败", errorText(error));
    } finally {
      backgroundBusy.value = false;
    }
  }

  const setMode = (next: EditorMode) => editorModeField.set(next, { forceWrite: true });
  const setOutlineVisiblePreference = (visible: boolean) => outlineField.set(visible, { forceWrite: true });
  const setFormatToolbarVisible = (visible: boolean) => formatToolbarField.set(visible);
  const setShowAllFilesPreference = (value: boolean) => showAllFilesField.set(value);
  const setHideMarkdownExtensionPreference = (value: boolean) => hideMarkdownExtensionField.set(value);
  const setSlashEnabledPreference = (modeToChange: SlashMode, value: boolean) => slashFields[modeToChange].set(value);
  const setFontPreference = (field: FontField, value: string) => fontsGroup.update({ [field]: value });
  const flushFontPreferences = () => { void fontsGroup.flush(); };
  const flushScheduledFonts = () => { void fontsGroup.flushScheduled(); };
  const flushWriting = (): Promise<void> => writing.flush();
  const updateWritingPreference = (patch: Partial<WritingPreferences>) => writing.update(patch);

  function mount() {
    applyReadingStyle();
    if (!mounted) {
      mounted = true;
      systemTheme.addEventListener("change", handleSystemThemeChange);
    }
  }

  function dispose() {
    void writing.flush();
    flushScheduledFonts();
    void flushScheduledBackground();
    stopThemeWatch();
    stopCodeThemeWatch();
    stopReadingWatch();
    document.documentElement.removeAttribute("data-code-theme");
    if (themeSwitchFrame !== null) {
      cancelAnimationFrame(themeSwitchFrame);
      themeSwitchFrame = null;
      document.documentElement.removeAttribute("data-theme-switching");
    }
    readingStyle?.remove();
    readingStyle = null;
    for (const variable of READING_STYLE_VARIABLES) {
      document.documentElement.style.removeProperty(variable);
    }
    if (mounted) {
      mounted = false;
      systemTheme.removeEventListener("change", handleSystemThemeChange);
    }
  }

  return {
    theme,
    codeTheme,
    background,
    backgroundImageUrl,
    backgroundStyle,
    backgroundBusy,
    systemPrefersDark,
    isDark,
    mode,
    outlineVisible,
    formatToolbarVisible,
    showAllFiles,
    hideMarkdownExtension,
    effectiveHideMarkdownExtension,
    uiFont,
    readingFont,
    codeFont,
    slashEnabled,
    writingPreference,
    applyTheme,
    applyCodeTheme,
    applyFontPreferences,
    applyReadingStyle,
    applySettings,
    loadSettings,
    retrySettingsBaseline,
    chooseTheme,
    chooseCodeTheme,
    toggleTheme,
    pickBackgroundImage: pickBackgroundImageAction,
    clearBackgroundImage: clearBackgroundImageAction,
    updateBackgroundDisplay,
    flushBackgroundPreferences,
    flushScheduledBackground,
    flushPendingWrites,
    setMode,
    setOutlineVisiblePreference,
    setFormatToolbarVisible,
    setShowAllFilesPreference,
    setHideMarkdownExtensionPreference,
    setSlashEnabledPreference,
    setFontPreference,
    flushFontPreferences,
    flushScheduledFonts,
    flushWriting,
    updateWritingPreference,
    mount,
    dispose,
  };
}
