const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;
const COMBINING_MARK = /\p{M}/u;

export interface WordCountBreakdown { readonly words: number; readonly cjk: number }

export function countWordsWithBreakdown(text: string): WordCountBreakdown {
  let words = 0, cjk = 0, inRun = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      const alnum = (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || (code >= 0x30 && code <= 0x39);
      if (alnum && !inRun) words++;
      inRun = alnum;
    } else if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf) || (code >= 0xac00 && code <= 0xd7a3)) {
      words++; cjk++; inRun = false;
    } else if (
      (code >= 0x3000 && code <= 0x3004) || (code >= 0x3008 && code <= 0x301f) ||
      (code >= 0xff01 && code <= 0xff0f) || (code >= 0xff1a && code <= 0xff20) ||
      (code >= 0xff3b && code <= 0xff40) || (code >= 0xff5b && code <= 0xff65)
    ) {
      inRun = false;
    } else {
      let char = text[i]!;
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) { char = text.slice(i, i + 2); i++; }
      }
      if (CJK.test(char)) { words++; cjk++; inRun = false; }
      else if (LETTER_OR_NUMBER.test(char)) { if (!inRun) words++; inRun = true; }
      else if (!COMBINING_MARK.test(char)) inRun = false;
    }
  }
  return { words, cjk };
}

export const countWords = (text: string): number => countWordsWithBreakdown(text).words;
export function describeWordDifference(recovered: string, disk: string): string {
  const diff = countWords(recovered) - countWords(disk);
  return diff > 0 ? `多 ${diff} 字` : diff < 0 ? `少 ${-diff} 字` : "字数相同";
}
