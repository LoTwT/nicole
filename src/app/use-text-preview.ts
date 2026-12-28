import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
  type Ref,
} from "vue";

import type { AppPlatform } from "./platform";
import type { OpenPolicy } from "./tabs";
import { readPreviewText } from "../services/backend";
import { copyText } from "../services/clipboard";

export type TextPreviewState =
  | "loading"
  | "ok"
  | "tooLarge"
  | "binary"
  | "invalidUtf8"
  | "unsupported"
  | "error";

export function formatByteSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function normalizeOpenPolicy(
  value: string | undefined,
  fallback: OpenPolicy,
): OpenPolicy {
  return value === "direct" || value === "blocked" || value === "confirm"
    ? value
    : fallback;
}

export interface TextPreviewLoaderOptions {
  props: {
    readonly path: string;
    readonly size: number;
    readonly generation: number;
    readonly revision: number;
    readonly platform: AppPlatform;
    readonly missing?: boolean;
    readonly openPolicy?: OpenPolicy;
  };
  defaultPolicy: OpenPolicy;
  binaryReason: string;
  scrollerEl: Ref<HTMLDivElement | null>;
  contentEl: Ref<HTMLElement | null>;
  placeholderRef: Ref<{ focusCanvas: () => void } | null>;
  onReset: () => void;
  onContent: (
    content: string,
    signal: AbortSignal,
    isCurrent: () => boolean,
  ) => Promise<boolean> | boolean;
  onEmit: {
    openDefault: () => void;
    notice: (message: string, tone?: "success" | "danger" | "muted") => void;
    settled: () => void;
    metaUpdate: (payload: { size: number; openPolicy: OpenPolicy }) => void;
  };
}

export function useTextPreviewLoader(options: TextPreviewLoaderOptions) {
  const { props, defaultPolicy } = options;
  const state = ref<TextPreviewState>("loading");
  const effectiveSize = ref(props.size);
  const effectiveOpenPolicy = ref<OpenPolicy>(props.openPolicy ?? defaultPolicy);
  const rawContent = shallowRef("");

  let loadSequence = 0;
  let activeAbort: AbortController | null = null;

  const sizeLabel = computed(() => formatByteSize(effectiveSize.value));
  const isOpenBlocked = computed(() => effectiveOpenPolicy.value === "blocked");
  const fallbackReason = computed(() => {
    switch (state.value) {
      case "tooLarge":
        return "文件体积超过 512 KB，请使用默认应用打开查看";
      case "binary":
        return options.binaryReason;
      case "invalidUtf8":
        return "暂不支持非 UTF-8 编码文本";
      case "error":
        return "无法读取这个文件";
      default:
        return "无法预览此类型的文件";
    }
  });

  function abortPending() {
    activeAbort?.abort();
    activeAbort = null;
  }

  function clearContent() {
    rawContent.value = "";
    options.onReset();
  }

  async function loadContent() {
    abortPending();
    if (/\.md$/i.test(props.path)) return;
    const sequence = ++loadSequence;
    effectiveSize.value = props.size;
    effectiveOpenPolicy.value = props.openPolicy ?? defaultPolicy;

    if (props.missing) {
      clearContent();
      state.value = "error";
      options.onEmit.settled();
      return;
    }

    state.value = "loading";
    const controller = new AbortController();
    activeAbort = controller;
    const isCurrent = () =>
      sequence === loadSequence && !controller.signal.aborted;

    try {
      const result = await readPreviewText(props.path, props.generation);
      if (!isCurrent()) return;
      const policy = normalizeOpenPolicy(
        result.openPolicy,
        props.openPolicy ?? defaultPolicy,
      );
      effectiveSize.value = result.size;
      effectiveOpenPolicy.value = policy;
      options.onEmit.metaUpdate({ size: result.size, openPolicy: policy });

      if (result.status !== "ok") {
        clearContent();
        state.value =
          result.status === "tooLarge" ||
          result.status === "binary" ||
          result.status === "invalidUtf8" ||
          result.status === "unsupported"
            ? result.status
            : "unsupported";
        options.onEmit.settled();
        return;
      }

      rawContent.value = result.content;
      const shouldWaitTick = await options.onContent(
        result.content,
        controller.signal,
        isCurrent,
      );
      if (!isCurrent()) return;
      state.value = "ok";
      if (shouldWaitTick) await nextTick();
      if (!isCurrent()) return;
      options.onEmit.settled();
    } catch {
      if (!isCurrent()) return;
      clearContent();
      state.value = "error";
      options.onEmit.settled();
    }
  }

  async function copyAll() {
    if (await copyText(rawContent.value)) {
      options.onEmit.notice("已复制全文", "success");
    } else {
      options.onEmit.notice("复制失败", "danger");
    }
  }

  function handleOpenDefault() {
    if (isOpenBlocked.value) {
      options.onEmit.notice("此文件为可执行或脚本类型，已禁用直接打开", "muted");
      return;
    }
    options.onEmit.openDefault();
  }

  function handleKeydown(event: KeyboardEvent) {
    if (
      event.isComposing ||
      event.keyCode === 229 ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    const mod =
      props.platform === "macos"
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey && !event.metaKey;
    if (mod && event.key.toLowerCase() === "a") {
      const target = options.contentEl.value;
      if (!target) return;
      event.preventDefault();
      window.getSelection()?.selectAllChildren(target);
    }
  }

  function focusCanvas() {
    if (options.scrollerEl.value) {
      options.scrollerEl.value.focus({ preventScroll: true });
    } else {
      options.placeholderRef.value?.focusCanvas();
    }
  }

  watch(
    () => [props.path, props.generation, props.revision, props.missing] as const,
    ([nextPath], previous) => {
      if (previous && previous[0] !== nextPath) {
        options.scrollerEl.value?.scrollTo?.(0, 0);
      }
      void loadContent();
    },
    { immediate: true },
  );

  onBeforeUnmount(() => {
    abortPending();
    clearContent();
  });

  return {
    state,
    effectiveSize,
    effectiveOpenPolicy,
    rawContent,
    sizeLabel,
    isOpenBlocked,
    fallbackReason,
    copyAll,
    handleOpenDefault,
    handleKeydown,
    focusCanvas,
  };
}
