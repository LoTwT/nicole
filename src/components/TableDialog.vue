<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from "vue";

import {
  cloneMarkdownTable,
  exceedsCellLimit,
  type MarkdownTable,
  type TableAlignment,
} from "../editor/tables/model";
import AppDialog from "./AppDialog.vue";

const props = defineProps<{
  table: MarkdownTable;
  startRow?: number;
  startColumn?: number;
}>();

const emit = defineEmits<{
  cancel: [];
  source: [];
  apply: [draft: MarkdownTable];
}>();

const root = ref<HTMLElement | null>(null);
const grid = ref<HTMLElement | null>(null);
const draft = ref<MarkdownTable>(cloneMarkdownTable(props.table));

let nextColumnId = 1;
let nextRowId = 1;
const columnIds = ref<number[]>(
  props.table.headers.map(() => nextColumnId++),
);
const rowIds = ref<number[]>(props.table.rows.map(() => nextRowId++));

const selectedRow = ref(
  Math.max(0, Math.min(props.startRow ?? 0, props.table.rows.length)),
);
const selectedColumn = ref(
  Math.max(
    0,
    Math.min(
      props.startColumn ?? 0,
      Math.max(0, props.table.headers.length - 1),
    ),
  ),
);

const composing = ref(false);
let composingElement: HTMLElement | null = null;
let composingRowId: number | null = null;
let composingColumnId: number | null = null;

function resetComposition() {
  composingElement = null;
  composingRowId = null;
  composingColumnId = null;
  composing.value = false;
}

function syncComposing(): boolean {
  if (
    composing.value &&
    (composingElement === null ||
      !composingElement.isConnected ||
      !root.value?.contains(composingElement))
  ) {
    resetComposition();
  }
  return composing.value;
}

function handleCompositionStart(event: CompositionEvent) {
  const target = event.target instanceof HTMLElement ? event.target : null;
  composingElement = target;
  const rawRowId = target?.dataset.tableRowId;
  const rawColId = target?.dataset.tableColumnId;
  composingRowId = rawRowId !== undefined ? Number(rawRowId) : null;
  composingColumnId = rawColId !== undefined ? Number(rawColId) : null;
  composing.value = true;
}

function handleCompositionEnd() {
  resetComposition();
}

const addRowDisabled = computed(() =>
  exceedsCellLimit(draft.value.headers.length, draft.value.rows.length + 1),
);
const addColumnDisabled = computed(() =>
  exceedsCellLimit(draft.value.headers.length + 1, draft.value.rows.length),
);

function focusSelectedCell() {
  const target = grid.value?.querySelector<HTMLInputElement>(
    `input[data-table-row="${selectedRow.value}"][data-table-column="${selectedColumn.value}"]`,
  );
  target?.focus();
}

function selectCell(row: number, column: number) {
  selectedRow.value = row;
  selectedColumn.value = column;
}

function updateCell(row: number, column: number, event: Event) {
  const value = (event.target as HTMLInputElement).value;
  if (row === 0) {
    draft.value.headers[column] = value;
    return;
  }
  const cells = draft.value.rows[row - 1];
  if (!cells) return;
  while (cells.length <= column) {
    cells.push("");
  }
  cells[column] = value;
}

function insertRowBelow() {
  if (addRowDisabled.value) return;
  const after = selectedRow.value;
  draft.value.rows.splice(
    after,
    0,
    draft.value.headers.map(() => ""),
  );
  draft.value.rowPrefixes.splice(
    after,
    0,
    draft.value.rowPrefixes[Math.max(0, after - 1)] ??
      draft.value.delimiterPrefix,
  );
  rowIds.value.splice(after, 0, nextRowId++);
  selectedRow.value = after + 1;
  void nextTick(focusSelectedCell);
}

function deleteCurrentRow() {
  if (selectedRow.value === 0) return;
  const rowIndex = selectedRow.value - 1;
  const [removedRowId] = rowIds.value.splice(rowIndex, 1);
  draft.value.rows.splice(rowIndex, 1);
  draft.value.rowPrefixes.splice(rowIndex, 1);
  if (removedRowId !== undefined && composingRowId === removedRowId) {
    resetComposition();
  }
  selectedRow.value = Math.max(
    0,
    Math.min(selectedRow.value - 1, draft.value.rows.length),
  );
  void nextTick(() => {
    syncComposing();
    focusSelectedCell();
  });
}

function insertColumnRight() {
  if (addColumnDisabled.value) return;
  const after = selectedColumn.value + 1;
  draft.value.headers.splice(after, 0, "");
  draft.value.alignments.splice(after, 0, null);
  columnIds.value.splice(after, 0, nextColumnId++);
  for (const row of draft.value.rows) {
    while (row.length < after) {
      row.push("");
    }
    row.splice(after, 0, "");
  }
  selectedColumn.value = after;
  void nextTick(focusSelectedCell);
}

function deleteCurrentColumn() {
  if (draft.value.headers.length === 1) return;
  const col = selectedColumn.value;
  const [removedColId] = columnIds.value.splice(col, 1);
  draft.value.headers.splice(col, 1);
  draft.value.alignments.splice(col, 1);
  for (const row of draft.value.rows) {
    row.splice(col, 1);
  }
  if (removedColId !== undefined && composingColumnId === removedColId) {
    resetComposition();
  }
  selectedColumn.value = Math.min(col, draft.value.headers.length - 1);
  void nextTick(() => {
    syncComposing();
    focusSelectedCell();
  });
}

function updateAlignment(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  draft.value.alignments[selectedColumn.value] = (value || null) as TableAlignment;
}

function apply() {
  if (syncComposing()) return;
  emit("apply", cloneMarkdownTable(draft.value));
}

