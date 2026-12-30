import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { ChangeSpec, EditorState, Line, TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { openLinkEditorEffect } from "../editor/link-editor";
import { editTableAtCursor } from "../editor/tables";
import { localDateStamp } from "./snippets";
import type { CommandDefinition, CommandTarget } from "./types";

interface InlineFormat { node: string; mark: string; marker: string }
export interface FormatToolbarState { readonly active: ReadonlySet<string>; readonly paragraph: string }
export const EMPTY_FORMAT_TOOLBAR_STATE: FormatToolbarState = { active: new Set<string>(), paragraph: "format.paragraph" };

const INLINE_NODE_TO_COMMAND = new Map<string, string>([
  ["StrongEmphasis", "format.bold"], ["Emphasis", "format.italic"],
  ["Strikethrough", "format.strikethrough"], ["InlineCode", "format.inline-code"], ["Link", "format.link"],
]);
const CODE_BLOCK_NODES = new Set(["FencedCode", "CodeBlock"]);
const INLINE_FORMATS = {
  bold: { node: "StrongEmphasis", mark: "EmphasisMark", marker: "**" },
  italic: { node: "Emphasis", mark: "EmphasisMark", marker: "*" },
  strikethrough: { node: "Strikethrough", mark: "StrikethroughMark", marker: "~~" },
  code: { node: "InlineCode", mark: "CodeMark", marker: "`" },
} satisfies Record<string, InlineFormat>;

function dispatchFormat(target: CommandTarget, spec: TransactionSpec) {
  const full = isolateHistory.of("full");
  const annotations = spec.annotations ? (Array.isArray(spec.annotations) ? [full, ...spec.annotations] : [full, spec.annotations]) : full;
  target.dispatch({ ...spec, userEvent: "input.format", annotations });
}

function findAncestor(state: EditorState, pos: number, name: string) {
  let node = syntaxTree(state).resolveInner(pos, 1);
  while (node.parent && node.name !== name) node = node.parent;
  return node.name === name ? node : null;
}

export function formatToolbarStateFor(state: EditorState): FormatToolbarState {
  const range = state.selection.main;
  const probe = range.empty ? range.head : range.from;
  const tree = ensureSyntaxTree(state, probe, 20) ?? syntaxTree(state);
  const active = new Set<string>();
  let inCodeBlock = false;
  for (let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(probe, 1); node; node = node.parent) {
    const cmd = INLINE_NODE_TO_COMMAND.get(node.name);
    if (cmd) active.add(cmd);
    if (CODE_BLOCK_NODES.has(node.name)) inCodeBlock = true;
  }
  if (inCodeBlock) active.add("format.code-block");

  let paragraph = "format.paragraph";
  if (!inCodeBlock) {
    const p = parseLinePrefix(state.doc.lineAt(probe).text);
    if (p.kind === "heading" && p.headingLevel <= 3) active.add((paragraph = `format.heading-${p.headingLevel}`));
    else if (p.kind === "bullet") active.add("format.bullet-list");
    else if (p.kind === "ordered") active.add("format.ordered-list");
    else if (p.kind === "task") active.add("format.task-list");
    if (p.quote !== "") active.add("format.quote");
  }
  return { active, paragraph };
}

function toggleInline(view: CommandTarget, fmt: InlineFormat): boolean {
  const range = view.state.selection.main;
  const marks = findAncestor(view.state, range.from, fmt.node)?.getChildren(fmt.mark) ?? [];
  const first = marks[0], last = marks[marks.length - 1];
  if (first && last && first !== last) {
    dispatchFormat(view, { changes: [{ from: first.from, to: first.to }, { from: last.from, to: last.to }] });
    return true;
  }
  const len = fmt.marker.length;
  dispatchFormat(
    view,
    range.empty
      ? { changes: { from: range.from, insert: fmt.marker + fmt.marker }, selection: { anchor: range.from + len } }
      : {
          changes: [{ from: range.from, insert: fmt.marker }, { from: range.to, insert: fmt.marker }],
          selection: { anchor: range.from + len, head: range.to + len },
        },
  );
  return true;
}

interface LinePrefix {
  indent: string; quote: string; marker: string;
  kind: "none" | "heading" | "bullet" | "ordered" | "task";
  headingLevel: number; rest: string;
}

function parseLinePrefix(text: string): LinePrefix {
  const indent = /^[ \t]*/.exec(text)?.[0] ?? "";
  let rest = text.slice(indent.length), quote = "";
  for (let m: RegExpExecArray | null; (m = /^>[ \t]?/.exec(rest)); ) { quote += m[0]; rest = rest.slice(m[0].length); }
  const h = /^(#{1,6})(?:[ \t]+|$)/.exec(rest);
  if (h) return { indent, quote, marker: h[0], kind: "heading", headingLevel: h[1]!.length, rest: rest.slice(h[0].length) };
  const b = /^([-*+])([ \t]+)(?:(\[[ xX]\])([ \t]+))?/.exec(rest);
  if (b) return { indent, quote, marker: b[0], kind: b[3] ? "task" : "bullet", headingLevel: 0, rest: rest.slice(b[0].length) };
  const o = /^(\d{1,9}[.)])([ \t]+)/.exec(rest);
  if (o) return { indent, quote, marker: o[0], kind: "ordered", headingLevel: 0, rest: rest.slice(o[0].length) };
  return { indent, quote, marker: "", kind: "none", headingLevel: 0, rest };
}

const withPrefix = (p: LinePrefix, marker: string) => `${p.indent}${p.quote}${marker}${p.rest}`;

function replaceLines(view: CommandTarget, build: (prefix: LinePrefix, index: number) => string): boolean {
  const { state } = view;
  const lines = new Map<number, Line>();
  for (const r of state.selection.ranges) {
    const endPos = r.empty || r.to === r.from ? r.head : Math.max(r.from, r.to - 1);
    const end = state.doc.lineAt(endPos).number;
    for (let n = state.doc.lineAt(r.from).number; n <= end; n++) {
      const line = state.doc.line(n);
      lines.set(line.from, line);
    }
  }
  const changes: ChangeSpec[] = [];
  [...lines.values()].sort((a, b) => a.from - b.from).forEach((line, i) => {
    const next = build(parseLinePrefix(line.text), i);
    if (next !== line.text) changes.push({ from: line.from, to: line.to, insert: next });
  });
  if (!changes.length) return false;
  const changeSet = state.changes(changes);
  dispatchFormat(view, { changes: changeSet, selection: state.selection.map(changeSet, 1) });
  return true;
}

function toggleCodeBlock(view: CommandTarget): boolean {
  const { state } = view;
  const range = state.selection.main;
  const probe = range.empty ? range.head : Math.max(range.from, range.to - 1);
  const marks = findAncestor(state, probe, "FencedCode")?.getChildren("CodeMark") ?? [];
  const opening = marks[0], closing = marks[marks.length - 1];
  if (opening && closing && opening !== closing) {
    const drop = (l: { from: number; to: number }): ChangeSpec =>
      l.to < state.doc.length ? { from: l.from, to: l.to + 1, insert: "" } : { from: Math.max(0, l.from - 1), to: l.to, insert: "" };
    const changeSet = state.changes([drop(state.doc.lineAt(opening.from)), drop(state.doc.lineAt(closing.from))]);
    dispatchFormat(view, { changes: changeSet, selection: state.selection.map(changeSet, 1) });
    return true;
  }
  if (range.empty) {
    const line = state.doc.lineAt(range.head);
    if (!line.text.trim()) {
      dispatchFormat(view, { changes: { from: line.from, to: line.to, insert: "```\n\n```" }, selection: { anchor: line.from + 3 } });
      return true;
    }
  }
  const firstLine = state.doc.lineAt(range.from), lastLine = state.doc.lineAt(Math.max(range.from, range.to - 1));
  dispatchFormat(view, {
    changes: { from: firstLine.from, to: lastLine.to, insert: `\`\`\`\n${state.sliceDoc(firstLine.from, lastLine.to)}\n\`\`\`` },
    selection: { anchor: range.from + 4, head: range.to + 4 },
  });
  return true;
}

const selFor = (base: number, tpl: string, sel?: { anchor: number; head?: number }, off = 0) =>
  !sel ? { anchor: base + off + tpl.length } : { anchor: base + off + sel.anchor, head: sel.head === undefined ? undefined : base + off + sel.head };

function insertTemplate(view: CommandTarget, tpl: string, mode: "inline" | "block" = "inline", sel?: { anchor: number; head?: number }) {
  const range = view.state.selection.main;
  let from = range.empty ? range.head : range.from, to = range.empty ? range.head : range.to, nl = false;
  if (range.empty && mode === "block") {
    const line = view.state.doc.lineAt(range.head);
    if (!line.text.trim()) {
      dispatchFormat(view, { changes: { from: line.from, to: line.to, insert: tpl }, selection: selFor(line.from, tpl, sel) });
      return;
    }
    from = to = line.to;
    nl = true;
  }
  dispatchFormat(view, { changes: { from, to, insert: nl ? `\n${tpl}` : tpl }, selection: selFor(from, tpl, sel, nl ? 1 : 0) });
}

const textRange = (tpl: string, needle: string) => ({ anchor: tpl.indexOf(needle), head: tpl.indexOf(needle) + needle.length });
const insertInline = (v: CommandTarget, tpl: string, needle?: string) => insertTemplate(v, tpl, "inline", needle ? textRange(tpl, needle) : undefined);
const insertBlock = (v: CommandTarget, tpl: string, sel?: { anchor: number; head?: number }) => insertTemplate(v, tpl, "block", sel);
const TABLE_TPL = "| 列 1 | 列 2 |\n| --- | --- |\n|  |  |";

type EditorCmdMeta = Omit<CommandDefinition, "id" | "label" | "group" | "scope" | "run">;
const editorCmd = (id: string, label: string, group: CommandDefinition["group"], run: (v: CommandTarget) => boolean | void, meta: EditorCmdMeta = {}): CommandDefinition => ({
  id, label, group, scope: "editor", ...meta, run: ({ view }) => (view ? run(view) !== false : false),
});

export const formatCommands: readonly CommandDefinition[] = [
  ...(
    [
      ["format.bold", "加粗", INLINE_FORMATS.bold, "jiacu bold", "bold", "Mod-b"],
      ["format.italic", "斜体", INLINE_FORMATS.italic, "xieti italic", "italic", "Mod-i"],
      ["format.strikethrough", "删除线", INLINE_FORMATS.strikethrough, "shanchuxian strike strikethrough", "strikethrough", "Shift-Mod-x"],
      ["format.inline-code", "行内代码", INLINE_FORMATS.code, "hangneidaima code", "code", "Mod-e"],
    ] as const
  ).map(([id, label, fmt, pinyin, icon, key]) => editorCmd(id, label, "inline", (v) => toggleInline(v, fmt), { pinyin, icon, keys: [{ key }] })),
  editorCmd("format.paragraph", "正文", "paragraph", (v) => replaceLines(v, (p) => withPrefix(p, p.kind === "heading" ? "" : p.marker)), { pinyin: "zhengwen body paragraph text", icon: "pilcrow" }),
  ...([1, 2, 3] as const).map((level) =>
    editorCmd(`format.heading-${level}`, `标题 ${level}`, "paragraph",
      (v) => replaceLines(v, (p) => withPrefix(p, p.kind === "heading" && p.headingLevel === level ? "" : `${"#".repeat(level)} `)),
      { pinyin: `biaoti heading h${level}`, icon: `heading-${level}`, glyph: `H${level}`, keys: [{ key: `Mod-${level}` }], inSlashMenu: true }),
  ),
  ...(
    [
      ["format.bullet-list", "无序列表", "bullet", "wuxuliebiao bullet list", "list", "•", "Shift-Mod-8"],
      ["format.ordered-list", "有序列表", "ordered", "youxuliebiao ordered list", "list-ordered", "1.", "Shift-Mod-7"],
      ["format.task-list", "任务项", "task", "renwuxiang task todo checkbox", "list-todo", "☐", "Shift-Mod-9"],
    ] as const
  ).map(([id, label, kind, pinyin, icon, glyph, key]) =>
    editorCmd(id, label, "paragraph",
      (v) => replaceLines(v, (p, i) => withPrefix(p, p.kind === kind ? "" : kind === "ordered" ? `${i + 1}. ` : kind === "task" ? "- [ ] " : "- ")),
      { pinyin, icon, glyph, keys: [{ key }], inSlashMenu: true }),
  ),
  ...(
    [
      ["format.quote", "引用", "paragraph", (v: CommandTarget) => replaceLines(v, (p) => (p.quote ? `${p.indent}${p.marker}${p.rest}` : withPrefix(p, `> ${p.marker}`))), { pinyin: "yinyong quote blockquote", icon: "quote", glyph: "❝", keys: [{ key: "Shift-Mod-." }], inSlashMenu: true }],
      ["format.code-block", "代码块", "paragraph", toggleCodeBlock, { pinyin: "daimakuai code block", icon: "square-code", glyph: "```", keys: [{ key: "Shift-Mod-c" }], inSlashMenu: true }],
      ["insert.horizontal-rule", "分割线", "block", (v: CommandTarget) => insertBlock(v, "---"), { pinyin: "fengexian divider horizontal rule", glyph: "—", inSlashMenu: true }],
      ["insert.table", "表格", "block", (v: CommandTarget) => insertBlock(v, TABLE_TPL, textRange(TABLE_TPL, "列 1")), { pinyin: "biaoge table", icon: "table", glyph: "▦", inSlashMenu: true }],
      ["format.edit-table", "编辑表格", "block", (v: CommandTarget) => (v instanceof EditorView ? editTableAtCursor(v) : false), { pinyin: "bianji biaoge edit table", icon: "table", keys: [{ key: "Alt-Enter" }] }],
      ["insert.callout", "Callout", "block", (v: CommandTarget) => insertBlock(v, "> [!note]\n> "), { pinyin: "callout biaozhu", glyph: "!", inSlashMenu: true }],
      ["insert.math", "公式", "block", (v: CommandTarget) => insertBlock(v, "$$\n\n$$", { anchor: 3 }), { pinyin: "gongshi math latex formula", glyph: "∑", inSlashMenu: true }],
      ["insert.mermaid", "Mermaid", "block", (v: CommandTarget) => insertBlock(v, "```mermaid\n\n```", { anchor: 11 }), { pinyin: "mermaid tu diagram", glyph: "◇", inSlashMenu: true }],
      ["insert.image", "图片", "block", (v: CommandTarget) => insertInline(v, "![](图片路径)", "图片路径"), { pinyin: "tupian image picture", icon: "image", glyph: "▧", inSlashMenu: true }],
      ["format.link", "链接", "inline", (v: CommandTarget) => void v.dispatch({ effects: openLinkEditorEffect.of(null) }), { pinyin: "lianjie link", icon: "link", glyph: "↗", keys: [{ key: "Mod-k" }], inSlashMenu: true }],
      ["insert.date", "日期", "insert", (v: CommandTarget) => insertInline(v, localDateStamp(new Date())), { pinyin: "riqi date today", glyph: "日", inSlashMenu: true }],
      ["insert.file-link", "链接到文件", "block", (v: CommandTarget) => insertInline(v, "[文件名](相对路径)", "文件名"), { pinyin: "lianjiedaowenjian link file", glyph: "文件", inSlashMenu: true }],
    ] as readonly [string, string, CommandDefinition["group"], (v: CommandTarget) => boolean | void, EditorCmdMeta][]
  ).map(([id, label, group, run, meta]) => editorCmd(id, label, group, run, meta)),
];
