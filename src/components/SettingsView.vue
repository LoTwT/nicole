<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";

import brandMark from "../assets/brand-mark.png";
import {
  BACKGROUND_FIT_OPTIONS,
  BACKGROUND_POSITION_OPTIONS,
  DEFAULT_BACKGROUND_OPACITY,
  backgroundImageUrl,
  defaultBackgroundSettings,
  isBackgroundFit,
  isBackgroundPosition,
  type BackgroundFit,
  type BackgroundPosition,
  type NormalizedBackgroundSettings,
} from "../app/background";
import {
  CODE_THEME_OPTIONS,
  isCodeThemeSetting,
  type CodeThemeSetting,
} from "../app/code-themes";
import type { AppPlatform } from "../app/platform";
import type { FontField, SlashMode } from "../app/settings-display";
import {
  defaultWritingPreferences,
  type WritingPreferences,
} from "../app/writing-preferences";
import type { ThemeSetting } from "../services/backend";
import AppIcon from "./AppIcon.vue";
import ShortcutSettings from "./ShortcutSettings.vue";
import WritingSettings from "./WritingSettings.vue";

export type SettingsCategoryId =
  | "appearance"
  | "file-tree"
  | "editing"
  | "shortcuts"
  | "about";

const COMPACT_NAV_THRESHOLD_PX = 720;

const props = withDefaults(
  defineProps<{
    platform: AppPlatform;
    autoFocus?: boolean;
    version?: string | null;
    writingPreferences?: WritingPreferences;
    theme: ThemeSetting;
    codeTheme?: CodeThemeSetting;
    background?: NormalizedBackgroundSettings;
    backgroundBusy?: boolean;
    uiFont: string;
    readingFont: string;
    codeFont: string;
    showAllFiles: boolean;
    hideMarkdownExtension: boolean;
    formatToolbarVisible: boolean;
    slashEnabled: Readonly<Record<SlashMode, boolean>>;
    activeCategory?: SettingsCategoryId;
  }>(),
  { autoFocus: true },
);

const emit = defineEmits<{
  "update:writing-preferences": [patch: Partial<WritingPreferences>];
  "update:theme": [theme: ThemeSetting];
  "update:code-theme": [theme: CodeThemeSetting];
  "update:active-category": [category: SettingsCategoryId];
  "pick-background": [];
  "clear-background": [];
  "update:background": [
    patch: Partial<{
      opacity: number;
      fit: BackgroundFit;
      position: BackgroundPosition;
    }>,
  ];
  "update:font": [field: FontField, value: string];
  "update:show-all-files": [value: boolean];
  "update:hide-markdown-extension": [value: boolean];
  "update:format-toolbar-visible": [value: boolean];
  "update:slash-enabled": [mode: SlashMode, value: boolean];
  "check-for-updates": [];
  "shortcut-recording-change": [recording: boolean];
}>();

const categories: readonly {
  id: SettingsCategoryId;
  label: string;
  icon: "palette" | "folder" | "sliders-horizontal" | "keyboard" | "info";
  description: string;
}[] = [
  {
    id: "appearance",
    label: "外观",
    icon: "palette",
    description: "主题外观、整窗背景图片与界面正文字体",
  },
  {
    id: "file-tree",
    label: "文件树",
    icon: "folder",
    description: "控制工作区侧栏中的文件可见性与后缀显示",
  },
  {
    id: "editing",
    label: "编辑与写作",
    icon: "sliders-horizontal",
    description: "格式工具栏、slash 命令、专注打字机、排版尺寸与自定义阅读 CSS",
  },
  {
    id: "shortcuts",
    label: "快捷键",
    icon: "keyboard",
    description:
      "点击快捷键即可直接按下组合键录制；按 Backspace 清空，按 Esc 取消。设置入口与标签页导航保留默认键位。",
  },
  {
    id: "about",
    label: "关于",
    icon: "info",
    description: "应用版本信息与更新检查",
  },
];

