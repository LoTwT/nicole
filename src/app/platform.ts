export type AppPlatform = "macos" | "windows" | "linux";

export const appPlatform = (os: string): AppPlatform =>
  os === "darwin" || os === "macos" ? "macos" : os === "windows" || os === "win32" ? "windows" : "linux";

export const isMac = (platform: AppPlatform): boolean => platform === "macos";

export const revealLabel = (platform: AppPlatform): string =>
  platform === "windows"
    ? "在资源管理器中显示"
    : platform === "linux"
      ? "在文件管理器中显示"
      : "在 Finder 中显示";

export const trashLabel = (platform: AppPlatform): string =>
  isMac(platform) ? "移到废纸篓" : "移到回收站";
