<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from "vue";
import type { AppPlatform } from "../app/platform";
import { filterPaletteFiles, filterPaletteHeadings, paletteModeForLeadingPrefix, paletteModeLabel, paletteModePrefix, type CommandPaletteMode } from "../app/command-palette";
import { filterCommands, loadPinyinMatcher, type PinyinMatcher } from "../commands/search";
import { formatCommandShortcut } from "../commands/registry";
import type { CommandDefinition } from "../commands/types";
import type { DocumentHeading } from "../editor/headings";
import AppIcon from "./AppIcon.vue";
import KeyHint from "./KeyHint.vue";

const props = defineProps<{
  mode: CommandPaletteMode; platform: AppPlatform; commands: readonly CommandDefinition[];
  commandsLoading?: boolean; workspaceOpen: boolean; recentFiles: readonly string[];
  recentCommandIds: readonly string[]; headings: readonly DocumentHeading[];
  headingsTruncated: boolean; hasMarkdown: boolean; loadFiles: () => Promise<string[]>;
}>();
const emit = defineEmits<{ close: []; "mode-change": [mode: CommandPaletteMode]; "run-command": [id: string]; "open-file": [path: string]; "jump-heading": [position: number] }>();

interface PaletteItem {
  key: string; kind: "command" | "file" | "heading"; label: string; detail: string;
  glyph: string; icon: "file-text" | null; level: number; shortcut: string | null; placeholder?: boolean;
}

const MODE_ANNOUNCEMENT_DELAY_MS = 50;
const RENDER_WINDOW = 120;
const SINGLE_ROW_HEIGHT = 32;
const DETAIL_ROW_HEIGHT = 44;
const SCROLL_OVERSCAN = 20;
const LIST_PADDING = 4;
const MODE_META = {
  command: { label: "命令面板，输入命令名称", placeholder: "搜索命令" },
  file: { label: "命令面板，输入文件名", placeholder: "搜索文件" },
  heading: { label: "命令面板，输入标题", placeholder: "搜索标题" },
} as const;

const panel = ref<HTMLElement | null>(null);
const input = ref<HTMLInputElement | null>(null);
const listbox = ref<HTMLElement | null>(null);
const mode = ref<CommandPaletteMode>(props.mode);
const inputValue = ref("");
const modeAnnouncement = ref("");
const selectedIndex = ref(0);
const windowStart = ref(0);
const composing = ref(false);
const compositionStartValue = ref("");
const matcher = shallowRef<PinyinMatcher | null>(null);
const pinyinLoading = ref(false);
const files = shallowRef<string[]>([]);
const filesLoading = ref(false);
const filesError = ref(false);
let modeAnnouncementTimer: ReturnType<typeof setTimeout> | null = null;

const instanceId = useId();
const listId = `command-palette-list-${instanceId}`;
const titleId = `command-palette-title-${instanceId}`;
const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

const modePrefix = computed(() => paletteModePrefix(mode.value));
const filteredCommands = computed(() => filterCommands(props.commands, inputValue.value, { matcher: matcher.value, recentIds: props.recentCommandIds }));
const filteredFiles = computed(() => filterPaletteFiles(files.value, inputValue.value, { matcher: matcher.value, recentFiles: props.recentFiles }));
const filteredHeadings = computed(() => filterPaletteHeadings(props.headings, inputValue.value, matcher.value));
const totalCount = computed(() => mode.value === "command" ? filteredCommands.value.length : mode.value === "file" ? filteredFiles.value.length : filteredHeadings.value.length);

const fileRowOffsets = computed(() => {
  const list = filteredFiles.value, out = new Int32Array(list.length + 1);
  for (let i = 0; i < list.length; i++) out[i + 1] = out[i]! + (list[i]!.includes("/") ? DETAIL_ROW_HEIGHT : SINGLE_ROW_HEIGHT);
  return out;
});
const rowOffset = (index: number): number =>
  mode.value === "file" ? fileRowOffsets.value[Math.max(0, Math.min(index, filteredFiles.value.length))] ?? 0 : index * SINGLE_ROW_HEIGHT;
function indexAtScrollTop(scrollTop: number): number {
  const total = totalCount.value;
  if (!total) return 0;
  if (mode.value !== "file") return Math.max(0, Math.min(Math.floor(scrollTop / SINGLE_ROW_HEIGHT), total - 1));
  const offsets = fileRowOffsets.value;
  let low = 0, high = total;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid + 1]! <= scrollTop) low = mid + 1;
    else high = mid;
  }
  return Math.min(low, total - 1);
}

