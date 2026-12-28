<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";

import { revealLabel, type AppPlatform } from "../app/platform";
import AppIcon from "./AppIcon.vue";

export type ImageBackdrop = "checker" | "light" | "dark";

interface WebKitGestureEvent extends UIEvent {
  scale: number;
  clientX?: number;
  clientY?: number;
}

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;
const MIN_SCALE = ZOOM_STEPS[0];
const MAX_SCALE: number = ZOOM_STEPS[ZOOM_STEPS.length - 1]!;
const MAX_AUTO_LOAD_BYTES = 32 * 1024 * 1024;
const MAX_RENDER_EDGE_PX = 16384;
const CANVAS_INSET_PX = 50;
const DEFAULT_SVG_BASE_WIDTH = 640;
const FALLBACK_SVG_HEIGHT = 480;

const BACKDROP_ORDER: readonly ImageBackdrop[] = ["checker", "light", "dark"];
const BACKDROP_LABELS: Record<ImageBackdrop, string> = {
  checker: "棋盘",
  light: "浅底",
  dark: "深底",
};
const BACKDROP_NAMES: Record<ImageBackdrop, string> = {
  checker: "棋盘格",
  light: "浅色底",
  dark: "深色底",
};

const props = defineProps<{
  src: string;
  name: string;
  size: number;
  folder: string;
  relativePath: string;
  platform: AppPlatform;
  missing?: boolean;
  backdrop: ImageBackdrop;
}>();

const emit = defineEmits<{
  "open-default": [];
  reveal: [];
  "update:backdrop": [value: ImageBackdrop];
  settled: [];
}>();

const scrollerEl = ref<HTMLDivElement | null>(null);
const imgEl = ref<HTMLImageElement | null>(null);
const canvasSize = ref({ width: 0, height: 0 });
const naturalSize = ref<{ width: number; height: number } | null>(null);
const svgIntrinsicFallback = ref(false);
const svgFallbackHeight = ref(false);
const loadState = ref<"loading" | "loaded" | "error">("loading");
const largeDeferred = ref(false);
const manualLargeLoadSrc = ref<string | null>(null);
const zoomMode = ref<"fit" | "manual">("fit");
const manualScale = ref(1);
const panning = ref(false);
const isOverflowing = ref(false);

let resizeObserver: ResizeObserver | null = null;
let gestureActive = false;
let gestureStartScale = 1;
let panState: {
  pointerId: number;
  startX: number;
  startY: number;
  scrollLeft: number;
  scrollTop: number;
} | null = null;

const sizeLabel = computed(() => {
  if (props.size < 1024) {
    return `${props.size} B`;
  }
  if (props.size < 1024 * 1024) {
    return `${(props.size / 1024).toFixed(1)} KB`;
  }
  return `${(props.size / (1024 * 1024)).toFixed(1)} MB`;
});

const resolutionLabel = computed(() => {
  const size = naturalSize.value;
  if (!size || size.width <= 0 || size.height <= 0) {
    return null;
  }
  return `${size.width} × ${size.height}`;
});

const availableCanvas = computed(() => ({
  width: Math.max(1, canvasSize.value.width - CANVAS_INSET_PX),
  height: Math.max(1, canvasSize.value.height - CANVAS_INSET_PX),
}));

const metadataTitle = computed(() =>
  resolutionLabel.value
    ? `${resolutionLabel.value} · ${sizeLabel.value} · ${props.relativePath}`
    : `${sizeLabel.value} · ${props.relativePath}`,
);

const fitScale = computed(() => {
  const size = naturalSize.value;
  if (size && size.width > 0 && size.height > 0) {
    if (canvasSize.value.width <= 0 || canvasSize.value.height <= 0) {
      return 1;
    }
    return Math.min(
      1,
      availableCanvas.value.width / size.width,
      availableCanvas.value.height / size.height,
    );
  }
  return 1;
});

const effectiveScale = computed(() =>
  zoomMode.value === "fit" ? fitScale.value : manualScale.value,
);

