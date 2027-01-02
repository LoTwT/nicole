import { afterEach, expect, it } from "vitest";
import type { AppPlatform } from "../app/platform";
import { matchCommand } from "./keybinding";
import {
  commandBindings,
  findResetConflicts,
  inspectKeybinding,
  keyboardEventToKeybinding,
  setCommandKeybindings,
  validatedKeybindings,
  validateKeybinding,
} from "./keybinding-settings";
import { commandRegistry, commandShortcut } from "./registry";
import { shortcutSections } from "./shortcuts";

afterEach(() => setCommandKeybindings({}));

const validate = (
  id: string,
  key: string,
  overrides: Record<string, string> = {},
  platform: AppPlatform = "macos",
) => validateKeybinding(id, key, overrides, commandRegistry, platform);

const inspect = (
  id: string,
  key: string,
  overrides: Record<string, string> = {},
  platform: AppPlatform = "macos",
) => inspectKeybinding(id, key, overrides, commandRegistry, platform);

it("shares customized bindings between execution, labels, and history help", () => {
  setCommandKeybindings({ "format.bold": "Mod-Alt-b", "edit.undo": "Mod-Alt-z" });
  expect(commandShortcut("format.bold", "macos")).toBe("⌥⌘B");
  expect(
    matchCommand(
      new KeyboardEvent("keydown", { key: "b", metaKey: true, altKey: true }),
      "macos",
      commandRegistry,
      "editor",
    )?.id,
  ).toBe("format.bold");
  expect(
    matchCommand(new KeyboardEvent("keydown", { key: "b", metaKey: true }), "macos", commandRegistry, "editor"),
  ).toBeNull();
  expect(
    shortcutSections(commandRegistry, "macos")
      .find((section) => section.id === "edit")
      ?.entries.find((entry) => entry.id === "edit.undo")?.keys,
  ).toEqual(["⌥⌘Z"]);
});

it("rejects collisions and system text operations while allowing scoped defaults", () => {
  expect(validate("format.bold", "Mod-i")).toContain("冲突");
  expect(validate("format.bold", "Mod-v")).toContain("保留");
  expect(validate("app.settings", "Mod-Alt-i")).toContain("保留");
  expect(validate("format.bold", "b")).not.toBeNull();
  expect(validate("format.bold", "Mod-Alt-b")).toBeNull();
  const command = commandRegistry.find((item) => item.id === "format.bold")!;
  setCommandKeybindings({ "format.bold": "" });
  expect(commandBindings(command)).toEqual([]);
});

it("reserves q, h, and m only on macOS while keeping universal reserved chords on Windows and Linux", () => {
  for (const key of ["q", "h", "m"] as const) {
    expect(validate("format.bold", `Mod-${key}`)).toContain("保留");
  }

  for (const platform of ["windows", "linux"] as const) {
    for (const key of ["c", "x", "v", "a", ","] as const) {
      expect(validate("format.bold", `Ctrl-${key}`, {}, platform)).toContain("保留");
    }
    expect(inspect("edit.find-replace", "Ctrl-h", {}, platform)).toEqual({ kind: "ok" });
    expect(inspect("format.bold", "Ctrl-h", { "edit.find-replace": "" }, platform)).toEqual({ kind: "ok" });
    expect(inspect("format.bold", "Ctrl-m", {}, platform)).toEqual({ kind: "ok" });
    expect(inspect("format.bold", "Ctrl-q", {}, platform)).toEqual({ kind: "ok" });
  }
});

it("records live keyboard chords respecting layouts and rejecting dead Option/AltGr bindings", () => {
  expect(
    keyboardEventToKeybinding(
      new KeyboardEvent("keydown", { key: "∫", code: "KeyB", metaKey: true, altKey: true }),
      "macos",
    ),
  ).toBe("Mod-Alt-b");
  expect(
    keyboardEventToKeybinding(
      new KeyboardEvent("keydown", { key: "b", code: "KeyN", metaKey: true }),
      "macos",
    ),
  ).toBe("Mod-b");
  expect(
    keyboardEventToKeybinding(new KeyboardEvent("keydown", { key: "Meta", metaKey: true }), "macos"),
  ).toBeNull();
  expect(
    keyboardEventToKeybinding(new KeyboardEvent("keydown", { key: "b", code: "KeyB" }), "macos"),
  ).toBeNull();
  expect(
    keyboardEventToKeybinding(new KeyboardEvent("keydown", { key: "F5", code: "F5" }), "windows"),
  ).toBe("F5");

  expect(inspect("format.bold", "Alt-b")).toMatchObject({ kind: "error" });
  expect(inspect("format.bold", "Mod-Alt-b", {}, "windows")).toMatchObject({ kind: "error" });

  expect(inspect("format.bold", "Mod-i")).toMatchObject({
    kind: "conflict",
    replaceable: true,
    owners: [expect.objectContaining({ id: "format.italic" })],
  });
  expect(inspect("format.bold", "Mod-w")).toMatchObject({
    kind: "conflict",
    replaceable: false,
    owners: [expect.objectContaining({ id: "tab.close" })],
  });

  expect(
    findResetConflicts(
      "format.italic",
      { "format.bold": "Mod-i", "format.italic": "" },
      commandRegistry,
      "macos",
    ).map((owner) => owner.id),
  ).toEqual(["format.bold"]);

  expect(
    validatedKeybindings({ "file-tree.new-folder": "Mod-Alt-n" }, commandRegistry, "macos"),
  ).toEqual({ "app.new-folder": "Mod-Alt-n" });
  expect(
    validatedKeybindings(
      { "file-tree.new-folder": "Mod-Alt-n", "app.new-folder": "Mod-Shift-Alt-n" },
      commandRegistry,
      "macos",
    ),
  ).toEqual({ "app.new-folder": "Mod-Shift-Alt-n" });
});
