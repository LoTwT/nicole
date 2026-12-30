<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { formatByteSize } from "../app/format";
import { revealLabel, type AppPlatform } from "../app/platform";
import AppIcon from "./AppIcon.vue";

export type ImageBackdrop = "checker" | "light" | "dark";
interface WebKitGestureEvent extends UIEvent { scale: number; clientX?: number; clientY?: number }

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;
const MIN_SCALE = ZOOM_STEPS[0];
const MAX_SCALE: number = ZOOM_STEPS[ZOOM_STEPS.length - 1]!;
const MAX_AUTO_LOAD_BYTES = 32 * 1024 * 1024;
const MAX_RENDER_EDGE_PX = 16384;
const CANVAS_INSET_PX = 50;
const DEFAULT_SVG_BASE_WIDTH = 640;
const FALLBACK_SVG_HEIGHT = 480;
const BACKDROP_ORDER: readonly ImageBackdrop[] = ["checker", "light", "dark"];
const BACKDROP_META: Record<ImageBackdrop, { short: string; full: string; frameClass: string; swatchClass: string }> = {
  checker: { short: "棋盘", full: "棋盘格", frameClass: "image-backdrop-checker", swatchClass: "image-backdrop-swatch--checker" },
  light: { short: "浅底", full: "浅色底", frameClass: "image-backdrop-light", swatchClass: "image-backdrop-light" },
  dark: { short: "深底", full: "深色底", frameClass: "image-backdrop-dark", swatchClass: "image-backdrop-dark" },
};
const CARD_BTN = "button-secondary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]";
const TOOL_ACT_BTN = "button-secondary focus-ring h-6 rounded-[var(--radius-control)] border px-2 text-[12px] disabled:cursor-default disabled:opacity-40 @[640px]:px-2.5";
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const props = defineProps<{
  src: string; name: string; size: number; folder: string; relativePath: string;
  platform: AppPlatform; missing?: boolean; backdrop: ImageBackdrop;
}>();
const emit = defineEmits<{ "open-default": []; reveal: []; "update:backdrop": [value: ImageBackdrop]; settled: [] }>();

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
let panState: { pointerId: number; startX: number; startY: number; scrollLeft: number; scrollTop: number } | null = null;

const sizeLabel = computed(() => formatByteSize(props.size));
const resolutionLabel = computed(() => {
  const s = naturalSize.value;
  return s && s.width > 0 && s.height > 0 ? `${s.width} × ${s.height}` : null;
});
const availW = computed(() => Math.max(1, canvasSize.value.width - CANVAS_INSET_PX));
const availH = computed(() => Math.max(1, canvasSize.value.height - CANVAS_INSET_PX));
const metadataTitle = computed(() => [resolutionLabel.value, sizeLabel.value, props.relativePath].filter(Boolean).join(" · "));

const fitScale = computed(() => {
  const s = naturalSize.value;
  if (!s || s.width <= 0 || s.height <= 0 || canvasSize.value.width <= 0 || canvasSize.value.height <= 0) return 1;
  return Math.min(1, availW.value / s.width, availH.value / s.height);
});

const effectiveScale = computed(() => (zoomMode.value === "fit" ? fitScale.value : manualScale.value));
const scalePercentLabel = computed(() => `${Math.max(1, Math.round(effectiveScale.value * 100))}%`);
const canZoomControls = computed(() => !props.missing && !largeDeferred.value && loadState.value === "loaded");
const canZoomIn = computed(() => canZoomControls.value && ZOOM_STEPS.some((s) => s > effectiveScale.value + 0.01));
const canZoomOut = computed(() => canZoomControls.value && ZOOM_STEPS.some((s) => s < effectiveScale.value - 0.01));
const scaleToggleTooltip = computed(() =>
  zoomMode.value === "fit"
    ? fitScale.value < 0.999 ? `适应窗口（${scalePercentLabel.value}），点击切换 100%` : "实际大小（100%），点击放大到 200%"
    : `缩放 ${scalePercentLabel.value}，点击适应窗口`,
);
const nextBackdrop = computed<ImageBackdrop>(() => BACKDROP_ORDER[(BACKDROP_ORDER.indexOf(props.backdrop) + 1) % BACKDROP_ORDER.length]!);
const backdropTitle = computed(() => `透明背景 ${BACKDROP_META[props.backdrop].full}，点击切换为${BACKDROP_META[nextBackdrop.value].full}`);

