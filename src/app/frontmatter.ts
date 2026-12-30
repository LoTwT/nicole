import { CST, Document, Pair, Scalar, YAMLMap, isMap, isNode, isScalar, parseDocument, type Node } from "yaml";
import { scanFrontmatter } from "../editor/frontmatter";

export interface FrontmatterField { id: number; key: string; kind: "text" | "boolean" | "number" | "yaml"; value: string }
export interface FrontmatterDraft {
  source: string; from: number; to: number; yaml: string; newline: string; closing: string; fields: FrontmatterField[];
}

const normalizeYamlBreaks = (s: string): string => (s.includes("\r") ? s.replace(/\r(?!\n)/g, "\n") : s);
const QUOTED_OR_BLOCK = new Set<Scalar.Type | undefined>([Scalar.QUOTE_SINGLE, Scalar.QUOTE_DOUBLE, Scalar.BLOCK_LITERAL, Scalar.BLOCK_FOLDED]);

function fieldValue(value: unknown): Pick<FrontmatterField, "kind" | "value"> {
  if (isScalar(value)) {
    if (typeof value.value === "string") return { kind: "text", value: value.value };
    if (typeof value.value === "boolean") return { kind: "boolean", value: String(value.value) };
    if (typeof value.value === "number" && Number.isFinite(value.value)) return { kind: "number", value: String(value.value) };
  }
  return { kind: "yaml", value: new Document(value).toString({ verifyAliasOrder: false }).trimEnd() };
}

function parseMapping(source: string): Document {
  const doc = parseDocument(normalizeYamlBreaks(source), { keepSourceTokens: true, uniqueKeys: true });
  if (doc.errors.length || doc.warnings.length) throw new Error(doc.errors[0]?.message ?? doc.warnings[0]!.message);
  if (doc.contents !== null && !isMap(doc.contents)) throw new Error("Frontmatter 顶层必须是字段映射，请改用源码编辑。");
  return doc;
}

export function readFrontmatter(source: string): FrontmatterDraft {
  const block = scanFrontmatter(source, { requireOpeningNewline: true });
  const newline = block?.newline || /\r\n|\n|\r/.exec(source)?.[0] || "\n";
  let yaml = "", from = source.startsWith("\uFEFF") ? 1 : 0, to = from, closing = "---";
  if (block) {
    if (!block.closed) throw new Error("Frontmatter 缺少结束标记，请先在源码中补上 ---。");
    yaml = source.slice(block.bodyStart, block.closingStart);
    from = 0; to = block.to; closing = block.closing!;
  }
  if (yaml.length > 64 * 1024) throw new Error("Frontmatter 较大，请直接编辑源码。");
  const doc = parseMapping(yaml);
  doc.toJS({ maxAliasCount: 100 });
  const pairs = isMap(doc.contents) ? doc.contents.items : [];
  if (pairs.length > 200) throw new Error("Frontmatter 字段较多，请直接编辑源码。");
  const fields = pairs.map((pair, id) => {
    if (!isScalar(pair.key) || typeof pair.key.value !== "string") throw new Error("字段名必须是文字，请改用源码编辑。");
    return { id, key: pair.key.value, ...fieldValue(pair.value) };
  });
  return { source, from, to, yaml, newline, closing, fields };
}

function valueNode(doc: Document, field: FrontmatterField) {
  if (field.kind === "text") return doc.createNode(field.value);
  if (field.kind === "boolean") {
    if (field.value !== "true" && field.value !== "false") throw new Error(`“${field.key}”应为 true 或 false。`);
    return doc.createNode(field.value === "true");
  }
  if (field.kind === "number") {
    if (!field.value.trim() || !Number.isFinite(Number(field.value))) throw new Error(`“${field.key}”应为有限数字。`);
    return doc.createNode(Number(field.value));
  }
  const parsed = parseDocument(normalizeYamlBreaks(field.value), { uniqueKeys: true });
  if (parsed.errors.length || parsed.warnings.length) {
    throw new Error(`“${field.key}”的 YAML 无效：${parsed.errors[0]?.message ?? parsed.warnings[0]!.message}`);
  }
  return parsed.contents?.clone() ?? doc.createNode(null);
}

