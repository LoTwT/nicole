import { LanguageDescription, ParseContext } from "@codemirror/language";
import type { Parser } from "@lezer/common";

let cachedLanguages: readonly LanguageDescription[] | null = null;
let loadingLanguages: Promise<readonly LanguageDescription[]> | null = null;

export function getCachedCodeLanguages(): readonly LanguageDescription[] | null {
  return cachedLanguages;
}

export function loadCodeLanguages(): Promise<readonly LanguageDescription[]> {
  if (cachedLanguages) return Promise.resolve(cachedLanguages);
  loadingLanguages ??= import("@codemirror/language-data")
    .then(({ languages }) => {
      cachedLanguages = languages;
      return languages;
    })
    .catch((error) => {
      loadingLanguages = null;
      throw error;
    });
  return loadingLanguages;
}

export function resolveFencedCodeParser(info: string): Parser | null {
  if (!info) return null;
  const name = /\S*/.exec(info)?.[0];
  if (!name || name.toLowerCase() === "mermaid") return null;
  if (!cachedLanguages) {
    return ParseContext.getSkippingParser(
      loadCodeLanguages().then((languages) => {
        const found = LanguageDescription.matchLanguageName(languages, name, true);
        return found ? found.load() : undefined;
      }),
    );
  }
  const found = LanguageDescription.matchLanguageName(cachedLanguages, name, true);
  if (!found) return null;
  return found.support
    ? found.support.language.parser
    : ParseContext.getSkippingParser(found.load());
}
