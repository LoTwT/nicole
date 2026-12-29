#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_MAX_BYTES = 950_000;
const DEFAULT_MAX_CSS_BYTES = 120_000;
export const LAZY_ONLY_SIGNATURES = [
  { name: "yaml", pattern: /YAMLParseError/ },
  { name: "markdown-it", pattern: /markdown-it/ },
  { name: "DOMPurify", pattern: /DOMPurify/ },
  { name: "katex", pattern: /katex-mathml/ },
  { name: "mermaid", pattern: /mermaidAPI/ },
  { name: "headings-scanner", pattern: /await-label/ },
  { name: "file-preview", pattern: /data-table-preview-grid|data-text-preview-code/ },
  { name: "code-lines", pattern: /gnumakefile|vagrantfile/ },
  { name: "language-data", pattern: /Brainfuck/ },
  { name: "lang-html", pattern: /beforeunload copy cut dragstart/ },
  { name: "lezer-css", pattern: /font-feature-values/ },
  { name: "lezer-javascript", pattern: /PropertyDefinition/ },
  { name: "settings-view", pattern: /data-shortcut-settings|data-settings-code-theme/ },
  { name: "comparison-pane", pattern: /comparison-document/ },
  { name: "format-toolbar", pattern: /data-format-command/ },
  { name: "unused-images-dialog", pattern: /data-unused-images-loading/ },
  { name: "frontmatter-dialog", pattern: /data-frontmatter-dialog/ },
  { name: "table-dialog", pattern: /data-nicole-table-dialog/ },
  { name: "workspace-search", pattern: /data-search-match/ },
  { name: "outline", pattern: /data-outline-heading/ },
];

const REGEX_KEYWORDS = new Set([
  "await",
  "case",
  "default",
  "delete",
  "extends",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);
const STATEMENT_KEYWORDS = new Set(["do", "else", "finally", "try"]);
const CONDITION_KEYWORDS = new Set(["catch", "for", "if", "while", "with"]);

function parsePositiveIntFlag(flag, value) {
  if (value === undefined || value.startsWith("-")) {
    console.error(`ERROR: missing value for ${flag}`);
    process.exit(1);
  }
  if (!/^[1-9]\d*$/.test(value)) {
    console.error(`ERROR: invalid ${flag} value: ${value}`);
    process.exit(1);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    console.error(`ERROR: invalid ${flag} value: ${value}`);
    process.exit(1);
  }
  return parsed;
}

export function parseHtmlAttributes(rawAttrs) {
  const attrs = new Map();
  const attrRe =
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of rawAttrs.matchAll(attrRe)) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attrs.set(name, value);
  }
  return attrs;
}

