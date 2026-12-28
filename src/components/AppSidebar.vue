<script lang="ts">
import { defineAsyncComponent } from "vue";

const WorkspaceSearch = defineAsyncComponent(
  () => import("./WorkspaceSearch.vue"),
);
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";

import { buildContextMenu } from "../app/context-menu";
import type { TreeNode } from "../app/file-tree";
import type { AppPlatform } from "../app/platform";
import type { SearchOpenTarget } from "../app/workspace-search";
import { commandShortcut } from "../commands/registry";
import { copyText } from "../services/clipboard";
import { popupNativeMenu } from "../services/backend";
import type { WorkspaceFileEvent } from "../services/watch";
import AppIcon from "./AppIcon.vue";
import FileTree from "./FileTree.vue";
import ThemeToggle from "./ThemeToggle.vue";

export type SidebarMode = "pinned" | "overlay";

const props = withDefaults(
  defineProps<{
    width: number;
    mode: SidebarMode;
    entering?: boolean;
    leaving?: boolean;
    platform: AppPlatform;
    rootName: string;
    rootPath: string;
    generation: number;
    selectedPath: string | null;
    initialExpanded: readonly string[];
    isDark: boolean;
    settingsActive?: boolean;
    searchActive?: boolean;
    searchAutoFocus?: boolean;
    showAllFiles: boolean;
    hideMarkdownExtension: boolean;
    renameWithReferences?: (path: string, name: string, isDir: boolean) => Promise<string>;
  }>(),
  { searchAutoFocus: true },
);

const emit = defineEmits<{
  "hide-sidebar": [];
  "motion-done": [];
  "open-folder": [];
  "toggle-theme": [];
  "search-all": [];
  "close-search": [];
  "open-search-result": [target: SearchOpenTarget];
  "width-change": [width: number];
  "width-commit": [width: number];
  "reset-width": [];
  "open-entry": [entry: TreeNode];
  "entry-created": [path: string, isDir: boolean];
  "entry-renaming": [oldPath: string, newPath: string, isDir: boolean];
  "entry-rename-failed": [oldPath: string];
  "entry-renamed": [oldPath: string, newPath: string, isDir: boolean];
  "trash-request": [entry: TreeNode];
  "expanded-change": [folders: string[]];
  "run-command": [id: string];
  status: [message: string];
}>();

const asideEl = ref<HTMLElement | null>(null);
const tree = ref<InstanceType<typeof FileTree> | null>(null);
const searchPanel = ref<InstanceType<typeof WorkspaceSearch> | null>(null);
const searchButton = ref<HTMLButtonElement | null>(null);
const newFileButton = ref<HTMLButtonElement | null>(null);
const newFolderButton = ref<HTMLButtonElement | null>(null);
const moreButton = ref<HTMLButtonElement | null>(null);
const resizing = ref(false);
let dragStartX = 0;
let dragStartWidth = 0;
let lastWidth = props.width;

const asideStyle = computed(() => ({
  width: `${props.width}px`,
}));

watch(
  () => props.leaving,
  (isLeaving) => {
    if (
      isLeaving &&
      asideEl.value?.contains(document.activeElement) &&
      document.activeElement instanceof HTMLElement
    ) {
      document.activeElement.blur();
    }
  },
  { flush: "post" },
);

const sidebarShortcut = computed(() =>
  commandShortcut("nav.toggle-sidebar", props.platform),
);
const newFileHint = computed(
  () => `新建文件 ${commandShortcut("app.new-file", props.platform)}`,
);
const newFolderHint = computed(
  () => `新建文件夹 ${commandShortcut("file-tree.new-folder", props.platform)}`,
);
const collapseHint = "全部折叠";
const moreHint = "更多";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function startRootCreate(
  kind: "create-file" | "create-folder",
  returnFocus: HTMLElement | null,
) {
  void tree.value?.startCreate(kind, ".", returnFocus);
}

async function collapseAll() {
  await tree.value?.collapseAll();
}

async function openMoreMenu() {
  const rect = moreButton.value?.getBoundingClientRect();
  if (!rect) {
    return;
  }
  let choice = "";
  try {
    choice = await popupNativeMenu({
      x: Math.round(rect.left),
      y: Math.round(rect.bottom),
      items: buildContextMenu({
        target: "workspace-tools",
        platform: props.platform,
        isMarkdown: false,
        inWorkspace: true,
      }),
    });
  } catch (error) {
    emit("status", `菜单打开失败：${errorText(error)}`);
    return;
  }
  if (choice === "copy-workspace-path") {
    if (!(await copyText(props.rootPath))) {
      emit("status", "复制失败");
    }
    return;
  }
  if (choice !== "") {
    emit("run-command", choice);
  }
}

