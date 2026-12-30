import DOMPurify from "dompurify";
import { decodeCssEscapes, escapeHtml, normalizeCssForInspection, safeLink, stripCssComments, throwIfAborted } from "./text-utils";

export { escapeHtml, normalizeCssForInspection, safeLink, throwIfAborted };

function hasExternalCssToken(normalized: string): boolean {
  if (/@import|@font-face|\b(?:-webkit-)?image-set\s*\(|\bimage\s*\(/i.test(normalized)) return true;
  for (const match of normalized.matchAll(/\burl\s*\(([^)]*)(\)?)/gi)) {
    if (!match[2] || !/^#[a-z_][a-z0-9_.:-]*$/i.test(match[1]!.trim().replace(/^(['"])(.*)\1$/, "$2"))) return true;
  }
  return false;
}

const externalCssResource = (source: string): boolean =>
  /[\\(@]/.test(source) &&
  (hasExternalCssToken(normalizeCssForInspection(source)) ||
    (source.includes("/*") && hasExternalCssToken(decodeCssEscapes(stripCssComments(source, "")))));

function walkElements(root: ParentNode, visit: (element: Element) => void) {
  const stack: Element[] = [];
  for (let c = root.lastElementChild; c; c = c.previousElementSibling) stack.push(c);
  while (stack.length) {
    const el = stack.pop()!;
    visit(el);
    for (let c = el.lastElementChild; c; c = c.previousElementSibling) stack.push(c);
  }
}

function stripUnsafeAttrs(el: Element, badValue?: RegExp) {
  for (let i = el.attributes.length - 1; i >= 0; i--) {
    const attr = el.attributes[i]!;
    if (attr.name.startsWith("on") || externalCssResource(attr.value) || badValue?.test(attr.value)) el.removeAttribute(attr.name);
  }
}

function serializeFragment(fragment: DocumentFragment): string {
  const tpl = document.createElement("template");
  tpl.content.append(fragment);
  return tpl.innerHTML;
}

export function sanitizeSvg(source: string): string {
  const fragment = DOMPurify.sanitize(source, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["foreignObject", "image", "a", "script", "animate", "set"],
    FORBID_ATTR: ["href", "xlink:href", "onload"],
    RETURN_DOM_FRAGMENT: true,
  });
  const stylesToRemove: Element[] = [];
  let svg: Element | null = null;
  walkElements(fragment, (el) => {
    stripUnsafeAttrs(el, /(?:javascript|vbscript|data):/i);
    const tag = el.tagName.toLowerCase();
    if (tag === "style" && externalCssResource(el.textContent ?? "")) stylesToRemove.push(el);
    else if (!svg && tag === "svg") svg = el;
  });
  for (const style of stylesToRemove) style.remove();
  const targetSvg = svg as Element | null;
  const id = targetSvg?.getAttribute("id") ?? "";
  if (targetSvg && /^nicole-diagram-[0-9]+$/.test(id)) {
    const theme = document.createElementNS("http://www.w3.org/2000/svg", "style");
    const s = `#${id}`;
    theme.textContent =
      `${s} text,${s} .label{fill:var(--text-primary)!important;color:var(--text-primary)!important}` +
      `${s} .node rect,${s} .node polygon,${s} .node circle,${s} .node ellipse,${s} rect.actor{fill:var(--surface-subtle)!important;stroke:var(--border-strong)!important}` +
      `${s} .flowchart-link,${s} .edgePath path{stroke:var(--text-secondary)!important}` +
      `${s} .marker{fill:var(--text-secondary)!important;stroke:var(--text-secondary)!important}`;
    targetSvg.append(theme);
  }
  return serializeFragment(fragment);
}

export function sanitizePreview(source: string): string {
  const fragment = DOMPurify.sanitize(source, {
    USE_PROFILES: { html: true, mathMl: true, svg: true, svgFilters: true },
    ADD_ATTR: ["xmlns", "display", "aria-hidden", "data-source-line"],
    FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "style"],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|nicole-image):|data:image\/(?:png|jpe?g|gif|webp|avif)[;,]|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
    RETURN_DOM_FRAGMENT: true,
  });
  walkElements(fragment, (el) => {
    if (el.tagName === "A") {
      if (!safeLink(el.getAttribute("href") ?? "")) el.removeAttribute("href");
      el.setAttribute("rel", "noopener noreferrer");
    }
    stripUnsafeAttrs(el);
  });
  return serializeFragment(fragment);
}
