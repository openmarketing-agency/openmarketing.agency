/** Reads the displayed measurements of an OpenUI comparison so its bar lengths use the same scale as its labels. */

const measurement = /^(\p{Sc}|[A-Z]{3}\s+|[A-Z]{1,3}\p{Sc})?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(\s*(?:%|×|[a-zA-Zµμ][\p{L} /·²³-]*))?$/u;
// Match whole count nouns only. Case and spelling carry scale in symbols such as m, M, and ms.
const pluralCountUnit = /^(second|minute|hour|day|week|month|year|click|view|visit|impression|session|lead|subscriber|customer|order|participant|response)s$/;

/** Return magnitudes in source order, or undefined if these literal amounts cannot share an axis. */
export function comparableBarValues(values: readonly string[]): number[] | undefined {
  if (values.length < 2) return;
  const numbers: number[] = [];
  let sharedUnit: string | undefined;
  for (const value of values) {
    const match = measurement.exec(value.trim());
    if (!match) return;
    const suffix = (match[3] ?? "").trim().replace(pluralCountUnit, "$1");
    const unit = (match[1] ?? "").trim() + "|" + suffix;
    const number = Number(match[2].replaceAll(",", ""));
    if (!Number.isFinite(number) || (sharedUnit !== undefined && sharedUnit !== unit)) return;
    sharedUnit = unit;
    numbers.push(number);
  }
  return numbers;
}