const imageFrameStyle = computed((): Record<string, string> => {
  if (loadState.value !== "loaded") return {};
  const s = naturalSize.value;
  const round = zoomMode.value === "fit" ? Math.floor : Math.round;
  if (s && s.width > 0 && s.height > 0) {
    const applied = Math.min(effectiveScale.value, MAX_RENDER_EDGE_PX / s.width, MAX_RENDER_EDGE_PX / s.height);
    return { width: `${Math.max(1, round(s.width * applied))}px`, height: `${Math.max(1, round(s.height * applied))}px` };
  }
  if (!svgIntrinsicFallback.value) return {};
  const baseW = Math.min(canvasSize.value.width > CANVAS_INSET_PX ? availW.value : DEFAULT_SVG_BASE_WIDTH, DEFAULT_SVG_BASE_WIDTH);
  return {
    width: `${clamp(round(baseW * effectiveScale.value), 1, MAX_RENDER_EDGE_PX)}px`,
    height: svgFallbackHeight.value ? `${clamp(round(FALLBACK_SVG_HEIGHT * effectiveScale.value), 1, MAX_RENDER_EDGE_PX)}px` : "auto",
  };
});

function resetImageMetrics() {
  naturalSize.value = null; svgIntrinsicFallback.value = false; svgFallbackHeight.value = false; isOverflowing.value = false;
}
function updateOverflowState() {
  const el = scrollerEl.value;
  isOverflowing.value = Boolean(el && canZoomControls.value && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1));
}
function measureCanvas() {
  const el = scrollerEl.value;
  if (el) { canvasSize.value = { width: el.clientWidth, height: el.clientHeight }; updateOverflowState(); }
}

async function applyZoomWithAnchor(update: () => void, clientX?: number, clientY?: number) {
  const scroller = scrollerEl.value;
  const img = imgEl.value;
  if (!scroller || !img || loadState.value !== "loaded") { update(); await nextTick(); return updateOverflowState(); }
  const rect = scroller.getBoundingClientRect();
  const imgRect = img.getBoundingClientRect();
  const anchorX = clientX !== undefined ? clientX - rect.left : scroller.clientWidth / 2;
  const anchorY = clientY !== undefined ? clientY - rect.top : scroller.clientHeight / 2;
  const fx = clamp(imgRect.width > 0 ? (anchorX - (imgRect.left - rect.left)) / imgRect.width : 0.5, 0, 1);
  const fy = clamp(imgRect.height > 0 ? (anchorY - (imgRect.top - rect.top)) / imgRect.height : 0.5, 0, 1);

  update();
  await nextTick();
  updateOverflowState();

  const nextImg = img.getBoundingClientRect();
  if (nextImg.width <= 0 || nextImg.height <= 0) return;
  const nextRect = scroller.getBoundingClientRect();
  scroller.scrollLeft = Math.max(0, nextImg.left - nextRect.left + scroller.scrollLeft + fx * nextImg.width - anchorX);
  scroller.scrollTop = Math.max(0, nextImg.top - nextRect.top + scroller.scrollTop + fy * nextImg.height - anchorY);
}

const setManualScale = (scale: number, clientX?: number, clientY?: number) =>
  void applyZoomWithAnchor(() => { zoomMode.value = "manual"; manualScale.value = clamp(scale, MIN_SCALE, MAX_SCALE); }, clientX, clientY);

function zoomIn(clientX?: number, clientY?: number) {
  if (!canZoomControls.value) return;
  const next = ZOOM_STEPS.find((s) => s > effectiveScale.value + 0.01);
  if (next !== undefined) setManualScale(next, clientX, clientY);
}
function zoomOut(clientX?: number, clientY?: number) {
  if (!canZoomControls.value) return;
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) if (ZOOM_STEPS[i]! < effectiveScale.value - 0.01) return setManualScale(ZOOM_STEPS[i]!, clientX, clientY);
}
const setFit = () => { if (canZoomControls.value) void applyZoomWithAnchor(() => { zoomMode.value = "fit"; }); };
function toggleScalePreset(clientX?: number, clientY?: number) {
  if (canZoomControls.value) zoomMode.value === "fit" ? setManualScale(fitScale.value < 0.999 ? 1 : 2, clientX, clientY) : setFit();
}
function loadLargeImage() { manualLargeLoadSrc.value = props.src; largeDeferred.value = false; loadState.value = "loading"; }

