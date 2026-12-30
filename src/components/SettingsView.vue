<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import brandMark from "../assets/brand-mark.png";
import {
  BACKGROUND_FIT_OPTIONS, BACKGROUND_POSITION_OPTIONS, DEFAULT_BACKGROUND_OPACITY,
  backgroundImageUrl, defaultBackgroundSettings, isBackgroundFit, isBackgroundPosition,
  type BackgroundFit, type BackgroundPosition, type NormalizedBackgroundSettings,
} from "../app/background";
import { CODE_THEME_OPTIONS, isCodeThemeSetting, type CodeThemeSetting } from "../app/code-themes";
import type { AppPlatform } from "../app/platform";
import type { FontField, SlashMode } from "../app/settings-display";
import { compileReadingCSS, defaultWritingPreferences, defaultWritingTypographyPreferences, type WritingPreferences } from "../app/writing-preferences";
import { BARE_MODIFIER_KEYS, canCustomizeCommand, findResetConflicts, inspectKeybinding, keyboardEventToKeybinding, validatedKeybindings } from "../commands/keybinding-settings";
import { commandRegistry, formatKeyBinding } from "../commands/registry";
import { loadPinyinMatcher, normalizeSearchText, textMatchRank, type PinyinMatcher } from "../commands/search";
import { ESCAPE_HELP, SHORTCUT_SECTION_LABELS, shortcutSections, type ShortcutEntry } from "../commands/shortcuts";
import type { CommandDefinition } from "../commands/types";
import type { ThemeSetting } from "../services/backend";
import AppIcon, { type IconName } from "./AppIcon.vue";
import KeyHint from "./KeyHint.vue";

export type SettingsCategoryId = "appearance" | "file-tree" | "editing" | "shortcuts" | "about";
interface PendingConflict { readonly commandId: string; readonly chord: string | null; readonly owners: readonly CommandDefinition[] }

const COMPACT_NAV_THRESHOLD_PX = 720;
const DEFAULT_OPACITY_PERCENT = Math.round(DEFAULT_BACKGROUND_OPACITY * 100);
const SHORTCUT_MODIFIER_ORDER = ["⌃", "⌥", "⇧", "⌘"] as const;
const SEC_BTN = "button-secondary focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]";
const TEXT_ACT_BTN = "focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] px-2 py-1 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]";
const SELECT_CLS = "field-control focus-ring bg-[var(--surface-subtle)] px-2 py-1 text-[13px]";
const CHK_CLS = "focus-ring size-4 shrink-0";
const SECTION_H2 = "m-0 mb-3 text-[14px] font-semibold text-[var(--text-primary)]";
const DIVIDER = "mt-6 border-t border-[var(--border-subtle)] pt-6";
const commandById = new Map(commandRegistry.map((cmd) => [cmd.id, cmd]));

const categories: readonly { id: SettingsCategoryId; label: string; icon: IconName; description: string }[] = [
  { id: "appearance", label: "外观", icon: "palette", description: "主题外观、整窗背景图片与界面正文字体" },
  { id: "file-tree", label: "文件树", icon: "folder", description: "控制工作区侧栏中的文件可见性与后缀显示" },
  { id: "editing", label: "编辑与写作", icon: "sliders-horizontal", description: "格式工具栏、slash 命令、专注打字机、排版尺寸与自定义阅读 CSS" },
  { id: "shortcuts", label: "快捷键", icon: "keyboard", description: "点击快捷键即可直接按下组合键录制；按 Backspace 清空，按 Esc 取消。设置入口与标签页导航保留默认键位。" },
  { id: "about", label: "关于", icon: "info", description: "应用版本信息与更新检查" },
];
const themeOptions: readonly { id: ThemeSetting; label: string }[] = [
  { id: "system", label: "跟随系统" }, { id: "light", label: "亮色" },
  { id: "dark", label: "暗色" }, { id: "background", label: "跟随背景图" },
];
const slashModes: readonly { id: SlashMode; label: string }[] = [
  { id: "live", label: "实时预览" }, { id: "immersive", label: "沉浸" }, { id: "source", label: "源码" },
];
const backgroundSelects = [
  { kind: "fit" as const, id: "settings-background-fit", label: "显示方式", options: BACKGROUND_FIT_OPTIONS },
  { kind: "position" as const, id: "settings-background-position", label: "对齐位置", options: BACKGROUND_POSITION_OPTIONS },
];
const FONT_FIELDS: readonly { field: FontField; id: string; label: string; preview: string; previewClass: string; previewStyle?: Record<string, string> }[] = [
  { field: "ui", id: "settings-ui-font", label: "界面字体", preview: "界面文字预览 123 ABC", previewClass: "mb-0 mt-1 text-[12px] text-[var(--text-secondary)]" },
  { field: "reading", id: "settings-reading-font", label: "阅读字体", preview: "阅读字体预览 The quick brown fox", previewClass: "mb-0 mt-1 text-[15px] text-[var(--text-primary)]", previewStyle: { fontFamily: "var(--reading-font-body)" } },
  { field: "code", id: "settings-code-font", label: "代码字体", preview: 'const note = "代码字体预览";', previewClass: "mb-0 mt-1 rounded-[var(--radius-control)] bg-[var(--reading-code-bg)] px-2 py-1 text-[13px] text-[var(--text-primary)]", previewStyle: { fontFamily: "var(--reading-font-mono)" } },
];
const writingToggles = [
  { key: "focusMode" as const, label: "专注模式：突出当前段落", cjk: false, desc: "" },
  { key: "typewriterMode" as const, label: "打字机模式：输入位置保持居中", cjk: false, desc: "" },
  { key: "cjkTypography" as const, label: "中文排版优化", cjk: true, desc: "在只读对照预览和导出 HTML/PDF 中启用中英文视觉间距与上下文标点挤压，不改写 Markdown 源码" },
];
const numericFields = [
  { key: "fontSize" as const, label: "正文字号（px）", min: 12, max: 36, step: 1 },
  { key: "lineHeight" as const, label: "正文行距", min: 1.2, max: 2.4, step: 0.1 },
  { key: "contentWidth" as const, label: "正文宽度（ch）", min: 40, max: 100, step: 1 },
];

