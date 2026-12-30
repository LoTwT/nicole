#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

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

function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

function parsePositiveIntFlag(flag, value) {
  if (value === undefined || value.startsWith("-")) fail(`missing value for ${flag}`);
  const parsed = /^[1-9]\d*$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) fail(`invalid ${flag} value: ${value}`);
  return parsed;
}

export function parseHtmlAttributes(rawAttrs) {
  const attrs = new Map();
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of rawAttrs.matchAll(attrRe)) {
    attrs.set(match[1].toLowerCase(), match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
}

export function stripLiteralsAndExtractStaticSpecifiers(source) {
  const sf = ts.createSourceFile("chunk.js", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const specs = [];
  for (const stmt of sf.statements) {
    if (
      (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      specs.push(stmt.moduleSpecifier.text);
    }
  }
  return specs;
}

function isDirectExecution() {
  const entryArg = process.argv[1];
  if (!entryArg) return false;
  if (import.meta.url === pathToFileURL(path.resolve(entryArg)).href) return true;
  const real = (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  return real(fileURLToPath(import.meta.url)) === real(entryArg);
}

function runCli() {
  const distDir = path.resolve("dist");
  const indexHtmlPath = path.join(distDir, "index.html");
  let maxBytes = DEFAULT_MAX_BYTES;
  let maxCssBytes = DEFAULT_MAX_CSS_BYTES;
  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg === "--max-bytes") maxBytes = parsePositiveIntFlag("--max-bytes", process.argv[++i]);
    else if (arg === "--max-css-bytes") maxCssBytes = parsePositiveIntFlag("--max-css-bytes", process.argv[++i]);
    else fail(`unknown argument: ${arg}`);
  }
  if (!fs.existsSync(indexHtmlPath)) fail(`${indexHtmlPath} not found; run \`bun run build:web\` first`);

  const html = fs.readFileSync(indexHtmlPath, "utf8");
  const initialRelPaths = new Set();
  const stylesheetRelPaths = new Set();
  for (const match of html.matchAll(/<(script|link)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const tag = match[1].toLowerCase();
    const attrs = parseHtmlAttributes(match[2].replace(/\/\s*$/, ""));
    if (tag === "script" && attrs.get("type")?.toLowerCase() === "module" && attrs.get("src")) {
      initialRelPaths.add(attrs.get("src"));
    } else if (tag === "link" && attrs.get("href")) {
      const rels = (attrs.get("rel") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      if (rels.includes("modulepreload")) initialRelPaths.add(attrs.get("href"));
      if (rels.includes("stylesheet")) stylesheetRelPaths.add(attrs.get("href"));
    }
  }
  if (initialRelPaths.size === 0) fail("no initial module script found in dist/index.html");
  if (stylesheetRelPaths.size === 0) fail("no entry stylesheet found in dist/index.html");

  const visited = new Map();
  const queue = [];
  const enqueue = (filePath) => {
    const resolved = path.resolve(filePath);
    if (visited.has(resolved) || !resolved.startsWith(distDir + path.sep)) return;
    if (!fs.existsSync(resolved)) fail(`static entry dependency missing: ${resolved}`);
    visited.set(resolved, fs.statSync(resolved).size);
    queue.push(resolved);
  };
  for (const rel of initialRelPaths) enqueue(path.join(distDir, rel.replace(/^\/+/, "")));
  while (queue.length > 0) {
    const current = queue.shift();
    for (const spec of stripLiteralsAndExtractStaticSpecifiers(fs.readFileSync(current, "utf8"))) {
      if (!spec.startsWith(".") && !spec.startsWith("/")) continue;
      enqueue(spec.startsWith("/") ? path.join(distDir, spec.replace(/^\/+/, "")) : path.resolve(path.dirname(current), spec));
    }
  }

  let totalCssBytes = 0;
  for (const rel of stylesheetRelPaths) {
    const resolved = path.resolve(distDir, rel.replace(/^\/+/, ""));
    if (!resolved.startsWith(distDir + path.sep) || !fs.existsSync(resolved)) fail(`entry stylesheet missing: ${resolved}`);
    const bytes = fs.statSync(resolved).size;
    totalCssBytes += bytes;
    console.log(`  ${path.relative(distDir, resolved)}: ${bytes.toLocaleString("en-US")} B`);
  }
  console.log(`Entry stylesheet total: ${totalCssBytes.toLocaleString("en-US")} B (${(totalCssBytes / 1000).toFixed(1)} KB) / limit ${maxCssBytes.toLocaleString("en-US")} B`);
  if (totalCssBytes > maxCssBytes) fail(`entry stylesheet total (${totalCssBytes} B) exceeds limit (${maxCssBytes} B)`);

  let totalBytes = 0;
  const violations = [];
  for (const [file, bytes] of [...visited.entries()].sort((a, b) => b[1] - a[1])) {
    totalBytes += bytes;
    const rel = path.relative(distDir, file);
    console.log(`  ${rel}: ${bytes.toLocaleString("en-US")} B`);
    const content = fs.readFileSync(file, "utf8");
    for (const { name, pattern } of LAZY_ONLY_SIGNATURES) {
      if (pattern.test(content)) violations.push(`${name} found in static entry chunk ${rel}`);
    }
  }
  console.log(`Entry static JS closure: ${totalBytes.toLocaleString("en-US")} B (${(totalBytes / 1000).toFixed(1)} KB) / limit ${maxBytes.toLocaleString("en-US")} B`);
  if (violations.length > 0) {
    for (const v of violations) console.error(`ERROR: lazy-only dependency leaked into entry closure: ${v}`);
    process.exit(1);
  }

  const assetsDir = path.join(distDir, "assets");
  const matchedLazy = new Set();
  for (const name of fs.readdirSync(assetsDir)) {
    if (!name.endsWith(".js")) continue;
    const full = path.resolve(assetsDir, name);
    if (visited.has(full)) continue;
    const content = fs.readFileSync(full, "utf8");
    for (const sig of LAZY_ONLY_SIGNATURES) {
      if (!matchedLazy.has(sig.name) && sig.pattern.test(content)) matchedLazy.add(sig.name);
    }
  }
  const missing = LAZY_ONLY_SIGNATURES.filter(({ name }) => !matchedLazy.has(name));
  if (missing.length > 0) {
    for (const { name } of missing) console.error(`ERROR: lazy-only signature not found in any lazy JS chunk: ${name}`);
    process.exit(1);
  }
  if (totalBytes > maxBytes) fail(`entry static JS closure (${totalBytes} B) exceeds limit (${maxBytes} B)`);
}

if (isDirectExecution()) runCli();
