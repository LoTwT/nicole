import { Channel } from "mygo-runtime";
import { Workspace, type SearchMatch, type SearchPart, type SearchRequest } from "./mygo";

export type { SearchMatch, SearchPart, SearchRequest };
export interface SearchSummary { files: number; matches: number; truncated: boolean }
export interface WorkspaceSearch { result: Promise<SearchSummary>; close(): void }

export function searchWorkspace(request: SearchRequest, onLine: (part: SearchPart) => void): WorkspaceSearch {
  const parts = new Channel<SearchPart>();
  let donePart: SearchPart | null = null, canceled = false, settled = false;
  let resolveResult!: (summary: SearchSummary) => void, rejectResult!: (reason: unknown) => void;
  const result = new Promise<SearchSummary>((res, rej) => { resolveResult = res; rejectResult = rej; });
  const finish = (part: SearchPart) => {
    if (!settled) { settled = true; resolveResult({ files: part.fileCount ?? 0, matches: part.matchCount ?? 0, truncated: part.truncated === true }); }
  };
  Workspace.search(request, parts)
    .then(() => {
      if (settled) return;
      if (donePart !== null) finish(donePart);
      else if (!canceled) { settled = true; rejectResult(new Error("workspace: search ended without a result")); }
    })
    .catch((error: unknown) => { if (!canceled && !settled) { settled = true; rejectResult(error); } })
    .finally(() => parts.close());
  parts.onmessage = (part) => {
    if (!canceled) {
      if (part.type === "line" && !settled) onLine(part);
      else if (part.type === "done") finish((donePart = part));
    }
  };
  return { result, close() { if (!canceled) { canceled = true; parts.close(); } } };
}
