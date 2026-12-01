/** Repairs small, unambiguous slips in model-written OpenUI Lang before validation. */

import { isElementNode, split, tokenize, type createParser, type ElementNode } from "@openuidev/lang-core";

type Parser = ReturnType<typeof createParser>;
type ComponentSchema = { $defs?: Record<string, { properties?: Record<string, unknown> }> };

const statementLine = /^\s*[A-Za-z_$][\w$]*\s*=/;

/**
 * Return the program inside a model reply. Models often wrap it in a Markdown fence, put a sentence
 * before it, or add a closing remark. Text after a fence is ignored; without a fence, leading prose is dropped.
 */
export function extractProgram(value: string) {
  const text = value.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const fences = [...text.matchAll(/```[^\n`]*\n([\s\S]*?)\n\s*```/g)].map((match) => match[1]);
  const fenced = fences.find((block) => /^\s*root\s*=/m.test(block)) ?? fences[0];
  if (fenced !== undefined) return fenced.trim();
  const lines = text.split("\n");
  const first = lines.findIndex((line) => statementLine.test(line));
  return (first > 0 ? lines.slice(first).join("\n") : text).trim();
}

/**
 * Repair string delimiters. Curly quotes used to open or close a string become straight quotes, and a
 * straight quote inside a string that is not followed by an argument delimiter is escaped, so
 * `TextContent("We say "plainly" here.")` keeps its text instead of producing a stray reference.
 */
export function repairStrings(source: string) {
  let output = "";
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (!quoted) {
      if (char === "\"" || char === "“" || char === "”") {
        quoted = true;
        output += "\"";
      } else output += char;
      continue;
    }
    if (char === "\\") {
      output += char + (source[i + 1] ?? "");
      i++;
    } else if (char === "\"" || char === "”" || (char === "“" && closesString(source, i))) {
      if (closesString(source, i)) {
        quoted = false;
        output += "\"";
      } else output += char === "\"" ? "\\\"" : char;
    } else output += char;
  }
  return output;
}

/**
 * A quote closes its string unless prose continues after it: a word, a period, or another quote on the
 * same line, or a line of text that is neither a delimiter nor a new statement.
 */
function closesString(source: string, index: number) {
  const rest = source.slice(index + 1);
  const next = /^[ \t]*(\S?)/.exec(rest)![1];
  if (next) return !/[\p{L}\p{N}.'’"“”]/u.test(next);
  const following = rest.replace(/^[ \t]*\n/, "");
  return !following.trim() || statementLine.test(following.split("\n", 1)[0]) || /^\s*[,)\]}]/.test(following);
}

/**
 * Convert `Component(name: value)` arguments to positions using the component's declared property order.
 * OpenUI Lang is positional, and a labelled argument otherwise fails as an unparseable expression.
 */
export function positionalArguments(source: string, schema: ComponentSchema) {
  const definitions = schema.$defs ?? {};
  const names = Object.keys(definitions).filter((name) => /^[A-Z]\w*$/.test(name));
  if (!names.length) return source;
  const call = new RegExp(`\\b(${names.join("|")})\\(`, "g");
  const starts: { index: number; name: string; open: number }[] = [];
  for (let match = call.exec(source); match; match = call.exec(source)) {
    if (!insideString(source, match.index)) starts.push({ index: match.index, name: match[1], open: match.index + match[0].length });
  }
  let output = source;
  // Rewrite inner calls first, so earlier offsets stay valid while the outer call is rebuilt.
  calls: for (const { name, open } of starts.reverse()) {
    const args = splitArguments(output, open);
    if (!args) continue;
    const labelled = args.parts.map((part) => /^\s*([A-Za-z_]\w*)\s*:\s*(?![:])/.exec(part));
    if (!labelled.some(Boolean)) continue;
    const order = Object.keys(definitions[name]?.properties ?? {});
    if (labelled.some((label) => label && !order.includes(label[1]))) continue;
    const slots: string[] = [];
    let position = 0;
    for (const [index, part] of args.parts.entries()) {
      const label = labelled[index];
      // An unlabelled argument after a labelled one takes the next position, as in `Card(title: t, [chart], "half")`.
      const slot = label ? order.indexOf(label[1]) : position;
      if (slot < 0 || slots[slot] !== undefined) continue calls;
      slots[slot] = label ? part.slice(label[0].length).trim() : part.trim();
      position = slot + 1;
    }
    const rebuilt = Array.from({ length: slots.length }, (_, index) => slots[index] ?? "null").join(", ");
    output = output.slice(0, open) + rebuilt + output.slice(args.end);
  }
  return output;
}

/** Apply every syntax repair that cannot change the meaning of a well-formed program. */
export function repairProgram(value: string, schema: ComponentSchema) {
  return positionalArguments(repairStrings(extractProgram(value)), schema);
}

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

type ParseError = ReturnType<Parser["parse"]>["meta"]["errors"][number];

/** Turn a parser error into one actionable sentence that names the statement and component involved. */
export function describeParseError(error: ParseError) {
  const { message, statementId, component, path } = error;
  const where = [statementId && `statement ${statementId}`, component && `${component}${path ? " " + path : ""}`].filter(Boolean).join(", ");
  return (where ? `In ${where}: ` : "") + message.replace(/\s+/g, " ").trim();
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

/** Read a model-written color as lowercase #rrggbb. Accepts #rgb, #rrggbbaa, and a code without its #. */
export function normalizeHex(value: string) {
  const code = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value.trim())?.[1].toLowerCase();
  if (!code) return;
  return "#" + (code.length === 3 ? [...code].map((digit) => digit + digit).join("") : code.slice(0, 6));
}

/**
 * Collect the colors a brand document actually states, in any common notation: #rrggbb, #rgb, #rrggbbaa,
 * rgb(r, g, b), or a bare six-digit code on a line that talks about hex or color values.
 */
export function sourceColors(markdown: string) {
  const colors = new Set<string>();
  for (const [code] of markdown.matchAll(/(?<![\w&])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-f])/gi)) {
    colors.add(normalizeHex(code)!);
  }
  for (const [, ...channels] of markdown.matchAll(/rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/gi)) {
    if (channels.every((channel) => Number(channel) <= 255)) {
      colors.add("#" + channels.map((channel) => Number(channel).toString(16).padStart(2, "0")).join(""));
    }
  }
  for (const line of markdown.split("\n")) {
    if (!/\bhex\b|colou?r|palette|swatch/i.test(line)) continue;
    for (const [code] of line.matchAll(/(?<![\w#&])[0-9a-f]{6}(?![\w])/gi)) {
      if (/[a-f]/i.test(code) || /\bhex\b/i.test(line)) colors.add(normalizeHex(code)!);
    }
  }
  return colors;
}

type Swatch = { text: string; name?: string; hex?: string; usage?: string };

function readSwatches(source: string, open: number): { items: Swatch[]; end: number } | undefined {
  const parts = splitArguments(source, open + 1);
  if (!parts) return;
  const field = (text: string, key: string) => {
    const match = new RegExp(`\\b${key}\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(text)?.[1];
    return match === undefined ? undefined : match.replace(/\\(.)/g, "$1");
  };
  const items = parts.parts.filter((part) => part.trim()).map((text) => ({
    text: text.trim(), name: field(text, "name"), hex: field(text, "hex"), usage: field(text, "usage"),
  }));
  return { items, end: parts.end };
}

/**
 * Keep only swatches whose color the document states, written as the #RRGGBB code the renderer accepts.
 * When none remain, the call becomes a text list of the named colors, so one unverifiable code never costs
 * the whole page and no invented code is ever painted.
 */
export function groundColorSwatches(source: string, allowed: Set<string>) {
  let output = source;
  const call = /\bColorSwatches\(/g;
  const calls: number[] = [];
  for (let match = call.exec(output); match; match = call.exec(output)) {
    if (!insideString(output, match.index)) calls.push(match.index);
  }
  for (const start of calls.reverse()) {
    const open = start + "ColorSwatches(".length;
    const args = splitArguments(output, open);
    if (!args) continue;
    let arrayStart = open + (/^\s*/.exec(output.slice(open))?.[0].length ?? 0);
    let named: string | undefined;
    if (output[arrayStart] !== "[") {
      // The colors may be a named array defined in another statement.
      named = /^\s*([A-Za-z_]\w*)\s*$/.exec(args.parts[0] ?? "")?.[1];
      const definition = named && new RegExp(`^${named}\\s*=\\s*\\[`, "m").exec(output);
      if (!definition) continue;
      arrayStart = definition.index + definition[0].length - 1;
    }
    const swatches = readSwatches(output, arrayStart);
    if (!swatches) continue;
    const kept = swatches.items.flatMap((item) => {
      const hex = item.hex === undefined ? undefined : normalizeHex(item.hex);
      if (!hex || !allowed.has(hex)) return [];
      // A code already written as #rrggbb stays as the model wrote it; other notations become #RRGGBB.
      if (/^#[0-9a-f]{6}$/i.test(item.hex!)) return [item.text];
      return [item.text.replace(/(\bhex\s*:\s*)"(?:[^"\\]|\\.)*"/, `$1"${hex.toUpperCase()}"`)];
    });
    if (kept.length === swatches.items.length && swatches.items.every((item) => /^#[0-9a-f]{6}$/i.test(item.hex ?? ""))) continue;
    if (kept.length) {
      output = output.slice(0, arrayStart + 1) + kept.join(", ") + output.slice(swatches.end);
      continue;
    }
    const lines = swatches.items.filter((item) => item.name).map((item) => `- **${item.name}**${item.usage ? ": " + item.usage : ""}`);
    const text = JSON.stringify(lines.join("\n") || "Colors are described in the document text.");
    output = output.slice(0, start) + `TextContent(${text})` + output.slice(args.end + 1);
    if (named) {
      // The named colors array is no longer used. Remove its statement so it isn't left unconnected to root.
      const definition = new RegExp(`^${named}\\s*=\\s*\\[`, "m").exec(output);
      const array = definition && splitArguments(output, definition.index + definition[0].length);
      if (definition && array) output = output.slice(0, definition.index) + output.slice(array.end + 1).replace(/^[ \t]*\n?/, "");
    }
  }
  return output;
}
