<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { revealLabel, type AppPlatform } from "../app/platform";
import type { OpenPolicy } from "../app/tabs";

const props = defineProps<{
  name: string;
  size: number;
  folder: string;
  platform: AppPlatform;
  missing?: boolean;
  openPolicy?: OpenPolicy;
  reason?: string;
}>();

const emit = defineEmits<{
  "open-default": [];
  reveal: [];
  settled: [];
}>();

const rootEl = ref<HTMLDivElement | null>(null);

const extension = computed(() => {
  const index = props.name.lastIndexOf(".");
  return index <= 0 ? "文件" : props.name.slice(index + 1).toUpperCase();
});

const sizeLabel = computed(() => {
  if (props.size < 1024) {
    return `${props.size} B`;
  }
  if (props.size < 1024 * 1024) {
    return `${(props.size / 1024).toFixed(1)} KB`;
  }
  return `${(props.size / (1024 * 1024)).toFixed(1)} MB`;
});

const primaryMessage = computed(() => {
  if (props.missing) {
    return "文件已不在磁盘上";
  }
  return props.reason || "无法预览此类型的文件";
});

const isOpenBlocked = computed(() => props.openPolicy === "blocked");

function focusCanvas() {
  rootEl.value?.focus({ preventScroll: true });
}

defineExpose({ focusCanvas });

onMounted(() => {
  emit("settled");
});
</script>

<template>
  <div
    ref="rootEl"
    tabindex="0"
    class="focus-ring-inset grid h-full place-items-center px-6 py-10"
    data-non-markdown-placeholder
  >
    <div class="max-w-[420px] text-center">
      <div
        class="mx-auto mb-4 grid h-[68px] w-[56px] place-items-end justify-center rounded-md border-[1.5px] border-[var(--border-strong)] pb-2 text-[11px] text-[var(--text-muted)]"
        aria-hidden="true"
      >
        {{ extension }}
      </div>
      <p class="m-0 text-[13px] text-[var(--text-secondary)]" data-placeholder-reason>
        {{ primaryMessage }}
      </p>
      <p
        v-if="!missing && isOpenBlocked"
        class="mt-1 mb-0 text-[12px] text-[var(--text-muted)]"
        data-open-blocked-reason
      >
        此文件为可执行或脚本类型，已禁用直接打开
      </p>
      <p class="mt-1 mb-4 truncate text-[12px] tabular-nums text-[var(--text-muted)]" :title="folder">
        {{ name }} · {{ sizeLabel }} · {{ folder }}
      </p>
      <div v-if="!missing" class="flex justify-center gap-2">
        <button
          type="button"
          class="button-secondary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px] disabled:cursor-default disabled:opacity-40"
          :disabled="isOpenBlocked"
          @click="emit('open-default')"
        >
          用默认应用打开
        </button>
        <button
          type="button"
          class="button-secondary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
          @click="emit('reveal')"
        >
          {{ revealLabel(platform) }}
        </button>
      </div>
    </div>
  </div>
</template>
