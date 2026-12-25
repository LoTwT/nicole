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
  for (const char of text) {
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
