<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { editSelectionRange, type TreeEditState } from "../app/file-tree";
import AppIcon, { type IconName } from "./AppIcon.vue";

const props = withDefaults(defineProps<{ editing: TreeEditState; depth?: number; icon?: IconName }>(), { depth: 0 });
const emit = defineEmits<{ "update:value": [value: string]; commit: [source: "enter" | "blur", id?: number]; cancel: [] }>();

const input = ref<HTMLInputElement | null>(null);
const cancelled = ref(false);
const composing = ref(false);

const resolvedIcon = computed<IconName>(() => props.icon ?? (props.editing.kind === "create-folder" ? "folder" : "file-text"));
const label = computed(() => (props.editing.kind === "rename" ? "重命名" : props.editing.kind === "create-folder" ? "新建文件夹" : "新建文件"));
const finish = (source: "enter" | "blur") => { if (!cancelled.value) emit("commit", source, props.editing.id); };

function handleKey(kind: "enter" | "esc", event: KeyboardEvent) {
  event.stopPropagation();
  if (composing.value || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (kind === "enter") finish("enter");
  else { cancelled.value = true; emit("cancel"); }
}

onMounted(() => void nextTick(() => {
  const el = input.value;
  if (!el) return;
  const [start, end] = editSelectionRange(props.editing);
  el.focus();
  el.setSelectionRange(start, end);
  el.scrollIntoView?.({ block: "nearest" });
}));
onBeforeUnmount(() => { cancelled.value = true; });
</script>

<template>
  <div data-inline-name-input class="flex h-[26px] items-center gap-1.5 pr-1" :style="{ paddingLeft: `${4 + depth * 14}px` }">
    <span class="w-3 shrink-0" />
    <AppIcon :name="resolvedIcon" :size="14" class="shrink-0 text-[var(--text-muted)]" />
    <input
      ref="input" :value="editing.value" :aria-label="label" type="text"
      class="h-[24px] min-w-0 flex-1 select-text rounded-[var(--radius-control)] border border-[var(--focus-ring-color)] bg-[var(--surface-canvas)] px-1.5 text-[13px] text-[var(--text-primary)] outline-none"
      @input="emit('update:value', ($event.target as HTMLInputElement).value)"
      @compositionstart="composing = true" @compositionend="composing = false"
      @click.stop @mousedown.stop
      @keydown.enter="handleKey('enter', $event)" @keydown.esc="handleKey('esc', $event)"
      @blur="composing = false; finish('blur')"
    />
  </div>
</template>
