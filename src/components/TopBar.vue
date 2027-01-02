<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { EditorMode } from "../editor";
import type { AppPlatform } from "../app/platform";
import { commandShortcut } from "../commands/registry";
import AppIcon from "./AppIcon.vue";
import { focusFirstMenuItem, focusIsLostToPage, useDropdownMenu } from "./dropdown-menu";
import KeyHint from "./KeyHint.vue";

export interface TopBarTab {
  id: number; name: string; suffix: string | null; title: string;
  problem: "danger" | "warning" | null; problemLabel: string;
}

const props = defineProps<{
  tabs: readonly TopBarTab[]; activeTabId: number | null; mode: EditorMode; platform: AppPlatform;
  compact: boolean; sidebarShown: boolean; showSidebarToggle: boolean; showOpenFolder: boolean;
  showMode: boolean; forceSource?: boolean; showOutline: boolean; outlineEnabled: boolean;
  outlineOn: boolean; comparisonAvailable?: boolean; comparisonOn?: boolean;
}>();

const emit = defineEmits<{
  "close-tab": [id: number]; "activate-tab": [id: number]; "tab-menu": [id: number, x: number, y: number];
  "set-mode": [mode: EditorMode]; "toggle-sidebar": []; "toggle-outline": []; "open-folder": [];
  "mode-menu-will-open": []; "reorder-tab": [sourceId: number, targetId: number, after: boolean]; "toggle-comparison": [];
}>();

const FORCE_SOURCE_REASON = "文档过大或包含超长单行，已自动使用源码模式";
const modes: readonly { id: EditorMode; label: string; full: string; command: "mode.live" | "mode.immersive" | "mode.source"; icon: "live" | "immersive" | "source" }[] = [
  { id: "live", label: "预览", full: "实时预览", command: "mode.live", icon: "live" },
  { id: "immersive", label: "沉浸", full: "沉浸", command: "mode.immersive", icon: "immersive" },
  { id: "source", label: "源码", full: "源码", command: "mode.source", icon: "source" },
];

const modeMenuOpen = ref(false);
const modeArea = ref<HTMLElement | null>(null);
const modeToggle = ref<HTMLButtonElement | null>(null);
const tablist = ref<HTMLElement | null>(null);
const comparisonToggle = ref<HTMLButtonElement | null>(null);
const enteringTabIds = ref<Set<number>>(new Set());
const draggingTab = ref<number | null>(null);
const dropTarget = ref<{ id: number; after: boolean } | null>(null);
const tabOverflow = ref<"none" | "left" | "right" | "both">("none");

let seenTabIds = new Set<number>(props.tabs.map((tab) => tab.id));
let resizeObserver: ResizeObserver | null = null;
let suppressTabClick = false;
let dragClickTimer: ReturnType<typeof setTimeout> | null = null;

watch(() => props.tabs.map((t) => t.id), (nextIds) => {
  const added = nextIds.filter((id) => !seenTabIds.has(id));
  if (added.length === 1 && seenTabIds.size > 0 && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    enteringTabIds.value = new Set([...enteringTabIds.value, added[0]!]);
  }
  seenTabIds = new Set(nextIds);
}, { flush: "sync" });

function clearTabEntering(tabId: number) {
  if (!enteringTabIds.value.has(tabId)) return;
  const next = new Set(enteringTabIds.value);
  next.delete(tabId);
  enteringTabIds.value = next;
}

const isAfterMidpoint = (e: DragEvent) => { const b = (e.currentTarget as HTMLElement).getBoundingClientRect(); return e.clientX >= b.left + b.width / 2; };

function startTabDrag(event: DragEvent, id: number) {
  if (event.target instanceof Element && event.target.closest("button")) return event.preventDefault();
  draggingTab.value = id;
  closeModeMenu();
  if (event.dataTransfer) { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("application/x-nicole-tab", String(id)); }
}

function dragOverTab(event: DragEvent, id: number) {
  if (draggingTab.value === null || draggingTab.value === id) return;
  event.preventDefault(); event.stopPropagation();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  dropTarget.value = { id, after: isAfterMidpoint(event) };
}

