<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
} from "vue";

import { parseDelimitedTable, type ParsedDelimitedTable } from "../app/csv";
import { revealLabel, type AppPlatform } from "../app/platform";
import type { OpenPolicy } from "../app/tabs";
import { readPreviewText } from "../services/backend";
import { copyText } from "../services/clipboard";
import NonMarkdownPlaceholder from "./NonMarkdownPlaceholder.vue";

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
}>();

const emit = defineEmits<{
  "open-default": [];
  reveal: [];
  notice: [message: string, tone?: "success" | "danger" | "muted"];
  settled: [];
  "meta-update": [payload: { size: number; openPolicy: OpenPolicy }];
}>();

const scrollerEl = ref<HTMLDivElement | null>(null);
const contentEl = ref<HTMLElement | null>(null);
const placeholderRef = ref<{ focusCanvas: () => void } | null>(null);

const state = ref<
  "loading" | "ok" | "tooLarge" | "binary" | "invalidUtf8" | "unsupported" | "error"
>("loading");
const viewMode = ref<"table" | "raw">("table");
const effectiveSize = ref(props.size);
const effectiveOpenPolicy = ref<OpenPolicy>(props.openPolicy ?? "direct");
const rawContent = shallowRef("");
const parsedTable = shallowRef<ParsedDelimitedTable | null>(null);

let loadSequence = 0;

const delimiter = computed<"," | "\t">(() =>
  /\.tsv$/i.test(props.name) ? "\t" : ",",
);

const sizeLabel = computed(() => {
  const size = effectiveSize.value;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
});

const dimensionsLabel = computed(() => {
  const table = parsedTable.value;
  if (!table || table.empty) return null;
  return `${table.totalRows} 行 × ${table.totalCols} 列`;
});

const metadataTitle = computed(() =>
  dimensionsLabel.value
    ? `${dimensionsLabel.value} · ${sizeLabel.value} · ${props.path}`
    : `${sizeLabel.value} · ${props.path}`,
);

const truncationMessage = computed(() => {
  const table = parsedTable.value;
  if (!table || (!table.truncatedRows && !table.truncatedCols)) return null;
  const parts: string[] = [];
  if (table.truncatedRows) {
    parts.push(`已显示前 ${table.rows.length + 1} 行（共 ${table.totalRows} 行）`);
  }
  if (table.truncatedCols) {
    parts.push(`已显示前 ${table.renderedCols} 列（共 ${table.totalCols} 列）`);
  }
  return `${parts.join("，")}，完整查看请使用默认应用打开`;
});

const isOpenBlocked = computed(() => effectiveOpenPolicy.value === "blocked");

