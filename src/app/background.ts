import type { BackgroundSettings } from "../services/backend";

export type BackgroundFit = "cover" | "contain" | "repeat";
export type BackgroundPosition =
  | "center" | "top" | "bottom" | "left" | "right" | "top-left" | "top-right" | "bottom-left" | "bottom-right";

export interface NormalizedBackgroundSettings {
  imageFile: string; detectedTheme: "" | "light" | "dark";
  opacity: number; fit: BackgroundFit; position: BackgroundPosition;
}

export const DEFAULT_BACKGROUND_OPACITY = 0.18;
export const BACKGROUND_FIT_OPTIONS: readonly { id: BackgroundFit; label: string }[] = [
  { id: "cover", label: "铺满" }, { id: "contain", label: "完整显示" }, { id: "repeat", label: "平铺" },
];
const POSITION_DEFS: readonly [BackgroundPosition, string, string][] = [
  ["center", "居中", "center center"], ["top", "顶部", "center top"], ["bottom", "底部", "center bottom"],
  ["left", "左侧", "left center"], ["right", "右侧", "right center"], ["top-left", "左上", "left top"],
  ["top-right", "右上", "right top"], ["bottom-left", "左下", "left bottom"], ["bottom-right", "右下", "right bottom"],
];
export const BACKGROUND_POSITION_OPTIONS: readonly { id: BackgroundPosition; label: string }[] =
  POSITION_DEFS.map(([id, label]) => ({ id, label }));
const POSITION_CSS = Object.fromEntries(POSITION_DEFS.map(([id, , css]) => [id, css])) as Record<BackgroundPosition, string>;
const FILE_PATTERN = /^background-[0-9a-f]{16}\.(png|jpe?g|gif|webp)$/;

export const defaultBackgroundSettings = (): NormalizedBackgroundSettings => ({
  imageFile: "", detectedTheme: "", opacity: DEFAULT_BACKGROUND_OPACITY, fit: "cover", position: "center",
});
export const clampBackgroundOpacity = (v: number): number =>
  !Number.isFinite(v) || v <= 0 ? DEFAULT_BACKGROUND_OPACITY : Math.round(Math.min(1, Math.max(0.05, v)) * 100) / 100;
export const isBackgroundFit = (v: unknown): v is BackgroundFit => v === "cover" || v === "contain" || v === "repeat";
export const isBackgroundPosition = (v: unknown): v is BackgroundPosition => typeof v === "string" && Object.hasOwn(POSITION_CSS, v);

export function normalizeBackgroundSettings(raw?: Partial<BackgroundSettings> | null): NormalizedBackgroundSettings {
  const trimmed = typeof raw?.imageFile === "string" ? raw.imageFile.trim() : "";
  const imageFile = FILE_PATTERN.test(trimmed) ? trimmed : "";
  return {
    imageFile,
    detectedTheme: imageFile && (raw?.detectedTheme === "light" || raw?.detectedTheme === "dark") ? raw.detectedTheme : "",
    opacity: typeof raw?.opacity === "number" ? clampBackgroundOpacity(raw.opacity) : DEFAULT_BACKGROUND_OPACITY,
    fit: isBackgroundFit(raw?.fit) ? raw.fit : "cover",
    position: isBackgroundPosition(raw?.position) ? raw.position : "center",
  };
}

export const backgroundImageUrl = (imageFile: string): string | null => {
  const trimmed = imageFile.trim();
  return FILE_PATTERN.test(trimmed) ? `nicole-image://localhost/app/background/${trimmed}` : null;
};

export function backgroundLayerStyle(s: NormalizedBackgroundSettings): Record<string, string> | null {
  const url = backgroundImageUrl(s.imageFile);
  return url === null ? null : {
    backgroundImage: `url("${url}")`, opacity: String(clampBackgroundOpacity(s.opacity)),
    backgroundSize: s.fit === "repeat" ? "auto" : s.fit, backgroundRepeat: s.fit === "repeat" ? "repeat" : "no-repeat",
    backgroundPosition: POSITION_CSS[s.position],
  };
}