function endTabDrag() {
  if (draggingTab.value !== null) {
    suppressTabClick = true;
    if (dragClickTimer !== null) clearTimeout(dragClickTimer);
    dragClickTimer = setTimeout(() => { suppressTabClick = false; dragClickTimer = null; }, 0);
  }
  draggingTab.value = null; dropTarget.value = null;
}

function dropTab(event: DragEvent, id: number) {
  const sourceId = draggingTab.value;
  if (sourceId === null) return;
  event.preventDefault(); event.stopPropagation();
  if (sourceId !== id) emit("reorder-tab", sourceId, id, isAfterMidpoint(event));
  endTabDrag();
}

const activeMode = computed(() => modes.find((m) => m.id === props.mode) ?? modes[0]!);
const isModeDisabled = (id: EditorMode) => props.forceSource === true && id !== "source";
const tabHoverCls = (tabId: number) => (tabId === props.activeTabId ? "hover:bg-[var(--surface-subtle)]" : "hover:bg-[var(--surface-muted)]");
const sidebarHint = computed(() => `显示侧栏 ${commandShortcut("nav.toggle-sidebar", props.platform)}`);
const outlineHint = computed(() => `显示或隐藏大纲 ${commandShortcut("nav.toggle-outline", props.platform)}`);
function modeTitle(id: EditorMode): string {
  if (isModeDisabled(id)) return FORCE_SOURCE_REASON;
  const item = modes.find((e) => e.id === id) ?? modes[0]!;
  return `${item.full} ${commandShortcut(item.command, props.platform)}`;
}

const modeDropdown = useDropdownMenu({
  container: modeArea,
  isOpen: () => modeMenuOpen.value,
  onDismiss: closeModeMenu,
  onEscape: () => {
    modeMenuOpen.value = false;
    modeDropdown.scheduleFocusRestore(() => {
      const t = modeToggle.value;
      if (t?.isConnected && (focusIsLostToPage() || document.activeElement === t)) t.focus();
    });
  },
});

function closeModeMenu() { modeDropdown.cancelPendingFocusRestore(); modeMenuOpen.value = false; }
function chooseMode(next: EditorMode) { if (!isModeDisabled(next)) { closeModeMenu(); emit("set-mode", next); } }
function toggleModeMenu() {
  if (modeMenuOpen.value) return closeModeMenu();
  emit("mode-menu-will-open"); modeMenuOpen.value = true;
  void nextTick(() => focusFirstMenuItem(modeArea.value));
}

const tabElements = () => [...(tablist.value?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
const scrollIntoStrip = (el?: HTMLElement) => el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });

function updateTabOverflow() {
  const el = tablist.value;
  if (!el) { tabOverflow.value = "none"; return; }
  const l = el.scrollLeft > 1, r = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
  tabOverflow.value = l && r ? "both" : l ? "left" : r ? "right" : "none";
}

function scrollActiveTabIntoView() {
  scrollIntoStrip(tabElements().find((el) => el.dataset.tabId === String(props.activeTabId)));
  updateTabOverflow();
}

function focusTab(index: number) {
  const els = tabElements();
  if (!els.length) return;
  const el = els[(index + els.length) % els.length]!;
  el.focus(); scrollIntoStrip(el);
}

function handleTabKeydown(event: KeyboardEvent, index: number) {
  if (event.isComposing || event.keyCode === 229) return;
  const isArrow = event.key === "ArrowLeft" || event.key === "ArrowRight";
  const step = event.key === "ArrowRight" ? 1 : -1;
  if (event.target === event.currentTarget && event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && isArrow) {
    event.preventDefault(); event.stopPropagation();
    const target = props.tabs[index + step];
    if (target) emit("reorder-tab", props.tabs[index]!.id, target.id, step === 1);
  } else if (isArrow) {
    event.preventDefault(); focusTab(index + step);
  } else if ((event.key === "Enter" || event.key === " ") && event.target === event.currentTarget) {
    event.preventDefault(); emit("activate-tab", props.tabs[index]!.id);
  }
}

watch(() => [props.activeTabId, props.tabs.map((t) => `${t.id}:${t.name}:${t.suffix ?? ""}`).join("|")] as const, async () => {
  await nextTick(); scrollActiveTabIntoView();
});

