<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
} from "vue";

import { revealLabel, type AppPlatform } from "../app/platform";
import type { OpenPolicy } from "../app/tabs";
import { highlightCodeLines } from "../editor/rendering/code-lines";
import { readPreviewText } from "../services/backend";
import { copyText } from "../services/clipboard";
import NonMarkdownPlaceholder from "./NonMarkdownPlaceholder.vue";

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

const scrollerEl = ref<HTMLDivElement | null>(null);
const contentEl = ref<HTMLDivElement | null>(null);
const placeholderRef = ref<{ focusCanvas: () => void } | null>(null);

const state = ref<
  "loading" | "ok" | "tooLarge" | "binary" | "invalidUtf8" | "unsupported" | "error"
>("loading");
const effectiveSize = ref(props.size);
const effectiveOpenPolicy = ref<OpenPolicy>(props.openPolicy ?? "confirm");
const rawContent = shallowRef("");
const displayContent = shallowRef("");
const renderedLines = shallowRef<readonly string[]>([]);
const detectedLanguage = ref<string | null>(null);

let loadSequence = 0;
let activeAbort: AbortController | null = null;

const isPlainTextDocument = computed(() => {
  const lower = props.name.toLowerCase();
  return (
    lower.endsWith(".txt") ||
    PLAIN_TEXT_NAMES.has(lower)
  );
});

const sizeLabel = computed(() => {
  const size = effectiveSize.value;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
});

const lineCount = computed(() => {
  if (rawContent.value === "") return 0;
  return renderedLines.value.length;
});

const gutterWidth = computed(() => {
  const digits = Math.max(2, String(lineCount.value).length);
  return `${digits * 0.65 + 1}rem`;
});

const typeLabel = computed(() => {
  if (detectedLanguage.value) return detectedLanguage.value;
  if (isPlainTextDocument.value) return "纯文本";
  const dot = props.name.lastIndexOf(".");
  return dot > 0 ? props.name.slice(dot + 1).toUpperCase() : "文本";
});

const metadataTitle = computed(
  () => `${typeLabel.value} · ${lineCount.value} 行 · ${sizeLabel.value} · ${props.path}`,
);

const isOpenBlocked = computed(() => effectiveOpenPolicy.value === "blocked");

const fallbackReason = computed(() => {
  switch (state.value) {
    case "tooLarge":
      return "文件体积超过 512 KB，请使用默认应用打开查看";
    case "binary":
      return "此文件为二进制内容，无法以文本预览";
    case "invalidUtf8":
      return "暂不支持非 UTF-8 编码文本";
    case "error":
      return "无法读取这个文件";
    default:
      return "无法预览此类型的文件";
  }
});

function normalizePolicy(value: string | undefined): OpenPolicy {
  if (value === "direct" || value === "blocked" || value === "confirm") {
    return value;
  }
  return props.openPolicy ?? "confirm";
}

function abortPending() {
  activeAbort?.abort();
  activeAbort = null;
}

async function loadContent() {
  abortPending();
  if (/\.md$/i.test(props.path)) {
    return;
  }
  const sequence = ++loadSequence;
  effectiveSize.value = props.size;
  effectiveOpenPolicy.value = props.openPolicy ?? "confirm";

  if (props.missing) {
    rawContent.value = "";
    displayContent.value = "";
    renderedLines.value = [];
    detectedLanguage.value = null;
    state.value = "error";
    emit("settled");
    return;
  }

  state.value = "loading";
  const controller = new AbortController();
  activeAbort = controller;

  try {
    const result = await readPreviewText(props.path, props.generation);
    if (sequence !== loadSequence || controller.signal.aborted) {
      return;
    }
    const policy = normalizePolicy(result.openPolicy);
    effectiveSize.value = result.size;
    effectiveOpenPolicy.value = policy;
    emit("meta-update", { size: result.size, openPolicy: policy });

    if (result.status !== "ok") {
      rawContent.value = "";
      displayContent.value = "";
      renderedLines.value = [];
      detectedLanguage.value = null;
      if (
        result.status === "tooLarge" ||
        result.status === "binary" ||
        result.status === "invalidUtf8" ||
        result.status === "unsupported"
      ) {
        state.value = result.status;
      } else {
        state.value = "unsupported";
      }
      emit("settled");
      return;
    }

    rawContent.value = result.content;
    if (result.content === "") {
      displayContent.value = "";
      renderedLines.value = [];
      detectedLanguage.value = null;
      state.value = "ok";
      emit("settled");
      return;
    }

    const stripped = result.content.endsWith("\n")
      ? result.content.slice(0, -1)
      : result.content;
    displayContent.value = stripped;

    if (isPlainTextDocument.value) {
      renderedLines.value = stripped.split("\n");
      detectedLanguage.value = null;
      state.value = "ok";
      emit("settled");
      return;
    }

    const highlighted = await highlightCodeLines(
      stripped,
      props.name,
      controller.signal,
    );
    if (sequence !== loadSequence || controller.signal.aborted) {
      return;
    }
    renderedLines.value = highlighted.lines;
    detectedLanguage.value = highlighted.language;
    state.value = "ok";
    await nextTick();
    emit("settled");
  } catch {
    if (sequence !== loadSequence || controller.signal.aborted) {
      return;
    }
    rawContent.value = "";
    displayContent.value = "";
    renderedLines.value = [];
    detectedLanguage.value = null;
    state.value = "error";
    emit("settled");
  }
}