const props = withDefaults(defineProps<{
  platform: AppPlatform; autoFocus?: boolean; version?: string | null; writingPreferences?: WritingPreferences;
  theme: ThemeSetting; codeTheme?: CodeThemeSetting; background?: NormalizedBackgroundSettings; backgroundBusy?: boolean;
  uiFont: string; readingFont: string; codeFont: string; showAllFiles: boolean; hideMarkdownExtension: boolean;
  formatToolbarVisible: boolean; slashEnabled: Readonly<Record<SlashMode, boolean>>; activeCategory: SettingsCategoryId;
}>(), { autoFocus: true });

const emit = defineEmits<{
  "update:writing-preferences": [patch: Partial<WritingPreferences>]; "update:theme": [theme: ThemeSetting];
  "update:code-theme": [theme: CodeThemeSetting]; "update:active-category": [category: SettingsCategoryId];
  "pick-background": []; "clear-background": [];
  "update:background": [patch: Partial<{ opacity: number; fit: BackgroundFit; position: BackgroundPosition }>];
  "update:font": [field: FontField, value: string]; "update:show-all-files": [value: boolean];
  "update:hide-markdown-extension": [value: boolean]; "update:format-toolbar-visible": [value: boolean];
  "update:slash-enabled": [mode: SlashMode, value: boolean]; "check-for-updates": []; "shortcut-recording-change": [recording: boolean];
}>();

const rootEl = ref<HTMLElement | null>(null);
const paneScroller = ref<HTMLElement | null>(null);
const backgroundPickButton = ref<HTMLButtonElement | null>(null);
const backgroundOpacityInput = ref<HTMLInputElement | null>(null);
const tabButtons = ref<Partial<Record<SettingsCategoryId, HTMLButtonElement>>>({});
const isCompactNav = ref(false);
let resizeObserver: ResizeObserver | null = null;
let focusPickAfterClear = false;

const panelAttrs = (id: SettingsCategoryId) => ({
  id: `settings-panel-${id}`, role: "tabpanel", "aria-labelledby": `settings-tab-${id}`,
  "data-settings-group": id, class: "motion-enter-settings-pane",
});

const displayVersion = computed(() => props.version?.trim() || "未知");
const writing = computed(() => props.writingPreferences ?? defaultWritingPreferences());
const resolvedBackground = computed(() => props.background ?? defaultBackgroundSettings());
const backgroundPreviewUrl = computed(() => backgroundImageUrl(resolvedBackground.value.imageFile));
const hasBackgroundImage = computed(() => backgroundPreviewUrl.value !== null);
const backgroundOpacityPercent = computed(() => Math.round(resolvedBackground.value.opacity * 100));
const isDefaultBackgroundOpacity = computed(() => backgroundOpacityPercent.value === DEFAULT_OPACITY_PERCENT);
const activeCategoryMeta = computed(() => categories.find((item) => item.id === props.activeCategory) ?? categories[0]!);
const fontValues = computed<Record<FontField, string>>(() => ({ ui: props.uiFont, reading: props.readingFont, code: props.codeFont }));

const fileTreeToggles = computed(() => [
  { label: "显示所有文件", checked: props.showAllFiles, disabled: false, desc: "关闭后仅显示 Markdown 文档与文件夹，已打开的非 Markdown 标签页不受影响", onChange: (v: boolean) => emit("update:show-all-files", v) },
  { label: "隐藏 .md 后缀", checked: props.hideMarkdownExtension, disabled: props.showAllFiles, desc: "仅在取消“显示所有文件”后可用并生效，同时作用于文件树与标签页名称，不改变真实路径", onChange: (v: boolean) => emit("update:hide-markdown-extension", v) },
]);

const backgroundCaption = computed(() => {
  const d = resolvedBackground.value.detectedTheme;
  return [d === "dark" ? "检测到深色背景图" : d === "light" ? "检测到浅色背景图" : "", "亮暗主题共用"].filter(Boolean).join(" · ");
});
const backgroundThemeHint = computed(() =>
  props.theme !== "background" ? ""
  : !hasBackgroundImage.value ? "未设置背景图时跟随系统外观"
  : resolvedBackground.value.detectedTheme === "dark" ? "已按背景图亮度自动切换为暗色主题" : "已按背景图亮度自动切换为亮色主题",
);

const cssDraft = ref(writing.value.customCss);
const cssError = ref<string | null>(compileReadingCSS(writing.value.customCss).error);
watch(() => writing.value.customCss, (val) => { cssDraft.value = val; cssError.value = compileReadingCSS(val).error; });

const emitWriting = (patch: Partial<WritingPreferences>) => emit("update:writing-preferences", patch);
const inputValue = (e: Event) => (e.target as HTMLInputElement).value;
const checkedValue = (e: Event) => (e.target as HTMLInputElement).checked;
const focusEntry = () => tabButtons.value[props.activeCategory]?.focus();

