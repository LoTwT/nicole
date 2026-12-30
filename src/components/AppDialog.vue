<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";

const props = defineProps<{ open: boolean; title: string; width?: number; compositionActive?: boolean }>();
const emit = defineEmits<{ cancel: [] }>();

const FOCUSABLE = 'button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])';
const titleId = `dialog-${useId()}`;
const panel = ref<HTMLElement | null>(null);
let previousFocus: HTMLElement | null = null;

const focusables = () => (panel.value ? [...panel.value.querySelectorAll<HTMLElement>(FOCUSABLE)] : []);

watch(() => props.open, async (open) => {
  if (open) {
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    await nextTick();
    const items = focusables();
    (items.find((i) => i.hasAttribute("data-autofocus")) ?? items[0])?.focus();
    return;
  }
  const restore = previousFocus;
  previousFocus = null;
  if (restore?.isConnected) { await nextTick(); restore.focus(); }
}, { flush: "post", immediate: true });

function handleKeydown(event: KeyboardEvent) {
  if (!props.open || props.compositionActive || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); return emit("cancel"); }
  if (event.key !== "Tab") return;
  const items = focusables();
  if (!items.length) return event.preventDefault();
  const first = items[0]!, last = items[items.length - 1]!;
  const active = document.activeElement;
  const outside = !panel.value?.contains(active);
  if (event.shiftKey && (active === first || outside)) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && (active === last || outside)) { event.preventDefault(); first.focus(); }
}

onMounted(() => document.addEventListener("keydown", handleKeydown, true));
onBeforeUnmount(() => {
  document.removeEventListener("keydown", handleKeydown, true);
  const restore = previousFocus;
  previousFocus = null;
  if (restore?.isConnected) restore.focus();
});
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="app-modal-scrim fixed inset-0 grid place-items-center" :style="{ zIndex: 'var(--z-modal)' }">
      <div
        ref="panel" role="dialog" aria-modal="true" :aria-labelledby="titleId"
        class="surface-popover motion-enter-dialog scrollbar-thin max-h-[calc(100vh-2rem)] overflow-auto p-5"
        :style="{ width: `min(${width ?? 440}px, calc(100vw - 2rem))` }"
      >
        <h2 :id="titleId" class="m-0 text-[15px] font-semibold text-[var(--text-primary)]">{{ title }}</h2>
        <div class="mt-3 text-[var(--text-secondary)]"><slot /></div>
        <div class="mt-5 flex justify-end gap-2"><slot name="actions" /></div>
      </div>
    </div>
  </Teleport>
</template>