function scalarSource(node: Node, field: FrontmatterField): string | null {
  if (field.kind === "yaml" || !node.srcToken || !CST.isScalar(node.srcToken)) return null;
  const token = structuredClone(node.srcToken);
  const type = field.kind === "text" ? (isScalar(node) && QUOTED_OR_BLOCK.has(node.type) ? node.type! : Scalar.QUOTE_DOUBLE) : Scalar.PLAIN;
  CST.setScalarValue(token, field.kind === "number" ? String(Number(field.value)) : field.value, { afterKey: true, type });
  return CST.stringify(token);
}

function sourceValue(doc: Document, original: Node, field: FrontmatterField, source: string): string {
  const next = valueNode(doc, field);
  const fail = (what: string): never => { throw new Error(`“${field.key}”的${what}更改请使用源码编辑。`); };
  const checkMeta = (origVal: string | undefined, nextVal: string | undefined, label: string) => {
    if (field.kind === "yaml" ? origVal !== nextVal : nextVal && nextVal !== origVal) fail(label);
  };
  checkMeta(("anchor" in original && original.anchor) || undefined, ("anchor" in next && next.anchor) || undefined, "根锚点");
  if ("anchor" in next) next.anchor = undefined;
  checkMeta(original.tag || undefined, next.tag || undefined, "显式标签");
  next.tag = undefined;
  if (field.kind === "yaml") {
    if ((next.comment ?? "") !== (original.comment ?? "")) fail("尾部注释");
    if ((next.commentBefore ?? "") !== (original.commentBefore ?? "")) fail("前置注释");
  }
  next.comment = undefined; next.commentBefore = undefined;
  if (isScalar(next) && typeof next.value === "string") next.type = Scalar.QUOTE_DOUBLE;
  const rendered = new Document(next).toString({ collectionStyle: "flow", lineWidth: 0, verifyAliasOrder: false }).replace(/\n$/, "");
  const [from, to] = original.range!;
  const column = from - Math.max(source.lastIndexOf("\n", from - 1), source.lastIndexOf("\r", from - 1)) - 1;
  const newline = /\r\n|\n|\r/.exec(source)?.[0] ?? "\n";
  return rendered.replace(/\n/g, newline + " ".repeat(column)) + (/(?:\r\n|\n|\r)+$/.exec(source.slice(from, to))?.[0] ?? "");
}

