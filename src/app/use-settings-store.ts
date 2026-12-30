import { computed, ref, watch, type Ref } from "vue";
import darkIcon from "../assets/icon-dark.png";
import lightIcon from "../assets/icon-light.png";
import type { EditorMode } from "../editor";
import * as backendSvc from "../services/backend";
import type {
  AppSettings, BackgroundPickResult, BackgroundSettings, CodeThemeSetting, ThemeSetting,
} from "../services/backend";
import {
  backgroundImageUrl as resolveBackgroundImageUrl, backgroundLayerStyle, clampBackgroundOpacity,
  defaultBackgroundSettings, normalizeBackgroundSettings,
  type BackgroundFit, type BackgroundPosition, type NormalizedBackgroundSettings,
} from "./background";
import { normalizeCodeTheme } from "./code-themes";
import { errorText } from "./format";
import {
  CODE_FONT_FALLBACK, customFontStack, READING_FONT_FALLBACK, UI_FONT_FALLBACK,
  type FontField, type SlashMode,
} from "./settings-display";
import {
  compileReadingCSS, defaultWritingPreferences, normalizeWritingPreferences, type WritingPreferences,
} from "./writing-preferences";

const WRITING_KEYS: readonly (keyof WritingPreferences)[] = [
  "focusMode", "typewriterMode", "cjkTypography", "fontSize",
  "lineHeight", "contentWidth", "keybindings", "customCss",
];
const SLASH_MODES: readonly SlashMode[] = ["live", "immersive", "source"];
const LEGACY_THEME_KEY = "nicole-theme";

export interface SettingsBackend {
  getSettings: () => Promise<AppSettings>;
  migrateLegacyTheme: (legacy: string) => Promise<AppSettings>;
  setTheme: (theme: ThemeSetting) => Promise<void>;
  setCodeTheme: (theme: CodeThemeSetting) => Promise<void>;
  pickBackgroundImage: () => Promise<BackgroundPickResult>;
  clearBackgroundImage: () => Promise<BackgroundSettings>;
  setBackground: (opacity: number, fit: string, position: string) => Promise<void>;
  setEditorMode: (mode: EditorMode) => Promise<void>;
  setOutlineVisible: (visible: boolean) => Promise<void>;
  setFormatToolbarVisible: (visible: boolean) => Promise<void>;
  setFonts: (uiFont: string, readingFont: string, codeFont: string) => Promise<void>;
  setShowAllFiles: (visible: boolean) => Promise<void>;
  setHideMarkdownExtension: (hidden: boolean) => Promise<void>;
  setSlashEnabled: (mode: SlashMode, enabled: boolean) => Promise<void>;
  setWritingPreferences: (value: WritingPreferences) => Promise<void>;
}
export type SettingsStore = ReturnType<typeof useSettingsStore>;

interface PreferenceField<T> {
  isChosen: () => boolean;
  hydrate: (loadedValue: T) => void;
  set: (next: T, options?: { reportFailure?: boolean; forceWrite?: boolean }) => void;
}

