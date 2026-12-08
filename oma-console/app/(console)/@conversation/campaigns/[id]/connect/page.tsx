/** The connect step keeps the campaign's chat beside it. */

import { Conversation, type ConversationParams } from "../../../conversation";

export default function CampaignConnectConversationPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: ConversationParams;
}) {
  return <Conversation searchParams={searchParams} campaignParams={params} />;
}