function applyCSS() {
  cssError.value = compileReadingCSS(cssDraft.value).error;
  if (!cssError.value) emitWriting({ customCss: cssDraft.value });
}
function clearCSS() { cssDraft.value = ""; cssError.value = null; emitWriting({ customCss: "" }); }
function setTabButtonRef(id: SettingsCategoryId, el: HTMLButtonElement | null) {
  if (el === null) delete tabButtons.value[id]; else tabButtons.value[id] = el;
}

function selectCategory(id: SettingsCategoryId, focus = false) {
  emit("update:active-category", id);
  if (paneScroller.value) paneScroller.value.scrollTop = 0;
  if (focus) void nextTick(() => { const t = tabButtons.value[id]; t?.focus(); t?.scrollIntoView?.({ block: "nearest", inline: "nearest" }); });
}

function handleTablistKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  const idx = categories.findIndex((item) => item.id === props.activeCategory);
  if (idx < 0) return;
  const len = categories.length;
  const nextIdx =
    event.key === (isCompactNav.value ? "ArrowLeft" : "ArrowUp") ? (idx - 1 + len) % len
    : event.key === (isCompactNav.value ? "ArrowRight" : "ArrowDown") ? (idx + 1) % len
    : event.key === "Home" ? 0 : event.key === "End" ? len - 1 : null;
  if (nextIdx !== null) { event.preventDefault(); selectCategory(categories[nextIdx]!.id, true); }
}

function updateCodeTheme(e: Event) {
  const val = (e.target as HTMLSelectElement).value;
  if (isCodeThemeSetting(val)) emit("update:code-theme", val);
}
function updateBackgroundOpacity(e: Event) {
  const pct = Number(inputValue(e));
  if (Number.isFinite(pct)) emit("update:background", { opacity: pct / 100 });
}
function resetBackgroundOpacity() { emit("update:background", { opacity: DEFAULT_BACKGROUND_OPACITY }); backgroundOpacityInput.value?.focus(); }
function updateBackgroundSelect(kind: "fit" | "position", e: Event) {
  const val = (e.target as HTMLSelectElement).value;
  if (kind === "fit" && isBackgroundFit(val)) emit("update:background", { fit: val });
  else if (kind === "position" && isBackgroundPosition(val)) emit("update:background", { position: val });
}
function handleClearBackground() { focusPickAfterClear = true; emit("clear-background"); }

watch(hasBackgroundImage, async (hasImage) => {
  if (!hasImage && focusPickAfterClear) { focusPickAfterClear = false; await nextTick(); backgroundPickButton.value?.focus(); }
});
watch(() => props.backgroundBusy, (busy) => { if (!busy && hasBackgroundImage.value) focusPickAfterClear = false; });

const recordingId = ref<string | null>(null);
const keyError = ref<{ commandId: string; message: string } | null>(null);
const pendingConflict = ref<PendingConflict | null>(null);
const searchQuery = ref("");
const searchInput = ref<HTMLInputElement | null>(null);
const pinyinMatcher = shallowRef<PinyinMatcher | null>(null);
let pinyinRequested = false;

const effectiveKeybindings = computed(() => validatedKeybindings(writing.value.keybindings, commandRegistry, props.platform));
const hasCustomKeybindings = computed(() => Object.keys(effectiveKeybindings.value).length > 0);

const sections = computed(() => {
  const list = shortcutSections(commandRegistry, props.platform, { includeUnbound: true });
  const escapeEntry = { id: "general.escape", label: ESCAPE_HELP.label, keys: [ESCAPE_HELP.displayKey] };
  const idx = list.findIndex((s) => s.id === "edit");
  return idx < 0
    ? [{ id: "edit" as const, label: SHORTCUT_SECTION_LABELS.edit, entries: [escapeEntry] }, ...list]
    : list.map((s, i) => (i === idx ? { ...s, entries: [...s.entries, escapeEntry] } : s));
});

const isCustomizableEntry = (id: string) => commandById.has(id) && canCustomizeCommand(id);
const isCustomized = (id: string) => effectiveKeybindings.value[id] !== undefined;
const ownerNames = (owners: readonly CommandDefinition[]) => owners.map((o) => `“${o.label}”`).join("、");

function displayShortcutFor(entry: ShortcutEntry): string {
  const custom = effectiveKeybindings.value[entry.id];
  if (custom !== undefined) return custom === "" ? "未设置" : formatKeyBinding({ key: custom }, props.platform) ?? custom;
  return entry.keys.length > 0 ? entry.keys.join(" / ") : "未设置";
}

const recorderBtnCls = (entry: ShortcutEntry) =>
  recordingId.value === entry.id ? "border-[var(--text-accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
  : displayShortcutFor(entry) === "未设置" ? "border-dashed border-[var(--border-strong)] bg-[var(--surface-canvas)] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
  : "button-secondary";

function startRecording(id: string, event?: MouseEvent) {
  if (event?.currentTarget instanceof HTMLElement) event.currentTarget.focus();
  recordingId.value = id; keyError.value = null; pendingConflict.value = null;
}
function stopRecording() { recordingId.value = null; keyError.value = null; pendingConflict.value = null; }

function commitKey(id: string, chord: string | null, replaceOwnerIds: readonly string[] = []) {
  const values = { ...effectiveKeybindings.value };
  if (chord === null) delete values[id]; else values[id] = chord;
  for (const ownerId of replaceOwnerIds) values[ownerId] = "";
  stopRecording();
  emitWriting({ keybindings: values });
}

const confirmReplaceConflict = () => {
  const c = pendingConflict.value;
  if (c) commitKey(c.commandId, c.chord, c.owners.map((o) => o.id));
};

