<script setup lang="ts">
import { ref } from "vue";

import { revealLabel, type AppPlatform } from "../app/platform";
import type { OpenPolicy } from "../app/tabs";
import type { TextPreviewState } from "../app/use-text-preview";
import NonMarkdownPlaceholder from "./NonMarkdownPlaceholder.vue";

defineProps<{
  name: string;
  size: number;
  sizeLabel: string;
  folder: string;
  platform: AppPlatform;
  missing?: boolean;
  openPolicy: OpenPolicy;
  state: TextPreviewState;
  fallbackReason?: string;
  metadataTitle: string;
  isOpenBlocked: boolean;
  scrollerAriaLabel: string;
  rootAttr: "text" | "table";
}>();

const emit = defineEmits<{
  "open-default": [];
  reveal: [];
  settled: [];
  copy: [];
  keydown: [event: KeyboardEvent];
}>();

const placeholderRef = ref<InstanceType<typeof NonMarkdownPlaceholder> | null>(
  null,
);
const scrollerEl = ref<HTMLDivElement | null>(null);

defineExpose({
  placeholderRef,
  scrollerEl,
});
</script>

<template>
  <NonMarkdownPlaceholder
    v-if="missing || (state !== 'loading' && state !== 'ok')"
    ref="placeholderRef"
    :name="name"
    :size="size"
    :folder="folder"
    :platform="platform"
    :missing="missing"
    :open-policy="openPolicy"
    :reason="fallbackReason"
    @open-default="emit('open-default')"
    @reveal="emit('reveal')"
    @settled="emit('settled')"
  />
  <div
    v-else
    class="flex h-full min-h-0 flex-col"
    :data-text-preview="rootAttr === 'text' ? '' : undefined"
    :data-table-preview="rootAttr === 'table' ? '' : undefined"
    @keydown="emit('keydown', $event)"
  >
    <div
      class="@container flex h-9 shrink-0 select-none items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--nicole-toolbar-bg)] px-3 text-[12px] text-[var(--text-muted)]"
      :data-text-preview-toolbar="rootAttr === 'text' ? '' : undefined"
      :data-table-preview-toolbar="rootAttr === 'table' ? '' : undefined"
    >
      <div class="flex min-w-0 items-center gap-1.5" :title="metadataTitle">
        <slot name="meta" />
        <span
          class="shrink-0 tabular-nums"
          :data-text-preview-size="rootAttr === 'text' ? '' : undefined"
          :data-table-preview-size="rootAttr === 'table' ? '' : undefined"
        >{{ sizeLabel }}</span>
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
        <slot name="actions" />
        <button
          type="button"
          class="button-secondary focus-ring h-6 rounded-[var(--radius-control)] border px-2 text-[12px] disabled:cursor-default disabled:opacity-40"
          :disabled="state !== 'ok'"
          :data-text-preview-copy="rootAttr === 'text' ? '' : undefined"
          :data-table-preview-copy="rootAttr === 'table' ? '' : undefined"
          @click="emit('copy')"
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
          @click="emit('open-default')"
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

    <slot name="banner" />

    <div
      ref="scrollerEl"
      tabindex="0"
      role="region"
      :aria-label="scrollerAriaLabel"
      data-preview-content-host
      class="focus-ring-inset scrollbar-thin min-h-0 flex-1 overflow-auto bg-[var(--nicole-editor-bg)]"
    >
      <div
        v-if="state === 'loading'"
        class="grid h-full place-items-center text-[13px] text-[var(--text-muted)]"
      >
        正在读取
      </div>
      <slot v-else />
    </div>
  </div>
</template>
