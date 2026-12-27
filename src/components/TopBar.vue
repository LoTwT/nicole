<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";

import type { EditorMode } from "../editor";
import type { AppPlatform } from "../app/platform";
import { commandShortcut } from "../commands/registry";
import AppIcon from "./AppIcon.vue";
import {
  focusFirstMenuItem,
  focusIsLostToPage,
  useDropdownMenu,
} from "./dropdown-menu";
import KeyHint from "./KeyHint.vue";

export interface TopBarTab {
  id: number;
  name: string;
  suffix: string | null;
  title: string;
  problem: "danger" | "warning" | null;
  problemLabel: string;
}

const props = defineProps<{
  tabs: readonly TopBarTab[];
  activeTabId: number | null;
  mode: EditorMode;
  platform: AppPlatform;
  compact: boolean;
  sidebarShown: boolean;
  showSidebarToggle: boolean;
  showOpenFolder: boolean;
  showMode: boolean;
  forceSource?: boolean;
  showOutline: boolean;
  outlineEnabled: boolean;
  outlineOn: boolean;
  comparisonAvailable?: boolean;
  comparisonOn?: boolean;
}>();

const emit = defineEmits<{
  "close-tab": [id: number];
  "activate-tab": [id: number];
  "tab-menu": [id: number, x: number, y: number];
  "set-mode": [mode: EditorMode];
  "toggle-sidebar": [];
  "toggle-outline": [];
  "open-folder": [];
  "mode-menu-will-open": [];
  "reorder-tab": [sourceId: number, targetId: number, after: boolean];
  "toggle-comparison": [];
}>();

const modes: readonly {
  id: EditorMode;
  label: string;
  full: string;
  command: "mode.live" | "mode.immersive" | "mode.source";
  icon: "live" | "immersive" | "source";
}[] = [
  { id: "live", label: "预览", full: "实时预览", command: "mode.live", icon: "live" },
  { id: "immersive", label: "沉浸", full: "沉浸", command: "mode.immersive", icon: "immersive" },
  { id: "source", label: "源码", full: "源码", command: "mode.source", icon: "source" },
];

const modeMenuOpen = ref(false);
const modeArea = ref<HTMLElement | null>(null);
const modeToggle = ref<HTMLButtonElement | null>(null);
const tablist = ref<HTMLElement | null>(null);
const enteringTabIds = ref<Set<number>>(new Set());
let seenTabIds = new Set<number>(props.tabs.map((tab) => tab.id));

watch(
  () => props.tabs.map((tab) => tab.id),
  (nextIds) => {
    const added = nextIds.filter((id) => !seenTabIds.has(id));
    if (
      added.length === 1 &&
      seenTabIds.size > 0 &&
      !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      const nextEntering = new Set(enteringTabIds.value);
      nextEntering.add(added[0]!);
      enteringTabIds.value = nextEntering;
    }
    seenTabIds = new Set(nextIds);
  },
  { flush: "sync" },
);

function clearTabEntering(tabId: number) {
  if (!enteringTabIds.value.has(tabId)) return;
  const nextEntering = new Set(enteringTabIds.value);
  nextEntering.delete(tabId);
  enteringTabIds.value = nextEntering;
}
const comparisonToggle = ref<HTMLButtonElement | null>(null);
let resizeObserver: ResizeObserver | null = null;
const draggingTab = ref<number | null>(null);
const dropTarget = ref<{ id: number; after: boolean } | null>(null);
let suppressTabClick = false;
let dragClickTimer: ReturnType<typeof setTimeout> | null = null;

function activateClickedTab(id: number) {
  if (!suppressTabClick && draggingTab.value === null) emit("activate-tab", id);
}

function startTabDrag(event: DragEvent, id: number) {
  if (event.target instanceof Element && event.target.closest("button")) {
    event.preventDefault();
    return;
  }
  draggingTab.value = id;
  closeModeMenu();
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-nicole-tab", String(id));
  }
}

function dragOverTab(event: DragEvent, id: number) {
  if (draggingTab.value === null || draggingTab.value === id) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
  dropTarget.value = { id, after: event.clientX >= bounds.left + bounds.width / 2 };
}

function endTabDrag() {
  if (draggingTab.value !== null) {
    suppressTabClick = true;
    if (dragClickTimer !== null) clearTimeout(dragClickTimer);
    dragClickTimer = setTimeout(() => {
      suppressTabClick = false;
      dragClickTimer = null;
    }, 0);
  }
  draggingTab.value = null;
  dropTarget.value = null;
}

function dropTab(event: DragEvent, id: number) {
  const sourceId = draggingTab.value;
  if (sourceId === null) return;
  event.preventDefault();
  event.stopPropagation();
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const after = event.clientX >= bounds.left + bounds.width / 2;
  if (sourceId !== id) emit("reorder-tab", sourceId, id, after);
  endTabDrag();
}

