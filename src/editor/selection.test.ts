// @ts-expect-error
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { EditorHandle } from "./index";
import { compareSpecificity, cssSpecificity, mountEditor } from "./test-helpers";

interface Candidate {
  value: string;
  specificity: [number, number, number];
  selector: string;
  important: boolean;
}

interface MatchedRule {
  value: string;
  selector: string;
  important: boolean;
}

function rulesFor(target: Element, pseudoClass = false): MatchedRule[] {
  const matches: MatchedRule[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    for (const rule of Array.from(sheet.cssRules)) {
      if (!("selectorText" in rule)) continue;
      const cssRule = rule as CSSStyleRule;
      const { style } = cssRule;
      for (const selector of cssRule.selectorText.split(",")) {
        const trimmed = selector.trim();
        if (
          (pseudoClass && !trimmed.includes("::selection")) ||
          (!pseudoClass &&
            (!trimmed.includes(".cm-selectionBackground") ||
              trimmed.includes("::") ||
              !target.matches(trimmed)))
        ) {
          continue;
        }
        const value =
          style.getPropertyValue("background-color") || style.getPropertyValue("background");
        if (!value) continue;
        matches.push({
          value,
          selector: trimmed,
          important:
            style.getPropertyPriority("background-color") === "important" ||
            style.getPropertyPriority("background") === "important",
        });
      }
    }
  }
  return matches;
}

function selectionCandidates(editor: EditorHandle, focused: boolean): Candidate[] {
  const host = document.createElement("div");
  host.className = `${editor.view.dom.className}${focused ? " cm-focused" : ""}`;
  host.innerHTML =
    '<div class="cm-scroller"><div class="cm-selectionLayer"><div class="cm-selectionBackground"></div></div></div>';
  document.body.append(host);
  try {
    const target = host.querySelector<HTMLElement>(".cm-selectionBackground")!;
    return rulesFor(target).map((rule) => ({
      ...rule,
      specificity: cssSpecificity(rule.selector),
    }));
  } finally {
    host.remove();
  }
}

function winningCandidate(editor: EditorHandle, focused: boolean): Candidate {
  let winner: Candidate | null = null;
  for (const candidate of selectionCandidates(editor, focused)) {
    if (winner === null || compareSpecificity(candidate.specificity, winner.specificity) >= 0) {
      winner = candidate;
    }
  }
  if (winner === null) throw new Error("no selection rule matched");
  return winner;
}

function mountInTheme(theme: "light" | "dark") {
  if (theme === "dark") document.documentElement.classList.add("dark");
  return mountEditor({ doc: "选中的文字\n", mode: "live" });
}

describe("editor selection color", () => {
  for (const theme of ["light", "dark"] as const) {
    it(`outranks CodeMirror's focused base rule in ${theme}`, () => {
      const editor = mountInTheme(theme);
      const focused = selectionCandidates(editor, true);
      const base = focused.find((candidate) => candidate.value.startsWith("rgb(215, 212, 240"));
      expect(base).toBeDefined();
      const winner = winningCandidate(editor, true);
      expect(winner.value).toBe("var(--nicole-selection)");
      expect(winner.important).toBe(false);
    });

    it(`outranks the unfocused base rule in ${theme}`, () => {
      const editor = mountInTheme(theme);
      const winner = winningCandidate(editor, false);
      expect(winner.value).toBe("var(--nicole-selection)");
      expect(winner.important).toBe(false);
    });

    it(`keeps the native ::selection fallback in ${theme}`, () => {
      const editor = mountInTheme(theme);
      const target = editor.view.contentDOM.querySelector(".cm-line")!;
      const native = rulesFor(target, true).filter(
        (rule) => rule.value === "var(--nicole-selection)" && !rule.important,
      );
      expect(native.some((rule) => /^\S+ ::selection$/.test(rule.selector.trim()))).toBe(true);
    });
  }
});

describe("selection variables", () => {
  const styleCss = readFileSync("src/style.css", "utf8");
  const themeColors = readFileSync(
    "node_modules/@ayingott/theme/src/foundation/colors.css",
    "utf8",
  );

  interface CascadeRule {
    value: string;
    selector: string;
    specificity: [number, number, number];
    important: boolean;
    order: number;
  }

  function mediaIsActive(conditions: string[]): boolean {
    return conditions.every((condition) => {
      const query = condition.trim().toLowerCase();
      return query === "" || query === "all" || query === "screen" || query.includes("screen");
    });
  }

  function selectionVariableRules(): CascadeRule[] {
    const style = document.createElement("style");
    style.textContent = styleCss.replace(/^@import[^;]+;\s*$/gm, "");
    document.head.append(style);
    try {
      const rules: CascadeRule[] = [];
      let order = 0;
      const visit = (ruleList: CSSRuleList, media: string[]) => {
        for (const rule of Array.from(ruleList)) {
          if ("selectorText" in rule) {
            const cssRule = rule as CSSStyleRule;
            const matchingSelectors = cssRule.selectorText
              .split(",")
              .map((selector) => selector.trim())
              .filter((selector) => document.documentElement.matches(selector));
            const value = cssRule.style.getPropertyValue("--nicole-selection");
            if (matchingSelectors.length > 0 && value) {
              matchingSelectors.sort((a, b) =>
                compareSpecificity(cssSpecificity(a), cssSpecificity(b)),
              );
              const best = matchingSelectors.at(-1)!;
              rules.push({
                value,
                selector: best,
                specificity: cssSpecificity(best),
                important: cssRule.style.getPropertyPriority("--nicole-selection") === "important",
                order: order++,
              });
            }
            continue;
          }
          if ("cssRules" in rule) {
            const mediaRule = rule as CSSMediaRule;
            const condition = mediaRule.conditionText ?? "";
            if (mediaIsActive([...media, condition])) {
              visit(mediaRule.cssRules, [...media, condition]);
            }
            order++;
          }
        }
      };
      visit(style.sheet!.cssRules, []);
      return rules.filter((rule) => rule.selector);
    } finally {
      style.remove();
    }
  }

  function winningSelectionRule(): CascadeRule {
    let winner: CascadeRule | null = null;
    for (const rule of selectionVariableRules()) {
      if (
        winner === null ||
        (rule.important !== winner.important
          ? rule.important
          : compareSpecificity(rule.specificity, winner.specificity) >= 0)
      ) {
        winner = rule;
      }
    }
    if (winner === null) throw new Error("no --nicole-selection rule matched");
    return winner;
  }

  const normalized = (value: string) => value.replace(/\s+/g, "");

  it("uses lavender-200 on Paper and lavender-900 on Ink through the cascade", () => {
    document.documentElement.classList.remove("dark");
    const light = winningSelectionRule();
    expect(normalized(light.value)).toBe("var(--reading-selection,var(--color-lavender-200))");
    expect(light.important).toBe(false);

    document.documentElement.classList.add("dark");
    const dark = winningSelectionRule();
    expect(normalized(dark.value)).toBe("var(--reading-selection,var(--color-lavender-900))");
    expect(dark.important).toBe(false);

    expect(themeColors).toMatch(/--color-lavender-200:\s*#ded4ff;/);
    expect(themeColors).toMatch(/--color-lavender-900:\s*#3d345d;/);
  });

  it("does not bypass the editor theme with !important", () => {
    expect(styleCss).not.toMatch(
      /(?:\.cm-selectionBackground|::selection)[^{}]*\{[^}]*background[^;}]*!important/,
    );
  });
});
