<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import type { AppPlatform } from "../app/platform";
import type { WritingPreferences } from "../app/writing-preferences";
import {
  BARE_MODIFIER_KEYS,
  canCustomizeCommand,
  findResetConflicts,
  inspectKeybinding,
  keyboardEventToKeybinding,
  validatedKeybindings,
} from "../commands/keybinding-settings";
import {
  commandRegistry,
  formatKeyBinding,
} from "../commands/registry";
import {
  loadPinyinMatcher,
  normalizeSearchText,
  textMatchRank,
  type PinyinMatcher,
} from "../commands/search";
import {
  ESCAPE_HELP,
  SHORTCUT_SECTION_LABELS,
  shortcutSections,
  type ShortcutEntry,
} from "../commands/shortcuts";
import type { CommandDefinition } from "../commands/types";
import AppIcon from "./AppIcon.vue";
import KeyHint from "./KeyHint.vue";

interface PendingConflict {
  readonly commandId: string;
  readonly chord: string | null;
  readonly owners: readonly CommandDefinition[];
}

const props = withDefaults(
  defineProps<{
    keybindings: Record<string, string>;
    platform: AppPlatform;
    active?: boolean;
  }>(),
  { active: true },
);

const emit = defineEmits<{
  update: [patch: Partial<WritingPreferences>];
  "recording-change": [recording: boolean];
}>();

const recordingId = ref<string | null>(null);
const keyError = ref<{ commandId: string; message: string } | null>(null);
const pendingConflict = ref<PendingConflict | null>(null);
const searchQuery = ref("");
const searchInput = ref<HTMLInputElement | null>(null);
const pinyinMatcher = shallowRef<PinyinMatcher | null>(null);
let pinyinRequested = false;

const commandById = new Map(
  commandRegistry.map((command) => [command.id, command]),
);

const effectiveKeybindings = computed(() =>
  validatedKeybindings(props.keybindings, commandRegistry, props.platform),
);

const hasCustomKeybindings = computed(
  () => Object.keys(effectiveKeybindings.value).length > 0,
);

const sections = computed(() => {
  const list = shortcutSections(commandRegistry, props.platform, {
    includeUnbound: true,
  });
  const escapeEntry = {
    id: "general.escape",
    label: ESCAPE_HELP.label,
    keys: [ESCAPE_HELP.displayKey],
  };
  const editIndex = list.findIndex((section) => section.id === "edit");
  if (editIndex >= 0) {
    const edit = list[editIndex]!;
    return [
      ...list.slice(0, editIndex),
      { ...edit, entries: [...edit.entries, escapeEntry] },
      ...list.slice(editIndex + 1),
    ];
  }
  return [
    {
      id: "edit" as const,
      label: SHORTCUT_SECTION_LABELS.edit,
      entries: [escapeEntry],
    },
    ...list,
  ];
});

function attachRecordingListeners() {
  window.addEventListener("keydown", handleWindowKeydown, true);
  window.addEventListener("pointerdown", handleWindowPointerDown, true);
  window.addEventListener("focusin", handleWindowFocusIn, true);
}

function detachRecordingListeners() {
  window.removeEventListener("keydown", handleWindowKeydown, true);
  window.removeEventListener("pointerdown", handleWindowPointerDown, true);
  window.removeEventListener("focusin", handleWindowFocusIn, true);
}

watch(recordingId, (next, prev) => {
  const active = next !== null;
  const wasActive = prev !== null;
  if (active && !wasActive) {
    attachRecordingListeners();
    emit("recording-change", true);
  } else if (!active && wasActive) {
    detachRecordingListeners();
    emit("recording-change", false);
  }
});

onBeforeUnmount(() => {
  if (recordingId.value !== null) {
    detachRecordingListeners();
    emit("recording-change", false);
  }
});

function isCustomizableEntry(id: string): boolean {
  return commandById.has(id) && canCustomizeCommand(id);
}

function isCustomized(id: string): boolean {
  return effectiveKeybindings.value[id] !== undefined;
}

function displayShortcutFor(entry: ShortcutEntry): string {
  const custom = effectiveKeybindings.value[entry.id];
  if (custom !== undefined) {
    if (custom === "") return "未设置";
    return formatKeyBinding({ key: custom }, props.platform) ?? custom;
  }
  return entry.keys.length > 0 ? entry.keys.join(" / ") : "未设置";
}

function ownerNames(owners: readonly CommandDefinition[]): string {
  return owners.map((owner) => `“${owner.label}”`).join("、");
}

