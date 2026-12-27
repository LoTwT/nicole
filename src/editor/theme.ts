import { HighlightStyle } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

export const highlightStyle = HighlightStyle.define([
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  {
    tag: tags.strikethrough,
    textDecoration: "line-through",
    color: "var(--reading-fg-muted)",
  },
  {
    tag: tags.link,
    class: "cm-nicole-link",
    color: "var(--reading-link)",
    textDecoration: "underline",
    textDecorationThickness: "1px",
    textUnderlineOffset: "0.18em",
    textDecorationColor: "color-mix(in srgb, currentColor 50%, transparent)",
  },
  { tag: tags.url, color: "var(--nicole-syntax-mark)" },
  {
    tag: tags.monospace,
    fontFamily: "var(--reading-font-mono)",
    fontSize: "var(--reading-code-font-size, 0.9375em)",
    backgroundColor: "var(--reading-code-bg)",
    borderRadius: "var(--radius-xs)",
    padding: "0.05em 0.25em",
  },
  { tag: tags.processingInstruction, color: "var(--nicole-syntax-mark)" },
  { tag: tags.heading, fontWeight: "700" },
]);

export const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--reading-fg)",
    backgroundColor: "var(--nicole-editor-bg)",
    fontSize: "var(--reading-font-size)",
  },
  ".cm-scroller": {
    fontFamily: "var(--reading-font-body)",
    lineHeight: "var(--reading-line-height)",
    overflow: "auto",
  },
  ".cm-content": {
    width: "100%",
    maxWidth: "var(--reading-measure)",
    minHeight: "100%",
    margin: "0 auto",
    padding: "3rem 2rem 7rem",
    caretColor: "var(--nicole-caret)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-line": { padding: "0" },
  ".cm-nicole-code-line": {
    fontFamily: "var(--reading-font-mono)",
    fontSize: "var(--reading-code-font-size, 0.9375em)",
  },
  ".cm-nicole-code-line span": {
    fontSize: "inherit",
    padding: "0",
  },
  ".cm-nicole-code-line span:not(.cm-searchMatch):not(.cm-searchMatch-selected):not(.cm-selectionMatch):not(.cm-matchingBracket):not(.cm-nonmatchingBracket)":
    { backgroundColor: "transparent" },
  ".cm-panels": { display: "none" },
  "&.cm-editor .cm-content .cm-searchMatch": {
    backgroundColor: "var(--status-warning-bg)",
    outlineWidth: "1px",
    outlineStyle: "solid",
    outlineColor: "var(--status-warning-border)",
    borderRadius: "var(--radius-xs)",
  },
  "&.cm-editor .cm-content .cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "var(--accent-soft)",
    outlineColor: "var(--focus-ring-color)",
  },
  ".cm-nicole-code-bg": {
    backgroundColor: "var(--reading-code-bg)",
  },
  ".cm-nicole-code-bg-start": {
    borderTopLeftRadius: "var(--radius-control)",
    borderTopRightRadius: "var(--radius-control)",
  },
  ".cm-nicole-code-bg-end": {
    borderBottomLeftRadius: "var(--radius-control)",
    borderBottomRightRadius: "var(--radius-control)",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--nicole-caret)",
    borderLeftWidth: "2px",
  },
  "&.cm-editor > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, ::selection":
    {
      backgroundColor: "var(--nicole-selection)",
    },
  ".cm-nicole-h1": {
    fontSize: "var(--reading-scale-h1)",
    lineHeight: "1.25",
    fontWeight: "700",
    padding: "0.6em 0 0.3em",
  },
  ".cm-nicole-h2": {
    fontSize: "var(--reading-scale-h2)",
    lineHeight: "1.3",
    fontWeight: "700",
    padding: "0.5em 0 0.25em",
  },
  ".cm-nicole-h3": {
    fontSize: "var(--reading-scale-h3)",
    lineHeight: "1.35",
    fontWeight: "700",
    padding: "0.4em 0 0.2em",
  },
  ".cm-nicole-h4, .cm-nicole-h5, .cm-nicole-h6": {
    fontSize: "var(--reading-scale-h4)",
    lineHeight: "1.4",
    fontWeight: "700",
    padding: "0.35em 0 0.15em",
  },
  ".cm-nicole-quote": {
    borderLeft: "3px solid var(--nicole-quote-border)",
    paddingLeft: "1rem",
    color: "var(--reading-fg-muted)",
  },
  ".cm-nicole-frontmatter": {
    fontFamily: "var(--reading-font-mono)",
    fontSize: "12.5px",
    lineHeight: "1.5",
    color: "var(--text-muted)",
    borderLeft: "2px solid var(--border-subtle)",
    paddingLeft: "0.75rem",
  },
  ".cm-nicole-frontmatter-start, .cm-nicole-frontmatter-end": {
    color: "var(--nicole-syntax-mark)",
  },
  ".cm-nicole-frontmatter-end": {
    paddingBottom: "0.25rem",
  },
  ".cm-nicole-bullet": {
    display: "inline-block",
    width: "1em",
    color: "var(--nicole-syntax-mark)",
  },
  ".cm-nicole-checkbox": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    position: "relative",
    width: "1em",
    height: "1em",
    margin: "0 0.4em 0 0",
    verticalAlign: "-0.15em",
    border:
      "1.5px solid var(--nicole-checkbox-border, var(--border-strong))",
    borderRadius: "3px",
    backgroundColor: "var(--nicole-checkbox-bg, var(--surface-panel))",
    cursor: "pointer",
    transition: "var(--transition-interactive)",
  },
  ".cm-nicole-checkbox-checked": {
    borderColor: "var(--nicole-checkbox-checked-border, var(--text-accent))",
    backgroundColor: "var(--nicole-checkbox-checked-bg, var(--text-accent))",
  },
  ".cm-nicole-checkbox-input": {
    appearance: "none",
    WebkitAppearance: "none",
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    margin: "0",
    padding: "0",
    border: "0",
    backgroundColor: "transparent",
    cursor: "pointer",
  },
  ".cm-nicole-checkbox-input:focus-visible": {
    outline: "2px solid var(--nicole-checkbox-focus, var(--reading-focus))",
    outlineOffset: "2px",
    borderRadius: "4px",
  },
  ".cm-nicole-checkbox-mark": {
    display: "none",
    boxSizing: "border-box",
    width: "0.3em",
    height: "0.55em",
    borderRight:
      "1.5px solid var(--nicole-checkbox-mark, var(--surface-canvas))",
    borderBottom:
      "1.5px solid var(--nicole-checkbox-mark, var(--surface-canvas))",
    transform: "translateY(-0.08em) rotate(45deg)",
  },
  ".cm-nicole-checkbox-checked .cm-nicole-checkbox-mark": {
    display: "block",
    animation: "nicole-checkbox-mark-in var(--motion-duration-feedback) var(--ease-standard)",
  },
  ".cm-nicole-image": {
    display: "inline-block",
    maxWidth: "100%",
    borderRadius: "var(--radius-control)",
  },
  ".cm-nicole-hr": {
    display: "inline-block",
    width: "100%",
    borderTop: "1px solid var(--reading-rule)",
    verticalAlign: "middle",
  },
  ".cm-tooltip": {
    border: "1px solid var(--border-default)",
    borderRadius: "var(--radius-card)",
    backgroundColor: "var(--surface-elevated)",
    color: "var(--text-primary)",
    boxShadow: "var(--shadow-lg)",
    fontFamily: "var(--font-sans)",
    fontSize: "13px",
    overflow: "hidden",
    animation: "nicole-tooltip-in var(--motion-duration-feedback) var(--ease-standard)",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": {
    fontFamily: "var(--font-sans)",
    padding: "4px",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": {
    padding: "4px 8px",
    borderRadius: "var(--radius-control)",
    color: "var(--text-primary)",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li:hover": {
    backgroundColor: "var(--surface-subtle)",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--nicole-selected-row)",
    color: "var(--text-primary)",
  },
  ".cm-completionDetail": {
    color: "var(--text-muted)",
    fontStyle: "normal",
  },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected] .cm-completionDetail": {
    color: "var(--text-secondary)",
  },
  "@keyframes nicole-checkbox-mark-in": {
    from: {
      opacity: "0",
      transform: "translateY(-0.08em) rotate(45deg) scale(0.8)",
    },
  },
  "@keyframes nicole-tooltip-in": {
    from: { opacity: "0" },
  },
  "@media (prefers-contrast: more)": {
    ".cm-nicole-link": {
      textDecorationColor: "currentColor",
      textDecorationThickness: "0.12em",
    },
  },
  "@media (prefers-reduced-motion: reduce)": {
    ".cm-tooltip, .cm-nicole-checkbox-checked .cm-nicole-checkbox-mark": {
      animation: "none",
    },
    ".cm-nicole-checkbox": {
      transition: "none",
    },
  },
});
