<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";

import {
  editSelectionRange,
  expandedPaths as collectExpanded,
  findNode,
  mergeChildren,
  parentPath,
  toTreeNodes,
  type TreeEditState,
  type TreeNode,
} from "../app/file-tree";
import { buildContextMenu } from "../app/context-menu";
import { errorText } from "../app/format";
import { isRenameCanceledError } from "../app/link-references";
import type { AppPlatform } from "../app/platform";
import { visibleTreeEntry } from "../app/settings-display";
import { matchCommand } from "../commands/keybinding";
import { commandRegistry } from "../commands/registry";
import { copyText } from "../services/clipboard";
import {
  createFile,
  createFolder,
  listDirectory,
  openWithDefaultApp,
  popupNativeMenu,
  renameEntry,
  revealEntry,
  type FileEntry,
} from "../services/backend";
import type { WorkspaceFileEvent } from "../services/watch";
import AppIcon from "./AppIcon.vue";
import FileTreeNode from "./FileTreeNode.vue";
import InlineNameInput from "./InlineNameInput.vue";

const props = defineProps<{
  rootPath: string;
  generation: number;
  selectedPath: string | null;
  platform: AppPlatform;
  initialExpanded: readonly string[];
  showAllFiles: boolean;
  hideMarkdownExtension: boolean;
  renameWithReferences?: (path: string, name: string, isDir: boolean) => Promise<string>;
}>();

const emit = defineEmits<{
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

const tree = ref<HTMLElement | null>(null);
const rootEmptyButton = ref<HTMLButtonElement | null>(null);
const nodes = ref<TreeNode[]>([]);
let editReturnFocus: HTMLElement | null = null;
const rootLoading = ref(false);
const rootError = ref(false);
const expandedSet = ref(new Set<string>());
const focusedPath = ref("");
const editing = ref<TreeEditState | null>(null);
let loadSequence = 0;

const isRootCreate = computed(
  () =>
    editing.value !== null &&
    editing.value.kind !== "rename" &&
    editing.value.target === ".",
);

const showRootEmpty = computed(
  () => !rootLoading.value && !rootError.value && nodes.value.length === 0,
);

function applyExpanded() {
  expandedSet.value = new Set(
    props.initialExpanded.filter(
      (path) => !path.split("/").includes("node_modules"),
    ),
  );
}

function visibleEntries(entries: readonly FileEntry[]): FileEntry[] {
  return entries.filter((entry) =>
    visibleTreeEntry(entry, props.showAllFiles),
  );
}

async function loadRoot() {
  const sequence = ++loadSequence;
  const generation = props.generation;
  const rootPath = props.rootPath;
  const isCurrent = () =>
    sequence === loadSequence &&
    props.generation === generation &&
    props.rootPath === rootPath;
  rootLoading.value = true;
  rootError.value = false;
  nodes.value = [];
  try {
    const listing = await listDirectory(".");
    if (!isCurrent()) {
      return;
    }
    nodes.value = toTreeNodes(visibleEntries(listing.entries), expandedSet.value);
    focusedPath.value =
      props.selectedPath ?? nodes.value[0]?.path ?? "";
    await loadStoredFolders(nodes.value, sequence, generation, rootPath);
  } catch (error) {
    if (isCurrent()) {
      rootError.value = true;
      emit("status", `读取文件夹失败：${errorText(error)}`);
    }
  } finally {
    if (isCurrent()) {
      rootLoading.value = false;
    }
  }
}

async function loadStoredFolders(
  list: TreeNode[],
  sequence: number,
  generation: number,
  rootPath: string,
): Promise<void> {
  const expanded = list.filter((node) => node.isDir && node.expanded);
  if (expanded.length === 0) return;
  const loadOne = async (node: TreeNode) => {
    const children = await fetchChildren(node, generation, rootPath);
    if (
      sequence !== loadSequence ||
      props.generation !== generation ||
      props.rootPath !== rootPath
    ) {
      return;
    }
    if (!children) {
      node.expanded = false;
      expandedSet.value.delete(node.path);
      return;
    }
    node.children = children;
    node.loading = false;
    await loadStoredFolders(children, sequence, generation, rootPath);
  };
  if (expanded.length === 1) {
    await loadOne(expanded[0]!);
    return;
  }
  await Promise.all(expanded.map(loadOne));
}

async function fetchChildren(
  node: TreeNode,
  expectedGeneration = props.generation,
  expectedRoot = props.rootPath,
): Promise<TreeNode[] | null> {
  node.loading = true;
  try {
    const listing = await listDirectory(node.path);
    if (
      props.generation !== expectedGeneration ||
      props.rootPath !== expectedRoot
    ) {
      return null;
    }
    return toTreeNodes(visibleEntries(listing.entries), expandedSet.value);
  } catch (error) {
    if (
      props.generation === expectedGeneration &&
      props.rootPath === expectedRoot
    ) {
      emit("status", `读取“${node.name}”失败：${errorText(error)}`);
    }
    return null;
  } finally {
    node.loading = false;
  }
}

function isTextEntryTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.isContentEditable)
  );
}