function handleWindowOutsideInteraction(event: Event) {
  const activeId = recordingId.value;
  if (activeId !== null && !(event.target instanceof HTMLElement && event.target.closest(`[data-shortcut-row="${activeId}"]`))) stopRecording();
}

function handleWindowKeydown(event: KeyboardEvent) {
  const id = recordingId.value;
  if (id === null || event.isComposing || event.keyCode === 229) return;
  const el = event.target instanceof HTMLElement ? event.target : null;
  const noMod = !event.metaKey && !event.ctrlKey && !event.altKey;
  const plainKey = noMod && !event.shiftKey;
  const consume = () => { event.preventDefault(); event.stopImmediatePropagation(); };

  if (event.key === "Escape") { consume(); return stopRecording(); }
  if (pendingConflict.value?.commandId === id) {
    if (event.key === "Tab" && noMod) return;
    if (plainKey && (event.key === "Enter" || event.key === " ") && el?.closest("[data-shortcut-conflict]")) return;
    if (plainKey && event.key === "Enter" && el?.closest(`[data-shortcut-command="${id}"]`)) { consume(); return confirmReplaceConflict(); }
  }
  if (event.key === "Tab" && noMod) return stopRecording();
  if (plainKey && (event.key === "Backspace" || event.key === "Delete")) { consume(); return commitKey(id, ""); }

  consume();
  if (BARE_MODIFIER_KEYS.has(event.key)) return;
  const chord = keyboardEventToKeybinding(event, props.platform);
  if (chord === null) {
    pendingConflict.value = null;
    keyError.value = { commandId: id, message: "请按下带修饰键的组合键，按 Backspace 清空，按 Esc 取消" };
    return;
  }
  const inspection = inspectKeybinding(id, chord, effectiveKeybindings.value, commandRegistry, props.platform);
  if (inspection.kind === "ok") commitKey(id, chord);
  else if (inspection.kind === "conflict" && inspection.replaceable) {
    keyError.value = null; pendingConflict.value = { commandId: id, chord, owners: inspection.owners };
  } else {
    pendingConflict.value = null;
    keyError.value = { commandId: id, message: inspection.kind === "conflict" ? `与保留命令${ownerNames(inspection.owners)}冲突` : inspection.message };
  }
}

function setRecordingListeners(active: boolean) {
  const fn = active ? window.addEventListener.bind(window) : window.removeEventListener.bind(window);
  fn("keydown", handleWindowKeydown, true);
  fn("pointerdown", handleWindowOutsideInteraction, true);
  fn("focusin", handleWindowOutsideInteraction, true);
}

watch(recordingId, (next, prev) => {
  const active = next !== null;
  if (active !== (prev !== null)) { setRecordingListeners(active); emit("shortcut-recording-change", active); }
});

function resetKey(id: string) {
  const conflicts = findResetConflicts(id, effectiveKeybindings.value, commandRegistry, props.platform);
  if (conflicts.length > 0) {
    recordingId.value = id; keyError.value = null; pendingConflict.value = { commandId: id, chord: null, owners: conflicts };
    return;
  }
  const values = { ...effectiveKeybindings.value };
  delete values[id];
  if (recordingId.value === id) stopRecording(); else if (keyError.value?.commandId === id) keyError.value = null;
  emitWriting({ keybindings: values });
}

function canonicalizeShortcutText(raw: string): string {
  let rest = normalizeSearchText(
    raw.replaceAll(/\b(?:command|cmd)\b/gi, "⌘").replaceAll(/\b(?:control|ctrl)\b/gi, "⌃")
      .replaceAll(/\b(?:option|opt|alt)\b/gi, "⌥").replaceAll(/\bshift\b/gi, "⇧").replaceAll("+", " "),
  );
  let modifiers = "";
  for (const sym of SHORTCUT_MODIFIER_ORDER) if (rest.includes(sym)) { modifiers += sym; rest = rest.replaceAll(sym, ""); }
  return `${modifiers}${rest}`;
}

const filteredSections = computed(() => {
  const rawNormalized = normalizeSearchText(searchQuery.value);
  if (!rawNormalized) return sections.value;
  const shortcutQuery = canonicalizeShortcutText(searchQuery.value);
  const matcher = pinyinMatcher.value;
  return sections.value
    .map((s) => textMatchRank(s.label, rawNormalized, matcher) !== null ? s : {
      ...s,
      entries: s.entries.filter((e) => textMatchRank(e.label, rawNormalized, matcher) !== null || (isCustomizableEntry(e.id) ? [displayShortcutFor(e)] : e.keys).some(
        (k) => (shortcutQuery !== "" && textMatchRank(canonicalizeShortcutText(k), shortcutQuery, null) !== null) || textMatchRank(k, rawNormalized, null) !== null,
      )),
    })
    .filter((s) => s.entries.length > 0);
});

const filteredMatchCount = computed(() => filteredSections.value.reduce((sum, s) => sum + s.entries.length, 0));

watch(searchQuery, (value) => {
  if (!pinyinRequested && /[a-z]/i.test(value)) {
    pinyinRequested = true;
    void loadPinyinMatcher().then((m) => { pinyinMatcher.value = m; }).catch(() => { pinyinRequested = false; });
  }
});
watch(() => props.activeCategory, (cat) => { if (cat !== "shortcuts" && recordingId.value !== null) stopRecording(); });
watch(filteredSections, (next) => {
  if (recordingId.value !== null && !next.some((s) => s.entries.some((e) => e.id === recordingId.value))) stopRecording();
});

function handleSearchKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229 && searchQuery.value !== "" && recordingId.value === null) {
    event.preventDefault(); event.stopPropagation(); searchQuery.value = "";
  }
}

function clearSearch() { searchQuery.value = ""; searchInput.value?.focus(); }
function resetAllKeys() { stopRecording(); emitWriting({ keybindings: {} }); }

onMounted(() => {
  const el = rootEl.value;
  if (el !== null) {
    if (el.clientWidth > 0) isCompactNav.value = el.clientWidth < COMPACT_NAV_THRESHOLD_PX;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect.width ?? 0;
        if (w > 0) isCompactNav.value = w < COMPACT_NAV_THRESHOLD_PX;
      });
      resizeObserver.observe(el);
    }
  }
  if (props.autoFocus !== false) focusEntry();
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect(); resizeObserver = null;
  if (recordingId.value !== null) { setRecordingListeners(false); emit("shortcut-recording-change", false); }
});

defineExpose({ focusEntry });
</script>

<template>
  <div ref="rootEl" class="flex h-full min-h-0" :class="isCompactNav ? 'flex-col' : 'flex-row'" data-settings-view :data-settings-layout="isCompactNav ? 'compact' : 'split'">
    <div
      role="tablist" :aria-orientation="isCompactNav ? 'horizontal' : 'vertical'" aria-label="设置分类" data-settings-nav
      class="shrink-0 bg-[var(--nicole-settings-nav-bg)]"
      :class="isCompactNav ? 'scrollbar-none overflow-x-auto border-b border-[var(--border-subtle)] px-6 py-2' : 'w-[176px] border-r border-[var(--border-subtle)] px-2.5 py-5'"
      @keydown="handleTablistKeydown"
    >
      <div v-if="!isCompactNav" class="mb-2.5 px-2.5 text-[12px] font-semibold text-[var(--text-muted)]">设置</div>
      <div :class="isCompactNav ? 'mx-auto flex w-max min-w-full items-center justify-center gap-1' : 'flex flex-col gap-0.5'">
        <button
          v-for="cat in categories" :id="`settings-tab-${cat.id}`" :key="cat.id" :ref="(el) => setTabButtonRef(cat.id, el as HTMLButtonElement | null)"
          type="button" role="tab" :data-settings-tab="cat.id" :aria-selected="activeCategory === cat.id" :aria-controls="`settings-panel-${cat.id}`" :tabindex="activeCategory === cat.id ? 0 : -1"
          class="focus-ring flex shrink-0 items-center whitespace-nowrap rounded-[var(--radius-control)] transition-colors"
          :class="[isCompactNav ? 'h-[30px] gap-1.5 px-2.5 text-[12px]' : 'h-8 w-full gap-2 px-2.5 text-left text-[13px]', activeCategory === cat.id ? 'bg-[var(--nicole-selected-row)] font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]']"
          @click="selectCategory(cat.id)"
        ><AppIcon :name="cat.icon" :size="14" class="shrink-0" /><span>{{ cat.label }}</span></button>
      </div>
    </div>

    <div ref="paneScroller" class="scrollbar-thin min-h-0 min-w-0 flex-1 overflow-y-auto" :class="isCompactNav ? 'px-6 py-4' : 'px-8 py-7'">
      <div class="mx-auto w-full max-w-[660px]">
        <header :class="isCompactNav ? 'mb-4' : 'mb-6'">
          <h1 class="m-0 text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">{{ activeCategoryMeta.label }}</h1>
          <p class="mb-0 mt-1 text-[12px] text-[var(--text-muted)]" :class="activeCategoryMeta.id === 'shortcuts' ? 'leading-relaxed' : ''">{{ activeCategoryMeta.description }}</p>
        </header>

        <section v-show="activeCategory === 'appearance'" v-bind="panelAttrs('appearance')">
          <div>
            <h2 :class="SECTION_H2">主题</h2>
            <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <span id="settings-theme-label" class="text-[13px] text-[var(--text-primary)]">外观模式</span>
              <div role="radiogroup" aria-labelledby="settings-theme-label" data-settings-theme class="inline-flex flex-wrap items-center gap-0.5 rounded-[var(--radius-control)] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-0.5">
                <label
                  v-for="option in themeOptions" :key="option.id" :data-theme-option="option.id"
                  class="segmented-option relative flex h-[26px] cursor-pointer items-center whitespace-nowrap rounded-[var(--radius-sm)] px-2.5 text-[12px] transition-colors"
                  :class="theme === option.id ? 'bg-[var(--nicole-selected-row)] font-medium text-[var(--text-primary)]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'"
                >
                  <input type="radio" name="settings-theme" class="sr-only" :value="option.id" :checked="theme === option.id" @change="emit('update:theme', option.id)" />
                  <span>{{ option.label }}</span>
                </label>
              </div>
            </div>
            <p v-if="backgroundThemeHint" data-background-theme-hint class="mb-0 mt-2 text-[12px] text-[var(--text-muted)]">{{ backgroundThemeHint }}</p>

            <div class="mt-4 flex flex-wrap items-center justify-between gap-4">
              <label for="settings-code-theme" class="text-[13px] text-[var(--text-primary)]">代码高亮主题</label>
              <select id="settings-code-theme" data-settings-code-theme :class="SELECT_CLS" :value="codeTheme ?? 'default'" @change="updateCodeTheme">
                <option v-for="option in CODE_THEME_OPTIONS" :key="option.id" :value="option.id">{{ option.label }}</option>
              </select>
            </div>
            <pre class="m-0 mt-3 overflow-x-auto rounded-[var(--radius-control)] border border-[var(--border-subtle)] bg-[var(--reading-code-bg)] px-3.5 py-2.5 font-[family-name:var(--reading-font-mono)] text-[12px] leading-[1.6] text-[var(--text-primary)]" data-code-theme-preview aria-label="代码高亮主题预览"><code><span class="tok-comment">&#47;&#47; 随当前亮暗模式自动切换</span>
