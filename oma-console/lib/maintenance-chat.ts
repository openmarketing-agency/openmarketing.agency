import type { AgentRun, ChatMessagePage } from "./agent-chat";

export type MaintenanceConnection = "idle" | "missing-profile" | "missing-model" | "disconnected";
export type MaintenanceHistory = ChatMessagePage & { connection: MaintenanceConnection; handle: string | null };
export type MaintenanceRun = AgentRun | { status: "cancelled" };