export function useSettingsStore(options: {
  backend?: Partial<SettingsBackend>;
  onStartupSettings?: (loaded: AppSettings) => void;
  onModeApplied?: (mode: EditorMode, source: "hydrate" | "user") => void;
  onSlashDisabledForActiveMode?: () => void;
  onFormatToolbarShown?: () => void;
  onError: (message: string, detail: string) => void;
  matchMedia?: (query: string) => MediaQueryList;
  storage?: Pick<Storage, "getItem" | "removeItem">;
  icons?: { dark: string; light: string };
}) {
  const api: SettingsBackend = { ...backendSvc, ...options.backend };
  const icons = options.icons ?? { dark: darkIcon, light: lightIcon };
  const storage = options.storage ?? localStorage;
  const systemTheme = (options.matchMedia ?? window.matchMedia.bind(window))("(prefers-color-scheme: dark)");

  const theme = ref<ThemeSetting>("system"), codeTheme = ref<CodeThemeSetting>("default");
  const background = ref<NormalizedBackgroundSettings>(defaultBackgroundSettings());
  const backgroundImageUrl = computed(() => resolveBackgroundImageUrl(background.value.imageFile));
  const backgroundStyle = computed(() => backgroundLayerStyle(background.value));
  const backgroundBusy = ref(false), systemPrefersDark = ref(systemTheme.matches);
  const isDark = computed(() => {
    if (theme.value === "dark" || theme.value === "light") return theme.value === "dark";
    const { imageFile, detectedTheme } = background.value;
    return theme.value === "background" && imageFile && (detectedTheme === "light" || detectedTheme === "dark")
      ? detectedTheme === "dark" : systemPrefersDark.value;
  });
  const mode = ref<EditorMode>("live"), outlineVisible = ref(false), formatToolbarVisible = ref(false);
  const showAllFiles = ref(true), hideMarkdownExtension = ref(false);
  const effectiveHideMarkdownExtension = computed(() => !showAllFiles.value && hideMarkdownExtension.value);
  const uiFont = ref(""), readingFont = ref(""), codeFont = ref("");
  const slashEnabled = ref<Record<SlashMode, boolean>>({ live: true, immersive: true, source: true });
  const writingPreference = ref<WritingPreferences>(defaultWritingPreferences());

  let writeQueue: Promise<void> = Promise.resolve();
  let loadFinished = false, baselineRetry: Promise<boolean> | null = null;
  let baselineFailureReported = false, backgroundImageChosen = false, mounted = false;
  let readingStyle: HTMLStyleElement | null = null, themeSwitchFrame: number | null = null;
  let lastCustomCss: string | null = null, lastCssOutput = "";

  const reportFailure = (error: unknown, title = "保存设置失败") => options.onError(title, errorText(error));
  const enqueueWrite = (persist: () => Promise<unknown>, onSuccess: (() => void) | undefined, onError: (e: unknown) => void) => {
    writeQueue = writeQueue.then(async () => {
      try { await persist(); onSuccess?.(); } catch (error) { onError(error); }
    });
  };

  function createDebouncedGroup<T extends object>(cfg: {
    keys: readonly (keyof T)[]; debounceMs: number; read: () => T; write: (next: T) => void;
    persist: (snapshot: T) => Promise<unknown>; onAfterWrite?: () => void; errorTitle?: string; initialSaved: T;
  }) {
    const chosen = Object.fromEntries(cfg.keys.map((k) => [k, false])) as Record<keyof T, boolean>;
    let ready = false, pending = false, rev = 0, timer: ReturnType<typeof setTimeout> | null = null;
    let lastSaved: T = { ...cfg.initialSaved };
    function flush(): Promise<void> {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      if (!pending) return writeQueue;
      if (!ready) { void retrySettingsBaseline(); return writeQueue; }
      pending = false;
      const expectedRev = rev, snapshot = cfg.read();
      enqueueWrite(
        () => cfg.persist(snapshot),
        () => { lastSaved = snapshot; },
        (error) => {
          if (expectedRev !== rev) return;
          cfg.write({ ...lastSaved }); cfg.onAfterWrite?.(); reportFailure(error, cfg.errorTitle);
        },
      );
      return writeQueue;
    }
    return {
      chosen, isReady: () => ready, isPending: () => pending, revision: () => rev, flush,
      hydrate(loaded: T) {
        const merged = { ...cfg.read() };
        for (const key of cfg.keys) if (!chosen[key]) merged[key] = loaded[key];
        cfg.write(merged);
        if (!ready) { lastSaved = { ...loaded }; ready = true; }
      },
      markReady(saved?: T) { if (saved) lastSaved = { ...saved }; ready = true; if (pending) void flush(); },
      update(patch: Partial<T>) {
        const next = { ...cfg.read() };
        for (const key of cfg.keys) if (patch[key] !== undefined) { chosen[key] = true; next[key] = patch[key] as T[keyof T]; }
        cfg.write(next); cfg.onAfterWrite?.();
        rev += 1; pending = true;
        void retrySettingsBaseline();
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => { timer = null; void flush(); }, cfg.debounceMs);
      },
    };
  }

  const writingGroup = createDebouncedGroup<WritingPreferences>({
    keys: WRITING_KEYS, debounceMs: 350, errorTitle: "保存写作偏好失败", initialSaved: defaultWritingPreferences(),
    read: () => normalizeWritingPreferences(writingPreference.value),
    write: (next) => { writingPreference.value = normalizeWritingPreferences(next); },
    persist: (s) => api.setWritingPreferences(s),
  });
  const fontsGroup = createDebouncedGroup<{ ui: string; reading: string; code: string }>({
    keys: ["ui", "reading", "code"], debounceMs: 350, initialSaved: { ui: "", reading: "", code: "" },
    read: () => ({ ui: uiFont.value, reading: readingFont.value, code: codeFont.value }),
    write: (next) => { uiFont.value = next.ui; readingFont.value = next.reading; codeFont.value = next.code; },
    persist: (s) => api.setFonts(s.ui, s.reading, s.code), onAfterWrite: () => applyFontPreferences(),
  });
  const bgDef = defaultBackgroundSettings();
  const backgroundGroup = createDebouncedGroup<{ opacity: number; fit: BackgroundFit; position: BackgroundPosition }>({
    keys: ["opacity", "fit", "position"], debounceMs: 180,
    read: () => ({ opacity: background.value.opacity, fit: background.value.fit, position: background.value.position }),
    write: (next) => { background.value = { ...background.value, ...next }; },
    persist: (s) => api.setBackground(s.opacity, s.fit, s.position),
    initialSaved: { opacity: bgDef.opacity, fit: bgDef.fit, position: bgDef.position },
  });
  const groups = [writingGroup, fontsGroup, backgroundGroup] as const;

  function createPreferenceField<T>(cfg: {
    initialBaseline: T; get: () => T; set: (value: T) => void;
    persist: (value: T) => Promise<unknown>; rollbackOnError: boolean;
    onApplied?: (value: T, source: "hydrate" | "user") => void;
  }): PreferenceField<T> {
    let chosen = false, hasBaseline = false, revision = 0, baseline: T = cfg.initialBaseline;
    let pendingRestore: { revision: number; restore: () => void } | null = null;
    return {
      isChosen: () => chosen,
      hydrate(loadedValue: T) {
        if (!chosen) { cfg.set(loadedValue); cfg.onApplied?.(loadedValue, "hydrate"); }
        if (!hasBaseline) { baseline = loadedValue; hasBaseline = true; }
        const pending = pendingRestore;
        pendingRestore = null;
        if (pending?.revision === revision) pending.restore();
      },
      set(next: T, opts: { reportFailure?: boolean; forceWrite?: boolean } = {}) {
        chosen = true;
        if (!opts.forceWrite && cfg.get() === next) return;
        cfg.set(next); cfg.onApplied?.(next, "user");
        const shouldReport = opts.reportFailure ?? true;
        if (cfg.rollbackOnError) pendingRestore = null;
        const currentRev = cfg.rollbackOnError ? ++revision : revision;
        enqueueWrite(
          () => cfg.persist(next),
          cfg.rollbackOnError ? () => { baseline = next; hasBaseline = true; } : undefined,
          (error) => {
            if (!shouldReport) return;
            if (cfg.rollbackOnError) {
              const restore = () => { if (revision === currentRev && cfg.get() === next) cfg.set(baseline); };
              if (hasBaseline) restore(); else pendingRestore = { revision: currentRev, restore };
            }
            reportFailure(error);
          },
        );
      },
    };
  }

  const refField = <T>(
    target: Ref<T>, initialBaseline: T, persist: (v: T) => Promise<unknown>,
    rollbackOnError: boolean, onApplied?: (v: T, src: "hydrate" | "user") => void,
  ) => createPreferenceField<T>({
    initialBaseline, get: () => target.value, set: (v) => { target.value = v; }, persist, rollbackOnError, onApplied,
  });

  const themeField = refField(theme, "system", (v) => api.setTheme(v), true);
  const codeThemeField = refField(codeTheme, "default", (v) => api.setCodeTheme(v), true);
  const editorModeField = refField(mode, "live", (v) => api.setEditorMode(v), false, (v, src) => {
    options.onModeApplied?.(v, src);
    if (src === "user" && !slashEnabled.value[v]) options.onSlashDisabledForActiveMode?.();
  });
  const outlineField = refField(outlineVisible, false, (v) => api.setOutlineVisible(v), false);
  const formatToolbarField = refField(formatToolbarVisible, false, (v) => api.setFormatToolbarVisible(v), true, (v, src) => {
    if (src === "user" && v) options.onFormatToolbarShown?.();
  });
  const showAllFilesField = refField(showAllFiles, true, (v) => api.setShowAllFiles(v), true);
  const hideMarkdownExtensionField = refField(hideMarkdownExtension, false, (v) => api.setHideMarkdownExtension(v), true);
  const slashFields = Object.fromEntries(SLASH_MODES.map((m) => [m, createPreferenceField<boolean>({
    initialBaseline: true, get: () => slashEnabled.value[m],
    set: (v) => { slashEnabled.value = { ...slashEnabled.value, [m]: v }; },
    persist: (v) => api.setSlashEnabled(m, v), rollbackOnError: true,
    onApplied: (v, src) => { if (src === "user" && !v && mode.value === m) options.onSlashDisabledForActiveMode?.(); },
  })])) as Record<SlashMode, PreferenceField<boolean>>;

  const stopThemeWatch = watch(isDark, (dark) => {
    const root = document.documentElement;
    if (root.classList.contains("dark") !== dark && typeof requestAnimationFrame === "function") {
      root.setAttribute("data-theme-switching", "");
      if (themeSwitchFrame !== null) cancelAnimationFrame(themeSwitchFrame);
      themeSwitchFrame = requestAnimationFrame(() => { themeSwitchFrame = null; root.removeAttribute("data-theme-switching"); });
    }
    root.classList.toggle("dark", dark);
    const favicon = document.querySelector<HTMLLinkElement>("#app-favicon");
    if (favicon !== null) favicon.href = dark ? icons.dark : icons.light;
  }, { immediate: true, flush: "sync" });

  const stopCodeThemeWatch = watch(codeTheme, (next) => {
    if (next === "default") document.documentElement.removeAttribute("data-code-theme");
    else document.documentElement.setAttribute("data-code-theme", next);
  }, { immediate: true, flush: "sync" });

  function applyFontPreferences() {
    const style = document.documentElement.style;
    for (const [prop, name, fb] of [
      ["--app-font-sans", uiFont.value, UI_FONT_FALLBACK],
      ["--app-font-reading", readingFont.value, READING_FONT_FALLBACK],
      ["--app-font-mono", codeFont.value, CODE_FONT_FALLBACK],
    ] as const) {
      const stack = customFontStack(name, fb);
      if (stack === null) style.removeProperty(prop); else style.setProperty(prop, stack);
    }
  }

  function applyReadingStyle() {
    const v = writingPreference.value, rootStyle = document.documentElement.style;
    rootStyle.setProperty("--reading-font-size", `${v.fontSize}px`);
    rootStyle.setProperty("--reading-line-height", String(v.lineHeight));
    rootStyle.setProperty("--reading-measure", `${v.contentWidth}ch`);
    if (v.customCss !== lastCustomCss) { lastCustomCss = v.customCss; lastCssOutput = compileReadingCSS(v.customCss).css; }
    if (readingStyle === null) {
      readingStyle = document.createElement("style");
      readingStyle.dataset.nicoleCustomReading = "";
      document.head.append(readingStyle);
    }
    if (readingStyle.textContent !== lastCssOutput) readingStyle.textContent = lastCssOutput;
  }

  const stopReadingWatch = watch(
    () => [writingPreference.value.fontSize, writingPreference.value.lineHeight, writingPreference.value.contentWidth, writingPreference.value.customCss] as const,
    applyReadingStyle,
  );

  const reportUnavailableBaseline = () => {
    if (groups.some((g) => g.isPending()) && !baselineFailureReported) {
      baselineFailureReported = true;
      options.onError("保存设置失败", "设置尚未加载");
    }
  };

  function applySettings(loaded: AppSettings, startup = true) {
    writingGroup.hydrate(normalizeWritingPreferences(loaded.writingPreferences));
    const t = loaded.theme;
    themeField.hydrate(t === "light" || t === "dark" || t === "background" ? t : "system");
    codeThemeField.hydrate(normalizeCodeTheme(loaded.codeTheme));
    const bg = normalizeBackgroundSettings(loaded.background);
    if (!backgroundImageChosen) background.value = { ...background.value, imageFile: bg.imageFile, detectedTheme: bg.detectedTheme };
    backgroundGroup.hydrate({ opacity: bg.opacity, fit: bg.fit, position: bg.position });
    const em = loaded.editorMode;
    editorModeField.hydrate(em === "live" || em === "immersive" || em === "source" ? em : "live");
    outlineField.hydrate(loaded.outlineVisible === true);
    formatToolbarField.hydrate(loaded.formatToolbarVisible === true);
    showAllFilesField.hydrate(loaded.showAllFiles !== false);
    hideMarkdownExtensionField.hydrate(loaded.hideMarkdownExtension === true);
    fontsGroup.hydrate({ ui: loaded.uiFont ?? "", reading: loaded.readingFont ?? "", code: loaded.codeFont ?? "" });
    for (const m of SLASH_MODES) slashFields[m].hydrate(loaded.slashEnabled?.[m] !== false);
    if (!slashEnabled.value[mode.value]) options.onSlashDisabledForActiveMode?.();
    baselineFailureReported = false;
    if (startup) options.onStartupSettings?.(loaded);
    applyFontPreferences();
    for (const g of groups) if (g.isPending()) void g.flush();
  }

  async function loadSettings() {
    try {
      const legacy = storage.getItem(LEGACY_THEME_KEY);
      if (legacy !== null) {
        try {
          applySettings(await api.migrateLegacyTheme(legacy));
          if (themeField.isChosen()) chooseTheme(theme.value, false);
          storage.removeItem(LEGACY_THEME_KEY);
          return;
        } catch {}
      }
      try { applySettings(await api.getSettings()); } catch { reportUnavailableBaseline(); }
    } finally { loadFinished = true; }
  }

  function retrySettingsBaseline(): Promise<boolean> | null {
    if (groups.every((g) => g.isReady()) || !loadFinished) return null;
    if (baselineRetry !== null) return baselineRetry;
    if (groups.some((g) => g.isPending())) baselineFailureReported = false;
    let task: Promise<boolean> | null = null;
    const started = (async () => {
      try { applySettings(await api.getSettings(), false); return true; }
      catch { reportUnavailableBaseline(); return false; }
      finally { if (baselineRetry === task) baselineRetry = null; }
    })();
    return (baselineRetry = task = started);
  }

  const handleSystemThemeChange = (e: MediaQueryListEvent) => { systemPrefersDark.value = e.matches; };
  const chooseTheme = (next: ThemeSetting, report = true) => themeField.set(next, { reportFailure: report, forceWrite: true });
  const chooseCodeTheme = (next: CodeThemeSetting) => codeThemeField.set(normalizeCodeTheme(next));
  const toggleTheme = () => chooseTheme(isDark.value ? "light" : "dark", false);
  const flushPendingWrites = (): Promise<void> => { for (const g of groups) void g.flush(); return writeQueue; };
  const updateBackgroundDisplay = (patch: Partial<{ opacity: number; fit: BackgroundFit; position: BackgroundPosition }>) =>
    backgroundGroup.update({ ...patch, ...(patch.opacity !== undefined ? { opacity: clampBackgroundOpacity(patch.opacity) } : {}) });

  async function withBackgroundBusy(errorTitle: string, run: () => Promise<void>) {
    if (backgroundBusy.value) return;
    backgroundBusy.value = true;
    try { await backgroundGroup.flush(); await run(); }
    catch (error) { reportFailure(error, errorTitle); }
    finally { backgroundBusy.value = false; }
  }

  const pickBackgroundImage = () => withBackgroundBusy("设置背景图片失败", async () => {
    const revBefore = backgroundGroup.revision(), result = await api.pickBackgroundImage();
    if (result.canceled) return;
    backgroundImageChosen = true;
    const norm = normalizeBackgroundSettings(result.background), changed = backgroundGroup.revision() !== revBefore;
    const keep = (k: "opacity" | "fit" | "position") => changed || backgroundGroup.chosen[k];
    background.value = {
      imageFile: norm.imageFile, detectedTheme: norm.detectedTheme,
      opacity: keep("opacity") ? background.value.opacity : norm.opacity,
      fit: keep("fit") ? background.value.fit : norm.fit,
      position: keep("position") ? background.value.position : norm.position,
    };
    backgroundGroup.markReady(!changed && !backgroundGroup.isPending() ? { opacity: norm.opacity, fit: norm.fit, position: norm.position } : undefined);
  });

  const clearBackgroundImage = () => withBackgroundBusy("清除背景图片失败", async () => {
    const norm = normalizeBackgroundSettings(await api.clearBackgroundImage());
    backgroundImageChosen = true;
    background.value = { ...background.value, imageFile: norm.imageFile, detectedTheme: norm.detectedTheme };
    backgroundGroup.markReady();
  });

  return {
    theme, codeTheme, background, backgroundImageUrl, backgroundStyle, backgroundBusy,
    isDark, mode, outlineVisible, formatToolbarVisible, showAllFiles, hideMarkdownExtension,
    effectiveHideMarkdownExtension, uiFont, readingFont, codeFont, slashEnabled, writingPreference,
    loadSettings, retrySettingsBaseline, chooseTheme, chooseCodeTheme, toggleTheme,
    pickBackgroundImage, clearBackgroundImage, updateBackgroundDisplay, flushPendingWrites,
    setMode: (next: EditorMode) => editorModeField.set(next, { forceWrite: true }),
    setOutlineVisiblePreference: (visible: boolean) => outlineField.set(visible, { forceWrite: true }),
    setFormatToolbarVisible: (visible: boolean) => formatToolbarField.set(visible),
    setShowAllFilesPreference: (value: boolean) => showAllFilesField.set(value),
    setHideMarkdownExtensionPreference: (value: boolean) => hideMarkdownExtensionField.set(value),
    setSlashEnabledPreference: (m: SlashMode, value: boolean) => slashFields[m].set(value),
    setFontPreference: (field: FontField, value: string) => fontsGroup.update({ [field]: value }),
    updateWritingPreference: (patch: Partial<WritingPreferences>) => writingGroup.update(patch),
    mount() {
      applyReadingStyle();
      if (!mounted) { mounted = true; systemTheme.addEventListener("change", handleSystemThemeChange); }
    },
    dispose() {
      void flushPendingWrites();
      stopThemeWatch(); stopCodeThemeWatch(); stopReadingWatch();
      const root = document.documentElement;
      root.removeAttribute("data-code-theme");
      if (themeSwitchFrame !== null) { cancelAnimationFrame(themeSwitchFrame); themeSwitchFrame = null; root.removeAttribute("data-theme-switching"); }
      readingStyle?.remove(); readingStyle = null;
      for (const v of ["--reading-font-size", "--reading-line-height", "--reading-measure"]) root.style.removeProperty(v);
      if (mounted) { mounted = false; systemTheme.removeEventListener("change", handleSystemThemeChange); }
    },
  };
}
