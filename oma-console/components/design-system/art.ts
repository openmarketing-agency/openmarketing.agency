/**
 * Every picture a screen shows, by name. The pictures come from the design canvas
 * ("OMA Design System · Harbor"); `canvas` is the id of the canvas blob each one is exported from.
 * Export a blob to the path in `file` under public/ and mark it exported. Until then `src` is null and screens draw
 * a stand-in: a CSS scene, another picture, or an icon.
 */

export type Art = { src: string | null; file: string; canvas: string };

const art = (file: string, canvas: string, exported = false): Art => ({ src: exported ? file : null, file, canvas });

/** The colours a picture or a surface can sit on. Their values live in tokens.css. */
export type HarborTone = "peach" | "sky" | "mint" | "lemon" | "lilac";

/** Full-bleed backgrounds. Scenes without a picture fall back to the gradients in scene.css. */
export const scenes = {
  harbour: art("/design-system/scenes/harbour.webp", "cb3fc19dd906fc054bb22f97d6726fad", true),
  research: art("/design-system/scenes/research.webp", "4bc0b0dcd054ca6f1247e05c36b336d2", true),
  plan: art("/design-system/scenes/plan.webp", "c4317a92f8250869b395e03d92cb022c"),
} satisfies Record<string, Art>;
export type SceneName = keyof typeof scenes;

/** Characters that move on screen. */
export const mascots = {
  boat: art("/design-system/mascots/boat.webp", "7142386b8b7627afb08d086ea8df8d42", true),
} satisfies Record<string, Art>;

/** Objects: one for each research step, and the props that mark priorities and campaigns. */
export const objects = {
  brand: art("/design-system/objects/brand.webp", "715b9b9f1e7651410bccf7c6974117d1", true),
  market: art("/design-system/objects/market.webp", "abb5d7b2241fee4fd87d70d240e52dc2", true),
  search: art("/design-system/objects/search.webp", "8c2f4b9fd0571c4e094600e41c283986", true),
  posts: art("/design-system/objects/posts.webp", "d8c8a026bf7aebaf579ff0eebc2f1dcf", true),
  playbook: art("/design-system/objects/playbook.webp", "cbbbbf1fbe68d183f59fe89db589c461", true),
  campaigns: art("/design-system/objects/campaigns.webp", "b18e386ebabddb82aed2d917ba8ee96c", true),
  boat: art("/design-system/mascots/boat.webp", "7142386b8b7627afb08d086ea8df8d42", true),
  wheel: art("/design-system/objects/wheel.webp", "1928a2dc9963d7f483bda3ff92fdcce3", true),
  lighthouse: art("/design-system/objects/lighthouse.webp", "3e8517eb76a68cd678d7dba161ebb9b7", true),
  beacon: art("/design-system/objects/beacon.webp", "191da4f1c0e570322db87bd9b296a63a", true),
  /** A rope tied between two plugs, for connecting a campaign's tools. */
  connect: art("/design-system/objects/connect.webp", "fb860d90a24475c7272c5de2ac727ffc", true),
  /** A lifebuoy, for something that needs rescuing, such as a tool that isn't connected. */
  lifebuoy: art("/design-system/objects/lifebuoy.webp", "c8a06d51ed6e37e64a95bb3c8ad5db46", true),
  /** A message in a bottle, for nothing left waiting. */
  bottle: art("/design-system/objects/bottle.webp", "aa5da34da793531654f8568c15dfecb4", true),
  /** A palm island, for something that went well, such as an approved post (the OpenUI success callout). */
  island: art("/design-system/objects/island.webp", "8bb56c0f0d5215d31bb356c49bef6c2d", true),
  /** A striped marker buoy, for a limit to steer around (the OpenUI warning callout). */
  buoy: art("/design-system/objects/buoy.webp", "6d2a9fe862b7ed025ca4f15c55653438", true),
  /** A spyglass, for something hidden from view, such as rows a filter left out. */
  spyglass: art("/design-system/objects/spyglass.webp", "0087ac9f705b355ead6618c1bbd738ae", true),
  /** A pufferfish, for something that went wrong, such as data that couldn't load. */
  pufferfish: art("/design-system/objects/pufferfish.webp", "005519d7762696b22be51e215cfdc05d", true),
} satisfies Record<string, Art>;
export type ObjectName = keyof typeof objects;

