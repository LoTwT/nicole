<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, triggerRef, watch } from "vue";
import { formatSearchSummary, searchErrorText, searchLineFromPart, splitSearchPath, type SearchFileGroup, type SearchOpenTarget, type SearchResultLine } from "../app/workspace-search";
import { searchWorkspace, type WorkspaceSearch } from "../services/search";

const props = withDefaults(defineProps<{ generation: number; autoFocus?: boolean }>(), { autoFocus: true });
const emit = defineEmits<{ close: []; "open-result": [target: SearchOpenTarget] }>();

type SearchStatus = "idle" | "searching" | "done" | "truncated" | "error";
const OPT_BTN = "focus-ring grid size-5 shrink-0 place-items-center rounded-[var(--radius-sm)] text-[11px] text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]";
const OPT_ON = "bg-[var(--nicole-selected-row)] text-[var(--text-primary)]";

const input = ref<HTMLInputElement | null>(null);
const resultsContainer = ref<HTMLElement | null>(null);
const query = ref("");
const caseSensitive = ref(false);
const regex = ref(false);
const composing = ref(false);
const groups = shallowRef<SearchFileGroup[]>([]);
const status = ref<SearchStatus>("idle");
const errorText = ref("");
const summaryFiles = ref(0);
const summaryMatches = ref(0);
const resultsScrolled = ref(false);

const groupByPath = new Map<string, SearchFileGroup>();
let session = 0;
let current: WorkspaceSearch | null = null;
let hadQuery = false;
let microtaskFlushQueued = false;
let rafFlushHandle: number | null = null;
let dirtyGroups = false;

function cancelPendingFlush() {
  microtaskFlushQueued = false;
  dirtyGroups = false;
  if (rafFlushHandle !== null) { cancelAnimationFrame(rafFlushHandle); rafFlushHandle = null; }
}

function flushGroupsNow() {
  if (rafFlushHandle !== null) { cancelAnimationFrame(rafFlushHandle); rafFlushHandle = null; }
  microtaskFlushQueued = false;
  if (dirtyGroups) { dirtyGroups = false; triggerRef(groups); }
}

function scheduleGroupsFlush() {
  dirtyGroups = true;
  if (groups.value.length < 32) {
    if (!microtaskFlushQueued) { microtaskFlushQueued = true; queueMicrotask(flushGroupsNow); }
  } else if (rafFlushHandle === null && !microtaskFlushQueued) {
    rafFlushHandle = requestAnimationFrame(() => { rafFlushHandle = null; flushGroupsNow(); });
  }
}

const statusText = computed(() =>
  status.value === "idle" ? "输入内容开始搜索"
  : status.value === "searching" ? "正在搜索"
  : status.value === "done" ? formatSearchSummary(summaryFiles.value, summaryMatches.value)
  : status.value === "truncated" ? "结果过多，请缩小范围" : errorText.value,
);

function cancelSearch() {
  session += 1;
  cancelPendingFlush();
  current?.close();
  current = null;
}

function resetResults() {
  cancelPendingFlush();
  groupByPath.clear();
  groups.value = [];
  summaryFiles.value = 0;
  summaryMatches.value = 0;
  errorText.value = "";
}

function startSearch() {
  cancelSearch();
  resetResults();
  if (query.value === "") { status.value = "idle"; return; }
  status.value = "searching";
  const id = session;
  try {
    current = searchWorkspace(
      { generation: props.generation, query: query.value, caseSensitive: caseSensitive.value, regex: regex.value },
      (part) => {
        if (id !== session) return;
        const line = searchLineFromPart(part);
        if (!line) return;
        const existing = groupByPath.get(line.path);
        if (!existing) {
          const created: SearchFileGroup = { path: line.path, ...splitSearchPath(line.path), matchCount: line.matches.length, lines: [line] };
          groupByPath.set(line.path, created);
          groups.value.push(created);
        } else {
          existing.matchCount += line.matches.length;
          existing.lines.push(line);
        }
        scheduleGroupsFlush();
      },
    );
  } catch (error) {
    errorText.value = searchErrorText(error);
    status.value = "error";
    return;
  }
  void current.result.then(
    (summary) => {
      if (id !== session) return;
      current = null; flushGroupsNow();
      summaryFiles.value = summary.files; summaryMatches.value = summary.matches;
      status.value = summary.truncated ? "truncated" : "done";
    },
    (error: unknown) => {
      if (id !== session) return;
      current = null; flushGroupsNow();
      errorText.value = searchErrorText(error); status.value = "error";
    },
  );
}

function updateQuery(value: string) {
  if (value === query.value) return;
  query.value = value;
  if (value === "") {
    cancelSearch(); resetResults(); status.value = "idle";
    if (hadQuery) emit("close");
    return;
  }
  hadQuery = true;
  startSearch();
}

function toggleOption(kind: "case" | "regex") {
  if (kind === "case") caseSensitive.value = !caseSensitive.value; else regex.value = !regex.value;
  if (query.value !== "") startSearch();
}

