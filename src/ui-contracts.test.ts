// @ts-expect-error
import { readdirSync, readFileSync } from "node:fs";
// @ts-expect-error
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { buildContextMenu } from "./app/context-menu";
import { commandRegistry } from "./commands/registry";

const vueSources = import.meta.glob<string>("./**/*.vue", {
  query: "?raw",
  import: "default",
  eager: true,
});

function collectCssSources(dir: string, root: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      Object.assign(result, collectCssSources(full, root));
    } else if (entry.isFile() && entry.name.endsWith(".css")) {
      const key = `./${relative(root, full).replace(/\\/g, "/")}`;
      result[key] = readFileSync(full, "utf8");
    }
  }
  return result;
}

const cssSources = collectCssSources("src", "src");

const editorStyleSources = import.meta.glob<string>(
  [
    "./editor/theme.ts",
    "./editor/tables/index.ts",
    "./editor/writing.ts",
    "./editor/jump-highlight.ts",
  ],
  {
    query: "?raw",
    import: "default",
    eager: true,
  },
);

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function extractRootTemplate(source: string): string {
  const startMatch = /^<template\b[^>]*>/m.exec(source);
  if (!startMatch || startMatch.index === undefined) return "";
  const contentStart = startMatch.index + startMatch[0].length;
  const tagPattern = /<(\/?)template\b[^>]*>/gi;
  tagPattern.lastIndex = contentStart;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tagPattern.exec(source)) !== null) {
    const isClosing = match[1] === "/";
    const isSelfClosing = !isClosing && match[0].endsWith("/>");
    if (isClosing) {
      depth -= 1;
      if (depth === 0) {
        return source.slice(contentStart, match.index);
      }
    } else if (!isSelfClosing) {
      depth += 1;
    }
  }
  return source.slice(contentStart);
}

function extractStyleBlocks(source: string): string[] {
  const regex = /^<style\b[^>]*>([\s\S]*?)^<\/style>/gim;
  const blocks: string[] = [];
  for (const match of source.matchAll(regex)) {
    if (match[1]) blocks.push(match[1]);
  }
  return blocks;
}

