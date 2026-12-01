import { MarkdownContent } from "./workspace-document";

interface KanbanBodyProps {
  body: string;
  userSummary?: string | null;
  originalLabel: string;
  className?: string;
  plain?: boolean;
}

export function KanbanBody({ body, userSummary, originalLabel, className, plain }: KanbanBodyProps) {
  const summary = userSummary?.trim();
  if (!summary) return body ? <MarkdownContent text={body} className={className} plain={plain} /> : null;
  return (
    <>
      <p className={className}>{summary}</p>
      {body && body !== summary && (
        <details className={className}>
          <summary className="cursor-pointer">{originalLabel}</summary>
          <MarkdownContent text={body} className={className} plain={plain} />
        </details>
      )}
    </>
  );
}