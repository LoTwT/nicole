import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig, type Plugin } from "vite";

const MARKDOWN_CODE_LANGUAGE_ID = "\0nicole-markdown-code-language";

export function decoupleMarkdownCodeLanguage(): Plugin {
  return {
    name: "nicole-decouple-markdown-code-language",
    enforce: "pre",
    resolveId(source, importer) {
      if (
        source === "@codemirror/lang-markdown" &&
        importer?.replaceAll("\\", "/").includes("/@codemirror/language-data/")
      ) {
        return MARKDOWN_CODE_LANGUAGE_ID;
      }
      return null;
    },
    load(id) {
      if (id === MARKDOWN_CODE_LANGUAGE_ID) {
        return [
          'import { LanguageSupport } from "@codemirror/language";',
          'import { markdownLanguage } from "@codemirror/lang-markdown";',
          "export function markdown() { return new LanguageSupport(markdownLanguage); }",
        ].join("\n");
      }
      return null;
    },
  };
}

function stripKatexLegacyFonts(): Plugin {
  return {
    name: "nicole-strip-katex-legacy-fonts",
    enforce: "pre",
    transform(code, id) {
      if (
        id.includes("?") ||
        !/\/katex\/dist\/katex(?:\.min)?\.css$/i.test(id.replaceAll("\\", "/"))
      ) {
        return null;
      }
      return code.replace(/@font-face\s*\{[^}]*\}/g, (rule) =>
        rule.replace(
          /,\s*url\([^()]+\.(?:woff|ttf)\)\s*format\(["'][^"']+["']\)/g,
          "",
        ),
      );
    },
  };
}

export default defineConfig({
  plugins: [
    decoupleMarkdownCodeLanguage(),
    stripKatexLegacyFonts(),
    vue(),
    tailwindcss(),
  ],
  resolve: {
    dedupe: ["katex"],
  },
  build: {
    license: { fileName: ".vite/licenses.json" },
  },
  server: {
    port: 5173,
    strictPort: true,
    watch: { ignored: ["**/.mygo/**", "**/build/**"] },
  },
});