<span class="tok-keyword">export</span> <span class="tok-keyword">function</span> <span class="tok-variableName tok-definition">NoteCard</span><span class="tok-punctuation">(</span><span class="tok-variableName tok-definition">meta</span><span class="tok-punctuation">:</span> <span class="tok-typeName">NoteMeta</span><span class="tok-punctuation">)</span> <span class="tok-punctuation">{</span>
  <span class="tok-keyword">return</span> <span class="tok-punctuation">&lt;</span><span class="tok-tagName">article</span> <span class="tok-propertyName">data-lines</span><span class="tok-operator">=</span><span class="tok-punctuation">{</span><span class="tok-number">42</span><span class="tok-punctuation">}</span><span class="tok-punctuation">&gt;</span><span class="tok-punctuation">{</span>meta<span class="tok-punctuation">.</span><span class="tok-propertyName">title</span> <span class="tok-operator">??</span> <span class="tok-string">"Nicole"</span><span class="tok-punctuation">}</span><span class="tok-punctuation">&lt;/</span><span class="tok-tagName">article</span><span class="tok-punctuation">&gt;</span><span class="tok-punctuation">;</span>
<span class="tok-punctuation">}</span></code></pre>
          </div>

          <div :class="DIVIDER" data-settings-background>
            <h2 :class="SECTION_H2">背景图片</h2>
            <div class="flex flex-col gap-4">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="flex min-w-0 items-center gap-3">
                  <div v-if="hasBackgroundImage" data-background-preview class="h-9 w-14 shrink-0 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-cover bg-center" :style="{ backgroundImage: `url(&quot;${backgroundPreviewUrl}&quot;)` }" aria-hidden="true" />
                  <div class="min-w-0">
                    <div class="text-[13px] text-[var(--text-primary)]">整窗背景图</div>
                    <p v-if="hasBackgroundImage" data-background-detected-theme class="mb-0 mt-0.5 text-[12px] text-[var(--text-muted)]">{{ backgroundCaption }}</p>
                  </div>
                </div>
                <div class="flex shrink-0 items-center gap-2">
                  <button v-if="hasBackgroundImage" type="button" data-background-clear :disabled="backgroundBusy === true" :class="`${TEXT_ACT_BTN} disabled:cursor-default disabled:opacity-50`" @click="handleClearBackground">清除图片</button>
                  <button ref="backgroundPickButton" type="button" data-background-pick :disabled="backgroundBusy === true" class="button-secondary focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-2.5 py-1 text-[12px] disabled:cursor-default disabled:opacity-50" @click="emit('pick-background')">{{ hasBackgroundImage ? "更换图片" : "选择图片" }}</button>
                </div>
              </div>

              <div v-if="hasBackgroundImage" class="motion-enter-fade flex flex-col gap-4">
                <div>
                  <div class="flex items-center justify-between gap-4">
                    <label for="settings-background-opacity" class="text-[13px] text-[var(--text-primary)]">背景不透明度</label>
                    <div class="flex shrink-0 items-center gap-2">
                      <button type="button" data-background-opacity-reset :disabled="isDefaultBackgroundOpacity" :class="`${TEXT_ACT_BTN} disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-[var(--text-muted)]`" aria-label="背景不透明度恢复默认" @click="resetBackgroundOpacity">恢复默认</button>
                      <span data-background-opacity-value class="min-w-[3ch] text-right text-[12px] tabular-nums text-[var(--text-muted)]">{{ backgroundOpacityPercent }}%</span>
                    </div>
                  </div>
                  <input id="settings-background-opacity" ref="backgroundOpacityInput" type="range" min="5" max="100" step="1" class="focus-ring mt-2 w-full accent-[var(--text-accent)]" :value="backgroundOpacityPercent" @input="updateBackgroundOpacity" />
                </div>
                <div v-for="sel in backgroundSelects" :key="sel.id" class="flex flex-wrap items-center justify-between gap-4">
                  <label :for="sel.id" class="text-[13px] text-[var(--text-primary)]">{{ sel.label }}</label>
                  <select :id="sel.id" :class="SELECT_CLS" :value="resolvedBackground[sel.kind]" @change="updateBackgroundSelect(sel.kind, $event)">
                    <option v-for="option in sel.options" :key="option.id" :value="option.id">{{ option.label }}</option>
                  </select>
                </div>
              </div>
            </div>
          </div>

          <div :class="DIVIDER">
            <h2 :class="SECTION_H2">字体</h2>
            <div class="flex flex-col gap-4">
              <div v-for="item in FONT_FIELDS" :key="item.field">
                <div class="flex items-center justify-between gap-4">
                  <label :for="item.id" class="text-[13px] text-[var(--text-primary)]">{{ item.label }}</label>
                  <button type="button" :class="TEXT_ACT_BTN" :aria-label="`${item.label}使用系统默认`" @click="emit('update:font', item.field, '')">系统默认</button>
                </div>
                <input :id="item.id" type="text" :class="`${SELECT_CLS} mt-1 w-full`" placeholder="系统默认" :value="fontValues[item.field]" @input="emit('update:font', item.field, inputValue($event))" />
                <p :class="item.previewClass" :style="item.previewStyle">{{ item.preview }}</p>
              </div>
            </div>
          </div>
        </section>

        <section v-show="activeCategory === 'file-tree'" v-bind="panelAttrs('file-tree')">
          <h2 :class="SECTION_H2">显示规则</h2>
          <div class="flex flex-col gap-4">
            <div v-for="tog in fileTreeToggles" :key="tog.label">
              <label class="flex items-center gap-2 text-[13px]" :class="tog.disabled ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'">
                <input type="checkbox" :class="CHK_CLS" :checked="tog.checked" :disabled="tog.disabled" @change="tog.onChange(checkedValue($event))" />{{ tog.label }}
              </label>
              <p class="mb-0 mt-1 pl-6 text-[12px] text-[var(--text-muted)]">{{ tog.desc }}</p>
            </div>
          </div>
        </section>

        <section v-show="activeCategory === 'editing'" v-bind="panelAttrs('editing')">
          <h2 :class="SECTION_H2">工具栏与命令</h2>
          <div class="flex flex-col gap-4">
            <label class="flex items-center gap-2 text-[13px] text-[var(--text-primary)]">
              <input type="checkbox" :class="CHK_CLS" :checked="formatToolbarVisible" @change="emit('update:format-toolbar-visible', checkedValue($event))" />显示格式工具栏
            </label>
            <fieldset class="m-0 border-0 p-0">
              <legend class="p-0 text-[13px] text-[var(--text-primary)]">slash 命令</legend>
              <div class="mt-2 flex flex-wrap gap-x-5 gap-y-2">
                <label v-for="slashMode in slashModes" :key="slashMode.id" class="flex items-center gap-2 text-[13px] text-[var(--text-primary)]">
                  <input type="checkbox" :class="CHK_CLS" :checked="slashEnabled[slashMode.id]" :data-slash-mode="slashMode.id" @change="emit('update:slash-enabled', slashMode.id, checkedValue($event))" />{{ slashMode.label }}
                </label>
              </div>
            </fieldset>
          </div>

          <div :class="`${DIVIDER} text-[13px] text-[var(--text-primary)]`" data-writing-settings>
            <h2 :class="SECTION_H2">长文写作</h2>
            <div class="flex flex-col gap-3">
              <div v-for="tog in writingToggles" :key="tog.key">
                <label class="flex items-center gap-2">
                  <input type="checkbox" :class="CHK_CLS" :data-cjk-typography="tog.cjk ? '' : undefined" :checked="writing[tog.key]" @change="emitWriting({ [tog.key]: checkedValue($event) })" />{{ tog.label }}
                </label>
                <p v-if="tog.desc" class="mb-0 mt-1 pl-6 text-[12px] text-[var(--text-muted)]">{{ tog.desc }}</p>
              </div>
            </div>

            <div :class="DIVIDER">
              <h2 :class="SECTION_H2">阅读排版</h2>
              <div class="flex flex-col gap-4">
                <label v-for="field in numericFields" :key="field.key" class="flex flex-wrap items-center justify-between gap-3">
                  <span>{{ field.label }}</span>
                  <input type="number" class="field-control focus-ring w-24 bg-[var(--surface-subtle)] px-2 py-1 tabular-nums" :min="field.min" :max="field.max" :step="field.step" :value="writing[field.key]" @change="emitWriting({ [field.key]: Number(inputValue($event)) })" />
                </label>
                <div class="flex flex-wrap items-center gap-3 pt-1">
                  <button type="button" :class="SEC_BTN" data-reset-writing-typography @click="emitWriting(defaultWritingTypographyPreferences())">恢复写作排版默认值</button>
                  <span class="text-[12px] text-[var(--text-muted)]">仅重置以上 6 项写作与排版参数，不清空自定义快捷键或 CSS</span>
                </div>
              </div>
            </div>

            <div :class="DIVIDER">
              <h2 :class="SECTION_H2">自定义阅读 CSS</h2>
              <details class="group rounded-[var(--radius-card)] border border-[var(--border-default)] p-4">
                <summary class="focus-ring flex cursor-pointer list-none items-center gap-1.5 rounded-[var(--radius-control)] font-semibold [&::-webkit-details-marker]:hidden">
                  <AppIcon name="chevron-right" :size="14" class="shrink-0 text-[var(--text-muted)] transition-transform group-open:rotate-90" />自定义阅读 CSS
                </summary>
                <p class="mb-3 mt-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">只作用于正文与对照阅读区，支持文字、颜色、边框和间距。不支持外部资源、at-rule、嵌套与布局属性。</p>
                <textarea v-model="cssDraft" aria-label="自定义阅读 CSS" spellcheck="false" rows="7" class="field-control focus-ring w-full bg-[var(--surface-subtle)] p-2 font-mono" placeholder=".cm-content { color: #544b48; }" />
                <p v-if="cssError" role="alert" class="motion-enter-popover mb-0 mt-2 text-[12px] text-[var(--status-danger-fg)]">{{ cssError }}</p>
                <div class="mt-3 flex flex-wrap gap-2">
                  <button type="button" :class="SEC_BTN" @click="applyCSS">应用 CSS</button>
                  <button type="button" :class="SEC_BTN" @click="clearCSS">清除 CSS</button>
                </div>
              </details>
            </div>
          </div>
        </section>

        <section v-show="activeCategory === 'shortcuts'" v-bind="panelAttrs('shortcuts')">
          <div data-shortcut-settings>
            <div class="mb-4 flex flex-wrap items-center gap-3">
              <div class="relative min-w-[180px] flex-1">
                <AppIcon name="search" :size="14" class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
                <input ref="searchInput" v-model="searchQuery" type="text" autocomplete="off" spellcheck="false" data-shortcut-search aria-label="搜索快捷键" placeholder="搜索命令或快捷键" class="field-control focus-ring w-full bg-[var(--surface-subtle)] py-1.5 pl-8 pr-7 text-[13px]" @keydown="handleSearchKeydown" />
                <button v-if="searchQuery" type="button" data-shortcut-search-clear aria-label="清空快捷键搜索" class="icon-button focus-ring absolute right-1.5 top-1/2 size-5 -translate-y-1/2 [--icon-button-hover-bg:var(--surface-muted)]" @click="clearSearch"><AppIcon name="close" :size="12" /></button>
              </div>
              <button type="button" :class="`${SEC_BTN} disabled:cursor-default disabled:opacity-50`" data-shortcut-reset-all :disabled="!hasCustomKeybindings" @click="resetAllKeys">恢复全部默认快捷键</button>
            </div>

            <p v-if="searchQuery.trim()" role="status" aria-live="polite" data-shortcut-search-status class="mb-3 mt-0 text-[12px] tabular-nums text-[var(--text-muted)]">
              {{ filteredMatchCount === 0 ? "未找到匹配的快捷键命令" : `找到 ${filteredMatchCount} 项快捷键` }}
            </p>

            <div class="space-y-5">
              <div v-for="section in filteredSections" :key="section.id">
                <h2 class="m-0 text-[13px] font-semibold text-[var(--text-muted)]">{{ section.label }}</h2>
                <div class="mt-2 space-y-2">
                  <div v-for="entry in section.entries" :key="entry.id" :data-shortcut-id="entry.id" :data-shortcut-row="entry.id" class="space-y-1">
                    <div class="flex min-h-[30px] items-center justify-between gap-4 text-[13px]">
                      <span class="min-w-0 flex-1 text-[var(--text-primary)]">{{ entry.label }}</span>
                      <div v-if="isCustomizableEntry(entry.id)" class="flex shrink-0 items-center gap-2">
                        <button
                          type="button" :aria-label="`录制${entry.label}快捷键`" :aria-pressed="recordingId === entry.id"
                          data-shortcut-recorder :data-shortcut-command="entry.id" :data-shortcut-recording="recordingId === entry.id ? 'true' : undefined"
                          class="focus-ring min-w-[120px] shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-2.5 py-1 text-center text-[12px] tabular-nums transition-colors"
                          :class="recorderBtnCls(entry)" @click="startRecording(entry.id, $event)"
                        >{{ recordingId === entry.id ? "按下快捷键" : displayShortcutFor(entry) }}</button>
                        <button v-if="isCustomized(entry.id)" type="button" :aria-label="`恢复${entry.label}默认快捷键`" :data-shortcut-reset="entry.id" class="focus-ring w-10 shrink-0 whitespace-nowrap rounded-[var(--radius-control)] px-1.5 py-1 text-center text-[12px] text-[var(--text-accent)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-accent-hover)]" @click="resetKey(entry.id)">重置</button>
                        <span v-else class="w-10 shrink-0" aria-hidden="true" />
                      </div>
                      <div v-else class="flex shrink-0 items-center gap-2">
                        <span class="flex min-w-[120px] flex-wrap justify-end gap-x-3 px-2.5"><KeyHint v-for="key in entry.keys" :key="key" :shortcut="key" /></span>
                        <span class="w-10 shrink-0" aria-hidden="true" />
                      </div>
                    </div>
                    <p v-if="keyError?.commandId === entry.id" role="alert" class="motion-enter-popover m-0 text-[12px] text-[var(--status-danger-fg)]" data-shortcut-error>{{ keyError.message }}</p>
                    <div
                      v-if="pendingConflict?.commandId === entry.id" role="alert" data-shortcut-conflict
                      class="motion-enter-popover flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)]"
                    >
                      <span>{{ pendingConflict.chord !== null ? `${formatKeyBinding({ key: pendingConflict.chord }, platform) ?? pendingConflict.chord} 已分配给${ownerNames(pendingConflict.owners)}` : `恢复默认键位将与${ownerNames(pendingConflict.owners)}冲突` }}</span>
                      <span class="flex shrink-0 items-center gap-2">
                        <button type="button" class="button-secondary focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-2 py-0.5 text-[12px]" data-shortcut-conflict-cancel @mousedown.prevent @click="stopRecording">取消</button>
                        <button type="button" class="button-primary focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-2 py-0.5 text-[12px]" data-shortcut-conflict-replace @mousedown.prevent @click="confirmReplaceConflict">替换</button>
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section v-show="activeCategory === 'about'" v-bind="panelAttrs('about')">
          <div class="flex items-center gap-4 py-2">
            <img :src="brandMark" alt="" aria-hidden="true" width="48" height="48" draggable="false" class="block size-12 shrink-0" />
            <div>
              <div class="text-[15px] font-semibold text-[var(--text-primary)]">Nicole</div>
              <div class="mt-0.5 flex items-baseline gap-2 text-[12px] text-[var(--text-muted)]"><span>版本</span><span class="tabular-nums" data-settings-version>{{ displayVersion }}</span></div>
            </div>
          </div>
          <div class="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border-subtle)] pt-6">
            <div>
              <div class="text-[13px] text-[var(--text-primary)]">应用更新</div>
              <p class="mb-0 mt-0.5 text-[12px] text-[var(--text-muted)]">检查是否有新的可用版本</p>
            </div>
            <button type="button" :class="SEC_BTN" data-check-for-updates @click="emit('check-for-updates')">检查更新</button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>
