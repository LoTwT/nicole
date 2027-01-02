<script lang="ts">
import { defineAsyncComponent } from "vue";
const WorkspaceSearch = defineAsyncComponent(() => import("./WorkspaceSearch.vue"));
export const DEFAULT_SIDEBAR_WIDTH = 240;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 400;
export const clampSidebarWidth = (w: number) => Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, w));
</script>

<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { buildContextMenu } from "../app/context-menu";
import { errorText } from "../app/format";
import type { TreeNode, TreeSelection } from "../app/file-tree";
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
const TOOL_BTN = "icon-button focus-ring size-[22px] shrink-0 [--icon-button-hover-bg:var(--surface-muted)]";

const props = withDefaults(defineProps<{
  width: number; mode: SidebarMode; entering?: boolean; leaving?: boolean;
  platform: AppPlatform; rootName: string; rootPath: string; generation: number;
  selectedPath: string | null; selectedIsDir?: boolean; initialExpanded: readonly string[]; isDark: boolean;
  settingsActive?: boolean; searchActive?: boolean; searchAutoFocus?: boolean;
  showAllFiles: boolean; hideMarkdownExtension: boolean;
  renameWithReferences?: (path: string, name: string, isDir: boolean) => Promise<string>;
}>(), { searchAutoFocus: true });

