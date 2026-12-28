import { computed, ref, watch, type ComputedRef, type Ref } from "vue";

import darkIcon from "../assets/icon-dark.png";
import lightIcon from "../assets/icon-light.png";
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

export interface SettingsStore {
  theme: Ref<ThemeSetting>;
  codeTheme: Ref<CodeThemeSetting>;
  background: Ref<NormalizedBackgroundSettings>;
  backgroundImageUrl: ComputedRef<string | null>;
  backgroundStyle: ComputedRef<Record<string, string> | null>;
  backgroundBusy: Ref<boolean>;
  systemPrefersDark: Ref<boolean>;
  isDark: ComputedRef<boolean>;
  mode: Ref<EditorMode>;
  outlineVisible: Ref<boolean>;
  formatToolbarVisible: Ref<boolean>;
  showAllFiles: Ref<boolean>;
  hideMarkdownExtension: Ref<boolean>;
  effectiveHideMarkdownExtension: ComputedRef<boolean>;
  uiFont: Ref<string>;
  readingFont: Ref<string>;
  codeFont: Ref<string>;
  slashEnabled: Ref<Record<SlashMode, boolean>>;
  writingPreference: Ref<WritingPreferences>;
  applyTheme: (dark?: boolean) => void;
  applyCodeTheme: (next?: CodeThemeSetting) => void;
  applyFontPreferences: () => void;
  applyReadingStyle: () => void;
  applySettings: (loaded: AppSettings, options?: { startup?: boolean }) => void;
  loadSettings: () => Promise<void>;
  retrySettingsBaseline: () => Promise<boolean> | null;
  chooseTheme: (next: ThemeSetting, reportFailure?: boolean) => void;
  chooseCodeTheme: (next: CodeThemeSetting) => void;
  toggleTheme: () => void;
  pickBackgroundImage: () => Promise<void>;
  clearBackgroundImage: () => Promise<void>;
  updateBackgroundDisplay: (
    patch: Partial<{
      opacity: number;
      fit: BackgroundFit;
      position: BackgroundPosition;
    }>,
  ) => void;
  flushBackgroundPreferences: () => Promise<void>;
  flushScheduledBackground: () => Promise<void>;
  flushPendingWrites: () => Promise<void>;
  setMode: (next: EditorMode) => void;
  setOutlineVisiblePreference: (visible: boolean) => void;
  setFormatToolbarVisible: (visible: boolean) => void;
  setShowAllFilesPreference: (value: boolean) => void;
  setHideMarkdownExtensionPreference: (value: boolean) => void;
  setSlashEnabledPreference: (modeToChange: SlashMode, value: boolean) => void;
  setFontPreference: (field: FontField, value: string) => void;
  flushFontPreferences: () => void;
  flushScheduledFonts: () => void;
  flushWriting: () => Promise<void>;
  updateWritingPreference: (patch: Partial<WritingPreferences>) => void;
  mount: () => void;
  dispose: () => void;
}

