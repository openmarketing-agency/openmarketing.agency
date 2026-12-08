/** Asks the reviewer for the brand details a directory form needs; OMA saves them for every listing and retries. */

"use client";

import { useActionState, useId } from "react";
import { updateCampaignPublicationAction } from "@/app/actions/workspace";
import { Cushion } from "@/components/design-system";

export function ListingQuestions({ campaignId, publicationId, revision, message, questions }: {
  campaignId: string;
  publicationId: string;
  revision: number;
  message: string;
  questions: string[];
}) {
  const [result, action, pending] = useActionState(
    updateCampaignPublicationAction.bind(null, campaignId, publicationId), {},
  );
  const prefix = useId();
  return <form action={action} className="publication-approval">
    <p role="status">{message} Your answers are saved for the campaign&rsquo;s other listings too.</p>
    <input type="hidden" name="operation" value="answer" />
    <input type="hidden" name="revision" value={revision} />
    {questions.map((question, index) => <p key={question}>
      <label htmlFor={`${prefix}-${index}`}>{question}</label>
      <input type="hidden" name="question" value={question} />
      <input className="ds-input" id={`${prefix}-${index}`} name="answer" required maxLength={1000} disabled={pending || !!result.message} />
    </p>)}
    <Cushion tone="navy" size="control" type="submit" disabled={pending || !!result.message}>Save answers and retry</Cushion>
    {result.error && <p role="alert" className="ds-problem">{result.error}</p>}
    {result.message && <p role="status">{result.message}</p>}
  </form>;
}