const effectiveWindowStart = computed(() => {
  const total = totalCount.value;
  return total <= RENDER_WINDOW ? 0 : Math.max(0, Math.min(windowStart.value, total - RENDER_WINDOW));
});

function itemAt(index: number): PaletteItem {
  if (mode.value === "command") {
    const cmd = filteredCommands.value[index]!;
    return { key: `command:${cmd.id}`, kind: "command", label: cmd.label, detail: "", glyph: cmd.glyph ?? cmd.label.slice(0, 2), icon: null, level: 1, shortcut: formatCommandShortcut(cmd, props.platform) };
  }
  if (mode.value === "file") {
    const path = filteredFiles.value[index]!, slash = path.lastIndexOf("/");
    return { key: `file:${path}`, kind: "file", label: slash === -1 ? path : path.slice(slash + 1), detail: slash === -1 ? "" : path.slice(0, slash), glyph: "", icon: "file-text", level: 1, shortcut: null };
  }
  const h = filteredHeadings.value[index]!;
  return { key: `heading:${h.position}`, kind: "heading", label: h.text || "空标题", placeholder: h.text === "", detail: "", glyph: `H${h.level}`, icon: null, level: h.level, shortcut: null };
}

const visibleEntries = computed(() => {
  const start = effectiveWindowStart.value;
  const count = Math.max(0, Math.min(totalCount.value, start + RENDER_WINDOW) - start);
  return Array.from({ length: count }, (_, offset) => ({ index: start + offset, item: itemAt(start + offset) }));
});
const topSpacerHeight = computed(() => rowOffset(effectiveWindowStart.value));
const bottomSpacerHeight = computed(() => Math.max(0, rowOffset(totalCount.value) - rowOffset(effectiveWindowStart.value + visibleEntries.value.length)));
const activeDescendant = computed(() => {
  const total = totalCount.value, sel = selectedIndex.value, start = effectiveWindowStart.value;
  return total === 0 || sel < start || sel >= start + visibleEntries.value.length ? undefined : `command-palette-option-${instanceId}-${sel}`;
});

const emptyMessage = computed(() => {
  if (mode.value === "file" && !props.workspaceOpen) return "先打开一个文件夹";
  if (mode.value === "heading" && !props.hasMarkdown) return "当前没有打开的 Markdown 文件";
  if (mode.value === "command" && props.commandsLoading === true) return "正在读取用户模板";
  if (inputValue.value !== "" && matcher.value === null && pinyinLoading.value && totalCount.value === 0) return "正在搜索";
  if (mode.value === "command") return "没有匹配的命令";
  if (mode.value === "file") return filesLoading.value ? "正在读取文件" : filesError.value ? "读取文件列表失败" : inputValue.value === "" ? "没有 Markdown 文件" : "没有匹配的文件";
  return inputValue.value === "" ? "当前文档没有标题" : "没有匹配的标题";
});
const showEmpty = computed(() => totalCount.value === 0 && !composing.value && !(mode.value === "heading" && props.headingsTruncated));

function focusInput() {
  const len = inputValue.value.length;
  input.value?.focus(); input.value?.setSelectionRange(len, len);
}
function clearModeAnnouncement() {
  if (modeAnnouncementTimer !== null) { clearTimeout(modeAnnouncementTimer); modeAnnouncementTimer = null; }
  modeAnnouncement.value = "";
}
function announceMode(next: CommandPaletteMode) {
  clearModeAnnouncement();
  modeAnnouncementTimer = setTimeout(() => { modeAnnouncementTimer = null; modeAnnouncement.value = `${paletteModeLabel(next)}模式`; }, MODE_ANNOUNCEMENT_DELAY_MS);
}
function adoptLeadingPrefix(previousValue: string) {
  if (mode.value !== "file" || previousValue !== "") return;
  const next = paletteModeForLeadingPrefix(inputValue.value);
  if (next === null) return;
  mode.value = next; announceMode(next); inputValue.value = inputValue.value.slice(1);
  void nextTick(focusInput);
}
function switchMode(next: CommandPaletteMode) {
  announceMode(next);
  if (mode.value !== next) { mode.value = next; void nextTick(focusInput); }
}
function keepPanelFocus(event: MouseEvent) {
  if (event.target !== input.value) { event.preventDefault(); input.value?.focus(); }
}

defineExpose({ switchMode });