function persistExpanded() {
  emit("expanded-change", collectExpanded(nodes.value));
}

async function expandNode(node: TreeNode): Promise<boolean> {
  if (!node.isDir) {
    return false;
  }
  const generation = props.generation;
  const rootPath = props.rootPath;
  const sequence = loadSequence;
  const isCurrent = () =>
    props.generation === generation &&
    props.rootPath === rootPath &&
    loadSequence === sequence;
  if (!node.expanded) {
    node.expanded = true;
    node.children = null;
    expandedSet.value.add(node.path);
    persistExpanded();
  }
  if (node.children === null) {
    const children = await fetchChildren(node, generation, rootPath);
    if (!isCurrent()) {
      return false;
    }
    if (children === null) {
      node.expanded = false;
      node.children = null;
      expandedSet.value.delete(node.path);
      persistExpanded();
      return false;
    }
    node.children = children;
  }
  await nextTick();
  return isCurrent();
}

async function collapseNode(node: TreeNode) {
  if (!node.isDir) {
    return;
  }
  node.expanded = false;
  expandedSet.value.delete(node.path);
  removeExpandedBelow(node.path);
  persistExpanded();
  focusedPath.value = node.path;
  await focusPath(node.path);
}

function removeExpandedBelow(path: string) {
  for (const item of [...expandedSet.value]) {
    if (item.startsWith(`${path}/`)) {
      expandedSet.value.delete(item);
    }
  }
}

async function toggleNode(node: TreeNode) {
  if (node.expanded) {
    await collapseNode(node);
  } else {
    const generation = props.generation;
    const rootPath = props.rootPath;
    if (!(await expandNode(node))) {
      return;
    }
    if (props.generation !== generation || props.rootPath !== rootPath) {
      return;
    }
    focusedPath.value = node.path;
    await focusPath(node.path);
  }
}

async function focusPath(path: string) {
  await nextTick();
  const element = tree.value?.querySelector<HTMLElement>(
    `[data-tree-path="${cssEscape(path)}"]`,
  );
  element?.focus();
}

