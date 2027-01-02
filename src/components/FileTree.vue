<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { expandedPaths as collectExpanded, findNode, mergeChildren, parentPath, targetDirectoryForSelection, toTreeNodes, type TreeEditState, type TreeNode, type TreeSelection } from "../app/file-tree";
import { buildContextMenu } from "../app/context-menu";
import { errorText } from "../app/format";
import { containsRelativePath, isRenameCanceledError, joinWorkspacePath, pathBaseName, remapNestedPath } from "../app/paths";
import type { AppPlatform } from "../app/platform";
import { visibleTreeEntry } from "../app/settings-display";
import { matchCommand } from "../commands/keybinding";
import { commandRegistry } from "../commands/registry";
import { copyText } from "../services/clipboard";
import { createFile, createFolder, listDirectory, openWithDefaultApp, popupNativeMenu, renameEntry, revealEntry, type FileEntry } from "../services/backend";
import type { WorkspaceFileEvent } from "../services/watch";
import FileTreeNode from "./FileTreeNode.vue";
import InlineNameInput from "./InlineNameInput.vue";

const props = defineProps<{
  rootPath: string; generation: number; selectedPath: string | null; selectedIsDir?: boolean; platform: AppPlatform;
  initialExpanded: readonly string[]; showAllFiles: boolean; hideMarkdownExtension: boolean;
  renameWithReferences?: (path: string, name: string, isDir: boolean) => Promise<string>;
}>();

const emit = defineEmits<{
  "select-entry": [selection: TreeSelection | null];
  "open-entry": [entry: TreeNode]; "entry-created": [path: string, isDir: boolean];
  "entry-renaming": [oldPath: string, newPath: string, isDir: boolean];
  "entry-rename-failed": [oldPath: string]; "entry-renamed": [oldPath: string, newPath: string, isDir: boolean];
  "trash-request": [entry: TreeNode]; "expanded-change": [folders: string[]];
  "run-command": [id: string]; status: [message: string];
}>();

const tree = ref<HTMLElement | null>(null);
const rootEmptyButton = ref<HTMLButtonElement | null>(null);
const nodes = ref<TreeNode[]>([]);
const rootLoading = ref(false);
const rootError = ref(false);
const expandedSet = ref(new Set<string>());
const selectedEntry = ref<TreeSelection | null>(
  props.selectedPath !== null ? { path: props.selectedPath, isDir: props.selectedIsDir ?? false } : null,
);
const focusedPath = ref("");
const editing = ref<TreeEditState | null>(null);
const treeScrolled = ref(false);
let editReturnFocus: HTMLElement | null = null;
let loadSequence = 0;
let nextEditId = 1;
let rootLoadPromise: Promise<void> | null = null;
let suppressNextBlankClick = false;

const effectiveSelectedPath = computed(() => selectedEntry.value?.path ?? null);
const isRootCreate = computed(() => editing.value !== null && editing.value.kind !== "rename" && editing.value.target === ".");
const showRootEmpty = computed(() => !rootLoading.value && !rootError.value && nodes.value.length === 0);
const visibleEntries = (entries: readonly FileEntry[]) => entries.filter((e) => visibleTreeEntry(e, props.showAllFiles));
const persistExpanded = () => emit("expanded-change", collectExpanded(nodes.value));
const treeItemEl = (path: string) => tree.value?.querySelector<HTMLElement>(`[data-tree-path="${path.replace(/["\\]/g, "\\$&")}"]`);
const applyExpanded = () => { expandedSet.value = new Set(props.initialExpanded.filter((p) => !p.split("/").includes("node_modules"))); };
const focusPath = async (path: string) => { await nextTick(); treeItemEl(path)?.focus(); };

function setSelection(next: TreeSelection | null, syncFocus = true) {
  selectedEntry.value = next;
  if (syncFocus && next) focusedPath.value = next.path;
  emit("select-entry", next);
}