function startRecording(id: string, event?: MouseEvent) {
  if (event?.currentTarget instanceof HTMLElement) {
    event.currentTarget.focus();
  }
  recordingId.value = id;
  keyError.value = null;
  pendingConflict.value = null;
}

function stopRecording() {
  recordingId.value = null;
  keyError.value = null;
  pendingConflict.value = null;
}

function commitKey(
  id: string,
  chord: string | null,
  replaceOwnerIds: readonly string[] = [],
) {
  const values = { ...effectiveKeybindings.value };
  if (chord === null) {
    delete values[id];
  } else {
    values[id] = chord;
  }
  for (const ownerId of replaceOwnerIds) {
    values[ownerId] = "";
  }
  stopRecording();
  emit("update", { keybindings: values });
}

function confirmReplaceConflict() {
  const conflict = pendingConflict.value;
  if (!conflict) return;
  commitKey(
    conflict.commandId,
    conflict.chord,
    conflict.owners.map((owner) => owner.id),
  );
}

function handleWindowPointerDown(event: PointerEvent) {
  const activeId = recordingId.value;
  if (activeId === null) return;
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    target.closest(`[data-shortcut-row="${activeId}"]`) !== null
  ) {
    return;
  }
  stopRecording();
}

function handleWindowFocusIn(event: FocusEvent) {
  const activeId = recordingId.value;
  if (activeId === null) return;
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    target.closest(`[data-shortcut-row="${activeId}"]`) !== null
  ) {
    return;
  }
  stopRecording();
}

function handleWindowKeydown(event: KeyboardEvent) {
  const id = recordingId.value;
  if (id === null) return;
  if (event.isComposing || event.keyCode === 229) return;

  const target = event.target;
  const onConflictAction =
    target instanceof HTMLElement &&
    target.closest("[data-shortcut-conflict]") !== null;
  const onRecorderButton =
    target instanceof HTMLElement &&
    target.closest(`[data-shortcut-command="${id}"]`) !== null;

  if (event.key === "Escape") {
    event.preventDefault();
    event.stopImmediatePropagation();
    stopRecording();
    return;
  }

  if (pendingConflict.value?.commandId === id) {
    if (
      event.key === "Tab" &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      return;
    }
    if (
      onConflictAction &&
      (event.key === "Enter" || event.key === " ") &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      return;
    }
    if (
      onRecorderButton &&
      event.key === "Enter" &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
      confirmReplaceConflict();
      return;
    }
  }

  if (
    event.key === "Tab" &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey
  ) {
    stopRecording();
    return;
  }

  if (
    (event.key === "Backspace" || event.key === "Delete") &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey
  ) {
    event.preventDefault();
    event.stopImmediatePropagation();
    commitKey(id, "");
    return;
  }

  event.preventDefault();
  event.stopImmediatePropagation();

  if (BARE_MODIFIER_KEYS.has(event.key)) {
    return;
  }

  const chord = keyboardEventToKeybinding(event, props.platform);
  if (chord === null) {
    pendingConflict.value = null;
    keyError.value = {
      commandId: id,
      message: "请按下带修饰键的组合键，按 Backspace 清空，按 Esc 取消",
    };
    return;
  }

  const inspection = inspectKeybinding(
    id,
    chord,
    effectiveKeybindings.value,
    commandRegistry,
    props.platform,
  );
  if (inspection.kind === "ok") {
    commitKey(id, chord);
    return;
  }
  if (inspection.kind === "conflict") {
    if (inspection.replaceable) {
      keyError.value = null;
      pendingConflict.value = {
        commandId: id,
        chord,
        owners: inspection.owners,
      };
    } else {
      pendingConflict.value = null;
      keyError.value = {
        commandId: id,
        message: `与保留命令${ownerNames(inspection.owners)}冲突`,
      };
    }
    return;
  }
  pendingConflict.value = null;
  keyError.value = { commandId: id, message: inspection.message };
}

function resetKey(id: string) {
  const conflicts = findResetConflicts(
    id,
    effectiveKeybindings.value,
    commandRegistry,
    props.platform,
  );
  if (conflicts.length > 0) {
    recordingId.value = id;
    keyError.value = null;
    pendingConflict.value = {
      commandId: id,
      chord: null,
      owners: conflicts,
    };
    return;
  }
  const values = { ...effectiveKeybindings.value };
  delete values[id];
  if (recordingId.value === id) stopRecording();
  else if (keyError.value?.commandId === id) keyError.value = null;
  emit("update", { keybindings: values });
}

