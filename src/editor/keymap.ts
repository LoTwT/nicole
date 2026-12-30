import { Prec } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import type { AppPlatform } from "../app/platform";
import { canonicalShortcut, commandBindings } from "../commands/keybinding-settings";
import { resolveKeyBinding } from "../commands/registry";
import type { CommandDefinition, CommandKeyBinding } from "../commands/types";

const toCodeMirrorKey = (key: string) => key.replace(/(?:^|(?<=-))space$/i, " ");

export function createCommandKeymap(commands: readonly CommandDefinition[], platform: AppPlatform) {
  const sig = (b: CommandKeyBinding) => {
    const k = resolveKeyBinding(b, platform);
    return k === null ? null : (canonicalShortcut(k, platform) ?? k.toLowerCase());
  };
  const editorCmds = commands.filter((c) => c.scope === "editor");
  const active = new Set(commands.filter((c) => c.scope === "editor" || c.scope === "app").flatMap((c) => commandBindings(c).map(sig)));
  const bindings = editorCmds.flatMap((cmd) =>
    commandBindings(cmd).flatMap((b) => {
      const k = resolveKeyBinding(b, platform);
      return k === null
        ? []
        : [{ key: toCodeMirrorKey(k), run: (v: EditorView) => (v.compositionStarted || v.composing ? false : v.state.readOnly ? true : cmd.run({ view: v, platform })) }];
    }),
  );
  const removed = editorCmds.flatMap((cmd) =>
    (cmd.keys ?? []).flatMap((b) => {
      const k = resolveKeyBinding(b, platform);
      return k === null || active.has(canonicalShortcut(k, platform) ?? k.toLowerCase())
        ? []
        : [{ key: toCodeMirrorKey(k), run: (v: EditorView) => !v.compositionStarted && !v.composing }];
    }),
  );
  return Prec.highest(keymap.of([...bindings, ...removed]));
}
