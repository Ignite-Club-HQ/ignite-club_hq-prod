import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  MIN_CONTROL_CONTRAST,
  MIN_TEXT_CONTRAST,
  readableForeground,
  resolveAccessibleActionColors,
  type HslColor,
} from "./colorContrast";

const hsl = (h: number, s: number, l: number): HslColor => ({ h, s, l });
const css = readFileSync("src/index.css", "utf8");
const rootCss = css.slice(css.indexOf(":root {"), css.indexOf("  .dark {"));
const darkCss = css.slice(css.indexOf("  .dark {"));

function themeToken(name: string, mode: "light" | "dark" = "light") {
  const match = (mode === "light" ? rootCss : darkCss).match(
    new RegExp(`--${name}:\\s*([\\d.]+)\\s+([\\d.]+)%\\s+([\\d.]+)%`),
  );
  if (!match) throw new Error(`Missing ${mode} token --${name}`);
  return hsl(Number(match[1]), Number(match[2]), Number(match[3]));
}

function wordmarkGradient(mode: "light" | "dark") {
  const selector = mode === "light" ? ".text-gradient-emerald" : ".dark .text-gradient-emerald";
  const start = css.indexOf(selector);
  const block = css.slice(start, css.indexOf("}", start));
  const colours = [...block.matchAll(/hsl\(([\d.]+)\s+([\d.]+)%\s+([\d.]+)%\)/g)].map((match) =>
    hsl(Number(match[1]), Number(match[2]), Number(match[3])),
  );
  expect(colours).toHaveLength(2);
  return colours;
}

const white = themeToken("card");
const lightPage = themeToken("background");
const darkPage = themeToken("background", "dark");
const darkCard = themeToken("card", "dark");

describe("default theme contrast", () => {
  it("keeps white primary-button labels and primary links above 4.5:1 in light mode", () => {
    const primary = themeToken("primary");
    expect(contrastRatio(white, primary)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(contrastRatio(primary, lightPage)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(contrastRatio(primary, white)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });

  it("keeps destructive, warning and information text above 4.5:1", () => {
    expect(contrastRatio(themeToken("destructive-foreground"), themeToken("destructive"))).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(contrastRatio(themeToken("warning"), lightPage)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(contrastRatio(themeToken("info"), lightPage)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });

  it("keeps solid hover, pressed and reward-gradient colours readable", () => {
    expect(contrastRatio(themeToken("primary-foreground"), themeToken("primary-end"))).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(contrastRatio(themeToken("destructive-foreground"), themeToken("destructive-end"))).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(contrastRatio(themeToken("primary-foreground", "dark"), themeToken("primary-end", "dark"))).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(contrastRatio(themeToken("destructive-foreground", "dark"), themeToken("destructive-end", "dark"))).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(contrastRatio(white, hsl(160, 84, 18))).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });

  it("gives warning actions and chart series explicit readable colours", () => {
    expect(contrastRatio(themeToken("warning-foreground"), themeToken("warning"))).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(contrastRatio(themeToken("warning-foreground", "dark"), themeToken("warning", "dark"))).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    for (const series of [1, 2, 3, 4, 5].map((index) => themeToken(`chart-${index}`))) {
      expect(contrastRatio(series, white)).toBeGreaterThanOrEqual(MIN_CONTROL_CONTRAST);
    }
  });

  it("gives form controls a visible 3:1 boundary without darkening decorative borders", () => {
    expect(contrastRatio(themeToken("input"), lightPage)).toBeGreaterThanOrEqual(MIN_CONTROL_CONTRAST);
  });

  it("keeps every light-mode Ignite wordmark gradient stop above 4.5:1", () => {
    for (const colour of wordmarkGradient("light")) {
      expect(contrastRatio(colour, lightPage)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    }
  });

  it("preserves the existing dark primary, wordmark gradient and strong contrast", () => {
    const action = resolveAccessibleActionColors(themeToken("primary", "dark"), [darkPage, darkCard], "dark");
    expect(action.background).toEqual(themeToken("primary", "dark"));
    expect(contrastRatio(action.background, action.foreground)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(contrastRatio(action.background, darkPage)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(contrastRatio(action.background, darkCard)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    expect(wordmarkGradient("dark")).toEqual([hsl(160, 84, 50), hsl(160, 70, 60)]);
    for (const colour of wordmarkGradient("dark")) {
      expect(contrastRatio(colour, darkPage)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    }
  });
});

describe("club theme contrast", () => {
  const palettes = [
    hsl(54, 100, 50), // bright yellow
    hsl(145, 75, 45), // vivid green
    hsl(220, 80, 55), // mid blue
    hsl(270, 60, 25), // dark purple
    hsl(330, 80, 85), // pale pink
  ];

  it.each(["light", "dark"] as const)("%s mode preserves hue/saturation and passes label, link and gradient contrast", (mode) => {
    const surfaces = mode === "light" ? [lightPage, white] : [darkPage, darkCard];
    for (const palette of palettes) {
      const action = resolveAccessibleActionColors(palette, surfaces, mode);
      expect(action.background.h).toBe(palette.h);
      expect(action.background.s).toBe(palette.s);
      expect(contrastRatio(action.background, action.foreground)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      expect(contrastRatio(action.gradientEnd, action.foreground)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      for (const surface of surfaces) {
        expect(contrastRatio(action.background, surface)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    }
  });

  it.each(palettes)("selects a readable secondary/accent foreground for %#", (background) => {
    const foreground = readableForeground(background);
    expect(contrastRatio(background, foreground)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });
});