const themeOptions: readonly { id: ThemeSetting; label: string }[] = [
  { id: "system", label: "跟随系统" },
  { id: "light", label: "亮色" },
  { id: "dark", label: "暗色" },
  { id: "background", label: "跟随背景图" },
];

const slashModes: readonly { id: SlashMode; label: string }[] = [
  { id: "live", label: "实时预览" },
  { id: "immersive", label: "沉浸" },
  { id: "source", label: "源码" },
];

const internalCategory = ref<SettingsCategoryId>(
  props.activeCategory ?? "appearance",
);
watch(
  () => props.activeCategory,
  (next) => {
    if (next !== undefined) {
      internalCategory.value = next;
    }
  },
);
const currentCategory = computed<SettingsCategoryId>(
  () => props.activeCategory ?? internalCategory.value,
);

const rootEl = ref<HTMLElement | null>(null);
const paneScroller = ref<HTMLElement | null>(null);
const backgroundPickButton = ref<HTMLButtonElement | null>(null);
const backgroundOpacityInput = ref<HTMLInputElement | null>(null);
const tabButtons = ref<Partial<Record<SettingsCategoryId, HTMLButtonElement>>>(
  {},
);
const isCompactNav = ref(false);
let resizeObserver: ResizeObserver | null = null;
let focusPickAfterClear = false;

const displayVersion = computed(() => {
  const trimmed = props.version?.trim();
  return trimmed ? trimmed : "未知";
});

const resolvedWritingPreferences = computed(
  () => props.writingPreferences ?? defaultWritingPreferences(),
);
const resolvedBackground = computed(
  () => props.background ?? defaultBackgroundSettings(),
);
const backgroundPreviewUrl = computed(() =>
  backgroundImageUrl(resolvedBackground.value.imageFile),
);
const hasBackgroundImage = computed(() => backgroundPreviewUrl.value !== null);
const backgroundOpacityPercent = computed(() =>
  Math.round(resolvedBackground.value.opacity * 100),
);
const defaultBackgroundOpacityPercent = Math.round(
  DEFAULT_BACKGROUND_OPACITY * 100,
);
const isDefaultBackgroundOpacity = computed(
  () => backgroundOpacityPercent.value === defaultBackgroundOpacityPercent,
);
const backgroundDetectedLabel = computed(() => {
  if (resolvedBackground.value.detectedTheme === "dark") {
    return "检测到深色背景图";
  }
  if (resolvedBackground.value.detectedTheme === "light") {
    return "检测到浅色背景图";
  }
  return "";
});
const backgroundCaption = computed(() =>
  [backgroundDetectedLabel.value, "亮暗主题共用"].filter(Boolean).join(" · "),
);
const backgroundThemeHint = computed(() => {
  if (props.theme !== "background") {
    return "";
  }
  if (!hasBackgroundImage.value) {
    return "未设置背景图时跟随系统外观";
  }
  return resolvedBackground.value.detectedTheme === "dark"
    ? "已按背景图亮度自动切换为暗色主题"
    : "已按背景图亮度自动切换为亮色主题";
});

function setTabButtonRef(
  id: SettingsCategoryId,
  el: HTMLButtonElement | null,
) {
  if (el === null) {
    delete tabButtons.value[id];
  } else {
    tabButtons.value[id] = el;
  }
}

function selectCategory(id: SettingsCategoryId, options: { focus?: boolean } = {}) {
  internalCategory.value = id;
  emit("update:active-category", id);
  if (paneScroller.value !== null) {
    paneScroller.value.scrollTop = 0;
  }
  if (options.focus) {
    void nextTick(() => {
      const target = tabButtons.value[id];
      target?.focus();
      target?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    });
  }
}

function handleTablistKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  const currentIndex = categories.findIndex(
    (item) => item.id === currentCategory.value,
  );
  if (currentIndex < 0) return;

  const prevKey = isCompactNav.value ? "ArrowLeft" : "ArrowUp";
  const nextKey = isCompactNav.value ? "ArrowRight" : "ArrowDown";
  let nextIndex: number | null = null;
  if (event.key === prevKey) {
    nextIndex = (currentIndex - 1 + categories.length) % categories.length;
  } else if (event.key === nextKey) {
    nextIndex = (currentIndex + 1) % categories.length;
  } else if (event.key === "Home") {
    nextIndex = 0;
  } else if (event.key === "End") {
    nextIndex = categories.length - 1;
  }
  if (nextIndex === null) return;

  event.preventDefault();
  selectCategory(categories[nextIndex]!.id, { focus: true });
}

function focusEntry() {
  tabButtons.value[currentCategory.value]?.focus();
}

function updateNavLayout(width: number) {
  if (width > 0) {
    isCompactNav.value = width < COMPACT_NAV_THRESHOLD_PX;
  }
}

function inputValue(event: Event): string {
  return (event.target as HTMLInputElement).value;
}

function checkedValue(event: Event): boolean {
  return (event.target as HTMLInputElement).checked;
}

function updateTheme(value: ThemeSetting): void {
  emit("update:theme", value);
}

function updateCodeTheme(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  if (isCodeThemeSetting(value)) {
    emit("update:code-theme", value);
  }
}

function updateBackgroundOpacity(event: Event): void {
  const percent = Number((event.target as HTMLInputElement).value);
  if (Number.isFinite(percent)) {
    emit("update:background", { opacity: percent / 100 });
  }
}

function resetBackgroundOpacity(): void {
  emit("update:background", { opacity: DEFAULT_BACKGROUND_OPACITY });
  backgroundOpacityInput.value?.focus();
}

function updateBackgroundFit(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  if (isBackgroundFit(value)) {
    emit("update:background", { fit: value });
  }
}

function updateBackgroundPosition(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  if (isBackgroundPosition(value)) {
    emit("update:background", { position: value });
  }
}

function handleClearBackground(): void {
  focusPickAfterClear = true;
  emit("clear-background");
}

watch(hasBackgroundImage, async (hasImage) => {
  if (!hasImage && focusPickAfterClear) {
    focusPickAfterClear = false;
    await nextTick();
    backgroundPickButton.value?.focus();
  }
});

watch(
  () => props.backgroundBusy,
  (busy) => {
    if (!busy && hasBackgroundImage.value) {
      focusPickAfterClear = false;
    }
  },
);

onMounted(() => {
  if (rootEl.value !== null) {
    updateNavLayout(rootEl.value.clientWidth);
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry !== undefined) {
          updateNavLayout(entry.contentRect.width);
        }
      });
      resizeObserver.observe(rootEl.value);
    }
  }
  if (props.autoFocus !== false) {
    focusEntry();
  }
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
});

defineExpose({ focusEntry });
</script>