function ensureWindowCovers(index: number, total = totalCount.value) {
  if (total <= RENDER_WINDOW) { windowStart.value = 0; return; }
  const start = effectiveWindowStart.value;
  if (index < start) windowStart.value = Math.max(0, index);
  else if (index >= start + RENDER_WINDOW) windowStart.value = Math.min(total - RENDER_WINDOW, index - RENDER_WINDOW + 1);
}

function handleListScroll() {
  const el = listbox.value, total = totalCount.value;
  if (!el || total <= RENDER_WINDOW) return;
  const first = indexAtScrollTop(Math.max(0, el.scrollTop - LIST_PADDING));
  const nextStart = Math.max(0, Math.min(first - SCROLL_OVERSCAN, total - RENDER_WINDOW));
  if (nextStart !== windowStart.value) windowStart.value = nextStart;
}

function moveSelection(delta: number) {
  const total = totalCount.value;
  if (!total) return;
  const next = (selectedIndex.value + delta + total) % total;
  selectedIndex.value = next;
  ensureWindowCovers(next, total);
  void nextTick(() => {
    const el = listbox.value;
    if (el && el.clientHeight > 0) {
      const top = LIST_PADDING + rowOffset(next), bottom = LIST_PADDING + rowOffset(next + 1);
      if (top < el.scrollTop) el.scrollTop = Math.max(0, top - LIST_PADDING);
      else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom + LIST_PADDING - el.clientHeight;
    } else {
      panel.value?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
    }
  });
}

function execute(index = selectedIndex.value) {
  if (composing.value || index < 0 || index >= totalCount.value) return;
  if (mode.value === "command") emit("run-command", filteredCommands.value[index]!.id);
  else if (mode.value === "file") emit("open-file", filteredFiles.value[index]!);
  else emit("jump-heading", filteredHeadings.value[index]!.position);
}

function handleInputKeydown(event: KeyboardEvent) {
  if (composing.value || event.isComposing || event.keyCode === 229) return;
  const { key } = event;
  if (key === "Backspace" && mode.value !== "file" && inputValue.value === "" && (input.value?.selectionStart ?? 0) === 0 && (input.value?.selectionEnd ?? 0) === 0) {
    event.preventDefault(); event.stopPropagation(); return switchMode("file");
  }
  if (key === "Escape") { event.preventDefault(); event.stopPropagation(); emit("close"); }
  else if (key === "ArrowDown" || key === "ArrowUp") { event.preventDefault(); event.stopPropagation(); moveSelection(key === "ArrowDown" ? 1 : -1); }
  else if (key === "Enter") { event.preventDefault(); event.stopPropagation(); execute(); }
  else if (key === "Tab") { event.preventDefault(); input.value?.focus(); }
}

function handleCompositionEnd() {
  composing.value = false;
  const startValue = compositionStartValue.value;
  void nextTick(() => {
    adoptLeadingPrefix(startValue);
    if (totalCount.value > 0 && selectedIndex.value >= totalCount.value) selectedIndex.value = totalCount.value - 1;
  });
}

onMounted(async () => {
  pinyinLoading.value = true;
  void loadPinyinMatcher().then((loaded) => { matcher.value = loaded; }).catch(() => {}).finally(() => { pinyinLoading.value = false; });
  if (props.workspaceOpen) {
    filesLoading.value = true;
    void props.loadFiles().then((loaded) => { files.value = loaded.filter((p) => /\.md$/i.test(p)); }).catch(() => { filesError.value = true; }).finally(() => { filesLoading.value = false; });
  }
  await nextTick();
  focusInput();
});
onBeforeUnmount(() => { clearModeAnnouncement(); if (previousFocus?.isConnected) previousFocus.focus(); });

const resetWindow = () => { selectedIndex.value = 0; windowStart.value = 0; if (listbox.value) listbox.value.scrollTop = 0; };
watch(inputValue, (_val, prev) => { resetWindow(); if (!composing.value) adoptLeadingPrefix(prev); });
watch(totalCount, (len) => { if (!len) resetWindow(); else if (selectedIndex.value >= len) { selectedIndex.value = len - 1; ensureWindowCovers(len - 1, len); } });
watch(mode, (next) => { resetWindow(); emit("mode-change", next); });
</script>

