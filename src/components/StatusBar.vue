<script setup lang="ts">
import { computed } from "vue";

import type { AppPlatform } from "../app/platform";
import type { SaveStatusPresentation } from "../app/status";
import { commandShortcut } from "../commands/registry";
import AppIcon from "./AppIcon.vue";
import ThemeToggle from "./ThemeToggle.vue";

const props = defineProps<{
  saveStatus: SaveStatusPresentation | null;
  statistics?: { words: number; selectedWords: number; hasSelection: boolean; minutes: number } | null;
  notice: string | null;
  noticeTone?: "success" | "danger" | "muted";
  noticeDetail?: string;
  showThemeToggle?: boolean;
  isDark?: boolean;
  platform?: AppPlatform;
  settingsActive?: boolean;
}>();

const emit = defineEmits<{ "toggle-theme": []; "open-settings": [] }>();

const settingsLabel = computed(
  () => `设置 ${commandShortcut("app.settings", props.platform ?? "macos")}`,
);

const dotClass = computed(() => {
  if (props.notice) {
    if (props.noticeTone === "danger") {
      return "bg-[var(--status-danger-fg)]";
    }
    if (props.noticeTone === "muted") {
      return "bg-[var(--text-muted)]";
    }
    return "bg-[var(--status-success-fg)]";
  }
  switch (props.saveStatus?.tone) {
    case "success":
      return "bg-[var(--status-success-fg)]";
    case "warning":
      return "bg-[var(--status-warning-fg)]";
    case "danger":
      return "bg-[var(--status-danger-fg)]";
    case "muted":
      return "bg-[var(--text-muted)]";
    default:
      return "";
  }
});
</script>

<template>
  <footer
    class="flex h-[26px] shrink-0 items-center gap-3 border-t border-[var(--border-subtle)] px-3.5 text-[12px] text-[var(--text-muted)]"
  >
    <div v-if="showThemeToggle" class="-ml-1.5 flex shrink-0 items-center gap-1">
      <button
        type="button"
        data-settings-button="status"
        class="icon-button focus-ring size-6 shrink-0"
        :class="
          settingsActive
            ? 'bg-[var(--surface-subtle)] text-[var(--text-primary)]'
            : ''
        "
        :aria-label="settingsLabel"
        :aria-current="settingsActive ? 'page' : undefined"
        :title="settingsLabel"
        @click="emit('open-settings')"
      >
        <AppIcon name="gear" :size="14" />
      </button>
      <ThemeToggle
        data-theme-toggle="status"
        :is-dark="isDark === true"
        @toggle="emit('toggle-theme')"
      />
    </div>
    <span v-if="statistics" class="min-w-0 truncate tabular-nums text-[var(--text-secondary)]" data-writing-statistics :title="'按中日韩文字250字/分钟、其他文字200词/分钟估算'">
      <template v-if="statistics.hasSelection">选中 {{statistics.selectedWords.toLocaleString()}} 字 · </template>{{statistics.words.toLocaleString()}} 字 · 约 {{statistics.minutes}} 分钟
    </span>
    <span class="ml-auto flex min-w-0 flex-1 items-center justify-end gap-1.5">
      <template v-if="notice">
        <span
          :key="notice"
          class="motion-enter-notice flex min-w-0 items-center justify-end gap-1.5"
        >
          <span class="size-[7px] shrink-0 rounded-full transition-colors" :class="dotClass"></span>
          <span
            class="min-w-0 truncate"
            :title="noticeDetail"
            :class="{
              'text-[var(--status-danger-fg)]': noticeTone === 'danger',
              'text-[var(--text-muted)]': noticeTone === 'muted',
              'text-[var(--status-success-fg)]': noticeTone !== 'danger' && noticeTone !== 'muted',
            }"
          >
            {{ notice }}
          </span>
        </span>
      </template>
      <template v-else-if="saveStatus">
        <span class="size-[7px] shrink-0 rounded-full transition-colors" :class="dotClass"></span>
        <span
          class="min-w-0 truncate"
          :class="{
            'text-[var(--status-danger-fg)]': saveStatus.tone === 'danger',
            'text-[var(--status-warning-fg)]': saveStatus.tone === 'warning',
          }"
        >
          {{ saveStatus.label }}
        </span>
      </template>
    </span>
  </footer>
</template>