const activeMode = computed(
  () => modes.find((item) => item.id === props.mode) ?? modes[0]!,
);

function tabControlHoverClass(tabId: number): string {
  return tabId === props.activeTabId
    ? "hover:bg-[var(--surface-subtle)]"
    : "hover:bg-[var(--surface-muted)]";
}

const FORCE_SOURCE_REASON = "文档过大或包含超长单行，已自动使用源码模式";

function isModeDisabled(id: EditorMode): boolean {
  return props.forceSource === true && id !== "source";
}

function modeTitle(id: EditorMode): string {
  if (isModeDisabled(id)) {
    return FORCE_SOURCE_REASON;
  }
  const item = modes.find((entry) => entry.id === id) ?? modes[0]!;
  return `${item.full} ${commandShortcut(item.command, props.platform)}`;
}

const modeDropdown = useDropdownMenu({
  container: modeArea,
  isOpen: () => modeMenuOpen.value,
  onDismiss: closeModeMenu,
  onEscape: closeModeMenuByEscape,
});

function chooseMode(next: EditorMode) {
  if (isModeDisabled(next)) return;
  closeModeMenu();
  emit("set-mode", next);
}

function closeModeMenu() {
  modeDropdown.cancelPendingFocusRestore();
  modeMenuOpen.value = false;
}

function closeModeMenuByEscape() {
  modeMenuOpen.value = false;
  modeDropdown.scheduleFocusRestore(() => {
    const toggle = modeToggle.value;
    if (!toggle?.isConnected) return;
    if (!focusIsLostToPage() && document.activeElement !== toggle) return;
    toggle.focus();
  });
}

function toggleModeMenu() {
  if (modeMenuOpen.value) {
    closeModeMenu();
    return;
  }
  emit("mode-menu-will-open");
  modeMenuOpen.value = true;
  void nextTick(() => focusFirstMenuItem(modeArea.value));
}

function tabElements(): HTMLElement[] {
  return [
    ...(tablist.value?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []),
  ];
}

type TabOverflowState = "none" | "left" | "right" | "both";
const tabOverflow = ref<TabOverflowState>("none");

function updateTabOverflow() {
  const el = tablist.value;
  if (!el) {
    if (tabOverflow.value !== "none") {
      tabOverflow.value = "none";
    }
    return;
  }
  const left = el.scrollLeft > 1;
  const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
  const next: TabOverflowState =
    left && right ? "both" : left ? "left" : right ? "right" : "none";
  if (tabOverflow.value !== next) {
    tabOverflow.value = next;
  }
}

function scrollActiveTabIntoView() {
  const active = tabElements().find(
    (element) => element.dataset.tabId === String(props.activeTabId),
  );
  active?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  updateTabOverflow();
}

function focusTab(index: number) {
  const elements = tabElements();
  if (elements.length === 0) {
    return;
  }
  const next = (index + elements.length) % elements.length;
  const element = elements[next]!;
  element.focus();
  element.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

function handleTabKeydown(event: KeyboardEvent, index: number) {
  if (event.isComposing || event.keyCode === 229) return;
  if (
    event.target === event.currentTarget && event.altKey && event.shiftKey &&
    !event.ctrlKey && !event.metaKey &&
    (event.key === "ArrowLeft" || event.key === "ArrowRight")
  ) {
    event.preventDefault();
    event.stopPropagation();
    const target = props.tabs[index + (event.key === "ArrowRight" ? 1 : -1)];
    if (target) emit("reorder-tab", props.tabs[index]!.id, target.id, event.key === "ArrowRight");
    return;
  }
  if (event.key === "ArrowRight") {
    event.preventDefault();
    focusTab(index + 1);
    return;
  }
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    focusTab(index - 1);
    return;
  }
  if (
    (event.key === "Enter" || event.key === " ") &&
    event.target === event.currentTarget
  ) {
    event.preventDefault();
    emit("activate-tab", props.tabs[index]!.id);
  }
}

watch(
  () => [
    props.activeTabId,
    props.tabs.map((tab) => `${tab.id}:${tab.name}:${tab.suffix ?? ""}`).join("|"),
  ] as const,
  async () => {
    await nextTick();
    scrollActiveTabIntoView();
  },
);

onMounted(() => {
  scrollActiveTabIntoView();
  if (typeof ResizeObserver !== "undefined" && tablist.value) {
    resizeObserver = new ResizeObserver(() => scrollActiveTabIntoView());
    resizeObserver.observe(tablist.value);
  }
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (dragClickTimer !== null) clearTimeout(dragClickTimer);
});

