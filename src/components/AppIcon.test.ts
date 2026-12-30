import { h } from "vue";
import { describe, expect, it } from "vitest";

import AppIcon from "./AppIcon.vue";
import { mountComponent } from "./test-helpers";

const ICON_NAMES = [
  "bold", "italic", "strikethrough", "code", "link", "pilcrow",
  "heading-1", "heading-2", "heading-3", "list", "list-ordered", "list-todo",
  "quote", "square-code", "table", "image", "sidebar", "search", "gear",
  "chevron-right", "chevron-down", "close", "folder", "folder-open",
  "file-text", "file", "file-plus", "folder-plus", "chevrons-down-up",
  "outline", "sun", "moon", "more", "live", "immersive", "source",
  "palette", "sliders-horizontal", "keyboard", "info", "minus", "plus",
] as const;

describe("AppIcon", () => {
  it("renders every icon on the shared Lucide grid", () => {
    mountComponent(() =>
      h(
        "div",
        ICON_NAMES.map((name) => h(AppIcon, { name, size: 16, "data-icon": name })),
      ),
    );

    const icons = [...document.querySelectorAll<SVGElement>("svg[data-icon]")];
    expect(icons).toHaveLength(ICON_NAMES.length);
    for (const icon of icons) {
      expect(icon.getAttribute("viewBox")).toBe("0 0 24 24");
      expect(icon.getAttribute("stroke-width")).toBe("1.75");
      expect(icon.getAttribute("stroke")).toBe("currentColor");
      expect(icon.children.length).toBeGreaterThan(0);
    }
  });
});
