/** The dashboard library's theme for campaign Results, from the OpenUI dashboard boards of the Harbor design system. */

import type { ThemeProviderProps } from "@openuidev/dashboard-library";

/**
 * Lines draw in ink for the series that matters and deeper pastels for the rest. Bars, areas and their legend
 * swatches take the light clay pastels instead; workspace-analytics.css maps each series to its pastel.
 */
export const analyticsTheme: ThemeProviderProps["lightTheme"] = {
  page: "transparent", surface: "#fff", surfaceSubtle: "#fbf8f3",
  border: "#f0ece6", borderStrong: "#d9d2c6", grid: "#e4ded4",
  ink: "#0a2530", inkSecondary: "#3e4d53", inkMuted: "#56656b",
  accent: "#2e5262", accentInk: "#fff",
  series1: "#2e5262", series2: "#83d2e1", series3: "#f39a78", series4: "#8dd5aa",
  series5: "#a994f0", series6: "#f4cc5e", series7: "#9fb7c0", series8: "#c2522b",
  mutedMark: "#cfc8bd",
  // Sequential teal ramp; the darkest steps carry white text.
  seq1: "#eef9fb", seq2: "#dcf3f7", seq3: "#c3ebf2", seq4: "#a7e4ee", seq5: "#83d2e1",
  seq6: "#5fb5c6", seq7: "#3f8ea1", seq8: "#2e6b7c", seq9: "#2e5262",
  seqInk7: "#fff", seqInk8: "#fff", seqInk9: "#fff",
  // Diverging: peach below the middle, mint above it.
  div1: "#c2522b", div2: "#f39a78", div3: "#ffb59a", div4: "#ffd6c6", div5: "#f1ede6",
  div6: "#d3f3df", div7: "#aee6c4", div8: "#8dd5aa", div9: "#2e8a5a", divInk1: "#fff", divInk9: "#fff",
  good: "#1f6b45", goodMark: "#8dd5aa",
  bad: "#8a2e12", badMark: "#f39a78",
  warning: "#6b5410", warningSoft: "#fff3cd", warningMark: "#f4cc5e",
  info: "#1b5966", neutralSoft: "#f4f2ee", mapLand: "#ece7df",
  radius: "24px", radiusMd: "18px", radiusSm: "12px",
  spaceSm: "12px", spaceMd: "16px", spaceLg: "20px", spaceXl: "24px", space2xl: "36px",
  // Flat fills, as on the boards. The wash under a line is its pastel at half strength.
  barInk: "0", texInk: "0", areaWash: "0.5", areaDot: "0",
  shadow: "inset 0 -2px 0 rgba(10, 37, 48, 0.03), 0 14px 28px -20px rgba(10, 37, 48, 0.28), 0 2px 6px -3px rgba(10, 37, 48, 0.1), 0 0 0 1px rgba(10, 37, 48, 0.05)",
  shadowPop: "0 22px 40px -22px rgba(10, 37, 48, 0.6), 0 0 0 1px rgba(10, 37, 48, 0.07)",
};
