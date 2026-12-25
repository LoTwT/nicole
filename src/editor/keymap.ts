import { Prec } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";

import type { AppPlatform } from "../app/platform";
import type { CommandDefinition, CommandKeyBinding } from "../commands/types";
import { canonicalShortcut, commandBindings } from "../commands/keybinding-settings";
import { resolveKeyBinding } from "../commands/registry";

export function createCommandKeymap(
  commands: readonly CommandDefinition[],
  platform: AppPlatform,
) {
  const bindings = commands
    .filter((command) => command.scope === "editor")
    .flatMap((command) =>
      commandBindings(command).flatMap((binding) => {
        const key = resolveKeyBinding(binding, platform);
        if (key === null) return [];
        return [{
          key,
          run: (view: EditorView) => {
            if (view.compositionStarted || view.composing) return false;
            if (view.state.readOnly) return true;
            return command.run({ view, platform });
          },
        }];
      }),
    );
  const signature = (binding: CommandKeyBinding) => {
    const key = resolveKeyBinding(binding, platform);
    return key === null ? null : canonicalShortcut(key, platform) ?? key.toLowerCase();
  };
  const active = new Set(commands
    .filter((command) => command.scope === "editor" || command.scope === "app")
    .flatMap((command) => commandBindings(command).map(signature)));
  const removed = commands
    .filter((command) => command.scope === "editor")
    .flatMap((command) => (command.keys ?? [])
      .flatMap((binding) => {
        const key = resolveKeyBinding(binding, platform);
        if (key === null) return [];
        const sig = canonicalShortcut(key, platform) ?? key.toLowerCase();
        if (active.has(sig)) return [];
        return [{
          key,
          run: (view: EditorView) => !view.compositionStarted && !view.composing,
        }];
      }));
  return Prec.highest(keymap.of([...bindings, ...removed]));
}
