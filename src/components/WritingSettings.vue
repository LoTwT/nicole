<script setup lang="ts">
import { ref, watch } from "vue";
import {
  compileReadingCSS,
  defaultWritingTypographyPreferences,
  type WritingPreferences,
} from "../app/writing-preferences";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{
  value: WritingPreferences;
}>();

const emit = defineEmits<{
  update: [patch: Partial<WritingPreferences>];
}>();

const cssDraft = ref(props.value.customCss);
const cssError = ref<string | null>(
  compileReadingCSS(props.value.customCss).error,
);

watch(
  () => props.value.customCss,
  (value) => {
    cssDraft.value = value;
    cssError.value = compileReadingCSS(value).error;
  },
);

function applyCSS() {
  const compiled = compileReadingCSS(cssDraft.value);
  cssError.value = compiled.error;
  if (!compiled.error) emit("update", { customCss: cssDraft.value });
}

const numericFields = [
  {
    key: "fontSize" as const,
    label: "正文字号（px）",
    min: 12,
    max: 36,
    step: 1,
  },
  {
    key: "lineHeight" as const,
    label: "正文行距",
    min: 1.2,
    max: 2.4,
    step: 0.1,
  },
  {
    key: "contentWidth" as const,
    label: "正文宽度（ch）",
    min: 40,
    max: 100,
    step: 1,
  },
];
</script>

<template>
  <div
    class="mt-6 border-t border-[var(--border-subtle)] pt-6 text-[13px] text-[var(--text-primary)]"
    data-writing-settings
  >
    <div>
      <h2 class="m-0 mb-3 text-[14px] font-semibold text-[var(--text-primary)]">
        长文写作
      </h2>
      <div class="flex flex-col gap-3">
        <label class="flex items-center gap-2">
          <input
            type="checkbox"
            class="focus-ring size-4 shrink-0"
            :checked="value.focusMode"
            @change="
              emit('update', {
                focusMode: ($event.target as HTMLInputElement).checked,
              })
            "
          />
          专注模式：突出当前段落
        </label>
        <label class="flex items-center gap-2">
          <input
            type="checkbox"
            class="focus-ring size-4 shrink-0"
            :checked="value.typewriterMode"
            @change="
              emit('update', {
                typewriterMode: ($event.target as HTMLInputElement).checked,
              })
            "
          />
          打字机模式：输入位置保持居中
        </label>
        <div>
          <label class="flex items-center gap-2">
            <input
              type="checkbox"
              class="focus-ring size-4 shrink-0"
              data-cjk-typography
              :checked="value.cjkTypography"
              @change="
                emit('update', {
                  cjkTypography: ($event.target as HTMLInputElement).checked,
                })
              "
            />
            中文排版优化
          </label>
          <p class="mb-0 mt-1 pl-6 text-[12px] text-[var(--text-muted)]">
            在只读对照预览和导出 HTML/PDF 中启用中英文视觉间距与上下文标点挤压，不改写 Markdown 源码
          </p>
        </div>
      </div>
    </div>

    <div class="mt-6 border-t border-[var(--border-subtle)] pt-6">
      <h2 class="m-0 mb-3 text-[14px] font-semibold text-[var(--text-primary)]">
        阅读排版
      </h2>
      <div class="flex flex-col gap-4">
        <label
          v-for="field in numericFields"
          :key="field.key"
          class="flex flex-wrap items-center justify-between gap-3"
        >
          <span>{{ field.label }}</span>
          <input
            type="number"
            class="field-control focus-ring w-24 bg-[var(--surface-subtle)] px-2 py-1 tabular-nums"
            :min="field.min"
            :max="field.max"
            :step="field.step"
            :value="value[field.key]"
            @change="
              emit('update', {
                [field.key]: Number(($event.target as HTMLInputElement).value),
              })
            "
          />
        </label>
        <div class="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            class="button-secondary focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
            data-reset-writing-typography
            @click="emit('update', defaultWritingTypographyPreferences())"
          >
            恢复写作排版默认值
          </button>
          <span class="text-[12px] text-[var(--text-muted)]">
            仅重置以上 6 项写作与排版参数，不清空自定义快捷键或 CSS
          </span>
        </div>
      </div>
    </div>

    <div class="mt-6 border-t border-[var(--border-subtle)] pt-6">
      <h2 class="m-0 mb-3 text-[14px] font-semibold text-[var(--text-primary)]">
        自定义阅读 CSS
      </h2>
      <details
        class="group rounded-[var(--radius-card)] border border-[var(--border-default)] p-4"
      >
        <summary
          class="focus-ring flex cursor-pointer list-none items-center gap-1.5 rounded-[var(--radius-control)] font-semibold [&::-webkit-details-marker]:hidden"
        >
          <AppIcon
            name="chevron-right"
            :size="14"
            class="shrink-0 text-[var(--text-muted)] transition-transform group-open:rotate-90"
          />
          自定义阅读 CSS
        </summary>
        <p
          class="mb-3 mt-2 text-[12px] leading-relaxed text-[var(--text-secondary)]"
        >
          只作用于正文与对照阅读区，支持文字、颜色、边框和间距。不支持外部资源、at-rule、嵌套与布局属性。
        </p>
        <textarea
          v-model="cssDraft"
          aria-label="自定义阅读 CSS"
          spellcheck="false"
          rows="7"
          class="field-control focus-ring w-full bg-[var(--surface-subtle)] p-2 font-mono"
          placeholder=".cm-content { color: #544b48; }"
        />
        <p
          v-if="cssError"
          role="alert"
          class="motion-enter-popover mb-0 mt-2 text-[12px] text-[var(--status-danger-fg)]"
        >
          {{ cssError }}
        </p>
        <div class="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            class="button-secondary focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
            @click="applyCSS"
          >
            应用 CSS
          </button>
          <button
            type="button"
            class="button-secondary focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
            @click="
              cssDraft = '';
              cssError = null;
              emit('update', { customCss: '' });
            "
          >
            清除 CSS
          </button>
        </div>
      </details>
    </div>
  </div>
</template>
