<script setup lang="ts">
import { onErrorCaptured, ref, watch } from "vue";

import type { AppPlatform } from "../app/platform";
import type { OpenPolicy, PreviewKind } from "../app/tabs";
import ImagePreview, { type ImageBackdrop } from "./ImagePreview.vue";
import NonMarkdownPlaceholder from "./NonMarkdownPlaceholder.vue";
import TablePreview from "./TablePreview.vue";
import TextPreview from "./TextPreview.vue";

const props = defineProps<{
  tabId: number;
  path: string;
  name: string;
  size: number;
  folder: string;
  generation: number;
  revision: number;
  previewKind: PreviewKind;
  openPolicy?: OpenPolicy;
  missing?: boolean;
  platform: AppPlatform;
  imageSrc: string | null;
  imageBackdrop: ImageBackdrop;
  wordWrap: boolean;
}>();

const emit = defineEmits<{
  "open-default": [];
  reveal: [];
  "update:image-backdrop": [value: ImageBackdrop];
  "update:word-wrap": [value: boolean];
  notice: [message: string, tone?: "success" | "danger" | "muted"];
  settled: [tabId: number];
  "meta-update": [tabId: number, payload: { size: number; openPolicy: OpenPolicy }];
}>();

const innerRef = ref<{ focusCanvas?: () => void } | null>(null);
const renderFailed = ref(false);

function focusPreview() {
  innerRef.value?.focusCanvas?.();
}

defineExpose({ focusPreview });

watch(
  () => [props.path, props.revision, props.previewKind] as const,
  () => {
    renderFailed.value = false;
  },
);

onErrorCaptured(() => {
  if (renderFailed.value) {
    return false;
  }
  renderFailed.value = true;
  emit("settled", props.tabId);
  return false;
});
</script>

<template>
  <div class="h-full min-h-0" data-file-preview>
    <NonMarkdownPlaceholder
      v-if="renderFailed"
      ref="innerRef"
      :name="name"
      :size="size"
      :folder="folder"
      :platform="platform"
      :missing="missing"
      :open-policy="openPolicy"
      reason="无法预览此文件"
      @open-default="emit('open-default')"
      @reveal="emit('reveal')"
      @settled="emit('settled', props.tabId)"
    />
    <ImagePreview
      v-else-if="previewKind === 'image' && imageSrc !== null"
      ref="innerRef"
      :src="imageSrc"
      :name="name"
      :size="size"
      :folder="folder"
      :relative-path="path"
      :platform="platform"
      :missing="missing"
      :backdrop="imageBackdrop"
      @update:backdrop="emit('update:image-backdrop', $event)"
      @open-default="emit('open-default')"
      @reveal="emit('reveal')"
      @settled="emit('settled', props.tabId)"
    />
    <TablePreview
      v-else-if="previewKind === 'table'"
      ref="innerRef"
      :path="path"
      :name="name"
      :size="size"
      :folder="folder"
      :generation="generation"
      :revision="revision"
      :platform="platform"
      :missing="missing"
      :open-policy="openPolicy"
      @open-default="emit('open-default')"
      @reveal="emit('reveal')"
      @notice="(msg, tone) => emit('notice', msg, tone)"
      @settled="emit('settled', props.tabId)"
      @meta-update="emit('meta-update', props.tabId, $event)"
    />
    <TextPreview
      v-else-if="previewKind === 'text'"
      ref="innerRef"
      :path="path"
      :name="name"
      :size="size"
      :folder="folder"
      :generation="generation"
      :revision="revision"
      :platform="platform"
      :missing="missing"
      :open-policy="openPolicy"
      :word-wrap="wordWrap"
      @update:word-wrap="emit('update:word-wrap', $event)"
      @open-default="emit('open-default')"
      @reveal="emit('reveal')"
      @notice="(msg, tone) => emit('notice', msg, tone)"
      @settled="emit('settled', props.tabId)"
      @meta-update="emit('meta-update', props.tabId, $event)"
    />
    <NonMarkdownPlaceholder
      v-else
      ref="innerRef"
      :name="name"
      :size="size"
      :folder="folder"
      :platform="platform"
      :missing="missing"
      :open-policy="openPolicy"
      @open-default="emit('open-default')"
      @reveal="emit('reveal')"
      @settled="emit('settled', props.tabId)"
    />
  </div>
</template>
