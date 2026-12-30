<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { absoluteBaseName, displayPath } from "../app/paths";
import type { AppPlatform } from "../app/platform";
import { layoutRecentRows } from "../app/recent-layout";
import { distinguishingSuffixes } from "../app/tabs";
import { commandShortcut } from "../commands/registry";
import brandMark from "../assets/brand-mark.png";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{
  recentFolders: readonly string[]; missingFolders: readonly string[];
  missingLastFolder: string | null; homeDir: string; platform: AppPlatform; dropActive?: boolean;
}>();
const emit = defineEmits<{ "open-folder": []; "open-recent": [path: string]; "remove-recent": [path: string] }>();

interface RecentItem { id: number; path: string; name: string; suffix: string; pathLabel: string; missing: boolean }

const folderName = (path: string) => absoluteBaseName(path) || (path === "" ? "/" : path);
const missing = computed(() => new Set(props.missingFolders));
const visibleRecent = computed(() => props.recentFolders.slice(0, 5));
const openFolderKey = computed(() => commandShortcut("app.open-folder", props.platform));

const recentItems = computed<RecentItem[]>(() => {
  const paths = visibleRecent.value;
  const suffixes = distinguishingSuffixes(paths.map((p, i) => ({ id: i, name: folderName(p), path: p.replaceAll("\\", "/") })), "根目录");
  return paths.map((path, id) => ({
    id, path, name: folderName(path), suffix: suffixes.get(id) ?? "",
    pathLabel: displayPath(path, props.homeDir), missing: missing.value.has(path),
  }));
});

const recentRows = ref<RecentItem[][]>([]);
const recentList = ref<HTMLElement | null>(null);
const openFolderButton = ref<HTMLButtonElement | null>(null);
let recentObserver: ResizeObserver | null = null;
let pendingRemoveFocus: string | null | undefined = undefined;

const recentRowBreaks = computed(() => {
  const breaks = new Set<number>();
  let offset = 0;
  for (const row of recentRows.value) { if (offset > 0) breaks.add(offset); offset += row.length; }
  return breaks;
});

const openRecentLabel = (item: RecentItem) => `打开 ${item.name}（${item.pathLabel}）${item.missing ? "，已不存在，点击重试" : ""}`;
const recentPathTitle = (item: RecentItem) => (item.missing ? `${item.pathLabel}（已不存在，点击重试）` : item.pathLabel);
const removeRecentLabel = (item: RecentItem) =>
  `从最近打开中移除 ${item.suffix ? `${item.name} · ${item.suffix}` : item.name}${item.missing ? "（已不存在）" : ""}`;

function focusRecent(path: string) {
  if (!recentItems.value.some((c) => c.path === path)) return openFolderButton.value?.focus();
  const el = [...(recentList.value?.querySelectorAll<HTMLElement>("[data-recent-item]") ?? [])].find((e) => e.dataset.recentPath === path);
  el?.querySelector<HTMLButtonElement>('button[aria-label^="打开 "]')?.focus();
}

function removeRecent(item: RecentItem) {
  const idx = visibleRecent.value.indexOf(item.path);
  pendingRemoveFocus = idx >= 0 ? (visibleRecent.value[idx + 1] ?? visibleRecent.value[idx - 1] ?? null) : null;
  emit("remove-recent", item.path);
}

async function measureRecentRows() {
  await nextTick();
  const container = recentList.value;
  if (!container || !recentItems.value.length) { recentRows.value = []; return; }
  const widths = [...container.querySelectorAll<HTMLElement>("[data-recent-item]")].map((el) => el.getBoundingClientRect().width);
  const rows = layoutRecentRows(recentItems.value, widths, container.clientWidth, 8);
  const same = rows.length === recentRows.value.length && rows.every((r, i) => r.length === recentRows.value[i]?.length && r.every((it, j) => it.path === recentRows.value[i]?.[j]?.path));
  if (!same) recentRows.value = rows;
}

watch(recentList, (el, prev) => {
  if (recentObserver) { if (prev) recentObserver.unobserve(prev); if (el) recentObserver.observe(el); }
  void measureRecentRows();
});

watch(recentItems, async () => {
  recentRows.value = [];
  await nextTick();
  if (pendingRemoveFocus !== undefined) {
    const target = pendingRemoveFocus;
    pendingRemoveFocus = undefined;
    await nextTick();
    if (target === null) openFolderButton.value?.focus(); else focusRecent(target);
  }
  void measureRecentRows();
});

onMounted(() => {
  if (typeof ResizeObserver !== "undefined") {
    recentObserver = new ResizeObserver(() => void measureRecentRows());
    if (recentList.value) recentObserver.observe(recentList.value);
  }
  void measureRecentRows();
});

onBeforeUnmount(() => { recentObserver?.disconnect(); recentObserver = null; });

