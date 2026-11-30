import { computed, ref, watch, type ComputedRef, type Ref } from "vue";

import darkIcon from "../assets/icon-dark.png";
import lightIcon from "../assets/icon-light.png";
import type { EditorMode } from "../editor";
import {
  getSettings,
  migrateLegacyTheme,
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
  type ThemeSetting,
} from "../services/backend";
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
  /** Called with full AppSettings during startup hydration for workspace/layout fields. */
  onStartupSettings?: (loaded: AppSettings) => void;
  /** Called when editorMode changes via hydration or user choice. */
  onModeApplied?: (mode: EditorMode, source: "hydrate" | "user") => void;
  /** Called when slash menu becomes disabled for the active editor mode. */
  onSlashDisabledForActiveMode?: () => void;
  /** Called when the fixed format toolbar is toggled visible by the user. */
  onFormatToolbarShown?: () => void;
  /** Reports persistence failures to the UI. */
  onError: (message: string, detail: string) => void;
  /** Optional matchMedia override for testing system theme changes. */
  matchMedia?: (query: string) => MediaQueryList;
  /** Optional storage override for legacy theme migration. */
  storage?: Pick<Storage, "getItem" | "removeItem">;
  /** Optional favicon hrefs override. */
  icons?: { dark: string; light: string };
}

export interface SettingsStore {
  theme: Ref<ThemeSetting>;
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
  applyFontPreferences: () => void;
  applyReadingStyle: () => void;
  applySettings: (loaded: AppSettings, options?: { startup?: boolean }) => void;
  loadSettings: () => Promise<void>;
  retrySettingsBaseline: () => Promise<boolean> | null;
  chooseTheme: (next: ThemeSetting, reportFailure?: boolean) => void;
  toggleTheme: () => void;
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
  return value === "light" || value === "dark" ? value : "system";
}

/**
 * Manages global application preferences: hydration, pre-hydration choice
 * preservation, serialized write queue, baseline-aware rollback on write
 * failure, theme/font/custom-reading DOM synchronization, and writing
 * preferences.
 */
export function useSettingsStore(options: SettingsStoreOptions): SettingsStore {
  const api: SettingsBackend = {
    getSettings,
    migrateLegacyTheme,
    setTheme,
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
  const systemPrefersDark = ref(systemTheme.matches);
  const isDark = computed(() =>
    theme.value === "system" ? systemPrefersDark.value : theme.value === "dark",
  );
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

  // Font preferences share a single SetFonts IPC call with debounced writes
  // and wait for a real stored baseline before writing so unedited fields are
  // never overwritten with startup defaults.
  const fontChosen: Record<FontField, boolean> = {
    ui: false,
    reading: false,
    code: false,
  };
  let fontsBaselineReady = false;
  let fontWritePending = false;
  let fontBaselineFailureReported = false;
  let fontWriteTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSavedFonts = { ui: "", reading: "", code: "" };
  let fontRevision = 0;

  let readingStyle: HTMLStyleElement | null = null;
  let mounted = false;

  /**
   * Serializes every preference write from the settings page and the format
   * toolbar command. A failed write is reported once; the control returns to
   * the last saved value unless the user already made a newer choice.
   */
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

  /**
   * Unified state/hydration/baseline/rollback controller for scalar settings.
   * A preference has a saved baseline once the initial read or a successful
   * write supplies one; a failed write before that keeps the user's preview
   * and finishes the rollback when hydration supplies the stored baseline.
   */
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
          void config.persist(next).catch(() => {
            // Keep this session's choice if the write fails.
          });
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

  function applyTheme(dark = isDark.value) {
    document.documentElement.classList.toggle("dark", dark);
    const favicon = document.querySelector<HTMLLinkElement>("#app-favicon");
    if (favicon !== null) {
      favicon.href = dark ? icons.dark : icons.light;
    }
  }

  const stopThemeWatch = watch(isDark, applyTheme, {
    immediate: true,
    flush: "sync",
  });

  /**
   * Font preferences only update inherited CSS variables. The editor theme
   * already reads them, so a change never rebuilds the view or touches its
   * selection and undo history.
   */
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

  function reportUnavailableFontBaseline() {
    if (!fontWritePending || fontBaselineFailureReported) return;
    fontBaselineFailureReported = true;
    options.onError("保存设置失败", "设置尚未加载");
  }

  function applySettings(
    loaded: AppSettings,
    applyOptions: { startup?: boolean } = {},
  ) {
    writing.hydrate(loaded.writingPreferences);
    themeField.hydrate(normalizeTheme(loaded.theme));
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
    fontBaselineFailureReported = false;
    if (applyOptions.startup !== false) {
      options.onStartupSettings?.(loaded);
    }
    applyFontPreferences();
    if (fontWritePending) flushFontPreferences();
  }

  async function loadSettings() {
    try {
      const legacy = storage.getItem(LEGACY_THEME_STORAGE_KEY);
      if (legacy !== null) {
        try {
          applySettings(await api.migrateLegacyTheme(legacy));
          if (themeField.isChosen()) {
            // Migration may have applied the legacy native appearance after the
            // user already chose another theme in this session.
            chooseTheme(theme.value, false);
          }
          storage.removeItem(LEGACY_THEME_STORAGE_KEY);
          return;
        } catch {
          // Keep the legacy value for the next launch.
        }
      }
      try {
        applySettings(await api.getSettings());
      } catch {
        reportUnavailableFontBaseline();
      }
    } finally {
      initialSettingsLoadFinished = true;
    }
  }

  /**
   * A failed startup read leaves the font baseline unknown. A later explicit
   * Settings open or font edit gets one bounded retry; repeated user intent while
   * it is in flight shares that promise, and no workspace startup runs again.
   */
  function retrySettingsBaseline(): Promise<boolean> | null {
    if (fontsBaselineReady || !initialSettingsLoadFinished) return null;
    if (settingsBaselineRetry !== null) return settingsBaselineRetry;
    if (fontWritePending) fontBaselineFailureReported = false;
    let task: Promise<boolean> | null = null;
    const started = (async () => {
      try {
        applySettings(await api.getSettings(), { startup: false });
        return true;
      } catch {
        reportUnavailableFontBaseline();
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

  function toggleTheme() {
    chooseTheme(isDark.value ? "light" : "dark", false);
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

  /**
   * Applies font text immediately for preview and writes the last snapshot
   * after a short pause. Continuous typing therefore produces one write.
   */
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
    stopThemeWatch();
    stopReadingWatch();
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
    applyFontPreferences,
    applyReadingStyle,
    applySettings,
    loadSettings,
    retrySettingsBaseline,
    chooseTheme,
    toggleTheme,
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
