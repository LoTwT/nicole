import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig, type Plugin } from "vite";

const MARKDOWN_CODE_LANGUAGE_ID = "\0nicole-markdown-code-language";

function decoupleMarkdownCodeLanguage(): Plugin {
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

export default defineConfig({
  plugins: [decoupleMarkdownCodeLanguage(), vue(), tailwindcss()],
  build: {
    license: { fileName: ".vite/licenses.json" },
  },
  server: {
    port: 5173,
    strictPort: true,
    watch: { ignored: ["**/.mygo/**", "**/build/**"] },
  },
});