describe("UI spec static contracts (docs/specs/ui.md)", () => {
  it("P-1: command and context-menu labels never end with trailing punctuation or arrows", () => {
    const forbiddenEnd = /(?:[…:：▾›>]|\.{3})$/;

    for (const command of commandRegistry) {
      expect(
        forbiddenEnd.test(command.label),
        `command ${command.id} label "${command.label}" ends with a forbidden suffix`,
      ).toBe(false);
    }

    const sampleMenus = [
      buildContextMenu({
        target: "file",
        platform: "macos",
        isMarkdown: true,
        inWorkspace: true,
      }),
      buildContextMenu({
        target: "file",
        platform: "windows",
        isMarkdown: false,
        inWorkspace: true,
      }),
      buildContextMenu({
        target: "folder",
        platform: "linux",
        isMarkdown: false,
        inWorkspace: true,
      }),
      buildContextMenu({
        target: "blank",
        platform: "macos",
        isMarkdown: false,
        inWorkspace: true,
      }),
      buildContextMenu({
        target: "workspace-tools",
        platform: "macos",
        isMarkdown: false,
        inWorkspace: true,
      }),
      buildContextMenu({
        target: "tab",
        platform: "macos",
        isMarkdown: true,
        inWorkspace: true,
        hasOtherTabs: true,
        hasTabsRight: true,
        canReopen: true,
      }),
    ];

    for (const items of sampleMenus) {
      for (const item of items) {
        if (item.separator || !item.label) continue;
        expect(
          forbiddenEnd.test(item.label),
          `context menu label "${item.label}" ends with a forbidden suffix`,
        ).toBe(false);
      }
    }
  });

  it("extracts full root templates across nested <template> blocks", () => {
    const sample = [
      "<template>",
      "  <div>",
      "    <template v-if=\"ok\"><span>inner</span></template>",
      "    <kbd>after-nested</kbd>",
      "  </div>",
      "</template>",
    ].join("\n");
    expect(extractRootTemplate(sample)).toContain("<kbd>after-nested</kbd>");
    expect(extractRootTemplate(vueSources["./App.vue"] ?? "")).toContain(
      "UnusedImagesDialog",
    );
  });

  it("K-6: interface Vue templates never render <kbd> elements", () => {
    const violations: string[] = [];
    for (const [file, source] of Object.entries(vueSources)) {
      const tpl = extractRootTemplate(source);
      if (/<kbd\b/i.test(tpl)) {
        violations.push(file);
      }
    }
    expect(violations).toEqual([]);
  });

  it("V-2: stylesheets and Vue <style> blocks contain no backdrop-filter, will-change, or infinite animations", () => {
    const violations: string[] = [];

    const checkCss = (file: string, rawCss: string) => {
      const css = stripCssComments(rawCss);
      if (/(?:-webkit-)?backdrop-filter\s*:/i.test(css)) {
        violations.push(`${file}: backdrop-filter`);
      }
      if (/\bwill-change\s*:/i.test(css)) {
        violations.push(`${file}: will-change`);
      }
      if (
        /\banimation(?:-iteration-count)?\s*:[^;]*\binfinite\b/i.test(css)
      ) {
        violations.push(`${file}: infinite animation`);
      }
    };

    for (const [file, css] of Object.entries(cssSources)) {
      checkCss(file, css);
    }
    for (const [file, source] of Object.entries(vueSources)) {
      for (const style of extractStyleBlocks(source)) {
        checkCss(file, style);
      }
    }
    for (const [file, source] of Object.entries(editorStyleSources)) {
      const cleaned = stripCssComments(source);
      if (/backdropFilter|backdrop-filter/i.test(cleaned)) {
        violations.push(`${file}: backdrop-filter`);
      }
      if (/willChange|will-change/i.test(cleaned)) {
        violations.push(`${file}: will-change`);
      }
      if (/\banimation(?:IterationCount|-iteration-count)?\s*[:=][^;\n]*\binfinite\b/i.test(cleaned)) {
        violations.push(`${file}: infinite animation`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("P-2: Vue UI components and editor themes do not hardcode color literals in templates or styles", () => {
    const violations: string[] = [];
    const arbitraryColorClass =
      /\b(?:bg|text|border|ring|outline|fill|stroke|from|to|via)-\[(?:#[0-9a-f]{3,8}|rgba?\(|hsla?\()/i;
    const cssColorLiteral = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/i;
    const inlineStyleAttr = /\b:?style\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

    for (const [file, source] of Object.entries(vueSources)) {
      const tpl = extractRootTemplate(source);
      const cleaned = tpl.replace(/\bplaceholder="[^"]*"/g, "");
      if (arbitraryColorClass.test(cleaned)) {
        violations.push(`${file} <template>: hardcoded arbitrary color class`);
      }
      for (const match of cleaned.matchAll(inlineStyleAttr)) {
        const value = match[1] ?? match[2] ?? "";
        if (cssColorLiteral.test(value)) {
          violations.push(`${file} <template>: hardcoded inline style color`);
        }
      }
      for (const style of extractStyleBlocks(source)) {
        const cleanedStyle = stripCssComments(style);
        if (cssColorLiteral.test(cleanedStyle)) {
          violations.push(`${file} <style>: hardcoded color literal`);
        }
      }
    }
    const CODE_THEME_PALETTE_FILE = "./styles/code-themes.css";
    expect(cssSources["./style.css"]?.length).toBeGreaterThan(0);
    expect(cssSources["./editor/rendering/rendering.css"]?.length).toBeGreaterThan(0);
    expect(cssSources[CODE_THEME_PALETTE_FILE]?.length).toBeGreaterThan(0);
    for (const [file, css] of Object.entries(cssSources)) {
      if (file === CODE_THEME_PALETTE_FILE) continue;
      const cleanedCss = stripCssComments(css);
      if (cssColorLiteral.test(cleanedCss)) {
        violations.push(`${file}: hardcoded color literal`);
      }
    }
    for (const [file, source] of Object.entries(editorStyleSources)) {
      const themeStart = source.search(/EditorView\.(?:base)?theme\s*\(/i);
      if (themeStart !== -1) {
        const themeSlice = stripCssComments(source.slice(themeStart));
        if (cssColorLiteral.test(themeSlice)) {
          violations.push(`${file}: hardcoded color literal in EditorView theme`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("isolates CodeMirror layers inside the App editor host", () => {
    const appTemplate = extractRootTemplate(vueSources["./App.vue"] ?? "");
    const hostTag = appTemplate.match(/<[^>]*\bdata-editor-host\b[^>]*>/);
    expect(hostTag).not.toBeNull();
    expect(hostTag![0]).toMatch(/\bisolate\b/);
  });
});