<template>
  <div
    ref="rootEl"
    class="flex h-full min-h-0"
    :class="isCompactNav ? 'flex-col' : 'flex-row'"
    data-settings-view
    :data-settings-layout="isCompactNav ? 'compact' : 'split'"
  >
    <div
      role="tablist"
      :aria-orientation="isCompactNav ? 'horizontal' : 'vertical'"
      aria-label="设置分类"
      data-settings-nav
      class="shrink-0 bg-[var(--nicole-settings-nav-bg)]"
      :class="
        isCompactNav
          ? 'scrollbar-none overflow-x-auto border-b border-[var(--border-subtle)] px-6 py-2'
          : 'w-[176px] border-r border-[var(--border-subtle)] px-2.5 py-5'
      "
      @keydown="handleTablistKeydown"
    >
      <div
        v-if="!isCompactNav"
        class="mb-2.5 px-2.5 text-[12px] font-semibold text-[var(--text-muted)]"
      >
        设置
      </div>
      <div
        :class="
          isCompactNav
            ? 'mx-auto flex w-max min-w-full items-center justify-center gap-1'
            : 'flex flex-col gap-0.5'
        "
      >
        <button
          v-for="cat in categories"
          :id="`settings-tab-${cat.id}`"
          :key="cat.id"
          :ref="
            (el) =>
              setTabButtonRef(cat.id, el as HTMLButtonElement | null)
          "
          type="button"
          role="tab"
          :data-settings-tab="cat.id"
          :aria-selected="currentCategory === cat.id"
          :aria-controls="`settings-panel-${cat.id}`"
          :tabindex="currentCategory === cat.id ? 0 : -1"
          class="focus-ring flex shrink-0 items-center whitespace-nowrap rounded-[var(--radius-control)] transition-colors"
          :class="[
            isCompactNav
              ? 'h-[30px] gap-1.5 px-2.5 text-[12px]'
              : 'h-8 w-full gap-2 px-2.5 text-left text-[13px]',
            currentCategory === cat.id
              ? 'bg-[var(--nicole-selected-row)] font-medium text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]',
          ]"
          @click="selectCategory(cat.id)"
        >
          <AppIcon :name="cat.icon" :size="14" class="shrink-0" />
          <span>{{ cat.label }}</span>
        </button>
      </div>
    </div>

    <div
      ref="paneScroller"
      class="scrollbar-thin min-h-0 min-w-0 flex-1 overflow-y-auto"
      :class="isCompactNav ? 'px-6 py-4' : 'px-8 py-7'"
    >
      <div class="mx-auto w-full max-w-[660px]">
        <section
          v-show="currentCategory === 'appearance'"
          id="settings-panel-appearance"
          role="tabpanel"
          aria-labelledby="settings-tab-appearance"
          data-settings-group="appearance"
          class="motion-enter-settings-pane"
        >
          <header :class="isCompactNav ? 'mb-4' : 'mb-6'">
            <h1 class="m-0 text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
              外观
            </h1>
            <p class="mb-0 mt-1 text-[12px] text-[var(--text-muted)]">
              主题外观、整窗背景图片与界面正文字体
            </p>
          </header>

          <div>
            <h2 class="m-0 mb-3 text-[14px] font-semibold text-[var(--text-primary)]">
              主题
            </h2>
            <div>
              <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <span
                  id="settings-theme-label"
                  class="text-[13px] text-[var(--text-primary)]"
                >
                  外观模式
                </span>
                <div
                  role="radiogroup"
                  aria-labelledby="settings-theme-label"
                  data-settings-theme
                  class="inline-flex flex-wrap items-center gap-0.5 rounded-[var(--radius-control)] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-0.5"
                >
                  <label
                    v-for="option in themeOptions"
                    :key="option.id"
                    :data-theme-option="option.id"
                    class="segmented-option relative flex h-[26px] cursor-pointer items-center whitespace-nowrap rounded-[var(--radius-sm)] px-2.5 text-[12px] transition-colors"
                    :class="
                      theme === option.id
                        ? 'bg-[var(--nicole-selected-row)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    "
                  >
                    <input
                      type="radio"
                      name="settings-theme"
                      class="sr-only"
                      :value="option.id"
                      :checked="theme === option.id"
                      @change="updateTheme(option.id)"
                    />
                    <span>{{ option.label }}</span>
                  </label>
                </div>
              </div>
              <p
                v-if="backgroundThemeHint"
                data-background-theme-hint
                class="mb-0 mt-2 text-[12px] text-[var(--text-muted)]"
              >
                {{ backgroundThemeHint }}
              </p>

              <div class="mt-4 flex flex-wrap items-center justify-between gap-4">
                <label
                  for="settings-code-theme"
                  class="text-[13px] text-[var(--text-primary)]"
                >
                  代码高亮主题
                </label>
                <select
                  id="settings-code-theme"
                  data-settings-code-theme
                  class="field-control focus-ring bg-[var(--surface-subtle)] px-2 py-1 text-[13px]"
                  :value="codeTheme ?? 'default'"
                  @change="updateCodeTheme"
                >
                  <option
                    v-for="option in CODE_THEME_OPTIONS"
                    :key="option.id"
                    :value="option.id"
                  >
                    {{ option.label }}
                  </option>
                </select>
              </div>
              <pre
                class="m-0 mt-3 overflow-x-auto rounded-[var(--radius-control)] border border-[var(--border-subtle)] bg-[var(--reading-code-bg)] px-3.5 py-2.5 font-[family-name:var(--reading-font-mono)] text-[12px] leading-[1.6] text-[var(--text-primary)]"
                data-code-theme-preview
                aria-label="代码高亮主题预览"
              ><code><span class="tok-comment">// 随当前亮暗模式自动切换</span>