onMounted(() => {
  scrollActiveTabIntoView();
  if (typeof ResizeObserver !== "undefined" && tablist.value) { resizeObserver = new ResizeObserver(scrollActiveTabIntoView); resizeObserver.observe(tablist.value); }
});
onBeforeUnmount(() => { resizeObserver?.disconnect(); resizeObserver = null; if (dragClickTimer !== null) clearTimeout(dragClickTimer); });

defineExpose({ closeModeMenu, focusComparisonToggle: () => comparisonToggle.value?.focus() });
</script>

<template>
  <header class="app-drag topbar relative flex h-10 shrink-0 items-center gap-2 pl-2" :class="{ 'topbar--inset-left': !sidebarShown }" @keydown="modeDropdown.handleKeydown">
    <button v-if="showSidebarToggle" type="button" data-sidebar-toggle :aria-label="sidebarHint" :title="sidebarHint" class="app-no-drag icon-button focus-ring size-7 shrink-0 rounded-[var(--radius-control)]" @mousedown.prevent @click="emit('toggle-sidebar')"><AppIcon name="sidebar" /></button>
    <button v-if="showOpenFolder" type="button" class="app-no-drag focus-ring flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]" @click="emit('open-folder')"><AppIcon name="folder" :size="14" />打开文件夹</button>

    <div ref="tablist" role="tablist" aria-label="打开的标签页" :data-overflow="tabOverflow === 'none' ? undefined : tabOverflow" class="app-no-drag scrollbar-none -mx-1 -my-1 flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overflow-y-hidden px-1 py-1 scroll-px-4" @scroll.passive="updateTabOverflow">
      <div
        v-for="(tab, index) in tabs" :key="tab.id" role="tab" draggable="true" :title="tab.title"
        :aria-selected="tab.id === activeTabId" :data-tab-id="tab.id" :tabindex="tab.id === activeTabId ? 0 : -1"
        class="group relative flex h-7 min-w-24 max-w-50 shrink-0 select-none items-center gap-1.5 rounded-[var(--radius-control)] pl-3 pr-1.5 transition-colors"
        :class="[tab.id === activeTabId ? 'bg-[var(--surface-muted)] text-[var(--text-primary)]' : 'text-[var(--text-muted)] hover:bg-[var(--surface-subtle)]', { 'opacity-50': draggingTab === tab.id, 'motion-enter-fade': enteringTabIds.has(tab.id) }]"
        :data-entering="enteringTabIds.has(tab.id) ? '' : undefined"
        :data-drop-position="dropTarget?.id === tab.id ? (dropTarget.after ? 'after' : 'before') : undefined"
        @animationend.self="clearTabEntering(tab.id)"
        @click="!suppressTabClick && draggingTab === null && emit('activate-tab', tab.id)"
        @dragstart="startTabDrag($event, tab.id)" @dragover="dragOverTab($event, tab.id)" @drop="dropTab($event, tab.id)" @dragend="endTabDrag"
        @auxclick.middle.prevent="emit('close-tab', tab.id)" @contextmenu.prevent="emit('tab-menu', tab.id, $event.clientX, $event.clientY)" @keydown="handleTabKeydown($event, index)"
      >
        <span class="truncate text-[12px]" :class="tab.suffix ? 'max-w-27 shrink-0' : 'min-w-0'">{{ tab.name }}</span>
        <span v-if="tab.suffix" class="min-w-0 shrink truncate text-[11px] text-[var(--text-muted)]">{{ tab.suffix }}</span>
        <button v-if="tab.problem" type="button" :title="tab.problemLabel" :aria-label="`关闭 ${tab.name}：${tab.problemLabel}`" class="focus-ring ml-auto grid size-4 shrink-0 place-items-center rounded-[var(--radius-sm)]" :class="tabHoverCls(tab.id)" @click.stop="emit('close-tab', tab.id)">
          <span class="size-[7px] rounded-full" :class="tab.problem === 'danger' ? 'bg-[var(--status-danger-fg)]' : 'bg-[var(--status-warning-fg)]'" role="img" :aria-label="tab.problemLabel" />
        </button>
        <button v-else type="button" :aria-label="`关闭 ${tab.name}`" class="focus-ring ml-auto grid size-4 shrink-0 place-items-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition-[opacity,background-color,color] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover:opacity-100" :class="[tab.id === activeTabId ? 'opacity-100' : 'opacity-0', tabHoverCls(tab.id)]" @click.stop="emit('close-tab', tab.id)"><AppIcon name="close" :size="12" /></button>
      </div>
    </div>

    <div ref="modeArea" class="app-no-drag relative flex shrink-0 items-center gap-1">
      <button
        v-if="comparisonAvailable" ref="comparisonToggle" type="button" data-comparison-toggle :aria-pressed="comparisonOn === true" aria-controls="comparison-pane" title="显示或隐藏只读文档对照"
        class="focus-ring h-7 shrink-0 rounded-[var(--radius-control)] px-2 text-[12px] transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        :class="comparisonOn ? 'bg-[var(--surface-subtle)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'"
        @mousedown.prevent @click="emit('toggle-comparison')"
      >对照</button>

      <div v-if="showMode" class="flex gap-0.5 rounded-[var(--radius-control)] border border-[var(--border-subtle)] p-0.5" role="group" aria-label="编辑模式">
        <div v-if="compact" class="relative">
          <button ref="modeToggle" type="button" aria-haspopup="menu" :aria-expanded="modeMenuOpen" class="icon-button focus-ring size-6 [--icon-button-fg:var(--text-secondary)]" :aria-label="`编辑模式：${activeMode.full}`" :title="modeTitle(activeMode.id)" @click="toggleModeMenu"><AppIcon :name="activeMode.icon" :size="14" /></button>
          <div v-if="modeMenuOpen" role="menu" class="surface-popover motion-enter-popover absolute right-0 top-[calc(100%+4px)] z-[var(--z-popover)] w-44 p-1">
            <button
              v-for="item in modes" :key="item.id" type="button" role="menuitemradio" :aria-checked="mode === item.id" :disabled="isModeDisabled(item.id)" :title="modeTitle(item.id)"
              :aria-label="isModeDisabled(item.id) ? `${item.full}（${FORCE_SOURCE_REASON}）` : `${item.full} ${commandShortcut(item.command, platform)}`"
              class="focus-ring flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
              @click="chooseMode(item.id)"
            ><AppIcon :name="item.icon" :size="14" /><span class="flex-1">{{ item.full }}</span><KeyHint :shortcut="commandShortcut(item.command, platform)" /></button>
          </div>
        </div>
        <template v-else>
          <button
            v-for="item in modes" :key="item.id" type="button" :aria-pressed="mode === item.id" :disabled="isModeDisabled(item.id)" :title="modeTitle(item.id)"
            class="focus-ring rounded-[var(--radius-sm)] px-2 py-0.5 text-[12px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-[var(--text-muted)]"
            :class="{ 'bg-[var(--surface-subtle)] text-[var(--text-primary)]': mode === item.id }"
            @click="chooseMode(item.id)"
          >{{ item.label }}</button>
        </template>
      </div>

      <button v-if="showOutline" type="button" data-outline-toggle :disabled="!outlineEnabled" class="icon-button focus-ring size-7 shrink-0 rounded-[var(--radius-control)]" :class="{ 'bg-[var(--surface-subtle)] text-[var(--text-primary)]': outlineOn }" :aria-label="outlineHint" :aria-pressed="outlineOn" :aria-expanded="outlineOn" aria-controls="outline-panel" :title="outlineHint" @click="emit('toggle-outline')"><AppIcon name="outline" /></button>
    </div>
  </header>
</template>

<style scoped>
[data-overflow="left"] { -webkit-mask-image: linear-gradient(to right, transparent 0, black 16px, black 100%); mask-image: linear-gradient(to right, transparent 0, black 16px, black 100%); }
[data-overflow="right"] { -webkit-mask-image: linear-gradient(to right, black 0, black calc(100% - 16px), transparent 100%); mask-image: linear-gradient(to right, black 0, black calc(100% - 16px), transparent 100%); }
[data-overflow="both"] { -webkit-mask-image: linear-gradient(to right, transparent 0, black 16px, black calc(100% - 16px), transparent 100%); mask-image: linear-gradient(to right, transparent 0, black 16px, black calc(100% - 16px), transparent 100%); }
[data-drop-position]::after { content: ""; position: absolute; top: 3px; bottom: 3px; width: 2px; background: var(--focus-ring-color); }
[data-drop-position="before"]::after { left: 0; }
[data-drop-position="after"]::after { right: 0; }
</style>