interface PreferenceField<T> {
  isChosen: () => boolean;
  hydrate: (loadedValue: T) => void;
  set: (
    next: T,
    options?: { reportFailure?: boolean; forceWrite?: boolean },
  ) => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isEditorMode(value: unknown): value is EditorMode {
  return value === "live" || value === "immersive" || value === "source";
}

function normalizeTheme(value: unknown): ThemeSetting {
  return value === "light" || value === "dark" || value === "background"
    ? value
    : "system";
}

export function useSettingsStore(options: SettingsStoreOptions): SettingsStore {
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

  const fontChosen: Record<FontField, boolean> = {
    ui: false,
    reading: false,
    code: false,
  };
  let fontsBaselineReady = false;
  let fontWritePending = false;
  let baselineFailureReported = false;
  let fontWriteTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSavedFonts = { ui: "", reading: "", code: "" };
  let fontRevision = 0;

  let backgroundImageChosen = false;
  const backgroundDisplayChosen = {
    opacity: false,
    fit: false,
    position: false,
  };
  let backgroundBaselineReady = false;
  let backgroundWritePending = false;
  let backgroundWriteTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSavedBackgroundDisplay = {
    opacity: defaultBackgroundSettings().opacity,
    fit: defaultBackgroundSettings().fit,
    position: defaultBackgroundSettings().position,
  };
  let backgroundRevision = 0;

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

  const themeField = createPreferenceField<ThemeSetting>({
    initialBaseline: "system",
    get: () => theme.value,
    set: (value) => {
      theme.value = value;
    },
    persist: (value) => api.setTheme(value),
    rollbackOnError: true,
  });

  const codeThemeField = createPreferenceField<CodeThemeSetting>({
    initialBaseline: "default",
    get: () => codeTheme.value,
    set: (value) => {
      codeTheme.value = value;
    },
    persist: (value) => api.setCodeTheme(value),
    rollbackOnError: true,
  });

  const editorModeField = createPreferenceField<EditorMode>({
    initialBaseline: "live",
    get: () => mode.value,
    set: (value) => {
      mode.value = value;
    },
    persist: (value) => api.setEditorMode(value),
    rollbackOnError: false,
    onApplied: (value, source) => {
      options.onModeApplied?.(value, source);
      if (source === "user" && !slashEnabled.value[value]) {
        options.onSlashDisabledForActiveMode?.();
      }
    },
  });

  const outlineField = createPreferenceField<boolean>({
    initialBaseline: false,
    get: () => outlineVisible.value,
    set: (value) => {
      outlineVisible.value = value;
    },
    persist: (value) => api.setOutlineVisible(value),
    rollbackOnError: false,
  });

  const formatToolbarField = createPreferenceField<boolean>({
    initialBaseline: false,
    get: () => formatToolbarVisible.value,
    set: (value) => {
      formatToolbarVisible.value = value;
    },
    persist: (value) => api.setFormatToolbarVisible(value),
    rollbackOnError: true,
    onApplied: (value, source) => {
      if (source === "user" && value) {
        options.onFormatToolbarShown?.();
      }
    },
  });

  const showAllFilesField = createPreferenceField<boolean>({
    initialBaseline: true,
    get: () => showAllFiles.value,
    set: (value) => {
      showAllFiles.value = value;
    },
    persist: (value) => api.setShowAllFiles(value),
    rollbackOnError: true,
  });

  const hideMarkdownExtensionField = createPreferenceField<boolean>({
    initialBaseline: false,
    get: () => hideMarkdownExtension.value,
    set: (value) => {
      hideMarkdownExtension.value = value;
    },
    persist: (value) => api.setHideMarkdownExtension(value),
    rollbackOnError: true,
  });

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
    if ((!fontWritePending && !backgroundWritePending) || baselineFailureReported)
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
    background.value = {
      imageFile: backgroundImageChosen
        ? background.value.imageFile
        : loadedBackground.imageFile,
      detectedTheme: backgroundImageChosen
        ? background.value.detectedTheme
        : loadedBackground.detectedTheme,
      opacity: backgroundDisplayChosen.opacity
        ? background.value.opacity
        : loadedBackground.opacity,
      fit: backgroundDisplayChosen.fit
        ? background.value.fit
        : loadedBackground.fit,
      position: backgroundDisplayChosen.position
        ? background.value.position
        : loadedBackground.position,
    };
    if (!backgroundBaselineReady) {
      lastSavedBackgroundDisplay = {
        opacity: loadedBackground.opacity,
        fit: loadedBackground.fit,
        position: loadedBackground.position,
      };
      backgroundBaselineReady = true;
    }
    editorModeField.hydrate(
      isEditorMode(loaded.editorMode) ? loaded.editorMode : "live",
    );
    outlineField.hydrate(loaded.outlineVisible === true);
    formatToolbarField.hydrate(loaded.formatToolbarVisible === true);
    showAllFilesField.hydrate(loaded.showAllFiles !== false);
    hideMarkdownExtensionField.hydrate(loaded.hideMarkdownExtension === true);
    if (!fontChosen.ui) uiFont.value = loaded.uiFont ?? "";
    if (!fontChosen.reading) readingFont.value = loaded.readingFont ?? "";
    if (!fontChosen.code) codeFont.value = loaded.codeFont ?? "";
    const slash = loaded.slashEnabled;
    slashFields.live.hydrate(slash?.live !== false);
    slashFields.immersive.hydrate(slash?.immersive !== false);
    slashFields.source.hydrate(slash?.source !== false);
    if (!slashEnabled.value[mode.value]) {
      options.onSlashDisabledForActiveMode?.();
    }
    if (!fontsBaselineReady) {
      lastSavedFonts = {
        ui: loaded.uiFont ?? "",
        reading: loaded.readingFont ?? "",
        code: loaded.codeFont ?? "",
      };
      fontsBaselineReady = true;
    }
    baselineFailureReported = false;
    if (applyOptions.startup !== false) {
      options.onStartupSettings?.(loaded);
    }
    applyFontPreferences();
    if (fontWritePending) flushFontPreferences();
    if (backgroundWritePending) void flushBackgroundPreferences();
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
      (fontsBaselineReady && backgroundBaselineReady) ||
      !initialSettingsLoadFinished
    )
      return null;
    if (settingsBaselineRetry !== null) return settingsBaselineRetry;
    if (fontWritePending || backgroundWritePending)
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