function resolveCreateTargetDir(): string {
  const sel = selectedEntry.value;
  if (!sel) return ".";
  const node = findNode(nodes.value, sel.path);
  return targetDirectoryForSelection(node ? { path: node.path, isDir: node.isDir } : sel);
}

function captureEpoch(sequence = loadSequence) {
  const { generation, rootPath } = props;
  const isSameWorkspace = () => props.generation === generation && props.rootPath === rootPath;
  return { generation, rootPath, isSameWorkspace, isCurrent: () => sequence === loadSequence && isSameWorkspace() };
}
type Epoch = ReturnType<typeof captureEpoch>;

function remapExpandedSet(oldPath: string, newPath: string) {
  for (const item of [...expandedSet.value]) {
    const mapped = remapNestedPath(item, oldPath, newPath, true);
    if (mapped !== null) { expandedSet.value.delete(item); expandedSet.value.add(mapped); }
  }
}

function removeExpandedFrom(path: string) {
  for (const item of [...expandedSet.value]) if (containsRelativePath(path, item)) expandedSet.value.delete(item);
}

async function fetchChildren(node: TreeNode, isSameWorkspace = captureEpoch().isSameWorkspace): Promise<TreeNode[] | null> {
  node.loading = true;
  try {
    const listing = await listDirectory(node.path);
    return isSameWorkspace() ? toTreeNodes(visibleEntries(listing.entries), expandedSet.value) : null;
  } catch (error) {
    if (isSameWorkspace()) emit("status", `读取“${node.name}”失败：${errorText(error)}`);
    return null;
  } finally { node.loading = false; }
}

async function loadStoredFolders(list: TreeNode[], epoch: Epoch): Promise<void> {
  const expanded = list.filter((n) => n.isDir && n.expanded);
  if (!expanded.length) return;
  const loadOne = async (node: TreeNode) => {
    const children = await fetchChildren(node, epoch.isSameWorkspace);
    if (!epoch.isCurrent()) return;
    if (!children) { node.expanded = false; expandedSet.value.delete(node.path); return; }
    node.children = children;
    node.loading = false;
    await loadStoredFolders(children, epoch);
  };
  await (expanded.length === 1 ? loadOne(expanded[0]!) : Promise.all(expanded.map(loadOne)));
}

function loadRoot(): Promise<void> {
  const run = async () => {
    const epoch = captureEpoch(++loadSequence);
    rootLoading.value = true;
    rootError.value = false;
    nodes.value = [];
    try {
      const listing = await listDirectory(".");
      if (!epoch.isCurrent()) return;
      nodes.value = toTreeNodes(visibleEntries(listing.entries), expandedSet.value);
      const selPath = effectiveSelectedPath.value;
      if (selPath !== null) {
        const found = findNode(nodes.value, selPath);
        if (found && selectedEntry.value && selectedEntry.value.isDir !== found.isDir) {
          selectedEntry.value = { path: found.path, isDir: found.isDir };
        }
      }
      focusedPath.value = selPath ?? nodes.value[0]?.path ?? "";
      await loadStoredFolders(nodes.value, epoch);
    } catch (error) {
      if (epoch.isCurrent()) { rootError.value = true; emit("status", `读取文件夹失败：${errorText(error)}`); }
    } finally { if (epoch.isCurrent()) rootLoading.value = false; }
  };
  rootLoadPromise = run();
  return rootLoadPromise;
}

async function expandNode(node: TreeNode): Promise<boolean> {
  if (!node.isDir) return false;
  const { isCurrent, isSameWorkspace } = captureEpoch();
  if (!node.expanded) {
    node.expanded = true; node.children = null;
    expandedSet.value.add(node.path); persistExpanded();
  }
  if (node.children === null) {
    const children = await fetchChildren(node, isSameWorkspace);
    if (!isCurrent()) return false;
    if (children === null) { node.expanded = false; expandedSet.value.delete(node.path); persistExpanded(); return false; }
    node.children = children;
  }
  await nextTick();
  return isCurrent();
}

