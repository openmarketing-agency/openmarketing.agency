/** A short word pressed into a clay tile, such as "SEO" on a campaign. Plain text styled in CSS, so any word works. */

import type { ClayTone } from "./art";

export function ClayWord({ word, tone }: { word: string; tone: ClayTone }) {
  const size = word.length <= 4 ? "lg" : word.length <= 6 ? "md" : "sm";
  return (
    <span className="ds-clay-word" data-clay={tone} data-size={size} aria-hidden="true">
      <span className="ds-clay-word-back">{word}</span>
      <span className="ds-clay-word-face">{word}</span>
    </span>
  );
}
