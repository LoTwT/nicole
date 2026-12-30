import { getCommand, nativeAccelerator } from "../commands/registry";
import type { NativeMenuItem } from "../services/backend";
import { revealLabel, trashLabel, type AppPlatform } from "./platform";

export type MenuTarget = "file" | "folder" | "blank" | "tab" | "workspace-tools";
export interface ContextMenuOptions {
  target: MenuTarget; platform: AppPlatform; isMarkdown: boolean; isSettings?: boolean;
  inWorkspace: boolean; hasOtherTabs?: boolean; hasTabsRight?: boolean; canReopen?: boolean;
}

const SEP = (): NativeMenuItem => ({ id: "", label: "", separator: true });

export function buildContextMenu(options: ContextMenuOptions): NativeMenuItem[] {
  const { target, platform } = options;
  const accel = (id: string) => { const c = getCommand(id); return c ? (nativeAccelerator(c, platform) ?? undefined) : undefined; };
  const item = (id: string, label: string, extra?: { cmd?: string; disabled?: boolean }): NativeMenuItem => ({
    id, label,
    ...(extra?.cmd ? { accelerator: accel(extra.cmd) } : {}),
    ...(extra?.disabled !== undefined ? { disabled: extra.disabled } : {}),
  });
  const reveal = revealLabel(platform);

  if (target === "tab") {
    const isSettings = options.isSettings === true, inWsDoc = options.inWorkspace && !isSettings;
    return [
      item("close-tab", "关闭", { cmd: "tab.close" }),
      item("close-other-tabs", "关闭其他", { disabled: !options.hasOtherTabs }),
      item("close-tabs-right", "关闭右侧", { disabled: !options.hasTabsRight }),
      item("close-all-tabs", "关闭全部"), SEP(),
      item("reopen-tab", "重新打开关闭的标签页", { cmd: "tab.reopen", disabled: !options.canReopen }), SEP(),
      item("reveal-in-tree", "在文件树中定位", { disabled: !inWsDoc }),
      item("reveal", reveal, { disabled: isSettings }), SEP(),
      item("copy-path", "复制路径", { disabled: isSettings }),
      item("copy-relative-path", "复制相对路径", { disabled: !inWsDoc }),
    ];
  }
  if (target === "blank") {
    return [
      item("new-file", "新建文件", { cmd: "app.new-file" }),
      item("new-folder", "新建文件夹", { cmd: "file-tree.new-folder" }), SEP(),
      item("reveal", reveal), SEP(), item("copy-path", "复制路径"), SEP(),
      item("app.close-workspace", "关闭工作区"),
    ];
  }
  if (target === "workspace-tools") {
    return [
      item("app.reveal-workspace", reveal), item("copy-workspace-path", "复制路径"), SEP(),
      item("app.close-workspace", "关闭工作区"),
    ];
  }
  return [
    item("new-file", "新建文件", { cmd: "app.new-file" }),
    item("new-folder", "新建文件夹", { cmd: "file-tree.new-folder" }),
    item("rename", "重命名", { cmd: "file-tree.rename" }),
    item("trash", trashLabel(platform), { cmd: "file-tree.trash" }), SEP(),
    ...(target === "file" && !options.isMarkdown ? [item("open-default-app", "用默认应用打开")] : []),
    item("reveal", reveal), SEP(),
    item("copy-path", "复制路径"), item("copy-relative-path", "复制相对路径"),
  ];
}
