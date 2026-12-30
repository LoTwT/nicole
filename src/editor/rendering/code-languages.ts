import { LanguageDescription, ParseContext } from "@codemirror/language";
import type { Parser } from "@lezer/common";

let cachedLanguages: readonly LanguageDescription[] | null = null;
let loadingLanguages: Promise<readonly LanguageDescription[]> | null = null;

export const getCachedCodeLanguages = (): readonly LanguageDescription[] | null => cachedLanguages;

export function loadCodeLanguages(): Promise<readonly LanguageDescription[]> {
  if (cachedLanguages) return Promise.resolve(cachedLanguages);
  return (loadingLanguages ??= import("@codemirror/language-data")
    .then(({ languages }) => (cachedLanguages = languages))
    .catch((err) => { loadingLanguages = null; throw err; }));
}

export function resolveFencedCodeParser(info: string): Parser | null {
  const name = /\S+/.exec(info)?.[0];
  if (!name || name.toLowerCase() === "mermaid") return null;
  if (!cachedLanguages) {
    return ParseContext.getSkippingParser(loadCodeLanguages().then((langs) => LanguageDescription.matchLanguageName(langs, name, true)?.load()));
  }
  const found = LanguageDescription.matchLanguageName(cachedLanguages, name, true);
  return found ? (found.support?.language.parser ?? ParseContext.getSkippingParser(found.load())) : null;
}