function cssEscape(value: string): string {
  return value.replace(/["\\]/g, "\\$&");
}

async function openNode(node: TreeNode) {
  if (node.isDir) {
    await toggleNode(node);
    return;
  }
  emit("open-entry", node);
}

function visibleNodes(): TreeNode[] {
  const result: TreeNode[] = [];
  const walk = (list: TreeNode[]) => {
    for (const node of list) {
      result.push(node);
      if (node.isDir && node.expanded && node.children) {
        walk(node.children);
      }
    }
  };
  walk(nodes.value);
  return result;
}

const tabStopPath = computed(() => {
  const visible = visibleNodes();
  if (visible.some((node) => node.path === focusedPath.value)) {
    return focusedPath.value;
  }
  if (
    props.selectedPath !== null &&
    visible.some((node) => node.path === props.selectedPath)
  ) {
    return props.selectedPath;
  }
  return visible[0]?.path ?? "";
});

async function moveFocus(delta: number) {
  const visible = visibleNodes();
  if (visible.length === 0) {
    return;
  }
  const index = visible.findIndex((node) => node.path === focusedPath.value);
  const next = Math.min(
    Math.max(index === -1 ? 0 : index + delta, 0),
    visible.length - 1,
  );
  const node = visible[next]!;
  focusedPath.value = node.path;
  await focusPath(node.path);
}

function focusedNode(): TreeNode | null {
  return findNode(nodes.value, focusedPath.value);
}

async function startCreate(
  kind: "create-file" | "create-folder",
  dir: string,
  returnFocus: HTMLElement | null = null,
) {
  const generation = props.generation;
  const rootPath = props.rootPath;
  const sequence = loadSequence;
  let target = dir === "" ? "." : dir;
  if (target !== ".") {
    const node = findNode(nodes.value, target);
    if (!node?.isDir) {
      target = ".";
    } else if (!(await expandNode(node))) {
      return;
    }
  }
  if (
    props.generation !== generation ||
    props.rootPath !== rootPath ||
    loadSequence !== sequence
  ) {
    return;
  }
  editReturnFocus = returnFocus;
  editing.value = {
    kind,
    target,
    value: kind === "create-file" ? "未命名.md" : "未命名文件夹",
  };
  await nextTick();
}

async function startRename(node: TreeNode) {
  editReturnFocus = null;
  editing.value = { kind: "rename", target: node.path, value: node.name };
  focusedPath.value = node.path;
  await nextTick();
}

async function cancelEdit() {
  const returnFocus = editReturnFocus;
  editReturnFocus = null;
  editing.value = null;
  await nextTick();
  if (returnFocus?.isConnected) {
    returnFocus.focus();
    return;
  }
  const path = tabStopPath.value;
  if (path !== "") {
    await focusPath(path);
  }
}

function updateEdit(value: string) {
  if (editing.value) {
    editing.value.value = value;
  }
}

async function commitEdit(source: "enter" | "blur" = "enter") {
  const current = editing.value;
  if (current === null) {
    return;
  }
  const value = current.value.trim();
  if (value === "") {
    if (source === "blur") {
      editing.value = null;
      editReturnFocus = null;
    } else {
      await cancelEdit();
    }
    return;
  }
  const generation = props.generation;
  const rootPath = props.rootPath;
  const sequence = loadSequence;
  const isCurrent = () =>
    props.generation === generation &&
    props.rootPath === rootPath &&
    loadSequence === sequence;
  editing.value = null;
  editReturnFocus = null;

  try {
    if (current.kind === "rename") {
      const node = findNode(nodes.value, current.target);
      if (!node || value === node.name) {
        return;
      }
      const oldPath = node.path;
      const oldDir = node.isDir;
      const parent = parentPath(oldPath);
      const expectedPath = parent === "." ? value : `${parent}/${value}`;
      emit("entry-renaming", oldPath, expectedPath, oldDir);
      let newPath: string;
      try {
        newPath = props.renameWithReferences
          ? await props.renameWithReferences(oldPath, value, oldDir)
          : await renameEntry(oldPath, value, generation);
      } catch (error) {
        if (props.generation === generation && props.rootPath === rootPath) {
          emit("entry-rename-failed", oldPath);
        }
        throw error;
      }
      if (!isCurrent()) {
        return;
      }
      if (oldDir) {
        for (const item of [...expandedSet.value]) {
          if (item === oldPath) {
            expandedSet.value.delete(item);
            expandedSet.value.add(newPath);
          } else if (item.startsWith(`${oldPath}/`)) {
            expandedSet.value.delete(item);
            expandedSet.value.add(`${newPath}${item.slice(oldPath.length)}`);
          }
        }
      }
      await reloadFolder(parentPath(oldPath), generation, rootPath, sequence);
      if (!isCurrent()) {
        return;
      }
      focusedPath.value = newPath;
      emit("entry-renamed", oldPath, newPath, oldDir);
      await focusPath(newPath);
      return;
    }

    if (current.kind === "create-file") {
      const created = await createFile(
        current.target,
        value,
        generation,
      );
      if (!isCurrent()) {
        return;
      }
      await reloadFolder(current.target, generation, rootPath, sequence);
      if (!isCurrent()) {
        return;
      }
      emit("entry-created", created, false);
      focusedPath.value = created;
      await focusPath(created);
      return;
    }

    const created = await createFolder(
      current.target,
      value,
      generation,
    );
    if (!isCurrent()) {
      return;
    }
    const targetNode = findNode(nodes.value, current.target);
    if (targetNode) {
      targetNode.children = null;
      await expandNode(targetNode);
      if (!isCurrent()) {
        return;
      }
    }
    await reloadFolder(current.target, generation, rootPath, sequence);
    if (!isCurrent()) {
      return;
    }
    emit("entry-created", created, true);
    focusedPath.value = created;
    await focusPath(created);
  } catch (error) {
    if (!isCurrent()) {
      return;
    }
    if (isRenameCanceledError(error)) {
      await nextTick();
      if (!isCurrent()) {
        return;
      }
      const path = tabStopPath.value;
      if (path !== "") {
        await focusPath(path);
      }
      return;
    }
    emit("status", `操作失败：${errorText(error)}`);
    editing.value = current;
  }
}

async function reloadFolder(
  path: string,
  expectedGeneration = props.generation,
  expectedRoot = props.rootPath,
  expectedSequence = loadSequence,
): Promise<void> {
  const isCurrent = () =>
    props.generation === expectedGeneration &&
    props.rootPath === expectedRoot &&
    loadSequence === expectedSequence;
  if (!isCurrent()) {
    return;
  }
  if (path === ".") {
    const listing = await listDirectory(".");
    if (!isCurrent()) {
      return;
    }
    nodes.value = mergeChildren(
      nodes.value,
      visibleEntries(listing.entries),
      expandedSet.value,
    );
    return;
  }
  const node = findNode(nodes.value, path);
  if (!node?.isDir || node.children === null) {
    return;
  }
  const listing = await listDirectory(path);
  if (!isCurrent()) {
    return;
  }
  const current = findNode(nodes.value, path);
  if (!current?.isDir || current.children === null) {
    return;
  }
  current.children = mergeChildren(
    current.children,
    visibleEntries(listing.entries),
    expandedSet.value,
  );
}

async function reveal(path: string): Promise<void> {
  const generation = props.generation;
  const rootPath = props.rootPath;
  const sequence = loadSequence;
  const isCurrent = () =>
    props.generation === generation &&
    props.rootPath === rootPath &&
    loadSequence === sequence;
  const parts = path.split("/");
  let prefix = "";
  for (let index = 0; index < parts.length - 1; index++) {
    prefix = prefix === "" ? parts[index]! : `${prefix}/${parts[index]}`;
    const node = findNode(nodes.value, prefix);
    if (!node?.isDir) {
      return;
    }
    if (!(await expandNode(node)) || !isCurrent()) {
      return;
    }
  }
  if (!isCurrent()) {
    return;
  }
  focusedPath.value = path;
  await nextTick();
  if (!isCurrent()) {
    return;
  }
  const element = tree.value?.querySelector<HTMLElement>(
    `[data-tree-path="${cssEscape(path)}"]`,
  );
  element?.scrollIntoView?.({ block: "nearest" });
}

function remapTreePath(oldPath: string, newPath: string) {
  const walk = (list: TreeNode[]) => {
    for (const node of list) {
      if (node.path === oldPath) {
        node.path = newPath;
        node.name = newPath.slice(newPath.lastIndexOf("/") + 1);
        if (node.children) {
          walk(node.children);
        }
      } else if (node.path.startsWith(`${oldPath}/`)) {
        node.path = `${newPath}${node.path.slice(oldPath.length)}`;
        if (node.children) {
          walk(node.children);
        }
      }
    }
  };
  walk(nodes.value);
  for (const item of [...expandedSet.value]) {
    if (item === oldPath) {
      expandedSet.value.delete(item);
      expandedSet.value.add(newPath);
    } else if (item.startsWith(`${oldPath}/`)) {
      expandedSet.value.delete(item);
      expandedSet.value.add(`${newPath}${item.slice(oldPath.length)}`);
    }
  }
  if (focusedPath.value === oldPath || focusedPath.value.startsWith(`${oldPath}/`)) {
    focusedPath.value = `${newPath}${focusedPath.value.slice(oldPath.length)}`;
  }
}

async function refreshFolder(
  path: string,
  expectedGeneration = props.generation,
  expectedRoot = props.rootPath,
  expectedSequence = loadSequence,
) {
  try {
    await reloadFolder(path, expectedGeneration, expectedRoot, expectedSequence);
  } catch (error) {
    if (
      props.generation === expectedGeneration &&
      props.rootPath === expectedRoot &&
      loadSequence === expectedSequence
    ) {
      emit("status", `刷新文件夹失败：${errorText(error)}`);
    }
  }
}

async function refreshFromEvents(events: readonly WorkspaceFileEvent[]) {
  const generation = props.generation;
  const rootPath = props.rootPath;
  const sequence = loadSequence;
  const changed = new Set<string>();
  for (const event of events) {
    if (event.op === "rename" && event.oldPath && event.oldPath !== event.path) {
      remapTreePath(event.oldPath, event.path);
    }
    if (event.path) {
      changed.add(parentPath(event.path));
    }
    if (event.oldPath) {
      changed.add(parentPath(event.oldPath));
    }
  }
  await Promise.all(
    [...changed].map((path) =>
      refreshFolder(path, generation, rootPath, sequence),
    ),
  );
  if (
    props.generation !== generation ||
    props.rootPath !== rootPath ||
    loadSequence !== sequence
  ) {
    return;
  }
  persistExpanded();
  if (focusedPath.value === "" && nodes.value[0]) {
    focusedPath.value = nodes.value[0].path;
  }
}

async function handleTreeKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) {
    return;
  }
  if (isTextEntryTarget(event.target)) {
    return;
  }
  const node = focusedNode();
  const modifier = props.platform === "macos" ? event.metaKey : event.ctrlKey;

  if (event.key === "ArrowDown" && !modifier) {
    event.preventDefault();
    await moveFocus(1);
    return;
  }
  if (event.key === "ArrowUp" && !modifier) {
    event.preventDefault();
    await moveFocus(-1);
    return;
  }
  if (event.key === "ArrowRight" && node) {
    event.preventDefault();
    if (node.isDir && !node.expanded) {
      const generation = props.generation;
      const rootPath = props.rootPath;
      if (
        (await expandNode(node)) &&
        props.generation === generation &&
        props.rootPath === rootPath
      ) {
        await focusPath(node.path);
      }
    } else if (node.isDir && node.children?.[0]) {
      focusedPath.value = node.children[0].path;
      await focusPath(focusedPath.value);
    }
    return;
  }
  if (event.key === "ArrowLeft" && node) {
    event.preventDefault();
    if (node.isDir && node.expanded) {
      await collapseNode(node);
    } else if (parentPath(node.path) !== ".") {
      focusedPath.value = parentPath(node.path);
      await focusPath(focusedPath.value);
    }
    return;
  }

  const command = matchCommand(
    event,
    props.platform,
    commandRegistry,
    "file-tree",
  );
  if (command === null) {
    return;
  }
  const handled = command.run({
    view: null,
    platform: props.platform,
    fileTree: {
      focusedNode: node,
      open: (target) => openNode(target),
      rename: (target) => startRename(target),
      trash: (target) => {
        emit("trash-request", target);
      },
      createFolder: (target) =>
        startCreate(
          "create-folder",
          target?.isDir ? target.path : target ? parentPath(target.path) : ".",
        ),
    },
  });
  if (handled) {
    event.preventDefault();
  }
}

