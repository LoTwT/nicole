<script setup lang="ts">
import { ref } from "vue";
import AppDialog from "./AppDialog.vue";
import type { FrontmatterDraft, FrontmatterField } from "../app/frontmatter";

type ApplyFrontmatterFn = (
  draft: FrontmatterDraft,
  fields: readonly FrontmatterField[],
) => { from: number; to: number; insert: string } | null;

const props = defineProps<{
  draft: FrontmatterDraft;
  applyFrontmatter?: ApplyFrontmatterFn;
}>();
const emit = defineEmits<{ cancel: []; apply: [change: { from: number; to: number; insert: string } | null] }>();
const fields = ref<FrontmatterField[]>(props.draft.fields.map((field) => ({ ...field })));
const error = ref("");
let nextId = props.draft.fields.length;
const composing = ref(false);
function addField() { fields.value.push({ id: nextId++, key: "", kind: "text", value: "" }); }
async function apply() {
  if (composing.value) return;
  try {
    const fn =
      props.applyFrontmatter ??
      (await import("../app/frontmatter")).applyFrontmatter;
    emit("apply", fn(props.draft, fields.value));
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
}
function handleKeydown(event: KeyboardEvent) {
  if (composing.value || event.isComposing || event.keyCode === 229) return;
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    apply();
  }
}
</script>

<template>
  <AppDialog :open="true" title="编辑 Frontmatter" :width="700" :composition-active="composing" @cancel="!composing && emit('cancel')">
    <div data-frontmatter-dialog @compositionstart="composing = true" @compositionend="composing = false" @keydown.stop="handleKeydown">
      <p class="mt-0 text-[12px]">编辑文档开头的 YAML 字段。应用后只更新元数据块，可一次撤销；复杂值可选择 YAML。</p>
      <div class="-mx-1.5 max-h-[55vh] space-y-4 overflow-auto px-1.5 py-1">
        <div
          v-for="(field, index) in fields"
          :key="field.id"
          class="flex flex-wrap items-end gap-2 border-b border-[var(--border-subtle)] pb-4 last:border-b-0 last:pb-0"
        >
          <label class="min-w-0 flex-1 text-[12px]">字段名
            <input
              v-model="field.key"
              :aria-label="`字段 ${index + 1} 名称`"
              class="focus-ring mt-1 w-full rounded-[var(--radius-control)] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2 py-1 text-[13px] text-[var(--text-primary)]"
            />
          </label>
          <label class="text-[12px]">类型
            <select
              v-model="field.kind"
              :aria-label="`字段 ${index + 1} 类型`"
              class="focus-ring mt-1 block rounded-[var(--radius-control)] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2 py-1 text-[13px] text-[var(--text-primary)]"
            >
              <option value="text">文字</option><option value="number">数字</option><option value="boolean">布尔值</option><option value="yaml">YAML</option>
            </select>
          </label>
          <button
            type="button"
            class="focus-ring rounded-[var(--radius-control)] px-2 py-1 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--status-danger-fg)]"
            :aria-label="`删除字段 ${index + 1}`"
            @click="fields.splice(index, 1)"
          >删除</button>
          <label class="w-full text-[12px]">值
            <select
              v-if="field.kind === 'boolean'"
              v-model="field.value"
              :aria-label="`字段 ${index + 1} 值`"
              class="focus-ring mt-1 block rounded-[var(--radius-control)] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2 py-1 text-[13px] text-[var(--text-primary)]"
            ><option value="true">true</option><option value="false">false</option></select>
            <textarea
              v-else
              v-model="field.value"
              :aria-label="`字段 ${index + 1} 值`"
              :rows="field.kind === 'yaml' || field.value.includes('\n') ? 3 : 1"
              class="focus-ring mt-1 block w-full rounded-[var(--radius-control)] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2 py-1 text-[13px] text-[var(--text-primary)]"
              :class="field.kind === 'yaml' && 'font-mono'"
              spellcheck="false"
            ></textarea>
          </label>
        </div>
      </div>
      <button
        type="button"
        class="button-secondary focus-ring mt-4 rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px] disabled:cursor-default disabled:opacity-50"
        :disabled="fields.length >= 200"
        @click="addField"
      >添加字段</button>
      <p v-if="error" role="alert" class="mb-0 mt-2 text-[12px] text-[var(--status-danger-fg)]">{{ error }}</p>
    </div>
    <template #actions>
      <button type="button" class="button-secondary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]" @click="emit('cancel')">取消</button>
      <button type="button" class="button-primary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]" @click="apply">应用修改</button>
    </template>
  </AppDialog>
</template>
