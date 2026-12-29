import { highlightTree } from "@lezer/highlight";
import { LanguageDescription } from "@codemirror/language";
import { getCachedCodeLanguages, loadCodeLanguages } from "./code-languages";
import {
  MAX_HIGHLIGHT_CHARS,
  MAX_HIGHLIGHT_SPANS,
  codeHighlighters,
  escapeHtml,
  throwIfAborted,
} from "./text-utils";

const MAX_HIGHLIGHT_LINES = 5_000;
const MAX_HIGHLIGHT_LINE_LENGTH = 4_000;

const FILENAME_LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  ".prettierrc": "json",
  ".eslintrc": "json",
  ".stylelintrc": "json",
  ".oxfmtrc.json": "json",
  ".oxlintrc.json": "json",
  dockerfile: "dockerfile",
  containerfile: "dockerfile",
  makefile: "makefile",
  gnumakefile: "makefile",
  justfile: "makefile",
  gemfile: "ruby",
  rakefile: "ruby",
  brewfile: "ruby",
  vagrantfile: "ruby",
};

const EXTENSION_LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  jsonc: "json",
  json5: "json",
  mts: "typescript",
  cts: "typescript",
  mjs: "javascript",
  cjs: "javascript",
  zsh: "shell",
  bash: "shell",
  sh: "shell",
  svelte: "html",
  astro: "html",
  tf: "hcl",
  hcl: "hcl",
};

function resolveLanguageForFilename(
  languages: readonly LanguageDescription[],
  filename: string,
): LanguageDescription | null {
  const base = filename.split("/").pop() ?? filename;
  const lower = base.toLowerCase();
  const alias = FILENAME_LANGUAGE_ALIASES[lower];
  if (alias) {
    return LanguageDescription.matchLanguageName(languages, alias, true);
  }
  const byFile = LanguageDescription.matchFilename(languages, base);
  if (byFile) return byFile;
  const dot = lower.lastIndexOf(".");
  if (dot > 0) {
    const ext = lower.slice(dot + 1);
    return LanguageDescription.matchLanguageName(
      languages,
      EXTENSION_LANGUAGE_ALIASES[ext] ?? ext,
      true,
    );
  }
  return null;
}

export async function highlightCodeLines(
  source: string,
  filename: string,
  signal?: AbortSignal,
): Promise<{
  language: string | null;
  lines: string[];
  highlighted: boolean;
}> {
  throwIfAborted(signal);
  const rawLines = source.split("\n");
  let description: LanguageDescription | null = null;
  const plain = () => ({
    language: description?.name ?? null,
    lines: rawLines.map((line) => escapeHtml(line)),
    highlighted: false,
  });

  try {
    const languages = getCachedCodeLanguages() ?? (await loadCodeLanguages());
    throwIfAborted(signal);
    description = resolveLanguageForFilename(languages, filename);
    if (
      !description ||
      source.length > MAX_HIGHLIGHT_CHARS ||
      rawLines.length > MAX_HIGHLIGHT_LINES ||
      rawLines.some((line) => line.length > MAX_HIGHLIGHT_LINE_LENGTH)
    ) {
      return plain();
    }
    const support = await description.load();
    throwIfAborted(signal);
    const out: string[][] = [[]];
    const openTagCache = new Map<string, string>();
    const openTagFor = (classes: string) => {
      let tag = openTagCache.get(classes);
      if (tag === undefined) {
        tag = `<span class="${escapeHtml(classes)}">`;
        openTagCache.set(classes, tag);
      }
      return tag;
    };
    const appendText = (text: string, classes?: string) => {
      const open = classes ? openTagFor(classes) : "";
      const close = classes ? "</span>" : "";
      let start = 0;
      for (;;) {
        const nl = text.indexOf("\n", start);
        if (nl === -1) {
          if (start < text.length) {
            const segment = escapeHtml(start === 0 ? text : text.slice(start));
            out[out.length - 1]!.push(classes ? open + segment + close : segment);
          }
          return;
        }
        if (nl > start) {
          const segment = escapeHtml(text.slice(start, nl));
          out[out.length - 1]!.push(classes ? open + segment + close : segment);
        }
        out.push([]);
        start = nl + 1;
      }
    };

    let cursor = 0;
    let spans = 0;
    let exceeded = false;
    highlightTree(
      support.language.parser.parse(source),
      codeHighlighters,
      (from, to, classes) => {
        if (exceeded) return;
        spans += 1;
        if (spans > MAX_HIGHLIGHT_SPANS) {
          exceeded = true;
          return;
        }
        if (from > cursor) {
          appendText(source.slice(cursor, from));
        }
        appendText(source.slice(from, to), classes);
        cursor = to;
      },
    );
    if (exceeded) {
      return plain();
    }
    if (cursor < source.length) {
      appendText(source.slice(cursor));
    }
    return {
      language: description.name,
      lines: out.map((parts) => parts.join("")),
      highlighted: true,
    };
  } catch {
    throwIfAborted(signal);
    return plain();
  }
}