function focusComparisonToggle() {
  comparisonToggle.value?.focus();
}

defineExpose({ closeModeMenu, focusComparisonToggle });
</script>

<template>
  <header
    class="app-drag topbar relative flex h-10 shrink-0 items-center gap-2 pl-2"
    :class="{ 'topbar--inset-left': !sidebarShown }"
    @keydown="modeDropdown.handleKeydown"
  >
    <button
      v-if="showSidebarToggle"
      type="button"
      data-sidebar-toggle
      class="app-no-drag icon-button focus-ring size-7 shrink-0 rounded-[var(--radius-control)]"
      :aria-label="`显示侧栏 ${commandShortcut('nav.toggle-sidebar', platform)}`"
      :title="`显示侧栏 ${commandShortcut('nav.toggle-sidebar', platform)}`"
      @mousedown.prevent
      @click="emit('toggle-sidebar')"
    >
      <AppIcon name="sidebar" />
    </button>

    <button
      v-if="showOpenFolder"
      type="button"
      class="app-no-drag focus-ring flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
      @click="emit('open-folder')"
    >
      <AppIcon name="folder" :size="14" />
      打开文件夹
    </button>

    <div
      ref="tablist"
      :data-overflow="tabOverflow === 'none' ? undefined : tabOverflow"
      class="app-no-drag scrollbar-none -mx-1 -my-1 flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overflow-y-hidden px-1 py-1 scroll-px-4"
      role="tablist"
      aria-label="打开的标签页"
      @scroll.passive="updateTabOverflow"
    >
      <div
        v-for="(tab, index) in tabs"
        :key="tab.id"
        role="tab"
        :aria-selected="tab.id === activeTabId"
        :data-tab-id="tab.id"
        :tabindex="tab.id === activeTabId ? 0 : -1"
        draggable="true"
        class="group relative flex h-7 min-w-24 max-w-50 shrink-0 select-none items-center gap-1.5 rounded-[var(--radius-control)] pl-3 pr-1.5 transition-colors"
        :class="[
          tab.id === activeTabId
            ? 'bg-[var(--surface-muted)] text-[var(--text-primary)]'
            : 'text-[var(--text-muted)] hover:bg-[var(--surface-subtle)]',
          { 'opacity-50': draggingTab === tab.id },
          { 'motion-enter-fade': enteringTabIds.has(tab.id) },
        ]"
        :data-entering="enteringTabIds.has(tab.id) ? '' : undefined"
        :data-drop-position="dropTarget?.id === tab.id ? (dropTarget.after ? 'after' : 'before') : undefined"
        :title="tab.title"
        @animationend.self="clearTabEntering(tab.id)"
        @click="activateClickedTab(tab.id)"
        @dragstart="startTabDrag($event, tab.id)"
        @dragover="dragOverTab($event, tab.id)"
        @drop="dropTab($event, tab.id)"
        @dragend="endTabDrag"
        @auxclick.middle.prevent="emit('close-tab', tab.id)"
        @contextmenu.prevent="
          emit('tab-menu', tab.id, $event.clientX, $event.clientY)
        "
        @keydown="handleTabKeydown($event, index)"
      >
        <span class="min-w-0 flex-1 truncate text-[12px]">{{ tab.name }}</span>
        <span
          v-if="tab.suffix"
          class="shrink-0 text-[11px] text-[var(--text-muted)]"
        >
          {{ tab.suffix }}
        </span>
        <button
          v-if="tab.problem"
          type="button"
          class="focus-ring grid size-4 shrink-0 place-items-center rounded-[var(--radius-sm)]"
          :class="tabControlHoverClass(tab.id)"
          :title="tab.problemLabel"
          :aria-label="`关闭 ${tab.name}：${tab.problemLabel}`"
          @click.stop="emit('close-tab', tab.id)"
        >
          <span
            class="size-[7px] rounded-full"
            :class="
              tab.problem === 'danger'
                ? 'bg-[var(--status-danger-fg)]'
                : 'bg-[var(--status-warning-fg)]'
            "
            role="img"
            :aria-label="tab.problemLabel"
          ></span>
        </button>
        <button
          v-else
          type="button"
          class="focus-ring grid size-4 shrink-0 place-items-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition-[opacity,background-color,color] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover:opacity-100"
          :class="[
            tab.id === activeTabId ? 'opacity-100' : 'opacity-0',
            tabControlHoverClass(tab.id),
          ]"
          :aria-label="`关闭 ${tab.name}`"
          @click.stop="emit('close-tab', tab.id)"
        >
          <AppIcon name="close" :size="12" />
        </button>
      </div>
    </div>

    <div ref="modeArea" class="app-no-drag relative flex shrink-0 items-center gap-1">
      <button
        v-if="comparisonAvailable"
        ref="comparisonToggle"
        type="button"
        data-comparison-toggle
        class="focus-ring h-7 shrink-0 rounded-[var(--radius-control)] px-2 text-[12px] transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        :class="
          comparisonOn
            ? 'bg-[var(--surface-subtle)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)]'
        "
        :aria-pressed="comparisonOn === true"
        aria-controls="comparison-pane"
        title="显示或隐藏只读文档对照"
        @mousedown.prevent
        @click="emit('toggle-comparison')"
      >
        对照
      </button>
      <div
        v-if="showMode"
        class="flex gap-0.5 rounded-[var(--radius-control)] border border-[var(--border-subtle)] p-0.5"
        role="group"
        aria-label="编辑模式"
      >
        <div v-if="compact" class="relative">
          <button
            ref="modeToggle"
            type="button"
            class="icon-button focus-ring size-6 [--icon-button-fg:var(--text-secondary)]"
            :aria-label="`编辑模式：${activeMode.full}`"
            :title="modeTitle(activeMode.id)"
            :aria-expanded="modeMenuOpen"
            aria-haspopup="menu"
            @click="toggleModeMenu"
          >
            <AppIcon :name="activeMode.icon" :size="14" />
          </button>
          <div
            v-if="modeMenuOpen"
            role="menu"
            class="surface-popover motion-enter-popover absolute right-0 top-[calc(100%+4px)] z-[var(--z-popover)] w-44 p-1"
          >
            <button
              v-for="item in modes"
              :key="item.id"
              type="button"
              role="menuitemradio"
              :aria-checked="mode === item.id"
              :disabled="isModeDisabled(item.id)"
              :title="modeTitle(item.id)"
              :aria-label="isModeDisabled(item.id) ? `${item.full}（${FORCE_SOURCE_REASON}）` : `${item.full} ${commandShortcut(item.command, platform)}`"
              class="focus-ring flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
              @click="chooseMode(item.id)"
            >
              <AppIcon :name="item.icon" :size="14" />
              <span class="flex-1">{{ item.full }}</span>
              <KeyHint :shortcut="commandShortcut(item.command, platform)" />
            </button>
          </div>
        </div>
        <template v-else>
          <button
            v-for="item in modes"
            :key="item.id"
            type="button"
            class="focus-ring rounded-[var(--radius-sm)] px-2 py-0.5 text-[12px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-[var(--text-muted)]"
            :class="{ 'bg-[var(--surface-subtle)] text-[var(--text-primary)]': mode === item.id }"
            :aria-pressed="mode === item.id"
            :disabled="isModeDisabled(item.id)"
            :title="modeTitle(item.id)"
            @click="chooseMode(item.id)"
          >
            {{ item.label }}
          </button>
        </template>
      </div>

      <button
        v-if="showOutline"
        type="button"
        data-outline-toggle
        class="icon-button focus-ring size-7 shrink-0 rounded-[var(--radius-control)]"
        :class="{ 'bg-[var(--surface-subtle)] text-[var(--text-primary)]': outlineOn }"
        :disabled="!outlineEnabled"
        :aria-label="`显示或隐藏大纲 ${commandShortcut('nav.toggle-outline', platform)}`"
        :aria-pressed="outlineOn"
        :aria-expanded="outlineOn"
        aria-controls="outline-panel"
        :title="`显示或隐藏大纲 ${commandShortcut('nav.toggle-outline', platform)}`"
        @click="emit('toggle-outline')"
      >
        <AppIcon name="outline" />
      </button>
    </div>
  </header>
</template>

<style scoped>
[data-overflow="left"] {
  -webkit-mask-image: linear-gradient(to right, transparent 0, black 16px, black 100%);
  mask-image: linear-gradient(to right, transparent 0, black 16px, black 100%);
}
[data-overflow="right"] {
  -webkit-mask-image: linear-gradient(to right, black 0, black calc(100% - 16px), transparent 100%);
  mask-image: linear-gradient(to right, black 0, black calc(100% - 16px), transparent 100%);
}
[data-overflow="both"] {
  -webkit-mask-image: linear-gradient(to right, transparent 0, black 16px, black calc(100% - 16px), transparent 100%);
  mask-image: linear-gradient(to right, transparent 0, black 16px, black calc(100% - 16px), transparent 100%);
}
[data-drop-position]::after {
  content: "";
  position: absolute;
  top: 3px;
  bottom: 3px;
  width: 2px;
  background: var(--focus-ring-color);
}
[data-drop-position="before"]::after { left: 0; }
[data-drop-position="after"]::after { right: 0; }
</style>