const scalePercentLabel = computed(
  () => `${Math.max(1, Math.round(effectiveScale.value * 100))}%`,
);

const canZoomControls = computed(
  () =>
    !props.missing &&
    !largeDeferred.value &&
    loadState.value === "loaded",
);

const canZoomIn = computed(
  () =>
    canZoomControls.value &&
    ZOOM_STEPS.some((step) => step > effectiveScale.value + 0.01),
);

const canZoomOut = computed(
  () =>
    canZoomControls.value &&
    ZOOM_STEPS.some((step) => step < effectiveScale.value - 0.01),
);

const scaleToggleTooltip = computed(() => {
  if (zoomMode.value === "fit") {
    return fitScale.value < 0.999
      ? `适应窗口（${scalePercentLabel.value}），点击切换 100%`
      : "实际大小（100%），点击放大到 200%";
  }
  return `缩放 ${scalePercentLabel.value}，点击适应窗口`;
});

const nextBackdrop = computed<ImageBackdrop>(() => {
  const index = BACKDROP_ORDER.indexOf(props.backdrop);
  return BACKDROP_ORDER[(index + 1) % BACKDROP_ORDER.length]!;
});

const backdropTitle = computed(
  () =>
    `透明背景 ${BACKDROP_NAMES[props.backdrop]}，点击切换为${BACKDROP_NAMES[nextBackdrop.value]}`,
);

const backdropClass = computed(() => {
  if (props.backdrop === "light") return "image-backdrop-light";
  if (props.backdrop === "dark") return "image-backdrop-dark";
  return "image-backdrop-checker";
});

const swatchClass = computed(() => {
  if (props.backdrop === "light") return "image-backdrop-light";
  if (props.backdrop === "dark") return "image-backdrop-dark";
  return "image-backdrop-swatch--checker";
});

const imageFrameStyle = computed((): Record<string, string> => {
  if (loadState.value !== "loaded") {
    return {};
  }
  const size = naturalSize.value;
  if (size && size.width > 0 && size.height > 0) {
    const maxEdgeScale = Math.min(
      MAX_RENDER_EDGE_PX / size.width,
      MAX_RENDER_EDGE_PX / size.height,
    );
    const applied = Math.min(effectiveScale.value, maxEdgeScale);
    const round = zoomMode.value === "fit" ? Math.floor : Math.round;
    return {
      width: `${Math.max(1, round(size.width * applied))}px`,
      height: `${Math.max(1, round(size.height * applied))}px`,
    };
  }
  if (svgIntrinsicFallback.value) {
    const baseWidth = Math.min(
      canvasSize.value.width > CANVAS_INSET_PX
        ? availableCanvas.value.width
        : DEFAULT_SVG_BASE_WIDTH,
      DEFAULT_SVG_BASE_WIDTH,
    );
    const round = zoomMode.value === "fit" ? Math.floor : Math.round;
    const width = Math.min(
      MAX_RENDER_EDGE_PX,
      Math.max(1, round(baseWidth * effectiveScale.value)),
    );
    if (svgFallbackHeight.value) {
      const height = Math.min(
        MAX_RENDER_EDGE_PX,
        Math.max(1, round(FALLBACK_SVG_HEIGHT * effectiveScale.value)),
      );
      return {
        width: `${width}px`,
        height: `${height}px`,
      };
    }
    return {
      width: `${width}px`,
      height: "auto",
    };
  }
  return {};
});

function measureCanvas() {
  const el = scrollerEl.value;
  if (!el) return;
  canvasSize.value = {
    width: el.clientWidth,
    height: el.clientHeight,
  };
  updateOverflowState();
}

function updateOverflowState() {
  const el = scrollerEl.value;
  if (!el || loadState.value !== "loaded" || props.missing || largeDeferred.value) {
    isOverflowing.value = false;
    return;
  }
  isOverflowing.value =
    el.scrollWidth > el.clientWidth + 1 ||
    el.scrollHeight > el.clientHeight + 1;
}

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));
}

