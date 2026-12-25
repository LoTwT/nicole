import { isolateHistory } from "@codemirror/commands";

import type { CommandDefinition } from "./types";

export interface SnippetDefinition {
  readonly id: string;
  readonly label: string;
  readonly body: string;
}

const VARIABLE = /\{\{(date|cursor)\}\}/g;

export function localDateStamp(date: Date = new Date()): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function expandSnippet(
  body: string,
  date: Date = new Date(),
): { text: string; cursor: number } {
  const stamp = localDateStamp(date);
  let text = "";
  let cursor: number | null = null;
  let last = 0;

  for (const match of body.matchAll(VARIABLE)) {
    const index = match.index ?? 0;
    text += body.slice(last, index);
    if (match[1] === "date") {
      text += stamp;
    } else if (cursor === null) {
      cursor = text.length;
    }
    last = index + match[0].length;
  }
  text += body.slice(last);
  return { text, cursor: cursor ?? text.length };
}

export function createSnippetCommands(
  snippets: readonly SnippetDefinition[],
): CommandDefinition[] {
  return snippets.map((snippet) => ({
    id: snippet.id,
    label: snippet.label,
    group: "insert",
    scope: "editor",
    inSlashMenu: true,
    requiresWorkspace: true,
    requiresActiveMarkdown: true,
    run(context) {
      const target = context.view;
      if (target === null) return false;
      const { text, cursor } = expandSnippet(snippet.body);
      const range = target.state.selection.main;
      target.dispatch({
        changes: { from: range.from, to: range.to, insert: text },
        selection: { anchor: range.from + cursor },
        userEvent: "input.format",
        annotations: isolateHistory.of("full"),
      });
      return true;
    },
  }));
}