function startResize(event: PointerEvent) {
  if (event.button !== 0) {
    return;
  }
  event.preventDefault();
  resizing.value = true;
  document.documentElement.setAttribute("data-sidebar-resizing", "");
  dragStartX = event.clientX;
  dragStartWidth = props.width;
  lastWidth = props.width;
  window.addEventListener("pointermove", moveResize);
  window.addEventListener("pointerup", endResize, { once: true });
  window.addEventListener("pointercancel", endResize, { once: true });
}

function moveResize(event: PointerEvent) {
  if (!resizing.value) {
    return;
  }
  const width = Math.min(
    400,
    Math.max(200, dragStartWidth + event.clientX - dragStartX),
  );
  lastWidth = width;
  emit("width-change", width);
}

function endResize() {
  if (!resizing.value) {
    return;
  }
  resizing.value = false;
  document.documentElement.removeAttribute("data-sidebar-resizing");
  window.removeEventListener("pointermove", moveResize);
  window.removeEventListener("pointerup", endResize);
  window.removeEventListener("pointercancel", endResize);
  emit("width-commit", lastWidth);
}

function resetWidth() {
  emit("reset-width");
}

function resizeWithKeyboard(event: KeyboardEvent) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
    return;
  }
  event.preventDefault();
  const delta = event.key === "ArrowLeft" ? -10 : 10;
  const width = Math.min(400, Math.max(200, props.width + delta));
  emit("width-change", width);
  emit("width-commit", width);
}

onBeforeUnmount(() => {
  document.documentElement.removeAttribute("data-sidebar-resizing");
  window.removeEventListener("pointermove", moveResize);
  window.removeEventListener("pointerup", endResize);
  window.removeEventListener("pointercancel", endResize);
});

defineExpose({
  refreshFolder(path: string) {
    return tree.value?.refreshFolder(path);
  },
  refreshFromEvents(events: readonly WorkspaceFileEvent[]) {
    return tree.value?.refreshFromEvents(events);
  },
  reveal(path: string) {
    return tree.value?.reveal(path);
  },
  removePath(path: string) {
    return tree.value?.removePath(path);
  },
  startCreate(
    kind: "create-file" | "create-folder",
    dir: string,
    returnFocus: HTMLElement | null = null,
  ) {
    return tree.value?.startCreate(kind, dir, returnFocus);
  },
  collapseAll() {
    return tree.value?.collapseAll();
  },
  focusSearchInput() {
    searchPanel.value?.focusInput();
  },
  focusSearchButton() {
    searchButton.value?.focus();
  },
});
</script>

