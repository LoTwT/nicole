import { describe, expect, it } from "vitest";

import { commandRegistry } from "./registry";
import {
  filterCommands,
  loadPinyinMatcher,
  readRecentCommandIds,
  RECENT_COMMANDS_KEY,
  rememberRecentCommandId,
  type CommandStorage,
} from "./search";
import type { CommandDefinition } from "./types";

function fakeStorage(initial: Record<string, string> = {}): CommandStorage {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
}

const matchedIds = (
  commands: readonly CommandDefinition[],
  query: string,
  options?: Parameters<typeof filterCommands>[2],
) => filterCommands(commands, query, options).map((command) => command.id);

describe("command search", () => {
  it("matches full pinyin, initials, labels and aliases", async () => {
    const matcher = await loadPinyinMatcher();

    expect(matchedIds(commandRegistry, "biaoti", { matcher })).toEqual(
      expect.arrayContaining(["format.heading-1", "format.heading-2", "format.heading-3"]),
    );
    expect(matchedIds(commandRegistry, "bt", { matcher })).toContain("format.heading-1");
    expect(matchedIds(commandRegistry, "bold", { matcher })).toContain("format.bold");
    expect(matchedIds(commandRegistry, "表格", { matcher })).toContain("insert.table");
    expect(matchedIds(commandRegistry, "只读对照", { matcher })).toContain("nav.toggle-comparison");

    const withoutAliases: CommandDefinition = {
      id: "test.heading",
      label: "标题",
      group: "paragraph",
      scope: "editor",
      inSlashMenu: true,
      run: () => true,
    };
    expect(matchedIds([withoutAliases], "bt", { matcher })).toEqual(["test.heading"]);
  });

  it("does not match a query containing whitespace", () => {
    expect(filterCommands(commandRegistry, "bold ")).toEqual([]);
    expect(filterCommands(commandRegistry, " ")).toEqual([]);
  });

  it("keeps recently used commands in front while filtering", () => {
    const commands = commandRegistry.filter(
      (c) => c.id === "format.bold" || c.id === "format.italic",
    );
    expect(matchedIds(commands, "", { recentIds: ["format.italic"] })).toEqual(["format.italic", "format.bold"]);
    expect(matchedIds(commands, "i", { recentIds: ["format.italic"] })).toEqual(["format.italic", "format.bold"]);
    expect(matchedIds(commands, "", { recentIds: ["format.italic", "format.bold"] }))
      .toEqual(["format.italic", "format.bold"]);
    expect(matchedIds(commands, "", { recentIds: ["format.bold", "format.italic"] }))
      .toEqual(["format.bold", "format.italic"]);
  });

  it("stores recent ids without breaking on bad storage", () => {
    const storage = fakeStorage();
    const first = rememberRecentCommandId("format.bold", storage);
    const second = rememberRecentCommandId("format.italic", storage);
    expect(first).toEqual(["format.bold"]);
    expect(second).toEqual(["format.italic", "format.bold"]);
    expect(readRecentCommandIds(storage)).toEqual(second);
    expect(readRecentCommandIds(fakeStorage({ [RECENT_COMMANDS_KEY]: "not json" }))).toEqual([]);
  });
});
