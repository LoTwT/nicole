import type { CompletionContext, CompletionResult, CompletionSource } from "@codemirror/autocomplete";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import { encodeWorkspaceLinkPath, isVisibleWorkspacePath, relativeWorkspaceLinkPath } from "../app/paths";
import { frontmatterEnd } from "./markdown-context";

interface WorkspaceLinkCompletionOptions {
  getSource(): string | null;
  getFiles(): readonly string[];
  getIdentity?(): unknown;
}

const EXCLUDED =
  /^(?:FencedCode|CodeBlock|InlineCode|BlockMath|InlineMath|MathText|MathMark|HTMLBlock|HTMLTag|Comment|CommentBlock|ProcessingInstruction|ProcessingInstructionBlock|Frontmatter|YAMLFrontmatter|CodeText)$/;

const indexedFilesCache = new WeakMap<readonly string[], readonly { readonly file: string; readonly lower: string }[]>();

function indexedWorkspaceFiles(files: readonly string[]) {
  const cached = indexedFilesCache.get(files);
  if (cached !== undefined) return cached;
  const seen = new Set<string>();
  const result: { readonly file: string; readonly lower: string }[] = [];
  for (const file of files) {
    if (!seen.has(file)) {
      seen.add(file);
      if (/\.md$/i.test(file) && !/[\u0000-\u001F\u007F]/.test(file) && isVisibleWorkspacePath(file)) {
        result.push({ file, lower: file.toLocaleLowerCase() });
      }
    }
  }
  indexedFilesCache.set(files, result);
  return result;
}

function excludedContext(context: CompletionContext): boolean {
  if (context.view?.composing || context.view?.compositionStarted || context.state.selection.ranges.length !== 1 || !context.state.selection.main.empty) {
    return true;
  }
  const end = frontmatterEnd(context.state) ?? 0;
  if (end > 0 && context.pos <= end) return true;
  const tree = ensureSyntaxTree(context.state, context.pos, 10);
  if (!tree) return true;
  for (let node = tree.resolveInner(context.pos, -1); node; node = node.parent!) {
    if (EXCLUDED.test(node.name)) return true;
  }
  return false;
}

function escapedAt(value: string, pos: number): boolean {
  let slashes = 0;
  while (pos > 0 && value[--pos] === "\\") slashes++;
  return slashes % 2 === 1;
}

export function createWorkspaceLinkCompletionSource(options: WorkspaceLinkCompletionOptions): CompletionSource {
  return (context: CompletionContext): CompletionResult | null => {
    if (context.state.readOnly || context.view?.state.readOnly) return null;
    const source = options.getSource();
    if (!source) return null;
    const line = context.state.doc.lineAt(context.pos);
    const prefix = line.text.slice(0, context.pos - line.from);
    const wiki = /\[\[([^\[\]\r\n]*)$/.exec(prefix);
    const standard = wiki ? null : /\]\((<?)([^\s<>()]*)$/.exec(prefix);
    const match = wiki ?? standard;
    if (!match || escapedAt(prefix, match.index) || (wiki && prefix[match.index - 1] === "!")) return null;
    const identity = options.getIdentity?.();
    if (excludedContext(context)) return null;
    const from = wiki ? line.from + match.index : context.pos - standard![2]!.length;
    const query = wiki ? wiki[1]! : standard![2]!;
    if (/[#?:]/.test(query)) return null;
    if (!wiki) {
      let blockFrom = line.from;
      for (let node = syntaxTree(context.state).resolveInner(from, -1); node; node = node.parent!) {
        if (/^(?:Paragraph|ATXHeading[1-6]|SetextHeading[12])$/.test(node.name)) { blockFrom = node.from; break; }
      }
      if (context.pos - blockFrom > 64 * 1024 || line.to - blockFrom > 64 * 1024) return null;
      const synthetic = context.state.doc.sliceString(blockFrom, from) + "nicole-completion.md" + (standard![1] ? ">)" : ")") + context.state.doc.sliceString(context.pos, line.to);
      let valid = false;
      markdownLanguage.parser.parse(synthetic).iterate({
        enter(node) {
          if (node.name === "URL" && node.from + blockFrom <= from && node.to + blockFrom > from && (node.node.parent?.name === "Link" || node.node.parent?.name === "Image")) {
            valid = true;
          }
        },
      });
      if (!valid) return null;
    }

    let decodedQuery = query;
    try { decodedQuery = decodeURIComponent(query); } catch {}
    const lowered = decodedQuery.toLocaleLowerCase();
    const checkRel = lowered.startsWith(".");
    const files: string[] = [];
    for (const { file, lower } of indexedWorkspaceFiles(options.getFiles())) {
      if (lower.includes(lowered) || (checkRel && relativeWorkspaceLinkPath(source, file).toLocaleLowerCase().startsWith(lowered))) {
        files.push(file);
        if (files.length >= 100) break;
      }
    }
    const rest = (wiki ? /^[^\[\]\r\n]*/ : /^[^\s<>()]*/).exec(context.state.doc.sliceString(context.pos, line.to))![0];
    return {
      from,
      to: context.pos + rest.length,
      filter: false,
      options: files.map((file) => ({
        label: file,
        type: "text",
        detail: "工作区文件",
        apply(view, _completion, start, end) {
          if (view.state.readOnly || view.composing || view.compositionStarted || options.getSource() !== source || options.getIdentity?.() !== identity || !options.getFiles().includes(file)) {
            return;
          }
          const actualPrefix = wiki ? view.state.sliceDoc(start, start + 2) : view.state.sliceDoc(start - 2, start);
          if (actualPrefix !== (wiki ? "[[" : standard![1] ? "(<" : "](")) return;

          const destination = encodeWorkspaceLinkPath(relativeWorkspaceLinkPath(source, file));
          let to = end, insert = destination;
          if (wiki) {
            if (view.state.sliceDoc(to, to + 2) === "]]") to += 2;
            const label = file.split("/").at(-1)!.replace(/\.md$/i, "").replace(/[!-/:-@[-`{-~]/g, "\\$&");
            insert = `[${label}](${destination})`;
          } else {
            const closing = standard![1] === "<" ? ">)" : ")";
            if (view.state.sliceDoc(to, to + closing.length) !== closing && !/^(?:\s+["'(]|[>)])/.test(view.state.sliceDoc(to, to + 2))) {
              insert += closing;
            }
          }
          view.dispatch({ changes: { from: start, to, insert }, selection: { anchor: start + insert.length }, userEvent: "input.complete" });
        },
      })),
    };
  };
}

export const workspaceLinkCompletion = (options: WorkspaceLinkCompletionOptions): Extension =>
  EditorState.languageData.of(() => [{ autocomplete: createWorkspaceLinkCompletionSource(options) }]);