<template>
  <aside
    ref="asideEl"
    class="sidebar flex min-h-0 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--nicole-sidebar-bg)]"
    :class="{
      'sidebar--overlay': mode === 'overlay',
      'pointer-events-none': leaving,
      'motion-enter-drawer': mode === 'overlay' && entering,
      'motion-leave-drawer': mode === 'overlay' && leaving,
    }"
    :inert="leaving"
    :aria-hidden="leaving ? 'true' : undefined"
    :data-entering="entering ? '' : undefined"
    :data-leaving="leaving ? '' : undefined"
    :style="asideStyle"
    aria-label="侧栏"
    @animationend.self="emit('motion-done')"
  >
    <div
      class="app-drag sidebar-top flex h-10 shrink-0 items-center justify-end pr-2"
    >
      <button
        type="button"
        :data-sidebar-hide="leaving ? undefined : ''"
        class="app-no-drag icon-button focus-ring size-7 rounded-[var(--radius-control)]"
        :class="{ 'motion-enter-sidebar-content': mode === 'pinned' && entering }"
        :aria-label="`隐藏侧栏 ${sidebarShortcut}`"
        :title="`隐藏侧栏 ${sidebarShortcut}`"
        @mousedown.prevent
        @click="emit('hide-sidebar')"
      >
        <AppIcon name="sidebar" />
      </button>
    </div>

    <div
      class="flex min-h-0 flex-1 flex-col"
      :class="{ 'motion-enter-sidebar-content': mode === 'pinned' && entering }"
      @animationend.self="mode === 'pinned' && entering && emit('motion-done')"
    >
      <button
        ref="searchButton"
        type="button"
        class="focus-ring mx-2 mb-2 flex shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] bg-[var(--surface-subtle)] px-2 py-1.5 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
        :class="{ 'bg-[var(--nicole-selected-row)] text-[var(--text-primary)]': searchActive }"
        :title="`搜索工作区 ${commandShortcut('nav.search', platform)}`"
        :aria-label="`搜索工作区 ${commandShortcut('nav.search', platform)}`"
        @click="emit('search-all')"
      >
        <AppIcon name="search" :size="13" />
        <span class="flex-1 text-left">搜索工作区</span>
      </button>

      <template v-if="!searchActive">
        <div
          class="flex h-[26px] shrink-0 items-center gap-0.5 px-2"
          role="group"
          aria-label="工作区操作"
        >
          <span
            class="min-w-0 flex-1 truncate text-[11px] font-semibold text-[var(--text-muted)]"
            :title="rootName"
          >
            {{ rootName }}
          </span>
          <button
            ref="newFileButton"
            type="button"
            class="icon-button focus-ring size-[22px] shrink-0 [--icon-button-hover-bg:var(--surface-muted)]"
            :aria-label="newFileHint"
            :title="newFileHint"
            @click="startRootCreate('create-file', newFileButton)"
          >
            <AppIcon name="file-plus" :size="14" />
          </button>
          <button
            ref="newFolderButton"
            type="button"
            class="icon-button focus-ring size-[22px] shrink-0 [--icon-button-hover-bg:var(--surface-muted)]"
            :aria-label="newFolderHint"
            :title="newFolderHint"
            @click="startRootCreate('create-folder', newFolderButton)"
          >
            <AppIcon name="folder-plus" :size="14" />
          </button>
          <button
            type="button"
            class="icon-button focus-ring size-[22px] shrink-0 [--icon-button-hover-bg:var(--surface-muted)]"
            :aria-label="collapseHint"
            :title="collapseHint"
            @click="collapseAll"
          >
            <AppIcon name="chevrons-down-up" :size="14" />
          </button>
          <button
            ref="moreButton"
            type="button"
            class="icon-button focus-ring size-[22px] shrink-0 [--icon-button-hover-bg:var(--surface-muted)]"
            :aria-label="moreHint"
            :title="moreHint"
            aria-haspopup="menu"
            @click="openMoreMenu"
          >
            <AppIcon name="more" :size="14" />
          </button>
        </div>

        <FileTree
          :rename-with-references="props.renameWithReferences"
          ref="tree"
          :root-path="rootPath"
          :generation="generation"
          :selected-path="selectedPath"
          :platform="platform"
          :initial-expanded="initialExpanded"
          :show-all-files="showAllFiles"
          :hide-markdown-extension="hideMarkdownExtension"
          @open-entry="emit('open-entry', $event)"
          @entry-created="(path, isDir) => emit('entry-created', path, isDir)"
          @entry-renaming="
            (oldPath, newPath, isDir) =>
              emit('entry-renaming', oldPath, newPath, isDir)
          "
          @entry-rename-failed="(oldPath) => emit('entry-rename-failed', oldPath)"
          @entry-renamed="
            (oldPath, newPath, isDir) =>
              emit('entry-renamed', oldPath, newPath, isDir)
          "
          @trash-request="emit('trash-request', $event)"
          @expanded-change="emit('expanded-change', $event)"
          @run-command="emit('run-command', $event)"
          @status="emit('status', $event)"
        />
      </template>

      <WorkspaceSearch
        v-else
        ref="searchPanel"
        :generation="generation"
        :auto-focus="searchAutoFocus"
        @close="emit('close-search')"
        @open-result="emit('open-search-result', $event)"
      />
    </div>

    <div
      class="flex h-[26px] shrink-0 items-center justify-between border-t border-[var(--border-subtle)] px-2 py-0"
    >
      <div class="flex items-center gap-1">
        <template v-if="!leaving">
          <button
            type="button"
            data-settings-button="sidebar"
            class="icon-button focus-ring size-6"
            :class="
              settingsActive
                ? 'bg-[var(--surface-subtle)] text-[var(--text-primary)]'
                : ''
            "
            :aria-label="`设置 ${commandShortcut('app.settings', platform)}`"
            :aria-current="settingsActive ? 'page' : undefined"
            :title="`设置 ${commandShortcut('app.settings', platform)}`"
            @click="emit('run-command', 'app.settings')"
          >
            <AppIcon name="gear" :size="14" />
          </button>
          <ThemeToggle
            data-theme-toggle="sidebar"
            :is-dark="isDark"
            @toggle="emit('toggle-theme')"
          />
        </template>
      </div>
      <button
        type="button"
        class="icon-button focus-ring size-6"
        :class="{ 'motion-enter-sidebar-content': mode === 'pinned' && entering }"
        :aria-label="`切换文件夹 ${commandShortcut('app.open-folder', platform)}`"
        :title="`切换文件夹 ${commandShortcut('app.open-folder', platform)}`"
        @click="emit('open-folder')"
      >
        <AppIcon name="folder-open" :size="14" />
      </button>
    </div>

    <div
      class="sidebar-resizer"
      role="separator"
      aria-orientation="vertical"
      :aria-valuenow="width"
      aria-valuemin="200"
      aria-valuemax="400"
      aria-label="调整侧栏宽度"
      :data-resizing="resizing ? 'true' : undefined"
      tabindex="0"
      @pointerdown="startResize"
      @dblclick="resetWidth"
      @keydown="resizeWithKeyboard"
    ></div>
  </aside>
</template>
