<script setup lang="ts">
import type { Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";

import {
  activeOutlineHeadingIndex,
  outlineHeadings,
  OUTLINE_JUMP_MARGIN,
  OUTLINE_PANEL_WIDTH,
  OUTLINE_UPDATE_DELAY_MS,
} from "../app/outline";
import {
  extractHeadingsWithStatus,
  pendingHeadingScanner,
} from "../editor/headings";
import type { DocumentHeading } from "../editor/headings";
import { flashJumpLine } from "../editor/jump-highlight";
import { visibleTopHeight } from "../editor/scroll";

const INITIAL_PARSE_BUDGET_MS = 25;
const FOLLOW_UP_PARSE_BUDGET_MS = 40;
const FOLLOW_UP_DELAY_MS = 300;
const DEFERRED_MOUNT_FOLLOW_UP_DELAY_MS = 800;
const DEFERRED_FULL_PARSE_LENGTH = 32_768;
const COMPOSITION_END_CHECK_MS = 150;

const props = defineProps<{
  view: EditorView;
  text: string;
  fixed: boolean;
  embedded?: boolean;
}>();

const emit = defineEmits<{ navigate: [] }>();

const headings = shallowRef<readonly DocumentHeading[]>([]);
const complete = ref(true);
const hasLoaded = ref(false);
const activeIndex = ref<number | null>(null);
const panel = ref<HTMLElement | null>(null);
const scrollContainer = ref<HTMLElement | null>(null);
const panelScrolled = ref(false);

function handlePanelScroll() {
  const next = (scrollContainer.value?.scrollTop ?? 0) > 0;
  if (panelScrolled.value !== next) {
    panelScrolled.value = next;
  }
}

const minLevel = computed(() => {
  let min = 3;
  for (const heading of headings.value) {
    if (heading.level < min) {
      min = heading.level;
    }
  }
  return min;
});

const maxDepth = computed(() => {
  let max = 0;
  for (const heading of headings.value) {
    const depth = Math.max(0, heading.level - minLevel.value);
    if (depth > max) {
      max = depth;
    }
  }
  return max;
});

function headingDepth(level: number): number {
  return Math.max(0, level - minLevel.value);
}

function startsNewSection(index: number): boolean {
  if (index === 0) {
    return false;
  }
  const current = headings.value[index];
  const previous = headings.value[index - 1];
  if (current === undefined || previous === undefined) {
    return false;
  }
  return (
    headingDepth(current.level) === 0 && headingDepth(previous.level) > 0
  );
}

function headingButtonClasses(level: number, active: boolean): string[] {
  const depth = headingDepth(level);
  const isDeepestNested = depth > 0 && depth === maxDepth.value;
  const sizeClass = isDeepestNested ? "text-[12px]" : "text-[13px]";
  if (active) {
    return [
      sizeClass,
      "font-medium",
      "text-[var(--text-accent)]",
      "hover:text-[var(--text-accent-hover)]",
    ];
  }
  return [
    sizeClass,
    depth === 0 && maxDepth.value >= 2 ? "font-medium" : "",
    isDeepestNested
      ? "text-[var(--text-muted)]"
      : "text-[var(--text-secondary)]",
    "hover:text-[var(--text-primary)]",
  ];
}

let updateTimer: ReturnType<typeof setTimeout> | null = null;
let followUpTimer: ReturnType<typeof setTimeout> | null = null;
let compositionCheckTimer: ReturnType<typeof setTimeout> | null = null;
let subscribedScannerLoad: Promise<void> | null = null;
let headingsDoc: Text | null = null;
let viewportObserver: ResizeObserver | null = null;
let domComposing = false;
let destroyed = false;

function clearUpdateTimer() {
  if (updateTimer !== null) {
    clearTimeout(updateTimer);
    updateTimer = null;
  }
}

function clearFollowUpTimer() {
  if (followUpTimer !== null) {
    clearTimeout(followUpTimer);
    followUpTimer = null;
  }
}

function clearCompositionCheck() {
  if (compositionCheckTimer !== null) {
    clearTimeout(compositionCheckTimer);
    compositionCheckTimer = null;
  }
}

function scheduleCompositionEndCheck() {
  clearCompositionCheck();
  if (destroyed || !domComposing) {
    return;
  }
  compositionCheckTimer = setTimeout(() => {
    compositionCheckTimer = null;
    if (destroyed || !domComposing) {
      return;
    }
    if (props.view.compositionStarted || props.view.composing) {
      return;
    }
    domComposing = false;
    scheduleUpdate(OUTLINE_UPDATE_DELAY_MS - COMPOSITION_END_CHECK_MS);
  }, COMPOSITION_END_CHECK_MS);
}

function composing(): boolean {
  return domComposing;
}

function syncActiveHeading() {
  if (destroyed) {
    return;
  }
  const view = props.view;
  const top = visibleTopHeight(
    view.scrollDOM.scrollTop,
    view.documentPadding.top,
  );
  const line = view.state.doc.lineAt(view.lineBlockAtHeight(top).from).number;
  activeIndex.value = activeOutlineHeadingIndex(headings.value, line);
}

function scheduleFollowUp(delay = FOLLOW_UP_DELAY_MS) {
  clearFollowUpTimer();
  if (destroyed || composing()) {
    return;
  }
  followUpTimer = setTimeout(() => {
    followUpTimer = null;
    refresh(FOLLOW_UP_PARSE_BUDGET_MS);
  }, delay);
}

function refresh(
  parseBudget = INITIAL_PARSE_BUDGET_MS,
  followUpDelay = FOLLOW_UP_DELAY_MS,
) {
  if (destroyed) {
    return;
  }
  clearFollowUpTimer();
  const state = props.view.state;
  const extraction = extractHeadingsWithStatus(state, parseBudget);
  headings.value = outlineHeadings(state.doc, extraction.headings);
  headingsDoc = state.doc;
  complete.value = extraction.complete;
  hasLoaded.value = true;
  syncActiveHeading();
  if (!extraction.complete) {
    scheduleFollowUp(followUpDelay);
    if (parseBudget > 0) {
      const loading = pendingHeadingScanner();
      if (loading !== null && subscribedScannerLoad !== loading) {
        subscribedScannerLoad = loading;
        void loading.then(
          () => {
            if (subscribedScannerLoad === loading) {
              subscribedScannerLoad = null;
            }
            if (
              !destroyed &&
              !composing() &&
              !complete.value &&
              props.view.state.doc === headingsDoc
            ) {
              refresh(parseBudget, followUpDelay);
            }
          },
          () => {
            if (subscribedScannerLoad === loading) {
              subscribedScannerLoad = null;
            }
          },
        );
      }
    }
  }
}

function scheduleUpdate(delay = OUTLINE_UPDATE_DELAY_MS) {
  clearUpdateTimer();
  clearFollowUpTimer();
  clearCompositionCheck();
  if (
    domComposing &&
    !props.view.compositionStarted &&
    !props.view.composing
  ) {
    domComposing = false;
  }
  if (destroyed) {
    return;
  }
  if (composing()) {
    scheduleCompositionEndCheck();
    return;
  }
  updateTimer = setTimeout(() => {
    updateTimer = null;
    refresh();
  }, delay);
}

function handleCompositionStart() {
  domComposing = true;
  clearUpdateTimer();
  clearFollowUpTimer();
  clearCompositionCheck();
}

function handleCompositionEnd() {
  domComposing = false;
  clearCompositionCheck();
  scheduleUpdate();
}

function handleScroll() {
  syncActiveHeading();
}

function jumpToHeading(index: number) {
  const heading = headings.value[index];
  if (heading === undefined) {
    return;
  }
  const view = props.view;
  if (
    headingsDoc !== view.state.doc ||
    heading.position > view.state.doc.length
  ) {
    return;
  }
  view.dispatch({
    selection: { anchor: heading.position },
    effects: EditorView.scrollIntoView(heading.position, {
      y: "start",
      yMargin: OUTLINE_JUMP_MARGIN,
    }),
  });
  flashJumpLine(view, heading.position);
  activeIndex.value = index;
  view.focus();
  emit("navigate");
}

function focusActiveHeading() {
  const buttons = panel.value?.querySelectorAll<HTMLButtonElement>(
    "[data-outline-heading]",
  );
  if (buttons === undefined || buttons.length === 0) {
    panel.value?.focus();
    return;
  }
  const index = Math.min(
    Math.max(activeIndex.value ?? 0, 0),
    buttons.length - 1,
  );
  buttons[index]!.focus();
}

defineExpose({ focusActiveHeading });

watch(
  () => headings.value.length,
  () => {
    handlePanelScroll();
  },
);

watch(
  () => props.text,
  () => {
    scheduleUpdate();
  },
);

onMounted(() => {
  domComposing = props.view.compositionStarted || props.view.composing;
  props.view.scrollDOM.addEventListener("scroll", handleScroll, {
    passive: true,
  });
  props.view.contentDOM.addEventListener(
    "compositionstart",
    handleCompositionStart,
  );
  props.view.contentDOM.addEventListener(
    "compositionend",
    handleCompositionEnd,
  );
  if (typeof ResizeObserver !== "undefined") {
    viewportObserver = new ResizeObserver(() => syncActiveHeading());
    viewportObserver.observe(props.view.scrollDOM);
  }
  if (domComposing) {
    scheduleCompositionEndCheck();
  } else if (props.view.state.doc.length > DEFERRED_FULL_PARSE_LENGTH) {
    refresh(0, DEFERRED_MOUNT_FOLLOW_UP_DELAY_MS);
  } else {
    refresh();
  }
});

onBeforeUnmount(() => {
  destroyed = true;
  subscribedScannerLoad = null;
  clearUpdateTimer();
  clearFollowUpTimer();
  clearCompositionCheck();
  viewportObserver?.disconnect();
  viewportObserver = null;
  headingsDoc = null;
  headings.value = [];
  props.view.scrollDOM.removeEventListener("scroll", handleScroll);
  props.view.contentDOM.removeEventListener(
    "compositionstart",
    handleCompositionStart,
  );
  props.view.contentDOM.removeEventListener(
    "compositionend",
    handleCompositionEnd,
  );
});
</script>

<template>
  <component
    :is="embedded ? 'div' : 'aside'"
    :id="embedded ? undefined : 'outline-panel'"
    ref="panel"
    :data-outline-panel="embedded ? undefined : ''"
    :data-placement="embedded ? undefined : fixed ? 'fixed' : 'floating'"
    :style="embedded ? undefined : { width: `${OUTLINE_PANEL_WIDTH}px` }"
    tabindex="-1"
    :role="embedded ? undefined : 'navigation'"
    :aria-label="embedded ? undefined : '大纲'"
    class="focus-ring flex min-h-0 flex-1 flex-col overflow-hidden"
    :class="
      embedded
        ? ''
        : fixed
          ? 'h-full shrink-0 border-l border-[var(--border-subtle)] bg-[var(--nicole-editor-bg)]'
          : 'surface-popover motion-enter-popover absolute right-2 top-2 z-[var(--z-popover)] max-h-[calc(100%-1rem)]'
    "
  >
    <h2
      v-if="!embedded"
      class="m-0 shrink-0 px-4 pb-2 pt-3 text-[12px] font-semibold text-[var(--text-primary)]"
    >
      大纲
    </h2>
    <div
      ref="scrollContainer"
      :data-scrolled="panelScrolled ? 'true' : undefined"
      class="scrollbar-thin min-h-0 flex-1 overflow-y-auto border-t px-2 pb-3 pt-1 transition-colors"
      :class="
        panelScrolled ? 'border-[var(--border-subtle)]' : 'border-transparent'
      "
      @scroll.passive="handlePanelScroll"
    >
      <p
        v-if="hasLoaded && headings.length === 0"
        class="m-0 px-2 text-[12px] text-[var(--text-muted)]"
      >
        {{
          complete ? "没有标题" : "文档较大，部分标题尚未解析"
        }}
      </p>
      <ul
        v-else
        data-outline-list
        class="m-0 flex list-none flex-col gap-0.5 p-0"
      >
        <li
          v-for="(heading, index) in headings"
          :key="`${heading.position}`"
          :class="{ 'mt-1.5': startsNewSection(index) }"
        >
          <button
            type="button"
            data-outline-heading
            :data-active="activeIndex === index ? 'true' : undefined"
            :aria-current="activeIndex === index ? 'location' : undefined"
            :title="heading.text || '空标题'"
            class="focus-ring flex w-full items-start rounded-[var(--radius-control)] py-1 pr-2 text-left leading-snug transition-colors hover:bg-[var(--surface-subtle)]"
            :class="headingButtonClasses(heading.level, activeIndex === index)"
            :style="{ paddingLeft: `${8 + headingDepth(heading.level) * 12}px` }"
            @click="jumpToHeading(index)"
          >
            <span
              class="min-w-0 flex-1 truncate"
              :class="{ 'text-[var(--text-muted)]': heading.text === '' }"
            >
              {{ heading.text || "空标题" }}
            </span>
          </button>
        </li>
      </ul>
      <p
        v-if="!complete && headings.length > 0"
        class="mb-0 mt-2 px-1 text-[12px] text-[var(--text-muted)]"
      >
        文档较大，部分标题尚未解析
      </p>
    </div>
  </component>
</template>
