/** A short word pressed into a tile, such as "SEO" on a campaign. Plain text styled in CSS, so any word works. */

import type { HarborTone } from "./art";

export function HarborWord({ word, tone }: { word: string; tone: HarborTone }) {
  const size = word.length <= 4 ? "lg" : word.length <= 6 ? "md" : "sm";
  return (
    <span className="ds-harbor-word" data-tint={tone} data-size={size} aria-hidden="true">
      <span className="ds-harbor-word-back">{word}</span>
      <span className="ds-harbor-word-face">{word}</span>
    </span>
  );
}
