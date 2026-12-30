import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, type Ref } from "vue";
import { readPreviewText } from "../services/backend";
import { copyText } from "../services/clipboard";
import { formatByteSize } from "./format";
import type { AppPlatform } from "./platform";
import { normalizeOpenPolicy, type OpenPolicy } from "./tabs";

export { normalizeOpenPolicy };
export type TextPreviewState = "loading" | "ok" | "tooLarge" | "binary" | "invalidUtf8" | "unsupported" | "error";

const VALID_FAILURE_STATES = new Set<TextPreviewState>(["tooLarge", "binary", "invalidUtf8", "unsupported"]);

export function useTextPreviewLoader(options: {
  props: {
    readonly path: string; readonly size: number; readonly generation: number; readonly revision: number;
    readonly platform: AppPlatform; readonly missing?: boolean; readonly openPolicy?: OpenPolicy;
  };
  defaultPolicy: OpenPolicy; binaryReason: string;
  scrollerEl: Readonly<Ref<HTMLDivElement | null>>; contentEl: Readonly<Ref<HTMLElement | null>>;
  placeholderRef: Readonly<Ref<{ focusCanvas: () => void } | null>>;
  onReset: () => void;
  onContent: (content: string, signal: AbortSignal, isCurrent: () => boolean) => Promise<boolean> | boolean;
  onEmit: {
    openDefault: () => void; notice: (message: string, tone?: "success" | "danger" | "muted") => void;
    settled: () => void; metaUpdate: (payload: { size: number; openPolicy: OpenPolicy }) => void;
  };
}) {
  const { props, defaultPolicy, onEmit } = options;
  const state = ref<TextPreviewState>("loading"), effectiveSize = ref(props.size);
  const effectiveOpenPolicy = ref<OpenPolicy>(props.openPolicy ?? defaultPolicy), rawContent = shallowRef("");
  let loadSequence = 0, activeAbort: AbortController | null = null;

  const sizeLabel = computed(() => formatByteSize(effectiveSize.value));
  const isOpenBlocked = computed(() => effectiveOpenPolicy.value === "blocked");
  const fallbackReason = computed(() => ({
    tooLarge: "文件体积超过 512 KB，请使用默认应用打开查看",
    binary: options.binaryReason, invalidUtf8: "暂不支持非 UTF-8 编码文本", error: "无法读取这个文件",
  } as Partial<Record<TextPreviewState, string>>)[state.value] ?? "无法预览此类型的文件");

  const abortPending = () => { activeAbort?.abort(); activeAbort = null; };
  const clearContent = () => { rawContent.value = ""; options.onReset(); };
  const failWith = (next: TextPreviewState) => { clearContent(); state.value = next; onEmit.settled(); };

  async function loadContent() {
    abortPending();
    if (/\.md$/i.test(props.path)) return;
    const sequence = ++loadSequence;
    effectiveSize.value = props.size; effectiveOpenPolicy.value = props.openPolicy ?? defaultPolicy;
    if (props.missing) return failWith("error");
    state.value = "loading";
    const controller = new AbortController();
    activeAbort = controller;
    const isCurrent = () => sequence === loadSequence && !controller.signal.aborted;
    try {
      const result = await readPreviewText(props.path, props.generation);
      if (!isCurrent()) return;
      const policy = normalizeOpenPolicy(result.openPolicy, props.openPolicy ?? defaultPolicy);
      effectiveSize.value = result.size; effectiveOpenPolicy.value = policy;
      onEmit.metaUpdate({ size: result.size, openPolicy: policy });
      if (result.status !== "ok") {
        return failWith(VALID_FAILURE_STATES.has(result.status as TextPreviewState) ? (result.status as TextPreviewState) : "unsupported");
      }
      rawContent.value = result.content;
      const waitTick = await options.onContent(result.content, controller.signal, isCurrent);
      if (!isCurrent()) return;
      state.value = "ok";
      if (waitTick) await nextTick();
      if (isCurrent()) onEmit.settled();
    } catch { if (isCurrent()) failWith("error"); }
  }

  watch(() => [props.path, props.generation, props.revision, props.missing] as const, ([nextPath], prev) => {
    if (prev && prev[0] !== nextPath) options.scrollerEl.value?.scrollTo?.(0, 0);
    void loadContent();
  }, { immediate: true });
  onBeforeUnmount(() => { abortPending(); clearContent(); });

  return {
    state, effectiveSize, effectiveOpenPolicy, rawContent, sizeLabel, isOpenBlocked, fallbackReason,
    async copyAll() {
      const ok = await copyText(rawContent.value);
      onEmit.notice(ok ? "已复制全文" : "复制失败", ok ? "success" : "danger");
    },
    handleOpenDefault() {
      if (isOpenBlocked.value) onEmit.notice("此文件为可执行或脚本类型，已禁用直接打开", "muted");
      else onEmit.openDefault();
    },
    handleKeydown(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229 || event.altKey || event.shiftKey) return;
      const mod = props.platform === "macos" ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (mod && event.key.toLowerCase() === "a" && options.contentEl.value) {
        event.preventDefault();
        window.getSelection()?.selectAllChildren(options.contentEl.value);
      }
    },
    focusCanvas() {
      if (options.scrollerEl.value) options.scrollerEl.value.focus({ preventScroll: true });
      else options.placeholderRef.value?.focusCanvas();
    },
  };
}