function openLine(line: SearchResultLine, event?: MouseEvent) {
  let match = line.matches[0];
  if (event?.target instanceof Element) {
    const raw = event.target.closest("[data-search-match]")?.getAttribute("data-search-match");
    const idx = raw == null ? Number.NaN : Number(raw);
    if (Number.isInteger(idx) && idx >= 0 && idx < line.matches.length) match = line.matches[idx];
  }
  if (match) emit("open-result", { generation: props.generation, line, match });
}

const handleResultsScroll = () => { resultsScrolled.value = (resultsContainer.value?.scrollTop ?? 0) > 0; };

watch(() => props.generation, () => { cancelSearch(); resetResults(); status.value = "idle"; resultsScrolled.value = false; });
onMounted(() => { if (props.autoFocus !== false) void nextTick(() => { if (props.autoFocus !== false) input.value?.focus(); }); });
onBeforeUnmount(cancelSearch);

defineExpose({ focusInput: () => input.value?.focus() });
</script>

<template>
  <div class="motion-enter-popover flex min-h-0 flex-1 flex-col" data-search-panel>
    <div class="shrink-0 px-2 pb-2">
      <div class="field-group flex h-7 items-center gap-1 rounded-[var(--radius-control)] bg-[var(--surface-subtle)] px-1">
        <input
          ref="input" type="text" data-search-input aria-label="搜索工作区" placeholder="搜索工作区" autocomplete="off" spellcheck="false"
          class="h-5 min-w-0 flex-1 bg-transparent px-1 text-[12px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
          @input="!composing && updateQuery(($event.target as HTMLInputElement).value)"
          @compositionstart="composing = true" @compositionend="composing = false; updateQuery(input?.value ?? '')"
        />
        <button type="button" data-search-case :class="[OPT_BTN, caseSensitive && OPT_ON]" aria-label="区分大小写" :aria-pressed="caseSensitive" title="区分大小写" @click="toggleOption('case')"><span aria-hidden="true">Aa</span></button>
        <button type="button" data-search-regex :class="[OPT_BTN, regex && OPT_ON]" aria-label="使用正则表达式" :aria-pressed="regex" title="使用正则表达式" @click="toggleOption('regex')"><span aria-hidden="true">.*</span></button>
      </div>
    </div>

    <div class="min-h-[26px] shrink-0 px-2 py-1 text-[11px] leading-4 tabular-nums text-[var(--text-muted)]" role="status" aria-live="polite" aria-atomic="true">{{ statusText }}</div>

    <div
      ref="resultsContainer" role="region" aria-label="搜索结果" :data-scrolled="resultsScrolled ? 'true' : undefined"
      class="scrollbar-thin min-h-0 flex-1 overflow-y-auto border-t pb-2 transition-colors"
      :class="resultsScrolled ? 'border-[var(--border-subtle)]' : 'border-transparent'"
      @scroll.passive="handleResultsScroll"
    >
      <div v-for="group in groups" :key="group.path" role="group" :aria-label="`${group.path}，${group.matchCount} 处结果`" :data-search-path="group.path">
        <div class="flex items-baseline gap-1.5 px-2 pb-0.5 pt-2" role="heading" aria-level="2">
          <span class="min-w-0 truncate text-[12px] font-semibold text-[var(--text-secondary)]" :title="group.path">{{ group.name }}</span>
          <span v-if="group.folder" class="min-w-0 truncate text-[11px] text-[var(--text-muted)]">{{ group.folder }}</span>
          <span class="ml-auto shrink-0 text-[11px] tabular-nums text-[var(--text-muted)]">{{ group.matchCount }} 处</span>
        </div>
        <button
          v-for="line in group.lines" :key="`${group.path}:${line.line}`" type="button" data-search-result :data-search-line="line.line"
          class="focus-ring flex w-full items-baseline gap-2 px-2 py-1 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--nicole-file-tree-hover)] hover:text-[var(--text-primary)]"
          :aria-label="`${line.path} 第 ${line.line} 行：${line.text === '' ? '空行' : line.text}`" :title="line.text"
          @click="openLine(line, $event)"
        >
          <span class="w-7 shrink-0 text-right text-[11px] tabular-nums text-[var(--text-muted)]">{{ line.line }}</span>
          <span class="min-w-0 flex-1 truncate">
            <span v-if="line.prefixTruncated" aria-hidden="true">…</span>
            <template v-for="(seg, idx) in line.segments" :key="idx">
              <mark v-if="seg.highlighted && !seg.zeroWidth" class="rounded-[var(--radius-xs)] bg-[var(--status-warning-bg)] px-px text-[var(--text-primary)]" :data-search-match="seg.matchIndex ?? undefined">{{ seg.text }}</mark>
              <mark v-else-if="seg.zeroWidth" class="inline-block h-[0.9em] w-[2px] rounded-[1px] bg-[var(--status-warning-fg)] align-[-0.1em]" :data-search-match="seg.matchIndex ?? undefined" aria-hidden="true" />
              <template v-else>{{ seg.text }}</template>
            </template>
            <span v-if="line.suffixTruncated" aria-hidden="true">…</span>
          </span>
        </button>
      </div>
    </div>
  </div>
</template>
