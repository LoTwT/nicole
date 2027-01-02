<script setup lang="ts">
import { computed } from "vue";
import type { AppPlatform } from "../app/platform";
import { commandShortcut } from "../commands/registry";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{ platform: AppPlatform }>();
const emit = defineEmits<{ "new-file": [trigger?: HTMLElement | null]; "quick-open": [] }>();

const actions = computed(() => [
  { icon: "file-plus" as const, label: "新建文件", hint: `新建文件 ${commandShortcut("app.new-file", props.platform)}`, run: (e: MouseEvent) => emit("new-file", e.currentTarget instanceof HTMLElement ? e.currentTarget : null) },
  { icon: "search" as const, label: "快速打开", hint: `快速打开 ${commandShortcut("nav.quick-open", props.platform)}`, run: () => emit("quick-open") },
]);
</script>

<template>
  <div class="relative h-full">
    <div class="scrollbar-thin flex h-full items-center justify-center overflow-auto px-6 py-10">
      <div class="text-center">
        <p class="m-0 text-[13px] text-[var(--text-secondary)]">选择一个文件开始写作</p>
        <div class="mt-3 flex flex-wrap items-center justify-center gap-2.5">
          <button
            v-for="act in actions" :key="act.label" type="button" :aria-label="act.hint" :title="act.hint"
            class="button-secondary focus-ring inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-[14px] py-[7px] text-[12px]"
            @click="act.run($event)"
          >
            <AppIcon :name="act.icon" :size="14" class="text-[var(--text-secondary)]" />
            {{ act.label }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
