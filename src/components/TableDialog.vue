<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from "vue";
import { cloneMarkdownTable, exceedsCellLimit, type MarkdownTable, type TableAlignment } from "../editor/tables/model";
import AppDialog from "./AppDialog.vue";

const props = defineProps<{ table: MarkdownTable; startRow?: number; startColumn?: number }>();
const emit = defineEmits<{ cancel: []; source: []; apply: [draft: MarkdownTable] }>();

const ACT_BTN = "button-secondary focus-ring rounded-[var(--radius-control)] border px-2 py-1 text-[12px] disabled:cursor-default disabled:opacity-45";
const FOOTER_SEC_BTN = "button-secondary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]";
const ALIGN_OPTIONS = [
  { value: "", label: "默认对齐" }, { value: "left", label: "左对齐" },
  { value: "center", label: "居中" }, { value: "right", label: "右对齐" },
] as const;

const root = ref<HTMLElement | null>(null);
const grid = ref<HTMLElement | null>(null);
const draft = ref<MarkdownTable>(cloneMarkdownTable(props.table));

let nextColumnId = 1;
let nextRowId = 1;
const columnIds = ref<number[]>(props.table.headers.map(() => nextColumnId++));
const rowIds = ref<number[]>(props.table.rows.map(() => nextRowId++));
const selectedRow = ref(Math.max(0, Math.min(props.startRow ?? 0, props.table.rows.length)));
const selectedColumn = ref(Math.max(0, Math.min(props.startColumn ?? 0, Math.max(0, props.table.headers.length - 1))));

const composing = ref(false);
let composingElement: HTMLElement | null = null;
let composingRowId: number | null = null;
let composingColumnId: number | null = null;

function resetComposition() {
  composingElement = null; composingRowId = null; composingColumnId = null;
  composing.value = false;
}

function syncComposing(): boolean {
  if (composing.value && (!composingElement?.isConnected || !root.value?.contains(composingElement))) resetComposition();
  return composing.value;
}

function handleCompositionStart(event: CompositionEvent) {
  const target = event.target instanceof HTMLElement ? event.target : null;
  composingElement = target;
  composingRowId = target?.dataset.tableRowId !== undefined ? Number(target.dataset.tableRowId) : null;
  composingColumnId = target?.dataset.tableColumnId !== undefined ? Number(target.dataset.tableColumnId) : null;
  composing.value = true;
}

const addRowDisabled = computed(() => exceedsCellLimit(draft.value.headers.length, draft.value.rows.length + 1));
const addColumnDisabled = computed(() => exceedsCellLimit(draft.value.headers.length + 1, draft.value.rows.length));
const allRows = computed(() => [
  { rowIndex: 0, rowId: 0, label: "表头", cells: draft.value.headers, ariaPrefix: "表头" },
  ...draft.value.rows.map((cells, i) => ({ rowIndex: i + 1, rowId: rowIds.value[i]!, label: String(i + 1), cells, ariaPrefix: `第 ${i + 1} 行` })),
]);

const focusSelectedCell = () =>
  grid.value?.querySelector<HTMLInputElement>(`input[data-table-row="${selectedRow.value}"][data-table-column="${selectedColumn.value}"]`)?.focus();

function updateCell(row: number, column: number, event: Event) {
  const val = (event.target as HTMLInputElement).value;
  if (row === 0) { draft.value.headers[column] = val; return; }
  const cells = draft.value.rows[row - 1];
  if (!cells) return;
  while (cells.length <= column) cells.push("");
  cells[column] = val;
}

function insertRowBelow() {
  if (addRowDisabled.value) return;
  const after = selectedRow.value;
  draft.value.rows.splice(after, 0, draft.value.headers.map(() => ""));
  draft.value.rowPrefixes.splice(after, 0, draft.value.rowPrefixes[Math.max(0, after - 1)] ?? draft.value.delimiterPrefix);
  rowIds.value.splice(after, 0, nextRowId++);
  selectedRow.value = after + 1;
  void nextTick(focusSelectedCell);
}

function deleteCurrentRow() {
  if (selectedRow.value === 0) return;
  const idx = selectedRow.value - 1;
  const [removedId] = rowIds.value.splice(idx, 1);
  draft.value.rows.splice(idx, 1);
  draft.value.rowPrefixes.splice(idx, 1);
  if (removedId !== undefined && composingRowId === removedId) resetComposition();
  selectedRow.value = Math.max(0, Math.min(idx, draft.value.rows.length));
  void nextTick(() => { syncComposing(); focusSelectedCell(); });
}

