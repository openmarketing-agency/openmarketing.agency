// Public progress contains fixed stage codes and catalog IDs, never journal or command output.
export type AppStage =
  | { stage: 'pausing_agents' | 'syncing_agent_profiles' | 'resuming_agents' }
  | { stage: 'pulling_images' | 'starting_app' | 'stopping_app'; app_id: 'camofox' };
export type AppProgress = AppStage & { status: 'running' | 'succeeded' | 'failed' };
export type ReportAppProgress = (progress: AppProgress) => void;