async function collapseNode(node: TreeNode) {
  if (!node.isDir) return;
  node.expanded = false;
  removeExpandedFrom(node.path);
  persistExpanded();
  setSelection({ path: node.path, isDir: true });
  await focusPath(node.path);
}

async function toggleNode(node: TreeNode) {
  if (node.expanded) return collapseNode(node);
  setSelection({ path: node.path, isDir: true });
  if (await expandNode(node)) await focusPath(node.path);
}

async function openNode(node: TreeNode) {
  if (node.isDir) return toggleNode(node);
  setSelection({ path: node.path, isDir: false });
  emit("open-entry", node);
}

function visibleNodes(list = nodes.value, out: TreeNode[] = []): TreeNode[] {
  for (const node of list) {
    out.push(node);
    if (node.isDir && node.expanded && node.children) visibleNodes(node.children, out);
  }
  return out;
}

const tabStopPath = computed(() => {
  const visible = visibleNodes();
  if (visible.some((n) => n.path === focusedPath.value)) return focusedPath.value;
  const selPath = effectiveSelectedPath.value;
  if (selPath !== null && visible.some((n) => n.path === selPath)) return selPath;
  return visible[0]?.path ?? "";
});

async function moveFocus(delta: number) {
  const visible = visibleNodes();
  if (!visible.length) return;
  const idx = visible.findIndex((n) => n.path === focusedPath.value);
  const next = visible[Math.min(Math.max(idx === -1 ? 0 : idx + delta, 0), visible.length - 1)]!;
  setSelection({ path: next.path, isDir: next.isDir });
  await focusPath(next.path);
}

async function startCreate(kind: "create-file" | "create-folder", dir?: string, returnFocus: HTMLElement | null = null) {
  const { isSameWorkspace } = captureEpoch();
  if (rootLoading.value && rootLoadPromise) await rootLoadPromise;
  if (!isSameWorkspace() || rootError.value) return;
  const { isCurrent } = captureEpoch();
  let target = (dir === undefined ? resolveCreateTargetDir() : dir) || ".";
  if (target !== ".") {
    let resolved = ".", prefix = "";
    for (const part of target.split("/")) {
      prefix = prefix === "" ? part : `${prefix}/${part}`;
      const node = findNode(nodes.value, prefix);
      if (!node?.isDir) { target = resolved; break; }
      if (!(await expandNode(node)) || !isCurrent()) return;
      resolved = prefix;
    }
  }
  if (!isCurrent()) return;
  editReturnFocus = returnFocus;
  editing.value = { id: nextEditId++, kind, target, value: kind === "create-file" ? "未命名.md" : "未命名文件夹" };
  await nextTick();
}

async function startRename(node: TreeNode) {
  editReturnFocus = null;
  setSelection({ path: node.path, isDir: node.isDir });
  editing.value = { id: nextEditId++, kind: "rename", target: node.path, value: node.name };
  await nextTick();
}

async function cancelEdit() {
  const returnFocus = editReturnFocus;
  editReturnFocus = null;
  editing.value = null;
  await nextTick();
  if (returnFocus?.isConnected) returnFocus.focus();
  else if (tabStopPath.value !== "") await focusPath(tabStopPath.value);
}

const updateEdit = (value: string) => { if (editing.value) editing.value.value = value; };

async function reloadFolder(path: string, isCurrent = captureEpoch().isCurrent): Promise<void> {
  if (!isCurrent()) return;
  if (path !== ".") {
    const node = findNode(nodes.value, path);
    if (!node?.isDir || node.children === null) return;
  }
  const listing = await listDirectory(path);
  if (!isCurrent()) return;
  const entries = visibleEntries(listing.entries);
  if (path === ".") { nodes.value = mergeChildren(nodes.value, entries, expandedSet.value); return; }
  const cur = findNode(nodes.value, path);
  if (cur?.isDir && cur.children !== null) cur.children = mergeChildren(cur.children, entries, expandedSet.value);
}