/** The agents' faces, each on its own colour. */
export const crew = {
  lead: { art: art("/design-system/crew/lead.webp", "987382d20b6e7344428ac64d05f699b7", true), tone: "lemon" },
  researcher: { art: art("/design-system/crew/researcher.webp", "e8ac7320a3a09fb7e7b947c1786340d7", true), tone: "sky" },
  seo: { art: art("/design-system/crew/seo.webp", "4cee76572cc36b31000ff7c510793839", true), tone: "sky" },
  writer: { art: art("/design-system/crew/writer.webp", "3453d36afa83517bccf01f3455b6e8bb", true), tone: "mint" },
  publisher: { art: art("/design-system/crew/publisher.webp", "8a3138e52536ff6a9968dcd7c0b92796", true), tone: "peach" },
  outreach: { art: art("/design-system/crew/outreach.webp", "d11a46b6fa42ddcff84c2d35cd34b8a6", true), tone: "peach" },
  social: { art: art("/design-system/crew/social.webp", "81585477b39f85931bef115096415a23", true), tone: "lemon" },
  video: { art: art("/design-system/crew/video.webp", "a5c55a89787ef24aadc4630a02718ed7", true), tone: "lilac" },
} satisfies Record<string, { art: Art; tone: HarborTone }>;
export type CrewName = keyof typeof crew;

/** Whole-body versions of some crew faces, for where an agent stands on its own. Faces without one use the round face. */
export const figures = {
  lead: art("/design-system/figures/lead.webp", "9b9a4d51f13198b787f024d6ac06b31b", true),
  researcher: art("/design-system/figures/researcher.webp", "a00c538eba947eadc114d0fe9f250f0a", true),
  social: art("/design-system/figures/social.webp", "6600344ef774e9b68f6e6c5fe175538e", true),
  writer: art("/design-system/figures/writer.webp", "444bf8ade5294f56d1e170a783640489", true),
  publisher: art("/design-system/figures/publisher.webp", "01317db3c52ae550e9219ace477abd62", true),
} satisfies Partial<Record<CrewName, Art>>;

/** Channel marks, keyed by lowercase platform name. */
export const logos: Record<string, Art> = {
  x: art("/design-system/logos/x.svg", "759d115b71d141382261aa74366644e2", true),
  linkedin: art("/design-system/logos/linkedin.svg", "b7d0797a74cc94161cdcaee590d1105d", true),
  youtube: art("/design-system/logos/youtube.svg", "619cf19130087f772beae875efa88a0f", true),
  github: art("/design-system/logos/github.svg", "cb7de31e84534de73ec31025c057d7b1", true),
  discord: art("/design-system/logos/discord.svg", "530c7ea4edb0cfa493059eb473e77a32", true),
  reddit: art("/design-system/logos/reddit.svg", "269de794aa62e9942bb76e75ff92cf2c", true),
  ghost: art("/design-system/logos/ghost.svg", "991202cae1fb26ff2dcd339b60ad3224", true),
  wordpress: art("/design-system/logos/wordpress.svg", "e223752a9bea34fa2a608e4e6580175e", true),
  webflow: art("/design-system/logos/webflow.svg", "41e1a4adf9ede4aa7a3d279661d16b4b", true),
  elevenlabs: art("/design-system/logos/elevenlabs.svg", "4c3a471c4bf03825722b655bc0300d01", true),
  listmonk: art("/design-system/logos/listmonk.svg", "386f100dc595a054c54e6c0dbabf0957", true),
  umami: art("/design-system/logos/umami.svg", "757f7b2b9b8a71d63c4cd1476ce0b205", true),
  // Raster marks taken from each app's own release: OpenScreen's app icon (MIT) and Shlink's favicon (MIT).
  openscreen: art("/design-system/logos/openscreen.png", "b40c0e7e72cfa2145297551f45378ef8", true),
  shlink: art("/design-system/logos/shlink.png", "869693d6c0958679709b6adcc9b4a17a", true),
  openrouter: art("/design-system/logos/openrouter.svg", "b7b542f8e2edaafd1446ad1755ea4e0b", true),
  whatsapp: art("/design-system/logos/whatsapp.svg", "660a8d4ef7cdb7255d35cdce5bcb431a", true),
  telegram: art("/design-system/logos/telegram.svg", "a3774d532c15561e8c102a2055dd1e33", true),
  cloudflare: art("/design-system/logos/cloudflare.svg", "8e3dbaf8f6c2aefd985ed7beb0dfbca6", true),
};
