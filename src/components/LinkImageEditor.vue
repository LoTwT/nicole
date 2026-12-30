<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { revealLabel, type AppPlatform } from "../app/platform";
import {
  LINK_IMAGE_POPOVER_MARGIN, LINK_IMAGE_POPOVER_WIDTH, intersectPopoverBounds, placeLinkImagePopover,
  type LinkImageEditorSession, type LinkImageFieldValues, type PopoverPlacement,
} from "../editor/link-editor";

const props = defineProps<{
  session: LinkImageEditorSession; initialFields: readonly LinkImageFieldValues[];
  platform: AppPlatform; isRevealablePath: (path: string) => boolean;
}>();
const emit = defineEmits<{
  cancel: []; complete: [values: readonly LinkImageFieldValues[]]; remove: [];
  reveal: [path: string]; open: [address: string]; "fields-change": [];
}>();

const SEC_BTN = "button-secondary focus-ring h-[26px] rounded-[var(--radius-control)] border px-2 text-[12px]";

const popover = ref<HTMLElement | null>(null);
const fields = ref<LinkImageFieldValues[]>(props.initialFields.map((f) => ({ ...f })));
const composing = ref(false);
const position = ref<PopoverPlacement>({ left: 8, top: 8, placement: "below" });
const positioned = ref(false);
const availableWidth = ref(LINK_IMAGE_POPOVER_WIDTH);
const availableHeight = ref(0);
let unsubscribe: (() => void) | null = null;
let resizeObserver: ResizeObserver | null = null;

const isImage = computed(() => props.session.kind === "image");
const fieldSpecs = computed(() => [
  { key: "text" as const, base: isImage.value ? "替代文本" : "文本" },
  { key: "url" as const, base: isImage.value ? "路径" : "链接" },
]);
const revealable = computed(() => isImage.value && props.isRevealablePath(fields.value[0]?.url ?? ""));
const revealText = computed(() => revealLabel(props.platform));
const labelFor = (base: string, index: number) => (fields.value.length > 1 ? `${base} ${index + 1}` : base);
const complete = () => emit("complete", fields.value.map((f) => ({ text: f.text, url: f.url })));

function updatePosition() {
  const host = props.session.hostBounds();
  const bounds = host ? intersectPopoverBounds(host, { width: window.innerWidth, height: window.innerHeight }) : null;
  const width = bounds ? Math.max(0, bounds.right - bounds.left - LINK_IMAGE_POPOVER_MARGIN * 2) : 0;
  const height = bounds ? Math.max(0, bounds.bottom - bounds.top - LINK_IMAGE_POPOVER_MARGIN * 2) : 0;
  if (!bounds || width <= 0 || height <= 0) { positioned.value = false; return; }
  const rect = popover.value?.getBoundingClientRect();
  const size = { width: rect && rect.width > 0 ? rect.width : LINK_IMAGE_POPOVER_WIDTH, height: rect && rect.height > 0 ? rect.height : 160 };
  const fx = bounds.left + LINK_IMAGE_POPOVER_MARGIN, fy = bounds.top + LINK_IMAGE_POPOVER_MARGIN;
  position.value = placeLinkImagePopover(props.session.anchor() ?? { left: fx, right: fx, top: fy, bottom: fy }, size, bounds);
  availableWidth.value = width;
  availableHeight.value = height;
  positioned.value = true;
}

function focusFirstField() {
  const input = popover.value?.querySelector<HTMLInputElement>("input");
  input?.focus();
  input?.select();
}

function handleKeydown(event: KeyboardEvent) {
  if (composing.value || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); emit("cancel"); }
  else if (event.key === "Enter" && event.target instanceof HTMLInputElement) { event.preventDefault(); event.stopPropagation(); complete(); }
}

onMounted(() => {
  updatePosition();
  unsubscribe = props.session.subscribe(updatePosition);
  document.addEventListener("scroll", updatePosition, true);
  window.addEventListener("resize", updatePosition);
  if (typeof ResizeObserver !== "undefined" && popover.value) {
    resizeObserver = new ResizeObserver(updatePosition);
    resizeObserver.observe(popover.value);
  }
  if (!props.session.preserveEditorFocus) void nextTick(focusFirstField);
});

onBeforeUnmount(() => {
  unsubscribe?.(); unsubscribe = null;
  resizeObserver?.disconnect(); resizeObserver = null;
  document.removeEventListener("scroll", updatePosition, true);
  window.removeEventListener("resize", updatePosition);
});

watch(fields, () => { emit("fields-change"); void nextTick(updatePosition); }, { deep: true, flush: "sync" });

defineExpose({ focusFirstField });
</script>

<template>
  <Teleport to="body">
    <div
      ref="popover" v-show="positioned" role="dialog" :aria-label="isImage ? '编辑图片' : '编辑链接'"
      class="surface-popover motion-enter-popover fixed flex w-[340px] flex-col overflow-hidden p-3"
      :style="{ left: `${position.left}px`, top: `${position.top}px`, maxWidth: `${availableWidth}px`, maxHeight: `${availableHeight}px`, zIndex: 'var(--z-popover)' }"
      :data-placement="position.placement" :data-batch="fields.length > 1 ? '' : undefined" data-link-image-editor
      @keydown="handleKeydown"
    >
      <div class="flex min-h-0 flex-col gap-2">
        <div class="scrollbar-thin max-h-[min(50vh,320px)] min-h-0 space-y-3 overflow-y-auto pr-1" data-link-image-fields>
          <fieldset v-for="(field, index) in fields" :key="index" class="m-0 min-w-0 border-0 p-0">
            <legend v-if="fields.length > 1" class="mb-1 text-[12px] font-medium text-[var(--text-secondary)]">链接 {{ index + 1 }}</legend>
            <div class="flex flex-col gap-2">
              <label v-for="spec in fieldSpecs" :key="spec.key" class="flex flex-col gap-1">
                <span class="text-[12px] text-[var(--text-muted)]">{{ labelFor(spec.base, index) }}</span>
                <input
                  v-model="field[spec.key]" type="text" :aria-label="labelFor(spec.base, index)"
                  class="field-control focus-ring h-[26px] w-full px-2 text-[13px]"
                  autocomplete="off" autocapitalize="off" spellcheck="false"
                  @compositionstart="composing = true" @compositionend="composing = false" @blur="composing = false"
                />
              </label>
            </div>
          </fieldset>
        </div>
        <div class="mt-1 flex shrink-0 flex-wrap justify-end gap-2">
          <button
            v-if="session.kind === 'image'" type="button" :disabled="!revealable" :class="`${SEC_BTN} disabled:cursor-default disabled:opacity-40`"
            :title="revealable ? revealText : '仅当前工作区中的本地图片可在文件管理器中显示'"
            @click="revealable && emit('reveal', fields[0]?.url ?? '')"
          >{{ revealText }}</button>
          <button v-if="session.kind === 'link'" type="button" :class="SEC_BTN" @click="emit('open', fields[0]?.url ?? '')">打开</button>
          <button v-if="session.canRemove" type="button" :class="SEC_BTN" @click="emit('remove')">移除链接</button>
          <button type="button" class="button-primary focus-ring h-[26px] rounded-[var(--radius-control)] border px-2.5 text-[12px]" @click="complete">完成</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
