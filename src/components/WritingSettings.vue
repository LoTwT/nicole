<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { AppPlatform } from "../app/platform";
import {
  compileReadingCSS,
  defaultWritingPreferences,
  type WritingPreferences,
} from "../app/writing-preferences";
import {
  commandRegistry,
  formatCommandShortcut,
  formatKeyBinding,
} from "../commands/registry";
import {
  BARE_MODIFIER_KEYS,
  canCustomizeCommand,
  findResetConflicts,
  inspectKeybinding,
  keyboardEventToKeybinding,
  validatedKeybindings,
} from "../commands/keybinding-settings";
import type { CommandDefinition } from "../commands/types";

interface PendingConflict {
  readonly commandId: string;
  /** Null when the conflict came from resetting `commandId` to its default. */
  readonly chord: string | null;
  readonly owners: readonly CommandDefinition[];
}

const props = defineProps<{
  value: WritingPreferences;
  platform: AppPlatform;
}>();
const emit = defineEmits<{
  update: [patch: Partial<WritingPreferences>];
  "recording-change": [recording: boolean];
}>();

const cssDraft = ref(props.value.customCss);
const cssError = ref<string | null>(
  compileReadingCSS(props.value.customCss).error,
);
const recordingId = ref<string | null>(null);
const keyError = ref<{ commandId: string; message: string } | null>(null);
const pendingConflict = ref<PendingConflict | null>(null);

const commands = computed(() =>
  commandRegistry.filter((command) => canCustomizeCommand(command.id)),
);

const effectiveKeybindings = computed(() =>
  validatedKeybindings(props.value.keybindings, commandRegistry, props.platform),
);

watch(
  () => props.value.customCss,
  (value) => {
    cssDraft.value = value;
    cssError.value = compileReadingCSS(value).error;
  },
);

function attachRecordingListeners() {
  window.addEventListener("keydown", handleWindowKeydown, true);
  window.addEventListener("pointerdown", handleWindowPointerDown, true);
}

