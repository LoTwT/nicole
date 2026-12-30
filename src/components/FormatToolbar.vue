<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { AppPlatform } from "../app/platform";
import type { FormatToolbarState } from "../commands/format";
import { commandShortcut, getCommand } from "../commands/registry";
import type { CommandDefinition } from "../commands/types";
import AppIcon, { type IconName } from "./AppIcon.vue";
import { focusFirstMenuItem, focusIsLostToPage, useDropdownMenu } from "./dropdown-menu";
import KeyHint from "./KeyHint.vue";

interface CommandItem { kind: "command"; key: string; group: number; command: CommandDefinition }
interface ParagraphItem { kind: "paragraph"; key: "paragraph"; group: 2; commands: readonly CommandDefinition[] }
type ToolbarItem = CommandItem | ParagraphItem;
type MenuKind = "paragraph" | "more";

const props = defineProps<{ platform: AppPlatform; active: FormatToolbarState; disabled: boolean }>();
const emit = defineEmits<{ run: [id: string]; "menus-will-open": []; "focus-editor": [] }>();

const INLINE_IDS = ["format.bold", "format.italic", "format.strikethrough", "format.inline-code", "format.link"] as const;
const PARAGRAPH_TYPE_IDS = ["format.paragraph", "format.heading-1", "format.heading-2", "format.heading-3"] as const;
const PARAGRAPH_ACTION_IDS = ["format.bullet-list", "format.ordered-list", "format.task-list", "format.quote", "format.code-block"] as const;
const CONTENT_IDS = ["insert.table", "insert.image"] as const;
const MENU_ITEM_CLS = "focus-ring flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left hover:bg-[var(--surface-subtle)] disabled:cursor-default disabled:opacity-40";
const GAP = 4, SEPARATOR_WIDTH = 1, SIDE_PADDING = 32;

const definitions = (ids: readonly string[]) => ids.flatMap((id) => getCommand(id) ?? []);
const toCmdItems = (ids: readonly string[], group: number): CommandItem[] =>
  definitions(ids).map((command) => ({ kind: "command", key: command.id, group, command }));

const paragraphCommands = computed(() => definitions(PARAGRAPH_TYPE_IDS));
const allItems = computed<ToolbarItem[]>(() => [
  ...toCmdItems(INLINE_IDS, 1),
  ...(paragraphCommands.value.length ? [{ kind: "paragraph" as const, key: "paragraph" as const, group: 2 as const, commands: paragraphCommands.value }] : []),
  ...toCmdItems(PARAGRAPH_ACTION_IDS, 2),
  ...toCmdItems(CONTENT_IDS, 3),
]);
const paragraphCommand = computed(() => paragraphCommands.value.find((c) => c.id === props.active.paragraph) ?? paragraphCommands.value[0]);

const root = ref<HTMLElement | null>(null);
const measureRow = ref<HTMLElement | null>(null);
const paragraphTrigger = ref<HTMLButtonElement | null>(null);
const paragraphMenu = ref<HTMLElement | null>(null);
const moreTrigger = ref<HTMLButtonElement | null>(null);
const moreMenu = ref<HTMLElement | null>(null);
const openMenu = ref<MenuKind | null>(null);
const visibleKeys = ref<ReadonlySet<string> | null>(null);
let resizeObserver: ResizeObserver | null = null;

const setParagraphTrigger = (el: unknown) => { paragraphTrigger.value = el instanceof HTMLButtonElement ? el : null; };
const setParagraphMenu = (el: unknown) => { paragraphMenu.value = el instanceof HTMLElement ? el : null; };
const iconFor = (cmd: CommandDefinition) => (cmd.icon ?? "pilcrow") as IconName;
const isActive = (id: string) => props.active.active.has(id);
function commandTitle(cmd: CommandDefinition): string {
  const sc = commandShortcut(cmd.id, props.platform);
  return sc === "" ? cmd.label : `${cmd.label} ${sc}`;
}

const paragraphOpen = computed(() => openMenu.value === "paragraph");
const moreOpen = computed(() => openMenu.value === "more");
const hasMore = computed(() => visibleKeys.value !== null);
const paragraphVisible = computed(() => visibleKeys.value === null || visibleKeys.value.has("paragraph"));
const visibleItems = computed(() => (visibleKeys.value === null ? allItems.value : allItems.value.filter((i) => visibleKeys.value!.has(i.key))));

const moreEntries = computed(() => {
  const keys = visibleKeys.value;
  if (keys === null) return [];
  const entries: { key: string; command: CommandDefinition; paragraphType: boolean; dividerBefore: boolean }[] = [];
  let prevGroup = 0;
  for (const item of allItems.value) {
    if (keys.has(item.key)) continue;
    for (const command of item.kind === "paragraph" ? item.commands : [item.command]) {
      entries.push({ key: command.id, command, paragraphType: item.kind === "paragraph", dividerBefore: entries.length > 0 && item.group !== prevGroup });
      prevGroup = item.group;
    }
  }
  return entries;
});

