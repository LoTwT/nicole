import type { LargeDocumentReason } from "../editor/large-document";
import { errorText } from "./format";

export type SavePhase = "idle" | "editing" | "saving" | "saved" | "failed" | "mixed" | "paused";
type BannerKind =
  | "deleted" | "external-modified" | "save-failed" | "mixed-line-endings"
  | "large-document-forced" | "large-document-warn" | "single-file" | "restored";
type BannerAction =
  | "retry" | "load-disk" | "keep-mine" | "resave" | "close-tab"
  | "keep-restored" | "use-disk" | "switch-source" | "dismiss-large-warning";
interface LargeDocInfo { readonly reason: LargeDocumentReason; readonly utf8Bytes: number; readonly maxLineLength: number }

export interface Banner {
  kind: BannerKind; message: string; tone: "danger" | "warning" | "info";
  actions: readonly BannerAction[]; detail?: string;
}

export const BANNER_ACTION_LABELS: Record<BannerAction, string> = {
  retry: "重试", "load-disk": "载入磁盘版本", "keep-mine": "保留我的版本",
  resave: "重新保存", "close-tab": "关闭标签页", "keep-restored": "保留恢复内容",
  "use-disk": "使用磁盘版本", "switch-source": "切换到源码模式", "dismiss-large-warning": "忽略提示",
};

const SAVE_FAILURE_RULES: readonly [RegExp, string][] = [
  [/read-only|readonly|read only file system/, "文件是只读的，无法保存"],
  [/permission denied|operation not permitted|access denied/, "没有权限保存这个文件"],
  [/no space left|disk full|quota exceeded/, "磁盘空间不足，无法保存"],
  [/no such file|not exist|file not found/, "文件已被删除或移走，无法保存"],
  [/outside the folder|outside the workspace|path is outside/, "文件路径超出工作区，无法保存"],
  [/folder changed|generation/, "工作区已切换，无法保存到原文件"],
  [/not a regular file/, "文件类型发生变化，无法保存"],
];
const FOLDER_FAILURE_RULES: readonly [RegExp, string][] = [
  [/permission denied|operation not permitted|access denied/, "没有权限打开这个文件夹"],
  [/not a folder|not a directory/, "所选项目不是文件夹"],
  [/folder cannot be opened/, "不能把这个文件夹作为工作区"],
  [/folder was not chosen|folder is not absolute/, "无法打开这个文件夹"],
];

export const saveFailureMessage = (error: string): string =>
  SAVE_FAILURE_RULES.find(([re]) => re.test(error.toLowerCase()))?.[1] ?? "保存失败，请稍后重试";
export const folderOpenFailureMessage = (error: unknown): string =>
  FOLDER_FAILURE_RULES.find(([re]) => re.test(errorText(error).toLowerCase()))?.[1] ?? "打开文件夹失败，请稍后重试";

function largeReason(info: LargeDocInfo): string {
  const mb = `${(info.utf8Bytes / (1024 * 1024)).toFixed(1)} MB`, chars = info.maxLineLength.toLocaleString("en-US");
  return info.reason === "both" ? `文档较大（约 ${mb}）且包含超长单行（${chars} 字符）`
    : info.reason === "long-line" ? `文档包含超长单行（${chars} 字符）` : `文档较大（约 ${mb}）`;
}

export function selectBanner(input: {
  deleted: boolean; externallyModified: boolean; saveError: string | null; saveErrorDetail?: string | null;
  mixedLineEndings: boolean; singleFile: boolean; restored?: boolean;
  largeDocumentForced?: LargeDocInfo | null; largeDocumentWarn?: LargeDocInfo | null;
}): Banner | null {
  const make = (kind: BannerKind, tone: Banner["tone"], message: string, actions: readonly BannerAction[] = [], detail?: string): Banner =>
    ({ kind, tone, message, actions, detail });
  if (input.deleted) return make("deleted", "danger", "此文件已在磁盘上被删除或移走，内容仍保留在这个标签页中", ["resave", "close-tab"]);
  if (input.externallyModified) return make("external-modified", "warning", "此文件已在 Nicole 之外被修改", ["load-disk", "keep-mine"]);
  if (input.saveError !== null) return make("save-failed", "danger", input.saveError, ["retry"], input.saveErrorDetail ?? undefined);
  if (input.restored) return make("restored", "warning", "这是恢复的内容", ["keep-restored", "use-disk"]);
  if (input.mixedLineEndings) return make("mixed-line-endings", "warning", "换行风格混合，未自动保存；切换或关闭时可以放弃更改");
  if (input.largeDocumentForced) return make("large-document-forced", "warning", `${largeReason(input.largeDocumentForced)}，已自动使用源码模式编辑（对照预览已禁用）`);
  if (input.largeDocumentWarn) return make("large-document-warn", "warning", `${largeReason(input.largeDocumentWarn)}，建议切换为源码模式以保持流畅`, ["switch-source", "dismiss-large-warning"]);
  return input.singleFile ? make("single-file", "info", "这个文件不在已打开的文件夹中") : null;
}

export interface SaveStatusPresentation { label: string; tone: "muted" | "success" | "warning" | "danger" }
const SAVE_STATUS: Partial<Record<SavePhase, SaveStatusPresentation>> = {
  editing: { label: "编辑中", tone: "muted" }, saving: { label: "保存中", tone: "muted" },
  saved: { label: "已保存", tone: "success" }, failed: { label: "保存失败", tone: "danger" },
  paused: { label: "已暂停自动保存", tone: "warning" },
};
export const saveStatusPresentation = (phase: SavePhase, mixed: boolean): SaveStatusPresentation | null =>
  mixed ? { label: "换行风格混合，未自动保存", tone: "warning" } : (SAVE_STATUS[phase] ?? null);
export const tabProblem = (deleted: boolean, mixed: boolean, failed: boolean): "danger" | "warning" | null =>
  deleted || failed ? "danger" : mixed ? "warning" : null;
