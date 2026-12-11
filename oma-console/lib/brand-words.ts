/** Short words about the brand that the rail's client menu and the server pages both show. */

/** The letter on the brand's tile. */
export function brandInitial(name: string) {
  return name.trim().slice(0, 1).toUpperCase() || "B";
}

/** "1 campaign", "7 campaigns". */
export function campaignCount(count: number) {
  return count === 1 ? "1 campaign" : `${count} campaigns`;
}

/** Which campaigns follow the brand, as the end of a sentence: "your campaign", "all 7 campaigns". */
export function followingCampaigns(count: number) {
  return count === 1 ? "your campaign" : `all ${count} campaigns`;
}
