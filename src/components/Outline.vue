<script setup lang="ts">
import type { Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { activeOutlineHeadingIndex, outlineHeadings, OUTLINE_JUMP_MARGIN, OUTLINE_UPDATE_DELAY_MS } from "../app/outline";
import { extractHeadingsWithStatus, pendingHeadingScanner, type DocumentHeading } from "../editor/headings";
import { flashJumpLine } from "../editor/jump-highlight";
import { visibleTopHeight } from "../editor/scroll";

const INITIAL_PARSE_BUDGET_MS = 25;
const FOLLOW_UP_PARSE_BUDGET_MS = 40;
const FOLLOW_UP_DELAY_MS = 300;
const DEFERRED_MOUNT_FOLLOW_UP_DELAY_MS = 800;
const DEFERRED_FULL_PARSE_LENGTH = 32_768;
const COMPOSITION_END_CHECK_MS = 150;

const props = defineProps<{ view: EditorView; text: string }>();
const emit = defineEmits<{ navigate: [] }>();

const headings = shallowRef<readonly DocumentHeading[]>([]);
const complete = ref(true);
const hasLoaded = ref(false);
const activeIndex = ref<number | null>(null);
const panel = ref<HTMLElement | null>(null);
const scrollContainer = ref<HTMLElement | null>(null);
const panelScrolled = ref(false);

const minLevel = computed(() => {
  let min = 3;
  for (const h of headings.value) if (h.level < min) min = h.level;
  return min;
});
const headingDepth = (level: number) => Math.max(0, level - minLevel.value);
const maxDepth = computed(() => {
  const base = minLevel.value;
  let max = 0;
  for (const h of headings.value) if (h.level - base > max) max = h.level - base;
  return max;
});
const handlePanelScroll = () => { panelScrolled.value = (scrollContainer.value?.scrollTop ?? 0) > 0; };

function startsNewSection(index: number): boolean {
  const cur = index > 0 ? headings.value[index] : undefined;
  const prev = index > 0 ? headings.value[index - 1] : undefined;
  return cur !== undefined && prev !== undefined && headingDepth(cur.level) === 0 && headingDepth(prev.level) > 0;
}

function headingButtonClasses(level: number, active: boolean): string[] {
  const depth = headingDepth(level);
  const deepest = depth > 0 && depth === maxDepth.value;
  const size = deepest ? "text-[12px]" : "text-[13px]";
  return active
    ? [size, "font-medium", "text-[var(--text-accent)]", "hover:text-[var(--text-accent-hover)]"]
    : [size, depth === 0 && maxDepth.value >= 2 ? "font-medium" : "", deepest ? "text-[var(--text-muted)]" : "text-[var(--text-secondary)]", "hover:text-[var(--text-primary)]"];
}

const timers: Record<"update" | "followUp" | "comp", ReturnType<typeof setTimeout> | null> = { update: null, followUp: null, comp: null };
let subscribedScannerLoad: Promise<void> | null = null;
let headingsDoc: Text | null = null;
let viewportObserver: ResizeObserver | null = null;
let domComposing = false;
let destroyed = false;

const clearTimer = (k: keyof typeof timers) => { if (timers[k] !== null) { clearTimeout(timers[k]!); timers[k] = null; } };
const clearAllTimers = () => { clearTimer("update"); clearTimer("followUp"); clearTimer("comp"); };

function scheduleCompositionEndCheck() {
  clearTimer("comp");
  if (destroyed || !domComposing) return;
  timers.comp = setTimeout(() => {
    timers.comp = null;
    if (destroyed || !domComposing || props.view.compositionStarted || props.view.composing) return;
    domComposing = false;
    scheduleUpdate(OUTLINE_UPDATE_DELAY_MS - COMPOSITION_END_CHECK_MS);
  }, COMPOSITION_END_CHECK_MS);
}

function syncActiveHeading() {
  if (destroyed) return;
  const { view } = props;
  const top = visibleTopHeight(view.scrollDOM.scrollTop, view.documentPadding.top);
  activeIndex.value = activeOutlineHeadingIndex(headings.value, view.state.doc.lineAt(view.lineBlockAtHeight(top).from).number);
}

function refresh(parseBudget = INITIAL_PARSE_BUDGET_MS, followUpDelay = FOLLOW_UP_DELAY_MS) {
  if (destroyed) return;
  clearTimer("followUp");
  const { state } = props.view;
  const extraction = extractHeadingsWithStatus(state, parseBudget);
  headings.value = outlineHeadings(state.doc, extraction.headings);
  headingsDoc = state.doc;
  complete.value = extraction.complete;
  hasLoaded.value = true;
  syncActiveHeading();
  if (extraction.complete) return;
  if (!destroyed && !domComposing) timers.followUp = setTimeout(() => { timers.followUp = null; refresh(FOLLOW_UP_PARSE_BUDGET_MS); }, followUpDelay);
  const loading = parseBudget > 0 ? pendingHeadingScanner() : null;
  if (loading !== null && subscribedScannerLoad !== loading) {
    subscribedScannerLoad = loading;
    void loading.then(
      () => {
        if (subscribedScannerLoad === loading) subscribedScannerLoad = null;
        if (!destroyed && !domComposing && !complete.value && props.view.state.doc === headingsDoc) refresh(parseBudget, followUpDelay);
      },
      () => { if (subscribedScannerLoad === loading) subscribedScannerLoad = null; },
    );
  }
}

function scheduleUpdate(delay = OUTLINE_UPDATE_DELAY_MS) {
  clearAllTimers();
  if (domComposing && !props.view.compositionStarted && !props.view.composing) domComposing = false;
  if (destroyed) return;
  if (domComposing) return scheduleCompositionEndCheck();
  timers.update = setTimeout(() => { timers.update = null; refresh(); }, delay);
}

const handleCompositionStart = () => { domComposing = true; clearAllTimers(); };
const handleCompositionEnd = () => { domComposing = false; clearTimer("comp"); scheduleUpdate(); };

function jumpToHeading(index: number) {
  const heading = headings.value[index];
  const { view } = props;
  if (!heading || headingsDoc !== view.state.doc || heading.position > view.state.doc.length) return;
  view.dispatch({ selection: { anchor: heading.position }, effects: EditorView.scrollIntoView(heading.position, { y: "start", yMargin: OUTLINE_JUMP_MARGIN }) });
  flashJumpLine(view, heading.position);
  activeIndex.value = index;
  view.focus();
  emit("navigate");
}

function focusActiveHeading() {
  const buttons = panel.value?.querySelectorAll<HTMLButtonElement>("[data-outline-heading]");
  if (!buttons?.length) panel.value?.focus();
  else buttons[Math.min(Math.max(activeIndex.value ?? 0, 0), buttons.length - 1)]!.focus();
}

defineExpose({ focusActiveHeading });

watch(() => headings.value.length, handlePanelScroll);
watch(() => props.text, () => scheduleUpdate());

onMounted(() => {
  domComposing = props.view.compositionStarted || props.view.composing;
  props.view.scrollDOM.addEventListener("scroll", syncActiveHeading, { passive: true });
  props.view.contentDOM.addEventListener("compositionstart", handleCompositionStart);
  props.view.contentDOM.addEventListener("compositionend", handleCompositionEnd);
  if (typeof ResizeObserver !== "undefined") {
    viewportObserver = new ResizeObserver(syncActiveHeading);
    viewportObserver.observe(props.view.scrollDOM);
  }
  if (domComposing) scheduleCompositionEndCheck();
  else if (props.view.state.doc.length > DEFERRED_FULL_PARSE_LENGTH) refresh(0, DEFERRED_MOUNT_FOLLOW_UP_DELAY_MS);
  else refresh();
});

onBeforeUnmount(() => {
  destroyed = true; subscribedScannerLoad = null; clearAllTimers();
  viewportObserver?.disconnect(); viewportObserver = null;
  headingsDoc = null; headings.value = [];
  props.view.scrollDOM.removeEventListener("scroll", syncActiveHeading);
  props.view.contentDOM.removeEventListener("compositionstart", handleCompositionStart);
  props.view.contentDOM.removeEventListener("compositionend", handleCompositionEnd);
});
</script>

<template>
  <div ref="panel" tabindex="-1" class="focus-ring flex min-h-0 flex-1 flex-col overflow-hidden">
    <div
      ref="scrollContainer" :data-scrolled="panelScrolled ? 'true' : undefined"
      class="scrollbar-thin min-h-0 flex-1 overflow-y-auto border-t px-2 pb-3 pt-1 transition-colors"
      :class="panelScrolled ? 'border-[var(--border-subtle)]' : 'border-transparent'"
      @scroll.passive="handlePanelScroll"
    >
      <p v-if="hasLoaded && headings.length === 0" class="m-0 px-2 text-[12px] text-[var(--text-muted)]">{{ complete ? "没有标题" : "文档较大，部分标题尚未解析" }}</p>
      <ul v-else data-outline-list class="m-0 flex list-none flex-col gap-0.5 p-0">
        <li v-for="(heading, index) in headings" :key="`${heading.position}`" :class="{ 'mt-1.5': startsNewSection(index) }">
          <button
            type="button" data-outline-heading :title="heading.text || '空标题'"
            :data-active="activeIndex === index ? 'true' : undefined" :aria-current="activeIndex === index ? 'location' : undefined"
            class="focus-ring flex w-full items-start rounded-[var(--radius-control)] py-1 pr-2 text-left leading-snug transition-colors hover:bg-[var(--surface-subtle)]"
            :class="headingButtonClasses(heading.level, activeIndex === index)"
            :style="{ paddingLeft: `${8 + headingDepth(heading.level) * 12}px` }"
            @click="jumpToHeading(index)"
          >
            <span class="min-w-0 flex-1 truncate" :class="{ 'text-[var(--text-muted)]': heading.text === '' }">{{ heading.text || "空标题" }}</span>
          </button>
        </li>
      </ul>
      <p v-if="!complete && headings.length > 0" class="mb-0 mt-2 px-1 text-[12px] text-[var(--text-muted)]">文档较大，部分标题尚未解析</p>
    </div>
  </div>
</template>
