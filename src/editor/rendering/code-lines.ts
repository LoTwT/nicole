import { LanguageDescription } from "@codemirror/language";
import { getCachedCodeLanguages, loadCodeLanguages } from "./code-languages";
import { MAX_HIGHLIGHT_CHARS, escapeHtml, throwIfAborted, walkHighlightedSpans } from "./text-utils";

const FILENAME_LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  ".prettierrc": "json", ".eslintrc": "json", ".stylelintrc": "json", ".oxfmtrc.json": "json", ".oxlintrc.json": "json",
  dockerfile: "dockerfile", containerfile: "dockerfile",
  makefile: "makefile", gnumakefile: "makefile", justfile: "makefile",
  gemfile: "ruby", rakefile: "ruby", brewfile: "ruby", vagrantfile: "ruby",
};

const EXTENSION_LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  jsonc: "json", json5: "json", mts: "typescript", cts: "typescript",
  mjs: "javascript", cjs: "javascript", zsh: "shell", bash: "shell", sh: "shell",
  svelte: "html", astro: "html", tf: "hcl", hcl: "hcl",
};

function resolveLanguageForFilename(languages: readonly LanguageDescription[], filename: string): LanguageDescription | null {
  const base = filename.split("/").pop() ?? filename;
  const lower = base.toLowerCase();
  const alias = FILENAME_LANGUAGE_ALIASES[lower];
  if (alias) return LanguageDescription.matchLanguageName(languages, alias, true);
  const byFile = LanguageDescription.matchFilename(languages, base);
  if (byFile) return byFile;
  const dot = lower.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = lower.slice(dot + 1);
  return LanguageDescription.matchLanguageName(languages, EXTENSION_LANGUAGE_ALIASES[ext] ?? ext, true);
}

export async function highlightCodeLines(
  source: string,
  filename: string,
  signal?: AbortSignal,
): Promise<{ language: string | null; lines: string[]; highlighted: boolean }> {
  throwIfAborted(signal);
  const rawLines = source.split("\n");
  let description: LanguageDescription | null = null;
  const plain = () => ({ language: description?.name ?? null, lines: rawLines.map(escapeHtml), highlighted: false });

  try {
    const languages = getCachedCodeLanguages() ?? (await loadCodeLanguages());
    throwIfAborted(signal);
    description = resolveLanguageForFilename(languages, filename);
    if (!description || source.length > MAX_HIGHLIGHT_CHARS || rawLines.length > 5_000 || rawLines.some((l) => l.length > 4_000)) {
      return plain();
    }
    const support = await description.load();
    throwIfAborted(signal);
    const out: string[][] = [[]];
    const openTagCache = new Map<string, string>();
    const appendText = (text: string, classes?: string) => {
      let open = "";
      if (classes) openTagCache.set(classes, (open = openTagCache.get(classes) ?? `<span class="${escapeHtml(classes)}">`));
      for (let start = 0; ; ) {
        const nl = text.indexOf("\n", start);
        const slice = nl === -1 ? (start === 0 ? text : text.slice(start)) : text.slice(start, nl);
        if (slice) out[out.length - 1]!.push(classes ? `${open}${escapeHtml(slice)}</span>` : escapeHtml(slice));
        if (nl === -1) return;
        out.push([]);
        start = nl + 1;
      }
    };
    return walkHighlightedSpans(support.language.parser.parse(source), source, appendText)
      ? { language: description.name, lines: out.map((parts) => parts.join("")), highlighted: true }
      : plain();
  } catch {
    throwIfAborted(signal);
    return plain();
  }
}