function fitItems(items: readonly ToolbarItem[], widths: ReadonlyMap<string, number>, available: number, moreWidth: number): ReadonlySet<string> | null {
  if (available <= 0 || items.every((i) => (widths.get(i.key) ?? 0) === 0)) return null;
  const reserve = GAP + moreWidth, visible = new Set<string>();
  let totalUsed = 0, totalGroup = 0, fitUsed = 0, fitGroup = 0, fitting = true;
  for (const item of items) {
    const w = widths.get(item.key) ?? 0;
    const step = (prev: number) => w + (prev === 0 ? 0 : GAP + (prev !== item.group ? SEPARATOR_WIDTH + GAP : 0));
    totalUsed += step(totalGroup); totalGroup = item.group;
    if (fitting) {
      const add = step(fitGroup);
      if (fitUsed + add + reserve <= available) { fitUsed += add; fitGroup = item.group; visible.add(item.key); } else fitting = false;
    }
  }
  return totalUsed <= available ? null : visible;
}

function updateLayout() {
  const toolbar = root.value, mirror = measureRow.value;
  if (!toolbar || !mirror) return;
  const available = Math.max(0, toolbar.getBoundingClientRect().width - SIDE_PADDING);
  const widths = new Map<string, number>();
  for (const el of mirror.querySelectorAll<HTMLElement>("[data-measure-key]")) {
    widths.set(el.dataset.measureKey!, el.getBoundingClientRect().width || el.offsetWidth || 0);
  }
  visibleKeys.value = fitItems(allItems.value, widths, available, widths.get("__more") ?? 0);
}

const dropdown = useDropdownMenu({
  container: root, isOpen: () => openMenu.value !== null,
  onDismiss: () => closeMenus(), onEscape: () => closeMenus(true),
});

function focusedMenuKind(): MenuKind | null {
  const kind = openMenu.value;
  if (kind === null) return null;
  const menu = kind === "paragraph" ? paragraphMenu.value : moreMenu.value;
  return document.activeElement instanceof Node && (menu?.contains(document.activeElement) ?? false) ? kind : null;
}

const visibleMenuTrigger = (kind: MenuKind) =>
  kind === "paragraph" ? (paragraphVisible.value ? paragraphTrigger.value : null) : (hasMore.value ? moreTrigger.value : null);

function closeMenus(restoreFocus = false) {
  dropdown.cancelPendingFocusRestore();
  const kind = openMenu.value;
  openMenu.value = null;
  if (!restoreFocus || kind === null) return;
  dropdown.scheduleFocusRestore(() => {
    const direct = visibleMenuTrigger(kind), fallback = visibleMenuTrigger(kind === "paragraph" ? "more" : "paragraph");
    const trigger = direct?.isConnected ? direct : fallback?.isConnected ? fallback : null;
    if (trigger) trigger.focus(); else emit("focus-editor");
  });
}

const closeForLayout = () => closeMenus(focusedMenuKind() !== null);

function toggleMenu(kind: MenuKind) {
  if (props.disabled) return;
  if (openMenu.value === kind) return closeMenus(true);
  closeMenus(); emit("menus-will-open"); openMenu.value = kind;
  void nextTick(() => focusFirstMenuItem(kind === "paragraph" ? paragraphMenu.value : moreMenu.value));
}

function run(commandId: string) { if (!props.disabled) { closeMenus(); emit("run", commandId); } }

watch([() => props.disabled, hasMore, paragraphVisible], ([disabled, more, pVis]) => {
  if (disabled || (!more && moreOpen.value) || (!pVis && paragraphOpen.value)) closeForLayout();
});
watch(visibleKeys, () => {
  const focused = focusedMenuKind();
  if (focused !== null) void nextTick(() => { if (openMenu.value === focused && focusedMenuKind() === null) closeMenus(focusIsLostToPage()); });
}, { flush: "sync" });
watch(() => props.active.paragraph, () => void nextTick(updateLayout));

onMounted(() => {
  window.addEventListener("resize", updateLayout);
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(updateLayout);
    if (root.value) resizeObserver.observe(root.value);
    if (measureRow.value) resizeObserver.observe(measureRow.value);
  }
  void nextTick(updateLayout);
});
onBeforeUnmount(() => { window.removeEventListener("resize", updateLayout); resizeObserver?.disconnect(); resizeObserver = null; });

defineExpose({ closeMenus });
</script>