function patchMapping(draft: FrontmatterDraft, fields: readonly FrontmatterField[], doc: Document): string {
  const original = isMap(doc.contents) ? doc.contents.items : [];
  const initialIds = new Set(draft.fields.map((f) => f.id)), nextById = new Map(fields.map((f) => [f.id, f]));
  const expectedOrder = draft.fields.filter((f) => nextById.has(f.id)).map((f) => f.id);
  if (fields.filter((f) => initialIds.has(f.id)).some((f, i) => f.id !== expectedOrder[i])) throw new Error("字段重排请使用源码编辑。");
  const added = fields.filter((f) => !initialIds.has(f.id));
  if (isMap(doc.contents) && doc.contents.flow && (added.length || draft.fields.some((f) => !nextById.has(f.id)))) {
    throw new Error("顶层行内映射的新增或删除字段请使用源码编辑。");
  }
  const edits: { from: number; to: number; insert: string }[] = [];
  for (const initial of draft.fields) {
    const existing = original[initial.id];
    if (!existing || !isScalar(existing.key) || !existing.key.range || !isNode(existing.value) || !existing.value.range) {
      throw new Error("无法确定字段的源码范围，请使用源码编辑。");
    }
    const field = nextById.get(initial.id);
    if (!field) {
      if (existing.srcToken?.start.some((t) => t.type === "explicit-key-ind")) throw new Error("显式 YAML key 的删除请使用源码编辑。");
      let from = existing.key.range[0];
      const lineStart = Math.max(draft.yaml.lastIndexOf("\n", from - 1), draft.yaml.lastIndexOf("\r", from - 1)) + 1;
      if (/^[ \t]*$/.test(draft.yaml.slice(lineStart, from))) from = lineStart;
      edits.push({ from, to: existing.value.range[2], insert: "" });
      continue;
    }
    if (field.key !== initial.key) {
      const key = CST.createScalarToken(field.key, { indent: 0, implicitKey: true, type: Scalar.QUOTE_DOUBLE, end: [] });
      edits.push({ from: existing.key.range[0], to: existing.key.range[1], insert: CST.stringify(key) });
    }
    if (field.kind === initial.kind && field.value === initial.value) continue;
    valueNode(doc, field);
    for (const token of existing.srcToken?.sep ?? []) {
      if (token.type === "tag" && field.kind !== "yaml") edits.push({ from: token.offset, to: token.offset + token.source.length, insert: "" });
    }
    const scalar = scalarSource(existing.value, field);
    if (scalar !== null) {
      edits.push({ from: existing.value.range[0], to: existing.value.range[2], insert: scalar.replace(/\r?\n/g, draft.newline) });
    } else {
      if (existing.value.srcToken?.type === "block-scalar") throw new Error(`“${field.key}”的块文本类型更改请使用源码编辑。`);
      const [from, to] = existing.value.range;
      let insert = sourceValue(doc, existing.value, field, draft.yaml);
      if (from === to) {
        if (!/[ \t\r\n]$/.test(draft.yaml.slice(0, from))) insert = " " + insert;
        if (draft.yaml[from] === "#") insert += " ";
      }
      edits.push({ from, to, insert });
    }
  }
  let yaml = draft.yaml;
  for (const edit of edits.sort((a, b) => b.from - a.from || b.to - a.to)) yaml = yaml.slice(0, edit.from) + edit.insert + yaml.slice(edit.to);
  const indent = isMap(doc.contents) && doc.contents.srcToken?.type === "block-map" ? doc.contents.srcToken.indent : 0;
  for (const field of added) {
    if (yaml.length && !/[\r\n]$/.test(yaml)) yaml += draft.newline;
    const frag = new Document(), map = new YAMLMap<unknown, unknown>(frag.schema);
    map.items = [new Pair(frag.createNode(field.key), valueNode(doc, field))];
    frag.contents = map;
    const serialized = frag.toString({ lineWidth: 0, verifyAliasOrder: false }).replace(/\n$/, "");
    yaml += serialized.split("\n").map((l) => " ".repeat(indent) + l).join(draft.newline) + draft.newline;
  }
  return yaml;
}

export function applyFrontmatter(draft: FrontmatterDraft, fields: readonly FrontmatterField[]): { from: number; to: number; insert: string } | null {
  if (fields.length > 200) throw new Error("最多编辑 200 个 Frontmatter 字段。");
  if (JSON.stringify(fields) === JSON.stringify(draft.fields)) return null;
  const keys = new Set<string>(), ids = new Set<number>();
  for (const field of fields) {
    if (!Number.isInteger(field.id) || ids.has(field.id)) throw new Error("字段标识无效或重复，请重新打开表单。");
    ids.add(field.id);
    if (!field.key.trim()) throw new Error("字段名不能为空。");
    if (keys.has(field.key)) throw new Error(`字段名“${field.key}”重复。`);
    keys.add(field.key);
  }
  const yaml = patchMapping(draft, fields, parseMapping(draft.yaml));
  if (yaml.length > 64 * 1024) throw new Error("Frontmatter 超过可视编辑大小，请直接编辑源码。");
  parseMapping(yaml).toJS({ maxAliasCount: 100 });
  const block = draft.from === draft.to ? null : scanFrontmatter(draft.source, { requireOpeningNewline: true })!;
  const insert = block
    ? draft.source.slice(draft.from, block.bodyStart) + yaml + draft.source.slice(block.closingStart, draft.to)
    : `---${draft.newline}${yaml}${draft.closing}${draft.newline}${draft.newline}`;
  return { from: draft.from, to: draft.to, insert };
}