const statusCard = computed(() => {
  if (props.missing) return { kind: "missing" as const, title: "图片已不在磁盘上", detail: props.name, detailTitle: props.relativePath, detailClass: "truncate", actions: [] };
  if (largeDeferred.value) return {
    kind: "deferred" as const, title: `图片体积较大（${sizeLabel.value}）`, detail: "自动解码可能占用较多内存，可手动载入或交给外部应用查看",
    detailTitle: undefined, detailClass: "", actions: [{ label: "仍要加载", run: loadLargeImage }, { label: "用默认应用打开", run: () => emit("open-default") }],
  };
  if (loadState.value === "error") return {
    kind: "error" as const, title: "无法加载这张图片", detail: `${props.name} · ${sizeLabel.value}`, detailTitle: props.folder,
    detailClass: "truncate tabular-nums", actions: [{ label: "用默认应用打开", run: () => emit("open-default") }, { label: revealLabel(props.platform), run: () => emit("reveal") }],
  };
  return null;
});

function handleImageLoad() {
  const img = imgEl.value;
  if (!img) return;
  measureCanvas();
  const hasNatural = img.naturalWidth > 0 && img.naturalHeight > 0;
  naturalSize.value = hasNatural ? { width: img.naturalWidth, height: img.naturalHeight } : null;
  svgIntrinsicFallback.value = !hasNatural;
  svgFallbackHeight.value = false;
  loadState.value = "loaded";
  void nextTick(() => {
    if (svgIntrinsicFallback.value && imgEl.value?.clientHeight === 0) svgFallbackHeight.value = true;
    updateOverflowState();
  });
  emit("settled");
}

function handleImageError() { resetImageMetrics(); loadState.value = "error"; emit("settled"); }

function handleWheel(event: WheelEvent) {
  if (!(event.metaKey || event.ctrlKey)) return;
  event.preventDefault();
  if (!gestureActive && canZoomControls.value) {
    setManualScale(effectiveScale.value * Math.exp(-clamp(event.deltaY, -100, 100) * 0.004), event.clientX, event.clientY);
  }
}
function handleGestureStart(raw: Event) { raw.preventDefault(); gestureActive = true; gestureStartScale = effectiveScale.value; }
function handleGestureEnd(raw: Event) { raw.preventDefault(); gestureActive = false; }
const resetGestureState = () => { gestureActive = false; };
function handleGestureChange(raw: Event) {
  const e = raw as WebKitGestureEvent;
  e.preventDefault();
  if (canZoomControls.value && typeof e.scale === "number" && Number.isFinite(e.scale) && e.scale > 0) setManualScale(gestureStartScale * e.scale, e.clientX, e.clientY);
}

function endPan() {
  gestureActive = false;
  if (panState && scrollerEl.value?.hasPointerCapture?.(panState.pointerId)) scrollerEl.value.releasePointerCapture(panState.pointerId);
  panState = null; panning.value = false;
}

function handlePointerDown(event: PointerEvent) {
  const scroller = scrollerEl.value;
  if (!scroller || event.button !== 0) return;
  const rect = scroller.getBoundingClientRect();
  if (event.clientX - rect.left >= scroller.clientWidth || event.clientY - rect.top >= scroller.clientHeight) return;
  scroller.focus({ preventScroll: true });
  if (!canZoomControls.value || (scroller.scrollWidth <= scroller.clientWidth + 1 && scroller.scrollHeight <= scroller.clientHeight + 1)) return;
  event.preventDefault();
  scroller.setPointerCapture?.(event.pointerId);
  panState = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, scrollLeft: scroller.scrollLeft, scrollTop: scroller.scrollTop };
  panning.value = true;
}