export function stripLiteralsAndExtractStaticSpecifiers(source) {
  const strings = [];
  const out = [];
  const delimStack = [];
  const pendingBodies = [];
  let topTernaryDepth = 0;
  let regexAllowed = true;
  let stmtStart = true;
  let afterArrow = false;
  let declPrefix = "";
  let exprAsync = false;
  let exprAsyncSawNewline = false;
  let lastWord = "";
  let afterDot = false;
  let afterFor = false;
  let i = 0;

  function isBlockContext() {
    return (
      delimStack.length === 0 ||
      delimStack[delimStack.length - 1].kind === "block"
    );
  }

  function topPending() {
    const top = pendingBodies[pendingBodies.length - 1];
    return top !== undefined && top.depth === delimStack.length
      ? top
      : undefined;
  }

  function prunePendingBodies() {
    while (
      pendingBodies.length > 0 &&
      pendingBodies[pendingBodies.length - 1].depth > delimStack.length
    ) {
      pendingBodies.pop();
    }
  }

  function discardPendingUnlessClassHeritage() {
    const pending = topPending();
    if (
      pending !== undefined &&
      !(pending.kind === "class" && pending.stage === "in-heritage")
    ) {
      pendingBodies.pop();
    }
  }

  function clearPrefixState() {
    afterArrow = false;
    declPrefix = "";
    exprAsync = false;
    exprAsyncSawNewline = false;
  }

  function getTernaryDepth() {
    return delimStack.length > 0
      ? delimStack[delimStack.length - 1].ternaryDepth
      : topTernaryDepth;
  }

  function incTernaryDepth() {
    if (delimStack.length > 0) {
      delimStack[delimStack.length - 1].ternaryDepth++;
    } else {
      topTernaryDepth++;
    }
  }

  function decTernaryDepth() {
    if (delimStack.length > 0) {
      delimStack[delimStack.length - 1].ternaryDepth--;
    } else {
      topTernaryDepth--;
    }
  }

  function resetTernaryDepth() {
    if (delimStack.length > 0) {
      delimStack[delimStack.length - 1].ternaryDepth = 0;
    } else {
      topTernaryDepth = 0;
    }
  }

  function consumeTemplateText() {
    while (i < source.length) {
      const ch = source[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "`") {
        i++;
        out.push("``");
        regexAllowed = false;
        stmtStart = false;
        clearPrefixState();
        lastWord = "";
        afterDot = false;
        afterFor = false;
        return;
      }
      if (ch === "$" && source[i + 1] === "{") {
        i += 2;
        out.push(" ");
        delimStack.push({
          kind: "template",
          closesAsExpr: false,
          ternaryDepth: 0,
        });
        regexAllowed = true;
        stmtStart = false;
        clearPrefixState();
        lastWord = "";
        afterDot = false;
        afterFor = false;
        return;
      }
      i++;
    }
    out.push("``");
    regexAllowed = false;
    stmtStart = false;
    clearPrefixState();
    lastWord = "";
    afterDot = false;
    afterFor = false;
  }

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n" && source[i] !== "\r") {
        i++;
      }
      out.push(" ");
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (
        i < source.length &&
        !(source[i] === "*" && source[i + 1] === "/")
      ) {
        if ((source[i] === "\n" || source[i] === "\r") && exprAsync) {
          exprAsyncSawNewline = true;
        }
        i++;
      }
      i += 2;
      out.push(" ");
      continue;
    }

    if (ch === '"' || ch === "'") {
      discardPendingUnlessClassHeritage();
      const quote = ch;
      i++;
      let raw = "";
      while (i < source.length) {
        const cur = source[i++];
        if (cur === "\\" && i < source.length) {
          raw += cur + source[i++];
          continue;
        }
        if (cur === quote) break;
        raw += cur;
      }
      const idx = strings.length;
      strings.push(raw);
      out.push(`"__NICOLE_STR_${idx}__"`);
      regexAllowed = false;
      stmtStart = false;
      clearPrefixState();
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if (ch === "`") {
      discardPendingUnlessClassHeritage();
      i++;
      consumeTemplateText();
      continue;
    }

    if (ch === "/" && regexAllowed) {
      discardPendingUnlessClassHeritage();
      i++;
      let inCharClass = false;
      while (i < source.length) {
        const cur = source[i];
        if (cur === "\\") {
          i += 2;
          continue;
        }
        if (cur === "\n" || cur === "\r") {
          break;
        }
        if (cur === "[") {
          inCharClass = true;
          i++;
          continue;
        }
        if (cur === "]") {
          inCharClass = false;
          i++;
          continue;
        }
        if (cur === "/" && !inCharClass) {
          i++;
          while (i < source.length && /[A-Za-z]/.test(source[i])) {
            i++;
          }
          break;
        }
        i++;
      }
      out.push("/r/");
      regexAllowed = false;
      stmtStart = false;
      clearPrefixState();
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if (/\s/.test(ch)) {
      if ((ch === "\n" || ch === "\r") && exprAsync) {
        exprAsyncSawNewline = true;
      }
      out.push(ch);
      i++;
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i++;
      while (i < source.length && /[A-Za-z0-9_$]/.test(source[i])) {
        i++;
      }
      const word = source.slice(start, i);
      out.push(word);

      const prevRegexAllowed = regexAllowed;
      const prevStmtStart = stmtStart;
      const prevDeclPrefix = declPrefix;
      const prevExprAsync = exprAsync;
      const prevExprAsyncSawNewline = exprAsyncSawNewline;
      const prevAfterDot = afterDot;
      clearPrefixState();

      const pending = topPending();
      if (pending !== undefined) {
        if (pending.kind === "function") {
          if (
            (pending.stage === "after-keyword" ||
              pending.stage === "after-star") &&
            word !== "function" &&
            word !== "class"
          ) {
            pending.stage = "after-name";
          } else {
            pendingBodies.pop();
          }
        } else if (
          (pending.stage === "after-keyword" ||
            pending.stage === "after-name") &&
          word === "extends"
        ) {
          pending.stage = "in-heritage";
        } else if (
          pending.stage === "after-keyword" &&
          word !== "class" &&
          word !== "function"
        ) {
          pending.stage = "after-name";
        } else if (pending.stage !== "in-heritage") {
          pendingBodies.pop();
        }
      }

      if (prevAfterDot) {
        lastWord = "";
        regexAllowed = false;
        stmtStart = false;
        afterFor = false;
      } else {
        const atDeclPosition =
          prevStmtStart ||
          prevDeclPrefix !== "" ||
          (prevExprAsync ? prevExprAsyncSawNewline : !prevRegexAllowed);
        if (word === "export" && atDeclPosition) {
          declPrefix = "export";
        } else if (word === "default" && prevDeclPrefix === "export") {
          declPrefix = "export-default";
        } else if (word === "async") {
          if (atDeclPosition) {
            declPrefix = "decl-async";
          } else {
            exprAsync = true;
          }
        } else if (word === "function") {
          pendingBodies.push({
            kind: "function",
            isDecl: atDeclPosition,
            depth: delimStack.length,
            stage: "after-keyword",
          });
        } else if (word === "class") {
          pendingBodies.push({
            kind: "class",
            isDecl: atDeclPosition,
            depth: delimStack.length,
            stage: "after-keyword",
          });
        }

        if (STATEMENT_KEYWORDS.has(word)) {
          lastWord = word;
          regexAllowed = true;
          stmtStart = true;
          afterFor = false;
        } else {
          afterFor = lastWord === "for" && word === "await";
          lastWord = word;
          regexAllowed = REGEX_KEYWORDS.has(word);
          stmtStart = false;
        }
      }
      afterDot = false;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      discardPendingUnlessClassHeritage();
      const start = i;
      i++;
      while (i < source.length && /[0-9A-Za-z_]/.test(source[i])) {
        i++;
      }
      out.push(source.slice(start, i));
      regexAllowed = false;
      stmtStart = false;
      clearPrefixState();
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if (ch === "(") {
      const pending = topPending();
      if (pending !== undefined) {
        if (
          pending.kind === "function" &&
          (pending.stage === "after-keyword" ||
            pending.stage === "after-star" ||
            pending.stage === "after-name")
        ) {
          pending.stage = "in-params";
        } else if (
          !(pending.kind === "class" && pending.stage === "in-heritage")
        ) {
          pendingBodies.pop();
        }
      }
      const wasCond = CONDITION_KEYWORDS.has(lastWord) || afterFor;
      delimStack.push({
        kind: "paren",
        closesAsExpr: true,
        wasCond,
        ternaryDepth: 0,
      });
      out.push("(");
      i++;
      regexAllowed = true;
      stmtStart = false;
      clearPrefixState();
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if (ch === ")") {
      let wasCond = false;
      if (
        delimStack.length > 0 &&
        delimStack[delimStack.length - 1].kind === "paren"
      ) {
        wasCond = delimStack.pop().wasCond;
      }
      prunePendingBodies();
      const pending = topPending();
      if (pending?.kind === "function" && pending.stage === "in-params") {
        pending.stage = "after-params";
      }
      out.push(")");
      i++;
      regexAllowed = wasCond;
      stmtStart = wasCond;
      clearPrefixState();
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if (ch === "{") {
      const wasAfterArrow = afterArrow;
      clearPrefixState();
      const pending = topPending();
      if (
        pending !== undefined &&
        ((pending.kind === "function" && pending.stage === "after-params") ||
          pending.kind === "class")
      ) {
        pendingBodies.pop();
        delimStack.push({
          kind: "block",
          closesAsExpr: !pending.isDecl,
          ternaryDepth: 0,
        });
        out.push("{");
        i++;
        regexAllowed = true;
        stmtStart = true;
      } else {
        if (pending !== undefined) {
          pendingBodies.pop();
        }
        const isObjectExpr = regexAllowed && !stmtStart && !wasAfterArrow;
        delimStack.push({
          kind: isObjectExpr ? "object" : "block",
          closesAsExpr: isObjectExpr,
          ternaryDepth: 0,
        });
        out.push("{");
        i++;
        regexAllowed = true;
        stmtStart = !isObjectExpr;
      }
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if (ch === "}") {
      clearPrefixState();
      const top = delimStack[delimStack.length - 1];
      if (top?.kind === "template") {
        delimStack.pop();
        prunePendingBodies();
        i++;
        consumeTemplateText();
        continue;
      }
      const popped =
        top?.kind === "block" || top?.kind === "object"
          ? delimStack.pop()
          : undefined;
      prunePendingBodies();
      const closesAsExpr = popped ? popped.closesAsExpr : false;
      out.push("}");
      i++;
      regexAllowed = !closesAsExpr;
      stmtStart = !closesAsExpr && isBlockContext();
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if (ch === "[") {
      discardPendingUnlessClassHeritage();
      delimStack.push({
        kind: "bracket",
        closesAsExpr: true,
        ternaryDepth: 0,
      });
      out.push("[");
      i++;
      regexAllowed = true;
      stmtStart = false;
      clearPrefixState();
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if (ch === "]") {
      if (
        delimStack.length > 0 &&
        delimStack[delimStack.length - 1].kind === "bracket"
      ) {
        delimStack.pop();
      }
      prunePendingBodies();
      out.push("]");
      i++;
      regexAllowed = false;
      stmtStart = false;
      clearPrefixState();
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if (ch === ";") {
      if (topPending() !== undefined) {
        pendingBodies.pop();
      }
      out.push(";");
      i++;
      regexAllowed = true;
      if (isBlockContext()) {
        stmtStart = true;
        resetTernaryDepth();
      } else {
        stmtStart = false;
      }
      clearPrefixState();
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if (ch === "=" && next === ">") {
      if (topPending() !== undefined) {
        pendingBodies.pop();
      }
      out.push("=>");
      i += 2;
      regexAllowed = true;
      stmtStart = false;
      clearPrefixState();
      afterArrow = true;
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if (ch === "?") {
      if (next === "?") {
        if (topPending() !== undefined) {
          pendingBodies.pop();
        }
        const len = source[i + 2] === "=" ? 3 : 2;
        out.push(source.slice(i, i + len));
        i += len;
        regexAllowed = true;
        stmtStart = false;
      } else if (next === "." && !/[0-9]/.test(source[i + 2] ?? "")) {
        discardPendingUnlessClassHeritage();
        out.push("?.");
        i += 2;
        regexAllowed = false;
        stmtStart = false;
        clearPrefixState();
        afterDot = true;
        lastWord = "";
        afterFor = false;
        continue;
      } else {
        if (topPending() !== undefined) {
          pendingBodies.pop();
        }
        incTernaryDepth();
        out.push("?");
        i++;
        regexAllowed = true;
        stmtStart = false;
      }
      clearPrefixState();
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if (ch === ":") {
      if (topPending() !== undefined) {
        pendingBodies.pop();
      }
      out.push(":");
      i++;
      if (getTernaryDepth() > 0) {
        decTernaryDepth();
        stmtStart = false;
      } else {
        stmtStart = isBlockContext();
      }
      regexAllowed = true;
      clearPrefixState();
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if ((ch === "+" || ch === "-") && next === ch) {
      if (topPending() !== undefined) {
        pendingBodies.pop();
      }
      out.push(ch + ch);
      i += 2;
      stmtStart = false;
      clearPrefixState();
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if (ch === ".") {
      if (next === "." && source[i + 2] === ".") {
        if (topPending() !== undefined) {
          pendingBodies.pop();
        }
        out.push("...");
        i += 3;
        regexAllowed = true;
        stmtStart = false;
        clearPrefixState();
        lastWord = "";
        afterDot = false;
      } else {
        discardPendingUnlessClassHeritage();
        out.push(".");
        i++;
        regexAllowed = false;
        stmtStart = false;
        clearPrefixState();
        lastWord = "";
        afterDot = true;
      }
      afterFor = false;
      continue;
    }

    if (ch === "#") {
      discardPendingUnlessClassHeritage();
      out.push("#");
      i++;
      regexAllowed = false;
      stmtStart = false;
      clearPrefixState();
      lastWord = "";
      afterDot = true;
      afterFor = false;
      continue;
    }

    if (ch === "*" && next !== "=" && next !== "*") {
      const pending = topPending();
      if (pending?.kind === "function" && pending.stage === "after-keyword") {
        pending.stage = "after-star";
      } else if (pending !== undefined) {
        pendingBodies.pop();
      }
      out.push("*");
      i++;
      regexAllowed = true;
      stmtStart = false;
      clearPrefixState();
      lastWord = "";
      afterDot = false;
      afterFor = false;
      continue;
    }

    if (topPending() !== undefined) {
      pendingBodies.pop();
    }
    out.push(ch);
    i++;
    regexAllowed = true;
    stmtStart = false;
    clearPrefixState();
    lastWord = "";
    afterDot = false;
    afterFor = false;
  }

  const stripped = out.join("");
  const patterns = [
    /(?<!\.)\bimport\s*"__NICOLE_STR_(\d+)__"/g,
    /(?<!\.)\bimport(?:\s+[A-Za-z_$][\w$]*(?:\s*,\s*(?:\*\s*as\s+[A-Za-z_$][\w$]*|\{[^};()]*\}))?|\s*\*\s*as\s+[A-Za-z_$][\w$]*|\s*\{[^};()]*\})\s*from\s*"__NICOLE_STR_(\d+)__"/g,
    /(?<!\.)\bexport\s*(?:\*(?:\s*as(?:\s+[A-Za-z_$][\w$]*|\s*"__NICOLE_STR_\d+__"))?|\{[^};()]*\})\s*from\s*"__NICOLE_STR_(\d+)__"/g,
  ];
  const specifiers = [];
  for (const re of patterns) {
    for (const match of stripped.matchAll(re)) {
      const spec = strings[Number(match[1])];
      if (spec !== undefined) {
        specifiers.push(spec);
      }
    }
  }
  return specifiers;
}

function resolveRealPath(targetPath) {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function isDirectExecution() {
  const entryArg = process.argv[1];
  if (!entryArg) return false;
  if (import.meta.url === pathToFileURL(path.resolve(entryArg)).href) {
    return true;
  }
  return (
    resolveRealPath(fileURLToPath(import.meta.url)) ===
    resolveRealPath(entryArg)
  );
}

function runCli() {
  const distDir = path.resolve("dist");
  const indexHtmlPath = path.join(distDir, "index.html");

  let maxBytes = DEFAULT_MAX_BYTES;
  let maxCssBytes = DEFAULT_MAX_CSS_BYTES;
  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg === "--max-bytes") {
      maxBytes = parsePositiveIntFlag("--max-bytes", process.argv[++i]);
    } else if (arg === "--max-css-bytes") {
      maxCssBytes = parsePositiveIntFlag("--max-css-bytes", process.argv[++i]);
    } else {
      console.error(`ERROR: unknown argument: ${arg}`);
      process.exit(1);
    }
  }

  if (!fs.existsSync(indexHtmlPath)) {
    console.error(`ERROR: ${indexHtmlPath} not found; run \`bun run build:web\` first`);
    process.exit(1);
  }

  const html = fs.readFileSync(indexHtmlPath, "utf8");
  const initialRelPaths = new Set();
  const stylesheetRelPaths = new Set();

  for (const match of html.matchAll(/<(script|link)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const tag = match[1].toLowerCase();
    const rawAttrs = match[2].replace(/\/\s*$/, "");
    const attrs = parseHtmlAttributes(rawAttrs);
    if (tag === "script") {
      const src = attrs.get("src");
      if (attrs.get("type")?.toLowerCase() === "module" && src) {
        initialRelPaths.add(src);
      }
    } else if (tag === "link") {
      const href = attrs.get("href");
      if (!href) continue;
      const relTokens = (attrs.get("rel") ?? "")
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
      if (relTokens.includes("modulepreload")) {
        initialRelPaths.add(href);
      }
      if (relTokens.includes("stylesheet")) {
        stylesheetRelPaths.add(href);
      }
    }
  }

  if (initialRelPaths.size === 0) {
    console.error("ERROR: no initial module script found in dist/index.html");
    process.exit(1);
  }

  if (stylesheetRelPaths.size === 0) {
    console.error("ERROR: no entry stylesheet found in dist/index.html");
    process.exit(1);
  }

  const visited = new Map();
  const queue = [];

  function enqueue(filePath) {
    const resolved = path.resolve(filePath);
    if (visited.has(resolved)) return;
    if (!resolved.startsWith(distDir + path.sep)) return;
    if (!fs.existsSync(resolved)) {
      console.error(`ERROR: static entry dependency missing: ${resolved}`);
      process.exit(1);
    }
    const stat = fs.statSync(resolved);
    visited.set(resolved, stat.size);
    queue.push(resolved);
  }

  for (const rel of initialRelPaths) {
    const cleaned = rel.replace(/^\/+/, "");
    enqueue(path.join(distDir, cleaned));
  }

  while (queue.length > 0) {
    const current = queue.shift();
    const source = fs.readFileSync(current, "utf8");
    for (const spec of stripLiteralsAndExtractStaticSpecifiers(source)) {
      if (!spec.startsWith(".") && !spec.startsWith("/")) continue;
      const target = spec.startsWith("/")
        ? path.join(distDir, spec.replace(/^\/+/, ""))
        : path.resolve(path.dirname(current), spec);
      enqueue(target);
    }
  }

  let totalCssBytes = 0;
  for (const rel of stylesheetRelPaths) {
    const resolved = path.resolve(distDir, rel.replace(/^\/+/, ""));
    if (!resolved.startsWith(distDir + path.sep) || !fs.existsSync(resolved)) {
      console.error(`ERROR: entry stylesheet missing: ${resolved}`);
      process.exit(1);
    }
    const bytes = fs.statSync(resolved).size;
    totalCssBytes += bytes;
    console.log(`  ${path.relative(distDir, resolved)}: ${bytes.toLocaleString("en-US")} B`);
  }
  console.log(
    `Entry stylesheet total: ${totalCssBytes.toLocaleString("en-US")} B (${(totalCssBytes / 1000).toFixed(1)} KB) / limit ${maxCssBytes.toLocaleString("en-US")} B`,
  );
  if (totalCssBytes > maxCssBytes) {
    console.error(
      `ERROR: entry stylesheet total (${totalCssBytes} B) exceeds limit (${maxCssBytes} B)`,
    );
    process.exit(1);
  }

  let totalBytes = 0;
  const entries = [...visited.entries()].sort((a, b) => b[1] - a[1]);
  const violations = [];
  for (const [file, bytes] of entries) {
    totalBytes += bytes;
    const rel = path.relative(distDir, file);
    console.log(`  ${rel}: ${bytes.toLocaleString("en-US")} B`);
    const content = fs.readFileSync(file, "utf8");
    for (const { name, pattern } of LAZY_ONLY_SIGNATURES) {
      if (pattern.test(content)) {
        violations.push(`${name} found in static entry chunk ${rel}`);
      }
    }
  }
  console.log(
    `Entry static JS closure: ${totalBytes.toLocaleString("en-US")} B (${(totalBytes / 1000).toFixed(1)} KB) / limit ${maxBytes.toLocaleString("en-US")} B`,
  );

  if (violations.length > 0) {
    for (const violation of violations) {
      console.error(`ERROR: lazy-only dependency leaked into entry closure: ${violation}`);
    }
    process.exit(1);
  }

  const assetsDir = path.join(distDir, "assets");
  const lazyJsFiles = fs
    .readdirSync(assetsDir)
    .filter((name) => name.endsWith(".js"))
    .map((name) => path.resolve(assetsDir, name))
    .filter((full) => !visited.has(full));
  const matchedLazy = new Set();
  for (const lazyFile of lazyJsFiles) {
    const content = fs.readFileSync(lazyFile, "utf8");
    for (const { name, pattern } of LAZY_ONLY_SIGNATURES) {
      if (!matchedLazy.has(name) && pattern.test(content)) {
        matchedLazy.add(name);
      }
    }
  }
  const missingSignatures = LAZY_ONLY_SIGNATURES.filter(
    ({ name }) => !matchedLazy.has(name),
  );
  if (missingSignatures.length > 0) {
    for (const { name } of missingSignatures) {
      console.error(`ERROR: lazy-only signature not found in any lazy JS chunk: ${name}`);
    }
    process.exit(1);
  }

  if (totalBytes > maxBytes) {
    console.error(
      `ERROR: entry static JS closure (${totalBytes} B) exceeds limit (${maxBytes} B)`,
    );
    process.exit(1);
  }
}

if (isDirectExecution()) {
  runCli();
}
