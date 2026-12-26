<script setup lang="ts">
import { computed, ref } from "vue";

import type { BacklinkGroup, BacklinkMatch } from "../app/backlinks";
import { pathBaseName, relativeParent } from "../app/paths";
import { fileDisplayName } from "../app/settings-display";

const props = withDefaults(
  defineProps<{
    isSingleFile: boolean;
    loading: boolean;
    error: string | null;
    groups: readonly BacklinkGroup[];
    skippedCount: number;
    truncated: boolean;
    hideMarkdownExtension?: boolean;
  }>(),
  {
    hideMarkdownExtension: false,
  },
);

const emit = defineEmits<{
  navigate: [match: BacklinkMatch];
}>();

const container = ref<HTMLElement | null>(null);

function groupDisplayName(sourcePath: string): string {
  return fileDisplayName(
    { name: pathBaseName(sourcePath), isDir: false },
    props.hideMarkdownExtension,
  );
}

function groupFolder(sourcePath: string): string {
  const folder = relativeParent(sourcePath);
  return folder === "." ? "" : folder;
}

const noticeText = computed(() => {
  if (props.isSingleFile || props.error !== null) {
    return null;
  }
  if (props.skippedCount > 0 && props.truncated) {
    return `已跳过 ${props.skippedCount} 个无法读取或过大的文件，且结果已达上限`;
  }
  if (props.truncated) {
    return "工作区文件较多，仅显示部分反向链接";
  }
  if (props.skippedCount > 0) {
    return `已跳过 ${props.skippedCount} 个无法读取或过大的文件`;
  }
  return null;
});

function focusFirstMatch() {
  const first = container.value?.querySelector<HTMLButtonElement>(
    "[data-backlink-match]",
  );
  if (first !== null && first !== undefined) {
    first.focus();
    return;
  }
  container.value?.focus();
}

defineExpose({ focusFirstMatch });
</script>

<template>
  <div
    ref="container"
    data-backlinks-panel
    tabindex="-1"
    class="focus-ring scrollbar-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3"
  >
    <p
      v-if="isSingleFile"
      data-backlinks-empty="single-file"
      class="m-0 px-1 py-1 text-[12px] leading-relaxed text-[var(--text-muted)]"
    >
      工作区外的单个文件无法查看反向链接
    </p>
    <p
      v-else-if="error !== null"
      data-backlinks-error
      class="m-0 px-1 py-1 text-[12px] leading-relaxed text-[var(--status-danger-fg)]"
    >
      {{ error }}
    </p>
    <p
      v-else-if="loading && groups.length === 0"
      data-backlinks-loading
      role="status"
      aria-live="polite"
      class="m-0 px-1 py-1 text-[12px] text-[var(--text-muted)]"
    >
      正在查找反向链接
    </p>
    <p
      v-else-if="groups.length === 0"
      data-backlinks-empty="none"
      class="m-0 px-1 py-1 text-[12px] leading-relaxed text-[var(--text-muted)]"
    >
      暂无其他文档链接到此文档
    </p>
    <div v-else class="flex flex-col gap-3">
      <section
        v-for="group in groups"
        :key="group.sourcePath"
        data-backlink-group
        :data-source-path="group.sourcePath"
        class="flex flex-col gap-1"
      >
        <div class="flex items-baseline gap-1 px-1 pt-1">
          <span
            class="min-w-0 truncate text-[12px] font-semibold text-[var(--text-primary)]"
            :title="group.sourcePath"
          >
            {{ groupDisplayName(group.sourcePath) }}
          </span>
          <span
            v-if="groupFolder(group.sourcePath)"
            class="min-w-0 truncate text-[11px] text-[var(--text-muted)]"
            :title="groupFolder(group.sourcePath)"
          >
            {{ groupFolder(group.sourcePath) }}
          </span>
          <span
            class="ml-auto shrink-0 text-[11px] tabular-nums text-[var(--text-muted)]"
          >
            {{ group.matches.length }}
          </span>
        </div>
        <ul class="m-0 flex list-none flex-col gap-1 p-0">
          <li
            v-for="match in group.matches"
            :key="`${match.sourcePath}:${match.offset}`"
          >
            <button
              type="button"
              data-backlink-match
              :data-source-path="match.sourcePath"
              :data-line="match.line"
              :title="`${match.sourcePath} 第 ${match.line} 行`"
              class="focus-ring flex w-full items-baseline gap-2 rounded-[var(--radius-control)] px-2 py-1 text-left text-[12px] leading-snug text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              @click="emit('navigate', match)"
            >
              <span
                class="w-6 shrink-0 text-right text-[11px] tabular-nums text-[var(--text-muted)]"
              >
                {{ match.line }}
              </span>
              <span class="min-w-0 flex-1 truncate">
                <template v-if="match.matchEnd > match.matchStart">
                  {{ match.context.slice(0, match.matchStart) }}<mark
                    class="rounded-[var(--radius-xs)] bg-[var(--status-warning-bg)] px-px text-[var(--text-primary)]"
                  >{{ match.context.slice(match.matchStart, match.matchEnd) }}</mark>{{ match.context.slice(match.matchEnd) }}
                </template>
                <template v-else>
                  {{ match.context }}
                </template>
              </span>
            </button>
          </li>
        </ul>
      </section>
    </div>

    <p
      v-if="noticeText !== null"
      data-backlinks-notice
      class="mb-0 mt-3 px-1 text-[12px] leading-relaxed text-[var(--text-muted)]"
    >
      {{ noticeText }}
    </p>
  </div>
</template>
