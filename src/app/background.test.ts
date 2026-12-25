import { describe, expect, it } from "vitest";

import {
  backgroundImageUrl,
  backgroundLayerStyle,
  clampBackgroundOpacity,
  defaultBackgroundSettings,
  normalizeBackgroundSettings,
} from "./background";

describe("background helpers", () => {
  it("normalizes missing or invalid fields independently", () => {
    expect(normalizeBackgroundSettings(null)).toEqual(
      defaultBackgroundSettings(),
    );
    expect(
      normalizeBackgroundSettings({
        imageFile: "../escape.png",
        detectedTheme: "dark",
        opacity: 3,
        fit: "stretch",
        position: "diagonal",
      }),
    ).toEqual({
      imageFile: "",
      detectedTheme: "",
      opacity: 1,
      fit: "cover",
      position: "center",
    });
  });

  it("clamps opacity to [0.05, 1] and defaults invalid values", () => {
    expect(clampBackgroundOpacity(0.01)).toBe(0.05);
    expect(clampBackgroundOpacity(1.5)).toBe(1);
    expect(clampBackgroundOpacity(0.246)).toBe(0.25);
    expect(clampBackgroundOpacity(0)).toBe(0.18);
    expect(clampBackgroundOpacity(Number.NaN)).toBe(0.18);
  });

  it("validates background filenames for protocol URLs", () => {
    expect(backgroundImageUrl("background-0123456789abcdef.png")).toBe(
      "nicole-image://localhost/app/background/background-0123456789abcdef.png",
    );
    expect(backgroundImageUrl("background-0123456789abcdef.webp")).toBe(
      "nicole-image://localhost/app/background/background-0123456789abcdef.webp",
    );
    expect(backgroundImageUrl("../background-0123456789abcdef.png")).toBeNull();
    expect(backgroundImageUrl("background-0123456789abcdef.svg")).toBeNull();
    expect(backgroundImageUrl("")).toBeNull();
  });

  it("maps cover, contain, and repeat modes to layer styles", () => {
    expect(backgroundLayerStyle(defaultBackgroundSettings())).toBeNull();

    expect(
      backgroundLayerStyle({
        imageFile: "background-0123456789abcdef.jpg",
        detectedTheme: "dark",
        opacity: 0.3,
        fit: "cover",
        position: "top-right",
      }),
    ).toEqual({
      backgroundImage:
        'url("nicole-image://localhost/app/background/background-0123456789abcdef.jpg")',
      opacity: "0.3",
      backgroundSize: "cover",
      backgroundRepeat: "no-repeat",
      backgroundPosition: "right top",
    });

    expect(
      backgroundLayerStyle({
        imageFile: "background-0123456789abcdef.png",
        detectedTheme: "light",
        opacity: 0.5,
        fit: "repeat",
        position: "bottom-left",
      }),
    ).toEqual({
      backgroundImage:
        'url("nicole-image://localhost/app/background/background-0123456789abcdef.png")',
      opacity: "0.5",
      backgroundSize: "auto",
      backgroundRepeat: "repeat",
      backgroundPosition: "left bottom",
    });
  });
});
