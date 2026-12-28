export type CodeThemeSetting =
  | "default"
  | "vitesse"
  | "github"
  | "one"
  | "catppuccin"
  | "rose-pine"
  | "tokyo-night"
  | "monochrome";

export interface CodeThemeOption {
  readonly id: CodeThemeSetting;
  readonly label: string;
}

export const CODE_THEME_OPTIONS: readonly CodeThemeOption[] = [
  { id: "default", label: "默认" },
  { id: "vitesse", label: "Vitesse" },
  { id: "github", label: "GitHub" },
  { id: "one", label: "One" },
  { id: "catppuccin", label: "Catppuccin" },
  { id: "rose-pine", label: "Rosé Pine" },
  { id: "tokyo-night", label: "Tokyo Night" },
  { id: "monochrome", label: "Monochrome" },
];

const CODE_THEME_SET = new Set<string>(
  CODE_THEME_OPTIONS.map((option) => option.id),
);

export function isCodeThemeSetting(value: unknown): value is CodeThemeSetting {
  return typeof value === "string" && CODE_THEME_SET.has(value);
}

export function normalizeCodeTheme(value: unknown): CodeThemeSetting {
  if (typeof value !== "string") return "default";
  const normalized = value.trim().toLowerCase();
  return CODE_THEME_SET.has(normalized)
    ? (normalized as CodeThemeSetting)
    : "default";
}
