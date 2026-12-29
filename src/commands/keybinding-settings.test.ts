import { afterEach, expect, it } from "vitest";
import {
  commandBindings,
  findResetConflicts,
  inspectKeybinding,
  keyboardEventToKeybinding,
  setCommandKeybindings,
  validateKeybinding,
} from "./keybinding-settings";
import { commandRegistry, commandShortcut } from "./registry";
import { matchCommand } from "./keybinding";
import { shortcutSections } from "./shortcuts";
afterEach(() => setCommandKeybindings({}));
it("shares customized bindings between execution, labels, and history help", () => {
  setCommandKeybindings({
    "format.bold": "Mod-Alt-b",
    "edit.undo": "Mod-Alt-z",
  });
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
    matchCommand(
      new KeyboardEvent("keydown", { key: "b", metaKey: true }),
      "macos",
      commandRegistry,
      "editor",
    ),
  ).toBeNull();
  expect(
    shortcutSections(commandRegistry, "macos")
      .find((section) => section.id === "edit")
      ?.entries.find((entry) => entry.id === "edit.undo")?.keys,
  ).toEqual(["⌥⌘Z"]);
});
it("rejects collisions and system text operations while allowing scoped defaults", () => {
  expect(
    validateKeybinding("format.bold", "Mod-i", {}, commandRegistry, "macos"),
  ).toContain("冲突");
  expect(
    validateKeybinding("format.bold", "Mod-v", {}, commandRegistry, "macos"),
  ).toContain("保留");
  expect(
    validateKeybinding(
      "app.settings",
      "Mod-Alt-i",
      {},
      commandRegistry,
      "macos",
    ),
  ).toContain("保留");
  expect(
    validateKeybinding("format.bold", "b", {}, commandRegistry, "macos"),
  ).not.toBeNull();
  expect(
    validateKeybinding(
      "format.bold",
      "Mod-Alt-b",
      {},
      commandRegistry,
      "macos",
    ),
  ).toBeNull();
  const command = commandRegistry.find((item) => item.id === "format.bold")!;
  setCommandKeybindings({ "format.bold": "" });
  expect(commandBindings(command)).toEqual([]);
});

it("reserves q, h, and m only on macOS while keeping universal reserved chords on Windows and Linux", () => {
  for (const key of ["q", "h", "m"] as const) {
    expect(
      validateKeybinding(
        "format.bold",
        `Mod-${key}`,
        {},
        commandRegistry,
        "macos",
      ),
    ).toContain("保留");
  }

  for (const platform of ["windows", "linux"] as const) {
    for (const key of ["c", "x", "v", "a", ","] as const) {
      expect(
        validateKeybinding(
          "format.bold",
          `Ctrl-${key}`,
          {},
          commandRegistry,
          platform,
        ),
      ).toContain("保留");
    }
    expect(
      inspectKeybinding(
        "edit.find-replace",
        "Ctrl-h",
        {},
        commandRegistry,
        platform,
      ),
    ).toEqual({ kind: "ok" });
    expect(
      inspectKeybinding(
        "format.bold",
        "Ctrl-h",
        { "edit.find-replace": "" },
        commandRegistry,
        platform,
      ),
    ).toEqual({ kind: "ok" });
    expect(
      inspectKeybinding("format.bold", "Ctrl-m", {}, commandRegistry, platform),
    ).toEqual({ kind: "ok" });
    expect(
      inspectKeybinding("format.bold", "Ctrl-q", {}, commandRegistry, platform),
    ).toEqual({ kind: "ok" });
  }
});

it("records live keyboard chords respecting layouts and rejecting dead Option/AltGr bindings", () => {
  expect(
    keyboardEventToKeybinding(
      new KeyboardEvent("keydown", {
        key: "∫",
        code: "KeyB",
        metaKey: true,
        altKey: true,
      }),
      "macos",
    ),
  ).toBe("Mod-Alt-b");
  expect(
    keyboardEventToKeybinding(
      new KeyboardEvent("keydown", {
        key: "b",
        code: "KeyN",
        metaKey: true,
      }),
      "macos",
    ),
  ).toBe("Mod-b");
  expect(
    keyboardEventToKeybinding(
      new KeyboardEvent("keydown", { key: "Meta", metaKey: true }),
      "macos",
    ),
  ).toBeNull();
  expect(
    keyboardEventToKeybinding(
      new KeyboardEvent("keydown", { key: "b", code: "KeyB" }),
      "macos",
    ),
  ).toBeNull();
  expect(
    keyboardEventToKeybinding(
      new KeyboardEvent("keydown", { key: "F5", code: "F5" }),
      "windows",
    ),
  ).toBe("F5");

  expect(
    inspectKeybinding("format.bold", "Alt-b", {}, commandRegistry, "macos"),
  ).toMatchObject({ kind: "error" });
  expect(
    inspectKeybinding(
      "format.bold",
      "Mod-Alt-b",
      {},
      commandRegistry,
      "windows",
    ),
  ).toMatchObject({ kind: "error" });

  const conflict = inspectKeybinding(
    "format.bold",
    "Mod-i",
    {},
    commandRegistry,
    "macos",
  );
  expect(conflict).toMatchObject({
    kind: "conflict",
    replaceable: true,
    owners: [expect.objectContaining({ id: "format.italic" })],
  });

  const fixedConflict = inspectKeybinding(
    "format.bold",
    "Mod-w",
    {},
    commandRegistry,
    "macos",
  );
  expect(fixedConflict).toMatchObject({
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
});
