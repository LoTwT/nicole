<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { workspaceImageUrl } from "../image-url";
import type { UnusedImagesReport } from "../services/backend";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";

type UnusedImageItem = UnusedImagesReport["unused"][number];

/** Skip decoding oversized local images in the 24x24 preview list. */
const MAX_THUMBNAIL_BYTES = 8 * 1024 * 1024;

function supportsIntersectionObserver(): boolean {
  return typeof IntersectionObserver === "function";
}

const props = defineProps<{
  open: boolean;
  loading: boolean;
  trashing: boolean;
  error: string | null;
  report: UnusedImagesReport | null;
  trashLabel: string;
  generation?: number;
}>();

const emit = defineEmits<{
  cancel: [];
  confirm: [paths: string[]];
}>();

const selected = ref<Set<string>>(new Set());
const failedPaths = ref<Set<string>>(new Set());
const dimensions = ref<Record<string, { width: number; height: number }>>({});
const listEl = ref<HTMLUListElement | null>(null);
const visiblePaths = ref<Set<string>>(new Set());
const rowElements = new Map<string, HTMLElement>();
let observer: IntersectionObserver | null = null;
let hadReport = false;
let lastGeneration = 0;
let lastItemMeta = new Map<string, { size: number; modifiedAt: string }>();

function disconnectObserver() {
  observer?.disconnect();
  observer = null;
  visiblePaths.value = new Set();
}

function setRowRef(path: string, el: unknown) {
  const previous = rowElements.get(path);
  const next = el instanceof HTMLElement ? el : null;
  if (previous === next) return;
  if (previous) {
    observer?.unobserve(previous);
    rowElements.delete(path);
  }
  if (next) {
    next.dataset.unusedImagePath = path;
    rowElements.set(path, next);
    observer?.observe(next);
  }
}

watch(listEl, (el) => {
  disconnectObserver();
  if (!el || !supportsIntersectionObserver()) return;
  // WKWebView ignores native `loading="lazy"` inside overflow-y scroll containers
  // and eagerly decodes every image. Only mount `<img>` for rows near the visible
  // scroll viewport so large assets folders stay bounded in memory.
  observer = new IntersectionObserver(
    (entries) => {
      let changed = false;
      const next = new Set(visiblePaths.value);
      for (const entry of entries) {
        const path = (entry.target as HTMLElement).dataset.unusedImagePath;
        if (!path) continue;
        if (entry.isIntersecting) {
          if (!next.has(path)) {
            next.add(path);
            changed = true;
          }
        } else if (next.delete(path)) {
          changed = true;
        }
      }
      if (changed) visiblePaths.value = next;
    },
    { root: el, rootMargin: "120px 0px" },
  );
  for (const row of rowElements.values()) {
    observer.observe(row);
  }
});

onBeforeUnmount(() => {
  disconnectObserver();
  rowElements.clear();
});

watch(
  () => [props.open, props.report, props.generation ?? 0] as const,
  ([open, report, generation]) => {
    if (!open || !report) {
      selected.value = new Set();
      failedPaths.value = new Set();
      dimensions.value = {};
      hadReport = false;
      lastGeneration = 0;
      lastItemMeta = new Map();
      return;
    }

    const nextMeta = new Map(
      report.unused.map((item) => [
        item.path,
        { size: item.size, modifiedAt: item.modifiedAt },
      ]),
    );
    const sameSession = hadReport && generation === lastGeneration;

    if (!sameSession) {
      selected.value = new Set(report.unused.map((item) => item.path));
      failedPaths.value = new Set();
      dimensions.value = {};
    } else {
      // Partial trash retry refreshes the report in place: keep only paths the
      // user still had selected instead of re-checking items they excluded.
      selected.value = new Set(
        report.unused
          .map((item) => item.path)
          .filter((path) => selected.value.has(path)),
      );
      const unchanged = (path: string) => {
        const prev = lastItemMeta.get(path);
        const next = nextMeta.get(path);
        return (
          prev !== undefined &&
          next !== undefined &&
          prev.size === next.size &&
          prev.modifiedAt === next.modifiedAt
        );
      };
      failedPaths.value = new Set(
        [...failedPaths.value].filter((path) => unchanged(path)),
      );
      const nextDimensions: Record<string, { width: number; height: number }> =
        {};
      for (const [path, dim] of Object.entries(dimensions.value)) {
        if (unchanged(path)) nextDimensions[path] = dim;
      }
      dimensions.value = nextDimensions;
    }

    hadReport = true;
    lastGeneration = generation;
    lastItemMeta = nextMeta;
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

function thumbnailUrl(item: UnusedImageItem): string | null {
  const generation = props.generation ?? 0;
  if (generation <= 0) return null;
  if (item.size > MAX_THUMBNAIL_BYTES) return null;
  if (failedPaths.value.has(item.path)) return null;
  if (supportsIntersectionObserver() && !visiblePaths.value.has(item.path)) {
    return null;
  }
  return workspaceImageUrl(item.path, generation);
}

function handleThumbLoad(path: string, event: Event) {
  const img = event.target as HTMLImageElement | null;
  if (!img) return;
  const width = img.naturalWidth;
  const height = img.naturalHeight;
  if (width > 0 && height > 0) {
    dimensions.value = { ...dimensions.value, [path]: { width, height } };
  }
}

function handleThumbError(path: string) {
  if (failedPaths.value.has(path)) return;
  const next = new Set(failedPaths.value);
  next.add(path);
  failedPaths.value = next;
}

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
        ref="listEl"
        class="m-0 max-h-64 list-none space-y-1 overflow-y-auto rounded-[var(--radius-control)] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-2"
      >
        <li
          v-for="item in items"
          :key="item.path"
          :ref="(el) => setRowRef(item.path, el)"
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
          <span
            class="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-[4px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[var(--text-muted)]"
            aria-hidden="true"
          >
            <img
              v-if="thumbnailUrl(item)"
              :src="thumbnailUrl(item)!"
              alt=""
              aria-hidden="true"
              loading="lazy"
              decoding="async"
              data-unused-image-thumb
              class="h-full w-full object-cover"
              @load="handleThumbLoad(item.path, $event)"
              @error="handleThumbError(item.path)"
            />
            <AppIcon
              v-else
              name="image"
              :size="14"
              data-unused-image-fallback
            />
          </span>
          <span class="min-w-0 flex-1 truncate" :title="item.path">
            {{ item.name }}
          </span>
          <span
            v-if="dimensions[item.path]"
            class="shrink-0 tabular-nums text-[11px] text-[var(--text-muted)]"
            data-unused-image-dimensions
          >
            {{ dimensions[item.path]!.width }}×{{ dimensions[item.path]!.height }}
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
        {{ trashing ? "正在移除…" : trashLabel }}
      </button>
    </template>
  </AppDialog>
</template>
