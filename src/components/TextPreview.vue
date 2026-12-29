<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";

import type { AppPlatform } from "../app/platform";
import type { OpenPolicy } from "../app/tabs";
import { useTextPreviewLoader } from "../app/use-text-preview";
import { highlightCodeLines } from "../editor/rendering/code-lines";
import PreviewShell from "./PreviewShell.vue";

const PLAIN_TEXT_NAMES = new Set([
  "license",
  "copying",
  "notice",
  "authors",
  "changelog",
]);

const props = defineProps<{
  path: string;
  name: string;
  size: number;
  folder: string;
  generation: number;
  revision: number;
  platform: AppPlatform;
  missing?: boolean;
  openPolicy?: OpenPolicy;
  wordWrap: boolean;
}>();

const emit = defineEmits<{
  "open-default": [];
  reveal: [];
  "update:word-wrap": [value: boolean];
  notice: [message: string, tone?: "success" | "danger" | "muted"];
  settled: [];
  "meta-update": [payload: { size: number; openPolicy: OpenPolicy }];
}>();

const shellRef = ref<InstanceType<typeof PreviewShell> | null>(null);
const scrollerEl = computed(() => shellRef.value?.scrollerEl ?? null);
const contentEl = ref<HTMLDivElement | null>(null);
const placeholderRef = computed(() => shellRef.value?.placeholderRef ?? null);
const displayContent = shallowRef("");
const renderedLines = shallowRef<readonly string[]>([]);
const detectedLanguage = ref<string | null>(null);

const isPlainTextDocument = computed(() => {
  const lower = props.name.toLowerCase();
  return lower.endsWith(".txt") || PLAIN_TEXT_NAMES.has(lower);
});

const {
  state,
  effectiveSize,
  effectiveOpenPolicy,
  rawContent,
  sizeLabel,
  isOpenBlocked,
  fallbackReason,
  copyAll,
  handleOpenDefault,
  handleKeydown,
  focusCanvas,
} = useTextPreviewLoader({
  props,
  defaultPolicy: "confirm",
  binaryReason: "此文件为二进制内容，无法以文本预览",
  scrollerEl,
  contentEl,
  placeholderRef,
  onReset: () => {
    displayContent.value = "";
    renderedLines.value = [];
    detectedLanguage.value = null;
  },
  onContent: async (content, signal, isCurrent) => {
    if (content === "") {
      displayContent.value = "";
      renderedLines.value = [];
      detectedLanguage.value = null;
      return false;
    }
    const stripped = content.endsWith("\n") ? content.slice(0, -1) : content;
    displayContent.value = stripped;
    if (isPlainTextDocument.value) {
      renderedLines.value = stripped.split("\n");
      detectedLanguage.value = null;
      return false;
    }
    const highlighted = await highlightCodeLines(stripped, props.name, signal);
    if (!isCurrent()) return false;
    renderedLines.value = highlighted.lines;
    detectedLanguage.value = highlighted.language;
    return true;
  },
  onEmit: {
    openDefault: () => emit("open-default"),
    notice: (message, tone) => emit("notice", message, tone),
    settled: () => emit("settled"),
    metaUpdate: (payload) => emit("meta-update", payload),
  },
});

const lineCount = computed(() =>
  rawContent.value === "" ? 0 : renderedLines.value.length,
);

const gutterWidth = computed(
  () => `${Math.max(2, String(lineCount.value).length) * 0.65 + 1}rem`,
);

const typeLabel = computed(() => {
  if (detectedLanguage.value) return detectedLanguage.value;
  if (isPlainTextDocument.value) return "纯文本";
  const dot = props.name.lastIndexOf(".");
  return dot > 0 ? props.name.slice(dot + 1).toUpperCase() : "文本";
});

const metadataTitle = computed(
  () => `${typeLabel.value} · ${lineCount.value} 行 · ${sizeLabel.value} · ${props.path}`,
);

defineExpose({ focusCanvas });
</script>

<template>
  <PreviewShell
    ref="shellRef"
    root-attr="text"
    :name="name"
    :size="effectiveSize"
    :size-label="sizeLabel"
    :folder="folder"
    :platform="platform"
    :missing="missing"
    :open-policy="effectiveOpenPolicy"
    :state="state"
    :fallback-reason="fallbackReason"
    :metadata-title="metadataTitle"
    :is-open-blocked="isOpenBlocked"
    :scroller-aria-label="`文本预览 ${name}`"
    @open-default="handleOpenDefault"
    @reveal="emit('reveal')"
    @settled="emit('settled')"
    @copy="copyAll"
    @keydown="handleKeydown"
  >
    <template #meta>
      <span
        class="hidden shrink-0 text-[var(--text-secondary)] @[580px]:inline"
        data-text-preview-language
      >
        {{ typeLabel }}
      </span>
      <span aria-hidden="true" class="hidden shrink-0 @[580px]:inline">·</span>
      <span v-if="state === 'ok'" class="shrink-0 tabular-nums" data-text-preview-lines>
        {{ lineCount }} 行
      </span>
      <span v-if="state === 'ok'" aria-hidden="true" class="shrink-0">·</span>
    </template>

    <template #actions>
      <button
        type="button"
        class="focus-ring h-6 rounded-[var(--radius-control)] px-2 text-[12px] transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        :class="
          wordWrap
            ? 'bg-[var(--surface-subtle)] text-[var(--text-primary)]'
            : 'text-[var(--text-muted)]'
        "
        :aria-pressed="wordWrap"
        data-text-preview-wrap
        @click="emit('update:word-wrap', !wordWrap)"
      >
        自动换行
      </button>
    </template>

    <div
      v-if="rawContent === ''"
      class="grid h-full place-items-center text-[13px] text-[var(--text-muted)]"
      data-text-preview-empty
    >
      空文件
    </div>
    <div
      v-else-if="isPlainTextDocument"
      ref="contentEl"
      class="px-6 py-5 text-[14px] leading-[1.7] text-[var(--text-primary)]"
      :class="
        wordWrap
          ? 'mx-auto max-w-[var(--reading-measure,76ch)] whitespace-pre-wrap break-words'
          : 'w-max min-w-full whitespace-pre'
      "
      data-text-preview-plain
    >
      {{ displayContent }}
    </div>
    <div
      v-else
      ref="contentEl"
      class="px-4 py-4 font-[family-name:var(--reading-font-mono)] text-[13px] leading-[1.6] text-[var(--text-primary)]"
      :class="wordWrap ? 'min-w-full' : 'w-max min-w-full'"
      :style="{ '--text-preview-gutter': gutterWidth }"
      data-text-preview-code
    >
      <div
        v-for="(lineHtml, index) in renderedLines"
        :key="index"
        class="text-preview-line"
        :data-line="index + 1"
      >
        <span
          class="min-w-0"
          :class="wordWrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre'"
          v-html="lineHtml || '\n'"
        ></span>
      </div>
    </div>
  </PreviewShell>
</template>
