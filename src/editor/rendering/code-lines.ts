import { highlightTree } from "@lezer/highlight";
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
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

function resolveLanguageForFilename(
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
    if (ext === "jsonc" || ext === "json5") {
      return LanguageDescription.matchLanguageName(languages, "json", true);
    }
    if (ext === "mts" || ext === "cts") {
      return LanguageDescription.matchLanguageName(
        languages,
        "typescript",
        true,
      );
    }
    if (ext === "mjs" || ext === "cjs") {
      return LanguageDescription.matchLanguageName(
        languages,
        "javascript",
        true,
      );
    }
    if (ext === "zsh" || ext === "bash" || ext === "sh") {
      return LanguageDescription.matchLanguageName(languages, "shell", true);
    }
    if (ext === "svelte" || ext === "astro") {
      return LanguageDescription.matchLanguageName(languages, "html", true);
    }
    if (ext === "tf" || ext === "hcl") {
      return LanguageDescription.matchLanguageName(languages, "hcl", true);
    }
    return LanguageDescription.matchLanguageName(languages, ext, true);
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
  const description = resolveLanguageForFilename(filename);
  const plain = () => ({
    language: description?.name ?? null,
    lines: rawLines.map((line) => escapeHtml(line)),
    highlighted: false,
  });

  if (
    !description ||
    source.length > MAX_HIGHLIGHT_CHARS ||
    rawLines.length > MAX_HIGHLIGHT_LINES ||
    rawLines.some((line) => line.length > MAX_HIGHLIGHT_LINE_LENGTH)
  ) {
    return plain();
  }

  try {
    const support = await description.load();
    throwIfAborted(signal);
    const out: string[] = [""];
    const appendText = (text: string, classes?: string) => {
      const parts = text.split("\n");
      for (let index = 0; index < parts.length; index++) {
        const segment = parts[index]!;
        if (segment.length > 0) {
          out[out.length - 1] += classes
            ? `<span class="${escapeHtml(classes)}">${escapeHtml(segment)}</span>`
            : escapeHtml(segment);
        }
        if (index < parts.length - 1) {
          out.push("");
        }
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
      lines: out,
      highlighted: true,
    };
  } catch {
    throwIfAborted(signal);
    return plain();
  }
}
