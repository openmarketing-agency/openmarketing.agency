/** A campaign's approvals link: its own queue. */

import { redirect } from "next/navigation";

export default async function CampaignApprovalsPage({ params }: { params: Promise<{ campaign: string }> }) {
  const { campaign } = await params;
  redirect("/approvals?" + new URLSearchParams({ campaign }));
}
