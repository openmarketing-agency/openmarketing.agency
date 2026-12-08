import { ArrowUpRight } from "lucide-react";

import { Cushion } from "@/components/design-system";

const pages = {
  dns: { href: "https://dash.cloudflare.com/?to=/:account/:zone/dns/records", label: "Open Cloudflare DNS Records" },
  tunnels: { href: "https://dash.cloudflare.com/?to=/:account/tunnels", label: "Open Cloudflare Tunnels" },
} as const;

export function CloudflareDashboardLink({ page }: { page: keyof typeof pages }) {
  const { href, label } = pages[page];
  return <Cushion asChild size="xs">
    <a href={href} target="_blank" rel="noopener noreferrer">{label}<ArrowUpRight size={14} strokeWidth={2.6} aria-hidden="true" /></a>
  </Cushion>;
}