async function showMenu(
  target: "blank" | "file" | "folder",
  node: TreeNode | null,
  event: MouseEvent,
) {
  const generation = props.generation;
  const rootPath = props.rootPath;
  const isCurrent = () =>
    props.generation === generation && props.rootPath === rootPath;
  const items = buildContextMenu({
    target,
    platform: props.platform,
    isMarkdown: node?.isMarkdown ?? false,
    inWorkspace: true,
  });
  let choice = "";
  try {
    choice = await popupNativeMenu({
      x: Math.round(event.clientX),
      y: Math.round(event.clientY),
      items,
    });
  } catch (error) {
    if (isCurrent()) {
      emit("status", `菜单打开失败：${errorText(error)}`);
    }
    return;
  }
  if (choice === "" || !isCurrent()) {
    return;
  }
  const entryPath = node?.path ?? ".";
  const dir = node?.isDir ? node.path : node ? parentPath(node.path) : ".";
  switch (choice) {
    case "new-file":
      await startCreate("create-file", dir);
      break;
    case "new-folder":
      await startCreate("create-folder", dir);
      break;
    case "rename":
      if (node) {
        await startRename(node);
      }
      break;
    case "trash":
      if (node) {
        emit("trash-request", node);
      }
      break;
    case "open-default-app":
      if (node && !node.isDir) {
        try {
          await openWithDefaultApp(node.path, generation);
        } catch (error) {
          if (isCurrent()) {
            emit("status", `打开失败：${errorText(error)}`);
          }
        }
      }
      break;
    case "reveal":
      try {
        await revealEntry(entryPath, generation);
      } catch (error) {
        if (isCurrent()) {
          emit("status", `无法显示：${errorText(error)}`);
        }
      }
      break;
    case "copy-path": {
      const absolute =
        entryPath === "." ? rootPath : `${rootPath}/${entryPath}`;
      if (!(await copyText(absolute)) && isCurrent()) {
        emit("status", "复制失败");
      }
      break;
    }
    case "copy-relative-path":
      if (!(await copyText(entryPath)) && isCurrent()) {
        emit("status", "复制失败");
      }
      break;
    case "app.close-workspace":
      emit("run-command", "app.close-workspace");
      break;
  }
}

