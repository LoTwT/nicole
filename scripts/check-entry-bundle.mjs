#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const DEFAULT_MAX_BYTES = 950_000;
const LAZY_ONLY_SIGNATURES = [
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
  { name: "lezer-javascript", pattern: /PropertyDefinition/ },
  { name: "settings-view", pattern: /data-shortcut-settings|data-settings-code-theme/ },
  { name: "comparison-pane", pattern: /comparison-document/ },
  { name: "format-toolbar", pattern: /data-format-command/ },
  { name: "unused-images-dialog", pattern: /data-unused-images-loading/ },
  { name: "frontmatter-dialog", pattern: /data-frontmatter-dialog/ },
  { name: "workspace-search", pattern: /data-search-match/ },
  { name: "outline", pattern: /data-outline-heading/ },
];
const distDir = path.resolve("dist");
const indexHtmlPath = path.join(distDir, "index.html");

let maxBytes = DEFAULT_MAX_BYTES;
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === "--max-bytes" && process.argv[i + 1]) {
    maxBytes = Number.parseInt(process.argv[++i], 10);
    if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
      console.error(`ERROR: invalid --max-bytes value: ${process.argv[i]}`);
      process.exit(1);
    }
  }
}

if (!fs.existsSync(indexHtmlPath)) {
  console.error(`ERROR: ${indexHtmlPath} not found; run \`bun run build:web\` first`);
  process.exit(1);
}

const html = fs.readFileSync(indexHtmlPath, "utf8");
const initialRelPaths = new Set();

for (const match of html.matchAll(/<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["']/gi)) {
  initialRelPaths.add(match[1]);
}
for (const match of html.matchAll(/<link\b[^>]*\brel=["']modulepreload["'][^>]*\bhref=["']([^"']+)["']/gi)) {
  initialRelPaths.add(match[1]);
}

if (initialRelPaths.size === 0) {
  console.error("ERROR: no initial module script found in dist/index.html");
  process.exit(1);
}

const STATIC_IMPORT_RE =
  /(?:^|[;}\n])\s*(?:import(?:\s+[^"'()]+?\s+from)?|export\s+[^"'()]+?\s+from)\s*["']([^"']+)["']/g;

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
  for (const match of source.matchAll(STATIC_IMPORT_RE)) {
    const spec = match[1];
    if (!spec.startsWith(".") && !spec.startsWith("/")) continue;
    const target = spec.startsWith("/")
      ? path.join(distDir, spec.replace(/^\/+/, ""))
      : path.resolve(path.dirname(current), spec);
    enqueue(target);
  }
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