const emit = defineEmits<{
  "hide-sidebar": []; "motion-done": []; "open-folder": []; "toggle-theme": [];
  "search-all": []; "close-search": []; "open-search-result": [target: SearchOpenTarget];
  "width-change": [width: number]; "width-commit": [width: number]; "reset-width": [];
  "select-entry": [selection: TreeSelection | null];
  "open-entry": [entry: TreeNode]; "entry-created": [path: string, isDir: boolean];
  "entry-renaming": [oldPath: string, newPath: string, isDir: boolean];
  "entry-rename-failed": [oldPath: string]; "entry-renamed": [oldPath: string, newPath: string, isDir: boolean];
  "trash-request": [entry: TreeNode]; "expanded-change": [folders: string[]];
  "run-command": [id: string]; status: [message: string];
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

const hint = (label: string, cmd: string) => `${label} ${commandShortcut(cmd, props.platform)}`;

watch(() => props.leaving, (isLeaving) => {
  if (isLeaving && asideEl.value?.contains(document.activeElement) && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
}, { flush: "post" });

async function openMoreMenu() {
  const rect = moreButton.value?.getBoundingClientRect();
  if (!rect) return;
  let choice = "";
  try {
    choice = await popupNativeMenu({
      x: Math.round(rect.left), y: Math.round(rect.bottom),
      items: buildContextMenu({ target: "workspace-tools", platform: props.platform, isMarkdown: false, inWorkspace: true }),
    });
  } catch (error) {
    return emit("status", `菜单打开失败：${errorText(error)}`);
  }
  if (choice === "copy-workspace-path") {
    if (!(await copyText(props.rootPath))) emit("status", "复制失败");
  } else if (choice !== "") emit("run-command", choice);
}

function clearResizeListeners() {
  document.documentElement.removeAttribute("data-sidebar-resizing");
  window.removeEventListener("pointermove", moveResize);
  window.removeEventListener("pointerup", endResize);
  window.removeEventListener("pointercancel", endResize);
}

function startResize(event: PointerEvent) {
  if (event.button !== 0) return;
  event.preventDefault();
  resizing.value = true;
  document.documentElement.setAttribute("data-sidebar-resizing", "");
  dragStartX = event.clientX;
  dragStartWidth = lastWidth = props.width;
  window.addEventListener("pointermove", moveResize);
  window.addEventListener("pointerup", endResize, { once: true });
  window.addEventListener("pointercancel", endResize, { once: true });
}

function moveResize(event: PointerEvent) {
  if (!resizing.value) return;
  lastWidth = clampSidebarWidth(dragStartWidth + event.clientX - dragStartX);
  emit("width-change", lastWidth);
}

function endResize() {
  if (!resizing.value) return;
  resizing.value = false;
  clearResizeListeners();
  emit("width-commit", lastWidth);
}

function resizeWithKeyboard(event: KeyboardEvent) {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  const width = clampSidebarWidth(props.width + (event.key === "ArrowLeft" ? -10 : 10));
  emit("width-change", width);
  emit("width-commit", width);
}

onBeforeUnmount(clearResizeListeners);

defineExpose({
  refreshFolder: (path: string) => tree.value?.refreshFolder(path),
  refreshFromEvents: (events: readonly WorkspaceFileEvent[]) => tree.value?.refreshFromEvents(events),
  reveal: (path: string) => tree.value?.reveal(path),
  removePath: (path: string) => tree.value?.removePath(path),
  startCreate: (kind: "create-file" | "create-folder", dir?: string, returnFocus: HTMLElement | null = null) => tree.value?.startCreate(kind, dir, returnFocus),
  resolveCreateTargetDir: () => tree.value?.resolveCreateTargetDir(),
  collapseAll: (): boolean => (tree.value ? (void tree.value.collapseAll(), true) : false),
  focusSearchInput: () => searchPanel.value?.focusInput(),
  focusSearchButton: () => searchButton.value?.focus(),
});
</script>

<template>
  <aside
    ref="asideEl" aria-label="侧栏" :inert="leaving" :aria-hidden="leaving ? 'true' : undefined"
    class="sidebar flex min-h-0 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--nicole-sidebar-bg)]"
    :class="{ 'sidebar--overlay': mode === 'overlay', 'pointer-events-none': leaving, 'motion-enter-drawer': mode === 'overlay' && entering, 'motion-leave-drawer': mode === 'overlay' && leaving }"
    :data-entering="entering ? '' : undefined" :data-leaving="leaving ? '' : undefined" :style="{ width: `${width}px` }"
    @animationend.self="emit('motion-done')"
  >
    <div class="app-drag sidebar-top flex h-10 shrink-0 items-center justify-end pr-2">
      <button
        type="button" :data-sidebar-hide="leaving ? undefined : ''" :aria-label="hint('隐藏侧栏', 'nav.toggle-sidebar')" :title="hint('隐藏侧栏', 'nav.toggle-sidebar')"
        class="app-no-drag icon-button focus-ring size-7 rounded-[var(--radius-control)]"
        :class="{ 'motion-enter-sidebar-content': mode === 'pinned' && entering }"
        @mousedown.prevent @click="emit('hide-sidebar')"
      ><AppIcon name="sidebar" /></button>
    </div>

    <div class="flex min-h-0 flex-1 flex-col" :class="{ 'motion-enter-sidebar-content': mode === 'pinned' && entering }" @animationend.self="mode === 'pinned' && entering && emit('motion-done')">
      <button
        ref="searchButton" type="button" :title="hint('搜索工作区', 'nav.search')" :aria-label="hint('搜索工作区', 'nav.search')"
        class="focus-ring mx-2 mb-2 flex shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] bg-[var(--surface-subtle)] px-2 py-1.5 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
        :class="{ 'bg-[var(--nicole-selected-row)] text-[var(--text-primary)]': searchActive }"
        @click="emit('search-all')"
      ><AppIcon name="search" :size="13" /><span class="flex-1 text-left">搜索工作区</span></button>

      <template v-if="!searchActive">
        <div class="flex h-[26px] shrink-0 items-center gap-0.5 px-2" role="group" aria-label="工作区操作">
          <span class="min-w-0 flex-1 truncate text-[11px] font-semibold text-[var(--text-muted)]" :title="rootName">{{ rootName }}</span>
          <button ref="newFileButton" type="button" :class="TOOL_BTN" :aria-label="hint('新建文件', 'app.new-file')" :title="hint('新建文件', 'app.new-file')" @click="tree?.startCreate('create-file', undefined, newFileButton)"><AppIcon name="file-plus" :size="14" /></button>
          <button ref="newFolderButton" type="button" :class="TOOL_BTN" :aria-label="hint('新建文件夹', 'app.new-folder')" :title="hint('新建文件夹', 'app.new-folder')" @click="tree?.startCreate('create-folder', undefined, newFolderButton)"><AppIcon name="folder-plus" :size="14" /></button>
          <button type="button" :class="TOOL_BTN" aria-label="全部折叠" title="全部折叠" @click="tree?.collapseAll()"><AppIcon name="chevrons-down-up" :size="14" /></button>
          <button ref="moreButton" type="button" :class="TOOL_BTN" aria-label="更多" title="更多" aria-haspopup="menu" @click="openMoreMenu"><AppIcon name="more" :size="14" /></button>
        </div>

        <FileTree
          ref="tree" :rename-with-references="renameWithReferences" :root-path="rootPath" :generation="generation"
          :selected-path="selectedPath" :selected-is-dir="selectedIsDir" :platform="platform" :initial-expanded="initialExpanded"
          :show-all-files="showAllFiles" :hide-markdown-extension="hideMarkdownExtension"
          @select-entry="emit('select-entry', $event)"
          @open-entry="emit('open-entry', $event)" @entry-created="(p, isDir) => emit('entry-created', p, isDir)"
          @entry-renaming="(oldP, newP, isDir) => emit('entry-renaming', oldP, newP, isDir)"
          @entry-rename-failed="emit('entry-rename-failed', $event)"
          @entry-renamed="(oldP, newP, isDir) => emit('entry-renamed', oldP, newP, isDir)"
          @trash-request="emit('trash-request', $event)" @expanded-change="emit('expanded-change', $event)"
          @run-command="emit('run-command', $event)" @status="emit('status', $event)"
        />
      </template>

      <WorkspaceSearch v-else ref="searchPanel" :generation="generation" :auto-focus="searchAutoFocus" @close="emit('close-search')" @open-result="emit('open-search-result', $event)" />
    </div>

    <div class="flex h-[26px] shrink-0 items-center justify-between border-t border-[var(--border-subtle)] px-2 py-0">
      <div class="flex items-center gap-1">
        <template v-if="!leaving">
          <button
            type="button" data-settings-button="sidebar" class="icon-button focus-ring size-6"
            :class="{ 'bg-[var(--surface-subtle)] text-[var(--text-primary)]': settingsActive }"
            :aria-label="hint('设置', 'app.settings')" :aria-current="settingsActive ? 'page' : undefined" :title="hint('设置', 'app.settings')"
            @click="emit('run-command', 'app.settings')"
          ><AppIcon name="gear" :size="14" /></button>
          <ThemeToggle data-theme-toggle="sidebar" :is-dark="isDark" @toggle="emit('toggle-theme')" />
        </template>
      </div>
      <button type="button" class="icon-button focus-ring size-6" :class="{ 'motion-enter-sidebar-content': mode === 'pinned' && entering }" :aria-label="hint('切换文件夹', 'app.open-folder')" :title="hint('切换文件夹', 'app.open-folder')" @click="emit('open-folder')">
        <AppIcon name="folder-open" :size="14" />
      </button>
    </div>

    <div
      class="sidebar-resizer" role="separator" aria-orientation="vertical" tabindex="0"
      :aria-valuenow="width" :aria-valuemin="MIN_SIDEBAR_WIDTH" :aria-valuemax="MAX_SIDEBAR_WIDTH" aria-label="调整侧栏宽度"
      :data-resizing="resizing ? 'true' : undefined"
      @pointerdown="startResize" @dblclick="emit('reset-width')" @keydown="resizeWithKeyboard"
    />
  </aside>
</template>