async function applyZoomWithAnchor(
  update: () => void,
  clientX?: number,
  clientY?: number,
) {
  const scroller = scrollerEl.value;
  const img = imgEl.value;
  if (!scroller || !img || loadState.value !== "loaded") {
    update();
    await nextTick();
    updateOverflowState();
    return;
  }
  const rect = scroller.getBoundingClientRect();
  const imgRect = img.getBoundingClientRect();
  const anchorX =
    clientX !== undefined ? clientX - rect.left : scroller.clientWidth / 2;
  const anchorY =
    clientY !== undefined ? clientY - rect.top : scroller.clientHeight / 2;
  const rawFx =
    imgRect.width > 0 ? (anchorX - (imgRect.left - rect.left)) / imgRect.width : 0.5;
  const rawFy =
    imgRect.height > 0 ? (anchorY - (imgRect.top - rect.top)) / imgRect.height : 0.5;
  const fx = Math.min(1, Math.max(0, rawFx));
  const fy = Math.min(1, Math.max(0, rawFy));

  update();
  await nextTick();
  updateOverflowState();

  const nextImgRect = img.getBoundingClientRect();
  if (nextImgRect.width <= 0 || nextImgRect.height <= 0) {
    return;
  }
  const nextRect = scroller.getBoundingClientRect();
  const contentX =
    nextImgRect.left - nextRect.left + scroller.scrollLeft + fx * nextImgRect.width;
  const contentY =
    nextImgRect.top - nextRect.top + scroller.scrollTop + fy * nextImgRect.height;
  scroller.scrollLeft = Math.max(0, contentX - anchorX);
  scroller.scrollTop = Math.max(0, contentY - anchorY);
}

function zoomIn(clientX?: number, clientY?: number) {
  if (!canZoomControls.value) return;
  const next = ZOOM_STEPS.find((step) => step > effectiveScale.value + 0.01);
  if (next === undefined) return;
  void applyZoomWithAnchor(
    () => {
      zoomMode.value = "manual";
      manualScale.value = next;
    },
    clientX,
    clientY,
  );
}

function zoomOut(clientX?: number, clientY?: number) {
  if (!canZoomControls.value) return;
  let next: number | undefined;
  for (let index = ZOOM_STEPS.length - 1; index >= 0; index--) {
    const candidate = ZOOM_STEPS[index]!;
    if (candidate < effectiveScale.value - 0.01) {
      next = candidate;
      break;
    }
  }
  if (next === undefined) return;
  void applyZoomWithAnchor(
    () => {
      zoomMode.value = "manual";
      manualScale.value = next;
    },
    clientX,
    clientY,
  );
}

function setFit() {
  if (!canZoomControls.value) return;
  void applyZoomWithAnchor(() => {
    zoomMode.value = "fit";
  });
}

function setActualSize(clientX?: number, clientY?: number) {
  if (!canZoomControls.value) return;
  void applyZoomWithAnchor(
    () => {
      zoomMode.value = "manual";
      manualScale.value = 1;
    },
    clientX,
    clientY,
  );
}

function toggleScalePreset(clientX?: number, clientY?: number) {
  if (!canZoomControls.value) return;
  if (zoomMode.value === "fit") {
    const target = fitScale.value < 0.999 ? 1 : 2;
    void applyZoomWithAnchor(
      () => {
        zoomMode.value = "manual";
        manualScale.value = target;
      },
      clientX,
      clientY,
    );
    return;
  }
  setFit();
}

function handleDoubleClick(event: MouseEvent) {
  if (!canZoomControls.value) return;
  toggleScalePreset(event.clientX, event.clientY);
}

function cycleBackdrop() {
  emit("update:backdrop", nextBackdrop.value);
}

function loadLargeImage() {
  manualLargeLoadSrc.value = props.src;
  largeDeferred.value = false;
  loadState.value = "loading";
}

