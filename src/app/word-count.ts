const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;
const COMBINING_MARK = /\p{M}/u;

export interface WordCountBreakdown {
  readonly words: number;
  readonly cjk: number;
}

export function countWordsWithBreakdown(text: string): WordCountBreakdown {
  let words = 0;
  let cjk = 0;
  let inRun = false;
  const length = text.length;
  for (let i = 0; i < length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      if (
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a) ||
        (code >= 0x30 && code <= 0x39)
      ) {
        if (!inRun) {
          words += 1;
          inRun = true;
        }
      } else {
        inRun = false;
      }
      continue;
    }
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0xac00 && code <= 0xd7a3)
    ) {
      words += 1;
      cjk += 1;
      inRun = false;
      continue;
    }
    if (
      (code >= 0x3000 && code <= 0x3004) ||
      (code >= 0x3008 && code <= 0x301f) ||
      (code >= 0xff01 && code <= 0xff0f) ||
      (code >= 0xff1a && code <= 0xff20) ||
      (code >= 0xff3b && code <= 0xff40) ||
      (code >= 0xff5b && code <= 0xff65)
    ) {
      inRun = false;
      continue;
    }
    let char: string;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        char = text.slice(i, i + 2);
        i += 1;
      } else {
        char = text[i]!;
      }
    } else {
      char = text[i]!;
    }
    if (CJK.test(char)) {
      words += 1;
      cjk += 1;
      inRun = false;
      continue;
    }
    if (LETTER_OR_NUMBER.test(char)) {
      if (!inRun) {
        words += 1;
        inRun = true;
      }
      continue;
    }
    if (COMBINING_MARK.test(char)) {
      continue;
    }
    inRun = false;
  }
  return { words, cjk };
}

export function countWords(text: string): number {
  return countWordsWithBreakdown(text).words;
}

export function describeWordDifference(
  recovered: string,
  disk: string,
): string {
  const difference = countWords(recovered) - countWords(disk);
  if (difference > 0) {
    return `多 ${difference} 字`;
  }
  if (difference < 0) {
    return `少 ${-difference} 字`;
  }
  return "字数相同";
}