async function commitEdit(source: "enter" | "blur" = "enter", sessionId?: number) {
  const current = editing.value;
  if (!current || (sessionId !== undefined && current.id !== sessionId)) return;
  const value = current.value.trim();
  if (!value) {
    if (source === "blur") { editing.value = null; editReturnFocus = null; } else await cancelEdit();
    return;
  }
  const { generation, isCurrent, isSameWorkspace } = captureEpoch();
  editing.value = null;
  editReturnFocus = null;

  try {
    if (current.kind === "rename") {
      const node = findNode(nodes.value, current.target);
      if (!node || value === node.name) return;
      const { path: oldPath, isDir: oldDir } = node;
      const parent = parentPath(oldPath);
      emit("entry-renaming", oldPath, parent === "." ? value : `${parent}/${value}`, oldDir);
      let newPath: string;
      try {
        newPath = props.renameWithReferences ? await props.renameWithReferences(oldPath, value, oldDir) : await renameEntry(oldPath, value, generation);
      } catch (error) {
        if (isSameWorkspace()) emit("entry-rename-failed", oldPath);
        throw error;
      }
      if (!isCurrent()) return;
      if (oldDir) remapExpandedSet(oldPath, newPath);
      await reloadFolder(parent, isCurrent);
      if (!isCurrent()) return;
      const renamedNode = findNode(nodes.value, newPath);
      if (renamedNode) setSelection({ path: newPath, isDir: oldDir });
      else if (selectedEntry.value?.path === oldPath) setSelection(null, false);
      emit("entry-renamed", oldPath, newPath, oldDir);
      if (renamedNode) return focusPath(newPath);
      if (source === "enter") {
        if (!nodes.value.length) {
          await nextTick();
          if (isCurrent()) rootEmptyButton.value?.focus();
        } else if (tabStopPath.value !== "") await focusPath(tabStopPath.value);
      }
      return;
    }

    const isFolder = current.kind === "create-folder";
    const created = await (isFolder ? createFolder : createFile)(current.target, value, generation);
    if (!isCurrent()) return;
    const parentNode = current.target === "." ? null : findNode(nodes.value, current.target);
    if (parentNode && (!parentNode.expanded || parentNode.children === null)) {
      if (!(await expandNode(parentNode)) || !isCurrent()) return;
    } else {
      await reloadFolder(current.target, isCurrent);
      if (!isCurrent()) return;
    }
    if (isFolder) {
      const createdNode = findNode(nodes.value, created);
      if (createdNode && (!(await expandNode(createdNode)) || !isCurrent())) return;
    }
    setSelection({ path: created, isDir: isFolder });
    emit("entry-created", created, isFolder);
    await focusPath(created);
  } catch (error) {
    if (!isCurrent()) return;
    if (isRenameCanceledError(error)) {
      await nextTick();
      if (isCurrent() && tabStopPath.value !== "") await focusPath(tabStopPath.value);
      return;
    }
    emit("status", `操作失败：${errorText(error)}`);
    editing.value = current;
  }
}

async function reveal(path: string): Promise<void> {
  const { isSameWorkspace } = captureEpoch();
  if (rootLoading.value && rootLoadPromise) await rootLoadPromise;
  if (!isSameWorkspace() || rootError.value) return;
  const { isCurrent } = captureEpoch();
  const parts = path.split("/");
  let prefix = "";
  for (let i = 0; i < parts.length - 1; i++) {
    prefix = prefix === "" ? parts[i]! : `${prefix}/${parts[i]}`;
    const node = findNode(nodes.value, prefix);
    if (!node?.isDir || !(await expandNode(node)) || !isCurrent()) return;
  }
  if (!isCurrent()) return;
  focusedPath.value = path;
  const found = findNode(nodes.value, path);
  if (found) setSelection({ path: found.path, isDir: found.isDir });
  await nextTick();
  if (isCurrent()) treeItemEl(path)?.scrollIntoView?.({ block: "nearest" });
}