function handlePointerMove(event: PointerEvent) {
  const scroller = scrollerEl.value;
  if (!scroller || !panState || event.pointerId !== panState.pointerId) return;
  scroller.scrollLeft = panState.scrollLeft - (event.clientX - panState.startX);
  scroller.scrollTop = panState.scrollTop - (event.clientY - panState.startY);
}

function handleKeydown(event: KeyboardEvent) {
  if (!canZoomControls.value || event.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === "+" || (event.key === "=" && !event.shiftKey)) { event.preventDefault(); zoomIn(); }
  else if (!event.shiftKey && (event.key === "-" || event.key === "0" || event.key === "1")) {
    event.preventDefault();
    if (event.key === "-") zoomOut(); else if (event.key === "0") setFit(); else setManualScale(1);
  }
}

defineExpose({ focusCanvas: () => scrollerEl.value?.focus({ preventScroll: true }) });

watch(() => [props.src, props.missing, props.size] as const, ([src, missing, size], prev) => {
  if (prev !== undefined && prev[0] === src && prev[1] === missing) {
    if (missing) return;
    if (size <= MAX_AUTO_LOAD_BYTES && largeDeferred.value) { largeDeferred.value = false; loadState.value = "loading"; }
    else if (size > MAX_AUTO_LOAD_BYTES && !largeDeferred.value && manualLargeLoadSrc.value !== src) {
      endPan(); resetImageMetrics(); largeDeferred.value = true; loadState.value = "loading"; emit("settled");
    }
    return;
  }
  endPan(); manualLargeLoadSrc.value = null; resetImageMetrics();
  if (missing) { largeDeferred.value = false; loadState.value = "error"; emit("settled"); return; }
  if (prev?.[0] === undefined || prev[0].split("?")[0] !== src.split("?")[0]) { zoomMode.value = "fit"; manualScale.value = 1; }
  largeDeferred.value = size > MAX_AUTO_LOAD_BYTES; loadState.value = "loading";
  if (largeDeferred.value) emit("settled");
}, { immediate: true });

const SCROLLER_EVENTS = [["wheel", handleWheel as EventListener], ["gesturestart", handleGestureStart], ["gesturechange", handleGestureChange], ["gestureend", handleGestureEnd]] as const;

watch(scrollerEl, (el, _prev, onCleanup) => {
  if (!el) return;
  for (const [evt, fn] of SCROLLER_EVENTS) el.addEventListener(evt, fn, { passive: false });
  if (typeof ResizeObserver === "function") { resizeObserver ??= new ResizeObserver(measureCanvas); resizeObserver.observe(el); }
  measureCanvas();
  onCleanup(() => { resizeObserver?.unobserve(el); for (const [evt, fn] of SCROLLER_EVENTS) el.removeEventListener(evt, fn); });
}, { flush: "post" });