function detachRecordingListeners() {
  window.removeEventListener("keydown", handleWindowKeydown, true);
  window.removeEventListener("pointerdown", handleWindowPointerDown, true);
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

function displayShortcutFor(command: CommandDefinition): string {
  const custom = effectiveKeybindings.value[command.id];
  if (custom !== undefined) {
    if (custom === "") return "未设置";
    return formatKeyBinding({ key: custom }, props.platform) ?? custom;
  }
  return formatCommandShortcut(command, props.platform) ?? "未设置";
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

function handleWindowKeydown(event: KeyboardEvent) {
  const id = recordingId.value;
  if (id === null) return;
  if (event.isComposing || event.keyCode === 229) return;

  const target = event.target;
  const onConflictAction =
    target instanceof HTMLElement &&
    target.closest("[data-shortcut-conflict]") !== null;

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
      !onConflictAction &&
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

function applyCSS() {
  const compiled = compileReadingCSS(cssDraft.value);
  cssError.value = compiled.error;
  if (!compiled.error) emit("update", { customCss: cssDraft.value });
}

const numericFields = [
  {
    key: "fontSize" as const,
    label: "正文字号（px）",
    min: 12,
    max: 36,
    step: 1,
  },
  {
    key: "lineHeight" as const,
    label: "正文行距",
    min: 1.2,
    max: 2.4,
    step: 0.1,
  },
  {
    key: "contentWidth" as const,
    label: "正文宽度（ch）",
    min: 40,
    max: 100,
    step: 1,
  },
];
</script>

<template>
  <div
    class="mt-5 space-y-4 text-[13px] text-[var(--text-primary)]"
    data-writing-settings
  >
    <h3 class="m-0 font-semibold">长文写作</h3>
    <label class="flex items-center gap-2"
      ><input
        type="checkbox"
        :checked="value.focusMode"
        @change="
          emit('update', {
            focusMode: ($event.target as HTMLInputElement).checked,
          })
        "
      />专注模式：突出当前段落</label
    >
    <label class="flex items-center gap-2"
      ><input
        type="checkbox"
        :checked="value.typewriterMode"
        @change="
          emit('update', {
            typewriterMode: ($event.target as HTMLInputElement).checked,
          })
        "
      />打字机模式：输入位置保持居中</label
    >
    <div>
      <label class="flex items-center gap-2"
        ><input
          type="checkbox"
          data-cjk-typography
          :checked="value.cjkTypography"
          @change="
            emit('update', {
              cjkTypography: ($event.target as HTMLInputElement).checked,
            })
          "
        />中文排版优化</label
      >
      <p class="mb-0 mt-1 pl-5 text-[12px] text-[var(--text-secondary)]">
        在只读对照预览和导出 HTML/PDF 中启用中英文视觉间距与上下文标点挤压，不改写 Markdown 源码
      </p>
    </div>
    <label
      v-for="field in numericFields"
      :key="field.key"
      class="flex items-center justify-between gap-3"
    >
      {{ field.label }}
      <input
        type="number"
        class="focus-ring w-24 rounded border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-1"
        :min="field.min"
        :max="field.max"
        :step="field.step"
        :value="value[field.key]"
        @change="
          emit('update', {
            [field.key]: Number(($event.target as HTMLInputElement).value),
          })
        "
      />
    </label>
    <button
      type="button"
      class="focus-ring rounded border border-[var(--border-default)] px-2 py-1"
      @click="emit('update', defaultWritingPreferences())"
    >
      恢复写作偏好默认值
    </button>
    <details class="rounded border border-[var(--border-default)] p-3">
      <summary class="cursor-pointer font-semibold">自定义快捷键</summary>
      <p class="text-[var(--text-secondary)]">
        点击快捷键即可直接按下组合键录制；按 Backspace 清空，按 Esc 取消。设置入口与标签页导航保留默认键位。
      </p>
      <div class="space-y-2">
        <div
          v-for="command in commands"
          :key="command.id"
          :data-shortcut-row="command.id"
          class="space-y-1"
        >
          <div class="flex items-center gap-2">
            <span class="min-w-0 flex-1">{{ command.label }}</span>
            <button
              type="button"
              :aria-label="`录制${command.label}快捷键`"
              :aria-pressed="recordingId === command.id"
              data-shortcut-recorder
              :data-shortcut-command="command.id"
              :data-shortcut-recording="
                recordingId === command.id ? 'true' : undefined
              "
              class="focus-ring min-w-[128px] rounded border px-2 py-1 text-center text-[12px]"
              :class="
                recordingId === command.id
                  ? 'border-[var(--text-accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                  : 'border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-primary)] hover:bg-[var(--surface-muted)]'
              "
              @click="startRecording(command.id, $event)"
            >
              {{
                recordingId === command.id
                  ? "按下快捷键"
                  : displayShortcutFor(command)
              }}
            </button>
            <button
              type="button"
              class="focus-ring text-[var(--text-secondary)]"
              :aria-label="`恢复${command.label}默认快捷键`"
              :data-shortcut-reset="command.id"
              @click="resetKey(command.id)"
            >
              重置
            </button>
          </div>
          <p
            v-if="keyError?.commandId === command.id"
            role="alert"
            class="m-0 text-[12px] text-[var(--status-danger-fg)]"
            data-shortcut-error
          >
            {{ keyError.message }}
          </p>
          <div
            v-if="pendingConflict?.commandId === command.id"
            role="alert"
            data-shortcut-conflict
            class="flex items-center justify-between gap-2 rounded border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)]"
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
      <button
        type="button"
        class="focus-ring mt-3 rounded border border-[var(--border-default)] px-2 py-1"
        @click="
          stopRecording();
          emit('update', { keybindings: {} });
        "
      >
        恢复全部默认快捷键
      </button>
    </details>
    <details class="rounded border border-[var(--border-default)] p-3">
      <summary class="cursor-pointer font-semibold">自定义阅读 CSS</summary>
      <p class="text-[var(--text-secondary)]">
        只作用于正文与对照阅读区，支持文字、颜色、边框和间距。不支持外部资源、at-rule、嵌套与布局属性。
      </p>
      <textarea
        v-model="cssDraft"
        aria-label="自定义阅读 CSS"
        spellcheck="false"
        rows="7"
        class="focus-ring w-full rounded border border-[var(--border-default)] bg-[var(--surface-subtle)] p-2 font-mono"
        placeholder=".cm-content { color: #544b48; }"
      />
      <p v-if="cssError" role="alert" class="text-[var(--status-danger-fg)]">
        {{ cssError }}
      </p>
      <div class="mt-2 flex gap-3">
        <button
          type="button"
          class="focus-ring rounded border border-[var(--border-default)] px-2 py-1"
          @click="applyCSS"
        >
          应用 CSS
        </button>
        <button
          type="button"
          class="focus-ring rounded border border-[var(--border-default)] px-2 py-1"
          @click="
            cssDraft = '';
            cssError = null;
            emit('update', { customCss: '' });
          "
        >
          清除 CSS
        </button>
      </div>
    </details>
  </div>
</template>