function handleImageLoad() {
  const img = imgEl.value;
  if (!img) return;
  measureCanvas();
  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
    naturalSize.value = {
      width: img.naturalWidth,
      height: img.naturalHeight,
    };
    svgIntrinsicFallback.value = false;
    svgFallbackHeight.value = false;
  } else {
    naturalSize.value = null;
    svgIntrinsicFallback.value = true;
    svgFallbackHeight.value = false;
  }
  loadState.value = "loaded";
  void nextTick(() => {
    if (svgIntrinsicFallback.value && imgEl.value && imgEl.value.clientHeight === 0) {
      svgFallbackHeight.value = true;
    }
    updateOverflowState();
  });
  emit("settled");
}

function handleImageError() {
  naturalSize.value = null;
  svgIntrinsicFallback.value = false;
  svgFallbackHeight.value = false;
  loadState.value = "error";
  isOverflowing.value = false;
  emit("settled");
}

function handleWheel(event: WheelEvent) {
  if (!(event.metaKey || event.ctrlKey)) {
    return;
  }
  event.preventDefault();
  if (gestureActive || !canZoomControls.value) {
    return;
  }
  const clampedDelta = Math.sign(event.deltaY) * Math.min(Math.abs(event.deltaY), 100);
  const factor = Math.exp(-clampedDelta * 0.004);
  const target = clampScale(effectiveScale.value * factor);
  void applyZoomWithAnchor(
    () => {
      zoomMode.value = "manual";
      manualScale.value = target;
    },
    event.clientX,
    event.clientY,
  );
}

function handleGestureStart(raw: Event) {
  const event = raw as WebKitGestureEvent;
  event.preventDefault();
  gestureActive = true;
  gestureStartScale = effectiveScale.value;
}

function handleGestureChange(raw: Event) {
  const event = raw as WebKitGestureEvent;
  event.preventDefault();
  if (!canZoomControls.value || typeof event.scale !== "number" || event.scale <= 0) {
    return;
  }
  const target = clampScale(gestureStartScale * event.scale);
  void applyZoomWithAnchor(
    () => {
      zoomMode.value = "manual";
      manualScale.value = target;
    },
    event.clientX,
    event.clientY,
  );
}

function handleGestureEnd(raw: Event) {
  raw.preventDefault();
  gestureActive = false;
}

function resetGestureState() {
  gestureActive = false;
}

function endPan() {
  gestureActive = false;
  const scroller = scrollerEl.value;
  if (panState && scroller && scroller.hasPointerCapture?.(panState.pointerId)) {
    scroller.releasePointerCapture(panState.pointerId);
  }
  panState = null;
  panning.value = false;
}

function handlePointerDown(event: PointerEvent) {
  const scroller = scrollerEl.value;
  if (!scroller || event.button !== 0) {
    return;
  }
  const rect = scroller.getBoundingClientRect();
  if (
    event.clientX - rect.left >= scroller.clientWidth ||
    event.clientY - rect.top >= scroller.clientHeight
  ) {
    return;
  }
  scroller.focus({ preventScroll: true });
  if (
    !canZoomControls.value ||
    (scroller.scrollWidth <= scroller.clientWidth + 1 &&
      scroller.scrollHeight <= scroller.clientHeight + 1)
  ) {
    return;
  }
  event.preventDefault();
  scroller.setPointerCapture?.(event.pointerId);
  panState = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    scrollLeft: scroller.scrollLeft,
    scrollTop: scroller.scrollTop,
  };
  panning.value = true;
}

function handlePointerMove(event: PointerEvent) {
  const scroller = scrollerEl.value;
  if (!scroller || !panState || event.pointerId !== panState.pointerId) {
    return;
  }
  scroller.scrollLeft = panState.scrollLeft - (event.clientX - panState.startX);
  scroller.scrollTop = panState.scrollTop - (event.clientY - panState.startY);
}

