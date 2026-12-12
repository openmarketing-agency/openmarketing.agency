/**
 * A team-lead reply in the Console: a few words in Markdown, then at most one OpenUI program in an ```openui fence.
 * The chat shows the words as before and the program as components. Other chats never get a program: only the
 * Console's notes ask for one.
 */

const fence = /^[ \t]*```openui[ \t]*\r?\n/m;
const close = /^[ \t]*```[ \t]*$/m;

export type ReplyParts = {
  /** The reply without its program. */
  words: string;
  /** The program's source, or null when the reply has none. */
  program: string | null;
  /** The fence isn't closed yet: the reply is still coming in. */
  open: boolean;
};

/** Splits a reply into its words and its first program. Words after the program stay; a second program is left out. */
export function splitReply(text: string): ReplyParts {
  const start = fence.exec(text);
  if (!start) return { words: text, program: null, open: false };
  const before = text.slice(0, start.index);
  const rest = text.slice(start.index + start[0].length);
  const end = close.exec(rest);
  if (!end) return { words: before.trimEnd(), program: rest.trim(), open: true };
  const after = splitReply(rest.slice(end.index + end[0].length)).words.trim();
  return { words: [before.trimEnd(), after].filter(Boolean).join("\n\n"), program: rest.slice(0, end.index).trim(), open: false };
}
