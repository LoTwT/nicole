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

export interface ViewportScrollTarget {
  readonly scrollX: number;
  readonly scrollY: number;
  scrollTo(x: number, y: number): void;
  addEventListener(type: "scroll", listener: () => void): void;
  removeEventListener(type: "scroll", listener: () => void): void;
}

export function lockViewportScroll(
  target: ViewportScrollTarget = window,
  scheduleFrame: (cb: () => void) => unknown = typeof requestAnimationFrame === "function" ? requestAnimationFrame : () => 0,
): () => void {
  const reset = () => {
    if (target.scrollX !== 0 || target.scrollY !== 0) target.scrollTo(0, 0);
  };
  reset();
  scheduleFrame(reset);
  target.addEventListener("scroll", reset);
  return () => target.removeEventListener("scroll", reset);
}
