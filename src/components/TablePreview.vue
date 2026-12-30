<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import { parseDelimitedTable, type ParsedDelimitedTable } from "../app/csv";
import type { AppPlatform } from "../app/platform";
import type { OpenPolicy } from "../app/tabs";
import { useTextPreviewLoader } from "../app/use-text-preview";
import PreviewShell from "./PreviewShell.vue";

const VIEW_MODES = [{ id: "table" as const, label: "表格" }, { id: "raw" as const, label: "原文" }];

const props = defineProps<{
  path: string; name: string; size: number; folder: string; generation: number;
  revision: number; platform: AppPlatform; missing?: boolean; openPolicy?: OpenPolicy;
}>();
const emit = defineEmits<{
  "open-default": []; reveal: []; notice: [message: string, tone?: "success" | "danger" | "muted"];
  settled: []; "meta-update": [payload: { size: number; openPolicy: OpenPolicy }];
}>();

const shellRef = ref<InstanceType<typeof PreviewShell> | null>(null);
const contentEl = ref<HTMLElement | null>(null);
const viewMode = ref<"table" | "raw">("table");
const parsedTable = shallowRef<ParsedDelimitedTable | null>(null);

const {
  state, effectiveSize, effectiveOpenPolicy, rawContent, sizeLabel,
  isOpenBlocked, fallbackReason, copyAll, handleOpenDefault, handleKeydown, focusCanvas,
} = useTextPreviewLoader({
  props, defaultPolicy: "direct", binaryReason: "此文件为二进制内容，无法以表格预览",
  scrollerEl: computed(() => shellRef.value?.scrollerEl ?? null),
  contentEl, placeholderRef: computed(() => shellRef.value?.placeholderRef ?? null),
  onReset: () => { parsedTable.value = null; },
  onContent: (content) => {
    parsedTable.value = parseDelimitedTable(content, /\.tsv$/i.test(props.name) ? "\t" : ",");
    return true;
  },
  onEmit: {
    openDefault: () => emit("open-default"), notice: (msg, tone) => emit("notice", msg, tone),
    settled: () => emit("settled"), metaUpdate: (payload) => emit("meta-update", payload),
  },
});

const dimensionsLabel = computed(() => {
  const t = parsedTable.value;
  return !t || t.empty ? null : `${t.totalRows} 行 × ${t.totalCols} 列`;
});
const metadataTitle = computed(() => [dimensionsLabel.value, sizeLabel.value, props.path].filter(Boolean).join(" · "));
const truncationMessage = computed(() => {
  const t = parsedTable.value;
  if (!t || (!t.truncatedRows && !t.truncatedCols)) return null;
  const parts = [
    t.truncatedRows ? `已显示前 ${t.rows.length + 1} 行（共 ${t.totalRows} 行）` : "",
    t.truncatedCols ? `已显示前 ${t.renderedCols} 列（共 ${t.totalCols} 列）` : "",
  ].filter(Boolean);
  return `${parts.join("，")}，完整查看请使用默认应用打开`;
});

defineExpose({ focusCanvas });
</script>

<template>
  <PreviewShell
    ref="shellRef" root-attr="table" :name="name" :size="effectiveSize" :size-label="sizeLabel"
    :folder="folder" :platform="platform" :missing="missing" :open-policy="effectiveOpenPolicy"
    :state="state" :fallback-reason="fallbackReason" :metadata-title="metadataTitle"
    :is-open-blocked="isOpenBlocked" :scroller-aria-label="`表格预览 ${name}`"
    @open-default="handleOpenDefault" @reveal="emit('reveal')" @settled="emit('settled')" @copy="copyAll" @keydown="handleKeydown"
  >
    <template #meta>
      <template v-if="dimensionsLabel">
        <span class="hidden shrink-0 tabular-nums text-[var(--text-secondary)] @[580px]:inline" data-table-preview-dimensions>{{ dimensionsLabel }}</span>
        <span aria-hidden="true" class="hidden shrink-0 @[580px]:inline">·</span>
      </template>
    </template>

    <template #actions>
      <div class="flex items-center rounded-[var(--radius-control)] border border-[var(--border-subtle)] p-0.5" role="group" aria-label="表格视图模式">
        <button
          v-for="m in VIEW_MODES" :key="m.id" type="button" :aria-pressed="viewMode === m.id" :data-table-view-mode="m.id"
          class="focus-ring h-5 rounded-[var(--radius-sm)] px-2 text-[12px] transition-colors"
          :class="viewMode === m.id ? 'bg-[var(--surface-subtle)] text-[var(--text-primary)]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'"
          @click="viewMode = m.id"
        >{{ m.label }}</button>
      </div>
    </template>

    <template #banner>
      <div v-if="viewMode === 'table' && truncationMessage" class="shrink-0 select-none border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)]" data-table-preview-truncated>{{ truncationMessage }}</div>
    </template>

    <div v-if="!parsedTable || parsedTable.empty" class="grid h-full place-items-center text-[13px] text-[var(--text-muted)]" data-table-preview-empty>空文件</div>
    <table v-else-if="viewMode === 'table'" ref="contentEl" class="w-max min-w-full border-separate border-spacing-0 text-left text-[13px] text-[var(--text-primary)]" data-table-preview-grid>
      <thead>
        <tr>
          <th v-for="(header, colIdx) in parsedTable.headers" :key="colIdx" scope="col" class="sticky top-0 z-10 border-r border-b border-[var(--border-default)] bg-[var(--surface-subtle)] px-3 py-2 font-medium whitespace-nowrap text-[var(--text-primary)] last:border-r-0">{{ header }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(row, rowIdx) in parsedTable.rows" :key="rowIdx" class="hover:bg-[var(--surface-subtle)]">
          <td v-for="(cell, colIdx) in row" :key="colIdx" class="max-w-[420px] border-r border-b border-[var(--border-subtle)] px-3 py-1.5 align-top whitespace-pre-wrap break-words last:border-r-0">{{ cell }}</td>
        </tr>
      </tbody>
    </table>
    <pre v-else ref="contentEl" class="m-0 w-max min-w-full px-5 py-4 font-mono text-[13px] leading-[1.6] whitespace-pre text-[var(--text-primary)]" data-table-preview-raw>{{ rawContent }}</pre>
  </PreviewShell>
</template>
