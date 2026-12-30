import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";

import type { AppPlatform } from "../app/platform";
import { createCommandKeymap } from "../editor/keymap";
import { forAll } from "../test-property";
import { appCommands } from "./app";
import {
  canCustomizeCommand,
  canonicalShortcut,
  parseKeyString,
  setCommandKeybindings,
  validateKeybinding,
  validatedKeybindings,
} from "./keybinding-settings";
import { matchesRetiredAppShortcut } from "./keybinding";
import {
  commandRegistry,
  formatKeyBinding,
  nativeAccelerator,
} from "./registry";
import { normalizeSearchText, textMatchRank, type PinyinMatcher } from "./search";
import { shortcutSections } from "./shortcuts";

describe("commands and keybinding historical-bug properties", () => {
  it("parseKeyString preserves dash and symbol keys across all platforms (E1a, E7)", () => {
    const platforms: readonly AppPlatform[] = ["macos", "windows", "linux"];
    const keys = ["-", "=", "[", "]", "a", "k", "0", "9", "Enter", "Escape", "Tab", "ArrowUp"];
    const modCombos = [
      ["Mod"],
      ["Mod", "Shift"],
      ["Mod", "Alt"],
      ["Ctrl", "Shift"],
      ["Alt", "Shift"],
    ];

    forAll(200, 0x5ec4, (rng) => {
      const platform = rng.pick(platforms);
      const mods = rng.pick(modCombos);
      const key = rng.pick(keys);
      const raw = `${mods.join("-")}-${key}`;
      const parsed = parseKeyString(raw, platform);
      expect(parsed).not.toBeNull();
      expect(parsed!.key).toBe(key.toLowerCase());
      if (mods.includes("Mod")) {
        expect(parsed!.meta).toBe(platform === "macos");
        expect(parsed!.ctrl).toBe(platform !== "macos");
      }
      const canonical = canonicalShortcut(raw, platform);
      if (!["Enter", "Escape", "Tab", "ArrowUp"].includes(key)) {
        expect(canonical).not.toBeNull();
      }
    });
  });

  it("matchesRetiredAppShortcut cannot be spoofed by randomized override strings (E1b)", () => {
    const platforms: readonly AppPlatform[] = ["macos", "windows", "linux"];
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789:-[]{}\", ";
    try {
      forAll(120, 0xe1b2, (rng) => {
        const platform = rng.pick(platforms);
        const value = rng.pick([
          "Mod-Alt-s",
          "retired:app.save",
          JSON.stringify({ retired: "app.save" }),
          "",
          rng.string(alphabet, 0, 24),
        ]);
        setCommandKeybindings({ "app.save": value });
        const defaultSaveEvent = new KeyboardEvent("keydown", {
          key: "s",
          metaKey: platform === "macos",
          ctrlKey: platform !== "macos",
        });
        expect(
          matchesRetiredAppShortcut(defaultSaveEvent, platform, appCommands),
        ).toBe(true);

        const unrelatedEvent = new KeyboardEvent("keydown", {
          key: "q",
          altKey: true,
        });
        expect(
          matchesRetiredAppShortcut(unrelatedEvent, platform, appCommands),
        ).toBe(false);
      });
    } finally {
      setCommandKeybindings({});
    }
  });

  it("shortcutSections partitions command IDs uniquely and never mutates non-customizable commands (#81d, #33)", () => {
    const platforms: readonly AppPlatform[] = ["macos", "windows", "linux"];
    try {
      forAll(60, 0x81d4, (rng) => {
        const platform = rng.pick(platforms);
        const overrides: Record<string, string> = {};
        for (const cmd of commandRegistry) {
          if (rng.bool(0.25)) {
            overrides[cmd.id] = rng.pick(["Mod-Shift-y", "Mod-Alt-z", "Mod-c", ""]);
          }
        }
        const valid = validatedKeybindings(overrides, commandRegistry, platform);
        for (const cmd of commandRegistry) {
          if (!canCustomizeCommand(cmd.id)) {
            expect(valid[cmd.id]).toBeUndefined();
          }
          if (cmd.requiresClosedTab) {
            expect(cmd.requiresWorkspace).toBe(true);
          }
        }
        setCommandKeybindings(valid);
        const sections = shortcutSections(commandRegistry, platform, {
          includeUnbound: rng.bool(),
        });
        const seenIds = new Set<string>();
        for (const section of sections) {
          for (const item of section.entries) {
            if (item.id) {
              expect(seenIds.has(item.id)).toBe(false);
              seenIds.add(item.id);
            }
          }
        }
      });
    } finally {
      setCommandKeybindings({});
    }
  });

  it("validatedKeybindings always returns a conflict-free effective binding table (A8)", () => {
    const platforms: readonly AppPlatform[] = ["macos", "windows", "linux"];
    const ids = ["format.bold", "format.italic", "format.code", "format.link", "app.save"];
    const candidateKeys = ["Mod-c", "Mod-v", "Mod-b", "Mod-i", "Mod-e", "Mod-k", "Mod-Shift-y", "Mod-Alt-u", ""];

    forAll(150, 0xa8d8, (rng) => {
      const platform = rng.pick(platforms);
      const raw: Record<string, string> = {};
      for (const id of ids) {
        if (rng.bool(0.6)) raw[id] = rng.pick(candidateKeys);
      }
      const valid = validatedKeybindings(raw, commandRegistry, platform);
      for (const [id, key] of Object.entries(valid)) {
        expect(validateKeybinding(id, key, valid, commandRegistry, platform)).toBeNull();
      }
    });

    const regression = validatedKeybindings(
      { "format.bold": "Mod-c", "format.italic": "Mod-b" },
      commandRegistry,
      "macos",
    );
    expect(regression).toEqual({});
  });

  it("textMatchRank short-circuit matches exact minimum rank across queries with pinyin matcher (Invariant B10)", () => {
    const table: Readonly<Record<string, readonly [string, string]>> = {
      加粗: ["jiacu", "jc"],
      斜体: ["xieti", "xt"],
      代码块: ["daimakuai", "dmk"],
      查找并替换: ["chazhaobingtihuan", "czbth"],
      新建文件: ["xinjianwenjian", "xjwj"],
      打开文件夹: ["dakaiwenjianjia", "dkwjj"],
      "Format Bold": ["formatbold", "fb"],
    };
    const matcher: PinyinMatcher = {
      full: (value) => table[value]?.[0] ?? normalizeSearchText(value),
      initials: (value) => table[value]?.[1] ?? normalizeSearchText(value),
    };
    const isSubseq = (value: string, query: string): boolean => {
      let qi = 0;
      for (let i = 0; i < value.length && qi < query.length; i += 1) {
        if (value[i] === query[qi]) qi += 1;
      }
      return qi === query.length;
    };
    const rawRank = (value: string, query: string, base: number): number | null => {
      if (!value || !query) return null;
      if (value.startsWith(query)) return base;
      if (value.includes(query)) return base + 1;
      return isSubseq(value, query) ? base + 2 : null;
    };
    const oracleRank = (text: string, query: string, base = 0): number | null => {
      const q = normalizeSearchText(query);
      if (!q) return base;
      const candidates = [
        rawRank(normalizeSearchText(text), q, base),
        rawRank(normalizeSearchText(matcher.full(text)), q, base + 2),
        rawRank(normalizeSearchText(matcher.initials(text)), q, base + 4),
      ].filter((v): v is number => v !== null);
      return candidates.length > 0 ? Math.min(...candidates) : null;
    };

    const labels = Object.keys(table);
    const queries = ["b", "bold", "加", "加粗", "jc", "jia", "daima", "dmk", "cz", "wj", "f", "xyz", ""];
    forAll(200, 0xb10a, (rng) => {
      const label = rng.pick(labels);
      const query = normalizeSearchText(rng.pick(queries));
      const base = rng.pick([0, 2, 6]);
      expect(textMatchRank(label, query, matcher, base)).toBe(
        oracleRank(label, query, base),
      );
    });
  });

  it("platform-specific q/h/m reservation, glyph-free nativeAccelerator Meta->Super distinction, and Mod-Space keymap execution hold (#113)", () => {
    const unbindFindReplace = { "edit.find-replace": "" };
    for (const letter of ["q", "h", "m"]) {
      expect(
        validateKeybinding("format.bold", `Mod-${letter}`, unbindFindReplace, commandRegistry, "macos"),
      ).not.toBeNull();
      expect(
        validateKeybinding("format.bold", `Mod-${letter}`, unbindFindReplace, commandRegistry, "windows"),
      ).toBeNull();
      expect(
        validateKeybinding("format.bold", `Mod-${letter}`, unbindFindReplace, commandRegistry, "linux"),
      ).toBeNull();
    }

    const platforms: readonly AppPlatform[] = ["macos", "windows", "linux"];
    const chords = [
      "Mod-z",
      "Mod-Shift-z",
      "Mod-Alt-v",
      "Ctrl-z",
      "Meta-z",
      "Ctrl-Meta-s",
      "Alt-Shift-/",
      "Mod-Space",
    ];
    try {
      forAll(120, 0x113a, (rng) => {
        const platform = rng.pick(platforms);
        const chord = rng.pick(chords);
        setCommandKeybindings({ "edit.undo": chord });
        const undoCmd = commandRegistry.find((c) => c.id === "edit.undo")!;
        const acc = nativeAccelerator(undoCmd, platform);
        expect(acc).not.toBeNull();
        expect(/[⌘⌥⌃⇧]/.test(acc!)).toBe(false);
      });
    } finally {
      setCommandKeybindings({});
    }

    setCommandKeybindings({ "edit.undo": "Meta-z" });
    try {
      const undoCmd = commandRegistry.find((c) => c.id === "edit.undo")!;
      expect(nativeAccelerator(undoCmd, "windows")).toBe("Super+z");
      expect(nativeAccelerator(undoCmd, "linux")).toBe("Super+z");
      expect(formatKeyBinding({ key: "Meta-z" }, "windows")).toBe("Win+Z");
      expect(formatKeyBinding({ key: "Meta-z" }, "linux")).toBe("Super+Z");
    } finally {
      setCommandKeybindings({});
    }

    let fired = 0;
    const host = document.createElement("div");
    document.body.append(host);
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: "hello",
        extensions: [
          createCommandKeymap(
            [
              {
                id: "test.mod-space",
                label: "Test Space",
                group: "inline",
                scope: "editor",
                keys: [{ key: "Mod-Space" }],
                run: () => {
                  fired += 1;
                  return true;
                },
              },
            ],
            "linux",
          ),
        ],
      }),
    });
    try {
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: " ",
          code: "Space",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(fired).toBe(1);
    } finally {
      view.destroy();
      host.remove();
    }
  });
});
