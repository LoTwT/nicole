import type { Input } from "@lezer/common";
import { tags } from "@lezer/highlight";
import type { Element, MarkdownConfig } from "@lezer/markdown";

let advancingInput: Input | null = null;

export function continuationStart(text: string, prefix: string): number | null {
  if (!text.trim() && !prefix.includes(">")) return text.length;
  let at = 0;
  for (let i = 0; i < prefix.length; ) {
    if (prefix[i] === ">") {
      let extra = 0;
      while (text[at] === " " && extra++ < 3) at++;
      if (text[at++] !== ">") return null;
      if (prefix[++i] === " ") {
        if (text[at] === " " || text[at] === "\t") at++;
        i++;
      }
    } else {
      const start = i;
      while (prefix[i] === " ") i++;
      let width = 0;
      while (width < i - start && (text[at] === " " || text[at] === "\t")) width += text[at++] === "\t" ? 4 - (width % 4) : 1;
      if (width < i - start) return null;
    }
  }
  return at;
}

export function continuationPrefix(prefix: string): string {
  let col = 0;
  return prefix.replace(/./g, (ch) => {
    const w = ch === "\t" ? 4 - (col % 4) : 1;
    col += w;
    return ch === ">" ? ">" : " ".repeat(w);
  });
}

export function inlineMathEnd(text: string, from: number): number | null {
  if (text[from] !== "$" || text[from + 1] === "$" || (from > 0 && text[from - 1] === "$") || !text[from + 1] || /\s/.test(text[from + 1]!)) {
    return null;
  }
  const limit = Math.min(text.length, from + 20_000);
  for (let end = from + 1; end < limit; end++) {
    const ch = text[end];
    if (ch === "\n") return null;
    if (ch === "\\") end++;
    else if (ch === "$" && !/\s/.test(text[end - 1]!) && text[end + 1] !== "$" && !/[0-9]/.test(text[end + 1] ?? "")) return end + 1;
  }
  return null;
}

const FRONTMATTER_OPENING_LINE = /^(?:\uFEFF)?---[ \t]*\r?$/;
const FRONTMATTER_CLOSING_LINE = /^(?:---|\.\.\.)[ \t]*\r?$/;

function findFrontmatterClosing(input: Input, startOffset: number) {
  let lineFrom = startOffset, buffer = "", bufferStart = startOffset;
  while (lineFrom <= input.length) {
    let localPos = lineFrom - bufferStart;
    let nl = buffer.indexOf("\n", localPos);
    while (nl === -1 && bufferStart + buffer.length < input.length) {
      const readFrom = bufferStart + buffer.length;
      const chunk = input.read(readFrom, Math.min(input.length, readFrom + 16_384));
      if (!chunk) break;
      buffer = buffer.slice(localPos) + chunk;
      bufferStart = lineFrom;
      localPos = 0;
      nl = buffer.indexOf("\n", 0);
    }
    const lineEnd = nl === -1 ? bufferStart + buffer.length : bufferStart + nl;
    const c0 = buffer.charCodeAt(localPos);
    if ((c0 === 45 || c0 === 46) && FRONTMATTER_CLOSING_LINE.test(buffer.slice(localPos, lineEnd - bufferStart))) {
      return { closingLineFrom: lineFrom, closingLineEnd: lineEnd };
    }
    if (nl === -1) return null;
    lineFrom = lineEnd + 1;
  }
  return null;
}

const wrapAdvancingInput: NonNullable<MarkdownConfig["wrap"]> = (parse, input) => ({
  get parsedPos() { return parse.parsedPos; },
  get stoppedAt() { return parse.stoppedAt; },
  stopAt: (pos) => parse.stopAt(pos),
  advance() {
    if (advancingInput === input) return parse.advance();
    const prev = advancingInput;
    advancingInput = input;
    try { return parse.advance(); } finally { advancingInput = prev; }
  },
});

export const frontmatterMarkdown: MarkdownConfig = {
  wrap: wrapAdvancingInput,
  defineNodes: [{ name: "Frontmatter", block: true }],
  parseBlock: [{
    name: "Frontmatter",
    before: "HorizontalRule",
    parse(cx, line) {
      const nextLineFrom = line.text.length + 1;
      if (cx.lineStart !== 0 || cx.depth !== 1 || !FRONTMATTER_OPENING_LINE.test(line.text) || !advancingInput || nextLineFrom > advancingInput.length) {
        return false;
      }
      const closing = findFrontmatterClosing(advancingInput, nextLineFrom);
      if (!closing) return false;
      while (cx.nextLine()) if (cx.lineStart === closing.closingLineFrom) break;
      cx.addElement(cx.elt("Frontmatter", 0, closing.closingLineEnd));
      cx.nextLine();
      return true;
    },
  }],
};