function insertColumnRight() {
  if (addColumnDisabled.value) return;
  const after = selectedColumn.value + 1;
  draft.value.headers.splice(after, 0, "");
  draft.value.alignments.splice(after, 0, null);
  columnIds.value.splice(after, 0, nextColumnId++);
  for (const row of draft.value.rows) { while (row.length < after) row.push(""); row.splice(after, 0, ""); }
  selectedColumn.value = after;
  void nextTick(focusSelectedCell);
}

function deleteCurrentColumn() {
  if (draft.value.headers.length === 1) return;
  const col = selectedColumn.value;
  const [removedId] = columnIds.value.splice(col, 1);
  draft.value.headers.splice(col, 1);
  draft.value.alignments.splice(col, 1);
  for (const row of draft.value.rows) row.splice(col, 1);
  if (removedId !== undefined && composingColumnId === removedId) resetComposition();
  selectedColumn.value = Math.min(col, draft.value.headers.length - 1);
  void nextTick(() => { syncComposing(); focusSelectedCell(); });
}

const tableActions = computed(() => [
  { label: "下方插入行", disabled: addRowDisabled.value, run: insertRowBelow },
  { label: "删除当前行", disabled: selectedRow.value === 0, run: deleteCurrentRow },
  { label: "右侧插入列", disabled: addColumnDisabled.value, run: insertColumnRight },
  { label: "删除当前列", disabled: draft.value.headers.length === 1, run: deleteCurrentColumn },
]);

const apply = () => { if (!syncComposing()) emit("apply", cloneMarkdownTable(draft.value)); };
const cancel = () => { if (!syncComposing()) emit("cancel"); };
const editSource = () => { if (!syncComposing()) emit("source"); };

function handleKeydown(event: KeyboardEvent) {
  if (!syncComposing() && !event.isComposing && event.keyCode !== 229 && (event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    apply();
  }
}

onBeforeUnmount(resetComposition);
</script>

<template>
  <AppDialog :open="true" title="编辑表格" :width="760" :composition-active="composing" @cancel="cancel">
    <div ref="root" data-nicole-table-dialog @compositionstart="handleCompositionStart" @compositionend="resetComposition" @keydown.stop="handleKeydown">
      <p class="mt-0 mb-3 text-[12px]">单元格支持 Markdown。Tab 切换单元格，⌘/Ctrl+Enter 应用，Esc 取消。</p>
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <button v-for="act in tableActions" :key="act.label" type="button" :class="ACT_BTN" :disabled="act.disabled" @click="act.run">{{ act.label }}</button>
        <select
          aria-label="当前列对齐" class="field-control focus-ring px-2 py-1 text-[12px]"
          :value="draft.alignments[selectedColumn] ?? ''"
          @change="draft.alignments[selectedColumn] = ((($event.target as HTMLSelectElement).value || null) as TableAlignment)"
        >
          <option v-for="opt in ALIGN_OPTIONS" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
        </select>
        <span v-if="addRowDisabled || addColumnDisabled" role="status" class="text-[12px] text-[var(--text-muted)]">表格已达到可视编辑上限，请删除行列或编辑源码后继续添加。</span>
      </div>
      <div ref="grid" class="scrollbar-thin max-h-[55vh] overflow-auto">
        <table class="w-full border-collapse text-[13px]">
          <tbody>
            <tr v-for="r in allRows" :key="r.rowId">
              <td class="min-w-8 border border-[var(--border-default)] px-2 py-1 text-[12px] text-[var(--text-muted)] select-none" :class="{ 'tabular-nums': r.rowIndex > 0 }">{{ r.label }}</td>
              <td v-for="(colId, col) in columnIds" :key="`${r.rowId}-${colId}`" class="min-w-8 border border-[var(--border-default)] p-1">
                <input
                  type="text" :value="r.cells[col] ?? ''" :aria-label="`${r.ariaPrefix}，第 ${col + 1} 列`"
                  :data-table-row="String(r.rowIndex)" :data-table-column="String(col)"
                  :data-table-row-id="String(r.rowId)" :data-table-column-id="String(colId)"
                  :data-autofocus="selectedRow === r.rowIndex && selectedColumn === col ? '' : undefined"
                  class="field-control focus-ring box-border w-full min-w-[120px] rounded-[var(--radius-sm)] px-2 py-1 text-[13px]"
                  @focus="selectedRow = r.rowIndex; selectedColumn = col" @input="updateCell(r.rowIndex, col, $event)"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <template #actions>
      <button type="button" :class="FOOTER_SEC_BTN" @keydown.stop="handleKeydown" @click="editSource">编辑源码</button>
      <button type="button" :class="FOOTER_SEC_BTN" @keydown.stop="handleKeydown" @click="cancel">取消</button>
      <button type="button" class="button-primary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px]" @keydown.stop="handleKeydown" @click="apply">应用修改</button>
    </template>
  </AppDialog>
</template>
