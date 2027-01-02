<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { TreeEditState, TreeNode } from "../app/file-tree";
import { fileDisplayName } from "../app/settings-display";
import { isWorkspacePreviewableImage } from "../image-url";
import AppIcon, { type IconName } from "./AppIcon.vue";
import InlineNameInput from "./InlineNameInput.vue";

const props = defineProps<{
  node: TreeNode; depth: number; selectedPath: string | null;
  tabStopPath: string; editing: TreeEditState | null; hideMarkdownExtension: boolean;
}>();
const emit = defineEmits<{
  toggle: [node: TreeNode]; open: [node: TreeNode]; menu: [node: TreeNode, event: MouseEvent];
  focus: [node: TreeNode]; "update-edit": [value: string];
  "commit-edit": [source: "enter" | "blur", id?: number]; "cancel-edit": [];
}>();

const isMuted = computed(() => !props.node.isMarkdown || props.node.name.startsWith(".") || props.node.name === "node_modules");
const isSelected = computed(() => props.selectedPath === props.node.path);
const isRenaming = computed(() => props.editing?.kind === "rename" && props.editing.target === props.node.path);
const nodeIconName = computed<IconName>(() =>
  props.node.isDir ? "folder" : props.node.isMarkdown ? "file-text" : isWorkspacePreviewableImage(props.node.path) ? "image" : "file",
);
const groupEntering = ref(false);

watch(() => props.node.expanded, (expanded, previous) => {
  if (expanded && !previous && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) groupEntering.value = true;
  else if (!expanded) groupEntering.value = false;
}, { flush: "sync" });
</script>

<template>
  <div>
    <InlineNameInput
      v-if="isRenaming && editing" :key="editing.id" :editing="editing" :depth="depth" :icon="nodeIconName"
      role="treeitem" :aria-level="depth + 1" :data-tree-path="node.path"
      @update:value="emit('update-edit', $event)" @commit="(src, id) => emit('commit-edit', src, id)" @cancel="emit('cancel-edit')"
    />
    <div
      v-else :data-tree-path="node.path" role="treeitem" :aria-level="depth + 1"
      :aria-expanded="node.isDir ? node.expanded : undefined" :aria-selected="isSelected" :tabindex="tabStopPath === node.path ? 0 : -1"
      class="focus-ring group flex h-[26px] cursor-default select-none items-center gap-1.5 rounded-[var(--radius-control)] pr-1 text-[13px] outline-offset-[-2px]"
      :class="[isSelected ? 'bg-[var(--nicole-selected-row)] text-[var(--text-primary)]' : 'transition-colors hover:bg-[var(--nicole-file-tree-hover)]', isMuted && !isSelected ? 'text-[var(--text-muted)]' : 'text-[var(--text-secondary)]']"
      :style="{ paddingLeft: `${4 + depth * 14}px` }"
      @click="node.isDir ? emit('toggle', node) : emit('open', node)"
      @focus="emit('focus', node)" @contextmenu.prevent.stop="emit('menu', node, $event)"
    >
      <AppIcon v-if="node.isDir" name="chevron-right" :size="12" class="shrink-0 text-[var(--text-muted)] transition-transform" :class="{ 'rotate-90': node.expanded }" />
      <span v-else class="w-3 shrink-0" />
      <AppIcon :name="nodeIconName" :size="14" class="shrink-0 text-[var(--text-muted)]" />
      <span class="min-w-0 flex-1 truncate">{{ fileDisplayName(node, hideMarkdownExtension) }}</span>
      <span v-if="node.loading" class="text-[11px] text-[var(--text-muted)]">读取中</span>
    </div>

    <div v-if="node.isDir && node.expanded" role="group" :class="{ 'motion-enter-tree-group': groupEntering }" :data-entering="groupEntering ? '' : undefined" @animationend.self="groupEntering = false">
      <InlineNameInput
        v-if="editing && editing.kind !== 'rename' && editing.target === node.path" :key="editing.id" :editing="editing" :depth="depth + 1"
        @update:value="emit('update-edit', $event)" @commit="(src, id) => emit('commit-edit', src, id)" @cancel="emit('cancel-edit')"
      />
      <FileTreeNode
        v-for="child in node.children ?? []" :key="child.path" :node="child" :depth="depth + 1"
        :selected-path="selectedPath" :tab-stop-path="tabStopPath" :editing="editing" :hide-markdown-extension="hideMarkdownExtension"
        @toggle="emit('toggle', $event)" @open="emit('open', $event)" @menu="(n, e) => emit('menu', n, e)" @focus="emit('focus', $event)"
        @update-edit="emit('update-edit', $event)" @commit-edit="(src, id) => emit('commit-edit', src, id)" @cancel-edit="emit('cancel-edit')"
      />
    </div>
  </div>
</template>
