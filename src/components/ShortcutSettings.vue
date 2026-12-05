<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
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
  ESCAPE_HELP,
  SHORTCUT_SECTION_LABELS,
  shortcutSections,
  type ShortcutEntry,
} from "../commands/shortcuts";
import type { CommandDefinition } from "../commands/types";
import KeyHint from "./KeyHint.vue";

interface PendingConflict {
  readonly commandId: string;
  /** Null when the conflict came from resetting `commandId` to its default. */
  readonly chord: string | null;
  readonly owners: readonly CommandDefinition[];
}

const props = defineProps<{
  keybindings: Record<string, string>;
  platform: AppPlatform;
}>();

const emit = defineEmits<{
  update: [patch: Partial<WritingPreferences>];
  "recording-change": [recording: boolean];
}>();

const recordingId = ref<string | null>(null);
const keyError = ref<{ commandId: string; message: string } | null>(null);
const pendingConflict = ref<PendingConflict | null>(null);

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
  // macOS WKWebView does not move DOM focus to <button> on mouse click.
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

  // When a conflict banner is shown, allow Tab / Shift+Tab to move focus
  // between the recorder and the Cancel / Replace buttons, and let Enter /
  // Space activate those buttons natively.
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

function resetAllKeys() {
  stopRecording();
  emit("update", { keybindings: {} });
}
</script>

<template>
  <section
    class="mt-7"
    aria-labelledby="settings-shortcuts"
    data-settings-group="shortcuts"
  >
    <div class="flex items-center justify-between gap-4">
      <h2
        id="settings-shortcuts"
        class="m-0 text-[13px] font-semibold text-[var(--text-primary)]"
      >
        快捷键
      </h2>
      <button
        type="button"
        class="button-secondary focus-ring rounded-[var(--radius-control)] border px-3 py-1.5 text-[12px] disabled:cursor-default disabled:opacity-50"
        data-shortcut-reset-all
        :disabled="!hasCustomKeybindings"
        @click="resetAllKeys"
      >
        恢复全部默认快捷键
      </button>
    </div>
    <p
      class="mb-4 mt-2 text-[12px] leading-relaxed text-[var(--text-secondary)]"
    >
      点击快捷键即可直接按下组合键录制；按 Backspace 清空，按 Esc 取消。设置入口与标签页导航保留默认键位。
    </p>
    <div class="space-y-5">
      <div v-for="section in sections" :key="section.id">
        <h3 class="m-0 text-[12px] font-semibold text-[var(--text-muted)]">
          {{ section.label }}
        </h3>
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
                  class="focus-ring min-w-[120px] rounded-[var(--radius-control)] border px-2.5 py-1 text-center text-[12px] tabular-nums"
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
                  class="focus-ring w-10 rounded-[var(--radius-control)] px-1.5 py-1 text-center text-[12px] text-[var(--text-accent)] hover:bg-[var(--surface-subtle)]"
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
              <span class="flex items-center gap-2">
                <button
                  type="button"
                  class="button-secondary focus-ring rounded-[var(--radius-control)] border px-2 py-0.5 text-[12px]"
                  data-shortcut-conflict-cancel
                  @mousedown.prevent
                  @click="stopRecording"
                >
                  取消
                </button>
                <button
                  type="button"
                  class="button-primary focus-ring rounded-[var(--radius-control)] border px-2 py-0.5 text-[12px]"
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
  </section>
</template>
