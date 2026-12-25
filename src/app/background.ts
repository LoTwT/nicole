import type { BackgroundSettings } from "../services/backend";

export type BackgroundFit = "cover" | "contain" | "repeat";

export type BackgroundPosition =
  | "center"
  | "top"
  | "bottom"
  | "left"
  | "right"
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right";

export type BackgroundDetectedTheme = "" | "light" | "dark";

export interface NormalizedBackgroundSettings {
  imageFile: string;
  detectedTheme: BackgroundDetectedTheme;
  opacity: number;
  fit: BackgroundFit;
  position: BackgroundPosition;
}

export const DEFAULT_BACKGROUND_OPACITY = 0.18;
export const MIN_BACKGROUND_OPACITY = 0.05;
export const MAX_BACKGROUND_OPACITY = 1;

export const BACKGROUND_FIT_OPTIONS: readonly {
  id: BackgroundFit;
  label: string;
}[] = [
  { id: "cover", label: "铺满" },
  { id: "contain", label: "完整显示" },
  { id: "repeat", label: "平铺" },
];

export const BACKGROUND_POSITION_OPTIONS: readonly {
  id: BackgroundPosition;
  label: string;
}[] = [
  { id: "center", label: "居中" },
  { id: "top", label: "顶部" },
  { id: "bottom", label: "底部" },
  { id: "left", label: "左侧" },
  { id: "right", label: "右侧" },
  { id: "top-left", label: "左上" },
  { id: "top-right", label: "右上" },
  { id: "bottom-left", label: "左下" },
  { id: "bottom-right", label: "右下" },
];

const BACKGROUND_FILE_PATTERN = /^background-[0-9a-f]{16}\.(png|jpe?g|gif|webp)$/;

const BACKGROUND_POSITION_CSS: Record<BackgroundPosition, string> = {
  center: "center center",
  top: "center top",
  bottom: "center bottom",
  left: "left center",
  right: "right center",
  "top-left": "left top",
  "top-right": "right top",
  "bottom-left": "left bottom",
  "bottom-right": "right bottom",
};

export function defaultBackgroundSettings(): NormalizedBackgroundSettings {
  return {
    imageFile: "",
    detectedTheme: "",
    opacity: DEFAULT_BACKGROUND_OPACITY,
    fit: "cover",
    position: "center",
  };
}

export function clampBackgroundOpacity(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return DEFAULT_BACKGROUND_OPACITY;
  }
  const clamped = Math.min(
    MAX_BACKGROUND_OPACITY,
    Math.max(MIN_BACKGROUND_OPACITY, value),
  );
  return Math.round(clamped * 100) / 100;
}

export function isBackgroundFit(value: unknown): value is BackgroundFit {
  return value === "cover" || value === "contain" || value === "repeat";
}

export function isBackgroundPosition(
  value: unknown,
): value is BackgroundPosition {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(BACKGROUND_POSITION_CSS, value)
  );
}

export function normalizeBackgroundSettings(
  raw?: Partial<BackgroundSettings> | null,
): NormalizedBackgroundSettings {
  const imageFile =
    typeof raw?.imageFile === "string" &&
    BACKGROUND_FILE_PATTERN.test(raw.imageFile.trim())
      ? raw.imageFile.trim()
      : "";
  const detectedTheme: BackgroundDetectedTheme =
    imageFile && (raw?.detectedTheme === "light" || raw?.detectedTheme === "dark")
      ? raw.detectedTheme
      : "";
  const opacity =
    typeof raw?.opacity === "number"
      ? clampBackgroundOpacity(raw.opacity)
      : DEFAULT_BACKGROUND_OPACITY;
  const fit = isBackgroundFit(raw?.fit) ? raw.fit : "cover";
  const position = isBackgroundPosition(raw?.position)
    ? raw.position
    : "center";
  return {
    imageFile,
    detectedTheme,
    opacity,
    fit,
    position,
  };
}

export function backgroundImageUrl(imageFile: string): string | null {
  const trimmed = imageFile.trim();
  if (!BACKGROUND_FILE_PATTERN.test(trimmed)) {
    return null;
  }
  return `nicole-image://localhost/app/background/${trimmed}`;
}

export function backgroundPositionToCSS(position: BackgroundPosition): string {
  return BACKGROUND_POSITION_CSS[position];
}

export function backgroundLayerStyle(
  settings: NormalizedBackgroundSettings,
): Record<string, string> | null {
  const url = backgroundImageUrl(settings.imageFile);
  if (url === null) {
    return null;
  }
  return {
    backgroundImage: `url("${url}")`,
    opacity: String(clampBackgroundOpacity(settings.opacity)),
    backgroundSize: settings.fit === "repeat" ? "auto" : settings.fit,
    backgroundRepeat: settings.fit === "repeat" ? "repeat" : "no-repeat",
    backgroundPosition: backgroundPositionToCSS(settings.position),
  };
}