onMounted(() => {
  window.addEventListener("blur", resetGestureState);
  measureCanvas();
  if (imgEl.value?.complete && imgEl.value.naturalWidth > 0 && loadState.value === "loading") handleImageLoad();
});
onBeforeUnmount(() => {
  window.removeEventListener("blur", resetGestureState);
  endPan(); resizeObserver?.disconnect(); resizeObserver = null; imgEl.value?.removeAttribute("src");
});
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-image-preview @keydown="handleKeydown">
    <div class="@container flex h-9 shrink-0 select-none items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--nicole-toolbar-bg)] px-3 text-[12px] text-[var(--text-muted)]" data-image-preview-toolbar>
      <div class="flex min-w-0 items-center gap-1.5" :title="metadataTitle">
        <template v-if="resolutionLabel">
          <span class="hidden shrink-0 tabular-nums text-[var(--text-secondary)] @[580px]:inline" data-image-resolution>{{ resolutionLabel }}</span>
          <span aria-hidden="true" class="hidden shrink-0 @[580px]:inline">·</span>
        </template>
        <span class="shrink-0 tabular-nums" data-image-size>{{ sizeLabel }}</span>
        <template v-if="folder">
          <span aria-hidden="true" class="hidden shrink-0 @[680px]:inline">·</span>
          <span class="hidden min-w-0 truncate @[680px]:inline" :title="folder" data-image-folder>{{ folder }}</span>
        </template>
      </div>

      <div class="flex shrink-0 items-center gap-1.5">
        <div class="flex items-center gap-0.5" role="group" aria-label="缩放控制">
          <button type="button" class="icon-button focus-ring size-6" :disabled="!canZoomOut" aria-label="缩小 -" title="缩小 -" @click="zoomOut()"><AppIcon name="minus" :size="13" /></button>
          <button
            type="button" :disabled="!canZoomControls" :aria-label="scaleToggleTooltip" :title="scaleToggleTooltip" data-image-scale
            class="focus-ring h-6 min-w-[46px] rounded-[var(--radius-sm)] px-1.5 text-center text-[12px] tabular-nums text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
            @click="toggleScalePreset()"
          >{{ scalePercentLabel }}</button>
          <button type="button" class="icon-button focus-ring size-6" :disabled="!canZoomIn" aria-label="放大 +" title="放大 +" @click="zoomIn()"><AppIcon name="plus" :size="13" /></button>
        </div>

        <button type="button" data-image-backdrop-toggle :aria-label="backdropTitle" :title="backdropTitle" class="button-secondary focus-ring flex h-6 items-center gap-1.5 rounded-[var(--radius-control)] border px-2 text-[12px]" @click="emit('update:backdrop', nextBackdrop)">
          <span class="size-2.5 shrink-0 rounded-[2px] border border-[var(--border-strong)]" :class="BACKDROP_META[backdrop].swatchClass" aria-hidden="true" />
          <span>{{ BACKDROP_META[backdrop].short }}</span>
        </button>

        <button type="button" :class="TOOL_ACT_BTN" :disabled="missing === true" @click="emit('open-default')">用默认应用打开</button>
        <button type="button" :class="TOOL_ACT_BTN" :disabled="missing === true" @click="emit('reveal')">{{ revealLabel(platform) }}</button>
      </div>
    </div>

    <div
      ref="scrollerEl" tabindex="0" role="region" :aria-label="`图片预览 ${name}`" data-image-preview-canvas
      class="focus-ring-inset scrollbar-thin flex min-h-0 flex-1 overflow-auto"
      :class="{ 'cursor-grab': isOverflowing && !panning, 'cursor-grabbing select-none': panning }"
      @pointerdown="handlePointerDown" @pointermove="handlePointerMove" @pointerup="endPan" @pointercancel="endPan" @lostpointercapture="endPan"
    >
      <div
        v-if="statusCard" class="m-auto max-w-[420px] px-6 py-10 text-center"
        :data-image-missing="statusCard.kind === 'missing' ? '' : undefined"
        :data-image-large-deferred="statusCard.kind === 'deferred' ? '' : undefined"
        :data-image-error="statusCard.kind === 'error' ? '' : undefined"
      >
        <div class="mx-auto mb-3 grid size-11 place-items-center rounded-md border border-[var(--border-default)] text-[var(--text-muted)]" aria-hidden="true"><AppIcon name="image" :size="20" /></div>
        <p class="m-0 text-[13px] text-[var(--text-secondary)]">{{ statusCard.title }}</p>
        <p class="mt-1 mb-4 text-[12px] text-[var(--text-muted)]" :class="statusCard.detailClass" :title="statusCard.detailTitle">{{ statusCard.detail }}</p>
        <div v-if="statusCard.actions.length" class="flex justify-center gap-2">
          <button v-for="act in statusCard.actions" :key="act.label" type="button" :class="CARD_BTN" @click="act.run()">{{ act.label }}</button>
        </div>
      </div>

      <div v-else class="m-auto p-6">
        <div class="border border-[var(--border-subtle)] leading-none" data-image-frame :data-backdrop="backdrop" :class="[BACKDROP_META[backdrop].frameClass, loadState === 'loaded' ? '' : 'pointer-events-none opacity-0']">
          <img
            ref="imgEl" :src="src" :alt="name" draggable="false" class="image-preview-img block select-none" :style="imageFrameStyle"
            @load="handleImageLoad" @error="handleImageError" @dblclick="canZoomControls && toggleScalePreset($event.clientX, $event.clientY)"
          />
        </div>
      </div>
    </div>
  </div>
</template>
