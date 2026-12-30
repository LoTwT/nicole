import { stripCssComments } from "../editor/rendering/text-utils";
import { countWords, countWordsWithBreakdown } from "./word-count";

export const READING_TYPOGRAPHY_LIMITS = {
  fontSize: { default: 18, min: 12, max: 36 },
  lineHeight: { default: 1.7, min: 1.2, max: 2.4 },
  contentWidth: { default: 65, min: 40, max: 100 },
} as const;

export function clampReadingTypography(key: keyof typeof READING_TYPOGRAPHY_LIMITS, value: number | undefined): number {
  const { default: fb, min, max } = READING_TYPOGRAPHY_LIMITS[key];
  return typeof value === "number" && Number.isFinite(value) && value !== 0 ? Math.min(max, Math.max(min, value)) : fb;
}

export interface WritingPreferences {
  focusMode: boolean; typewriterMode: boolean; cjkTypography: boolean;
  fontSize: number; lineHeight: number; contentWidth: number;
  keybindings: Record<string, string>; customCss: string;
}

export const defaultWritingTypographyPreferences = () => ({
  focusMode: false, typewriterMode: false, cjkTypography: true,
  fontSize: READING_TYPOGRAPHY_LIMITS.fontSize.default,
  lineHeight: READING_TYPOGRAPHY_LIMITS.lineHeight.default,
  contentWidth: READING_TYPOGRAPHY_LIMITS.contentWidth.default,
});
export const defaultWritingPreferences = (): WritingPreferences => ({
  ...defaultWritingTypographyPreferences(), keybindings: {}, customCss: "",
});

export const normalizeWritingPreferences = (v?: Partial<WritingPreferences> | null): WritingPreferences => ({
  focusMode: v?.focusMode === true, typewriterMode: v?.typewriterMode === true, cjkTypography: v?.cjkTypography !== false,
  fontSize: clampReadingTypography("fontSize", v?.fontSize),
  lineHeight: clampReadingTypography("lineHeight", v?.lineHeight),
  contentWidth: clampReadingTypography("contentWidth", v?.contentWidth),
  keybindings: v?.keybindings && typeof v.keybindings === "object" && !Array.isArray(v.keybindings)
    ? Object.fromEntries(Object.entries(v.keybindings).filter(([id, k]) => /^[a-z][a-z0-9.-]{0,79}$/.test(id) && typeof k === "string" && k.length <= 80))
    : {},
  customCss: typeof v?.customCss === "string" ? v.customCss : "",
});

const ALLOWED_PROPERTIES =
  /^(?:color|background-color|font(?:-family|-size|-weight|-style|-variant)?|line-height|letter-spacing|word-spacing|text-(?:align|decoration|indent|transform|shadow)|border(?:-(?:top|right|bottom|left))?(?:-color|-width|-style|-radius)?|padding(?:-(?:top|right|bottom|left))?|margin(?:-(?:top|right|bottom|left))?|--[a-z][a-z0-9-]*)$/i;
const UNSAFE_READING_CSS = /@|url\s*\(|(?:-webkit-)?image-set\s*\(|\bimage\s*\(|expression\s*\(|javascript:|\\|<|>/i;
const SIMPLE_COMPOUND_SELECTOR =
  /^(?:[a-zA-Z][a-zA-Z0-9-]*|(?:[.#][a-zA-Z_-][a-zA-Z0-9_-]*|::?[a-zA-Z][a-zA-Z0-9-]*))(?:[.#][a-zA-Z_-][a-zA-Z0-9_-]*|::?[a-zA-Z][a-zA-Z0-9-]*)*$/;

const isValidReadingSelector = (s: string): boolean =>
  Boolean(s && !/:(?:root|scope|host)\b/i.test(s)) && s.split(/\s+/).every((p) => SIMPLE_COMPOUND_SELECTOR.test(p));

function hasBalancedCss(value: string, checkDelimiters = false): boolean {
  let quote = 0;
  const stack: number[] = [];
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i);
    if (quote !== 0) {
      if (ch === 10 || ch === 13 || ch === 12) return false;
      if (ch === quote) quote = 0;
    } else if (ch === 34 || ch === 39) quote = ch;
    else if (checkDelimiters) {
      if (ch === 40 || ch === 91) stack.push(ch === 40 ? 41 : 93);
      else if ((ch === 41 || ch === 93) && stack.pop() !== ch) return false;
    }
  }
  return quote === 0 && stack.length === 0;
}

export function compileReadingCSS(source: string): { css: string; error: string | null } {
  const fail = (error: string) => ({ css: "", error });
  if (new TextEncoder().encode(source).length > 20000) return fail("自定义 CSS 不能超过 20 KB");
  const clean = stripCssComments(source, " ").trim();
  if (/[<>\\]/.test(source) || UNSAFE_READING_CSS.test(clean) || (source.includes("/*") && UNSAFE_READING_CSS.test(stripCssComments(source, "")))) {
    return fail("不支持外部资源、at-rule、转义或复杂选择器");
  }
  if (!hasBalancedCss(clean)) return fail("引号未闭合，请检查自定义 CSS");
  if (!clean) return { css: "", error: null };
  const rules: string[] = [];
  let cursor = 0;
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (clean.slice(cursor, match.index).trim() !== "") return fail("请输入完整的 CSS 规则，不支持嵌套");
    cursor = (match.index ?? 0) + match[0].length;
    const selectorText = match[1]!.trim();
    if (!selectorText) return fail("请输入完整的 CSS 规则，不支持嵌套");
    const selectors = selectorText.split(",").map((v) => v.trim());
    if (selectors.some((v) => !isValidReadingSelector(v))) return fail("选择器只支持标签、类名、ID 和简单后代");
    const declarations = match[2]!.split(";").map((v) => v.trim()).filter(Boolean);
    for (const decl of declarations) {
      if (!hasBalancedCss(decl)) return fail("引号未闭合，请检查自定义 CSS");
      const colon = decl.indexOf(":");
      const propName = colon > 0 ? decl.slice(0, colon).trim() : "", propValue = colon > 0 ? decl.slice(colon + 1).trim() : "";
      if (!propName || !propValue || !ALLOWED_PROPERTIES.test(propName) || !hasBalancedCss(propValue, true)) {
        return fail("仅支持文字、颜色、边框和间距属性");
      }
    }
    rules.push(`${selectors.map((s) => `[data-nicole-reading] ${s}`).join(",")} { ${declarations.join(";")} }`);
  }
  return clean.slice(cursor).trim() !== "" ? fail("请输入完整的 CSS 规则，不支持嵌套") : { css: rules.join("\n"), error: null };
}

export interface WritingDocumentStatistics { readonly words: number; readonly minutes: number }
export function writingDocumentStatistics(text: string): WritingDocumentStatistics {
  const { words, cjk } = countWordsWithBreakdown(text);
  return { words, minutes: words === 0 ? 0 : Math.max(1, Math.ceil(cjk / 250 + (words - cjk) / 200)) };
}
export const writingStatisticsForSelection = (base: WritingDocumentStatistics, selection = "") => ({
  words: base.words, selectedWords: selection.length > 0 ? countWords(selection) : 0, hasSelection: selection.length > 0, minutes: base.minutes,
});
export const writingStatistics = (text: string, selection = "") => writingStatisticsForSelection(writingDocumentStatistics(text), selection);