function handleKeydown(event: KeyboardEvent) {
  if (
    event.isComposing ||
    event.keyCode === 229 ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey
  ) {
    return;
  }
  if (!canZoomControls.value) {
    return;
  }
  if (event.key === "+" || (event.key === "=" && !event.shiftKey)) {
    event.preventDefault();
    zoomIn();
    return;
  }
  if (event.key === "-" && !event.shiftKey) {
    event.preventDefault();
    zoomOut();
    return;
  }
  if (event.key === "0" && !event.shiftKey) {
    event.preventDefault();
    setFit();
    return;
  }
  if (event.key === "1" && !event.shiftKey) {
    event.preventDefault();
    setActualSize();
  }
}

function focusCanvas() {
  scrollerEl.value?.focus({ preventScroll: true });
}

defineExpose({ focusCanvas });

watch(
  () => [props.src, props.missing, props.size] as const,
  ([src, missing, size], previous) => {
    const srcChanged = previous === undefined || previous[0] !== src;
    const missingChanged = previous === undefined || previous[1] !== missing;

    if (!srcChanged && !missingChanged) {
      if (missing) {
        return;
      }
      if (size <= MAX_AUTO_LOAD_BYTES && largeDeferred.value) {
        largeDeferred.value = false;
        loadState.value = "loading";
      } else if (
        size > MAX_AUTO_LOAD_BYTES &&
        !largeDeferred.value &&
        manualLargeLoadSrc.value !== src
      ) {
        endPan();
        naturalSize.value = null;
        svgIntrinsicFallback.value = false;
        svgFallbackHeight.value = false;
        isOverflowing.value = false;
        largeDeferred.value = true;
        loadState.value = "loading";
        emit("settled");
      }
      return;
    }

    endPan();
    manualLargeLoadSrc.value = null;
    naturalSize.value = null;
    svgIntrinsicFallback.value = false;
    svgFallbackHeight.value = false;
    isOverflowing.value = false;
    if (missing) {
      largeDeferred.value = false;
      loadState.value = "error";
      emit("settled");
      return;
    }
    const previousSrc = previous?.[0];
    if (previousSrc === undefined || previousSrc.split("?")[0] !== src.split("?")[0]) {
      zoomMode.value = "fit";
      manualScale.value = 1;
    }
    if (size > MAX_AUTO_LOAD_BYTES) {
      largeDeferred.value = true;
      loadState.value = "loading";
      emit("settled");
      return;
    }
    largeDeferred.value = false;
    loadState.value = "loading";
  },
  { immediate: true },
);

watch(
  scrollerEl,
  (el, previous) => {
    if (previous) {
      resizeObserver?.unobserve(previous);
      previous.removeEventListener("wheel", handleWheel);
      previous.removeEventListener("gesturestart", handleGestureStart);
      previous.removeEventListener("gesturechange", handleGestureChange);
      previous.removeEventListener("gestureend", handleGestureEnd);
    }
    if (el) {
      el.addEventListener("wheel", handleWheel, { passive: false });
      el.addEventListener("gesturestart", handleGestureStart, { passive: false });
      el.addEventListener("gesturechange", handleGestureChange, { passive: false });
      el.addEventListener("gestureend", handleGestureEnd, { passive: false });
      if (typeof ResizeObserver === "function") {
        resizeObserver ??= new ResizeObserver(measureCanvas);
        resizeObserver.observe(el);
      }
      measureCanvas();
    }
  },
  { flush: "post" },
);

onMounted(() => {
  window.addEventListener("blur", resetGestureState);
  measureCanvas();
  const img = imgEl.value;
  if (img && img.complete && img.naturalWidth > 0 && loadState.value === "loading") {
    handleImageLoad();
  }
});

