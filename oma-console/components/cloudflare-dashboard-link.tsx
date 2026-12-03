import { ArrowUpRight } from "lucide-react";

import { Button } from "@/components/ui/button";

const pages = {
  dns: { href: "https://dash.cloudflare.com/?to=/:account/:zone/dns/records", label: "Open Cloudflare DNS Records" },
  tunnels: { href: "https://dash.cloudflare.com/?to=/:account/tunnels", label: "Open Cloudflare Tunnels" },
} as const;

export function CloudflareDashboardLink({ page }: { page: keyof typeof pages }) {
  const { href, label } = pages[page];
  return <Button asChild variant="outline" size="sm" className="whitespace-normal">
    <a href={href} target="_blank" rel="noopener noreferrer">{label}<ArrowUpRight aria-hidden="true" /></a>
  </Button>;
}
