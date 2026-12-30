import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

import { decoupleMarkdownCodeLanguage } from "./vite.config";

const nodeUnitTests = [
  "scripts/check-entry-bundle.test.mjs",
  "scripts/generate-release-downloads.test.mjs",
  "src/app/app-state.property.test.ts",
  "src/app/background.test.ts",
  "src/app/command-palette.test.ts",
  "src/app/context-menu.test.ts",
  "src/app/csv.test.ts",
  "src/app/file-tree.test.ts",
  "src/app/frontmatter.test.ts",
  "src/app/line-endings.test.ts",
  "src/app/link-references.test.ts",
  "src/app/outline.test.ts",
  "src/app/paths.test.ts",
  "src/app/platform.test.ts",
  "src/app/recent-layout.test.ts",
  "src/app/recovery.test.ts",
  "src/app/scroll-synchronization.test.ts",
  "src/app/settings-display.test.ts",
  "src/app/status.test.ts",
  "src/app/tabs.test.ts",
  "src/app/use-crash-recovery.test.ts",
  "src/app/use-workspace-navigation.test.ts",
  "src/app/watch-events.test.ts",
  "src/app/word-count.test.ts",
  "src/app/workspace-search.test.ts",
  "src/app/writing-preferences.test.ts",
  "src/commands/registry.test.ts",
  "src/commands/search.test.ts",
  "src/commands/shortcuts.test.ts",
  "src/commands/snippets.test.ts",
  "src/editor/headings.test.ts",
  "src/editor/large-document.test.ts",
  "src/editor/scroll.test.ts",
  "src/editor/tables/model.test.ts",
  "src/image-url.test.ts",
  "src/services/search.test.ts",
  "src/ui-contracts.test.ts",
];

export default defineConfig({
  plugins: [decoupleMarkdownCodeLanguage(), vue()],
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "node",
          isolate: false,
          include: nodeUnitTests,
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          environment: "jsdom",
          include: ["src/**/*.test.ts"],
          exclude: nodeUnitTests,
          setupFiles: ["src/test-setup.ts"],
        },
      },
    ],
  },
});
