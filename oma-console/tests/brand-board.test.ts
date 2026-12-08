import assert from "node:assert/strict";
import { test } from "node:test";

import { boardColor, darkColor, fontName } from "../lib/brand-board";

test("a brand's board sits on its main colour: the hue most of its saturated colours share, at a deep shade", () => {
  const precertly: [string, string][] = [["accent", "#e8472b"], ["background", "#ffffff"], ["cobalt", "#1d39c4"],
    ["cobalt_deep", "#142a99"], ["dark_background", "#0b1024"], ["dark_cobalt", "#2a45d6"], ["ink", "#0e1530"],
    ["line", "#d9ddec"], ["mute", "#4a5275"], ["paper", "#ffffff"], ["soft", "#eef1fb"], ["success", "#0f7a4a"]];
  assert.equal(boardColor(precertly), "#142a99", "cobalt is the main hue; its accent and success colours are one-offs");
  assert.equal(boardColor([["Primary", "#2f5d50"], ["Accent", "#e8472b"]]), "#2f5d50", "a named primary colour wins");
  assert.equal(boardColor([["Primary", "#f4ede1"], ["Forest", "#2f5d50"]]), "#2f5d50", "a primary too light for white type doesn't");
  assert.equal(boardColor([["Paper", "#ffffff"], ["Ink", "#111111"]]), undefined, "no saturated colour, no board colour");
  assert.equal(boardColor([]), undefined);
});

test("reads type colour and a typeface's name from saved values", () => {
  assert.equal(darkColor("#142a99"), true);
  assert.equal(darkColor("#ffe18e"), false);
  assert.equal(fontName("fonts/archivo-latin.woff2"), "Archivo");
  assert.equal(fontName("fonts/public-sans-latin.woff2"), "Public Sans");
  assert.equal(fontName("Inter-Variable.ttf"), "Inter");
});