onBeforeUnmount(() => {
  window.removeEventListener("blur", resetGestureState);
  endPan();
  resizeObserver?.disconnect();
  resizeObserver = null;
  const scroller = scrollerEl.value;
  if (scroller) {
    scroller.removeEventListener("wheel", handleWheel);
    scroller.removeEventListener("gesturestart", handleGestureStart);
    scroller.removeEventListener("gesturechange", handleGestureChange);
    scroller.removeEventListener("gestureend", handleGestureEnd);
  }
  imgEl.value?.removeAttribute("src");
});
</script>

<template>
  <div
    class="flex h-full min-h-0 flex-col"
    data-image-preview
    @keydown="handleKeydown"
  >
    <div
      class="@container flex h-9 shrink-0 select-none items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--nicole-toolbar-bg)] px-3 text-[12px] text-[var(--text-muted)]"
      data-image-preview-toolbar
    >
      <div
        class="flex min-w-0 items-center gap-1.5"
        :title="metadataTitle"
      >
        <span
          v-if="resolutionLabel"
          class="hidden shrink-0 tabular-nums text-[var(--text-secondary)] @[580px]:inline"
          data-image-resolution
        >
          {{ resolutionLabel }}
        </span>
        <span
          v-if="resolutionLabel"
          aria-hidden="true"
          class="hidden shrink-0 @[580px]:inline"
        >
          ·
        </span>
        <span class="shrink-0 tabular-nums" data-image-size>{{ sizeLabel }}</span>
        <span
          v-if="folder"
          aria-hidden="true"
          class="hidden shrink-0 @[680px]:inline"
        >
          ·
        </span>
        <span
          v-if="folder"
          class="hidden min-w-0 truncate @[680px]:inline"
          :title="folder"
          data-image-folder
        >
          {{ folder }}
        </span>
      </div>

      <div class="flex shrink-0 items-center gap-1.5">
        <div
          class="flex items-center gap-0.5"
          role="group"
          aria-label="缩放控制"
        >
          <button
            type="button"
            class="icon-button focus-ring size-6"
            :disabled="!canZoomOut"
            aria-label="缩小 -"
            title="缩小 -"
            @click="zoomOut()"
          >
            <AppIcon name="minus" :size="13" />
          </button>
          <button
            type="button"
            class="focus-ring h-6 min-w-[46px] rounded-[var(--radius-sm)] px-1.5 text-center text-[12px] tabular-nums text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
            :disabled="!canZoomControls"
            :aria-label="scaleToggleTooltip"
            :title="scaleToggleTooltip"
            data-image-scale
            @click="toggleScalePreset()"
          >
            {{ scalePercentLabel }}
          </button>
          <button
            type="button"
            class="icon-button focus-ring size-6"
            :disabled="!canZoomIn"
            aria-label="放大 +"
            title="放大 +"
            @click="zoomIn()"
          >
            <AppIcon name="plus" :size="13" />
          </button>
        </div>

        <button
          type="button"
          class="button-secondary focus-ring flex h-6 items-center gap-1.5 rounded-[var(--radius-control)] border px-2 text-[12px]"
          :aria-label="backdropTitle"
          :title="backdropTitle"
          data-image-backdrop-toggle
          @click="cycleBackdrop"
        >
          <span
            class="size-2.5 shrink-0 rounded-[2px] border border-[var(--border-strong)]"
            :class="swatchClass"
            aria-hidden="true"
          ></span>
          <span>{{ BACKDROP_LABELS[backdrop] }}</span>
        </button>

        <button
          type="button"
          class="button-secondary focus-ring h-6 rounded-[var(--radius-control)] border px-2 text-[12px] disabled:cursor-default disabled:opacity-40 @[640px]:px-2.5"
          :disabled="missing === true"
          @click="emit('open-default')"
        >
          用默认应用打开
        </button>
        <button
          type="button"
          class="button-secondary focus-ring h-6 rounded-[var(--radius-control)] border px-2 text-[12px] disabled:cursor-default disabled:opacity-40 @[640px]:px-2.5"
          :disabled="missing === true"
          @click="emit('reveal')"
        >
          {{ revealLabel(platform) }}
        </button>
      </div>
    </div>

    <div
      ref="scrollerEl"
      tabindex="0"
      role="region"
      :aria-label="`图片预览 ${name}`"
      data-image-preview-canvas
      class="focus-ring-inset scrollbar-thin flex min-h-0 flex-1 overflow-auto"
      :class="{
        'cursor-grab': isOverflowing && !panning,
        'cursor-grabbing select-none': panning,
      }"
      @pointerdown="handlePointerDown"
      @pointermove="handlePointerMove"
      @pointerup="endPan"
      @pointercancel="endPan"
      @lostpointercapture="endPan"
    >
      <div
        v-if="missing"
        class="m-auto max-w-[420px] px-6 py-10 text-center"
        data-image-missing
      >
        <div
          class="mx-auto mb-3 grid size-11 place-items-center rounded-md border border-[var(--border-default)] text-[var(--text-muted)]"
          aria-hidden="true"
        >
          <AppIcon name="image" :size="20" />
        </div>
        <p class="m-0 text-[13px] text-[var(--text-secondary)]">
          图片已不在磁盘上
        </p>
        <p class="mt-1 mb-4 truncate text-[12px] text-[var(--text-muted)]" :title="relativePath">
          {{ name }}
        </p>
      </div>

      <div
        v-else-if="largeDeferred"
        class="m-auto max-w-[420px] px-6 py-10 text-center"
        data-image-large-deferred
      >
        <div
          class="mx-auto mb-3 grid size-11 place-items-center rounded-md border border-[var(--border-default)] text-[var(--text-muted)]"
          aria-hidden="true"
        >
          <AppIcon name="image" :size="20" />
        </div>
        <p class="m-0 text-[13px] text-[var(--text-secondary)]">
          图片体积较大（{{ sizeLabel }}）
        </p>
        <p class="mt-1 mb-4 text-[12px] text-[var(--text-muted)]">
          自动解码可能占用较多内存，可手动载入或交给外部应用查看
        </p>
        <div class="flex justify-center gap-2">
          <button
            type="button"
            class="button-secondary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
            @click="loadLargeImage"
          >
            仍要加载
          </button>
          <button
            type="button"
            class="button-secondary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
            @click="emit('open-default')"
          >
            用默认应用打开
          </button>
        </div>
      </div>

      <div
        v-else-if="loadState === 'error'"
        class="m-auto max-w-[420px] px-6 py-10 text-center"
        data-image-error
      >
        <div
          class="mx-auto mb-3 grid size-11 place-items-center rounded-md border border-[var(--border-default)] text-[var(--text-muted)]"
          aria-hidden="true"
        >
          <AppIcon name="image" :size="20" />
        </div>
        <p class="m-0 text-[13px] text-[var(--text-secondary)]">
          无法加载这张图片
        </p>
        <p class="mt-1 mb-4 truncate text-[12px] tabular-nums text-[var(--text-muted)]" :title="folder">
          {{ name }} · {{ sizeLabel }}
        </p>
        <div class="flex justify-center gap-2">
          <button
            type="button"
            class="button-secondary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
            @click="emit('open-default')"
          >
            用默认应用打开
          </button>
          <button
            type="button"
            class="button-secondary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
            @click="emit('reveal')"
          >
            {{ revealLabel(platform) }}
          </button>
        </div>
      </div>

      <div v-else class="m-auto p-6">
        <div
          class="border border-[var(--border-subtle)] leading-none"
          :class="[
            backdropClass,
            loadState === 'loaded' ? '' : 'opacity-0 pointer-events-none',
          ]"
          data-image-frame
          :data-backdrop="backdrop"
        >
          <img
            ref="imgEl"
            :src="src"
            :alt="name"
            draggable="false"
            class="image-preview-img block select-none"
            :style="imageFrameStyle"
            @load="handleImageLoad"
            @error="handleImageError"
            @dblclick="handleDoubleClick"
          />
        </div>
      </div>
    </div>
  </div>
</template>
