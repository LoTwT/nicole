import { describe, expect, it } from "vitest";

import KeyHint from "./KeyHint.vue";
import { mountComponent } from "./test-helpers";

function mount(shortcut: string, tone?: "muted" | "secondary") {
  const { host } = mountComponent(KeyHint, { shortcut, tone });
  return host.querySelector<HTMLElement>("span")!;
}

describe("KeyHint", () => {
  it("renders a plain shortcut without keycap chrome", () => {
    const hint = mount("⇧⌘F");
    expect(hint.textContent?.trim()).toBe("⇧⌘F");
    expect(hint.querySelectorAll("kbd")).toHaveLength(0);
    for (const cls of ["font-sans", "text-[11px]", "text-[var(--text-muted)]", "text-right"]) {
      expect(hint.className).toContain(cls);
    }
    for (const cls of ["border", "bg-[", "shadow-["]) {
      expect(hint.className).not.toContain(cls);
    }
  });

  it("keeps the platform shortcut text as one string", () => {
    expect(mount("Ctrl+Shift+F").textContent?.trim()).toBe("Ctrl+Shift+F");
  });

  it("uses the secondary text color on selected rows", () => {
    const hint = mount("⌘I", "secondary");
    expect(hint.className).toContain("text-[var(--text-secondary)]");
    expect(hint.className).not.toContain("text-[var(--text-muted)]");
  });
});
