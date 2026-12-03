<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { UnusedImagesReport } from "../services/backend";
import AppDialog from "./AppDialog.vue";

const props = defineProps<{
  open: boolean;
  loading: boolean;
  trashing: boolean;
  error: string | null;
  report: UnusedImagesReport | null;
  trashLabel: string;
}>();

const emit = defineEmits<{
  cancel: [];
  confirm: [paths: string[]];
}>();

const selected = ref<Set<string>>(new Set());

watch(
  () => [props.open, props.report] as const,
  ([open, report]) => {
    if (!open || !report) {
      selected.value = new Set();
      return;
    }
    selected.value = new Set(report.unused.map((item) => item.path));
  },
  { immediate: true },
);

const items = computed(() => props.report?.unused ?? []);

const selectedCount = computed(() => selected.value.size);

const selectedBytes = computed(() => {
  let total = 0;
  for (const item of items.value) {
    if (selected.value.has(item.path)) total += item.size;
  }
  return total;
});

const allSelected = computed(
  () => items.value.length > 0 && selectedCount.value === items.value.length,
);

function toggleItem(path: string, checked: boolean) {
  const next = new Set(selected.value);
  if (checked) next.add(path);
  else next.delete(path);
  selected.value = next;
}

function toggleAll() {
  if (allSelected.value) {
    selected.value = new Set();
  } else {
    selected.value = new Set(items.value.map((item) => item.path));
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function submit() {
  if (props.trashing || selectedCount.value === 0) return;
  emit("confirm", [...selected.value]);
}
</script>

<template>
  <AppDialog
    :open="open"
    title="清理未引用图片"
    :width="520"
    @cancel="emit('cancel')"
  >
    <p v-if="loading" class="m-0" role="status" data-unused-images-loading>
      正在扫描工作区中的 Markdown 文件与 assets 图片
    </p>
    <p
      v-else-if="report?.blockedReason"
      class="m-0 text-[var(--status-warning-fg)]"
      role="alert"
      data-unused-images-blocked
    >
      {{ report.blockedReason }}
    </p>
    <p
      v-else-if="error && items.length === 0"
      class="m-0 text-[var(--status-danger-fg)]"
      role="alert"
      data-unused-images-error
    >
      {{ error }}
    </p>
    <p v-else-if="items.length === 0" class="m-0" data-unused-images-empty>
      assets 文件夹中没有未引用的图片。
    </p>
    <div v-else class="space-y-3" data-unused-images-list>
      <p
        v-if="error"
        class="m-0 rounded-[var(--radius-control)] border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-2.5 py-1.5 text-[12px] text-[var(--status-danger-fg)]"
        role="alert"
        data-unused-images-error
      >
        {{ error }}
      </p>
      <div class="flex items-center justify-between gap-2 text-[12px]">
        <span>
          已扫描 {{ report?.scannedMarkdown ?? 0 }} 篇文档，发现
          {{ items.length }} 张未引用图片（已选 {{ selectedCount }} 张，约
          {{ formatSize(selectedBytes) }}）
        </span>
        <button
          type="button"
          class="focus-ring rounded px-1.5 py-0.5 text-[var(--text-accent)] hover:bg-[var(--surface-subtle)]"
          @click="toggleAll"
        >
          {{ allSelected ? "取消全选" : "全选" }}
        </button>
      </div>
      <ul
        class="m-0 max-h-64 list-none space-y-1 overflow-y-auto rounded-[var(--radius-control)] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-2"
      >
        <li
          v-for="item in items"
          :key="item.path"
          class="flex items-center gap-2 rounded px-1.5 py-1 text-[12px] text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
        >
          <input
            type="checkbox"
            class="focus-ring size-3.5 shrink-0"
            :checked="selected.has(item.path)"
            :aria-label="item.path"
            @change="
              toggleItem(item.path, ($event.target as HTMLInputElement).checked)
            "
          />
          <span class="min-w-0 flex-1 truncate" :title="item.path">
            {{ item.name }}
          </span>
          <span class="shrink-0 tabular-nums text-[var(--text-muted)]">
            {{ formatSize(item.size) }}
          </span>
        </li>
      </ul>
      <p class="m-0 text-[12px] text-[var(--text-muted)]">
        所选图片仅会{{ trashLabel }}，不会永久删除。若外部工具直接引用了 assets 中的文件，请先取消勾选。
      </p>
    </div>

    <template #actions>
      <button
        type="button"
        class="button-secondary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
        data-autofocus
        :disabled="trashing"
        @click="emit('cancel')"
      >
        {{ items.length > 0 ? "取消" : "关闭" }}
      </button>
      <button
        v-if="items.length > 0"
        type="button"
        class="button-primary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px] disabled:cursor-default disabled:opacity-50"
        data-unused-images-confirm
        :disabled="trashing || selectedCount === 0"
        @click="submit"
      >
        {{ trashLabel }}
      </button>
    </template>
  </AppDialog>
</template>