const SHORTCUT_MODIFIER_ORDER = ["⌃", "⌥", "⇧", "⌘"] as const;

function canonicalizeShortcutText(raw: string): string {
  const normalized = normalizeSearchText(
    raw
      .replaceAll(/\b(?:command|cmd)\b/gi, "⌘")
      .replaceAll(/\b(?:control|ctrl)\b/gi, "⌃")
      .replaceAll(/\b(?:option|opt|alt)\b/gi, "⌥")
      .replaceAll(/\bshift\b/gi, "⇧")
      .replaceAll("+", " "),
  );
  let modifiers = "";
  let rest = normalized;
  for (const symbol of SHORTCUT_MODIFIER_ORDER) {
    if (rest.includes(symbol)) {
      modifiers += symbol;
      rest = rest.replaceAll(symbol, "");
    }
  }
  return `${modifiers}${rest}`;
}

const filteredSections = computed(() => {
  const rawNormalized = normalizeSearchText(searchQuery.value);
  if (!rawNormalized) {
    return sections.value;
  }
  const shortcutQuery = canonicalizeShortcutText(searchQuery.value);
  const matcher = pinyinMatcher.value;
  return sections.value
    .map((section) => {
      const sectionMatches =
        textMatchRank(section.label, rawNormalized, matcher) !== null;
      const entries = sectionMatches
        ? section.entries
        : section.entries.filter((entry) => {
            if (textMatchRank(entry.label, rawNormalized, matcher) !== null) {
              return true;
            }
            const effectiveKeyList = isCustomizableEntry(entry.id)
              ? [displayShortcutFor(entry)]
              : entry.keys;
            return effectiveKeyList.some(
              (key) =>
                (shortcutQuery !== "" &&
                  textMatchRank(
                    canonicalizeShortcutText(key),
                    shortcutQuery,
                    null,
                  ) !== null) ||
                textMatchRank(key, rawNormalized, null) !== null,
            );
          });
      return { ...section, entries };
    })
    .filter((section) => section.entries.length > 0);
});

const filteredMatchCount = computed(() =>
  filteredSections.value.reduce(
    (sum, section) => sum + section.entries.length,
    0,
  ),
);

watch(searchQuery, (value) => {
  if (!pinyinRequested && /[a-z]/i.test(value)) {
    pinyinRequested = true;
    void loadPinyinMatcher()
      .then((matcher) => {
        pinyinMatcher.value = matcher;
      })
      .catch(() => {
        pinyinRequested = false;
      });
  }
});

watch(
  () => props.active,
  (active) => {
    if (!active && recordingId.value !== null) {
      stopRecording();
    }
  },
);

watch(filteredSections, (next) => {
  if (recordingId.value === null) return;
  const stillVisible = next.some((section) =>
    section.entries.some((entry) => entry.id === recordingId.value),
  );
  if (!stillVisible) {
    stopRecording();
  }
});

function handleSearchKeydown(event: KeyboardEvent) {
  if (
    event.key === "Escape" &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    searchQuery.value !== "" &&
    recordingId.value === null
  ) {
    event.preventDefault();
    event.stopPropagation();
    searchQuery.value = "";
  }
}

function clearSearch() {
  searchQuery.value = "";
  searchInput.value?.focus();
}

function resetAllKeys() {
  stopRecording();
  emit("update", { keybindings: {} });
}
</script>