<template>
  <div ref="root" data-format-toolbar class="relative flex h-9 shrink-0 items-center justify-center border-b border-[var(--border-subtle)] bg-[var(--nicole-toolbar-bg)] px-4" @keydown="dropdown.handleKeydown">
    <div data-format-row class="flex h-full min-w-0 items-center gap-1">
      <template v-for="(item, index) in visibleItems" :key="item.key">
        <span v-if="index > 0 && item.group !== visibleItems[index - 1]!.group" class="h-5 w-px shrink-0 bg-[var(--border-subtle)]" aria-hidden="true" />
        <button
          v-if="item.kind === 'command'" type="button" :disabled="disabled" :data-format-command="item.command.id" :data-active="isActive(item.command.id) ? '' : undefined"
          class="icon-button focus-ring size-7 shrink-0 rounded-[var(--radius-control)] [--icon-button-fg:var(--text-secondary)]"
          :class="{ 'bg-[var(--accent-soft)] text-[var(--text-primary)]': isActive(item.command.id) }"
          :aria-label="commandTitle(item.command)" :aria-pressed="isActive(item.command.id)" :title="commandTitle(item.command)"
          @mousedown.prevent @click="run(item.command.id)"
        ><AppIcon :name="iconFor(item.command)" :size="15" /></button>

        <div v-else class="relative">
          <button
            :ref="setParagraphTrigger" type="button" data-format-paragraph-trigger :disabled="disabled" :aria-expanded="paragraphOpen" aria-haspopup="menu" aria-label="段落类型" title="段落类型"
            class="focus-ring flex h-7 shrink-0 items-center gap-1 rounded-[var(--radius-control)] px-2 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
            :class="{ 'bg-[var(--accent-soft)] text-[var(--text-primary)]': isActive(paragraphCommand?.id ?? '') }"
            @mousedown.prevent @click="toggleMenu('paragraph')"
          >
            <AppIcon v-if="paragraphCommand" :name="iconFor(paragraphCommand)" :size="14" />
            <span>{{ paragraphCommand?.label ?? "正文" }}</span><AppIcon name="chevron-down" :size="12" />
          </button>

          <div v-if="paragraphOpen" :ref="setParagraphMenu" data-format-menu="paragraph" role="menu" aria-label="段落类型" class="surface-popover motion-enter-popover absolute left-0 top-[calc(100%+4px)] z-[var(--z-popover)] w-48 p-1">
            <button
              v-for="cmd in paragraphCommands" :key="cmd.id" type="button" role="menuitemradio" :disabled="disabled"
              :aria-checked="active.paragraph === cmd.id" :aria-label="commandTitle(cmd)" :title="commandTitle(cmd)" :data-format-command="cmd.id"
              :class="[MENU_ITEM_CLS, { 'bg-[var(--accent-soft)]': active.paragraph === cmd.id }]"
              @mousedown.prevent @click="run(cmd.id)"
            ><AppIcon :name="iconFor(cmd)" :size="14" /><span class="flex-1">{{ cmd.label }}</span><KeyHint :shortcut="commandShortcut(cmd.id, platform)" /></button>
          </div>
        </div>
      </template>

      <div v-if="hasMore" class="relative">
        <button ref="moreTrigger" type="button" data-format-more :disabled="disabled" :aria-expanded="moreOpen" aria-haspopup="menu" aria-label="更多" title="更多" class="icon-button focus-ring size-7 shrink-0 rounded-[var(--radius-control)] [--icon-button-fg:var(--text-secondary)]" @mousedown.prevent @click="toggleMenu('more')"><AppIcon name="more" :size="16" /></button>
        <div v-if="moreOpen" ref="moreMenu" data-format-menu="more" role="menu" aria-label="更多格式" class="surface-popover motion-enter-popover scrollbar-thin absolute right-0 top-[calc(100%+4px)] z-[var(--z-popover)] max-h-[min(70vh,420px)] w-56 overflow-y-auto p-1">
          <template v-for="entry in moreEntries" :key="entry.key">
            <div v-if="entry.dividerBefore" class="my-1 h-px bg-[var(--border-subtle)]" role="separator" />
            <button
              type="button" role="menuitem" :disabled="disabled" :data-format-command="entry.command.id" :aria-label="commandTitle(entry.command)" :title="commandTitle(entry.command)"
              :class="[MENU_ITEM_CLS, { 'bg-[var(--accent-soft)]': isActive(entry.command.id) || (entry.paragraphType && active.paragraph === entry.command.id) }]"
              @mousedown.prevent @click="run(entry.command.id)"
            ><AppIcon :name="iconFor(entry.command)" :size="14" /><span class="flex-1">{{ entry.command.label }}</span><KeyHint :shortcut="commandShortcut(entry.command.id, platform)" /></button>
          </template>
        </div>
      </div>
    </div>

    <div ref="measureRow" data-format-measure aria-hidden="true" class="pointer-events-none invisible absolute left-[-10000px] top-0 flex h-9 items-center gap-1">
      <template v-for="item in allItems" :key="`measure-${item.key}`">
        <span v-if="item.kind === 'command'" :data-measure-key="item.command.id" class="grid size-7 place-items-center"><AppIcon :name="iconFor(item.command)" :size="15" /></span>
        <span v-else data-measure-key="paragraph" class="flex h-7 items-center gap-1 px-2 text-[12px]"><AppIcon v-if="paragraphCommand" :name="iconFor(paragraphCommand)" :size="14" /><span>{{ paragraphCommand?.label ?? "正文" }}</span><AppIcon name="chevron-down" :size="12" /></span>
      </template>
      <span data-measure-key="__more" class="grid size-7 place-items-center"><AppIcon name="more" :size="16" /></span>
    </div>
  </div>
</template>