const fallbackReason = computed(() => {
  switch (state.value) {
    case "tooLarge":
      return "文件体积超过 512 KB，请使用默认应用打开查看";
    case "binary":
      return "此文件为二进制内容，无法以表格预览";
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
  return props.openPolicy ?? "direct";
}

async function loadContent() {
  if (/\.md$/i.test(props.path)) {
    return;
  }
  const sequence = ++loadSequence;
  effectiveSize.value = props.size;
  effectiveOpenPolicy.value = props.openPolicy ?? "direct";

  if (props.missing) {
    rawContent.value = "";
    parsedTable.value = null;
    state.value = "error";
    emit("settled");
    return;
  }

  state.value = "loading";
  try {
    const result = await readPreviewText(props.path, props.generation);
    if (sequence !== loadSequence) {
      return;
    }
    const policy = normalizePolicy(result.openPolicy);
    effectiveSize.value = result.size;
    effectiveOpenPolicy.value = policy;
    emit("meta-update", { size: result.size, openPolicy: policy });

    if (result.status !== "ok") {
      rawContent.value = "";
      parsedTable.value = null;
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
    parsedTable.value = parseDelimitedTable(result.content, delimiter.value);
    state.value = "ok";
    await nextTick();
    emit("settled");
  } catch {
    if (sequence !== loadSequence) {
      return;
    }
    rawContent.value = "";
    parsedTable.value = null;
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
  const mod =
    props.platform === "macos"
      ? event.metaKey && !event.ctrlKey
      : event.ctrlKey && !event.metaKey;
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
  rawContent.value = "";
  parsedTable.value = null;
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
    data-table-preview
    @keydown="handleKeydown"
  >
    <div
      class="@container flex h-9 shrink-0 select-none items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--nicole-toolbar-bg)] px-3 text-[12px] text-[var(--text-muted)]"
      data-table-preview-toolbar
    >
      <div class="flex min-w-0 items-center gap-1.5" :title="metadataTitle">
        <span
          v-if="dimensionsLabel"
          class="hidden shrink-0 tabular-nums text-[var(--text-secondary)] @[580px]:inline"
          data-table-preview-dimensions
        >
          {{ dimensionsLabel }}
        </span>
        <span
          v-if="dimensionsLabel"
          aria-hidden="true"
          class="hidden shrink-0 @[580px]:inline"
        >
          ·
        </span>
        <span class="shrink-0 tabular-nums" data-table-preview-size>{{ sizeLabel }}</span>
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
        <div
          class="flex items-center rounded-[var(--radius-control)] border border-[var(--border-subtle)] p-0.5"
          role="group"
          aria-label="表格视图模式"
        >
          <button
            type="button"
            class="focus-ring h-5 rounded-[var(--radius-sm)] px-2 text-[12px] transition-colors"
            :class="
              viewMode === 'table'
                ? 'bg-[var(--surface-subtle)] text-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            "
            :aria-pressed="viewMode === 'table'"
            data-table-view-mode="table"
            @click="viewMode = 'table'"
          >
            表格
          </button>
          <button
            type="button"
            class="focus-ring h-5 rounded-[var(--radius-sm)] px-2 text-[12px] transition-colors"
            :class="
              viewMode === 'raw'
                ? 'bg-[var(--surface-subtle)] text-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            "
            :aria-pressed="viewMode === 'raw'"
            data-table-view-mode="raw"
            @click="viewMode = 'raw'"
          >
            原文
          </button>
        </div>

        <button
          type="button"
          class="button-secondary focus-ring h-6 rounded-[var(--radius-control)] border px-2 text-[12px] disabled:cursor-default disabled:opacity-40"
          :disabled="state !== 'ok'"
          data-table-preview-copy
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
      v-if="viewMode === 'table' && truncationMessage"
      class="shrink-0 select-none border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)]"
      data-table-preview-truncated
    >
      {{ truncationMessage }}
    </div>

    <div
      ref="scrollerEl"
      tabindex="0"
      role="region"
      :aria-label="`表格预览 ${name}`"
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
        v-else-if="!parsedTable || parsedTable.empty"
        class="grid h-full place-items-center text-[13px] text-[var(--text-muted)]"
        data-table-preview-empty
      >
        空文件
      </div>
      <table
        v-else-if="viewMode === 'table'"
        ref="contentEl"
        class="w-max min-w-full border-separate border-spacing-0 text-left text-[13px] text-[var(--text-primary)]"
        data-table-preview-grid
      >
        <thead>
          <tr>
            <th
              v-for="(header, colIndex) in parsedTable.headers"
              :key="colIndex"
              scope="col"
              class="sticky top-0 z-10 border-r border-b border-[var(--border-default)] bg-[var(--surface-subtle)] px-3 py-2 font-medium whitespace-nowrap text-[var(--text-primary)] last:border-r-0"
            >
              {{ header }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(row, rowIndex) in parsedTable.rows"
            :key="rowIndex"
            class="hover:bg-[var(--surface-subtle)]"
          >
            <td
              v-for="(cell, colIndex) in row"
              :key="colIndex"
              class="max-w-[420px] border-r border-b border-[var(--border-subtle)] px-3 py-1.5 align-top whitespace-pre-wrap break-words last:border-r-0"
            >
              {{ cell }}
            </td>
          </tr>
        </tbody>
      </table>
      <pre
        v-else
        ref="contentEl"
        class="m-0 w-max min-w-full px-5 py-4 font-mono text-[13px] leading-[1.6] whitespace-pre text-[var(--text-primary)]"
        data-table-preview-raw
      >{{ rawContent }}</pre>
    </div>
  </div>
</template>
