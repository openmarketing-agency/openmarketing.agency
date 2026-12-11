/** The rail's destinations, and the one a page belongs to. The shell draws them with their icons. */

export type RailId = "campaigns" | "approvals" | "calendar" | "brand" | "incidents" | "apps" | "mcps" | "settings";
export type RailDestination = { id: RailId; href: string; label: string };

/** The rail's groups, separated by a rule. */
export const railGroups: RailDestination[][] = [
  [
    { id: "campaigns", href: "/dashboard", label: "Campaigns" },
    { id: "approvals", href: "/approvals", label: "Approvals" },
    { id: "calendar", href: "/calendar", label: "Calendar" },
    { id: "brand", href: "/brand", label: "Brand" },
  ],
  [
    { id: "incidents", href: "/incidents", label: "Incidents" },
    { id: "apps", href: "/apps", label: "Apps" },
    { id: "mcps", href: "/external-mcps", label: "External MCPs" },
  ],
  [{ id: "settings", href: "/settings", label: "Settings" }],
];

const destinations = railGroups.flat();
const destination = (id: RailId) => destinations.find((item) => item.id === id);

/**
 * The rail item a path belongs to. A campaign's own pages and its agents belong to Campaigns. The brand's and the
 * playbook's records, and the assets agents made, belong to Brand, whose Assets tab links to them.
 */
export function railDestinationOf(pathname: string) {
  if (/^\/workspace\/(?:brands|playbooks)\//.test(pathname) || pathname === "/previews" || pathname.startsWith("/previews/")) {
    return destination("brand");
  }
  if (pathname.startsWith("/campaigns/") || pathname.startsWith("/workspace/")) return destination("campaigns");
  return destinations.find(({ href }) => pathname === href || pathname.startsWith(`${href}/`));
}
