export interface HslColor {
  h: number;
  s: number;
  l: number;
}

export const MIN_TEXT_CONTRAST = 4.5;
export const MIN_CONTROL_CONTRAST = 3;

const WHITE: HslColor = { h: 0, s: 0, l: 100 };
const DARK_INK: HslColor = { h: 160, s: 15, l: 6 };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Convert a CSS HSL colour to sRGB channels in the 0–1 range. */
export function hslToRgb(color: HslColor): [number, number, number] {
  const h = ((color.h % 360) + 360) % 360;
  const s = clamp(color.s, 0, 100) / 100;
  const l = clamp(color.l, 0, 100) / 100;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const x = chroma * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - chroma / 2;

  let rgb: [number, number, number];
  if (h < 60) rgb = [chroma, x, 0];
  else if (h < 120) rgb = [x, chroma, 0];
  else if (h < 180) rgb = [0, chroma, x];
  else if (h < 240) rgb = [0, x, chroma];
  else if (h < 300) rgb = [x, 0, chroma];
  else rgb = [chroma, 0, x];

  return [rgb[0] + m, rgb[1] + m, rgb[2] + m];
}

function linearize(channel: number) {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(color: HslColor) {
  const [r, g, b] = hslToRgb(color).map(linearize);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio, from 1:1 to 21:1. */
export function contrastRatio(first: HslColor, second: HslColor) {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function hslCss(color: HslColor) {
  return `${color.h} ${color.s}% ${color.l}%`;
}

/** Pick the more readable of two explicit foregrounds using actual luminance. */
export function readableForeground(
  background: HslColor,
  dark: HslColor = { h: 0, s: 0, l: 10 },
  light: HslColor = WHITE,
) {
  return contrastRatio(background, dark) >= contrastRatio(background, light) ? dark : light;
}

export interface AccessibleActionColors {
  background: HslColor;
  foreground: HslColor;
  gradientEnd: HslColor;
}

/**
 * Preserve a club colour's hue and saturation, adjusting lightness only when
 * needed so both its label and its text-on-surface use meet WCAG AA. The raw
 * brand colour remains available separately in useClubTheme.
 */
export function resolveAccessibleActionColors(
  brand: HslColor,
  surfaces: readonly HslColor[],
  mode: "light" | "dark",
): AccessibleActionColors {
  const foreground = mode === "light" ? WHITE : DARK_INK;
  const passes = (candidate: HslColor) =>
    contrastRatio(candidate, foreground) >= MIN_TEXT_CONTRAST &&
    surfaces.every((surface) => contrastRatio(candidate, surface) >= MIN_TEXT_CONTRAST);

  const withLightness = (l: number): HslColor => ({
    h: brand.h,
    s: brand.s,
    l: Math.round(clamp(l, 0, 100) * 100) / 100,
  });

  let background = withLightness(brand.l);
  if (!passes(background)) {
    // Light themes need deeper action colours; dark themes need brighter ones.
    // Move only as far as necessary from the club's saved colour.
    for (let delta = 0.5; delta <= 100; delta += 0.5) {
      const candidate = withLightness(brand.l + (mode === "light" ? -delta : delta));
      if (passes(candidate)) {
        background = candidate;
        break;
      }
    }
  }

  if (!passes(background)) {
    // The monochrome endpoints always satisfy the constraints. This is a
    // fail-safe for malformed numeric input, not a second branding rule.
    background = withLightness(mode === "light" ? 0 : 100);
  }

  const gradientEnd = withLightness(background.l + (mode === "light" ? -7 : 7));
  return { background, foreground, gradientEnd };
}
