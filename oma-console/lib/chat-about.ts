/**
 * The words the Console sends ahead of a person's own, so the agent knows which draft or asset they mean
 * (`lib/draft-chat.ts`, the conversation route's asset context). The chat shows them as a short "About" line, not as
 * the text the agent reads.
 */

const draft = /^\[About the draft "(.*)" (?:waiting for my approval|that didn’t go out \()[^\n]*\n[\s\S]*?\n(?:What should change|What to do):\]\n\n/;
const asset = /^\[Editing generated asset [a-z0-9]+(?:-[a-z0-9]+)*\/([a-z0-9]+(?:-[a-z0-9]+)*) v(\d+): [^\n]*send me its link\.\]\n\n/;

/** A sent message's own words, and what it is about when the Console sent words ahead of them. */
export function splitAbout(text: string): { about?: string; text: string } {
  const aboutDraft = draft.exec(text);
  if (aboutDraft) return { about: aboutDraft[1], text: text.slice(aboutDraft[0].length) };
  const aboutAsset = asset.exec(text);
  if (aboutAsset) {
    const name = aboutAsset[1].replaceAll("-", " ");
    return { about: `${name[0].toUpperCase()}${name.slice(1)} · v${aboutAsset[2]}`, text: text.slice(aboutAsset[0].length) };
  }
  return { text };
}