<span class="tok-keyword">export</span> <span class="tok-keyword">function</span> <span class="tok-variableName tok-definition">NoteCard</span><span class="tok-punctuation">(</span><span class="tok-variableName tok-definition">meta</span><span class="tok-punctuation">:</span> <span class="tok-typeName">NoteMeta</span><span class="tok-punctuation">)</span> <span class="tok-punctuation">{</span>
  <span class="tok-keyword">return</span> <span class="tok-punctuation">&lt;</span><span class="tok-tagName">article</span> <span class="tok-propertyName">data-lines</span><span class="tok-operator">=</span><span class="tok-punctuation">{</span><span class="tok-number">42</span><span class="tok-punctuation">}</span><span class="tok-punctuation">&gt;</span><span class="tok-punctuation">{</span>meta<span class="tok-punctuation">.</span><span class="tok-propertyName">title</span> <span class="tok-operator">??</span> <span class="tok-string">"Nicole"</span><span class="tok-punctuation">}</span><span class="tok-punctuation">&lt;/</span><span class="tok-tagName">article</span><span class="tok-punctuation">&gt;</span><span class="tok-punctuation">;</span>
<span class="tok-punctuation">}</span></code></pre>
            </div>
          </div>

          <div
            class="mt-6 border-t border-[var(--border-subtle)] pt-6"
            data-settings-background
          >
            <h2 class="m-0 mb-3 text-[14px] font-semibold text-[var(--text-primary)]">
              背景图片
            </h2>

            <div class="flex flex-col gap-4">
              <div class="flex flex-wrap items-center justify-between gap-3">
              <div class="flex min-w-0 items-center gap-3">
                <div
                  v-if="hasBackgroundImage"
                  data-background-preview
                  class="h-9 w-14 shrink-0 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-cover bg-center"
                  :style="{
                    backgroundImage: `url(&quot;${backgroundPreviewUrl}&quot;)`,
                  }"
                  aria-hidden="true"
                ></div>
                <div class="min-w-0">
                  <div class="text-[13px] text-[var(--text-primary)]">
                    整窗背景图
                  </div>
                  <p
                    v-if="hasBackgroundImage"
                    data-background-detected-theme
                    class="mb-0 mt-0.5 text-[12px] text-[var(--text-muted)]"
                  >
                    {{ backgroundCaption }}
                  </p>
                </div>
              </div>
              <div class="flex shrink-0 items-center gap-2">
                <button
                  v-if="hasBackgroundImage"
                  type="button"
                  data-background-clear
                  :disabled="backgroundBusy === true"
                  class="focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] px-2 py-1 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-50"
                  @click="handleClearBackground"
                >
                  清除图片
                </button>
                <button
                  ref="backgroundPickButton"
                  type="button"
                  data-background-pick
                  :disabled="backgroundBusy === true"
                  class="button-secondary focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-2.5 py-1 text-[12px] disabled:cursor-default disabled:opacity-50"
                  @click="emit('pick-background')"
                >
                  {{ hasBackgroundImage ? "更换图片" : "选择图片" }}
                </button>
              </div>
            </div>

            <div v-if="hasBackgroundImage" class="motion-enter-fade flex flex-col gap-4">
              <div>
                <div class="flex items-center justify-between gap-4">
                  <label
                    for="settings-background-opacity"
                    class="text-[13px] text-[var(--text-primary)]"
                  >
                    背景不透明度
                  </label>
                  <div class="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      data-background-opacity-reset
                      :disabled="isDefaultBackgroundOpacity"
                      class="focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] px-2 py-1 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-[var(--text-muted)]"
                      aria-label="背景不透明度恢复默认"
                      @click="resetBackgroundOpacity"
                    >
                      恢复默认
                    </button>
                    <span
                      data-background-opacity-value
                      class="min-w-[3ch] text-right text-[12px] tabular-nums text-[var(--text-muted)]"
                    >
                      {{ backgroundOpacityPercent }}%
                    </span>
                  </div>
                </div>
                <input
                  id="settings-background-opacity"
                  ref="backgroundOpacityInput"
                  type="range"
                  min="5"
                  max="100"
                  step="1"
                  class="focus-ring mt-2 w-full accent-[var(--text-accent)]"
                  :value="backgroundOpacityPercent"
                  @input="updateBackgroundOpacity"
                />
              </div>

              <div class="flex flex-wrap items-center justify-between gap-4">
                <label
                  for="settings-background-fit"
                  class="text-[13px] text-[var(--text-primary)]"
                >
                  显示方式
                </label>
                <select
                  id="settings-background-fit"
                  class="field-control focus-ring bg-[var(--surface-subtle)] px-2 py-1 text-[13px]"
                  :value="resolvedBackground.fit"
                  @change="updateBackgroundFit"
                >
                  <option
                    v-for="option in BACKGROUND_FIT_OPTIONS"
                    :key="option.id"
                    :value="option.id"
                  >
                    {{ option.label }}
                  </option>
                </select>
              </div>

              <div class="flex flex-wrap items-center justify-between gap-4">
                <label
                  for="settings-background-position"
                  class="text-[13px] text-[var(--text-primary)]"
                >
                  对齐位置
                </label>
                <select
                  id="settings-background-position"
                  class="field-control focus-ring bg-[var(--surface-subtle)] px-2 py-1 text-[13px]"
                  :value="resolvedBackground.position"
                  @change="updateBackgroundPosition"
                >
                  <option
                    v-for="option in BACKGROUND_POSITION_OPTIONS"
                    :key="option.id"
                    :value="option.id"
                  >
                    {{ option.label }}
                  </option>
                </select>
              </div>
            </div>
            </div>
          </div>

          <div class="mt-6 border-t border-[var(--border-subtle)] pt-6">
            <h2 class="m-0 mb-3 text-[14px] font-semibold text-[var(--text-primary)]">
              字体
            </h2>

            <div class="flex flex-col gap-4">
              <div>
              <div class="flex items-center justify-between gap-4">
                <label
                  for="settings-ui-font"
                  class="text-[13px] text-[var(--text-primary)]"
                >
                  界面字体
                </label>
                <button
                  type="button"
                  class="focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] px-2 py-1 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                  aria-label="界面字体使用系统默认"
                  @click="emit('update:font', 'ui', '')"
                >
                  系统默认
                </button>
              </div>
              <input
                id="settings-ui-font"
                type="text"
                class="field-control focus-ring mt-1 w-full bg-[var(--surface-subtle)] px-2 py-1 text-[13px]"
                placeholder="系统默认"
                :value="uiFont"
                @input="emit('update:font', 'ui', inputValue($event))"
              />
              <p class="mb-0 mt-1 text-[12px] text-[var(--text-secondary)]">
                界面文字预览 123 ABC
              </p>
            </div>

            <div>
              <div class="flex items-center justify-between gap-4">
                <label
                  for="settings-reading-font"
                  class="text-[13px] text-[var(--text-primary)]"
                >
                  阅读字体
                </label>
                <button
                  type="button"
                  class="focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] px-2 py-1 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                  aria-label="阅读字体使用系统默认"
                  @click="emit('update:font', 'reading', '')"
                >
                  系统默认
                </button>
              </div>
              <input
                id="settings-reading-font"
                type="text"
                class="field-control focus-ring mt-1 w-full bg-[var(--surface-subtle)] px-2 py-1 text-[13px]"
                placeholder="系统默认"
                :value="readingFont"
                @input="emit('update:font', 'reading', inputValue($event))"
              />
              <p
                class="mb-0 mt-1 text-[15px] text-[var(--text-primary)]"
                :style="{ fontFamily: 'var(--reading-font-body)' }"
              >
                阅读字体预览 The quick brown fox
              </p>
            </div>

            <div>
              <div class="flex items-center justify-between gap-4">
                <label
                  for="settings-code-font"
                  class="text-[13px] text-[var(--text-primary)]"
                >
                  代码字体
                </label>
                <button
                  type="button"
                  class="focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] px-2 py-1 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                  aria-label="代码字体使用系统默认"
                  @click="emit('update:font', 'code', '')"
                >
                  系统默认
                </button>
              </div>
              <input
                id="settings-code-font"
                type="text"
                class="field-control focus-ring mt-1 w-full bg-[var(--surface-subtle)] px-2 py-1 text-[13px]"
                placeholder="系统默认"
                :value="codeFont"
                @input="emit('update:font', 'code', inputValue($event))"
              />
              <p
                class="mb-0 mt-1 rounded-[var(--radius-control)] bg-[var(--reading-code-bg)] px-2 py-1 text-[13px] text-[var(--text-primary)]"
                :style="{ fontFamily: 'var(--reading-font-mono)' }"
              >
                const note = "代码字体预览";
              </p>
            </div>
            </div>
          </div>
        </section>

        <section
          v-show="currentCategory === 'file-tree'"
          id="settings-panel-file-tree"
          role="tabpanel"
          aria-labelledby="settings-tab-file-tree"
          data-settings-group="file-tree"
          class="motion-enter-settings-pane"
        >
          <header :class="isCompactNav ? 'mb-4' : 'mb-6'">
            <h1 class="m-0 text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
              文件树
            </h1>
            <p class="mb-0 mt-1 text-[12px] text-[var(--text-muted)]">
              控制工作区侧栏中的文件可见性与后缀显示
            </p>
          </header>

          <div>
            <h2 class="m-0 mb-3 text-[14px] font-semibold text-[var(--text-primary)]">
              显示规则
            </h2>
            <div class="flex flex-col gap-4">
              <div>
                <label class="flex items-center gap-2 text-[13px] text-[var(--text-primary)]">
                  <input
                    type="checkbox"
                    class="focus-ring size-4 shrink-0"
                    :checked="showAllFiles"
                    @change="emit('update:show-all-files', checkedValue($event))"
                  />
                  显示所有文件
                </label>
                <p class="mb-0 mt-1 pl-6 text-[12px] text-[var(--text-muted)]">
                  关闭后仅显示 Markdown 文档与文件夹，已打开的非 Markdown 标签页不受影响
                </p>
              </div>
              <div>
                <label
                  class="flex items-center gap-2 text-[13px]"
                  :class="
                    showAllFiles
                      ? 'text-[var(--text-muted)]'
                      : 'text-[var(--text-primary)]'
                  "
                >
                  <input
                    type="checkbox"
                    class="focus-ring size-4 shrink-0"
                    :checked="hideMarkdownExtension"
                    :disabled="showAllFiles"
                    @change="
                      emit(
                        'update:hide-markdown-extension',
                        checkedValue($event),
                      )
                    "
                  />
                  隐藏 .md 后缀
                </label>
                <p class="mb-0 mt-1 pl-6 text-[12px] text-[var(--text-muted)]">
                  仅在取消“显示所有文件”后可用并生效，同时作用于文件树与标签页名称，不改变真实路径
                </p>
              </div>
            </div>
          </div>
        </section>

        <section
          v-show="currentCategory === 'editing'"
          id="settings-panel-editing"
          role="tabpanel"
          aria-labelledby="settings-tab-editing"
          data-settings-group="editing"
          class="motion-enter-settings-pane"
        >
          <header :class="isCompactNav ? 'mb-4' : 'mb-6'">
            <h1 class="m-0 text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
              编辑与写作
            </h1>
            <p class="mb-0 mt-1 text-[12px] text-[var(--text-muted)]">
              格式工具栏、slash 命令、专注打字机、排版尺寸与自定义阅读 CSS
            </p>
          </header>

          <div>
            <h2 class="m-0 mb-3 text-[14px] font-semibold text-[var(--text-primary)]">
              工具栏与命令
            </h2>
            <div class="flex flex-col gap-4">
              <label class="flex items-center gap-2 text-[13px] text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  class="focus-ring size-4 shrink-0"
                  :checked="formatToolbarVisible"
                  @change="
                    emit(
                      'update:format-toolbar-visible',
                      checkedValue($event),
                    )
                  "
                />
                显示格式工具栏
              </label>
              <fieldset class="m-0 border-0 p-0">
                <legend class="p-0 text-[13px] text-[var(--text-primary)]">
                  slash 命令
                </legend>
                <div class="mt-2 flex flex-wrap gap-x-5 gap-y-2">
                  <label
                    v-for="slashMode in slashModes"
                    :key="slashMode.id"
                    class="flex items-center gap-2 text-[13px] text-[var(--text-primary)]"
                  >
                    <input
                      type="checkbox"
                      class="focus-ring size-4 shrink-0"
                      :checked="slashEnabled[slashMode.id]"
                      :data-slash-mode="slashMode.id"
                      @change="
                        emit(
                          'update:slash-enabled',
                          slashMode.id,
                          checkedValue($event),
                        )
                      "
                    />
                    {{ slashMode.label }}
                  </label>
                </div>
              </fieldset>
            </div>
          </div>

          <WritingSettings
            :value="resolvedWritingPreferences"
            @update="emit('update:writing-preferences', $event)"
          />
        </section>

        <section
          v-show="currentCategory === 'shortcuts'"
          id="settings-panel-shortcuts"
          role="tabpanel"
          aria-labelledby="settings-tab-shortcuts"
          data-settings-group="shortcuts"
          class="motion-enter-settings-pane"
        >
          <header :class="isCompactNav ? 'mb-4' : 'mb-6'">
            <h1 class="m-0 text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
              快捷键
            </h1>
            <p class="mb-0 mt-1 text-[12px] leading-relaxed text-[var(--text-muted)]">
              点击快捷键即可直接按下组合键录制；按 Backspace 清空，按 Esc 取消。设置入口与标签页导航保留默认键位。
            </p>
          </header>

          <ShortcutSettings
            :keybindings="resolvedWritingPreferences.keybindings"
            :platform="platform"
            :active="currentCategory === 'shortcuts'"
            @update="emit('update:writing-preferences', $event)"
            @recording-change="emit('shortcut-recording-change', $event)"
          />
        </section>

        <section
          v-show="currentCategory === 'about'"
          id="settings-panel-about"
          role="tabpanel"
          aria-labelledby="settings-tab-about"
          data-settings-group="about"
          class="motion-enter-settings-pane"
        >
          <header :class="isCompactNav ? 'mb-4' : 'mb-6'">
            <h1 class="m-0 text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
              关于
            </h1>
            <p class="mb-0 mt-1 text-[12px] text-[var(--text-muted)]">
              应用版本信息与更新检查
            </p>
          </header>

          <div class="flex items-center gap-4 py-2">
            <img
              :src="brandMark"
              alt=""
              aria-hidden="true"
              width="48"
              height="48"
              draggable="false"
              class="block size-12 shrink-0"
            />
            <div>
              <div class="text-[15px] font-semibold text-[var(--text-primary)]">
                Nicole
              </div>
              <div class="mt-0.5 flex items-baseline gap-2 text-[12px] text-[var(--text-muted)]">
                <span>版本</span>
                <span class="tabular-nums" data-settings-version>
                  {{ displayVersion }}
                </span>
              </div>
            </div>
          </div>

          <div class="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border-subtle)] pt-6">
            <div>
              <div class="text-[13px] text-[var(--text-primary)]">应用更新</div>
              <p class="mb-0 mt-0.5 text-[12px] text-[var(--text-muted)]">
                检查是否有新的可用版本
              </p>
            </div>
            <button
              type="button"
              class="button-secondary focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
              data-check-for-updates
              @click="emit('check-for-updates')"
            >
              检查更新
            </button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>
