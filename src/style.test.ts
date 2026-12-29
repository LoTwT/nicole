// @ts-expect-error
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { CODE_THEME_OPTIONS } from "./app/code-themes";

const styleCss = readFileSync("src/style.css", "utf8");
const codeThemesCss = readFileSync("src/styles/code-themes.css", "utf8");
const zIndexCss = readFileSync(
  "node_modules/@ayingott/theme/src/layers/z-index.css",
  "utf8",
);
const themeColorsCss = readFileSync(
  "node_modules/@ayingott/theme/src/foundation/colors.css",
  "utf8",
);
const themeDarkCss = readFileSync(
  "node_modules/@ayingott/theme/src/semantic/dark.css",
  "utf8",
);
const themeLightCss = readFileSync(
  "node_modules/@ayingott/theme/src/semantic/light.css",
  "utf8",
);

function cssVariable(source: string, name: string): string {
  const match = source.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6});`, "i"));
  if (!match) {
    throw new Error(`missing color ${name}`);
  }
  return match[1]!;
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((start) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045
      ? value / 12.92
      : ((value + 0.055) / 1.055) ** 2.4;
  });
  return (
    0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
  );
}

function contrast(left: string, right: string): number {
  const values = [luminance(left), luminance(right)].sort((a, b) => b - a);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}

function zIndex(name: string): number {
  const match = zIndexCss.match(new RegExp(`${name}:\\s*(\\d+);`));
  if (!match) {
    throw new Error(`missing ${name}`);
  }
  return Number(match[1]);
}

const cascadeCss = styleCss.replace(/^@import[^;]+;\s*$/gm, "");

function computedPosition(classNames: string): string {
  const style = document.createElement("style");
  style.textContent = cascadeCss;
  document.head.append(style);
  const aside = document.createElement("aside");
  aside.className = classNames;
  document.body.append(aside);
  const position = getComputedStyle(aside).position;
  aside.remove();
  style.remove();
  return position;
}

describe("floating layer contract", () => {
  it("keeps the overlay sidebar below the palette scrim and dialogs", () => {
    expect(styleCss).toMatch(
      /\.sidebar--overlay\s*\{[^}]*z-index:\s*var\(--z-header\)/s,
    );
    expect(zIndex("--z-header")).toBeLessThan(zIndex("--z-overlay"));
    expect(zIndex("--z-header")).toBeLessThan(zIndex("--z-modal"));
  });

  it("keeps the overlay sidebar out of the layout cascade", () => {
    expect(computedPosition("sidebar")).toBe("relative");
    expect(computedPosition("sidebar sidebar--overlay")).toBe("absolute");
  });
});

describe("primary button contract", () => {
  const css = styleCss.replace(/\/\*[\s\S]*?\*\//g, "");

  function rule(selector: string): string {
    const start = css.indexOf(`${selector} {`);
    if (start < 0) {
      throw new Error(`missing selector: ${selector}`);
    }
    const end = css.indexOf("}", start);
    return css.slice(start, end + 1);
  }

  function braceDepthAt(index: number): number {
    let depth = 0;
    for (let position = 0; position < index; position++) {
      const character = css.charAt(position);
      if (character === "{") depth++;
      else if (character === "}") depth--;
    }
    return depth;
  }

  function declaration(block: string, name: string): string {
    const match = block.match(new RegExp(`${name}:\\s*([^;]+);`));
    if (!match) {
      throw new Error(`missing ${name}`);
    }
    return match[1]!.trim();
  }

  function themeColor(block: string, name: string): string {
    const value = declaration(block, name);
    const token = value.match(/^var\((--color-[a-z0-9-]+)\)$/);
    if (!token) {
      throw new Error(`${name} must reference a theme color, got ${value}`);
    }
    return cssVariable(themeColorsCss, token[1]!);
  }

  it("switches the accent fill, border and content color together", () => {
    expect(rule(".button-primary")).toMatch(
      /border-color:\s*var\(--nicole-primary-fill\);/,
    );
    expect(rule(".button-primary")).toMatch(
      /background-color:\s*var\(--nicole-primary-fill\);/,
    );
    expect(rule(".button-primary")).toMatch(
      /color:\s*var\(--nicole-primary-content\);/,
    );
    expect(rule(".button-primary:hover:not(:disabled)")).toMatch(
      /border-color:\s*var\(--nicole-primary-fill-hover\);/,
    );
    expect(rule(".button-primary:hover:not(:disabled)")).toMatch(
      /background-color:\s*var\(--nicole-primary-fill-hover\);/,
    );
    expect(rule(".button-primary:hover:not(:disabled)")).toMatch(
      /color:\s*var\(--nicole-primary-content-hover\);/,
    );
    expect(rule(".button-primary:active:not(:disabled)")).toMatch(
      /border-color:\s*var\(--nicole-primary-fill-active\);/,
    );
    expect(rule(".button-primary:active:not(:disabled)")).toMatch(
      /background-color:\s*var\(--nicole-primary-fill-active\);/,
    );
    expect(rule(".button-primary:active:not(:disabled)")).toMatch(
      /color:\s*var\(--nicole-primary-content-active\);/,
    );
    expect(rule(".button-primary")).not.toMatch(/border-(width|style):/);
  });

  it("maps the light primary button to the theme accent pair", () => {
    const root = rule(":root");
    expect(declaration(root, "--nicole-primary-fill")).toBe(
      "var(--accent-primary)",
    );
    expect(declaration(root, "--nicole-primary-fill-hover")).toBe(
      "var(--accent-primary-hover)",
    );
    expect(declaration(root, "--nicole-primary-fill-active")).toBe(
      "var(--accent-primary-active)",
    );
    expect(declaration(root, "--nicole-primary-content")).toBe(
      "var(--accent-contrast)",
    );
    expect(declaration(root, "--nicole-primary-content-hover")).toBe(
      "var(--accent-contrast-hover)",
    );
    expect(declaration(root, "--nicole-primary-content-active")).toBe(
      "var(--accent-contrast-active)",
    );
  });

  it("keeps the dark primary button readable and never dimmer when pressed", () => {
    const dark = rule(".dark");
    const fill = themeColor(dark, "--nicole-primary-fill");
    const hoverFill = themeColor(dark, "--nicole-primary-fill-hover");
    const activeFill = themeColor(dark, "--nicole-primary-fill-active");
    const content = themeColor(dark, "--nicole-primary-content");
    const contentHover = themeColor(
      dark,
      "--nicole-primary-content-hover",
    );
    const contentActive = themeColor(
      dark,
      "--nicole-primary-content-active",
    );

    const canvas = cssVariable(themeDarkCss, "--surface-canvas");
    expect(contrast(fill, canvas)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(fill, content)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(hoverFill, contentHover)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(activeFill, contentActive)).toBeGreaterThanOrEqual(4.5);
    expect(luminance(hoverFill)).toBeGreaterThan(luminance(fill));
    expect(luminance(activeFill)).toBeGreaterThanOrEqual(luminance(fill));
  });

  it("keeps the on-accent focus ring on primary buttons in both themes", () => {
    const focus = rule(".button-primary:focus-visible");
    expect(focus).toMatch(
      /--focus-ring-color:\s*var\(--focus-ring-on-accent-color\);/,
    );
    expect(focus).toMatch(
      /--focus-ring-shadow:\s*var\(--focus-ring-on-accent-shadow\);/,
    );
    expect(focus).not.toMatch(/outline|box-shadow/);

    expect(declaration(themeLightCss, "--focus-ring-on-accent-color")).toBe(
      "var(--color-lavender-950)",
    );
    expect(declaration(themeDarkCss, "--focus-ring-on-accent-color")).toBe(
      "var(--accent-contrast)",
    );
  });

  it("shares a stronger selected-row color across list surfaces", () => {
    const root = rule(":root");
    const dark = rule(".dark");
    expect(declaration(root, "--nicole-selected-row")).toBe(
      "var(--color-lavender-200)",
    );
    expect(declaration(dark, "--nicole-selected-row")).toBe(
      "var(--color-lavender-900)",
    );
    expect(css).not.toMatch(/--accent-soft\s*:/);

    const sidebar = cssVariable(themeColorsCss, "--color-surface-1");
    const lightSelection = themeColor(root, "--nicole-selected-row");
    expect(contrast(lightSelection, sidebar)).toBeGreaterThan(1.1);

    const darkSelection = themeColor(dark, "--nicole-selected-row");
    const darkPanel = cssVariable(themeDarkCss, "--surface-panel");
    const darkHover = cssVariable(themeDarkCss, "--surface-subtle");
    const darkText = cssVariable(themeDarkCss, "--text-primary");
    expect(contrast(darkSelection, darkPanel)).toBeGreaterThanOrEqual(1.5);
    expect(contrast(darkSelection, darkHover)).toBeGreaterThanOrEqual(1.2);
    expect(contrast(darkText, darkSelection)).toBeGreaterThanOrEqual(4.5);
  });

  it("strengthens only the Paper file tree hover", () => {
    const root = rule(":root");
    const dark = rule(".dark");
    expect(declaration(root, "--nicole-file-tree-hover")).toBe(
      "var(--surface-muted)",
    );
    expect(declaration(dark, "--nicole-file-tree-hover")).toBe(
      "var(--surface-subtle)",
    );

    const panel = cssVariable(themeColorsCss, "--color-surface-1");
    const newHover = cssVariable(themeColorsCss, "--color-surface-4");
    expect(contrast(newHover, panel)).toBeGreaterThan(1.1);

    const darkHover = cssVariable(themeDarkCss, "--surface-subtle");
    const darkPanel = cssVariable(themeDarkCss, "--surface-panel");
    expect(contrast(darkHover, darkPanel)).toBeGreaterThan(1.2);
  });

  it("defines one shared secondary button fill in both themes", () => {
    const base = rule(".button-secondary");
    expect(base).toMatch(/border-color:\s*var\(--border-default\);/);
    expect(base).toMatch(/background-color:\s*var\(--surface-subtle\);/);
    expect(base).toMatch(/color:\s*var\(--text-primary\);/);
    expect(rule(".button-secondary:hover:not(:disabled)")).toMatch(
      /background-color:\s*var\(--surface-muted\);/,
    );

    const lightFill = cssVariable(themeColorsCss, "--color-surface-3");
    const darkFill = cssVariable(themeDarkCss, "--surface-subtle");
    const lightCanvas = cssVariable(themeColorsCss, "--color-surface-0");
    const lightDialog = cssVariable(themeColorsCss, "--color-surface-2");
    const darkCanvas = cssVariable(themeDarkCss, "--surface-canvas");
    const darkDialog = cssVariable(themeDarkCss, "--surface-elevated");
    for (const [fill, background] of [
      [lightFill, lightCanvas],
      [lightFill, lightDialog],
      [darkFill, darkCanvas],
      [darkFill, darkDialog],
    ] as const) {
      expect(contrast(fill, background)).toBeGreaterThan(1);
    }
  });

  it("keeps hover before active and both rules out of any layer", () => {
    const base = css.indexOf(".button-primary {");
    const hover = css.indexOf(".button-primary:hover:not(:disabled) {");
    const active = css.indexOf(".button-primary:active:not(:disabled) {");
    expect(base).toBeGreaterThan(-1);
    expect(hover).toBeGreaterThan(base);
    expect(active).toBeGreaterThan(hover);
    expect(braceDepthAt(base)).toBe(0);
    expect(braceDepthAt(hover)).toBe(0);
    expect(braceDepthAt(active)).toBe(0);
  });

  it("places shared UI primitives inside @layer components and calibrates --nicole-field-border above 3.1:1", () => {
    const layerStart = css.indexOf("@layer components {");
    expect(layerStart).toBeGreaterThan(-1);
    for (const selector of [
      ".field-control {",
      ".field-group {",
      ".surface-popover {",
      ".icon-button {",
    ]) {
      const position = css.indexOf(selector);
      expect(position).toBeGreaterThan(layerStart);
      expect(braceDepthAt(position)).toBe(1);
    }
    expect(rule(".field-control")).toMatch(
      /border:\s*1px solid var\(--nicole-field-border\);/,
    );
    expect(rule(".field-control:hover:not(:disabled)")).toMatch(
      /border-color:\s*var\(--border-strong\);/,
    );
    expect(rule(".field-group")).toMatch(
      /border:\s*1px solid var\(--nicole-field-border\);/,
    );
    const root = rule(":root");
    const dark = rule(".dark");
    expect(declaration(root, "--nicole-field-border")).toBe(
      "color-mix(in srgb, var(--border-strong) 90%, var(--surface-canvas))",
    );
    expect(declaration(dark, "--nicole-field-border")).toBe(
      "var(--border-strong)",
    );

    const parseHex = (hex: string): [number, number, number] => [
      Number.parseInt(hex.slice(1, 3), 16),
      Number.parseInt(hex.slice(3, 5), 16),
      Number.parseInt(hex.slice(5, 7), 16),
    ];
    const strong = parseHex(cssVariable(themeLightCss, "--border-strong"));
    const canvas = parseHex(cssVariable(themeColorsCss, "--color-surface-0"));
    const mixedHex =
      "#" +
      [0, 1, 2]
        .map((i) =>
          Math.round(strong[i]! * 0.9 + canvas[i]! * 0.1)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("");
    const subtle = cssVariable(themeColorsCss, "--color-surface-3");
    const panel = cssVariable(themeColorsCss, "--color-surface-1");
    expect(contrast(mixedHex, subtle)).toBeGreaterThanOrEqual(3.1);
    expect(contrast(mixedHex, panel)).toBeGreaterThanOrEqual(3.2);
    expect(css).not.toContain("--focus-ring-contrast-shadow");
  });

  it("calibrates 0.6.0 motion duration roles, suppresses transitions during theme switch, and zeroes motion under V-3", () => {
    const root = rule(":root");
    expect(declaration(root, "--motion-duration-feedback")).toBe(
      "var(--duration-fast)",
    );
    expect(declaration(root, "--motion-duration-exit")).toBe(
      "var(--duration-fast)",
    );
    expect(declaration(root, "--motion-duration-enter")).toBe(
      "var(--duration-normal)",
    );
    expect(declaration(root, "--motion-duration-layout")).toBe(
      "var(--duration-slow)",
    );
    expect(css).not.toContain("--motion-duration-surface");
    expect(css).toMatch(
      /--default-transition-duration:\s*var\(--motion-duration-feedback\);/,
    );
    expect(rule(":root[data-theme-switching]")).toMatch(
      /--motion-duration-feedback:\s*var\(--duration-instant\);/,
    );
    expect(css).toMatch(
      /\[data-editor-host\]:has\(\[data-nicole-table-dialog\]\)\s*\{\s*z-index:\s*var\(--z-modal\);/,
    );
    expect(css).toMatch(
      /\.app-modal-scrim::before,\s*\.command-palette-scrim::before\s*\{[^}]*background:\s*var\(--scrim\);/s,
    );
    expect(css).toContain("@apply scrollbar-thin;");
    expect(css).toMatch(
      /\.topbar::after\s*\{[^}]*border-bottom:\s*1px solid var\(--border-subtle\);/s,
    );
    const reducedIndex = css.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(reducedIndex).toBeGreaterThan(-1);
    const reducedOpen = css.indexOf("{", reducedIndex);
    let reducedDepth = 0;
    let reducedEnd = -1;
    for (let i = reducedOpen; i < css.length; i += 1) {
      if (css[i] === "{") reducedDepth += 1;
      else if (css[i] === "}") {
        reducedDepth -= 1;
        if (reducedDepth === 0) {
          reducedEnd = i + 1;
          break;
        }
      }
    }
    expect(reducedEnd).toBeGreaterThan(reducedOpen);
    const reducedBlock = css.slice(reducedIndex, reducedEnd);
    expect(reducedBlock).toMatch(
      /--motion-duration-enter:\s*var\(--duration-instant\);/,
    );
    expect(reducedBlock).toMatch(
      /--default-transition-duration:\s*var\(--duration-instant\);/,
    );
    for (const cls of [
      ".motion-enter-dialog",
      ".motion-enter-popover",
      ".motion-leave-popover",
      ".motion-enter-drawer",
      ".motion-leave-drawer",
      ".motion-enter-sidebar-content",
      ".motion-enter-outline-fixed",
      ".motion-enter-fade",
      ".motion-enter-notice",
      ".motion-enter-tree-group",
      ".motion-enter-settings-pane",
    ]) {
      expect(reducedBlock).toContain(cls);
    }
    expect(declaration(root, "--reading-scale-h1")).toBe("1.667em");
    expect(declaration(root, "--reading-scale-h2")).toBe("1.333em");
    expect(declaration(root, "--reading-scale-h3")).toBe("1.111em");
    expect(declaration(root, "--reading-scale-h4")).toBe("1em");
    expect(css).toMatch(
      /input\[type="checkbox"\],\s*input\[type="radio"\],\s*input\[type="range"\]\s*\{[^}]*accent-color:\s*var\(--text-accent\);/s,
    );
    expect(css).toMatch(
      /\.sidebar-resizer::after\s*\{[^}]*width:\s*2px;/s,
    );
    expect(css).toMatch(
      /:root\[data-sidebar-resizing\],\s*:root\[data-sidebar-resizing\]\s*\*\s*\{[^}]*cursor:\s*col-resize;/s,
    );
    expect(rule(".icon-button")).toMatch(
      /color:\s*var\(--icon-button-fg,\s*var\(--text-muted\)\);/,
    );
    expect(css).toMatch(
      /@media\s*\(prefers-contrast:\s*more\)\s*\{[^}]*\.sidebar-resizer:focus-visible[^{]*\{[^}]*outline-width:\s*3px;[^}]*outline-style:\s*solid;/s,
    );
    expect(css).toMatch(
      /@media\s*\(forced-colors:\s*active\)\s*\{[^}]*\.sidebar-resizer:focus-visible[^{]*\{[^}]*outline-style:\s*solid;[^}]*outline-color:\s*Highlight;/s,
    );
    expect(reducedBlock).toContain(".sidebar-resizer::after");
    expect(reducedBlock).toMatch(/\.button-primary:active:not\(:disabled\)/);
    expect(reducedBlock).toMatch(/\.button-secondary:active:not\(:disabled\)/);
    expect(reducedBlock).toMatch(/\.icon-button:active:not\(:disabled\)/);
    expect(reducedBlock).not.toMatch(
      /\.(?:button-primary|button-secondary|icon-button):active\s*,/,
    );
    expect(reducedBlock).toMatch(/animation:\s*none;/);
    expect(reducedBlock).toMatch(/transition:\s*none;/);
    expect(reducedBlock).toMatch(/transform:\s*none;/);
  });

  it("defines paired light/dark code highlight palettes with >= 4.5:1 WCAG contrast on both canvas and code surfaces", () => {
    const lightSurfaces = [
      cssVariable(themeColorsCss, "--color-surface-0"),
      cssVariable(themeColorsCss, "--color-surface-3"),
    ];
    const darkSurfaces = [
      cssVariable(themeDarkCss, "--surface-canvas"),
      cssVariable(themeDarkCss, "--surface-subtle"),
    ];
    const requiredTokens = [
      "--color-syntax-keyword",
      "--color-syntax-tag",
      "--color-syntax-string",
      "--color-syntax-number",
      "--color-syntax-function",
      "--color-syntax-type",
      "--color-syntax-property",
      "--color-syntax-comment",
      "--color-syntax-operator",
    ];
    const failures: string[] = [];

    const defaultLightTokens: Record<string, string> = {
      "--color-syntax-keyword": cssVariable(themeColorsCss, "--color-syntax-keyword"),
      "--color-syntax-string": cssVariable(themeColorsCss, "--color-syntax-string"),
      "--color-syntax-function": cssVariable(themeColorsCss, "--color-syntax-function"),
      "--color-syntax-number": cssVariable(themeColorsCss, "--color-syntax-number"),
      "--color-syntax-comment": cssVariable(themeColorsCss, "--color-syntax-comment"),
      "--color-syntax-operator": cssVariable(themeColorsCss, "--color-syntax-operator"),
      "--color-syntax-type": cssVariable(themeColorsCss, "--color-mint-700"),
    };
    const defaultDarkTokens: Record<string, string> = {
      "--color-syntax-keyword": cssVariable(themeDarkCss, "--color-syntax-keyword"),
      "--color-syntax-string": cssVariable(themeDarkCss, "--color-syntax-string"),
      "--color-syntax-function": cssVariable(themeDarkCss, "--color-syntax-function"),
      "--color-syntax-number": cssVariable(themeDarkCss, "--color-syntax-number"),
      "--color-syntax-comment": cssVariable(themeDarkCss, "--color-syntax-comment"),
      "--color-syntax-operator": cssVariable(themeDarkCss, "--color-syntax-operator"),
      "--color-syntax-type": cssVariable(themeColorsCss, "--color-sky-300"),
    };
    for (const [token, hex] of Object.entries(defaultLightTokens)) {
      for (const bg of lightSurfaces) {
        const ratio = contrast(hex, bg);
        if (ratio < 4.5) {
          failures.push(`default(light) ${token} ${hex} on ${bg}: ${ratio.toFixed(2)}:1 < 4.5:1`);
        }
      }
    }
    for (const [token, hex] of Object.entries(defaultDarkTokens)) {
      for (const bg of darkSurfaces) {
        const ratio = contrast(hex, bg);
        if (ratio < 4.5) {
          failures.push(`default(dark) ${token} ${hex} on ${bg}: ${ratio.toFixed(2)}:1 < 4.5:1`);
        }
      }
    }

    for (const option of CODE_THEME_OPTIONS) {
      if (option.id === "default") continue;
      for (const variant of ["light", "dark"] as const) {
        const selector =
          variant === "light"
            ? `:root[data-code-theme="${option.id}"]`
            : `:root.dark[data-code-theme="${option.id}"]`;
        const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const blockMatch = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(
          codeThemesCss,
        );
        if (!blockMatch) {
          failures.push(`missing block ${selector}`);
          continue;
        }
        const block = blockMatch[1]!;
        const surfaces = variant === "light" ? lightSurfaces : darkSurfaces;
        for (const token of requiredTokens) {
          const tokenMatch = new RegExp(
            `${token}\\s*:\\s*(#[0-9a-f]{6})\\b`,
            "i",
          ).exec(block);
          if (!tokenMatch) {
            failures.push(`${selector} missing ${token}`);
            continue;
          }
          const hex = tokenMatch[1]!;
          for (const bg of surfaces) {
            const ratio = contrast(hex, bg);
            if (ratio < 4.5) {
              failures.push(
                `${selector} ${token} ${hex} on ${bg}: ${ratio.toFixed(2)}:1 < 4.5:1`,
              );
            }
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });
});
