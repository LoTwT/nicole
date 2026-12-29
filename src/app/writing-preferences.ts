import { ref } from "vue";
import { stripCssComments } from "../editor/rendering/text-utils";
import { countWords, countWordsWithBreakdown } from "./word-count";

export const READING_TYPOGRAPHY_LIMITS = {
  fontSize: { default: 18, min: 12, max: 36 },
  lineHeight: { default: 1.7, min: 1.2, max: 2.4 },
  contentWidth: { default: 65, min: 40, max: 100 },
} as const;

export type ReadingTypographyKey = keyof typeof READING_TYPOGRAPHY_LIMITS;

export function clampReadingTypography(
  key: ReadingTypographyKey,
  value: number | undefined,
): number {
  const { default: fallback, min, max } = READING_TYPOGRAPHY_LIMITS[key];
  return typeof value === "number" && Number.isFinite(value) && value !== 0
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

export interface WritingPreferences {
  focusMode: boolean;
  typewriterMode: boolean;
  cjkTypography: boolean;
  fontSize: number;
  lineHeight: number;
  contentWidth: number;
  keybindings: Record<string, string>;
  customCss: string;
}

export type WritingTypographyPreferences = Omit<
  WritingPreferences,
  "keybindings" | "customCss"
>;

export function defaultWritingTypographyPreferences(): WritingTypographyPreferences {
  return {
    focusMode: false,
    typewriterMode: false,
    cjkTypography: true,
    fontSize: READING_TYPOGRAPHY_LIMITS.fontSize.default,
    lineHeight: READING_TYPOGRAPHY_LIMITS.lineHeight.default,
    contentWidth: READING_TYPOGRAPHY_LIMITS.contentWidth.default,
  };
}

export function defaultWritingPreferences(): WritingPreferences {
  return {
    ...defaultWritingTypographyPreferences(),
    keybindings: {},
    customCss: "",
  };
}

export function normalizeWritingPreferences(
  value?: Partial<WritingPreferences> | null,
): WritingPreferences {
  return {
    focusMode: value?.focusMode === true,
    typewriterMode: value?.typewriterMode === true,
    cjkTypography: value?.cjkTypography !== false,
    fontSize: clampReadingTypography("fontSize", value?.fontSize),
    lineHeight: clampReadingTypography("lineHeight", value?.lineHeight),
    contentWidth: clampReadingTypography("contentWidth", value?.contentWidth),
    keybindings:
      value?.keybindings &&
      typeof value.keybindings === "object" &&
      !Array.isArray(value.keybindings)
        ? Object.fromEntries(
            Object.entries(value.keybindings).filter(
              ([id, key]) =>
                /^[a-z][a-z0-9.-]{0,79}$/.test(id) &&
                typeof key === "string" &&
                key.length <= 80,
            ),
          )
        : {},
    customCss: typeof value?.customCss === "string" ? value.customCss : "",
  };
}

const allowedProperties =
  /^(?:color|background-color|font(?:-family|-size|-weight|-style|-variant)?|line-height|letter-spacing|word-spacing|text-(?:align|decoration|indent|transform|shadow)|border(?:-(?:top|right|bottom|left))?(?:-color|-width|-style|-radius)?|padding(?:-(?:top|right|bottom|left))?|margin(?:-(?:top|right|bottom|left))?|--[a-z][a-z0-9-]*)$/i;

const unsafeReadingCSS =
  /@|url\s*\(|(?:-webkit-)?image-set\s*\(|\bimage\s*\(|expression\s*\(|javascript:|\\|<|>/i;

function hasBalancedCssQuotes(value: string): boolean {
  let quote = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i);
    if (quote !== 0) {
      if (ch === 10 || ch === 13 || ch === 12) return false;
      if (ch === quote) quote = 0;
    } else if (ch === 34 || ch === 39) {
      quote = ch;
    }
  }
  return quote === 0;
}

export function compileReadingCSS(source: string): {
  css: string;
  error: string | null;
} {
  if (new TextEncoder().encode(source).length > 20000)
    return { css: "", error: "自定义 CSS 不能超过 20 KB" };
  if (unsafeReadingCSS.test(source))
    return { css: "", error: "不支持外部资源、at-rule、转义或复杂选择器" };
  const clean = stripCssComments(source).trim();
  if (unsafeReadingCSS.test(clean))
    return { css: "", error: "不支持外部资源或可执行 CSS" };
  if (!hasBalancedCssQuotes(clean))
    return { css: "", error: "引号未闭合，请检查自定义 CSS" };
  if (!clean) return { css: "", error: null };
  let rest = clean;
  const rules: string[] = [];
  while (rest.trim()) {
    const match = /^\s*([^{}]+)\{([^{}]*)\}/.exec(rest);
    if (!match) return { css: "", error: "请输入完整的 CSS 规则，不支持嵌套" };
    if (!hasBalancedCssQuotes(match[2]!))
      return { css: "", error: "引号未闭合，请检查自定义 CSS" };
    const selectors = match[1]!.split(",").map((value) => value.trim());
    if (
      selectors.some(
        (value) =>
          !/^[a-zA-Z.#][a-zA-Z0-9_.#\s:-]*$/.test(value) ||
          /:(?:root|scope|host)/i.test(value),
      )
    ) {
      return { css: "", error: "选择器只支持标签、类名、ID 和简单后代" };
    }
    const declarations = match[2]!
      .split(";")
      .map((value) => value.trim())
      .filter(Boolean);
    for (const declaration of declarations) {
      const property = /^([a-zA-Z-]+)\s*:\s*(.+)$/.exec(declaration);
      if (
        !property ||
        !allowedProperties.test(property[1]!) ||
        /[{}]/.test(property[2]!)
      ) {
        return { css: "", error: "仅支持文字、颜色、边框和间距属性" };
      }
      if (!hasBalancedCssQuotes(property[2]!)) {
        return { css: "", error: "引号未闭合，请检查自定义 CSS" };
      }
    }
    rules.push(
      `${selectors.map((selector) => `[data-nicole-reading] ${selector}`).join(",")} { ${declarations.join(";")} }`,
    );
    rest = rest.slice(match[0].length);
  }
  return { css: rules.join("\n"), error: null };
}

export interface WritingDocumentStatistics {
  readonly words: number;
  readonly minutes: number;
}

export function writingDocumentStatistics(
  text: string,
): WritingDocumentStatistics {
  const { words, cjk } = countWordsWithBreakdown(text);
  return {
    words,
    minutes:
      words === 0 ? 0 : Math.max(1, Math.ceil(cjk / 250 + (words - cjk) / 200)),
  };
}

export function writingStatisticsForSelection(
  base: WritingDocumentStatistics,
  selection = "",
) {
  return {
    words: base.words,
    selectedWords: selection.length > 0 ? countWords(selection) : 0,
    hasSelection: selection.length > 0,
    minutes: base.minutes,
  };
}

export function writingStatistics(text: string, selection = "") {
  return writingStatisticsForSelection(
    writingDocumentStatistics(text),
    selection,
  );
}

export function useWritingPreferences(options: {
  load: () => Promise<Partial<WritingPreferences> | undefined>;
  save: (value: WritingPreferences) => Promise<unknown>;
  onError: (error: unknown) => void;
  canRetry?: () => boolean;
}) {
  const value = ref(defaultWritingPreferences());
  let baseline: WritingPreferences | null = null;
  const chosen = new Set<keyof WritingPreferences>();
  let revision = 0;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reading: Promise<void> | null = null;
  let queue = Promise.resolve();
  function hydrate(loaded?: Partial<WritingPreferences>) {
    const saved = normalizeWritingPreferences(loaded);
    if (baseline !== null) return;
    baseline = saved;
    value.value = {
      ...saved,
      ...Object.fromEntries([...chosen].map((key) => [key, value.value[key]])),
    };
    if (pending) flush();
  }
  function retry() {
    if (baseline !== null || reading !== null || options.canRetry?.() === false)
      return reading;
    reading = options
      .load()
      .then(hydrate)
      .catch(options.onError)
      .finally(() => {
        reading = null;
      });
    return reading;
  }
  function flush() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (!pending) return queue;
    if (baseline === null) {
      void retry();
      return queue;
    }
    pending = false;
    const currentRevision = revision;
    const snapshot = normalizeWritingPreferences(value.value);
    queue = queue.then(async () => {
      try {
        await options.save(snapshot);
        baseline = snapshot;
      } catch (error) {
        if (currentRevision === revision && baseline !== null)
          value.value = baseline;
        options.onError(error);
      }
    });
    return queue;
  }
  function update(patch: Partial<WritingPreferences>) {
    for (const key of Object.keys(patch) as (keyof WritingPreferences)[])
      chosen.add(key);
    value.value = normalizeWritingPreferences({ ...value.value, ...patch });
    revision++;
    pending = true;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(flush, 350);
  }
  return { value, hydrate, update, flush, retry };
}
