/**
 * Home: where the person lands. Right after the plan is confirmed it is the first session with the team lead; after
 * that, the day. Someone without a confirmed plan goes back to their onboarding step. The workspace chat sits on the
 * page itself, so the shell leaves its side chat out here.
 */

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { Conversation } from "@/app/(console)/@conversation/conversation";
import { closeTip, saveGroundRules } from "@/app/actions/home";
import { changeCampaignRunAction, updateCampaignPublicationAction } from "@/app/actions/workspace";
import { Loading } from "@/components/ui";
import { requireUser } from "@/lib/dal";
import type { FirstSessionState } from "@/lib/first-session";
import { phaseHome, type OnboardingPhase } from "@/lib/onboarding-progress";
import { requireAgentSetup } from "@/lib/server/agent-setup";
import { WorkspaceRequestError } from "@/lib/server/agent-workspace";
import { markSessionDone, readFirstSession } from "@/lib/server/first-session";

import { HomeView } from "./home-view";
import "@/components/chat-blocks.css";
import "@/components/native-preview.css";
import "@/components/publication-editor.css";
import "./home.css";

export const metadata: Metadata = { title: "Home" };

const actions = {
  saveRules: saveGroundRules, closeTip, changeRun: changeCampaignRunAction, updatePublication: updateCampaignPublicationAction,
};

/**
 * Where someone without a confirmed plan belongs: the research or the plan to review. Before research begins, the
 * onboarding page knows the rest: the dashboard when setup was skipped, or the progress screen while its run starts.
 * Never Home itself, so this can't loop.
 */
function unconfirmedHome(phase: OnboardingPhase) {
  if (phase === "researching" || phase === "review") return phaseHome[phase];
  return phase === "starting" ? "/onboarding" : "/dashboard";
}

export default function Page() {
  return <Suspense fallback={<Loading label="Loading Home…" />}><Home /></Suspense>;
}

async function Home() {
  const user = await requireUser();
  requireAgentSetup(user.id);
  let session: FirstSessionState | null = null;
  let error: string | undefined;
  try {
    // Done once is done for good: Home keeps the day even if a step opens again later.
    session = markSessionDone(user.id, await readFirstSession(user.id));
  } catch (problem) {
    if (!(problem instanceof WorkspaceRequestError)) throw problem;
    // Home says it in plain words; the server's own stay under "Technical details".
    error = problem.message;
  }
  // `redirect` throws, so it stays out of the `try`.
  if (session && !session.confirmed) redirect(unconfirmedHome(session.phase));
  return <HomeView session={session} error={error} actions={actions} chat={<Conversation />} />;
}