export const mathMarkdown: MarkdownConfig = {
  wrap: wrapAdvancingInput,
  defineNodes: [
    { name: "InlineMath", style: tags.special(tags.string) },
    { name: "BlockMath", block: true, style: tags.special(tags.string) },
    { name: "MathMark", style: tags.processingInstruction },
    "MathText",
  ],
  parseInline: [{
    name: "InlineMath",
    after: "Escape",
    parse(cx, next, pos) {
      if (next !== 36) return -1;
      const end = inlineMathEnd(cx.text, pos - cx.offset);
      if (end === null) return -1;
      const to = cx.offset + end;
      return cx.addElement(cx.elt("InlineMath", pos, to, [
        cx.elt("MathMark", pos, pos + 1),
        cx.elt("MathText", pos + 1, to - 1),
        cx.elt("MathMark", to - 1, to),
      ]));
    },
  }],
  parseBlock: [{
    name: "BlockMath",
    before: "FencedCode",
    parse(cx, line) {
      if (line.indent - line.baseIndent > 3 || line.text.slice(line.pos, line.pos + 2) !== "$$") return false;
      const from = cx.lineStart + line.pos;
      const rest = line.text.slice(line.pos + 2);
      const sameLine = rest.lastIndexOf("$$");
      if (sameLine >= 0 && rest.slice(sameLine + 2).trim() === "") {
        const close = from + 2 + sameLine;
        if (close + 2 - from > 20_000) return false;
        cx.addElement(cx.elt("BlockMath", from, close + 2, [
          cx.elt("MathMark", from, from + 2), cx.elt("MathText", from + 2, close), cx.elt("MathMark", close, close + 2),
        ]));
        cx.nextLine();
        return true;
      }
      if (rest.trim() !== "" || !advancingInput) return false;
      const input = advancingInput;
      const nextLineFrom = cx.lineStart + line.text.length + 1, spanLimit = from + 20_000;
      if (nextLineFrom > spanLimit || nextLineFrom > input.length) return false;
      const readLimit = Math.min(input.length, spanLimit + 1);
      const following = input.read(nextLineFrom, readLimit).split("\n");
      const prefix = continuationPrefix(line.text.slice(0, line.basePos));
      let closingLineFrom = nextLineFrom, close = -1;
      for (let i = 0; i < following.length; i++) {
        const text = following[i]!;
        if (closingLineFrom + text.length > spanLimit || (i === following.length - 1 && readLimit < input.length)) break;
        const start = continuationStart(text, prefix);
        if (start === null) return false;
        if (/^ {0,3}\$\$[ \t]*\r?$/.test(text.slice(start))) { close = closingLineFrom + text.indexOf("$$", start); break; }
        closingLineFrom += text.length + 1;
      }
      if (close < 0) return false;
      const children: Element[] = [cx.elt("MathMark", from, from + 2)];
      let textFrom = from + 2, textTo = cx.lineStart + line.text.length;
      const flush = () => { if (textTo > textFrom) children.push(cx.elt("MathText", textFrom, textTo)); };
      const appendText = (start: number, end: number) => {
        if (start > textTo) { flush(); textFrom = start; }
        textTo = end;
      };
      while (cx.nextLine()) {
        appendText(cx.lineStart - 1, cx.lineStart);
        if (line.markers.length) {
          flush();
          children.push(...line.markers);
          textFrom = textTo = cx.lineStart + line.basePos;
        }
        if (cx.lineStart === closingLineFrom) { appendText(cx.lineStart + line.basePos, close); break; }
        appendText(cx.lineStart + line.basePos, cx.lineStart + line.text.length);
      }
      flush();
      children.push(cx.elt("MathMark", close, close + 2));
      cx.addElement(cx.elt("BlockMath", from, close + 2, children));
      cx.nextLine();
      return true;
    },
  }],
};

const CALLOUT_LABELS: Readonly<Record<string, string>> = {
  note: "笔记", info: "信息", tip: "提示", important: "重要",
  warning: "警告", caution: "注意", danger: "危险", success: "成功",
  question: "问题", example: "示例", quote: "引用", abstract: "摘要",
  summary: "摘要", todo: "待办", bug: "问题", failure: "失败",
};

export function calloutHeading(text: string) {
  const match = /^\[!([a-z]+)\]([+-])?(?:[ \t]+(.*))?$/i.exec(text);
  if (!match) return null;
  const type = match[1]!.toLowerCase();
  const known = Object.hasOwn(CALLOUT_LABELS, type);
  return {
    type: known ? type : "note",
    label: known ? CALLOUT_LABELS[type]! : type,
    title: match[3] ?? "",
    markerLength: match[1]!.length + 3 + (match[2] ? 1 : 0),
    fold: (match[2] as "+" | "-" | undefined) ?? null,
  };
}
