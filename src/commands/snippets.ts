import { isolateHistory } from "@codemirror/commands";
import type { CommandDefinition } from "./types";

const VARIABLE = /\{\{(date|cursor)\}\}/g;

export const localDateStamp = (d: Date = new Date()): string =>
  `${String(d.getFullYear()).padStart(4, "0")}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function expandSnippet(body: string, date: Date = new Date()): { text: string; cursor: number } {
  const stamp = localDateStamp(date);
  let text = "", last = 0;
  let cursor: number | null = null;
  for (const match of body.matchAll(VARIABLE)) {
    const idx = match.index ?? 0;
    text += body.slice(last, idx);
    if (match[1] === "date") text += stamp;
    else cursor ??= text.length;
    last = idx + match[0].length;
  }
  text += body.slice(last);
  return { text, cursor: cursor ?? text.length };
}

export const createSnippetCommands = (snippets: readonly { readonly id: string; readonly label: string; readonly body: string }[]): CommandDefinition[] =>
  snippets.map((snippet) => ({
    id: snippet.id, label: snippet.label, group: "insert", scope: "editor",
    inSlashMenu: true, requiresWorkspace: true, requiresActiveMarkdown: true,
    run({ view }) {
      if (!view) return false;
      const { text, cursor } = expandSnippet(snippet.body);
      const range = view.state.selection.main;
      view.dispatch({
        changes: { from: range.from, to: range.to, insert: text },
        selection: { anchor: range.from + cursor },
        userEvent: "input.format",
        annotations: isolateHistory.of("full"),
      });
      return true;
    },
  }));
