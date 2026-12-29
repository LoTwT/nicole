<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";

const props = defineProps<{
  value: string;
  selectStart?: number;
  selectEnd?: number;
  label: string;
}>();

const emit = defineEmits<{
  "update:value": [value: string];
  commit: [source: "enter" | "blur"];
  cancel: [];
}>();

const input = ref<HTMLInputElement | null>(null);
const cancelled = ref(false);
const composing = ref(false);

function isComposingEvent(event: KeyboardEvent): boolean {
  return composing.value || event.isComposing || event.keyCode === 229;
}

function finish(source: "enter" | "blur") {
  if (cancelled.value) {
    return;
  }
  emit("commit", source);
}

function cancel() {
  cancelled.value = true;
  emit("cancel");
}

function handleEnter(event: KeyboardEvent) {
  event.stopPropagation();
  if (isComposingEvent(event)) {
    return;
  }
  event.preventDefault();
  finish("enter");
}

function handleEscape(event: KeyboardEvent) {
  event.stopPropagation();
  if (isComposingEvent(event)) {
    return;
  }
  event.preventDefault();
  cancel();
}

function handleBlur() {
  composing.value = false;
  finish("blur");
}

onMounted(() => {
  void nextTick(() => {
    const element = input.value;
    if (!element) {
      return;
    }
    element.focus();
    element.setSelectionRange(
      props.selectStart ?? 0,
      props.selectEnd ?? props.value.length,
    );
  });
});
</script>

<template>
  <input
    ref="input"
    :value="value"
    :aria-label="label"
    type="text"
    class="h-[24px] min-w-0 flex-1 select-text rounded-[var(--radius-control)] border border-[var(--focus-ring-color)] bg-[var(--surface-canvas)] px-1.5 text-[13px] text-[var(--text-primary)] outline-none"
    @input="emit('update:value', ($event.target as HTMLInputElement).value)"
    @compositionstart="composing = true"
    @compositionend="composing = false"
    @click.stop
    @mousedown.stop
    @keydown.enter="handleEnter"
    @keydown.esc="handleEscape"
    @blur="handleBlur"
  />
</template>