function cancel() {
  if (syncComposing()) return;
  emit("cancel");
}

function editSource() {
  if (syncComposing()) return;
  emit("source");
}

function handleKeydown(event: KeyboardEvent) {
  if (syncComposing() || event.isComposing || event.keyCode === 229) return;
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    apply();
  }
}

onBeforeUnmount(() => {
  resetComposition();
});
</script>

<template>
  <AppDialog
    :open="true"
    title="编辑表格"
    :width="760"
    :composition-active="composing"
    @cancel="cancel"
  >
    <div
      ref="root"
      data-nicole-table-dialog
      @compositionstart="handleCompositionStart"
      @compositionend="handleCompositionEnd"
      @keydown.stop="handleKeydown"
    >
      <p class="mt-0 mb-3 text-[12px]">
        单元格支持 Markdown。Tab 切换单元格，⌘/Ctrl+Enter 应用，Esc 取消。
      </p>
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="button-secondary focus-ring rounded-[var(--radius-control)] border px-2 py-1 text-[12px] disabled:cursor-default disabled:opacity-45"
          :disabled="addRowDisabled"
          @click="insertRowBelow"
        >
          下方插入行
        </button>
        <button
          type="button"
          class="button-secondary focus-ring rounded-[var(--radius-control)] border px-2 py-1 text-[12px] disabled:cursor-default disabled:opacity-45"
          :disabled="selectedRow === 0"
          @click="deleteCurrentRow"
        >
          删除当前行
        </button>
        <button
          type="button"
          class="button-secondary focus-ring rounded-[var(--radius-control)] border px-2 py-1 text-[12px] disabled:cursor-default disabled:opacity-45"
          :disabled="addColumnDisabled"
          @click="insertColumnRight"
        >
          右侧插入列
        </button>
        <button
          type="button"
          class="button-secondary focus-ring rounded-[var(--radius-control)] border px-2 py-1 text-[12px] disabled:cursor-default disabled:opacity-45"
          :disabled="draft.headers.length === 1"
          @click="deleteCurrentColumn"
        >
          删除当前列
        </button>
        <select
          aria-label="当前列对齐"
          class="field-control focus-ring px-2 py-1 text-[12px]"
          :value="draft.alignments[selectedColumn] ?? ''"
          @change="updateAlignment"
        >
          <option value="">默认对齐</option>
          <option value="left">左对齐</option>
          <option value="center">居中</option>
          <option value="right">右对齐</option>
        </select>
        <span
          v-if="addRowDisabled || addColumnDisabled"
          role="status"
          class="text-[12px] text-[var(--text-muted)]"
        >
          表格已达到可视编辑上限，请删除行列或编辑源码后继续添加。
        </span>
      </div>
      <div ref="grid" class="scrollbar-thin max-h-[55vh] overflow-auto">
        <table class="w-full border-collapse text-[13px]">
          <tbody>
            <tr :key="0">
              <td
                class="min-w-8 border border-[var(--border-default)] px-2 py-1 text-[12px] text-[var(--text-muted)] select-none"
              >
                表头
              </td>
              <td
                v-for="(colId, column) in columnIds"
                :key="`0-${colId}`"
                class="min-w-8 border border-[var(--border-default)] p-1"
              >
                <input
                  type="text"
                  :value="draft.headers[column] ?? ''"
                  :aria-label="`表头，第 ${column + 1} 列`"
                  data-table-row="0"
                  :data-table-column="String(column)"
                  data-table-row-id="0"
                  :data-table-column-id="String(colId)"
                  :data-autofocus="
                    selectedRow === 0 && selectedColumn === column
                      ? ''
                      : undefined
                  "
                  class="field-control focus-ring box-border w-full min-w-[120px] rounded-[var(--radius-sm)] px-2 py-1 text-[13px]"
                  @focus="selectCell(0, column)"
                  @input="updateCell(0, column, $event)"
                />
              </td>
            </tr>
            <tr
              v-for="(row, bodyIndex) in draft.rows"
              :key="rowIds[bodyIndex]"
            >
              <td
                class="min-w-8 border border-[var(--border-default)] px-2 py-1 text-[12px] text-[var(--text-muted)] tabular-nums select-none"
              >
                {{ bodyIndex + 1 }}
              </td>
              <td
                v-for="(colId, column) in columnIds"
                :key="`${rowIds[bodyIndex]}-${colId}`"
                class="min-w-8 border border-[var(--border-default)] p-1"
              >
                <input
                  type="text"
                  :value="row[column] ?? ''"
                  :aria-label="`第 ${bodyIndex + 1} 行，第 ${column + 1} 列`"
                  :data-table-row="String(bodyIndex + 1)"
                  :data-table-column="String(column)"
                  :data-table-row-id="String(rowIds[bodyIndex])"
                  :data-table-column-id="String(colId)"
                  :data-autofocus="
                    selectedRow === bodyIndex + 1 && selectedColumn === column
                      ? ''
                      : undefined
                  "
                  class="field-control focus-ring box-border w-full min-w-[120px] rounded-[var(--radius-sm)] px-2 py-1 text-[13px]"
                  @focus="selectCell(bodyIndex + 1, column)"
                  @input="updateCell(bodyIndex + 1, column, $event)"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <template #actions>
      <button
        type="button"
        class="button-secondary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
        @keydown.stop="handleKeydown"
        @click="editSource"
      >
        编辑源码
      </button>
      <button
        type="button"
        class="button-secondary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
        @keydown.stop="handleKeydown"
        @click="cancel"
      >
        取消
      </button>
      <button
        type="button"
        class="button-primary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]"
        @keydown.stop="handleKeydown"
        @click="apply"
      >
        应用修改
      </button>
    </template>
  </AppDialog>
</template>