function remapTreePath(oldPath: string, newPath: string) {
  const walk = (list: TreeNode[]) => {
    for (const node of list) {
      const mapped = remapNestedPath(node.path, oldPath, newPath, true);
      if (mapped !== null) {
        if (node.path === oldPath) node.name = pathBaseName(newPath);
        node.path = mapped;
        if (node.children) walk(node.children);
      }
    }
  };
  walk(nodes.value);
  remapExpandedSet(oldPath, newPath);
  focusedPath.value = remapNestedPath(focusedPath.value, oldPath, newPath, true) ?? focusedPath.value;
  if (selectedEntry.value) {
    const mapped = remapNestedPath(selectedEntry.value.path, oldPath, newPath, true);
    if (mapped !== null) selectedEntry.value = { path: mapped, isDir: selectedEntry.value.isDir };
  }
}

async function refreshFolder(path: string, isCurrent = captureEpoch().isCurrent) {
  try { await reloadFolder(path, isCurrent); }
  catch (error) { if (isCurrent()) emit("status", `刷新文件夹失败：${errorText(error)}`); }
}

async function refreshFromEvents(events: readonly WorkspaceFileEvent[]) {
  const { isCurrent } = captureEpoch();
  const changed = new Set<string>();
  for (const event of events) {
    if (event.op === "rename" && event.oldPath && event.oldPath !== event.path) remapTreePath(event.oldPath, event.path);
    if (event.path) changed.add(parentPath(event.path));
    if (event.oldPath) changed.add(parentPath(event.oldPath));
  }
  await Promise.all([...changed].map((p) => refreshFolder(p, isCurrent)));
  if (!isCurrent()) return;
  persistExpanded();
  if (focusedPath.value === "" && nodes.value[0]) focusedPath.value = nodes.value[0].path;
}

async function handleTreeKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.target instanceof HTMLElement && (event.target.tagName === "INPUT" || event.target.tagName === "TEXTAREA" || event.target.isContentEditable)) return;
  const node = findNode(nodes.value, focusedPath.value);
  const modifier = props.platform === "macos" ? event.metaKey : event.ctrlKey;

  if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !modifier) {
    event.preventDefault();
    return moveFocus(event.key === "ArrowDown" ? 1 : -1);
  }
  if (event.key === "ArrowRight" && node) {
    event.preventDefault();
    if (node.isDir && !node.expanded) {
      setSelection({ path: node.path, isDir: true });
      if (await expandNode(node)) await focusPath(node.path);
    } else if (node.isDir && node.children?.[0]) {
      const child = node.children[0];
      setSelection({ path: child.path, isDir: child.isDir });
      await focusPath(child.path);
    }
    return;
  }
  if (event.key === "ArrowLeft" && node) {
    event.preventDefault();
    if (node.isDir && node.expanded) await collapseNode(node);
    else if (parentPath(node.path) !== ".") {
      const parent = parentPath(node.path);
      setSelection({ path: parent, isDir: true });
      await focusPath(parent);
    }
    return;
  }

  const command = matchCommand(event, props.platform, commandRegistry, "file-tree");
  if (command?.run({
    view: null, platform: props.platform,
    fileTree: {
      focusedNode: node, open: (t) => openNode(t), rename: (t) => startRename(t), trash: (t) => emit("trash-request", t),
    },
  })) event.preventDefault();
}

function isBlankTreeTarget(event: MouseEvent): boolean {
  const el = tree.value, t = event.target as HTMLElement | null;
  if (!el || !t || t.closest("[data-tree-path], [data-inline-name-input], button")) return false;
  if (el.clientWidth > 0 && el.clientHeight > 0) {
    const r = el.getBoundingClientRect();
    if (event.clientX >= r.left + el.clientLeft + el.clientWidth || event.clientY >= r.top + el.clientTop + el.clientHeight) return false;
  }
  return true;
}

function handleTreeMousedown(event: MouseEvent) {
  suppressNextBlankClick = event.button === 0 && editing.value !== null && isBlankTreeTarget(event);
}