<template>
  <Teleport to="body">
    <div class="command-palette-scrim fixed inset-0" :style="{ zIndex: 'var(--z-overlay)' }" @mousedown.self="emit('close')">
      <section ref="panel" role="dialog" aria-modal="true" :aria-labelledby="titleId" :style="{ top: '72px' }" class="surface-popover motion-enter-popover absolute left-1/2 flex max-h-[min(70vh,480px)] w-[min(560px,calc(100%-48px))] -translate-x-1/2 flex-col overflow-hidden" @mousedown="keepPanelFocus">
        <h2 :id="titleId" class="sr-only">{{ paletteModeLabel(mode) }}面板</h2>
        <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{{ modeAnnouncement }}</p>
        <div class="command-palette-input-row flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-4">
          <span v-if="modePrefix" class="flex h-8 w-4 shrink-0 -translate-y-px select-none items-center justify-center text-[14px] font-medium text-[var(--text-muted)]" aria-hidden="true">{{ modePrefix }}</span>
          <input
            ref="input" v-model="inputValue" type="text" role="combobox" aria-autocomplete="list" aria-haspopup="listbox"
            class="command-palette-input h-8 min-w-0 flex-1 appearance-none border-0 bg-transparent px-0 text-[13px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
            :aria-label="MODE_META[mode].label" :aria-expanded="true" :aria-controls="listId" :aria-activedescendant="activeDescendant"
            :placeholder="MODE_META[mode].placeholder" autocomplete="off" autocapitalize="off" spellcheck="false"
            @keydown="handleInputKeydown" @compositionstart="composing = true; compositionStartValue = inputValue" @compositionend="handleCompositionEnd"
          />
        </div>

        <div :id="listId" ref="listbox" class="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-1" role="listbox" :aria-label="`${paletteModeLabel(mode)}列表`" @mousedown.prevent @scroll="handleListScroll">
          <div v-if="topSpacerHeight > 0" aria-hidden="true" :style="{ height: `${topSpacerHeight}px` }" />
          <button
            v-for="{ item, index } in visibleEntries" :id="`command-palette-option-${instanceId}-${index}`" :key="item.key"
            type="button" role="option" tabindex="-1" :aria-selected="index === selectedIndex"
            :aria-setsize="totalCount" :aria-posinset="index + 1" :aria-label="item.shortcut ? `${item.label} ${item.shortcut}` : item.label"
            class="flex w-full shrink-0 items-center gap-2 rounded-[var(--radius-control)] px-2 py-1 text-left"
            :class="[item.detail ? 'h-11' : 'h-8', index === selectedIndex ? 'bg-[var(--nicole-selected-row)]' : 'hover:bg-[var(--surface-subtle)]']"
            :style="{ paddingLeft: `${8 + (item.kind === 'heading' ? (item.level - 1) * 12 : 0)}px` }"
            @pointerenter="selectedIndex = index" @click="execute(index)"
          >
            <span v-if="item.icon" class="grid size-[22px] shrink-0 place-items-center text-[var(--text-muted)]" aria-hidden="true"><AppIcon :name="item.icon" :size="14" /></span>
            <span v-else class="grid h-[22px] min-w-[22px] shrink-0 place-items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-1 font-mono text-[10px] font-medium leading-none text-[var(--text-secondary)]" aria-hidden="true">{{ item.glyph }}</span>
            <span class="min-w-0 flex-1">
              <span class="block truncate" :class="{ 'text-[var(--text-secondary)]': item.placeholder && index === selectedIndex, 'text-[var(--text-muted)]': item.placeholder && index !== selectedIndex }">{{ item.label }}</span>
              <span v-if="item.detail" class="block truncate text-[11px]" :class="index === selectedIndex ? 'text-[var(--text-secondary)]' : 'text-[var(--text-muted)]'">{{ item.detail }}</span>
            </span>
            <KeyHint v-if="item.shortcut" :shortcut="item.shortcut" :tone="index === selectedIndex ? 'secondary' : 'muted'" />
          </button>
          <div v-if="bottomSpacerHeight > 0" aria-hidden="true" :style="{ height: `${bottomSpacerHeight}px` }" />
          <p v-if="mode === 'heading' && headingsTruncated" class="m-0 px-3 py-2 text-center text-[12px] text-[var(--text-muted)]">文档较大，部分标题尚未解析</p>
          <p v-if="showEmpty" class="m-0 px-3 py-5 text-center text-[12px] text-[var(--text-muted)]">{{ emptyMessage }}</p>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.command-palette-input:focus, .command-palette-input:focus-visible { outline: none; }
@media (prefers-contrast: more) { .command-palette-input-row { border-bottom-color: var(--focus-ring-color); } }
@media (forced-colors: active) { .command-palette-input-row { border-bottom-color: Highlight; } }
</style>