  function flushBackgroundPreferences(): Promise<void> {
    if (backgroundWriteTimer !== null) {
      clearTimeout(backgroundWriteTimer);
      backgroundWriteTimer = null;
    }
    backgroundWritePending = true;
    if (!backgroundBaselineReady) {
      return settingsWriteQueue.catch(() => {});
    }
    backgroundWritePending = false;
    const revision = backgroundRevision;
    const snapshot = {
      opacity: background.value.opacity,
      fit: background.value.fit,
      position: background.value.position,
    };
    enqueueSettingsWrite(
      () => api.setBackground(snapshot.opacity, snapshot.fit, snapshot.position),
      {
        onSuccess: () => {
          lastSavedBackgroundDisplay = snapshot;
        },
        onError: (error) => {
          if (revision !== backgroundRevision) {
            return;
          }
          background.value = {
            ...background.value,
            opacity: lastSavedBackgroundDisplay.opacity,
            fit: lastSavedBackgroundDisplay.fit,
            position: lastSavedBackgroundDisplay.position,
          };
          reportSettingsFailure(error);
        },
      },
    );
    return settingsWriteQueue.catch(() => {});
  }

  function flushScheduledBackground(): Promise<void> {
    if (backgroundWriteTimer !== null) {
      return flushBackgroundPreferences();
    }
    return settingsWriteQueue.catch(() => {});
  }

  function flushPendingWrites(): Promise<void> {
    flushScheduledFonts();
    if (backgroundWriteTimer !== null) {
      return flushBackgroundPreferences();
    }
    return settingsWriteQueue.catch(() => {});
  }

  function updateBackgroundDisplay(
    patch: Partial<{
      opacity: number;
      fit: BackgroundFit;
      position: BackgroundPosition;
    }>,
  ) {
    if (patch.opacity !== undefined) backgroundDisplayChosen.opacity = true;
    if (patch.fit !== undefined) backgroundDisplayChosen.fit = true;
    if (patch.position !== undefined) backgroundDisplayChosen.position = true;
    const next: NormalizedBackgroundSettings = {
      ...background.value,
      opacity:
        patch.opacity !== undefined
          ? clampBackgroundOpacity(patch.opacity)
          : background.value.opacity,
      fit: patch.fit ?? background.value.fit,
      position: patch.position ?? background.value.position,
    };
    background.value = next;
    backgroundRevision += 1;
    backgroundWritePending = true;
    void retrySettingsBaseline();
    if (backgroundWriteTimer !== null) {
      clearTimeout(backgroundWriteTimer);
    }
    backgroundWriteTimer = setTimeout(() => {
      backgroundWriteTimer = null;
      void flushBackgroundPreferences();
    }, BACKGROUND_WRITE_DEBOUNCE_MS);
  }