function handleTreeMenu(event: MouseEvent) {
  const element = (event.target as HTMLElement | null)?.closest(
    "[data-tree-path]",
  );
  if (element) {
    return;
  }
  void showMenu("blank", null, event);
}

async function collapseAll() {
  const hadFocus = tree.value?.contains(document.activeElement) ?? false;
  const collapse = (list: TreeNode[]) => {
    for (const node of list) {
      node.expanded = false;
      if (node.children) {
        collapse(node.children);
      }
    }
  };
  collapse(nodes.value);
  expandedSet.value.clear();
  persistExpanded();
  const first = nodes.value[0];
  focusedPath.value = first?.path ?? "";
  if (hadFocus && first) {
    await focusPath(first.path);
  }
}

async function removePath(path: string) {
  const node = findNode(nodes.value, path);
  if (!node) {
    return;
  }
  const hadFocus = tree.value?.contains(document.activeElement) ?? false;
  const parent = parentPath(path);
  const siblings =
    parent === "."
      ? nodes.value
      : findNode(nodes.value, parent)?.children ?? [];
  const index = siblings.findIndex((item) => item.path === path);
  const nextPath =
    siblings[index + 1]?.path ??
    siblings[index - 1]?.path ??
    (parent === "." ? "" : parent);

  if (parent === ".") {
    nodes.value = nodes.value.filter((item) => item.path !== path);
  } else {
    const parentNode = findNode(nodes.value, parent);
    if (parentNode?.children) {
      parentNode.children = parentNode.children.filter(
        (item) => item.path !== path,
      );
    }
  }
  removeExpandedBelow(path);
  persistExpanded();
  if (nodes.value.length === 0) {
    focusedPath.value = "";
    if (hadFocus) {
      await nextTick();
      rootEmptyButton.value?.focus();
    }
    return;
  }
  focusedPath.value = nextPath;
  if (hadFocus) {
    await nextTick();
    const target = tabStopPath.value;
    if (target !== "") {
      await focusPath(target);
    }
  }
}

