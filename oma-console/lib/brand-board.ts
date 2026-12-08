/** Picks what a brand's cover board shows from its saved palette and fonts: its field colour and its typeface. */

type Hsl = { h: number; s: number; l: number };

function hsl(hex: string): Hsl | undefined {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return;
  const value = parseInt(match[1], 16);
  const [r, g, b] = [value >> 16, (value >> 8) & 255, value & 255].map((channel) => channel / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s, l };
}

const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

/**
 * The colour a brand's board sits on: its own deep brand colour. A colour named primary or brand wins when it is deep
 * enough to carry white type. Otherwise the brand's main hue is the one most of its saturated colours share (a palette
 * lists several shades of its main colour, and one each of its accents), and the board takes that hue's shade nearest
 * 35% lightness.
 */
export function boardColor(palette: ReadonlyArray<readonly [string, string]>) {
  const colors = palette.flatMap(([name, hex]) => {
    const value = hsl(hex);
    return value ? [{ name, hex, ...value }] : [];
  });
  const named = colors.find(({ name, l }) => /^(?:primary|brand)$/i.test(name) && l <= 0.55);
  if (named) return named.hex;
  const deep = colors.filter(({ s, l }) => s >= 0.25 && l >= 0.12 && l <= 0.58);
  if (!deep.length) return;
  const family = (color: Hsl) => deep.filter((other) => hueGap(other.h, color.h) <= 24);
  const main = deep.map(family).reduce((best, next) => next.length > best.length ? next : best);
  return main.reduce((best, next) => Math.abs(next.l - 0.35) < Math.abs(best.l - 0.35) ? next : best).hex;
}

/** Whether type on this colour reads best in white. */
export function darkColor(hex: string) {
  const value = hsl(hex);
  return Boolean(value && value.l < 0.6);
}

/** A typeface's name from its saved file: `fonts/archivo-latin.woff2` reads "Archivo". */
export function fontName(file: string) {
  const stem = file.split("/").at(-1)?.replace(/\.[a-z0-9]+$/i, "") ?? "";
  const words = stem.split(/[-_ ]+/).filter((word) => word &&
    !/^(?:latin|ext|cyrillic|greek|vietnamese|subset|regular|variable|var|vf|normal|wght|italic|\d+)$/i.test(word));
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}