  async function pickBackgroundImageAction() {
    if (backgroundBusy.value) {
      return;
    }
    backgroundBusy.value = true;
    try {
      await flushScheduledBackground();
      const revisionBeforeCall = backgroundRevision;
      const result = await api.pickBackgroundImage();
      if (result.canceled) {
        return;
      }
      backgroundImageChosen = true;
      const normalized = normalizeBackgroundSettings(result.background);
      const displayChangedDuringPick = backgroundRevision !== revisionBeforeCall;
      background.value = {
        imageFile: normalized.imageFile,
        detectedTheme: normalized.detectedTheme,
        opacity:
          displayChangedDuringPick || backgroundDisplayChosen.opacity
            ? background.value.opacity
            : normalized.opacity,
        fit:
          displayChangedDuringPick || backgroundDisplayChosen.fit
            ? background.value.fit
            : normalized.fit,
        position:
          displayChangedDuringPick || backgroundDisplayChosen.position
            ? background.value.position
            : normalized.position,
      };
      if (!displayChangedDuringPick && !backgroundWritePending) {
        lastSavedBackgroundDisplay = {
          opacity: normalized.opacity,
          fit: normalized.fit,
          position: normalized.position,
        };
      }
      backgroundBaselineReady = true;
      if (backgroundWritePending) {
        void flushBackgroundPreferences();
      }
    } catch (error) {
      options.onError("设置背景图片失败", errorText(error));
    } finally {
      backgroundBusy.value = false;
    }
  }

  async function clearBackgroundImageAction() {
    if (backgroundBusy.value) {
      return;
    }
    backgroundBusy.value = true;
    try {
      await flushScheduledBackground();
      const result = await api.clearBackgroundImage();
      backgroundImageChosen = true;
      const normalized = normalizeBackgroundSettings(result);
      background.value = {
        ...background.value,
        imageFile: normalized.imageFile,
        detectedTheme: normalized.detectedTheme,
      };
      backgroundBaselineReady = true;
      if (backgroundWritePending) {
        void flushBackgroundPreferences();
      }
    } catch (error) {
      options.onError("清除背景图片失败", errorText(error));
    } finally {
      backgroundBusy.value = false;
    }
  }

  function setMode(next: EditorMode) {
    editorModeField.set(next, { forceWrite: true });
  }

  function setOutlineVisiblePreference(visible: boolean) {
    outlineField.set(visible, { forceWrite: true });
  }

  function setFormatToolbarVisible(visible: boolean) {
    formatToolbarField.set(visible);
  }

  function setShowAllFilesPreference(value: boolean) {
    showAllFilesField.set(value);
  }

  function setHideMarkdownExtensionPreference(value: boolean) {
    hideMarkdownExtensionField.set(value);
  }

  function setSlashEnabledPreference(modeToChange: SlashMode, value: boolean) {
    slashFields[modeToChange].set(value);
  }

  function setFontPreference(field: FontField, value: string) {
    fontChosen[field] = true;
    fontRevision += 1;
    fontWritePending = true;
    if (field === "ui") uiFont.value = value;
    else if (field === "reading") readingFont.value = value;
    else codeFont.value = value;
    applyFontPreferences();
    void retrySettingsBaseline();
    if (fontWriteTimer !== null) {
      clearTimeout(fontWriteTimer);
    }
    fontWriteTimer = setTimeout(() => {
      fontWriteTimer = null;
      flushFontPreferences();
    }, FONT_WRITE_DEBOUNCE_MS);
  }

  function flushFontPreferences() {
    if (fontWriteTimer !== null) {
      clearTimeout(fontWriteTimer);
      fontWriteTimer = null;
    }
    fontWritePending = true;
    if (!fontsBaselineReady) {
      return;
    }
    fontWritePending = false;
    const revision = fontRevision;
    const snapshot = {
      ui: uiFont.value,
      reading: readingFont.value,
      code: codeFont.value,
    };
    enqueueSettingsWrite(
      () => api.setFonts(snapshot.ui, snapshot.reading, snapshot.code),
      {
        onSuccess: () => {
          lastSavedFonts = snapshot;
        },
        onError: (error) => {
          if (revision !== fontRevision) {
            return;
          }
          uiFont.value = lastSavedFonts.ui;
          readingFont.value = lastSavedFonts.reading;
          codeFont.value = lastSavedFonts.code;
          applyFontPreferences();
          reportSettingsFailure(error);
        },
      },
    );
  }

  function flushScheduledFonts() {
    if (fontWriteTimer !== null) {
      flushFontPreferences();
    }
  }

  function flushWriting(): Promise<void> {
    return writing.flush();
  }

  function updateWritingPreference(patch: Partial<WritingPreferences>) {
    writing.update(patch);
  }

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
