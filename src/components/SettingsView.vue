<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";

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
import type { AppPlatform } from "../app/platform";
import type { FontField, SlashMode } from "../app/settings-display";
import {
  defaultWritingPreferences,
  type WritingPreferences,
} from "../app/writing-preferences";
import type { ThemeSetting } from "../services/backend";
import ShortcutSettings from "./ShortcutSettings.vue";
import WritingSettings from "./WritingSettings.vue";

const props = defineProps<{
  platform: AppPlatform;
  version?: string | null;
  writingPreferences?: WritingPreferences;
  theme: ThemeSetting;
  background?: NormalizedBackgroundSettings;
  backgroundBusy?: boolean;
  uiFont: string;
  readingFont: string;
  codeFont: string;
  showAllFiles: boolean;
  hideMarkdownExtension: boolean;
  formatToolbarVisible: boolean;
  slashEnabled: Readonly<Record<SlashMode, boolean>>;
}>();

const emit = defineEmits<{
  "update:writing-preferences": [patch: Partial<WritingPreferences>];
  "update:theme": [theme: ThemeSetting];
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

const displayVersion = computed(() => {
  const trimmed = props.version?.trim();
  return trimmed ? trimmed : "未知";
});

const themeSelect = ref<HTMLSelectElement | null>(null);
const backgroundPickButton = ref<HTMLButtonElement | null>(null);
const backgroundOpacityInput = ref<HTMLInputElement | null>(null);
let focusPickAfterClear = false;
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

const slashModes: readonly { id: SlashMode; label: string }[] = [
  { id: "live", label: "实时预览" },
  { id: "immersive", label: "沉浸" },
  { id: "source", label: "源码" },
];

function inputValue(event: Event): string {
  return (event.target as HTMLInputElement).value;
}

function checkedValue(event: Event): boolean {
  return (event.target as HTMLInputElement).checked;
}

function updateTheme(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  if (
    value === "system" ||
    value === "light" ||
    value === "dark" ||
    value === "background"
  ) {
    emit("update:theme", value);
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
  themeSelect.value?.focus();
});
</script>

<template>
  <div class="h-full overflow-y-auto" data-settings-view>
    <div class="mx-auto w-full max-w-[720px] px-6 py-8">
      <h1 class="m-0 text-[20px] font-semibold text-[var(--text-primary)]">
        设置
      </h1>

      <section
        class="mt-7"
        aria-labelledby="settings-appearance"
        data-settings-group="appearance"
      >
        <h2
          id="settings-appearance"
          class="m-0 text-[13px] font-semibold text-[var(--text-primary)]"
        >
          外观
        </h2>
        <div class="mt-3 space-y-4">
          <div>
            <div class="flex items-center justify-between gap-4">
              <label for="settings-theme" class="text-[13px] text-[var(--text-primary)]">
                主题
              </label>
              <select
                id="settings-theme"
                ref="themeSelect"
                class="focus-ring rounded-[var(--radius-control)] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-1 text-[13px] text-[var(--text-primary)]"
                :value="theme"
                @change="updateTheme"
              >
                <option value="system">跟随系统</option>
                <option value="light">亮色</option>
                <option value="dark">暗色</option>
                <option value="background">跟随背景图</option>
              </select>
            </div>
            <p
              v-if="backgroundThemeHint"
              data-background-theme-hint
              class="mb-0 mt-1 text-[12px] text-[var(--text-muted)]"
            >
              {{ backgroundThemeHint }}
            </p>
          </div>

          <div class="space-y-3" data-settings-background>
            <div class="flex items-center justify-between gap-4">
              <span class="text-[13px] text-[var(--text-primary)]">
                背景图片
              </span>
              <div class="flex items-center gap-2">
                <button
                  v-if="hasBackgroundImage"
                  type="button"
                  data-background-clear
                  :disabled="backgroundBusy === true"
                  class="focus-ring rounded-[var(--radius-control)] px-2 py-1 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-50"
                  @click="handleClearBackground"
                >
                  清除图片
                </button>
                <button
                  ref="backgroundPickButton"
                  type="button"
                  data-background-pick
                  :disabled="backgroundBusy === true"
                  class="button-secondary focus-ring rounded-[var(--radius-control)] border px-2.5 py-1 text-[12px] disabled:cursor-default disabled:opacity-50"
                  @click="emit('pick-background')"
                >
                  {{ hasBackgroundImage ? "更换图片" : "选择图片" }}
                </button>
              </div>
            </div>

            <template v-if="hasBackgroundImage">
              <div class="flex items-center gap-3">
                <div
                  data-background-preview
                  class="h-9 w-14 shrink-0 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-cover bg-center"
                  :style="{
                    backgroundImage: `url(&quot;${backgroundPreviewUrl}&quot;)`,
                  }"
                  aria-hidden="true"
                ></div>
                <span
                  v-if="backgroundDetectedLabel"
                  data-background-detected-theme
                  class="text-[12px] text-[var(--text-muted)]"
                >
                  {{ backgroundDetectedLabel }}
                </span>
              </div>

              <div>
                <div class="flex items-center justify-between gap-4">
                  <label
                    for="settings-background-opacity"
                    class="text-[13px] text-[var(--text-primary)]"
                  >
                    背景不透明度
                  </label>
                  <div class="flex items-center gap-2">
                    <button
                      type="button"
                      data-background-opacity-reset
                      :disabled="isDefaultBackgroundOpacity"
                      class="focus-ring rounded-[var(--radius-control)] px-2 py-1 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-[var(--text-muted)]"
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
                  class="focus-ring mt-1.5 w-full accent-[var(--text-accent)]"
                  :value="backgroundOpacityPercent"
                  @input="updateBackgroundOpacity"
                />
              </div>

              <div class="flex items-center justify-between gap-4">
                <label
                  for="settings-background-fit"
                  class="text-[13px] text-[var(--text-primary)]"
                >
                  显示方式
                </label>
                <select
                  id="settings-background-fit"
                  class="focus-ring rounded-[var(--radius-control)] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-1 text-[13px] text-[var(--text-primary)]"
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

              <div class="flex items-center justify-between gap-4">
                <label
                  for="settings-background-position"
                  class="text-[13px] text-[var(--text-primary)]"
                >
                  对齐位置
                </label>
                <select
                  id="settings-background-position"
                  class="focus-ring rounded-[var(--radius-control)] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-1 text-[13px] text-[var(--text-primary)]"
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
            </template>
          </div>

          <div>
            <div class="flex items-center justify-between gap-4">
              <label for="settings-ui-font" class="text-[13px] text-[var(--text-primary)]">
                界面字体
              </label>
              <button
                type="button"
                class="focus-ring rounded-[var(--radius-control)] px-2 py-1 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                aria-label="界面字体使用系统默认"
                @click="emit('update:font', 'ui', '')"
              >
                系统默认
              </button>
            </div>
            <input
              id="settings-ui-font"
              type="text"
              class="focus-ring mt-1 w-full rounded-[var(--radius-control)] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-1 text-[13px] text-[var(--text-primary)]"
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
                class="focus-ring rounded-[var(--radius-control)] px-2 py-1 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                aria-label="阅读字体使用系统默认"
                @click="emit('update:font', 'reading', '')"
              >
                系统默认
              </button>
            </div>
            <input
              id="settings-reading-font"
              type="text"
              class="focus-ring mt-1 w-full rounded-[var(--radius-control)] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-1 text-[13px] text-[var(--text-primary)]"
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
                class="focus-ring rounded-[var(--radius-control)] px-2 py-1 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                aria-label="代码字体使用系统默认"
                @click="emit('update:font', 'code', '')"
              >
                系统默认
              </button>
            </div>
            <input
              id="settings-code-font"
              type="text"
              class="focus-ring mt-1 w-full rounded-[var(--radius-control)] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-1 text-[13px] text-[var(--text-primary)]"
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
      </section>

      <section
        class="mt-7"
        aria-labelledby="settings-file-tree"
        data-settings-group="file-tree"
      >
        <h2
          id="settings-file-tree"
          class="m-0 text-[13px] font-semibold text-[var(--text-primary)]"
        >
          文件树
        </h2>
        <div class="mt-3 space-y-3">
          <label class="flex items-center gap-2 text-[13px] text-[var(--text-primary)]">
            <input
              type="checkbox"
              class="focus-ring size-4"
              :checked="showAllFiles"
              @change="emit('update:show-all-files', checkedValue($event))"
            />
            显示所有文件
          </label>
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
              class="focus-ring size-4"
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
        </div>
      </section>

      <section
        class="mt-7"
        aria-labelledby="settings-editing"
        data-settings-group="editing"
      >
        <h2
          id="settings-editing"
          class="m-0 text-[13px] font-semibold text-[var(--text-primary)]"
        >
          编辑
        </h2>
        <div class="mt-3 space-y-3">
          <label class="flex items-center gap-2 text-[13px] text-[var(--text-primary)]">
            <input
              type="checkbox"
              class="focus-ring size-4"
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
            <div class="mt-2 space-y-2 pl-1">
              <label
                v-for="slashMode in slashModes"
                :key="slashMode.id"
                class="flex items-center gap-2 text-[13px] text-[var(--text-primary)]"
              >
                <input
                  type="checkbox"
                  class="focus-ring size-4"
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
          <WritingSettings
            :value="resolvedWritingPreferences"
            @update="emit('update:writing-preferences', $event)"
          />
        </div>
      </section>

      <ShortcutSettings
        :keybindings="resolvedWritingPreferences.keybindings"
        :platform="platform"
        @update="emit('update:writing-preferences', $event)"
        @recording-change="emit('shortcut-recording-change', $event)"
      />

      <section
        class="mt-7"
        aria-labelledby="settings-about"
        data-settings-group="about"
      >
        <h2
          id="settings-about"
          class="m-0 text-[13px] font-semibold text-[var(--text-primary)]"
        >
          关于
        </h2>
        <div class="mt-3 flex items-center justify-between gap-4">
          <div class="flex items-baseline gap-2 text-[13px]">
            <span class="text-[var(--text-primary)]">版本</span>
            <span
              class="tabular-nums text-[var(--text-muted)]"
              data-settings-version
            >
              {{ displayVersion }}
            </span>
          </div>
          <button
            type="button"
            class="button-secondary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
            data-check-for-updates
            @click="emit('check-for-updates')"
          >
            检查更新
          </button>
        </div>
      </section>
    </div>
  </div>
</template>
