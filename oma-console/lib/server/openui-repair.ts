/** Repairs small, unambiguous slips in model-written OpenUI Lang before validation. */

import { isElementNode, split, tokenize, type createParser, type ElementNode } from "@openuidev/lang-core";

type Parser = ReturnType<typeof createParser>;

/** Drop list references to statements the model never defined, so one missing card doesn't discard a whole page. */
export function dropUndefinedReferences(source: string, parser: Parser) {
  let repaired = source;
  for (let pass = 0; pass < 3; pass++) {
    const { unresolved } = parser.parse(repaired).meta;
    if (!unresolved.length) break;
    for (const name of unresolved) {
      if (!/^[A-Za-z_]\w*$/.test(name)) continue;
      repaired = repaired
        .replace(new RegExp(`(\\[\\s*)${name}\\s*,\\s*`, "g"), "$1")
        .replace(new RegExp(`\\s*,\\s*${name}(?=\\s*[,\\]])`, "g"), "");
    }
  }
  return repaired;
}

/** Describe what's wrong in terms a model can act on in its next attempt. */
export function structureProblem(meta: ReturnType<Parser["parse"]>["meta"]) {
  if (meta.unresolved.length) return `Define ${meta.unresolved.join(", ")} or remove ${meta.unresolved.length === 1 ? "it" : "them"} from the lists that use ${meta.unresolved.length === 1 ? "it" : "them"}.`;
  if (meta.orphaned.length) return `Connect ${meta.orphaned.join(", ")} to root, or remove ${meta.orphaned.length === 1 ? "that statement" : "those statements"}.`;
  if (meta.incomplete) return "Finish the program. It ends in the middle of a statement.";
  return "";
}

/** Keep a section in its model-selected column when the root also includes the exact same statement. */
export function removeRepeatedSplitSections(source: string, root: ElementNode) {
  const children = root.props.children;
  if (!Array.isArray(children)) return source;
  const inRow = new Set<string>();
  for (const section of children) {
    if (!isElementNode(section) || section.typeName !== "SplitRow") continue;
    for (const column of [section.props.left, section.props.right]) {
      if (!Array.isArray(column)) continue;
      for (const item of column) {
        if (isElementNode(item) && item.statementId) inRow.add(item.statementId);
      }
    }
  }
  if (!children.some((child) => isElementNode(child) && child.statementId && inRow.has(child.statementId))) return source;

  const statements = split(tokenize(source));
  const rootStart = statements.find((statement) => statement.id === "root")?.tokens[0].start;
  const argsStart = source.indexOf("(", rootStart) + 1;
  const args = source.slice(argsStart);
  let listStart = argsStart + (args.match(/^\s*/)?.[0].length ?? 0);
  if (source[listStart] !== "[") {
    // A named array can also supply the root's child list.
    const name = /^\s*(\w+)\s*(?=[,)])/.exec(args)?.[1];
    const start = statements.find((statement) => statement.id === name)?.start;
    const definition = start === undefined ? undefined : /^\w+\s*=\s*\[/.exec(source.slice(start));
    if (start !== undefined && definition) listStart = start + definition[0].length - 1;
  }
  const list = source[listStart] === "[" && splitArguments(source, listStart + 1);
  if (list) {
    const kept = list.parts.filter((part) => !inRow.has(part.trim()));
    if (kept.length < list.parts.length) {
      return source.slice(0, listStart + 1) + kept.join(",").trimStart() + source.slice(list.end);
    }
  }
  throw new Error("Place each section once. Remove the repeated root references to sections already displayed inside a SplitRow.");
}

/** Restore Card's optional default variant when its second argument is unambiguously a Stack direction. */
export function restoreCardVariants(source: string) {
  const insertions: number[] = [];
  for (const token of tokenize(source)) {
    if (token.v !== "Card" || token.start === undefined) continue;
    const open = /^Card\s*\(/.exec(source.slice(token.start));
    if (!open) continue;
    const start = token.start + open[0].length;
    const args = splitArguments(source, start);
    if (!args || !/^"(?:row|column)"$/.test(args.parts[1]?.trim() ?? "")) continue;
    insertions.push(start + args.parts[0].length + 1);
  }
  // Insert from right to left so nested Card calls retain their source offsets.
  let repaired = source;
  for (const offset of insertions.sort((a, b) => b - a)) {
    repaired = repaired.slice(0, offset) + ' "card",' + repaired.slice(offset);
  }
  return repaired;
}

/** Keep only the first arguments of the named components, dropping extras such as invented previous values. */
export function trimArguments(source: string, limits: Record<string, number>) {
  let output = "";
  let index = 0;
  const call = new RegExp(`\\b(${Object.keys(limits).join("|")})\\(`, "g");
  for (let match = call.exec(source); match; match = call.exec(source)) {
    if (insideString(source, match.index)) continue;
    const open = match.index + match[0].length;
    const args = splitArguments(source, open);
    if (!args) continue;
    const limit = limits[match[1]];
    if (args.parts.length > limit) {
      output += source.slice(index, open) + args.parts.slice(0, limit).map((part) => trimArguments(part, limits)).join(",") + ")";
      index = args.end + 1;
      call.lastIndex = index;
    }
  }
  return output + source.slice(index);
}

/** Remove each call of one component whose trimmed arguments match, along with the list comma beside it. */
export function dropCalls(source: string, name: string, drop: (args: string[]) => boolean) {
  let output = source;
  const call = new RegExp(`\\b${name}\\(`, "g");
  for (let match = call.exec(output); match; match = call.exec(output)) {
    if (insideString(output, match.index)) continue;
    const args = splitArguments(output, match.index + match[0].length);
    if (!args || !drop(args.parts.map((part) => part.trim()))) continue;
    let start = match.index;
    let end = args.end + 1;
    const after = /^\s*,\s*/.exec(output.slice(end));
    if (after) end += after[0].length;
    else start -= /,\s*$/.exec(output.slice(0, start))?.[0].length ?? 0;
    output = output.slice(0, start) + output.slice(end);
    call.lastIndex = start;
  }
  return output;
}

function insideString(source: string, position: number) {
  let quoted = false;
  for (let i = 0; i < position; i++) {
    if (source[i] === "\\" && quoted) i++;
    else if (source[i] === "\"") quoted = !quoted;
  }
  return quoted;
}

/** Split a call's arguments at top-level commas, starting just after its opening parenthesis. */
function splitArguments(source: string, start: number) {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let from = start;
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === "\\") i++;
      else if (char === "\"") quoted = false;
    } else if (char === "\"") quoted = true;
    else if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) {
      if (depth === 0) {
        parts.push(source.slice(from, i));
        return { parts, end: i };
      }
      depth--;
    } else if (char === "," && depth === 0) {
      parts.push(source.slice(from, i));
      from = i + 1;
    }
  }
  return undefined;
}