<template>
  <div data-shortcut-settings>
    <div class="mb-4 flex flex-wrap items-center gap-3">
      <div class="relative min-w-[180px] flex-1">
        <AppIcon
          name="search"
          :size="14"
          class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
        />
        <input
          ref="searchInput"
          v-model="searchQuery"
          type="text"
          autocomplete="off"
          spellcheck="false"
          data-shortcut-search
          aria-label="搜索快捷键"
          placeholder="搜索命令或快捷键"
          class="focus-ring w-full rounded-[var(--radius-control)] border border-[var(--border-default)] bg-[var(--surface-subtle)] py-1.5 pl-8 pr-7 text-[13px] text-[var(--text-primary)]"
          @keydown="handleSearchKeydown"
        />
        <button
          v-if="searchQuery"
          type="button"
          data-shortcut-search-clear
          aria-label="清空快捷键搜索"
          class="focus-ring absolute right-1.5 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
          @click="clearSearch"
        >
          <AppIcon name="close" :size="12" />
        </button>
      </div>
      <button
        type="button"
        class="button-secondary focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px] disabled:cursor-default disabled:opacity-50"
        data-shortcut-reset-all
        :disabled="!hasCustomKeybindings"
        @click="resetAllKeys"
      >
        恢复全部默认快捷键
      </button>
    </div>

    <p
      v-if="searchQuery.trim()"
      role="status"
      aria-live="polite"
      data-shortcut-search-status
      class="mb-3 mt-0 text-[12px] tabular-nums text-[var(--text-muted)]"
    >
      {{
        filteredMatchCount === 0
          ? "未找到匹配的快捷键命令"
          : `找到 ${filteredMatchCount} 项快捷键`
      }}
    </p>

    <div class="space-y-5">
      <div v-for="section in filteredSections" :key="section.id">
        <h2 class="m-0 text-[13px] font-semibold text-[var(--text-muted)]">
          {{ section.label }}
        </h2>
        <div class="mt-2 space-y-1.5">
          <div
            v-for="entry in section.entries"
            :key="entry.id"
            :data-shortcut-id="entry.id"
            :data-shortcut-row="entry.id"
            class="space-y-1"
          >
            <div class="flex min-h-[30px] items-center justify-between gap-4 text-[13px]">
              <span class="min-w-0 flex-1 text-[var(--text-primary)]">
                {{ entry.label }}
              </span>
              <div
                v-if="isCustomizableEntry(entry.id)"
                class="flex shrink-0 items-center gap-2"
              >
                <button
                  type="button"
                  :aria-label="`录制${entry.label}快捷键`"
                  :aria-pressed="recordingId === entry.id"
                  data-shortcut-recorder
                  :data-shortcut-command="entry.id"
                  :data-shortcut-recording="
                    recordingId === entry.id ? 'true' : undefined
                  "
                  class="focus-ring min-w-[120px] shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-2.5 py-1 text-center text-[12px] tabular-nums"
                  :class="
                    recordingId === entry.id
                      ? 'border-[var(--text-accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                      : displayShortcutFor(entry) === '未设置'
                        ? 'border-dashed border-[var(--border-strong)] bg-[var(--surface-canvas)] text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]'
                        : 'button-secondary'
                  "
                  @click="startRecording(entry.id, $event)"
                >
                  {{
                    recordingId === entry.id
                      ? "按下快捷键"
                      : displayShortcutFor(entry)
                  }}
                </button>
                <button
                  v-if="isCustomized(entry.id)"
                  type="button"
                  class="focus-ring w-10 shrink-0 whitespace-nowrap rounded-[var(--radius-control)] px-1.5 py-1 text-center text-[12px] text-[var(--text-accent)] hover:bg-[var(--surface-subtle)]"
                  :aria-label="`恢复${entry.label}默认快捷键`"
                  :data-shortcut-reset="entry.id"
                  @click="resetKey(entry.id)"
                >
                  重置
                </button>
                <span v-else class="w-10 shrink-0" aria-hidden="true" />
              </div>
              <div
                v-else
                class="flex shrink-0 items-center gap-2"
              >
                <span
                  class="flex min-w-[120px] flex-wrap justify-end gap-x-3 px-2.5"
                >
                  <KeyHint
                    v-for="key in entry.keys"
                    :key="key"
                    :shortcut="key"
                  />
                </span>
                <span class="w-10 shrink-0" aria-hidden="true" />
              </div>
            </div>
            <p
              v-if="keyError?.commandId === entry.id"
              role="alert"
              class="m-0 text-[12px] text-[var(--status-danger-fg)]"
              data-shortcut-error
            >
              {{ keyError.message }}
            </p>
            <div
              v-if="pendingConflict?.commandId === entry.id"
              role="alert"
              data-shortcut-conflict
              class="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)]"
            >
              <span>
                <template v-if="pendingConflict.chord !== null">
                  {{
                    formatKeyBinding({ key: pendingConflict.chord }, platform) ??
                    pendingConflict.chord
                  }}
                  已分配给{{ ownerNames(pendingConflict.owners) }}
                </template>
                <template v-else>
                  恢复默认键位将与{{ ownerNames(pendingConflict.owners) }}冲突
                </template>
              </span>
              <span class="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  class="button-secondary focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-2 py-0.5 text-[12px]"
                  data-shortcut-conflict-cancel
                  @mousedown.prevent
                  @click="stopRecording"
                >
                  取消
                </button>
                <button
                  type="button"
                  class="button-primary focus-ring shrink-0 whitespace-nowrap rounded-[var(--radius-control)] border px-2 py-0.5 text-[12px]"
                  data-shortcut-conflict-replace
                  @mousedown.prevent
                  @click="confirmReplaceConflict"
                >
                  替换
                </button>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
