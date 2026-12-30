<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { paletteModeForCommandId, type CommandPaletteMode } from "../app/command-palette";
import type { AppPlatform } from "../app/platform";
import { commandRegistry, commandShortcut } from "../commands/registry";
import { matchCommand } from "../commands/keybinding";
import type { FindReplaceController, FindReplaceState } from "../editor/find";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{ controller: FindReplaceController; platform: AppPlatform }>();
const emit = defineEmits<{ opened: []; "open-palette": [mode: CommandPaletteMode] }>();

const ICON_BTN = "icon-button focus-ring size-[24px] shrink-0 [--icon-button-hover-bg:var(--surface-muted)]";
const REPLACE_BTN = "button-secondary focus-ring h-[26px] shrink-0 rounded-[var(--radius-sm)] border px-2 text-[12px] disabled:cursor-default disabled:opacity-40";
const INPUT_CLS = "field-control focus-ring h-[26px] min-w-0 flex-1 rounded-[var(--radius-sm)] px-2 text-[13px]";

const state = shallowRef<FindReplaceState>(props.controller.snapshot());
const findInput = ref<HTMLInputElement | null>(null);
const replaceInput = ref<HTMLInputElement | null>(null);
const composing = ref(false);
let unsubscribe: (() => void) | null = null;

const nextHint = computed(() => `下一个匹配 ${commandShortcut("edit.find-next", props.platform)}`);
const prevHint = computed(() => `上一个匹配 ${commandShortcut("edit.find-previous", props.platform)}`);
const countLabel = computed(() => (state.value.error === null ? `${state.value.current}/${state.value.total}` : "正则无效"));
const replaceDisabled = computed(() => state.value.error !== null || state.value.total === 0);
const statusLabel = computed(() =>
  state.value.error !== null ? "正则表达式无效"
  : state.value.query === "" ? "查找内容为空"
  : state.value.total === 0 ? "无匹配"
  : state.value.current === 0 ? `未选中匹配，共 ${state.value.total} 项`
  : `第 ${state.value.current} 项，共 ${state.value.total} 项`,
);
const optBtnCls = (on: boolean) =>
  on ? "bg-[var(--nicole-selected-row)] text-[var(--text-primary)]" : "text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]";

const focusFindInput = () => { findInput.value?.focus(); findInput.value?.select(); };

watch(() => `${state.value.open}:${state.value.focusToken}`, async () => {
  if (state.value.open) { await nextTick(); focusFindInput(); }
});

onMounted(() => {
  unsubscribe = props.controller.subscribe((next) => {
    const activated = next.open && next.focusToken !== state.value.focusToken;
    state.value = next;
    if (activated) emit("opened");
  });
  if (state.value.open) void nextTick(focusFindInput);
});

onBeforeUnmount(() => { unsubscribe?.(); unsubscribe = null; });

const FIND_ACTIONS: Record<string, () => void> = {
  "edit.find": () => props.controller.open(false),
  "edit.find-replace": () => props.controller.open(true),
  "edit.find-next": () => props.controller.next(),
  "edit.find-previous": () => props.controller.previous(),
};

function handleKeydown(event: KeyboardEvent) {
  if (composing.value || event.isComposing || event.keyCode === 229) return;
  const consume = () => { event.preventDefault(); event.stopPropagation(); };
  if (event.key === "Escape") { consume(); return props.controller.close(); }
  const editorCmd = matchCommand(event, props.platform, commandRegistry, "editor")?.id;
  if (editorCmd && FIND_ACTIONS[editorCmd]) { consume(); return FIND_ACTIONS[editorCmd]!(); }
  const paletteMode = paletteModeForCommandId(matchCommand(event, props.platform, commandRegistry, "app")?.id);
  if (paletteMode !== null) { consume(); return emit("open-palette", paletteMode); }
  if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
    consume();
    if (event.target === replaceInput.value) props.controller.replace();
    else if (event.shiftKey) props.controller.previous();
    else props.controller.next();
  }
}
</script>

<template>
  <section
    v-if="state.open" data-find-replace role="search" aria-label="查找替换"
    class="surface-popover motion-enter-popover absolute z-[var(--z-popover)] flex flex-col gap-2 p-2"
    :style="{ top: '8px', right: '14px', width: 'min(380px, calc(100% - 22px))' }"
    @keydown="handleKeydown"
  >
    <div class="flex h-[26px] items-center gap-1">
      <input
        ref="findInput" type="text" :value="state.query" aria-label="查找" placeholder="查找" :class="INPUT_CLS"
        autocomplete="off" autocapitalize="off" spellcheck="false"
        @input="controller.setQuery(($event.target as HTMLInputElement).value)"
        @compositionstart="composing = true" @compositionend="composing = false" @blur="composing = false"
      />
      <button type="button" aria-label="区分大小写" title="区分大小写" :aria-pressed="state.caseSensitive" class="focus-ring grid size-[24px] shrink-0 place-items-center rounded-[var(--radius-sm)] text-[12px] font-medium transition-colors" :class="optBtnCls(state.caseSensitive)" @click="controller.setCaseSensitive(!state.caseSensitive)">Aa</button>
      <button type="button" aria-label="使用正则表达式" title="使用正则表达式" :aria-pressed="state.regexp" class="focus-ring grid size-[24px] shrink-0 place-items-center rounded-[var(--radius-sm)] font-mono text-[12px] transition-colors" :class="optBtnCls(state.regexp)" @click="controller.setRegexp(!state.regexp)">.*</button>
      <span class="min-w-[3.5rem] shrink-0 text-right text-[11px] tabular-nums text-[var(--text-muted)]" aria-hidden="true">{{ countLabel }}</span>
      <p class="sr-only" role="status" aria-live="polite" aria-atomic="true">{{ statusLabel }}</p>
      <button type="button" :class="ICON_BTN" :aria-label="prevHint" :title="prevHint" :disabled="state.total === 0" @click="controller.previous()"><AppIcon name="chevron-down" :size="14" class="rotate-180" /></button>
      <button type="button" :class="ICON_BTN" :aria-label="nextHint" :title="nextHint" :disabled="state.total === 0" @click="controller.next()"><AppIcon name="chevron-down" :size="14" /></button>
      <button type="button" :class="ICON_BTN" aria-label="关闭" title="关闭" @click="controller.close()"><AppIcon name="close" :size="14" /></button>
    </div>

    <div v-if="state.replaceVisible" class="flex h-[26px] items-center gap-1">
      <input
        ref="replaceInput" type="text" :value="state.replacement" aria-label="替换为" placeholder="替换为" :class="INPUT_CLS"
        autocomplete="off" autocapitalize="off" spellcheck="false"
        @input="controller.setReplacement(($event.target as HTMLInputElement).value)"
        @compositionstart="composing = true" @compositionend="composing = false" @blur="composing = false"
      />
      <button type="button" :class="REPLACE_BTN" :disabled="replaceDisabled" @click="controller.replace()">替换</button>
      <button type="button" :class="REPLACE_BTN" :disabled="replaceDisabled" @click="controller.replaceAll()">全部替换</button>
    </div>
  </section>
</template>