async function copyAll() {
  if (await copyText(rawContent.value)) {
    emit("notice", "已复制全文", "success");
  } else {
    emit("notice", "复制失败", "danger");
  }
}

function handleOpenDefault() {
  if (isOpenBlocked.value) {
    emit("notice", "此文件为可执行或脚本类型，已禁用直接打开", "muted");
    return;
  }
  emit("open-default");
}

function handleKeydown(event: KeyboardEvent) {
  if (
    event.isComposing ||
    event.keyCode === 229 ||
    event.altKey ||
    event.shiftKey
  ) {
    return;
  }
  const mod = props.platform === "macos" ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (mod && event.key.toLowerCase() === "a") {
    const target = contentEl.value;
    if (!target) return;
    event.preventDefault();
    const selection = window.getSelection();
    if (selection) {
      selection.selectAllChildren(target);
    }
  }
}

function focusCanvas() {
  if (scrollerEl.value) {
    scrollerEl.value.focus({ preventScroll: true });
  } else {
    placeholderRef.value?.focusCanvas();
  }
}

defineExpose({ focusCanvas });

watch(
  () => [props.path, props.generation, props.revision, props.missing] as const,
  ([nextPath], previous) => {
    if (previous && previous[0] !== nextPath) {
      scrollerEl.value?.scrollTo?.(0, 0);
    }
    void loadContent();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  abortPending();
  rawContent.value = "";
  displayContent.value = "";
  renderedLines.value = [];
});
</script>

<template>
  <NonMarkdownPlaceholder
    v-if="missing || (state !== 'loading' && state !== 'ok')"
    ref="placeholderRef"
    :name="name"
    :size="effectiveSize"
    :folder="folder"
    :platform="platform"
    :missing="missing"
    :open-policy="effectiveOpenPolicy"
    :reason="fallbackReason"
    @open-default="emit('open-default')"
    @reveal="emit('reveal')"
    @settled="emit('settled')"
  />
  <div
    v-else
    class="flex h-full min-h-0 flex-col"
    data-text-preview
    @keydown="handleKeydown"
  >
    <div
      class="@container flex h-9 shrink-0 select-none items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--nicole-toolbar-bg)] px-3 text-[12px] text-[var(--text-muted)]"
      data-text-preview-toolbar
    >
      <div class="flex min-w-0 items-center gap-1.5" :title="metadataTitle">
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
        <span class="shrink-0 tabular-nums" data-text-preview-size>{{ sizeLabel }}</span>
        <span
          v-if="folder"
          aria-hidden="true"
          class="hidden shrink-0 @[720px]:inline"
        >
          ·
        </span>
        <span
          v-if="folder"
          class="hidden min-w-0 truncate @[720px]:inline"
          :title="folder"
        >
          {{ folder }}
        </span>
      </div>

      <div class="flex shrink-0 items-center gap-1.5">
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
        <button
          type="button"
          class="button-secondary focus-ring h-6 rounded-[var(--radius-control)] border px-2 text-[12px] disabled:cursor-default disabled:opacity-40"
          :disabled="state !== 'ok'"
          data-text-preview-copy
          @click="copyAll"
        >
          复制全文
        </button>
        <button
          type="button"
          class="button-secondary focus-ring h-6 rounded-[var(--radius-control)] border px-2 text-[12px] @[640px]:px-2.5"
          :class="isOpenBlocked ? 'cursor-default opacity-40' : ''"
          :aria-disabled="isOpenBlocked ? 'true' : undefined"
          :title="isOpenBlocked ? '此文件为可执行或脚本类型，已禁用直接打开' : '用默认应用打开'"
          data-preview-open-default
          @click="handleOpenDefault"
        >
          用默认应用打开
        </button>
        <button
          type="button"
          class="button-secondary focus-ring h-6 rounded-[var(--radius-control)] border px-2 text-[12px] @[640px]:px-2.5"
          @click="emit('reveal')"
        >
          {{ revealLabel(platform) }}
        </button>
      </div>
    </div>

    <div
      ref="scrollerEl"
      tabindex="0"
      role="region"
      :aria-label="`文本预览 ${name}`"
      data-preview-content-host
      class="focus-ring-inset scrollbar-thin min-h-0 flex-1 overflow-auto bg-[var(--nicole-editor-bg)]"
    >
      <div
        v-if="state === 'loading'"
        class="grid h-full place-items-center text-[13px] text-[var(--text-muted)]"
      >
        正在读取
      </div>
      <div
        v-else-if="rawContent === ''"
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
    </div>
  </div>
</template>
