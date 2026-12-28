<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";

import { parseDelimitedTable, type ParsedDelimitedTable } from "../app/csv";
import { revealLabel, type AppPlatform } from "../app/platform";
import type { OpenPolicy } from "../app/tabs";
import { useTextPreviewLoader } from "../app/use-text-preview";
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
const viewMode = ref<"table" | "raw">("table");
const parsedTable = shallowRef<ParsedDelimitedTable | null>(null);

const delimiter = computed<"," | "\t">(() =>
  /\.tsv$/i.test(props.name) ? "\t" : ",",
);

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
  defaultPolicy: "direct",
  binaryReason: "此文件为二进制内容，无法以表格预览",
  scrollerEl,
  contentEl,
  placeholderRef,
  onReset: () => {
    parsedTable.value = null;
  },
  onContent: (content) => {
    parsedTable.value = parseDelimitedTable(content, delimiter.value);
    return true;
  },
  onEmit: {
    openDefault: () => emit("open-default"),
    notice: (message, tone) => emit("notice", message, tone),
    settled: () => emit("settled"),
    metaUpdate: (payload) => emit("meta-update", payload),
  },
});

const dimensionsLabel = computed(() => {
  const table = parsedTable.value;
  return !table || table.empty
    ? null
    : `${table.totalRows} 行 × ${table.totalCols} 列`;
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

defineExpose({ focusCanvas });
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