applyExpanded();
watch(
  () => [props.rootPath, props.generation] as const,
  () => {
    editing.value = null;
    editReturnFocus = null;
    focusedPath.value = "";
    applyExpanded();
    void loadRoot();
  },
  { immediate: true },
);

watch(
  () => props.showAllFiles,
  () => {
    void loadRoot();
  },
);

const treeScrolled = ref(false);

function handleTreeScroll() {
  const next = (tree.value?.scrollTop ?? 0) > 0;
  if (treeScrolled.value !== next) {
    treeScrolled.value = next;
  }
}

watch(
  () => [props.rootPath, props.generation] as const,
  () => {
    void nextTick(handleTreeScroll);
  },
);

watch(
  () => props.selectedPath,
  (path) => {
    if (path) {
      focusedPath.value = path;
    }
  },
);

defineExpose({
  refreshFolder,
  refreshFromEvents,
  reveal,
  removePath,
  startCreate,
  collapseAll,
});
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div
      ref="tree"
      :data-scrolled="treeScrolled ? 'true' : undefined"
      class="scrollbar-thin min-h-0 flex-1 overflow-auto border-t px-2 transition-colors"
      :class="
        treeScrolled ? 'border-[var(--border-subtle)]' : 'border-transparent'
      "
      role="tree"
      aria-label="文件"
      @scroll.passive="handleTreeScroll"
      @keydown="handleTreeKeydown"
      @contextmenu.prevent="handleTreeMenu"
    >
      <div v-if="rootLoading" class="px-2 py-2 text-[12px] text-[var(--text-muted)]">
        读取中
      </div>
      <div
        v-else-if="rootError"
        class="flex items-center gap-2 px-2 py-2 text-[12px] text-[var(--text-muted)]"
      >
        无法读取文件夹
        <button
          type="button"
          class="focus-ring rounded-[var(--radius-control)] underline"
          @click="loadRoot"
        >
          重试
        </button>
      </div>
      <template v-else>
        <div
          v-if="isRootCreate && editing"
          class="flex h-[26px] items-center gap-1.5 pr-1"
          :style="{ paddingLeft: '4px' }"
        >
          <span class="w-3 shrink-0"></span>
          <AppIcon
            :name="editing.kind === 'create-folder' ? 'folder' : 'file-text'"
            :size="14"
            class="shrink-0 text-[var(--text-muted)]"
          />
          <InlineNameInput
            :value="editing.value"
            :select-start="editSelectionRange(editing)[0]"
            :select-end="editSelectionRange(editing)[1]"
            :label="editing.kind === 'create-folder' ? '新建文件夹' : '新建文件'"
            @update:value="updateEdit"
            @commit="commitEdit"
            @cancel="cancelEdit"
          />
        </div>
        <FileTreeNode
          v-for="node in nodes"
          :key="node.path"
          :node="node"
          :depth="0"
          :selected-path="selectedPath"
          :tab-stop-path="tabStopPath"
          :editing="editing"
          :hide-markdown-extension="hideMarkdownExtension"
          @toggle="toggleNode"
          @open="openNode"
          @menu="
            (entry, event) =>
              showMenu(entry.isDir ? 'folder' : 'file', entry, event)
          "
          @focus="focusedPath = $event.path"
          @update-edit="updateEdit"
          @commit-edit="commitEdit"
          @cancel-edit="cancelEdit"
        />
        <div v-if="showRootEmpty" class="px-2 py-2 text-[12px] text-[var(--text-muted)]">
          <p class="m-0">这个文件夹是空的</p>
          <button
            ref="rootEmptyButton"
            type="button"
            class="button-secondary focus-ring mt-2 rounded-[var(--radius-control)] border px-2 py-1 text-[12px]"
            @click="startCreate('create-file', '.')"
          >
            新建文件
          </button>
        </div>
      </template>
    </div>
  </div>
</template>
