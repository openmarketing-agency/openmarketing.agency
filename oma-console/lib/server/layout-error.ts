/** The error a design model's draft fails with, carrying the kind of retry the reader can ask for. */

import type { DocumentRetryHint } from "../document-target";
import { WorkspaceRequestError } from "./agent-workspace";

/** Carries a bounded retry category so the browser never has to send model text back as instructions. */
export class DocumentLayoutValidationError extends WorkspaceRequestError {
  constructor(readonly retryHint: DocumentRetryHint, message: string) {
    super(502, message);
  }
}
