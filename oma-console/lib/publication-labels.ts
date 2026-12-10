/** How the console names each publishing platform and directory. */

export const platformLabels: Record<string, string> = {
  x: "X", twitter: "X", linkedin: "LinkedIn", discord: "Discord", facebook: "Facebook",
  instagram: "Instagram", reddit: "Reddit", slack: "Slack", email: "Email", wordpress: "WordPress", ghost: "Ghost",
  github: "GitHub", youtube: "YouTube", tiktok: "TikTok", threads: "Threads", bluesky: "Bluesky", mastodon: "Mastodon",
  pinterest: "Pinterest", telegram: "Telegram", whatsapp: "WhatsApp", "hacker-news": "Hacker News", hackernews: "Hacker News",
  hn: "Hacker News", "google-business-profile": "Google Business Profile",
  "toolfound-mcp": "Toolfound", azn8: "AZN8", "another-directory": "Another Directory",
  curlship: "CurlShip", nowfound: "NowFound", "awesome-tools": "Awesome Tools", "saas-page": "SaaS Page",
  "product-hunt": "Product Hunt", tinylaunch: "TinyLaunch", launchonit: "LaunchOnIt", devhunt: "DevHunt",
  fazier: "Fazier", peerlist: "Peerlist Launchpad",
  "shapeless-directory": "Shapeless Directory",
  feedmystartup: "FeedMyStartup",
  indielineup: "IndieLineup", theaitoolsdir: "TheAIToolsDir", thedevtoolsdir: "TheDevToolsDir",
};

/** A platform's name, such as "Product Hunt" for `product-hunt`; an unknown one is title-cased, "indie-hackers" → "Indie Hackers". */
export const platformName = (platform: string) => platformLabels[platform]
  ?? platform.split(/[-_]+/).filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
