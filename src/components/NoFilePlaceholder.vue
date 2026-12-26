<script setup lang="ts">
import { computed } from "vue";

import type { AppPlatform } from "../app/platform";
import { commandShortcut } from "../commands/registry";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{
  platform: AppPlatform;
}>();

const emit = defineEmits<{
  "new-file": [];
  "quick-open": [];
}>();

const newFileKey = computed(() =>
  commandShortcut("app.new-file", props.platform),
);
const quickOpenKey = computed(() =>
  commandShortcut("nav.quick-open", props.platform),
);
</script>

<template>
  <div class="relative h-full">
    <div
      class="scrollbar-thin flex h-full items-center justify-center overflow-auto px-6 py-10"
    >
      <div class="text-center">
        <p class="m-0 text-[13px] text-[var(--text-secondary)]">
          选择一个文件开始写作
        </p>
        <div class="mt-3 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            class="button-secondary focus-ring inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-[14px] py-[7px] text-[12px]"
            :aria-label="`新建文件 ${newFileKey}`"
            :title="`新建文件 ${newFileKey}`"
            @click="emit('new-file')"
          >
            <AppIcon
              name="file-plus"
              :size="14"
              class="text-[var(--text-secondary)]"
            />
            新建文件
          </button>
          <button
            type="button"
            class="button-secondary focus-ring inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-[14px] py-[7px] text-[12px]"
            :aria-label="`快速打开 ${quickOpenKey}`"
            :title="`快速打开 ${quickOpenKey}`"
            @click="emit('quick-open')"
          >
            <AppIcon
              name="search"
              :size="14"
              class="text-[var(--text-secondary)]"
            />
            快速打开
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
