/** The directory account behind a listing: the sign-in OMA uses, for the reviewer to save, or a password to enter. */

"use client";

import { useActionState, useId, useState } from "react";
import { updateCampaignPublicationAction } from "@/app/actions/workspace";
import type { ListingAccount } from "@/lib/server/agent-publications";
import { Cushion } from "@/components/design-system";

const origins: Record<NonNullable<ListingAccount["account"]>["origin"], string> = {
  oma: "OMA created this account. Save the password somewhere safe.",
  you: "You gave OMA this password.",
  "oma-reset": "OMA reset this account’s password through the listing inbox. Save the new password.",
};

/** Enter the password of a directory account OMA didn't create, or let OMA reset it through the inbox. */
export function ListingPassword({ campaignId, publicationId, revision, message, directory }: {
  campaignId: string; publicationId: string; revision: number; message: string; directory: string;
}) {
  const [result, action, pending] = useActionState(
    updateCampaignPublicationAction.bind(null, campaignId, publicationId), {},
  );
  const id = useId();
  const done = pending || !!result.message;
  return <div className="publication-approval">
    <p role="status">{message}</p>
    <form action={action}>
      <input type="hidden" name="operation" value="account" />
      <input type="hidden" name="revision" value={revision} />
      <p>
        <label htmlFor={id}>{directory} password</label>
        <input className="ds-input" id={id} name="password" type="password" autoComplete="off" required maxLength={256} disabled={done} />
      </p>
      <Cushion tone="navy" size="control" type="submit" disabled={done}>Save password and retry</Cushion>
    </form>
    <form action={action}>
      <input type="hidden" name="operation" value="account" />
      <input type="hidden" name="revision" value={revision} />
      <input type="hidden" name="reset" value="true" />
      <Cushion size="control" type="submit" disabled={done}>Reset it through the inbox</Cushion>
      <p>OMA asks {directory} for a reset email, sets a new password, and shows it to you here.</p>
    </form>
    {result.error && <p role="alert" className="ds-problem">{result.error}</p>}
    {result.message && <p role="status">{result.message}</p>}
  </div>;
}

/** Shows, on request, the email and password OMA signs in with on the directory. */
export function ListingSignIn({ campaignId, publicationId }: { campaignId: string; publicationId: string }) {
  const [state, setState] = useState<{ loading?: boolean; error?: string; account?: ListingAccount["account"]; shown?: boolean }>({});
  const [copied, setCopied] = useState(false);
  async function show() {
    setState({ loading: true });
    try {
      const response = await fetch(`/api/campaigns/${campaignId}/publications/${publicationId}/account`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) return setState({ error: body.error ?? "Couldn’t read the account." });
      setState({ account: body.account, shown: true });
    } catch {
      setState({ error: "Couldn’t read the account." });
    }
  }
  if (!state.shown) {
    return <p className="listing-account">
      <Cushion size="xs" type="button" onClick={show} disabled={state.loading}>Show the sign-in OMA uses</Cushion>
      {state.error && <span role="alert" className="ds-problem"> {state.error}</span>}
    </p>;
  }
  if (!state.account) return <p className="listing-account">OMA has not created an account on this directory yet.</p>;
  const { email, password, origin, reset_pending: resetPending } = state.account;
  return <div className="listing-account">
    <p>{resetPending ? "OMA is resetting the password through the listing inbox. It signs in with this one when it’s done."
      : origins[origin]}</p>
    <dl>
      <dt>Email</dt><dd>{email}</dd>
      <dt>Password</dt><dd><code>{password}</code>{" "}
        <button className="ds-quiet" type="button" onClick={async () => {
          await navigator.clipboard.writeText(password);
          setCopied(true);
        }}>{copied ? "Copied" : "Copy"}</button>
      </dd>
    </dl>
  </div>;
}