function handleTreeClick(event: MouseEvent) {
  if (suppressNextBlankClick) { suppressNextBlankClick = false; return; }
  if (!isBlankTreeTarget(event)) return;
  setSelection(null, false);
  if (tree.value?.contains(document.activeElement) && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
}

function handleTreeContextMenu(event: MouseEvent) {
  if (!isBlankTreeTarget(event)) return;
  event.preventDefault();
  void showMenu("blank", null, event);
}

async function showMenu(target: "blank" | "file" | "folder", node: TreeNode | null, event: MouseEvent) {
  const { generation, rootPath, isSameWorkspace } = captureEpoch();
  setSelection(node ? { path: node.path, isDir: node.isDir } : null);
  let choice = "";
  try {
    choice = await popupNativeMenu({
      x: Math.round(event.clientX), y: Math.round(event.clientY),
      items: buildContextMenu({ target, platform: props.platform, isMarkdown: node?.isMarkdown ?? false, inWorkspace: true }),
    });
  } catch (error) {
    if (isSameWorkspace()) emit("status", `菜单打开失败：${errorText(error)}`);
    return;
  }
  if (!choice || !isSameWorkspace()) return;
  const entryPath = node?.path ?? ".";
  const dir = node?.isDir ? node.path : node ? parentPath(node.path) : ".";
  const runAction = async (fn: () => Promise<unknown>, label: string) => {
    try { await fn(); } catch (e) { if (isSameWorkspace()) emit("status", `${label}：${errorText(e)}`); }
  };
  const copyOrWarn = async (text: string) => { if (!(await copyText(text)) && isSameWorkspace()) emit("status", "复制失败"); };

  if (choice === "new-file") await startCreate("create-file", dir);
  else if (choice === "new-folder") await startCreate("create-folder", dir);
  else if (choice === "rename" && node) await startRename(node);
  else if (choice === "trash" && node) emit("trash-request", node);
  else if (choice === "open-default-app" && node && !node.isDir) await runAction(() => openWithDefaultApp(node.path, generation), "打开失败");
  else if (choice === "reveal") await runAction(() => revealEntry(entryPath, generation), "无法显示");
  else if (choice === "copy-path") await copyOrWarn(joinWorkspacePath(rootPath, entryPath === "." ? "" : entryPath));
  else if (choice === "copy-relative-path") await copyOrWarn(entryPath);
  else if (choice === "app.close-workspace") emit("run-command", "app.close-workspace");
}

async function collapseAll() {
  const hadFocus = tree.value?.contains(document.activeElement) ?? false;
  const collapse = (list: TreeNode[]) => { for (const n of list) { n.expanded = false; if (n.children) collapse(n.children); } };
  collapse(nodes.value);
  expandedSet.value.clear();
  persistExpanded();
  if (selectedEntry.value && (selectedEntry.value.isDir || parentPath(selectedEntry.value.path) !== ".")) {
    setSelection(null, false);
  }
  const first = nodes.value[0];
  focusedPath.value = (hadFocus ? first?.path : selectedEntry.value?.path ?? first?.path) ?? "";
  if (hadFocus && first) await focusPath(first.path);
}

async function removePath(path: string) {
  if (!findNode(nodes.value, path)) return;
  const hadFocus = tree.value?.contains(document.activeElement) ?? false;
  const parent = parentPath(path);
  const parentNode = parent === "." ? null : findNode(nodes.value, parent);
  const siblings = parent === "." ? nodes.value : parentNode?.children ?? [];
  const idx = siblings.findIndex((i) => i.path === path);
  const nextNode = siblings[idx + 1] ?? siblings[idx - 1] ?? parentNode ?? null;
  const nextPath = nextNode?.path ?? "";

  if (parent === ".") nodes.value = nodes.value.filter((i) => i.path !== path);
  else if (parentNode?.children) parentNode.children = parentNode.children.filter((i) => i.path !== path);

  removeExpandedFrom(path);
  persistExpanded();
  focusedPath.value = nodes.value.length ? nextPath : "";
  const selectionRemoved = selectedEntry.value !== null && containsRelativePath(path, selectedEntry.value.path);
  if (hadFocus) {
    setSelection(nodes.value.length && nextNode ? { path: nextNode.path, isDir: nextNode.isDir } : null, false);
    await nextTick();
    if (!nodes.value.length) rootEmptyButton.value?.focus();
    else if (tabStopPath.value !== "") await focusPath(tabStopPath.value);
  } else if (selectionRemoved) {
    setSelection(null, false);
  }
}

const handleTreeScroll = () => { treeScrolled.value = (tree.value?.scrollTop ?? 0) > 0; };

applyExpanded();
watch(() => [props.rootPath, props.generation] as const, () => {
  editing.value = null; editReturnFocus = null; suppressNextBlankClick = false; focusedPath.value = "";
  selectedEntry.value = props.selectedPath !== null ? { path: props.selectedPath, isDir: props.selectedIsDir ?? false } : null;
  applyExpanded(); void loadRoot(); void nextTick(handleTreeScroll);
}, { immediate: true });
watch(() => props.showAllFiles, (visible) => {
  if (!visible && selectedEntry.value && !selectedEntry.value.isDir && !/\.md$/i.test(selectedEntry.value.path) && props.selectedPath !== selectedEntry.value.path) {
    setSelection(null, false);
  }
  void loadRoot();
});
watch([() => props.selectedPath, () => props.selectedIsDir] as const, ([path, isDir]) => {
  if (path === null) {
    selectedEntry.value = null;
  } else {
    selectedEntry.value = { path, isDir: isDir ?? findNode(nodes.value, path)?.isDir ?? false };
    focusedPath.value = path;
  }
});

defineExpose({ refreshFolder, refreshFromEvents, reveal, removePath, startCreate, collapseAll, resolveCreateTargetDir });
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div
      ref="tree" role="tree" aria-label="文件" :data-scrolled="treeScrolled ? 'true' : undefined"
      class="scrollbar-thin min-h-0 flex-1 overflow-auto border-t px-2 pb-6 transition-colors"
      :class="treeScrolled ? 'border-[var(--border-subtle)]' : 'border-transparent'"
      @scroll.passive="handleTreeScroll" @keydown="handleTreeKeydown"
      @mousedown="handleTreeMousedown" @click="handleTreeClick" @contextmenu="handleTreeContextMenu"
    >
      <div v-if="rootLoading" class="px-2 py-2 text-[12px] text-[var(--text-muted)]">读取中</div>
      <div v-else-if="rootError" class="flex items-center gap-2 px-2 py-2 text-[12px] text-[var(--text-muted)]">
        无法读取文件夹<button type="button" class="focus-ring rounded-[var(--radius-control)] underline" @click="loadRoot">重试</button>
      </div>
      <template v-else>
        <InlineNameInput v-if="isRootCreate && editing" :key="editing.id" :editing="editing" @update:value="updateEdit" @commit="commitEdit" @cancel="cancelEdit" />
        <FileTreeNode
          v-for="node in nodes" :key="node.path" :node="node" :depth="0"
          :selected-path="effectiveSelectedPath" :tab-stop-path="tabStopPath" :editing="editing" :hide-markdown-extension="hideMarkdownExtension"
          @toggle="toggleNode" @open="openNode" @menu="(entry, e) => showMenu(entry.isDir ? 'folder' : 'file', entry, e)"
          @focus="focusedPath = $event.path" @update-edit="updateEdit" @commit-edit="commitEdit" @cancel-edit="cancelEdit"
        />
        <div v-if="showRootEmpty" class="px-2 py-2 text-[12px] text-[var(--text-muted)]">
          <p class="m-0">这个文件夹是空的</p>
          <button ref="rootEmptyButton" type="button" class="button-secondary focus-ring mt-2 rounded-[var(--radius-control)] border px-2 py-1 text-[12px]" @click="startCreate('create-file', '.', rootEmptyButton)">新建文件</button>
        </div>
      </template>
    </div>
  </div>
</template>