defineExpose({ focusOpenFolder: () => openFolderButton.value?.focus(), focusRecentItem: (path: string) => focusRecent(path) });
</script>

<template>
  <div class="relative h-full">
    <div class="scrollbar-thin flex h-full items-center justify-center overflow-auto px-6 py-10">
      <div class="my-auto w-full max-w-[420px] text-center">
        <img :src="brandMark" alt="" aria-hidden="true" width="96" height="96" draggable="false" class="mx-auto mb-5 block size-24" />
        <p v-if="missingLastFolder" class="mb-3 text-[12px] text-[var(--status-warning-fg)]">上次打开的文件夹“{{ folderName(missingLastFolder) }}”已不存在</p>
        <h1 class="m-0 text-[24px] font-semibold tracking-tight">开始写作</h1>
        <p class="mt-2 text-[13px] text-[var(--text-secondary)]">打开一个文件夹作为工作区，里面的文件就是你的文章</p>
        <button ref="openFolderButton" type="button" :aria-label="`打开文件夹 ${openFolderKey}`" :title="`打开文件夹 ${openFolderKey}`" class="button-primary focus-ring mt-5 inline-flex items-center gap-2 rounded-full px-4 py-2 text-[13px] font-medium" @click="emit('open-folder')">打开文件夹</button>

        <div v-if="visibleRecent.length > 0" class="mt-8 text-center">
          <h2 class="m-0 text-[12px] font-semibold text-[var(--text-muted)]">最近打开</h2>
          <div ref="recentList" role="list" class="mt-2 flex flex-wrap items-center justify-center gap-2">
            <template v-for="(item, index) in recentItems" :key="item.path">
              <div v-if="recentRowBreaks.has(index)" class="h-0 basis-full" aria-hidden="true" />
              <div role="listitem" data-recent-item :data-recent-path="item.path" class="group relative inline-flex items-center" :style="{ maxWidth: 'min(200px, 100%)' }" :title="recentPathTitle(item)">
                <div data-recent-capsule class="flex min-w-0 items-center rounded-full border border-[var(--border-default)] bg-[var(--surface-elevated)] text-[var(--text-primary)] transition-colors" :class="item.missing ? 'opacity-60' : 'hover:bg-[var(--surface-subtle)]'">
                  <button type="button" class="focus-ring flex min-w-0 items-center justify-center gap-1.5 rounded-full px-4 py-1.5 text-left" :aria-label="openRecentLabel(item)" :title="recentPathTitle(item)" @click="emit('open-recent', item.path)">
                    <AppIcon name="folder" :size="14" class="shrink-0 text-[var(--text-muted)]" />
                    <span class="min-w-0 flex-1 truncate text-[13px]" :class="{ 'line-through': item.missing }">{{ item.name }}</span>
                    <span v-if="item.suffix" class="min-w-0 max-w-[80px] shrink truncate text-[11px] text-[var(--text-muted)]">· {{ item.suffix }}</span>
                  </button>
                </div>
                <button
                  type="button" :aria-label="removeRecentLabel(item)" :title="removeRecentLabel(item)"
                  class="group/remove focus-ring absolute -right-2 -top-2 z-10 grid size-6 place-items-center rounded-full bg-transparent transition-[opacity,transform]"
                  :class="item.missing ? 'scale-100 opacity-100' : 'scale-90 opacity-0 group-hover:scale-100 group-hover:opacity-100 focus-visible:scale-100 focus-visible:opacity-100 group-focus-within:scale-100 group-focus-within:opacity-100'"
                  @click.stop="removeRecent(item)"
                >
                  <span class="grid size-4 place-items-center rounded-full border border-[var(--border-default)] bg-[var(--surface-elevated)] text-[var(--text-muted)] transition-colors group-hover/remove:bg-[var(--surface-muted)] group-hover/remove:text-[var(--text-primary)] group-active/remove:bg-[var(--surface-muted)] group-active/remove:text-[var(--text-primary)] group-focus-visible/remove:bg-[var(--surface-muted)] group-focus-visible/remove:text-[var(--text-primary)]"><AppIcon name="close" :size="10" /></span>
                </button>
              </div>
            </template>
          </div>
        </div>
      </div>
    </div>

    <div v-if="dropActive" data-drop-hint class="motion-enter-fade pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-[var(--radius-card)] border-2 border-dashed border-[var(--nicole-primary-fill)] bg-[var(--surface-canvas)]">
      <div data-drop-hint-tint aria-hidden="true" class="absolute inset-0 rounded-[var(--radius-card)] bg-[var(--accent-soft)]/40" />
      <p class="relative m-0 text-[13px] font-medium text-[var(--text-primary)]">松开以打开文件夹</p>
    </div>
  </div>
</template>
