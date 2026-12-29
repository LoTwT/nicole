import DOMPurify from "dompurify";
import {
  escapeHtml,
  normalizeCssForInspection,
  throwIfAborted,
} from "./text-utils";

export { escapeHtml, normalizeCssForInspection, throwIfAborted };

const SUSPECT_CSS_RESOURCE = /[\\(@]/;

function externalCssResource(source: string): boolean {
  if (!SUSPECT_CSS_RESOURCE.test(source)) return false;
  const normalized = normalizeCssForInspection(source);
  if (/@import|@font-face|\b(?:-webkit-)?image-set\s*\(|\bimage\s*\(/i.test(normalized)) return true;
  for (const match of normalized.matchAll(/\burl\s*\(([^)]*)(\)?)/gi)) {
    if (!match[2]) return true;
    const value = match[1]!.trim().replace(/^(['"])(.*)\1$/, "$2");
    if (!/^#[a-z_][a-z0-9_.:-]*$/i.test(value)) return true;
  }
  return false;
}

function walkElements(root: ParentNode, visit: (element: Element) => void) {
  const stack: Element[] = [];
  for (let child = root.lastElementChild; child; child = child.previousElementSibling) {
    stack.push(child);
  }
  while (stack.length > 0) {
    const element = stack.pop()!;
    visit(element);
    for (let child = element.lastElementChild; child; child = child.previousElementSibling) {
      stack.push(child);
    }
  }
}

function serializeFragment(fragment: DocumentFragment): string {
  const template = document.createElement("template");
  template.content.append(fragment);
  return template.innerHTML;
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
  walkElements(fragment, (element) => {
    const attrs = element.attributes;
    for (let i = attrs.length - 1; i >= 0; i--) {
      const attribute = attrs[i]!;
      if (
        externalCssResource(attribute.value) ||
        /(?:javascript|vbscript|data):/i.test(attribute.value)
      ) element.removeAttribute(attribute.name);
    }
    const tag = element.tagName.toLowerCase();
    if (tag === "style" && externalCssResource(element.textContent ?? "")) {
      stylesToRemove.push(element);
    } else if (!svg && tag === "svg") {
      svg = element;
    }
  });
  for (const style of stylesToRemove) style.remove();
  const id = svg ? (svg as Element).getAttribute("id") ?? "" : "";
  if (svg && /^nicole-diagram-[0-9]+$/.test(id)) {
    const theme = document.createElementNS("http://www.w3.org/2000/svg", "style");
    const scope = "#" + id;
    theme.textContent = scope + " text," + scope + " .label{fill:var(--text-primary)!important;color:var(--text-primary)!important}" +
      scope + " .node rect," + scope + " .node polygon," + scope + " .node circle," + scope + " .node ellipse," + scope + " rect.actor{fill:var(--surface-subtle)!important;stroke:var(--border-strong)!important}" +
      scope + " .flowchart-link," + scope + " .edgePath path{stroke:var(--text-secondary)!important}" +
      scope + " .marker{fill:var(--text-secondary)!important;stroke:var(--text-secondary)!important}";
    (svg as Element).append(theme);
  }
  return serializeFragment(fragment);
}

export function safeLink(source: string): boolean {
  const value = source.trim();
  if (/[\u0000-\u001f\u007f]/.test(value) || value.startsWith("//")) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value);
  return !scheme || /^(https?|mailto)$/i.test(scheme[1]!);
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
  walkElements(fragment, (element) => {
    if (element.tagName === "A") {
      if (!safeLink(element.getAttribute("href") ?? "")) element.removeAttribute("href");
      element.setAttribute("rel", "noopener noreferrer");
    }
    const attrs = element.attributes;
    for (let i = attrs.length - 1; i >= 0; i--) {
      const attribute = attrs[i]!;
      if (
        attribute.name.startsWith("on") ||
        externalCssResource(attribute.value)
      ) element.removeAttribute(attribute.name);
    }
  });
  return serializeFragment(fragment);
}
