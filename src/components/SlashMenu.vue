<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";

import {
  placeSlashMenu,
  SLASH_MENU_WIDTH,
  type SlashMenuPlacement,
  type SlashMenuState,
} from "../editor/slash";
import KeyHint from "./KeyHint.vue";

const props = defineProps<{ state: SlashMenuState }>();
const emit = defineEmits<{
  select: [index: number];
  highlight: [index: number];
}>();

const menu = ref<HTMLElement | null>(null);
const showLoading = computed(
  () => props.state.loading && props.state.items.length === 0,
);
const estimatedHeight = computed(
  () => 40 + props.state.items.length * 32 + (showLoading.value ? 32 : 0),
);
function currentAnchor() {
  return props.state.readAnchor ? props.state.readAnchor() : props.state.anchor;
}

const position = ref<SlashMenuPlacement>(
  placeSlashMenu(
    currentAnchor(),
    { width: SLASH_MENU_WIDTH, height: estimatedHeight.value },
    { width: window.innerWidth, height: window.innerHeight },
  ),
);
let resizeObserver: ResizeObserver | null = null;
let unsubscribe: (() => void) | null = null;

function updatePosition() {
  const rect = menu.value?.getBoundingClientRect();
  const width = rect && rect.width > 0 ? rect.width : SLASH_MENU_WIDTH;
  const height = rect && rect.height > 0 ? rect.height : estimatedHeight.value;
  position.value = placeSlashMenu(currentAnchor(), { width, height }, {
    width: window.innerWidth,
    height: window.innerHeight,
  });
}

function selectedItem() {
  return menu.value?.querySelector<HTMLElement>('[aria-selected="true"]');
}

watch(
  () => props.state.subscribe,
  (sub, _previous, onCleanup) => {
    unsubscribe?.();
    unsubscribe = sub ? sub(updatePosition) : null;
    onCleanup(() => {
      unsubscribe?.();
      unsubscribe = null;
    });
  },
  { immediate: true },
);

onMounted(() => {
  updatePosition();
  document.addEventListener("scroll", updatePosition, true);
  window.addEventListener("resize", updatePosition);
  if (typeof ResizeObserver !== "undefined" && menu.value) {
    resizeObserver = new ResizeObserver(updatePosition);
    resizeObserver.observe(menu.value);
  }
});

onBeforeUnmount(() => {
  unsubscribe?.();
  unsubscribe = null;
  resizeObserver?.disconnect();
  resizeObserver = null;
  document.removeEventListener("scroll", updatePosition, true);
  window.removeEventListener("resize", updatePosition);
});

watch(
  () => [
    props.state,
    props.state.query,
    props.state.items.length,
    props.state.loading,
  ],
  async () => {
    await nextTick();
    updatePosition();
  },
);

watch(
  () => props.state.selectedIndex,
  async () => {
    await nextTick();
    selectedItem()?.scrollIntoView?.({ block: "nearest" });
  },
);
</script>

<template>
  <Teleport to="body">
    <div
      ref="menu"
      class="surface-popover motion-enter-fade fixed w-[260px] overflow-hidden"
      :style="{
        left: `${position.left}px`,
        top: `${position.top}px`,
        zIndex: 'var(--z-popover)',
      }"
      role="listbox"
      aria-label="Slash 命令"
      :data-placement="position.placement"
      @mousedown.prevent
    >
      <div
        class="border-b border-[var(--border-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--text-muted)]"
      >
        {{ state.trigger }}{{ state.query }}
      </div>
      <div
        v-if="showLoading"
        class="flex h-8 items-center px-2.5 text-[12px] text-[var(--text-muted)]"
        role="status"
      >
        正在读取用户模板
      </div>
      <div class="py-1" role="presentation">
        <button
          v-for="(item, index) in state.items"
          :key="item.id"
          type="button"
          role="option"
          tabindex="-1"
          class="flex h-8 w-full items-center gap-2 px-2 text-left outline-none"
          :class="
            index === state.selectedIndex
              ? 'bg-[var(--nicole-selected-row)]'
              : 'hover:bg-[var(--surface-subtle)]'
          "
          :aria-selected="index === state.selectedIndex"
          :aria-label="
            item.shortcut ? `${item.label} ${item.shortcut}` : item.label
          "
          @pointerenter="emit('highlight', index)"
          @click="emit('select', index)"
        >
          <span
            class="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] font-mono text-[10px] font-medium leading-none text-[var(--text-secondary)]"
            aria-hidden="true"
          >
            {{ item.glyph }}
          </span>
          <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
          <KeyHint
            v-if="item.shortcut"
            :shortcut="item.shortcut"
            :tone="index === state.selectedIndex ? 'secondary' : 'muted'"
          />
        </button>
      </div>
    </div>
  </Teleport>
</template>
